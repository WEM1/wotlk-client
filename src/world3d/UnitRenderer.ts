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
import { currentPosition, groundedZ, ownMovement, pathFacing, pathSpeed } from "../world/ObjectMovement.ts";
import { TYPE_ID, type WorldObject } from "../world/WorldState.ts";
import { parseM2, parseM2Collision, skinPath, type M2Batch, type M2Collision } from "./M2.ts";
import { animFilePath, boneMatrices, findSequence, loadAnimFile, needsAnimFile, parseAttachments, parsePortraitCamera, parseSkeleton, type Attachment, type M2Camera, type Skeleton } from "./M2Animation.ts";
import { batchDistance, blendedOrder, type BlendedQueue } from "./BatchOrder.ts";
import { batchTint, IDENTITY3, parseM2Effects, uvMatrix, type M2Effects } from "./M2Effects.ts";
import { frustumPlanes, invert, lookAt, multiply, perspective, sphereVisible, transformPoint, type Mat4 } from "./Matrix.ts";
import { segmentHit } from "./WmoRenderer.ts";
import { link, type Lighting } from "./TerrainRenderer.ts";
import type { WorldTextures } from "./WorldTextures.ts";

const GAMEOBJECT_DISPLAYID = 0x08;
/** GAMEOBJECT_BYTES_1: byte 0 the state (0 ACTIVE: open, 1 READY: closed, 2 destroyed). */
const GAMEOBJECT_BYTES_1 = 0x11;
/** A game object state's rest pose (AnimationData ids): Opened, Closed, Destroyed. */
const GO_REST: Record<number, number> = { 0: 149, 1: 147, 2: 151 };
/** The motion of a state change, "from>to": Open, Close, Rebuild, Destroy. */
const GO_MOTION = new Map<string, number>([["1>0", 148], ["0>1", 146], ["2>1", 152], ["1>2", 150]]);

/**
 * Whether a game object's collision mesh stands in the way: a door or a button (GAMEOBJECT_BYTES_1
 * byte 1, types 0 and 1) only while closed (state 1, READY), since its static hull does not swing with
 * the mesh; any other type always (benilla-wotlk go_anim.rs collision_follows_state).
 */
function gameObjectSolid(object: WorldObject): boolean {
  const bytes = object.fields.get(GAMEOBJECT_BYTES_1) ?? 0;
  const type = (bytes >>> 8) & 0xff;
  return !(type === 0 || type === 1) || (bytes & 0xff) === 1;
}

/**
 * What a game object plays when its model lacks the animation (Wow.exe 0x70d224, for 146..149;
 * `owns` is 0x825ee0): the id to play, and whether to hold its frame 0 (the motion armed at rate 0,
 * 0x70d2a0 / 0x70d43f: the pose a motion starts from stands in for the missing rest pose).
 */
export function remapGameObjectAnimation(id: number, owns: (id: number) => boolean): [number, boolean] {
  if (owns(id)) return [id, false];
  switch (id) {
    case 146: return owns(148) ? [146, false] : [147, false];
    case 147: return owns(146) ? [147, false] : owns(148) ? [148, true] : [0, false];
    case 148: return owns(146) ? [148, false] : owns(150) ? [150, false] : [149, false];
    case 149: return owns(148) ? [149, false] : owns(146) ? [146, true] : [151, false];
    default: return [id, false];
  }
}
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
/** PLAYER_FLAGS: the helm and the cloak hidden (ShowingHelm / ShowingCloak, Wow.exe 0x51bfd0 / 0x51c040). */
const PLAYER_FLAG_HIDE_HELM = 0x400, PLAYER_FLAG_HIDE_CLOAK = 0x800;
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

