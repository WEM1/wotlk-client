// World packets over a byte stream. Headers only are encrypted once the session is authenticated:
//
//   server → client  size (big-endian, u16, or 3 bytes with the top bit set for large packets)
//                    then opcode u16 little-endian; size counts the opcode's 2 bytes
//   client → server  size u16 big-endian, opcode u32 little-endian; size counts the opcode's 4 bytes
//
// Each direction runs its own RC4 stream keyed with HMAC-SHA1(fixed client key, session key), the
// first 1024 keystream bytes thrown away. The two fixed keys are the ones every 3.3.5a client and
// AzerothCore's WorldSocket use.

import { concatBytes, hmacSha1 } from "./Sha1.ts";
import type { ByteStream } from "./ByteStream.ts";

const SERVER_TO_CLIENT_KEY = Uint8Array.of(0xcc, 0x98, 0xae, 0x04, 0xe8, 0x97, 0xea, 0xca, 0x12, 0xdd, 0xc0, 0x93, 0x42, 0x91, 0x53, 0x57);
const CLIENT_TO_SERVER_KEY = Uint8Array.of(0xc2, 0xb3, 0x72, 0x3c, 0xc6, 0xae, 0xd9, 0xb5, 0x34, 0x3c, 0x53, 0xee, 0x2f, 0x43, 0x67, 0xce);
const DROPPED_KEYSTREAM = 1024;

/** RC4 that has already discarded the first 1024 bytes of its keystream. */
export class Rc4 {
  readonly #box = new Uint8Array(256);
  #x = 0;
  #y = 0;

  constructor(key: Uint8Array) {
    if (key.byteLength === 0) throw new RangeError("RC4 key cannot be empty");
    const box = this.#box;
    for (let index = 0; index < 256; index++) box[index] = index;
    for (let index = 0, mixed = 0; index < 256; index++) {
      mixed = (mixed + box[index]! + key[index % key.byteLength]!) & 0xff;
      const held = box[index]!;
      box[index] = box[mixed]!;
      box[mixed] = held;
    }
    for (let index = 0; index < DROPPED_KEYSTREAM; index++) this.#nextByte();
  }

  #nextByte(): number {
    const box = this.#box;
    this.#x = (this.#x + 1) & 0xff;
    this.#y = (this.#y + box[this.#x]!) & 0xff;
    const held = box[this.#x]!;
    box[this.#x] = box[this.#y]!;
    box[this.#y] = held;
    return box[(box[this.#x]! + box[this.#y]!) & 0xff]!;
  }

  /** `input` XOR the next keystream bytes, as a new array. */
  process(input: Uint8Array): Uint8Array {
    return input.map((byte) => byte ^ this.#nextByte());
  }
}

/** The pair of header ciphers of one world session. */
export class WorldCrypt {
  readonly #fromServer: Rc4;
  readonly #toServer: Rc4;

  constructor(sessionKey: Uint8Array) {
    if (sessionKey.byteLength !== 40) throw new RangeError("The world session key must be 40 bytes");
    this.#fromServer = new Rc4(hmacSha1(SERVER_TO_CLIENT_KEY, sessionKey));
    this.#toServer = new Rc4(hmacSha1(CLIENT_TO_SERVER_KEY, sessionKey));
  }

  decryptServerHeader(header: Uint8Array): Uint8Array { return this.#fromServer.process(header); }
  encryptClientHeader(header: Uint8Array): Uint8Array { return this.#toServer.process(header); }
}

/** The largest server payload this client accepts (a guard against a broken stream). */
const MAX_WORLD_PAYLOAD = 16 * 1024 * 1024;

/** `ClientPktHeader::IsValidSize`: size (opcode included) below 10240; the server hangs up otherwise. */
export const WORLD_CLIENT_PACKET_LIMIT = 10_240;

export interface WorldPacket {
  readonly opcode: number;
  readonly payload: Uint8Array;
}

export class WorldConnection {
  readonly #stream: ByteStream;
  #crypt: WorldCrypt | undefined;

  constructor(stream: ByteStream) {
    this.#stream = stream;
  }

  /** From now on headers are encrypted, both ways (once, after CMSG_AUTH_SESSION). */
  enableEncryption(sessionKey: Uint8Array): void {
    if (this.#crypt) throw new Error("World header encryption is already enabled");
    this.#crypt = new WorldCrypt(sessionKey);
  }

  send(opcode: number, payload: Uint8Array = new Uint8Array()): void {
    const size = 4 + payload.byteLength;
    if (size >= WORLD_CLIENT_PACKET_LIMIT) {
      throw new RangeError(`World packet 0x${opcode.toString(16)} is ${size} bytes; the worldserver closes the socket at ${WORLD_CLIENT_PACKET_LIMIT}`);
    }
    const header = new Uint8Array(6);
    const view = new DataView(header.buffer);
    view.setUint16(0, size, false);
    view.setUint32(2, opcode, true);
    this.#stream.send(concatBytes(this.#crypt?.encryptClientHeader(header) ?? header, payload));
  }

  /** The next whole packet from the server. */
  async read(): Promise<WorldPacket> {
    const plain = (bytes: Uint8Array) => this.#crypt?.decryptServerHeader(bytes) ?? bytes;
    // The first byte says whether the size takes 2 or 3 bytes, so it must be decrypted alone.
    const lead = plain(await this.#stream.readExactly(1))[0]!;
    const large = (lead & 0x80) !== 0;
    const more = plain(await this.#stream.readExactly(large ? 4 : 3));
    let size: number, opcode: number;
    if (large) {
      size = ((lead & 0x7f) << 16) | (more[0]! << 8) | more[1]!;
      opcode = more[2]! | (more[3]! << 8);
    } else {
      size = (lead << 8) | more[0]!;
      opcode = more[1]! | (more[2]! << 8);
    }
    const length = size - 2;
    if (length < 0 || length > MAX_WORLD_PAYLOAD) throw new RangeError(`Invalid world payload size ${length}`);
    return { opcode, payload: await this.#stream.readExactly(length) };
  }

  close(): void {
    this.#stream.close();
  }
}
