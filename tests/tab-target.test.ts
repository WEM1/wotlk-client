// Tab (src/world/TabTarget.ts): Wow.exe's TargetNearest* cycle, checked against presses measured in
// the native client (positions recorded live by the browser client, 19 Nov 2026).
import assert from "node:assert/strict";
import test from "node:test";
import { TabTargeting, tabReach, type TabMover, type TabUnit } from "../src/world/TabTarget.ts";

const g = (n: number) => BigInt(n);

function cycle(mover: TabMover, units: TabUnit[], options: { passes?: (guid: bigint) => boolean } = {}) {
  const tab = new TabTargeting();
  let current: bigint | undefined;
  let now = 1000;
  return {
    press(step = 700, reverse = false, mode = 1) {
      now += step;
      const pick = tab.press({ now, mode, reverse, current, collect: () => ({ mover, units }), passes: options.passes ?? (() => true) });
      if (pick !== undefined) current = pick;
      return pick;
    },
    clear() { current = undefined; },
    select(guid: bigint) { current = guid; },
  };
}

test("reach: 30° either way up to 41 yards (3D), any other way 10 yards — the measured limits", () => {
  // Cone series, facing 4.8445: AB4 at 29.6° picked, AB5 at 35.1° not.
  const mover = { x: -9018.69, y: -272.55, z: 70.64, facing: 4.8445 };
  assert.ok(tabReach(mover, { guid: 1n, x: -9031.57, y: -304.33, z: 74.49 })?.ahead);
  assert.equal(tabReach(mover, { guid: 2n, x: -9033.82, y: -301.61, z: 74.75 }), undefined);
  // Range series, facing 4.3042: AB5 at 40.54 yards (3D) picked; AB4 at 41.05 not.
  assert.ok(tabReach({ x: -9015.74, y: -265.71, z: 69.45, facing: 4.3042 }, { guid: 3n, x: -9033.82, y: -301.61, z: 74.75 }));
  assert.equal(tabReach({ x: -9016.13, y: -266.62, z: 69.54, facing: 4.3042 }, { guid: 4n, x: -9031.57, y: -304.33, z: 74.49 }), undefined);
  // Behind: 9.9 yards counts, 10.1 does not.
  const origin = { x: 0, y: 0, z: 0, facing: 0 };
  assert.deepEqual(tabReach(origin, { guid: 5n, x: -9.9, y: 0, z: 0 })?.ahead, false);
  assert.equal(tabReach(origin, { guid: 6n, x: -10.1, y: 0, z: 0 }), undefined);
});

test("the cycle: nearest ahead first, then on; a wrap after a second takes the list anew", () => {
  const mover = { x: 0, y: 0, z: 0, facing: 0 };
  const units = [{ guid: g(1), x: 20, y: 0, z: 0 }, { guid: g(2), x: 25, y: 2, z: 0 }, { guid: g(3), x: -5, y: 0, z: 0 }, { guid: g(4), x: 35, y: -3, z: 0 }];
  const tab = cycle(mover, units);
  // Ahead ones by distance (1, 2, 4), then the near one behind (3).
  assert.deepEqual([tab.press(), tab.press(), tab.press(), tab.press()], [g(1), g(2), g(4), g(3)]);
  // Past the end, the list is older than a second: taken anew, the first again.
  assert.equal(tab.press(), g(1));
  // Reverse steps back, wrapping to the end.
  assert.equal(tab.press(700, true), g(3));
});

test("a wrap within a second keeps the list; a pause of 3 s takes it anew", () => {
  const mover = { x: 0, y: 0, z: 0, facing: 0 };
  const units = [{ guid: g(1), x: 10, y: 0, z: 0 }, { guid: g(2), x: 20, y: 0, z: 0 }];
  const tab = cycle(mover, units);
  assert.deepEqual([tab.press(), tab.press(300), tab.press(300)], [g(1), g(2), g(1)]);
  assert.equal(tab.press(300), g(2));
  // 3 s after the last press the list is taken anew: the first entry, whatever was selected.
  assert.equal(tab.press(3000), g(1));
});

test("a selection moved elsewhere: the press takes the entry the index stands on", () => {
  const units = [{ guid: g(1), x: 10, y: 0, z: 0 }, { guid: g(2), x: 20, y: 0, z: 0 }, { guid: g(3), x: 30, y: 0, z: 0 }];
  const tab = cycle({ x: 0, y: 0, z: 0, facing: 0 }, units);
  assert.deepEqual([tab.press(), tab.press()], [g(1), g(2)]);
  tab.select(g(9));
  assert.equal(tab.press(), g(2));
});

test("nothing in reach keeps the selection; an entry that no longer passes the filter is passed over", () => {
  const behind = cycle({ x: 0, y: 0, z: 0, facing: 0 }, [{ guid: g(1), x: -25, y: 0, z: 0 }]);
  assert.equal(behind.press(), undefined);
  let dead = new Set<bigint>();
  const units = [{ guid: g(1), x: 10, y: 0, z: 0 }, { guid: g(2), x: 20, y: 0, z: 0 }];
  const tab = cycle({ x: 0, y: 0, z: 0, facing: 0 }, units, { passes: (guid) => !dead.has(guid) });
  assert.equal(tab.press(), g(1));
  dead = new Set([g(2)]);
  assert.equal(tab.press(), g(1), "2 died: the walk wraps to 1 (within the second)");
  dead = new Set([g(1), g(2)]);
  assert.equal(tab.press(), undefined, "none passes: the list is dropped, the selection stays");
});

test("the measured range series: AB6, AB8, AB5 at 40.0 yards, then a new list with AB4", () => {
  // Presses 31–33 (no AB4: 41.6 yards). The units placed from the distances and angles recorded at
  // press 31 (AB6 28.1 yd at -15°, AB8 34.6 at +8°, AB5 40.0 at -5°, AB4 41.6 at 0°), in the plane.
  const mover = { x: -9016.0, y: -265.8, z: 69.6, facing: 4.336 };
  const at = (distance: number, degrees: number, guid: number) => {
    const angle = mover.facing + (degrees * Math.PI) / 180;
    return { guid: g(guid), x: mover.x + distance * Math.cos(angle), y: mover.y + distance * Math.sin(angle), z: mover.z };
  };
  const units = [at(28.1, -15, 6), at(34.6, 8, 8), at(40.0, -5, 5), at(41.6, 0, 4)];
  const tab = cycle(mover, units);
  const picks = [tab.press(), tab.press(), tab.press()];
  assert.deepEqual(picks, [g(6), g(8), g(5)]);
});
