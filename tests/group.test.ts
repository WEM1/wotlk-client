import assert from "node:assert/strict";
import test from "node:test";
import { Group } from "../src/world/Group.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { MESSAGE } from "../src/world/GameMessages.ts";

const ME = 2n, ZWEI = 3n, DREI = 4n;

function setup() {
  const events: string[] = [];
  const messages: string[] = [];
  const sent: number[] = [];
  const group = new Group({
    send: (opcode) => sent.push(opcode),
    player: () => ({ guid: ME, name: "Webtest" }),
    emit: (event, ...args) => events.push([event, ...args].join(" ")),
    message: (index, ...args) => messages.push([index.toString(16), ...args].join(" ")),
    text: (key) => key,
    chat: (type, text) => messages.push(`chat ${type} ${text}`),
  });
  return { group, events, messages, sent };
}

/** SMSG_GROUP_LIST as AzerothCore's Group::SendUpdateToPlayer writes it. */
function list(type: number, counter: number, others: { name: string; guid: bigint; subgroup?: number; flags?: number }[], leader: bigint, loot = { method: 3, threshold: 2 }): Uint8Array {
  const w = new PacketWriter().u8(type).u8(0).u8(0).u8(0).u64(0x1F40000000000001n).u32(counter).u32(others.length);
  for (const each of others) w.cString(each.name).u64(each.guid).u8(1).u8(each.subgroup ?? 0).u8(each.flags ?? 0).u8(0);
  w.u64(leader);
  if (others.length > 0) w.u8(loot.method).u64(0n).u8(loot.threshold).u8(0).u8(0).u8(0);
  return w.toUint8Array();
}

test("group list (Wow.exe 0x6d8870): a new party, its leader hears who joined, the loot rules told, party slots", () => {
  const { group, events, messages, sent } = setup();
  group.list(list(0, 1, [{ name: "Webzwei", guid: ZWEI }], ME));
  assert.deepEqual(group.party, [ZWEI, 0n, 0n, 0n]);
  assert.equal(group.partyCount, 1);
  assert.equal(group.leaderSlot, -1, "the player leads");
  assert.deepEqual(events, ["PARTY_LEADER_CHANGED", "PARTY_LOOT_METHOD_CHANGED", "PARTY_MEMBERS_CHANGED"]);
  // A new group: loot method, threshold, then who joined (the player leads).
  assert.deepEqual(messages, [MESSAGE.LOOT_METHOD[3].toString(16), `${MESSAGE.LOOT_THRESHOLD_S.toString(16)} ITEM_QUALITY2_DESC`, `${MESSAGE.JOINED_GROUP_S.toString(16)} Webzwei`]);
  assert.equal(sent.length, 1, "asks for the raid target icons");

  // The same list again within a minute is dropped (same GUID, counter not newer).
  events.length = 0;
  group.list(list(0, 1, [{ name: "Webzwei", guid: ZWEI }], ME));
  assert.deepEqual(events, []);

  // A third joins: told; the leader changes to the second.
  messages.length = 0;
  group.list(list(0, 2, [{ name: "Webzwei", guid: ZWEI }, { name: "Webdrei", guid: DREI }], ZWEI));
  assert.deepEqual(messages, [`${MESSAGE.JOINED_GROUP_S.toString(16)} Webdrei`]);
  assert.equal(group.leaderSlot, 0);
});

test("group list: a raid's roster is the others then the player; converting and leaving", () => {
  const { group, events, messages } = setup();
  group.list(list(0, 1, [{ name: "Webzwei", guid: ZWEI }], ME));
  events.length = 0;
  group.list(list(2, 2, [{ name: "Webzwei", guid: ZWEI, subgroup: 0 }, { name: "Webdrei", guid: DREI, subgroup: 1, flags: 1 }], ME));
  assert.deepEqual(group.raid.map((each) => each.name), ["Webzwei", "Webdrei", "Webtest"]);
  assert.deepEqual(group.party, [ZWEI, 0n, 0n, 0n], "the party is the player's subgroup");
  assert.ok(events.includes("PARTY_CONVERTED_TO_RAID") && events.includes("RAID_ROSTER_UPDATE"));
  messages.length = 0;
  group.commandResult(new PacketWriter().u32(2).cString("").u32(0).u32(0).toUint8Array());
  assert.deepEqual(group.raid, []);
  assert.deepEqual(group.party, [0n, 0n, 0n, 0n]);
  assert.equal(group.leaderSlot, 0, "0 once out of a group, as the client keeps it");
  assert.deepEqual(messages, [MESSAGE.LEFT_GROUP_YOU.toString(16)]);
});

