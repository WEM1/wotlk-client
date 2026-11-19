// Threat lists (src/world/Threat.ts) as the client keeps them.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Threat } from "../src/world/Threat.ts";

const ME = 0x10n, PAL = 0x2an, MOB = 0xf130_0000_0c35_0001n;

function setup(melee = true) {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const threat = new Threat({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; } },
    held: () => true,
    inMelee: () => melee,
  });
  const receive = (opcode: number, payload: PacketWriter) => handlers.get(opcode)!({ opcode, payload: payload.toUint8Array() });
  return { threat, receive };
}

test("threat: the highest tanks securely; the other's percent of its threat, scaled to pull by range", () => {
  const { threat, receive } = setup(false);
  receive(OPCODES.SMSG_HIGHEST_THREAT_UPDATE, new PacketWriter().packedGuid(MOB).packedGuid(ME).u32(2).packedGuid(ME).u32(15000).packedGuid(PAL).u32(9900));
  assert.deepEqual(threat.reading(ME, MOB), { tanking: true, status: 4, percent: 100, rawPercent: 255, threat: 15000 }, "the highest keeps its first percent");
  const pal = threat.reading(PAL, MOB)!;
  assert.equal(pal.status, 1);
  assert.equal(pal.rawPercent, 66);
  assert.ok(Math.abs(pal.percent - 66 / 1.3) < 0.01, "outside melee range: over 1.3");
  assert.deepEqual(threat.drain(), [[ME, "UNIT_THREAT_SITUATION_UPDATE"], [MOB, "UNIT_THREAT_LIST_UPDATE"]], "the tank's status left its first 1");
  // The paladin passes the tank: status 2 (over it), the tank insecure (3).
  receive(OPCODES.SMSG_THREAT_UPDATE, new PacketWriter().packedGuid(MOB).u32(1).packedGuid(PAL).u32(16000));
  assert.equal(threat.reading(PAL, MOB)!.status, 2);
  assert.equal(threat.reading(ME, MOB)!.status, 3);
  assert.equal(threat.maxStatus(ME), 3);
  assert.deepEqual(threat.drain(), [[PAL, "UNIT_THREAT_SITUATION_UPDATE"], [ME, "UNIT_THREAT_SITUATION_UPDATE"], [MOB, "UNIT_THREAT_LIST_UPDATE"]]);
  // Removed from the list, then cleared.
  receive(OPCODES.SMSG_THREAT_REMOVE, new PacketWriter().packedGuid(MOB).packedGuid(PAL));
  assert.equal(threat.reading(PAL, MOB)!.status, 0);
  assert.equal(threat.reading(ME, MOB)!.status, 4, "alone again: secure");
  receive(OPCODES.SMSG_THREAT_CLEAR, new PacketWriter().packedGuid(MOB));
  assert.equal(threat.maxStatus(ME), 0);
});

test("threat: within melee range the percent to pull is the raw percent over 1.1", () => {
  const { threat, receive } = setup(true);
  receive(OPCODES.SMSG_HIGHEST_THREAT_UPDATE, new PacketWriter().packedGuid(MOB).packedGuid(PAL).u32(2).packedGuid(PAL).u32(10000).packedGuid(ME).u32(5500));
  const me = threat.reading(ME, MOB)!;
  assert.equal(me.rawPercent, 55);
  assert.ok(Math.abs(me.percent - 50) < 0.01);
  assert.equal(me.tanking, false);
});
