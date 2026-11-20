// Macros (src/world/Macros.ts) and their account data (src/world/AccountData.ts), as Wow.exe's
// UIMacros.cpp (0x5668f0 / 0x567c10) and AccountData.cpp (0x6b94c0 / 0x6b9730 / 0x6b9100) keep them.

import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketReader } from "../src/net/PacketReader.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { AccountData, deflate, inflate } from "../src/world/AccountData.ts";
import { parseBindings, serializeBindings } from "../src/world/Bindings.ts";
import { CVars } from "../src/glue/CVars.ts";
import { macroAction, macroIconLists, macroIdOf, macroLines, Macros, parseMacros, resolveMacro, serializeMacros } from "../src/world/Macros.ts";

/** Waits (up to 2 s) for the compression streams, which finish on their own time. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
}

const CACHE = 'MACRO 3 "Zebra Strike" Ability_Warrior_Charge\r\n#showtooltip\r\n/cast Sturmangriff\r\nEND\r\nMACRO 1 "Angriff" INV_Misc_QuestionMark\r\n/startattack\r\nEND\r\n';

test("the macro cache: MACRO id \"name\" icon, the body's lines, END (0x567c10 / 0x5668f0)", () => {
  const macros = parseMacros(CACHE, 0);
  assert.deepEqual(macros.map((m) => [m.id, m.name, m.icon, m.body]), [
    [3, "Zebra Strike", "Ability_Warrior_Charge", "#showtooltip\n/cast Sturmangriff\n"],
    [1, "Angriff", "INV_Misc_QuestionMark", "/startattack\n"],
  ]);
  assert.equal(serializeMacros(macros), CACHE, "written back the same");
  // The character's ids are moved up by 0x1000000.
  assert.equal(parseMacros('MACRO 2 "x" y\r\nEND\r\n', 1)[0]!.id, 0x1000002);
  assert.deepEqual(macroLines("#show\n-- note\n\n/cast A\n/say b\n"), ["/cast A", "/say b"]);
});

test("the two lists: sorted by name, places 1-36 and 37-72, limits 36 and 18, each change saved", () => {
  const saved: [number, string][] = [];
  const events: string[] = [];
  const macros = new Macros({ save: (list, text) => saved.push([list, text]), emit: (event, ...args) => events.push([event, ...args].join(" ")) });
  macros.load(0, CACHE);
  assert.deepEqual([macros.at(1)?.name, macros.at(2)?.name, macros.at(37)], ["Angriff", "Zebra Strike", undefined]);
  const mine = macros.create("Mitte", "INV_Misc_QuestionMark", "/say hallo", 1)!;
  assert.equal(mine.id, 0x1000001);
  assert.equal(macros.placeOf(mine), 37);
  const general = macros.create("Mitte", "INV_Misc_QuestionMark", undefined, 0)!;
  assert.equal(general.id, 4, "after the highest id read");
  assert.equal(macros.placeOf(general), 2, "sorted in between");
  assert.deepEqual(saved.map(([list]) => list), [1, 0]);
  macros.edit(general, "Aaa", undefined, "/dance");
  assert.equal(macros.placeOf(general), 1);
  macros.delete(general);
  assert.equal(macros.lists[0].length, 2);
  for (let i = 1; i < 18; i++) macros.create(`m${i}`, "", "", 1);
  assert.equal(macros.create("full", "", "", 1), undefined, "18 for the character");
  events.length = 0;
  macros.run("#showtooltip\n/cast Sturmangriff\n-- x\n/startattack");
  assert.deepEqual(events, ["EXECUTE_CHAT_LINE /cast Sturmangriff", "EXECUTE_CHAT_LINE /startattack"]);
});

test("account data: the times ask for a type something reads; the text comes zlib-compressed; a save uploads", async () => {
  const handlers = new Map<number, (packet: { payload: Uint8Array }) => void>();
  const sent: { opcode: number; payload: Uint8Array }[] = [];
  const data = new AccountData({ on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode, payload) => sent.push({ opcode, payload: payload ?? new Uint8Array() }) });
  let loaded: string | undefined;
  data.load(4, (text) => { loaded = text; });
  assert.equal(sent.length, 0, "no times yet");
  // Times: server time 1000, a mask with types 0, 2 and 4.
  handlers.get(OPCODES.SMSG_ACCOUNT_DATA_TIMES)!({ payload: new PacketWriter().u32(1000).u8(1).u32(0x15).u32(5).u32(0).u32(900).toUint8Array() });
  assert.deepEqual(sent.map((s) => [s.opcode, new PacketReader(s.payload).u32()]), [[OPCODES.CMSG_REQUEST_ACCOUNT_DATA, 4]]);
  const text = new TextEncoder().encode(CACHE);
  const packed = await deflate(text);
  handlers.get(OPCODES.SMSG_UPDATE_ACCOUNT_DATA)!({ payload: new PacketWriter().u64(1n).u32(4).u32(900).u32(text.length).bytes(packed).toUint8Array() });
  await until(() => loaded !== undefined);
  assert.equal(loaded, CACHE);
  data.save(5, "MACRO 1 \"a\" b\r\nEND\r\n");
  await until(() => sent.at(-1)!.opcode === OPCODES.CMSG_UPDATE_ACCOUNT_DATA);
  const upload = new PacketReader(sent.at(-1)!.payload);
  assert.equal(sent.at(-1)!.opcode, OPCODES.CMSG_UPDATE_ACCOUNT_DATA);
  assert.deepEqual([upload.u32(), upload.u32(), upload.u32()], [5, 1000, 20], "type, the server's time, size");
  assert.equal(new TextDecoder().decode(await inflate(upload.bytes(upload.remaining))), "MACRO 1 \"a\" b\r\nEND\r\n");
  assert.equal(data.serverTime, 1001, "counted up");
});

test("a macro on the action bar: 0x40000000 | id, a character macro's id into the type byte (0x5a7d90)", () => {
  assert.deepEqual(macroAction(3), { type: 0x40, id: 3 });
  assert.deepEqual(macroAction(0x1000002), { type: 0x41, id: 2 });
  assert.equal(macroIdOf({ type: 0x41, id: 2 }), 0x1000002);
  assert.equal(macroIdOf({ type: 0x40, id: 3 }), 3);
  assert.equal(macroIdOf({ type: 0x80, id: 118 }), undefined, "an item");
});

test("the macro icon lists (0x565840): Ability_ / Spell_ and INV_, the question mark first, sorted, no doubles", () => {
  const lists = macroIconLists(["Spell_Nature_Lightning.blp", "INV_Sword_04.blp", "Ability_Warrior_Charge.blp", "ability_warrior_charge.BLP",
    "INV_Misc_QuestionMark.blp", "Achievement_Boss_Archimonde.blp", "spell_fire_fire.tga"]);
  assert.deepEqual(lists.macro, ["INV_Misc_QuestionMark", "Ability_Warrior_Charge", "spell_fire_fire", "Spell_Nature_Lightning"]);
  assert.deepEqual(lists.item, ["INV_Misc_QuestionMark", "INV_Sword_04"]);
});

test("the bindings' text (0x55f1b0 / 0x5641c0): BINDINGMODE, bind, modifiedclick", () => {
  const text = serializeBindings(new Map([["1", "ACTIONBUTTON1"], ["SHIFT-F", "FOCUSTARGET"]]), new Map([["SELFCAST", "ALT"]]));
  assert.equal(text, "BINDINGMODE 0\r\nbind 1 ACTIONBUTTON1\r\nbind SHIFT-F FOCUSTARGET\r\nmodifiedclick SELFCAST ALT\r\n");
  const parsed = parseBindings(text + "BINDINGMODE 1\r\nbind X OTHERMODE\r\n");
  assert.deepEqual([...parsed.keys], [["1", "ACTIONBUTTON1"], ["SHIFT-F", "FOCUSTARGET"]], "mode 1 left out");
  assert.deepEqual([...parsed.modifiedClicks], [["SELFCAST", "ALT"]]);
});

test("account data cache (the WTF files' part): local newer is used and uploaded; server newer is asked for", async () => {
  const handlers = new Map<number, (packet: { payload: Uint8Array }) => void>();
  const sent: { opcode: number; payload: Uint8Array }[] = [];
  const stored = new Map<string, { time: number; text: string }>([["wotlk.accountData.WEBTEST.2.3", { time: 500, text: "bind F9 TOGGLEBACKPACK\r\n" }]]);
  const data = new AccountData({ on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode, payload) => sent.push({ opcode, payload: payload ?? new Uint8Array() }) },
    { get: (key) => stored.get(key), set: (key, entry) => stored.set(key, entry) });
  data.account = "WEBTEST";
  data.character = 2n;
  // The character's times: AzerothCore tells 0 for type 3; the global macros (4) newer on the server.
  handlers.get(OPCODES.SMSG_ACCOUNT_DATA_TIMES)!({ payload: new PacketWriter().u32(1000).u8(1).u32(0x18).u32(0).u32(900).toUint8Array() });
  let bindings: string | undefined;
  data.load(3, (text) => { bindings = text; });
  data.load(4, () => {});
  assert.equal(bindings, "bind F9 TOGGLEBACKPACK\r\n", "from the cache");
  await until(() => sent.some((s) => s.opcode === OPCODES.CMSG_UPDATE_ACCOUNT_DATA));
  assert.deepEqual(sent.map((s) => [s.opcode, new PacketReader(s.payload).u32()]), [[OPCODES.CMSG_REQUEST_ACCOUNT_DATA, 4], [OPCODES.CMSG_UPDATE_ACCOUNT_DATA, 3]].sort((a, b) => a[0]! - b[0]!));
});

test("a macro's spell or item (0x565c40 / 0x5650c0): #show, the first unconditional /cast, conditions, slots", () => {
  const resolver = {
    slash: (name: string) => ({ CAST: ["/cast", "/zauberwirken"], USE: ["/use", "/benutzen"], CASTSEQUENCE: ["/castsequence"], CASTRANDOM: ["/castrandom"], EQUIP: ["/equip"] } as Record<string, string[]>)[name] ?? [],
    options: (text: string) => (text.startsWith("[combat]") ? undefined : text.replace(/^\[[^\]]*\]\s*/, "")),
    itemByName: (name: string) => (name === "Schwacher Heiltrank" ? 118 : undefined),
    spellByName: (name: string) => ({ "Sturmangriff": 100, "Heldenhafter Stoß": 78, "Spalten": 845 } as Record<string, number>)[name],
    slotItem: (numbers: number[]) => (numbers.join(" ") === "13" ? 6948 : undefined),
  };
  assert.deepEqual(resolveMacro("#showtooltip\n/zauberwirken Sturmangriff\n/startattack", resolver), { spell: 100 });
  assert.deepEqual(resolveMacro("#show Spalten\n/cast Sturmangriff", resolver), { spell: 845 }, "#show's argument first");
  assert.deepEqual(resolveMacro("/cast [combat] Heldenhafter Stoß\n/cast [nocombat] Sturmangriff", resolver), { spell: 100 }, "the first condition that holds");
  assert.deepEqual(resolveMacro("/castsequence Spalten, Sturmangriff", resolver), { spell: 845 }, "the sequence's first");
  assert.deepEqual(resolveMacro("/use 13", resolver), { item: 6948 });
  assert.deepEqual(resolveMacro("/benutzen Schwacher Heiltrank", resolver), { item: 118 });
  assert.deepEqual(resolveMacro("#show none\n/cast Sturmangriff", resolver), {}, "none ends it");
  assert.deepEqual(resolveMacro("/say hallo", resolver), {});
});

