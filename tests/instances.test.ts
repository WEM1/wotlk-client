// Instances (src/world/Instances.ts): dungeon and raid difficulty as Wow.exe 0x515790 / 0x515810 /
// 0x526050 / 0x5261a0 / 0x525530 / 0x5255a0 / 0x524720 / 0x524780 keep and announce it, resets, and
// the lock warning (0x513b20 / 0x516340 / 0x52bb10).

import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import type { PacketReader } from "../src/net/PacketReader.ts";
import { PacketReader as Reader } from "../src/net/PacketReader.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { Instances, type InstancesGroup } from "../src/world/Instances.ts";

function setup(group: InstancesGroup, map = 0) {
  const handlers = new Map<number, (reader: PacketReader) => void>();
  const sent: [number, number[]][] = [];
  const messages: [number, ...string[]][] = [];
  const system: string[] = [];
  const events: string[] = [];
  const clock = { now: 0 };
  const difficulty = new Instances({
    group, on: (opcode, handler) => handlers.set(opcode, handler), send: (opcode, payload) => sent.push([opcode, [...payload]]),
    playerGuid: () => 2n, map: () => map, mapFlags: (id) => (id === 631 ? 0x100 : 0), instanceType: (id) => (id === 533 ? 2 : 0),
    mapName: (id) => (id === 533 ? "Naxxramas" : undefined), mapDifficultyName: (id, d) => (id === 533 ? `players${d}` : undefined),
    text: (key) => `<${key}>`, message: (index, ...args) => messages.push([index, ...args]), system: (text) => system.push(text),
    emit: (event) => events.push(event), now: () => clock.now,
    // Naxxramas 10 has 15 bosses; the mask's bits are theirs (only bits 0..14 count).
    encounters: (id, d, mask) => (id === 533 && d === 0 ? { total: 15, killed: [...Array(15).keys()].filter((bit) => (mask >>> bit) & 1).length } : { total: 0, killed: 0 }),
  });
  const receive = (opcode: number, payload: Uint8Array) => handlers.get(opcode)!(new Reader(payload));
  return { difficulty, sent, messages, system, events, clock, receive };
}

test("difficulty in effect: the group's in a party (dungeon) or a raid (raid), else the player's own", () => {
  const party: InstancesGroup = { inGroup: true, isRaid: false, leader: 2n, dungeonDifficulty: 1, raidDifficulty: 3 };
  const { difficulty } = setup(party);
  assert.deepEqual([difficulty.currentDungeon, difficulty.currentRaid], [1, 0]);
  const raid = setup({ ...party, isRaid: true }).difficulty;
  assert.deepEqual([raid.currentDungeon, raid.currentRaid], [0, 3]);
});

test("SetRaidDifficulty: the leader's goes out and is announced; another's is refused with ERR_NOT_LEADER", () => {
  const group: InstancesGroup = { inGroup: true, isRaid: true, leader: 2n, dungeonDifficulty: 0, raidDifficulty: 0 };
  const { difficulty, sent, messages } = setup(group);
  difficulty.luaSetRaid(2);
  assert.deepEqual(sent, [[OPCODES.MSG_SET_RAID_DIFFICULTY, [1, 0, 0, 0]]]);
  assert.deepEqual(messages, [[0x29e, "<RAID_DIFFICULTY2>"]]);
  assert.deepEqual([difficulty.raid, group.raidDifficulty], [1, 1]);
  difficulty.luaSetRaid(5);
  assert.equal(sent.length, 1, "1..4 only");
  const other = setup({ ...group, leader: 9n });
  other.difficulty.luaSetDungeon(2);
  assert.deepEqual([other.sent, other.messages], [[], [[0x54]]]);
});