export { blendedOrder } from "./BatchOrder.ts";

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
uniform vec3 uLightDir[4], uLightColor[4];
uniform int uLightCount;
uniform vec2 uFog;
out vec4 color;
void main() {
  vec4 t = texture(uTexture, vUv) * uTint;
  if (uBlend == 1 && t.a < 224.0 / 255.0 * uTint.a) discard;
  vec3 n = normalize(vNormal);
  vec3 direct = uSunColor * max(dot(n, -uSunDir), 0.0);
  for (int i = 0; i < 4; i++) if (i < uLightCount) direct += uLightColor[i] * max(dot(n, -uLightDir[i]), 0.0);
  vec3 light = (uFlags & 1) != 0 ? vec3(1.0) : min(uAmbient + direct, vec3(1.0));
  vec3 c = t.rgb * light;
  float d = distance(vPos, uEye);
  float fog = (uFlags & 2) != 0 ? 0.0 : clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  color = vec4(mix(c, uBlend >= 3 ? vec3(0.0) : uFogColor, fog), uBlend >= 2 || uTint.a < 1.0 ? t.a : 1.0);
}`;

interface GpuModel {
  /** The model's file and bytes: an animation's keys in an .anim file are read against them. */
  path: string;
  bytes: Uint8Array;
  /** Sequences whose .anim file is being read (or could not be). */
  animFiles: Set<number>;
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  batches: M2Batch[];
  skeleton: Skeleton;
  radius: number;
  /** The top of the model's mesh above its origin (unscaled, in its rest pose): the bounding box can reach far higher. */
  top: number;
  /** The mesh as the pick needs it (skinned on the CPU there), and its rest pose's reach from the origin. */
  mesh: { positions: Float32Array; boneIndices: Uint8Array; boneWeights: Uint8Array; indices: Uint16Array; reach: number };
  /** The model's attachment points by id (hands, shoulders, helm, sheaths). */
  attachments: Map<number, Attachment>;
  /** Animated colours, transparencies and texture transforms; particle emitters. */
  effects: M2Effects;
  /** The camera the model's portraits are taken through, if it has one. */
  camera: M2Camera | undefined;
}

/** An effect model as the spell visuals need it: its animations, emitters and attachment points. */
export interface EffectModel { skeleton: Skeleton; effects: M2Effects; attachments: ReadonlyMap<number, Attachment>; bytes: Uint8Array }

/** Where a unit was drawn this frame, for what rides on it (spell effects): its model, pose and place. */
interface Frame {
  model: GpuModel; bones: Float32Array; matrix: Mat4; scale: number;
  sequence: number; time: number; keep: ((batch: M2Batch) => boolean) | undefined; alpha: number;
  /** A game object: the camera meets its collision mesh (UnitRenderer.segment). */
  solid: boolean;
}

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

/**
 * The seat a passenger rides (VehicleSeat.dbc through the vehicle's Vehicle.dbc record): the vehicle,
 * the seat's attachment on the vehicle model (an index into SEAT_ATTACHMENTS), its offset there, the
 * rider's yaw, pitch and roll, the rider's own attachment point that sits on the seat, the rider's
 * facing on the vehicle, and its ride animation (start, loop) when the seat animates its rider.
 */
export interface Seat {
  vehicle: bigint; attachment: number; offset: readonly [number, number, number];
  yaw: number; pitch: number; roll: number; passengerAttachment: number; facing: number;
  rideAnimation: readonly [number, number] | undefined;
}

/** The vehicle model's attachment point by VehicleSeat.attachmentID (Wow.exe 0xa2d3f0, 22 entries). */
const SEAT_ATTACHMENTS = [20, 34, 19, 21, 22, 17, 23, 24, 25, 15, 16, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 0];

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
  /** An emote's animation (Emotes.dbc field 2), for an NPC's emote state. */
  emoteAnimation: (emote: number) => number | undefined = () => undefined;
  /** Each unit's stand state as last seen, the one before, and since when (the transitions). */
  readonly #stands = new WeakMap<WorldObject, { state: number; previous: number; since: number }>();
  /** The floor under a body at a height (WorldView.groundAt), and the water's surface there. */
  floor: (x: number, y: number, z: number) => number | undefined = () => undefined;
  waterLevel: (x: number, y: number) => number | undefined = () => undefined;
  /** Where a unit stands when something else places it (a glue scene's attachment point), instead of its position. */
  placement: (object: WorldObject) => Mat4 | undefined = () => undefined;
  /** The seat a unit rides on a vehicle, if it rides one. */
  seat: (object: WorldObject) => Seat | undefined = () => undefined;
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
    for (const name of ["uViewProj", "uModel", "uBones", "uTexture", "uBlend", "uFlags", "uTint", "uUvTransform", "uSunDir", "uSunColor", "uAmbient", "uFogColor", "uEye", "uFog", "uLightDir", "uLightColor", "uLightCount"]) {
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
        // A hidden cloak (PLAYER_FLAGS 0x800, ShowCloak) is not drawn.
        const hideCloak = ((object.fields.get(F.PLAYER_FLAGS) ?? 0) & PLAYER_FLAG_HIDE_CLOAK) !== 0;
        worn = { slots: BODY_SLOTS.map(display), cloak: hideCloak ? 0 : display(BACK_SLOT) };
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
        const cape = worn?.cloak ? characters.capeTexture(worn.cloak) : undefined;
        if (cape) skins.set(2, cape);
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
    const cape = worn.cloak ? characters.capeTexture(worn.cloak) : undefined;
    if (cape) skins.set(2, cape);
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
      // A hidden helm (PLAYER_FLAGS 0x400, ShowHelm) is not drawn.
      helm = head && ((object.fields.get(F.PLAYER_FLAGS) ?? 0) & PLAYER_FLAG_HIDE_HELM) === 0 ? this.itemDisplay(head) ?? 0 : 0;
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

  /** Reads a sequence's .anim file into the model's skeleton (once; a missing file stays missing). */
  #readAnim(model: GpuModel, sequence: number): void {
    if (model.animFiles.has(sequence)) return;
    model.animFiles.add(sequence);
    const file = animFilePath(model.path, model.skeleton, sequence);
    if (!file) return;
    void this.#read(file).then((anim) => {
      if (anim) loadAnimFile(model.skeleton, model.bytes, sequence, anim);
    }).catch((error: unknown) => this.log(`animation ${file}`, error));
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
      this.#models.set(key, { path, bytes, animFiles: new Set(), vao, buffers, batches, skeleton, radius: Math.max(1, Math.hypot(bx - ax, by - ay, bz - az) / 2), top: meshTop(model.positions), mesh: { positions: model.positions, boneIndices: model.boneIndices, boneWeights: model.boneWeights, indices: model.indices, reach: meshReach(model.positions) }, attachments, effects, camera: parsePortraitCamera(bytes) });
    }).catch((error: unknown) => {
      this.#models.set(key, "failed");
      this.log(`model ${path}`, error);
    });
  }

  /** The frame's shared list for blended batches (WorldView); without one each model sorts its own. */
  queue: BlendedQueue | undefined;
  /** The bones last put into the bone texture by a queued draw (any other upload clears it). */
  #uploaded: Float32Array | undefined;

  #uploadBones(bones: Float32Array, count: number): void {
    if (this.#uploaded === bones) return;
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, count * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
      this.#uploaded = undefined;
    gl.activeTexture(gl.TEXTURE0);
    this.#uploaded = bones;
  }

  /** The eye and view of the last render (or portrait): the blended batches sort by them. */
  #eye: readonly number[] = [0, 0, 0];
  #viewProjection: Mat4 = IDENTITY4;

  render(objects: Iterable<WorldObject>, viewProjection: Mat4, eye: readonly number[], lighting: Lighting): void {
    const gl = this.#gl;
    const u = this.#u;
    this.#eye = eye;
    this.#viewProjection = viewProjection;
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
    const extra = lighting.lights ?? [];
    gl.uniform1i(u["uLightCount"]!, Math.min(4, extra.length));
    if (extra.length > 0) {
      const dirs = new Float32Array(12), colors = new Float32Array(12);
      extra.slice(0, 4).forEach((light, i) => { dirs.set(light.direction, i * 3); colors.set(light.color, i * 3); });
      gl.uniform3fv(u["uLightDir"]!, dirs);
      gl.uniform3fv(u["uLightColor"]!, colors);
    }
    gl.uniform1i(u["uTexture"]!, 0);
    gl.uniform1i(u["uBones"]!, 1);
    gl.disable(gl.CULL_FACE);
    this.drawn = 0;
    this.#placed.clear();
    this.#frames.clear();
    // Passengers after their vehicles: a seat hangs from the vehicle as drawn this frame.
    const ordered = [...objects].sort((a, b) => Number(this.seat(a) !== undefined) - Number(this.seat(b) !== undefined));
    for (const object of ordered) {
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
      if (!model || typeof model === "string") continue;
      const seat = this.seat(object);
      const seated = seat ? this.#seatMatrix(seat, model, state.scale) : undefined;
      const at = seated ? { x: seated[12]!, y: seated[13]!, z: seated[14]! } : currentPosition(object, now);
      if (!at) continue;
      const radius = model.radius * state.scale;
      if (Math.hypot(at.x - eye[0]!, at.y - eye[1]!) - radius > lighting.fog[1] || !sphereVisible(planes, at.x, at.y, at.z + radius / 2, radius)) continue;
      // A creature stands on the ground the client draws (ObjectMovement.groundedZ).
      // Kept while the unit stands where it stood: the same place gives the same ground.
      if (!seated && object.type === TYPE_ID.unit && !object.ungrounded && !object.path?.flying) {
        const kept = this.#grounded.get(object);
        const version = this.groundVersion();
        if (kept && kept.version === version && kept.x === at.x && kept.y === at.y && kept.z === at.z) at.z = kept.ground;
        else {
          const ground = groundedZ(at.z, this.floor(at.x, at.y, at.z), this.waterLevel(at.x, at.y));
          this.#grounded.set(object, { x: at.x, y: at.y, z: at.z, ground, version });
          at.z = ground;
        }
      }
      // A game object (a door, a button, a chest): its state's pose, or the motion into it.
      const goPose = object.type === TYPE_ID.gameObject ? this.#gameObjectPose(object, model.skeleton, now) : undefined;
      // Stand, or walk/run while moving along a path.
      const path = object.path;
      const moving = path !== undefined && now < path.start + path.duration;
      let wanted: number = ANIMATION.stand;
      const flags = ownMovement(object.moveFlags ?? 0);
      if (moving) {
        wanted = pathSpeed(path) > 4 ? ANIMATION.run : ANIMATION.walk;
      } else if (flags & MOVE.falling) wanted = ANIMATION.jump;
      else if (flags & MOVE.backward) wanted = ANIMATION.walkBackwards;
      else if (flags & (MOVE.forward | MOVE.strafe)) wanted = flags & MOVE.walking ? ANIMATION.walk : ANIMATION.run;
      // A dead unit (health 0) plays its death once and stays down.
      // A create block leaves zero fields out: a unit without a health field has none (it is dead).
      const dead = object.type === TYPE_ID.corpse || ((object.type === TYPE_ID.unit || object.type === TYPE_ID.player) && (object.fields.get(F.UNIT_FIELD_HEALTH) ?? 0) === 0 && object.fields.size > 0);
      if (dead) wanted = ANIMATION.death;
      if (goPose) wanted = goPose.id;
      // Standing: a spell kit's animation (casting); else a swing plays its attack animation once;
      // in combat the unit stands ready.
      let swingAt: number | undefined;
      // A held kit animation (an aura's state, a channel) plays over walking too: Bone Storm's whirl
      // goes on while the boss charges.
      const kitNow = dead ? undefined : this.kitAnimation(object.guid);
      const kit = kitNow && (wanted === ANIMATION.stand || kitNow.loop) ? kitNow : undefined;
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
      // Then the stand state (UNIT_FIELD_BYTES_1 byte 0), and after it an NPC's emote state
      // (UNIT_NPC_EMOTESTATE through Emotes.dbc), as the client's animation chain orders them
      // (Wow.exe 0x724500: 0x71e1f0, then 0x7171c0).
      const standState = (object.fields.get(F.UNIT_FIELD_BYTES_1) ?? 0) & 0xff;
      let stand = this.#stands.get(object);
      if (!stand) this.#stands.set(object, (stand = { state: standState, previous: standState, since: now }));
      else if (stand.state !== standState) { stand.previous = stand.state; stand.state = standState; stand.since = now; }
      if (!dead && wanted === ANIMATION.stand) {
        const { transition, loop } = standStateAnimation(stand.state, stand.previous);
        const transitionSequence = transition === undefined ? -1 : findSequence(model.skeleton, transition);
        const transitionLength = model.skeleton.sequences[transitionSequence]?.duration ?? 0;
        if (transitionSequence >= 0 && now - stand.since < transitionLength) { wanted = transition!; swingAt = stand.since; }
        else if (loop !== undefined) wanted = loop;
        else if (stand.state === 0) {
          const emote = this.emoteAnimation(object.fields.get(F.UNIT_NPC_EMOTESTATE) ?? 0);
          if (emote !== undefined && emote > 0 && emote < 0x1fa) wanted = emote;
        }
      }
      // A seat that animates its rider: its ride loop, else its start (Wow.exe 0x747b20; 506 is none).
      if (seated && !dead && seat?.rideAnimation) {
        const [startAnimation, loopAnimation] = seat.rideAnimation;
        const ride = loopAnimation >= 0 && loopAnimation !== 506 ? loopAnimation : startAnimation;
        if (ride >= 0 && ride !== 506 && findSequence(model.skeleton, ride) >= 0) wanted = ride;
      }
      let sequence = findSequence(model.skeleton, wanted);
      if (sequence < 0) sequence = findSequence(model.skeleton, ANIMATION.stand);
      // Keys in an .anim file: read it once; until then the unit stands.
      if (sequence >= 0 && needsAnimFile(model.skeleton, sequence)) {
        this.#readAnim(model, sequence);
        sequence = findSequence(model.skeleton, ANIMATION.stand);
      }
      if (sequence !== state.animation || (swingAt !== undefined && state.since < swingAt)) { state.animation = sequence; state.since = swingAt ?? now; }
      const length = model.skeleton.sequences[sequence]?.duration || 1;
      const elapsed = now - state.since;
      const animationTime = goPose?.frozen ? 0 : goPose?.once ? Math.min(elapsed, length - 1) : dead ? Math.min(elapsed, length - 1) : elapsed % length;
      const bones = boneMatrices(model.skeleton, sequence, animationTime);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
      this.#uploaded = undefined;
      const facing = (moving ? pathFacing(path, now) : undefined) ?? object.position?.facing ?? 0;
      const [c, s, k] = [Math.cos(facing), Math.sin(facing), state.scale];
      const placed = this.placement(object);
      const local = Float32Array.of(c * k, s * k, 0, 0, -s * k, c * k, 0, 0, 0, 0, k, 0, at.x, at.y, at.z, 1);
      const unitMatrix = seated ?? (placed ? multiply(placed, Float32Array.of(c * k, s * k, 0, 0, -s * k, c * k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1)) : local);
      gl.uniformMatrix4fv(u["uModel"]!, false, unitMatrix);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(model.vao);
      this.drawn++;
      this.#placed.set(object, { x: at.x, y: at.y, z: at.z, radius, top: at.z + model.top * state.scale });
      const geosets = state.geosets;
      const skins = state.skins;
      const alpha = this.unitAlpha(object.guid);
      this.#drawBatches(model, sequence, animationTime, (batch) => batch.texture ?? skins.get(batch.textureType), geosets && ((batch) => geosets(batch.geoset)), alpha, { bones, matrix: unitMatrix });
      this.#frames.set(object.guid, { model, bones, matrix: unitMatrix, scale: state.scale, sequence, time: animationTime, keep: geosets && ((batch) => geosets(batch.geoset)), alpha, solid: object.type === TYPE_ID.gameObject && gameObjectSolid(object) });
      if (state.held.length > 0) this.#drawHeld(state.held, model, bones, unitMatrix, now, alpha);
      const marker = this.marker(object.guid);
      if (marker) this.#drawMarker(marker, model, bones, unitMatrix, eye, now);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * The unit a ray hits first, as the client's CGWorldFrame::FindClosestModel (Wow.exe 0x4f9550)
   * finds it through the M2 scene (0x81df10): the ray against the triangles of each model as drawn
   * this frame (0x81daf0): only a submesh's first material layer, not skin flag 0x8, a shown geoset,
   * and a positive alpha (the model's alpha x the batch's colour and transparency); its vertices
   * skinned with the frame's bones (0x81d9c0 / 0x81d830 / 0x81d680), then the triangles tested
   * (0x81d510). A sphere around the mesh's reach skips the units the ray passes far from.
   * `skip` is left out (the player's own character). Not built: the world in front (0x4f9930 asks
   * CWorld::Intersect first, so a wall hides what is behind it), game objects.
   */
  /**
   * Where a segment (world space) first meets a drawn game object's collision mesh (the M2's
   * collision triangles), as a fraction 0..1 of the way; undefined when it meets none. The camera's
   * pull-in: the client's camera collides with game objects as with buildings and doodads
   * (benilla-wotlk collision.rs, the camera collider's layers), so a door frame between the camera and
   * the character brings the camera in front of it (Marrowgar's entrance door, 201857, did not).
   * The objects drawn in the last frame.
   */
  segment(from: readonly number[], to: readonly number[]): number | undefined {
    let best: number | undefined;
    for (const frame of this.#frames.values()) {
      if (!frame.solid) continue;
      let collision = this.#collisions.get(frame.model);
      if (collision === undefined) this.#collisions.set(frame.model, (collision = parseM2Collision(frame.model.bytes) ?? null));
      if (!collision) continue;
      const inverse = invert(frame.matrix);
      if (!inverse) continue;
      const origin = transformPoint(inverse, from), end = transformPoint(inverse, to);
      const b = collision.bounds;
      if (Math.max(origin[0]!, end[0]!) < b[0] || Math.min(origin[0]!, end[0]!) > b[3] || Math.max(origin[1]!, end[1]!) < b[1] || Math.min(origin[1]!, end[1]!) > b[4] || Math.max(origin[2]!, end[2]!) < b[2] || Math.min(origin[2]!, end[2]!) > b[5]) continue;
      const t = segmentHit(collision.positions, collision.indices, undefined, origin, [end[0]! - origin[0]!, end[1]! - origin[1]!, end[2]! - origin[2]!]);
      if (t !== undefined && (best === undefined || t < best)) best = t;
    }
    return best;
  }

  /**
   * A game object's animation from its state (GAMEOBJECT_BYTES_1 byte 0; absent is 0), after
   * benilla-wotlk go_anim.rs (traced from 1.12) with the missing-sequence remap read in 3.3.5 at
   * 0x70d224 (jump table 0x70d4f8, "has sequence" 0x825ee0). A state holds its rest pose: 0 ACTIVE
   * Opened (149), 1 READY Closed (147), 2 Destroyed (151); a change plays its motion once onto it
   * (1→0 Open 148, 0→1 Close 146, 1→2 Destroy 150, 2→1 Rebuild 152); first sight shows the rest pose
   * without a swing. A model lacking the id takes the remap; a "frozen" leg holds frame 0 of a
   * motion as the pose it starts from. Marrowgar's open entrance door (201857) was drawn shut.
   * Not built: GAMEOBJECT_ANIMPROGRESS, the Spawn / Despawn / Custom one-shots, the AnimationData
   * fallback chain for ids the remap keeps.
   */
  #gameObjectPose(object: WorldObject, skeleton: Skeleton, now: number): { id: number; frozen: boolean; once: boolean } | undefined {
    const state = (object.fields.get(GAMEOBJECT_BYTES_1) ?? 0) & 0xff;
    let record = this.#goStates.get(object);
    if (!record) this.#goStates.set(object, (record = { shown: state, motion: undefined }));
    if (record.shown !== state) {
      const motion = GO_MOTION.get(`${record.shown}>${state}`);
      record.motion = motion === undefined ? undefined : { id: motion, since: now };
      record.shown = state;
    }
    const owns = (id: number) => skeleton.sequences.some((sequence) => sequence.id === id);
    if (record.motion) {
      const sequence = findSequence(skeleton, record.motion.id);
      const length = skeleton.sequences[sequence]?.duration ?? 0;
      if (sequence >= 0 && now - record.motion.since < length) return { id: record.motion.id, frozen: false, once: true };
      record.motion = undefined;
    }
    const rest = GO_REST[state];
    if (rest === undefined) return undefined;
    const [id, frozen] = remapGameObjectAnimation(rest, owns);
    return { id, frozen, once: false };
  }

  readonly #goStates = new WeakMap<WorldObject, { shown: number; motion: { id: number; since: number } | undefined }>();

  /** Game objects' collision meshes by model, read once (null: the model has none). */
  readonly #collisions = new WeakMap<GpuModel, M2Collision | null>();

  pick(origin: readonly number[], direction: readonly number[], skip: bigint | undefined, usable?: (guid: bigint) => boolean): bigint | undefined {
    let best: { guid: bigint; t: number } | undefined;
    for (const [object] of this.#placed) {
      if (object.guid === skip || object.type === TYPE_ID.corpse) continue;
      if (object.type === TYPE_ID.gameObject && !usable?.(object.guid)) continue;
      const frame = this.#frames.get(object.guid);
      if (!frame) continue;
      const m = frame.matrix;
      // A sphere at the model's origin with its rest pose's reach, doubled for the animations.
      const reach = frame.model.mesh.reach * frame.scale * 2 + 1;
      const centre = [m[12]! - origin[0]!, m[13]! - origin[1]!, m[14]! - origin[2]!];
      const along = centre[0]! * direction[0]! + centre[1]! * direction[1]! + centre[2]! * direction[2]!;
      if (along + reach < 0) continue;
      if (centre[0]! ** 2 + centre[1]! ** 2 + centre[2]! ** 2 - along * along > reach * reach) continue;
      const t = rayModel(frame, origin, direction, best?.t ?? Infinity);
      if (t !== undefined && (!best || t < best.t)) best = { guid: object.guid, t };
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
      this.#uploaded = undefined;
      gl.activeTexture(gl.TEXTURE0);
      gl.uniformMatrix4fv(u["uModel"]!, false, matrix);
      gl.bindVertexArray(model.vao);
      this.#drawBatches(model, sequence, now % length, (batch) => batch.texture ?? (batch.textureType === 2 ? item.texture : undefined), undefined, alpha, { bones, matrix });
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
      this.#uploaded = undefined;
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
  #drawBatches(model: GpuModel, sequence: number, time: number, textureOf: (batch: M2Batch) => string | undefined, keep?: (batch: M2Batch) => boolean, alpha = 1,
    place?: { bones: Float32Array; matrix: Mat4 }): void {
    const gl = this.#gl;
    const u = this.#u;
    const globals = model.skeleton.globalSequences;
    // The opaque batches first (in the skin's order), then the blended ones in the client's order:
    // into the frame's shared list when there is one, else sorted here.
    let batches: readonly M2Batch[] = model.batches;
    const queue = place ? this.queue : undefined;
    if (place && !queue) {
      const opaque = model.batches.filter((batch) => batch.blendMode < 2);
      const blended = model.batches.filter((batch) => batch.blendMode >= 2);
      if (blended.length > 1) batches = [...opaque, ...blendedOrder(blended, place.bones, place.matrix, this.#eye, this.#viewProjection)];
    }
    const modelDistance = place ? (place.matrix[12]! - this.#eye[0]!) ** 2 + (place.matrix[13]! - this.#eye[1]!) ** 2 + (place.matrix[14]! - this.#eye[2]!) ** 2 : 0;
    batches.forEach((batch, index) => {
      if (keep && !keep(batch)) return;
      const tint = batchTint(model.effects, batch.color, batch.transparency, sequence, time, globals);
      tint[3] *= alpha;
      if (tint[3] <= 0.002) return;
      const file = textureOf(batch);
      const texture = file ? this.#textures.get(file) : undefined;
      if (file && !texture) { this.#skipped++; return; }
      const uv = batch.uvTransform >= 0 ? uvMatrix(model.effects, batch.uvTransform, sequence, time, globals) : IDENTITY3;
      if (queue && place && batch.blendMode >= 2) {
        const { vao } = model, { bones, matrix } = place, count = model.skeleton.bones.length;
        queue.push(batch, index, modelDistance, batchDistance(batch, bones, matrix, this.#eye, this.#viewProjection), () => {
          gl.useProgram(this.#program);
          gl.bindVertexArray(vao);
          this.#uploadBones(bones, count);
          gl.uniformMatrix4fv(u["uModel"]!, false, matrix);
          this.#drawBatch(batch, texture, tint, uv);
        });
        return;
      }
      this.#drawBatch(batch, texture, tint, uv);
    });
    gl.depthMask(true);
  }

  /** One batch with its model's buffers, bones and place bound. */
  #drawBatch(batch: M2Batch, texture: WebGLTexture | undefined, tint: readonly number[], uv: Float32Array): void {
    const gl = this.#gl;
    const u = this.#u;
    gl.bindTexture(gl.TEXTURE_2D, texture ?? this.#white);
    gl.uniform1i(u["uBlend"]!, batch.blendMode);
    gl.uniform1i(u["uFlags"]!, batch.flags);
    gl.uniform4fv(u["uTint"]!, tint as number[]);
    gl.uniformMatrix3fv(u["uUvTransform"]!, false, uv);
    const blended = batch.blendMode >= 2 || tint[3]! < 1;
    if (blended) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, batch.blendMode >= 3 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND);
    gl.depthMask(!blended && (batch.flags & 0x10) === 0);
    gl.drawElements(gl.TRIANGLES, batch.count, gl.UNSIGNED_SHORT, batch.start * 2);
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
    gl.uniform1i(u["uLightCount"]!, 0);
    gl.uniform1i(u["uTexture"]!, 0);
    gl.uniform1i(u["uBones"]!, 1);
    const stand = findSequence(model.skeleton, ANIMATION.stand);
    const bones = boneMatrices(model.skeleton, stand, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.#boneTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, Math.max(1, model.skeleton.bones.length * 4), 1, 0, gl.RGBA, gl.FLOAT, bones.length ? bones : new Float32Array(4));
      this.#uploaded = undefined;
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
  /** A unit's grounded height for the position it was computed at (WeakMap: gone with the object). */
  readonly #grounded = new WeakMap<WorldObject, { x: number; y: number; z: number; ground: number; version: number }>();
  /** The world's collision geometry version (WorldView): a change asks every cached ground again. */
  groundVersion: () => number = () => 0;

  /**
   * A seated passenger's matrix (Wow.exe 0x74a7f0 in the seated state, placed by 0x7490f0): under the
   * vehicle model's seat attachment as posed this frame (the vehicle's own frame when its model has
   * none), the seat's offset, turned by the rider's facing less the seat's yaw, rolled and pitched by
   * the seat, at the rider's own size, with the rider's own attachment point (0x748400) on the seat.
   * Undefined while the vehicle is not drawn (the passenger stands where its position says).
   */
  #seatMatrix(seat: Seat, model: GpuModel, scale: number): Mat4 | undefined {
    const vehicle = this.#frames.get(seat.vehicle);
    if (!vehicle) return undefined;
    const id = SEAT_ATTACHMENTS[seat.attachment];
    const base = (id !== undefined ? this.attachmentMatrix(seat.vehicle, id) : undefined) ?? vehicle.matrix;
    const turn = seat.facing - seat.yaw;
    const [cz, sz, cx, sx, cy, sy] = [Math.cos(turn), Math.sin(turn), Math.cos(seat.roll), Math.sin(seat.roll), Math.cos(seat.pitch), Math.sin(seat.pitch)];
    const rotZ = Float32Array.of(cz, sz, 0, 0, -sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const rotX = Float32Array.of(1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, 0, 1);
    const rotY = Float32Array.of(cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1);
    const k = scale / (vehicle.scale || 1);
    const pivot = model.attachments.get(seat.passengerAttachment)?.position ?? [0, 0, 0];
    const [ox, oy, oz] = seat.offset;
    const local = multiply(
      multiply(Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ox, oy, oz, 1), multiply(multiply(rotZ, rotX), rotY)),
      Float32Array.of(k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, -pivot[0]! * k, -pivot[1]! * k, -pivot[2]! * k, 1),
    );
    return multiply(base, local);
  }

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
      this.#uploaded = undefined;
    gl.activeTexture(gl.TEXTURE0);
    gl.uniformMatrix4fv(this.#u["uModel"]!, false, matrix);
    gl.bindVertexArray(model.vao);
    gl.disable(gl.CULL_FACE);
    if (model.batches.length > 0) this.#drawBatches(model, sequence, time, (batch) => batch.texture, undefined, 1, { bones, matrix });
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
      parts.push(object.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0, object.fields.get(F.PLAYER_BYTES) ?? 0, object.fields.get(F.PLAYER_BYTES_2) ?? 0,
        (object.fields.get(F.PLAYER_FLAGS) ?? 0) & (PLAYER_FLAG_HIDE_HELM | PLAYER_FLAG_HIDE_CLOAK));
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

/**
 * The animation of a stand state (Wow.exe 0x71e1f0), coming from the one before: a transition played
 * once (sitting, sleeping and kneeling down from standing, or up again), then the state's loop.
 * Sitting 96 then 97, sleeping 99 then 100, kneeling 114 then 115, the chairs 102-104; standing up
 * from sitting 98, sleeping 101, kneeling 116. Dead (7) is the death animation, chosen elsewhere.
 */
export function standStateAnimation(state: number, previous: number): { transition?: number; loop?: number } {
  switch (state) {
    case 0: {
      const up = ({ 1: 98, 3: 101, 8: 116 } as Record<number, number>)[previous];
      return up === undefined ? {} : { transition: up };
    }
    case 1: return previous === 0 ? { transition: 96, loop: 97 } : { loop: 97 };
    case 3: return previous === 0 ? { transition: 99, loop: 100 } : { loop: 100 };
    case 4: return { loop: 102 };
    case 5: return { loop: 103 };
    case 6: return { loop: 104 };
    case 8: return previous === 0 ? { transition: 114, loop: 115 } : { loop: 115 };
    default: return {};
  }
}

/** The farthest vertex of a mesh from its origin (rest pose, unscaled). */
function meshReach(positions: Float32Array): number {
  let reach = 0;
  for (let i = 0; i < positions.length; i += 3) reach = Math.max(reach, Math.hypot(positions[i]!, positions[i + 1]!, positions[i + 2]!));
  return reach;
}

/**
 * The nearest distance along the ray at which it hits one of the frame's drawn triangles (closer
 * than `limit`), or undefined. Each vertex is skinned as the vertex shader does it: the weighted sum
 * of its bones' matrices (column-major, 16 floats a bone), then the unit's matrix.
 */
function rayModel(frame: Frame, origin: readonly number[], direction: readonly number[], limit: number): number | undefined {
  const { model, bones, matrix: m } = frame;
  const { positions, boneIndices, boneWeights, indices } = model.mesh;
  const skinned = new Map<number, [number, number, number]>();
  const vertex = (index: number): [number, number, number] => {
    let done = skinned.get(index);
    if (done) return done;
    const px = positions[index * 3]!, py = positions[index * 3 + 1]!, pz = positions[index * 3 + 2]!;
    let x = 0, y = 0, z = 0, total = 0;
    for (let k = 0; k < 4; k++) {
      const weight = boneWeights[index * 4 + k]! / 255;
      if (weight <= 0) continue;
      const b = boneIndices[index * 4 + k]! * 16;
      if (b + 15 >= bones.length) continue;
      x += weight * (bones[b]! * px + bones[b + 4]! * py + bones[b + 8]! * pz + bones[b + 12]!);
      y += weight * (bones[b + 1]! * px + bones[b + 5]! * py + bones[b + 9]! * pz + bones[b + 13]!);
      z += weight * (bones[b + 2]! * px + bones[b + 6]! * py + bones[b + 10]! * pz + bones[b + 14]!);
      total += weight;
    }
    if (total > 0) { x /= total; y /= total; z /= total; } else { x = px; y = py; z = pz; }
    done = [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
    skinned.set(index, done);
    return done;
  };
  const globals = model.skeleton.globalSequences;
  let best: number | undefined;
  for (const batch of model.batches) {
    if (batch.layer !== 0 || (batch.sortFlags & 0x8) !== 0) continue;
    if (frame.keep && !frame.keep(batch)) continue;
    if (batchTint(model.effects, batch.color, batch.transparency, frame.sequence, frame.time, globals)[3]! * frame.alpha <= 0) continue;
    for (let i = batch.start; i + 2 < batch.start + batch.count; i += 3) {
      const t = rayTriangle(origin, direction, vertex(indices[i]!), vertex(indices[i + 1]!), vertex(indices[i + 2]!));
      if (t !== undefined && t < (best ?? limit)) best = t;
    }
  }
  return best;
}

/** Möller-Trumbore: where along the ray it crosses the triangle (either side), or undefined. */
export function rayTriangle(o: readonly number[], d: readonly number[], a: readonly number[], b: readonly number[], c: readonly number[]): number | undefined {
  const e1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], e2 = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const p = [d[1]! * e2[2]! - d[2]! * e2[1]!, d[2]! * e2[0]! - d[0]! * e2[2]!, d[0]! * e2[1]! - d[1]! * e2[0]!];
  const det = e1[0]! * p[0]! + e1[1]! * p[1]! + e1[2]! * p[2]!;
  if (Math.abs(det) < 1e-9) return undefined;
  const inv = 1 / det;
  const s = [o[0]! - a[0]!, o[1]! - a[1]!, o[2]! - a[2]!];
  const u = (s[0]! * p[0]! + s[1]! * p[1]! + s[2]! * p[2]!) * inv;
  if (u < 0 || u > 1) return undefined;
  const q = [s[1]! * e1[2]! - s[2]! * e1[1]!, s[2]! * e1[0]! - s[0]! * e1[2]!, s[0]! * e1[1]! - s[1]! * e1[0]!];
  const v = (d[0]! * q[0]! + d[1]! * q[1]! + d[2]! * q[2]!) * inv;
  if (v < 0 || u + v > 1) return undefined;
  const t = (e2[0]! * q[0]! + e2[1]! * q[1]! + e2[2]! * q[2]!) * inv;
  return t > 0 ? t : undefined;
}