test("StopMacro ends the running macro's lines (0x564b90 / 0x564db0); the running macro and button", () => {
  const events: string[] = [];
  let macros!: Macros;
  macros = new Macros({ save: () => {}, emit: (event, ...args) => {
    events.push([event, ...args].join(" "));
    if (args[0] === "/stopmacro") { events.push(`running ${macros.running?.name} ${macros.runningButton}`); macros.stop(); }
  } });
  const macro = macros.create("Stop", "", "/say a\n/stopmacro\n/say b", 0)!;
  events.length = 0;
  macros.run(macro.body, macro, "LeftButton");
  assert.deepEqual(events, ["EXECUTE_CHAT_LINE /say a", "EXECUTE_CHAT_LINE /stopmacro", "running Stop LeftButton"]);
  assert.equal(macros.running, undefined, "nothing runs after");
});

test("the account data's CVars (0x512890 / 0x767030): SET lines of a scope's CVars that differ from their defaults", () => {
  const cvars = new CVars(new Map(), "deDE", new Map([["autoLootDefault", "0"], ["cameraDistanceMax", "15"], ["showTargetOfTarget", "0"]]));
  const saved: [number, string][] = [];
  let character: ((text: string) => void) | undefined;
  cvars.attachAccountData({ load: (type, loader) => { if (type === 1) character = loader; }, save: (type, text) => saved.push([type, text]) },
    new Map([["autoLootDefault", 1], ["cameraDistanceMax", 0]]));
  character!('SET autoLootDefault "1"\n');
  assert.equal(cvars.get("autoLootDefault"), "1", "read from the character's");
  cvars.set("cameraDistanceMax", "50");
  cvars.set("showTargetOfTarget", "1");
  assert.deepEqual(saved, [[0, 'SET cameraDistanceMax "50"\n']], "only a kept CVar saves, its scope's text");
});
