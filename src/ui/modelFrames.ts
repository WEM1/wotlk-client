// Model frames (Model, PlayerModel, DressUpModel, ModelFFX, TabardModel): what their methods set,
// kept as one state per frame that the 3D side (src/world3d/ModelScene.ts) draws from.
//
// From Wow.exe (CSimpleModel, constructor 0x95f680):
// - SetModel("file") 0x960530 (usage error without a string); the model loads at once in the
//   client, "Invalid model file" when it cannot (not raised here: files load asynchronously).
// - SetCamera(index) 0x960970 -> 0x95f9f0: the model's camera `index` (straight, not through the
//   camera lookup), kept for a model still loading; an index past the model's cameras drops the
//   camera (the frame then draws through its default view).
// - SetSequence(id) 0x9607e0 -> 0x95f5e0: an animation id (0..506, "exceeds valid range of 0 - 506"
//   otherwise), played from its start (0x832ab0 with blend time 0, speed 1.0); nothing without a model.
// - SetFogColor(r, g, b[, a]) 0x9611a0 turns fog on (flag 1 at +0x330, colour at +0x334, white by
//   default); ClearFog 0x961470 turns it off; SetFogNear 0x9612d0 / SetFogFar 0x9613a0 only set the
//   distances (0 and 1 by default). Fog draws only while it is on (0x4e3a20 checks the flag).
// - SetLight(enabled[, omni, dirX, dirY, dirZ, ambIntensity[, ambR, ambG, ambB], dirIntensity[,
//   dirR, dirG, dirB]]) 0x960d20, read by 0x960a10: off by default (0x8356f0(0) in the constructor);
//   the colours default to white and are scaled by their intensity; an intensity of 0 takes no colour.
// - ModelFFX (glue): ResetLights 0x4e6be0 empties the six light sets (background, character, pet;
//   live and ghost each); AddLight 0x4e6c60, AddCharacterLight 0x4e6d60, AddPetLight 0x4e6e60
//   (index, enabled, ...as SetLight) add up to four lights to a set. A set with lights replaces the
//   model's own lights for what it lights (GlueParent.lua's note, and 0x4e3a20).

import type { Lua } from "../lua/Lua.ts";
import type { Frame } from "./objects.ts";

export interface ModelLight {
  enabled: boolean;
  /** A point light at `vector` (not used by the glue screens) rather than a directional light along it. */
  omni: boolean;
  vector: [number, number, number];
  /** Colours already scaled by their intensities. */
  ambient: [number, number, number];
  diffuse: [number, number, number];
}

export type LightSet = "background" | "character" | "pet";

/** The character a character select scene shows (SMSG_CHAR_ENUM), turned by `facing` (radians). */
export interface SceneCharacter {
  race: number; gender: number; classId: number;
  skin: number; face: number; hairStyle: number; hairColor: number; facialHair: number;
  /** By equipment slot (0 head .. 18 tabard): ItemDisplayInfo id and inventory type. */
  equipment: readonly { displayId: number; inventoryType: number }[];
  ghost: boolean;
  facing: number;
}

export interface ModelState {
  path: string | undefined;
  camera: number;
  /** The animation id played (SetSequence) and when it started (performance.now()). */
  sequence: number;
  since: number;
  fog: { on: boolean; color: [number, number, number]; near: number; far: number };
  glow: number;
  light: ModelLight;
  /** ModelFFX light sets by set and index (0 live, 1 ghost); empty after ResetLights. */
  sets: Map<string, ModelLight[]>;
  /** Changes when the model's file changes (the renderer starts it again). */
  version: number;
  /** A character select scene's character, on the background's attachment 0 (Wow.exe 0x4e3cd0 -> 0x831630). */
  character?: SceneCharacter | undefined;
}

const OFF: ModelLight = { enabled: false, omni: false, vector: [0, 0, -1], ambient: [0, 0, 0], diffuse: [0, 0, 0] };

/** A model frame's state, made on first use. */
export function modelState(frame: Frame): ModelState {
  let state = frame.state.get("model") as ModelState | undefined;
  if (!state) {
    state = {
      path: undefined, camera: -1, sequence: 0, since: performance.now(),
      fog: { on: false, color: [1, 1, 1], near: 0, far: 1 }, glow: 0, light: OFF, sets: new Map(), version: 0,
    };
    frame.state.set("model", state);
  }
  return state;
}

export function setModelFile(frame: Frame, path: string | undefined): void {
  const state = modelState(frame);
  if (state.path?.toLowerCase() === path?.toLowerCase()) return;
  state.path = path || undefined;
  state.version++;
  state.since = performance.now();
}

/** Reads a light as 0x960a10 does from stack index `at`; undefined when the arguments do not fit. */
export function readLight(vm: Lua, at: number): ModelLight | undefined {
  const enabled = vm.toNumber(at);
  if (enabled === undefined) return undefined;
  if (Math.trunc(enabled) === 0) return OFF;
  const numbers = [1, 2, 3, 4, 5].map((i) => vm.toNumber(at + i));
  if (numbers.some((n) => n === undefined)) return undefined;
  const [omni, x, y, z, ambientIntensity] = numbers as number[];
  let next = at + 6;
  const color = (intensity: number): [number, number, number] => {
    let rgb: [number, number, number] = [1, 1, 1];
    if (intensity !== 0) {
      const r = vm.toNumber(next), g = vm.toNumber(next + 1), b = vm.toNumber(next + 2);
      if (r !== undefined && g !== undefined && b !== undefined) {
        rgb = [r, g, b].map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
        next += 3;
      }
    }
    return [rgb[0] * intensity, rgb[1] * intensity, rgb[2] * intensity];
  };
  const ambient = color(ambientIntensity!);
  const diffuseIntensity = vm.toNumber(next);
  let diffuse: [number, number, number] = [0, 0, 0];
  if (diffuseIntensity !== undefined) { next++; diffuse = color(diffuseIntensity); }
  return { enabled: true, omni: Math.trunc(omni!) !== 0, vector: [x!, y!, z!], ambient, diffuse };
}

/** The lights a set has (ModelFFX), if any were added since ResetLights. */
export function lightSet(state: ModelState, set: LightSet, index = 0): ModelLight[] | undefined {
  const lights = state.sets.get(`${set}:${index}`);
  return lights && lights.length > 0 ? lights : undefined;
}

export function addLight(state: ModelState, set: LightSet, index: number, light: ModelLight): void {
  const key = `${set}:${index}`;
  const lights = state.sets.get(key) ?? [];
  if (lights.length < 4) lights.push(light);
  state.sets.set(key, lights);
}
