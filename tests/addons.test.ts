// Third-party add-ons and SavedVariables (src/world/AddOns.ts, src/world/SavedVariables.ts,
// src/gateway/DiskAddOns.ts, src/gateway/WtfFolder.ts) against hand-made add-on folders.

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DiskAddOns } from "../src/gateway/DiskAddOns.ts";
import { validWtfPath, WtfFolder } from "../src/gateway/WtfFolder.ts";
import { createInterface, type Interface } from "../src/ui/Interface.ts";
import { AddOns, parseAddOnsTxt, parseToc, stringToBool, type AddOnEntry } from "../src/world/AddOns.ts";
import { formatG16, readSavedVariables, writeSavedVariables } from "../src/world/SavedVariables.ts";
import { Bindings } from "../src/world/Bindings.ts";

const SCHEMA = `<xs:schema><xs:element name="FontString"/></xs:schema>`;

interface World { ui: Interface; addOns: AddOns; wtf: Map<string, string>; events: string[] }

/** Add-ons given as name -> files (path in the add-on -> text); WTF files as path -> text. */
async function world(addOns: Record<string, Record<string, string>>, wtf: Record<string, string> = {}, options: { cvars?: Record<string, string>; locale?: string; bindings?: (ui: Interface) => Bindings } = {}): Promise<World> {
  const ui = createInterface();
  const files = new Map<string, string>([["interface\\framexml\\ui.xsd", SCHEMA]]);
  const entries: AddOnEntry[] = [];
  for (const [name, content] of Object.entries(addOns)) {
    entries.push({ name, toc: `Interface\\AddOns\\${name}\\${name}.toc`, disk: true });
    for (const [file, text] of Object.entries(content)) files.set(`interface\\addons\\${name.toLowerCase()}\\${file.toLowerCase()}`, text);
  }
  const store = new Map(Object.entries(wtf));
  const events: string[] = [];
  ui.runtime.lua.setGlobalFunction("Record", (vm) => { events.push(vm.toString(1) ?? "nil"); return 0; });
  const bindings = options.bindings?.(ui);
  const loaded = await AddOns.fetch(ui.runtime, ui.loader, entries, async (path) => files.get(path.toLowerCase()), {
    locale: options.locale ?? "deDE",
    names: () => ({ account: "TEST", realm: "AzerothCore", character: "Forgetest" }),
    cvar: (name) => options.cvars?.[name] ?? (name === "checkAddonVersion" ? "1" : undefined),
    readWtf: async (path) => store.get(path),
    writeWtf: async (path, text) => { if (text === undefined) store.delete(path); else store.set(path, text); },
    loadBindings: bindings && ((xml, file) => bindings.load(xml, file)),
  });
  loaded.install();
  return { ui, addOns: loaded, wtf: store, events };
}

function evaluate(ui: Interface, code: string): string {
  ui.runtime.lua.run(`__out = table.concat((function(...) local t = {} for i = 1, select("#", ...) do t[i] = tostring((select(i, ...))) end return t end)(${code}), ",")`, "=test");
  ui.runtime.lua.getGlobal("__out");
  const value = ui.runtime.lua.toString(-1) ?? "";
  ui.runtime.lua.pop(1);
  return value;
}

