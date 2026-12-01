// The map files of 3.3.5a (build 12340): WDT (which of the 64 × 64 tiles exist, and the map's flags)
// and the monolithic root ADT (one tile: 16 × 16 terrain chunks, their textures and alpha maps, and
// the placed models and buildings). Pure: bytes in, typed arrays out, so it runs in a worker too.
//
// Layout and rules from Onixaz/benilla-wotlk (`benilla-adt`, `benilla-wdt`, `benilla-formats`
// terrain.rs; addresses from 12340 in their comments). Confirmed in Wow.exe: the MCNK header offsets
// (SMChunk), RLE alpha for a layer with 0x200 (CMapRenderChunk::DecodeAlphaRLE 0x7B7420, used by
// 0x7B74A0), the 4-bit alpha path, the chunk's 0x8000 passed to the alpha unpacking, and the MDDF and
// MODF positions (CMap::CreateDoodadDef 0x7BECD0, CreateMapObjDef 0x7BF460: centre − p.z,
// centre − p.x, p.y):
//
// - Chunks are IFF: a reversed four-letter magic, a u32 size, the payload.
// - MCNK: a 128-byte header (flags 0x00, index x 0x04, y 0x08, layer count 0x0C, offsets of MCVT
//   0x14, MCNR 0x18, MCLY 0x1C, MCAL 0x24 with its size 0x28, MCSH 0x2C, area 0x34, holes 0x3C,
//   MCLQ 0x60/0x64, position 0x68 as world [x north, y west, z up], MCCV 0x74). A sub-chunk offset
//   counts from the MCNK magic or its data; the magic is checked at both.
// - MCVT: 145 heights, rows of 9 outer then 8 inner vertices; inner ones sit half a cell in. Rows
//   step south (−x), columns east (−y), a cell is 33.333 / 8 yards.
// - Four fan triangles per cell around its inner vertex; a set low-res hole bit drops a 2 × 2 block.
// - MCAL: layers 1..3 into one 64 × 64 RGBA map (R, G, B); 8-bit where the WDT sets MPHD 0x4, else
//   4-bit (× 17), RLE where the layer sets 0x200; the last row and column repeat their neighbours
//   unless the chunk sets 0x8000.
// - MDDF and MODF positions are corner-origin: world x = 32 · tile − p.z, y = 32 · tile − p.x, z = p.y.

export const TILE_SIZE = 1600 / 3;
export const CHUNK_SIZE = TILE_SIZE / 16;
export const UNIT_SIZE = CHUNK_SIZE / 8;
export const MAP_CENTER = 32 * TILE_SIZE;

/** The tile (column, row) that holds a world position: column from y, row from x. */
export function tileOf(x: number, y: number): { tileX: number; tileY: number } {
  return { tileX: Math.floor(32 - y / TILE_SIZE), tileY: Math.floor(32 - x / TILE_SIZE) };
}

export function adtPath(directory: string, tileX: number, tileY: number): string {
  return `World\\Maps\\${directory}\\${directory}_${tileX}_${tileY}.adt`;
}

export function wdtPath(directory: string): string {
  return `World\\Maps\\${directory}\\${directory}.wdt`;
}

interface Chunk { magic: string; offset: number; size: number }

function* chunks(bytes: Uint8Array, start = 0, end = bytes.byteLength): Generator<Chunk> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = start; at + 8 <= end;) {
    const magic = String.fromCharCode(bytes[at + 3]!, bytes[at + 2]!, bytes[at + 1]!, bytes[at]!);
    const size = view.getUint32(at + 4, true);
    yield { magic, offset: at + 8, size: Math.min(size, end - at - 8) };
    at += 8 + size;
  }
}

function strings(bytes: Uint8Array, offset: number, size: number): string[] {
  return new TextDecoder().decode(bytes.subarray(offset, offset + size)).split("\0").filter(Boolean);
}

function cString(bytes: Uint8Array, at: number): string {
  let end = at;
  while (end < bytes.byteLength && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(at, end));
}

// ------------------------------------------------------------------ WDT

export interface Wdt {
  /** MPHD flags: 0x1 the map is one building, 0x2 terrain vertex colours, 0x4 8-bit alpha maps. */
  flags: number;
  /** Which tiles have an ADT, index tileY · 64 + tileX. */
  tiles: Uint8Array;
}

