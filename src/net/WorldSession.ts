// The world session up to the character list: SMSG_AUTH_CHALLENGE → CMSG_AUTH_SESSION →
// SMSG_AUTH_RESPONSE, then CMSG_CHAR_ENUM → SMSG_CHAR_ENUM. Ported from the old project
// (WorldClient.connect, SessionProtocol.buildAddonBlock, CharacterProtocol.parseCharacterList).

import { OPCODES, RESPONSE_CODES } from "../generated/protocol.ts";
import { CLIENT_BUILD } from "./AuthProtocol.ts";
import { PacketReader } from "./PacketReader.ts";
import { PacketWriter } from "./PacketWriter.ts";
import { sha1Of } from "./Sha1.ts";
import type { ByteStream } from "./ByteStream.ts";
import { WorldConnection, type WorldPacket } from "./WorldConnection.ts";

const encoder = new TextEncoder();

/** The worldserver refused the session; `code` is AzerothCore's `ResponseCodes`. */
export class WorldAuthError extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`The worldserver refused the session with response code ${code}`);
    this.name = "WorldAuthError";
    this.code = code;
  }
}

export interface CharacterSummary {
  readonly guid: bigint;
  readonly name: string;
  readonly race: number;
  readonly classId: number;
  readonly gender: number;
  readonly skin: number;
  readonly face: number;
  readonly hairStyle: number;
  readonly hairColor: number;
  readonly facialHair: number;
  readonly level: number;
  readonly zone: number;
  readonly map: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly guildId: number;
  readonly flags: number;
  readonly customizeFlags: number;
  readonly firstLogin: boolean;
  readonly petDisplayId: number;
  readonly petLevel: number;
  readonly petFamily: number;
  readonly equipment: readonly { readonly displayId: number; readonly inventoryType: number; readonly enchantVisual: number }[];
}

/** `SMSG_CHAR_ENUM`: AzerothCore `Player::BuildEnumData`, 19 equipment slots plus 4 bags. */
export function parseCharacterList(payload: Uint8Array): CharacterSummary[] {
  const reader = new PacketReader(payload);
  const count = reader.u8();
  if (count > 10) throw new RangeError(`Invalid character count ${count}`);
  const characters: CharacterSummary[] = [];
  for (let index = 0; index < count; index++) {
    const fixed = {
      guid: reader.u64(), name: reader.cString(),
      race: reader.u8(), classId: reader.u8(), gender: reader.u8(),
      skin: reader.u8(), face: reader.u8(), hairStyle: reader.u8(), hairColor: reader.u8(), facialHair: reader.u8(),
      level: reader.u8(), zone: reader.u32(), map: reader.u32(),
      x: reader.f32(), y: reader.f32(), z: reader.f32(),
      guildId: reader.u32(), flags: reader.u32(), customizeFlags: reader.u32(),
      firstLogin: reader.u8() !== 0,
      petDisplayId: reader.u32(), petLevel: reader.u32(), petFamily: reader.u32(),
    };
    const equipment = [];
    for (let slot = 0; slot < 23; slot++) {
      equipment.push({ displayId: reader.u32(), inventoryType: reader.u8(), enchantVisual: reader.u32() });
    }
    characters.push({ ...fixed, equipment });
  }
  reader.assertFinished();
  return characters;
}

/**
 * The addon block at the end of `CMSG_AUTH_SESSION`: the plain length, then a zlib stream of
 * `count, addons…, lastBannedTimestamp`. An empty list is declared rather than left out: the server
 * throws on a missing block. zlib, not raw deflate — the server calls `uncompress()`.
 */
export async function buildAddonBlock(): Promise<Uint8Array> {
  const plain = new PacketWriter().u32(0).u32(0).toUint8Array();
  const stream = new Blob([plain.slice()]).stream().pipeThrough(new CompressionStream("deflate"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  return new PacketWriter().u32(plain.byteLength).bytes(compressed).toUint8Array();
}

export interface WorldLogin {
  readonly username: string;
  readonly sessionKey: Uint8Array;
  readonly realmId: number;
}

export class WorldSession {
  readonly #connection: WorldConnection;

  private constructor(connection: WorldConnection) {
    this.#connection = connection;
  }

  /** Authenticates on the worldserver; resolves once the realm lets the session in (after any queue). */
  static async open(stream: ByteStream, login: WorldLogin, onQueue?: (position: number) => void): Promise<WorldSession> {
    const connection = new WorldConnection(stream);
    const challengePacket = await connection.read();
    if (challengePacket.opcode !== OPCODES.SMSG_AUTH_CHALLENGE) throw new Error("The worldserver did not send SMSG_AUTH_CHALLENGE");
    const challenge = new PacketReader(challengePacket.payload);
    challenge.u32();
    const serverSeed = challenge.bytes(4);
    challenge.bytes(32);
    challenge.assertFinished();

    const localSeed = globalThis.crypto.getRandomValues(new Uint8Array(4));
    const digest = sha1Of(encoder.encode(login.username), new Uint8Array(4), localSeed, serverSeed, login.sessionKey);
    const payload = new PacketWriter()
      .u32(CLIENT_BUILD)
      .u32(0) // login server id
      .cString(login.username)
      .u32(0) // login server type
      .bytes(localSeed)
      .u32(0) // region id
      .u32(0) // battlegroup id
      .u32(login.realmId)
      .u64(0n) // DOS response
      .bytes(digest)
      .bytes(await buildAddonBlock())
      .toUint8Array();
    connection.send(OPCODES.CMSG_AUTH_SESSION, payload);
    connection.enableEncryption(login.sessionKey);

    const session = new WorldSession(connection);
    while (true) {
      const response = await session.waitFor(OPCODES.SMSG_AUTH_RESPONSE);
      const code = response.payload[0]!;
      if (code === RESPONSE_CODES.AUTH_OK) return session;
      if (code !== RESPONSE_CODES.AUTH_WAIT_QUEUE) throw new WorldAuthError(code);
      // The long form (first answer) carries the position at 11, later queue updates at 1.
      const at = response.payload.byteLength >= 15 ? 11 : 1;
      if (response.payload.byteLength >= at + 4) {
        onQueue?.(new DataView(response.payload.buffer, response.payload.byteOffset + at, 4).getUint32(0, true));
      }
    }
  }

  /** The next packet with `opcode`; packets before it are discarded (Milestone 1 handles no others yet). */
  async waitFor(opcode: number): Promise<WorldPacket> {
    while (true) {
      const packet = await this.#connection.read();
      if (packet.opcode === opcode) return packet;
    }
  }

  async characters(): Promise<CharacterSummary[]> {
    this.#connection.send(OPCODES.CMSG_CHAR_ENUM);
    return parseCharacterList((await this.waitFor(OPCODES.SMSG_CHAR_ENUM)).payload);
  }

  close(): void {
    this.#connection.close();
  }
}
