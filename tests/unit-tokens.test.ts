// Unit tokens (src/world/WorldState.ts guidOf, after Wow.exe 0x60abf0): the base tokens, focus, and
// "target" chains through each unit's UNIT_FIELD_TARGET.
import assert from "node:assert/strict";
import test from "node:test";
import { playerFromCharacter, updateEncounter, WorldState } from "../src/world/WorldState.ts";

const UNIT_FIELD_TARGET = 0x12;

function world() {
  const state = new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 1, gender: 0, level: 1, zone: 12, map: 0 }));
  const unit = (guid: bigint, target: bigint) => {
    const fields = new Map<number, number>([[UNIT_FIELD_TARGET, Number(target & 0xffffffffn)], [UNIT_FIELD_TARGET + 1, Number(target >> 32n)]]);
    state.objects.set(guid, { guid, type: 3, fields, position: undefined, path: undefined });
  };
  return { state, unit };
}

test("tokens: player, target, focus and their target chains", () => {
  const { state, unit } = world();
  const WOLF = 0xf13000012b0009e5n, GUARD = 0xf130000669000001n;
  unit(WOLF, 2n);
  unit(GUARD, WOLF);
  state.target = GUARD;
  state.focus = WOLF;
  assert.equal(state.guidOf("player"), 2n);
  assert.equal(state.guidOf("TARGET"), GUARD);
  assert.equal(state.guidOf("targettarget"), WOLF);
  assert.equal(state.guidOf("targettargettarget"), 2n, "the wolf has the player selected");
  assert.equal(state.guidOf("focus"), WOLF);
  assert.equal(state.guidOf("focustarget"), 2n);
  assert.equal(state.tokenOf(WOLF), "focus");
  assert.equal(state.guidOf("none"), undefined);
  assert.equal(state.guidOf("targetfoo"), undefined, "an unknown suffix names nothing");
  assert.equal(state.guidOf("party1"), undefined, "party tokens are not built");
  unit(WOLF, 0n);
  assert.equal(state.guidOf("focustarget"), undefined);
});

test("tokens: boss1-4 by priority (0x5ed930), party and raid members by name (0x60a630)", () => {
  const { state, unit } = world();
  unit(10n, 0n); unit(11n, 2n); unit(12n, 0n);
  assert.equal(updateEncounter(state.encounter, 0, 10n, 2), true);
  updateEncounter(state.encounter, 0, 11n, 1);
  updateEncounter(state.encounter, 0, 12n, 2);
  assert.deepEqual([state.guidOf("boss1"), state.guidOf("boss2"), state.guidOf("boss3")], [11n, 10n, 12n], "by priority, equal ones as they came");
  assert.equal(state.guidOf("boss1target"), 2n);
  updateEncounter(state.encounter, 1, 11n, 0);
  assert.equal(state.guidOf("boss1"), 10n);
  assert.equal(updateEncounter(state.encounter, 1, 99n, 0), false, "unknown: nothing changes");
  state.group = { party: [3n, 0n, 0n, 0n], raid: [], members: [{ guid: 3n, name: "Webzwei" }] };
  unit(3n, 10n);
  assert.equal(state.guidOf("Webtest"), 2n);
  assert.equal(state.guidOf("Webzwei"), 3n);
  assert.equal(state.guidOf("Webzwei-target"), 10n);
  assert.equal(state.guidOf("webzwei"), undefined, "names compare exactly");
});
