// Diagnostic: loads the installed client's FrameXML (the in-world interface) into the interface
// runtime without rendering, fires the events the engine sends when a character enters the world, and
// summarizes every error by kind. With --live, the world state is the test character's, logged in to
// the running AzerothCore; --trace <regex> prints the full tracebacks of the matching errors.
// Usage: node tools/load-frame.ts [deDE|enGB] [--all] [--live] [--trace <regex>]
import { readFileSync } from "node:fs";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { cvarDefaultValues } from "../src/gateway/CVarDefaults.ts";
import { CVars, parseConfigWtf } from "../src/glue/CVars.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { idleInput } from "../src/client/CommonApi.ts";
import { CharacterTables } from "../src/data/CharacterTables.ts";
import { WorldTables } from "../src/data/WorldTables.ts";
import { installWorldApi, worldStart } from "../src/world/WorldApi.ts";
import { readEngineTables } from "../src/gateway/EngineTables.ts";
import type { Chat } from "../src/world/Chat.ts";
import type { Channels } from "../src/world/Channels.ts";
import { WorldState, playerFromCharacter } from "../src/world/WorldState.ts";

const clientDir = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const chain = await ClientArchives.open(clientDir, locale);
const decoder = new TextDecoder();
const ui = createInterface();
const cvars = new CVars(parseConfigWtf(readFileSync(`${clientDir}/WTF/Config.wtf`, "utf8")), locale,
  cvarDefaultValues(readFileSync(`${clientDir}/Wow.exe`), locale));
const readBytes = async (path: string) => chain.read(path);
const live = process.argv.includes("--live") ? await (await import("./support/live-world.ts")).enterLiveWorld(locale) : undefined;
if (live) await new Promise((done) => setTimeout(done, 1500)); // the server's first packets
// Without --live: a level-1 human warrior who has not logged in yet (what tools/create-test-character.ts makes).
// Spells: the live character's, named from this locale's DBCs as the gateway names them.
const { Spells } = await import("../src/world/Spells.ts");
const { SpellRecords } = await import("../src/gateway/SpellRecords.ts");
const { ClientFiles } = await import("../src/gateway/ClientFiles.ts");
const { WorldTables: Tables } = await import("../src/data/WorldTables.ts");
const spells = live?.client.spells ?? new Spells({ session: { on: () => () => {}, send: () => {} } as never, emit: () => {}, text: () => undefined });
const spellFiles = new ClientFiles(clientDir);
const spellTables = await Tables.load(locale, readBytes);
if (live) live.client.channels.configure(spellTables.chatChannels(), spellTables.emotes());
await spells.configure((ids) => new SpellRecords(spellFiles).records(locale, ids), { nameKey: "GENERAL_SPELLS", icon: "Interface\\Icons\\Ability_Kick" },
  spellTables.talentTabs(live?.client.world.player.classId ?? 1));
const { Items } = await import("../src/world/Items.ts");
const { ItemRecords } = await import("../src/gateway/ItemRecords.ts");
const world = live?.client.world ?? new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 1, gender: 0, level: 1, zone: 12, map: 0 }));
const items = live?.client.items ?? new Items({ world, emit: () => {} });
await items.configure((ids) => new ItemRecords(spellFiles).records(locale, ids));
await items.want(spells.itemActions());
installWorldApi(ui.runtime, {
  locale, cvars, input: idleInput(), world,
  screen: () => ({ width: 1920, height: 1080 }),
  videoCaps: () => ({ anisotropic: true, pixelShaders: true, vertexShaders: true, trilinear: true, tripleBuffering: false, maxAnisotropy: 16, hardwareCursor: true }),
  characters: await CharacterTables.load(locale, readBytes),
  tables: await WorldTables.load(locale, readBytes),
  latency: () => 0,
  engine: readEngineTables(readFileSync(`${clientDir}/Wow.exe`)),
  // Without --live there is no server to send chat to.
  chat: live?.client.chat ?? ({ send: () => {} } as unknown as Chat),
  spells,
  channels: live?.client.channels ?? ({ startingChannels: () => [], joined: [] } as unknown as Channels),
  items,
  inventory: live?.client.inventory ?? new (await import("../src/world/Inventory.ts")).Inventory(world),
  cursor: live?.client.cursor ?? new (await import("../src/world/ItemCursor.ts")).ItemCursor({ session: { send: () => {} }, inventory: new (await import("../src/world/Inventory.ts")).Inventory(world), emit: () => {} }),
  casting: live?.client.casting ?? new (await import("../src/world/Casting.ts")).Casting({ session: { on: () => () => {} }, player: { guid: 2n }, spell: () => undefined, emit: () => {}, now: () => performance.now() }),
  itemCache: live?.client.itemCache ?? new (await import("../src/world/ItemCache.ts")).ItemCache({ session: { on: () => () => {}, send: () => {} } as never, emit: () => {} }),
  send: (opcode, payload) => live?.client.session.send(opcode, payload),
});

