// What makes an M2 an effect (3.3.5a, MD20 v264): animated batch colours and transparencies,
// scrolling textures, and particle emitters.
//
// Layout from Onixaz/benilla-wotlk (benilla-formats particles.rs, after the 12340 loader at
// 0x833b40) and the v264 header: colours at 0x48 (0x28 bytes: an RGB float track, then an alpha
// fixed16 track at 0x14), texture weights at 0x58 (one fixed16 track each), texture transforms at
// 0x60 (0x3c bytes: translation, rotation as float quaternions at 0x14, scale at 0x28), particle
// emitters at 0x128 (0x1dc bytes each, offsets in `parseEmitters`). Fixed16 values are i16 / 32767.

import { readTrack, sampleTrack, type Sequence, type Track } from "./M2Animation.ts";

export interface M2ColorAnim { color: Track; alpha: Track }
export interface M2UvAnim { translation: Track; rotation: Track; scale: Track }

/** A particle's over-life channel: keys at fractions of its life, values per key. */
export interface LifeTrack { times: number[]; values: number[][] }

/** A particle emitter, positions model-local (WoW axes, z up). */
export interface EmitterDef {
  flags: number;
  position: [number, number, number];
  bone: number;
  /** The particle texture's path (from the model's textures), if a file texture. */
  texture: string | undefined;
  /** 0 opaque, 1 alpha key, 2 alpha, 3/4 additive, 5/6 modulate (drawn as alpha). */
  blend: number;
  /** 1 plane, 2 sphere, 3 spline (spawned as a plane here). */
  shape: number;
  rows: number;
  columns: number;
  /** Emission tracks on the model's animations: speed, its variation, latitude (vertical range), longitude (horizontal range), gravity, lifespan, rate, area length and width, z source, enabled (bytes). */
  speed: Track; speedVariation: Track; latitude: Track; longitude: Track; gravity: Track; lifespan: Track;
  rate: Track; areaLength: Track; areaWidth: Track; zSource: Track; enabled: Track;
  lifespanVary: number;
  rateVary: number;
  scaleVary: [number, number];
  tailTime: number;
  drag: number;
  baseSpin: number; baseSpinVary: number; spin: number; spinVary: number;
  /** Over life: RGB 0..255, opacity, half-size per axis (yards), head and tail atlas cells. */
  color: LifeTrack; alpha: LifeTrack; scale: LifeTrack; headCell: LifeTrack; tailCell: LifeTrack;
}

export interface M2Effects {
  colors: M2ColorAnim[];
  transparencies: Track[];
  uvTransforms: M2UvAnim[];
  emitters: EmitterDef[];
}

export function parseM2Effects(bytes: Uint8Array, sequences: readonly Sequence[]): M2Effects {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const records = (at: number, stride: number) => {
    const count = view.getUint32(at, true), offset = view.getUint32(at + 4, true);
    return count <= 0x10000 && offset + count * stride <= bytes.byteLength ? Array.from({ length: count }, (_, i) => offset + i * stride) : [];
  };
  const colors = records(0x48, 0x28).map((at) => ({ color: readTrack(bytes, at, 3, "float", sequences), alpha: readTrack(bytes, at + 0x14, 1, "fixed16", sequences) }));
  const transparencies = records(0x58, 0x14).map((at) => readTrack(bytes, at, 1, "fixed16", sequences));
  const uvTransforms = records(0x60, 0x3c).map((at) => ({
    translation: readTrack(bytes, at, 3, "float", sequences), rotation: readTrack(bytes, at + 0x14, 4, "float", sequences), scale: readTrack(bytes, at + 0x28, 3, "float", sequences),
  }));
  return { colors, transparencies, uvTransforms, emitters: parseEmitters(bytes, view, sequences) };
}

function textureNames(bytes: Uint8Array, view: DataView): (string | undefined)[] {
  const count = view.getUint32(0x50, true), offset = view.getUint32(0x54, true);
  if (count > 0x10000 || offset + count * 16 > bytes.byteLength) return [];
  return Array.from({ length: count }, (_, i) => {
    const at = offset + i * 16;
    if (view.getUint32(at, true) !== 0) return undefined;
    const length = view.getUint32(at + 8, true), start = view.getUint32(at + 12, true);
    let end = start;
    while (end < start + length && end < bytes.byteLength && bytes[end] !== 0) end++;
    return end > start ? new TextDecoder().decode(bytes.subarray(start, end)) : undefined;
  });
}

