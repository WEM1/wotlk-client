// Development: what an automated check (or an AI agent) reads from a running interface. No DOM here,
// so the same functions work in the browser (src/browser/Automation.ts) and in Node tests.
//
// - runLua: runs Lua in the interface's state, as an expression or as statements; answers the
//   results as JSON values (widgets as {"$object": type, "name": ...}) and what it printed. print is
//   captured during the call and does not reach the chat frame.
// - frames / texts: the visible frames and font strings with their rectangles in screen units (the
//   768-unit-high interface space, origin bottom left), names and plain text.
// - findTarget: a frame by its global name, or by a visible text, as a user would point at it.

import { LuaType } from "../lua/Lua.ts";
import { parseText } from "../render/Text.ts";
import type { Layout } from "../ui/Layout.ts";
import { FontString, Frame, type Region } from "../ui/objects.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

export interface Box { left: number; bottom: number; width: number; height: number }
export interface LuaResult { ok: boolean; values?: unknown[]; error?: string; printed: string[] }
export interface FrameInfo {
  name: string | undefined;
  type: string;
  rect: Box | undefined;
  strata: string;
  level: number;
  mouse: boolean;
  /** The plain text of the frame's own font strings, if any. */
  text: string | undefined;
  /** Button state: disabled or checked. */
  disabled?: boolean;
  checked?: boolean;
}
export interface TextInfo { text: string; rect: Box | undefined; owner: string | undefined }

const LUA_AGENT = String.raw`
local type, tostring, pairs, select, concat, format, gsub, byte = type, tostring, pairs, select, table.concat, string.format, string.gsub, string.byte
local function quote(s)
  s = gsub(s, '[%c"\\]', function(c)
    if c == '"' then return '\\"' elseif c == "\\" then return "\\\\" elseif c == "\n" then return "\\n" end
    return format("\\u%04x", byte(c))
  end)
  return '"' .. s .. '"'
end
local function encode(v, depth, seen)
  local t = type(v)
  if t == "nil" then return "null" end
  if t == "boolean" then return tostring(v) end
  if t == "number" then
    if v ~= v or v == math.huge or v == -math.huge then return quote(tostring(v)) end
    return format("%.14g", v)
  end
  if t == "string" then return quote(v) end
  if t == "table" then
    if type(v.GetObjectType) == "function" then
      local okType, kind = pcall(v.GetObjectType, v)
      local okName, name = pcall(v.GetName, v)
      return '{"$object":' .. quote(okType and tostring(kind) or "?") .. ',"name":' .. ((okName and name) and quote(tostring(name)) or "null") .. "}"
    end
    if seen[v] or depth <= 0 then return quote("<table>") end
    seen[v] = true
    local parts, n, count = {}, #v, 0
    for _ in pairs(v) do count = count + 1 end
    if n > 0 and count == n then
      for i = 1, n do parts[i] = encode(v[i], depth - 1, seen) end
      seen[v] = nil
      return "[" .. concat(parts, ",") .. "]"
    end
    for k, x in pairs(v) do
      if #parts >= 200 then parts[#parts + 1] = '"...":true' break end
      parts[#parts + 1] = quote(tostring(k)) .. ":" .. encode(x, depth - 1, seen)
    end
    seen[v] = nil
    return "{" .. concat(parts, ",") .. "}"
  end
  return quote("<" .. t .. ">")
end
local function pack(...) return { n = select("#", ...), ... } end
local function trace(message) return debug and debug.traceback and debug.traceback(tostring(message), 2) or tostring(message) end
function __AGENT_RUN(source)
  local chunk, asExpression = loadstring("return " .. source, "=agent")
  local asStatements
  if not chunk then chunk, asStatements = loadstring(source, "=agent") end
  local printed = {}
  if not chunk then
    local problem = "as an expression: " .. tostring(asExpression) .. "; as statements: " .. tostring(asStatements)
    return '{"ok":false,"error":' .. quote(problem) .. ',"printed":[]}'
  end
  local savedPrint = print
  print = function(...)
    local line = {}
    for i = 1, select("#", ...) do line[i] = tostring((select(i, ...))) end
    printed[#printed + 1] = quote(concat(line, " "))
  end
  local result = pack(xpcall(chunk, trace))
  print = savedPrint
  if not result[1] then return '{"ok":false,"error":' .. quote(tostring(result[2])) .. ',"printed":[' .. concat(printed, ",") .. "]}" end
  local values = {}
  for i = 2, result.n do values[i - 1] = encode(result[i], 4, {}) end
  return '{"ok":true,"values":[' .. concat(values, ",") .. '],"printed":[' .. concat(printed, ",") .. "]}"
end
`;

