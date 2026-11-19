// Draws the units and game objects the server shows (WorldState.objects): creatures with their
// display's model and skin textures, animated (stand, or walk/run while they move), and game
// objects' M2 models. Skinning happens in the vertex shader with the bone matrices in a float
// texture (four texels per bone).
//
// Where a unit is: its path (ObjectMovement.currentPosition) or its last position; facing turns it
// about z (an M2 faces +x, a facing of 0 looks north); its size is OBJECT_FIELD_SCALE_X times the
// display's scale.
//
// Character-model bodies (players, and NPCs with a CreatureDisplayInfoExtra look) show only the
// geosets of their look (CharacterModels.geosets); their body texture (M2 type 1) is the NPC's baked
// texture or a texture composed from CharSections, their hair (type 6) the look's hair texture.
//
// Not yet: worn items (their geosets, textures and attached models), mounts, game objects that are
// WMOs, the game objects' rotation quaternion, and .anim files.

import { OBJECT_FIELDS as O, UNIT_FIELDS as F } from "../generated/protocol.ts";
import type { ModelTables } from "../data/ModelTables.ts";
import type { CharacterLook, CharacterModels, ItemModelKind, Worn } from "../data/CharacterModels.ts";
import { currentPosition, groundedZ, pathFacing, pathSpeed } from "../world/ObjectMovement.ts";
import { TYPE_ID, type WorldObject } from "../world/WorldState.ts";
import { parseM2, skinPath, type M2Batch } from "./M2.ts";
import { boneMatrices, findSequence, parseAttachments, parsePortraitCamera, parseSkeleton, type Attachment, type M2Camera, type Skeleton } from "./M2Animation.ts";
import { batchTint, IDENTITY3, parseM2Effects, uvMatrix, type M2Effects } from "./M2Effects.ts";
import { frustumPlanes, lookAt, multiply, perspective, sphereVisible, transformPoint, type Mat4 } from "./Matrix.ts";
import { link, type Lighting } from "./TerrainRenderer.ts";
import type { WorldTextures } from "./WorldTextures.ts";

const GAMEOBJECT_DISPLAYID = 0x08;
const IDENTITY4 = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
/** AnimationData.dbc ids: attacks unarmed, one-hand, two-hand; the ready stances in the same order. */
const ANIMATION = { stand: 0, death: 1, walk: 4, run: 5, walkBackwards: 13, jump: 38, attackUnarmed: 16, attack1H: 17, attack2H: 18, readyUnarmed: 25, ready1H: 26, ready2H: 27 } as const;
/** UNIT_FLAG_IN_COMBAT: a unit in combat stands ready. */
const UNIT_FLAG_IN_COMBAT = 0x80000;
const MOVE = { forward: 0x1, backward: 0x2, strafe: 0xc, walking: 0x100, falling: 0x1000 } as const;
/** A player's visible items: PLAYER_VISIBLE_ITEM_<slot+1>_ENTRYID, two fields per slot. */
const VISIBLE_ITEM = F.PLAYER_VISIBLE_ITEM_1_ENTRYID;
/** Equipment slots of the body slots shirt, chest, belt, pants, boots, wrist, gloves, tabard; and the back. */
const BODY_SLOTS = [3, 4, 5, 6, 7, 8, 9, 18];
const BACK_SLOT = 14;
/** The held slots: main hand, off hand, ranged (players' visible items 16, 17, 18; creatures' virtual items 0, 1, 2). */
const HELD_SLOTS = [16, 17, 18];
const HEAD_SLOT = 1, SHOULDER_SLOT = 3;
/**
 * A corpse's fields (3.3.5a, after OBJECT_END 6): 0x0a its display, 0x0b.. its 19 equipment slots
 * (display id | inventory type << 24), 0x1e bytes 1 (race at byte 1, sex at 2, skin at 3), 0x1f bytes
 * 2 (face, hair style, hair colour, facial hair), 0x21 flags (0x1 bones), as AzerothCore's
 * Player::CreateCorpse fills them.
 */
const CORPSE = { display: 0x0a, items: 0x0b, bytes1: 0x1e, bytes2: 0x1f, flags: 0x21 } as const;

/**
 * Where a held item hangs (benilla-wotlk entities/equipment/resolve.rs `placement`, after the
 * reference's sheath paths): drawn (the unit's sheath state 1) the main hand in the right hand (1),
 * the off hand in the left (2) or on the shield arm (0); a ranged weapon only drawn for ranged
 * (state 2), a bow (INVTYPE_RANGED 15) in the left hand. Stowed, by the item's own sheath type: 1 the
 * back (26 / 27), 2 the lower back (30 / 31), 3 the hips (32 / 33), 4 a shield on the back (28).
 */
export function heldAttachment(slot: 0 | 1 | 2, inventoryType: number, itemSheath: number, unitSheath: number): number | undefined {
  if (slot === 2) return unitSheath === 2 ? (inventoryType === 15 ? 2 : 1) : undefined;
  if (unitSheath === 1) return slot === 0 ? 1 : inventoryType === 14 ? 0 : 2;
  switch (itemSheath) {
    case 1: return slot === 0 ? 26 : 27;
    case 2: return slot === 0 ? 30 : 31;
    case 3: return slot === 0 ? 32 : 33;
    case 4: return 28;
    default: return undefined;
  }
}

/** What the renderer needs of an item from the client's Item.dbc (its look, its kind, where it hangs). */
export interface ItemLook { display: number; inventoryType: number; sheath: number }

