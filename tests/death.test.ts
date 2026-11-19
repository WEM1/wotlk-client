// Death, release and resurrection (src/world/Death.ts) from the player's fields and AzerothCore's packets.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Death } from "../src/world/Death.ts";
import type { WorldObject } from "../src/world/WorldState.ts";

test("death: dead, released into a ghost, the corpse in reach, alive again", () => {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: [number, number[]][] = [];
  const events: string[] = [];
  const fields = new Map<number, number>([[F.UNIT_FIELD_HEALTH, 60], [F.PLAYER_FLAGS, 0]]);
  const corpse: WorldObject = { guid: 0xf1n, type: 7, fields: new Map([[6, 2], [7, 0]]), position: { x: 100, y: 0, z: 0, facing: 0 }, path: undefined };
  let at = { x: 0, y: 0 };
  let now = 0;
  const death = new Death({
    session: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode: number, payload: Uint8Array) => { sent.push([opcode, [...payload]]); }, waitFor: () => Promise.reject(new Error("no")) } as never,
    emit: (event, ...args) => events.push([event, ...args].join(" ")),
    playerGuid: () => 2n, playerFields: () => fields, playerHealth: () => fields.get(F.UNIT_FIELD_HEALTH), objects: () => [corpse], position: () => at, now: () => now,
  });
  fields.set(F.UNIT_FIELD_HEALTH, 0);
  death.update();
  assert.deepEqual(events, ["PLAYER_DEAD"]);
  now = 60_000;
  assert.equal(death.releaseTimeRemaining(), 300, "six minutes from death");
  death.repop();
  assert.deepEqual(sent.at(-1), [OPCODES.CMSG_REPOP_REQUEST, [0]]);
  fields.set(F.PLAYER_FLAGS, 0x10);
  fields.set(F.UNIT_FIELD_HEALTH, 1);
  death.update();
  assert.equal(events.at(-1), "PLAYER_ALIVE");
  handlers.get(OPCODES.SMSG_CORPSE_RECLAIM_DELAY)!({ opcode: 0, payload: new PacketWriter().u32(30_000).toUint8Array() });
  assert.equal(death.corpseRecoveryDelay(), 30);
  death.tick();
  assert.equal(events.at(-1), "PLAYER_ALIVE", "far from the corpse");
  at = { x: 70, y: 0 };
  death.tick();
  assert.equal(events.at(-1), "CORPSE_IN_RANGE");
  death.retrieveCorpse();
  assert.deepEqual(sent.at(-1), [OPCODES.CMSG_RECLAIM_CORPSE, [0xf1, 0, 0, 0, 0, 0, 0, 0]]);
  fields.set(F.PLAYER_FLAGS, 0);
  fields.set(F.UNIT_FIELD_HEALTH, 30);
  death.update();
  assert.deepEqual(events.slice(-2), ["CORPSE_OUT_OF_RANGE", "PLAYER_UNGHOST"], "the range latch drops first: RECOVER_CORPSE goes");
  handlers.get(OPCODES.SMSG_RESURRECT_REQUEST)!({ opcode: 0, payload: new PacketWriter().u64(9n).u32(6).cString("Priest").u8(0).u8(0).toUint8Array() });
  assert.equal(events.at(-1), "RESURRECT_REQUEST Priest");
  death.answerResurrect(true);
  assert.equal(sent.at(-1)![0], OPCODES.CMSG_RESURRECT_RESPONSE);
});
