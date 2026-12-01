// The 3D world around the character: the map's WDT, the ADT tiles within one tile of the character
// (3 × 3, loaded as it moves, dropped when two tiles away), the camera behind the character, drawn
// on the page's canvas before the interface.

import { STEP_SLACK, STEP_UP_HEIGHT } from "./Mover.ts";
import { Camera, CollisionArm, PIVOT_HEIGHT } from "./Camera.ts";
import { invert, transformPoint } from "./Matrix.ts";
import { adtPath, heightAt, parseAdt, parseWdt, tileOf, wdtPath, type Adt, type Wdt } from "./Adt.ts";
import { DEFAULT_LIGHTING, TerrainRenderer, type Lighting } from "./TerrainRenderer.ts";
import { WorldTextures } from "./WorldTextures.ts";
import { WmoRenderer } from "./WmoRenderer.ts";
import { M2Renderer } from "./M2Renderer.ts";
import { UnitRenderer, type Placed, type Seat } from "./UnitRenderer.ts";
import { ModelTables } from "../data/ModelTables.ts";
import { CharacterModels } from "../data/CharacterModels.ts";
import { LightTables, sunDirection, type OutdoorLight } from "../data/LightTables.ts";
import { SkyRenderer } from "./Sky.ts";
import { WaterRenderer } from "./WaterRenderer.ts";
import { ParticleRenderer } from "./Particles.ts";
import { SpellEffects } from "./SpellEffects.ts";
import { BlendedQueue } from "./BatchOrder.ts";
import { DeathEffect } from "./DeathEffect.ts";
import { Portraits } from "./Portraits.ts";
import type { WorldObject } from "../world/WorldState.ts";
import type { ActiveKit, Missile } from "../world/SpellVisuals.ts";

export interface WorldPositionLike { map: number; x: number; y: number; z: number; facing: number }

export interface WorldViewHost {
  readonly gl: WebGL2RenderingContext;
  read(path: string): Promise<Uint8Array | undefined>;
  /** Map.dbc's directory for a map id ("Azeroth"). */
  mapDirectory(map: number): string | undefined;
  log(message: string, error?: unknown): void;
  /** The units and game objects the server shows. */
  objects(): Iterable<WorldObject>;
  /** An item's display id from the item cache (asking the server when it has none yet). */
  itemDisplay(entry: number): number | undefined;
  /** The quest marker model over a unit's head, if it has one. */
  marker?(guid: bigint): string | undefined;
  /** An item's look from the client's Item.dbc (display, inventory type, sheath), asked for when unknown. */
  itemLook?(entry: number): { display: number; inventoryType: number; sheath: number } | undefined;
  /** The server's time of day in half minutes after midnight (Light.dbc's unit), once it is known. */
  halfMinutes(): number | undefined;
  /** What spells show now: the kits playing and the missiles in flight. */
  spellVisuals?(): { kits: readonly ActiveKit[]; missiles: readonly Missile[] } | undefined;
  /** Whether the player is a released ghost (the ghost's light and grey world). */
  ghost?(): boolean;
  /** A unit's body alpha from its auras (a ghost's, stealth), 1 for none. */
  unitAlpha?(guid: bigint): number;
  /** The animation a casting unit plays (a spell kit's), if any. */
  kitAnimation?(guid: bigint): { id: number; since: number; loop: boolean } | undefined;
  /** An emote's animation (Emotes.dbc field 2). */
  emoteAnimation?(emote: number): number | undefined;
  /** Whether a unit auto attacks (its weapons drawn). */
  engaged?(guid: bigint): boolean;
  /** The seat a unit rides on a vehicle (UnitRenderer.seat). */
  seat?(object: WorldObject): Seat | undefined;
}

