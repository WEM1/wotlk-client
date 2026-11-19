// The minimap's picture: the map's minimap tiles around the player, clipped to the Minimap frame's
// circle, north up, and the player's arrow turned to the facing.
//
// From the client (Onixaz/benilla-wotlk crates/benilla-app/src/minimap): one 256-pixel tile per ADT
// tile, named "<map>\map<x>_<y>.blp" and stored under a hashed name that
// Textures\Minimap\md5translate.trs gives ("<name>\t<hash>.blp" lines); the view's radius outdoors
// is half of 14, 12, 10, 8, 6 or 4 chunks (33.33 yards each) by the zoom (CVar minimapZoom, 3 by
// default); the player's arrow is Interface\Minimap\MinimapArrow, 38.4 units square, turned with the
// facing while the map stays north up (rotateMinimap off). Blips: cells of the 8 × 2
// Interface\Minimap\ObjectIcons atlas (cell i at column i & 7, row i >> 3), 16 units on the minimap's
// 140.8 basis, only within 0.8 of the view's radius (benilla-wotlk minimap/blips/dots.rs); quest
// givers by their status: 9 the gold "!" (available), 10 the gold "?" (reward), 11 the blue "!"
// (repeatable). Tracked creatures, resources, group members and the corpse are not built yet; nor
// indoor zooms, the rotating minimap and the compass.

const TILE_YARDS = 1600 / 3;
const CHUNK_YARDS = TILE_YARDS / 16;
const ZOOM_CHUNKS = [14, 12, 10, 8, 6, 4];
const ARROW_SIZE = 38.4;
const CIRCLE_SEGMENTS = 48;

/** What the minimap shows now. */
export interface MinimapView {
  /** The hashed file of a tile ("Textures\Minimap\<hash>.blp"), if the map has one there. */
  tile(tileX: number, tileY: number): string | undefined;
  /** The player: world x (north), y (west), facing (0 north, counter-clockwise). */
  x: number;
  y: number;
  facing: number;
  zoom: number;
  /** Units to mark: world position and their ObjectIcons cell. */
  blips?: { x: number; y: number; cell: number }[];
}

/** The quest-status blips (ObjectIcons cells) by quest giver status: 8 available, 10 reward, 7 repeatable. */
export function questBlipCell(status: number | undefined): number | undefined {
  return status === 8 ? 9 : status === 10 ? 10 : status === 7 ? 11 : undefined;
}

/** A blip's quad: (x, y, u, v) triangles at its place on the minimap, or none outside 0.8 of the radius. */
export function blipTriangles(view: MinimapView, blip: { x: number; y: number; cell: number }, cx: number, cy: number, radius: number): [number, number, number, number][] | undefined {
  const yards = minimapRadius(view.zoom);
  const dx = blip.x - view.x, dy = blip.y - view.y;
  if (Math.hypot(dx, dy) > yards * 0.8) return undefined;
  const scale = radius / yards;
  const sx = cx - dy * scale, sy = cy + dx * scale;
  const h = (radius * 2) * (16 / 140.8) / 2;
  const [c, r] = [blip.cell & 7, blip.cell >> 3];
  const [u0, u1, v0, v1] = [c / 8, (c + 1) / 8, r / 2, (r + 1) / 2];
  return [[sx - h, sy + h, u0, v0], [sx - h, sy - h, u0, v1], [sx + h, sy + h, u1, v0], [sx + h, sy + h, u1, v0], [sx - h, sy - h, u0, v1], [sx + h, sy - h, u1, v1]];
}

/** The view's radius in yards outdoors at a zoom (0–5). */
export function minimapRadius(zoom: number): number {
  return ZOOM_CHUNKS[Math.max(0, Math.min(5, Math.floor(zoom)))]! * 0.5 * CHUNK_YARDS;
}

/** md5translate.trs as a map from "Azeroth\map32_48.blp" (lower case) to its stored file. */
export function parseTranslate(text: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const [name, hashed] = line.split("\t");
    if (name && hashed && !name.startsWith("dir:")) files.set(name.trim().toLowerCase(), `Textures\\Minimap\\${hashed.trim()}`);
  }
  return files;
}

