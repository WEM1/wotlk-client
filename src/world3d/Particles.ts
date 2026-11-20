// M2 particles: each emitter's particles born, moved and aged, then drawn as camera-facing quads.
//
// After Onixaz/benilla-wotlk (benilla-world particles/emit.rs and sim.rs, traced from the 12340
// client): a birth on a plane is uniform in the ±½ area rectangle (x from the area length, y from
// the width) with a direction in a cone about +z (θ = S11 · latitude, φ = S11 · longitude); on a
// sphere its radius is uniform in [length, width] and the direction radial (+z under flag 0x100);
// a z source ≠ 0 makes the direction radial from (0, 0, zSource). Every kernel vector is turned
// +90° about z (the emitter frame the client prepends). Speed is speed · (1 + S11 · variation);
// each frame, pos += v·dt with gravity on up (pos.z −= ½·g·dt², v.z −= g·dt), then drag
// v −= min(dt·drag, 1)·v. Rate · dt accumulates births while the enabled track is on; a burst
// emitter (flag 0x8000) births trunc(rate) at the gate's rising edge. Flag 0x10: particles live in
// the emitter's frame and move with it; otherwise they are born into the world and stay. Over life:
// colour, opacity, half-size (times 1 + S11 · size variance), atlas cells. Quads face the camera,
// lie in the emitter's xy plane under flag 0x1000, and a tail particle (flag 0x40000) is a streak
// |v| · tail time long behind its motion.
//
// Not yet: spline emitters (spawned as planes), twinkle, model particles (geometry and recursion
// models), ground snapping, motion inheritance, the emission distance LOD, ribbons.

import { scalarAt, sampleLifeComponent, type EmitterDef } from "./M2Effects.ts";
import { link } from "./TerrainRenderer.ts";
import type { WorldTextures } from "./WorldTextures.ts";
import type { Mat4 } from "./Matrix.ts";

const MAX_PARTICLES = 1500;
const S11 = () => Math.random() * 2 - 1;

interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number; life: number;
  sizeX: number; sizeY: number;
  rotation: number; spin: number;
  cell: number;
}

/** The emission values of one frame (the tracks at the instance's animation time). */
interface Now { speed: number; variation: number; latitude: number; longitude: number; gravity: number; lifespan: number; rate: number; length: number; width: number; zSource: number; enabled: boolean }

/** One emitter of one effect instance: its live particles and its emission state. */
export class ParticleEmitter {
  readonly def: EmitterDef;
  readonly particles: Particle[] = [];
  #accumulator = 0;
  #gateWas = false;

  constructor(def: EmitterDef) {
    this.def = def;
  }

