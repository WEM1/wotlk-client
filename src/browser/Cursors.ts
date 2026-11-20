// The mouse pointer as the client draws it: its own cursor images (Interface\Cursor\<name>.blp, the
// names Wow.exe keeps at 0xad2808 and loads at 0x6163b0), shown as the page's CSS cursor. The
// default is Point (the gauntlet); SetCursor picks another by name or file (cursorFile below).

import { decodeBlp } from "../render/Blp.ts";
export { cursorFile } from "../ui/cursorFiles.ts";

export const DEFAULT_CURSOR = "Interface\\Cursor\\Point.blp";

export class Cursors {
  readonly #read: (path: string) => Promise<Uint8Array | undefined>;
  readonly #css = new Map<string, string | "pending" | "missing">();

  constructor(read: (path: string) => Promise<Uint8Array | undefined>) {
    this.#read = read;
  }

  /** The CSS cursor for a cursor file (its hot spot at the top left), or "" until it has loaded. */
  css(file: string): string {
    const key = file.toLowerCase();
    const known = this.#css.get(key);
    if (known === "pending" || known === "missing") return "";
    if (known) return known;
    this.#css.set(key, "pending");
    void this.#read(file).then((bytes) => {
      if (!bytes) throw new Error("not in the client");
      const image = decodeBlp(bytes, file);
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      const pixels = new Uint8ClampedArray(image.pixels.byteLength);
      pixels.set(image.pixels);
      context.putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
      this.#css.set(key, `url(${canvas.toDataURL("image/png")}) 0 0, auto`);
    }).catch(() => this.#css.set(key, "missing"));
    return "";
  }
}