type Point = [number, number];

/** A convex polygon clipped to an axis-aligned rectangle (Sutherland–Hodgman). */
function clip(polygon: Point[], left: number, right: number, bottom: number, top: number): Point[] {
  const edge = (points: Point[], inside: (p: Point) => boolean, cut: (a: Point, b: Point) => Point): Point[] => {
    const out: Point[] = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!, b = points[(i + 1) % points.length]!;
      if (inside(b)) { if (!inside(a)) out.push(cut(a, b)); out.push(b); } else if (inside(a)) out.push(cut(a, b));
    }
    return out;
  };
  const atX = (x: number) => (a: Point, b: Point): Point => [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])];
  const atY = (y: number) => (a: Point, b: Point): Point => [a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y];
  let p = edge(polygon, (q) => q[0] >= left, atX(left));
  p = edge(p, (q) => q[0] <= right, atX(right));
  p = edge(p, (q) => q[1] >= bottom, atY(bottom));
  return edge(p, (q) => q[1] <= top, atY(top));
}

/**
 * The triangles that draw the minimap in a circle around (cx, cy) of `radius` interface units:
 * per tile, its texture file and (x, y, u, v) points.
 */
export function minimapTriangles(view: MinimapView, cx: number, cy: number, radius: number): { file: string; points: [number, number, number, number][] }[] {
  const yards = minimapRadius(view.zoom);
  const scale = radius / yards;
  const circle: Point[] = Array.from({ length: CIRCLE_SEGMENTS }, (_, i) => {
    const a = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
    return [cx + Math.cos(a) * radius, cy + Math.sin(a) * radius];
  });
  // Screen right is east (−y), up is north (+x). A tile's fx = 32 − y / tile, fy = 32 − x / tile.
  const uvAt = (sx: number, sy: number, tx: number, ty: number): [number, number] => {
    const x = view.x + (sy - cy) / scale, y = view.y - (sx - cx) / scale;
    return [32 - y / TILE_YARDS - tx, 32 - x / TILE_YARDS - ty];
  };
  const fx0 = 32 - (view.y + yards) / TILE_YARDS, fx1 = 32 - (view.y - yards) / TILE_YARDS;
  const fy0 = 32 - (view.x + yards) / TILE_YARDS, fy1 = 32 - (view.x - yards) / TILE_YARDS;
  const out: { file: string; points: [number, number, number, number][] }[] = [];
  for (let tx = Math.floor(fx0); tx <= Math.floor(fx1); tx++) {
    for (let ty = Math.floor(fy0); ty <= Math.floor(fy1); ty++) {
      const file = view.tile(tx, ty);
      if (!file) continue;
      const left = cx - ((32 - tx) * TILE_YARDS - view.y) * scale, right = cx - ((31 - tx) * TILE_YARDS - view.y) * scale;
      const top = cy + ((32 - ty) * TILE_YARDS - view.x) * scale, bottom = cy + ((31 - ty) * TILE_YARDS - view.x) * scale;
      const polygon = clip(circle, left, right, bottom, top);
      if (polygon.length < 3) continue;
      const points: [number, number, number, number][] = [];
      for (let i = 1; i + 1 < polygon.length; i++) {
        for (const [sx, sy] of [polygon[0]!, polygon[i]!, polygon[i + 1]!]) points.push([sx, sy, ...uvAt(sx, sy, tx, ty)]);
      }
      out.push({ file, points });
    }
  }
  return out;
}

/** The player's arrow at the centre, turned to the facing (counter-clockwise from north up). */
export function arrowTriangles(cx: number, cy: number, facing: number): [number, number, number, number][] {
  const h = ARROW_SIZE / 2;
  const [c, s] = [Math.cos(facing), Math.sin(facing)];
  const corner = (dx: number, dy: number, u: number, v: number): [number, number, number, number] => [cx + dx * c - dy * s, cy + dx * s + dy * c, u, v];
  const tl = corner(-h, h, 0, 0), tr = corner(h, h, 1, 0), bl = corner(-h, -h, 0, 1), br = corner(h, -h, 1, 1);
  return [tl, bl, tr, tr, bl, br];
}
