// The player's equipped items as the client knows them before any item query: the entry in each
// equipment slot (PLAYER_VISIBLE_ITEM_n_ENTRYID, n = inventory slot 1–19) and, from the client's
// Item.dbc through the gateway (src/gateway/ItemRecords.ts), its class, inventory type and icon.
// Action bar items are named here too. Item names, quality and tooltips need the server's item
// query and are not here yet.

import { UNIT_FIELDS as F } from "../generated/protocol.ts";
import type { ItemRecord } from "../gateway/ItemRecords.ts";
import type { WorldState } from "./WorldState.ts";
import type { Inventory } from "./Inventory.ts";

/** Inventory slots 1 (head) to 19 (tabard); each has an entry and an enchantment field. */
export const EQUIPMENT_SLOTS = 19;
const VISIBLE_STRIDE = 2;
export const INVENTORY_SLOT = { mainHand: 16, offHand: 17 } as const;
/** ItemClass.dbc: weapons. */
export const ITEM_CLASS_WEAPON = 2;

/** The update field of a slot's visible item entry. */
export const visibleItemField = (slot: number) => F.PLAYER_VISIBLE_ITEM_1_ENTRYID + (slot - 1) * VISIBLE_STRIDE;

/** Whether an update field is one of the equipment entries. */
export const isVisibleItemEntry = (field: number) => {
  const offset = field - F.PLAYER_VISIBLE_ITEM_1_ENTRYID;
  return offset >= 0 && offset < EQUIPMENT_SLOTS * VISIBLE_STRIDE && offset % VISIBLE_STRIDE === 0;
};

export interface ItemsHost {
  readonly world: WorldState;
  /** The inventory's item objects, for the slots past the equipment (bags, backpack). */
  readonly inventory?: Inventory;
  emit(event: string, ...args: (string | number | undefined)[]): void;
}

export class Items {
  readonly #host: ItemsHost;
  readonly records = new Map<number, ItemRecord>();
  #fetch: ((ids: number[]) => Promise<ItemRecord[]>) | undefined;
  readonly #wanted = new Set<number>();

  constructor(host: ItemsHost) {
    this.#host = host;
  }

  configure(fetch: (ids: number[]) => Promise<ItemRecord[]>): Promise<void> {
    this.#fetch = fetch;
    return this.#load();
  }

  /** The item entry in an inventory slot (1-based): equipment from its visible field, the rest from its item object. */
  equipped(slot: number): number | undefined {
    if (slot < 1) return undefined;
    if (slot > EQUIPMENT_SLOTS) return this.#host.inventory?.slot(slot - 1)?.entry || undefined;
    return this.#host.world.player.fields.get(visibleItemField(slot)) || undefined;
  }

  /** The record of the item in a slot, once it is known. */
  equippedRecord(slot: number): ItemRecord | undefined {
    const entry = this.equipped(slot);
    return entry === undefined ? undefined : this.records.get(entry);
  }

  /** Whether the off hand holds a weapon (an off-hand attack speed exists only then). */
  hasOffHandWeapon(): boolean {
    return this.equippedRecord(INVENTORY_SLOT.offHand)?.itemClass === ITEM_CLASS_WEAPON;
  }

  /** Items the interface shows: the equipped ones and `more` (action bar items). Fetches unknown ones. */
  want(more: Iterable<number> = []): Promise<void> {
    for (let slot = 1; slot <= EQUIPMENT_SLOTS; slot++) {
      const entry = this.equipped(slot);
      if (entry) this.#wanted.add(entry);
    }
    for (const id of more) this.#wanted.add(id);
    return this.#load();
  }

  async #load(): Promise<void> {
    if (!this.#fetch) return;
    const missing = [...this.#wanted].filter((id) => !this.records.has(id));
    if (missing.length === 0) return;
    for (const id of missing) this.#wanted.delete(id);
    for (const record of await this.#fetch(missing)) this.records.set(record.id, record);
    // The paper doll and the bars redraw their item buttons on these.
    this.#host.emit("UNIT_INVENTORY_CHANGED", "player");
    this.#host.emit("ACTIONBAR_SLOT_CHANGED", 0);
  }
}
