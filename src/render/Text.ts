// Text with the client's own fonts: measuring (for layout and GetStringWidth) and rasterizing a font
// string into a canvas the renderer uploads as a texture. Understands the client's inline codes
// `|cAARRGGBB…|r` (color), `|n` and `\n` (line break) and `||` (a literal bar).

import type { Color, FontString } from "../ui/objects.ts";
import type { TextMeasure } from "../ui/Layout.ts";

interface Run { text: string; color: Color | undefined }
type Line = Run[];
/** A wrapped row; `forced` when a word wider than the row was broken inside it. */
type Row = Line & { forced?: boolean };

/**
 * The engine's truncation marker: three ASCII dots, not the `…` glyph (samwhosung/benilla
 * `ui_text/layout/overflow.rs`, traced from the 1.12 Wow.exe, `.rdata 0x800188`).
 */
export const ELLIPSIS = "...";

/** Break opportunities: after a space, and after a joiner (`-`, `:`, `/`) inside a word (line kernel 0x5c778e). */
const SEGMENTS = /(?<= )|(?<=[-:/])(?=[^ ])/;

/** The plain characters of a run list, and the same list cut after `count` of them. */
function cut(lines: Line[], count: number): Line[] {
  const out: Line[] = [];
  let left = count;
  for (const line of lines) {
    if (left <= 0) break;
    const row: Line = [];
    for (const run of line) {
      if (left <= 0) break;
      const text = [...run.text].slice(0, left).join("");
      left -= [...run.text].length;
      row.push({ text, color: run.color });
    }
    out.push(row);
    left -= out.length < lines.length ? 1 : 0; // the line break counts as a character
  }
  return out;
}

const characters = (lines: Line[]) => lines.reduce((sum, line) => sum + line.reduce((n, run) => n + [...run.text].length, 0), 0) + Math.max(0, lines.length - 1);

/** Splits text into lines of colored runs. */
export function parseText(text: string): Line[] {
  const lines: Line[] = [[]];
  let color: Color | undefined;
  let buffer = "";
  const flush = () => {
    if (buffer) lines.at(-1)!.push({ text: buffer, color });
    buffer = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") { flush(); lines.push([]); continue; }
    if (ch !== "|" || i + 1 >= text.length) { buffer += ch; continue; }
    const code = text[i + 1]!;
    if (code === "|") { buffer += "|"; i++; continue; }
    if (code === "n") { flush(); lines.push([]); i++; continue; }
    if (code === "r") { flush(); color = undefined; i++; continue; }
    // A link: |H<data>|h<shown text>|h. Only the shown text is drawn.
    if (code === "H") {
      const end = text.indexOf("|h", i + 2);
      if (end >= 0) { i = end + 1; continue; }
    }
    if (code === "h") { i++; continue; }
    if (code === "4") {
      const end = text.indexOf(";", i + 2);
      const colon = text.indexOf(":", i + 2);
      if (end > 0 && colon > 0 && colon < end) {
        const before = lines.flat().map((run) => run.text).join("") + buffer;
        const numbers = before.match(/\d+(?:[.,]\d+)?/g);
        const one = numbers !== null && Number(numbers.at(-1)!.replace(",", ".")) === 1;
        buffer += one ? text.slice(i + 2, colon) : text.slice(colon + 1, end);
        i = end;
        continue;
      }
    }
    if ((code === "c" || code === "C") && /^[0-9a-fA-F]{8}$/.test(text.slice(i + 2, i + 10))) {
      flush();
      const hex = text.slice(i + 2, i + 10);
      color = { a: parseInt(hex.slice(0, 2), 16) / 255, r: parseInt(hex.slice(2, 4), 16) / 255,
        g: parseInt(hex.slice(4, 6), 16) / 255, b: parseInt(hex.slice(6, 8), 16) / 255 };
      i += 9;
      continue;
    }
    buffer += ch;
  }
  flush();
  return lines;
}

const css = (c: Color, alpha = 1) =>
  `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${c.a * alpha})`;

/** The client's fonts as browser font faces, loaded from the gateway. */
export class Fonts {
  readonly #families = new Map<string, string>();
  readonly #faces: FontFace[] = [];
  readonly #url: (path: string) => string;

  constructor(url: (path: string) => string) {
    this.#url = url;
  }

  /** The CSS family for a client font file (`Fonts\FRIZQT__.TTF`); load it first with `load`. */
  family(file: string | undefined): string {
    if (!file) return "sans-serif";
    return this.#families.get(file.toLowerCase()) ?? "sans-serif";
  }

