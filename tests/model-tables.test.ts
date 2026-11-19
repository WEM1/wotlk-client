// Which model units and game objects show (src/data/ModelTables.ts), from the installed client.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { ModelTables } from "../src/data/ModelTables.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("display ids seen in Northshire: the rabbit, a humanoid NPC, the mailbox", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const tables = await ModelTables.load(async (path) => chain.read(path));
  const rabbit = tables.creature(328)!;
  assert.match(rabbit.model, /rabbit/i);
  assert.ok(rabbit.model.endsWith(".m2") && chain.read(rabbit.model), rabbit.model);
  assert.ok(rabbit.skins.some((skin) => skin && chain.read(skin)), JSON.stringify(rabbit.skins));
  assert.ok(tables.creature(2072)!.extra > 0, "Deputy Willem is a composed humanoid");
  const mailbox = tables.gameObject(603);
  assert.ok(mailbox && chain.read(mailbox), mailbox);
});
