// Model frames drawn in 3D (the glue screens' backgrounds: the login screen's scene, the character
// select and create backgrounds). Each frame's model is drawn into the frame's rectangle through the
// model's own camera, animated, with its particles.
//
// From Wow.exe (CSimpleModel's draw, 0x95fc30):
// - The viewport is the frame's rectangle; the depth buffer is cleared there.
// - With a camera (SetCamera): 0x4bf0c0 -> 0x4becf0 projects with the camera's field of view,
//   near and far clip, and the rectangle's aspect (width / height in interface units): 0x6bfe00 takes
//   the vertical field of view as fov / sqrt(1 + aspect^2) (the camera's fov is diagonal); the view
//   looks from the camera's position to its target (each its base plus its track, 0x4c1290 / 0x4c1220),
//   turned by its roll.
// - The model plays its animation (SetSequence: an animation id) from when it was set, looping.
// Light: a ModelFFX's background set (AddLight after ResetLights, GlueParent.lua's RaceLights) is
// the merged light: its ambients summed, its directional lights each along its direction. Without
// one the model's own ambient lights light it (the login screen's scene); point lights and the
// models' own directional lights are not drawn yet. Fog only while the frame's fog is on
// (SetFogColor or a FogColor element; ClearFog), from its near to its far distance.
// Not drawn yet: the glow (ModelFFX glow, a full-screen bloom), ribbons.
//
// The character select scene's character (Wow.exe 0x4e3cd0): the selected character's body with its
// worn items, attached to the background's attachment 0 (0x831630 through the attachment lookup at
// header 0xf8), turned by the facing (0x4e2e70), standing; lit by the frame's character set when it
// has one (0x4e3a20), else as the background. Its weapons hang sheathed; the sheath of a weapon is
// taken from its inventory type (the character list carries no item template) and is not yet
// checked against the client.

