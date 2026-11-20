// Account data (Wow.exe 12340, AccountData.cpp): eight texts the server keeps for the account or the
// character, which the native client also caches in WTF files: 0 config, 1 the character's config,
// 2 key bindings, 3 the character's bindings, 4 macros, 5 the character's macros, 6 the layout, 7 chat.
//
// - SMSG_ACCOUNT_DATA_TIMES (0x6b94c0): u32 the server's time (kept at 0xc7bff0), u8, u32 a mask of
//   types, then u32 a time for each type in the mask. The account's types come at login (after
//   CMSG_READY_FOR_ACCOUNT_DATA_TIMES), the character's after entering the world.
// - Per type the client compares that time with its cache's (the WTF files): newer here, it uploads
//   (0x6b9100); newer there, it asks for the text (0x6b92c0: CMSG_REQUEST_ACCOUNT_DATA, u32 type); equal,
//   it loads its cache through the type's loader (0x6b9050). This page keeps its cache in the browser
//   (AccountDataCache, by account and, for types 1, 3, 5, 6, 7, character) and does the same for each
//   type something here reads. AzerothCore tells 0 for the character's types at login and answers them
//   empty (it stores uploads but does not load them back: seen live with the character's bindings), so
//   for those this cache is what keeps them, as the WTF files do for the native client.
// - SMSG_UPDATE_ACCOUNT_DATA (0x6b9730): u64 GUID, u32 type, u32 time, u32 size, then the text
//   zlib-compressed (none when the size is 0); the type's loader reads it.
// - The upload (0x6b9100): CMSG_UPDATE_ACCOUNT_DATA, u32 type, u32 time (the server's time, counted up
//   by one for each upload), u32 size, the text zlib-compressed.
// One store per world connection: the account's times reach it on the glue screens, the world's
// readers find them there (accountDataOf).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";

export const ACCOUNT_DATA_TYPE = {
  globalConfig: 0, characterConfig: 1, globalBindings: 2, characterBindings: 3, globalMacros: 4, characterMacros: 5, layout: 6, chat: 7,
} as const;

/** The character's types (the per-character mask 0xEA); the others are the account's (0x15). */
const CHARACTER_TYPES = 0xea;

/** The page's copy of the account data (the native client's WTF cache files). */
export interface AccountDataCache {
  get(key: string): { time: number; text: string } | undefined;
  set(key: string, entry: { time: number; text: string }): void;
}

/** The browser's local storage as the cache; none where it cannot be used. */
export function browserAccountDataCache(): AccountDataCache | undefined {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return undefined;
    return {
      get: (key) => {
        try { const raw = storage.getItem(key); return raw ? JSON.parse(raw) as { time: number; text: string } : undefined; } catch { return undefined; }
      },
      set: (key, entry) => { try { storage.setItem(key, JSON.stringify(entry)); } catch { /* full or blocked: the server's copy stays */ } },
    };
  } catch {
    return undefined;
  }
}

export interface AccountDataSession {
  on(opcode: number, handler: (packet: { payload: Uint8Array }) => void): () => void;
  send(opcode: number, payload?: Uint8Array): void;
}

