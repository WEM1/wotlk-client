// Spells and action bar items on the cursor (src/world/ItemCursor.ts) and PlaceAction's swap
// (Wow.exe 0x5ab120), with the grid events (0x5a7a70).

import assert from "node:assert/strict";
import test from "node:test";
import { Inventory } from "../src/world/Inventory.ts";
import { ItemCursor, placeAction, type ActionSlots } from "../src/world/ItemCursor.ts";
import type { WorldState } from "../src/world/WorldState.ts";

test("PlaceAction swaps the cursor's spell with the slot's item; the grid shows while something is held", () => {
  const events: string[] = [];
  const world = { player: { fields: new Map() }, items: new Map() } as unknown as WorldState;
  const cursor = new ItemCursor({ session: { send: () => {} }, inventory: new Inventory(world), emit: (event) => events.push(event) });
  const buttons = new Map<number, { type: number; id: number }>([[75, { type: 0x80, id: 118 }]]);
  const slots: ActionSlots = {
    action: (slot) => buttons.get(slot),
    setAction: (slot, type, id) => { if (id === 0) buttons.delete(slot); else buttons.set(slot, { type, id }); },
  };
  cursor.holdAction(0, 2764);
  assert.deepEqual(events, ["ACTIONBAR_SHOWGRID", "CURSOR_UPDATE"]);
  placeAction(cursor, slots, 75);
  assert.deepEqual(buttons.get(75), { type: 0, id: 2764 });
  assert.deepEqual(cursor.action, { type: 0x80, id: 118 }, "the potion is held now");
  placeAction(cursor, slots, 76);
  assert.deepEqual([buttons.get(76), cursor.action], [{ type: 0x80, id: 118 }, undefined]);
  assert.equal(events.at(-1), "CURSOR_UPDATE");
  assert.ok(events.includes("ACTIONBAR_HIDEGRID"));
  // Slots 121-132 are left alone.
  cursor.holdAction(0, 78);
  placeAction(cursor, slots, 121);
  assert.equal(buttons.has(121), false);
});
