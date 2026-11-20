// Creatures' paths (src/world/ObjectMovement.ts): SMSG_MONSTER_MOVE as AzerothCore writes it, with
// the points between start and destination, and where a unit is along them over the move's time.
import assert from "node:assert/strict";
import test from "node:test";
import { PacketReader } from "../src/net/PacketReader.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { currentPosition, groundedZ, makePath, ownMovement, pathFacing, pathSpeed, readMonsterMove, stopPath, unpackPoint } from "../src/world/ObjectMovement.ts";
import type { WorldObject } from "../src/world/WorldState.ts";

type Point = { x: number; y: number; z: number };

/** ByteBuffer::appendPackXYZ: x, y 11 bits, z 10 bits, in quarter yards. */
function pack(x: number, y: number, z: number): number {
  return ((Math.trunc(x / 0.25) & 0x7ff) | ((Math.trunc(y / 0.25) & 0x7ff) << 11) | ((Math.trunc(z / 0.25) & 0x3ff) << 22)) >>> 0;
}

/** A normal move (type 0) the way MovementPacketBuilder writes it: WriteLinearPath or WriteCatmullRomPath. */
function monsterMove(start: Point, path: Point[], flags: number, duration: number): PacketReader {
  const writer = new PacketWriter().packedGuid(0x1234n).u8(0).f32(start.x).f32(start.y).f32(start.z).u32(7).u8(0).u32(flags).u32(duration);
  writer.u32(path.length);
  if (flags & (0x2000 | 0x40000)) {
    for (const p of path) writer.f32(p.x).f32(p.y).f32(p.z);
  } else {
    const end = path[path.length - 1]!;
    writer.f32(end.x).f32(end.y).f32(end.z);
    const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2 };
    for (const p of path.slice(0, -1)) writer.u32(pack(middle.x - p.x, middle.y - p.y, middle.z - p.z));
  }
  return new PacketReader(writer.toUint8Array());
}

const unit = (path: WorldObject["path"]): WorldObject => ({ guid: 1n, type: 3, fields: new Map(), position: { x: 0, y: 0, z: 0, facing: 0 }, path });

test("a packed point: signed offsets in quarter yards from the middle", () => {
  const middle = { x: 100, y: 200, z: 50 };
  assert.deepEqual(unpackPoint(pack(2.5, -3.25, 1.75), middle), { x: 97.5, y: 203.25, z: 48.25 });
  assert.deepEqual(unpackPoint(pack(-255.75, 255.75, -127.75), middle), { x: 355.75, y: -55.75, z: 177.75 });
});

test("a linear path keeps the points between start and destination (over a hill)", () => {
  const start = { x: 0, y: 0, z: 10 };
  const path = [{ x: 5, y: 0, z: 14 }, { x: 10, y: 0, z: 16 }, { x: 15, y: 0, z: 13 }, { x: 20, y: 0, z: 10 }];
  const move = readMonsterMove(monsterMove(start, path, 0x1000, 4000))!;
  assert.equal(move.smooth, false);
  assert.deepEqual(move.end, { x: 20, y: 0, z: 10 });
  assert.deepEqual(move.points, path);
  // Halfway along the path the unit is on the hill's top, not at the line's z of 10.
  const object = unit(makePath(start, move.points, move.smooth, 0, move.duration));
  const half = currentPosition(object, 2000)!;
  assert.ok(Math.abs(half.x - 10) < 0.6, `x ${half.x}`);
  assert.ok(half.z > 15, `z ${half.z}`);
  assert.deepEqual(currentPosition(object, 4000), { x: 20, y: 0, z: 10 });
  assert.deepEqual(currentPosition(object, 9000), { x: 20, y: 0, z: 10 });
  assert.deepEqual(currentPosition(object, 0), start);
});

