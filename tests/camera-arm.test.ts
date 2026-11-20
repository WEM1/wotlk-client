// The camera arm (src/world3d/Camera.ts CollisionArm): a hit pulls the camera in at once, and once
// clear it goes back to the zoom over two seconds on the cosine smoothstep (Wow.exe 0x606f90 /
// 0x603d30; 2.0 s at 0xa4040c, 1/9 yard at 0xa1e354).
import assert from "node:assert/strict";
import test from "node:test";
import { CollisionArm } from "../src/world3d/Camera.ts";

test("clear: the camera sits at the zoom", () => {
  const arm = new CollisionArm();
  assert.equal(arm.step(20, 20, 0.016), 20);
  assert.equal(arm.step(30, 20, 0.016), 20);
});

test("a wall pulls the camera in at once, and it eases back out over two seconds", () => {
  const arm = new CollisionArm();
  arm.step(20, 20, 0.016);
  assert.equal(arm.step(6, 20, 0.016), 6);
  // Clear again: not back at once.
  const half = arm.step(20, 20, 1);
  assert.ok(half > 6.2 && half < 19, `after 1 s: ${half}`);
  // Halfway through the cosine smoothstep the arm is halfway out.
  assert.ok(Math.abs(half - (6 + 0.111112 + 20) / 2) < 0.01, `halfway: ${half}`);
  assert.equal(arm.step(20, 20, 1.01), 20);
});

test("a small graze inside the slack starts no return", () => {
  const arm = new CollisionArm();
  arm.step(20, 20, 0.016);
  assert.equal(arm.step(19.95, 20, 0.016), 19.95);
  assert.equal(arm.step(20, 20, 0.016), 20);
});

test("a game object without the pose takes the client's remap (0x70d224)", async () => {
  const { remapGameObjectAnimation } = await import("../src/world3d/UnitRenderer.ts");
  const has = (...ids: number[]) => (id: number) => ids.includes(id);
  assert.deepEqual(remapGameObjectAnimation(149, has(149)), [149, false]);
  // Opened missing, Close there: Close's frame 0, the open pose.
  assert.deepEqual(remapGameObjectAnimation(149, has(146)), [146, true]);
  assert.deepEqual(remapGameObjectAnimation(149, has(0)), [151, false]);
  // Closed missing, Open there: Open's frame 0, the closed pose.
  assert.deepEqual(remapGameObjectAnimation(147, has(148)), [148, true]);
  assert.deepEqual(remapGameObjectAnimation(147, has(0)), [0, false]);
  assert.deepEqual(remapGameObjectAnimation(148, has(150)), [150, false]);
});
