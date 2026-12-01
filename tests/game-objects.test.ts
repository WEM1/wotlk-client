// Using game objects (src/world/GameObjects.ts): the template answer, and a right click on a chest as
// Wow.exe does it (0x711140 → 0x70f680 → 0x7116c0), with Icecrown Citadel's two boss chests: the
// Cache of the Dreamwalker (lock 57: OPEN 5 or TREASURE 6) and the Gunship Armory (lock 1634: QUICK OPEN
// 10, not usable in combat), opened by the starting spells Opening (3365, OPEN_LOCK misc 5) and Opening
// (6247, misc 10); the values are Lock.dbc's, Spell.dbc's and acore_world.gameobject_template's.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { GAMEOBJECT_FIELD, GameObjects, type LockRecord } from "../src/world/GameObjects.ts";
import { TYPE_ID, type WorldObject } from "../src/world/WorldState.ts";

const CACHE = 201959, ARMORY = 201872, LEVER = 999001;
const LOCKS: Record<number, LockRecord> = {
  57: { type: [0, 2, 2, 0, 0, 0, 0, 0], index: [0, 5, 6, 0, 0, 0, 0, 0], skill: [0, 0, 0, 0, 0, 0, 0, 0], action: [0, 0, 0, 0, 0, 0, 0, 0] },
  1634: { type: [0, 2, 0, 0, 0, 0, 0, 0], index: [0, 10, 0, 0, 0, 0, 0, 0], skill: [0, 0, 0, 0, 0, 0, 0, 0], action: [0, 0, 0, 0, 0, 0, 0, 0] },
};
const opening = (id: number, misc: number) => ({ id, effects: [{ effect: 33, miscValue: misc, basePoints: 99, dieSides: 1 }, { effect: 0, miscValue: 0, basePoints: 0, dieSides: 0 }] });
const STARTING_SPELLS = [opening(3365, 5), opening(6233, 8), opening(6247, 10), opening(22810, 13)];

function template(entry: number, type: number, data: number[]): PacketWriter {
  const w = new PacketWriter().u32(entry).u32(type).u32(9233).cString("Cache").cString("").cString("").cString("").cString("").cString("").cString("");
  for (let i = 0; i < 24; i++) w.u32(data[i] ?? 0);
  w.f32(1.5);
  for (let i = 0; i < 6; i++) w.u32(0);
  return w;
}

function setup(options: { spells?: typeof STARTING_SPELLS; combat?: boolean } = {}) {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: [number, number[]][] = [];
  const calls: string[] = [];
  const objects = new Map<bigint, WorldObject>();
  const player: WorldObject = { guid: 2n, type: TYPE_ID.player, fields: new Map([[0x3b, options.combat ? 0x80000 : 0]]), position: undefined, path: undefined };
  const objectsApi = new GameObjects({
    session: {
      on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; },
      send: (opcode: number, payload: Uint8Array) => { sent.push([opcode, [...payload]]); },
      waitFor: () => Promise.reject(new Error("no")),
    } as never,
    object: (guid) => objects.get(guid),
    player: () => player,
    playerDead: () => false,
    lock: (id) => LOCKS[id],
    knownSpells: () => options.spells ?? STARTING_SPELLS,
    reaction: (faction) => (faction === 14 ? 2 : 4),
    closeLoot: () => calls.push("closeLoot"),
    castAt: (spell, guid) => calls.push(`cast ${spell} at ${guid}`),
    error: (name, ...args) => calls.push([name, ...args].join(" ")),
  });
  const receive = (opcode: number, writer: PacketWriter) => handlers.get(opcode)!({ opcode, payload: writer.toUint8Array() });
  const place = (guid: bigint, entry: number, fields: Record<number, number> = {}) => {
    const object: WorldObject = { guid, type: TYPE_ID.gameObject, fields: new Map([[3, entry], [GAMEOBJECT_FIELD.bytes1, 1 | (3 << 8)], ...Object.entries(fields).map(([k, v]) => [Number(k), v] as [number, number])]), position: undefined, path: undefined };
    objects.set(guid, object);
    return object;
  };
  // The server's templates: the two chests (lock in data 0, not-in-combat in data 12) and an unlocked lever-like chest.
  const known = () => {
    receive(OPCODES.SMSG_GAMEOBJECT_QUERY_RESPONSE, template(CACHE, 3, [57, 28052, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]));
    receive(OPCODES.SMSG_GAMEOBJECT_QUERY_RESPONSE, template(ARMORY, 3, [1634, 28057, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 1]));
    receive(OPCODES.SMSG_GAMEOBJECT_QUERY_RESPONSE, template(LEVER, 3, [0, 1, 0, 1]));
  };
  return { objectsApi, receive, sent, calls, place, known };
}

