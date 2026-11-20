// Draws ADT terrain with WebGL2: per chunk the base texture and up to three layers blended by the
// chunk's alpha map (R, G, B for layers 1..3), each layer repeating 8 times across a chunk
// (benilla-formats terrain.rs TERRAIN_LAYER_TILES), lit by one directional light and fogged.
//
// The light and fog come from Light.dbc (src/data/LightTables.ts) once its tables are loaded;
// DEFAULT_LIGHTING is only what the first frames use. Ambient plus direct light is clamped to 1, as
// the client does (benilla-wotlk global_light.rs). MCCV vertex colours multiply ×2.

import type { Adt, TerrainChunk } from "./Adt.ts";
import type { WorldTextures } from "./WorldTextures.ts";
import { frustumPlanes, sphereVisible, type Mat4 } from "./Matrix.ts";

const VERTEX = `#version 300 es
in vec3 aPos; in vec3 aNormal; in vec2 aUv; in vec4 aColor;
uniform mat4 uViewProj;
out vec3 vNormal; out vec2 vUv; out vec4 vColor; out vec3 vPos;
void main() {
  vNormal = aNormal; vUv = aUv; vColor = aColor; vPos = aPos;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal; in vec2 vUv; in vec4 vColor; in vec3 vPos;
uniform sampler2D uLayer0, uLayer1, uLayer2, uLayer3, uAlpha;
uniform int uLayers;
uniform vec3 uSunDir, uSunColor, uAmbient, uFogColor, uEye;
uniform vec2 uFog;
out vec4 color;
void main() {
  vec2 tiled = vUv * 8.0;
  vec3 c = texture(uLayer0, tiled).rgb;
  vec4 a = texture(uAlpha, vUv);
  if (uLayers > 1) c = mix(c, texture(uLayer1, tiled).rgb, a.r);
  if (uLayers > 2) c = mix(c, texture(uLayer2, tiled).rgb, a.g);
  if (uLayers > 3) c = mix(c, texture(uLayer3, tiled).rgb, a.b);
  c *= vColor.rgb * 2.0;
  vec3 n = normalize(vNormal);
  vec3 light = min(uAmbient + uSunColor * max(dot(n, -uSunDir), 0.0), vec3(1.0));
  c *= light;
  float d = distance(vPos, uEye);
  float fog = clamp((d - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  color = vec4(mix(c, uFogColor, fog), 1.0);
}`;

interface GpuChunk {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number;
  textures: string[];
  alpha: WebGLTexture | undefined;
  /** Bounding sphere: centre and radius (culling). */
  center: [number, number, number];
  radius: number;
}

export interface Lighting {
  sunDir: [number, number, number];
  sunColor: [number, number, number];
  ambient: [number, number, number];
  fogColor: [number, number, number];
  /** Fog start and end, yards from the eye. */
  fog: [number, number];
  /** More directional lights, added to the sun (models only: a Model frame's merged light sets). */
  lights?: { direction: readonly number[]; color: readonly number[] }[];
}

export const DEFAULT_LIGHTING: Lighting = {
  sunDir: [-0.4, 0.3, -0.87], sunColor: [0.55, 0.53, 0.48], ambient: [0.5, 0.5, 0.52], fogColor: [0.56, 0.64, 0.74], fog: [250, 900],
};

