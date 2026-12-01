// How other units move, as the server tells it: other players' movement relayed as their MSG_MOVE_*
// packets (packed GUID, then MovementInfo), and creatures' paths in SMSG_MONSTER_MOVE.
//
// SMSG_MONSTER_MOVE as AzerothCore writes it (Movement/Spline/MovementPacketBuilder.cpp): packed
// GUID, u8 0, the start point (3 f32), the spline id, a type (0 normal, 1 stop, 2 facing a spot +
// 3 f32, 3 facing a target + u64, 4 facing an angle + f32); unless stopped: the spline flags, the
// animation (u8 id, u32 start) under 0x200000, the duration (ms), the parabola (f32, u32) under
// 0x800; then the path, a count and:
// - smooth (Flying 0x2000 or Catmullrom 0x40000, WriteCatmullRomPath): that many points (3 f32),
//   the start not among them, the last the destination;
// - else (WriteLinearPath): the destination (3 f32), then count - 1 points between, each packed in a
//   u32 as its offset from the middle of start and destination: x 11 bits, y 11 bits, z 10 bits,
//   signed, in quarter yards, point = middle - offset (ReadPackedVector3, Wow.exe 0x7152B0, from the
//   monster-move handler 0x73C8E0; flags 0x42000 select the smooth path there).
// The points are the server's path over the ground (mmaps); a line from start to destination cuts
// through every hill between them. The unit goes along them at an even speed over the duration
// (the server spaces a spline's time by its segments' lengths), through a Catmull-Rom curve when
// smooth, from segment to segment when not, and faces the way it goes.
//
// The height a creature is drawn at is the ground's, not the path's: the client zeroes a ground
// spline's change in height and takes z from the world below the unit, an idle unit's too
// (benilla-wotlk net/motion/spline.rs ground_clamp_creatures; in 3.3.5a the test which units keep
// their height is Wow.exe 0x6eaba0, see UNGROUNDED_FLAGS, and a Catmull-Rom path stays clamped,
// 0x6f15c3 tests flags 0x42000 for the curve only). The path's points lie on the server's
// navigation mesh, which is up to half a yard off the terrain the client draws (measured in
// Northshire). Kept as the server says: flying paths and units the server keeps up (levitating,
// falling, swimming, flying, hovering), a unit in water, and one with no floor within reach below
// it (4 yd, benilla-wotlk GROUND_CLAMP_DOWN; not traced in 3.3.5a) or above it (a step).

import { OPCODES } from "../generated/protocol.ts";
import type { PacketReader } from "../net/PacketReader.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { ObjectSpline } from "../net/UpdateObject.ts";
import type { ObjectPath, WorldObject } from "./WorldState.ts";

/**
 * The MSG_MOVE_* opcodes the server relays from other units (Wow.exe 0x741b60 -> 0x740d30). Among them
 * MSG_MOVE_TELEPORT (0xc5 -> 0x7189a0 -> 0x6f1120): the same movement info (0x6ed990), and the unit is
 * put at its position (0x6ecf80). The server sends it for a unit it moves at once: bots summoned by
 * mod-playerbots, which otherwise stayed where they were until their next path moved them on.
 */
export const MOVEMENT_RELAYS = [
  OPCODES.MSG_MOVE_START_FORWARD, OPCODES.MSG_MOVE_START_BACKWARD, OPCODES.MSG_MOVE_STOP, OPCODES.MSG_MOVE_START_STRAFE_LEFT,
  OPCODES.MSG_MOVE_START_STRAFE_RIGHT, OPCODES.MSG_MOVE_STOP_STRAFE, OPCODES.MSG_MOVE_JUMP, OPCODES.MSG_MOVE_START_TURN_LEFT,
  OPCODES.MSG_MOVE_START_TURN_RIGHT, OPCODES.MSG_MOVE_STOP_TURN, OPCODES.MSG_MOVE_SET_RUN_MODE, OPCODES.MSG_MOVE_SET_WALK_MODE,
  OPCODES.MSG_MOVE_FALL_LAND, OPCODES.MSG_MOVE_SET_FACING, OPCODES.MSG_MOVE_HEARTBEAT, OPCODES.MSG_MOVE_TELEPORT,
];

