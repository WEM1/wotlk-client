// The acceptance check for text (SPEC-M1 7.1/7.2): every text the running page shows is either one
// of the client's strings in the page's locale (exactly, or as a format with its %s/%d filled in) or
// came from the server. A text that is a string of the *other* locale and not of this one fails the
// check: that is a mixed language. Texts that match no client string are listed for review; they
// should all be server text (names, zones, items, chat).
//
// Drives the page through the agent (tools/agent.ts; gateway with --agent, page open with
// ?autologin). Without --here it walks the screens: login, character select, and in the world the
// character window, spellbook, bags and game menu.
// Usage: node tools/check-text.ts [--here] [--verbose]

import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { loadGatewayConfig } from "../src/gateway/config.ts";
import { plainText } from "../src/client/Inspect.ts";
import { Lua, LuaType } from "../src/lua/Lua.ts";
import type { ClientLocale } from "../src/locale/ClientLocale.ts";

const here = process.argv.includes("--here");
const verbose = process.argv.includes("--verbose");
const config = loadGatewayConfig();
const url = `http://${config.host}:${config.port}/v1/dev/agent/command`;

async function call(command: string, args: Record<string, unknown> = {}, timeoutMs = 30000): Promise<unknown> {
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ command, args, timeoutMs: timeoutMs + 5000 }) })
    .catch(() => { throw new Error(`the gateway is not reachable at ${url} (start it with --agent)`); });
  const reply = await response.json() as { ok: boolean; result?: unknown; error?: string };
  if (!reply.ok) throw new Error(`${command}: ${reply.error}`);
  return reply.result;
}
const lua = async (code: string) => ((await call("lua", { code })) as { values?: unknown[] }).values?.[0];
const until = async (code: string, what: string, timeoutMs = 30000) => {
  const result = await call("wait", { lua: code, timeoutMs }, timeoutMs) as { ok: boolean };
  if (!result.ok) throw new Error(`timed out waiting for ${what}`);
};

/** A locale's strings from its GlobalStrings.lua and GlueStrings.lua, run in a bare Lua state. */
async function localeStrings(locale: ClientLocale): Promise<Set<string>> {
  const chain = await ClientArchives.open(config.clientDirectory, locale);
  const vm = Lua.create();
  const strings = new Set<string>();
  try {
    for (const path of ["Interface\\FrameXML\\GlobalStrings.lua", "Interface\\GlueXML\\GlueStrings.lua"]) {
      const bytes = chain.read(path);
      if (bytes) vm.run(new TextDecoder().decode(bytes), `=${path}`);
    }
    vm.getGlobal("_G");
    vm.pushNil();
    while (vm.next(-2)) {
      if (vm.type(-1) === LuaType.String) strings.add(vm.toString(-1)!);
      vm.pop(1);
    }
    vm.pop(1);
  } finally {
    vm.close();
  }
  return strings;
}

