// M2 bones and animation (src/world3d/M2Animation.ts) against the installed client: a rabbit.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { ModelTables } from "../src/data/ModelTables.ts";
import { boneMatrices, findSequence, parseSkeleton } from "../src/world3d/M2Animation.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("the rabbit's skeleton: bones, stand and run animations, moving bones", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const tables = await ModelTables.load(async (path) => chain.read(path));
  const skeleton = parseSkeleton(chain.read(tables.creature(328)!.model)!);
  assert.ok(skeleton.bones.length > 5);
  assert.ok(skeleton.bones.every((bone, i) => bone.parent < i), "parents come first");
  const stand = findSequence(skeleton, 0);
  const run = findSequence(skeleton, 5);
  assert.ok(stand >= 0 && run >= 0, `stand ${stand}, run ${run}`);
  const duration = skeleton.sequences[run]!.duration;
  const a = boneMatrices(skeleton, run, 0);
  const b = boneMatrices(skeleton, run, duration / 2);
  assert.ok(a.some((value, i) => Math.abs(value - b[i]!) > 1e-3), "running moves bones");
  assert.ok(a.every(Number.isFinite));
  // Without an animation every bone is the identity (the bind pose).
  const bind = boneMatrices(skeleton, -1, 0);
  assert.ok(Math.abs(bind[0]! - 1) < 1e-6 && Math.abs(bind[12]!) < 1e-6);
});