/** zlib (RFC 1950) through the platform's compression streams ("deflate" is the zlib format). */
async function transform(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export const inflate = (bytes: Uint8Array) => transform(bytes, new DecompressionStream("deflate"));
export const deflate = (bytes: Uint8Array) => transform(bytes, new CompressionStream("deflate"));

export class AccountData {
  readonly #session: AccountDataSession;
  /** The server's time from SMSG_ACCOUNT_DATA_TIMES, counted up by each upload. */
  serverTime = 0;
  /** The server's time of each type it told. */
  readonly times = new Map<number, number>();
  /** The texts as read or saved here. */
  readonly texts = new Map<number, string>();
  readonly #loaders = new Map<number, (text: string) => void>();
  readonly #requested = new Set<number>();
  log: ((message: string, error: unknown) => void) | undefined;
  /** The page's cache, and whose data it is: the account's name, the character's GUID. */
  cache: AccountDataCache | undefined;
  account = "";
  character: bigint | undefined;

  constructor(session: AccountDataSession, cache?: AccountDataCache) {
    this.#session = session;
    this.cache = cache;
    session.on(OPCODES.SMSG_ACCOUNT_DATA_TIMES, ({ payload }) => {
      const r = new PacketReader(payload);
      this.serverTime = r.u32();
      r.u8();
      const mask = r.u32();
      for (let type = 0; type < 8; type++) if (mask & (1 << type) && r.remaining >= 4) this.times.set(type, r.u32());
      for (const type of this.#loaders.keys()) this.#fetch(type);
    });
    session.on(OPCODES.SMSG_UPDATE_ACCOUNT_DATA, ({ payload }) => {
      const r = new PacketReader(payload);
      r.u64();
      const type = r.u32();
      const time = r.u32();
      const size = r.u32();
      const data = r.bytes(r.remaining);
      this.#requested.delete(type);
      this.times.set(type, time);
      const done = (text: string) => {
        this.texts.set(type, text);
        this.#cacheSet(type, time, text);
        this.#loaders.get(type)?.(text);
      };
      if (size === 0 || data.length === 0) done("");
      else void inflate(data).then((bytes) => done(new TextDecoder().decode(bytes.subarray(0, size))), (error: unknown) => this.log?.("account data", error));
    });
  }

  /** A type's reader: called with its text now when it is here, else when it comes. */
  load(type: number, loader: (text: string) => void): void {
    this.#loaders.set(type, loader);
    const text = this.texts.get(type);
    if (text !== undefined) loader(text);
    else this.#fetch(type);
  }

  /** Saves a type's text: kept here and uploaded (0x6b9100). */
  save(type: number, text: string): void {
    this.texts.set(type, text);
    const time = this.serverTime;
    this.serverTime = (this.serverTime + 1) >>> 0;
    this.times.set(type, time);
    this.#cacheSet(type, time, text);
    this.#upload(type, time, text);
  }

  /** The cache's key of a type: the account's, and the character's for its own types. */
  #key(type: number): string | undefined {
    if (!this.account) return undefined;
    if ((CHARACTER_TYPES & (1 << type)) === 0) return `wotlk.accountData.${this.account}.${type}`;
    return this.character === undefined ? undefined : `wotlk.accountData.${this.account}.${this.character}.${type}`;
  }

  #cacheSet(type: number, time: number, text: string): void {
    const key = this.#key(type);
    if (key) this.cache?.set(key, { time, text });
  }

  /**
   * A type's text for a reader (0x6b94c0's comparison): the cache newer, it is used and uploaded; the
   * server newer, it is asked for (0x6b92c0); equal, the cache's.
   */
  #fetch(type: number): void {
    if (this.texts.has(type) || this.#requested.has(type)) return;
    const key = this.#key(type);
    const local = key ? this.cache?.get(key) : undefined;
    const server = this.times.get(type) ?? 0;
    if (local && local.time >= server) {
      this.texts.set(type, local.text);
      this.#loaders.get(type)?.(local.text);
      if (local.time > server) this.#upload(type, local.time, local.text);
      return;
    }
    if (server === 0) return;
    this.#requested.add(type);
    this.#session.send(OPCODES.CMSG_REQUEST_ACCOUNT_DATA, new PacketWriter().u32(type).toUint8Array());
  }

  /** CMSG_UPDATE_ACCOUNT_DATA (0x6b9100) with a given time. */
  #upload(type: number, time: number, text: string): void {
    const bytes = new TextEncoder().encode(text);
    const send = (data: Uint8Array) => this.#session.send(OPCODES.CMSG_UPDATE_ACCOUNT_DATA,
      new PacketWriter().u32(type).u32(time).u32(bytes.length).bytes(data).toUint8Array());
    if (bytes.length === 0) send(new Uint8Array());
    else void deflate(bytes).then(send, (error: unknown) => this.log?.("account data upload", error));
  }
}

const stores = new WeakMap<object, AccountData>();

/** The account data of a world connection, made on first use (the glue screens make it at connect). */
export function accountDataOf(session: AccountDataSession): AccountData {
  let store = stores.get(session);
  if (!store) stores.set(session, (store = new AccountData(session, browserAccountDataCache())));
  return store;
}
