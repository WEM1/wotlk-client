// The spell range test (src/world/SpellRange.ts) as Wow.exe 0x809610 / 0x7ff480 / 0x803850 decide it.

import assert from "node:assert/strict";
import test from "node:test";
import { canTarget, inSpellRange, spellRange, type RangeSpell, type RangeTarget } from "../src/world/SpellRange.ts";

const spell = (over: Partial<RangeSpell>): RangeSpell => ({
  attributes: 0, attributesEx2: 0, attributesEx6: 0, targets: 0, targetCreatureType: 0, implicitTargets: [0, 0, 0], range: undefined, ...over,
});
const player = { x: 0, y: 0, z: 0, combatReach: 1.5, moving: false };
const wolf = (x: number, over: Partial<RangeTarget> = {}): RangeTarget => ({
  x, y: 0, z: 0, combatReach: 1, moving: false, health: 100, dynamicFlags: 0, unitFlags: 0, creatureType: 1, isPlayer: false,
  friendly: false, attackable: true, inParty: false, inRaid: false, ...over,
});

// SpellRange.dbc rows as 3.3.5a has them: 2 "Melee Range" (flags 1), 6 "Long Range" 0-40 hostile and friendly.
const MELEE = { minHostile: 0, minFriendly: 0, maxHostile: 5, maxFriendly: 5, flags: 1 };
const LONG = { minHostile: 0, minFriendly: 0, maxHostile: 40, maxFriendly: 40, flags: 0 };
const CHARGE = { minHostile: 8, minFriendly: 8, maxHostile: 25, maxFriendly: 25, flags: 0 };

test("melee range: both combat reaches + 4/3, at least 5 yards", () => {
  const rend = spell({ implicitTargets: [6, 0, 0], range: MELEE });
  assert.deepEqual(spellRange(rend, player, wolf(0)), { min: 0, max: 5 }, "1.5 + 1 + 1.33 is under 5");
  const big = wolf(0, { combatReach: 4 });
  assert.ok(Math.abs(spellRange(rend, player, big).max - (1.5 + 4 + 4 / 3)) < 1e-9);
  assert.equal(inSpellRange(rend, player, wolf(4.9)), 1);
  assert.equal(inSpellRange(rend, player, wolf(5.1)), 0);
  // Both moving: 8/3 more for a melee spell.
  assert.equal(inSpellRange(rend, { ...player, moving: true }, wolf(7, { moving: true })), 1);
});

test("a ranged row adds both combat reaches to the max and to a min above 0 (Charge 8-25)", () => {
  const charge = spell({ implicitTargets: [6, 0, 0], range: CHARGE });
  assert.deepEqual(spellRange(charge, player, wolf(0)), { min: 10.5, max: 27.5 });
  assert.equal(inSpellRange(charge, player, wolf(10)), 0, "too close");
  assert.equal(inSpellRange(charge, player, wolf(20)), 1);
  assert.equal(inSpellRange(charge, player, wolf(28)), 0, "too far");
});

test("next-swing spells reach 100 yards; who a spell can take decides nil", () => {
  const heroicStrike = spell({ attributes: 0x400, implicitTargets: [6, 0, 0], range: MELEE });
  assert.deepEqual(spellRange(heroicStrike, player, wolf(0)), { min: 0, max: 100 });
  const heal = spell({ implicitTargets: [21, 0, 0], range: LONG });
  assert.equal(inSpellRange(heal, player, wolf(10)), undefined, "a heal on a hostile wolf");
  assert.equal(inSpellRange(heal, player, wolf(10, { friendly: true, attackable: false })), 1);
  const bolt = spell({ implicitTargets: [6, 0, 0], range: LONG });
  assert.equal(inSpellRange(bolt, player, wolf(10, { health: 0 })), undefined, "a dead wolf");
  assert.equal(canTarget(spell({ implicitTargets: [6, 0, 0], targetCreatureType: 1 << 5 }), wolf(1)), false, "undead only; a beast");
  assert.equal(canTarget(bolt, wolf(1, { unitFlags: 0x10000 })), false);
  // Party spells need a friendly party member; the player counts.
  const party = spell({ implicitTargets: [35, 0, 0], range: LONG });
  assert.equal(canTarget(party, wolf(1, { friendly: true, attackable: false })), false);
  assert.equal(canTarget(party, wolf(1, { friendly: true, attackable: false, inParty: true })), true);
});

test("the cast's error names too far from too close (0x809610's errors 0x61 / 0x80)", async () => {
  const { spellReach } = await import("../src/world/SpellRange.ts");
  const charge = spell({ implicitTargets: [6, 0, 0], range: CHARGE });
  assert.deepEqual([wolf(5), wolf(20), wolf(40)].map((w) => spellReach(charge, player, w)), ["close", "in", "far"]);
  assert.equal(spellReach(spell({ implicitTargets: [21, 0, 0], range: LONG }), player, wolf(5)), undefined);
});
