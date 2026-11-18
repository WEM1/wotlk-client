// The global Lua environment the 3.3.5a client adds to standard Lua 5.1 for every interface
// (GlueXML and FrameXML): short aliases of the string/table/math libraries, WoW's string helpers,
// trigonometry in degrees, and the secure-call and error-handler functions. No interface text here.

import type { UiRuntime } from "./UiRuntime.ts";

const PRELUDE = String.raw`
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

function wipe(t) for k in pairs(t) do t[k] = nil end return t end
table.wipe = wipe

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

local errorHandler = function(message) __ReportError(tostring(message)) end
function seterrorhandler(f) errorHandler = f end
function geterrorhandler() return errorHandler end
function debugstack(start, top, bottom) return debug.traceback("", (start or 1) + 1) end
`;

/** Installs the client's global helpers into the interface's Lua state. */
export function installLuaEnvironment(runtime: UiRuntime, now: () => number = () => performance.now() / 1000): void {
  runtime.setGlobalFunction("__ReportError", (vm) => {
    runtime.report(vm.toString(1) ?? "error");
    return 0;
  });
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
}