const started = performance.now();
const order = await ui.loader.fetchToc("Interface\\FrameXML\\FrameXML.toc", async (path) => {
  const bytes = chain.read(path);
  return bytes ? decoder.decode(bytes) : undefined;
});
// The client's add-ons, fetched before FrameXML runs, as the page does (src/browser/main.ts).
const { AddOns } = await import("../src/world/AddOns.ts");
const entries = chain.search("Interface\\AddOns\\*.toc").map((toc) => ({ name: toc.split("\\")[2]!, toc }));
const addOns = await AddOns.fetch(ui.runtime, ui.loader, entries, async (path) => {
  const bytes = chain.read(path);
  return bytes ? decoder.decode(bytes) : undefined;
}, { locale, names: () => ({ account: "", realm: "", character: "" }), cvar: () => undefined });
addOns.install();
const { Bindings } = await import("../src/world/Bindings.ts");
const bindings = new Bindings(ui.runtime, decoder.decode(chain.read("Interface\\FrameXML\\Bindings.xml")!), decoder.decode(chain.read("WTF\\DefaultBindings.wtf")!));
bindings.install();
ui.loader.run(order);
addOns.loadAtStart();
const loaded = ui.runtime.errors.length;
worldStart(ui.runtime);
live?.client.attach((event, ...args) => ui.runtime.fireEvent(event, ...args));
if (live) {
  const zone = live.client.world.player.zone;
  const characterTables = await CharacterTables.load(locale, readBytes);
  live.client.channels.joinStarting(characterTables.zoneName(zone) ?? "", characterTables.isCity(zone));
  await new Promise((done) => setTimeout(done, 1000)); // the server confirms the joins
}
for (let tick = 0; tick < 5; tick++) ui.runtime.update(0.1);
// --run "<lua>": run after the start-up events (open windows, press buttons), errors counted with the rest.
const runAt = process.argv.indexOf("--run");
if (runAt >= 0) {
  try { ui.runtime.lua.run(process.argv[runAt + 1] ?? "", "=--run"); } catch (error) { ui.runtime.report(String(error)); }
  for (let tick = 0; tick < 3; tick++) ui.runtime.update(0.1);
}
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
console.log(`errors: ${loaded} while loading, ${errors.length - loaded} after the start-up events`);
console.log(`\nmissing C functions (${missingGlobals.size}): ${list(missingGlobals)}`);
console.log(`\nmissing methods (${missingMethods.size}): ${list(missingMethods)}`);
console.log(`\nother errors (${other.length}):`);
for (const message of process.argv.includes("--all") ? other : other.slice(0, 40)) console.log(`  ${message.slice(0, 220)}`);
if (process.argv.includes("--chat")) {
  // What the General chat window holds (wait for answers to the --run part first).
  if (live) await new Promise((done) => setTimeout(done, 1500));
  for (let tick = 0; tick < 3; tick++) ui.runtime.update(0.1);
  if (live) console.log("channels joined:", JSON.stringify(live.client.channels.joined));
  const { messageState } = await import("../src/ui/messageFrames.ts");
  ui.runtime.lua.getGlobal("ChatFrame1");
  const frame = ui.runtime.objectAt(-1);
  ui.runtime.lua.pop(1);
  if (frame && "state" in frame) {
    for (const message of messageState(frame as never).messages) {
      const hex = [message.r, message.g, message.b].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
      console.log(`chat [${hex}] ${message.text}`);
    }
  }
}
const traceAt = process.argv.indexOf("--trace");
if (traceAt >= 0) {
  const pattern = new RegExp(process.argv[traceAt + 1] ?? ".");
  for (const error of ui.runtime.errors.filter((e) => pattern.test(e.message)).slice(0, 3)) console.log(`
--- ${error.message}`);
}
ui.runtime.close();
chain.close();
await live?.close();
