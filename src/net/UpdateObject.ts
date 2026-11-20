// SMSG_UPDATE_OBJECT (and its zlib form SMSG_COMPRESSED_UPDATE_OBJECT): how the worldserver tells a
// client about the objects around it and their field values. Layout as AzerothCore 3.3.5a builds it
// (Entities/Object/Object.cpp BuildCreateUpdateBlockForPlayer, BuildMovementUpdate, BuildValuesUpdate;
// Entities/Unit/Unit.cpp BuildMovementPacket; Movement/Spline/MovementPacketBuilder.cpp WriteCreate).

import { PacketReader } from "./PacketReader.ts";

export const UPDATE_TYPE = { values: 0, movement: 1, create: 2, create2: 3, outOfRange: 4, near: 5 } as const;

const UPDATE_FLAG = {
  transport: 0x0002, hasTarget: 0x0004, unknown: 0x0008, lowGuid: 0x0010, living: 0x0020,
  stationaryPosition: 0x0040, vehicle: 0x0080, position: 0x0100, rotation: 0x0200,
} as const;
const MOVEMENT_FLAG = {
  onTransport: 0x00000200, falling: 0x00001000, swimming: 0x00200000, flying: 0x02000000,
  splineElevation: 0x04000000, splineEnabled: 0x08000000,
} as const;
const MOVEMENT_FLAG2 = { alwaysAllowPitching: 0x0020, interpolatedMovement: 0x0400 } as const;
const SPLINE_FLAG = { finalPoint: 0x00008000, finalTarget: 0x00010000, finalAngle: 0x00020000 } as const;

export interface ObjectPosition {
  x: number; y: number; z: number; facing: number;
  /** A living object's movement flags (MOVEMENTFLAG_*), when the block carries them. */
  flags?: number;
  /** The path it is on, when it moves (MOVEMENTFLAG_SPLINE_ENABLED). */
  spline?: ObjectSpline;
  /** A living object's run speed (yards per second). */
  runSpeed?: number;
  /** On a transport or a vehicle (MOVEMENTFLAG_ONTRANSPORT): its GUID, the offset on it, the seat. */
  transport?: { guid: bigint; offset: { x: number; y: number; z: number; facing: number }; seat: number };
  /** A vehicle's id in Vehicle.dbc (UPDATEFLAG_VEHICLE). */
  vehicleId?: number;
}

/**
 * A path in a create or movement block (AzerothCore MovementPacketBuilder::WriteCreate): the spline
 * flags, the final facing, target or point, the time passed and the duration (ms), the id, two
 * duration modifiers, the vertical acceleration, the effect start, the nodes (all the spline's
 * points), the mode (0 linear, 1 Catmull-Rom) and the final destination.
 */
export interface ObjectSpline {
  flags: number;
  /** The facing it ends in (spline flag 0x20000), if the path names one. */
  facing: number | undefined;
  timePassed: number;
  duration: number;
  points: { x: number; y: number; z: number }[];
  mode: number;
  destination: { x: number; y: number; z: number };
}

export interface UpdateBlock {
  readonly type: number;
  readonly guid: bigint;
  /** TYPEID_* of a created object (3 unit, 4 player, …). */
  readonly objectType?: number;
  readonly position?: ObjectPosition;
  /** Field index → raw 32-bit value, for the fields this block sets. */
  readonly values?: ReadonlyMap<number, number>;
  /** OUT_OF_RANGE / NEAR blocks: the objects concerned. */
  readonly guids?: readonly bigint[];
}

export function readPackedGuid(reader: PacketReader): bigint {
  const mask = reader.u8();
  let guid = 0n;
  for (let bit = 0; bit < 8; bit++) {
    if (mask & (1 << bit)) guid |= BigInt(reader.u8()) << BigInt(bit * 8);
  }
  return guid;
}

function skip(reader: PacketReader, bytes: number): void {
  reader.bytes(bytes);
}

