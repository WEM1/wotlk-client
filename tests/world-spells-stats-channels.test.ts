// Spells and the action bar, character stats and chat channels (src/world/Spells.ts, StatsApi.ts,
// Channels.ts, src/gateway/SpellRecords.ts) against packets built as AzerothCore builds them.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { SpellRecords, type SpellRecord } from "../src/gateway/SpellRecords.ts";
import { ItemRecords } from "../src/gateway/ItemRecords.ts";
import { WorldTables } from "../src/data/WorldTables.ts";
import { OPCODES, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { PacketReader } from "../src/net/PacketReader.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldSession } from "../src/net/WorldSession.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { Channels, CHANNEL_FLAG } from "../src/world/Channels.ts";
import { Spells, ACTION_BUTTONS, ACTION_TYPE } from "../src/world/Spells.ts";
import { installStatsApi } from "../src/world/StatsApi.ts";
import { WorldState, playerFromCharacter } from "../src/world/WorldState.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

/** A world session whose packets the test delivers and whose sends it reads. */
function fakeSession() {
  const handlers = new Map<number, ((packet: { payload: Uint8Array }) => void)[]>();
  const sent: { opcode: number; payload: Uint8Array }[] = [];
  const session = {
    on(opcode: number, handler: (packet: { payload: Uint8Array }) => void) {
      handlers.set(opcode, [...handlers.get(opcode) ?? [], handler]);
      return () => {};
    },
    send(opcode: number, payload: Uint8Array) { sent.push({ opcode, payload }); },
  } as unknown as WorldSession;
  const deliver = (opcode: number, writer: PacketWriter) => {
    for (const handler of handlers.get(opcode) ?? []) handler({ payload: writer.toUint8Array() });
  };
  return { session, sent, deliver };
}

const record = (id: number, name: string, lines: { id: number; category: number; name: string }[], attributes = 0, rank = "", attributesEx4 = 0): SpellRecord => ({
  id, name, rank, icon: `Interface\\Icons\\${name}`, attributes, attributesEx4, attributesEx5: 0, school: 1, powerType: 1, manaCost: 0, castTime: 0,
  minRange: 0, maxRange: 5, reagents: [], attributesEx2: 0, attributesEx6: 0, targets: 0, targetCreatureType: 0, implicitTargets: [], range: undefined, shapeshiftForm: 0, visual: 0, speed: 0, auraVision: 0, skillLines: lines,
  text: { description: "", duration: 0, durationPerLevel: 0, maxDuration: 0, procChance: 0, procCharges: 0, stackAmount: 0, recoveryTime: 0, categoryRecoveryTime: 0, category: 0, startRecoveryCategory: 0, startRecoveryTime: 0, maxTargets: 0, effects: [] },
});
const tick = () => new Promise((done) => setImmediate(done));

test("spells: the initial list, the book's tabs and the server's action buttons", async () => {
  const { session, deliver } = fakeSession();
  const events: string[] = [];
  const spells = new Spells({ session, emit: (event) => events.push(event), text: () => undefined });
  const arms = { id: 26, category: 7, name: "Waffen" };
  const known = new Map([
    [78, record(78, "Heldenhafter Stoß", [arms])],
    [6603, record(6603, "Angreifen", [{ id: 95, category: 6, name: "Verteidigung" }])],
    [668, record(668, "Gemeinsprache", [{ id: 98, category: 10, name: "Gemeinsprache" }], 0x80)],
    [45927, record(45927, "Freund beschwören", [{ id: 183, category: 12, name: "ALLGEMEIN (DND)" }], 0, "", 0x8000)],
    [772, record(772, "Verwunden", [arms], 0, "Rang 1")],
    [6546, record(6546, "Verwunden", [arms], 0, "Rang 2")],
  ]);
  await spells.configure(async (ids) => ids.flatMap((id) => known.get(id) ?? []), { nameKey: "GENERAL_SPELLS", icon: "Interface\\Icons\\Ability_Kick" },
    [{ name: "Furor", icon: "", order: 1 }, { name: "Waffen", icon: "", order: 0 }]);

  const ids = [78, 6603, 668, 45927, 6546, 772];
  const initial = new PacketWriter().u8(0).u16(ids.length);
  for (const id of ids) initial.u32(id).u16(0);
  deliver(OPCODES.SMSG_INITIAL_SPELLS, initial.u16(0));
  const buttons = new PacketWriter().u8(1);
  for (let slot = 0; slot < ACTION_BUTTONS; slot++) buttons.u32(slot === 0 ? 6603 : slot === 1 ? 78 : slot === 11 ? (ACTION_TYPE.item << 24) | 6948 : 0);
  deliver(OPCODES.SMSG_ACTION_BUTTONS, buttons);
  await tick();

  // General first, then the talent tabs in TalentTab order; the hidden language spell and the
  // "not in spellbook" one are not in the book; ranks in order.
  assert.deepEqual(spells.tabs.map((tab) => [tab.nameKey ?? tab.name, tab.spells.map((spell) => spell.id), tab.offset]),
    [["GENERAL_SPELLS", [6603], 0], ["Waffen", [78, 772, 6546], 1], ["Furor", [], 4]]);
  assert.equal(spells.atIndex(2)?.id, 78);
  assert.equal(spells.indexOf(6603), 1);
  // The highest-rank view: Verwunden once (rank 2), its slot mapping back to the full book.
  assert.deepEqual(spells.tabs.map((tab) => [tab.highest.map((spell) => spell.id), tab.highestOffset]), [[[6603], 0], [[78, 6546], 1], [[], 3]]);
  assert.equal(spells.slotFromHighestRank(3), 4);
  assert.equal(spells.slotFromHighestRank(2), 2);
  assert.deepEqual(spells.action(1), { type: ACTION_TYPE.spell, id: 6603 });
  assert.deepEqual(spells.action(12), { type: ACTION_TYPE.item, id: 6948 });
  assert.equal(spells.action(3), undefined);
  assert.ok(events.includes("SPELLS_CHANGED") && events.includes("ACTIONBAR_SLOT_CHANGED"));
});

test("stats: UnitStat, armor, attack power and ratings from the update fields", () => {
  const ui = createInterface();
  try {
    const world = new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 1, gender: 0, level: 1, zone: 12, map: 0 }));
    const floatBits = (value: number) => { const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, value); return view.getUint32(0); };
    const fields = world.player.fields;
    fields.set(F.UNIT_FIELD_STAT0, 25).set(F.UNIT_FIELD_POSSTAT0, 3).set(F.UNIT_FIELD_NEGSTAT0, 0xffffffff); // 25 with +3 and -1
    fields.set(F.UNIT_FIELD_RESISTANCES, 42);
    fields.set(F.UNIT_FIELD_ATTACK_POWER, 29).set(F.UNIT_FIELD_ATTACK_POWER_MODS, (0xfffe << 16) | 5); // +5, -2
    fields.set(F.UNIT_FIELD_MINDAMAGE, floatBits(9.5)).set(F.UNIT_FIELD_MAXDAMAGE, floatBits(11.5));
    fields.set(F.PLAYER_DODGE_PERCENTAGE, floatBits(7.25));
    fields.set(F.PLAYER_FIELD_COMBAT_RATING_1 + 5, 28); // rating 6, hit
    fields.set(F.PLAYER_EXPERTISE, 10);
    fields.set(F.UNIT_FIELD_BASEATTACKTIME, 2900).set(F.UNIT_FIELD_BASEATTACKTIME + 1, 2000);
    let offHandWeapon = false;
    installStatsApi(ui.runtime, { world, ratingPerPercent: (rating) => (rating === 6 ? 14 : undefined), hasOffHandWeapon: () => offHandWeapon });
    ui.runtime.lua.run(`speed = { UnitAttackSpeed("player") }`, "=test");
    offHandWeapon = true;
    ui.runtime.lua.run(`speed2 = { UnitAttackSpeed("player") }
      result = { UnitStat("player", 1) }
      armor = { UnitArmor("player") }; ap = { UnitAttackPower("player") }; damage = { UnitDamage("player") }
      dodge = GetDodgeChance(); hit = GetCombatRatingBonus(6); expertise = { GetExpertisePercent() }`, "=test");
    const table = (name: string) => {
      ui.runtime.lua.getGlobal(name);
      const values: number[] = [];
      for (let index = 1; ui.runtime.lua.rawGetI(-1, index) !== 0; index++) { values.push(ui.runtime.lua.toNumber(-1)!); ui.runtime.lua.pop(1); }
      ui.runtime.lua.pop(2);
      return values;
    };
    const number = (name: string) => { ui.runtime.lua.getGlobal(name); const value = ui.runtime.lua.toNumber(-1); ui.runtime.lua.pop(1); return value; };
    // The off-hand speed only with a weapon in the off hand (the server sends one regardless).
    // Milliseconds times the float 0.001 (Wow.exe 0x610a00, 0x9e1134).
    const ms = (value: number) => value * Math.fround(0.001);
    assert.deepEqual(table("speed"), [ms(2900)]);
    assert.deepEqual(table("speed2"), [ms(2900), ms(2000)]);
    assert.deepEqual(table("result"), [25, 25, 3, -1], "the stat, the stat not under 0, its buffs (0x610300)");
    assert.deepEqual(table("armor"), [42, 42, 42, 0, 0]);
    assert.deepEqual(table("ap"), [29, 5, -2]);
    assert.deepEqual(table("damage").slice(0, 2), [9.5, 11.5]);
    assert.equal(number("dodge"), 7.25);
    assert.equal(number("hit"), 2);
    assert.deepEqual(table("expertise"), [2.5, 0]);
  } finally {
    ui.runtime.close();
  }
});

