// The reverse-engineering ledger: every Lua function and widget method Wow.exe registers
// (tools/re/wow-api.json, from tools/re/api-inventory.py) against what this client has.
//
// For each entry: "missing" (no such global or method here), "stub" (registered here with one of the
// placeholder bodies nil / nothing / zero), "built" (implemented), "traced" (implemented and its
// Wow.exe address is cited in src/). Globals are checked in the running page's Lua (the world's for
// world tables, the login screen's for GlueXML tables, whichever the page is on), methods on a fresh
// object of the table's widget type. Writes docs/RE-LEDGER.md.
//
// Usage: node tools/api-ledger.ts [--screen world|glue]   (the page must be on that screen)

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadGatewayConfig } from "../src/gateway/config.ts";

interface Table { table: string; entries: [string, string][] }
const tables = JSON.parse(readFileSync("tools/re/wow-api.json", "utf8")) as Table[];

// The widget type a method table belongs to, by a method only that type has (checked in this order).
const KINDS: [string, string][] = [
  ["CreateTexture", "Frame"], ["SetTexCoord", "Texture"], ["SetMaxLetters", "EditBox"], ["GetStringWidth", "FontString"],
  ["ScrollUp", "ScrollingMessageFrame"], ["AddMessage", "MessageFrame"], ["SetHyperlinkFormat", "SimpleHTML"],
  ["SetChecked", "CheckButton"], ["GetButtonState", "Button"], ["SetThumbTexture", "Slider"], ["SetStatusBarColor", "StatusBar"],
  ["SetScrollChild", "ScrollFrame"], ["Undress", "DressUpModel"], ["InitializeTabardColors", "TabardModel"], ["SetCreature", "PlayerModel"],
  // ModelFFX: its four light methods on top of Model's (Wow.exe 0x4e6bc0: 0x9603d0, then 0x8167e0 with 0xac465c).
  ["AddCharacterLight", "ModelFFX"], ["SetModel", "Model"], ["StartMovie", "MovieFrame"], ["SetColorWheelTexture", "ColorSelect"], ["SetCooldown", "Cooldown"],
  ["SetMaskTexture", "Minimap"], ["AddFontStrings", "GameTooltip"], ["CreateAnimation", "AnimationGroup"], ["SetDegrees", "Rotation"],
  ["SetCurve", "Path"], ["SetDuration", "Animation"], ["SetOrder", "ControlPoint"], ["SetOrigin", "Scale"], ["Finish", "Animation"], ["IsProtected", "Region"],
  ["SetFontObject", "Font"],
];
const GLUE = (address: number) => address >= 0xac3e00 && address < 0xac4700;
// The Lua libraries' tables: their functions live in the library's table, not in _G.
const LIBRARIES: Record<string, string> = { "0xa475a0": "bit", "0xa47600": "math", "0xa47798": "table", "0xa478e0": "string", "0xa47d28": "coroutine" };
const kindOf = (table: Table): string => {
  const names = new Set(table.entries.map(([name]) => name));
  for (const [marker, kind] of KINDS) if (names.has(marker)) return kind;
  return "global";
};

// Our placeholders: fn("Name", nil | nothing | zero) in src/.
const sources: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "generated") walk(path); }
    else if (name.endsWith(".ts")) sources.push(readFileSync(path, "utf8"));
  }
};
walk("src");
const all = sources.join("\n");
// A name is a stub only while no registration of it has a real body (a later one replaces an earlier).
const realBodies = new Set([...all.matchAll(/fn\("(\w+)",\s*(?!\s)(?!(?:nil|nothing|zero)\))/g)].map((m) => m[1]!));
const stubs = new Set([...all.matchAll(/fn\("(\w+)",\s*(?:nil|nothing|zero)\)/g)].map((m) => m[1]!).filter((name) => !realBodies.has(name)));
const cited = (address: string) => new RegExp(`0x0*${address.replace(/^0x/, "")}\\b`, "i").test(all);

