// The player's casts and cooldowns (src/world/Casting.ts) and the item-use packet (src/world/CastApi.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import type { SpellRecord } from "../src/gateway/SpellRecords.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { useItemPayload } from "../src/world/CastApi.ts";
import { Casting } from "../src/world/Casting.ts";
import type { ItemSpell } from "../src/world/ItemCache.ts";

const PLAYER = 0x2an;
const HEARTHSTONE = 8690;
const FROSTBOLT = 116;

const record = (id: number, name: string, text: Partial<SpellRecord["text"]>): SpellRecord => ({
  id, name, rank: "", icon: "", attributes: 0, attributesEx4: 0, attributesEx5: 0, school: 1, powerType: 0, manaCost: 0, castTime: 0, minRange: 0, maxRange: 0, reagents: [], attributesEx2: 0, attributesEx6: 0, targets: 0, targetCreatureType: 0, implicitTargets: [], range: undefined,
  shapeshiftForm: 0, visual: 0, speed: 0, auraVision: 0, skillLines: [],
  text: { description: "", duration: 0, durationPerLevel: 0, maxDuration: 0, procChance: 101, procCharges: 0, stackAmount: 0,
    recoveryTime: 0, categoryRecoveryTime: 0, category: 0, startRecoveryCategory: 0, startRecoveryTime: 0, maxTargets: 0, effects: [], ...text },
});
const SPELLS = new Map([
  // Ruhestein: category 1176 with 30 minutes, the global cooldown (category 133, 1.5 s).
  [HEARTHSTONE, record(HEARTHSTONE, "Ruhestein", { category: 1176, categoryRecoveryTime: 1800000, startRecoveryCategory: 133, startRecoveryTime: 1500 })],
  [FROSTBOLT, record(FROSTBOLT, "Frostblitz", { startRecoveryCategory: 133, startRecoveryTime: 1500 })],
]);

function setup() {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const events: unknown[][] = [];
  let now = 1000;
  const casting = new Casting({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; } },
    player: { guid: PLAYER },
    spell: (id) => SPELLS.get(id),
    emit: (...args) => events.push(args),
    now: () => now,
  });
  const receive = (opcode: number, payload: PacketWriter) => handlers.get(opcode)!({ opcode, payload: payload.toUint8Array() });
  // Packed item-or-caster GUID, packed caster GUID, cast count, spell, cast flags, cast time.
  const header = (spellId: number, castTime: number) => new PacketWriter().packedGuid(PLAYER).packedGuid(PLAYER).u8(1).u32(spellId).u32(0).i32(castTime);
  return { casting, events, receive, header, advance: (ms: number) => { now += ms; }, now: () => now };
}

test("PacketWriter.packedGuid: a mask byte, then the GUID's non-zero bytes", () => {
  assert.deepEqual([...new PacketWriter().packedGuid(0x2an).toUint8Array()], [0x01, 0x2a]);
  assert.deepEqual([...new PacketWriter().packedGuid(0x4000_0000_0000_0102n).toUint8Array()], [0x83, 0x02, 0x01, 0x40]);
  assert.deepEqual([...new PacketWriter().packedGuid(0n).toUint8Array()], [0x00]);
});

test("CMSG_USE_ITEM: bag, slot, cast count, spell, item GUID, glyph, flags, self target", () => {
  const bytes = useItemPayload([255, 23], 3, HEARTHSTONE, 0x4000_0000_0000_0010n);
  assert.deepEqual([...bytes], [
    255, 23, 3, 0xf2, 0x21, 0, 0, // bag, slot, cast count, spell 8690
    0x10, 0, 0, 0, 0, 0, 0, 0x40, // item GUID
    0, 0, 0, 0, 0, 0, 0, 0, 0, // glyph index, cast flags, target mask
  ]);
});

