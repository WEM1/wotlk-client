// The client's outdoor light (src/data/LightTables.ts), from the installed client's Light*.dbc.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { colorAt, LightTables, sunDirection, valueAt } from "../src/data/LightTables.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

const close = (a: readonly number[], b: readonly number[], tolerance = 0.002) => a.every((value, i) => Math.abs(value - b[i]!) <= tolerance);

test("light bands: linear between keys and over midnight; colours are 0x00RRGGBB", () => {
  const band = { times: [360, 1440, 2640], values: [0x000000, 0xff8800, 0x0000ff] };
  assert.ok(close(colorAt(band, 1440), [1, 0x88 / 255, 0]));
  assert.ok(close(colorAt(band, 900), [0.5, 0x44 / 255, 0]));
  // 2640 → 360 wraps over midnight (600 half minutes): at 0 it is 240 in.
  assert.ok(close(colorAt(band, 0), [0, 0, 1 - 240 / 600]));
  assert.equal(valueAt({ times: [0, 1440], values: [100, 200] }, 720), 150);
});

test("the sun: bearing 225°, always above, highest at midnight and noon", () => {
  const noon = sunDirection(1440);
  const six = sunDirection(720);
  assert.ok(noon[2] < 0 && six[2] < 0, "the light comes from above");
  assert.ok(Math.abs(Math.atan2(noon[1], noon[0]) - (3.926991 - 2 * Math.PI)) < 1e-5);
  assert.ok(close([noon[2]], [Math.cos(2.2165682)], 1e-6));
  assert.ok(close([six[2]], [Math.cos(1.9198623)], 1e-6));
  assert.ok(close(sunDirection(0), noon, 1e-6));
});

test("Northshire takes map 0's own light; Duskwood its own", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const lights = await LightTables.load(async (path) => chain.read(path));
  const northshire = lights.at(0, -8950, -90, 85, 1440)!;
  // LightParams 12 at noon: direct ff8800, ambient 68829a, fog 4d788f, fog end 18000/36 at a quarter.
  assert.ok(close(northshire.direct, [1, 0x88 / 255, 0]), JSON.stringify(northshire.direct));
  assert.ok(close(northshire.ambient, [0x68 / 255, 0x82 / 255, 0x9a / 255]));
  assert.ok(close(northshire.fogColor, [0x4d / 255, 0x78 / 255, 0x8f / 255]));
  assert.deepEqual([northshire.fogStart, northshire.fogEnd], [125, 500]);
  // Duskwood's own light: cold blue, the fog ends at 180 yards.
  const duskwood = lights.at(0, -10560, -1180, 30, 1440)!;
  assert.ok(duskwood.direct[2] > duskwood.direct[0], "blue, not Elwynn's orange");
  assert.ok(Math.abs(duskwood.fogEnd - 180.56) < 0.01, String(duskwood.fogEnd));
  assert.equal(lights.at(9999, 0, 0, 0, 0), undefined);
});
