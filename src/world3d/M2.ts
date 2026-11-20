// M2 models (MD20 version 264, 3.3.5a), static: the bind pose with its textures and materials,
// enough for trees, bushes and props. Bones and animation come with the characters.
//
// Layout from Onixaz/benilla-wotlk `benilla-m2` (timeline.rs h264 offsets, lib.rs, skin.rs):
// header arrays (count u32, offset u32) at vertices 0x3c (48 bytes: position, 4 bone weights, 4 bone
// indices, normal at 20, uv at 32, uv2 at 40), textures 0x50 (16 bytes: type, flags, name array),
// materials 0x70 (4 bytes: render flags u16, blend mode u16), texture lookup 0x80. Skin profile 0 is
// `<model>00.skin`: "SKIN", then arrays of the vertex lookup 0x04, triangles 0x0c, submeshes 0x1c
// (0x30 bytes: triangle start 8, count 10) and batches 0x24 (0x18 bytes: submesh 4, material 0x0a,
// texture combo 0x10, colour i16 0x08, transparency combo 0x14, texture transform combo 0x16, resolved
// (and for the draw order: flags u8 0, priority plane i8 1, material layer 0x0c; the submesh's
// sort bone 0x12, sort centre 0x20 and radius 0x2c, as Wow.exe 0x821a20 reads them),
// through the header's transparency lookup 0x90 and texture transform lookup 0x98). Blend modes: 0 opaque, 1 alpha key at 224/255 (benilla-formats
// art_extent.rs ALPHA_KEY_REF), 2 alpha, 3 no-alpha add, 4 add, 5 mod, 6 mod 2x.

export interface M2Batch {
  /** The submesh's id: a character model's geoset (hair styles, sleeves, …). */
  geoset: number;
  /** Range in the model's index list. */
  start: number;
  count: number;
  /** A file texture's path, or undefined (type 0 textures only; the others come from DBCs). */
  texture: string | undefined;
  textureType: number;
  blendMode: number;
  /** Render flags: 0x1 unlit, 0x2 unfogged, 0x4 two-sided, 0x10 no depth write. */
  flags: number;
  /** The animated colour (header 0x48) the batch is tinted by, or -1. */
  color: number;
  /** The animated transparency (texture weight, header 0x58) through the transparency lookup, or -1. */
  transparency: number;
  /** The texture transform (header 0x60) through its lookup, or -1 for none. */
  uvTransform: number;
  /** The skin batch's flags byte (0x00): 0x1 sorts by the near side of its sphere, 0x2 by the far side. */
  sortFlags: number;
  /** The skin batch's priority plane (i8 at 0x01) and material layer (u16 at 0x0c). */
  priority: number;
  layer: number;
  /** Its submesh's sort sphere: centre (0x20), radius (0x2c), the bone it moves with (u16 at 0x12). */
  sortCenter: [number, number, number];
  sortRadius: number;
  sortBone: number;
}

export interface M2Model {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** Four bone weights (0..255) and four bone indices (into the model's bones) per vertex. */
  boneWeights: Uint8Array;
  boneIndices: Uint8Array;
  /** Triangle list over the vertices, resolved through the skin's vertex lookup. */
  indices: Uint16Array;
  batches: M2Batch[];
  /** Bounding box [min x, y, z, max x, y, z]. */
  bounds: [number, number, number, number, number, number];
}

export function skinPath(model: string): string {
  return model.replace(/\.(m2|mdx|mdl)$/i, "") + "00.skin";
}

/** MDDF names models as .mdx or .mdl sometimes; the file is the .m2. */
export function m2Path(model: string): string {
  return model.replace(/\.(mdx|mdl)$/i, ".m2");
}

export function parseM2(bytes: Uint8Array, skin: Uint8Array): M2Model {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (magic !== "MD20") throw new Error(`not an M2 (${magic})`);
  const array = (at: number) => [view.getUint32(at, true), view.getUint32(at + 4, true)] as const;
  const [vertexCount, vertexOffset] = array(0x3c);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const boneWeights = new Uint8Array(vertexCount * 4);
  const boneIndices = new Uint8Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) {
    const at = vertexOffset + i * 48;
    boneWeights.set(bytes.subarray(at + 12, at + 16), i * 4);
    boneIndices.set(bytes.subarray(at + 16, at + 20), i * 4);
    for (let k = 0; k < 3; k++) {
      positions[i * 3 + k] = view.getFloat32(at + k * 4, true);
      normals[i * 3 + k] = view.getFloat32(at + 20 + k * 4, true);
    }
    uvs[i * 2] = view.getFloat32(at + 32, true);
    uvs[i * 2 + 1] = view.getFloat32(at + 36, true);
  }
  const [textureCount, textureOffset] = array(0x50);
  const textures = Array.from({ length: textureCount }, (_, i) => {
    const at = textureOffset + i * 16;
    const type = view.getUint32(at, true);
    const [length, offset] = array(at + 8);
    let end = offset;
    while (end < offset + length && bytes[end] !== 0) end++;
    return { type, name: length > 1 ? new TextDecoder().decode(bytes.subarray(offset, end)) : undefined };
  });
  const [materialCount, materialOffset] = array(0x70);
  const materials = Array.from({ length: materialCount }, (_, i) => ({
    flags: view.getUint16(materialOffset + i * 4, true), blendMode: view.getUint16(materialOffset + i * 4 + 2, true),
  }));
  const [lookupCount, lookupOffset] = array(0x80);
  const textureLookup = Array.from({ length: lookupCount }, (_, i) => view.getUint16(lookupOffset + i * 2, true));
  const lookup16 = (at: number) => {
    const [count, offset] = array(at);
    return Array.from({ length: count <= 0x10000 && offset + count * 2 <= bytes.byteLength ? count : 0 }, (_, i) => view.getInt16(offset + i * 2, true));
  };
  const transparencyLookup = lookup16(0x90);
  const transformLookup = lookup16(0x98);
  const bounds = [0, 1, 2, 3, 4, 5].map((i) => view.getFloat32(0xa0 + i * 4, true)) as M2Model["bounds"];