/** Exact texts and format patterns, normalized the way the page reports text. */
interface Known { exact: Set<string>; patterns: RegExp[] }
function known(strings: Iterable<string>): Known {
  const exact = new Set<string>();
  const patterns: RegExp[] = [];
  for (const raw of strings) {
    const text = plainText(raw).trim();
    if (!text) continue;
    exact.add(text);
    const format = /%(\d\$)?[-+ #0]*\d*(\.\d+)?[sdifgx]/g;
    if (!format.test(text)) continue;
    // "%s", "%s: %s" and the like would match anything: a pattern needs words of its own.
    if ((text.replace(format, "").match(/\p{L}/gu) ?? []).length < 4) continue;
    const source = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%(\d\\\$)?[-+ #0]*\d*(\\\.\d+)?[sdifgx]/g, (spec) => (spec.endsWith("s") ? "[\\s\\S]+?" : "-?[\\d.,]+"));
    try { patterns.push(new RegExp(`^${source}$`)); } catch { /* not a usable pattern */ }
  }
  return { exact, patterns };
}
const matches = (set: Known, text: string): boolean => set.exact.has(text) || set.patterns.some((pattern) => pattern.test(text))
  // Labels the interface makes from a string ("%s:" forms such as "Rüstung:").
  || (text.endsWith(":") && text.length > 1 && set.exact.has(text.slice(0, -1).trim()));

interface Finding { screen: string; text: string; owner: string | undefined }

async function main(): Promise<void> {
  const state = await call("state") as { locale: ClientLocale; screen: string };
  const locale = state.locale;
  const other: ClientLocale = locale === "deDE" ? "enGB" : "deDE";
  // This locale: every string the running interface has (FrameXML or GlueXML strings included).
  const pageStrings = await lua("local t = {} for _, v in pairs(_G) do if type(v) == 'string' then t[#t + 1] = v end end return t") as string[];
  const mine = known([...pageStrings, ...await localeStrings(locale)]);
  const theirs = known(await localeStrings(other));

  const wrong: Finding[] = [];
  const unknown: Finding[] = [];
  let checked = 0;
  const check = async (screen: string) => {
    const texts = await call("texts") as { text: string; owner: string | undefined }[];
    for (const { text, owner } of texts) {
      const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
      // Numbers, times and ratios count as the client's: they carry no language.
      if (matches(mine, text) || lines.every((line) => matches(mine, line)) || /^[\d\s.,:/%+()-]+$/.test(text)) { checked++; continue; }
      if (matches(theirs, text) || lines.some((line) => matches(theirs, line) && !matches(mine, line))) wrong.push({ screen, text, owner });
      else unknown.push({ screen, text, owner });
    }
  };

  if (here) await check((await call("state") as { screen: string }).screen);
  else {
    const start = await call("state") as { screen: string; glueScreen?: string };
    if (start.screen === "glue" && start.glueScreen === "login") {
      await check("login");
      // The page logs itself in again (?autologin) after a reload.
      await call("reload", { search: `?locale=${locale}&autologin` });
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }
    await until("CURRENT_GLUE_SCREEN == 'charselect' and CharSelectEnterWorldButton:IsShown() or (PlayerFrame and PlayerFrame:IsShown())", "character select or the world");
    if ((await call("state") as { screen: string }).screen === "glue") {
      await check("charselect");
      await call("click", { target: "CharSelectEnterWorldButton" });
      await until("PlayerFrame and PlayerFrame:IsShown()", "the world");
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await check("world");
    for (const [key, frame, name] of [["C", "CharacterFrame", "character"], ["P", "SpellBookFrame", "spellbook"], ["B", "ContainerFrame1", "bags"]] as const) {
      await call("key", { key });
      await until(`${frame}:IsShown()`, name, 5000).catch(() => undefined);
      await check(`world: ${name}`);
      await call("key", { key });
    }
    await call("key", { key: "ESCAPE" });
    await until("GameMenuFrame:IsShown()", "the game menu", 5000).catch(() => undefined);
    await check("world: game menu");
    await call("key", { key: "ESCAPE" });
  }

  console.log(`${locale}: ${checked} texts are the client's own`);
  if (unknown.length > 0) {
    console.log(`${unknown.length} texts match no client string (should be server text):`);
    const seen = new Set<string>();
    for (const each of unknown) {
      if (seen.has(each.text) && !verbose) continue;
      seen.add(each.text);
      console.log(`  [${each.screen}] ${JSON.stringify(each.text.slice(0, 120))} (${each.owner ?? "?"})`);
    }
  }
  if (wrong.length > 0) {
    console.log(`FAIL: ${wrong.length} texts are ${other} strings:`);
    for (const each of wrong) console.log(`  [${each.screen}] ${JSON.stringify(each.text)} (${each.owner ?? "?"})`);
    process.exitCode = 1;
  } else console.log(`no ${other} text`);
}

await main();
