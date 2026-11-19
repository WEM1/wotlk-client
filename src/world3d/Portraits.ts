// Unit portraits (SetPortraitTexture): each unit's model rendered off-screen into a square texture,
// a still, cut round. The client bakes a 64² still and stamps a round stencil into it
// (Onixaz/benilla-wotlk portrait/mod.rs); this bakes at 128² (as benilla, a sharper still) on black,
// and the circle's outside is cleared to transparent.
//
// A portrait is drawn when asked for and drawn again until all its textures had loaded; after that
// it stays until the unit's look changes (its model, display, worn items), as the client keeps it.

import { link } from "./TerrainRenderer.ts";
import type { UnitRenderer } from "./UnitRenderer.ts";
import type { WorldObject } from "../world/WorldState.ts";

const SIZE = 128;

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vPos;
void main() { vPos = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`;

/** Outside the circle: transparent; inside: left as drawn. */
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vPos;
out vec4 color;
void main() {
  if (dot(vPos, vPos) <= 1.0) discard;
  color = vec4(0.0);
}`;

interface Portrait { texture: WebGLTexture; framebuffer: WebGLFramebuffer; depth: WebGLRenderbuffer; done: boolean; signature: string; asked: number }

export class Portraits {
  readonly #gl: WebGL2RenderingContext;
  readonly #units: UnitRenderer;
  readonly #portraits = new Map<bigint, Portrait>();
  readonly #mask: WebGLProgram;
  readonly #vao: WebGLVertexArrayObject;
  readonly #buffer: WebGLBuffer;

  constructor(gl: WebGL2RenderingContext, units: UnitRenderer) {
    this.#gl = gl;
    this.#units = units;
    this.#mask = link(gl, VERTEX, FRAGMENT);
    this.#vao = gl.createVertexArray()!;
    this.#buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.#vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    gl.bufferData(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(this.#mask, "aPos");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  /** A unit's portrait texture, if one was drawn; asking keeps it up to date. */
  texture(guid: bigint): WebGLTexture | undefined {
    let portrait = this.#portraits.get(guid);
    if (!portrait) {
      const gl = this.#gl;
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SIZE, SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const depth = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, SIZE, SIZE);
      const framebuffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.#portraits.set(guid, (portrait = { texture, framebuffer, depth, done: false, signature: "", asked: 0 }));
    }
    portrait.asked = performance.now();
    return portrait.signature ? portrait.texture : undefined;
  }

  /**
   * Draws the portraits asked for in the last second that are not finished or whose unit's look
   * changed (`look` gives its signature). Leaves the default framebuffer bound.
   */
  update(objects: Iterable<WorldObject>, look: (object: WorldObject) => string, width: number, height: number): void {
    if (this.#portraits.size === 0) return;
    const now = performance.now();
    const gl = this.#gl;
    let drew = false;
    for (const object of objects) {
      const portrait = this.#portraits.get(object.guid);
      if (!portrait || now - portrait.asked > 1000) continue;
      const signature = look(object);
      if (portrait.done && portrait.signature === signature) continue;
      gl.bindFramebuffer(gl.FRAMEBUFFER, portrait.framebuffer);
      gl.viewport(0, 0, SIZE, SIZE);
      gl.clearColor(0, 0, 0, 1);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      const complete = this.#units.drawPortrait(object);
      // The round cut.
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.#mask);
      gl.bindVertexArray(this.#vao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);
      portrait.done = complete;
      portrait.signature = signature;
      drew = true;
    }
    if (drew) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
    }
    // Portraits nobody asked for in a while go.
    for (const [guid, portrait] of this.#portraits) {
      if (now - portrait.asked < 30_000) continue;
      gl.deleteFramebuffer(portrait.framebuffer);
      gl.deleteRenderbuffer(portrait.depth);
      gl.deleteTexture(portrait.texture);
      this.#portraits.delete(guid);
    }
  }

  dispose(): void {
    const gl = this.#gl;
    for (const portrait of this.#portraits.values()) {
      gl.deleteFramebuffer(portrait.framebuffer);
      gl.deleteRenderbuffer(portrait.depth);
      gl.deleteTexture(portrait.texture);
    }
    this.#portraits.clear();
    gl.deleteBuffer(this.#buffer);
    gl.deleteVertexArray(this.#vao);
    gl.deleteProgram(this.#mask);
  }
}