/** An over-life channel (M2FakeTrack: times i16 / 32767 of the life, then values). */
function lifeTrack(bytes: Uint8Array, view: DataView, at: number, components: number, kind: "float" | "fixed16" | "u16"): LifeTrack {
  const timeCount = view.getUint32(at, true), timeAt = view.getUint32(at + 4, true);
  const valueCount = view.getUint32(at + 8, true), valueAt = view.getUint32(at + 12, true);
  const size = kind === "float" ? 4 : 2;
  if (timeCount > 0x10000 || valueCount > 0x10000 || timeAt + timeCount * 2 > bytes.byteLength || valueAt + valueCount * components * size > bytes.byteLength) return { times: [], values: [] };
  const times = Array.from({ length: timeCount }, (_, i) => view.getInt16(timeAt + i * 2, true) / 32767);
  const values = Array.from({ length: valueCount }, (_, i) => Array.from({ length: components }, (_, c) => {
    const offset = valueAt + (i * components + c) * size;
    return kind === "float" ? view.getFloat32(offset, true) : kind === "fixed16" ? view.getInt16(offset, true) / 32767 : view.getUint16(offset, true);
  }));
  return { times, values };
}

/**
 * The emitter records (benilla-formats particles.rs `parse_m2_particle_emitters`): flags 0x04,
 * position 0x08, bone u16 0x14, texture index u16 0x16, blend byte 0x28, shape byte 0x29, atlas
 * rows 0x30 and columns 0x32 (u16, powers of two), emission tracks speed 0x34, speed variation
 * 0x48, latitude 0x5c, longitude 0x70, gravity 0x84, lifespan 0x98, lifespan variance f32 0xac,
 * rate 0xb0, rate variance 0xc4, area length 0xc8 and width 0xdc, z source 0xf0; over-life colour
 * 0x104, alpha 0x114, scale 0x124, head cell 0x13c, tail cell 0x14c; size variance 0x134/0x138,
 * tail time 0x15c, drag 0x174, base spin 0x178 (and variance), spin 0x180 (and variance), enabled
 * (byte track) 0x1c8.
 */
function parseEmitters(bytes: Uint8Array, view: DataView, sequences: readonly Sequence[]): EmitterDef[] {
  const count = view.getUint32(0x128, true), base = view.getUint32(0x12c, true);
  if (count === 0 || count > 256 || base + count * 0x1dc > bytes.byteLength) return [];
  const textures = textureNames(bytes, view);
  const power = (n: number) => (n > 0 && (n & (n - 1)) === 0 ? n : 1);
  return Array.from({ length: count }, (_, i) => {
    const e = base + i * 0x1dc;
    const f32 = (at: number) => view.getFloat32(e + at, true);
    const track = (at: number) => readTrack(bytes, e + at, 1, "float", sequences);
    return {
      flags: view.getUint32(e + 4, true),
      position: [f32(8), f32(12), f32(16)],
      bone: view.getUint16(e + 0x14, true),
      texture: textures[view.getUint16(e + 0x16, true)],
      blend: bytes[e + 0x28]!,
      shape: bytes[e + 0x29]!,
      rows: power(view.getUint16(e + 0x30, true)),
      columns: power(view.getUint16(e + 0x32, true)),
      speed: track(0x34), speedVariation: track(0x48), latitude: track(0x5c), longitude: track(0x70), gravity: track(0x84),
      lifespan: track(0x98), rate: track(0xb0), areaLength: track(0xc8), areaWidth: track(0xdc), zSource: track(0xf0),
      enabled: readTrack(bytes, e + 0x1c8, 1, "u8", sequences),
      lifespanVary: f32(0xac), rateVary: f32(0xc4), scaleVary: [f32(0x134), f32(0x138)], tailTime: f32(0x15c), drag: f32(0x174),
      baseSpin: f32(0x178), baseSpinVary: f32(0x17c), spin: f32(0x180), spinVary: f32(0x184),
      color: lifeTrack(bytes, view, e + 0x104, 3, "float"),
      alpha: lifeTrack(bytes, view, e + 0x114, 1, "fixed16"),
      scale: lifeTrack(bytes, view, e + 0x124, 2, "float"),
      headCell: lifeTrack(bytes, view, e + 0x13c, 1, "u16"),
      tailCell: lifeTrack(bytes, view, e + 0x14c, 1, "u16"),
    };
  });
}

/**
 * A life channel at normalized age u (benilla after 0x9793b0): two keys span the whole life
 * whatever their times, three split at the middle key, more search the times; one value is
 * constant; none gives the fallback.
 */
