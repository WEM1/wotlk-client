// Item templates (SMSG_ITEM_QUERY_SINGLE_RESPONSE), item tooltips and the client's item tables
// (src/world/ItemCache.ts, ItemTooltip.ts, src/gateway/EngineTables.ts, src/data/WorldTables.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { readEngineTables } from "../src/gateway/EngineTables.ts";
import { WorldTables } from "../src/data/WorldTables.ts";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldSession } from "../src/net/WorldSession.ts";
import { ItemCache, parseItemTemplate, type ItemTemplate } from "../src/world/ItemCache.ts";
import { itemTooltip, type ItemTooltipHost } from "../src/world/ItemTooltip.ts";
import { itemIdOf } from "../src/world/ItemApi.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

/** An item query answer as AzerothCore writes it (Handlers/ItemHandler.cpp). */
function itemResponse(item: { entry: number; name: string; itemClass: number; subclass: number; quality: number; inventoryType: number;
  stats?: [number, number][]; damage?: [number, number]; armor?: number; delay?: number; bonding?: number; maxCount?: number;
  requiredLevel?: number; allowableClass?: number; description?: string; maxDurability?: number }): PacketWriter {
  const w = new PacketWriter().u32(item.entry).u32(item.itemClass).u32(item.subclass).i32(-1).cString(item.name).u8(0).u8(0).u8(0)
    .u32(1234).u32(item.quality).u32(0).u32(0).i32(100).u32(20).u32(item.inventoryType).i32(item.allowableClass ?? -1).i32(-1)
    .u32(10).u32(item.requiredLevel ?? 0).u32(0).u32(0).u32(0).u32(0).u32(0).u32(0).u32(0).i32(item.maxCount ?? 0).i32(1).u32(0);
  const stats = item.stats ?? [];
  w.u32(stats.length);
  for (const [type, value] of stats) w.u32(type).i32(value);
  w.u32(0).u32(0);
  const [min, max] = item.damage ?? [0, 0];
  w.f32(min).f32(max).u32(0).f32(0).f32(0).u32(0);
  w.u32(item.armor ?? 0);
  for (let school = 0; school < 6; school++) w.i32(school === 1 ? 5 : 0); // +5 fire
  w.u32(item.delay ?? 0).u32(0).f32(0);
  for (let spell = 0; spell < 5; spell++) w.u32(0).u32(0).i32(0).i32(-1).u32(0).i32(-1);
  w.u32(item.bonding ?? 0).cString(item.description ?? "").u32(0).u32(0).u32(0).u32(0).u32(0).i32(0).u32(0).i32(0).i32(0)
    .u32(0).u32(0).u32(item.maxDurability ?? 0).u32(0).u32(0).u32(0).u32(0);
  for (let socket = 0; socket < 3; socket++) w.u32(0).u32(0);
  return w.u32(0).u32(0).u32(0).f32(0).u32(0).u32(0).u32(0);
}

const SWORD = { entry: 25, name: "Abgenutztes Kurzschwert", itemClass: 2, subclass: 7, quality: 1, inventoryType: 21,
  stats: [[7, 3], [31, 10]] as [number, number][], damage: [1, 3] as [number, number], delay: 1900, bonding: 2, maxCount: 1,
  requiredLevel: 5, allowableClass: 1, description: "Alt.", maxDurability: 20 };

test("SMSG_ITEM_QUERY_SINGLE_RESPONSE: the whole template, and an unknown entry", () => {
  const template = parseItemTemplate(itemResponse(SWORD).toUint8Array()) as ItemTemplate;
  assert.equal(template.name, "Abgenutztes Kurzschwert");
  assert.deepEqual(template.stats, [{ type: 7, value: 3 }, { type: 31, value: 10 }]);
  assert.deepEqual(template.damages, [{ min: 1, max: 3, school: 0 }]);
  assert.deepEqual(template.resistances, [0, 5, 0, 0, 0, 0]);
  assert.equal(template.delay, 1900);
  assert.equal(template.bonding, 2);
  assert.equal(template.description, "Alt.");
  assert.equal(template.maxDurability, 20);
  assert.deepEqual(parseItemTemplate(new PacketWriter().u32(999 | 0x80000000).toUint8Array()), { entry: 999, unknown: true });
});