test("TOC fields as Wow.exe 0x5F86A0 reads them", () => {
  const toc = parseToc("Ledger", [
    "\uFEFF## Interface: 30300",
    "## Title: Ledger",
    "## Title-deDE: Beutebuch",
    "## Title-frFR: Livre",
    "## Notes: Loot",
    "## X-Website: https://example.invalid",
    "## Version : 2.1.0",
    "## Dependencies: Core, Lib",
    "## OptionalDeps: Ace3",
    "## SavedVariables: LedgerDB, LedgerOptions",
    "## SavedVariablesPerCharacter: LedgerChar",
    "## LoadOnDemand: 1",
    "## DefaultState: disabled",
    "## LoadWith: Blizzard_RaidUI",
    "# a comment",
    "Core.lua",
  ].join("\r\n"), "deDE");
  assert.equal(toc.interfaceVersion, 30300);
  assert.equal(toc.metadata.get("title")?.value, "Beutebuch");
  assert.equal(toc.metadata.get("notes")?.value, "Loot");
  assert.equal(toc.metadata.get("x-website")?.value, "https://example.invalid");
  assert.equal(toc.metadata.get("version")?.value, "2.1.0");
  assert.deepEqual(toc.requiredDeps, ["Core", "Lib"]);
  assert.deepEqual(toc.optionalDeps, ["Ace3"]);
  assert.deepEqual(toc.savedVariables, ["LedgerDB", "LedgerOptions"]);
  assert.deepEqual(toc.savedVariablesPerCharacter, ["LedgerChar"]);
  assert.deepEqual(toc.loadWith, ["Blizzard_RaidUI"]);
  assert.equal(toc.loadOnDemand, true);
  assert.equal(toc.enabledByDefault, false);
  // RequiredDeps and Dep… both name required dependencies; a TOC without a Title gets its folder name.
  assert.deepEqual(parseToc("X", "## RequiredDeps: A\n## Dep: B\n", "deDE").requiredDeps, ["A", "B"]);
  assert.equal(parseToc("Folder", "## Interface: 30300\n", "deDE").metadata.get("title")?.value, "Folder");
  // An enGB client reads -enUS lines.
  assert.equal(parseToc("X", "## Title-enUS: English\n", "enGB").metadata.get("title")?.value, "English");
});

test("StringToBOOL (0x815400) and AddOns.txt (0x5F91E0)", () => {
  for (const yes of ["1", "9", "true", "Yes", "on", "enabled"]) assert.equal(stringToBool(yes), true, yes);
  for (const no of ["0", "false", "No", "off", "disabled", "", "maybe"]) assert.equal(stringToBool(no), false, no);
  assert.deepEqual(parseAddOnsTxt("Ledger: enabled\r\nWishlist: disabled\r\nOther: x\r\n"), [["Ledger", true], ["Wishlist", false], ["Other", true]]);
  // The last line is not read without its line break, as the client's loop stops first.
  assert.deepEqual(parseAddOnsTxt("Ledger: disabled\r\nWishlist: disabled"), [["Ledger", false]]);
});

test("%.16g as C prints it", () => {
  assert.equal(formatG16(1), "1");
  assert.equal(formatG16(-2.5), "-2.5");
  assert.equal(formatG16(0.1), "0.1");
  assert.equal(formatG16(1 / 3), "0.3333333333333333");
  assert.equal(formatG16(1e16), "1e+16");
  assert.equal(formatG16(123456789012345), "123456789012345");
  assert.equal(formatG16(0.00001), "1e-05");
  assert.equal(formatG16(1.2999999523162842), "1.299999952316284");
});