  /** Removes this locale's faces from the page (a language switch loads the other locale's). */
  dispose(): void {
    for (const face of this.#faces.splice(0)) document.fonts.delete(face);
    this.#families.clear();
  }

  async load(files: Iterable<string>): Promise<string[]> {
    const failed: string[] = [];
    await Promise.all([...new Set([...files].map((f) => f.toLowerCase()))].map(async (file) => {
      if (this.#families.has(file)) return;
      const family = `wow-${file.replace(/[^a-z0-9]/g, "-")}`;
      const face = new FontFace(family, `url("${this.#url(file)}")`);
      try {
        await face.load();
        document.fonts.add(face);
        this.#faces.push(face);
        this.#families.set(file, family);
      } catch {
        failed.push(file);
      }
    }));
    return failed;
  }
}

/** Measures and draws font strings; sizes are in interface units, `unit` is device pixels per unit. */
export class TextRenderer implements TextMeasure {
  readonly #fonts: Fonts;
  readonly #canvas: OffscreenCanvas;
  readonly #context: OffscreenCanvasRenderingContext2D;
  unit = 1;

  constructor(fonts: Fonts) {
    this.#fonts = fonts;
    this.#canvas = new OffscreenCanvas(1, 1);
    this.#context = this.#canvas.getContext("2d")!;
  }

  #font(text: FontString, unitPixels: number): { css: string; height: number } {
    const height = text.font.resolve("height") ?? 12;
    const flags = text.font.resolve("flags") ?? "";
    void flags;
    return { css: `${height * unitPixels}px "${this.#fonts.family(text.font.resolve("file"))}"`, height };
  }

  /** The widest line, unwrapped or, given `wrapWidth`, after word wrapping to it. */
  width(text: FontString, wrapWidth?: number): number {
    if (!text.text) return 0;
    const lines = wrapWidth === undefined ? parseText(text.text) : this.#wrap(text, wrapWidth, 1);
    const { css: font } = this.#font(text, 1);
    this.#context.font = font;
    let widest = 0;
    for (const line of lines) {
      widest = Math.max(widest, this.#context.measureText(line.map((run) => run.text).join("")).width);
    }
    return widest;
  }

  /**
   * Where the caret stands after `cursor` characters of `text`, wrapped as it draws to `width`
   * (interface units at scale 1): x along its row, the row, and the row's height (size + spacing).
   */
  caret(text: FontString, cursor: number, width: number | undefined): { x: number; row: number; lineHeight: number } {
    const { height: size } = this.#font(text, 1);
    const lineHeight = size + (text.font.resolve("spacing") ?? 0);
    const prefix = [...text.text].slice(0, Math.max(0, cursor)).join("");
    const rows = this.#rows(parseText(prefix), text, width, 1);
    const last = rows.at(-1) ?? [];
    this.#context.font = this.#font(text, 1).css;
    const x = this.#context.measureText(last.map((run) => run.text).join("")).width;
    return { x, row: Math.max(0, rows.length - 1), lineHeight };
  }

  height(text: FontString, width: number | undefined): number {
    const { height } = this.#font(text, 1);
    const spacing = text.font.resolve("spacing") ?? 0;
    const lines = this.#wrap(text, width, 1).length || 1;
    return lines * height + (lines - 1) * spacing;
  }

  /**
   * The rows `text` draws as, wrapped to `width` (interface units) at `unitPixels`, and cut behind
   * "..." where the engine cuts it (CSimpleFontString 0x771ec0, as samwhosung/benilla traced it in
   * `ui_text/layout/overflow.rs` and `wrap_laws.rs`):
   *   - only a font string with `maxLines`, or with a declared width and height, is cut;
   *   - it allows `maxLines` rows, else as many as wholly fit its height (n·size + (n−1)·gap ≤ height),
   *     at least one;
   *   - without `nonspacewrap`, a word wider than its row ends the text on that row;
   *   - the text then backs off one character at a time behind "..." until it fits.
   */
  #wrap(text: FontString, width: number | undefined, unitPixels: number): Line[] {
    const source = parseText(text.text);
    const rows = this.#rows(source, text, width, unitPixels);
    const { height: size } = this.#font(text, 1);
    const gap = text.font.resolve("spacing") ?? 0;
    const allowed = text.maxLines > 0 ? text.maxLines
      : width && text.height > 0 ? Math.max(1, Math.floor((text.height + gap + 1e-4) / (size + gap))) : undefined;
    if (allowed === undefined) return rows;
    const fits = (candidate: Row[]) => candidate.length <= allowed && (text.nonSpaceWrap || !candidate.some((row) => row.forced));
    if (fits(rows)) return rows;
    for (let count = characters(source) - 1; count >= 0; count--) {
      const shortened = cut(source, count);
      // The marker belongs to the word it ends: no break before it.
      const last = shortened.at(-1) ?? [];
      const tail = last.at(-1);
      const ended = tail ? [...last.slice(0, -1), { text: tail.text + ELLIPSIS, color: tail.color }] : [{ text: ELLIPSIS, color: undefined }];
      shortened.splice(Math.max(0, shortened.length - 1), 1, ended);
      const candidate = this.#rows(shortened, text, width, unitPixels);
      if (fits(candidate)) return candidate;
    }
    return [[{ text: ELLIPSIS, color: undefined }]];
  }

  /** Word wrapping: breaks at spaces and after joiners; a word wider than the row breaks inside it. */
  #rows(source: Line[], text: FontString, width: number | undefined, unitPixels: number): Row[] {
    const { css: font } = this.#font(text, unitPixels);
    this.#context.font = font;
    if (!width || !text.wordWrap) return source;
    const limit = width * unitPixels + 0.5;
    const measure = (value: string) => this.#context.measureText(value).width;
    const out: Row[] = [];
    for (const line of source) {
      let current: Row = [];
      let currentWidth = 0;
      const push = (forced: boolean) => {
        if (forced) current.forced = true;
        out.push(current);
        current = [];
        currentWidth = 0;
      };
      for (const run of line) {
        for (const word of run.text.split(SEGMENTS)) {
          const w = measure(word);
          // A word fits when its visible part does: the space after it may stand past the limit
          // (3.3.5a, measured in a tooltip: 37 × "i " stays one line 233.9 wide, 230.7 without its last space).
          const visible = word.endsWith(" ") ? measure(word.trimEnd()) : w;
          if (currentWidth + visible > limit && currentWidth > 0) push(false);
          if (visible <= limit) {
            current.push({ text: word, color: run.color });
            currentWidth += w;
            continue;
          }
          // Wider than a whole row: broken inside the word, a row at a time.
          let piece = "";
          for (const character of word) {
            if (piece && measure(piece + character) > limit) {
              current.push({ text: piece, color: run.color });
              push(true);
              piece = "";
            }
            piece += character;
          }
          current.push({ text: piece, color: run.color });
          currentWidth = measure(piece);
        }
      }
      out.push(current);
    }
    return out.length > 0 ? out : [[]];
  }

