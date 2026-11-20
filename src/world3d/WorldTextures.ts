// The 3D world's textures: BLP files from the gateway, decoded in the browser, uploaded with
// mipmaps and repeating (terrain layers tile across chunks). A texture draws from the frame it
// arrives; until then the renderer uses its stand-in.

import { decodeBlp } from "../render/Blp.ts";

export class WorldTextures {
  readonly #gl: WebGL2RenderingContext;
  readonly #read: (path: string) => Promise<Uint8Array | undefined>;
  readonly #textures = new Map<string, WebGLTexture | "pending" | "missing">();
  readonly missing = new Set<string>();
  readonly #anisotropy: EXT_texture_filter_anisotropic | null;

  constructor(gl: WebGL2RenderingContext, read: (path: string) => Promise<Uint8Array | undefined>) {
    this.#gl = gl;
    this.#read = read;
    this.#anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
  }

  get(path: string): WebGLTexture | undefined {
    const texture = this.#textures.get(path.toLowerCase());
    return texture instanceof WebGLTexture ? texture : undefined;
  }

  /** Starts loading a texture once; `repeat` for tiling (terrain), else clamped. */
  request(path: string, repeat = false): void {
    const key = path.toLowerCase();
    if (this.#textures.has(key)) return;
    this.#textures.set(key, "pending");
    void this.#read(path).then((bytes) => {
      if (!bytes) throw new Error("not in the client");
      const decoded = decodeBlp(bytes, path);
      const gl = this.#gl;
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, decoded.width, decoded.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, decoded.pixels);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      if (this.#anisotropy) gl.texParameterf(gl.TEXTURE_2D, this.#anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      this.#textures.set(key, texture);
    }).catch(() => {
      this.#textures.set(key, "missing");
      this.missing.add(path);
    });
  }

  /**
   * A texture composed of layers (a character's body): each file drawn into its rectangle of a
   * 256 × 256 atlas (scaled to the first layer's size), in order, over the ones before. Ready under
   * `key` once every layer has loaded. A layer whose file the client does not have is left out
   * (CharSections names scalp and facial hair textures that do not exist for some styles, e.g.
   * Character\Orc\FacialUpperHair03_00.blp); only a missing first layer, the skin, fails it.
   */
  compose(key: string, layers: readonly { files: readonly string[]; rect: readonly [number, number, number, number] | undefined }[]): void {
    const id = key.toLowerCase();
    if (this.#textures.has(id)) return;
    this.#textures.set(id, "pending");
    void Promise.all(layers.map(async (layer) => {
      // The first of the layer's files that exists (an item texture's _U, then its gendered name).
      let bytes: Uint8Array | undefined;
      let file = layer.files[0] ?? "";
      for (const candidate of layer.files) {
        bytes = await this.#read(candidate).catch(() => undefined);
        if (bytes) { file = candidate; break; }
      }
      if (!bytes) {
        if (layer === layers[0]) throw new Error(`${layer.files.join(" / ")} is not in the client`);
        this.missing.add(layer.files.join(" / "));
        return undefined;
      }
      const decoded = decodeBlp(bytes, file);
      const pixels = new Uint8ClampedArray(decoded.pixels.byteLength);
      pixels.set(decoded.pixels);
      const image = await createImageBitmap(new ImageData(pixels, decoded.width, decoded.height));
      return { image, rect: layer.rect };
    })).then((loaded) => {
      const images = loaded.filter((image) => image !== undefined);
      const size = images[0]?.image.width ?? 256;
      const canvas = new OffscreenCanvas(size, size);
      const context = canvas.getContext("2d")!;
      const scale = size / 256;
      for (const { image, rect } of images) {
        if (rect) context.drawImage(image, rect[0] * scale, rect[1] * scale, rect[2] * scale, rect[3] * scale);
        else context.drawImage(image, 0, 0, size, size);
      }
      const gl = this.#gl;
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.#textures.set(id, texture);
    }).catch((error: unknown) => {
      this.#textures.set(id, "missing");
      this.missing.add(`${key}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  dispose(): void {
    for (const texture of this.#textures.values()) if (texture instanceof WebGLTexture) this.#gl.deleteTexture(texture);
    this.#textures.clear();
  }
}