test("channels: starting joins, the join notice and text emotes", () => {
  const { session, sent, deliver } = fakeSession();
  const events: unknown[][] = [];
  const channels = new Channels({ session, player: { guid: 2n, name: "Webtest" }, emit: (...args) => events.push(args), nameOf: (guid) => (guid === 5n ? "Anna" : undefined) });
  channels.configure([
    { id: 1, flags: CHANNEL_FLAG.initial | CHANNEL_FLAG.zoneDependent, pattern: "Allgemein - %s", name: "Allgemein" },
    { id: 2, flags: CHANNEL_FLAG.initial | CHANNEL_FLAG.zoneDependent | CHANNEL_FLAG.cityOnly, pattern: "Handel - %s", name: "Handel" },
    { id: 22, flags: CHANNEL_FLAG.initial | CHANNEL_FLAG.zoneDependent, pattern: "LokaleVerteidigung - %s", name: "LokaleVerteidigung" },
  ], [{ id: 101, token: "WAVE", texts: ["%1$s winkt %2$s zu.", "%s winkt Euch zu.", "Ihr winkt %s zu.", undefined, "%s winkt.", undefined, "Ihr winkt."] }]);

  // Outside a city the trade channel is not joined.
  channels.joinStarting("Wald von Elwynn", false);
  const joins = sent.filter((packet) => packet.opcode === OPCODES.CMSG_JOIN_CHANNEL).map((packet) => {
    const reader = new PacketReader(packet.payload);
    const zoneId = reader.u32(); reader.u8(); reader.u8();
    return [zoneId, reader.cString()];
  });
  assert.deepEqual(joins, [[1, "Allgemein - Wald von Elwynn"], [22, "LokaleVerteidigung - Wald von Elwynn"]]);

  deliver(OPCODES.SMSG_CHANNEL_NOTIFY, new PacketWriter().u8(0x02).cString("Allgemein - Wald von Elwynn").u8(0x18).u32(1).u32(0));
  assert.deepEqual(channels.joined, [{ number: 1, name: "Allgemein - Wald von Elwynn", zoneId: 1 }]);
  // FrameXML compares arg10 (the channel instance) with 0, so it must be a number.
  assert.deepEqual(events.at(-1), ["CHAT_MSG_CHANNEL_NOTICE", "YOU_JOINED", "", "", "1. Allgemein - Wald von Elwynn", "", "", 1, 1, "Allgemein - Wald von Elwynn", 0, 0, ""]);

  assert.equal(channels.emote("wave", 0n), true);
  deliver(OPCODES.SMSG_TEXT_EMOTE, new PacketWriter().u64(2n).u32(101).u32(0).u32(1).u8(0));
  assert.equal(events.at(-1)?.[1], "Ihr winkt.");
  deliver(OPCODES.SMSG_TEXT_EMOTE, new PacketWriter().u64(5n).u32(101).u32(0).u32(8).cString("Webtest"));
  assert.equal(events.at(-1)?.[1], "Anna winkt Euch zu.");
  assert.equal(channels.emote("NOSUCHEMOTE", 0n), false);
});

