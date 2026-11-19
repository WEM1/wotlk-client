// Items on the body (src/world3d/UnitRenderer.ts heldAttachment, src/data/CharacterModels.ts
// itemModel, src/world3d/M2Animation.ts parseAttachments), from the installed client.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { CharacterModels } from "../src/data/CharacterModels.ts";
import { ModelTables } from "../src/data/ModelTables.ts";
import { parseAttachments } from "../src/world3d/M2Animation.ts";
import { heldAttachment } from "../src/world3d/UnitRenderer.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("held items: drawn in the hands, stowed by their sheath type", () => {
  assert.equal(heldAttachment(0, 17, 1, 1), 1, "drawn main hand: right hand");
  assert.equal(heldAttachment(1, 14, 4, 1), 0, "drawn shield: shield arm");
  assert.equal(heldAttachment(1, 13, 3, 1), 2, "drawn off hand: left hand");
  assert.equal(heldAttachment(0, 17, 1, 0), 26, "stowed two-hander: on the back");
  assert.equal(heldAttachment(0, 13, 3, 0), 32, "stowed one-hander: hip");
  assert.equal(heldAttachment(1, 14, 4, 0), 28, "stowed shield: back");
  assert.equal(heldAttachment(2, 15, 0, 2), 2, "a drawn bow: left hand");
  assert.equal(heldAttachment(2, 26, 0, 1), undefined, "ranged only drawn for ranged");
});

test("item models and the body's attachment points from the client", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const models = await CharacterModels.load(async (path) => chain.read(path));
  // A human male's attachment points (display 49, ChrRaces' male display): hands, shoulders, helm, back.
  const tables = await ModelTables.load(async (path) => chain.read(path));
  const body = chain.read(tables.creature(49)!.model)!;
  const points = parseAttachments(body);
  for (const id of [0, 1, 2, 5, 6, 11, 26, 32]) assert.ok(points.has(id), `attachment ${id}`);
  // Display 1690 is not used; find a weapon display through Item.dbc's first two-hander would need
  // the gateway, so take one with a model and check the file exists.
  let checked = 0;
  for (const display of [20190, 5190, 1542, 7473, 4993, 28734]) {
    const weapon = models.itemModel(display, "weapon");
    if (!weapon) continue;
    assert.ok(weapon.model.startsWith("Item\\ObjectComponents\\Weapon\\") && weapon.model.endsWith(".m2"), weapon.model);
    if (chain.read(weapon.model)) checked++;
  }
  assert.ok(checked > 0, "at least one weapon display resolves to a model in the client");
  const helm = models.itemModel(15308, "helm", 1, 0);
  if (helm) assert.match(helm.model, /_HuM\.m2$/);
});
