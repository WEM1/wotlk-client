// World packets over a byte stream, with the 3.3.5a header encryption. Ported from the old project
// (src/world/WorldCrypt.ts and WorldConnection.ts), without the synchronous read path.

import { hmacSha1, concatBytes } from "./Sha1.ts";
import type { ByteStream } from "./ByteStream.ts";

/** The 3.3.5a client's public HMAC keys for the header ciphers (as AzerothCore's WorldSocket). */
const SERVER_ENCRYPTION_KEY = Uint8Array.of(
  0xcc, 0x98, 0xae, 0x04, 0xe8, 0x97, 0xea, 0xca, 0x12, 0xdd, 0xc0, 0x93, 0x42, 0x91, 0x53, 0x57,
);
const SERVER_DECRYPTION_KEY = Uint8Array.of(
  0xc2, 0xb3, 0x72, 0x3c, 0xc6, 0xae, 0xd9, 0xb5, 0x34, 0x3c, 0x53, 0xee, 0x2f, 0x43, 0x67, 0xce,
);

/** RC4 with the first 1024 bytes of keystream dropped (ARC4-drop1024). */
export class Rc4 {
  readonly #state = Uint8Array.from({ length: 256 }, (_, index) => index);
  #i = 0;
  #j = 0;

  constructor(key: Uint8Array) {
    if (key.byteLength === 0) throw new RangeError("RC4 key cannot be empty");
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + this.#state[i]! + key[i % key.byteLength]!) & 0xff;
      [this.#state[i], this.#state[j]] = [this.#state[j]!, this.#state[i]!];
    }
    this.process(new Uint8Array(1024));
  }

  process(input: Uint8Array): Uint8Array {
    const output = new Uint8Array(input.byteLength);
    for (let offset = 0; offset < input.byteLength; offset++) {
      this.#i = (this.#i + 1) & 0xff;
      this.#j = (this.#j + this.#state[this.#i]!) & 0xff;
      [this.#state[this.#i], this.#state[this.#j]] = [this.#state[this.#j]!, this.#state[this.#i]!];
      output[offset] = input[offset]! ^ this.#state[(this.#state[this.#i]! + this.#state[this.#j]!) & 0xff]!;
    }
    return output;
  }
}

export class WorldCrypt {
  readonly #incoming: Rc4;
  readonly #outgoing: Rc4;

  constructor(sessionKey: Uint8Array) {
    if (sessionKey.byteLength !== 40) throw new RangeError("The world session key must be 40 bytes");
    this.#incoming = new Rc4(hmacSha1(SERVER_ENCRYPTION_KEY, sessionKey));
    this.#outgoing = new Rc4(hmacSha1(SERVER_DECRYPTION_KEY, sessionKey));
  }

  decryptServerHeader(header: Uint8Array): Uint8Array {
    return this.#incoming.process(header);
  }

  encryptClientHeader(header: Uint8Array): Uint8Array {
    return this.#outgoing.process(header);
  }
}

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

  enableEncryption(sessionKey: Uint8Array): void {
    if (this.#crypt) throw new Error("World header encryption is already enabled");
    this.#crypt = new WorldCrypt(sessionKey);
  }

  send(opcode: number, payload: Uint8Array = new Uint8Array()): void {
    const size = payload.byteLength + 4;
    if (size >= WORLD_CLIENT_PACKET_LIMIT) {
      throw new RangeError(`World packet 0x${opcode.toString(16)} is ${size} bytes; the worldserver closes the socket at ${WORLD_CLIENT_PACKET_LIMIT}`);
    }
    const header = new Uint8Array(6);
    header[0] = size >>> 8;
    header[1] = size & 0xff;
    new DataView(header.buffer).setUint32(2, opcode, true);
    this.#stream.send(concatBytes(this.#crypt ? this.#crypt.encryptClientHeader(header) : header, payload));
  }

  async read(): Promise<WorldPacket> {
    let first = await this.#stream.readExactly(1);
    if (this.#crypt) first = this.#crypt.decryptServerHeader(first);
    const large = (first[0]! & 0x80) !== 0;
    let rest = await this.#stream.readExactly(large ? 4 : 3);
    if (this.#crypt) rest = this.#crypt.decryptServerHeader(rest);
    const header = concatBytes(first, rest);
    const size = large
      ? ((header[0]! & 0x7f) << 16) | (header[1]! << 8) | header[2]!
      : (header[0]! << 8) | header[1]!;
    const at = large ? 3 : 2;
    const opcode = header[at]! | (header[at + 1]! << 8);
    const payloadLength = size - 2;
    if (payloadLength < 0 || payloadLength > MAX_WORLD_PAYLOAD) throw new RangeError(`Invalid world payload size ${payloadLength}`);
    return { opcode, payload: await this.#stream.readExactly(payloadLength) };
  }

  close(): void {
    this.#stream.close();
  }
}
