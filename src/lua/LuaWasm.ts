/**
 * Loads `lua51.wasm`: PUC Lua 5.1.5 built for WebAssembly by `tools/lua-wasm/build.mjs` (recorded in
 * `tools/lua-wasm/BUILD.json`).
 *
 * The module is instantiated once, when this file is first imported (a top-level `await`), and every
 * Lua state lives in its one linear memory, so `Lua.ts` above it can stay synchronous. The browser
 * fetches the file from beside this module (Vite ships it as an asset); Node reads it from disk.
 *
 * The module was built against WASI, but the client gives it no files, no environment and no
 * processes: only the clocks, and writes to stdout and stderr (which go to the console). Every other
 * WASI call fails with the matching error number.
 */

export interface LuaWasmExports {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  [name: string]: unknown;
}

/** Size and timings of the load (shown by the load measurement). */
export const luaWasmLoad = { url: "", bytes: 0, compileMs: 0, instantiateMs: 0 };

/** WASI error numbers. */
const WASI = { badFile: 8, notSupported: 52, notCapable: 76 } as const;
/** WASI clock ids: 0 the wall clock; the others (monotonic, process and thread time) use performance.now(). */
const REALTIME_CLOCK = 0;

/** The current views of the module's memory; a `memory.grow` replaces the buffer, so they are renewed. */
const heap = {
  memory: undefined as WebAssembly.Memory | undefined,
  buffer: undefined as ArrayBuffer | undefined,
  bytes: new Uint8Array(0),
  view: new DataView(new ArrayBuffer(0)),
};

function refresh(): void {
  const current = heap.memory!.buffer as ArrayBuffer;
  if (current === heap.buffer) return;
  heap.buffer = current;
  heap.bytes = new Uint8Array(current);
  heap.view = new DataView(current);
}

/** The module's memory as bytes (valid until the next call into Lua that may grow it). */
export function luaHeap(): Uint8Array {
  refresh();
  return heap.bytes;
}

/** The module's memory as a DataView (same lifetime as {@link luaHeap}). */
export function luaView(): DataView {
  refresh();
  return heap.view;
}

/** Answers the C side's calls into JavaScript: (state, function index) → number of results, or −1. */
let dispatchHostCall: (state: number, index: number) => number = () => {
  throw new Error("lua51.wasm: no host-call dispatcher installed");
};

/** Installs the host-call dispatcher (Lua.ts does, once). */
export function setLuaHostCall(dispatch: (state: number, index: number) => number): void {
  dispatchHostCall = dispatch;
}

const consoleText = new TextDecoder();

function wasiImports(): Record<string, (...args: never[]) => number> {
  const fail = (code: number) => () => code;
  return {
    environ_get: () => 0,
    environ_sizes_get: (countAt: number, bytesAt: number) => {
      const view = luaView();
      view.setUint32(countAt, 0, true);
      view.setUint32(bytesAt, 0, true);
      return 0;
    },
    clock_time_get: (clock: number, _precision: bigint, resultAt: number) => {
      const nanoseconds = clock === REALTIME_CLOCK ? BigInt(Date.now()) * 1_000_000n : BigInt(Math.round(performance.now() * 1_000_000));
      luaView().setBigUint64(resultAt, nanoseconds, true);
      return 0;
    },
    fd_fdstat_get: (fd: number, statAt: number) => {
      if (fd > 2) return WASI.badFile;
      // filetype (character device), flags, then the rights: all set, so stdio may be written.
      luaHeap().fill(0, statAt, statAt + 24);
      const view = luaView();
      view.setUint8(statAt, 2);
      view.setBigUint64(statAt + 8, 0xffff_ffffn, true);
      view.setBigUint64(statAt + 16, 0xffff_ffffn, true);
      return 0;
    },
    fd_write: (fd: number, vectorsAt: number, vectorCount: number, writtenAt: number) => {
      const view = luaView();
      const bytes = luaHeap();
      const parts: string[] = [];
      let written = 0;
      for (let index = 0; index < vectorCount; index++) {
        const start = view.getUint32(vectorsAt + 8 * index, true);
        const length = view.getUint32(vectorsAt + 8 * index + 4, true);
        parts.push(consoleText.decode(bytes.subarray(start, start + length)));
        written += length;
      }
      const print = fd === 2 ? console.error : console.log;
      print(`[lua51.wasm] ${parts.join("")}`);
      view.setUint32(writtenAt, written, true);
      return 0;
    },
    fd_close: fail(WASI.badFile),
    fd_prestat_get: fail(WASI.badFile),
    fd_prestat_dir_name: fail(WASI.badFile),
    fd_read: fail(WASI.badFile),
    fd_renumber: fail(WASI.badFile),
    fd_seek: fail(WASI.badFile),
    fd_fdstat_set_flags: fail(WASI.notSupported),
    path_open: fail(WASI.notCapable),
    proc_exit: (code: number) => { throw new Error(`lua51.wasm called proc_exit(${code}) (Lua panic)`); },
  };
}

/** The module's bytes: from disk under Node (a file: URL), else over HTTP. */
async function readModule(url: URL): Promise<Uint8Array> {
  if (url.protocol !== "file:") {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`lua51.wasm: ${response.status} for ${url.href}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  const node = (globalThis as { process?: { getBuiltinModule?: (name: string) => unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { readFileSync(path: URL): Uint8Array } | undefined;
  if (!fs) throw new Error("lua51.wasm: a file: URL outside Node");
  return fs.readFileSync(url);
}

async function load(): Promise<LuaWasmExports> {
  const url = new URL("./lua51.wasm", import.meta.url);
  const source = await readModule(url);
  Object.assign(luaWasmLoad, { url: url.href, bytes: source.byteLength });
  const compileStart = performance.now();
  const compiled = await WebAssembly.compile(source as BufferSource);
  const instantiateStart = performance.now();
  luaWasmLoad.compileMs = instantiateStart - compileStart;
  const instance = await WebAssembly.instantiate(compiled, {
    env: {
      wl_host_call: (state: number, index: number) => dispatchHostCall(state, index),
      // The local time zone's offset from UTC, in seconds, at a given time (for os.date).
      wl_tz_offset: (seconds: number) => -60 * new Date(seconds * 1000).getTimezoneOffset(),
    },
    wasi_snapshot_preview1: wasiImports(),
  });
  const exports = instance.exports as unknown as LuaWasmExports;
  heap.memory = exports.memory;
  refresh();
  exports._initialize();
  luaWasmLoad.instantiateMs = performance.now() - instantiateStart;
  return exports;
}

/** The module's exports: every Lua C API call goes through these. */
export const luaWasm: LuaWasmExports = await load();