test("the item cache asks once per item and fires GET_ITEM_INFO_RECEIVED", async () => {
  let handler: ((packet: { payload: Uint8Array }) => void) | undefined;
  const sent: number[] = [];
  const session = {
    on: (opcode: number, h: typeof handler) => { if (opcode === OPCODES.SMSG_ITEM_QUERY_SINGLE_RESPONSE) handler = h; return () => {}; },
    send: (opcode: number) => sent.push(opcode),
  } as unknown as WorldSession;
  const events: string[] = [];
  const cache = new ItemCache({ session, emit: (event) => events.push(event) });
  assert.equal(cache.get(25), undefined);
  const waiting = cache.load(25);
  cache.get(25);
  assert.deepEqual(sent, [OPCODES.CMSG_ITEM_QUERY_SINGLE]);
  handler!({ payload: itemResponse(SWORD).toUint8Array() });
  assert.equal((await waiting)?.name, "Abgenutztes Kurzschwert");
  assert.equal(cache.byName("Abgenutztes Kurzschwert")?.entry, 25);
  assert.deepEqual(events, ["GET_ITEM_INFO_RECEIVED"]);
});

test("item tooltip lines: the client's strings in the native order", () => {
  const strings: Record<string, string> = {
    ITEM_BIND_ON_EQUIP: "Wird beim Anlegen gebunden", ITEM_SOULBOUND: "Seelengebunden", ITEM_UNIQUE: "Einzigartig",
    INVTYPE_WEAPONMAINHAND: "Waffenhand", SPEED: "Tempo", DAMAGE_TEMPLATE: "%1$d - %2$d Schaden",
    DPS_TEMPLATE: "(%.1f Schaden pro Sekunde)", ITEM_MOD_STAMINA: "%1$c%2$d Ausdauer", ITEM_RESIST_SINGLE: "%c%d %swiderstand",
    DAMAGE_SCHOOL3: "Feuer", DURABILITY_TEMPLATE: "Haltbarkeit %1$d / %2$d", ITEM_CLASSES_ALLOWED: "Klassen: %s",
    ITEM_MIN_LEVEL: "Benötigt Stufe %d", ITEM_SPELL_TRIGGER_ONEQUIP: "Anlegen:", ITEM_MOD_HIT_RATING: "Erhöht Trefferwertung um %d.",
  };
  // A small stand-in for the client's format (Lua's string.format with positions): %d/%s/%c/%.Nf.
  const format = (pattern: string, ...args: (string | number)[]) => {
    let next = 0;
    return pattern.replace(/%(?:(\d)\$)?(\.\d)?([dscf])/g, (_all, position: string | undefined, precision: string | undefined, kind: string) => {
      const value = args[position ? Number(position) - 1 : next++]!;
      // %c takes a character code, as Lua's string.format: a text there is an error.
      if (kind === "c" && typeof value !== "number") throw new Error("bad argument to 'format' (number expected, got string)");
      return kind === "f" ? Number(value).toFixed(Number(precision?.slice(1) ?? 6)) : kind === "d" ? String(Math.trunc(Number(value)))
        : kind === "c" ? String.fromCharCode(Number(value)) : String(value);
    });
  };
  const host: ItemTooltipHost = {
    text: (name) => strings[name], format,
    color: (name) => (name === "RED_FONT_COLOR" ? { r: 1, g: 0.1, b: 0.1 } : name === "GREEN_FONT_COLOR" ? { r: 0.1, g: 1, b: 0.1 } : { r: 1, g: 1, b: 1 }),
    inventoryToken: (type) => (type === 21 ? "INVTYPE_WEAPONMAINHAND" : undefined),
    subclassName: () => "Schwert",
    qualityColor: () => ({ r: 1, g: 1, b: 1 }),
    classes: () => [{ id: 1, name: "Krieger" }, { id: 2, name: "Paladin" }],
    player: { level: 3, classId: 1 },
    spellText: () => undefined,
  };
  const template = parseItemTemplate(itemResponse(SWORD).toUint8Array()) as ItemTemplate;
  const lines = itemTooltip(template, { durability: 0, maxDurability: 20, flags: 0x1 }, host);
  assert.deepEqual(lines.map((line) => line.right ? `${line.left} | ${line.right}` : line.left), [
    "Abgenutztes Kurzschwert", "Seelengebunden", "Einzigartig", "Waffenhand | Schwert", "1 - 3 Schaden | Tempo 1.90",
    "(1.1 Schaden pro Sekunde)", "+3 Ausdauer", "+5 Feuerwiderstand", "Haltbarkeit 0 / 20", "Klassen: Krieger",
    "Benötigt Stufe 5", "Anlegen: Erhöht Trefferwertung um 10.", "\"Alt.\"",
  ]);
  // Broken and too high a level: red; the equip bonus green.
  assert.equal(lines[8]!.color?.g, 0.1);
  assert.equal(lines[10]!.color?.g, 0.1);
  assert.equal(lines[11]!.color?.g, 1);
});

