// The nameplate cast bar (src/world/Nameplates.ts) as the client's plate keeps it.
import assert from "node:assert/strict";
import test from "node:test";
import { CastBar } from "../src/world/Nameplates.ts";

const bolt = (start: number, end: number) => ({ spellId: 133, start, end, icon: "Interface\Icons\Spell_Fire_FlameBolt", tradeSkill: false, channel: false });

test("nameplate cast bar: fills from where the cast is, turns green at its end and fades for a second", () => {
  const bar = new CastBar();
  bar.feed(bolt(0, 2000), 1000);
  assert.deepEqual([bar.shown, bar.max, bar.value, bar.colour], [true, 2, 1, [1, 0.7, 0]]);
  bar.tick(0.5, true);
  assert.equal(bar.value, 1.5);
  bar.tick(0.6, true);
  assert.deepEqual([bar.value, bar.colour, bar.alpha], [2, [0, 1, 0], 1]);
  bar.tick(0.5, true);
  assert.ok(bar.shown && Math.abs(bar.alpha - 0.5) < 1e-9, "fading");
  bar.tick(0.6, true);
  assert.equal(bar.shown, false);
});

test("nameplate cast bar: a trade skill shows none; showVKeyCastbar off hides it", () => {
  const bar = new CastBar();
  bar.feed({ ...bolt(0, 2000), tradeSkill: true }, 500);
  assert.equal(bar.shown, false);
  bar.feed(bolt(100, 3000), 500);
  assert.equal(bar.shown, true);
  bar.tick(0.1, false);
  assert.equal(bar.shown, false);
});

test("nameplate cast bar: a channel drains from its end", () => {
  const bar = new CastBar();
  bar.feed({ ...bolt(0, 3000), channel: true }, 1000);
  assert.deepEqual([bar.shown, bar.max, bar.value], [true, 3, 2]);
  bar.tick(1, true);
  assert.equal(bar.value, 1);
  bar.tick(1.5, true);
  assert.deepEqual([bar.value, bar.colour], [0, [0, 1, 0]]);
});
