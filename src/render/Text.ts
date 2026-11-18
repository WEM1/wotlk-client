// Text with the client's own fonts: measuring (for layout and GetStringWidth) and rasterizing a font
// string into a canvas the renderer uploads as a texture. Understands the client's inline codes
// `|cAARRGGBB…|r` (color), `|n` and `\n` (line break) and `||` (a literal bar).

import type { Color, FontString } from "../ui/objects.ts";
import type { TextMeasure } from "../ui/Layout.ts";

interface Run { text: string; color: Color | undefined }
type Line = Run[];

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
  readonly #url: (path: string) => string;

  constructor(url: (path: string) => string) {
    this.#url = url;
  }

  /** The CSS family for a client font file (`Fonts\FRIZQT__.TTF`); load it first with `load`. */
  family(file: string | undefined): string {
    if (!file) return "sans-serif";
    return this.#families.get(file.toLowerCase()) ?? "sans-serif";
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

  width(text: FontString): number {
    if (!text.text) return 0;
    const { css: font } = this.#font(text, 1);
    this.#context.font = font;
    let widest = 0;
    for (const line of parseText(text.text)) {
      widest = Math.max(widest, this.#context.measureText(line.map((run) => run.text).join("")).width);
    }
    return widest;
  }

  height(text: FontString, width: number | undefined): number {
    const { height } = this.#font(text, 1);
    const spacing = text.font.resolve("spacing") ?? 0;
    const lines = this.#wrap(text, width, 1).length || 1;
    return lines * height + (lines - 1) * spacing;
  }

  /** Lines after word wrapping to `width` (interface units), measured at `unitPixels`. */
  #wrap(text: FontString, width: number | undefined, unitPixels: number): Line[] {
    const { css: font } = this.#font(text, unitPixels);
    this.#context.font = font;
    const source = parseText(text.text);
    if (!width || !text.wordWrap) return source;
    const limit = width * unitPixels;
    const out: Line[] = [];
    for (const line of source) {
      let current: Line = [];
      let currentWidth = 0;
      for (const run of line) {
        for (const word of run.text.split(/(?<= )/)) {
          const w = this.#context.measureText(word).width;
          if (currentWidth + w > limit + 0.5 && currentWidth > 0) {
            out.push(current);
            current = [];
            currentWidth = 0;
          }
          current.push({ text: word, color: run.color });
          currentWidth += w;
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
        ctx.fillText(run.text, x, y);
        x += widths[runIndex]!;
      });
    });
    return this.#canvas;
  }
}