const guidBytes = (guid: bigint) => [...new PacketWriter().u64(guid).toUint8Array()];

test("game objects: the template is asked once and read as GameObjectStats_C::Unpack (0x98d750) does", () => {
  const { objectsApi, receive, sent } = setup();
  assert.equal(objectsApi.info(CACHE, 0xF110000000000001n), undefined);
  assert.equal(objectsApi.info(CACHE, 0xF110000000000001n), undefined);
  assert.deepEqual(sent, [[OPCODES.CMSG_GAMEOBJECT_QUERY, [...new PacketWriter().u32(CACHE).u64(0xF110000000000001n).toUint8Array()]]]);
  receive(OPCODES.SMSG_GAMEOBJECT_QUERY_RESPONSE, template(CACHE, 3, [57, 28052]));
  const info = objectsApi.info(CACHE, 1n)!;
  assert.deepEqual([info.type, info.displayId, info.name, info.data[0], info.data[1], info.scale], [3, 9233, "Cache", 57, 28052, 1.5]);
});

test("game objects: a right click on Valithria's cache casts Opening (3365) at it, then reports the use", () => {
  const { objectsApi, sent, calls, place, known } = setup();
  known();
  place(10n, CACHE);
  objectsApi.rightClick(10n);
  assert.deepEqual(calls, ["closeLoot", "cast 3365 at 10"]);
  assert.deepEqual(sent.at(-1), [OPCODES.CMSG_GAMEOBJ_REPORT_USE, guidBytes(10n)]);
});

test("game objects: the Gunship Armory opens with the quick Opening (6247), and not in combat", () => {
  const ready = setup();
  ready.known();
  ready.place(11n, ARMORY);
  ready.objectsApi.rightClick(11n);
  assert.deepEqual(ready.calls, ["closeLoot", "cast 6247 at 11"]);
  const fighting = setup({ combat: true });
  fighting.known();
  fighting.place(11n, ARMORY);
  fighting.objectsApi.rightClick(11n);
  assert.deepEqual(fighting.calls, ["closeLoot", "ERR_NOT_IN_COMBAT"]);
  assert.equal(fighting.sent.some(([opcode]) => opcode === OPCODES.CMSG_GAMEOBJ_REPORT_USE), false);
});

test("game objects: an unlocked object is CMSG_GAMEOBJ_USE; a lock no known spell opens says it cannot", () => {
  const plain = setup();
  plain.known();
  plain.place(12n, LEVER);
  plain.objectsApi.rightClick(12n);
  assert.deepEqual(plain.calls, ["closeLoot"]);
  assert.deepEqual(plain.sent.slice(-2), [[OPCODES.CMSG_GAMEOBJ_USE, guidBytes(12n)], [OPCODES.CMSG_GAMEOBJ_REPORT_USE, guidBytes(12n)]]);
  // Without the opening spells the cache stays shut: its first key is empty, so "can't open" (0x7116c0).
  const unskilled = setup({ spells: [] });
  unskilled.known();
  unskilled.place(10n, CACHE);
  unskilled.objectsApi.rightClick(10n);
  assert.deepEqual(unskilled.calls, ["closeLoot", "ERR_USE_CANT_OPEN"]);
  assert.equal(unskilled.sent.some(([opcode]) => opcode === OPCODES.CMSG_GAMEOBJ_USE), false);
});

test("game objects: CanUse (0x7112a0) refuses a hostile, unselectable or interact-conditioned object, and an unknown one", () => {
  const { objectsApi, calls, place, known, sent } = setup();
  assert.equal(objectsApi.canUse(13n), false);
  place(13n, CACHE);
  assert.equal(objectsApi.canUse(13n), false, "its template has not come yet");
  assert.equal(sent[0]?.[0], OPCODES.CMSG_GAMEOBJECT_QUERY);
  known();
  assert.equal(objectsApi.canUse(13n), true);
  place(14n, CACHE, { [GAMEOBJECT_FIELD.faction]: 14 });
  place(15n, CACHE, { [GAMEOBJECT_FIELD.flags]: 0x10 });
  place(16n, CACHE, { [GAMEOBJECT_FIELD.flags]: 0x4 });
  place(17n, CACHE, { [GAMEOBJECT_FIELD.flags]: 0x4, [GAMEOBJECT_FIELD.dynamic]: 0x1 });
  assert.deepEqual([14n, 15n, 16n, 17n].map((guid) => objectsApi.canUse(guid)), [false, false, false, true]);
  objectsApi.rightClick(15n);
  assert.deepEqual(calls, [], "nothing at all for an object it cannot use");
});
