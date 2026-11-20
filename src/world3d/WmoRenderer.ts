// Draws WMO buildings: each model's groups once on the GPU, each placement with its matrix. A batch
// takes its material's texture and blend mode: 0 opaque, 1 alpha-keyed (texels under 0.5 dropped),
// 2 and above blended. Outdoor groups (MOGP 0x8) are lit by the sun like the terrain; indoor ones
// (0x2000) by their baked vertex colours (MOCV) alone, as the client's MapObjDiffuse vertex shader
// passes them through (arbvp1: result.color = the vertex colour) and its effect doubles them
// (MapObj.wfx: ColorOp0 Mod2x), the colours first fixed as the client keeps them (fixVertexColors,
// Wow.exe 0x7d7380). Faces are drawn from both sides.
//
// Not yet the client's: the transitional batches' own lighting (they are drawn as the rest of their
// group), the exterior shader's added colour (c[29]), the material flags for unlit, unfogged and
// night-glowing windows; portals and group culling; the doodads placed inside (MODD).

import type { Placement } from "./Adt.ts";
import { sphereVisible, frustumPlanes, invert, transformPoint, type Mat4 } from "./Matrix.ts";
import { link, type Lighting } from "./TerrainRenderer.ts";
import { fixVertexColors, groupPath, parseWmoGroup, parseWmoRoot, placementMatrix, WMO_GROUP, type WmoBsp, type WmoRoot } from "./Wmo.ts";
import type { WorldTextures } from "./WorldTextures.ts";

const VERTEX = `#version 300 es
in vec3 aPos; in vec3 aNormal; in vec2 aUv; in vec4 aColor;
uniform mat4 uViewProj, uModel;
out vec3 vNormal; out vec2 vUv; out vec4 vColor; out vec3 vPos;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vPos = world.xyz;
  vNormal = mat3(uModel) * aNormal;
  vUv = aUv; vColor = aColor;
  gl_Position = uViewProj * world;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal; in vec2 vUv; in vec4 vColor; in vec3 vPos;
uniform sampler2D uTexture;
uniform int uBlend; uniform bool uInterior;
uniform vec3 uSunDir, uSunColor, uAmbient, uFogColor, uEye;
uniform vec2 uFog;
out vec4 color;
void main() {
  vec4 t = texture(uTexture, vUv);
  if (uBlend == 1 && t.a < 0.5) discard;
  vec3 light;
  if (uInterior) light = vColor.rgb * 2.0;
  else light = min(uAmbient + uSunColor * max(dot(normalize(vNormal), -uSunDir), 0.0), vec3(1.0));
  vec3 c = t.rgb * light;
  float d = distance(vPos, uEye);
  float fog = clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  color = vec4(mix(c, uFogColor, fog), uBlend >= 2 ? t.a : 1.0);
}`;

interface GpuGroup {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  interior: boolean;
  /** The group's box in model space (MOGP), for culling. */
  bounds: number[];
  batches: { start: number; count: number; texture: string | undefined; blend: number }[];
}

/** A group's triangles for the floor query (model space). */
export interface CollisionGroup { positions: Float32Array; indices: Uint16Array; flags: Uint8Array; bounds: number[]; bsp: WmoBsp | undefined }

interface Model { root: WmoRoot | undefined; groups: GpuGroup[]; collision: CollisionGroup[]; failed: boolean }

/** MOPY 0x04 DETAIL: the walking body passes through it (benilla-wotlk collision.rs). */
const MOPY_DETAIL = 0x04;
/** MOPY 0x02 NOCAMCOLLIDE: the camera passes through it (wowdev WMO MOPY flags). */
const MOPY_NO_CAMERA = 0x02;

