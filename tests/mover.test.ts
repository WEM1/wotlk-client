// The player's own movement (src/world3d/Mover.ts): flags per key, the packets each change sends, the
// heartbeat, speeds and ground following.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { MOVE, Mover, movementPacket } from "../src/world3d/Mover.ts";
import { PacketReader } from "../src/net/PacketReader.ts";

function setup() {
  const sent: { opcode: number; payload: Uint8Array }[] = [];
  let now = 1000;
  const mover = new Mover({
    guid: 0x2an, send: (opcode, payload) => sent.push({ opcode, payload }),
    ground: (x) => 80 + x / 100, now: () => now,
  }, { map: 0, x: 0, y: 0, z: 80, facing: 0 });
  return { mover, sent, tick: (seconds: number) => { now += seconds * 1000; mover.update(seconds); } };
}

test("the movement packet: packed GUID and MovementInfo", () => {
  const bytes = movementPacket(0x2an, MOVE.forward, 1234, { x: 1, y: 2, z: 3, facing: 0 });
  assert.equal(bytes.byteLength, 2 + 4 + 2 + 4 + 16 + 4);
  assert.deepEqual([...bytes.subarray(0, 8)], [0x01, 0x2a, 1, 0, 0, 0, 0, 0]);
});

test("forward: start, a heartbeat every 500 ms, stop; 7 yd/s north on the ground", () => {
  const { mover, sent, tick } = setup();
  mover.key("forward", true);
  assert.deepEqual(sent.map((each) => each.opcode), [OPCODES.MSG_MOVE_START_FORWARD]);
  for (let i = 0; i < 20; i++) tick(0.1);
  assert.ok(Math.abs(mover.position.x - 14) < 1e-6, String(mover.position.x));
  assert.ok(Math.abs(mover.position.z - 80.14) < 1e-6, "follows the ground");
  assert.equal(sent.filter((each) => each.opcode === OPCODES.MSG_MOVE_HEARTBEAT).length, 4);
  mover.key("forward", false);
  assert.equal(sent.at(-1)!.opcode, OPCODES.MSG_MOVE_STOP);
});

test("strafe, turn, backward and walk speeds; diagonal at the forward speed", () => {
  const { mover, sent, tick } = setup();
  mover.key("strafeLeft", true);
  tick(1);
  assert.ok(Math.abs(mover.position.y - 7) < 1e-6, "left of north is west (+y)");
  mover.key("forward", true);
  const before = { ...mover.position };
  tick(1);
  assert.ok(Math.abs(Math.hypot(mover.position.x - before.x, mover.position.y - before.y) - 7) < 1e-6);
  mover.key("strafeLeft", false);
  mover.key("forward", false);
  mover.key("backward", true);
  const back = mover.position.x;
  tick(1);
  assert.ok(Math.abs(back - mover.position.x - 4.5) < 1e-6);
  mover.key("backward", false);
  mover.key("turnLeft", true);
  tick(0.5);
  assert.ok(Math.abs(mover.position.facing - Math.PI / 2) < 1e-3);
  mover.key("turnLeft", false);
  mover.toggleRun();
  assert.equal(sent.at(-1)!.opcode, OPCODES.MSG_MOVE_SET_WALK_MODE);
  const opcodes = sent.map((each) => each.opcode);
  for (const opcode of [OPCODES.MSG_MOVE_START_STRAFE_LEFT, OPCODES.MSG_MOVE_STOP_STRAFE, OPCODES.MSG_MOVE_START_BACKWARD, OPCODES.MSG_MOVE_START_TURN_LEFT, OPCODES.MSG_MOVE_STOP_TURN]) {
    assert.ok(opcodes.includes(opcode), `sends 0x${opcode.toString(16)}`);
  }
});

test("autorun runs until forward or backward is pressed; a mouse turn sends SET_FACING", () => {
  const { mover, sent, tick } = setup();
  mover.toggleAutoRun();
  assert.equal(mover.flags & MOVE.forward, MOVE.forward);
  mover.key("backward", true);
  mover.key("backward", false);
  assert.equal(mover.flags & (MOVE.forward | MOVE.backward), 0);
  mover.face(1);
  tick(0.016);
  assert.equal(sent.at(-1)!.opcode, OPCODES.MSG_MOVE_SET_FACING);
});

test("a jump: MSG_MOVE_JUMP with the jump tail, an arc of v²/2g, then MSG_MOVE_FALL_LAND on the ground", () => {
  const sent: { opcode: number; payload: Uint8Array }[] = [];
  let now = 0;
  const mover = new Mover({ guid: 0x2an, send: (opcode, payload) => sent.push({ opcode, payload }), ground: () => 80, now: () => now },
    { map: 0, x: 0, y: 0, z: 80, facing: 0 });
  mover.key("forward", true);
  mover.jump();
  const jump = sent.at(-1)!;
  assert.equal(jump.opcode, OPCODES.MSG_MOVE_JUMP);
  assert.equal(jump.payload.byteLength, 2 + 4 + 2 + 4 + 16 + 4 + 16, "fall time and the jump tail");
  const view = new DataView(jump.payload.buffer, jump.payload.byteOffset);
  assert.ok(Math.abs(view.getFloat32(32, true) + 7.955547) < 1e-5, "zspeed is down-positive");
  assert.ok(Math.abs(view.getFloat32(44, true) - 7) < 1e-5, "the ground speed");
  let top = 0;
  for (let i = 0; i < 200 && mover.flags & MOVE.falling; i++) { now += 10; mover.update(0.01); top = Math.max(top, mover.position.z - 80); }
  assert.ok(Math.abs(top - 7.955547 ** 2 / (2 * 19.291105)) < 0.05, `apex ${top}`);
  assert.equal(sent.at(-1)!.opcode, OPCODES.MSG_MOVE_FALL_LAND);
  assert.equal(mover.position.z, 80);
  assert.ok(Math.abs(mover.position.x - 7 * 0.825) < 0.2, `kept going forward: ${mover.position.x}`);
});