test("a smooth path reads every point and passes through each", () => {
  const start = { x: 0, y: 0, z: 0 };
  const path = [{ x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 5 }, { x: 0, y: 10, z: 5 }];
  const move = readMonsterMove(monsterMove(start, path, 0x2000, 3000))!;
  assert.equal(move.smooth, true);
  assert.deepEqual(move.points, path);
  const object = unit(makePath(start, move.points, true, 0, 3000));
  const lengths = object.path!.lengths;
  const total = lengths[lengths.length - 1]!;
  for (let i = 0; i < path.length; i++) {
    const at = currentPosition(object, (lengths[i + 1]! / total) * 3000)!;
    assert.ok(Math.hypot(at.x - path[i]!.x, at.y - path[i]!.y, at.z - path[i]!.z) < 1e-3, JSON.stringify(at));
  }
});

test("facing follows the segment the unit is on, then the move's own facing", () => {
  const path = makePath({ x: 0, y: 0, z: 0 }, [{ x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }], false, 0, 2000, 3);
  assert.equal(pathFacing(path, 500), 0);
  assert.ok(Math.abs(pathFacing(path, 1500)! - Math.PI / 2) < 1e-9);
  assert.equal(pathFacing(path, 2500), 3);
  const plain = makePath({ x: 0, y: 0, z: 0 }, [{ x: 0, y: 5, z: 0 }], false, 0, 1000);
  assert.ok(Math.abs(pathFacing(plain, 5000)! - Math.PI / 2) < 1e-9);
});

test("the walking speed is the ground distance over the duration", () => {
  const path = makePath({ x: 0, y: 0, z: 0 }, [{ x: 3, y: 4, z: 9 }, { x: 3, y: 9, z: 0 }], false, 0, 2000);
  assert.equal(pathSpeed(path), 5);
});

test("a stop and an empty path", () => {
  const stop = new PacketWriter().packedGuid(5n).u8(0).f32(1).f32(2).f32(3).u32(1).u8(1).toUint8Array();
  const move = readMonsterMove(new PacketReader(stop))!;
  assert.equal(move.end, undefined);
  assert.deepEqual(move.points, []);
});

test("a stop as Wow.exe 0x73c8e0 follows it: put there within pathDistTol, else sent there at 4 x run speed, 28 yd/s at least", () => {
  // Patchwerk's stop at his death in Naxxramas (live, AzerothCore): where the server had him, 82 yards
  // from where a client that had missed his patrol drew him.
  const hex = "dba8059c3e30f1009eb74745346e46c50a089343707c4b0201";
  const move = readMonsterMove(new PacketReader(Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))))!;
  assert.equal(move.guid, 0xf130003e9c0005a8n);
  assert.equal(move.stopped, true);
  assert.deepEqual([Math.round(move.start.x), Math.round(move.start.y)], [3195, -3175]);
  assert.equal(stopPath({ x: 3195.2, y: -3174.5, z: 294 }, move.start, 7, 0, 1), undefined, "half a yard off: put there");
  const path = stopPath({ x: 3256.36, y: -3230.33, z: 294.06 }, move.start, 7, 1000, 1)!;
  const length = Math.hypot(3256.36 - move.start.x, -3230.33 - move.start.y, 294.06 - move.start.z);
  assert.equal(path.duration, Math.round((length / 28) * 1000));
  assert.equal(pathFacing(path, 1000 + path.duration), 1, "the facing it had");
  assert.equal(stopPath({ x: 0, y: 0, z: 0 }, { x: 20, y: 0, z: 0 }, 10, 0, 0)!.duration, 500, "4 x 10 yd/s");
});

test("a creature is drawn on the floor below it, unless in water or out of reach", () => {
  assert.equal(groundedZ(80.4, 80, undefined), 80); // the navigation mesh above the drawn ground
  assert.equal(groundedZ(79.5, 80, undefined), 80); // and below it
  assert.equal(groundedZ(75, 70, 78), 75); // swimming under the surface
  assert.equal(groundedZ(80, 80.2, 79), 80.2); // wading out of the water
  assert.equal(groundedZ(80, 70, undefined), 80); // nothing within 4 yards below
  assert.equal(groundedZ(80, 90, undefined), 80); // a roof, not a step
  assert.equal(groundedZ(80, undefined, undefined), 80); // the tile not loaded
});

