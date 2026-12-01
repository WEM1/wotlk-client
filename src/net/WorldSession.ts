// The world session: the handshake (SMSG_AUTH_CHALLENGE, CMSG_AUTH_SESSION, SMSG_AUTH_RESPONSE with
// any login queue), the character list, and from then on one reader that hands each packet to the
// parts of the client that asked for its opcode.
//
//   SMSG_AUTH_CHALLENGE  u32 1, server seed[4], seeds for later[32]
//   CMSG_AUTH_SESSION    build u32, login server u32, account name, login server type u32, client
//                        seed[4], region u32, battlegroup u32, realm u32, DOS response u64,
//                        digest = SHA1(NAME | 0u32 | client seed | server seed | session key)[20],
//                        then the add-on block (buildAddonBlock)
//   SMSG_AUTH_RESPONSE   result u8; AUTH_OK's long form has the expansion at byte 10; a queue
//                        answer has the position at 11 (first, long form) or 1 (updates)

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

/** Equipment slots in each character entry: 19 worn items and 4 bags. */
const LISTED_SLOTS = 23;

/**
 * SMSG_CHAR_ENUM: a count (at most 10), then per character GUID u64, name, race, class, gender, skin,
 * face, hair style, hair colour, facial hair and level as bytes, zone u32, map u32, x y z f32, guild
 * u32, flags u32, customize flags u32, first login u8, pet display, level and family u32, and per
 * slot display u32, inventory type u8, enchant visual u32 (AzerothCore Player::BuildEnumData).
 */
export function parseCharacterList(payload: Uint8Array): CharacterSummary[] {
  const reader = new PacketReader(payload);
  const count = reader.u8();
  if (count > 10) throw new RangeError(`Invalid character count ${count}`);
  const byte = () => reader.u8();
  const word = () => reader.u32();
  const characters = Array.from({ length: count }, (): CharacterSummary => {
    const guid = reader.u64();
    const name = reader.cString();
    const [race, classId, gender, skin, face, hairStyle, hairColor, facialHair, level] = Array.from({ length: 9 }, byte) as
      [number, number, number, number, number, number, number, number, number];
    const zone = word(), map = word();
    const x = reader.f32(), y = reader.f32(), z = reader.f32();
    const guildId = word(), flags = word(), customizeFlags = word();
    const firstLogin = byte() !== 0;
    const petDisplayId = word(), petLevel = word(), petFamily = word();
    const equipment = Array.from({ length: LISTED_SLOTS }, () => {
      const displayId = word();
      const inventoryType = byte();
      return { displayId, inventoryType, enchantVisual: word() };
    });
    return {
      guid, name, race, classId, gender, skin, face, hairStyle, hairColor, facialHair, level, zone, map, x, y, z,
      guildId, flags, customizeFlags, firstLogin, petDisplayId, petLevel, petFamily, equipment,
    };
  });
  reader.assertFinished();
  return characters;
}

/**
 * The add-on block that ends CMSG_AUTH_SESSION: the uncompressed size u32, then that data in zlib
 * format (the server calls uncompress()): an add-on count u32 of 0 and a last-banned time u32 of 0.
 * The block must be there even when empty; the server fails the session without it.
 */
export async function buildAddonBlock(): Promise<Uint8Array> {
  const plain = new Uint8Array(8);
  const zlib = new Blob([plain]).stream().pipeThrough(new CompressionStream("deflate"));
  const packed = new Uint8Array(await new Response(zlib).arrayBuffer());
  return new PacketWriter().u32(plain.byteLength).bytes(packed).toUint8Array();
}

export interface WorldLogin {
  readonly username: string;
  readonly sessionKey: Uint8Array;
  readonly realmId: number;
}

/** The native client's keepalive: AzerothCore counts pings closer than 27 s apart as over-speed. */
export const PING_INTERVAL_MS = 30_000;

/** The session ended under a pending request, or was closed by this client. */
export class WorldSessionClosedError extends Error {
  constructor(cause: unknown) {
    super("The world session is closed", { cause });
    this.name = "WorldSessionClosedError";
  }
}

interface PacketWaiter {
  resolve(packet: WorldPacket): void;
  reject(error: Error): void;
}

export class WorldSession {
  readonly #connection: WorldConnection;
  readonly #waiters = new Map<number, PacketWaiter[]>();
  readonly #handlers = new Map<number, Set<(packet: WorldPacket) => void>>();
  readonly #inOrder = new Map<number, (packet: WorldPacket) => Promise<void>>();
  #closed: Error | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #pingSequence = 0;
  #pingSentAt = 0;
  #latency = 0;
  /** The account's expansion (SMSG_AUTH_RESPONSE's long form, byte 10: AUTH_OK, billing u32, u8, u32, expansion). */
  expansion = 2;
  /** Called once when the server or the network ends the session (not after `close()`). */
  onDisconnect: ((error: Error) => void) | undefined;