export function parseWdt(bytes: Uint8Array): Wdt {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let flags = 0;
  const tiles = new Uint8Array(64 * 64);
  for (const chunk of chunks(bytes)) {
    if (chunk.magic === "MPHD") flags = view.getUint32(chunk.offset, true);
    if (chunk.magic === "MAIN") {
      for (let i = 0; i < 64 * 64 && i * 8 + 4 <= chunk.size; i++) tiles[i] = view.getUint32(chunk.offset + i * 8, true) & 1;
    }
  }
  return { flags, tiles };
}

// ------------------------------------------------------------------ ADT

export interface TerrainChunk {
  indexX: number;
  indexY: number;
  areaId: number;
  flags: number;
  /** 145 vertices: x, y, z in world yards. */
  positions: Float32Array;
  /** 145 unit normals. */
  normals: Float32Array;
  /** 145 texture coordinates, 0..1 across the chunk. */
  uvs: Float32Array;
  /** 145 RGBA vertex colours (MCCV) where the map has them, else undefined. */
  colors: Uint8Array | undefined;
  /** Triangle list over the 145 vertices, holes left out. */
  indices: Uint16Array;
  holes: number;
  /** Texture file names, layer 0 (the opaque base) first; up to 4. */
  textures: string[];
  /** 64 × 64 RGBA: R, G, B the opacity of layers 1, 2, 3; undefined with one layer. */
  alpha: Uint8Array | undefined;
}

export interface Placement {
  model: string;
  uniqueId: number;
  /** World position [x north, y west, z up]. */
  position: [number, number, number];
  /** Rotation in degrees, as stored (MDDF/MODF order). */
  rotation: [number, number, number];
  scale: number;
  flags: number;
  doodadSet: number;
  /** MODF only: the world bounding box the placement covers, [min x, y, z, max x, y, z]. */
  bounds?: [number, number, number, number, number, number];
}

export interface Adt {
  chunks: TerrainChunk[];
  doodads: Placement[];
  wmos: Placement[];
  /** Water, ocean, magma and slime surfaces (MH2O). */
  liquids: LiquidSurface[];
}

/** One MH2O liquid instance as a mesh in world space. */
export interface LiquidSurface {
  /** LiquidType.dbc row (1 water, 2 ocean, 3 magma, 4 slime, 5 slow water, …). */
  type: number;
  /** Vertices x, y, z (world yards). */
  positions: Float32Array;
  /** Two triangles per cell that holds liquid. */
  indices: Uint16Array;
}

const FAN_HOLE = (holes: number, row: number, col: number) => (holes & (1 << ((row >> 1) * 4 + (col >> 1)))) !== 0;

/** An x/y on the global vertex lattice, so the edge vertices of neighbouring chunks coincide. */
function snap(coordinate: number): number {
  return MAP_CENTER - Math.round((MAP_CENTER - coordinate) / UNIT_SIZE) * UNIT_SIZE;
}

export function parseAdt(bytes: Uint8Array, wdtFlags: number): Adt {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let textures: string[] = [];
  let mmdx: Uint8Array = new Uint8Array();
  let mmid: number[] = [];
  let mwmo: Uint8Array = new Uint8Array();
  let mwid: number[] = [];
  const doodadRecords: [number, number][] = [];
  const wmoRecords: [number, number][] = [];
  const mcnks: Chunk[] = [];
  let mh2o: Chunk | undefined;
  const u32s = (chunk: Chunk) => Array.from({ length: Math.floor(chunk.size / 4) }, (_, i) => view.getUint32(chunk.offset + i * 4, true));
  for (const chunk of chunks(bytes)) {
    switch (chunk.magic) {
      case "MTEX": textures = strings(bytes, chunk.offset, chunk.size); break;
      case "MMDX": mmdx = bytes.subarray(chunk.offset, chunk.offset + chunk.size); break;
      case "MMID": mmid = u32s(chunk); break;
      case "MWMO": mwmo = bytes.subarray(chunk.offset, chunk.offset + chunk.size); break;
      case "MWID": mwid = u32s(chunk); break;
      case "MDDF": for (let at = 0; at + 36 <= chunk.size; at += 36) doodadRecords.push([chunk.offset + at, 36]); break;
      case "MODF": for (let at = 0; at + 64 <= chunk.size; at += 64) wmoRecords.push([chunk.offset + at, 64]); break;
      case "MCNK": mcnks.push(chunk); break;
      case "MH2O": mh2o = chunk; break;
    }
  }
  const f32 = (at: number) => view.getFloat32(at, true);
  const placement = ([at]: [number, number], names: Uint8Array, offsets: number[], wmo: boolean): Placement | undefined => {
    const nameOffset = offsets[view.getUint32(at, true)];
    if (nameOffset === undefined) return undefined;
    return {
      model: cString(names, nameOffset),
      uniqueId: view.getUint32(at + 4, true),
      position: [MAP_CENTER - f32(at + 16), MAP_CENTER - f32(at + 8), f32(at + 12)],
      rotation: [f32(at + 20), f32(at + 24), f32(at + 28)],
      scale: wmo ? 1 : view.getUint16(at + 32, true) / 1024,
      flags: view.getUint16(at + (wmo ? 56 : 34), true),
      doodadSet: wmo ? view.getUint16(at + 58, true) : 0,
      ...(wmo ? { bounds: worldBox(f32(at + 32), f32(at + 36), f32(at + 40), f32(at + 44), f32(at + 48), f32(at + 52)) } : {}),
    };
  };
  const terrain = mcnks.map((chunk) => parseMcnk(bytes, view, chunk, textures, wdtFlags)).filter((each): each is TerrainChunk => each !== undefined);
  return {
    chunks: terrain,
    liquids: mh2o ? parseMh2o(view, mh2o, mcnks.map((chunk) => [view.getFloat32(chunk.offset + 0x68, true), view.getFloat32(chunk.offset + 0x6c, true)] as [number, number])) : [],
    doodads: doodadRecords.map((record) => placement(record, mmdx, mmid, false)).filter((each): each is Placement => each !== undefined),
    wmos: wmoRecords.map((record) => placement(record, mwmo, mwid, true)).filter((each): each is Placement => each !== undefined),
  };
}