test("a unit coming into view mid-walk: the spline of its block, followed from where it is", async () => {
  const { parseUpdateObject } = await import("../src/net/UpdateObject.ts");
  const { splinePath } = await import("../src/world/ObjectMovement.ts");
  // A movement block (UPDATE_TYPE 1) for a creature with MOVEMENTFLAG_SPLINE_ENABLED, as
  // MovementPacketBuilder::WriteCreate writes the spline: a linear walk of 3 points, 2 s of 4 s passed.
  const w = new PacketWriter().u32(1).u8(1).packedGuid(0x77n).u16(0x20) // living
    .u32(0x08000000).u16(0).u32(0).f32(5).f32(0).f32(0).f32(0) // flags, flags2, time, position, facing
    .u32(0); // fall time
  for (let i = 0; i < 9; i++) w.f32(1); // speeds
  w.u32(0).i32(2000).i32(4000).u32(9).f32(1).f32(1).f32(0).i32(0); // flags, passed, duration, id, mods, vertical, effect
  const points = [[0, 0, 0], [0, 0, 0], [10, 0, 0], [10, 10, 0], [10, 10, 0]];
  w.u32(points.length);
  for (const [x, y, z] of points) w.f32(x!).f32(y!).f32(z!);
  w.u8(0).f32(10).f32(10).f32(0);
  const [block] = parseUpdateObject(w.toUint8Array());
  const spline = block!.position!.spline!;
  assert.equal(spline.timePassed, 2000);
  assert.equal(spline.points.length, 5);
  const path = splinePath(spline, 10_000)!;
  assert.equal(path.points.length, 3, "the repeated end points dropped");
  // Halfway through the time, halfway along (the corner at 10 yards of 20).
  assert.deepEqual(currentPosition(unit(path), 10_000), { x: 10, y: 0, z: 0 });
  assert.deepEqual(currentPosition(unit(path), 12_000), { x: 10, y: 10, z: 0 });
  assert.equal(splinePath({ ...spline, timePassed: 4000 }, 10_000), undefined, "a walk already over");
});

test("SMSG_MONSTER_MOVE_TRANSPORT (0x73f590 with 0x2ae): the mover, its vehicle, the seat, and a move relative to it", async () => {
  const { readTransportMove } = await import("../src/world/ObjectMovement.ts");
  // Webtest boarding a Grizzly Bear (vehicle 53, seat 882), recorded live from AzerothCore.
  const hex = "0102dbb866fb6950f100000000803e000000009a9999bec672af0204000000000000800001000000010000000000803e000000009a9999be";
  const { move, transport, seat } = readTransportMove(new PacketReader(Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))));
  assert.deepEqual([move!.guid, transport, seat], [2n, 0xf1500069fb0066b8n, 0]);
  assert.deepEqual([move!.end!.x, move!.end!.y, Math.round(move!.end!.z * 10) / 10], [0.25, 0, -0.3], "the seat's offset on the bear");
});

test("a forward under SPLINE_ENABLED is the server path's, not a walk of the unit's own", () => {
  // A bot's heartbeat while it follows a server path carries 0x8000001 (AzerothCore MoveSplineInit::Launch).
  assert.equal(ownMovement(0x8000001), 0x8000000);
  assert.equal(ownMovement(0x8001001), 0x8001000); // falling stays
  assert.equal(ownMovement(0x1), 0x1); // a player's own walk forward
  // After the path: the unit stays where it is instead of being pushed on along its facing.
  const object: WorldObject = { ...unit(undefined), moveFlags: 0x8000001, movedAt: 0 };
  assert.deepEqual(currentPosition(object, 500), { x: 0, y: 0, z: 0 });
  // A player walking forward is carried on between its packets.
  const walker: WorldObject = { ...unit(undefined), moveFlags: 0x1, movedAt: 0 };
  assert.ok(currentPosition(walker, 500)!.x > 3);
});