export class TerrainRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #textures: WorldTextures;
  readonly #tiles = new Map<string, GpuChunk[]>();
  readonly #uniforms: Record<string, WebGLUniformLocation | null> = {};
  readonly #white: WebGLTexture;

  constructor(gl: WebGL2RenderingContext, textures: WorldTextures) {
    this.#gl = gl;
    this.#textures = textures;
    this.#program = link(gl, VERTEX, FRAGMENT);
    for (const name of ["uViewProj", "uLayer0", "uLayer1", "uLayer2", "uLayer3", "uAlpha", "uLayers", "uSunDir", "uSunColor", "uAmbient", "uFogColor", "uEye", "uFog"]) {
      this.#uniforms[name] = gl.getUniformLocation(this.#program, name);
    }
    this.#white = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.#white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array.of(128, 128, 128, 255));
  }

  has(key: string): boolean {
    return this.#tiles.has(key);
  }

  /** A tile's chunks onto the GPU. */
  add(key: string, adt: Adt): void {
    if (this.#tiles.has(key)) return;
    this.#tiles.set(key, adt.chunks.map((chunk) => this.#upload(chunk)));
    for (const chunk of adt.chunks) for (const texture of chunk.textures) this.#textures.request(texture, true);
  }

  remove(key: string): void {
    const gl = this.#gl;
    for (const chunk of this.#tiles.get(key) ?? []) {
      gl.deleteVertexArray(chunk.vao);
      for (const buffer of chunk.buffers) gl.deleteBuffer(buffer);
      if (chunk.alpha) gl.deleteTexture(chunk.alpha);
    }
    this.#tiles.delete(key);
  }

  /** Chunks drawn in the last frame. */
  drawn = 0;

  keys(): string[] {
    return [...this.#tiles.keys()];
  }

  #upload(chunk: TerrainChunk): GpuChunk {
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
    attribute("aPos", chunk.positions, 3, gl.FLOAT);
    attribute("aNormal", chunk.normals, 3, gl.FLOAT);
    attribute("aUv", chunk.uvs, 2, gl.FLOAT);
    attribute("aColor", chunk.colors ?? new Uint8Array(145 * 4).fill(127), 4, gl.UNSIGNED_BYTE, true);
    const index = gl.createBuffer()!;
    buffers.push(index);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, chunk.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    let alpha: WebGLTexture | undefined;
    if (chunk.alpha) {
      alpha = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, alpha);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, chunk.alpha);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    // The chunk's bounding sphere, for frustum and distance culling.
    const p = chunk.positions;
    let [lx, ly, lz, hx, hy, hz] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      lx = Math.min(lx, p[i]!); ly = Math.min(ly, p[i + 1]!); lz = Math.min(lz, p[i + 2]!);
      hx = Math.max(hx, p[i]!); hy = Math.max(hy, p[i + 1]!); hz = Math.max(hz, p[i + 2]!);
    }
    const center: [number, number, number] = [(lx + hx) / 2, (ly + hy) / 2, (lz + hz) / 2];
    return { vao, buffers, count: chunk.indices.length, textures: chunk.textures, alpha, center, radius: Math.hypot(hx - lx, hy - ly, hz - lz) / 2 };
  }

  render(viewProjection: Mat4, eye: readonly number[], lighting: Lighting): void {
    const gl = this.#gl;
    const u = this.#uniforms;
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(u["uViewProj"]!, false, viewProjection);
    gl.uniform3fv(u["uSunDir"]!, lighting.sunDir);
    gl.uniform3fv(u["uSunColor"]!, lighting.sunColor);
    gl.uniform3fv(u["uAmbient"]!, lighting.ambient);
    gl.uniform3fv(u["uFogColor"]!, lighting.fogColor);
    gl.uniform3fv(u["uEye"]!, eye as number[]);
    gl.uniform2fv(u["uFog"]!, lighting.fog);
    for (let i = 0; i < 4; i++) gl.uniform1i(u[`uLayer${i}`]!, i);
    gl.uniform1i(u["uAlpha"]!, 4);
    // Chunks outside the view or past the fog are skipped; a texture already bound stays bound.
    const planes = frustumPlanes(viewProjection);
    const far = lighting.fog[1];
    const bound: (WebGLTexture | undefined)[] = [];
    let layers = -1;
    this.drawn = 0;
    for (const chunks of this.#tiles.values()) {
      for (const chunk of chunks) {
        const [cx, cy, cz] = chunk.center;
        if (Math.hypot(cx - eye[0]!, cy - eye[1]!) - chunk.radius > far) continue;
        if (!sphereVisible(planes, cx, cy, cz, chunk.radius)) continue;
        for (let i = 0; i < 5; i++) {
          const name = chunk.textures[i];
          const texture = i === 4 ? chunk.alpha ?? this.#white : (name && this.#textures.get(name)) || this.#white;
          if (bound[i] === texture) continue;
          bound[i] = texture;
          gl.activeTexture(gl.TEXTURE0 + i);
          gl.bindTexture(gl.TEXTURE_2D, texture);
        }
        if (layers !== chunk.textures.length) {
          layers = chunk.textures.length;
          gl.uniform1i(u["uLayers"]!, layers);
        }
        gl.bindVertexArray(chunk.vao);
        gl.drawElements(gl.TRIANGLES, chunk.count, gl.UNSIGNED_SHORT, 0);
        this.drawn++;
      }
    }
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    for (const key of this.keys()) this.remove(key);
    this.#gl.deleteProgram(this.#program);
    this.#gl.deleteTexture(this.#white);
  }
}

export function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(shader)}`);
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(program)}`);
  return program;
}