/** Runs Lua source in the interface's state: an expression's values, or statements (`return` for values). */
export function runLua(runtime: UiRuntime, source: string): LuaResult {
  const vm = runtime.lua;
  vm.getGlobal("__AGENT_RUN");
  const installed = vm.type(-1) === LuaType.Function;
  vm.pop(1);
  if (!installed) vm.run(LUA_AGENT, "=agent support");
  vm.pushString(source);
  vm.setGlobal("__AGENT_SOURCE");
  vm.run("__AGENT_RESULT = __AGENT_RUN(__AGENT_SOURCE) __AGENT_SOURCE = nil", "=agent");
  vm.getGlobal("__AGENT_RESULT");
  const json = vm.toString(-1) ?? '{"ok":false,"error":"no result","printed":[]}';
  vm.pop(1);
  vm.run("__AGENT_RESULT = nil", "=agent");
  return JSON.parse(json) as LuaResult;
}

/** The text without color codes, textures and hyperlink markup, lines joined with "\n". */
export function plainText(text: string): string {
  return parseText(text).map((line) => line.map((run) => run.text).join("")).join("\n");
}

const round = (box: Box | undefined): Box | undefined => box && {
  left: Math.round(box.left * 10) / 10, bottom: Math.round(box.bottom * 10) / 10,
  width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10,
};

function rectOf(layout: Layout, region: Region): Box | undefined {
  return round(layout.rect(region));
}

function ownText(frame: Frame): string | undefined {
  const parts = frame.regions.filter((region): region is FontString => region instanceof FontString && region.shown && Boolean(region.text))
    .map((region) => plainText(region.text));
  const edit = frame.type === "EditBox" ? (frame.state.get("text") as string | undefined) : undefined;
  if (edit) parts.push(frame.state.get("password") ? "***" : edit);
  return parts.length > 0 ? parts.join(" | ") : undefined;
}

export interface FrameQuery {
  /** Only frames whose name or text contains this (case-insensitive). */
  match?: string;
  /** Hidden frames too. */
  hidden?: boolean;
  /** Unnamed frames without text too. */
  all?: boolean;
  limit?: number;
}

export function frames(runtime: UiRuntime, layout: Layout, query: FrameQuery = {}): FrameInfo[] {
  layout.invalidate();
  const match = query.match?.toLowerCase();
  const out: FrameInfo[] = [];
  for (const frame of runtime.frames) {
    if (!query.hidden && !frame.isVisible()) continue;
    const text = ownText(frame);
    if (!query.all && !frame.name && !text) continue;
    if (match && !(frame.name?.toLowerCase().includes(match) || text?.toLowerCase().includes(match))) continue;
    const info: FrameInfo = {
      name: frame.name, type: frame.type, rect: rectOf(layout, frame), strata: frame.strata, level: frame.level,
      mouse: frame.mouseEnabled, text,
    };
    if (frame.state.get("disabled")) info.disabled = true;
    if (frame.state.get("checked")) info.checked = true;
    out.push(info);
    if (out.length >= (query.limit ?? 300)) break;
  }
  return out;
}

/** Every visible font string with text: what is on the screen in words. */
export function texts(runtime: UiRuntime, layout: Layout): TextInfo[] {
  layout.invalidate();
  const out: TextInfo[] = [];
  for (const frame of runtime.frames) {
    if (!frame.isVisible()) continue;
    for (const region of frame.regions) {
      if (!(region instanceof FontString) || !region.shown || !region.text) continue;
      const text = plainText(region.text).trim();
      if (text) out.push({ text, rect: rectOf(layout, region), owner: region.name ?? frame.name });
    }
  }
  return out;
}

export interface Target { frame: Frame; x: number; y: number }

/**
 * A frame to point at: by global name, else the clickable frame that shows this text (exact match
 * first, then the first that contains it). Answers its centre in screen units.
 */
export function findTarget(runtime: UiRuntime, layout: Layout, target: string): Target | undefined {
  layout.invalidate();
  // The middle of the part that takes the mouse: the frame less its hit rect insets (a party frame
  // takes clicks on its portrait only), as UiRenderer.hitTest measures them.
  const at = (frame: Frame): Target | undefined => {
    const rect = layout.rect(frame);
    if (!rect) return undefined;
    const scale = layout.scaleOf(frame);
    const i = frame.hitRectInsets;
    const left = rect.left + i.left * scale, right = rect.left + rect.width - i.right * scale;
    const bottom = rect.bottom + i.bottom * scale, top = rect.bottom + rect.height - i.top * scale;
    return right > left && top > bottom ? { frame, x: (left + right) / 2, y: (bottom + top) / 2 } : { frame, x: rect.left + rect.width / 2, y: rect.bottom + rect.height / 2 };
  };
  const named = runtime.frames.find((frame) => frame.name === target);
  if (named) return at(named);
  const clickable = (frame: Frame): Frame | undefined => {
    for (let each: Frame | undefined = frame; each; each = each.parent) if (each.mouseEnabled) return each;
    return undefined;
  };
  const wanted = target.toLowerCase();
  for (const exact of [true, false]) {
    for (const frame of runtime.frames) {
      if (!frame.isVisible()) continue;
      const text = ownText(frame)?.toLowerCase();
      if (!text || !(exact ? text === wanted : text.includes(wanted))) continue;
      const owner = clickable(frame);
      if (owner) return at(owner);
    }
  }
  return undefined;
}
