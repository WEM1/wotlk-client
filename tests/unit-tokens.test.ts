// Unit tokens (src/world/WorldState.ts guidOf, after Wow.exe 0x60abf0): the base tokens, focus, and
// "target" chains through each unit's UNIT_FIELD_TARGET.
import assert from "node:assert/strict";
import test from "node:test";
import { playerFromCharacter, WorldState } from "../src/world/WorldState.ts";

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