const FLAG = { animation: 0x200000, parabolic: 0x800, flying: 0x2000, catmullRom: 0x40000 } as const;

/** MOVEMENTFLAG_SPLINE_ENABLED: the unit moves along a path the server sent (SMSG_MONSTER_MOVE). */
export const SPLINE_ENABLED = 0x8000000;

/**
 * The movement flags a unit moves by itself with, between packets: none while its flags name a server
 * path. The server sets forward (or backward) together with SPLINE_ENABLED when it starts a path and
 * clears the three together when the path ends (AzerothCore MoveSplineInit::Launch,
 * Unit::DisableSpline); the client takes SPLINE_ENABLED off at the path's end (Wow.exe 0x98c670,
 * flags & 0x77ffffff). So a forward under SPLINE_ENABLED describes the path, not a walk of its own.
 * A relayed packet of a bot moving along a path carries 0x8000001; read as a walk of its own, the bot
 * ran on the spot (or was pushed forward) after the path had ended.
 */
export function ownMovement(flags: number): number {
  return flags & SPLINE_ENABLED ? flags & ~0xff : flags;
}

/**
 * The movement flags with which the client keeps a unit's height (Wow.exe 0x6eaba0):
 * MOVEMENTFLAG_DISABLE_GRAVITY 0x400, _FALLING 0x1000, _SWIMMING 0x200000, _FLYING 0x2000000; and a
 * flying path (spline flag 0x2000). HOVER (0x40000000) is not among them there: the client sets a
 * hovering unit a hover height above the ground elsewhere, which is not built, so it is kept here.
 */
export const UNGROUNDED_FLAGS = 0x400 | 0x1000 | 0x200000 | 0x2000000 | 0x40000000;
/** How far below its place a unit's floor is looked for (benilla-wotlk GROUND_CLAMP_DOWN), and above it (a step). */
const GROUND_DOWN = 4, GROUND_UP = 2.5;

/**
 * The height a unit is drawn at: on the floor below `z` (from the world, `floor`), unless it is
 * under the water's surface (`water`) or no floor is within reach.
 */
export function groundedZ(z: number, floor: number | undefined, water: number | undefined): number {
  if (water !== undefined && z < water) return z;
  if (floor === undefined || floor < z - GROUND_DOWN || floor > z + GROUND_UP) return z;
  return floor;
}

type Point = { x: number; y: number; z: number };

export interface MonsterMove {
  guid: bigint;
  start: Point;
  /** Where the path ends; undefined for a stop. */
  end: Point | undefined;
  /** The path after the start, the destination last (empty for a stop). */
  points: Point[];
  /** Followed through a Catmull-Rom curve (flying or Catmullrom), else segment by segment. */
  smooth: boolean;
  /** A flying path: its height is the path's, not the ground's. */
  flying: boolean;
  duration: number;
  /** The facing the move ends in, when it names one (type 4). */
  facing: number | undefined;
  /** A stop (type 1): `start` is where the server has the unit now. */
  stopped?: boolean;
}

/** The CVar pathDistTol's default, in yards (registered at Wow.exe 0x715340: "Sets acceptable distance from pathing destination in yards", "1"). */
export const PATH_DIST_TOL = 1;

/**
 * Where a unit the server stopped goes (Wow.exe 0x73c8e0, the stop case): the stop names where the
 * server has it. Within pathDistTol of that point it is put there (0x6f11b0); undefined then. Farther
 * off it goes there in a straight line, at 4 times its run speed but 28 yards a second at least
 * (0x73cf45: the floats at 0x9e8d2c 4.0 and 0xa34ee8 28.0), over length / speed seconds (x 1000 at
 * 0x9ea080, at least 1 ms); a way under 1/6 yard (0xa33b7c) is not walked. Its facing at the end is the
 * one it had (the stop's spline names none; not traced further).
 */
export function stopPath(from: Point, at: Point, runSpeed: number | undefined, now: number, facing: number): ObjectPath | undefined {
  const length = Math.hypot(at.x - from.x, at.y - from.y, at.z - from.z);
  if (length < PATH_DIST_TOL || length <= 1 / 6) return undefined;
  const speed = Math.max(28, 4 * (runSpeed ?? 7));
  return makePath(from, [at], false, now, Math.max(1, Math.round((length / speed) * 1000)), facing);
}