export class WmoRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #textures: WorldTextures;
  readonly #read: (path: string) => Promise<Uint8Array | undefined>;
  readonly #models = new Map<string, Model>();
  /** Placements by unique id (a building on a tile border is listed in both tiles), with their tile. */
  readonly #instances = new Map<number, { model: string; matrix: Mat4; inverse: Mat4; tile: string; bounds: number[] | undefined }>();
  readonly #u: Record<string, WebGLUniformLocation | null> = {};
  readonly #white: WebGLTexture;
  log: (message: string, error?: unknown) => void = () => {};

  constructor(gl: WebGL2RenderingContext, textures: WorldTextures, read: (path: string) => Promise<Uint8Array | undefined>) {
    this.#gl = gl;
    this.#textures = textures;
    this.#read = read;
    this.#program = link(gl, VERTEX, FRAGMENT);
    for (const name of ["uViewProj", "uModel", "uTexture", "uBlend", "uInterior", "uSunDir", "uSunColor", "uAmbient", "uFogColor", "uEye", "uFog"]) {
      this.#u[name] = gl.getUniformLocation(this.#program, name);
    }
    this.#white = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.#white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array.of(160, 150, 140, 255));
  }

  /** A tile's buildings. */
  /** Goes up whenever collision geometry comes or goes (cached floors are then asked again). */
  geometry = 0;

  addTile(tile: string, placements: readonly Placement[]): void {
    this.geometry++;
    for (const placement of placements) {
      if (this.#instances.has(placement.uniqueId)) continue;
      const matrix = placementMatrix(placement.position, placement.rotation, 1);
      this.#instances.set(placement.uniqueId, { model: placement.model, matrix, inverse: invert(matrix) ?? matrix, tile, bounds: placement.bounds });
      this.#load(placement.model);
    }
  }

  removeTile(tile: string): void {
    this.geometry++;
    for (const [id, instance] of this.#instances) if (instance.tile === tile) this.#instances.delete(id);
  }

  count(): { models: number; instances: number; groups: number } {
    return { models: this.#models.size, instances: this.#instances.size, groups: [...this.#models.values()].reduce((sum, model) => sum + model.groups.length, 0) };
  }

  #load(path: string): void {
    const key = path.toLowerCase();
    if (this.#models.has(key)) return;
    const model: Model = { root: undefined, groups: [], collision: [], failed: false };
    this.#models.set(key, model);
    void (async () => {
      const bytes = await this.#read(path);
      if (!bytes) throw new Error("not in the client");
      const root = parseWmoRoot(bytes);
      model.root = root;
      for (const material of root.materials) if (material.texture) this.#textures.request(material.texture, true);
      await Promise.all(Array.from({ length: root.groupCount }, async (_, index) => {
        const group = await this.#read(groupPath(path, index));
        if (!group) return;
        const parsed = parseWmoGroup(group);
        model.groups.push(this.#upload(parsed, root));
        model.collision.push({ positions: parsed.positions, indices: parsed.indices, flags: parsed.triangleFlags, bounds: parsed.bounds, bsp: parsed.bsp });
        this.geometry++;
      }));
    })().catch((error: unknown) => {
      model.failed = true;
      this.log(`WMO ${path}`, error);
    });
  }

  #upload(group: ReturnType<typeof parseWmoGroup>, root: WmoRoot): GpuGroup {
    const gl = this.#gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buffers: WebGLBuffer[] = [];
    const attribute = (name: string, data: ArrayBufferView, size: number, type: number, normalized = false) => {
      const at = gl.getAttribLocation(this.#program, name);
      const buffer = gl.createBuffer()!;
      buffers.push(buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      if (at < 0) return;
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, type, normalized, 0, 0);
    };
    const vertices = group.positions.length / 3;
    attribute("aPos", group.positions, 3, gl.FLOAT);
    attribute("aNormal", group.normals, 3, gl.FLOAT);
    attribute("aUv", group.uvs, 2, gl.FLOAT);
    // The vertex colours as the client keeps them (fixVertexColors, unless MOHD flag 0x8).
    const colors = root.flags & 0x8 ? group.colors : fixVertexColors(group);
    attribute("aColor", colors ?? new Uint8Array(vertices * 4).fill(127), 4, gl.UNSIGNED_BYTE, true);
    const index = gl.createBuffer()!;
    buffers.push(index);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, group.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return {
      vao, buffers, bounds: group.bounds,
      interior: (group.flags & WMO_GROUP.interior) !== 0 && (group.flags & WMO_GROUP.exterior) === 0 && group.colors !== undefined,
      batches: group.batches.map((batch) => {
        const material = root.materials[batch.material];
        return { start: batch.start, count: batch.count, texture: material?.texture, blend: material?.blendMode ?? 0 };
      }),
    };
  }

  /**
   * The highest walkable building surface under a column between `top` and `bottom` (world z), by a
   * ray down through every placement whose box holds the column, in each one's model space.
   */
  floorAt(x: number, y: number, top: number, bottom: number): number | undefined {
    let best: number | undefined;
    for (const instance of this.#instances.values()) {
      const b = instance.bounds;
      if (b && (x < b[0]! || x > b[3]! || y < b[1]! || y > b[4]! || top < b[2]! || bottom > b[5]!)) continue;
      const model = this.#models.get(instance.model.toLowerCase());
      if (!model || model.collision.length === 0) continue;
      const origin = transformPoint(instance.inverse, [x, y, top]);
      const below = transformPoint(instance.inverse, [x, y, bottom]);
      const dir = [below[0]! - origin[0]!, below[1]! - origin[1]!, below[2]! - origin[2]!];
      for (const group of model.collision) {
        const g = group.bounds;
        const [lx, hx] = [Math.min(origin[0]!, below[0]!), Math.max(origin[0]!, below[0]!)];
        const [ly, hy] = [Math.min(origin[1]!, below[1]!), Math.max(origin[1]!, below[1]!)];
        if (hx < g[0]! || lx > g[3]! || hy < g[1]! || ly > g[4]!) continue;
        const t = segmentHit(group.positions, group.indices, group.flags, origin, dir, MOPY_DETAIL, groupFaces(group, origin, below));
        if (t === undefined) continue;
        const z = top + (bottom - top) * t;
        if (best === undefined || z > best) best = z;
      }
    }
    return best;
  }

  /**
   * Where a segment (world space) first meets a building's walkable faces, as a fraction 0..1 of the
   * way from `from` to `to`; undefined when it does not. The body's walls and the camera's pull-in.
   */
  segment(from: readonly number[], to: readonly number[], camera = false): number | undefined {
    const skip = camera ? MOPY_NO_CAMERA : MOPY_DETAIL;
    let best: number | undefined;
    const lo = [0, 1, 2].map((i) => Math.min(from[i]!, to[i]!)), hi = [0, 1, 2].map((i) => Math.max(from[i]!, to[i]!));
    for (const instance of this.#instances.values()) {
      const b = instance.bounds;
      if (b && (hi[0]! < b[0]! || lo[0]! > b[3]! || hi[1]! < b[1]! || lo[1]! > b[4]! || hi[2]! < b[2]! || lo[2]! > b[5]!)) continue;
      const model = this.#models.get(instance.model.toLowerCase());
      if (!model || model.collision.length === 0) continue;
      const origin = transformPoint(instance.inverse, from);
      const end = transformPoint(instance.inverse, to);
      const dir = [end[0]! - origin[0]!, end[1]! - origin[1]!, end[2]! - origin[2]!];
      const mlo = [0, 1, 2].map((i) => Math.min(origin[i]!, end[i]!)), mhi = [0, 1, 2].map((i) => Math.max(origin[i]!, end[i]!));
      for (const group of model.collision) {
        const g = group.bounds;
        if (mhi[0]! < g[0]! || mlo[0]! > g[3]! || mhi[1]! < g[1]! || mlo[1]! > g[4]! || mhi[2]! < g[2]! || mlo[2]! > g[5]!) continue;
        const t = segmentHit(group.positions, group.indices, group.flags, origin, dir, skip, groupFaces(group, origin, end));
        if (t !== undefined && (best === undefined || t < best)) best = t;
      }
    }
    return best;
  }

  /** Groups drawn in the last frame. */
  drawn = 0;

  render(viewProjection: Mat4, eye: readonly number[], lighting: Lighting): void {
    const gl = this.#gl;
    const u = this.#u;
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(u["uViewProj"]!, false, viewProjection);
    gl.uniform3fv(u["uSunDir"]!, lighting.sunDir);
    gl.uniform3fv(u["uSunColor"]!, lighting.sunColor);
    gl.uniform3fv(u["uAmbient"]!, lighting.ambient);
    gl.uniform3fv(u["uFogColor"]!, lighting.fogColor);
    gl.uniform3fv(u["uEye"]!, eye as number[]);
    gl.uniform2fv(u["uFog"]!, lighting.fog);
    gl.uniform1i(u["uTexture"]!, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.disable(gl.CULL_FACE);
    // Groups outside the view or past the fog are skipped (each group's box as a sphere in world
    // space); a texture already bound stays bound.
    const planes = frustumPlanes(viewProjection);
    const far = lighting.fog[1];
    let bound: WebGLTexture | undefined;
    this.drawn = 0;
    for (const instance of this.#instances.values()) {
      const model = this.#models.get(instance.model.toLowerCase());
      if (!model || model.groups.length === 0) continue;
      gl.uniformMatrix4fv(u["uModel"]!, false, instance.matrix);
      for (const group of model.groups) {
        const b = group.bounds;
        const center = transformPoint(instance.matrix, [(b[0]! + b[3]!) / 2, (b[1]! + b[4]!) / 2, (b[2]! + b[5]!) / 2]);
        const radius = Math.hypot(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!) / 2;
        if (Math.hypot(center[0]! - eye[0]!, center[1]! - eye[1]!) - radius > far) continue;
        if (!sphereVisible(planes, center[0]!, center[1]!, center[2]!, radius)) continue;
        this.drawn++;
        gl.uniform1i(u["uInterior"]!, group.interior ? 1 : 0);
        gl.bindVertexArray(group.vao);
        for (const batch of group.batches) {
          const texture = (batch.texture && this.#textures.get(batch.texture)) || this.#white;
          if (texture !== bound) { gl.bindTexture(gl.TEXTURE_2D, texture); bound = texture; }
          gl.uniform1i(u["uBlend"]!, batch.blend);
          if (batch.blend >= 2) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          } else gl.disable(gl.BLEND);
          gl.drawElements(gl.TRIANGLES, batch.count, gl.UNSIGNED_SHORT, batch.start * 2);
        }
      }
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.#gl;
    for (const model of this.#models.values()) {
      for (const group of model.groups) {
        gl.deleteVertexArray(group.vao);
        for (const buffer of group.buffers) gl.deleteBuffer(buffer);
      }
    }
    this.#models.clear();
    this.#instances.clear();
    gl.deleteProgram(this.#program);
    gl.deleteTexture(this.#white);
  }
}

/** The nearest hit (0..1 along `dir`) of a segment with a group's walkable triangles (Möller–Trumbore). */
/**
 * The triangles of a group a segment (model space) can meet: those of the BSP leaves its box reaches
 * (MOBN / MOBR, the client's collision tree), or all of them when the group has no tree.
 */
export function groupFaces(group: CollisionGroup, from: readonly number[], to: readonly number[]): Uint16Array | undefined {
  const bsp = group.bsp;
  if (!bsp) return undefined;
  FACES.length = 0;
  const lo = [Math.min(from[0]!, to[0]!), Math.min(from[1]!, to[1]!), Math.min(from[2]!, to[2]!)];
  const hi = [Math.max(from[0]!, to[0]!), Math.max(from[1]!, to[1]!), Math.max(from[2]!, to[2]!)];
  STACK.length = 0;
  STACK.push(0);
  while (STACK.length > 0) {
    const node = STACK.pop()!;
    if (node < 0 || node >= bsp.flags.length) continue;
    const flags = bsp.flags[node]!;
    if (flags & 4) {
      const start = bsp.start[node]!;
      for (let i = 0; i < bsp.count[node]!; i++) FACES.push(bsp.faces[start + i]!);
      continue;
    }
    const axis = flags & 3;
    if (axis > 2) continue;
    // The negative child holds what lies below the plane, the positive what lies above it.
    if (lo[axis]! <= bsp.dist[node]!) STACK.push(bsp.neg[node]!);
    if (hi[axis]! >= bsp.dist[node]!) STACK.push(bsp.pos[node]!);
  }
  return Uint16Array.from(FACES);
}
const FACES: number[] = [];
const STACK: number[] = [];

/**
 * The nearest hit (0..1 along `dir`) of a segment with a mesh's triangles (Möller–Trumbore); a
 * triangle whose `flags` carry MOPY DETAIL is passed through.
 */
export function segmentHit(p: Float32Array, idx: Uint16Array, flags: Uint8Array | undefined, origin: readonly number[], dir: readonly number[], skip = MOPY_DETAIL, faces?: Uint16Array): number | undefined {
  let best: number | undefined;
  const count = faces ? faces.length : Math.floor(idx.length / 3);
  for (let i = 0; i < count; i++) {
    const t = faces ? faces[i]! : i;
    if (t * 3 + 2 >= idx.length) continue;
    if (flags && flags[t]! & skip) continue;
    const a = idx[t * 3]! * 3, b = idx[t * 3 + 1]! * 3, c = idx[t * 3 + 2]! * 3;
    const e1x = p[b]! - p[a]!, e1y = p[b + 1]! - p[a + 1]!, e1z = p[b + 2]! - p[a + 2]!;
    const e2x = p[c]! - p[a]!, e2y = p[c + 1]! - p[a + 1]!, e2z = p[c + 2]! - p[a + 2]!;
    const hx = dir[1]! * e2z - dir[2]! * e2y, hy = dir[2]! * e2x - dir[0]! * e2z, hz = dir[0]! * e2y - dir[1]! * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-9) continue;
    const f = 1 / det;
    const sx = origin[0]! - p[a]!, sy = origin[1]! - p[a + 1]!, sz = origin[2]! - p[a + 2]!;
    const u = f * (sx * hx + sy * hy + sz * hz);
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = f * (dir[0]! * qx + dir[1]! * qy + dir[2]! * qz);
    if (v < 0 || u + v > 1) continue;
    const hit = f * (e2x * qx + e2y * qy + e2z * qz);
    if (hit >= 0 && hit <= 1 && (best === undefined || hit < best)) best = hit;
  }
  return best;
}
