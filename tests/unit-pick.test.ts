// The unit pick's ray against a triangle (src/world3d/UnitRenderer.ts, as Wow.exe 0x81d510 tests them).
import assert from "node:assert/strict";
import test from "node:test";
import { rayTriangle } from "../src/world3d/UnitRenderer.ts";

test("a ray meets a triangle in front of it, from either side, and misses beside or behind it", () => {
  const [a, b, c] = [[0, -1, -1], [0, 1, -1], [0, 0, 1]];
  assert.equal(rayTriangle([-5, 0, 0], [1, 0, 0], a, b, c), 5);
  assert.equal(rayTriangle([5, 0, 0], [-1, 0, 0], a, b, c), 5);
  assert.equal(rayTriangle([-5, 3, 0], [1, 0, 0], a, b, c), undefined);
  assert.equal(rayTriangle([5, 0, 0], [1, 0, 0], a, b, c), undefined);
});
