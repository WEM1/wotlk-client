// Rivers, lakes, the ocean, magma and slime: the ADT's MH2O surfaces, drawn after the opaque world
// with blending and without writing depth.
//
// From the client's data: the liquid's kind and texture (LiquidType.dbc: 3 kind, 0 water, 1 ocean,
// 2 magma, 3 slime; 15 the texture pattern, "XTextures\river\lake_a.%d.blp", 30 frames), the
// colours near and far and the alpha shallow and deep from the light at the character's place
// (Light.dbc's river and ocean bands, LightParams' alphas). Stand-ins, not the client's yet: how far
// the colour and alpha run from shallow to deep (over 5 yards of depth here), how the texture
// mixes with the colour, its tiling (one repeat per 2 cells) and frame rate (30 frames a second);
// no reflection and no waves.

import { Dbc } from "../data/Dbc.ts";
import type { OutdoorLight } from "../data/LightTables.ts";
import type { LiquidSurface } from "./Adt.ts";
import { link, type Lighting } from "./TerrainRenderer.ts";
import { frustumPlanes, sphereVisible, type Mat4 } from "./Matrix.ts";
import type { WorldTextures } from "./WorldTextures.ts";

const VERTEX = `#version 300 es
in vec3 aPos; in float aDepth;
uniform mat4 uViewProj;
out vec3 vPos; out float vDepth;
void main() {
  vPos = aPos; vDepth = aDepth;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vPos; in float vDepth;
uniform sampler2D uTexture;
uniform int uKind;
uniform vec3 uNear, uFar, uFogColor, uEye;
uniform vec2 uAlpha, uFog;
out vec4 color;
void main() {
  vec4 t = texture(uTexture, vPos.xy / 8.3333);
  float deep = clamp(vDepth / 5.0, 0.0, 1.0);
  vec3 c;
  float a;
  if (uKind >= 2) { c = t.rgb; a = 1.0; }
  else {
    // The light's water colour, the texture's ripples added over it (a stand-in for the client's mix).
    c = mix(uNear, uFar, deep) + t.rgb * t.a * 0.6;
    a = mix(uAlpha.x, uAlpha.y, deep);
  }
  float d = distance(vPos, uEye);
  float fog = clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  color = vec4(mix(c, uFogColor, fog), a);
}`;

interface GpuSurface {
  vao: WebGLVertexArrayObject; buffers: WebGLBuffer[]; count: number; type: number; center: [number, number, number]; radius: number;
  /** The surface's triangles, and their x/y bounds (min x, min y, max x, max y), for levelAt. */
  surface: LiquidSurface; bounds: [number, number, number, number];
}

