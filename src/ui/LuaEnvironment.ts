// The global Lua environment the 3.3.5a client adds to standard Lua 5.1 for every interface
// (GlueXML and FrameXML): short aliases of the string/table/math libraries, WoW's string helpers,
// trigonometry in degrees, and the secure-call and error-handler functions. No interface text here.

import type { UiRuntime } from "./UiRuntime.ts";

const PRELUDE = String.raw`
-- The client's string.format also takes positional arguments ("%2$s %1$s"), which localized
-- strings use to reorder words. Formats without them go to the original unchanged.
do
  local native, unpack, tonumber, concat = string.format, unpack, tonumber, table.concat
  local function format(pattern, ...)
    if type(pattern) ~= "string" or not pattern:find("%%%d+%$") then return native(pattern, ...) end
    local args = { ... }
    local pieces, values, count, sequential, at = {}, {}, 0, 0, 1
    while true do
      local start = pattern:find("%", at, true)
      if not start then pieces[#pieces + 1] = pattern:sub(at) break end
      pieces[#pieces + 1] = pattern:sub(at, start - 1)
      if pattern:sub(start + 1, start + 1) == "%" then
        pieces[#pieces + 1] = "%%"
        at = start + 2
      else
        local position, after = pattern:match("^(%d+)%$()", start + 1)
        local spec, stop = pattern:match("^([-+ #0]*%d*%.?%d*%a)()", after or start + 1)
        if not spec then error("invalid format string: " .. pattern, 2) end
        sequential = sequential + 1
        count = count + 1
        values[count] = args[position and tonumber(position) or sequential]
        pieces[#pieces + 1] = "%" .. spec
        at = stop
      end
    end
    return native(concat(pieces), unpack(values, 1, count))
  end
  string.format = format
end

-- RunScript(code) (/run, /script): the code runs as a chunk of its own in the global environment.
function RunScript(code)
  local chunk, message = loadstring(code, code)
  if not chunk then error(message, 0) end
  return chunk()
end

-- Library aliases the client registers as globals.
abs, ceil, floor, max, min, sqrt, exp, log, log10, frexp, ldexp =
  math.abs, math.ceil, math.floor, math.max, math.min, math.sqrt, math.exp, math.log, math.log10, math.frexp, math.ldexp
mod = math.fmod
random = math.random
format, gsub, gmatch, strbyte, strchar, strfind, strlen, strlower, strmatch, strrep, strrev, strsub, strupper =
  string.format, string.gsub, string.gmatch, string.byte, string.char, string.find, string.len, string.lower,
  string.match, string.rep, string.reverse, string.sub, string.upper
tinsert, tremove, sort, getn, foreach, foreachi = table.insert, table.remove, table.sort, table.getn, table.foreach, table.foreachi

-- Trigonometry in degrees, as the client's globals (math.* stays in radians).
local rad, deg = math.rad, math.deg
function sin(x) return math.sin(rad(x)) end
function cos(x) return math.cos(rad(x)) end
function tan(x) return math.tan(rad(x)) end
function asin(x) return deg(math.asin(x)) end
function acos(x) return deg(math.acos(x)) end
function atan(x) return deg(math.atan(x)) end
function atan2(y, x) return deg(math.atan2(y, x)) end
deg, rad = math.deg, math.rad
PI = math.pi

-- The time functions of the os library, which the client exposes as globals (os itself is not).
time, date, difftime = os.time, os.date, os.difftime

function wipe(t) for k in pairs(t) do t[k] = nil end return t end
table.wipe = wipe

-- getglobal (Wow.exe 0x816910): lua_isstring on the name (a number counts), then lua_getfield on the
-- globals table, so the key is the name as a string; anything else gives nil.
-- setglobal (0x8168d0): luaL_checkstring on the name, lua_settop(2), lua_setfield on the globals.
do
  local type, tostring, error, select = type, tostring, error, select
  local G = _G
  function getglobal(name)
    local kind = type(name)
    if kind ~= "string" and kind ~= "number" then return nil end
    return G[tostring(name)]
  end
  function setglobal(...)
    local name, value = ...
    local kind = type(name)
    if kind ~= "string" and kind ~= "number" then
      error("bad argument #1 to 'setglobal' (string expected, got " .. (select("#", ...) == 0 and "no value" or kind) .. ")", 2)
    end
    G[tostring(name)] = value
  end
end

function strtrim(s, chars)
  chars = chars and ("[" .. chars:gsub("[%]%^%-%%]", "%%%0") .. "]") or "%s"
  return (s:gsub("^" .. chars .. "+", ""):gsub(chars .. "+$", ""))
end
string.trim = strtrim

function strsplit(delimiter, s, limit)
  local pieces, start, count = {}, 1, 0
  local set = "[" .. delimiter:gsub("[%]%^%-%%]", "%%%0") .. "]"
  while true do
    count = count + 1
    if limit and count >= limit then pieces[#pieces + 1] = s:sub(start) break end
    local first, last = s:find(set, start)
    if not first then pieces[#pieces + 1] = s:sub(start) break end
    pieces[#pieces + 1] = s:sub(start, first - 1)
    start = last + 1
  end
  return unpack(pieces)
end
string.split = strsplit

function strjoin(delimiter, ...) return table.concat({ ... }, delimiter) end
string.join = strjoin
function strconcat(...) return table.concat({ ... }) end
-- strlenutf8(s): the number of UTF-8 characters (continuation bytes 0x80-0xBF are not counted).
function strlenutf8(s)
  local count, byte = 0, string.byte
  for i = 1, #s do
    local b = byte(s, i)
    if b < 128 or b >= 192 then count = count + 1 end
  end
  return count
end
function tostringall(...)
  local n = select("#", ...)
  if n == 0 then return end
  local t = { ... }
  for i = 1, n do t[i] = tostring(t[i]) end
  return unpack(t, 1, n)
end

-- Interface code runs as secure code here: there is no tainting add-on code in Milestone 1.
function issecure() return 1 end
function issecurevariable() return 1, nil end
function forceinsecure() end
function securecall(f, ...)
  if type(f) == "string" then f = _G[f] end
  return f(...)
end
function hooksecurefunc(tableOrName, nameOrHook, hook)
  local t, name = _G, tableOrName
  if type(tableOrName) == "table" then t, name = tableOrName, nameOrHook else hook = nameOrHook end
  local original = t[name]
  t[name] = function(...)
    local results = { original(...) }
    hook(...)
    return unpack(results)
  end
end

local defaultErrorHandler = function(message) __ReportError(tostring(message)) end
local errorHandler = defaultErrorHandler
function seterrorhandler(f) errorHandler = f end
function geterrorhandler() return errorHandler end
-- Interface errors reach the handler as FrameScript_HandleError (Wow.exe 0x819730) passes them.
-- This client also reports each one with its traceback, whatever the handler.
function __CallErrorHandler(message, full)
  __ReportError(full)
  if errorHandler ~= defaultErrorHandler then errorHandler(message) end
end
-- FrameScript_HandleError itself: Wow.exe 0x819BB0 installs it as the lua_pcall error function of
-- interface code, so it runs before the stack unwinds and the handler can read debugstack. A
-- non-string error becomes "UNKNOWN ERROR". The runtime keeps it in the registry (Lua.pcall).
function __FrameScriptError(message)
  if type(message) ~= "string" and type(message) ~= "number" then message = "UNKNOWN ERROR" end
  message = tostring(message)
  local full = debug.traceback(message, 2)
  __CallErrorHandler(message, full)
  return full
end
-- debuginfo and debugload (Wow.exe registers both at 0x8E5250, a shared stub that returns 0 values).
function debuginfo() end
function debugload() end
function debugstack(start, top, bottom) return debug.traceback("", (start or 1) + 1) end
`;

/** Installs the client's global helpers into the interface's Lua state. */
export function installLuaEnvironment(runtime: UiRuntime, now: () => number = () => performance.now() / 1000): void {
  runtime.setGlobalFunction("__ReportError", (vm) => {
    runtime.report(vm.toString(1) ?? "error");
    return 0;
  });
  runtime.clock = now;
  runtime.setGlobalFunction("GetTime", (vm) => {
    vm.pushNumber(now());
    return 1;
  });
  runtime.setGlobalFunction("debugprofilestart", () => 0);
  runtime.setGlobalFunction("debugprofilestop", (vm) => {
    vm.pushNumber(performance.now());
    return 1;
  });
  runtime.lua.run(PRELUDE, "=client environment");
  const lua = runtime.lua;
  lua.getGlobal("__FrameScriptError");
  lua.setFrameScriptErrorFunction();
  lua.pushNil();
  lua.setGlobal("__FrameScriptError");   // only the registry holds it, as Wow.exe keeps its C function
}
