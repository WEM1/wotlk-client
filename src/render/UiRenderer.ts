// Draws the interface with WebGL2: every visible, placed region as a textured quad, in the client's
// painter order. Frames fall into buckets by strata and frame level; inside a bucket the draw layer
// outranks the frame (every frame's BACKGROUND before any frame's BORDER), and within a layer every
// texture draws before every font string. This is the order samwhosung/benilla traced from the 1.12
// Wow.exe (`crates/benilla-ui/src/order.rs`: emitter 0x765920, layer drain 0x76fb00); it is what
// lets text sit on a status bar's fill in the same layer (SkillFrame's skill names). Not done yet:
// a ScrollFrame's child subtree, which the client draws as a tree walk at its ScrollFrame's place,
// and the texture-handle sort inside a layer.

import { colorWheelPixels } from "../ui/colorSelect.ts";
import { COOLDOWN_EDGE, COOLDOWN_FLASH_RGB, COOLDOWN_STAR, COOLDOWN_SWIPE_ALPHA, cooldownPaint, cooldownState, type QuadUvs } from "../ui/cooldowns.ts";
import type { DecodedTexture } from "./Blp.ts";
import type { TextRenderer } from "./Text.ts";
import type { Layout, Rect } from "../ui/Layout.ts";
import { DRAW_LAYERS, FontObject, FontString, Frame, STRATA, Texture, type Color, type Region } from "../ui/objects.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { RAID_TARGET_ICONS, UNIT_NAME_FONT, type WorldLabel } from "../world3d/UnitNames.ts";
import { arrowTriangles, blipTriangles, groupArrowTriangles, minimapTriangles, type MinimapView } from "./MinimapDraw.ts";

/** A frame ready to draw: its rectangle, alpha and the button state textures that show. */
interface PreparedFrame {
  frame: Frame;
  rect: Rect | undefined;
  alpha: number;
  hover: boolean;
  pushed: boolean;
  stateTextures: Set<Texture>;
  active: Set<Texture>;
  /** What a scroll frame around it lets show (its scroll frames' rectangles, intersected). */
  clip: Rect | undefined;
}

/** What the input layer knows about the pointer and the keyboard. */
export interface InteractionState {
  hover: Frame | undefined;
  pressed: Frame | undefined;
  /** Milliseconds, for the edit box cursor blink. */
  now: number;
}

interface GpuTexture { texture: WebGLTexture; width: number; height: number }

/** A region's own alpha as drawn: with what its playing Alpha animations change, within 0..1. */
const shownAlpha = (region: Region) => Math.min(1, Math.max(0, region.alpha + region.animationAlpha));
type Corners = readonly [number, number, number, number, number, number, number, number];
const FULL: Corners = [0, 0, 0, 1, 1, 0, 1, 1];
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };
const FLOATS = 9; // x y u v r g b a desaturate
const BUTTON_STATE_TEXTURES = ["normalTexture", "pushedTexture", "disabledTexture", "highlightTexture", "checkedTexture", "disabledCheckedTexture", "thumbTexture", "barTexture"];

const VERTEX = `#version 300 es
in vec2 aPos; in vec2 aUv; in vec4 aColor; in float aDesat;
uniform vec2 uScreen;
out vec2 vUv; out vec4 vColor; out float vDesat;
void main() {
  vUv = aUv; vColor = aColor; vDesat = aDesat;
  gl_Position = vec4(aPos / uScreen * 2.0 - 1.0, 0.0, 1.0);
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 vUv; in vec4 vColor; in float vDesat;
uniform sampler2D uTexture; uniform bool uAlphaKey;
out vec4 color;
void main() {
  vec4 c = texture(uTexture, vUv) * vColor;
  if (vDesat > 0.5) c.rgb = vec3(dot(c.rgb, vec3(0.299, 0.587, 0.114)));
  if (uAlphaKey && c.a < 0.5) discard;
  color = c;
}`;

/** `Interface\X` → `interface\x.blp` (the cache key and the file to fetch). */
export function texturePath(file: string): string {
  const path = file.replaceAll("/", "\\");
  return /\.[a-z0-9]{3}$/i.test(path) ? path : `${path}.blp`;
}

export class UiRenderer {
  readonly #gl: WebGL2RenderingContext;
  readonly #runtime: UiRuntime;
  readonly #layout: Layout;
  readonly #text: TextRenderer;
  readonly #load: (path: string) => Promise<DecodedTexture | undefined>;
  readonly #program: WebGLProgram;
  readonly #buffer: WebGLBuffer;
  readonly #uScreen: WebGLUniformLocation;
  readonly #uAlphaKey: WebGLUniformLocation;
  readonly #white: GpuTexture;
  readonly #textures = new Map<string, GpuTexture | "pending" | "missing">();
  readonly #texts = new Map<FontString | Frame, { key: string; gpu: GpuTexture }>();
  /** Set by dispose: textures still loading are not uploaded any more. */
  #disposed = false;
  #vertices = new Float32Array(FLOATS * 6 * 1024);
  #count = 0;
  #batchTexture: GpuTexture | undefined;
  #batchBlend = "BLEND";
  /** Whether the batch's texture coordinates leave 0–1 (tiled backdrops): it samples with REPEAT, else clamped to the edge. */
  #batchRepeat = false;
  #clampSampler: WebGLSampler | undefined;
  #repeatSampler: WebGLSampler | undefined;
  /** Missing texture files, once each (for diagnostics). */
  readonly missing = new Set<string>();
  /** Quads drawn in the last frame. */
  quads = 0;
  /** What the Minimap frame shows (the 3D world sets it), asked for when the frame is drawn. */
  minimap: (() => MinimapView | undefined) | undefined;
  /** Text the 3D world puts under the interface (unit names above heads), asked for each frame. */
  worldLabels: (() => readonly WorldLabel[]) | undefined;
  readonly #labels = new Map<string, FontString>();
  #iconTexture: Texture | undefined;

