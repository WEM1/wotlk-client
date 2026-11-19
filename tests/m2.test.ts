// M2 models (src/world3d/M2.ts), static, against the installed client: Northshire's doodads.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { adtPath, parseAdt, parseWdt, wdtPath } from "../src/world3d/Adt.ts";
import { m2Path, parseM2, skinPath } from "../src/world3d/M2.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("skin and model paths", () => {
  assert.equal(skinPath("a/Tree.m2"), "a/Tree00.skin");
  assert.equal(m2Path("a/Tree.MDX"), "a/Tree.m2");
});

test("Northshire's doodads parse: vertices, triangles in range, file textures", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const wdt = parseWdt(chain.read(wdtPath("Azeroth"))!);
  const adt = parseAdt(chain.read(adtPath("Azeroth", 32, 48))!, wdt.flags);
  const models = [...new Set(adt.doodads.map((doodad) => m2Path(doodad.model)))];
  let parsed = 0;
  for (const path of models) {
    const bytes = chain.read(path);
    const skin = chain.read(skinPath(path));
    assert.ok(bytes && skin, `${path} and its skin are in the client`);
    const model = parseM2(bytes, skin);
    const vertices = model.positions.length / 3;
    assert.ok(model.indices.every((index) => index < vertices), path);
    assert.ok(model.batches.every((batch) => batch.start + batch.count <= model.indices.length), path);
    assert.ok(model.batches.some((batch) => batch.texture === undefined || chain.read(batch.texture) !== undefined), path);
    parsed++;
  }
  assert.ok(parsed > 10, `${parsed} models`);
});
