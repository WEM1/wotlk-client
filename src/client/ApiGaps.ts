// Development: which engine functions the client's own interface calls that this client does not
// provide yet. Reads the interface's Lua and XML as loaded (UiLoader.sources) and compares:
//
// - global calls `Name(` with the functions in the Lua state, leaving out what the interface itself
//   defines anywhere in its files (load-on-demand parts define theirs later);
// - method calls `:Name(` with the methods of the widget types, leaving out methods the interface
//   defines on its own tables (`function Frame:Name(`, `x.Name = function`).
//
// A static scan: a name it reports is called somewhere, not necessarily on the path a player takes.
// The count of call sites gives the order to work in.

import { runLua } from "./Inspect.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

export interface Gap { name: string; uses: number; files: string[] }
export interface GapReport { globals: Gap[]; methods: Gap[]; files: number; uses: { globals: Record<string, number>; methods: Record<string, number> } }

const GLOBAL_CALL = /(?<![\w.:'"])([A-Z][A-Za-z0-9_]*)\s*\(/g;
const METHOD_CALL = /:([A-Z][A-Za-z0-9_]*)\s*\(/g;
const DEFINED_GLOBAL = /(?:^|[^\w.:])function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(|(?:^|[\s;(])([A-Z][A-Za-z0-9_]*)\s*=\s*(?!=)/gm;
const DEFINED_METHOD = /function\s+[\w.]+[:.]([A-Za-z_][A-Za-z0-9_]*)\s*\(|\.([A-Za-z_][A-Za-z0-9_]*)\s*=\s*function\b|\b([A-Z][A-Za-z0-9_]*)\s*=\s*function\b/g;
const LOCAL_NAMES = /\blocal\s+(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)/g;

/** Comments and strings out, so names in them are not taken for calls. */
function code(text: string): string {
  return text
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\[(=*)\[[\s\S]*?\]\1\]/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
}

/** The Lua of an XML file: its script elements' bodies and its script attributes. */
function xmlScripts(text: string): string {
  const bodies: string[] = [];
  for (const match of text.matchAll(/<(On\w+|Script)[^>]*>([\s\S]*?)<\/\1>/g)) bodies.push(match[2]!.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  for (const match of text.matchAll(/\b(?:function|method)\s*=\s*"([^"]+)"/g)) bodies.push(`${match[1]}()`);
  return bodies.join("\n");
}

export function apiGaps(runtime: UiRuntime, sources: ReadonlyMap<string, string>): GapReport {
  const globals = new Map<string, Gap>();
  const methods = new Map<string, Gap>();
  const definedGlobals = new Set<string>();
  const definedMethods = new Set<string>();
  const count = (table: Map<string, Gap>, name: string, file: string) => {
    let gap = table.get(name);
    if (!gap) table.set(name, (gap = { name, uses: 0, files: [] }));
    gap.uses++;
    if (gap.files.length < 3 && !gap.files.includes(file)) gap.files.push(file);
  };
  let files = 0;
  for (const [path, text] of sources) {
    const lua = path.endsWith(".lua") ? code(text) : path.endsWith(".xml") ? code(xmlScripts(text)) : undefined;
    if (lua === undefined) continue;
    files++;
    const locals = new Set<string>();
    for (const match of lua.matchAll(LOCAL_NAMES)) for (const name of match[1]!.split(",")) locals.add(name.trim());
    for (const match of lua.matchAll(DEFINED_GLOBAL)) definedGlobals.add((match[1] ?? match[2])!);
    for (const match of lua.matchAll(DEFINED_METHOD)) definedMethods.add((match[1] ?? match[2] ?? match[3])!);
    const before = (index: number) => lua.slice(Math.max(0, index - 9), index);
    for (const match of lua.matchAll(GLOBAL_CALL)) {
      if (/function\s*$/.test(before(match.index))) continue;
      if (!locals.has(match[1]!)) count(globals, match[1]!, path);
    }
    for (const match of lua.matchAll(METHOD_CALL)) {
      if (/function\s+[\w.]*$/.test(lua.slice(Math.max(0, match.index - 60), match.index))) continue;
      count(methods, match[1]!, path);
    }
  }

  // Which of the called globals the Lua state has as functions (or callable tables).
  const candidates = [...globals.keys()].filter((name) => !definedGlobals.has(name));
  runtime.lua.pushString(candidates.join("\n"));
  runtime.lua.setGlobal("__AGENT_NAMES");
  const present = runLua(runtime, `local found = {}
    for name in string.gmatch(__AGENT_NAMES, "[^\\n]+") do
      local value = _G[name]
      if type(value) == "function" or (type(value) == "table" and getmetatable(value) and getmetatable(value).__call) then found[#found + 1] = name end
    end
    __AGENT_NAMES = nil
    return table.concat(found, "\\n")`);
  // A global whose only body raises "not implemented" (ClientApi.ts) is still missing.
  const have = new Set(String(present.values?.[0] ?? "").split("\n").filter((name) => !runtime.notImplemented.has(name)));
  const known = runtime.methodNames();
  const sorted = (gaps: Gap[]) => gaps.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
  return {
    files,
    uses: {
      globals: Object.fromEntries([...globals.values()].filter((gap) => !definedGlobals.has(gap.name)).map((gap) => [gap.name, gap.uses])),
      methods: Object.fromEntries([...methods.values()].filter((gap) => !definedMethods.has(gap.name)).map((gap) => [gap.name, gap.uses])),
    },
    globals: sorted(candidates.filter((name) => !have.has(name)).map((name) => globals.get(name)!)),
    methods: sorted([...methods.values()].filter((gap) => !known.has(gap.name) && !definedMethods.has(gap.name))),
  };
}