/** The movement block; answers the object's position when it has one. */
function readMovement(reader: PacketReader): ObjectPosition | undefined {
  const flags = reader.u16();
  let position: ObjectPosition | undefined;
  if (flags & UPDATE_FLAG.living) {
    const movementFlags = reader.u32();
    const movementFlags2 = reader.u16();
    reader.u32(); // time
    position = { x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32(), flags: movementFlags };
    if (movementFlags & MOVEMENT_FLAG.onTransport) {
      const guid = readPackedGuid(reader);
      const offset = { x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32() };
      reader.u32(); // time
      position.transport = { guid, offset, seat: reader.u8() };
      if (movementFlags2 & MOVEMENT_FLAG2.interpolatedMovement) reader.u32();
    }
    if ((movementFlags & (MOVEMENT_FLAG.swimming | MOVEMENT_FLAG.flying)) || (movementFlags2 & MOVEMENT_FLAG2.alwaysAllowPitching)) reader.f32();
    reader.u32(); // fall time
    if (movementFlags & MOVEMENT_FLAG.falling) skip(reader, 4 * 4);
    if (movementFlags & MOVEMENT_FLAG.splineElevation) reader.f32();
    reader.f32(); // walk speed
    position.runSpeed = reader.f32();
    skip(reader, 7 * 4); // speeds: run back, swim, swim back, flight, flight back, turn, pitch
    if (movementFlags & MOVEMENT_FLAG.splineEnabled) {
      const splineFlags = reader.u32();
      let facing: number | undefined;
      if (splineFlags & SPLINE_FLAG.finalAngle) facing = reader.f32();
      else if (splineFlags & SPLINE_FLAG.finalTarget) reader.u64();
      else if (splineFlags & SPLINE_FLAG.finalPoint) skip(reader, 3 * 4);
      const timePassed = reader.i32();
      const duration = reader.i32();
      skip(reader, 4 + 4 * 2 + 4 + 4); // id; duration mods; vertical acceleration; effect start
      const nodes = reader.u32();
      const points: { x: number; y: number; z: number }[] = [];
      for (let i = 0; i < nodes; i++) points.push({ x: reader.f32(), y: reader.f32(), z: reader.f32() });
      const mode = reader.u8();
      const destination = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
      position.spline = { flags: splineFlags, facing, timePassed, duration, points, mode, destination };
    }
  } else if (flags & UPDATE_FLAG.position) {
    readPackedGuid(reader); // transport
    position = { x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: 0 };
    skip(reader, 3 * 4); // transport offset (or the position again)
    position.facing = reader.f32();
    reader.f32(); // corpse orientation
  } else if (flags & UPDATE_FLAG.stationaryPosition) {
    position = { x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32() };
  }
  if (flags & UPDATE_FLAG.unknown) reader.u32();
  if (flags & UPDATE_FLAG.lowGuid) reader.u32();
  if (flags & UPDATE_FLAG.hasTarget) readPackedGuid(reader);
  if (flags & UPDATE_FLAG.transport) reader.u32();
  if (flags & UPDATE_FLAG.vehicle) {
    const vehicleId = reader.u32();
    reader.f32(); // the vehicle's own facing
    if (position) position.vehicleId = vehicleId;
  }
  if (flags & UPDATE_FLAG.rotation) reader.u64();
  return position;
}

function readValues(reader: PacketReader): Map<number, number> {
  const blocks = reader.u8();
  const mask: number[] = [];
  for (let index = 0; index < blocks; index++) mask.push(reader.u32());
  const values = new Map<number, number>();
  for (let block = 0; block < blocks; block++) {
    for (let bit = 0; bit < 32; bit++) {
      if (mask[block]! & (1 << bit)) values.set(block * 32 + bit, reader.u32());
    }
  }
  return values;
}

export function parseUpdateObject(payload: Uint8Array): UpdateBlock[] {
  const reader = new PacketReader(payload);
  const count = reader.u32();
  const blocks: UpdateBlock[] = [];
  for (let index = 0; index < count; index++) {
    const type = reader.u8();
    if (type === UPDATE_TYPE.outOfRange || type === UPDATE_TYPE.near) {
      const guids: bigint[] = [];
      const total = reader.u32();
      for (let n = 0; n < total; n++) guids.push(readPackedGuid(reader));
      blocks.push({ type, guid: 0n, guids });
      continue;
    }
    const guid = readPackedGuid(reader);
    if (type === UPDATE_TYPE.values) {
      blocks.push({ type, guid, values: readValues(reader) });
    } else if (type === UPDATE_TYPE.movement) {
      const position = readMovement(reader);
      blocks.push(position ? { type, guid, position } : { type, guid });
    } else if (type === UPDATE_TYPE.create || type === UPDATE_TYPE.create2) {
      const objectType = reader.u8();
      const position = readMovement(reader);
      const values = readValues(reader);
      blocks.push(position ? { type, guid, objectType, position, values } : { type, guid, objectType, values });
    } else {
      throw new RangeError(`Unknown update block type ${type}`);
    }
  }
  reader.assertFinished();
  return blocks;
}

/** SMSG_COMPRESSED_UPDATE_OBJECT: the plain size, then a zlib stream of SMSG_UPDATE_OBJECT's payload. */
export async function inflateUpdateObject(payload: Uint8Array): Promise<Uint8Array> {
  const size = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
  const stream = new Blob([payload.slice(4)]).stream().pipeThrough(new DecompressionStream("deflate"));
  const plain = new Uint8Array(await new Response(stream).arrayBuffer());
  if (plain.byteLength !== size) throw new RangeError(`Compressed update object inflated to ${plain.byteLength} bytes, not ${size}`);
  return plain;
}
