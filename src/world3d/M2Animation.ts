// M2 bones and animation (version 264, 3.3.5a): the skeleton, its tracks per animation, and the bone
// matrices at a moment of an animation.
//
// Layout from Onixaz/benilla-wotlk `benilla-m2` (lib.rs, timeline.rs): bones at header 0x2c, 0x58
// bytes each (key bone i32 at 0, flags at 4, parent i16 at 8, translation track at 0x10, rotation
// at 0x24 as four i16 per quaternion, `(v < 0 ? v + 32768 : v - 32767) / 32767`, scale at 0x38,
// pivot at 0x4c); a track is 0x14 bytes: interpolation u16, global sequence i16, then arrays of
// per-animation timestamp arrays (4) and value arrays (0x0c). Sequences at 0x1c, 0x40 bytes: id at
// 0, variation 2, duration 4, flags 0x0c (0x20: keys in this file, else in `<model><id>-<sub>.anim`;
// 0x40: an alias of the next), alias at 0x3e. Global sequences (durations) at 0x14.
//
// A bone's matrix: parent · T(pivot) · T(translation) · R(rotation) · S(scale) · T(−pivot). Keys are
// interpolated linearly (quaternions normalized); hermite and bezier tracks are read as linear.
// Animations whose keys are in .anim files are not loaded yet: their bones keep the bind pose.

export interface Track {
  globalSequence: number;
  /** Per animation: key times (ms) and values (3 or 4 floats per key). */
  times: (Uint32Array | undefined)[];
  values: (Float32Array | undefined)[];
}

export interface Bone {
  parent: number;
  flags: number;
  pivot: [number, number, number];
  translation: Track;
  rotation: Track;
  scale: Track;
}

export interface Sequence { id: number; variation: number; duration: number; flags: number }

export interface Skeleton {
  bones: Bone[];
  sequences: Sequence[];
  globalSequences: number[];
}

/** How a track stores its values: floats, packed quaternion shorts, fixed-point shorts (/32767) or bytes. */
export type TrackKind = "float" | "quat16" | "fixed16" | "u8";

const KIND_SIZE: Record<TrackKind, number> = { float: 4, quat16: 2, fixed16: 2, u8: 1 };

/**
 * An animated track (0x14 bytes: interpolation u16, global sequence i16, per-animation timestamp
 * arrays at 4, value arrays at 0x0c). A global-sequence track has one list; per-animation lists are
 * read only for animations whose keys are in this file (sequence flag 0x20).
 */
export function readTrack(bytes: Uint8Array, at: number, components: number, kind: TrackKind, sequences: readonly Sequence[]): Track {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const array = (offset: number) => [view.getUint32(offset, true), view.getUint32(offset + 4, true)] as const;
  const size = KIND_SIZE[kind];
  const globalSequence = view.getInt16(at + 2, true);
  const [timeLists, timeAt] = array(at + 4);
  const [valueLists, valueAt] = array(at + 0x0c);
  const times: (Uint32Array | undefined)[] = [];
  const values: (Float32Array | undefined)[] = [];
  if (timeLists > 0x10000 || timeAt + timeLists * 8 > bytes.byteLength || valueAt + valueLists * 8 > bytes.byteLength) return { globalSequence, times, values };
  for (let i = 0; i < Math.min(timeLists, valueLists); i++) {
    if (globalSequence < 0 && i < sequences.length && (sequences[i]!.flags & 0x20) === 0) { times.push(undefined); values.push(undefined); continue; }
    const [timeCount, timeOffset] = array(timeAt + i * 8);
    const [valueCount, valueOffset] = array(valueAt + i * 8);
    const count = Math.min(timeCount, valueCount);
    if (count === 0 || timeOffset + count * 4 > bytes.byteLength || valueOffset + count * components * size > bytes.byteLength) { times.push(undefined); values.push(undefined); continue; }
    const t = new Uint32Array(count);
    const v = new Float32Array(count * components);
    for (let k = 0; k < count; k++) {
      t[k] = view.getUint32(timeOffset + k * 4, true);
      for (let c = 0; c < components; c++) {
        const offset = valueOffset + (k * components + c) * size;
        if (kind === "float") v[k * components + c] = view.getFloat32(offset, true);
        else if (kind === "u8") v[k * components + c] = bytes[offset]!;
        else {
          const raw = view.getInt16(offset, true);
          v[k * components + c] = kind === "quat16" ? (raw < 0 ? raw + 32768 : raw - 32767) / 32767 : raw / 32767;
        }
      }
    }
    times.push(t);
    values.push(v);
  }
  return { globalSequence, times, values };
}