/**
 * MH2O (3.3.5a): 256 headers, one per MCNK in file order, of (instances offset, layer count,
 * attributes offset), offsets from the chunk's data. An instance (24 bytes): liquid type u16, vertex
 * format u16, min and max height f32, x and y offset u8 (cells east and south from the chunk's
 * corner), width and height u8 (cells), the exists bitmap's offset (width × height bits, row by row;
 * none: every cell), the vertex data's offset (none: flat at the min height). Vertex format 0 (and 1,
 * 3) begins with a height per vertex, (width + 1) × (height + 1) floats; format 2 (ocean) has none.
 * The cells lie on the MCNK's grid: world x = corner x − row · unit, y = corner y − column · unit.
 */
function parseMh2o(view: DataView, chunk: Chunk, corners: [number, number][]): LiquidSurface[] {
  const base = chunk.offset;
  const surfaces: LiquidSurface[] = [];
  for (let c = 0; c < 256 && c < corners.length; c++) {
    const header = base + c * 12;
    if (header + 12 > base + chunk.size) break;
    const instancesAt = view.getUint32(header, true);
    const layers = view.getUint32(header + 4, true);
    if (!layers || !instancesAt) continue;
    const [cx, cy] = corners[c]!;
    for (let layer = 0; layer < layers; layer++) {
      const at = base + instancesAt + layer * 24;
      if (at + 24 > base + chunk.size) break;
      const type = view.getUint16(at, true);
      const format = view.getUint16(at + 2, true);
      const minHeight = view.getFloat32(at + 4, true);
      const [xOffset, yOffset, width, height] = [view.getUint8(at + 12), view.getUint8(at + 13), view.getUint8(at + 14), view.getUint8(at + 15)];
      const existsAt = view.getUint32(at + 16, true);
      const vertexAt = view.getUint32(at + 20, true);
      if (width === 0 || height === 0 || xOffset + width > 8 || yOffset + height > 8) continue;
      const columns = width + 1, rows = height + 1;
      const positions = new Float32Array(columns * rows * 3);
      const hasHeights = vertexAt !== 0 && format !== 2;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < columns; col++) {
          const i = row * columns + col;
          positions[i * 3] = cx - (yOffset + row) * UNIT_SIZE;
          positions[i * 3 + 1] = cy - (xOffset + col) * UNIT_SIZE;
          positions[i * 3 + 2] = hasHeights ? view.getFloat32(base + vertexAt + i * 4, true) : minHeight;
        }
      }
      const indices: number[] = [];
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const bit = row * width + col;
          if (existsAt && !(view.getUint8(base + existsAt + (bit >> 3)) & (1 << (bit & 7)))) continue;
          const a = row * columns + col, b = a + 1, d = a + columns, e = d + 1;
          indices.push(a, d, b, b, d, e);
        }
      }
      if (indices.length > 0) surfaces.push({ type, positions, indices: Uint16Array.from(indices) });
    }
  }
  return surfaces;
}

