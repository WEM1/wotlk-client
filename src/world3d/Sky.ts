// The sky behind the world: a gradient over the view direction's height from the light's own sky
// colours (Light.dbc's LightIntBand channels: top, middle, two bands, smog at the horizon) into its
// fog colour below the horizon. The client draws a dome with these colours (and a skybox model for
// some lights); the heights where one band gives way to the next are a stand-in here, not traced.

import { link } from "./TerrainRenderer.ts";
import type { Mat4 } from "./Matrix.ts";

const VERTEX = `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vNdc = p;
  gl_Position = vec4(p, 1.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInverse;
uniform vec3 uTop, uMiddle, uBand1, uBand2, uSmog, uFog;
out vec4 color;
void main() {
  vec4 near = uInverse * vec4(vNdc, -1.0, 1.0);
  vec4 far = uInverse * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - near.xyz / near.w);
  float e = dir.z;
  vec3 c;
  if (e >= 0.5) c = mix(uMiddle, uTop, (e - 0.5) / 0.5);
  else if (e >= 0.2) c = mix(uBand1, uMiddle, (e - 0.2) / 0.3);
  else if (e >= 0.08) c = mix(uBand2, uBand1, (e - 0.08) / 0.12);
  else if (e >= 0.0) c = mix(uSmog, uBand2, e / 0.08);
  else c = mix(uSmog, uFog, clamp(-e / 0.05, 0.0, 1.0));
  color = vec4(c, 1.0);
}`;

export interface SkyColors {
  skyTop: readonly number[];
  skyMiddle: readonly number[];
  skyBand1: readonly number[];
  skyBand2: readonly number[];
  smog: readonly number[];
  fogColor: readonly number[];
}

export class SkyRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #u: Record<string, WebGLUniformLocation | null> = {};
  readonly #vao: WebGLVertexArrayObject;

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#program = link(gl, VERTEX, FRAGMENT);
    for (const name of ["uInverse", "uTop", "uMiddle", "uBand1", "uBand2", "uSmog", "uFog"]) this.#u[name] = gl.getUniformLocation(this.#program, name);
    this.#vao = gl.createVertexArray()!;
  }

  /** Fills the screen with the sky (before the world, without depth). */
  render(inverseViewProjection: Mat4, colors: SkyColors): void {
    const gl = this.#gl;
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(this.#u["uInverse"]!, false, inverseViewProjection);
    const set = (name: string, value: readonly number[]) => gl.uniform3f(this.#u[name]!, value[0]!, value[1]!, value[2]!);
    set("uTop", colors.skyTop); set("uMiddle", colors.skyMiddle); set("uBand1", colors.skyBand1);
    set("uBand2", colors.skyBand2); set("uSmog", colors.smog); set("uFog", colors.fogColor);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindVertexArray(this.#vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  dispose(): void {
    this.#gl.deleteProgram(this.#program);
    this.#gl.deleteVertexArray(this.#vao);
  }
}
