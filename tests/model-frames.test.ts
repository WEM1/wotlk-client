import assert from "node:assert/strict";
import test from "node:test";
import { cameraAt, parseCameras } from "../src/world3d/M2Animation.ts";
import type { ModelState } from "../src/ui/modelFrames.ts";

test("Model methods as Wow.exe 0x960530 / 0x960970 / 0x9607e0: usage, the sequence range, fog on with a colour", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local function err(f, ...) local ok, message = pcall(f, ...) return ok and "ok" or message end
      local m = CreateFrame("Model", "TestModel")
      E = table.concat({
        err(m.SetModel, m), err(m.SetCamera, m), err(m.SetSequence, m, 507), err(m.SetFogNear, m),
        err(m.SetModel, m, "Interface\\\\Glues\\\\Models\\\\UI_Human\\\\UI_Human.m2"), err(m.SetCamera, m, 0), err(m.SetSequence, m, 4),
      }, "|")
      m:SetFogNear(5) m:SetFogFar(222)`, "=test");
    ui.runtime.lua.getGlobal("E");
    assert.deepEqual(ui.runtime.lua.toString(-1)!.split("|"), [
      'Usage: TestModel:SetModel("file")',
      "Usage: TestModel:SetCamera(index)",
      "Error: TestModel:SetSequence(sequence) exceeds valid range of 0 - 506",
      "Usage: TestModel:SetFogNear(value)",
      "ok", "ok", "ok",
    ]);
    const frame = ui.runtime.frames.find((f) => f.name === "TestModel")!;
    const state = frame.state.get("model") as ModelState;
    assert.equal(state.path, "Interface\\Glues\\Models\\UI_Human\\UI_Human.m2");
    assert.equal(state.camera, 0);
    assert.equal(state.sequence, 4);
    // The distances alone leave the fog off (0x9612d0 / 0x9613a0); a colour turns it on (0x9611a0), ClearFog off.
    assert.deepEqual([state.fog.on, state.fog.near, state.fog.far], [false, 5, 222]);
    ui.runtime.lua.run(`TestModel:SetFogColor(0.8, 0.65, 0.73)`, "=test");
    assert.equal(state.fog.on, true);
    assert.deepEqual(state.fog.color.map((c) => Math.round(c * 255)), [204, 166, 186]);
    ui.runtime.lua.run(`TestModel:ClearFog()`, "=test");
    assert.equal(state.fog.on, false);
  } finally {
    ui.runtime.close();
  }
});

test("Lights as Wow.exe 0x960a10: colours scaled by intensity, white without one; ModelFFX light sets", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local m = CreateFrame("ModelFFX", "TestScene")
      m:SetLight(1, 0, 0, 0, -1, 1.0, 0.27, 0.27, 0.27, 2.0, 0.5, 0.25, 1)
      m:ResetLights()
      m:AddCharacterLight(0, 1, 0, -0.5, -0.5, -0.7, 1.0, 0, 0, 0, 2.0, 0.5, 0.4, 0.3)
      m:AddLight(0, 1, 0, 0, 0, -1, 0.5, 1.5)
      m:AddPetLight(0, 0)
      local ok, message = pcall(m.AddLight, m, 0, 1, 0, 0)
      E = message`, "=test");
    ui.runtime.lua.getGlobal("E");
    assert.match(ui.runtime.lua.toString(-1)!, /^Usage: TestScene:AddLight\(index, enabled/);
    const state = ui.runtime.frames.find((f) => f.name === "TestScene")!.state.get("model") as ModelState;
    const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1000) / 1000);
    assert.deepEqual(round(state.light.ambient), [0.27, 0.27, 0.27]);
    assert.deepEqual(round(state.light.diffuse), [1, 0.5, 2]);
    const character = state.sets.get("character:0")!;
    assert.equal(character.length, 1);
    assert.deepEqual(round(character[0]!.diffuse), [1, 0.8, 0.6]);
    // Ambient intensity 0.5 with no colour: white; the next number is the directional intensity (white too).
    const background = state.sets.get("background:0")!;
    assert.deepEqual(round(background[0]!.ambient), [0.5, 0.5, 0.5]);
    assert.deepEqual(round(background[0]!.diffuse), [1.5, 1.5, 1.5]);
    // A disabled light is not added.
    assert.equal(state.sets.get("pet:0"), undefined);
  } finally {
    ui.runtime.close();
  }
});

