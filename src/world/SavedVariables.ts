// SavedVariables as the native client reads and writes them.
//
// Reading (Wow.exe 0x818C40, FrameScript_LoadVariables): the file is compiled as the chunk
// `@<path>` and run in a fresh table as its environment; then every string key of that table is
// copied into the globals. A variable the file never set keeps what the add-on's own files gave it.
//
// Writing (0x818B50, FrameScript_PrintVariable, and 0x8183A0, PrintVariable; called by 0x5F5620,
// UnloadAddOns): each variable is written as `\r\n<name> = <value>`, the file ends with `\r\n`.
//   nil, true, false; numbers as C's `%.16g`, NaN as `nil --[[ nan ]]`, infinities as `nil --[[ inf ]]`;
//   strings in double quotes with `\"`, `\\`, `\n`, `\r` and `\000` escaped;
//   tables as `{\r\n` … `}`: first the array part 1..#t as `<value>, -- [i]`, then every other key in
//   `next` order as `[<key>] = <value>,` (keys of other types, NaN and infinite keys are skipped with
//   a comment), each line indented by one tab per level; a table met again inside itself is
//   `nil --[[ skipped recursive table ]]`; functions `nil --[[ skipped inline function ]]` (the name
//   lookup `lua_getinfo(">n")` never finds one for a value); other types `nil --[[ skipped <type> ]]`.
//
// Known difference: strings cross into JavaScript as UTF-8, so a string holding bytes that are not
// valid UTF-8 is not written byte for byte.

import { LuaType, luaTypeName, type Lua } from "../lua/Lua.ts";

/** A variable name the client writes: only `[0-9A-Za-z_]` and bytes above 127 (0x5F5620). */
export function writableName(name: string): boolean {
  return name.length > 0 && [...new TextEncoder().encode(name)].every((byte) =>
    byte >= 0x80 || (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x5f);
}

/** C's `printf("%.16g", value)` for a finite number. */
export function formatG16(value: number): string {
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
  const exponential = value.toExponential(15);
  const exponent = Number(exponential.slice(exponential.indexOf("e") + 1));
  if (exponent < -4 || exponent >= 16) {
    const [mantissa, power] = exponential.split("e") as [string, string];
    const trimmed = mantissa.includes(".") ? mantissa.replace(/0+$/, "").replace(/\.$/, "") : mantissa;
    const sign = power.startsWith("-") ? "-" : "+";
    const digits = power.replace(/^[+-]/, "").padStart(2, "0");
    return `${trimmed}e${sign}${digits}`;
  }
  const fixed = value.toFixed(Math.max(0, 15 - exponent));
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

function quote(text: string): string {
  let out = "\"";
  for (const char of text) {
    if (char === "\0") out += "\\000";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\"" || char === "\\") out += `\\${char}`;
    else out += char;
  }
  return `${out}"`;
}

/** The value at `index` as PrintVariable writes it; `depth` 1 for a variable's own value. */
function printValue(lua: Lua, index: number, depth: number, open: Set<number>): string {
  const at = index < 0 ? lua.top() + index + 1 : index;
  switch (lua.type(at)) {
    case LuaType.Nil: return "nil";
    case LuaType.Boolean: return lua.toBoolean(at) ? "true" : "false";
    case LuaType.Number: {
      const value = lua.toNumber(at)!;
      if (Number.isNaN(value)) return "nil --[[ nan ]]";
      if (!Number.isFinite(value)) return "nil --[[ inf ]]";
      return formatG16(value);
    }
    case LuaType.String: return quote(lua.toString(at)!);
    case LuaType.Table: {
      const identity = lua.toPointer(at);
      if (open.has(identity)) return "nil --[[ skipped recursive table ]]";
      open.add(identity);
      const indent = "\t".repeat(depth);
      let out = "{\r\n";
      const count = lua.length(at);
      for (let i = 1; i <= count; i++) {
        lua.rawGetI(at, i);
        out += `${indent}${printValue(lua, -1, depth + 1, open)}, -- [${i}]\r\n`;
        lua.pop(1);
      }
      lua.pushNil();
      while (lua.next(at)) {
        const keyType = lua.type(-2);
        if (keyType === LuaType.Number) {
          const key = lua.toNumber(-2)!;
          if (Number.isNaN(key)) { out += `${indent}--[[ skipped entry with nan key ]]\r\n`; lua.pop(1); continue; }
          if (!Number.isFinite(key)) { out += `${indent}--[[ skipped entry with inf key ]]\r\n`; lua.pop(1); continue; }
          if (count > 0 && key > 0 && key <= count && Number.isInteger(key)) { lua.pop(1); continue; }
        } else if (keyType !== LuaType.Boolean && keyType !== LuaType.String) {
          out += `${indent}--[[ skipped entry with ${luaTypeName(keyType)} key ]]\r\n`;
          lua.pop(1);
          continue;
        }
        // The key is printed from a copy, so that a number key's conversion cannot disturb `next`.
        lua.pushValue(-2);
        const key = printValue(lua, -1, depth + 1, open);
        lua.pop(1);
        out += `${indent}[${key}] = ${printValue(lua, -1, depth + 1, open)},\r\n`;
        lua.pop(1);
      }
      open.delete(identity);
      return `${out}${"\t".repeat(depth - 1)}}`;
    }
    case LuaType.Function: return "nil --[[ skipped inline function ]]";
    default: return `nil --[[ skipped ${luaTypeName(lua.type(at))} ]]`;
  }
}

/** The text of one SavedVariables file for these globals (names the client would not write are left out). */
export function writeSavedVariables(lua: Lua, names: readonly string[]): string {
  let out = "";
  for (const name of names) {
    if (!writableName(name)) continue;
    lua.pushString(name);
    lua.rawGet(LUA_GLOBALSINDEX);
    out += `\r\n${name} = ${printValue(lua, -1, 1, new Set())}`;
    lua.pop(1);
  }
  return `${out}\r\n`;
}

/** Lua 5.1's pseudo-index of the globals table. */
const LUA_GLOBALSINDEX = -10002;

/**
 * Runs a SavedVariables file and copies the string keys it set into the globals. Throws the Lua
 * error of a file that does not compile or fails (the client then copies nothing).
 */
export function readSavedVariables(lua: Lua, text: string, chunkName: string): void {
  const top = lua.top();
  try {
    lua.load(text, chunkName);
    lua.newTable();
    lua.pushValue(-1);
    lua.insert(-3); // env, chunk, env
    lua.getGlobal("setfenv");
    lua.insert(-3); // env, setfenv, chunk, env
    lua.pcall(2, 1); // env, chunk
    lua.pcall(0, 0); // env
    lua.pushNil();
    while (lua.next(-2)) {
      if (lua.type(-2) === LuaType.String) {
        lua.pushValue(-2);
        lua.insert(-2);
        lua.rawSet(LUA_GLOBALSINDEX);
      } else {
        lua.pop(1);
      }
    }
  } finally {
    lua.setTop(top);
  }
}
