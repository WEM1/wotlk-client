// The minimap's picture (src/render/MinimapDraw.ts): zoom radii, the translate table, tile geometry.
import assert from "node:assert/strict";
import test from "node:test";
import { arrowTriangles, blipTriangles, groupArrowTriangles, groupBlipCell, minimapRadius, minimapTriangles, parseTranslate, questBlipCell } from "../src/render/MinimapDraw.ts";

test("minimap: zoom radii, md5translate, the tiles under the circle with their texture coordinates", () => {
  assert.equal(Math.round(minimapRadius(0) * 10) / 10, 233.3);
  assert.equal(Math.round(minimapRadius(5) * 10) / 10, 66.7);
  const files = parseTranslate("dir: Azeroth\r\nAzeroth\\map32_48.blp\tb53f.blp\r\nAzeroth\\map31_48.blp\tc0de.blp\r\n");
  assert.equal(files.get("azeroth\\map32_48.blp"), "Textures\\Minimap\\b53f.blp");
  // The middle of tile (32, 48): x = (32 − 48.5) · 533.33, y = (32 − 32.5) · 533.33.
  const tile = 1600 / 3;
  const view = { tile: (tx: number, ty: number) => files.get(`azeroth\\map${tx}_${ty}.blp`), x: (32 - 48.5) * tile, y: (32 - 32.5) * tile, facing: 0, zoom: 5 };
  const drawn = minimapTriangles(view, 100, 100, 70);
  assert.deepEqual(drawn.map((each) => each.file), ["Textures\\Minimap\\b53f.blp"], "a small circle in the middle of one tile");
  const us = drawn[0]!.points.map(([, , u]) => u), vs = drawn[0]!.points.map(([, , , v]) => v);
  assert.ok(Math.min(...us) > 0.37 && Math.max(...us) < 0.63, "within the tile, around its middle");
  assert.ok(Math.min(...vs) > 0.37 && Math.max(...vs) < 0.63);
  // North up: the top of the circle has the smaller v (towards the tile's north edge).
  const top = drawn[0]!.points.reduce((a, b) => (b[1] > a[1] ? b : a));
  assert.ok(top[3] < 0.5);
  // Facing west (a quarter turn counter-clockwise): the arrow's top corners are on the left.
  const arrow = arrowTriangles(0, 0, Math.PI / 2);
  assert.ok(arrow[0]![0] < 0 && arrow[2]![0] < 0);
});

test("minimap blips: quest status cells, placed north up, none past 0.8 of the radius", () => {
  assert.deepEqual([8, 10, 7, 5, undefined].map(questBlipCell), [9, 10, 11, undefined, undefined]);
  const view = { tile: () => undefined, x: 0, y: 0, facing: 0, zoom: 5 };
  // 20 yards north: straight up from the centre; cell 9 is column 1, row 1 of the 8 x 2 atlas.
  const north = blipTriangles(view, { x: 20, y: 0, cell: 9 }, 100, 100, 70)!;
  const centreX = north.reduce((sum, p) => sum + p[0], 0) / north.length, centreY = north.reduce((sum, p) => sum + p[1], 0) / north.length;
  assert.ok(Math.abs(centreX - 100) < 1e-6 && centreY > 100);
  assert.deepEqual([Math.min(...north.map((p) => p[2])), Math.min(...north.map((p) => p[3]))], [1 / 8, 1 / 2]);
  assert.equal(blipTriangles(view, { x: 60, y: 0, cell: 9 }, 100, 100, 70), undefined, "beyond 0.8 of 66.7 yards");
});

test("group dots: PartyRaidBlips cells by class (0x57ff70), the 8 x 4 atlas (0x5832f0)", () => {
  assert.equal(groupBlipCell(1, false), 0, "a warrior in the party: the first cell");
  assert.equal(groupBlipCell(11, false), 10, "a druid in the party");
  assert.equal(groupBlipCell(1, true), 16, "a warrior elsewhere in the raid: the third row");
  assert.equal(groupBlipCell(0, true), undefined, "no class known yet");
  const view = { tile: () => undefined, x: 0, y: 0, facing: 0, zoom: 3 };
  const points = blipTriangles(view, { x: 10, y: 0, cell: 16 }, 100, 100, 70.4, 4)!;
  const vs = points.map((p) => p[3]);
  assert.deepEqual([Math.min(...vs), Math.max(...vs)], [0.5, 0.75], "row 2 of 4");
});

test("group arrows (0x580ec0): beyond 0.8 of the radius, on the ring at 0.8 toward the member", () => {
  const view = { tile: () => undefined, x: 0, y: 0, facing: 0, zoom: 3 };
  assert.equal(groupArrowTriangles(view, { x: 10, y: 0 }, 100, 100, 70.4), undefined, "in range: a dot instead");
  // Far north (world x up): the arrow's centre straight above the minimap's centre at 0.8 × 70.4.
  const north = groupArrowTriangles(view, { x: 500, y: 0 }, 100, 100, 70.4)!;
  const cx = (north[0]![0] + north[5]![0]) / 2, cy = (north[0]![1] + north[5]![1]) / 2;
  assert.ok(Math.abs(cx - 100) < 1e-9 && Math.abs(cy - (100 + 56.32)) < 1e-9, `${cx}, ${cy}`);
  assert.ok(Math.abs(north[5]![0] - north[0]![0] - 57.6) < 1e-9, "57.6 across");
  // Far west (world y up): to the left.
  const west = groupArrowTriangles(view, { x: 0, y: 500 }, 100, 100, 70.4)!;
  assert.ok((west[0]![0] + west[5]![0]) / 2 < 100 - 56);
});