export function sampleLife(track: LifeTrack, u: number, fallback: number[]): number[] {
  const { values, times } = track;
  if (values.length === 0) return fallback;
  if (values.length === 1) return values[0]!;
  let lo = 0, hi = 1, t = u;
  if (times.length === 3) {
    const mid = times[1]!;
    if (u < mid) t = mid > 0 ? u / mid : 0;
    else { lo = 1; hi = 2; t = mid < 1 ? (u - mid) / (1 - mid) : 0; }
  } else if (times.length > 3) {
    let k = 0;
    while (k < times.length - 2 && times[k + 1]! <= u) k++;
    lo = k; hi = k + 1;
    const span = times[hi]! - times[lo]!;
    t = span > 0 ? (u - times[lo]!) / span : 0;
  }
  const a = values[Math.min(lo, values.length - 1)]!, b = values[Math.min(hi, values.length - 1)]!;
  return a.map((v, c) => v + (b[c]! - v) * t);
}

/** One component of `sampleLife` (the same value), without making arrays. */
export function sampleLifeComponent(track: LifeTrack, u: number, component: number, fallback: number): number {
  const { values, times } = track;
  if (values.length === 0) return fallback;
  if (values.length === 1) return values[0]![component] ?? fallback;
  let lo = 0, hi = 1, t = u;
  if (times.length === 3) {
    const mid = times[1]!;
    if (u < mid) t = mid > 0 ? u / mid : 0;
    else { lo = 1; hi = 2; t = mid < 1 ? (u - mid) / (1 - mid) : 0; }
  } else if (times.length > 3) {
    let k = 0;
    while (k < times.length - 2 && times[k + 1]! <= u) k++;
    lo = k; hi = k + 1;
    const span = times[hi]! - times[lo]!;
    t = span > 0 ? (u - times[lo]!) / span : 0;
  }
  const a = values[Math.min(lo, values.length - 1)]![component]!, b = values[Math.min(hi, values.length - 1)]![component]!;
  return a + (b - a) * t;
}

/** A scalar track's value at a time of an animation (the default where it has no keys there). */
export function scalarAt(track: Track, sequence: number, time: number, globals: number[], fallback: number): number {
  const out = [fallback];
  return sampleTrack(track, sequence, time, globals, 1, out) ? out[0]! : fallback;
}

/** A batch's tint: the colour's RGB and alpha times the transparency, at a time of an animation. */
export function batchTint(effects: M2Effects, color: number, transparency: number, sequence: number, time: number, globals: number[]): [number, number, number, number] {
  const tint: [number, number, number, number] = [1, 1, 1, 1];
  const anim = color >= 0 ? effects.colors[color] : undefined;
  if (anim) {
    const rgb = [1, 1, 1];
    if (sampleTrack(anim.color, sequence, time, globals, 3, rgb)) { tint[0] = rgb[0]!; tint[1] = rgb[1]!; tint[2] = rgb[2]!; }
    tint[3] = scalarAt(anim.alpha, sequence, time, globals, 1);
  }
  const weight = transparency >= 0 ? effects.transparencies[transparency] : undefined;
  if (weight) tint[3] *= scalarAt(weight, sequence, time, globals, 1);
  return tint;
}

/**
 * A texture transform as a 3 × 3 matrix on (u, v, 1), column-major: translation, then rotation and
 * scale about the texture's middle.
 */
export function uvMatrix(effects: M2Effects, index: number, sequence: number, time: number, globals: number[]): Float32Array {
  const anim = index >= 0 ? effects.uvTransforms[index] : undefined;
  if (!anim) return IDENTITY3;
  const t = [0, 0, 0], r = [0, 0, 0, 1], s = [1, 1, 1];
  sampleTrack(anim.translation, sequence, time, globals, 3, t);
  sampleTrack(anim.rotation, sequence, time, globals, 4, r);
  sampleTrack(anim.scale, sequence, time, globals, 3, s);
  // Rotation about z from the quaternion.
  const [x, y, z, w] = r as [number, number, number, number];
  const c = 1 - 2 * (y * y + z * z), si = 2 * (x * y + z * w);
  const a = c * s[0]!, b = si * s[0]!, cc = -si * s[1]!, d = c * s[1]!;
  // M = T(t) · T(0.5) · R·S · T(−0.5)
  const ox = 0.5 - (a * 0.5 + cc * 0.5) + t[0]!, oy = 0.5 - (b * 0.5 + d * 0.5) + t[1]!;
  return Float32Array.of(a, b, 0, cc, d, 0, ox, oy, 1);
}

export const IDENTITY3 = Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
