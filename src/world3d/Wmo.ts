// WMO buildings (3.3.5a): the root file (textures, materials, group count) and its group files
// (`<name>_000.wmo` …: vertices, normals, texture coordinates, vertex colours, indices, render
// batches). Pure: bytes in, typed arrays out.
//
// Layout from Onixaz/benilla-wotlk `benilla-wmo` (MOHD group count at 4; MOMT 64 bytes: flags 0,
// shader 4, blend mode 8, texture 1 at 12 as an offset into MOTX; MOGP: a 68-byte header, flags at
// 8, then MOPY, MOVI, MOVT, MONR, MOTV, MOBA (24 bytes: start index 12, count 16, material 23),
// MOCV; a repeated sub-chunk concatenates).
//
// The placement matrix (MODF, and MDDF for M2) as Wow.exe builds it (CMap::CreateMapObjDef 0x7BF460,
// CreateDoodadDef 0x7BECD0): translate, rotate Z by r1 + 180°, Y by r0, X by r2, then for a doodad
// scale by its u16 scale / 1024, in world axes (x north, y west, z up). That order reproduces the
// bounding boxes MODF stores for all 1469 tilted 3.3.5a placements.

import type { Mat4 } from "./Matrix.ts";

export interface WmoMaterial { flags: number; shader: number; blendMode: number; texture: string | undefined }
export interface WmoRoot {
  materials: WmoMaterial[];
  groupCount: number;
  /** MOHD's model-space bounding box, [min x, y, z, max x, y, z]. */
  bounds: [number, number, number, number, number, number];
  /** MOHD flags (u16 at 0x3c): 0x8 the vertex colours are used as stored (no fixVertexColors). */
  flags: number;
}
/** MOBA: first index, index count, the batch's highest vertex (u16 at 0x14), material. */
export interface WmoBatch { start: number; count: number; maxIndex: number; material: number }
export interface WmoGroup {
  flags: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** RGBA per vertex (MOCV, BGRA on disk) or undefined. */
  colors: Uint8Array | undefined;
  indices: Uint16Array;
  batches: WmoBatch[];
  /** MOPY: per triangle its flags (0x04 DETAIL: no walking on it) and material (0xFF: collision only). */
  triangleFlags: Uint8Array;
  /** The group's bounding box in model space (MOGP 0x0C), [min x, y, z, max x, y, z]. */
  bounds: [number, number, number, number, number, number];
  /** MOGP 0x28: how many batches come first lit as outdoors ("transitional"). */
  transitionalBatches: number;
  /** The collision BSP tree (MOBN nodes, MOBR face lists), or undefined when the group has none. */
  bsp: WmoBsp | undefined;
}

/**
 * MOBN, 16 bytes a node: u16 flags (0, 1, 2 the axis X, Y, Z of the splitting plane; 4 a leaf),
 * i16 negChild, i16 posChild (-1 none), u16 nFaces, u32 faceStart (into MOBR), f32 planeDist.
 * MOBR: u16 triangle indices (into MOVI / 3), the leaves' faces.
 */
export interface WmoBsp {
  flags: Uint16Array;
  neg: Int16Array;
  pos: Int16Array;
  count: Uint16Array;
  start: Uint32Array;
  dist: Float32Array;
  faces: Uint16Array;
}

function readBsp(mobn: Uint8Array, mobr: Uint8Array): WmoBsp | undefined {
  const n = Math.floor(mobn.byteLength / 16);
  if (n === 0 || mobr.byteLength < 2) return undefined;
  const view = new DataView(mobn.buffer, mobn.byteOffset, mobn.byteLength);
  const bsp: WmoBsp = {
    flags: new Uint16Array(n), neg: new Int16Array(n), pos: new Int16Array(n), count: new Uint16Array(n),
    start: new Uint32Array(n), dist: new Float32Array(n),
    faces: new Uint16Array(mobr.slice(0, mobr.byteLength - (mobr.byteLength % 2)).buffer),
  };
  for (let i = 0; i < n; i++) {
    const at = i * 16;
    bsp.flags[i] = view.getUint16(at, true); bsp.neg[i] = view.getInt16(at + 2, true); bsp.pos[i] = view.getInt16(at + 4, true);
    bsp.count[i] = view.getUint16(at + 6, true); bsp.start[i] = view.getUint32(at + 8, true); bsp.dist[i] = view.getFloat32(at + 12, true);
  }
  return bsp;
}