test("a cast with a cast time: start, then succeeded and stop; the item's cooldowns start on SPELL_GO", () => {
  const { casting, events, receive, header, advance, now } = setup();
  const itemSpell: ItemSpell = { id: HEARTHSTONE, trigger: 0, charges: -1, cooldown: -1, category: 1176, categoryCooldown: 1800000 };
  casting.sent(HEARTHSTONE, itemSpell);
  // The global cooldown starts when the cast is sent.
  assert.deepEqual(casting.cooldown(FROSTBOLT), { start: 1000, duration: 1500 });
  receive(OPCODES.SMSG_SPELL_START, header(HEARTHSTONE, 10000));
  assert.deepEqual(casting.cast, { castId: 1, spellId: HEARTHSTONE, start: 1000, end: 11000 });
  assert.deepEqual(events.find((each) => each[0] === "UNIT_SPELLCAST_START"), ["UNIT_SPELLCAST_START", "player", "Ruhestein", "", 1]);
  advance(10000);
  assert.equal(casting.cooldown(FROSTBOLT), undefined, "the global cooldown is over");
  receive(OPCODES.SMSG_SPELL_GO, header(HEARTHSTONE, 0));
  assert.equal(casting.cast, undefined);
  const names = events.map((each) => each[0]);
  assert.deepEqual(names.slice(names.indexOf("UNIT_SPELLCAST_SUCCEEDED"), names.indexOf("UNIT_SPELLCAST_STOP") + 1), ["UNIT_SPELLCAST_SUCCEEDED", "UNIT_SPELLCAST_STOP"]);
  assert.ok(names.includes("BAG_UPDATE_COOLDOWN"));
  assert.deepEqual(casting.cooldown(HEARTHSTONE, itemSpell), { start: now(), duration: 1800000 });
  advance(1800000);
  assert.equal(casting.cooldown(HEARTHSTONE, itemSpell), undefined);
});

test("an interrupted cast: interrupted, then stop, and no cooldown", () => {
  const { casting, events, receive, header } = setup();
  casting.sent(HEARTHSTONE);
  receive(OPCODES.SMSG_SPELL_START, header(HEARTHSTONE, 10000));
  receive(OPCODES.SMSG_SPELL_FAILURE, new PacketWriter().packedGuid(PLAYER).u8(1).u32(HEARTHSTONE).u8(0x28));
  assert.equal(casting.cast, undefined);
  assert.deepEqual(events.slice(-2).map((each) => each[0]), ["UNIT_SPELLCAST_INTERRUPTED", "UNIT_SPELLCAST_STOP"]);
  assert.equal(casting.cooldown(HEARTHSTONE)?.duration, 1500, "only the global cooldown");
});

test("casts of others are ignored; SMSG_SPELL_COOLDOWN overrides a spell's recovery", () => {
  const { casting, events, receive, now } = setup();
  receive(OPCODES.SMSG_SPELL_START, new PacketWriter().packedGuid(7n).packedGuid(7n).u8(1).u32(FROSTBOLT).u32(0).i32(3000));
  assert.equal(casting.cast, undefined);
  assert.equal(events.length, 0);
  receive(OPCODES.SMSG_SPELL_COOLDOWN, new PacketWriter().u64(PLAYER).u8(0).u32(FROSTBOLT).u32(8000));
  assert.deepEqual(casting.cooldown(FROSTBOLT), { start: now(), duration: 8000 });
  // SMSG_CLEAR_COOLDOWN (0x804010 -> 0x802970: u32 spell, u64 GUID) ends it.
  receive(OPCODES.SMSG_CLEAR_COOLDOWN, new PacketWriter().u32(FROSTBOLT).u64(PLAYER));
  assert.equal(casting.cooldown(FROSTBOLT), undefined);
});

test("the pet's cooldowns are kept apart (0x806dd0 with the pet's GUID): PET_BAR_UPDATE_COOLDOWN", () => {
  const PET = 0xf140000003000002n;
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const events: unknown[][] = [];
  const casting = new Casting({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; } },
    player: { guid: PLAYER }, spell: (id) => SPELLS.get(id), emit: (...args) => events.push(args), now: () => 1000, pet: () => PET,
  });
  const receive = (opcode: number, payload: PacketWriter) => handlers.get(opcode)!({ opcode, payload: payload.toUint8Array() });
  receive(OPCODES.SMSG_SPELL_COOLDOWN, new PacketWriter().u64(PET).u8(0).u32(17253).u32(10000));
  assert.deepEqual([casting.petCooldown(17253), casting.cooldown(17253)], [{ start: 1000, duration: 10000 }, undefined]);
  assert.deepEqual(events, [["PET_BAR_UPDATE_COOLDOWN"]]);
  receive(OPCODES.SMSG_CLEAR_COOLDOWN, new PacketWriter().u32(17253).u64(PET));
  assert.equal(casting.petCooldown(17253), undefined);
  // Another unit's cooldowns are not the client's.
  receive(OPCODES.SMSG_SPELL_COOLDOWN, new PacketWriter().u64(0xf130000001000001n).u8(0).u32(17253).u32(10000));
  assert.equal(casting.petCooldown(17253), undefined);
});

