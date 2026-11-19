// The loading screen over entering the world and changing maps: the map's loading art, the progress
// bar and, entering from character select, a tip.
//
// After the client as Onixaz/benilla-wotlk traced it (benilla-app loading_screen.rs, game_tip.rs;
// benilla-formats loading_screen.rs, game_tips.rs):
// - The art: Map.dbc LoadingScreenID (column 57) → LoadingScreens.dbc (2 the BLP, 3 whether it has a
//   wide companion, "Wide" put before the name's first dot, used on a window wider than 4:3 + 0.001).
//   The art keeps its aspect (4:3, the wide one 16:10), pillarboxed or letterboxed in black.
// - The bar, in fractions of the art's area from its bottom-left: the border Loading-BarBorder at
//   x 0.2 to 0.8, y 0.05 to 0.1; the fill Loading-BarFill from x 0.2375, y 0.0625, 0.025 high and
//   progress × 0.525 wide.
// - The tip (only entering from character select, while showGameTips is on): GameTips.dbc in file
//   order, the `gameTip` CVar holding the next index (an index outside the table starts at 0); the
//   text in the locale's FRIZQT__ at 0.018 of the 4:3 box's height, wrapped at 515/1024 of its
//   width, left-aligned from x 0.5 − 0.2515, its baseline 0.1 above the bottom; colour 0xd7c8c8c8
//   with a black shadow 0.001 down-right; its own colour codes (the "|cffffd100Tip:|r" prefix)
//   applied.
//
// The progress is this client's own steps (tables, interface, the ground under the character), not
// the client's resident-file count.

import { Dbc } from "../data/Dbc.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";
import { decodeBlp } from "../render/Blp.ts";

const BORDER = { left: 0.2, width: 0.6, bottom: 0.05, height: 0.05 };
const FILL = { left: 0.2375, width: 0.525, bottom: 0.0625, height: 0.025 };
const TIP = { scale: 515 / 1024, bottom: 0.1, font: 0.018, shadow: 0.001, color: "rgba(200, 200, 200, 0.843)" };
const FONT_FAMILY = "wotlk-loading-tip";
/** Map.dbc (3.3.5a, 66 fields): LoadingScreenID. */
const MAP_LOADING_SCREEN = 57;

export interface LoadingScreenHost {
  read(path: string): Promise<Uint8Array | undefined>;
  locale: ClientLocale;
  /** The URL of a client file (for the tip's font). */
  fileUrl(path: string): string;
  cvar(name: string): string | undefined;
  setCvar(name: string, value: string): void;
}

export class LoadingScreen {
  readonly #host: LoadingScreenHost;
  readonly #canvas: HTMLCanvasElement;
  #art: ImageBitmap | undefined;
  #wide = false;
  #border: ImageBitmap | undefined;
  #fill: ImageBitmap | undefined;
  #tip: string | undefined;
  #progress = 0;
  #screens: Promise<Dbc | undefined> | undefined;
  #maps: Promise<Dbc | undefined> | undefined;
  #tips: Promise<Dbc | undefined> | undefined;
  #font: Promise<void> | undefined;
  #shown = 0;
  readonly #resize = () => this.#draw();

