// Diagnostic: loads the installed client's GlueXML into the interface runtime (no rendering), starts
// it as the engine does (FRAMES_LOADED, then the login screen, then a few frame ticks) and summarizes
// every error by kind. Usage: node tools/load-glue.ts [deDE|enGB] [--all]
import { readFileSync } from "node:fs";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { idleInput } from "../src/client/CommonApi.ts";
import { cvarDefaultValues } from "../src/gateway/CVarDefaults.ts";
import { CVars, parseConfigWtf } from "../src/glue/CVars.ts";
import { installGlueApi } from "../src/glue/GlueApi.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";
import { createInterface } from "../src/ui/Interface.ts";

const clientDir = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const chain = await ClientArchives.open(clientDir, locale);
const decoder = new TextDecoder();
const ui = createInterface();
const cvars = new CVars(parseConfigWtf(readFileSync(`${clientDir}/WTF/Config.wtf`, "utf8")), locale,
  cvarDefaultValues(readFileSync(`${clientDir}/Wow.exe`), locale));
installGlueApi(ui.runtime, {
  locale, cvars,
  screen: () => ({ width: 1920, height: 1080 }),
  input: idleInput(),
  videoCaps: () => ({ anisotropic: true, pixelShaders: true, vertexShaders: true, trilinear: true, tripleBuffering: false, maxAnisotropy: 16, hardwareCursor: true }),
  session: {
    login: () => {}, cancelLogin: () => {}, statusDialogClick: () => {}, realm: () => undefined, isConnected: () => false,
    disconnect: () => {}, requestCharacterList: () => {}, characters: () => [], selectCharacter: () => {}, readyForAccountDataTimes: () => {}, requestRealmSplitInfo: () => {}, enterWorld: () => {},
  },
});

const started = performance.now();
const order = await ui.loader.fetchToc("Interface\\GlueXML\\GlueXML.toc", async (path) => {
  const bytes = chain.read(path);
  return bytes ? decoder.decode(bytes) : undefined;
});
ui.loader.run(order);
const loaded = ui.runtime.errors.length;
ui.runtime.fireEvent("FRAMES_LOADED");
ui.runtime.fireEvent("SET_GLUE_SCREEN", "login");
for (let tick = 0; tick < 5; tick++) ui.runtime.update(0.1);
const elapsed = performance.now() - started;

const errors = ui.runtime.errors.map((error) => error.message.split("\n")[0]!);
const missingGlobals = new Map<string, number>();
const missingMethods = new Map<string, number>();
const other: string[] = [];
for (const message of errors) {
  const global = /attempt to call global '([^']+)'/.exec(message);
  const method = /attempt to call method '([^']+)'/.exec(message);
  if (global) missingGlobals.set(global[1]!, (missingGlobals.get(global[1]!) ?? 0) + 1);
  else if (method) missingMethods.set(method[1]!, (missingMethods.get(method[1]!) ?? 0) + 1);
  else other.push(message);
}
const list = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(" ");
console.log(`${locale}: ${order.length} TOC files, ${ui.runtime.frames.length} frames, ${ui.runtime.templates.size} templates in ${elapsed.toFixed(0)} ms`);
console.log(`errors: ${loaded} while loading, ${errors.length - loaded} after starting the login screen`);
console.log(`\nmissing C functions (${missingGlobals.size}): ${list(missingGlobals)}`);
console.log(`\nmissing methods (${missingMethods.size}): ${list(missingMethods)}`);
console.log(`\nother errors (${other.length}):`);
for (const message of process.argv.includes("--all") ? other : other.slice(0, 40)) console.log(`  ${message.slice(0, 220)}`);
console.log(`\nCVars asked for but not in Config.wtf: ${[...cvars.unknown].join(" ")}`);
ui.runtime.lua.getGlobal("CURRENT_GLUE_SCREEN");
console.log(`current glue screen: ${ui.runtime.lua.toString(-1)}`);
ui.runtime.lua.pop(1);
// Texts a player would see: font strings that are visible and say something.
const { FontString } = await import("../src/ui/objects.ts");
const visible = new Set<string>();
for (const frame of ui.runtime.frames) {
  if (!frame.isVisible()) continue;
  for (const region of frame.regions) {
    if (region instanceof FontString && region.isVisible() && region.text.trim()) visible.add(region.text.replace(/\n/g, " | "));
  }
}
console.log(`\nvisible texts (${visible.size}): ${[...visible].map((t) => `«${t}»`).join(" ")}`);
ui.runtime.close();
chain.close();