  private constructor(connection: WorldConnection) {
    this.#connection = connection;
  }

  /** Authenticates on the worldserver; resolves once the realm lets the session in (after any queue). */
  static async open(stream: ByteStream, login: WorldLogin, onQueue?: (position: number) => void): Promise<WorldSession> {
    const connection = new WorldConnection(stream);
    const first = await connection.read();
    if (first.opcode !== OPCODES.SMSG_AUTH_CHALLENGE) throw new Error("The worldserver did not send SMSG_AUTH_CHALLENGE");
    const challenge = new PacketReader(first.payload);
    challenge.u32();
    const serverSeed = challenge.bytes(4);
    challenge.bytes(32);
    challenge.assertFinished();

    const clientSeed = globalThis.crypto.getRandomValues(new Uint8Array(4));
    const proof = sha1Of(encoder.encode(login.username), new Uint8Array(4), clientSeed, serverSeed, login.sessionKey);
    const authSession = new PacketWriter().u32(CLIENT_BUILD).u32(0).cString(login.username).u32(0).bytes(clientSeed)
      .u32(0).u32(0).u32(login.realmId).u64(0n).bytes(proof).bytes(await buildAddonBlock());
    connection.send(OPCODES.CMSG_AUTH_SESSION, authSession.toUint8Array());
    connection.enableEncryption(login.sessionKey);

    let expansion: number | undefined;
    try {
      for (;;) {
        const { opcode, payload } = await connection.read();
        if (opcode !== OPCODES.SMSG_AUTH_RESPONSE) continue; // nothing else matters before the answer
        const result = payload[0]!;
        if (result === RESPONSE_CODES.AUTH_OK) {
          expansion = payload.byteLength > 10 ? payload[10] : undefined;
          break;
        }
        if (result !== RESPONSE_CODES.AUTH_WAIT_QUEUE) throw new WorldAuthError(result);
        const at = payload.byteLength >= 15 ? 11 : 1;
        if (payload.byteLength >= at + 4) onQueue?.(new PacketReader(payload.subarray(at, at + 4)).u32());
      }
    } catch (error) {
      connection.close();
      throw error;
    }
    const session = new WorldSession(connection);
    if (expansion !== undefined) session.expansion = expansion;
    session.#start();
    return session;
  }

  get closed(): boolean {
    return this.#closed !== undefined;
  }

  /** The round trip of the last ping, in milliseconds (what the client reports to the server). */
  get latency(): number {
    return this.#latency;
  }

