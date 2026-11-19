// The agent's walking path (src/world3d/PathFinder.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { findPath, type PathWorld } from "../src/world3d/PathFinder.ts";

/** Flat ground with a wall along x = 5 from y = −20 to y = 10: the way round is past its end. */
const world: PathWorld = {
  groundAt: () => 0,
  blocked: (from, to) => {
    const [ax, ay] = from as [number, number], [bx, by] = to as [number, number];
    if ((ax - 5) * (bx - 5) > 0) return undefined;
    const t = ax === bx ? 0 : (5 - ax) / (bx - ax);
    const y = ay + (by - ay) * t;
    return y >= -20 && y <= 10 ? t : undefined;
  },
};

test("path finder: starts where the character stands (off the grid) and goes round a wall", () => {
  const from = { x: 0.37, y: 0.81, z: 0 };
  const path = findPath(world, from, { x: 10, y: 0 })!;
  assert.ok(path, "a way exists");
  assert.deepEqual(path[0], [0.37, 0.81, 0], "the first point is the character's own");
  assert.ok(path.some(([, y]) => y > 10), "round the wall's end");
  const last = path.at(-1)!;
  // Within a grid step of the goal's grid point, which is itself within half a step of the goal.
  assert.ok(Math.hypot(last[0] - 10, last[1]) <= 1.5 * 1.5 * Math.SQRT2 + 1e-6, "ends near the goal");
  for (let i = 1; i < path.length; i++) assert.equal(world.blocked([...path[i - 1]!], [...path[i]!]), undefined, "no leg crosses the wall");
});
