// The Cooldown widget's sweep, flash and Lua methods (src/ui/cooldowns.ts); the cases follow
// Onixaz/benilla-wotlk's `widget/kinds/cooldown.rs` tests.
import assert from "node:assert/strict";
import test from "node:test";
import { COOLDOWN_FLASH_MS, cooldownPaint, cooldownState, newCooldownState, rotatedUvs, stepCooldown, swipeRim } from "../src/ui/cooldowns.ts";
import { createInterface } from "../src/ui/Interface.ts";

const close = (a: readonly number[], b: readonly number[]) => a.every((value, i) => Math.abs(value - b[i]!) < 1e-5);

test("the forward wedge shrinks clockwise from twelve o'clock; the reversed one grows", () => {
  const full = swipeRim(0, false);
  assert.equal(full.length, 9);
  assert.ok(close(full[0]!, [0.5, 0]) && close(full[8]!, [0.5, 0]));
  const early = swipeRim(1 / 16, false);
  assert.ok(close(early[0]!, [0.75, 0]) && close(early[1]!, [1, 0]));
  const half = swipeRim(0.5, false);
  assert.ok(close(half[0]!, [0.5, 1]), "half-way is six o'clock");
  assert.equal(half.length, 5);
  assert.deepEqual(swipeRim(1, false), []);
  const reversed = swipeRim(3 / 16, true);
  assert.ok(close(reversed[0]!, [0.5, 0]) && close(reversed[1]!, [1, 0]) && close(reversed.at(-1)!, [1, 0.25]));
  assert.equal(swipeRim(1, true).length, 9);
});

test("a sweep runs, flashes for a second, then hides; a reversed one holds; a future start is done", () => {
  const state = newCooldownState();
  assert.equal(cooldownPaint(state), undefined, "nothing draws before SetCooldown");
  Object.assign(state, { startMs: 10_000, durationMs: 2_000, armed: true });
  assert.equal(stepCooldown(state, 11_000), false);
  assert.equal(state.elapsedMs, 1_000);
  assert.equal(stepCooldown(state, 12_000), false);
  assert.ok(state.flashing && state.startMs === 12_000 && state.durationMs === COOLDOWN_FLASH_MS);
  assert.equal(cooldownPaint(state)!.flash!.alpha, 0, "the flash fades in from 0");
  stepCooldown(state, 12_333);
  assert.ok(Math.abs(cooldownPaint(state)!.flash!.alpha - 1) < 0.01, "peak at a third");
  assert.equal(stepCooldown(state, 13_000), true, "then the frame hides");

  const reversed = { ...newCooldownState(), reverse: true, startMs: 0, durationMs: 500, armed: true };
  assert.equal(stepCooldown(reversed, 900), false);
  assert.ok(!reversed.flashing && reversed.elapsedMs === 499);
  assert.equal(cooldownPaint(reversed)!.swipe.length, 9, "held nearly full");

  const future = { ...newCooldownState(), startMs: 5_000, durationMs: 60_000, armed: true };
  stepCooldown(future, 4_000);
  assert.ok(future.flashing);
});

test("the edge turns with the sweep", () => {
  const plain = rotatedUvs(0, 1);
  assert.ok(close(plain[0], [0, 0]) && close(plain[2], [1, 1]));
  const state = { ...newCooldownState(), drawEdge: true, startMs: 0, durationMs: 4_000, armed: true };
  stepCooldown(state, 1_000);
  assert.ok(close(cooldownPaint(state)!.edge![0], [0, 1]), "a quarter turn back: top-left samples bottom-left");
});

test("SetCooldown shows the frame and starts the clock; the frame hides after the flash", () => {
  let now = 100;
  const ui = createInterface();
  ui.runtime.clock = () => now;
  ui.runtime.lua.run(`
    local frame = CreateFrame("Cooldown", "TestCooldown")
    frame:Hide()
    frame:SetCooldown(100, 2)
    assert(frame:IsShown())
    assert(frame:GetReverse() == false)
    frame:SetDrawEdge(true)
    assert(frame:GetDrawEdge() == true)
    assert(not pcall(frame.SetCooldown, frame, "x"))
  `, "=test");
  const frame = ui.runtime.frames.find((each) => each.name === "TestCooldown")!;
  now = 101;
  ui.runtime.update(0);
  assert.equal(cooldownState(frame)!.elapsedMs, 1000);
  now = 102;
  ui.runtime.update(0);
  assert.ok(cooldownState(frame)!.flashing);
  now = 103;
  ui.runtime.update(0);
  assert.equal(frame.shown, false);
});
