// The durability figure's alerts (src/world/InventoryAlerts.ts) as Wow.exe 0x5e8fe0 decides them.

import assert from "node:assert/strict";
import test from "node:test";
import { ITEM_FIELDS as I, OBJECT_FIELDS as O, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { Inventory } from "../src/world/Inventory.ts";
import { inventoryAlerts } from "../src/world/InventoryAlerts.ts";
import type { WorldState } from "../src/world/WorldState.ts";

test("head broken, chest low, legs fine, a flagged item broken, ammo running out", () => {
  const player = new Map<number, number>();
  const items = new Map<bigint, Map<number, number>>();
  const wear = (slot: number, guid: bigint, fields: [number, number][]) => {
    player.set(F.PLAYER_FIELD_INV_SLOT_HEAD + slot * 2, Number(guid));
    items.set(guid, new Map([[O.OBJECT_FIELD_ENTRY, 1000 + slot], [I.ITEM_FIELD_STACK_COUNT, 1], ...fields]));
  };
  wear(0, 10n, [[I.ITEM_FIELD_DURABILITY, 0], [I.ITEM_FIELD_MAXDURABILITY, 60]]);
  wear(4, 11n, [[I.ITEM_FIELD_DURABILITY, 5], [I.ITEM_FIELD_MAXDURABILITY, 100]]);
  wear(6, 12n, [[I.ITEM_FIELD_DURABILITY, 6], [I.ITEM_FIELD_MAXDURABILITY, 75]]);
  wear(15, 13n, [[I.ITEM_FIELD_FLAGS, 0x10], [I.ITEM_FIELD_DURABILITY, 50], [I.ITEM_FIELD_MAXDURABILITY, 50]]);
  wear(9, 14n, [[I.ITEM_FIELD_FLAGS, 0x8], [I.ITEM_FIELD_DURABILITY, 0], [I.ITEM_FIELD_MAXDURABILITY, 30]]);
  // 20 arrows in the backpack's first slot (inventory slot 23).
  player.set(F.PLAYER_AMMO_ID, 2512);
  player.set(F.PLAYER_FIELD_INV_SLOT_HEAD + 23 * 2, 20);
  items.set(20n, new Map([[O.OBJECT_FIELD_ENTRY, 2512], [I.ITEM_FIELD_STACK_COUNT, 20]]));
  const world = { player: { fields: player }, items } as unknown as WorldState;
  assert.deepEqual(inventoryAlerts(world, new Inventory(world)), [2, 0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 1]);
  items.get(20n)!.set(I.ITEM_FIELD_STACK_COUNT, 21);
  assert.equal(inventoryAlerts(world, new Inventory(world))[11], 0, "21 arrows are enough");
});