test("walking off an edge falls, and lands on the lower ground", () => {
  const sent: number[] = [];
  let now = 0;
  const mover = new Mover({ guid: 0x2an, send: (opcode) => sent.push(opcode), ground: (x) => (x < 1 ? 80 : 70), now: () => now },
    { map: 0, x: 0, y: 0, z: 80, facing: 0 });
  mover.key("forward", true);
  for (let i = 0; i < 300 && !sent.includes(OPCODES.MSG_MOVE_FALL_LAND); i++) { now += 10; mover.update(0.01); }
  assert.ok(sent.includes(OPCODES.MSG_MOVE_FALL_LAND));
  assert.equal(mover.position.z, 70);
});

test("server movement (Wow.exe 0x7307a0): a knockback's arc with its ACK, roots, forced speeds", () => {
  const { mover, sent, tick } = setup();
  // Knocked north at 10 yd/s, 6 up (down-positive in the jump: -6).
  mover.knockBack(1, 0, 10, -6, 7, OPCODES.CMSG_MOVE_KNOCK_BACK_ACK);
  const ack = sent.at(-1)!;
  assert.equal(ack.opcode, OPCODES.CMSG_MOVE_KNOCK_BACK_ACK);
  const reader = new PacketReader(ack.payload);
  reader.u8(); reader.u8(); // packed GUID 0x2a
  assert.equal(reader.u32(), 7, "the counter");
  assert.ok(reader.u32() & MOVE.falling, "falling, with the jump in the MovementInfo");
  tick(0.2);
  assert.ok(Math.abs(mover.position.x - 2) < 1e-6, "2 yd along the knock in 0.2 s");
  assert.ok(mover.position.z > 80.3, "up (6 yd/s less gravity over the step)");
  // Rooted: turning only.
  const root = setup();
  root.mover.root(true, 3, OPCODES.CMSG_FORCE_MOVE_ROOT_ACK);
  root.mover.key("forward", true);
  root.tick(1);
  assert.equal(root.mover.position.x, 0);
  root.mover.root(false, 4, OPCODES.CMSG_FORCE_MOVE_UNROOT_ACK);
  root.mover.forceSpeed("run", 14, 5, OPCODES.CMSG_FORCE_RUN_SPEED_CHANGE_ACK);
  root.tick(1);
  assert.ok(Math.abs(root.mover.position.x - 14) < 1e-6, "free again, at the new speed");
  const speedAck = new PacketReader(root.sent.find((each) => each.opcode === OPCODES.CMSG_FORCE_RUN_SPEED_CHANGE_ACK)!.payload);
  speedAck.bytes(speedAck.remaining - 4);
  assert.equal(speedAck.f32(), 14, "the speed ends the ACK");
});

test("movement states (0x7307a0): slow fall's flag and _ACK with 1.0, the fall capped at 7 yd/s (0x986e10)", () => {
  const sent: { opcode: number; payload: Uint8Array }[] = [];
  let now = 1000;
  // A cliff: ground far below, so the fall runs long enough to reach its cap.
  const mover = new Mover({ guid: 0x2an, send: (opcode, payload) => sent.push({ opcode, payload }), ground: () => -1000, now: () => now },
    { map: 0, x: 0, y: 0, z: 80, facing: 0 });
  mover.setState(MOVE.slowFall, true, 7, OPCODES.CMSG_MOVE_FEATHER_FALL_ACK);
  const ack = new PacketReader(sent.at(-1)!.payload);
  assert.equal(sent.at(-1)!.opcode, OPCODES.CMSG_MOVE_FEATHER_FALL_ACK);
  ack.bytes(2);
  assert.equal(ack.u32(), 7, "the counter");
  assert.ok(ack.u32() & MOVE.slowFall, "the flag in the MovementInfo");
  ack.bytes(ack.remaining - 4);
  assert.equal(ack.f32(), 1, "applied: 1.0");
  mover.jump();
  let z = mover.position.z;
  for (let i = 0; i < 300; i++) { now += 10; mover.update(0.01); }
  const speed = (z - mover.position.z) / 3;
  z = mover.position.z;
  now += 1000; mover.update(1);
  assert.ok(Math.abs(z - mover.position.z - 7) < 1e-6, `7 yd/s at the cap (${z - mover.position.z}), ${speed} on average`);
  mover.setState(MOVE.slowFall, false, 8, OPCODES.CMSG_MOVE_FEATHER_FALL_ACK);
  const off = new PacketReader(sent.at(-1)!.payload);
  off.bytes(off.remaining - 4);
  assert.equal(off.f32(), 0, "removed: 0.0");
  assert.equal(mover.flags & MOVE.slowFall, 0);
});

test("both mouse buttons run forward (0x5fa170) and end autorun (0x5fa3d1)", () => {
  const { mover, sent, tick } = setup();
  mover.toggleAutoRun();
  mover.mouseRun(true);
  assert.equal(mover.autoRun, false, "autorun ends");
  assert.ok(mover.flags & MOVE.forward);
  tick(1);
  assert.ok(Math.abs(mover.position.x - 7) < 1e-6, "7 yd at the run speed");
  mover.mouseRun(false);
  assert.equal(mover.flags & MOVE.forward, 0);
  assert.equal(sent.at(-1)!.opcode, OPCODES.MSG_MOVE_STOP);
});
