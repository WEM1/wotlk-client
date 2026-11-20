// Character-model bodies (src/data/CharacterModels.ts) against the installed client.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { CharacterModels } from "../src/data/CharacterModels.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("Deputy Willem (extra 675) and a human male player's look", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const models = await CharacterModels.load(async (path) => chain.read(path));
  const willem = models.npcLook(675)!;
  assert.deepEqual([willem.race, willem.sex, willem.skin, willem.face, willem.hairStyle, willem.hairColor, willem.facialHair], [1, 0, 4, 6, 0, 8, 6]);
  assert.ok(willem.baked && chain.read(willem.baked), willem.baked);
  const hair = models.hairTexture(willem);
  assert.ok(hair && chain.read(hair), hair);
  const visible = models.geosets(willem);
  assert.ok(visible(0) && visible(1) && visible(2000) && !visible(1302), "the body, a base, high ids; not the robe");
  // A player look: every layer of the composed body exists in the client.
  const player = { race: 1, sex: 0, skin: 0, face: 0, hairStyle: 0, hairColor: 0, facialHair: 0, baked: undefined };
  const layers = models.skinLayers(player);
  assert.ok(layers.length >= 3 && layers[0]!.rect === undefined, JSON.stringify(layers));
  for (const layer of layers) assert.ok(layer.files.some((file) => chain.read(file)), layer.files.join(" / "));
  // Dressed: the recruit's shirt (9891) and trousers (9892) cover the underwear and add their regions.
  const worn = { slots: [9891, 0, 0, 9892, 0, 0, 0, 0], cloak: 0 };
  const dressed = models.skinLayers(player, worn);
  assert.ok(dressed.length > layers.length - 2);
  assert.ok(!dressed.some((layer) => /underwear|Pelvis|Torso/i.test(layer.files[0]!) && layer.files[0]!.includes("Character")), "no underwear under clothes");
  for (const layer of dressed) assert.ok(layer.files.some((file) => chain.read(file)), layer.files.join(" / "));
});

test("A cloak's texture (Wow.exe 0x4f21e0): the Cape folder + ItemDisplayInfo field 3", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const models = await CharacterModels.load(async (path) => chain.read(path));
  // The death knight's starting cloak (display 49738).
  const cape = models.capeTexture(49738);
  assert.ok(cape && /^Item\\ObjectComponents\\Cape\\.+\.blp$/.test(cape), cape);
  assert.ok(chain.read(cape), cape);
  assert.equal(models.capeTexture(0), undefined);
});
