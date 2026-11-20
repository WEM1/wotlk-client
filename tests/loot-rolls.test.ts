// Group loot rolls (src/world/LootRolls.ts) fed the packets AzerothCore sent for Patchwerk's loot in
// Naxxramas (10), recorded live: a roll starts, the bind-on-pickup choice asks first, the confirmed
// need goes out, the server's lines for the choice and the roll, the win.

import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { LootRolls, type RollItem } from "../src/world/LootRolls.ts";

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a group loot roll from START_ROLL to ROLL_WON, as Wow.exe 0x6fb2c0 / 0x6fbc70 / 0x6fae40 / 0x6fbb10 handle it", async () => {
  const handlers = new Map<number, (packet: { payload: Uint8Array }) => void>();
  const sent: [number, string][] = [];
  const events: unknown[][] = [];
  const chat: string[] = [];
  // The belt (39261): bind on pickup, epic, any class.
  const belt: RollItem = { name: "Belt", quality: 4, icon: "Interface\\Icons\\INV_Belt_12", link: "[Belt]", bonding: 1, flags2: 0, allowableClass: -1, allowableRace: -1, requiredDisenchantSkill: 375 };
  const rolls = new LootRolls({
    session: { on: (opcode, handler) => handlers.set(opcode, handler), send: (opcode, payload) => sent.push([opcode, Buffer.from(payload).toString("hex")]) },
    emit: (event, ...args) => events.push([event, ...args]),
    // Stand-ins for the GlobalStrings formats, by their names and arguments.
    text: (name) => (name.startsWith("LOOT_ROLL_ROLLED") ? `${name} %d %s %s` : /SELF|YOU/.test(name) ? `${name} %s` : `${name} %s %s`),
    item: (entry) => (entry === 39261 ? belt : undefined),
    load: () => Promise.resolve(),
    chat: (text) => chat.push(text),
    system: (text) => chat.push(`system: ${text}`),
    player: () => ({ guid: 2n, map: 533, classId: 1, race: 1 }),
    nameOf: (guid) => (guid === 2n ? "Webtest" : undefined),
    cvar: () => undefined,
    now: () => 1000,
  });
  const receive = (opcode: number, hex: string) => handlers.get(opcode)!({ payload: bytes(hex) });

  // Item 0x4000000000000034 on map 533, slot 0, the belt, one, 60 s, pass/need/greed (no disenchant).
  receive(OPCODES.SMSG_LOOT_START_ROLL, "340000000000004015020000000000005d99000000000000000000000100000060ea000007");
  await settle();
  assert.deepEqual(events, [["START_LOOT_ROLL", 1, 60000]]);
  assert.deepEqual(rolls.rolls.get(1)!.reasons, [0, 0, 4], "need and greed allowed; disenchant not offered, the item has a skill");

  // Need on a bind-on-pickup item asks first; the confirmed choice goes out: item, slot, type 1.
  rolls.roll(1, 1, false);
  assert.deepEqual(events.at(-1), ["CONFIRM_LOOT_ROLL", 1, 1]);
  assert.equal(sent.length, 0);
  rolls.roll(1, 1, true);
  assert.deepEqual(sent, [[OPCODES.CMSG_LOOT_ROLL, "34000000000000400000000001"]]);
  assert.deepEqual(events.at(-1), ["CANCEL_LOOT_ROLL", 1]);

  // The server's two SMSG_LOOT_ROLL: the choice (number 0, type 0), then the roll (84 for need).
  receive(OPCODES.SMSG_LOOT_ROLL, "00000000000000000000000002000000000000005d9900000000000000000000000000");
  receive(OPCODES.SMSG_LOOT_ROLL, "00000000000000000000000002000000000000005d9900000000000000000000540100");
  receive(OPCODES.SMSG_LOOT_ROLL_WON, "3400000000000040000000005d990000000000000000000002000000000000005401");
  await settle();
  assert.deepEqual(chat, ["LOOT_ROLL_NEED_SELF [Belt]", "LOOT_ROLL_ROLLED_NEED 84 [Belt] Webtest", "LOOT_ROLL_YOU_WON [Belt]"]);
  assert.equal(rolls.rolls.size, 0, "the roll is over");
});

test("a roll for another map is dropped, and a fifth waits until one of four ends", async () => {
  const handlers = new Map<number, (packet: { payload: Uint8Array }) => void>();
  const events: unknown[][] = [];
  const item: RollItem = { name: "Belt", quality: 4, icon: "", link: "[Belt]", bonding: 2, flags2: 0, allowableClass: -1, allowableRace: -1, requiredDisenchantSkill: -1 };
  const rolls = new LootRolls({
    session: { on: (opcode, handler) => handlers.set(opcode, handler), send: () => {} },
    emit: (event, ...args) => events.push([event, ...args]),
    text: () => undefined, item: () => item, load: () => Promise.resolve(), chat: () => {}, system: () => {},
    player: () => ({ guid: 2n, map: 533, classId: 1, race: 1 }), nameOf: () => undefined, cvar: () => undefined, now: () => 0,
  });
  const start = (slot: number, map = 533) => handlers.get(OPCODES.SMSG_LOOT_START_ROLL)!({
    payload: new PacketWriter().u64(0x4000000000000034n).u32(map).u32(slot).u32(39261).u32(0).u32(0).u32(1).u32(60000).u8(7).toUint8Array(),
  });
  start(0, 534);
  for (let slot = 1; slot <= 5; slot++) start(slot);
  await settle();
  assert.deepEqual(events.map((e) => e[1]), [1, 2, 3, 4], "four shown; the other map's roll took no id");
  rolls.roll(1, 2, false); // greed on a bind-on-equip item: no question
  assert.deepEqual(events.slice(-2), [["CANCEL_LOOT_ROLL", 1], ["START_LOOT_ROLL", 5, 60000]]);
});

test("SetOptOutOfLoot (0x52cf00): the flag, CMSG_OPT_OUT_OF_LOOT, and the system line", () => {
  const sent: [number, string][] = [];
  const lines: string[] = [];
  const rolls = new LootRolls({
    session: { on: () => undefined, send: (opcode, payload) => sent.push([opcode, Buffer.from(payload).toString("hex")]) },
    emit: () => {}, text: (name) => name, item: () => undefined, load: () => Promise.resolve(), chat: () => {}, system: (text) => lines.push(text),
    player: () => ({ guid: 2n, map: 533, classId: 1, race: 1 }), nameOf: () => undefined, cvar: () => undefined, now: () => 0,
  });
  rolls.setOptOut(true);
  assert.deepEqual([rolls.optOut, sent, lines], [true, [[OPCODES.CMSG_OPT_OUT_OF_LOOT, "01000000"]], ["OPT_OUT_LOOT_TOGGLE_ON"]]);
});
