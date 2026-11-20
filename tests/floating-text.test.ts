// Floating combat text (src/world3d/FloatingText.ts) as Wow.exe 0x7e6850 / 0x7e6590 / 0x7e6cc0 move it.

import assert from "node:assert/strict";
import test from "node:test";
import { FloatingTexts, floatingState } from "../src/world3d/FloatingText.ts";

test("a hit rises 2 yards over 1.5 s, fading in for 150 ms and out after 760 ms", () => {
  assert.deepEqual(floatingState(0, 75), { rise: 0.1, size: 0.01833, alpha: 0.5 });
  assert.equal(floatingState(0, 750)!.alpha, 1);
  assert.ok(Math.abs(floatingState(0, 1130)!.alpha - 0.5) < 1e-9);
  assert.equal(floatingState(0, 1500), undefined);
});

test("a critical hit stays and pops: 0.1 to 2 times its size in the first tenth, back to 1 by a fifth", () => {
  const at = (ms: number) => floatingState(2, ms)!;
  assert.equal(at(0).rise, 0);
  assert.ok(Math.abs(at(150).size - 2 * 0.0275) < 1e-9);
  assert.ok(Math.abs(at(300).size - 0.0275) < 1e-9);
  assert.ok(Math.abs(at(1200).size - 0.0275) < 1e-9);
});

test("at most four texts per unit at once (0x7e5c30)", () => {
  const texts = new FloatingTexts();
  for (let i = 0; i < 6; i++) texts.spawn(7n, 0, String(i), undefined, 0);
  texts.spawn(8n, 0, "x", undefined, 0);
  assert.deepEqual([texts.texts.filter((t) => t.guid === 7n).length, texts.texts.length], [4, 5]);
  texts.prune(2000);
  assert.equal(texts.texts.length, 0);
});