test("SavedVariables are written in the client's format and read back", () => {
  const ui = createInterface();
  const lua = ui.runtime.lua;
  lua.run(`
    DB = { "a", "b", name = "Zwölf \\"x\\"\\n", [10] = 1.5, nested = { deep = true }, fn = print }
    DB.self = DB
    Plain = 42
    Missing = nil
  `, "=setup");
  const text = writeSavedVariables(lua, ["DB", "Plain", "Missing", "bad-name"]);
  assert.ok(text.startsWith("\r\nDB = {\r\n\t\"a\", -- [1]\r\n\t\"b\", -- [2]\r\n"), JSON.stringify(text));
  assert.ok(text.includes('\t["name"] = "Zwölf \\"x\\"\\n",\r\n'));
  assert.ok(text.includes("\t[10] = 1.5,\r\n"));
  assert.ok(text.includes('\t["nested"] = {\r\n\t\t["deep"] = true,\r\n\t},\r\n'));
  assert.ok(text.includes('\t["self"] = nil --[[ skipped recursive table ]],\r\n'));
  assert.ok(text.includes('\t["fn"] = nil --[[ skipped inline function ]],\r\n'));
  assert.ok(text.includes("\r\nPlain = 42\r\nMissing = nil\r\n"));
  assert.ok(!text.includes("bad-name"));
  assert.ok(text.endsWith("\r\n"));
  // Read into a fresh state: the values come back; a variable the file does not set keeps the file-scope value.
  const other = createInterface().runtime.lua;
  other.run('Kept = "from the add-on"', "=addon");
  readSavedVariables(other, text, "@WTF\\Account\\TEST\\SavedVariables\\X.lua");
  other.run(`assert(DB[1] == "a" and DB[2] == "b" and DB.name == "Zwölf \\"x\\"\\n" and DB[10] == 1.5 and DB.nested.deep == true and DB.self == nil)
    assert(Plain == 42 and Kept == "from the add-on")`, "=check");
  // A broken file copies nothing and raises the Lua error.
  assert.throws(() => readSavedVariables(other, "Broken = {", "@x.lua"));
});

test("load order: dependencies first, ADDON_LOADED each, SavedVariables before it, load-on-demand waits", async () => {
  const { ui, addOns, events } = await world({
    Core: { "Core.toc": "## Interface: 30300\nCore.lua\n", "Core.lua": 'Record("core file")\n' },
    App: {
      "App.toc": "## Interface: 30300\n## Dependencies: Core\n## SavedVariables: AppDB\nApp.lua\n",
      "App.lua": `AppDB = AppDB or { fresh = true }
        Record("app file, AppDB.fresh=" .. tostring(AppDB.fresh))
        local f = CreateFrame("Frame")
        f:RegisterEvent("ADDON_LOADED")
        f:SetScript("OnEvent", function(_, _, name) Record("ADDON_LOADED " .. name .. " saved=" .. tostring(AppDB.saved)) end)`,
    },
    Later: { "Later.toc": "## Interface: 30300\n## LoadOnDemand: 1\nLater.lua\n", "Later.lua": 'Record("later file")\n' },
  }, { "Account/TEST/SavedVariables/App.lua": "\r\nAppDB = {\r\n\t[\"saved\"] = 7,\r\n}\r\n" });
  addOns.loadAtStart();
  assert.deepEqual(events, ["core file", "app file, AppDB.fresh=true", "ADDON_LOADED App saved=7"]);
  assert.equal(evaluate(ui, 'IsAddOnLoaded("Later")'), "nil,nil");
  assert.equal(evaluate(ui, 'LoadAddOn("Later")'), "1,nil");
  assert.deepEqual(events.slice(3), ["later file", "ADDON_LOADED Later saved=7"]);
  assert.equal(evaluate(ui, 'IsAddOnLoaded("later")'), "1,1");
});