/** A point packed as its offset from `middle` (WriteLinearPath, ByteBuffer::appendPackXYZ). */
export function unpackPoint(packed: number, middle: Point): Point {
  const signed = (value: number, bits: number) => (value & (1 << (bits - 1)) ? value - (1 << bits) : value);
  return {
    x: middle.x - signed(packed & 0x7ff, 11) * 0.25,
    y: middle.y - signed((packed >>> 11) & 0x7ff, 11) * 0.25,
    z: middle.z - signed((packed >>> 22) & 0x3ff, 10) * 0.25,
  };
}

export function readMonsterMove(reader: PacketReader): MonsterMove | undefined {
  return readMonsterMoveAfterGuid(reader, readPackedGuid(reader));
}

/**
 * SMSG_MONSTER_MOVE_TRANSPORT (the same handler, Wow.exe 0x73f590, with opcode 0x2ae): the mover's packed
 * GUID, the transport's (a vehicle), a u8 seat, then the move with its points relative to the transport.
 */
export function readTransportMove(reader: PacketReader): { move: MonsterMove | undefined; transport: bigint; seat: number } {
  const guid = readPackedGuid(reader);
  const transport = readPackedGuid(reader);
  const seat = reader.u8();
  return { move: readMonsterMoveAfterGuid(reader, guid), transport, seat };
}

function readMonsterMoveAfterGuid(reader: PacketReader, guid: bigint): MonsterMove | undefined {
  reader.u8();
  const start = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
  reader.u32(); // spline id
  const type = reader.u8();
  let facing: number | undefined;
  if (type === 1) return { guid, start, end: undefined, points: [], smooth: false, flying: false, duration: 0, facing, stopped: true };
  if (type === 2) { reader.f32(); reader.f32(); reader.f32(); }
  else if (type === 3) reader.u64();
  else if (type === 4) facing = reader.f32();
  const flags = reader.u32();
  if (flags & FLAG.animation) { reader.u8(); reader.u32(); }
  const duration = reader.u32();
  if (flags & FLAG.parabolic) { reader.f32(); reader.u32(); }
  const count = reader.u32();
  const smooth = (flags & (FLAG.flying | FLAG.catmullRom)) !== 0;
  const flying = (flags & FLAG.flying) !== 0;
  if (count === 0) return { guid, start, end: undefined, points: [], smooth, flying, duration, facing };
  const points: Point[] = [];
  if (smooth) {
    for (let i = 0; i < count; i++) points.push({ x: reader.f32(), y: reader.f32(), z: reader.f32() });
  } else {
    const end = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
    const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2 };
    for (let i = 1; i < count; i++) points.push(unpackPoint(reader.u32(), middle));
    points.push(end);
  }
  return { guid, start, end: points[points.length - 1], points, smooth, flying, duration, facing };
}