export function parseSkeleton(bytes: Uint8Array): Skeleton {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const array = (at: number) => [view.getUint32(at, true), view.getUint32(at + 4, true)] as const;
  const [globalCount, globalAt] = array(0x14);
  const globalSequences = Array.from({ length: globalCount }, (_, i) => view.getUint32(globalAt + i * 4, true));
  const [sequenceCount, sequenceAt] = array(0x1c);
  const sequences: Sequence[] = Array.from({ length: sequenceCount }, (_, i) => {
    const at = sequenceAt + i * 0x40;
    return { id: view.getUint16(at, true), variation: view.getUint16(at + 2, true), duration: view.getUint32(at + 4, true), flags: view.getUint32(at + 0x0c, true) };
  });
  const track = (at: number, components: number, packed: boolean): Track => readTrack(bytes, at, components, packed ? "quat16" : "float", sequences);
  const [boneCount, boneAt] = array(0x2c);
  const bones: Bone[] = Array.from({ length: boneCount }, (_, i) => {
    const at = boneAt + i * 0x58;
    const pivot = [view.getFloat32(at + 0x4c, true), view.getFloat32(at + 0x50, true), view.getFloat32(at + 0x54, true)].map((v) => (Number.isNaN(v) ? 0 : v));
    return {
      flags: view.getUint32(at + 4, true), parent: view.getInt16(at + 8, true), pivot: pivot as [number, number, number],
      translation: track(at + 0x10, 3, false), rotation: track(at + 0x24, 4, true), scale: track(at + 0x38, 3, false),
    };
  });
  return { bones, sequences, globalSequences };
}

/** The first sequence with this animation id (0 stand, 4 walk, 5 run), following aliases. */
export function findSequence(skeleton: Skeleton, id: number): number {
  let index = skeleton.sequences.findIndex((sequence) => sequence.id === id && sequence.variation === 0);
  if (index < 0) index = skeleton.sequences.findIndex((sequence) => sequence.id === id);
  return index;
}

export function sampleTrack(track: Track, sequence: number, time: number, globals: number[], components: number, out: number[]): boolean {
  let list = sequence;
  let t = time;
  if (track.globalSequence >= 0) {
    list = 0;
    const length = globals[track.globalSequence] ?? 0;
    t = length > 0 ? performance.now() % length : 0;
  }
  const times = track.times[list];
  const values = track.values[list];
  if (!times || !values || times.length === 0) return false;
  if (times.length === 1 || t <= times[0]!) { for (let c = 0; c < components; c++) out[c] = values[c]!; return true; }
  const last = times.length - 1;
  if (t >= times[last]!) { for (let c = 0; c < components; c++) out[c] = values[last * components + c]!; return true; }
  let k = 0;
  while (k < last && times[k + 1]! < t) k++;
  const span = times[k + 1]! - times[k]!;
  const f = span > 0 ? (t - times[k]!) / span : 0;
  for (let c = 0; c < components; c++) out[c] = values[k * components + c]! + (values[(k + 1) * components + c]! - values[k * components + c]!) * f;
  if (components === 4) {
    // Keys of opposite sign are the same rotation; a linear blend between them would pass through 0.
    const dot = values[k * 4]! * values[(k + 1) * 4]! + values[k * 4 + 1]! * values[(k + 1) * 4 + 1]! + values[k * 4 + 2]! * values[(k + 1) * 4 + 2]! + values[k * 4 + 3]! * values[(k + 1) * 4 + 3]!;
    if (dot < 0) for (let c = 0; c < 4; c++) out[c] = values[k * 4 + c]! + (-values[(k + 1) * 4 + c]! - values[k * 4 + c]!) * f;
    const length = Math.hypot(out[0]!, out[1]!, out[2]!, out[3]!) || 1;
    for (let c = 0; c < 4; c++) out[c] = out[c]! / length;
  }
  return true;
}