  constructor(host: LoadingScreenHost, parent: HTMLElement) {
    this.#host = host;
    this.#canvas = document.createElement("canvas");
    Object.assign(this.#canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", zIndex: "3", background: "#000" });
    this.#canvas.hidden = true;
    parent.append(this.#canvas);
    addEventListener("resize", this.#resize);
  }

  get visible(): boolean {
    return !this.#canvas.hidden;
  }

  /** Covers the page with a map's loading screen; `withTip` entering from character select. */
  async show(map: number, withTip: boolean): Promise<void> {
    const shown = ++this.#shown;
    this.#progress = 0;
    this.#art = undefined;
    this.#tip = undefined;
    this.#canvas.hidden = false;
    this.#draw();
    const [art, border, fill, tip] = await Promise.all([this.#loadArt(map), this.#image("Interface\\Glues\\LoadingBar\\Loading-BarBorder.blp"), this.#image("Interface\\Glues\\LoadingBar\\Loading-BarFill.blp"), withTip ? this.#nextTip() : undefined]);
    if (shown !== this.#shown) return;
    [this.#art, this.#border, this.#fill, this.#tip] = [art?.image, border, fill, tip];
    this.#wide = art?.wide ?? false;
    this.#draw();
  }

  /** How far the load is, 0 to 1. */
  set progress(fraction: number) {
    this.#progress = Math.max(this.#progress, Math.min(1, fraction));
    if (this.visible) this.#draw();
  }

  hide(): void {
    this.#shown++;
    this.#canvas.hidden = true;
  }

  dispose(): void {
    removeEventListener("resize", this.#resize);
    this.#canvas.remove();
  }

  async #table(file: string): Promise<Dbc | undefined> {
    const bytes = await this.#host.read(`DBFilesClient\\${file}`);
    return bytes && new Dbc(bytes, file);
  }

  async #image(path: string): Promise<ImageBitmap | undefined> {
    const bytes = await this.#host.read(path);
    if (!bytes) return undefined;
    const decoded = decodeBlp(bytes, path);
    return createImageBitmap(new ImageData(new Uint8ClampedArray(decoded.pixels), decoded.width, decoded.height));
  }

  async #loadArt(map: number): Promise<{ image: ImageBitmap | undefined; wide: boolean } | undefined> {
    this.#screens ??= this.#table("LoadingScreens.dbc");
    this.#maps ??= this.#table("Map.dbc");
    const [screens, maps] = await Promise.all([this.#screens, this.#maps]);
    const mapRow = maps?.row(map);
    const id = maps && mapRow !== undefined ? maps.u32(mapRow, MAP_LOADING_SCREEN) : undefined;
    const row = id && screens ? screens.row(id) : undefined;
    if (!screens || row === undefined) return undefined;
    const path = screens.string(row, 2);
    const hasWide = screens.u32(row, 3) !== 0;
    const wide = hasWide && innerWidth / innerHeight > 4 / 3 + 0.001;
    const dot = path.indexOf(".");
    const file = wide ? (dot >= 0 ? `${path.slice(0, dot)}Wide${path.slice(dot)}` : `${path}Wide`) : path;
    return { image: await this.#image(file), wide };
  }

  /** The tip to show, and the next index stored back in `gameTip`. */
  async #nextTip(): Promise<string | undefined> {
    if (this.#host.cvar("showGameTips") === "0") return undefined;
    this.#tips ??= this.#table("GameTips.dbc");
    this.#font ??= (async () => {
      const face = new FontFace(FONT_FAMILY, `url("${this.#host.fileUrl("Fonts\\FRIZQT__.TTF")}")`);
      await face.load();
      document.fonts.add(face);
    })();
    const tips = await this.#tips;
    if (!tips || tips.recordCount === 0) return undefined;
    await this.#font.catch(() => undefined);
    const stored = Number(this.#host.cvar("gameTip") ?? 0);
    const index = Number.isInteger(stored) && stored >= 0 && stored < tips.recordCount ? stored : 0;
    this.#host.setCvar("gameTip", String(index + 1));
    return tips.localized(index, 1, this.#host.locale).replace(/\r?\n$/, "");
  }

  #draw(): void {
    const canvas = this.#canvas;
    const ratio = devicePixelRatio || 1;
    const width = Math.round(innerWidth * ratio), height = Math.round(innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) [canvas.width, canvas.height] = [width, height];
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#000";
    g.fillRect(0, 0, width, height);
    // The art's area, its aspect kept.
    const aspect = this.#wide ? 1.6 : 4 / 3;
    const areaWidth = Math.min(width, height * aspect), areaHeight = areaWidth / aspect;
    const left = (width - areaWidth) / 2, top = (height - areaHeight) / 2;
    if (this.#art) g.drawImage(this.#art, left, top, areaWidth, areaHeight);
    const rect = (r: { left: number; bottom: number; height: number }, w: number) => [left + r.left * areaWidth, top + (1 - r.bottom - r.height) * areaHeight, w * areaWidth, r.height * areaHeight] as const;
    if (this.#fill && this.#progress > 0) g.drawImage(this.#fill, ...rect(FILL, FILL.width * this.#progress));
    if (this.#border) g.drawImage(this.#border, ...rect(BORDER, BORDER.width));
    if (this.#tip) {
      // The tip in the 4:3 box of the art area's height, centred in it (its baseline on the bar's top).
      const boxWidth = areaHeight * 4 / 3, boxLeft = left + (areaWidth - boxWidth) / 2;
      this.#text(g, this.#tip, boxLeft + (0.5 - TIP.scale / 2) * boxWidth, top + areaHeight * (1 - TIP.bottom), TIP.scale * boxWidth, areaHeight * TIP.font, boxWidth * TIP.shadow);
    }
  }

  /** Text with |cAARRGGBB … |r colours, wrapped at `wrap`, its last line's baseline at `baseline`. */
  #text(g: CanvasRenderingContext2D, text: string, x: number, baseline: number, wrap: number, size: number, shadow: number): void {
    g.font = `${size}px "${FONT_FAMILY}"`;
    g.textBaseline = "alphabetic";
    // Words with their colours.
    const words: { text: string; color: string }[] = [];
    let color = TIP.color;
    for (const part of text.split(/(\|c[0-9a-fA-F]{8}|\|r)/)) {
      if (part.startsWith("|c")) { const v = part.slice(2); color = `rgba(${parseInt(v.slice(2, 4), 16)}, ${parseInt(v.slice(4, 6), 16)}, ${parseInt(v.slice(6, 8), 16)}, ${parseInt(v.slice(0, 2), 16) / 255})`; continue; }
      if (part === "|r") { color = TIP.color; continue; }
      for (const word of part.split(/(\s+)/)) if (word) words.push({ text: word, color });
    }
    const lines: { text: string; color: string; x: number }[][] = [[]];
    let at = 0;
    for (const word of words) {
      const w = g.measureText(word.text).width;
      if (at + w > wrap && at > 0 && !/^\s+$/.test(word.text)) { lines.push([]); at = 0; }
      if (at === 0 && /^\s+$/.test(word.text)) continue;
      lines[lines.length - 1]!.push({ ...word, x: at });
      at += w;
    }
    const lineHeight = size * 1.2;
    lines.forEach((line, i) => {
      const y = baseline - (lines.length - 1 - i) * lineHeight;
      for (const word of line) {
        g.fillStyle = "#000";
        g.fillText(word.text, x + word.x + shadow, y + shadow);
        g.fillStyle = word.color;
        g.fillText(word.text, x + word.x, y);
      }
    });
  }
}