  // Skin profile 0.
  const skinView = new DataView(skin.buffer, skin.byteOffset, skin.byteLength);
  if (String.fromCharCode(skin[0]!, skin[1]!, skin[2]!, skin[3]!) !== "SKIN") throw new Error("not a skin profile");
  const skinArray = (at: number) => [skinView.getUint32(at, true), skinView.getUint32(at + 4, true)] as const;
  const [lookupLength, lookupAt] = skinArray(0x04);
  const vertexLookup = Array.from({ length: lookupLength }, (_, i) => skinView.getUint16(lookupAt + i * 2, true));
  const [triangleLength, triangleAt] = skinArray(0x0c);
  const indices = new Uint16Array(triangleLength);
  for (let i = 0; i < triangleLength; i++) indices[i] = vertexLookup[skinView.getUint16(triangleAt + i * 2, true)] ?? 0;
  const [submeshCount, submeshAt] = skinArray(0x1c);
  const submeshes = Array.from({ length: submeshCount }, (_, i) => {
    const at = submeshAt + i * 0x30;
    return {
      id: skinView.getUint16(at, true),
      start: skinView.getUint16(at + 8, true), count: skinView.getUint16(at + 10, true),
      bone: skinView.getUint16(at + 0x12, true),
      center: [0, 4, 8].map((o) => skinView.getFloat32(at + 0x20 + o, true)) as [number, number, number],
      radius: skinView.getFloat32(at + 0x2c, true),
    };
  });
  const [batchCount, batchAt] = skinArray(0x24);
  const batches: M2Batch[] = [];
  for (let i = 0; i < batchCount; i++) {
    const at = batchAt + i * 0x18;
    const submesh = submeshes[skinView.getUint16(at + 4, true)];
    if (!submesh) continue;
    const material = materials[skinView.getUint16(at + 0x0a, true)] ?? { flags: 0, blendMode: 0 };
    const texture = textures[textureLookup[skinView.getUint16(at + 0x10, true)] ?? -1];
    batches.push({
      geoset: submesh.id, start: submesh.start, count: submesh.count, texture: texture?.type === 0 ? texture.name : undefined, textureType: texture?.type ?? 0,
      blendMode: material.blendMode, flags: material.flags,
      color: skinView.getInt16(at + 0x08, true),
      transparency: transparencyLookup[skinView.getUint16(at + 0x14, true)] ?? -1,
      uvTransform: transformLookup[skinView.getUint16(at + 0x16, true)] ?? -1,
      sortFlags: skin[at]!, priority: skinView.getInt8(at + 1), layer: skinView.getUint16(at + 0x0c, true),
      sortCenter: submesh.center, sortRadius: submesh.radius, sortBone: submesh.bone,
    });
  }
  return { positions, normals, uvs, boneWeights, boneIndices, indices, batches, bounds };
}

/** An M2's collision mesh, in model space: what the walking body and the camera meet. */
export interface M2Collision {
  positions: Float32Array;
  indices: Uint16Array;
  /** [min x, y, z, max x, y, z] of the collision vertices. */
  bounds: [number, number, number, number, number, number];
}

/**
 * The collision triangles of an M2 (v264 header): 0xD8 the triangle indices (count of indices,
 * offset; u16 each), 0xE0 the collision vertices (count, offset; 3 floats each), 0xE8 their normals.
 * Undefined for a model without any (grass, small props).
 */
export function parseM2Collision(bytes: Uint8Array): M2Collision | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 0xf0) return undefined;
  const indexCount = view.getUint32(0xd8, true), indexOffset = view.getUint32(0xdc, true);
  const vertexCount = view.getUint32(0xe0, true), vertexOffset = view.getUint32(0xe4, true);
  if (indexCount < 3 || vertexCount < 3 || indexOffset + indexCount * 2 > bytes.byteLength || vertexOffset + vertexCount * 12 > bytes.byteLength) return undefined;
  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = view.getFloat32(vertexOffset + i * 4, true);
  const indices = new Uint16Array(indexCount - (indexCount % 3));
  for (let i = 0; i < indices.length; i++) indices[i] = view.getUint16(indexOffset + i * 2, true);
  const bounds: M2Collision["bounds"] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      bounds[k] = Math.min(bounds[k]!, positions[i + k]!);
      bounds[k + 3] = Math.max(bounds[k + 3]!, positions[i + k]!);
    }
  }
  return { positions, indices, bounds };
}