  constructor(canvas: HTMLCanvasElement, runtime: UiRuntime, layout: Layout, text: TextRenderer,
    load: (path: string) => Promise<DecodedTexture | undefined>) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: true, premultipliedAlpha: false });
    if (!gl) throw new Error("WebGL2 is not available in this browser");
    this.#gl = gl;
    this.#runtime = runtime;
    runtime.caretOf = (frame) => this.caretOf(frame);
    this.#layout = layout;
    this.#text = text;
    this.#load = load;
    this.#program = this.#link();
    this.#buffer = gl.createBuffer()!;
    this.#uScreen = gl.getUniformLocation(this.#program, "uScreen")!;
    this.#uAlphaKey = gl.getUniformLocation(this.#program, "uAlphaKey")!;
    this.#white = this.#upload({ width: 1, height: 1, pixels: Uint8Array.of(255, 255, 255, 255), format: "bgra" });
  }

  /** Frees every GPU object of this renderer (the interface it drew is gone; the canvas stays). */
  dispose(): void {
    this.#disposed = true;
    const gl = this.#gl;
    for (const texture of this.#textures.values()) if (typeof texture === "object") gl.deleteTexture(texture.texture);
    for (const { gpu } of this.#texts.values()) gl.deleteTexture(gpu.texture);
    this.#textures.clear();
    this.#texts.clear();
    gl.deleteTexture(this.#white.texture);
    if (this.#clampSampler) gl.deleteSampler(this.#clampSampler);
    if (this.#repeatSampler) gl.deleteSampler(this.#repeatSampler);
    gl.bindSampler(0, null);
    gl.deleteBuffer(this.#buffer);
    gl.deleteProgram(this.#program);
  }

  #link(): WebGLProgram {
    const gl = this.#gl;
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader error");
      return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link error");
    return program;
  }

  #upload(decoded: DecodedTexture | { width: number; height: number; source: TexImageSource }): GpuTexture {
    const gl = this.#gl;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if ("source" in decoded) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, decoded.source);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, decoded.width, decoded.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, decoded.pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return { texture, width: decoded.width, height: decoded.height };
  }

  readonly #generated = new Map<string, GpuTexture>();

  /** The client's own images (colorSelect.ts): the colour wheel, and the value bar's white. */
  #generatedTexture(kind: "colorWheel" | "colorValue"): GpuTexture {
    let gpu = this.#generated.get(kind);
    if (!gpu) {
      gpu = kind === "colorWheel"
        ? this.#upload({ width: 128, height: 128, pixels: colorWheelPixels(), format: "bgra" })
        : this.#upload({ width: 8, height: 8, pixels: new Uint8Array(8 * 8 * 4).fill(255), format: "bgra" });
      this.#generated.set(kind, gpu);
    }
    return gpu;
  }

  /** The texture for a client file, loading it on first use (drawn from the frame it arrives). */
  #texture(file: string, round = false): GpuTexture | undefined {
    const key = texturePath(file).toLowerCase() + (round ? "|round" : "");
    const cached = this.#textures.get(key);
    if (cached !== undefined) return typeof cached === "string" ? undefined : cached;
    this.#textures.set(key, "pending");
    void this.#load(texturePath(file)).then((decoded) => {
      if (!decoded) {
        this.#textures.set(key, "missing");
        this.missing.add(file);
        return;
      }
      if (!this.#disposed) this.#textures.set(key, this.#upload(round ? roundCut(decoded) : decoded));
    }, () => {
      this.#textures.set(key, "missing");
      this.missing.add(file);
    });
    return undefined;
  }

  // ------------------------------------------------------------------ batching

  #flush(): void {
    if (this.#count === 0 || !this.#batchTexture) { this.#count = 0; return; }
    const gl = this.#gl;
    gl.bindTexture(gl.TEXTURE_2D, this.#batchTexture.texture);
    const blend = this.#batchBlend;
    if (blend === "DISABLE" || blend === "ALPHAKEY") gl.disable(gl.BLEND);
    else {
      gl.enable(gl.BLEND);
      if (blend === "ADD") gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      else if (blend === "MOD") gl.blendFunc(gl.DST_COLOR, gl.ZERO);
      else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.uniform1i(this.#uAlphaKey, blend === "ALPHAKEY" ? 1 : 0);
    // A texture drawn once is clamped at its edges, as the client draws it; only tiling repeats. With
    // REPEAT a texture's border pixels blend with the opposite border (seams between the pieces of a
    // parchment background).
    gl.bindSampler(0, this.#sampler(this.#batchRepeat));
    gl.bufferData(gl.ARRAY_BUFFER, this.#vertices.subarray(0, this.#count * FLOATS), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, this.#count);
    this.#count = 0;
  }

  #sampler(repeat: boolean): WebGLSampler {
    const gl = this.#gl;
    const existing = repeat ? this.#repeatSampler : this.#clampSampler;
    if (existing) return existing;
    const sampler = gl.createSampler()!;
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, wrap);
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, wrap);
    if (repeat) this.#repeatSampler = sampler; else this.#clampSampler = sampler;
    return sampler;
  }

  #batch(texture: GpuTexture, blend: string, repeat: boolean): void {
    if (texture === this.#batchTexture && blend === this.#batchBlend && repeat === this.#batchRepeat) return;
    this.#flush();
    this.#batchTexture = texture;
    this.#batchBlend = blend;
    this.#batchRepeat = repeat;
  }

  /** Triangles of (x, y, u, v) points in screen units, in one color. */
  #triangles(points: readonly (readonly [number, number, number, number])[], texture: GpuTexture, color: Color, blend: string, clamp = false): void {
    this.#batch(texture, blend, !clamp && points.some(([, , u, v]) => u < 0 || u > 1 || v < 0 || v > 1));
    while ((this.#count + points.length) * FLOATS > this.#vertices.length) {
      const grown = new Float32Array(this.#vertices.length * 2);
      grown.set(this.#vertices);
      this.#vertices = grown;
    }
    for (const [x, y, u, v] of points) {
      this.#vertices.set([x, y, u, v, color.r, color.g, color.b, color.a, 0], this.#count * FLOATS);
      this.#count++;
    }
  }

  /** One quad: corners in screen units, texture coordinates as UL, LL, UR, LR, per-corner colors. */
  #quad(rect: Rect, texture: GpuTexture, uv: Corners, colors: readonly [Color, Color, Color, Color], blend: string, desaturate = false): void {
    this.#batch(texture, blend, uv.some((value) => value < -1e-4 || value > 1 + 1e-4));
    if ((this.#count + 6) * FLOATS > this.#vertices.length) {
      const grown = new Float32Array(this.#vertices.length * 2);
      grown.set(this.#vertices);
      this.#vertices = grown;
    }
    const l = rect.left, r = rect.left + rect.width, b = rect.bottom, t = rect.bottom + rect.height;
    // UL, LL, UR, LR as (x, y, u, v, color index).
    const corners: [number, number, number, number, number][] = [
      [l, t, uv[0], uv[1], 0], [l, b, uv[2], uv[3], 1], [r, t, uv[4], uv[5], 2], [r, b, uv[6], uv[7], 3],
    ];
    for (const index of [0, 1, 2, 2, 1, 3]) {
      const [x, y, u, v, c] = corners[index]!;
      const color = colors[c]!;
      this.#vertices.set([x, y, u, v, color.r, color.g, color.b, color.a, desaturate ? 1 : 0], this.#count * FLOATS);
      this.#count++;
    }
    this.quads++;
  }

  // ------------------------------------------------------------------ the frame

  /**
   * An icon the cursor carries (an item picked up) and where the pointer is, in interface units. The
   * client makes it the hardware cursor: 32 × 32 device pixels hanging down-right from the hotspot
   * (Onixaz/benilla-wotlk `benilla-app/src/cursor.rs`, `ui_script/extract/mod.rs` cursor_icon_quad).
   */
  cursor: { icon: string; x: number; y: number } | undefined;

  /** The page's WebGL2 context, which the 3D world draws into first. */
  get gl(): WebGL2RenderingContext {
    return this.#gl;
  }

  /** Draws the interface; `clear` false keeps what was drawn before (the 3D world). */
  render(width: number, height: number, state: InteractionState, clear = true): void {
    const gl = this.#gl;
    const screen = { left: 0, bottom: 0, width: 768 * width / height, height: 768 };
    this.#layout.screen = screen;
    this.#layout.invalidate();
    this.#text.unit = height / 768;
    gl.viewport(0, 0, width, height);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    if (clear) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.useProgram(this.#program);
    gl.uniform2f(this.#uScreen, screen.width, screen.height);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    const stride = FLOATS * 4;
    const attribute = (name: string, size: number, offset: number) => {
      const at = gl.getAttribLocation(this.#program, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset * 4);
    };
    attribute("aPos", 2, 0);
    attribute("aUv", 2, 2);
    attribute("aColor", 4, 4);
    attribute("aDesat", 1, 8);
    this.quads = 0;
    const ordered = this.#drawOrder();
    const unitPixels = height / 768;
    if (this.worldLabels) this.#drawLabels(this.worldLabels(), unitPixels);
    for (let start = 0; start < ordered.length;) {
      let end = start + 1;
      while (end < ordered.length && ordered[end]!.strata === ordered[start]!.strata && ordered[end]!.level === ordered[start]!.level) end++;
      this.#drawBucket(ordered.slice(start, end), state, unitPixels);
      start = end;
    }
    if (this.cursor) {
      const size = 32 / unitPixels;
      const icon = new Texture(undefined);
      icon.file = this.cursor.icon;
      this.#drawTexture(icon, { left: this.cursor.x, bottom: this.cursor.y - size, width: size, height: size }, 1);
    }
    this.#flush();
    // The 3D world samples with its textures' own parameters.
    gl.bindSampler(0, null);
  }

  /** The world's labels under every frame; a label's text is drawn again only when it or its size changes. */
  #drawLabels(labels: readonly WorldLabel[], unitPixels: number): void {
    const seen = new Set<string>();
    for (const label of labels) {
      if (label.icon !== undefined) {
        // A raid target icon: its cell of the four by four texture.
        const icon = this.#iconTexture ??= new Texture(undefined);
        icon.file = RAID_TARGET_ICONS;
        const [u, v] = [(label.icon & 3) * 0.25, (label.icon >> 2) * 0.25];
        icon.texCoord = [u, v, u, v + 0.25, u + 0.25, v, u + 0.25, v + 0.25];
        this.#drawTexture(icon, { left: label.x - label.height / 2, bottom: label.y, width: label.height, height: label.height }, 1);
        continue;
      }
      // Sizes in steps of a quarter unit, so a moving camera does not draw the text anew each frame.
      const size = Math.round(label.height * 4) / 4;
      if (size * unitPixels < 4) continue;
      let text = this.#labels.get(label.key);
      if (!text) this.#labels.set(label.key, (text = new FontString(undefined)));
      seen.add(label.key);
      text.text = label.text;
      const alpha = label.alpha ?? 1;
      Object.assign(text.font.props, { file: UNIT_NAME_FONT, height: size, color: { ...label.color, a: alpha }, justifyH: "CENTER", justifyV: "BOTTOM" },
        label.shadow ? { shadowColor: { r: 0, g: 0, b: 0, a: alpha / 2 }, shadowOffset: { x: 1, y: -1 } } : {});
      const width = Math.ceil(this.#text.width(text)) + 2;
      this.#drawText(text, { left: label.x - width / 2, bottom: label.y, width, height: size * 1.3 }, 1, unitPixels);
    }
    for (const [key, text] of this.#labels) {
      if (seen.has(key)) continue;
      const cached = this.#texts.get(text);
      if (cached) this.#gl.deleteTexture(cached.gpu.texture);
      this.#texts.delete(text);
      this.#labels.delete(key);
    }
  }

  /** Visible frames in the client's drawing order. */
  #drawOrder(): Frame[] {
    const ordered: Frame[] = [];
    const visit = (frame: Frame) => {
      if (!frame.shown) return;
      ordered.push(frame);
      for (const child of frame.children) visit(child);
    };
    for (const frame of this.#runtime.frames) if (!frame.parent) visit(frame);
    const strata = (frame: Frame) => STRATA.indexOf(frame.strata);
    const position = new Map(ordered.map((frame, index) => [frame, index]));
    return ordered.sort((a, b) => strata(a) - strata(b) || a.level - b.level || position.get(a)! - position.get(b)!);
  }

  #alpha(region: Region): number {
    let alpha = 1;
    for (let r: Region | undefined = region; r; r = r.parent) alpha *= shownAlpha(r);
    return alpha;
  }

  /** One strata/level bucket: backdrops, then each layer across the frames (textures, then text), then edit box text. */
  #drawBucket(frames: Frame[], state: InteractionState, unitPixels: number): void {
    const prepared = frames.map((frame) => this.#prepare(frame, state)).filter((each): each is PreparedFrame => each !== undefined);
    for (const each of prepared) if (each.frame.backdrop && each.rect) { this.#clipTo(each.clip, unitPixels); this.#drawBackdrop(each.frame, each.rect, each.alpha); }
    for (const layer of DRAW_LAYERS) {
      for (const each of prepared) { this.#clipTo(each.clip, unitPixels); this.#drawLayer(each, layer, "texture", unitPixels); }
      for (const each of prepared) { this.#clipTo(each.clip, unitPixels); this.#drawLayer(each, layer, "text", unitPixels); }
    }
    for (const each of prepared) if (each.frame.type === "EditBox" && each.rect) { this.#clipTo(each.clip, unitPixels); this.#drawEditBox(each.frame, each.rect, each.alpha, state, unitPixels); }
    this.#clipTo(undefined, unitPixels);
  }

  #clip: Rect | undefined;

  /** Draws from here on only inside `rect` (a scroll frame's), or everywhere. */
  #clipTo(rect: Rect | undefined, unitPixels: number): void {
    const same = rect === this.#clip || (rect && this.#clip && rect.left === this.#clip.left && rect.bottom === this.#clip.bottom && rect.width === this.#clip.width && rect.height === this.#clip.height);
    if (same) return;
    this.#flush();
    this.#clip = rect;
    const gl = this.#gl;
    if (!rect) { gl.disable(gl.SCISSOR_TEST); return; }
    gl.enable(gl.SCISSOR_TEST);
    const x = Math.floor(rect.left * unitPixels), y = Math.floor(rect.bottom * unitPixels);
    gl.scissor(x, y, Math.max(0, Math.ceil((rect.left + rect.width) * unitPixels) - x), Math.max(0, Math.ceil((rect.bottom + rect.height) * unitPixels) - y));
  }

  /** The part of the screen the scroll frames around a frame show. */
  #clipOf(frame: Frame): Rect | undefined {
    let clip: Rect | undefined;
    for (let parent = frame.parent; parent; parent = parent.parent) {
      if (parent.type !== "ScrollFrame") continue;
      const rect = this.#layout.rect(parent);
      if (!rect) continue;
      if (!clip) { clip = rect; continue; }
      const left = Math.max(clip.left, rect.left), bottom = Math.max(clip.bottom, rect.bottom);
      const right = Math.min(clip.left + clip.width, rect.left + rect.width), top = Math.min(clip.bottom + clip.height, rect.bottom + rect.height);
      clip = { left, bottom, width: Math.max(0, right - left), height: Math.max(0, top - bottom) };
    }
    return clip;
  }

  #prepare(frame: Frame, state: InteractionState): PreparedFrame | undefined {
    // A frame without a position of its own still draws the regions that have one (AccountLogin.xml
    // has an anchorless frame whose only font string is anchored to the login button); only the
    // frame's own parts — backdrop, edit box text, anchorless state textures — need its rectangle.
    const rect = this.#layout.rect(frame);
    const alpha = this.#alpha(frame);
    if (alpha <= 0) return undefined;

    const isButton = frame.type === "Button" || frame.type === "CheckButton";
    const disabled = Boolean(frame.state.get("disabled"));
    const hover = state.hover === frame || Boolean(frame.state.get("highlightLocked"));
    const pushed = isButton && !disabled && (state.pressed === frame || frame.state.get("buttonState") === "PUSHED");
    const stateTextures = new Set(BUTTON_STATE_TEXTURES.map((key) => frame.state.get(key)).filter((t): t is Texture => t instanceof Texture));
    const active = new Set<Texture>();
    if (isButton) {
      const normal = frame.state.get("normalTexture") as Texture | undefined;
      const pushedTexture = frame.state.get("pushedTexture") as Texture | undefined;
      const disabledTexture = frame.state.get("disabledTexture") as Texture | undefined;
      const shown = disabled ? disabledTexture ?? normal : pushed ? pushedTexture ?? normal : normal;
      if (shown) active.add(shown);
      if (hover && !disabled) {
        const highlight = frame.state.get("highlightTexture") as Texture | undefined;
        if (highlight) active.add(highlight);
      }
      if (frame.state.get("checked")) {
        const checked = (disabled ? frame.state.get("disabledCheckedTexture") : undefined) ?? frame.state.get("checkedTexture");
        if (checked instanceof Texture) active.add(checked);
      }
      // The button's text in its state's font.
      const text = frame.state.get("fontString");
      const font = (disabled ? frame.state.get("disabledFont") : hover ? frame.state.get("highlightFont") : undefined) ?? frame.state.get("normalFont");
      if (text instanceof FontString && font instanceof FontObject) text.font.parentFont = font;
    }
    for (const texture of ["thumbTexture", "barTexture"]) {
      const t = frame.state.get(texture);
      if (t instanceof Texture) active.add(t);
    }
    return { frame, rect, alpha, hover, pushed, stateTextures, active, clip: this.#clipOf(frame) };
  }

  #drawMinimap(rect: Rect, alpha: number): void {
    const view = this.minimap?.();
    if (!view) return;
    const cx = rect.left + rect.width / 2, cy = rect.bottom + rect.height / 2;
    const color = { r: 1, g: 1, b: 1, a: alpha };
    for (const { file, points } of minimapTriangles(view, cx, cy, Math.min(rect.width, rect.height) / 2)) {
      const texture = this.#texture(file);
      if (texture) this.#triangles(points, texture, color, "BLEND");
    }
    const groupArrow = view.groupBlips?.length ? this.#texture("Interface\\Minimap\\Rotating-MinimapGroupArrow") : undefined;
    if (groupArrow) {
      const radius = Math.min(rect.width, rect.height) / 2;
      for (const blip of view.groupBlips ?? []) {
        const points = groupArrowTriangles(view, blip, cx, cy, radius);
        if (points) this.#triangles(points, groupArrow, color, "BLEND", true);
      }
    }
    const dots = view.groupBlips?.length ? this.#texture("Interface\\Minimap\\PartyRaidBlips") : undefined;
    if (dots) {
      const radius = Math.min(rect.width, rect.height) / 2;
      for (const blip of view.groupBlips ?? []) {
        const points = blipTriangles(view, blip, cx, cy, radius, 4);
        if (points) this.#triangles(points, dots, color, "BLEND");
      }
    }
    const icons = view.blips?.length ? this.#texture("Interface\\Minimap\\ObjectIcons") : undefined;
    if (icons) {
      const radius = Math.min(rect.width, rect.height) / 2;
      for (const blip of view.blips ?? []) {
        const points = blipTriangles(view, blip, cx, cy, radius);
        if (points) this.#triangles(points, icons, color, "BLEND");
      }
    }
    const arrow = this.#texture("Interface\\Minimap\\MinimapArrow");
    if (arrow) this.#triangles(arrowTriangles(cx, cy, view.facing), arrow, color, "BLEND");
  }

  /** A frame's textures or font strings of one draw layer. */
  #drawLayer(prepared: PreparedFrame, layer: (typeof DRAW_LAYERS)[number], kind: "texture" | "text", unitPixels: number): void {
    const { frame, rect, alpha, hover, pushed, stateTextures, active } = prepared;
    // The Minimap frame's own picture, under its layers (the map, then the player's arrow).
    if (frame.type === "Minimap" && layer === "BACKGROUND" && kind === "texture" && rect) this.#drawMinimap(rect, alpha);
    for (const region of frame.regions) {
      if (!(region instanceof Texture || region instanceof FontString) || region.layer !== layer) continue;
      if ((kind === "texture") !== (region instanceof Texture)) continue;
      if (region instanceof Texture && stateTextures.has(region) && !active.has(region)) continue;
      if (layer === "HIGHLIGHT" && !hover && !(region instanceof Texture && active.has(region))) continue;
      if (!region.shown) continue;
      const own = this.#layout.rect(region) ?? (region instanceof Texture && stateTextures.has(region) ? rect : undefined);
      if (!own) continue;
      const regionAlpha = alpha * shownAlpha(region);
      if (region instanceof Texture && frame.type === "StatusBar" && region === frame.state.get("barTexture")) {
        this.#drawStatusBar(frame, region, own, regionAlpha);
      } else if (region instanceof Texture) this.#drawTexture(region, own, regionAlpha);
      else if (region instanceof FontString) {
        const offset = pushed && region === frame.state.get("fontString")
          ? (frame.state.get("pushedTextOffset") as { x: number; y: number } | undefined) : undefined;
        this.#drawText(region, offset ? { ...own, left: own.left + offset.x, bottom: own.bottom + offset.y } : own, regionAlpha, unitPixels);
      }
    }
    if (frame.type === "Cooldown" && kind === "texture" && rect) this.#drawCooldown(frame, layer, rect, alpha);
  }

  /** A Cooldown's sweep and flash (ARTWORK) and its edge (OVERLAY); src/ui/cooldowns.ts. */
  #drawCooldown(frame: Frame, layer: (typeof DRAW_LAYERS)[number], rect: Rect, alpha: number): void {
    const state = cooldownState(frame);
    const paint = state && cooldownPaint(state, frame.effectiveScale());
    if (!paint) return;
    // Unit coordinates (x right, y down from the top-left corner) to the screen.
    const at = ([x, y]: readonly [number, number]) => [rect.left + x * rect.width, rect.bottom + (1 - y) * rect.height] as const;
    const quad = (file: string, uvs: QuadUvs, color: Color, blend: string) => {
      const gpu = this.#texture(file);
      if (!gpu) return;
      // UL, LL, UR, LR from top-left, top-right, bottom-right, bottom-left.
      const [tl, tr, br, bl] = uvs;
      this.#quad(rect, gpu, [tl[0], tl[1], bl[0], bl[1], tr[0], tr[1], br[0], br[1]], [color, color, color, color], blend);
    };
    if (layer === "ARTWORK") {
      if (paint.swipe.length >= 2) {
        // star4.blp is opaque, so its black tint alone shows: drawn with the plain white texture.
        const centre = at([0.5, 0.5]);
        const points: [number, number, number, number][] = [];
        for (let i = 0; i + 1 < paint.swipe.length; i++) {
          const [a, b] = [at(paint.swipe[i]!), at(paint.swipe[i + 1]!)];
          points.push([centre[0], centre[1], 0.5, 0.5], [a[0], a[1], 0, 0], [b[0], b[1], 1, 1]);
        }
        this.#triangles(points, this.#white, { r: 0, g: 0, b: 0, a: alpha * COOLDOWN_SWIPE_ALPHA }, "BLEND");
      }
      if (paint.flash) quad(COOLDOWN_STAR, paint.flash.uvs, { ...COOLDOWN_FLASH_RGB, a: alpha * paint.flash.alpha }, "ADD");
    } else if (layer === "OVERLAY" && paint.edge) quad(COOLDOWN_EDGE, paint.edge, { r: 1, g: 1, b: 1, a: alpha }, "BLEND");
  }

  /**
   * A status bar's texture covers the value's share of min..max: from the left (horizontal) or the
   * bottom (vertical), cropped to that share, tinted with the bar color.
   */
  #drawStatusBar(frame: Frame, bar: Texture, rect: Rect, alpha: number): void {
    const min = (frame.state.get("min") as number | undefined) ?? 0;
    const max = (frame.state.get("max") as number | undefined) ?? 0;
    const value = (frame.state.get("value") as number | undefined) ?? 0;
    const share = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
    if (share <= 0) return;
    const vertical = frame.state.get("orientation") === "VERTICAL";
    const [l, t, , b, r] = [bar.texCoord[0]!, bar.texCoord[1]!, 0, bar.texCoord[3]!, bar.texCoord[4]!];
    const crop = (vertical
      ? [l, b - (b - t) * share, l, b, r, b - (b - t) * share, r, b]
      : [l, t, l, b, l + (r - l) * share, t, l + (r - l) * share, b]);
    const shown = vertical
      ? { ...rect, height: rect.height * share }
      : { ...rect, width: rect.width * share };
    const color = frame.state.get("barColor") as Color | undefined;
    const saved = { texCoord: bar.texCoord, vertexColor: bar.vertexColor };
    bar.texCoord = crop;
    if (color) bar.vertexColor = { r: color.r * saved.vertexColor.r, g: color.g * saved.vertexColor.g, b: color.b * saved.vertexColor.b, a: color.a * saved.vertexColor.a };
    try {
      this.#drawTexture(bar, shown, alpha);
    } finally {
      bar.texCoord = saved.texCoord;
      bar.vertexColor = saved.vertexColor;
    }
  }

  /** A unit's portrait texture, from the 3D world (SetPortraitTexture). */
  portrait: (guid: bigint) => WebGLTexture | undefined = () => undefined;

  #drawTexture(texture: Texture, rect: Rect, alpha: number): void {
    // A unit's portrait (SetPortraitTexture): drawn by the 3D world, nothing until it is there.
    let gpu: GpuTexture | undefined;
    if (texture.portrait !== undefined) {
      const portrait = this.portrait(texture.portrait);
      if (!portrait) return;
      gpu = { texture: portrait, width: 128, height: 128 };
    } else {
      // A texture without an image draws nothing, unless it is a color (SetTexture(r, g, b) or <Color>)
      // or an image the client makes (a ColorSelect's wheel and value bar).
      if (texture.generated && !texture.file) gpu = this.#generatedTexture(texture.generated);
      else {
        if (!texture.file && !texture.solid) return;
        gpu = texture.file ? this.#texture(texture.file, texture.round) : this.#white;
      }
    }
    if (!gpu) return;
    const base = texture.solid ?? WHITE;
    const tint = (c: Color): Color => ({
      r: c.r * base.r * texture.vertexColor.r, g: c.g * base.g * texture.vertexColor.g,
      b: c.b * base.b * texture.vertexColor.b, a: c.a * base.a * texture.vertexColor.a * alpha,
    });
    let colors: [Color, Color, Color, Color] = [tint(WHITE), tint(WHITE), tint(WHITE), tint(WHITE)];
    const g = texture.gradient;
    if (g) {
      const min = tint(g.min);
      const max = tint(g.max);
      // UL, LL, UR, LR: horizontal runs min → max left to right, vertical bottom to top.
      colors = g.orientation === "VERTICAL" ? [max, min, max, min] : [min, min, max, max];
    }
    this.#quad(rect, gpu, texture.texCoord as unknown as Corners, colors, texture.blendMode, texture.desaturated);
  }

  #drawText(text: FontString, rect: Rect, alpha: number, unitPixels: number): void {
    if (!text.text) return;
    const width = rect.width * unitPixels;
    const height = rect.height * unitPixels;
    if (width < 1 || height < 1) return;
    const key = [text.text, width.toFixed(1), height.toFixed(1), JSON.stringify(text.font.resolve("color")),
      text.font.resolve("file"), text.font.resolve("height"), text.font.resolve("flags"), text.font.resolve("justifyH"),
      text.font.resolve("justifyV"), JSON.stringify(text.font.resolve("shadowColor")),
      text.alphaGradient ? `${Math.floor(text.alphaGradient.start)}/${text.alphaGradient.length}` : ""].join("\u0001");
    // The rectangle carries the region's effective scale; the font size and the wrap width must too.
    const scaled = unitPixels * this.#layout.scaleOf(text);
    this.#drawTextTexture(text, `${key}\u0001${scaled}`, () => this.#text.draw(text, width, height, scaled), rect, alpha);
  }

  #drawTextTexture(owner: FontString | Frame, key: string, draw: () => OffscreenCanvas, rect: Rect, alpha: number): void {
    let cached = this.#texts.get(owner);
    if (!cached || cached.key !== key) {
      const canvas = draw();
      if (cached) this.#gl.deleteTexture(cached.gpu.texture);
      cached = { key, gpu: this.#upload({ width: canvas.width, height: canvas.height, source: canvas }) };
      this.#texts.set(owner, cached);
    }
    const color = { r: 1, g: 1, b: 1, a: alpha };
    this.#quad(rect, cached.gpu, FULL, [color, color, color, color], "BLEND");
  }

  /** The text an edit box draws, as a font string: from its top when multi-line, else in its middle. */
  #editProxy(frame: Frame, shown: string): FontString {
    const font = frame.state.get("font") as FontObject | undefined;
    const multiLine = Boolean(frame.state.get("multiLine"));
    const proxy = new FontString(undefined);
    proxy.text = shown;
    proxy.font.parentFont = font;
    proxy.font.props.justifyH = font?.resolve("justifyH") ?? "LEFT";
    proxy.font.props.justifyV = multiLine ? "TOP" : "MIDDLE";
    proxy.wordWrap = multiLine;
    return proxy;
  }

  /** A box's caret (x, y, w, h) in its own units: y down from the text's top, negative; w 2. */
  #caret(frame: Frame, innerWidth: number): [number, number, number, number] {
    const value = (frame.state.get("text") as string | undefined) ?? "";
    const shown = frame.state.get("password") ? "*".repeat([...value].length) : value;
    const proxy = this.#editProxy(frame, shown);
    const cursor = Math.min((frame.state.get("cursor") as number | undefined) ?? [...shown].length, [...shown].length);
    const caret = this.#text.caret(proxy, cursor, frame.state.get("multiLine") ? innerWidth : undefined);
    return [caret.x, -caret.row * caret.lineHeight, 2, caret.lineHeight];
  }

  /** The runtime's caret measure (UiRuntime.caretOf): the box's caret from its placed rectangle. */
  caretOf(frame: Frame): [number, number, number, number] | undefined {
    const rect = this.#layout.rect(frame);
    if (!rect) return undefined;
    const insets = (frame.state.get("textInsets") as number[] | undefined) ?? [0, 0, 0, 0];
    return this.#caret(frame, rect.width / this.#layout.scaleOf(frame) - insets[0]! - insets[1]!);
  }

  #drawEditBox(frame: Frame, rect: Rect, alpha: number, state: InteractionState, unitPixels: number): void {
    const value = (frame.state.get("text") as string | undefined) ?? "";
    const focused = this.#runtime.focused === frame;
    const blink = focused && Math.floor(state.now / 500) % 2 === 0;
    const shown = frame.state.get("password") ? "*".repeat([...value].length) : value;
    const font = frame.state.get("font") as FontObject | undefined;
    const insets = (frame.state.get("textInsets") as number[] | undefined) ?? [0, 0, 0, 0];
    const scale = this.#layout.scaleOf(frame);
    const inner = {
      left: rect.left + insets[0]! * scale, bottom: rect.bottom + insets[3]! * scale,
      width: rect.width - (insets[0]! + insets[1]!) * scale, height: rect.height - (insets[2]! + insets[3]!) * scale,
    };
    const multiLine = Boolean(frame.state.get("multiLine"));
    const proxy = this.#editProxy(frame, shown);
    const width = inner.width * unitPixels;
    const height = inner.height * unitPixels;
    if (width < 1 || height < 1) return;
    // The font size and the wrap width carry the frame's effective scale, as the rectangle does.
    if (shown) {
      this.#drawTextTexture(frame, `${shown}\u0001${width}\u0001${height}\u0001${font?.resolve("file")}\u0001${scale}\u0001${multiLine}`,
        () => this.#text.draw(proxy, width, height, unitPixels * scale), inner, alpha);
    }
    // The caret where the cursor is: after the text before it, wrapped the same way.
    const caret = this.#caret(frame, inner.width / scale);
    const [caretX, caretY] = caret;
    const key = caret.join("|");
    if (frame.state.get("caretFired") !== key) {
      frame.state.set("caretFired", key);
      this.#runtime.cursorChanged(frame, ...caret);
    }
    if (!blink) return;
    const rowHeight = caret[3] * scale;
    const top = multiLine ? inner.bottom + inner.height + caretY * scale : inner.bottom + (inner.height + rowHeight) / 2;
    // One caret text per box (its texture cached apart from the box's text).
    let bar = frame.state.get("caretText") as FontString | undefined;
    if (!bar) {
      bar = new FontString(undefined);
      bar.text = "|";
      bar.font.props.justifyH = "LEFT";
      bar.font.props.justifyV = "TOP";
      frame.state.set("caretText", bar);
    }
    bar.font.parentFont = font;
    const caretText = bar;
    const caretRect = { left: inner.left + caretX * scale - 1 * scale, bottom: top - rowHeight, width: rowHeight, height: rowHeight };
    this.#drawTextTexture(caretText, `caret\u0001${rowHeight}\u0001${font?.resolve("file")}\u0001${scale}`,
      () => this.#text.draw(caretText, caretRect.width * unitPixels, caretRect.height * unitPixels, unitPixels * scale), caretRect, alpha);
  }

  #drawBackdrop(frame: Frame, rect: Rect, alpha: number): void {
    const backdrop = frame.backdrop!;
    const scale = this.#layout.scaleOf(frame);
    const tint = (c: Color): Color => ({ ...c, a: c.a * alpha });
    if (backdrop.bgFile) {
      const gpu = this.#texture(backdrop.bgFile);
      if (gpu) {
        const i = backdrop.insets;
        const inner = {
          left: rect.left + i.left * scale, bottom: rect.bottom + i.bottom * scale,
          width: rect.width - (i.left + i.right) * scale, height: rect.height - (i.top + i.bottom) * scale,
        };
        const tile = backdrop.tile && backdrop.tileSize > 0;
        const u = tile ? inner.width / (backdrop.tileSize * scale) : 1;
        const v = tile ? inner.height / (backdrop.tileSize * scale) : 1;
        const c = tint(backdrop.color);
        this.#quad(inner, gpu, [0, 0, 0, v, u, 0, u, v], [c, c, c, c], "BLEND");
      }
    }
    if (backdrop.edgeFile && backdrop.edgeSize > 0) {
      const gpu = this.#texture(backdrop.edgeFile);
      if (!gpu) return;
      const e = backdrop.edgeSize * scale;
      const c = tint(backdrop.borderColor);
      const colors: [Color, Color, Color, Color] = [c, c, c, c];
      const piece = (index: number) => [index / 8, (index + 1) / 8] as const;
      const l = rect.left, b = rect.bottom, w = rect.width, h = rect.height;
      const vertical = Math.max(0, (h - 2 * e) / e);
      const horizontal = Math.max(0, (w - 2 * e) / e);
      const [l0, l1] = piece(0), [r0, r1] = piece(1), [t0, t1] = piece(2), [b0, b1] = piece(3);
      // Left and right run down their strip; top and bottom use their strips turned on their side.
      this.#quad({ left: l, bottom: b + e, width: e, height: h - 2 * e }, gpu, [l0, 0, l0, vertical, l1, 0, l1, vertical], colors, "BLEND");
      this.#quad({ left: l + w - e, bottom: b + e, width: e, height: h - 2 * e }, gpu, [r0, 0, r0, vertical, r1, 0, r1, vertical], colors, "BLEND");
      this.#quad({ left: l + e, bottom: b + h - e, width: w - 2 * e, height: e }, gpu, [t0, horizontal, t1, horizontal, t0, 0, t1, 0], colors, "BLEND");
      this.#quad({ left: l + e, bottom: b, width: w - 2 * e, height: e }, gpu, [b0, horizontal, b1, horizontal, b0, 0, b1, 0], colors, "BLEND");
      const corner = (index: number, left: number, bottom: number) => {
        const [u0, u1] = piece(index);
        this.#quad({ left, bottom, width: e, height: e }, gpu, [u0, 0, u0, 1, u1, 0, u1, 1], colors, "BLEND");
      };
      corner(4, l, b + h - e);
      corner(5, l + w - e, b + h - e);
      corner(6, l, b);
      corner(7, l + w - e, b);
    }
  }

  /** The topmost mouse-enabled visible frame under a point in screen units. */
  hitTest(x: number, y: number): Frame | undefined {
    const order = this.#drawOrder();
    for (let index = order.length - 1; index >= 0; index--) {
      const frame = order[index]!;
      if (!frame.mouseEnabled || !frame.isVisible()) continue;
      const rect = this.#layout.rect(frame);
      if (!rect) continue;
      const scale = this.#layout.scaleOf(frame);
      const i = frame.hitRectInsets;
      if (x >= rect.left + i.left * scale && x <= rect.left + rect.width - i.right * scale
        && y >= rect.bottom + i.bottom * scale && y <= rect.bottom + rect.height - i.top * scale) return frame;
    }
    return undefined;
  }
}

/** A copy of an image cut round: outside the circle in its square transparent (SetPortraitToTexture). */
function roundCut(decoded: DecodedTexture): DecodedTexture {
  const { width, height } = decoded;
  const pixels = new Uint8Array(decoded.pixels);
  const [cx, cy, r] = [width / 2, height / 2, Math.min(width, height) / 2];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > r * r) pixels[(y * width + x) * 4 + 3] = 0;
    }
  }
  return { ...decoded, pixels };
}
