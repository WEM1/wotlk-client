// BLP2 textures (3.3.5a) to RGBA8. Formats: palette with 0/1/4/8-bit alpha, DXT1/DXT3/DXT5 and
// uncompressed BGRA. Only the first mip level is decoded; the renderer builds its own mips.

export interface DecodedTexture {
  readonly width: number;
  readonly height: number;
  /** RGBA8, rows top to bottom. */
  readonly pixels: Uint8Array;
  readonly format: "palette" | "dxt1" | "dxt3" | "dxt5" | "bgra";
}

export class BlpError extends Error {
  override name = "BlpError";
}

const HEADER = 148;

export function decodeBlp(bytes: Uint8Array, name = "BLP"): DecodedTexture {
  if (bytes.byteLength < HEADER + 1024) throw new BlpError(`${name}: too short for a BLP2 file`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!) !== "BLP2") throw new BlpError(`${name}: not BLP2`);
  if (view.getUint32(4, true) !== 1) throw new BlpError(`${name}: JPEG-content BLPs are not supported`);
  const compression = bytes[8]!;
  const alphaDepth = bytes[9]!;
  const alphaType = bytes[10]!;
  const width = view.getUint32(12, true);
  const height = view.getUint32(16, true);
  const offset = view.getUint32(20, true);
  const size = view.getUint32(20 + 64, true);
  if (width === 0 || height === 0 || width > 4096 || height > 4096) throw new BlpError(`${name}: bad size ${width}x${height}`);
  if (offset + size > bytes.byteLength) throw new BlpError(`${name}: mip 0 is outside the file`);
  const data = bytes.subarray(offset, offset + size);
  const pixels = new Uint8Array(width * height * 4);

  if (compression === 1) {
    decodePalette(bytes, data, width, height, alphaDepth, pixels, name);
    return { width, height, pixels, format: "palette" };
  }
  if (compression === 2) {
    const format = alphaType === 7 ? "dxt5" : alphaDepth > 1 ? "dxt3" : "dxt1";
    decodeDxt(data, width, height, format, alphaDepth > 0, pixels, name);
    return { width, height, pixels, format };
  }
  if (compression === 3) {
    if (data.byteLength < width * height * 4) throw new BlpError(`${name}: truncated BGRA data`);
    for (let i = 0; i < width * height; i++) {
      pixels[i * 4] = data[i * 4 + 2]!;
      pixels[i * 4 + 1] = data[i * 4 + 1]!;
      pixels[i * 4 + 2] = data[i * 4]!;
      pixels[i * 4 + 3] = data[i * 4 + 3]!;
    }
    return { width, height, pixels, format: "bgra" };
  }
  throw new BlpError(`${name}: unknown compression ${compression}`);
}

function decodePalette(file: Uint8Array, data: Uint8Array, width: number, height: number, alphaDepth: number, out: Uint8Array, name: string): void {
  const count = width * height;
  const alphaBytes = alphaDepth === 0 ? 0 : Math.ceil((count * alphaDepth) / 8);
  if (data.byteLength < count + alphaBytes) throw new BlpError(`${name}: truncated palette data`);
  const palette = 148; // 256 BGRA entries right after the header
  for (let i = 0; i < count; i++) {
    const entry = palette + data[i]! * 4;
    out[i * 4] = file[entry + 2]!;
    out[i * 4 + 1] = file[entry + 1]!;
    out[i * 4 + 2] = file[entry]!;
    let alpha = 255;
    if (alphaDepth === 8) alpha = data[count + i]!;
    else if (alphaDepth === 4) alpha = ((data[count + (i >> 1)]! >> ((i & 1) * 4)) & 0x0f) * 17;
    else if (alphaDepth === 1) alpha = (data[count + (i >> 3)]! >> (i & 7)) & 1 ? 255 : 0;
    out[i * 4 + 3] = alpha;
  }
}

/** An RGB565 color to 8-bit channels. */
function rgb565(value: number, into: number[], at: number): void {
  const r = (value >> 11) & 0x1f;
  const g = (value >> 5) & 0x3f;
  const b = value & 0x1f;
  into[at] = (r << 3) | (r >> 2);
  into[at + 1] = (g << 2) | (g >> 4);
  into[at + 2] = (b << 3) | (b >> 2);
}

function decodeDxt(data: Uint8Array, width: number, height: number, format: "dxt1" | "dxt3" | "dxt5", dxt1Alpha: boolean, out: Uint8Array, name: string): void {
  const blockBytes = format === "dxt1" ? 8 : 16;
  const blocksX = Math.max(1, Math.ceil(width / 4));
  const blocksY = Math.max(1, Math.ceil(height / 4));
  if (data.byteLength < blocksX * blocksY * blockBytes) throw new BlpError(`${name}: truncated ${format} data`);
  const colors = new Array<number>(16).fill(0);
  const alphas = new Uint8Array(16);
  const palette5 = new Uint8Array(8);
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      let at = (by * blocksX + bx) * blockBytes;
      if (format === "dxt3") {
        for (let i = 0; i < 16; i++) alphas[i] = ((data[at + (i >> 1)]! >> ((i & 1) * 4)) & 0x0f) * 17;
        at += 8;
      } else if (format === "dxt5") {
        const a0 = data[at]!;
        const a1 = data[at + 1]!;
        palette5[0] = a0; palette5[1] = a1;
        if (a0 > a1) for (let i = 1; i < 7; i++) palette5[i + 1] = ((7 - i) * a0 + i * a1) / 7;
        else {
          for (let i = 1; i < 5; i++) palette5[i + 1] = ((5 - i) * a0 + i * a1) / 5;
          palette5[6] = 0; palette5[7] = 255;
        }
        // 48 bits of 3-bit indices, little-endian.
        let bits = 0;
        for (let i = 0; i < 6; i++) bits += data[at + 2 + i]! * 2 ** (8 * i);
        for (let i = 0; i < 16; i++) alphas[i] = palette5[Math.floor(bits / 2 ** (3 * i)) & 7]!;
        at += 8;
      }
      const c0 = data[at]! | (data[at + 1]! << 8);
      const c1 = data[at + 2]! | (data[at + 3]! << 8);
      rgb565(c0, colors, 0);
      rgb565(c1, colors, 4);
      colors[3] = 255; colors[7] = 255;
      if (format !== "dxt1" || c0 > c1) {
        for (let k = 0; k < 3; k++) {
          colors[8 + k] = (2 * colors[k]! + colors[4 + k]!) / 3;
          colors[12 + k] = (colors[k]! + 2 * colors[4 + k]!) / 3;
        }
        colors[11] = 255; colors[15] = 255;
      } else {
        for (let k = 0; k < 3; k++) colors[8 + k] = (colors[k]! + colors[4 + k]!) / 2;
        colors[11] = 255;
        colors[12] = 0; colors[13] = 0; colors[14] = 0; colors[15] = dxt1Alpha ? 0 : 255;
      }
      const indices = data[at + 4]! | (data[at + 5]! << 8) | (data[at + 6]! << 16) | (data[at + 7]! * 2 ** 24);
      for (let i = 0; i < 16; i++) {
        const x = bx * 4 + (i & 3);
        const y = by * 4 + (i >> 2);
        if (x >= width || y >= height) continue;
        const index = Math.floor(indices / 2 ** (2 * i)) & 3;
        const o = (y * width + x) * 4;
        out[o] = colors[index * 4]!;
        out[o + 1] = colors[index * 4 + 1]!;
        out[o + 2] = colors[index * 4 + 2]!;
        out[o + 3] = format === "dxt1" ? colors[index * 4 + 3]! : alphas[i]!;
      }
    }
  }
}