test("the add-on list API answers as the client", async () => {
  const { ui, addOns } = await world({
    Zeta: { "Zeta.toc": "## Interface: 30300\n## Title: Alpha title\n## Notes: First by title\nZ.lua\n", "Z.lua": "" },
    Beta: { "Beta.toc": "## Interface: 30200\n## Dependencies: Gone\nB.lua\n", "B.lua": "" },
    Old: { "Old.toc": "## Interface: 11200\nO.lua\n", "O.lua": "" },
    Off: { "Off.toc": "## Interface: 30300\n## DefaultState: disabled\nO.lua\n", "O.lua": "" },
    Needs: { "Needs.toc": "## Interface: 30300\n## Dependencies: Off\nN.lua\n", "N.lua": "" },
  });
  addOns.loadAtStart();
  assert.equal(evaluate(ui, "GetNumAddOns()"), "5");
  // Sorted by title, case-insensitive: "Alpha title" (Zeta) first.
  assert.equal(evaluate(ui, "GetAddOnInfo(1)"), "Zeta,Alpha title,First by title,1,1,nil,INSECURE");
  assert.equal(evaluate(ui, 'GetAddOnInfo("Beta")'), "Beta,Beta,nil,1,nil,INTERFACE_VERSION,INSECURE");
  assert.equal(evaluate(ui, 'GetAddOnInfo("Old")'), "Old,Old,nil,1,nil,INCOMPATIBLE,INSECURE");
  assert.equal(evaluate(ui, 'GetAddOnInfo("Off")'), "Off,Off,nil,nil,nil,DISABLED,INSECURE");
  assert.equal(evaluate(ui, 'GetAddOnInfo("Needs")'), "Needs,Needs,nil,1,nil,DEP_DISABLED,INSECURE");
  assert.equal(evaluate(ui, 'GetAddOnInfo("Nowhere")'), "Nowhere,nil,nil,nil,nil,MISSING,INSECURE");
  assert.equal(evaluate(ui, 'LoadAddOn("Off")'), "nil,DISABLED");
  assert.equal(evaluate(ui, 'GetAddOnDependencies("Beta")'), "Gone");
  assert.equal(evaluate(ui, 'GetAddOnMetadata("Zeta", "notes")'), "First by title");
  assert.throws(() => evaluate(ui, "GetAddOnInfo(9)"), /AddOn index must be in the range of 1 to 5/);
  assert.throws(() => evaluate(ui, "GetAddOnInfo({})"), /Usage: GetAddOnInfo\(index or "name"\)/);
});

test("out-of-date add-ons load when checkAddonVersion is 0", async () => {
  const { ui, addOns, events } = await world({
    Beta: { "Beta.toc": "## Interface: 30200\nB.lua\n", "B.lua": 'Record("beta")' },
  }, {}, { cvars: { checkAddonVersion: "0" } });
  addOns.loadAtStart();
  assert.deepEqual(events, ["beta"]);
  assert.equal(evaluate(ui, 'IsAddOnLoaded("Beta")'), "1,1");
});

test("logout writes SavedVariables and the changed AddOns.txt; a disabled add-on stays off", async () => {
  const { ui, addOns, wtf } = await world({
    App: { "App.toc": "## Interface: 30300\n## SavedVariables: AppDB\n## SavedVariablesPerCharacter: AppChar\nA.lua\n", "A.lua": "AppDB = { n = 1 } AppChar = 2" },
    Gone: { "Gone.toc": "## Interface: 30300\nG.lua\n", "G.lua": "" },
  }, {
    "Account/TEST/AzerothCore/Forgetest/AddOns.txt": "Gone: disabled\r\n",
    "Account/TEST/SavedVariables/Gone.lua": "\r\nOld = 1\r\n",
  });
  addOns.loadAtStart();
  assert.equal(evaluate(ui, 'IsAddOnLoaded("Gone")'), "nil,nil");
  evaluate(ui, 'DisableAddOn("App")');
  await addOns.save();
  assert.equal(wtf.get("Account/TEST/SavedVariables/App.lua"), '\r\nAppDB = {\r\n\t["n"] = 1,\r\n}\r\n');
  assert.equal(wtf.get("Account/TEST/AzerothCore/Forgetest/SavedVariables/App.lua"), "\r\nAppChar = 2\r\n");
  // Gone never loaded, so its file stays as it was.
  assert.equal(wtf.get("Account/TEST/SavedVariables/Gone.lua"), "\r\nOld = 1\r\n");
  assert.equal(wtf.get("Account/TEST/AzerothCore/Forgetest/AddOns.txt"), "Gone: disabled\r\nApp: disabled\r\n");
  assert.equal(evaluate(ui, 'IsAddOnLoaded("App")'), "nil,nil");
});

