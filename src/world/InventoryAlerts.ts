// The durability figure's alerts (Wow.exe 12340): GetInventoryAlertStatus(index) (0x5e7fa0) reads a
// table of 12 that 0x5e90d0 refreshes on the player's item changes, firing UPDATE_INVENTORY_ALERTS when
// one changed and UPDATE_INVENTORY_DURABILITY every time. Index by index (the slots at 0xa1ce4c: head,
// shoulders, chest, waist, legs, feet, wrists, hands, main hand, off hand, ranged, then -1 the ammo),
// 0x5e8fe0 answers:
// - the ammo (PLAYER_AMMO_ID): 1 while fewer than 21 are carried, else 0;
// - an item with ITEM_FIELD_FLAGS 0x10: 2;
// - one with durability (ITEM_FIELD_MAXDURABILITY above 0, ITEM_FIELD_FLAGS 0x8 clear): 2 at durability
//   0, 1 at 5 or less (0x584ac0), else 0.
// Not built: the tutorials it triggers there (0x530840: 0x23 low, 0x24 broken).

import { ITEM_FIELDS as I, UNIT_FIELDS as F } from "../generated/protocol.ts";
import type { Inventory } from "./Inventory.ts";
import type { WorldState } from "./WorldState.ts";

export const ALERT_SLOTS = [0, 2, 4, 5, 6, 7, 8, 9, 15, 16, 17, -1] as const;

export function inventoryAlerts(world: WorldState, inventory: Inventory): number[] {
  return ALERT_SLOTS.map((slot) => {
    if (slot === -1) {
      const ammo = world.player.fields.get(F.PLAYER_AMMO_ID) ?? 0;
      return ammo !== 0 && inventory.carried(ammo) < 21 ? 1 : 0;
    }
    const item = inventory.slot(slot);
    const fields = item && world.items.get(item.guid);
    if (!fields) return 0;
    const flags = fields.get(I.ITEM_FIELD_FLAGS) ?? 0;
    if (flags & 0x10) return 2;
    if ((flags & 0x8) !== 0 || (fields.get(I.ITEM_FIELD_MAXDURABILITY) ?? 0) === 0) return 0;
    const durability = fields.get(I.ITEM_FIELD_DURABILITY) ?? 0;
    return durability === 0 ? 2 : durability <= 5 ? 1 : 0;
  });
}
