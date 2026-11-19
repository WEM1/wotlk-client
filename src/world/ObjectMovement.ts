// How other units move, as the server tells it: other players' movement relayed as their MSG_MOVE_*
// packets (packed GUID, then MovementInfo), and creatures' paths in SMSG_MONSTER_MOVE.
//
// SMSG_MONSTER_MOVE as AzerothCore writes it (Movement/Spline/MovementPacketBuilder.cpp): packed
// GUID, u8 0, the start point (3 f32), the spline id, a type (0 normal, 1 stop, 2 facing a spot +
// 3 f32, 3 facing a target + u64, 4 facing an angle + f32); unless stopped: the spline flags, the
// animation (u8 id, u32 start) under 0x200000, the duration (ms), the parabola (f32, u32) under
// 0x800; then the path: smooth (0x2000 flying or 0x40000 Catmull-Rom) a count and that many points,
// else a count, the destination and packed offsets of the points between.
// The path is followed here as a line from where the unit was to the destination over the duration;
// the curve and the points between are not used yet.

import { OPCODES } from "../generated/protocol.ts";
import type { PacketReader } from "../net/PacketReader.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { WorldObject } from "./WorldState.ts";

/** The MSG_MOVE_* opcodes the server relays from other players. */
export const MOVEMENT_RELAYS = [
  OPCODES.MSG_MOVE_START_FORWARD, OPCODES.MSG_MOVE_START_BACKWARD, OPCODES.MSG_MOVE_STOP, OPCODES.MSG_MOVE_START_STRAFE_LEFT,
  OPCODES.MSG_MOVE_START_STRAFE_RIGHT, OPCODES.MSG_MOVE_STOP_STRAFE, OPCODES.MSG_MOVE_JUMP, OPCODES.MSG_MOVE_START_TURN_LEFT,
  OPCODES.MSG_MOVE_START_TURN_RIGHT, OPCODES.MSG_MOVE_STOP_TURN, OPCODES.MSG_MOVE_SET_RUN_MODE, OPCODES.MSG_MOVE_SET_WALK_MODE,
  OPCODES.MSG_MOVE_FALL_LAND, OPCODES.MSG_MOVE_SET_FACING, OPCODES.MSG_MOVE_HEARTBEAT,
];

const FLAG = { animation: 0x200000, parabolic: 0x800, flying: 0x2000, catmullRom: 0x40000 } as const;

export interface MonsterMove {
  guid: bigint;
  start: { x: number; y: number; z: number };
  /** Where the path ends; undefined for a stop. */
  end: { x: number; y: number; z: number } | undefined;
  duration: number;
  facing: number | undefined;
}

export function readMonsterMove(reader: PacketReader): MonsterMove | undefined {
  const guid = readPackedGuid(reader);
  reader.u8();
  const start = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
  reader.u32(); // spline id
  const type = reader.u8();
  let facing: number | undefined;
  if (type === 1) return { guid, start, end: undefined, duration: 0, facing };
  if (type === 2) { reader.f32(); reader.f32(); reader.f32(); }
  else if (type === 3) reader.u64();
  else if (type === 4) facing = reader.f32();
  const flags = reader.u32();
  if (flags & FLAG.animation) { reader.u8(); reader.u32(); }
  const duration = reader.u32();
  if (flags & FLAG.parabolic) { reader.f32(); reader.u32(); }
  const count = reader.u32();
  if (count === 0) return { guid, start, end: undefined, duration, facing };
  let end: { x: number; y: number; z: number };
  if (flags & (FLAG.flying | FLAG.catmullRom)) {
    for (let i = 0; i < count - 1; i++) { reader.f32(); reader.f32(); reader.f32(); }
    end = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
  } else {
    end = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
  }
  // Facing along the way, unless the move names one.
  if (facing === undefined && (end.x !== start.x || end.y !== start.y)) facing = Math.atan2(end.y - start.y, end.x - start.x);
  return { guid, start, end, duration, facing };
}

/** Where an object is now: along its path, or where it was last placed. */
export function currentPosition(object: WorldObject, now: number): { x: number; y: number; z: number } | undefined {
  const path = object.path;
  const flags = object.moveFlags ?? 0;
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
  const t = Math.min(1, Math.max(0, (now - path.start) / path.duration));
  return {
    x: path.from.x + (path.to.x - path.from.x) * t,
    y: path.from.y + (path.to.y - path.from.y) * t,
    z: path.from.z + (path.to.z - path.from.z) * t,
  };
}