/** MOGP flag 0x8: outdoors (lit by the sun); 0x2000: indoors (lit by its vertex colours). */
export const WMO_GROUP = { exterior: 0x8, interior: 0x2000 } as const;

function* chunks(bytes: Uint8Array, start: number, end: number): Generator<{ magic: string; offset: number; size: number }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = start; at + 8 <= end;) {
    const magic = String.fromCharCode(bytes[at + 3]!, bytes[at + 2]!, bytes[at + 1]!, bytes[at]!);
    const size = view.getUint32(at + 4, true);
    yield { magic, offset: at + 8, size: Math.min(size, end - at - 8) };
    at += 8 + size;
  }
}

export function groupPath(root: string, index: number): string {
  return root.replace(/\.wmo$/i, `_${String(index).padStart(3, "0")}.wmo`);
}

export function parseWmoRoot(bytes: Uint8Array): WmoRoot {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let groupCount = 0;
  let bounds: WmoRoot["bounds"] = [0, 0, 0, 0, 0, 0];
  let rootFlags = 0;
  let motx: Uint8Array = new Uint8Array();
  const raw: { flags: number; shader: number; blendMode: number; textureOffset: number }[] = [];
  for (const chunk of chunks(bytes, 0, bytes.byteLength)) {
    if (chunk.magic === "MOHD") {
      groupCount = view.getUint32(chunk.offset + 4, true);
      // nTextures, nGroups, nPortals, nLights, nDoodadNames, nDoodadDefs, nDoodadSets, ambient, id, then the box.
      bounds = [0, 1, 2, 3, 4, 5].map((i) => view.getFloat32(chunk.offset + 0x24 + i * 4, true)) as WmoRoot["bounds"];
      rootFlags = view.getUint16(chunk.offset + 0x3c, true);
    }
    if (chunk.magic === "MOTX") motx = bytes.slice(chunk.offset, chunk.offset + chunk.size);
    if (chunk.magic === "MOMT") {
      for (let at = chunk.offset; at + 64 <= chunk.offset + chunk.size; at += 64) {
        raw.push({ flags: view.getUint32(at, true), shader: view.getUint32(at + 4, true), blendMode: view.getUint32(at + 8, true), textureOffset: view.getUint32(at + 12, true) });
      }
    }
  }
  const nameAt = (offset: number): string | undefined => {
    if (offset >= motx.byteLength) return undefined;
    let end = offset;
    while (end < motx.byteLength && motx[end] !== 0) end++;
    return end > offset ? new TextDecoder().decode(motx.subarray(offset, end)) : undefined;
  };
  return { groupCount, bounds, flags: rootFlags, materials: raw.map((each) => ({ flags: each.flags, shader: each.shader, blendMode: each.blendMode, texture: nameAt(each.textureOffset) })) };
}

