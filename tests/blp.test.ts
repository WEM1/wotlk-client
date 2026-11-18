import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { decodeBlp } from "../src/render/Blp.ts";

const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };

/** A minimal BLP2 with one mip: header, palette, data. */
function blp(compression: number, alphaDepth: number, alphaType: number, width: number, height: number, data: Uint8Array, palette?: number[]): Uint8Array {
  const file = new Uint8Array(148 + 1024 + data.byteLength);
  const view = new DataView(file.buffer);
  file.set([66, 76, 80, 50]); // "BLP2"
  view.setUint32(4, 1, true);
  file[8] = compression; file[9] = alphaDepth; file[10] = alphaType;
  view.setUint32(12, width, true);
  view.setUint32(16, height, true);
  view.setUint32(20, 148 + 1024, true);
  view.setUint32(84, data.byteLength, true);
  palette?.forEach((bgra, i) => view.setUint32(148 + i * 4, bgra, true));
  file.set(data, 148 + 1024);
  return file;
}

test("palette with 1-bit alpha, uncompressed BGRA, and a DXT1 block", () => {
  // 2x2 palette: indices 0,1,1,0; entry 0 is blue (bytes B=FF G=00 R=00), entry 1 green; alpha bits 0b0110.
  const palette = blp(1, 1, 0, 2, 2, Uint8Array.of(0, 1, 1, 0, 0b0110), [0x000000ff, 0x0000ff00]);
  const p = decodeBlp(palette);
  assert.equal(p.format, "palette");
  assert.deepEqual([...p.pixels.subarray(0, 4)], [0, 0, 0xff, 0]); // index 0, alpha bit 0
  assert.equal(p.pixels[7], 255); // pixel 1 alpha bit 1

  const bgra = decodeBlp(blp(3, 8, 0, 1, 1, Uint8Array.of(10, 20, 30, 40)));
  assert.deepEqual([...bgra.pixels], [30, 20, 10, 40]);

  // DXT1: c0 = pure red (0xF800) > c1 = pure blue (0x001F); all indices 0 → red.
  const dxt = decodeBlp(blp(2, 0, 0, 4, 4, Uint8Array.of(0x00, 0xf8, 0x1f, 0x00, 0, 0, 0, 0)));
  assert.equal(dxt.format, "dxt1");
  assert.deepEqual([...dxt.pixels.subarray(0, 4)], [255, 0, 0, 255]);
});

test("every texture the login screen's XML names decodes", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  try {
    const files = new Set<string>();
    for (const xml of ["AccountLogin.xml", "GlueButtons.xml", "GlueTemplates.xml", "GlueParent.xml", "GlueDialog.xml"]) {
      const text = new TextDecoder().decode(chain.read(`Interface\\GlueXML\\${xml}`)!);
      for (const match of text.matchAll(/(?:file|bgFile|edgeFile)="([^"]+)"/g)) {
        if (/^Interface\\/i.test(match[1]!) && !/\.(lua|xml|m2|mdx)$/i.test(match[1]!)) files.add(match[1]!.replace(/\.blp$/i, ""));
      }
    }
    const formats = new Map<string, number>();
    let decoded = 0;
    for (const file of files) {
      const bytes = chain.read(`${file}.blp`);
      if (!bytes) continue;
      const texture = decodeBlp(bytes, file);
      assert.ok(texture.width >= 1 && texture.height >= 1);
      assert.equal(texture.pixels.byteLength, texture.width * texture.height * 4);
      formats.set(texture.format, (formats.get(texture.format) ?? 0) + 1);
      decoded++;
    }
    assert.ok(decoded > 20, `${decoded} of ${files.size} referenced textures decoded`);
    // Measured on the installed client: the login screen uses DXT1, DXT3 and DXT5 (palette is covered above).
    assert.ok(["dxt1", "dxt3", "dxt5"].every((f) => formats.has(f)), JSON.stringify([...formats]));
  } finally {
    chain.close();
  }
});