test("the client's tables: spell records, chat channels and emotes (enGB, deDE)", withClient, async () => {
  const [spell] = await new SpellRecords(new ClientFiles(CLIENT_DIR)).records("enGB", [78]);
  assert.equal(spell?.name, "Heroic Strike");
  assert.equal(spell?.rank, "Rank 1");
  assert.ok(spell?.skillLines.some((line) => line.category === 7 && line.name === "Arms"));
  assert.equal(spell?.attributesEx4, 0);
  // Item.dbc: the Worn Shortsword (25) is a one-handed sword with its inventory icon.
  const [sword] = await new ItemRecords(new ClientFiles(CLIENT_DIR)).records("enGB", [25]);
  assert.deepEqual(sword, { id: 25, itemClass: 2, subclass: 7, inventoryType: 21, icon: "Interface\\Icons\\INV_Sword_04", display: 1542, sheath: 3 });

  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  try {
    const tables = await WorldTables.load("deDE", async (path) => chain.read(path));
    const general = tables.chatChannels().find((channel) => channel.id === 1);
    assert.equal(general?.pattern, "Allgemein - %s");
    assert.ok(general!.flags & CHANNEL_FLAG.initial);
    assert.equal(tables.emotes().find((emote) => emote.token === "WAVE")?.texts[6], "Ihr winkt.");
    // CharTitles by bit index: 1 is the first Alliance PvP rank.
    assert.deepEqual(tables.titles().get(1), { name: "Gefreiter %s", femaleName: "Gefreite %s" });
  } finally {
    chain.close();
  }
});

