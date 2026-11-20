import assert from "node:assert/strict";
import test from "node:test";
import { fixVertexColors, type WmoGroup } from "../src/world3d/Wmo.ts";

test("WMO vertex colours as the client keeps them (FixColorVertexAlpha, Wow.exe 0x7d7380)", () => {
  // Three vertices: the first in the one transitional batch (highest vertex 0), the others not.
  const group = {
    colors: Uint8Array.of(200, 100, 50, 77, 200, 100, 50, 0, 200, 100, 50, 128),
    transitionalBatches: 1, batches: [{ start: 0, count: 3, maxIndex: 0, material: 0 }],
  } as unknown as WmoGroup;
  assert.deepEqual([...fixVertexColors(group)!], [
    100, 50, 25, 77, // halved, alpha kept
    100, 50, 25, 255, // (c * 0 / 64 + c) / 2
    255, 150, 75, 255, // (c * 128 / 64 + c) / 2 = 1.5 c, held at 255
  ]);
});
