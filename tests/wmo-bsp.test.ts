import assert from "node:assert/strict";
import test from "node:test";
import { groupFaces, segmentHit, type CollisionGroup } from "../src/world3d/WmoRenderer.ts";

// Two floor triangles, one at x < 0 (z 0) and one at x > 0 (z 1), split by a node on the X axis at 0.
// MOBN: node 0 splits (flags 0, X), its negative child 1 holds face 0, its positive child 2 face 1.
const group: CollisionGroup = {
  positions: Float32Array.of(-10, -10, 0, -1, -10, 0, -10, 10, 0, 1, -10, 1, 10, -10, 1, 1, 10, 1),
  indices: Uint16Array.of(0, 1, 2, 3, 4, 5),
  flags: new Uint8Array(2),
  bounds: [-10, -10, 0, 10, 10, 1],
  bsp: {
    flags: Uint16Array.of(0, 4, 4), neg: Int16Array.of(1, -1, -1), pos: Int16Array.of(2, -1, -1),
    count: Uint16Array.of(0, 1, 1), start: Uint32Array.of(0, 0, 1), dist: Float32Array.of(0, 0, 0),
    faces: Uint16Array.of(0, 1),
  },
};

test("WMO collision tree (MOBN / MOBR): a segment's box reaches only the leaves on its sides", () => {
  assert.deepEqual([...groupFaces(group, [-5, -5, 5], [-5, -5, -5])!], [0]);
  assert.deepEqual([...groupFaces(group, [5, -5, 5], [5, -5, -5])!], [1]);
  // A segment across the plane reaches both.
  assert.deepEqual([...groupFaces(group, [-2, -5, 5], [2, -5, -5])!].sort(), [0, 1]);
  // The narrowed test finds what the full one finds.
  const from = [4, -8, 5], to = [4, -8, -5];
  const dir = [0, 0, -10];
  assert.equal(segmentHit(group.positions, group.indices, group.flags, from, dir, undefined, groupFaces(group, from, to)), segmentHit(group.positions, group.indices, group.flags, from, dir));
  assert.equal(groupFaces({ ...group, bsp: undefined }, from, to), undefined, "no tree: every triangle");
});
