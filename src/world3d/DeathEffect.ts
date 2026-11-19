// The ghost's world: the client's FFXDeath pass over the drawn world while the player is a released
// ghost, before the interface is drawn.
//
// The combine as Onixaz/benilla-wotlk traced it (benilla-world shaders/ffx_glow.wgsl, the death
// arm): luma = dot(scene, (0.299, 0.587, 0.144)) clamped to [0, 1] (the 0.144 blue weight as
// shipped), p = 4 · luma · (1 − luma), out = min(luma + (83, 147, 168)/255 · p, 1): grey, tinted blue
// in the middle tones. The reference adds its glow (LightParams glow × blur²) to the scene first;
// that blur is not built here.

import { link } from "./TerrainRenderer.ts";

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
out vec4 color;
void main() {
  vec3 scene = clamp(texture(uScene, vUv).rgb, 0.0, 1.0);
  float luma = clamp(dot(scene, vec3(0.299, 0.587, 0.144)), 0.0, 1.0);
  float p = clamp(4.0 * luma * (1.0 - luma), 0.0, 1.0);
  color = vec4(min(vec3(luma) + vec3(83.0, 147.0, 168.0) / 255.0 * p, vec3(1.0)), 1.0);
}`;

export class DeathEffect {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #vao: WebGLVertexArrayObject;
  readonly #buffer: WebGLBuffer;
  readonly #texture: WebGLTexture;
  /** The drawn world is resolved into this (the canvas may be multisampled: a copy from it is not allowed, a blit is). */
  readonly #framebuffer: WebGLFramebuffer;
  #size = [0, 0];

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.#program = link(gl, VERTEX, FRAGMENT);
    this.#vao = gl.createVertexArray()!;
    this.#buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.#vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(this.#program, "aPos");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.#texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.#texture);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, name, value);
    this.#framebuffer = gl.createFramebuffer()!;
  }

  /** Runs the pass over what is drawn in the viewport (`width` × `height`). */
  apply(width: number, height: number): void {
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#texture);
    if (this.#size[0] !== width || this.#size[1] !== height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.#texture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.#size = [width, height];
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.#framebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.#program);
    gl.uniform1i(gl.getUniformLocation(this.#program, "uScene"), 0);
    gl.bindVertexArray(this.#vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.#gl;
    gl.deleteFramebuffer(this.#framebuffer);
    gl.deleteTexture(this.#texture);
    gl.deleteBuffer(this.#buffer);
    gl.deleteVertexArray(this.#vao);
    gl.deleteProgram(this.#program);
  }
}
