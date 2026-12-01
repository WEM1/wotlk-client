// A Lua 5.1 state over lua51.wasm, with the small API the interface runtime uses.
//
// New code over the old project's C side (tools/lua-wasm/wow_lua.c). The stack discipline is Lua's
// own: a host function reads its arguments with `arg*`, pushes its results with `push*`, and returns
// how many it pushed. Errors raised from a host function (`raise`) leave the message on the stack and
// unwind through `wl_tramp` in C, so a Lua error never crosses JavaScript frames.

import { luaHeap, luaView, luaWasm, setLuaHostCall } from "./LuaWasm.ts";

interface Exports {
  wl_scratch(): number; wl_scratch_size(): number; wl_names(): number; wl_names_size(): number; wl_lenptr(): number;
  wl_malloc(size: number): number; wl_free(pointer: number): void;
  wl_newstate(): number; wl_openlibs(L: number): void; wl_restore_env(L: number): void; wl_mainthread(L: number): number;
  lua_close(L: number): void;
  lua_gettop(L: number): number; lua_settop(L: number, index: number): void; lua_pushvalue(L: number, index: number): void;
  lua_remove(L: number, index: number): void; lua_insert(L: number, index: number): void;
  lua_type(L: number, index: number): number; lua_isnumber(L: number, index: number): number;
  lua_tonumber(L: number, index: number): number; lua_toboolean(L: number, index: number): number;
  wl_tolstring(L: number, index: number): number; lua_objlen(L: number, index: number): number;
  lua_topointer(L: number, index: number): number; lua_touserdata(L: number, index: number): number;
  lua_pushnil(L: number): void; lua_pushnumber(L: number, n: number): void;
  lua_pushlstring(L: number, s: number, length: number): void; lua_pushboolean(L: number, b: number): void;
  lua_createtable(L: number, narr: number, nrec: number): void; lua_newuserdata(L: number, size: number): number;
  lua_getmetatable(L: number, index: number): number; lua_setmetatable(L: number, index: number): number;
  wl_gettable(L: number, index: number): number; wl_getfield(L: number, index: number, key: number): number;
  wl_rawget(L: number, index: number): number; wl_rawgeti(L: number, index: number, n: number): number;
  wl_getglobal(L: number, key: number): number;
  lua_settable(L: number, index: number): void; lua_setfield(L: number, index: number, key: number): void;
  lua_rawset(L: number, index: number): void; lua_rawseti(L: number, index: number, n: number): void;
  wl_setglobal(L: number, key: number): void;
  lua_next(L: number, index: number): number;
  lua_pcall(L: number, nargs: number, nresults: number, errfunc: number): number;
  wl_loadbuffer(L: number, buffer: number, length: number, name: number): number;
  luaL_ref(L: number, t: number): number; luaL_unref(L: number, t: number, ref: number): void;
  lua_gc(L: number, what: number, data: number): number;
  wl_push_error(L: number, message: number, length: number): void;
  wl_push_traceback_handler(L: number): void;
  wl_pushjsfunction(L: number, index: number): void;
}

const x = luaWasm as unknown as Exports;
const SCRATCH = x.wl_scratch();
const SCRATCH_SIZE = x.wl_scratch_size();
const NAMES = x.wl_names();
const NAMES_SIZE = x.wl_names_size();
const LEN_PTR = x.wl_lenptr();

export const REGISTRY = -10000;
export const GLOBALS = -10002;
export const LuaType = Object.freeze({ None: -1, Nil: 0, Boolean: 1, LightUserdata: 2, Number: 3, String: 4, Table: 5, Function: 6, Userdata: 7, Thread: 8 } as const);
export type LuaType = (typeof LuaType)[keyof typeof LuaType];
const TYPE_NAMES = ["no value", "nil", "boolean", "userdata", "number", "string", "table", "function", "userdata", "thread"];
export function luaTypeName(type: number): string {
  return TYPE_NAMES[type + 1] ?? "?";
}