/** An ADT-space box (corner-origin, y up) as a world box. */
function worldBox(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number, number, number, number] {
  const xs = [MAP_CENTER - az, MAP_CENTER - bz], ys = [MAP_CENTER - ax, MAP_CENTER - bx];
  return [Math.min(...xs), Math.min(...ys), Math.min(ay, by), Math.max(...xs), Math.max(...ys), Math.max(ay, by)];
}

function parseMcnk(bytes: Uint8Array, view: DataView, chunk: Chunk, textures: string[], wdtFlags: number): TerrainChunk | undefined {
  const base = chunk.offset;
  const end = chunk.offset + chunk.size;
  if (chunk.size < 128) return undefined;
  const u32 = (at: number) => view.getUint32(base + at, true);
  const magicAt = (at: number) => String.fromCharCode(bytes[at + 3]!, bytes[at + 2]!, bytes[at + 1]!, bytes[at]!);
  /** A sub-chunk by its header offset (from the MCNK magic or its data): its data start and size. */
  const locate = (offset: number, magic: string): [number, number] | undefined => {
    if (offset === 0) return undefined;
    for (const header of [base - 8 + offset, base + offset]) {
      if (header >= base - 8 && header + 8 <= end && magicAt(header) === magic) return [header + 8, view.getUint32(header + 4, true)];
    }
    return undefined;
  };
  const flags = u32(0x00);
  const holes = view.getUint16(base + 0x3c, true);
  const [wx, wy, wz] = [view.getFloat32(base + 0x68, true), view.getFloat32(base + 0x6c, true), view.getFloat32(base + 0x70, true)];
  const mcvt = locate(u32(0x14), "MCVT");
  if (!mcvt || mcvt[1] < 145 * 4) return undefined;
  const mcnr = locate(u32(0x18), "MCNR");
  const mccv = (wdtFlags & 0x2) !== 0 ? locate(u32(0x74), "MCCV") : undefined;

  const positions = new Float32Array(145 * 3);
  const normals = new Float32Array(145 * 3);
  const uvs = new Float32Array(145 * 2);
  const colors = (wdtFlags & 0x2) !== 0 ? new Uint8Array(145 * 4).fill(127) : undefined;
  for (let i = 0; i < 145; i++) {
    const row = Math.floor(i / 17);
    const inRow = i % 17;
    const inner = inRow >= 9;
    const col = inner ? inRow - 9 : inRow;
    const along = inner ? 0.5 : 0;
    const x = wx - (row + along) * UNIT_SIZE;
    const y = wy - (col + along) * UNIT_SIZE;
    positions[i * 3] = inner ? x : snap(x);
    positions[i * 3 + 1] = inner ? y : snap(y);
    positions[i * 3 + 2] = wz + view.getFloat32(mcvt[0] + i * 4, true);
    uvs[i * 2] = (col + along) / 8;
    uvs[i * 2 + 1] = (row + along) / 8;
    if (mcnr && mcnr[1] >= 145 * 3) {
      // Disk order is x, z, y as signed bytes over 127 (benilla-adt VertexNormal).
      const n = mcnr[0] + i * 3;
      const nx = (view.getInt8(n) / 127), nz = view.getInt8(n + 1) / 127, ny = view.getInt8(n + 2) / 127;
      normals[i * 3] = nx; normals[i * 3 + 1] = nz; normals[i * 3 + 2] = ny;
    } else normals[i * 3 + 2] = 1;
    if (colors && mccv && mccv[1] >= 145 * 4) {
      // D3DCOLOR in memory: B, G, R, A.
      const c = mccv[0] + i * 4;
      colors[i * 4] = bytes[c + 2]!; colors[i * 4 + 1] = bytes[c + 1]!; colors[i * 4 + 2] = bytes[c]!; colors[i * 4 + 3] = bytes[c + 3]!;
    }
  }
  const indices: number[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      if (FAN_HOLE(holes, row, col)) continue;
      const tl = row * 17 + col, tr = tl + 1, bl = tl + 17, br = bl + 1, centre = row * 17 + 9 + col;
      indices.push(centre, tl, bl, centre, bl, br, centre, br, tr, centre, tr, tl);
    }
  }

  // Layers and the combined alpha map.
  const layerNames: string[] = [];
  const layerInfo: { flags: number; alphaOffset: number }[] = [];
  const mcly = locate(u32(0x1c), "MCLY");
  if (mcly) {
    for (let at = mcly[0]; at + 16 <= mcly[0] + mcly[1] && layerNames.length < 4; at += 16) {
      const name = textures[view.getUint32(at, true)];
      if (name === undefined) continue;
      layerNames.push(name);
      layerInfo.push({ flags: view.getUint32(at + 4, true), alphaOffset: view.getUint32(at + 8, true) });
    }
  }
  let alpha: Uint8Array | undefined;
  const mcal = locate(u32(0x24), "MCAL");
  if (layerNames.length > 1 && mcal) {
    const data = bytes.subarray(mcal[0], Math.min(end, mcal[0] + u32(0x28)));
    alpha = decodeAlpha(data, layerInfo.slice(1), (wdtFlags & 0x4) !== 0, (flags & 0x8000) === 0);
  }
  return {
    indexX: u32(0x04), indexY: u32(0x08), areaId: u32(0x34), flags,
    positions, normals, uvs, colors, indices: Uint16Array.from(indices), holes, textures: layerNames, alpha,
  };
}