test("An M2 camera: its base plus its position and target tracks, interpolated over the sequence", () => {
  const bytes = new Uint8Array(0x400);
  const view = new DataView(bytes.buffer);
  view.setUint32(0x110, 1, true);
  view.setUint32(0x114, 0x140, true);
  const at = 0x140;
  view.setFloat32(at + 4, 1.2, true);
  view.setFloat32(at + 8, 500, true);
  view.setFloat32(at + 0x0c, 0.25, true);
  // A track: interpolation, global sequence -1, one list of times and one of values.
  const track = (o: number, times: number[], values: number[][], data: number) => {
    view.setInt16(o + 2, -1, true);
    view.setUint32(o + 4, 1, true); view.setUint32(o + 8, data, true);
    view.setUint32(o + 0x0c, 1, true); view.setUint32(o + 0x10, data + 8, true);
    view.setUint32(data, times.length, true); view.setUint32(data + 4, data + 16, true);
    view.setUint32(data + 8, values.length, true); view.setUint32(data + 12, data + 16 + times.length * 4, true);
    times.forEach((t, i) => view.setUint32(data + 16 + i * 4, t, true));
    values.flat().forEach((v, i) => view.setFloat32(data + 16 + times.length * 4 + i * 4, v, true));
  };
  // Spline keys: value, in tangent, out tangent.
  track(at + 0x10, [0, 1000], [[0, 0, 0, 9, 9, 9, 9, 9, 9], [10, 0, 2, 9, 9, 9, 9, 9, 9]], 0x200);
  for (const [i, v] of [10, 0, 1].entries()) view.setFloat32(at + 0x24 + i * 4, v, true);
  for (const [i, v] of [0, 0, 1].entries()) view.setFloat32(at + 0x44 + i * 4, v, true);
  const [camera] = parseCameras(bytes, [{ id: 0, variation: 0, duration: 1000, flags: 0x20 }]);
  assert.ok(camera);
  assert.deepEqual([camera.fov, camera.far, camera.near].map((v) => Math.round(v * 100) / 100), [1.2, 500, 0.25]);
  const half = cameraAt(camera, 0, 500, []);
  assert.deepEqual(half.eye, [15, 0, 2]);
  assert.deepEqual(half.target, [0, 0, 1]);
  assert.equal(half.roll, 0);
});

test("Blended batches in the client's order (Wow.exe 0x81ef30): priority plane, then far first, then material layer", async () => {
  const { blendedOrder } = await import("../src/world3d/UnitRenderer.ts");
  const batch = (name: string, priority: number, center: [number, number, number], layer = 0, sortFlags = 0, sortRadius = 0) => ({
    geoset: 0, start: 0, count: 0, texture: name, textureType: 0, blendMode: 2, flags: 0x10, color: -1, transparency: -1, uvTransform: -1,
    sortFlags, priority, layer, sortCenter: center, sortRadius, sortBone: 0,
  });
  const identity = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  // A view looking down -x from the origin: w = -x.
  const view = Float32Array.of(0, 0, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  // The login scene's case: the sky (plane 0) far behind, the ground (plane 10) near, the sky listed last.
  const order = blendedOrder([
    batch("ground", 10, [-8, 0, 0]), batch("cloud near", 3, [-5, 0, 0]), batch("cloud far", 3, [-50, 0, 0]),
    batch("sky", 0, [-100, 0, 0]), batch("cloud far, layer 1", 3, [-50, 0, 0], 1), batch("cloud far, layer 0 again", 3, [-50, 0, 0]),
  ], identity, identity, [0, 0, 0], view).map((b) => b.texture);
  assert.deepEqual(order, ["sky", "cloud far", "cloud far, layer 0 again", "cloud far, layer 1", "cloud near", "ground"]);
  // Flag 0x2 sorts by the sphere's far side: a big sphere centred nearer can go first.
  const sides = blendedOrder([batch("small", 0, [-10, 0, 0]), batch("big, far side", 0, [-6, 0, 0], 0, 2, 5)], identity, identity, [0, 0, 0], view).map((b) => b.texture);
  assert.deepEqual(sides, ["big, far side", "small"]);
});

test("SetChecked reads its flag as Wow.exe 0x815500: 0 and nil uncheck, no argument checks, strings by their first letter", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local b = CreateFrame("CheckButton")
      local t = {}
      for _, v in ipairs({ 1, 0, "0", "yes", "off", "enabled", 0.5, 2 }) do b:SetChecked(v) t[#t + 1] = b:GetChecked() and "x" or "-" end
      b:SetChecked(nil) t[#t + 1] = b:GetChecked() and "x" or "-"
      b:SetChecked() t[#t + 1] = b:GetChecked() and "x" or "-"
      E = table.concat(t)`, "=test");
    ui.runtime.lua.getGlobal("E");
    assert.equal(ui.runtime.lua.toString(-1), "x--x-x-x-x");
  } finally {
    ui.runtime.close();
  }
});

test("Blended batches of several placements (Wow.exe 0x81ef30): the farther placement first, then plane, distance, layer", async () => {
  const { compareBlended } = await import("../src/world3d/BatchOrder.ts");
  const batch = (priority: number, layer = 0) => ({ geoset: 0, start: 0, count: 0, texture: undefined, textureType: 0, blendMode: 2, flags: 0x10, color: -1,
    transparency: -1, uvTransform: -1, sortFlags: 0, priority, layer, sortCenter: [0, 0, 0] as [number, number, number], sortRadius: 0, sortBone: 0 });
  const draws = [
    { batch: batch(0), index: 0, modelDistance: 100, distance: 100, owner: "near tree, plane 0" },
    { batch: batch(9), index: 1, modelDistance: 400, distance: 380, owner: "far lamp, plane 9" },
    { batch: batch(0), index: 0, modelDistance: 400, distance: 420, owner: "far lamp, plane 0" },
    { batch: batch(0, 1), index: 2, modelDistance: 400, distance: 420, owner: "far lamp, plane 0, layer 1" },
  ];
  assert.deepEqual(draws.sort(compareBlended).map((d) => d.owner), ["far lamp, plane 0", "far lamp, plane 0, layer 1", "far lamp, plane 9", "near tree, plane 0"]);
});