  /**
   * One step: age and move the live particles, then emit (unless `draining`). `frame` is the
   * emitter's bone frame in the world (instance · bone), the tracks are read at `sequence`/`time`.
   */
  update(dt: number, frame: Mat4, sequence: number, time: number, globals: number[], draining: boolean): void {
    const def = this.def;
    const at = (track: EmitterDef["rate"], fallback: number) => scalarAt(track, sequence, time, globals, fallback);
    const now: Now = {
      speed: at(def.speed, 0), variation: at(def.speedVariation, 0), latitude: at(def.latitude, 0), longitude: at(def.longitude, 0),
      gravity: at(def.gravity, 0), lifespan: at(def.lifespan, 1), rate: at(def.rate, 0), length: at(def.areaLength, 0), width: at(def.areaWidth, 0),
      zSource: at(def.zSource, 0), enabled: at(def.enabled, 1) !== 0,
    };
    const drag = def.drag !== 0 ? Math.min(dt * def.drag, 1) : 0;
    const g = now.gravity;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.age += dt;
      if (p.age >= p.life) { this.particles[i] = this.particles[this.particles.length - 1]!; this.particles.pop(); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt - 0.5 * g * dt * dt;
      p.vz -= g * dt;
      if (drag) { p.vx -= p.vx * drag; p.vy -= p.vy * drag; p.vz -= p.vz * drag; }
    }
    // Emission.
    const emitting = !draining && now.enabled;
    if (!emitting) this.#accumulator = 0;
    const rate = emitting ? Math.max(0, now.rate + (def.rateVary ? S11() * def.rateVary : 0)) : 0;
    const gate = rate > 0;
    if (def.flags & 0x8000) {
      if (gate && !this.#gateWas) this.#accumulator = Math.trunc(rate);
    } else if (gate) this.#accumulator += rate * dt;
    this.#gateWas = gate;
    const local = (def.flags & 0x10) !== 0;
    while (this.#accumulator >= 1 && this.particles.length < MAX_PARTICLES) {
      this.#accumulator -= 1;
      this.particles.push(this.#birth(now, frame, local));
    }
  }

  #birth(now: Now, frame: Mat4, local: boolean): Particle {
    const def = this.def;
    let px: number, py: number, pz: number, dx: number, dy: number, dz: number;
    if (def.shape === 2) {
      const r = now.length + Math.random() * Math.max(now.width - now.length, 0);
      const lat = S11() * now.latitude, lon = S11() * now.longitude;
      const sx = Math.cos(lat) * Math.cos(lon), sy = Math.cos(lat) * Math.sin(lon), sz = Math.sin(lat);
      [px, py, pz] = [r * sx, r * sy, r * sz];
      [dx, dy, dz] = def.flags & 0x100 ? [0, 0, 1] : [sx, sy, sz];
    } else {
      [px, py, pz] = [S11() * 0.5 * now.length, S11() * 0.5 * now.width, 0];
      const theta = S11() * now.latitude, phi = S11() * now.longitude;
      [dx, dy, dz] = [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
    }
    if (now.zSource !== 0) {
      const ex = px, ey = py, ez = pz - now.zSource;
      const length = Math.hypot(ex, ey, ez);
      [dx, dy, dz] = length > 0 ? [ex / length, ey / length, ez / length] : [0, 0, 1];
    }
    // The emitter frame's +90° about z, on the kernel's vectors (not the record's position).
    [px, py] = [-py, px];
    [dx, dy] = [-dy, dx];
    px += def.position[0]; py += def.position[1]; pz += def.position[2];
    const speed = now.speed * (1 + now.variation * S11());
    let [vx, vy, vz] = [dx * speed, dy * speed, dz * speed];
    if (!local) {
      const m = frame;
      [px, py, pz] = [m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!, m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!, m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!];
      [vx, vy, vz] = [m[0]! * vx + m[4]! * vy + m[8]! * vz, m[1]! * vx + m[5]! * vy + m[9]! * vz, m[2]! * vx + m[6]! * vy + m[10]! * vz];
    }
    const roll = S11();
    const sizeX = Math.max(1 + roll * def.scaleVary[0], 1e-4);
    const sizeY = def.flags & 0x80000 ? Math.max(1 + S11() * def.scaleVary[1], 1e-4) : Math.max(1 + roll * def.scaleVary[1], 1e-4);
    const cells = def.rows * def.columns;
    return {
      x: px, y: py, z: pz, vx, vy, vz, age: 0, life: Math.max(now.lifespan + S11() * def.lifespanVary, 0.001),
      sizeX, sizeY, rotation: def.baseSpin + S11() * def.baseSpinVary, spin: def.spin + S11() * def.spinVary,
      cell: def.flags & 0x10000 && cells > 1 ? Math.floor(Math.random() * cells) : 0,
    };
  }

  /**
   * The emitter's quads as triangles (x, y, z, u, v, r, g, b, a per vertex) appended to `out`;
   * `frame` places particles that live in the emitter's frame, `right`/`up` are the camera's axes,
   * `scale` the instance's size for an emitter that scales with it (flag 0x20).
   */
  quads(frame: Mat4, right: readonly number[], up: readonly number[], scale: number, alphaScale: number, out: Vertices): void {
    const def = this.def;
    const local = (def.flags & 0x10) !== 0;
    const sizeScale = def.flags & 0x20 ? scale : 1;
    const m = frame;
    const head = (def.flags & 0x20000) !== 0 || (def.flags & 0x40000) === 0;
    const tail = (def.flags & 0x40000) !== 0;
    const flat = (def.flags & 0x1000) !== 0;
    const cols = def.columns, rows = def.rows;
    const cellCount = cols * rows;
    // A flat particle lies in the frame's x-y plane; the others face the camera.
    let fx0 = right[0]!, fx1 = right[1]!, fx2 = right[2]!, fy0 = up[0]!, fy1 = up[1]!, fy2 = up[2]!;
    if (flat) {
      const lx = Math.hypot(m[0]!, m[1]!, m[2]!) || 1, ly = Math.hypot(m[4]!, m[5]!, m[6]!) || 1;
      [fx0, fx1, fx2] = [m[0]! / lx, m[1]! / lx, m[2]! / lx];
      [fy0, fy1, fy2] = [m[4]! / ly, m[5]! / ly, m[6]! / ly];
    }
    // The camera's view direction (for the streaks' width).
    const w0 = right[1]! * up[2]! - right[2]! * up[1]!, w1 = right[2]! * up[0]! - right[0]! * up[2]!, w2 = right[0]! * up[1]! - right[1]! * up[0]!;
    for (const p of this.particles) {
      const u = p.age / p.life;
      const alpha = sampleLifeComponent(def.alpha, u, 0, 1) * alphaScale;
      if (alpha <= 0.002) continue;
      const r = sampleLifeComponent(def.color, u, 0, 255) / 255, g = sampleLifeComponent(def.color, u, 1, 255) / 255, b = sampleLifeComponent(def.color, u, 2, 255) / 255;
      const a = Math.min(alpha, 1);
      const sx = sampleLifeComponent(def.scale, u, 0, 1) * p.sizeX * sizeScale, sy = sampleLifeComponent(def.scale, u, 1, 1) * p.sizeY * sizeScale;
      let x = p.x, y = p.y, z = p.z, vx = p.vx, vy = p.vy, vz = p.vz;
      if (local) {
        x = m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!; y = m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!; z = m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!;
        vx = m[0]! * p.vx + m[4]! * p.vy + m[8]! * p.vz; vy = m[1]! * p.vx + m[5]! * p.vy + m[9]! * p.vz; vz = m[2]! * p.vx + m[6]! * p.vy + m[10]! * p.vz;
      }
      if (head) {
        let ax0 = fx0, ax1 = fx1, ax2 = fx2, ay0 = fy0, ay1 = fy1, ay2 = fy2;
        const angle = p.rotation + p.spin * p.age;
        if (angle !== 0) {
          const c = Math.cos(angle), s = Math.sin(angle);
          [ax0, ax1, ax2, ay0, ay1, ay2] = [fx0 * c + fy0 * s, fx1 * c + fy1 * s, fx2 * c + fy2 * s, fy0 * c - fx0 * s, fy1 * c - fx1 * s, fy2 * c - fx2 * s];
        }
        const cell = def.headCell.values.length ? sampleLifeComponent(def.headCell, u, 0, 0) : p.cell;
        const c = Math.max(0, Math.round(cell)) % cellCount;
        const col = c % cols, row = Math.floor(c / cols);
        out.quad(x, y, z, ax0 * sx, ax1 * sx, ax2 * sx, ay0 * sy, ay1 * sy, ay2 * sy, col / cols, row / rows, (col + 1) / cols, (row + 1) / rows, r, g, b, a);
      }
      if (tail) {
        const speed = Math.hypot(vx, vy, vz);
        if (speed > 1e-4) {
          const time = def.flags & 0x400 ? Math.min(def.tailTime, p.age) : def.tailTime;
          const length = speed * time;
          const d0 = vx / speed, d1 = vy / speed, d2 = vz / speed;
          // Across the streak: perpendicular to its direction and the camera's view.
          let s0 = d1 * w2 - d2 * w1, s1 = d2 * w0 - d0 * w2, s2 = d0 * w1 - d1 * w0;
          const sl = Math.hypot(s0, s1, s2) || 1;
          s0 = (s0 / sl) * sx; s1 = (s1 / sl) * sx; s2 = (s2 / sl) * sx;
          const half = Math.max(length / 2, sy);
          const cell = sampleLifeComponent(def.tailCell, u, 0, 0);
          const c = Math.max(0, Math.round(cell)) % cellCount;
          const col = c % cols, row = Math.floor(c / cols);
          out.quad(x - d0 * length / 2, y - d1 * length / 2, z - d2 * length / 2, s0, s1, s2, d0 * half, d1 * half, d2 * half,
            col / cols, row / rows, (col + 1) / cols, (row + 1) / rows, r, g, b, a);
        }
      }
    }
  }
}

/**
 * The particles' vertices for one frame: x, y, z, u, v, r, g, b, a each, in a Float32Array that
 * grows and is kept from frame to frame (no copy, no garbage per particle).
 */
export class Vertices {
  data = new Float32Array(9 * 6 * 512);
  /** Floats written. */
  length = 0;

  clear(): void { this.length = 0; }

  /** A quad around `c` spanned by the half axes `ax`, `ay`, as two triangles. */
  quad(cx: number, cy: number, cz: number, ax0: number, ax1: number, ax2: number, ay0: number, ay1: number, ay2: number,
    u0: number, v0: number, u1: number, v1: number, r: number, g: number, b: number, a: number): void {
    if (this.length + 54 > this.data.length) {
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data.subarray(0, this.length));
      this.data = bigger;
    }
    const d = this.data;
    let i = this.length;
    for (let k = 0; k < 24; k += 4) {
      const sx = CORNERS[k]!, sy = CORNERS[k + 1]!;
      d[i] = cx + ax0 * sx + ay0 * sy; d[i + 1] = cy + ax1 * sx + ay1 * sy; d[i + 2] = cz + ax2 * sx + ay2 * sy;
      d[i + 3] = CORNERS[k + 2] ? u1 : u0; d[i + 4] = CORNERS[k + 3] ? v1 : v0;
      d[i + 5] = r; d[i + 6] = g; d[i + 7] = b; d[i + 8] = a;
      i += 9;
    }
    this.length = i;
  }
}

/** The two triangles' corners: x and y sign, then whether u and v are the far ones. */
const CORNERS = [-1, 1, 0, 0, -1, -1, 0, 1, 1, 1, 1, 0, 1, 1, 1, 0, -1, -1, 0, 1, 1, -1, 1, 1];

const VERTEX = `#version 300 es
in vec3 aPos; in vec2 aUv; in vec4 aColor;
uniform mat4 uViewProj;
out vec2 vUv; out vec4 vColor;
void main() { vUv = aUv; vColor = aColor; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv; in vec4 vColor;
uniform sampler2D uTexture;
uniform int uBlend;
out vec4 color;
void main() {
  vec4 t = texture(uTexture, vUv) * vColor;
  if (uBlend == 1 && t.a < 224.0 / 255.0) discard;
  if (uBlend <= 1) t.a = 1.0;
  color = t;
}`;

/** What one emitter contributes to a frame: its texture, blend and vertex range. */
export interface ParticleDraw { texture: string | undefined; blend: number; first: number; count: number }

/** Draws the frame's particle quads, blended by each emitter's mode. */
export class ParticleRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #program: WebGLProgram;
  readonly #vao: WebGLVertexArrayObject;
  readonly #buffer: WebGLBuffer;
  readonly #textures: WorldTextures;
  readonly #u: Record<string, WebGLUniformLocation | null> = {};
  #white: WebGLTexture;