test("the gateway lists disk add-ons and serves only their files", async () => {
  const root = mkdtempSync(join(tmpdir(), "addons-"));
  mkdirSync(join(root, "RaidLedger", "Locales"), { recursive: true });
  writeFileSync(join(root, "RaidLedger", "RaidLedger.toc"), "## Interface: 30300\n");
  writeFileSync(join(root, "RaidLedger", "Locales", "deDE.lua"), "x = 1");
  mkdirSync(join(root, "NoToc"));
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, ".hidden", ".hidden.toc"), "");
  mkdirSync(join(root, "alpha"));
  writeFileSync(join(root, "alpha", "ALPHA.TOC"), "");
  const disk = new DiskAddOns(root);
  assert.deepEqual((await disk.list()).map((addOn) => addOn.name), ["alpha", "RaidLedger"]);
  assert.equal(new TextDecoder().decode(await disk.read("Interface\\AddOns\\raidledger\\LOCALES\\dede.lua")), "x = 1");
  assert.equal(await disk.read("Interface\\AddOns\\RaidLedger\\..\\..\\x.lua"), undefined);
  assert.equal(await disk.read("Interface\\FrameXML\\x.lua"), undefined);
  try {
    symlinkSync(join(root, "RaidLedger", "Locales"), join(root, "RaidLedger", "Link"), "junction");
    assert.equal(await disk.read("Interface\\AddOns\\RaidLedger\\Link\\deDE.lua"), undefined);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  }
});

test("the WTF folder takes only SavedVariables and AddOns.txt paths and keeps a backup", async () => {
  for (const good of ["Account/TEST/SavedVariables/App.lua", "Account/TEST/AzerothCore/Forgetest/SavedVariables/App.lua",
    "Account/TEST/AddOns.txt", "Account/TEST/Azeroth Core/Zwölf/AddOns.txt"]) assert.equal(validWtfPath(good), good, good);
  for (const bad of [null, "", "Config.wtf", "Account/TEST/config-cache.wtf", "Account/../x/SavedVariables/a.lua",
    "Account/TEST/SavedVariables/a.txt", "Account/TEST/R/SavedVariables/a.lua", "Account/T:/SavedVariables/a.lua",
    "Account/TEST/bindings-cache.wtf", "Other/TEST/SavedVariables/a.lua"]) assert.equal(validWtfPath(bad), undefined, String(bad));
  const root = mkdtempSync(join(tmpdir(), "wtf-"));
  const wtf = new WtfFolder(root);
  const path = "Account/TEST/SavedVariables/App.lua";
  await wtf.write(path, new TextEncoder().encode("one"));
  await wtf.write(path, new TextEncoder().encode("two"));
  assert.equal(readFileSync(join(root, "Account", "TEST", "SavedVariables", "App.lua"), "utf8"), "two");
  assert.equal(readFileSync(join(root, "Account", "TEST", "SavedVariables", "App.lua.bak"), "utf8"), "one");
  assert.equal(new TextDecoder().decode(await wtf.read(path)), "two");
  await wtf.remove(path);
  assert.equal(existsSync(join(root, "Account", "TEST", "SavedVariables", "App.lua")), false);
  await assert.rejects(wtf.write("Config.wtf", new Uint8Array()));
});

test("a function the native client has but this one lacks raises a named error", async () => {
  const { installMissingGlobals } = await import("../src/client/ClientApi.ts");
  const ui = createInterface();
  ui.runtime.setGlobalFunction("Present", () => 0);
  const filled = installMissingGlobals(ui.runtime, new Map([["Present", "0x1"], ["NotYetBuilt", "0x2"]]));
  assert.deepEqual(filled, ["NotYetBuilt"]);
  assert.equal(evaluate(ui, "type(NotYetBuilt), Present()"), "function");
  assert.throws(() => ui.runtime.lua.run("NotYetBuilt()", "=test"), /NotYetBuilt is not implemented in wotlk-client/);
  // The gap scan and the ledger count it as missing; a later real body takes it off the list.
  assert.deepEqual([...ui.runtime.notImplemented], ["NotYetBuilt"]);
  ui.runtime.setGlobalFunction("NotYetBuilt", () => 0);
  assert.equal(ui.runtime.notImplemented.size, 0);
});

