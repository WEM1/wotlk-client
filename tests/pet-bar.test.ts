// The vehicle and possess bar (src/world/PetBar.ts) as Wow.exe 0x5d6b90 / 0x5d4ad0 / 0x5a80e0 build it.

import assert from "node:assert/strict";
import test from "node:test";
import { OBJECT_FIELDS as O, OPCODES, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { installPetApi } from "../src/world/PetApi.ts";
import { WorldState, playerFromCharacter } from "../src/world/WorldState.ts";
import type { PacketReader } from "../src/net/PacketReader.ts";
import { PacketReader as Reader } from "../src/net/PacketReader.ts";
import { PetBar } from "../src/world/PetBar.ts";

test("SMSG_PET_SPELLS of the controlled cannon: slots 121-130 name its spells while the seat shows them", async () => {
  // The Antipersonnel Cannon's packet, recorded live: its GUID, then Raketenschuss (49872, kind 8) and empty kinds.
  const hex = "d56700f66c0050f100007800000000000008d0c20008000000090000000a0000000b0000000c0000000d0000000e0000000f00000000000000000000";
  const handlers = new Map<number, (r: PacketReader) => void>();
  const events: string[] = [];
  let charm = 0n, display: number | undefined = 1;
  const wanted: number[][] = [];
  const bar = new PetBar({
    on: (opcode, handler) => handlers.set(opcode, handler), charm: () => charm, abilityDisplay: () => display,
    emit: (event) => events.push(event), want: (ids) => { wanted.push(ids); return Promise.resolve(); },
  });
  handlers.get(OPCODES.SMSG_PET_SPELLS)!(new Reader(Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))));
  assert.equal(bar.guid, 0xf150006cf60067d5n);
  assert.deepEqual(events.splice(0), ["UNIT_PET", "PET_BAR_UPDATE"], "a new pet (0x5d6900), its entries stored (0x5d5ad0)");
  assert.deepEqual(wanted, [[49872]]);
  assert.equal(bar.active, false, "not controlled yet");
  charm = bar.guid;
  bar.refresh();
  assert.deepEqual([bar.active, bar.spellAt(121), bar.spellAt(122), bar.spellAt(120)], [true, 49872, undefined, undefined]);
  assert.deepEqual(events, ["UPDATE_BONUS_ACTIONBAR"]);
  display = 0;
  bar.refresh();
  assert.deepEqual([bar.active, events.slice(1)], [false, ["ACTIONBAR_PAGE_CHANGED", "UPDATE_BONUS_ACTIONBAR"]]);
  await new Promise((resolve) => setImmediate(resolve));
});

