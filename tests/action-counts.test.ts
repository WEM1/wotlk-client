// Action bar counts and kinds (src/world/ActionCounts.ts) as Wow.exe 0x5a8a60 / 0x7ffa30 / 0x5a9360 /
// 0x5a8470 / 0x5a88b0 decide them.

import assert from "node:assert/strict";
import test from "node:test";
import type { SpellRecord } from "../src/gateway/SpellRecords.ts";
import { actionCount, ActionCountWatch, castsAllowed, isConsumableAction, isEquippedAction, isStackableAction, type ActionCountHost } from "../src/world/ActionCounts.ts";
import type { ItemTemplate } from "../src/world/ItemCache.ts";

const template = (entry: number, over: Partial<ItemTemplate>): ItemTemplate => ({ entry, stackable: 1, inventoryType: 0, spells: [], ...over }) as ItemTemplate;
const spell = (id: number, reagents: { item: number; count: number }[]): SpellRecord => ({ id, reagents }) as unknown as SpellRecord;

// Slot 1: Major Healing Potion (stacks 5, a use spell that charges -1); 2: a trinket worn; 3: a spell
// with two reagents; 4: a Healthstone (single, charges -1); 5: throwing knives (thrown).
const templates = new Map<number, ItemTemplate>([
  [13446, template(13446, { stackable: 5, spells: [{ id: 17534, trigger: 0, charges: -1, cooldown: 0, category: 0, categoryCooldown: 0 }] })],
  [9999, template(9999, { inventoryType: 12, spells: [{ id: 1, trigger: 0, charges: 0, cooldown: 0, category: 0, categoryCooldown: 0 }] })],
  [5512, template(5512, { spells: [{ id: 6262, trigger: 0, charges: -1, cooldown: 0, category: 0, categoryCooldown: 0 }] })],
  [2947, template(2947, { stackable: 200, inventoryType: 25 })],
]);
const actions = new Map([[1, { type: 0x80, id: 13446 }], [2, { type: 0x80, id: 9999 }], [3, { type: 0, id: 500 }], [4, { type: 0x80, id: 5512 }], [5, { type: 0x80, id: 2947 }], [6, { type: 0, id: 78 }]]);
const carried = new Map([[13446, 7], [9999, 1], [17020, 9], [17021, 2], [5512, 1], [2947, 40]]);
const host: ActionCountHost = {
  action: (slot) => actions.get(slot),
  spell: (id) => (id === 500 ? spell(500, [{ item: 17020, count: 2 }, { item: 17021, count: 1 }]) : spell(id, [])),
  template: (entry) => templates.get(entry),
  carried: (entry) => carried.get(entry) ?? 0,
  worn: (entry) => entry === 9999,
};

test("counts: an item's carried number; a spell's casts its reagents allow (the fewest)", () => {
  assert.equal(actionCount(1, host), 7);
  assert.equal(actionCount(3, host), 2, "9/2 = 4 by the first reagent, 2/1 = 2 by the second");
  assert.equal(castsAllowed(spell(1, []), host), 0);
  assert.equal(actionCount(6, host), 0, "Heroic Strike takes nothing");
});

test("kinds: consumable (charges run out, reagents, thrown), stackable, equipped", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((slot) => isConsumableAction(slot, host)), [true, false, true, true, true, false]);
  assert.deepEqual([1, 2, 5].map((slot) => isStackableAction(slot, host)), [true, false, true]);
  assert.deepEqual([1, 2].map((slot) => isEquippedAction(slot, host)), [false, true]);
});

test("ACTIONBAR_SLOT_CHANGED goes to the slots whose number changed", () => {
  const watch = new ActionCountWatch();
  assert.deepEqual(watch.changed(host, 6), [1, 2, 3, 4, 5]);
  carried.set(13446, 6);
  assert.deepEqual(watch.changed(host, 6), [1]);
  carried.set(17021, 0);
  assert.deepEqual(watch.changed(host, 6), [3]);
});