test("casting Attack (6603) toggles the auto attack; it is never sent as a cast", () => {
  const { session, sent } = fakeSession();
  let toggled = 0;
  const spells = new Spells({ session, emit: () => {}, text: () => undefined, target: () => 0x55n, attack: () => { toggled++; } });
  spells.cast(6603);
  assert.equal(toggled, 1);
  assert.equal(sent.length, 0);
  spells.cast(78);
  assert.equal(sent.length, 1);
});

test("targeting mode (0x80cce0): a ground spell waits for a spot, an item's use for an item; SpellStopTargeting lets go", () => {
  const { session, sent } = fakeSession();
  const events: string[] = [];
  const spells = new Spells({ session, emit: (event) => events.push(event), text: () => undefined, target: () => 0x55n });
  spells.records.set(10, { ...record(10, "Blizzard", []), targets: 0x40 });
  spells.cast(10);
  assert.deepEqual([spells.targeting, sent.length], [{ id: 10, mask: 0x40 }, 0]);
  spells.castAt([-9083.5, -318, 73.5]);
  const cast = new PacketReader(sent[0]!.payload);
  assert.equal(sent[0]!.opcode, OPCODES.CMSG_CAST_SPELL);
  assert.deepEqual([cast.u8(), cast.u32(), cast.u8(), cast.u32(), cast.u8(), cast.f32(), cast.f32(), cast.f32()], [1, 10, 0, 0x40, 0, -9083.5, -318, 73.5]);
  assert.equal(spells.targeting, undefined);
  // The sharpening stone: its use waits for the weapon and goes out as CMSG_USE_ITEM with it.
  spells.startTargeting(2828, 0x10, { position: [255, 23], guid: 0x4000000000000030n });
  assert.equal(spells.castOnItem(0x4000000000000012n), true);
  const use = new PacketReader(sent[1]!.payload);
  assert.equal(sent[1]!.opcode, OPCODES.CMSG_USE_ITEM);
  assert.deepEqual([use.u8(), use.u8(), use.u8(), use.u32(), use.u64(), use.u32(), use.u8(), use.u32()], [255, 23, 2, 2828, 0x4000000000000030n, 0, 0, 0x10]);
  spells.startTargeting(10, 0x40);
  assert.deepEqual([spells.stopTargeting(), spells.stopTargeting(), spells.targeting], [true, false, undefined]);
  assert.ok(events.includes("CURRENT_SPELL_CAST_CHANGED"));
});

test("the cast's own target (0x80c790): the target if the spell takes it, else oneself with autoSelfCast, else an error or aiming", () => {
  const { session, sent } = fakeSession();
  const errors: unknown[] = [];
  let target: bigint | undefined = 0x77n;
  let selfCast = "1";
  const hostile = new Set([0x77n]);
  const spells = new Spells({
    session, text: (name) => name, emit: (event, ...args) => { if (event === "UI_ERROR_MESSAGE") errors.push(args[0]); },
    target: () => target, playerGuid: () => 2n, cvar: () => selfCast,
    friendly: (guid) => !hostile.has(guid),
    // An enemy spell takes the hostile unit, a friendly one the others.
    canTarget: (spell, guid) => (spell.implicitTargets[0] === 6 ? hostile.has(guid) : !hostile.has(guid)),
  });
  spells.records.set(78, { ...record(78, "Heroic Strike", []), implicitTargets: [6, 0, 0] });
  spells.records.set(2050, { ...record(2050, "Lesser Heal", []), implicitTargets: [21, 0, 0] });
  spells.records.set(2457, { ...record(2457, "Battle Stance", []), implicitTargets: [1, 0, 0] });
  const targetOf = (i: number) => { const r = new PacketReader(sent[i]!.payload); r.u8(); r.u32(); r.u8(); const flags = r.u32(); return flags === 0 ? 0n : r.packedGuid(); };
  spells.cast(78);
  spells.cast(2050);
  spells.cast(2457);
  assert.deepEqual([0, 1, 2].map(targetOf), [0x77n, 2n, 0n], "the enemy, oneself (the target is hostile), nobody");
  selfCast = "0";
  spells.cast(2050);
  assert.deepEqual([sent.length, spells.targeting], [3, { id: 2050, mask: 0x100 }], "no self-cast: it waits for a friend");
  spells.stopTargeting();
  target = undefined;
  spells.cast(78);
  hostile.delete(0x77n); target = 0x77n;
  spells.cast(78);
  assert.deepEqual(errors, ["SPELL_FAILED_BAD_IMPLICIT_TARGETS", "SPELL_FAILED_BAD_TARGETS"]);
});