const encoder = new TextEncoder();
// The client's files are UTF-8; malformed bytes become U+FFFD rather than an exception.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** A Lua error: the message (with Lua's `chunk:line:` prefix) and the traceback when there was one. */
export class LuaError extends Error {
  override name = "LuaError";
  /** True when the frame-script error function already reported it and called the add-on's handler. */
  handled = false;
}

/** Thrown by `raise` to unwind a host function; the dispatcher turns it into a Lua error. */
const RAISE = Object.freeze({ toString: () => "Lua error raised from a host function" });

export type HostFunction = (vm: Lua) => number;

// One dispatcher for every state: host functions are registered once, by identity.
const hostFunctions: HostFunction[] = [];
const hostIndex = new Map<HostFunction, number>();
const states = new Map<number, Lua>();
const WASM_EXCEPTION = (WebAssembly as unknown as { Exception?: abstract new (...args: never[]) => unknown }).Exception;

setLuaHostCall((pointer, index) => {
  let vm = states.get(pointer);
  if (vm === undefined) {
    // A coroutine: the same Lua, a different lua_State pointer.
    const main = states.get(x.wl_mainthread(pointer));
    if (!main) throw new Error("lua51.wasm called back for an unknown state");
    vm = main.forThread(pointer);
  }
  try {
    return hostFunctions[index]!(vm);
  } catch (error) {
    if (error === RAISE) return -1;
    if (WASM_EXCEPTION !== undefined && error instanceof WASM_EXCEPTION) throw error;
    // A JavaScript exception in a host function becomes a Lua error with its message.
    vm.pushString(error instanceof Error ? error.message : String(error));
    return -1;
  }
});

/** Copies bytes into the shared scratch area (or a malloc'd block); call `release` after use. */
let mallocked = 0;
function putData(bytes: Uint8Array): number {
  if (bytes.length <= SCRATCH_SIZE) {
    luaHeap().set(bytes, SCRATCH);
    return SCRATCH;
  }
  const pointer = x.wl_malloc(bytes.length);
  luaHeap().set(bytes, pointer);
  mallocked = pointer;
  return pointer;
}
function release(): void {
  if (mallocked !== 0) {
    x.wl_free(mallocked);
    mallocked = 0;
  }
}
/** A NUL-terminated name (field, global, chunk name). */
let nameMallocked = 0;
function putName(name: string): number {
  const bytes = encoder.encode(name);
  let pointer = NAMES;
  if (bytes.length + 1 > NAMES_SIZE) pointer = nameMallocked = x.wl_malloc(bytes.length + 1);
  const heap = luaHeap();
  heap.set(bytes, pointer);
  heap[pointer + bytes.length] = 0;
  return pointer;
}
function releaseName(): void {
  if (nameMallocked !== 0) {
    x.wl_free(nameMallocked);
    nameMallocked = 0;
  }
}

export class Lua {
  /** The lua_State this view works on (the main state, or a coroutine of it). */
  readonly L: number;
  readonly #main: Lua;
  #threads: Map<number, Lua> | undefined;
  #closed = false;
  /** Registry ref of the interface's error function (FrameScript_HandleError, Wow.exe 0x819730). */
  #frameScriptError: number | undefined;

  private constructor(L: number, main?: Lua) {
    this.L = L;
    this.#main = main ?? this;
  }

  /** A fresh state with Lua 5.1's libraries, `setfenv`/`getfenv`/`newproxy` and WoW's `bit` library. */
  static create(): Lua {
    const L = x.wl_newstate();
    if (L === 0) throw new Error("lua_newstate failed");
    const vm = new Lua(L);
    states.set(L, vm);
    x.wl_openlibs(L);
    x.wl_restore_env(L);
    return vm;
  }

