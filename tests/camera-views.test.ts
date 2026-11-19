// Camera views (src/world3d/MovementApi.ts, after Wow.exe 0x6039b0 … 0x604d10): the client's five
// default views, Next/PrevView within 1–5, SaveView, ResetView and FlipCameraYaw.
import assert from "node:assert/strict";
import test from "node:test";
import { installMovementApi } from "../src/world3d/MovementApi.ts";

test("camera views: defaults, stepping, saving, resetting, flipping", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    const camera = { yaw: 0, pitch: 0.3, distance: 5.55 } as never as { yaw: number; pitch: number; distance: number };
    const mover = { position: { facing: 1 } };
    installMovementApi(ui.runtime, { mover: () => mover as never, camera: () => camera as never, cvar: (name) => (name === "cameraView" ? "2" : undefined) });
    const run = (code: string) => ui.runtime.lua.run(code, "=test");
    const deg = (rad: number) => Math.round((rad * 180) / Math.PI * 100) / 100;
    run("NextView() NextView()");
    assert.deepEqual([camera.distance, deg(camera.pitch), deg(camera.yaw - 1)], [13.88, 30, 0], "view 4, its yaw the character's facing");
    run("NextView() NextView()");
    assert.deepEqual([camera.distance, deg(camera.pitch)], [13.88, 10], "view 5, and no further");
    run("PrevView() PrevView() PrevView() PrevView() PrevView()");
    assert.deepEqual([camera.distance, deg(camera.pitch)], [0, 0], "view 1 (first person), and no further");
    run("SetView(3) FlipCameraYaw(90) SaveView(3) SetView(2) SetView(3)");
    assert.deepEqual([camera.distance, deg(camera.pitch), deg(camera.yaw - 1)], [5.55, 20, 90]);
    run("ResetView(3)");
    assert.deepEqual([camera.distance, deg(camera.pitch), deg(camera.yaw - 1)], [5.55, 20, 0], "reset and applied, being the view in use");
    run("SetView(9)");
    assert.equal(camera.distance, 5.55, "outside 1–5 nothing happens");
  } finally {
    ui.runtime.close();
  }
});