test("SMSG_INITIAL_SPELLS: running cooldowns come back back-dated to their full recovery", async () => {
  const { casting, receive, now } = setup();
  const itemSpell: ItemSpell = { id: HEARTHSTONE, trigger: 0, charges: -1, cooldown: -1, category: 1176, categoryCooldown: -1 };
  // Two spells, then the Hearthstone (item 6948) with 20 minutes of its category left. The count says
  // two cooldowns, as AzerothCore writes it when it leaves one out; the packet holds one.
  const packet = new PacketWriter().u8(0).u16(2).u32(FROSTBOLT).u16(0).u32(HEARTHSTONE).u16(0)
    .u16(2).u32(HEARTHSTONE).u16(6948).u16(1176).u32(0).u32(1200000);
  receive(OPCODES.SMSG_INITIAL_SPELLS, packet);
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The template sets no category cooldown, so the spell's 30 minutes, started 10 minutes ago.
  assert.deepEqual(casting.cooldown(HEARTHSTONE, itemSpell), { start: now() - 600000, duration: 1800000 });
});

test("channels: MSG_CHANNEL_START and _UPDATE, the player's channel events and its time; 0 left ends it", () => {
  const { casting, events, receive, advance } = setup();
  receive(OPCODES.MSG_CHANNEL_START, new PacketWriter().packedGuid(PLAYER).u32(FROSTBOLT).i32(3000));
  assert.deepEqual(events.at(-1), ["UNIT_SPELLCAST_CHANNEL_START", "player", "Frostblitz", "", casting.channel!.castId]);
  assert.deepEqual([casting.channel!.start, casting.channel!.end], [1000, 4000]);
  advance(1000);
  receive(OPCODES.MSG_CHANNEL_UPDATE, new PacketWriter().packedGuid(PLAYER).u32(1500));
  assert.equal(events.at(-1)![0], "UNIT_SPELLCAST_CHANNEL_UPDATE");
  assert.equal(casting.channel!.end, 3500, "the time left from now");
  receive(OPCODES.MSG_CHANNEL_UPDATE, new PacketWriter().packedGuid(PLAYER).u32(0));
  assert.equal(events.at(-1)![0], "UNIT_SPELLCAST_CHANNEL_STOP");
  assert.equal(casting.channel, undefined);
});

test("SMSG_PET_SPELLS' cooldowns seed the pet's store (0x5d6b90 -> 0x805b10)", () => {
  const PET = 0xf140000003000002n;
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const casting = new Casting({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; } },
    player: { guid: PLAYER }, spell: (id) => SPELLS.get(id), emit: () => {}, now: () => 1000, pet: () => PET,
  });
  const packet = new PacketWriter().u64(PET).u16(1).u32(0).u32(0x0101);
  for (let i = 0; i < 10; i++) packet.u32(0);
  packet.u8(1).u32(17253).u8(1).u32(17253).u16(0).u32(4000).u32(0x80000000);
  handlers.get(OPCODES.SMSG_PET_SPELLS)!({ opcode: OPCODES.SMSG_PET_SPELLS, payload: packet.toUint8Array() });
  assert.deepEqual(casting.petCooldown(17253), { start: 1000, duration: 4000 });
  handlers.get(OPCODES.SMSG_PET_SPELLS)!({ opcode: OPCODES.SMSG_PET_SPELLS, payload: new PacketWriter().u64(0n).toUint8Array() });
  assert.equal(casting.petCooldown(17253), undefined, "no pet: the store starts over");
});