/** An item model on one of the body's attachment points. */
interface Held { attach: number; model: string; texture: string | undefined }

const VERTEX = `#version 300 es
in vec3 aPos; in vec3 aNormal; in vec2 aUv; in vec4 aWeights; in vec4 aBones;
uniform mat4 uViewProj, uModel;
uniform mat3 uUvTransform;
uniform sampler2D uBones;
out vec3 vNormal; out vec2 vUv; out vec3 vPos;
mat4 bone(float index) {
  int i = int(index) * 4;
  return mat4(texelFetch(uBones, ivec2(i, 0), 0), texelFetch(uBones, ivec2(i + 1, 0), 0),
              texelFetch(uBones, ivec2(i + 2, 0), 0), texelFetch(uBones, ivec2(i + 3, 0), 0));
}
void main() {
  float total = aWeights.x + aWeights.y + aWeights.z + aWeights.w;
  mat4 skin = total > 0.0
    ? (bone(aBones.x) * aWeights.x + bone(aBones.y) * aWeights.y + bone(aBones.z) * aWeights.z + bone(aBones.w) * aWeights.w) / total
    : mat4(1.0);
  vec4 world = uModel * skin * vec4(aPos, 1.0);
  vPos = world.xyz;
  vNormal = mat3(uModel) * mat3(skin) * aNormal;
  vUv = (uUvTransform * vec3(aUv, 1.0)).xy;
  gl_Position = uViewProj * world;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal; in vec2 vUv; in vec3 vPos;
uniform sampler2D uTexture;
uniform int uBlend, uFlags;
uniform vec4 uTint;
uniform vec3 uSunDir, uSunColor, uAmbient, uFogColor, uEye;
uniform vec2 uFog;
out vec4 color;
void main() {
  vec4 t = texture(uTexture, vUv) * uTint;
  if (uBlend == 1 && t.a < 224.0 / 255.0 * uTint.a) discard;
  vec3 light = (uFlags & 1) != 0 ? vec3(1.0) : min(uAmbient + uSunColor * max(dot(normalize(vNormal), -uSunDir), 0.0), vec3(1.0));
  vec3 c = t.rgb * light;
  float d = distance(vPos, uEye);
  float fog = clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  color = vec4(mix(c, uFogColor, fog), uBlend >= 2 || uTint.a < 1.0 ? t.a : 1.0);
}`;

interface GpuModel {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  batches: M2Batch[];
  skeleton: Skeleton;
  radius: number;
  /** The top of the model's mesh above its origin (unscaled, in its rest pose): the bounding box can reach far higher. */
  top: number;
  /** The model's attachment points by id (hands, shoulders, helm, sheaths). */
  attachments: Map<number, Attachment>;
  /** Animated colours, transparencies and texture transforms; particle emitters. */
  effects: M2Effects;
  /** The camera the model's portraits are taken through, if it has one. */
  camera: M2Camera | undefined;
}

/** An effect model as the spell visuals need it: its animations, emitters and attachment points. */
export interface EffectModel { skeleton: Skeleton; effects: M2Effects; attachments: ReadonlyMap<number, Attachment> }

/** Where a unit was drawn this frame, for what rides on it (spell effects): its model, pose and place. */
interface Frame { model: GpuModel; bones: Float32Array; matrix: Mat4; scale: number }

interface Described {
  model: string;
  /** Textures by M2 texture type (1 body, 6 hair, 11..13 creature skins). */
  skins: Map<number, string>;
  scale: number;
  /** Which geosets show (character bodies); all where undefined. */
  geosets: ((geoset: number) => boolean) | undefined;
  /** Weapons, shields, shoulders and helm on the body's attachment points. */
  held: Held[];
}

interface UnitState extends Described { animation: number; since: number; signature: string }

/** Where a unit was drawn: its feet, its bounding radius and the top of its model (world z). */
export interface Placed { x: number; y: number; z: number; radius: number; top: number }

