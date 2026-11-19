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
  #closed: Error | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #pingSequence = 0;
  #pingSentAt = 0;
  #latency = 0;
  /** Called once when the server or the network ends the session (not after `close()`). */
  onDisconnect: ((error: Error) => void) | undefined;

  private constructor(connection: WorldConnection) {
    this.#connection = connection;
  }

  /** Authenticates on the worldserver; resolves once the realm lets the session in (after any queue). */
  static async open(stream: ByteStream, login: WorldLogin, onQueue?: (position: number) => void): Promise<WorldSession> {
    const connection = new WorldConnection(stream);
    const next = async (opcode: number) => {
      while (true) {
        const packet = await connection.read();
        if (packet.opcode === opcode) return packet;
      }
    };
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

    try {
      while (true) {
        const response = await next(OPCODES.SMSG_AUTH_RESPONSE);
        const code = response.payload[0]!;
        if (code === RESPONSE_CODES.AUTH_OK) break;
        if (code !== RESPONSE_CODES.AUTH_WAIT_QUEUE) throw new WorldAuthError(code);
        // The long form (first answer) carries the position at 11, later queue updates at 1.
        const at = response.payload.byteLength >= 15 ? 11 : 1;
        if (response.payload.byteLength >= at + 4) {
          onQueue?.(new DataView(response.payload.buffer, response.payload.byteOffset + at, 4).getUint32(0, true));
        }
      }
    } catch (error) {
      connection.close();
      throw error;
    }
    const session = new WorldSession(connection);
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

  async characters(): Promise<CharacterSummary[]> {
    const answer = this.waitFor(OPCODES.SMSG_CHAR_ENUM);
    this.send(OPCODES.CMSG_CHAR_ENUM);
    return parseCharacterList((await answer).payload);
  }

  close(): void {
    this.#end(new Error("closed by the client"), false);
  }

  /** One reader for the session's lifetime (the header cipher is a stream), and the keepalive. */
  #start(): void {
    this.#pingTimer = setInterval(() => this.#ping(), PING_INTERVAL_MS);
    void (async () => {
      try {
        while (!this.#closed) {
          const packet = await this.#connection.read();
          if (packet.opcode === OPCODES.SMSG_PONG) this.#latency = Math.round(performance.now() - this.#pingSentAt);
          for (const observe of this.packetObservers) observe("in", packet.opcode, packet.payload);
          for (const handler of [...this.#handlers.get(packet.opcode) ?? []]) {
            try {
              handler(packet);
            } catch (error) {
              this.onHandlerError?.(packet.opcode, error);
            }
          }
          const waiter = this.#waiters.get(packet.opcode)?.shift();
          waiter?.resolve(packet);
        }
      } catch (error) {
        this.#end(error instanceof Error ? error : new Error(String(error)), true);
      }
    })();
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