test("party member stats (0x6cf9b0): the fields of the mask, FULL with its leading byte", () => {
  const { group } = setup();
  const payload = new PacketWriter().u8(0).u8(0x01).u8(3).u32(0x1 | 0x2 | 0x4 | 0x40 | 0x80 | 0x100).u16(1).u32(55).u32(60).u16(1).u16(12).u16(-8949 & 0xffff).u16(-132 & 0xffff).toUint8Array();
  const guid = group.memberStats(payload, true);
  assert.equal(guid, ZWEI);
  assert.deepEqual(group.stats.get(ZWEI), { status: 1, health: 55, maxHealth: 60, level: 1, zone: 12, position: { x: -8949, y: -132 } });
});

test("raid target icons (0x5743b0, 0x574ab0): alone the client marks, in a group the server's list rules", () => {
  const { group, events, sent } = setup();
  group.setRaidTarget(99n, 8);
  assert.equal(group.iconOf(99n), 7);
  assert.deepEqual(events, ["RAID_TARGET_UPDATE"]);
  group.setRaidTarget(99n, 0);
  assert.equal(group.iconOf(99n), 8, "0 clears");
  group.list(list(0, 1, [{ name: "Webzwei", guid: ZWEI }], ME));
  sent.length = 0;
  group.setRaidTarget(99n, 1);
  assert.equal(sent.length, 1, "in a group: MSG_RAID_TARGET_UPDATE");
  assert.equal(group.iconOf(99n), 8, "until the server answers");
  // The full list: u8 1, then index and GUID pairs.
  group.raidTargetUpdate(new PacketWriter().u8(1).u8(0).u64(99n).u8(7).u64(ZWEI).toUint8Array(), () => undefined);
  assert.equal(group.iconOf(99n), 0);
  assert.equal(group.iconOf(ZWEI), 7);
});

test("ready check (0x574d50, 0x5744f0, 0x574180): the leader sees the answers; all answered ends it", () => {
  const { group, events, messages, sent } = setup();
  group.list(list(0, 1, [{ name: "Webzwei", guid: ZWEI }], ME));
  events.length = 0; messages.length = 0; sent.length = 0;
  group.doReadyCheck(1000);
  assert.equal(sent.length, 1, "MSG_RAID_READY_CHECK");
  group.readyCheckStarted(new PacketWriter().u64(ME).toUint8Array(), 1000);
  assert.deepEqual(events, ["READY_CHECK Webtest 30"]);
  assert.equal(group.readyCheckStatus(ME, 2000), "ready", "the one who started it");
  assert.equal(group.readyCheckStatus(ZWEI, 2000), "waiting");
  group.doReadyCheck(2000);
  assert.ok(messages.includes(MESSAGE.READY_CHECK_IN_PROGRESS.toString(16)));
  sent.length = 0;
  group.readyCheckAnswered(new PacketWriter().u64(ZWEI).u8(0).toUint8Array(), () => ["party1"]);
  assert.equal(group.readyCheckStatus(ZWEI, 3000), undefined, "over: everyone answered");
  assert.ok(messages.includes("chat 0 RAID_MEMBER_NOT_READY"));
  assert.ok(messages.includes("chat 0 READY_CHECK_FINISHED"), "not all ready");
  assert.equal(sent.length, 1, "MSG_RAID_READY_CHECK_FINISHED");
  group.readyCheckFinished();
  assert.equal(events.at(-1), "READY_CHECK_FINISHED");
});