/** The height of a triangle at (x, y), when the point lies over it. */
function triangleHeight(x: number, y: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number | undefined {
  const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (d === 0) return undefined;
  const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
  const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
  const w = 1 - u - v;
  const e = -1e-6;
  return u >= e && v >= e && w >= e ? u * az + v * bz + w * cz : undefined;
}

export class WaterRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #textures: WorldTextures;
  readonly #tiles = new Map<string, GpuSurface[]>();
  readonly #u: Record<string, WebGLUniformLocation | null> = {};
  /** LiquidType.dbc: kind and texture pattern by type. */
  #types: Map<number, { kind: number; texture: string }> | undefined;

  constructor(gl: WebGL2RenderingContext, textures: WorldTextures, read: (path: string) => Promise<Uint8Array | undefined>, log: (message: string, error: unknown) => void) {
    this.#gl = gl;
    this.#textures = textures;
    this.#program = link(gl, VERTEX, FRAGMENT);
    for (const name of ["uViewProj", "uTexture", "uKind", "uNear", "uFar", "uFogColor", "uEye", "uAlpha", "uFog"]) this.#u[name] = gl.getUniformLocation(this.#program, name);
    void read("DBFilesClient\\LiquidType.dbc").then((bytes) => {
      if (!bytes) throw new Error("the client has no LiquidType.dbc");
      const dbc = new Dbc(bytes, "LiquidType.dbc");
      const types = new Map<number, { kind: number; texture: string }>();
      for (let row = 0; row < dbc.recordCount; row++) types.set(dbc.u32(row, 0), { kind: dbc.u32(row, 3), texture: dbc.string(row, 15) });
      this.#types = types;
    }).catch((error: unknown) => log("liquid types", error));
  }

  /** A tile's liquids; `ground` gives the terrain under a point (the water's depth there). */
  addTile(tile: string, surfaces: readonly LiquidSurface[], ground: (x: number, y: number) => number | undefined): void {
    if (this.#tiles.has(tile) || surfaces.length === 0) return;
    const gl = this.#gl;
    const list: GpuSurface[] = [];
    for (const surface of surfaces) {
      const vertexCount = surface.positions.length / 3;
      const depth = new Float32Array(vertexCount);
      for (let i = 0; i < vertexCount; i++) {
        const z = ground(surface.positions[i * 3]!, surface.positions[i * 3 + 1]!);
        depth[i] = z === undefined ? 10 : Math.max(0, surface.positions[i * 3 + 2]! - z);
      }
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const buffers: WebGLBuffer[] = [];
      const attribute = (name: string, data: Float32Array, size: number) => {
        const buffer = gl.createBuffer()!;
        buffers.push(buffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        const at = gl.getAttribLocation(this.#program, name);
        if (at < 0) return;
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, 0, 0);
      };
      attribute("aPos", surface.positions, 3);
      attribute("aDepth", depth, 1);
      const index = gl.createBuffer()!;
      buffers.push(index);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, surface.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      const p = surface.positions;
      let [lx, ly, lz, hx, hy, hz] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) {
        lx = Math.min(lx, p[i]!); ly = Math.min(ly, p[i + 1]!); lz = Math.min(lz, p[i + 2]!);
        hx = Math.max(hx, p[i]!); hy = Math.max(hy, p[i + 1]!); hz = Math.max(hz, p[i + 2]!);
      }
      list.push({
        vao, buffers, count: surface.indices.length, type: surface.type, center: [(lx + hx) / 2, (ly + hy) / 2, (lz + hz) / 2],
        radius: Math.hypot(hx - lx, hy - ly, hz - lz) / 2, surface, bounds: [lx, ly, hx, hy],
      });
    }
    this.#tiles.set(tile, list);
  }

  /** The liquid's surface height at a point of a loaded tile (the highest there), else undefined. */
  levelAt(x: number, y: number): number | undefined {
    let level: number | undefined;
    for (const list of this.#tiles.values()) {
      for (const { surface, bounds } of list) {
        if (x < bounds[0] || y < bounds[1] || x > bounds[2] || y > bounds[3]) continue;
        const { positions: p, indices } = surface;
        for (let i = 0; i < indices.length; i += 3) {
          const [a, b, c] = [indices[i]! * 3, indices[i + 1]! * 3, indices[i + 2]! * 3];
          const z = triangleHeight(x, y, p[a]!, p[a + 1]!, p[a + 2]!, p[b]!, p[b + 1]!, p[b + 2]!, p[c]!, p[c + 1]!, p[c + 2]!);
          if (z !== undefined && (level === undefined || z > level)) level = z;
        }
      }
    }
    return level;
  }

  /** Surfaces loaded, those drawn last frame, and whether LiquidType.dbc is read. */
  count(): { surfaces: number; drawn: number; types: boolean } {
    let surfaces = 0;
    for (const list of this.#tiles.values()) surfaces += list.length;
    return { surfaces, drawn: this.drawn, types: this.#types !== undefined };
  }

  drawn = 0;

  removeTile(tile: string): void {
    const list = this.#tiles.get(tile);
    if (!list) return;
    const gl = this.#gl;
    for (const surface of list) {
      gl.deleteVertexArray(surface.vao);
      for (const buffer of surface.buffers) gl.deleteBuffer(buffer);
    }
    this.#tiles.delete(tile);
  }

  render(viewProjection: Mat4, eye: readonly number[], lighting: Lighting, light: OutdoorLight | undefined, now: number): void {
    const types = this.#types;
    if (!types || this.#tiles.size === 0) return;
    const gl = this.#gl;
    const u = this.#u;
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(u["uViewProj"]!, false, viewProjection);
    gl.uniform3fv(u["uFogColor"]!, lighting.fogColor);
    gl.uniform3fv(u["uEye"]!, eye as number[]);
    gl.uniform2fv(u["uFog"]!, lighting.fog);
    gl.uniform1i(u["uTexture"]!, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    const frame = Math.floor(now / 1000 * 30) % 30 + 1;
    this.drawn = 0;
    const planes = frustumPlanes(viewProjection);
    const far = lighting.fog[1];
    for (const list of this.#tiles.values()) {
      for (const surface of list) {
        const [cx, cy, cz] = surface.center;
        if (Math.hypot(cx - eye[0]!, cy - eye[1]!) - surface.radius > far || !sphereVisible(planes, cx, cy, cz, surface.radius)) continue;
        const type = types.get(surface.type);
        const kind = type?.kind ?? 0;
        const ocean = kind === 1;
        gl.uniform1i(u["uKind"]!, kind);
        gl.uniform3fv(u["uNear"]!, (ocean ? light?.oceanNear : light?.riverNear) ?? [0.2, 0.35, 0.4]);
        gl.uniform3fv(u["uFar"]!, (ocean ? light?.oceanFar : light?.riverFar) ?? [0.1, 0.2, 0.3]);
        gl.uniform2fv(u["uAlpha"]!, (ocean ? light?.oceanAlpha : light?.riverAlpha) ?? [0.5, 0.9]);
        // A type's 30 frames are asked for once; until the current one is there, the first one shows.
        const frames = type?.texture ? this.#frames(type.texture) : undefined;
        const texture = frames && (this.#textures.get(frames[frame - 1]!) ?? this.#textures.get(frames[0]!));
        if (!texture) continue;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.bindVertexArray(surface.vao);
        gl.drawElements(gl.TRIANGLES, surface.count, gl.UNSIGNED_SHORT, 0);
        this.drawn++;
      }
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  readonly #frameFiles = new Map<string, string[]>();

  /** A texture pattern's 30 files, asked for the first time they are needed. */
  #frames(pattern: string): string[] {
    let files = this.#frameFiles.get(pattern);
    if (!files) {
      files = Array.from({ length: 30 }, (_, i) => pattern.replace("%d", String(i + 1)));
      for (const file of files) this.#textures.request(file, true);
      this.#frameFiles.set(pattern, files);
    }
    return files;
  }

  dispose(): void {
    for (const tile of [...this.#tiles.keys()]) this.removeTile(tile);
    this.#gl.deleteProgram(this.#program);
  }
}
