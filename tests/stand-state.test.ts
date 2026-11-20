import assert from "node:assert/strict";
import test from "node:test";
import { standStateAnimation } from "../src/world3d/UnitRenderer.ts";

test("stand state animations (Wow.exe 0x71e1f0): down once, then the loop; up again from each", () => {
  assert.deepEqual(standStateAnimation(1, 0), { transition: 96, loop: 97 }, "sitting down");
  assert.deepEqual(standStateAnimation(1, 1), { loop: 97 }, "seated");
  assert.deepEqual(standStateAnimation(0, 1), { transition: 98 }, "standing up");
  assert.deepEqual(standStateAnimation(3, 0), { transition: 99, loop: 100 });
  assert.deepEqual(standStateAnimation(0, 3), { transition: 101 });
  assert.deepEqual(standStateAnimation(8, 0), { transition: 114, loop: 115 });
  assert.deepEqual(standStateAnimation(0, 8), { transition: 116 });
  assert.deepEqual([4, 5, 6].map((state) => standStateAnimation(state, 0).loop), [102, 103, 104], "the chairs");
  assert.deepEqual(standStateAnimation(0, 0), {});
  assert.deepEqual(standStateAnimation(7, 0), {}, "dead: the death animation decides");
});
