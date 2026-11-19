// The floating combat text (src/world/CombatText.ts): combat log entries about the player as the
// COMBAT_TEXT_UPDATE arguments Blizzard_CombatText reads.
import assert from "node:assert/strict";
import test from "node:test";
import type { CombatLogEntry } from "../src/world/CombatLog.ts";
import { combatText } from "../src/world/CombatText.ts";

const me = "0x0000000000000002";
const entry = (event: string, params: CombatLogEntry["params"], dest = me, source = "Wolf"): CombatLogEntry => ({
  timestamp: 0, event, params, source: { guid: "0xF1", name: source, flags: 0 }, dest: { guid: dest, name: "Webtest", flags: 0 },
});
const of = (e: CombatLogEntry) => combatText(e, (guid) => guid === me);

test("combat text: hits, crits, partial resists, misses, heals, energize, auras; others' events ignored", () => {
  assert.deepEqual(of(entry("SWING_DAMAGE", [3, -1, 1, undefined, undefined, undefined, undefined, undefined, undefined])), ["DAMAGE", 3]);
  assert.deepEqual(of(entry("SWING_DAMAGE", [7, -1, 1, undefined, undefined, undefined, true, undefined, undefined])), ["DAMAGE_CRIT", 7]);
  assert.deepEqual(of(entry("SPELL_DAMAGE", [133, "Feuerball", 4, 20, -1, 4, 5, undefined, undefined, undefined, undefined, undefined])), ["SPELL_RESIST", 20, 5]);
  assert.deepEqual(of(entry("SWING_MISSED", ["DODGE", undefined])), ["DODGE", 0]);
  assert.deepEqual(of(entry("SPELL_MISSED", [133, "Feuerball", 4, "IMMUNE", undefined])), ["SPELL_IMMUNE", 0]);
  assert.deepEqual(of(entry("SPELL_HEAL", [2050, "Geringes Heilen", 2, 40, 0, 0, undefined], me, "Priest")), ["HEAL", "Priest", 40]);
  assert.deepEqual(of(entry("SPELL_ENERGIZE", [2687, "Blutrausch", 1, 10, 1])), ["ENERGIZE", 10, "RAGE"]);
  assert.deepEqual(of(entry("SPELL_AURA_APPLIED", [2457, "Kampfhaltung", 1, "BUFF"])), ["SPELL_AURA_START", "Kampfhaltung"]);
  assert.deepEqual(of(entry("SPELL_AURA_REMOVED", [71764, "Gift", 8, "DEBUFF"])), ["SPELL_AURA_END_HARMFUL", "Gift"]);
  assert.equal(of(entry("SWING_DAMAGE", [3, -1, 1], "0xF2")), undefined, "a hit on someone else");
});