/** The bone matrices (column-major 4 × 4 each) at `time` ms into animation `sequence`. */
export function boneMatrices(skeleton: Skeleton, sequence: number, time: number, out = new Float32Array(skeleton.bones.length * 16)): Float32Array {
  const t = [0, 0, 0], r = [0, 0, 0, 1], s = [1, 1, 1];
  skeleton.bones.forEach((bone, i) => {
    t[0] = t[1] = t[2] = 0; r[0] = r[1] = r[2] = 0; r[3] = 1; s[0] = s[1] = s[2] = 1;
    if (sequence >= 0) {
      sampleTrack(bone.translation, sequence, time, skeleton.globalSequences, 3, t);
      sampleTrack(bone.rotation, sequence, time, skeleton.globalSequences, 4, r);
      sampleTrack(bone.scale, sequence, time, skeleton.globalSequences, 3, s);
    }
    const [px, py, pz] = bone.pivot;
    const [x, y, z, w] = r as [number, number, number, number];
    // R · S as columns, then the translation: pivot + t − (R·S)·pivot.
    const m = [
      (1 - 2 * (y * y + z * z)) * s[0]!, (2 * (x * y + z * w)) * s[0]!, (2 * (x * z - y * w)) * s[0]!, 0,
      (2 * (x * y - z * w)) * s[1]!, (1 - 2 * (x * x + z * z)) * s[1]!, (2 * (y * z + x * w)) * s[1]!, 0,
      (2 * (x * z + y * w)) * s[2]!, (2 * (y * z - x * w)) * s[2]!, (1 - 2 * (x * x + y * y)) * s[2]!, 0,
      0, 0, 0, 1,
    ];
    m[12] = px + t[0]! - (m[0]! * px + m[4]! * py + m[8]! * pz);
    m[13] = py + t[1]! - (m[1]! * px + m[5]! * py + m[9]! * pz);
    m[14] = pz + t[2]! - (m[2]! * px + m[6]! * py + m[10]! * pz);
    const target = out.subarray(i * 16, i * 16 + 16);
    if (bone.parent >= 0 && bone.parent < i) {
      const p = out.subarray(bone.parent * 16, bone.parent * 16 + 16);
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
          target[col * 4 + row] = p[row]! * m[col * 4]! + p[4 + row]! * m[col * 4 + 1]! + p[8 + row]! * m[col * 4 + 2]! + p[12 + row]! * m[col * 4 + 3]!;
        }
      }
    } else target.set(m);
  });
  return out;
}

/** An attachment point: the bone it rides and its place in the model's bind pose. */
export interface Attachment { bone: number; position: [number, number, number] }

/**
 * A model's attachment points by id (1 right hand, 2 left hand, 0 shield arm, 5/6 shoulders,
 * 11 helm, 26–33 the sheaths): the v264 header's attachments at 0xF0 (count, offset), each 0x28
 * bytes: id u32, bone u16, unknown u16, position 3 floats, then an animated "show" track.
 */
export function parseAttachments(bytes: Uint8Array): Map<number, Attachment> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const points = new Map<number, Attachment>();
  if (bytes.byteLength < 0xf8) return points;
  const count = view.getUint32(0xf0, true), offset = view.getUint32(0xf4, true);
  if (offset + count * 0x28 > bytes.byteLength) return points;
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x28;
    const id = view.getUint32(at, true);
    if (points.has(id)) continue;
    points.set(id, {
      bone: view.getUint16(at + 4, true),
      position: [view.getFloat32(at + 8, true), view.getFloat32(at + 12, true), view.getFloat32(at + 16, true)],
    });
  }
  return points;
}

/** A model's camera: where it looks from and at (model space), its diagonal field of view and clip planes. */
export interface M2Camera { fov: number; near: number; far: number; position: [number, number, number]; target: [number, number, number] }

/**
 * The camera the model's camera lookup names first (header 0x118; the portrait camera, as the
 * client picks it for unit portraits): v264 cameras at header 0x110, 0x64 bytes each: type u32, fov
 * (diagonal, radians) 0x04, far clip 0x08, near clip 0x0c, position track 0x10, position base 0x24,
 * target track 0x30, target base 0x44, roll track 0x50 (Onixaz/benilla-wotlk portrait/mod.rs and
 * framing.rs). The bases only: portraits are a still.
 */
export function parsePortraitCamera(bytes: Uint8Array): M2Camera | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 0x120) return undefined;
  const count = view.getUint32(0x110, true), offset = view.getUint32(0x114, true);
  const lookupCount = view.getUint32(0x118, true), lookupOffset = view.getUint32(0x11c, true);
  if (count === 0 || offset + count * 0x64 > bytes.byteLength) return undefined;
  const index = lookupCount > 0 && lookupOffset + 2 <= bytes.byteLength ? view.getInt16(lookupOffset, true) : 0;
  if (index < 0 || index >= count) return undefined;
  const at = offset + index * 0x64;
  const vec = (o: number): [number, number, number] => [view.getFloat32(at + o, true), view.getFloat32(at + o + 4, true), view.getFloat32(at + o + 8, true)];
  return { fov: view.getFloat32(at + 4, true), far: view.getFloat32(at + 8, true), near: view.getFloat32(at + 0x0c, true), position: vec(0x24), target: vec(0x44) };
}