// The page's answers: which globals are functions, which methods each widget type has.
const config = loadGatewayConfig();
async function lua(code: string): Promise<unknown[]> {
  const response = await fetch(`http://${config.host}:${config.port}/v1/dev/agent/command`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ command: "lua", args: { code }, timeoutMs: 60000 }),
  });
  const reply = await response.json() as { ok: boolean; result?: { ok: boolean; values?: unknown[]; error?: string }; error?: string };
  if (!reply.ok || !reply.result?.ok) throw new Error(reply.error ?? reply.result?.error ?? "no answer");
  return reply.result.values ?? [];
}
const screen = (await lua("return WorldFrame ~= nil and 'world' or 'glue'"))[0] as string;
// How often this screen's interface calls each function and method (a static scan, ApiGaps.ts).
const gapsResponse = await fetch(`http://${config.host}:${config.port}/v1/dev/agent/command`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ command: "gaps", args: { all: true }, timeoutMs: 60000 }),
});
const uses = ((await gapsResponse.json()) as { result: { uses: { globals: Record<string, number>; methods: Record<string, number> } } }).result.uses;
const globals = new Set<string>(JSON.parse((await lua(`local t = {} for k, v in pairs(_G) do if type(v) == "function" then t[#t + 1] = string.format("%q", k) end end
  for _, lib in ipairs({ "bit", "math", "table", "string", "coroutine" }) do if type(_G[lib]) == "table" then for k, v in pairs(_G[lib]) do if type(v) == "function" then t[#t + 1] = string.format("%q", lib .. "." .. k) end end end end
  return "[" .. table.concat(t, ",") .. "]"`))[0] as string) as string[]);
const PROBES: Record<string, string> = {
  Frame: 'CreateFrame("Frame")', Button: 'CreateFrame("Button")', CheckButton: 'CreateFrame("CheckButton")', EditBox: 'CreateFrame("EditBox")',
  Slider: 'CreateFrame("Slider")', StatusBar: 'CreateFrame("StatusBar")', ScrollFrame: 'CreateFrame("ScrollFrame")', Model: 'CreateFrame("Model")',
  ModelFFX: 'CreateFrame("ModelFFX")', PlayerModel: 'CreateFrame("PlayerModel")', DressUpModel: 'CreateFrame("DressUpModel")', TabardModel: 'CreateFrame("TabardModel")',
  Cooldown: 'CreateFrame("Cooldown")', ColorSelect: 'CreateFrame("ColorSelect")', MessageFrame: 'CreateFrame("MessageFrame")',
  ScrollingMessageFrame: 'CreateFrame("ScrollingMessageFrame")', SimpleHTML: 'CreateFrame("SimpleHTML")', GameTooltip: 'CreateFrame("GameTooltip")',
  MovieFrame: 'CreateFrame("MovieFrame")', Minimap: "Minimap", Texture: 'CreateFrame("Frame"):CreateTexture()',
  FontString: 'CreateFrame("Frame"):CreateFontString()', Region: 'CreateFrame("Frame"):CreateTexture()', Font: 'CreateFont("LedgerFont")',
  AnimationGroup: 'CreateFrame("Frame"):CreateAnimationGroup()', Animation: 'CreateFrame("Frame"):CreateAnimationGroup():CreateAnimation("Animation")',
  Rotation: 'CreateFrame("Frame"):CreateAnimationGroup():CreateAnimation("Rotation")', Scale: 'CreateFrame("Frame"):CreateAnimationGroup():CreateAnimation("Scale")',
  Path: 'CreateFrame("Frame"):CreateAnimationGroup():CreateAnimation("Path")',
  ControlPoint: 'CreateFrame("Frame"):CreateAnimationGroup():CreateAnimation("Path"):CreateControlPoint()',
};
const methods = new Map<string, Set<string> | undefined>();
for (const [kind, expression] of Object.entries(PROBES)) {
  try {
    const [list] = await lua(`local ok, o = pcall(function() return ${expression} end) if not ok or not o then return nil end
      local t, seen = {}, {} local mt = getmetatable(o) local idx = mt and mt.__index
      local function add(src) if type(src) == "table" then for k, v in pairs(src) do if type(v) == "function" and not seen[k] then seen[k] = true t[#t + 1] = string.format("%q", k) end end end end
      add(o) add(idx) return "[" .. table.concat(t, ",") .. "]"`);
    methods.set(kind, list ? new Set(JSON.parse(list as string) as string[]) : undefined);
  } catch { methods.set(kind, undefined); }
}