export class WorldView {
  readonly camera = new Camera();
  readonly textures: WorldTextures;
  readonly #host: WorldViewHost;
  readonly #terrain: TerrainRenderer;
  readonly #wmos: WmoRenderer;
  readonly #doodads: M2Renderer;
  readonly #units: UnitRenderer;
  /** Goes up as terrain tiles arrive (with the buildings' and doodads' counters: UnitRenderer's ground cache). */
  #terrainGeometry = 0;
  #modelTables: ModelTables | undefined;
  #characterModels: CharacterModels | undefined;
  #lights: LightTables | undefined;
  readonly #sky: SkyRenderer;
  readonly #water: WaterRenderer;
  readonly #particles: ParticleRenderer;
  readonly #effects: SpellEffects;
  /** The frame's blended M2 batches (BatchOrder.ts). */
  readonly #queue = new BlendedQueue();
  readonly #death: DeathEffect;
  readonly #portraits: Portraits;
  readonly #timings = new Map<string, number>();
  /** The light last drawn with (Light.dbc), for the sky; undefined until the tables are there. */
  outdoorLight: OutdoorLight | undefined;
  readonly #adts = new Map<string, Adt>();
  readonly #loading = new Set<string>();
  #map: { id: number; directory: string; wdt: Promise<Wdt | undefined> } | undefined;
  lighting: Lighting = DEFAULT_LIGHTING;
  /** The character's position; the camera looks at it. */
  position: WorldPositionLike | undefined;

