// The engine functions the movement and camera bindings call (FrameXML Bindings.xml): MOVEFORWARD
// calls MoveForwardStart / MoveForwardStop, and so on. They reach the player's Mover and the camera
// once the 3D world runs; before that they do nothing.
//
// Camera zoom: CameraZoomIn/Out(increment) move the distance by the increment, between 0 and
// cameraDistanceMax × cameraDistanceMaxFactor (the client's CVars; benilla-wotlk
// `player/camera_zoom.rs`). JumpOrAscendStart jumps (swimming and flying ascent come later).

import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { Camera } from "./Camera.ts";
import type { Mover } from "./Mover.ts";

export interface MovementControls {
  mover(): Mover | undefined;
  camera(): Camera | undefined;
  cvar(name: string): string | undefined;
}

export function installMovementApi(runtime: UiRuntime, controls: MovementControls): void {
  const fn = (name: string, body: () => void) => runtime.setGlobalFunction(name, () => { body(); return 0; });
  const keys = [
    ["MoveForward", "forward"], ["MoveBackward", "backward"], ["StrafeLeft", "strafeLeft"], ["StrafeRight", "strafeRight"],
    ["TurnLeft", "turnLeft"], ["TurnRight", "turnRight"],
  ] as const;
  for (const [name, key] of keys) {
    fn(`${name}Start`, () => controls.mover()?.key(key, true));
    fn(`${name}Stop`, () => controls.mover()?.key(key, false));
  }
  // ToggleAutoRun and JumpOrAscendStart (InputControl_Scripts): protected (CanPerformAction 0).
  fn("ToggleAutoRun", () => { if (runtime.protectedActions.canPerform(0, "ToggleAutoRun")) controls.mover()?.toggleAutoRun(); });
  fn("ToggleRun", () => controls.mover()?.toggleRun());
  fn("JumpOrAscendStart", () => { if (runtime.protectedActions.canPerform(0, "JumpOrAscendStart")) controls.mover()?.jump(); });
  // IsFalling: in the air (MOVEMENTFLAG_FALLING 0x1000); swimming and flying are not built.
  runtime.setGlobalFunction("IsFalling", (vm) => { vm.push(((controls.mover()?.flags ?? 0) & 0x1000) !== 0 ? 1 : undefined); return 1; });
  for (const name of ["IsSwimming", "IsFlying", "IsSubmerged"]) runtime.setGlobalFunction(name, (vm) => { vm.pushNil(); return 1; });
  // GetPlayerFacing (Wow.exe 0x60a490): the active player's facing ([+0x11c], radians, 0 north,
  // counter-clockwise, in [0, 2π); the native client answered 1.6951 and 3.8722 for the facings the
  // server relayed), the vehicle's when in one (not built), 0 without a player.
  runtime.setGlobalFunction("GetPlayerFacing", (vm) => {
    const facing = controls.mover()?.position.facing;
    if (facing === undefined) { vm.pushNumber(0); return 1; }
    vm.pushNumber(((facing % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
    return 1;
  });
  for (const name of ["AscendStop", "SitStandOrDescendStart", "DescendStop", "PitchUpStart", "PitchUpStop", "PitchDownStart", "PitchDownStop"]) fn(name, () => undefined);
  const zoom = (vm: { toNumber(index: number): number | undefined }, sign: number) => {
    const camera = controls.camera();
    if (!camera) return;
    const max = Number(controls.cvar("cameraDistanceMax") ?? 15) * Number(controls.cvar("cameraDistanceMaxFactor") ?? 1);
    camera.distance = Math.min(Math.min(50, max), Math.max(0, camera.distance + sign * (vm.toNumber(1) ?? 1)));
  };
  runtime.setGlobalFunction("CameraZoomIn", (vm) => { zoom(vm, -1); return 0; });
  runtime.setGlobalFunction("CameraZoomOut", (vm) => { zoom(vm, 1); return 0; });

  // Camera views (Wow.exe 0x6039b0 SetView, 0x604ce0 NextView, 0x604d10 PrevView, 0x604c80 ResetView,
  // 0x5ff260 SaveView, 0x603330 applies a view): five slots of distance, pitch and yaw, the yaw
  // relative to the character's facing. The defaults are the client's strings at 0xad1ba8 (pitch
  // and yaw in degrees). The view in use starts from the cameraView CVar. Not built: the blend over
  // time (cameraViewBlendStyle 1; here a view applies at once) and keeping saved views in the
  // cameraSaved* CVars across sessions.
  const DEFAULT_VIEWS = [[0, 0, 0], [5.55, 10, 0], [5.55, 20, 0], [13.88, 30, 0], [13.88, 10, 0]] as const;
  const views: { distance: number; pitch: number; yaw: number }[] = DEFAULT_VIEWS.map(([distance, pitch, yaw]) => ({ distance, pitch, yaw }));
  let current = Number(controls.cvar("cameraView") ?? 2) || 2;
  const radians = Math.PI / 180;
  const apply = (index: number) => {
    const camera = controls.camera();
    const view = views[index - 1];
    if (!camera || !view) return;
    current = index;
    camera.distance = view.distance;
    camera.pitch = view.pitch * radians;
    camera.yaw = (controls.mover()?.position.facing ?? camera.yaw) + view.yaw * radians;
  };
  const viewIndex = (vm: { toNumber(index: number): number | undefined; raise(message: string): never }, name: string): number | undefined => {
    const value = vm.toNumber(1);
    if (value === undefined) vm.raise(`Usage: ${name}(viewModeIndex)`);
    const index = Math.trunc(value!);
    return index >= 1 && index <= 5 ? index : undefined;
  };
  runtime.setGlobalFunction("SetView", (vm) => { const i = viewIndex(vm, "SetView"); if (i) apply(i); return 0; });
  runtime.setGlobalFunction("NextView", () => { if (current < 5) apply(current + 1); return 0; });
  runtime.setGlobalFunction("PrevView", () => { if (current > 1) apply(current - 1); return 0; });
  runtime.setGlobalFunction("ResetView", (vm) => {
    const i = viewIndex(vm, "ResetView");
    if (!i) return 0;
    const [distance, pitch, yaw] = DEFAULT_VIEWS[i - 1]!;
    views[i - 1] = { distance, pitch, yaw };
    if (i === current) apply(i);
    return 0;
  });
  runtime.setGlobalFunction("SaveView", (vm) => {
    const i = viewIndex(vm, "SaveView");
    const camera = controls.camera();
    if (!i || !camera) return 0;
    const facing = controls.mover()?.position.facing ?? 0;
    views[i - 1] = { distance: camera.distance, pitch: camera.pitch / radians, yaw: (camera.yaw - facing) / radians };
    return 0;
  });
  // FlipCameraYaw(degrees) (0x5ff2c0): the camera's yaw turned by the degrees (× 0.0174533).
  runtime.setGlobalFunction("FlipCameraYaw", (vm) => {
    const degrees = vm.toNumber(1);
    if (degrees === undefined) return vm.raise("Usage: FlipCameraYaw(degrees)");
    const camera = controls.camera();
    if (camera) camera.yaw += degrees * radians;
    return 0;
  });
}