  send(opcode: number, payload?: Uint8Array): void {
    if (this.#closed) throw new WorldSessionClosedError(this.#closed);
    for (const observe of this.packetObservers) observe("out", opcode, payload ?? new Uint8Array());
    this.#connection.send(opcode, payload);
  }

  /**
   * A view of the session whose subscriptions end with `stop` (every part of one world client uses
   * one, so a client that is closed hears nothing more).
   */
  scope(stops: (() => void)[]): SessionPort {
    return {
      on: (opcode, handler) => { const off = this.on(opcode, handler); stops.push(off); return off; },
      send: (opcode, payload) => this.send(opcode, payload),
      waitFor: (opcode) => this.waitFor(opcode),
    };
  }

  /** Told about every packet sent and received (the automation's packet log). */
  readonly packetObservers = new Set<(direction: "in" | "out", opcode: number, payload: Uint8Array) => void>();

  /**
   * Every packet with `opcode` from now on, until the returned function is called. A handler that
   * throws is reported to `onHandlerError` and does not stop the session.
   */
  on(opcode: number, handler: (packet: WorldPacket) => void): () => void {
    let set = this.#handlers.get(opcode);
    if (!set) this.#handlers.set(opcode, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  /**
   * One handler for `opcode` that the session waits for: no later packet is handled before its promise
   * settles (the world's object updates, which inflate asynchronously, so that what follows them
   * finds the objects they make). Its `on` handlers run after it; a rejection goes to `onHandlerError`.
   */
  inOrder(opcode: number, handler: (packet: WorldPacket) => Promise<void>): () => void {
    this.#inOrder.set(opcode, handler);
    return () => { if (this.#inOrder.get(opcode) === handler) this.#inOrder.delete(opcode); };
  }

  onHandlerError: ((opcode: number, error: unknown) => void) | undefined;

  /** The next packet with `opcode`. Packets nobody waits for or handles are dropped. */
  waitFor(opcode: number): Promise<WorldPacket> {
    if (this.#closed) return Promise.reject(new WorldSessionClosedError(this.#closed));
    return new Promise((resolve, reject) => {
      const list = this.#waiters.get(opcode) ?? [];
      list.push({ resolve, reject });
      this.#waiters.set(opcode, list);
    });
  }

  /**
   * CMSG_CHAR_CREATE (Wow.exe 0x4e0380 -> 0x4d8c60): the name, then race, class, sex, skin, face,
   * hair style, hair colour, facial hair and outfit (0) as bytes; SMSG_CHAR_CREATE answers with
   * one response code.
   */
  async createCharacter(name: string, choice: { race: number; classId: number; sex: number; skin: number; face: number; hairStyle: number; hairColor: number; facialHair: number }): Promise<number> {
    const answer = this.waitFor(OPCODES.SMSG_CHAR_CREATE);
    this.send(OPCODES.CMSG_CHAR_CREATE, new PacketWriter().cString(name)
      .u8(choice.race).u8(choice.classId).u8(choice.sex).u8(choice.skin).u8(choice.face)
      .u8(choice.hairStyle).u8(choice.hairColor).u8(choice.facialHair).u8(0).toUint8Array());
    return (await answer).payload[0] ?? RESPONSE_CODES.CHAR_CREATE_ERROR;
  }

  /** CMSG_CHAR_DELETE (Wow.exe 0x4d8cc0): the character's GUID; SMSG_CHAR_DELETE answers with one response code. */
  async deleteCharacter(guid: bigint): Promise<number> {
    const answer = this.waitFor(OPCODES.SMSG_CHAR_DELETE);
    this.send(OPCODES.CMSG_CHAR_DELETE, new PacketWriter().u64(guid).toUint8Array());
    return (await answer).payload[0] ?? RESPONSE_CODES.CHAR_DELETE_FAILED;
  }

  async characters(): Promise<CharacterSummary[]> {
    const answer = this.waitFor(OPCODES.SMSG_CHAR_ENUM);
    this.send(OPCODES.CMSG_CHAR_ENUM);
    return parseCharacterList((await answer).payload);
  }

  close(): void {
    this.#end(new Error("closed by the client"), false);
  }

  /** The keepalive, and one reader for the session's lifetime (the header ciphers are streams). */
  #start(): void {
    this.#pingTimer = setInterval(() => this.#ping(), PING_INTERVAL_MS);
    this.#readLoop().catch((error: unknown) => this.#end(error instanceof Error ? error : new Error(String(error)), true));
  }

  async #readLoop(): Promise<void> {
    while (!this.#closed) await this.#dispatch(await this.#connection.read());
  }

  /** The in-order handler first (awaited), then the plain handlers, then the oldest waiter. */
  async #dispatch(packet: WorldPacket): Promise<void> {
    const { opcode, payload } = packet;
    if (opcode === OPCODES.SMSG_PONG) this.#latency = Math.round(performance.now() - this.#pingSentAt);
    this.packetObservers.forEach((observe) => observe("in", opcode, payload));
    const reportError = (error: unknown) => this.onHandlerError?.(opcode, error);
    const ordered = this.#inOrder.get(opcode);
    if (ordered) await ordered(packet).catch(reportError);
    // The plain handlers run one after another with nothing in between, as they are synchronous.
    for (const handler of [...this.#handlers.get(opcode) ?? []]) {
      try { handler(packet); } catch (error) { reportError(error); }
    }
    this.#waiters.get(opcode)?.shift()?.resolve(packet);
  }

  #ping(): void {
    if (this.#closed) return;
    this.#pingSentAt = performance.now();
    this.send(OPCODES.CMSG_PING, new PacketWriter().u32(++this.#pingSequence).u32(this.#latency).toUint8Array());
  }

  #end(reason: Error, notify: boolean): void {
    if (this.#closed) return;
    this.#closed = reason;
    clearInterval(this.#pingTimer);
    for (const list of this.#waiters.values()) for (const waiter of list) waiter.reject(new WorldSessionClosedError(reason));
    this.#waiters.clear();
    this.#connection.close();
    if (notify) this.onDisconnect?.(reason);
  }
}

/** What the parts of a world client use of the session (WorldSession.scope). */
export type SessionPort = Pick<WorldSession, "on" | "send" | "waitFor">;