/** Layers 1..3 (in MCLY order) into one 64 × 64 RGBA map; A is 255. */
export function decodeAlpha(data: Uint8Array, layers: { flags: number; alphaOffset: number }[], bigAlpha: boolean, fix: boolean): Uint8Array {
  const map = new Uint8Array(64 * 64 * 4);
  for (let i = 3; i < map.length; i += 4) map[i] = 255;
  layers.slice(0, 3).forEach((layer, channel) => {
    const values = new Uint8Array(64 * 64);
    let at = layer.alphaOffset;
    if (layer.flags & 0x200) {
      // RLE: bit 7 fill with the next byte, else copy; the low 7 bits count.
      for (let out = 0; out < values.length && at < data.length;) {
        const token = data[at++]!;
        const count = token & 0x7f;
        if (token & 0x80) {
          const value = data[at++] ?? 0;
          for (let k = 0; k < count && out < values.length; k++) values[out++] = value;
        } else {
          for (let k = 0; k < count && out < values.length && at < data.length; k++) values[out++] = data[at++]!;
        }
      }
    } else if (bigAlpha) {
      values.set(data.subarray(at, at + 4096));
    } else {
      for (let i = 0; i < 2048 && at + i < data.length; i++) {
        const packed = data[at + i]!;
        values[i * 2] = (packed & 0x0f) * 17;
        values[i * 2 + 1] = (packed >> 4) * 17;
      }
    }
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        let value = values[y * 64 + x]!;
        // A 63 × 63 source: the last column and row repeat their neighbours.
        if (fix && x === 63) value = values[y * 64 + 62]!;
        if (fix && y === 63) value = values[62 * 64 + (x === 63 ? 62 : x)]!;
        map[(y * 64 + x) * 4 + channel] = value;
      }
    }
  });
  return map;
}

/** The terrain height under a world column, on the covering fan triangle; undefined off the chunks or in a hole. */
export function heightAt(adt: Adt, x: number, y: number): number | undefined {
  for (const chunk of adt.chunks) {
    const south = (chunk.positions[0]! - x) / CHUNK_SIZE;
    const east = (chunk.positions[1]! - y) / CHUNK_SIZE;
    if (south < 0 || south > 1 || east < 0 || east > 1) continue;
    const row = Math.min(7, Math.floor(south * 8));
    const col = Math.min(7, Math.floor(east * 8));
    if (FAN_HOLE(chunk.holes, row, col)) return undefined;
    const p = (i: number): [number, number, number] => [chunk.positions[i * 3]!, chunk.positions[i * 3 + 1]!, chunk.positions[i * 3 + 2]!];
    const tl = row * 17 + col, centre = row * 17 + 9 + col;
    const fans = [[centre, tl, tl + 17], [centre, tl + 17, tl + 18], [centre, tl + 18, tl + 1], [centre, tl + 1, tl]];
    for (const [a, b, c] of fans) {
      const z = triangleZ(p(a!), p(b!), p(c!), x, y);
      if (z !== undefined) return z;
    }
  }
  return undefined;
}

function triangleZ(a: number[], b: number[], c: number[], x: number, y: number): number | undefined {
  const det = (b[1]! - c[1]!) * (a[0]! - c[0]!) + (c[0]! - b[0]!) * (a[1]! - c[1]!);
  if (Math.abs(det) < 1e-9) return undefined;
  const l1 = ((b[1]! - c[1]!) * (x - c[0]!) + (c[0]! - b[0]!) * (y - c[1]!)) / det;
  const l2 = ((c[1]! - a[1]!) * (x - c[0]!) + (a[0]! - c[0]!) * (y - c[1]!)) / det;
  const l3 = 1 - l1 - l2;
  if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) return undefined;
  return l1 * a[2]! + l2 * b[2]! + l3 * c[2]!;
}
