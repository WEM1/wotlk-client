// Where an automated click reaches a unit or object (src/browser/Automation.ts reachablePoint): its middle
// when nothing covers it, else the nearest point of it that no frame covers, as a player aims past a window.
import assert from "node:assert/strict";
import test from "node:test";
import { reachablePoint } from "../src/browser/Automation.ts";

// A window over the middle of the screen (x 330-830, y 200-650 of a 1160 x 768 screen).
const free = (x: number, y: number) => !(x >= 330 && x <= 830 && y >= 200 && y <= 650);

test("reachable point: the middle when it is free", () => {
  assert.deepEqual(reachablePoint({ x: 100, y: 100 }, 1160, free, () => true), { x: 100, y: 100 });
});

test("reachable point: a large chest behind a window is clicked where it shows beside the window", () => {
  // The Gunship Armory fills most of the screen (live run 17c0f44fcd55): x 200-1000, y 100-700.
  const chest = (x: number, y: number) => x >= 200 && x <= 1000 && y >= 100 && y <= 700;
  const point = reachablePoint({ x: 580, y: 420 }, 1160, free, chest)!;
  assert.ok(free(point.x, point.y) && chest(point.x, point.y));
  // Nearest to the middle among the uncovered points of the chest: just past the window's edge.
  assert.ok(Math.hypot(point.x - 580, point.y - 420) < 300);
});

test("reachable point: none when the object shows only under the window", () => {
  const small = (x: number, y: number) => Math.hypot(x - 580, y - 420) < 40;
  assert.equal(reachablePoint({ x: 580, y: 420 }, 1160, free, small), undefined);
});

test("reachable point: nearest first, and a bounded number of world picks", () => {
  let picks = 0;
  const never = () => { picks++; return false; };
  assert.equal(reachablePoint({ x: 580, y: 420 }, 1160, free, never), undefined);
  assert.ok(picks <= 120, `${picks} picks`);
  picks = 0;
  const chest = (x: number, y: number) => { picks++; return x >= 200 && x <= 1000 && y >= 100 && y <= 700; };
  reachablePoint({ x: 580, y: 420 }, 1160, free, chest);
  assert.equal(picks, 1, "the first free point nearest the middle already shows the chest");
});