test("item tooltip spell lines: trigger prefix and the spell's text, in green", () => {
  const strings: Record<string, string> = { ITEM_SPELL_TRIGGER_ONUSE: "Benutzen:", ITEM_SPELL_TRIGGER_ONPROC: "Trefferchance:", ITEM_SPELL_CHARGES: "%d |4Aufladung:Aufladungen;" };
  const host: ItemTooltipHost = {
    text: (name) => strings[name], format: (pattern, ...args) => pattern.replace("%d", String(args[0])),
    color: (name) => (name === "GREEN_FONT_COLOR" ? { r: 0.1, g: 1, b: 0.1 } : { r: 1, g: 1, b: 1 }),
    inventoryToken: () => undefined, subclassName: () => undefined, qualityColor: () => ({ r: 1, g: 1, b: 1 }),
    classes: () => [], player: { level: 1, classId: 1 },
    spellText: (id) => ({ 439: "Stellt 70 bis 90 Gesundheit wieder her.", 18: "Verursacht 5 Schaden." } as Record<number, string>)[id],
  };
  const potion = { ...(parseItemTemplate(itemResponse({ entry: 118, name: "Schwacher Heiltrank", itemClass: 0, subclass: 1, quality: 1, inventoryType: 0 }).toUint8Array()) as ItemTemplate),
    spells: [{ id: 439, trigger: 0, charges: -1, cooldown: -1, category: 4, categoryCooldown: 60000 }, { id: 18, trigger: 2, charges: 3, cooldown: 0, category: 0, categoryCooldown: 0 }, { id: 483, trigger: 6, charges: 0, cooldown: 0, category: 0, categoryCooldown: 0 }] };
  const lines = itemTooltip(potion, undefined, host);
  assert.deepEqual(lines.slice(1).map((line) => line.left), ["Benutzen: Stellt 70 bis 90 Gesundheit wieder her.", "Trefferchance: Verursacht 5 Schaden.", "3 |4Aufladung:Aufladungen;"]);
  assert.equal(lines[1]!.color?.g, 1);
  // Spell lines word wrap, as the native client's do; the charges line does not.
  assert.deepEqual(lines.map((line) => line.wrap === true), [false, true, true, false]);
});

test("item links and ids", () => {
  assert.equal(itemIdOf("|cffffffff|Hitem:49778:0:0:0:0:0:0:0:1|h[Abgenutztes Großschwert]|h|r"), 49778);
  assert.equal(itemIdOf("item:6948"), 6948);
  assert.equal(itemIdOf("6948"), 6948);
  assert.equal(itemIdOf("Ruhestein"), undefined);
});

test("the client's item tables: INVTYPE tokens from Wow.exe, item class names (deDE)", withClient, async () => {
  const engine = readEngineTables(readFileSync(`${CLIENT_DIR}/Wow.exe`));
  assert.equal(engine.inventoryTypes.length, 29);
  assert.equal(engine.inventoryTypes[3], "INVTYPE_SHOULDER");
  assert.equal(engine.inventoryTypes[17], "INVTYPE_2HWEAPON");
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  try {
    const tables = await WorldTables.load("deDE", async (path) => chain.read(path));
    assert.equal(tables.itemClassName(2), "Waffe");
    assert.deepEqual(tables.itemSubclassName(2, 8), { displayName: "Schwert", verboseName: "Zweihandschwerter" });
  } finally {
    chain.close();
  }
});
