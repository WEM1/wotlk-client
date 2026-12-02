// UNIT_DIED (Wow.exe 0x7561e0 -> 0x752ed0, held back by 0x718a90).

import assert from "node:assert/strict";
import test from "node:test";
import { makesUnitDied } from "../src/world/UnitDied.ts";

const creature = { isPlayer: false, creatureTypeFlags: 0 };

test("a unit whose health falls to 0 makes an UNIT_DIED entry", () => {
  assert.equal(makesUnitDied({ ...creature, healthBefore: 5000, healthAfter: 0 }), true);
  assert.equal(makesUnitDied({ isPlayer: true, creatureTypeFlags: undefined, healthBefore: 1, healthAfter: 0 }), true);
});

test("no entry for a living unit, one already dead, or one first seen dead", () => {
  assert.equal(makesUnitDied({ ...creature, healthBefore: 5000, healthAfter: 4000 }), false);
  assert.equal(makesUnitDied({ ...creature, healthBefore: 0, healthAfter: 0 }), false);
  assert.equal(makesUnitDied({ ...creature, healthBefore: undefined, healthAfter: 0 }), false);
  assert.equal(makesUnitDied({ ...creature, healthBefore: 0, healthAfter: 300 }), false);
});

test("a creature without its cache record, or with type flag 0x400, makes none", () => {
  assert.equal(makesUnitDied({ isPlayer: false, creatureTypeFlags: undefined, healthBefore: 10, healthAfter: 0 }), false);
  assert.equal(makesUnitDied({ isPlayer: false, creatureTypeFlags: 0x400, healthBefore: 10, healthAfter: 0 }), false);
  assert.equal(makesUnitDied({ isPlayer: false, creatureTypeFlags: 0x100, healthBefore: 10, healthAfter: 0 }), true);
});