  constructor(gl: WebGL2RenderingContext, textures: WorldTextures) {
    this.#gl = gl;
    this.#textures = textures;
    this.#program = link(gl, VERTEX, FRAGMENT);
    for (const name of ["uViewProj", "uTexture", "uBlend"]) this.#u[name] = gl.getUniformLocation(this.#program, name);
    this.#vao = gl.createVertexArray()!;
    this.#buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.#vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    const stride = 9 * 4;
    const attribute = (name: string, size: number, offset: number) => {
      const at = gl.getAttribLocation(this.#program, name);
      if (at < 0) return;
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
    };
    attribute("aPos", 3, 0);
    attribute("aUv", 2, 12);
    attribute("aColor", 4, 20);
    gl.bindVertexArray(null);
    this.#white = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.#white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, Uint8Array.of(255, 255, 255, 255));
  }

  /** Draws `vertices` (9 floats each) in the ranges given. */
  render(vertices: Vertices, draws: ParticleDraw[], viewProjection: Mat4): void {
    if (draws.length === 0 || vertices.length === 0) return;
    const gl = this.#gl;
    gl.useProgram(this.#program);
    gl.uniformMatrix4fv(this.#u["uViewProj"]!, false, viewProjection);
    gl.uniform1i(this.#u["uTexture"]!, 0);
    gl.bindVertexArray(this.#vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices.data, gl.DYNAMIC_DRAW, 0, vertices.length);
    gl.activeTexture(gl.TEXTURE0);
    gl.disable(gl.CULL_FACE);
    for (const draw of draws) {
      if (draw.texture) this.#textures.request(draw.texture, false);
      const texture = draw.texture ? this.#textures.get(draw.texture) : this.#white;
      if (!texture) continue;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(this.#u["uBlend"]!, draw.blend);
      if (draw.blend >= 2) {
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        if (draw.blend === 3) gl.blendFunc(gl.ONE, gl.ONE);
        else if (draw.blend === 4) gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }
      gl.drawArrays(gl.TRIANGLES, draw.first, draw.count);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.#gl;
    gl.deleteBuffer(this.#buffer);
    gl.deleteVertexArray(this.#vao);
    gl.deleteProgram(this.#program);
    gl.deleteTexture(this.#white);
  }
}