test("the pet's bar: HasPetUI, GetPetActionInfo, orders, autocast and the \"pet\" token (PetApi.ts, Wow.exe PetInfo.cpp)", () => {
  const ui = createInterface();
  try {
    const world = new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 3, gender: 0, level: 10, zone: 12, map: 0 }));
    world.player.fields.set(O.OBJECT_FIELD_TYPE, 0x19);
    world.player.fields.set(F.UNIT_FIELD_BYTES_0, 3 << 8);
    const pet = 0xf14000001a000010n;
    world.player.fields.set(F.UNIT_FIELD_SUMMON, Number(pet & 0xffffffffn));
    world.player.fields.set(F.UNIT_FIELD_SUMMON + 1, Number(pet >> 32n));
    const fields = new Map<number, number>([[O.OBJECT_FIELD_TYPE, 0x9], [F.UNIT_FIELD_HEALTH, 120], [F.UNIT_FIELD_PETNUMBER, 7],
      [F.UNIT_FIELD_SUMMONEDBY, 2], [F.UNIT_FIELD_CREATEDBY, 2], [F.UNIT_FIELD_BYTES_2, 0x3 << 16]]);
    world.objects.set(pet, { guid: pet, type: 3, fields, position: undefined, path: undefined } as never);
    const wolf = 0xf13000002a000020n;
    world.target = wolf;
    const handlers = new Map<number, (r: PacketReader) => void>();
    const events: string[] = [];
    const sent: { opcode: number; hex: string }[] = [];
    const bar = new PetBar({ on: (opcode, handler) => handlers.set(opcode, handler), charm: () => 0n, abilityDisplay: () => undefined,
      emit: (event, ...args) => events.push([event, ...args].join(" ")), want: () => Promise.resolve() });
    installPetApi(ui.runtime, {
      world, petBar: bar, spell: (id) => (id === 17253 ? { name: "Bite", rank: "Rank 1", icon: "Ability_Racial_Cannibalize", attributesEx5: 0 } : undefined),
      personality: (id) => (id === 1 ? { thresholds: [0, 333000, 666000], damage: [0.75, 1, 1.25] } : undefined),
      canAttack: (guid) => guid === wolf, send: (opcode, payload) => sent.push({ opcode, hex: Buffer.from(payload).toString("hex") }),
      emit: (event, ...args) => events.push([event, ...args].join(" ")),
    });
    const lua = (code: string) => { ui.runtime.lua.run(`RESULT = (function(...) local o = {} for i = 1, select("#", ...) do o[i] = tostring((select(i, ...))) end return table.concat(o, "|") end)(${code})`, "=test"); ui.runtime.lua.getGlobal("RESULT"); const v = ui.runtime.lua.toString(-1); ui.runtime.lua.pop(1); return v; };
    const str = (v: unknown) => `tostring(${v})`;
    assert.equal(lua(`${str("(HasPetUI())")}, ${str("PetHasActionBar()")}`), "nil|nil", "no SMSG_PET_SPELLS yet");
    assert.equal(world.guidOf("pet"), pet, "the \"pet\" token: UNIT_FIELD_SUMMON");
    // A hunter's wolf: Attack, Follow, Wait, Bite (autocast allowed and on), the three react states; defensive, following.
    const entries = [0x7000002, 0x7000001, 0x7000000, 0xc1000000 | 17253, 0, 0, 0, 0x6000002, 0x6000001, 0x6000000];
    const packet = new PacketWriter().u64(pet).u16(1).u32(0).u32(0x01 | (1 << 8));
    for (const e of entries) packet.u32(e >>> 0);
    packet.u8(0).u8(0);
    handlers.get(OPCODES.SMSG_PET_SPELLS)!(new Reader(packet.toUint8Array()));
    assert.deepEqual(events.splice(0), ["UNIT_PET player", "PET_BAR_UPDATE"]);
    assert.equal(lua(`${str("select(1, HasPetUI())")}, ${str("select(2, HasPetUI())")}, ${str("PetHasActionBar()")}, ${str("GetPetActionsUsable()")}`), "1|1|1|1");
    assert.equal(lua("GetPetActionInfo(1)"), "PET_ACTION_ATTACK|nil|PET_ATTACK_TEXTURE|1|nil|nil|nil", "Attack: a token, not active");
    assert.equal(lua(`${str("select(5, GetPetActionInfo(2))")}, ${str("select(5, GetPetActionInfo(3))")}, ${str("select(5, GetPetActionInfo(9))")}`), "1|nil|1", "following, defensive");
    assert.equal(lua("GetPetActionInfo(4)"), "Bite|Rank 1|Ability_Racial_Cannibalize|nil|nil|1|1");
    assert.equal(lua(`${str("select(6, GetPetActionInfo(4))")}, ${str("select(7, GetPetActionInfo(4))")}, ${str("select(4, GetPetActionInfo(4))")}`), "1|1|nil");
    assert.equal(lua(`${str("IsPetAttackAction(1)")}, ${str("IsPetAttackAction(2)")}, ${str("GetPetActionInfo(5)")}`), "true|false|nil");
    assert.equal(lua(`${str("PetCanBeAbandoned()")}, ${str("PetCanBeRenamed()")}`), "1|1");
    // A hunter's pet: experience, happiness by PetPersonality.dbc row 1 (content: 333000-665999, damage 1.0), no timer.
    fields.set(F.UNIT_FIELD_PETEXPERIENCE, 150); fields.set(F.UNIT_FIELD_PETNEXTLEVELEXP, 1100); fields.set(F.UNIT_FIELD_POWER5, 400000);
    assert.equal(lua("GetPetExperience()"), "150|1100");
    assert.equal(lua("GetPetHappiness()"), "2|100");
    assert.equal(lua("GetPetTimeRemaining()"), "nil");
    // Attack at the target: CMSG_PET_ACTION (pet, 0x07000002, the wolf), IsPetAttackActive on.
    lua("CastPetAction(1)");
    assert.deepEqual(sent.splice(0), [{ opcode: OPCODES.CMSG_PET_ACTION, hex: "1000001a000040f1" + "02000007" + "2000002a000030f1" }]);
    assert.equal(lua(`${str("IsPetAttackActive()")}, ${str("select(5, GetPetActionInfo(1))")}`), "true|1");
    lua("PetStopAttack()");
    assert.deepEqual(sent.splice(0).map((s) => s.opcode), [OPCODES.CMSG_PET_STOP_ATTACK]);
    // Passive: set at once, then sent; Bite's autocast off: CMSG_PET_SET_ACTION (pet, slot 3, the entry without bit 30).
    lua("PetPassiveMode()");
    assert.equal(lua(`${str("select(5, GetPetActionInfo(10))")}, ${str("select(5, GetPetActionInfo(9))")}`), "1|nil");
    lua("TogglePetAutocast(4)");
    assert.deepEqual(sent.splice(0), [
      { opcode: OPCODES.CMSG_PET_ACTION, hex: "1000001a000040f1" + "00000006" + "2000002a000030f1" },
      { opcode: OPCODES.CMSG_PET_SET_ACTION, hex: "1000001a000040f1" + "03000000" + "65430081" },
    ]);
    assert.equal(lua(`${str("select(7, GetPetActionInfo(4))")}`), "nil");
    // Stunned: orders refused, a spell too (its AttributesEx5 has no 0x8).
    fields.set(F.UNIT_FIELD_FLAGS, 0x40000);
    assert.equal(lua(`${str("GetPetActionsUsable()")}, ${str("GetPetActionSlotUsable(4)")}, ${str("GetPetActionSlotUsable(1)")}`), "nil|nil|nil");
    assert.equal(lua(`${str("pcall(CastPetAction, 12)")}, ${str("select(2, pcall(GetPetActionSlotUsable))")}`), "false|Usage: GetPetActionSlotsUsable(index)");
  } finally {
    ui.runtime.close();
  }
});
