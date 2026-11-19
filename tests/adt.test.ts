// The map files (src/world3d/Adt.ts) against the installed client: Northshire's tile.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { adtPath, decodeAlpha, heightAt, parseAdt, parseWdt, tileOf, wdtPath } from "../src/world3d/Adt.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("tiles: Northshire's start is Azeroth 32, 48", () => {
  assert.deepEqual(tileOf(-8949.95, -132.493), { tileX: 32, tileY: 48 });
  assert.equal(adtPath("Azeroth", 32, 48), ["World", "Maps", "Azeroth", "Azeroth_32_48.adt"].join(String.fromCharCode(92)));
});

test("alpha maps: 4-bit (x 17), 8-bit, RLE, and the 63 x 63 fix", () => {
  const four = decodeAlpha(new Uint8Array(2048).fill(0x8f), [{ flags: 0, alphaOffset: 0 }], false, true);
  assert.deepEqual([four[0], four[4], four[3]], [255, 136, 255]);
  const rle = decodeAlpha(Uint8Array.of(0x80 | 127, 9, ...new Array(40).fill(0x80 | 127).flatMap((t) => [t, 9])), [{ flags: 0x200, alphaOffset: 0 }], false, false);
  assert.equal(rle[0], 9);
  const big = new Uint8Array(4096); big[62] = 77; big[63] = 1;
  const fixed = decodeAlpha(big, [{ flags: 0, alphaOffset: 0 }], true, true);
  assert.equal(fixed[63 * 4], 77, "column 63 repeats column 62");
  assert.equal(decodeAlpha(big, [{ flags: 0, alphaOffset: 0 }], true, false)[63 * 4], 1);
});

test("Northshire's ADT: 256 chunks, the ground under the character, the abbey", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const wdt = parseWdt(chain.read(wdtPath("Azeroth"))!);
  assert.equal(wdt.tiles[48 * 64 + 32], 1);
  const adt = parseAdt(chain.read(adtPath("Azeroth", 32, 48))!, wdt.flags);
  assert.equal(adt.chunks.length, 256);
  // The server placed the character at z 83.53 (SMSG_LOGIN_VERIFY_WORLD) standing on the ground.
  const ground = heightAt(adt, -8949.95, -132.493);
  assert.ok(ground !== undefined && Math.abs(ground - 83.53) < 1, `ground ${ground}`);
  assert.ok(adt.chunks.every((chunk) => chunk.textures.length >= 1));
  assert.ok(adt.wmos.some((wmo) => /nsabbey/i.test(wmo.model)), adt.wmos.map((wmo) => wmo.model).join(", "));
  assert.ok(adt.doodads.length > 100);
  const abbey = adt.wmos.find((wmo) => /nsabbey/i.test(wmo.model))!;
  assert.ok(Math.hypot(abbey.position[0] + 8949, abbey.position[1] + 132) < 300, `abbey at ${abbey.position}`);
});