export function parseWmoGroup(bytes: Uint8Array): WmoGroup {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Record<string, Uint8Array[]> = {};
  let flags = 0;
  let bounds: WmoGroup["bounds"] = [0, 0, 0, 0, 0, 0];
  let transitionalBatches = 0;
  for (const chunk of chunks(bytes, 0, bytes.byteLength)) {
    if (chunk.magic !== "MOGP" || chunk.size < 68) continue;
    flags = view.getUint32(chunk.offset + 8, true);
    transitionalBatches = view.getUint16(chunk.offset + 0x28, true);
    bounds = [0, 1, 2, 3, 4, 5].map((i) => view.getFloat32(chunk.offset + 0x0c + i * 4, true)) as WmoGroup["bounds"];
    for (const sub of chunks(bytes, chunk.offset + 68, chunk.offset + chunk.size)) {
      (parts[sub.magic] ??= []).push(bytes.subarray(sub.offset, sub.offset + sub.size));
    }
  }
  const join = (name: string): Uint8Array => {
    const list = parts[name] ?? [];
    if (list.length === 1) return list[0]!;
    const out = new Uint8Array(list.reduce((sum, each) => sum + each.byteLength, 0));
    let at = 0;
    for (const each of list) { out.set(each, at); at += each.byteLength; }
    return out;
  };
  const floats = (name: string) => {
    const data = join(name);
    const copy = new Uint8Array(data.byteLength - (data.byteLength % 4));
    copy.set(data.subarray(0, copy.byteLength));
    return new Float32Array(copy.buffer);
  };
  const positions = floats("MOVT");
  const vertexCount = positions.length / 3;
  const normals = floats("MONR");
  // A second MOTV is a second texture set; the first set is the one drawn.
  const uvSets = parts["MOTV"] ?? [];
  const uvs = uvSets[0] ? new Float32Array(uvSets[0].slice(0, vertexCount * 8).buffer) : new Float32Array(vertexCount * 2);
  const movi = join("MOVI");
  const indices = new Uint16Array(movi.slice(0, movi.byteLength - (movi.byteLength % 2)).buffer);
  const mocv = parts["MOCV"]?.[0];
  let colors: Uint8Array | undefined;
  if (mocv && mocv.byteLength >= vertexCount * 4) {
    colors = new Uint8Array(vertexCount * 4);
    for (let i = 0; i < vertexCount; i++) {
      colors[i * 4] = mocv[i * 4 + 2]!; colors[i * 4 + 1] = mocv[i * 4 + 1]!; colors[i * 4 + 2] = mocv[i * 4]!; colors[i * 4 + 3] = mocv[i * 4 + 3]!;
    }
  }
  const moba = join("MOBA");
  const mobaView = new DataView(moba.buffer, moba.byteOffset, moba.byteLength);
  const batches: WmoBatch[] = [];
  for (let at = 0; at + 24 <= moba.byteLength; at += 24) {
    batches.push({ start: mobaView.getUint32(at + 12, true), count: mobaView.getUint16(at + 16, true), maxIndex: mobaView.getUint16(at + 20, true), material: moba[at + 23]! });
  }
  const mopy = join("MOPY");
  const triangleFlags = new Uint8Array(indices.length / 3);
  for (let i = 0; i < triangleFlags.length && i * 2 < mopy.byteLength; i++) triangleFlags[i] = mopy[i * 2]!;
  const bsp = readBsp(join("MOBN"), join("MOBR"));
  return { flags, positions, normals: normals.length === positions.length ? normals : new Float32Array(positions.length), uvs, colors, indices, batches, triangleFlags, bounds, transitionalBatches, bsp };
}

/** The model matrix of an MDDF/MODF placement (Wow.exe 0x7BF460 and 0x7BECD0; see the top of this file). */
export function placementMatrix(position: readonly number[], rotationDeg: readonly number[], scale: number): Mat4 {
  const rad = Math.PI / 180;
  const [x, y, z] = [rotationDeg[2]! * rad, rotationDeg[0]! * rad, (rotationDeg[1]! + 180) * rad];
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  // R = Rz · Ry · Rx, column-major.
  const r = [
    cz * cy, sz * cy, -sy,
    cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx,
    cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx,
  ];
  const m = new Float32Array(16);
  m[0] = r[0]! * scale; m[1] = r[1]! * scale; m[2] = r[2]! * scale;
  m[4] = r[3]! * scale; m[5] = r[4]! * scale; m[6] = r[5]! * scale;
  m[8] = r[6]! * scale; m[9] = r[7]! * scale; m[10] = r[8]! * scale;
  m[12] = position[0]!; m[13] = position[1]!; m[14] = position[2]!; m[15] = 1;
  return m;
}

/**
 * The vertex colours as the client keeps them (FixColorVertexAlpha, Wow.exe 0x7d7380, unless MOHD flag
 * 0x8): the vertices of the transitional batches (up to the last one's highest vertex) at half
 * strength, alpha kept; every other vertex min(255, (c * a / 64 + c) / 2), alpha 255. The shaders
 * double them again (MapObj.wfx: ColorOp0 Mod2x), so a plain interior vertex shows its colour.
 */
export function fixVertexColors(group: WmoGroup): Uint8Array | undefined {
  const colors = group.colors;
  if (!colors) return undefined;
  const fixed = colors.slice();
  const last = group.transitionalBatches > 0 ? (group.batches[group.transitionalBatches - 1]?.maxIndex ?? -1) + 1 : 0;
  for (let v = 0; v * 4 < fixed.length; v++) {
    const at = v * 4;
    if (v < last) {
      for (let c = 0; c < 3; c++) fixed[at + c] = fixed[at + c]! >> 1;
    } else {
      const a = fixed[at + 3]!;
      for (let c = 0; c < 3; c++) fixed[at + c] = Math.min(255, (((fixed[at + c]! * a) >> 6) + fixed[at + c]!) >> 1);
      fixed[at + 3] = 255;
    }
  }
  return fixed;
}
