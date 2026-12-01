// TargetUnit by name (src/world/ClosestMatch.ts, after Wow.exe ClosestObjectMatch 0x520190).
import assert from "node:assert/strict";
import test from "node:test";
import { closestUnitMatch, type MatchCandidate } from "../src/world/ClosestMatch.ts";

const unit = (guid: bigint, name: string, distance: number, deadOrFeigning = false, self = false): MatchCandidate =>
  ({ guid, name, distance, deadOrFeigning, self });

test("the nearest unit whose name starts with the text, without case", () => {
  const units = [unit(1n, "Purpurroter Templer", 30), unit(2n, "Purpurroter Templer", 5), unit(3n, "Stellvertreter Willem", 2)];
  assert.equal(closestUnitMatch(units, "purpurroter templer", false), 2n);
  assert.equal(closestUnitMatch(units, "Purpur", false), 2n, "a prefix is enough");
  assert.equal(closestUnitMatch(units, "Purpur", true), undefined, "exact needs the whole name");
  assert.equal(closestUnitMatch(units, "Nobody", false), undefined);
});

test("a corpse is found, but a living unit of the name wins; the player is the last choice", () => {
  assert.equal(closestUnitMatch([unit(1n, "Purpurroter Templer", 3, true)], "Purpurroter Templer", false), 1n);
  assert.equal(closestUnitMatch([unit(1n, "Templer", 3, true), unit(2n, "Templer", 500)], "Templer", false), 2n);
  assert.equal(closestUnitMatch([unit(9n, "Test", 0, false, true), unit(4n, "Testwolf", 80)], "Test", false), 4n);
  assert.equal(closestUnitMatch([unit(9n, "Test", 0, false, true)], "Test", false), 9n);
});
