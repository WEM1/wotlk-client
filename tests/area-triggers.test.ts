// Area triggers (src/world/AreaTriggers.ts): containment and the latch.
import assert from "node:assert/strict";
import test from "node:test";
import { AreaTriggers, contains, type AreaTrigger } from "../src/world/AreaTriggers.ts";

const sphere: AreaTrigger = { id: 71, map: 0, x: 10, y: 0, z: 0, radius: 5, length: 0, width: 0, height: 0, yaw: 0 };
// A box 10 long (x), 2 wide, 4 high, turned a quarter turn: its length runs along y.
const box: AreaTrigger = { id: 101, map: 0, x: 0, y: 0, z: 0, radius: 0, length: 10, width: 2, height: 4, yaw: Math.PI / 2 };

test("area triggers: a sphere is inclusive, an oriented box strict in its own frame", () => {
  assert.ok(contains(sphere, 15, 0, 0), "on the radius");
  assert.ok(!contains(sphere, 15.01, 0, 0));
  assert.ok(contains(box, 0, 4.9, 0), "turned: its length along y");
  assert.ok(!contains(box, 4.9, 0, 0), "its width along x");
  assert.ok(!contains(box, 0, 5, 0), "strict at the face");
  assert.ok(!contains(box, 0, 0, 2.1));
});

test("area triggers: sent once per entry, the first in file order; leaving and coming back sends again", () => {
  const triggers = new AreaTriggers([sphere, { ...sphere, id: 72 }, box]);
  assert.equal(triggers.step(0, 10, 0, 0), 71, "the first containing row");
  assert.equal(triggers.step(0, 11, 0, 0), undefined, "still inside");
  assert.equal(triggers.step(0, 30, 0, 0), undefined, "out of it");
  assert.equal(triggers.step(0, 10, 0, 0), 71, "in again");
  assert.equal(triggers.step(1, 10, 0, 0), undefined, "another map has none");
  assert.equal(triggers.step(0, 0, 1, 0), 101);
});