  /**
   * Draws `text` justified inside a box of `width × height` device pixels. Answers the canvas, valid
   * until the next call.
   */
  draw(text: FontString, width: number, height: number, unitPixels: number): OffscreenCanvas {
    const w = Math.max(1, Math.ceil(width));
    const h = Math.max(1, Math.ceil(height));
    if (this.#canvas.width !== w || this.#canvas.height !== h) {
      this.#canvas.width = w;
      this.#canvas.height = h;
    } else this.#context.clearRect(0, 0, w, h);
    const ctx = this.#context;
    const { css: font, height: fontHeight } = this.#font(text, unitPixels);
    const lineHeight = (fontHeight + (text.font.resolve("spacing") ?? 0)) * unitPixels;
    const lines = this.#wrap(text, width / unitPixels, unitPixels);
    const visible = text.maxLines > 0 ? lines.slice(0, text.maxLines) : lines;
    ctx.font = font;
    ctx.textBaseline = "middle";
    const color = text.font.resolve("color") ?? { r: 1, g: 1, b: 1, a: 1 };
    const shadow = text.font.resolve("shadowColor");
    const offset = text.font.resolve("shadowOffset") ?? { x: 0, y: 0 };
    const flags = (text.font.resolve("flags") ?? "").toUpperCase();
    const justifyH = text.font.resolve("justifyH") ?? "CENTER";
    const justifyV = text.font.resolve("justifyV") ?? "MIDDLE";
    const block = visible.length * lineHeight;
    const top = justifyV === "TOP" ? 0 : justifyV === "BOTTOM" ? h - block : (h - block) / 2;
    // SetAlphaGradient: each character's alpha by its place in the text.
    const gradient = text.alphaGradient;
    let characterIndex = 0;
    const alphaAt = (at: number) => (!gradient ? 1 : at < gradient.start ? 1 : Math.max(0, 1 - (at - gradient.start) / gradient.length));
    visible.forEach((line, index) => {
      const widths = line.map((run) => ctx.measureText(run.text).width);
      const total = widths.reduce((a, b) => a + b, 0);
      let x = justifyH === "LEFT" ? 0 : justifyH === "RIGHT" ? w - total : (w - total) / 2;
      const y = top + (index + 0.5) * lineHeight;
      line.forEach((run, runIndex) => {
        const runColor = run.color ?? color;
        if (shadow && shadow.a > 0 && (offset.x !== 0 || offset.y !== 0)) {
          ctx.fillStyle = css(shadow);
          ctx.fillText(run.text, x + offset.x * unitPixels, y - offset.y * unitPixels);
        }
        if (flags.includes("OUTLINE")) {
          ctx.lineWidth = (flags.includes("THICK") ? 2.5 : 1.25) * unitPixels;
          ctx.strokeStyle = "rgba(0, 0, 0, 1)";
          ctx.lineJoin = "round";
          ctx.strokeText(run.text, x, y);
        }
        ctx.fillStyle = css(runColor);
        if (!gradient) ctx.fillText(run.text, x, y);
        else {
          let cx = x;
          for (const character of run.text) {
            ctx.globalAlpha = alphaAt(characterIndex++);
            if (ctx.globalAlpha > 0) ctx.fillText(character, cx, y);
            cx += ctx.measureText(character).width;
          }
          ctx.globalAlpha = 1;
        }
        x += widths[runIndex]!;
      });
    });
    return this.#canvas;
  }
}