test("each file of an add-on gets its name and one shared table (FrameScript_ExecuteBuffer 0x818E50)", async () => {
  const { addOns, events } = await world({
    Shared: {
      "Shared.toc": "## Interface: 30300\nFirst.lua\nShared.xml\n",
      "First.lua": 'local name, ns = ... ns.value = 41 Record("first " .. name)\n',
      "Shared.xml": '<Ui><Script file="Second.lua"/></Ui>',
      "Second.lua": 'local name, ns = ... Record("second " .. name .. " " .. (ns.value + 1))\n',
    },
    Other: {
      "Other.toc": "## Interface: 30300\nO.lua\n",
      "O.lua": 'local name, ns = ... Record("other " .. name .. " " .. tostring(ns.value))\n',
    },
  });
  addOns.loadAtStart();
  // Each add-on has its own table.
  assert.deepEqual(events.sort(), ["first Shared", "other Other nil", "second Shared 42"]);
});

test("a widget method the native client has but this one lacks raises a named error", async () => {
  const { installMissingMethods } = await import("../src/client/ClientApi.ts");
  const ui = createInterface();
  const added = installMissingMethods(ui.runtime, new Map([["Frame", new Set(["Show", "NotYetBuiltMethod"])], ["Texture", new Set(["OnlyOnTextures"])]]));
  assert.ok(added.includes("Frame:NotYetBuiltMethod") && added.includes("Button:NotYetBuiltMethod"));
  assert.ok(!added.some((pair) => pair.endsWith(":Show")), "an existing method stays");
  assert.ok(!added.includes("Frame:OnlyOnTextures"));
  assert.ok(ui.runtime.notImplemented.has("Frame:NotYetBuiltMethod") && !ui.runtime.notImplemented.has("Frame:Show"));
  assert.throws(() => ui.runtime.lua.run('local f = CreateFrame("Frame") f:NotYetBuiltMethod()', "=test"),
    /Frame:NotYetBuiltMethod is not implemented in wotlk-client/);
});

test("a placeholder raises for an add-on's own call and stays quiet for Blizzard's interface", async () => {
  const { guardPlaceholders } = await import("../src/client/ClientApi.ts");
  const { PLACEHOLDERS } = await import("../src/world/WorldApi.ts");
  const ui = createInterface();
  ui.runtime.setGlobalFunction("CalendarGetNumPendingInvites", PLACEHOLDERS.zero);
  ui.runtime.setGlobalFunction("GetNumAddOns", PLACEHOLDERS.zero);
  ui.runtime.setGlobalFunction("GetNumAddOns", (vm) => { vm.pushNumber(7); return 1; }); // replaced: not a placeholder
  const wrapped = guardPlaceholders(ui.runtime);
  assert.ok(wrapped.includes("CalendarGetNumPendingInvites") && !wrapped.includes("GetNumAddOns"));
  ui.runtime.lua.run("BlizzardSaw = CalendarGetNumPendingInvites()", "@Interface\\FrameXML\\Minimap.lua");
  ui.runtime.lua.run("LodSaw = CalendarGetNumPendingInvites()", "@Interface\\AddOns\\Blizzard_Calendar\\Blizzard_Calendar.lua");
  assert.equal(evaluate(ui, "BlizzardSaw, LodSaw, GetNumAddOns()"), "0,0,7");
  assert.throws(() => ui.runtime.lua.run("CalendarGetNumPendingInvites()", "@Interface\\AddOns\\RaidLedger\\Raid.lua"),
    /CalendarGetNumPendingInvites is not implemented in wotlk-client \(a placeholder\)/);
});