  forThread(pointer: number): Lua {
    const threads = (this.#main.#threads ??= new Map());
    let vm = threads.get(pointer);
    if (!vm) threads.set(pointer, (vm = new Lua(pointer, this.#main)));
    return vm;
  }

  close(): void {
    if (this.#main !== this) throw new Error("close the main state, not a coroutine");
    if (this.#closed) return;
    this.#closed = true;
    states.delete(this.L);
    x.lua_close(this.L);
  }

  // ------------------------------------------------------------------ running code

  /** Compiles and runs `source`; a compile or runtime error throws `LuaError` with a traceback.
   *  `frameScript`: interface code, whose runtime errors go through the frame-script error function. */
  run(source: string, chunkName: string, frameScript = false): void {
    this.load(source, chunkName);
    this.pcall(0, 0, frameScript);
  }

  /** Pops the function on top and makes it the error function of `pcall(…, frameScript = true)`. Like
   *  Wow.exe 0x819BB0 does with FrameScript_HandleError, it runs before the stack unwinds. */
  setFrameScriptErrorFunction(): void {
    const main = this.#main;
    if (main.#frameScriptError !== undefined) x.luaL_unref(this.L, REGISTRY, main.#frameScriptError);
    main.#frameScriptError = x.luaL_ref(this.L, REGISTRY);
  }

  /** Compiles `source` and leaves the function on the stack. */
  load(source: string, chunkName: string): void {
    const bytes = encoder.encode(source);
    const data = putData(bytes);
    const status = x.wl_loadbuffer(this.L, data, bytes.length, putName(chunkName));
    releaseName();
    release();
    if (status !== 0) {
      const message = this.toString(-1) ?? "syntax error";
      this.pop(1);
      throw new LuaError(message);
    }
  }

  /** Calls the function below `nargs` arguments with a traceback handler; throws `LuaError` on error.
   *  With `frameScript` (interface code) the frame-script error function is the handler instead, when
   *  one is set: it reports the error and calls the add-on's handler, and the error comes back `handled`. */
  pcall(nargs: number, nresults: number, frameScript = false): void {
    const base = this.top() - nargs;
    const ref = frameScript ? this.#main.#frameScriptError : undefined;
    if (ref !== undefined) x.wl_rawgeti(this.L, REGISTRY, ref);
    else x.wl_push_traceback_handler(this.L);
    x.lua_insert(this.L, base);
    const status = x.lua_pcall(this.L, nargs, nresults, base);
    x.lua_remove(this.L, base);
    if (status !== 0) {
      const message = this.toString(-1) ?? luaTypeName(this.type(-1));
      this.pop(1);
      const error = new LuaError(message);
      error.handled = ref !== undefined && status === 2;   // LUA_ERRRUN: the error function ran
      throw error;
    }
  }

  /** `_G[name] = fn` for a host function. */
  setGlobalFunction(name: string, fn: HostFunction): void {
    this.pushFunction(fn);
    this.setGlobal(name);
  }

  /** Raises a Lua error with `message` from inside a host function (never returns). */
  raise(message: string): never {
    const bytes = encoder.encode(message);
    x.wl_push_error(this.L, putData(bytes), bytes.length);
    release();
    throw RAISE;
  }

  // ------------------------------------------------------------------ the stack

  top(): number { return x.lua_gettop(this.L); }
  setTop(index: number): void { x.lua_settop(this.L, index); }
  pop(count: number): void { x.lua_settop(this.L, -count - 1); }
  pushValue(index: number): void { x.lua_pushvalue(this.L, index); }
  remove(index: number): void { x.lua_remove(this.L, index); }
  insert(index: number): void { x.lua_insert(this.L, index); }
  type(index: number): LuaType { return x.lua_type(this.L, index) as LuaType; }
  isNoneOrNil(index: number): boolean { return x.lua_type(this.L, index) <= LuaType.Nil; }

  toNumber(index: number): number | undefined {
    return x.lua_isnumber(this.L, index) !== 0 ? x.lua_tonumber(this.L, index) : undefined;
  }
  toBoolean(index: number): boolean { return x.lua_toboolean(this.L, index) !== 0; }
  /** A string, or a number converted to one (as `lua_tolstring`); `undefined` for any other type. */
  toString(index: number): string | undefined {
    const type = x.lua_type(this.L, index);
    if (type !== LuaType.String && type !== LuaType.Number) return undefined;
    const pointer = x.wl_tolstring(this.L, index);
    if (pointer === 0) return undefined;
    const length = luaView().getUint32(LEN_PTR, true);
    return decoder.decode(luaHeap().subarray(pointer, pointer + length));
  }
  /** An identity for a table, function or userdata (its address), stable while it is alive. */
  toPointer(index: number): number { return x.lua_topointer(this.L, index); }
  length(index: number): number { return x.lua_objlen(this.L, index); }

  pushNil(): void { x.lua_pushnil(this.L); }
  pushNumber(value: number): void { x.lua_pushnumber(this.L, value); }
  pushBoolean(value: boolean): void { x.lua_pushboolean(this.L, value ? 1 : 0); }
  pushString(value: string): void {
    const bytes = encoder.encode(value);
    x.lua_pushlstring(this.L, putData(bytes), bytes.length);
    release();
  }
  pushFunction(fn: HostFunction): void {
    let index = hostIndex.get(fn);
    if (index === undefined) {
      index = hostFunctions.length;
      hostFunctions.push(fn);
      hostIndex.set(fn, index);
    }
    x.wl_pushjsfunction(this.L, index);
  }
  /** Pushes `undefined`/`null` as nil, and booleans, numbers and strings as themselves. */
  push(value: string | number | boolean | null | undefined): void {
    if (value === undefined || value === null) this.pushNil();
    else if (typeof value === "string") this.pushString(value);
    else if (typeof value === "number") this.pushNumber(value);
    else this.pushBoolean(value);
  }

  // ------------------------------------------------------------------ tables and globals

  newTable(arrayHint = 0, recordHint = 0): void { x.lua_createtable(this.L, arrayHint, recordHint); }
  newUserdata(size: number): void { x.lua_newuserdata(this.L, size); }
  getField(index: number, name: string): LuaType {
    const type = x.wl_getfield(this.L, index, putName(name)) as LuaType;
    releaseName();
    return type;
  }
  setField(index: number, name: string): void {
    x.lua_setfield(this.L, index, putName(name));
    releaseName();
  }
  getTable(index: number): LuaType { return x.wl_gettable(this.L, index) as LuaType; }
  setTable(index: number): void { x.lua_settable(this.L, index); }
  rawGet(index: number): LuaType { return x.wl_rawget(this.L, index) as LuaType; }
  rawSet(index: number): void { x.lua_rawset(this.L, index); }
  rawGetI(index: number, n: number): LuaType { return x.wl_rawgeti(this.L, index, n) as LuaType; }
  rawSetI(index: number, n: number): void { x.lua_rawseti(this.L, index, n); }
  next(index: number): boolean { return x.lua_next(this.L, index) !== 0; }
  getMetatable(index: number): boolean { return x.lua_getmetatable(this.L, index) !== 0; }
  setMetatable(index: number): void { x.lua_setmetatable(this.L, index); }
  getGlobal(name: string): LuaType {
    const type = x.wl_getglobal(this.L, putName(name)) as LuaType;
    releaseName();
    return type;
  }
  setGlobal(name: string): void {
    x.wl_setglobal(this.L, putName(name));
    releaseName();
  }

  /** Pops the top value into the registry and answers its reference (`luaL_ref`). */
  ref(): number { return x.luaL_ref(this.L, REGISTRY); }
  pushRef(ref: number): void { x.wl_rawgeti(this.L, REGISTRY, ref); }
  unref(ref: number): void { x.luaL_unref(this.L, REGISTRY, ref); }

  /** Kilobytes of Lua heap (`collectgarbage("count")`). */
  heapKb(): number { return x.lua_gc(this.L, 3, 0) + x.lua_gc(this.L, 4, 0) / 1024; }

  // ------------------------------------------------------------------ host-function arguments

  argNumber(index: number): number {
    const value = this.toNumber(index);
    if (value === undefined) this.raise(`bad argument #${index} (number expected, got ${luaTypeName(this.type(index))})`);
    return value;
  }
  argString(index: number): string {
    const value = this.toString(index);
    if (value === undefined) this.raise(`bad argument #${index} (string expected, got ${luaTypeName(this.type(index))})`);
    return value;
  }
  optNumber(index: number): number | undefined { return this.isNoneOrNil(index) ? undefined : this.argNumber(index); }
  optString(index: number): string | undefined { return this.isNoneOrNil(index) ? undefined : this.argString(index); }
}