  constructor(host: WorldViewHost) {
    this.#host = host;
    this.textures = new WorldTextures(host.gl, host.read);
    this.#terrain = new TerrainRenderer(host.gl, this.textures);
    this.#wmos = new WmoRenderer(host.gl, this.textures, host.read);
    this.#wmos.log = host.log;
    this.#doodads = new M2Renderer(host.gl, this.textures, host.read);
    this.#doodads.log = host.log;
    this.#units = new UnitRenderer(host.gl, this.textures, host.read, () => this.#modelTables, () => this.#characterModels);
    void CharacterModels.load(host.read).then((models) => { this.#characterModels = models; }, (error: unknown) => host.log("character tables", error));
    this.#units.log = host.log;
    this.#units.itemDisplay = (entry) => host.itemDisplay(entry);
    this.#units.itemLook = (entry) => host.itemLook?.(entry);
    this.#units.marker = (guid) => host.marker?.(guid);
    this.#units.kitAnimation = (guid) => host.kitAnimation?.(guid);
    this.#units.emoteAnimation = (emote) => host.emoteAnimation?.(emote);
    this.#units.engaged = (guid) => host.engaged?.(guid) ?? false;
    this.#units.seat = (object) => host.seat?.(object);
    this.#particles = new ParticleRenderer(host.gl, this.textures);
    this.#effects = new SpellEffects(this.#units, this.#particles);
    this.#death = new DeathEffect(host.gl);
    this.#portraits = new Portraits(host.gl, this.#units);
    this.#units.unitAlpha = (guid) => host.unitAlpha?.(guid) ?? 1;
    this.#units.floor = (x, y, z) => this.groundAt(x, y, z);
    this.#units.groundVersion = () => this.#terrainGeometry + this.#wmos.geometry + this.#doodads.geometry;
    this.#units.waterLevel = (x, y) => this.#water.levelAt(x, y);
    this.#sky = new SkyRenderer(host.gl);
    this.#water = new WaterRenderer(host.gl, this.textures, host.read, (message, error) => host.log(message, error));
    void LightTables.load(host.read).then((tables) => { this.#lights = tables; }, (error: unknown) => host.log("light tables", error));
    void ModelTables.load(host.read).then((tables) => { this.#modelTables = tables; }, (error: unknown) => host.log("model tables", error));
  }

  /** The character is here (login, movement, teleport): the camera follows; tiles load around it. */
  place(position: WorldPositionLike, faceCamera = false): void {
    const changedMap = this.position?.map !== position.map;
    this.position = { ...position };
    this.camera.target = [position.x, position.y, position.z];
    if (faceCamera || changedMap) this.camera.yaw = position.facing;
    if (changedMap) this.#enterMap(position.map);
    this.#loadAround(position.x, position.y);
  }

  /**
   * The ground under a column for a body at height `z`: the highest of the terrain and the buildings'
   * walkable faces no more than a step (2 yards) above it, so stairs are climbed and roofs above stay
   * roofs. Undefined where nothing is loaded.
   */
  groundAt(x: number, y: number, z?: number): number | undefined {
    const { tileX, tileY } = tileOf(x, y);
    const adt = this.#adts.get(`${tileX}_${tileY}`);
    const terrain = adt ? heightAt(adt, x, y) : undefined;
    if (z === undefined) return terrain;
    // The highest floor the body can step onto: at most its step height above the feet.
    const top = z + STEP_UP_HEIGHT + STEP_SLACK;
    const building = this.#wmos.floorAt(x, y, top, z - 40);
    // Doodads carry the body too where they have a collision mesh (steps, bridges, crates).
    const doodad = this.#doodads.floorAt(x, y, top, z - 4);
    const candidates = [terrain, building, doodad].filter((each): each is number => each !== undefined && each <= top);
    return candidates.length > 0 ? Math.max(...candidates) : terrain;
  }

  #enterMap(id: number): void {
    for (const key of this.#terrain.keys()) { this.#terrain.remove(key); this.#wmos.removeTile(key); this.#doodads.removeTile(key); this.#water.removeTile(key); }
    this.#adts.clear();
    const directory = this.#host.mapDirectory(id);
    if (!directory) {
      this.#host.log(`map ${id} has no directory in Map.dbc`);
      this.#map = undefined;
      return;
    }
    this.#map = {
      id, directory,
      wdt: this.#host.read(wdtPath(directory)).then((bytes) => (bytes ? parseWdt(bytes) : undefined)),
    };
  }

  #loadAround(x: number, y: number): void {
    const map = this.#map;
    if (!map) return;
    const { tileX, tileY } = tileOf(x, y);
    for (const key of this.#terrain.keys()) {
      const [kx, ky] = key.split("_").map(Number);
      if (Math.abs(kx! - tileX) > 2 || Math.abs(ky! - tileY) > 2) {
        this.#terrain.remove(key);
        this.#wmos.removeTile(key);
        this.#doodads.removeTile(key);
        this.#water.removeTile(key);
        this.#adts.delete(key);
      }
    }
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = tileX + dx, ty = tileY + dy;
        const key = `${tx}_${ty}`;
        if (tx < 0 || ty < 0 || tx > 63 || ty > 63 || this.#adts.has(key) || this.#loading.has(key)) continue;
        this.#loading.add(key);
        void map.wdt.then(async (wdt) => {
          if (!wdt || !wdt.tiles[ty * 64 + tx]) return;
          const bytes = await this.#host.read(adtPath(map.directory, tx, ty));
          if (!bytes || this.#map !== map) return;
          const adt = parseAdt(bytes, wdt.flags);
          this.#adts.set(key, adt);
          this.#terrainGeometry++;
          this.#terrain.add(key, adt);
          this.#wmos.addTile(key, adt.wmos);
          this.#doodads.addTile(key, adt.doodads);
          this.#water.addTile(key, adt.liquids, (x, y) => heightAt(adt, x, y));
        }).catch((error: unknown) => this.#host.log(`tile ${key}`, error)).finally(() => this.#loading.delete(key));
      }
    }
  }

  /** Where a segment first meets a building (0..1 of its length), for walls and the camera. */
  /** Where the camera sat in the last frame, after collision (checks read it). */
  cameraSeated = 0;
  /** The camera's distance after collision (the zoom kept apart), and when it was last stepped. */
  readonly #arm = new CollisionArm();
  #armAt: number | undefined;

  /**
   * Where a segment first goes under the terrain, as a fraction 0..1 of the way (marched in half
   * yards and refined by halving, as groundPoint does); undefined when it stays above it.
   */
  #terrainSegment(from: readonly number[], to: readonly number[]): number | undefined {
    const length = Math.hypot(to[0]! - from[0]!, to[1]! - from[1]!, to[2]! - from[2]!);
    if (length === 0) return undefined;
    const below = (t: number) => {
      const x = from[0]! + (to[0]! - from[0]!) * t, y = from[1]! + (to[1]! - from[1]!) * t, z = from[2]! + (to[2]! - from[2]!) * t;
      const ground = this.groundAt(x, y);
      return ground !== undefined && z <= ground;
    };
    if (below(0)) return undefined;
    const step = 0.5 / length;
    for (let t = step; t < 1 + step; t += step) {
      const at = Math.min(1, t);
      if (!below(at)) continue;
      let lo = at - step, hi = at;
      for (let i = 0; i < 8; i++) { const mid = (lo + hi) / 2; if (below(mid)) hi = mid; else lo = mid; }
      return Math.max(0, lo);
    }
    return undefined;
  }

  blocked(from: readonly number[], to: readonly number[]): number | undefined {
    const building = this.#wmos.segment(from, to);
    const doodad = this.#doodads.segment(from, to);
    return building === undefined ? doodad : doodad === undefined ? building : Math.min(building, doodad);
  }

  /**
   * The unit under a point of the screen (interface units: the 768-high space, origin bottom left),
   * by a ray from the camera through it; `skip` is the player's own GUID. A game object counts only
   * where `usable` takes it (a right click's CanUse, Wow.exe 0x7112a0).
   */
  pick(x: number, y: number, screenWidth: number, skip: bigint | undefined, usable?: (guid: bigint) => boolean): bigint | undefined {
    const inverse = invert(this.camera.viewProjection(screenWidth / 768));
    if (!inverse) return undefined;
    const ndc = [(x / screenWidth) * 2 - 1, (y / 768) * 2 - 1];
    const near = transformPoint(inverse, [ndc[0]!, ndc[1]!, -1]);
    const far = transformPoint(inverse, [ndc[0]!, ndc[1]!, 1]);
    const d = [far[0]! - near[0]!, far[1]! - near[1]!, far[2]! - near[2]!];
    const length = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
    return this.#units.pick(near, d.map((v) => v / length), skip, usable);
  }

  /**
   * The ground point under a point of the screen (a ground-targeted spell's spot): the camera's ray
   * against the buildings and doodads (their segment test) and the terrain (marched in half yards
   * and refined by halving), whichever it meets first, within `reach` yards. Undefined over nothing.
   */
  groundPoint(x: number, y: number, screenWidth: number, reach = 150): [number, number, number] | undefined {
    const inverse = invert(this.camera.viewProjection(screenWidth / 768));
    if (!inverse) return undefined;
    const ndc = [(x / screenWidth) * 2 - 1, (y / 768) * 2 - 1];
    const near = transformPoint(inverse, [ndc[0]!, ndc[1]!, -1]);
    const far = transformPoint(inverse, [ndc[0]!, ndc[1]!, 1]);
    const d = [far[0]! - near[0]!, far[1]! - near[1]!, far[2]! - near[2]!];
    const length = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
    const dir = d.map((v) => v / length);
    const at = (t: number) => [near[0]! + dir[0]! * t, near[1]! + dir[1]! * t, near[2]! + dir[2]! * t];
    const end = at(reach);
    const hit = this.blocked(near, end);
    let limit = hit === undefined ? reach : hit * reach;
    // The terrain: the first step whose point is below the ground.
    const below = (t: number) => { const p = at(t); const ground = this.groundAt(p[0]!, p[1]!); return ground !== undefined && p[2]! <= ground; };
    for (let t = 0.5; t <= limit; t += 0.5) {
      if (!below(t)) continue;
      let lo = t - 0.5, hi = t;
      for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (below(mid)) hi = mid; else lo = mid; }
      limit = hi;
      break;
    }
    if (hit === undefined && limit === reach) return undefined;
    const p = at(limit);
    return [p[0]!, p[1]!, p[2]!];
  }

  /** A world point on the screen, in interface units (undefined behind the camera). */
  /** A unit swung in melee: its attack animation plays. */
  swing(guid: bigint): void {
    this.#units.swing(guid);
  }

  /** The units drawn last frame, with where they stand and the top of their model. */
  placedUnits(): ReadonlyMap<WorldObject, Placed> {
    return this.#units.placed();
  }

  /** A unit's portrait texture (SetPortraitTexture), once drawn; asking keeps it drawn. */
  portrait(guid: bigint): WebGLTexture | undefined {
    return this.#portraits.texture(guid);
  }

  /** Where a unit's attachment point was last frame (world x, y, z), for checks. */
  attachmentPoint(guid: bigint, id: number): [number, number, number] | undefined {
    const m = this.#units.attachmentMatrix(guid, id);
    return m && [m[12]!, m[13]!, m[14]!];
  }

  project(point: readonly number[], screenWidth: number): { x: number; y: number } | undefined {
    const m = this.camera.viewProjection(screenWidth / 768);
    const w = m[3]! * point[0]! + m[7]! * point[1]! + m[11]! * point[2]! + m[15]!;
    if (w <= 0) return undefined;
    const p = transformPoint(m, point);
    return { x: (p[0]! + 1) / 2 * screenWidth, y: (p[1]! + 1) / 2 * 768 };
  }

  /** Clears the canvas and draws the world; the interface draws over it. */
  render(width: number, height: number): void {
    const gl = this.#host.gl;
    this.#portraits.update(this.#host.objects(), (object) => this.#units.lookSignature(object), width, height);
    gl.viewport(0, 0, width, height);
    this.#updateLight();
    const [r, g, b] = this.lighting.fogColor;
    gl.clearColor(r, g, b, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.position) return;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.disable(gl.BLEND);
    // The camera comes in front of what lies between it and the character (a little short of it):
    // the ray to the eye and to the corners of a box around it as wide as the near plane and a margin,
    // so no wall beside the line cuts into the view (the client's own trace is a bare ray). It meets
    // buildings (less their MOPY NOCAMCOLLIDE faces), doodads and game objects with a collision mesh,
    // and the terrain. A hit pulls it in at once; it goes back out over two seconds (CollisionArm).
    const pivot = [this.camera.target[0], this.camera.target[1], this.camera.target[2] + PIVOT_HEIGHT];
    const wanted = this.camera.distance;
    const now = performance.now();
    const seconds = this.#armAt === undefined ? 0 : Math.min(0.25, (now - this.#armAt) / 1000);
    this.#armAt = now;
    if (wanted > 0) {
      const eyeAt = this.camera.eye();
      const forward = [eyeAt[0]! - pivot[0]!, eyeAt[1]! - pivot[1]!, eyeAt[2]! - pivot[2]!];
      const length = Math.hypot(forward[0]!, forward[1]!, forward[2]!) || 1;
      const side = [-forward[1]! / length, forward[0]! / length, 0];
      const margin = 0.35;
      let hit: number | undefined;
      for (const [s, up] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const end = [eyeAt[0]! + side[0]! * s * margin, eyeAt[1]! + side[1]! * s * margin, eyeAt[2]! + up * margin * 0.7];
        const building = this.#wmos.segment(pivot, end, true);
        const doodad = this.#doodads.segment(pivot, end);
        const object = this.#units.segment(pivot, end);
        const ground = this.#terrainSegment(pivot, end);
        for (const t of [building, doodad, object, ground]) if (t !== undefined && (hit === undefined || t < hit)) hit = t;
      }
      const open = hit === undefined ? wanted : Math.max(0.3, wanted * hit - 0.3);
      this.camera.distance = this.#arm.step(open, wanted, seconds);
    }
    this.cameraSeated = this.camera.distance;
    const viewProjection = this.camera.viewProjection(width / height);
    const eye = this.camera.eye();
    const viewMatrix = this.camera.view();
    this.camera.distance = wanted;
    const inverse = this.outdoorLight ? invert(viewProjection) : undefined;
    if (inverse && this.outdoorLight) {
      this.#sky.render(inverse, this.outdoorLight);
      gl.enable(gl.DEPTH_TEST);
    }
    // CPU time per part (submitting draws, culling, animation), averaged: the agent's `state` shows it.
    let mark = performance.now();
    const time = (part: string) => {
      const now = performance.now();
      this.#timings.set(part, (this.#timings.get(part) ?? now - mark) * 0.9 + (now - mark) * 0.1);
      mark = now;
    };
    this.#terrain.render(viewProjection, eye, this.lighting);
    time("terrain");
    this.#wmos.render(viewProjection, eye, this.lighting);
    time("wmos");
    // The M2s' blended batches (doodads, units, held items, effect models) go into one list, drawn
    // after all their opaque batches, back to front (BatchOrder.ts), before the particles.
    const queue = this.#queue;
    this.#doodads.render(viewProjection, eye, this.lighting, queue);
    time("doodads");
    this.#units.queue = queue;
    this.#units.render(this.#host.objects(), viewProjection, eye, this.lighting);
    time("units");
    let flushed = false;
    const flush = () => {
      if (flushed) return;
      flushed = true;
      queue.flush();
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      time("blended");
    };
    const visuals = this.#host.spellVisuals?.();
    if (visuals) {
      this.#effects.render(visuals.kits, visuals.missiles, {
        viewProjection, right: [viewMatrix[0]!, viewMatrix[4]!, viewMatrix[8]!], up: [viewMatrix[1]!, viewMatrix[5]!, viewMatrix[9]!],
      }, flush);
      gl.enable(gl.DEPTH_TEST);
      time("effects");
    }
    flush();
    this.#units.queue = undefined;
    this.#water.render(viewProjection, eye, this.lighting, this.outdoorLight, performance.now());
    time("water");
    if (this.#host.ghost?.()) {
      this.#death.apply(width, height);
      time("death");
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  /** What is loaded, for checks. */
  stats(): { tiles: string[]; wmos: ReturnType<WmoRenderer["count"]>; doodads: ReturnType<M2Renderer["count"]>; units: number; blended: number; effects: { models: number; particles: number }; water: ReturnType<WaterRenderer["count"]>; missingTextures: number; cpuMs: Record<string, number> } {
    return {
      tiles: this.#terrain.keys(), wmos: this.#wmos.count(), doodads: this.#doodads.count(), units: this.#units.drawn, blended: this.#queue.drawn, effects: this.#effects.drawn, water: this.#water.count(), missingTextures: this.textures.missing.size,
      cpuMs: Object.fromEntries([...this.#timings].map(([part, ms]) => [part, Math.round(ms * 100) / 100])),
    };
  }

  /**
   * The client's light at the character's place and the server's time of day (Light.dbc): the sun
   * and ambient colours, fog colour and distances, and the sun's direction from the DayNight table.
   */
  #updateLight(): void {
    const at = this.position;
    const time = this.#host.halfMinutes();
    const light = at && time !== undefined ? this.#lights?.at(at.map, at.x, at.y, at.z, time, this.#host.ghost?.() ?? false) : undefined;
    this.outdoorLight = light;
    if (!light) return;
    this.lighting = {
      sunDir: sunDirection(time!), sunColor: light.direct, ambient: light.ambient, fogColor: light.fogColor,
      fog: [light.fogStart, light.fogEnd],
    };
  }

  dispose(): void {
    this.#sky.dispose();
    this.#water.dispose();
    this.#terrain.dispose();
    this.#wmos.dispose();
    this.#doodads.dispose();
    this.#units.dispose();
    this.#particles.dispose();
    this.#death.dispose();
    this.#portraits.dispose();
    this.textures.dispose();
    this.#adts.clear();
  }
}