test("the server's MSG_SET_DUNGEON_DIFFICULTY sets what it names; inside a raid instance the change names the instance's difficulty", () => {
  const group: InstancesGroup = { inGroup: false, isRaid: false, leader: 0n, dungeonDifficulty: 0, raidDifficulty: 0 };
  const { difficulty, messages, receive } = setup(group, 533);
  receive(OPCODES.MSG_SET_DUNGEON_DIFFICULTY, new PacketWriter().u32(1).u32(1).u32(0).toUint8Array());
  assert.deepEqual(messages, [[0x1f7, "<DUNGEON_DIFFICULTY2>"]]);
  receive(OPCODES.MSG_SET_DUNGEON_DIFFICULTY, new PacketWriter().u32(1).u32(1).u32(0).toUint8Array());
  assert.equal(messages.length, 1, "no change, no line");
  receive(OPCODES.SMSG_INSTANCE_DIFFICULTY, new PacketWriter().u32(1).u32(0).toUint8Array());
  receive(OPCODES.MSG_SET_RAID_DIFFICULTY, new PacketWriter().u32(1).u32(1).u32(0).toUint8Array());
  assert.deepEqual(messages.at(-1), [0x29e, "players1"]);
  assert.equal(difficulty.currentRaid, 1);
});

test("on a map whose difficulty can be switched inside, the group's raid difficulty stays (its switch, 0x52d8d0, is not built)", () => {
  const group: InstancesGroup = { inGroup: true, isRaid: true, leader: 2n, dungeonDifficulty: 0, raidDifficulty: 0 };
  const { difficulty, messages } = setup(group, 631);
  difficulty.setRaid(1, true, true);
  assert.equal(group.raidDifficulty, 0);
  assert.deepEqual(messages, []);
  difficulty.setRaid(1, false, false);
  assert.deepEqual(messages, []);
});

test("instance resets: the success and the failures as system lines with the map's name", () => {
  const { difficulty, sent, system, receive } = setup({ inGroup: false, isRaid: false, leader: 0n, dungeonDifficulty: 0, raidDifficulty: 0 });
  difficulty.resetInstances();
  assert.deepEqual(sent, [[OPCODES.CMSG_RESET_INSTANCES, []]]);
  receive(OPCODES.SMSG_INSTANCE_RESET, new PacketWriter().u32(533).toUint8Array());
  receive(OPCODES.SMSG_INSTANCE_RESET_FAILED, new PacketWriter().u32(2).u32(36).toUint8Array());
  assert.deepEqual(system, ["<INSTANCE_RESET_SUCCESS>", "<INSTANCE_RESET_FAILED_ZONING>"]);
});

test("the lock warning: started by the server's query, counted down, answered, cleared by the save", () => {
  const { difficulty, sent, system, events, clock, receive } = setup({ inGroup: true, isRaid: true, leader: 2n, dungeonDifficulty: 0, raidDifficulty: 0 }, 533);
  clock.now = 10_000;
  // 60 s to decide, Patchwerk (bit 4) and two others killed, not extended.
  receive(OPCODES.SMSG_INSTANCE_LOCK_WARNING_QUERY, new PacketWriter().u32(60_000).u32(0b10011).u8(0).toUint8Array());
  assert.deepEqual(events, ["INSTANCE_LOCK_START"]);
  clock.now = 10_000 + 1_500;
  assert.deepEqual(difficulty.lockRemaining(), [58, false, 15, 3]);
  difficulty.respondLock(true);
  assert.deepEqual(sent, [[OPCODES.CMSG_INSTANCE_LOCK_RESPONSE, [1]]]);
  receive(OPCODES.SMSG_INSTANCE_SAVE_CREATED, new PacketWriter().u32(0).toUint8Array());
  assert.deepEqual([system, events.at(-1)], [["<INSTANCE_SAVED>"], "INSTANCE_LOCK_STOP"]);
  assert.deepEqual(difficulty.lockRemaining(), [0, false, 15, 0]);
});

test("SMSG_RAID_GROUP_ONLY (0x6e2e90 case 0x286): the boot timer and its events, the reason's message", () => {
  const { difficulty, messages, events, clock, receive } = setup({ inGroup: false, isRaid: false, leader: 0n, dungeonDifficulty: 0, raidDifficulty: 0 }, 533);
  clock.now = 1000;
  receive(OPCODES.SMSG_RAID_GROUP_ONLY, new PacketWriter().u32(60_000).u32(2).toUint8Array());
  clock.now = 1000 + 30_500;
  assert.deepEqual([difficulty.bootRemaining(), events.at(-1)], [29, "INSTANCE_BOOT_START"]);
  receive(OPCODES.SMSG_RAID_GROUP_ONLY, new PacketWriter().u32(0).u32(2).toUint8Array());
  assert.deepEqual([difficulty.bootRemaining(), events.at(-1), messages.at(-1)], [0, "INSTANCE_BOOT_STOP", [0x1a8]]);
});