export class UnitRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #textures: WorldTextures;
  readonly #read: (path: string) => Promise<Uint8Array | undefined>;
  readonly #tables: () => ModelTables | undefined;
  readonly #characters: () => CharacterModels | undefined;
  /** An item's display id from its template, once the item cache has it (it asks the server otherwise). */
  itemDisplay: (entry: number) => number | undefined = () => undefined;
  /** An item's look from the client's Item.dbc (display, inventory type, sheath), once it is loaded. */
  itemLook: (entry: number) => ItemLook | undefined = () => undefined;
  /** A unit's body alpha from its auras (a ghost's 0.5, stealth's 0.3), 1 for none. */
  unitAlpha: (guid: bigint) => number = () => 1;
  /** A spell kit's animation a unit plays (AnimationData id), since when, and whether it repeats. */
  kitAnimation: (guid: bigint) => { id: number; since: number; loop: boolean } | undefined = () => undefined;
  /** The floor under a body at a height (WorldView.groundAt), and the water's surface there. */
  floor: (x: number, y: number, z: number) => number | undefined = () => undefined;
  waterLevel: (x: number, y: number) => number | undefined = () => undefined;
  /** Whether a unit auto attacks (Melee.engaged): it holds its weapons drawn. */
  engaged: (guid: bigint) => boolean = () => false;

  /** The sheath state a unit is drawn with: the server's, drawn (1) from stowed while it is engaged. */
  #sheathOf(object: WorldObject): number {
    const state = (object.fields.get(F.UNIT_FIELD_BYTES_2) ?? 0) & 0xff;
    return state === 0 && this.engaged(object.guid) ? 1 : state;
  }
  /** The quest marker model over a unit's head (its quest giver status), if any. */
  marker: (guid: bigint) => string | undefined = () => undefined;
  readonly #models = new Map<string, GpuModel | "pending" | "failed">();
  readonly #states = new WeakMap<WorldObject, UnitState>();
  /** A melee swing each unit started (its attack animation plays once from then). */
  readonly #swings = new Map<bigint, number>();

  /** A unit swung at something (SMSG_ATTACKERSTATEUPDATE): its attack animation, once. */
  swing(guid: bigint): void {
    this.#swings.set(guid, performance.now());
  }

  /** What a unit holds in its main hand: 2 two-handed, 1 one-handed, 0 nothing (its attack and ready animations follow). */
  #weaponKind(object: WorldObject): 0 | 1 | 2 {
    const entry = object.type === TYPE_ID.player ? object.fields.get(VISIBLE_ITEM + (HELD_SLOTS[0]! - 1) * 2) ?? 0 : object.fields.get(F.UNIT_VIRTUAL_ITEM_SLOT_ID) ?? 0;
    const item = entry ? this.itemLook(entry) : undefined;
    if (!item) return 0;
    return item.inventoryType === 17 ? 2 : 1;
  }
  readonly #u: Record<string, WebGLUniformLocation | null> = {};
  readonly #boneTexture: WebGLTexture;
  readonly #white: WebGLTexture;
  drawn = 0;
  log: (message: string, error?: unknown) => void = () => {};

  constructor(gl: WebGL2RenderingContext, textures: WorldTextures, read: (path: string) => Promise<Uint8Array | undefined>,
    tables: () => ModelTables | undefined, characters: () => CharacterModels | undefined) {
    this.#gl = gl;
    this.#characters = characters;
    this.#textures = textures;
    this.#read = read;
    this.#tables = tables;
    this.#program = link(gl, VERTEX, FRAGMENT);
    for (const name of ["uViewProj", "uModel", "uBones", "uTexture", "uBlend", "uFlags", "uTint", "uUvTransform", "uSunDir", "uSunColor", "uAmbient", "uFogColor", "uEye", "uFog"]) {
      this.#u[name] = gl.getUniformLocation(this.#program, name);
    }
    this.#boneTexture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.#white = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.#white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array.of(200, 200, 200, 255));
  }

  /** What an object shows, or undefined (nothing known yet, or not drawn: game objects that are WMOs). */
  #describe(object: WorldObject): Described | undefined {
    const tables = this.#tables();
    if (!tables) return undefined;
    const fieldScale = new Float32Array(Uint32Array.of(object.fields.get(O.OBJECT_FIELD_SCALE_X) ?? 0x3f800000).buffer)[0] || 1;
    if (object.type === TYPE_ID.unit || object.type === TYPE_ID.player) {
      const creature = tables.creature(object.fields.get(F.UNIT_FIELD_DISPLAYID) ?? 0);
      if (!creature) return undefined;
      const skins = new Map<number, string>();
      creature.skins.forEach((skin, i) => { if (skin) skins.set(11 + i, skin); });
      let look: CharacterLook | undefined;
      const characters = this.#characters();
      let worn: Worn | undefined;
      if (object.type === TYPE_ID.player) {
        if (!characters) return undefined;
        const display = (slot: number) => {
          const entry = object.fields.get(VISIBLE_ITEM + slot * 2) ?? 0;
          return entry ? this.itemDisplay(entry) ?? 0 : 0;
        };
        worn = { slots: BODY_SLOTS.map(display), cloak: display(BACK_SLOT) };
        const bytes0 = object.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0;
        const bytes = object.fields.get(F.PLAYER_BYTES) ?? 0;
        const bytes2 = object.fields.get(F.PLAYER_BYTES_2) ?? 0;
        look = {
          race: bytes0 & 0xff, sex: (bytes0 >>> 16) & 0xff, skin: bytes & 0xff, face: (bytes >>> 8) & 0xff,
          hairStyle: (bytes >>> 16) & 0xff, hairColor: bytes >>> 24, facialHair: bytes2 & 0xff, baked: undefined,
        };
      } else if (creature.extra > 0) {
        if (!characters) return undefined;
        look = characters.npcLook(creature.extra);
        if (!look) return undefined;
        worn = characters.npcWorn(creature.extra);
      }
      if (look && characters) {
        const hair = characters.hairTexture(look);
        if (hair) skins.set(6, hair);
        if (look.baked) skins.set(1, look.baked);
        else {
          const layers = characters.skinLayers(look, worn);
          const key = `composed:${layers.map((layer) => layer.files[0]).join("|")}`;
          this.#textures.compose(key, layers);
          skins.set(1, key);
        }
      }
      return { model: creature.model, skins, scale: creature.scale * fieldScale, geosets: look && characters?.geosets(look, worn), held: this.#held(object, look, creature.extra) };
    }
    if (object.type === TYPE_ID.corpse) return this.#describeCorpse(object, tables, fieldScale);
    if (object.type === TYPE_ID.gameObject) {
      const model = tables.gameObject(object.fields.get(GAMEOBJECT_DISPLAYID) ?? 0);
      if (!model || !/\.m2$/i.test(model)) return undefined;
      return { model, skins: new Map(), scale: fieldScale, geosets: undefined, held: [] };
    }
    return undefined;
  }

  /**
   * A player's corpse: the character's body with its worn items' looks, lying in its death pose
   * (no weapons). A corpse turned to bones is not drawn yet.
   */
  #describeCorpse(object: WorldObject, tables: ModelTables, scale: number): Described | undefined {
    const characters = this.#characters();
    const creature = tables.creature(object.fields.get(CORPSE.display) ?? 0);
    // CORPSE_FLAG_BONES: what is left after the owner went back to life elsewhere (its look is gone).
    if (!characters || !creature || (object.fields.get(CORPSE.flags) ?? 0) & 0x1) return undefined;
    const bytes1 = object.fields.get(CORPSE.bytes1) ?? 0, bytes2 = object.fields.get(CORPSE.bytes2) ?? 0;
    const look: CharacterLook = {
      race: (bytes1 >>> 8) & 0xff, sex: (bytes1 >>> 16) & 0xff, skin: bytes1 >>> 24, face: bytes2 & 0xff,
      hairStyle: (bytes2 >>> 8) & 0xff, hairColor: (bytes2 >>> 16) & 0xff, facialHair: bytes2 >>> 24, baked: undefined,
    };
    const display = (slot: number) => (object.fields.get(CORPSE.items + slot) ?? 0) & 0xffffff;
    const worn: Worn = { slots: BODY_SLOTS.map(display), cloak: display(BACK_SLOT) };
    const skins = new Map<number, string>();
    const hair = characters.hairTexture(look);
    if (hair) skins.set(6, hair);
    const layers = characters.skinLayers(look, worn);
    const key = `composed:${layers.map((layer) => layer.files[0]).join("|")}`;
    this.#textures.compose(key, layers);
    skins.set(1, key);
    const held: Held[] = [];
    const add = (attach: number, item: number, kind: ItemModelKind) => {
      const model = item ? characters.itemModel(item, kind, look.race, look.sex) : undefined;
      if (model) held.push({ attach, ...model });
    };
    add(5, display(SHOULDER_SLOT - 1), "shoulderRight");
    add(6, display(SHOULDER_SLOT - 1), "shoulderLeft");
    add(11, display(HEAD_SLOT - 1), "helm");
    return { model: creature.model, skins, scale: creature.scale * scale, geosets: characters.geosets(look, worn), held };
  }

  /** The items a unit shows on its attachment points: held weapons (by sheath), shoulders, helm. */
  #held(object: WorldObject, look: CharacterLook | undefined, extra: number): Held[] {
    const characters = this.#characters();
    if (!characters) return [];
    const held: Held[] = [];
    const player = object.type === TYPE_ID.player;
    const unitSheath = this.#sheathOf(object);
    const entryAt = (slot: number) => object.fields.get(player ? VISIBLE_ITEM + (slot - 1) * 2 : F.UNIT_VIRTUAL_ITEM_SLOT_ID + HELD_SLOTS.indexOf(slot)) ?? 0;
    HELD_SLOTS.forEach((slot, index) => {
      const entry = entryAt(slot);
      const item = entry ? this.itemLook(entry) : undefined;
      if (!item?.display) return;
      const attach = heldAttachment(index as 0 | 1 | 2, item.inventoryType, item.sheath, unitSheath);
      const model = attach === undefined ? undefined : characters.itemModel(item.display, item.inventoryType === 14 ? "shield" : "weapon");
      if (attach !== undefined && model) held.push({ attach, ...model });
    });
    // Shoulders (5 right, 6 left) and the helm (11): a player's worn items, an NPC's from its extra display.
    let helm = 0, shoulder = 0;
    if (player) {
      const head = object.fields.get(VISIBLE_ITEM + (HEAD_SLOT - 1) * 2) ?? 0;
      const shoulders = object.fields.get(VISIBLE_ITEM + (SHOULDER_SLOT - 1) * 2) ?? 0;
      helm = head ? this.itemDisplay(head) ?? 0 : 0;
      shoulder = shoulders ? this.itemDisplay(shoulders) ?? 0 : 0;
    } else if (extra > 0) ({ helm, shoulder } = characters.npcHeadAndShoulders(extra));
    const add = (attach: number, display: number, kind: ItemModelKind) => {
      const model = display ? characters.itemModel(display, kind, look?.race, look?.sex) : undefined;
      if (model) held.push({ attach, ...model });
    };
    add(5, shoulder, "shoulderRight");
    add(6, shoulder, "shoulderLeft");
    if (look) add(11, helm, "helm");
    return held;
  }

  #load(path: string): void {
    const key = path.toLowerCase();
    if (this.#models.has(key)) return;
    this.#models.set(key, "pending");
    void Promise.all([this.#read(path), this.#read(skinPath(path))]).then(([bytes, skin]) => {
      if (!bytes || !skin) throw new Error("not in the client");
      const model = parseM2(bytes, skin);
      const skeleton = parseSkeleton(bytes);
      const attachments = parseAttachments(bytes);
      for (const batch of model.batches) if (batch.texture) this.#textures.request(batch.texture, true);
      const gl = this.#gl;
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const buffers: WebGLBuffer[] = [];
      const attribute = (name: string, data: ArrayBufferView, size: number, type: number, normalized: boolean) => {
        const at = gl.getAttribLocation(this.#program, name);
        const buffer = gl.createBuffer()!;
        buffers.push(buffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        if (at < 0) return;
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, type, normalized, 0, 0);
      };
      attribute("aPos", model.positions, 3, gl.FLOAT, false);
      attribute("aNormal", model.normals, 3, gl.FLOAT, false);
      attribute("aUv", model.uvs, 2, gl.FLOAT, false);
      attribute("aWeights", model.boneWeights, 4, gl.UNSIGNED_BYTE, true);
      attribute("aBones", model.boneIndices, 4, gl.UNSIGNED_BYTE, false);
      const index = gl.createBuffer()!;
      buffers.push(index);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, model.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      const [ax, ay, az, bx, by, bz] = model.bounds;
      const batches = [...model.batches].sort((a, b) => Number(a.blendMode >= 2) - Number(b.blendMode >= 2));
      const effects = parseM2Effects(bytes, skeleton.sequences);
      for (const emitter of effects.emitters) if (emitter.texture) this.#textures.request(emitter.texture, false);
      this.#models.set(key, { vao, buffers, batches, skeleton, radius: Math.max(1, Math.hypot(bx - ax, by - ay, bz - az) / 2), top: meshTop(model.positions), attachments, effects, camera: parsePortraitCamera(bytes) });
    }).catch((error: unknown) => {
      this.#models.set(key, "failed");
      this.log(`model ${path}`, error);
    });
  }

  render(objects: Iterable<WorldObject>, viewProjection: Mat4, eye: readonly number[], lighting: Lighting): void {
    const gl = this.#gl;
    const u = this.#u;
    const now = performance.now();
    const planes = frustumPlanes(viewProjection);
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(u["uViewProj"]!, false, viewProjection);
    gl.uniform3fv(u["uSunDir"]!, lighting.sunDir);
    gl.uniform3fv(u["uSunColor"]!, lighting.sunColor);
    gl.uniform3fv(u["uAmbient"]!, lighting.ambient);
    gl.uniform3fv(u["uFogColor"]!, lighting.fogColor);
    gl.uniform3fv(u["uEye"]!, eye as number[]);
    gl.uniform2fv(u["uFog"]!, lighting.fog);
    gl.uniform1i(u["uTexture"]!, 0);
    gl.uniform1i(u["uBones"]!, 1);
    gl.disable(gl.CULL_FACE);
    this.drawn = 0;
    this.#placed.clear();
    this.#frames.clear();
    for (const object of objects) {
      let state = this.#states.get(object);
      // What decides the look: the display, a player's appearance and visible items (and whether
      // their templates are known yet). A change describes the object again.
      const signature = this.#signature(object);
      if (!state || state.signature !== signature) {
        const described = this.#describe(object);
        if (!described) continue;
        state = { ...described, animation: state?.animation ?? -1, since: state?.since ?? now, signature };
        this.#states.set(object, state);
        this.#load(state.model);
        for (const skin of state.skins.values()) if (!skin.startsWith("composed:")) this.#textures.request(skin, false);
        for (const item of state.held) {
          this.#load(item.model);
          if (item.texture) this.#textures.request(item.texture, false);
        }
      }
      const model = this.#models.get(state.model.toLowerCase());
      const at = currentPosition(object, now);
      if (!model || typeof model === "string" || !at) continue;
      const radius = model.radius * state.scale;
      if (Math.hypot(at.x - eye[0]!, at.y - eye[1]!) - radius > lighting.fog[1] || !sphereVisible(planes, at.x, at.y, at.z + radius / 2, radius)) continue;
      // A creature stands on the ground the client draws (ObjectMovement.groundedZ).
      if (object.type === TYPE_ID.unit && !object.ungrounded && !object.path?.flying) at.z = groundedZ(at.z, this.floor(at.x, at.y, at.z), this.waterLevel(at.x, at.y));
      // Stand, or walk/run while moving along a path.
      const path = object.path;
      const moving = path !== undefined && now < path.start + path.duration;
      let wanted: number = ANIMATION.stand;
      const flags = object.moveFlags ?? 0;
      if (moving) {
        wanted = pathSpeed(path) > 4 ? ANIMATION.run : ANIMATION.walk;
      } else if (flags & MOVE.falling) wanted = ANIMATION.jump;
      else if (flags & MOVE.backward) wanted = ANIMATION.walkBackwards;
      else if (flags & (MOVE.forward | MOVE.strafe)) wanted = flags & MOVE.walking ? ANIMATION.walk : ANIMATION.run;
      // A dead unit (health 0) plays its death once and stays down.
      // A create block leaves zero fields out: a unit without a health field has none (it is dead).
      const dead = object.type === TYPE_ID.corpse || ((object.type === TYPE_ID.unit || object.type === TYPE_ID.player) && (object.fields.get(F.UNIT_FIELD_HEALTH) ?? 0) === 0 && object.fields.size > 0);
      if (dead) wanted = ANIMATION.death;
      // Standing: a spell kit's animation (casting); else a swing plays its attack animation once;
      // in combat the unit stands ready.
      let swingAt: number | undefined;
      const kit = !dead && wanted === ANIMATION.stand ? this.kitAnimation(object.guid) : undefined;
      if (kit) {
        const kitSequence = findSequence(model.skeleton, kit.id);
        const kitLength = model.skeleton.sequences[kitSequence]?.duration ?? 0;
        if (kitSequence >= 0 && (kit.loop || now - kit.since < kitLength)) { wanted = kit.id; swingAt = kit.since; }
      }
      if (!dead && wanted === ANIMATION.stand) {
        const kind = this.#weaponKind(object);
        const swung = this.#swings.get(object.guid);
        const attack = [ANIMATION.attackUnarmed, ANIMATION.attack1H, ANIMATION.attack2H][kind]!;
        const attackSequence = findSequence(model.skeleton, attack) >= 0 ? attack : ANIMATION.attackUnarmed;
        const attackLength = model.skeleton.sequences[findSequence(model.skeleton, attackSequence)]?.duration ?? 0;
        if (swung !== undefined && now - swung < attackLength) { wanted = attackSequence; swingAt = swung; }
        else if ((object.fields.get(F.UNIT_FIELD_FLAGS) ?? 0) & UNIT_FLAG_IN_COMBAT) {
          const ready = [ANIMATION.readyUnarmed, ANIMATION.ready1H, ANIMATION.ready2H][kind]!;
          wanted = findSequence(model.skeleton, ready) >= 0 ? ready : ANIMATION.readyUnarmed;
        }
      }
      let sequence = findSequence(model.skeleton, wanted);
      if (sequence < 0) sequence = findSequence(model.skeleton, ANIMATION.stand);
      if (sequence !== state.animation || (swingAt !== undefined && state.since < swingAt)) { state.animation = sequence; state.since = swingAt ?? now; }
      const length = model.skeleton.sequences[sequence]?.duration || 1;
      const elapsed = now - state.since;
      const animationTime = dead ? Math.min(elapsed, length - 1) : elapsed % length;
      const bones = boneMatrices(model.skeleton, sequence, animationTime);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
      const facing = (moving ? pathFacing(path, now) : undefined) ?? object.position?.facing ?? 0;
      const [c, s, k] = [Math.cos(facing), Math.sin(facing), state.scale];
      const unitMatrix = Float32Array.of(c * k, s * k, 0, 0, -s * k, c * k, 0, 0, 0, 0, k, 0, at.x, at.y, at.z, 1);
      gl.uniformMatrix4fv(u["uModel"]!, false, unitMatrix);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(model.vao);
      this.drawn++;
      this.#placed.set(object, { x: at.x, y: at.y, z: at.z, radius, top: at.z + model.top * state.scale });
      const geosets = state.geosets;
      const skins = state.skins;
      const alpha = this.unitAlpha(object.guid);
      this.#drawBatches(model, sequence, animationTime, (batch) => batch.texture ?? skins.get(batch.textureType), geosets && ((batch) => geosets(batch.geoset)), alpha);
      this.#frames.set(object.guid, { model, bones, matrix: unitMatrix, scale: state.scale });
      if (state.held.length > 0) this.#drawHeld(state.held, model, bones, unitMatrix, now, alpha);
      const marker = this.marker(object.guid);
      if (marker) this.#drawMarker(marker, model, bones, unitMatrix, eye, now);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * The unit a ray hits first (its bounding sphere, centred half its height above its feet), from
   * the objects drawn last frame; `skip` is left out (the player's own character).
   */
  pick(origin: readonly number[], direction: readonly number[], skip: bigint | undefined): bigint | undefined {
    let best: { guid: bigint; t: number } | undefined;
    for (const [object, at] of this.#placed) {
      if (object.guid === skip || object.type === TYPE_ID.gameObject || object.type === TYPE_ID.corpse) continue;
      const centre = [at.x - origin[0]!, at.y - origin[1]!, at.z + at.radius * 0.5 - origin[2]!];
      const along = centre[0]! * direction[0]! + centre[1]! * direction[1]! + centre[2]! * direction[2]!;
      if (along < 0) continue;
      const miss = centre[0]! ** 2 + centre[1]! ** 2 + centre[2]! ** 2 - along * along;
      const radius = Math.max(0.6, at.radius * 0.6);
      if (miss > radius * radius) continue;
      if (!best || along < best.t) best = { guid: object.guid, t: along };
    }
    return best?.guid;
  }

  /** Where each object was drawn last frame, and its size. */
  readonly #placed = new Map<WorldObject, Placed>();

  /** The objects drawn last frame: where they stand and the top of their model. */
  placed(): ReadonlyMap<WorldObject, Placed> {
    return this.#placed;
  }

  /**
   * The items on a unit's attachment points: each placed at its point (the point's bone as animated
   * this frame, then the point's offset), with its own stand animation, its texture as the M2's
   * texture type 2.
   */
  #drawHeld(held: Held[], body: GpuModel, bodyBones: Float32Array, unitMatrix: Mat4, now: number, alpha: number): void {
    const gl = this.#gl;
    const u = this.#u;
    for (const item of held) {
      const point = body.attachments.get(item.attach);
      const model = this.#models.get(item.model.toLowerCase());
      if (!point || !model || typeof model === "string") continue;
      const b = point.bone * 16;
      const bone = point.bone < body.skeleton.bones.length ? bodyBones.subarray(b, b + 16) : Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
      const [px, py, pz] = point.position;
      const matrix = multiply(multiply(unitMatrix, bone), Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, px, py, pz, 1));
      const sequence = findSequence(model.skeleton, ANIMATION.stand);
      const length = model.skeleton.sequences[sequence]?.duration || 1;
      const bones = boneMatrices(model.skeleton, sequence, now % length);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
      gl.activeTexture(gl.TEXTURE0);
      gl.uniformMatrix4fv(u["uModel"]!, false, matrix);
      gl.bindVertexArray(model.vao);
      this.#drawBatches(model, sequence, now % length, (batch) => batch.texture ?? (batch.textureType === 2 ? item.texture : undefined), undefined, alpha);
    }
  }

  /**
   * A quest marker over a unit (benilla-wotlk quest_markers, after the client): the marker model on
   * the body's overhead attachment point (18), at its own size whatever the unit's scale, turned
   * about the vertical to face the camera (its one bone is a cylindrical billboard), with its own
   * bobbing animation. A body without that point shows none, as in the client.
   */
  #drawMarker(path: string, body: GpuModel, bodyBones: Float32Array, unitMatrix: Mat4, eye: readonly number[], now: number): void {
    const point = body.attachments.get(18);
    if (!point) return;
    this.#load(path);
    const model = this.#models.get(path.toLowerCase());
    if (!model || typeof model === "string") return;
    const b = point.bone * 16;
    const bone = point.bone < body.skeleton.bones.length ? bodyBones.subarray(b, b + 16) : Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const at = transformPoint(multiply(unitMatrix, bone), point.position);
    const yaw = Math.atan2(eye[1]! - at[1]!, eye[0]! - at[0]!);
    const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
    const matrix = Float32Array.of(c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, at[0]!, at[1]!, at[2]!, 1);
    const gl = this.#gl;
    const u = this.#u;
    const length = model.skeleton.sequences[0]?.duration || 1;
    const bones = boneMatrices(model.skeleton, 0, now % length);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
    gl.activeTexture(gl.TEXTURE0);
    gl.uniformMatrix4fv(u["uModel"]!, false, matrix);
    gl.bindVertexArray(model.vao);
    this.#drawBatches(model, 0, now % length, (batch) => batch.texture);
  }

  /**
   * A model's batches with its bones bound and its matrix set: each batch's texture (`textureOf`;
   * undefined draws white, a texture still loading skips the batch), blend, render flags, and its
   * animated colour, transparency and texture transform at `time` of `sequence`.
   */
  #drawBatches(model: GpuModel, sequence: number, time: number, textureOf: (batch: M2Batch) => string | undefined, keep?: (batch: M2Batch) => boolean, alpha = 1): void {
    const gl = this.#gl;
    const u = this.#u;
    const globals = model.skeleton.globalSequences;
    for (const batch of model.batches) {
      if (keep && !keep(batch)) continue;
      const tint = batchTint(model.effects, batch.color, batch.transparency, sequence, time, globals);
      tint[3] *= alpha;
      if (tint[3] <= 0.002) continue;
      const file = textureOf(batch);
      const texture = file ? this.#textures.get(file) : undefined;
      if (file && !texture) { this.#skipped++; continue; }
      gl.bindTexture(gl.TEXTURE_2D, texture ?? this.#white);
      gl.uniform1i(u["uBlend"]!, batch.blendMode);
      gl.uniform1i(u["uFlags"]!, batch.flags);
      gl.uniform4fv(u["uTint"]!, tint);
      gl.uniformMatrix3fv(u["uUvTransform"]!, false, batch.uvTransform >= 0 ? uvMatrix(model.effects, batch.uvTransform, sequence, time, globals) : IDENTITY3);
      const blended = batch.blendMode >= 2 || tint[3] < 1;
      if (blended) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, batch.blendMode >= 3 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND);
      gl.depthMask(!blended && (batch.flags & 0x10) === 0);
      gl.drawElements(gl.TRIANGLES, batch.count, gl.UNSIGNED_SHORT, batch.start * 2);
    }
    gl.depthMask(true);
  }

  /** Batches left out because their texture was still loading (the portraits redraw until none are). */
  #skipped = 0;

  /**
   * A unit's portrait into the bound square framebuffer, as the client takes it (benilla-wotlk
   * portrait/mod.rs, framing.rs): its model frozen at Stand, through the camera its camera lookup
   * names first, whose diagonal field of view opens fov/√2 vertically on the square; a model without
   * one is framed at its head from the front. Under a fixed light (benilla's choice too; the
   * reference's portrait light is untraced). True once all it shows was loaded.
   */
  drawPortrait(object: WorldObject): boolean {
    const signature = this.#signature(object);
    let state = this.#states.get(object);
    if (!state || state.signature !== signature) {
      const described = this.#describe(object);
      if (!described) return false;
      state = { ...described, animation: -1, since: performance.now(), signature };
      this.#states.set(object, state);
      this.#load(state.model);
      for (const skin of state.skins.values()) if (!skin.startsWith("composed:")) this.#textures.request(skin, false);
      for (const item of state.held) { this.#load(item.model); if (item.texture) this.#textures.request(item.texture, false); }
    }
    const model = this.#models.get(state.model.toLowerCase());
    if (!model || typeof model === "string") return false;
    const camera = model.camera;
    const top = model.top;
    const eye = camera?.position ?? [top * 0.9, 0, top * 0.85];
    const target = camera?.target ?? [0, 0, top * 0.85];
    const fovy = (camera?.fov ?? 0.5) / Math.SQRT2;
    // Flipped vertically: the framebuffer's rows run bottom-up, the interface's top-down.
    const flip = Float32Array.of(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const viewProjection = multiply(flip, multiply(perspective(fovy, 1, Math.max(0.01, camera?.near ?? 0.1), Math.max(10, camera?.far ?? 100)), lookAt(eye, target, [0, 0, 1])));
    const gl = this.#gl;
    const u = this.#u;
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(u["uViewProj"]!, false, viewProjection);
    gl.uniform3fv(u["uSunDir"]!, [-0.75, 0.25, -0.6]);
    gl.uniform3fv(u["uSunColor"]!, [0.75, 0.75, 0.72]);
    gl.uniform3fv(u["uAmbient"]!, [0.45, 0.45, 0.48]);
    gl.uniform3fv(u["uFogColor"]!, [0, 0, 0]);
    gl.uniform3fv(u["uEye"]!, eye);
    gl.uniform2fv(u["uFog"]!, [1000, 2000]);
    gl.uniform1i(u["uTexture"]!, 0);
    gl.uniform1i(u["uBones"]!, 1);
    const stand = findSequence(model.skeleton, ANIMATION.stand);
    const bones = boneMatrices(model.skeleton, stand, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
    gl.activeTexture(gl.TEXTURE0);
    gl.uniformMatrix4fv(u["uModel"]!, false, IDENTITY4);
    gl.bindVertexArray(model.vao);
    this.#skipped = 0;
    const geosets = state.geosets;
    const skins = state.skins;
    this.#drawBatches(model, stand, 0, (batch) => batch.texture ?? skins.get(batch.textureType), geosets && ((batch) => geosets(batch.geoset)));
    if (state.held.length > 0) this.#drawHeld(state.held, model, bones, IDENTITY4, 0, 1);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    const pending = state.held.some((item) => { const m = this.#models.get(item.model.toLowerCase()); return m === "pending" || m === undefined; });
    return this.#skipped === 0 && !pending;
  }

  /** Each unit's frame drawn this frame. */
  readonly #frames = new Map<bigint, Frame>();

  /**
   * Where a unit's attachment point is this frame: the unit's place, facing and scale, the point's
   * bone as posed, then the point's offset. Undefined for a unit not drawn, or a body without it.
   */
  attachmentMatrix(guid: bigint, id: number): Mat4 | undefined {
    const frame = this.#frames.get(guid);
    const point = frame?.model.attachments.get(id);
    if (!frame || !point) return undefined;
    const b = point.bone * 16;
    const bone = point.bone < frame.model.skeleton.bones.length ? frame.bones.subarray(b, b + 16) : IDENTITY4;
    const [px, py, pz] = point.position;
    return multiply(multiply(frame.matrix, bone), Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, px, py, pz, 1));
  }

  /** A unit's place, facing and scale as drawn this frame, and the top of its model above its feet. */
  unitFrame(guid: bigint): { matrix: Mat4; scale: number; top: number } | undefined {
    const frame = this.#frames.get(guid);
    return frame && { matrix: frame.matrix, scale: frame.scale, top: frame.model.top * frame.scale };
  }

  /** An effect model's animations, emitters and points, once loaded (it is asked for here). */
  effectModel(path: string): EffectModel | undefined {
    this.#load(path);
    const model = this.#models.get(path.toLowerCase());
    return !model || typeof model === "string" ? undefined : model;
  }

  /**
   * Draws an effect model at `matrix`, posed at `time` of sequence `sequence` (with this frame's
   * light, after `render`); its bones, for its emitters, or undefined while it loads.
   */
  drawEffect(path: string, matrix: Mat4, sequence: number, time: number): Float32Array | undefined {
    const model = this.#models.get(path.toLowerCase());
    if (!model || typeof model === "string") return undefined;
    const gl = this.#gl;
    const bones = boneMatrices(model.skeleton, sequence, time);
    gl.useProgram(this.#program);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
    gl.activeTexture(gl.TEXTURE0);
    gl.uniformMatrix4fv(this.#u["uModel"]!, false, matrix);
    gl.bindVertexArray(model.vao);
    gl.disable(gl.CULL_FACE);
    if (model.batches.length > 0) this.#drawBatches(model, sequence, time, (batch) => batch.texture);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    return bones;
  }

  /** What decides a unit's look (its display, appearance, worn and held items): a change redraws its portrait. */
  lookSignature(object: WorldObject): string {
    return this.#signature(object);
  }

  #signature(object: WorldObject): string {
    const parts = [object.fields.get(F.UNIT_FIELD_DISPLAYID) ?? 0, this.#tables() ? 1 : 0, this.#characters() ? 1 : 0];
    // What the held items depend on: the sheath state and the held entries (and whether their looks are loaded).
    parts.push(this.#sheathOf(object));
    for (let i = 0; i < 3; i++) {
      const entry = object.type === TYPE_ID.player ? object.fields.get(VISIBLE_ITEM + (HELD_SLOTS[i]! - 1) * 2) ?? 0 : object.fields.get(F.UNIT_VIRTUAL_ITEM_SLOT_ID + i) ?? 0;
      parts.push(entry, entry ? this.itemLook(entry)?.display ?? -1 : 0);
    }
    if (object.type === TYPE_ID.corpse) for (let field = CORPSE.display; field <= CORPSE.flags; field++) parts.push(object.fields.get(field) ?? 0);
    if (object.type === TYPE_ID.player) {
      parts.push(object.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0, object.fields.get(F.PLAYER_BYTES) ?? 0, object.fields.get(F.PLAYER_BYTES_2) ?? 0);
      for (const slot of [...BODY_SLOTS, BACK_SLOT]) {
        const entry = object.fields.get(VISIBLE_ITEM + slot * 2) ?? 0;
        parts.push(entry, entry ? this.itemDisplay(entry) ?? -1 : 0);
      }
    }
    return parts.join(",");
  }

  dispose(): void {
    const gl = this.#gl;
    for (const model of this.#models.values()) {
      if (typeof model === "string") continue;
      gl.deleteVertexArray(model.vao);
      for (const buffer of model.buffers) gl.deleteBuffer(buffer);
    }
    this.#models.clear();
    gl.deleteProgram(this.#program);
    gl.deleteTexture(this.#boneTexture);
    gl.deleteTexture(this.#white);
  }
}

/** The highest vertex of a mesh (x, y, z triples). */
function meshTop(positions: Float32Array): number {
  let top = 0;
  for (let i = 2; i < positions.length; i += 3) top = Math.max(top, positions[i]!);
  return top;
}