const FRAMEXML_BINDINGS = `<Bindings><Binding name="MOVEFORWARD" header="MOVEMENT" runOnUp="true">MoveForwardStart()</Binding></Bindings>`;
const KEYS_BINDINGS = `<Bindings>
  <Binding name="KEYS_TOGGLE" header="KEYS" default="ctrl-k">KeysPressed = (KeysPressed or 0) + 1; KeysState = keystate</Binding>
  <Binding name="KEYS_SECRET" hidden="true">KeysSecret = true</Binding>
  <Binding name="MOVEFORWARD">KeysStole = true</Binding>
  <Binding name="KEYS_MAC" platform="mac">KeysMac = true</Binding>
  <Binding name="KEYS_DEBUG" debug="true">KeysDebug = true</Binding>
  <Binding name="KEYS_BROKEN">this is not Lua</Binding>
</Bindings>`;

test("an add-on's Bindings.xml joins the key bindings after its files (Wow.exe 0x5F80B0, 0x564470)", async () => {
  let bindings: Bindings | undefined;
  const { ui, addOns } = await world({
    Keys: { "Keys.toc": "## Interface: 30300\nCore.lua", "Core.lua": "KeysLoaded = true", "Bindings.xml": KEYS_BINDINGS },
  }, {}, { bindings: (ui) => { bindings = new Bindings(ui.runtime, FRAMEXML_BINDINGS, "bind W MOVEFORWARD"); bindings.install(); return bindings; } });
  addOns.loadAtStart();
  assert.equal(evaluate(ui, "GetNumBindings()"), "5", "headers count, hidden, other-platform, debug and taken names do not");
  assert.equal(evaluate(ui, "GetBinding(1)"), "HEADER_MOVEMENT");
  assert.equal(evaluate(ui, "GetBinding(2)"), "MOVEFORWARD,W");
  assert.equal(evaluate(ui, "GetBinding(3)"), "HEADER_KEYS");
  assert.equal(evaluate(ui, "GetBinding(4)"), "KEYS_TOGGLE,CTRL-K", "the add-on's default key");
  assert.equal(evaluate(ui, "GetBinding(5)"), "KEYS_BROKEN");
  assert.equal(evaluate(ui, "GetBinding(6)"), "", "past the end: an empty command");
  assert.equal(bindings!.press("CTRL-K", true), true);
  assert.equal(evaluate(ui, "KeysPressed, KeysState"), "1,down");
  evaluate(ui, `RunBinding("KEYS_SECRET")`);
  assert.equal(evaluate(ui, "KeysSecret, KeysStole, KeysMac, KeysDebug"), "true,nil,nil,nil", "a hidden binding still runs; the taken name keeps FrameXML's");
  assert.deepEqual(bindings!.warnings, ["Binding MOVEFORWARD is defined more than once in Interface\\AddOns\\Keys\\Bindings.xml"]);
});

test("an add-on's default key goes to the default set; a saved account set keeps its own keys", async () => {
  let bindings: Bindings | undefined;
  const { ui, addOns } = await world({
    Keys: { "Keys.toc": "## Interface: 30300\nCore.lua", "Core.lua": "", "Bindings.xml": KEYS_BINDINGS },
  }, {}, { bindings: (ui) => {
    bindings = new Bindings(ui.runtime, FRAMEXML_BINDINGS, "bind W MOVEFORWARD");
    bindings.install();
    bindings.attach({ load: (type, loader) => { if (type === 2) loader("BINDINGMODE 0\r\nbind UP MOVEFORWARD\r\n"); }, save: () => {} });
    return bindings;
  } });
  addOns.loadAtStart();
  assert.equal(evaluate(ui, `GetBindingKey("KEYS_TOGGLE")`), "", "the account's keys are current");
  evaluate(ui, "LoadBindings(0)");
  assert.equal(evaluate(ui, `GetBindingKey("KEYS_TOGGLE")`), "CTRL-K");
  assert.equal(evaluate(ui, `GetBindingKey("MOVEFORWARD")`), "W");
});