import { cameraAt, findSequence, parseCameras, parseLights, sampleTrack, type AnimatedCamera, type ModelLightDef } from "./M2Animation.ts";
import { cross, lookAt, multiply, normalize, perspective, type Mat4 } from "./Matrix.ts";
import { ParticleEmitter, ParticleRenderer, Vertices, type ParticleDraw } from "./Particles.ts";
import type { Lighting } from "./TerrainRenderer.ts";
import { UnitRenderer } from "./UnitRenderer.ts";
import { WorldTextures } from "./WorldTextures.ts";
import { lightSet, type ModelState, type SceneCharacter } from "../ui/modelFrames.ts";
import { ModelTables } from "../data/ModelTables.ts";
import { CharacterModels } from "../data/CharacterModels.ts";
import { OBJECT_FIELDS as O, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { TYPE_ID, type WorldObject } from "../world/WorldState.ts";

/** An item key for the scene's character: its display id and inventory type in one number. */
const itemKey = (display: number, inventoryType: number) => display * 64 + inventoryType;
/** The sheath of a weapon by inventory type: 1 two-handed and ranged on the back, 3 one-handed at the side, 4 a shield on the back. */
function sheathOf(inventoryType: number): number {
  if (inventoryType === 17 || inventoryType === 15 || inventoryType === 26) return 1;
  if (inventoryType === 14) return 4;
  if (inventoryType === 13 || inventoryType === 21 || inventoryType === 22 || inventoryType === 25) return 3;
  return 0;
}

const IDENTITY: Mat4 = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

/** One Model frame to draw: its state and its rectangle in pixels from the canvas's bottom left. */
export interface SceneFrame { state: ModelState; x: number; y: number; width: number; height: number }

interface Loaded { cameras: AnimatedCamera[]; lights: ModelLightDef[] }

interface Playing { version: number; path: string; emitters: ParticleEmitter[] | undefined; last: number }

export class ModelScene {
  readonly #gl: WebGL2RenderingContext;
  readonly textures: WorldTextures;
  readonly #units: UnitRenderer;
  readonly #particles: ParticleRenderer;
  readonly #vertices = new Vertices();
  readonly #loaded = new Map<string, Loaded>();
  readonly #playing = new WeakMap<ModelState, Playing>();
  readonly #read: (path: string) => Promise<Uint8Array | undefined>;
  /** The tables a character's body needs, read when a scene first shows one. */
  #tables: { models?: ModelTables; characters?: CharacterModels; loading?: true } = {};
  /** The scene character as a unit, kept while its look stays the same. */
  #unit: { key: string; object: WorldObject } | undefined;
  log: (message: string, error?: unknown) => void = () => undefined;

  constructor(gl: WebGL2RenderingContext, read: (path: string) => Promise<Uint8Array | undefined>) {
    this.#gl = gl;
    this.#read = read;
    this.textures = new WorldTextures(gl, read);
    this.#units = new UnitRenderer(gl, this.textures, read, () => this.#tables.models, () => this.#tables.characters);
    this.#units.log = (message, error) => this.log(message, error);
    this.#units.itemDisplay = (key) => Math.floor(key / 64);
    this.#units.itemLook = (key) => ({ display: Math.floor(key / 64), inventoryType: key % 64, sheath: sheathOf(key % 64) });
    this.#particles = new ParticleRenderer(gl, this.textures);
  }

  /** The scene character as a player object for the unit renderer (undefined until its tables are read). */
  #character(character: SceneCharacter): WorldObject | undefined {
    const tables = this.#tables;
    if (!tables.models || !tables.characters) {
      if (!tables.loading) {
        tables.loading = true;
        Promise.all([ModelTables.load(this.#read), CharacterModels.load(this.#read)])
          .then(([models, characters]) => { tables.models = models; tables.characters = characters; })
          .catch((error: unknown) => this.log("character tables", error));
      }
      return undefined;
    }
    const display = tables.characters.raceDisplay(character.race, character.gender) ?? 0;
    const key = JSON.stringify([display, character.race, character.gender, character.classId, character.skin, character.face, character.hairStyle,
      character.hairColor, character.facialHair, character.equipment.map((item) => [item.displayId, item.inventoryType])]);
    if (this.#unit?.key !== key) {
      const fields = new Map<number, number>([
        [O.OBJECT_FIELD_SCALE_X, 0x3f800000],
        [F.UNIT_FIELD_DISPLAYID, display],
        [F.UNIT_FIELD_BYTES_0, character.race | (character.classId << 8) | (character.gender << 16)],
        [F.UNIT_FIELD_HEALTH, 1],
        [F.PLAYER_BYTES, character.skin | (character.face << 8) | (character.hairStyle << 16) | (character.hairColor << 24)],
        [F.PLAYER_BYTES_2, character.facialHair],
      ]);
      character.equipment.forEach((item, slot) => {
        if (slot < 19 && item.displayId) fields.set(F.PLAYER_VISIBLE_ITEM_1_ENTRYID + slot * 2, itemKey(item.displayId, item.inventoryType));
      });
      this.#unit = { key, object: { guid: 1n, type: TYPE_ID.player, fields, position: { x: 0, y: 0, z: 0, facing: 0 }, path: undefined } };
    }
    return this.#unit.object;
  }

  /** Clears the canvas and draws the frames' models (before the interface is drawn over them). */
  render(frames: readonly SceneFrame[], width: number, height: number): void {
    const gl = this.#gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const frame of frames) this.#draw(frame);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, width, height);
  }

  #draw(frame: SceneFrame): void {
    const { state } = frame;
    const path = state.path;
    if (!path || frame.width < 1 || frame.height < 1) return;
    const model = this.#units.effectModel(path);
    if (!model) return;
    const key = path.toLowerCase();
    let loaded = this.#loaded.get(key);
    if (!loaded) {
      loaded = { cameras: parseCameras(model.bytes, model.skeleton.sequences), lights: parseLights(model.bytes, model.skeleton.sequences) };
      this.#loaded.set(key, loaded);
    }
    const camera = state.camera >= 0 ? loaded.cameras[state.camera] : undefined;
    // Without a camera the frame's default view is not built yet: nothing is drawn.
    if (!camera) return;
    const now = performance.now();
    let playing = this.#playing.get(state);
    if (!playing || playing.version !== state.version || playing.path !== path) {
      playing = { version: state.version, path, emitters: undefined, last: now };
      this.#playing.set(state, playing);
    }
    const dt = Math.min(0.1, Math.max(0, (now - playing.last) / 1000));
    playing.last = now;
    const skeleton = model.skeleton;
    let sequence = findSequence(skeleton, state.sequence);
    if (sequence < 0 && skeleton.sequences.length > 0) sequence = 0;
    const duration = skeleton.sequences[sequence]?.duration ?? 0;
    const time = duration > 0 ? (now - state.since) % duration : 0;

    // The camera (0x4becf0).
    const aspect = frame.width / frame.height;
    const { eye, target, roll } = cameraAt(camera, sequence, time, skeleton.globalSequences);
    const forward = normalize([target[0]! - eye[0]!, target[1]! - eye[1]!, target[2]! - eye[2]!]);
    let up = [0, 0, 1];
    if (roll !== 0) {
      const side = normalize(cross(forward, up));
      const top = cross(side, forward);
      up = [0, 1, 2].map((i) => top[i]! * Math.cos(roll) + side[i]! * Math.sin(roll));
    }
    const view = lookAt(eye, target, up);
    const fovy = camera.fov / Math.sqrt(1 + aspect * aspect);
    const viewProjection = multiply(perspective(fovy, aspect, Math.max(0.01, camera.near), Math.max(camera.near + 1, camera.far)), view);
    // The camera's right and up in the model's space (for the particles' quads).
    const right = [view[0]!, view[4]!, view[8]!];
    const viewUp = [view[1]!, view[5]!, view[9]!];

    const gl = this.#gl;
    gl.viewport(frame.x, frame.y, frame.width, frame.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(frame.x, frame.y, frame.width, frame.height);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // Uniforms for this frame (no units), then the model.
    const background = this.#lighting(state, loaded, sequence, time, skeleton.globalSequences, "background");
    this.#units.render([], viewProjection, eye, background);
    const bones = this.#units.drawEffect(path, IDENTITY, sequence, time);
    if (!bones) return;
    // The character on attachment 0.
    const character = state.character && this.#character(state.character);
    const point = model.attachments.get(0);
    if (character && state.character && point) {
      const b = point.bone * 16;
      const bone = point.bone >= 0 && point.bone < skeleton.bones.length ? bones.subarray(b, b + 16) : IDENTITY;
      const [px, py, pz] = point.position;
      const place = multiply(bone, Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, px, py, pz, 1));
      character.position = { x: place[12]!, y: place[13]!, z: place[14]!, facing: state.character.facing };
      this.#units.placement = () => place;
      const lit = lightSet(state, "character") ? this.#lighting(state, loaded, sequence, time, skeleton.globalSequences, "character") : background;
      this.#units.render([character], viewProjection, eye, lit);
    }
    const emitters = (playing.emitters ??= model.effects.emitters.map((def) => new ParticleEmitter(def)));
    const vertices = this.#vertices;
    vertices.clear();
    const draws: ParticleDraw[] = [];
    emitters.forEach((emitter, i) => {
      const def = model.effects.emitters[i]!;
      const b = def.bone * 16;
      const place = def.bone < skeleton.bones.length ? bones.subarray(b, b + 16) : IDENTITY;
      emitter.update(dt, place, sequence, time, skeleton.globalSequences, false);
      const first = vertices.length / 9;
      emitter.quads(place, right, viewUp, 1, 1, vertices);
      const count = vertices.length / 9 - first;
      if (count > 0) draws.push({ texture: def.texture, blend: def.blend, first, count });
    });
    if (draws.length > 0) this.#particles.render(vertices, draws, viewProjection);
  }

  /** The frame's light (see the top of the file) and fog. */
  #lighting(state: ModelState, loaded: Loaded, sequence: number, time: number, globals: number[], which: "background" | "character"): Lighting {
    const fog: [number, number] = state.fog.on ? [state.fog.near, Math.max(state.fog.near + 0.01, state.fog.far)] : [1e9, 1e9 + 1];
    const ambient: [number, number, number] = [0, 0, 0];
    const lights: { direction: number[]; color: number[] }[] = [];
    const set = lightSet(state, which);
    if (set) {
      for (const light of set) {
        for (let c = 0; c < 3; c++) ambient[c] = ambient[c]! + light.ambient[c]!;
        if (!light.omni && light.diffuse.some((v) => v > 0)) lights.push({ direction: normalize(light.vector), color: light.diffuse });
      }
    } else if (loaded.lights.length > 0) {
      const color = [1, 1, 1], intensity = [1], visible = [1];
      for (const light of loaded.lights) {
        if (light.type !== 0) continue;
        visible[0] = 1;
        if (sampleTrack(light.visibility, sequence, time, globals, 1, visible) && visible[0] === 0) continue;
        color[0] = color[1] = color[2] = 1;
        intensity[0] = 0;
        sampleTrack(light.ambientColor, sequence, time, globals, 3, color);
        sampleTrack(light.ambientIntensity, sequence, time, globals, 1, intensity);
        for (let c = 0; c < 3; c++) ambient[c] = ambient[c]! + color[c]! * intensity[0]!;
      }
    } else ambient[0] = ambient[1] = ambient[2] = 1;
    const sun = lights.shift();
    return {
      sunDir: (sun?.direction ?? [0, 0, -1]) as [number, number, number],
      sunColor: (sun?.color ?? [0, 0, 0]) as [number, number, number],
      ambient, fogColor: state.fog.color, fog, lights,
    };
  }

  dispose(): void {
    this.#units.dispose();
    this.#particles.dispose();
    this.textures.dispose();
  }
}