/** A path from `from` through `points` (the destination last), its segments' lengths summed. */
export function makePath(from: Point, points: Point[], smooth: boolean, start: number, duration: number, facing?: number, flying = false): ObjectPath {
  const all = [from, ...points];
  const lengths = [0];
  for (let i = 1; i < all.length; i++) {
    const [a, b] = [all[i - 1]!, all[i]!];
    lengths.push(lengths[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  return { points: all, lengths, smooth, flying, start, duration, facing };
}

/**
 * The path of a unit that came into view while moving (the spline of its create or movement block,
 * net/UpdateObject.ts): its points without the repeats the spline keeps at its ends, the final
 * destination last, started `timePassed` ms before `now`. Undefined once it is over.
 */
export function splinePath(spline: ObjectSpline, now: number): ObjectPath | undefined {
  if (spline.duration <= 0 || spline.timePassed >= spline.duration) return undefined;
  const points: Point[] = [];
  for (const p of [...spline.points, spline.destination]) {
    const last = points[points.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y || last.z !== p.z) points.push(p);
  }
  const [first, ...rest] = points;
  if (!first || rest.length === 0) return undefined;
  const smooth = (spline.flags & (FLAG.flying | FLAG.catmullRom)) !== 0 || spline.mode === 1;
  return makePath(first, rest, smooth, now - Math.max(0, spline.timePassed), spline.duration, spline.facing, (spline.flags & FLAG.flying) !== 0);
}

/** Where along `path` the unit is at `now`: the segment, the fraction through it, and the point. */
function along(path: ObjectPath, now: number): { segment: number; t: number; at: Point } {
  const { points, lengths } = path;
  const last = points.length - 1;
  if (last === 0) return { segment: 0, t: 1, at: { ...points[0]! } };
  const total = lengths[last]!;
  const travelled = total * Math.min(1, Math.max(0, (now - path.start) / path.duration));
  let segment = 0;
  while (segment < last - 1 && lengths[segment + 1]! < travelled) segment++;
  const span = lengths[segment + 1]! - lengths[segment]!;
  const t = span > 0 ? Math.min(1, (travelled - lengths[segment]!) / span) : 1;
  const [p1, p2] = [points[segment]!, points[segment + 1]!];
  if (!path.smooth) return { segment, t, at: { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t, z: p1.z + (p2.z - p1.z) * t } };
  // Catmull-Rom (tension 0.5) through p1 and p2, the end points repeated beyond the ends.
  const p0 = points[Math.max(0, segment - 1)]!, p3 = points[Math.min(last, segment + 2)]!;
  const [t2, t3] = [t * t, t * t * t];
  const curve = (a: number, b: number, c: number, d: number) =>
    0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (3 * b - a - 3 * c + d) * t3);
  return { segment, t, at: { x: curve(p0.x, p1.x, p2.x, p3.x), y: curve(p0.y, p1.y, p2.y, p3.y), z: curve(p0.z, p1.z, p2.z, p3.z) } };
}

/** Which way an object on a path faces at `now`: the way it goes, or the facing the move names once it ends. */
export function pathFacing(path: ObjectPath, now: number): number | undefined {
  if (now >= path.start + path.duration && path.facing !== undefined) return path.facing;
  const { points } = path;
  if (points.length < 2) return path.facing;
  // The last segment with a way over the ground (a segment straight up has none).
  let { segment } = along(path, Math.min(now, path.start + path.duration));
  for (; segment >= 0; segment--) {
    const [a, b] = [points[segment]!, points[segment + 1]!];
    if (a.x !== b.x || a.y !== b.y) return Math.atan2(b.y - a.y, b.x - a.x);
  }
  return path.facing;
}

/** How fast an object goes along its path, in yards per second over the ground. */
export function pathSpeed(path: ObjectPath): number {
  let ground = 0;
  for (let i = 1; i < path.points.length; i++) ground += Math.hypot(path.points[i]!.x - path.points[i - 1]!.x, path.points[i]!.y - path.points[i - 1]!.y);
  return path.duration > 0 ? ground / (path.duration / 1000) : 0;
}

/** Where an object is now: along its path, or where it was last placed. */
export function currentPosition(object: WorldObject, now: number): { x: number; y: number; z: number } | undefined {
  const path = object.path;
  const flags = ownMovement(object.moveFlags ?? 0);
  if (!path && object.position && (flags & 0xf) && object.movedAt !== undefined) {
    // A player moving since its last packet: on along its facing at the run speed (walk with 0x100),
    // as the native client extrapolates between heartbeats. Ground height is not followed here.
    const seconds = Math.min(1, (now - object.movedAt) / 1000);
    const speed = flags & 0x2 ? 4.5 : flags & 0x100 ? 2.5 : 7;
    const ahead = (flags & 0x1 ? 1 : 0) - (flags & 0x2 ? 1 : 0), left = (flags & 0x4 ? 1 : 0) - (flags & 0x8 ? 1 : 0);
    const length = Math.hypot(ahead, left) || 1;
    const [c, s] = [Math.cos(object.position.facing), Math.sin(object.position.facing)];
    return {
      x: object.position.x + ((ahead * c - left * s) / length) * speed * seconds,
      y: object.position.y + ((ahead * s + left * c) / length) * speed * seconds,
      z: object.position.z,
    };
  }
  if (!path) return object.position && { x: object.position.x, y: object.position.y, z: object.position.z };
  return along(path, now).at;
}