// The ledger.
type Status = "missing" | "stub" | "built" | "traced" | "unchecked";
const rows: { table: string; kind: string; glue: boolean; name: string; address: string; status: Status; uses: number }[] = [];
for (const table of tables) {
  const kind = kindOf(table);
  const glue = kind === "global" && GLUE(Number(table.table));
  const library = LIBRARIES[table.table];
  for (const [name, address] of table.entries) {
    let status: Status;
    if (kind === "global") {
      const key = library ? `${library}.${name}` : name;
      if (glue !== (screen === "glue")) status = "unchecked";
      else status = !globals.has(key) ? "missing" : stubs.has(name) ? "stub" : cited(address) ? "traced" : "built";
    } else {
      const have = methods.get(kind);
      status = !have ? "unchecked" : !have.has(name) ? "missing" : cited(address) ? "traced" : "built";
    }
    const counted = kind === "global" ? (library ? 0 : uses.globals[name]) : uses.methods[name];
    rows.push({ table: table.table, kind, glue, name, address, status, uses: counted ?? -1 });
  }
}

// Merge with the other screen's answers from the previous ledger, so two runs (glue, world) fill it.
const previous = (() => { try { return readFileSync("docs/RE-LEDGER.md", "utf8"); } catch { return ""; } })();
for (const row of rows) {
  const m = new RegExp(`\\| ${row.name} \\| ${row.address} \\| (\\w+) \\|(?: (-?\\d*) \\|)?`).exec(previous);
  if (!m) continue;
  if (row.status === "unchecked" && m[1] !== "unchecked") row.status = m[1] as Status;
  // Call sites: the larger of the two screens' scans (glue functions are called on the login screen).
  if (m[2]) row.uses = Math.max(row.uses, Number(m[2]));
}

const count = (status: Status, list = rows) => list.filter((row) => row.status === status).length;
const lines = [
  "# Reverse-engineering ledger",
  "",
  "Every Lua function and widget method Wow.exe 3.3.5a (12340) registers, from its name/function tables",
  "(`tools/re/api-inventory.py` → `tools/re/wow-api.json`), and how far this client follows it. Made by",
  "`node tools/api-ledger.ts` (run once on the login screen and once in the world). Status: **traced**",
  "(built, and the function's address is cited in src/), **built**, **stub** (a placeholder body),",
  "**missing**, **unchecked** (the page was not on that screen).",
  "",
  `Total ${rows.length}: traced ${count("traced")}, built ${count("built")}, stub ${count("stub")}, missing ${count("missing")}, unchecked ${count("unchecked")}.`,
  "",
];
for (const table of tables) {
  const group = rows.filter((row) => row.table === table.table);
  const library = LIBRARIES[table.table];
  const kind = library ? `the ${library} library` : group[0]!.kind === "global" ? (group[0]!.glue ? "globals (GlueXML)" : "globals") : `${group[0]!.kind} methods`;
  lines.push(`## ${table.table}: ${kind}, ${group.length}`, "",
    `traced ${count("traced", group)}, built ${count("built", group)}, stub ${count("stub", group)}, missing ${count("missing", group)}, unchecked ${count("unchecked", group)}`, "",
    "| Name | Wow.exe | Status | Uses |", "| --- | --- | --- | --- |");
  for (const row of group) lines.push(`| ${row.name} | ${row.address} | ${row.status} | ${row.uses >= 0 ? row.uses : ""} |`);
  lines.push("");
}
// The audit queue: what the interface calls most and is built or a stub but not traced yet.
const queue = rows.filter((row) => (row.status === "built" || row.status === "stub") && row.uses > 0).sort((a, b) => b.uses - a.uses);
const head = lines.splice(0, 10);
lines.unshift(...head, "## Audit queue: built or stub, not traced, by call sites in the interface", "",
  "| Name | Kind | Wow.exe | Status | Uses |", "| --- | --- | --- | --- | --- |",
  ...queue.slice(0, 150).map((row) => `| ${row.name} | ${row.kind} | ${row.address} | ${row.status} | ${row.uses} |`), "");
writeFileSync("docs/RE-LEDGER.md", lines.join("\n"));
console.log(`screen ${screen}: ${rows.length} entries, traced ${count("traced")}, built ${count("built")}, stub ${count("stub")}, missing ${count("missing")}, unchecked ${count("unchecked")}`);
