// The player's inventory as the server describes it: PLAYER_FIELD_INV_SLOT_HEAD holds one item GUID
// per inventory slot (two fields each), and each item or container is an object of its own
// (WorldState.items) with its entry, stack and, for a bag, its slots (CONTAINER_FIELD_SLOT_1, one GUID
// per slot).
//
// Inventory slots (0-based, AzerothCore's Player.h): 0-18 equipment, 19-22 the worn bags, 23-38 the
// backpack, 39-66 the bank, 67-73 the bank bags, 74-85 buyback, 86-117 the keyring. The interface's
// inventory ids are these plus one; its bag ids are 0 for the backpack and 1-4 for the worn bags
// (5-11 bank bags, -1 the bank and -2 the keyring are not read yet).

import { CONTAINER_FIELDS as C, ITEM_FIELDS as I, OBJECT_FIELDS as O, UNIT_FIELDS as F } from "../generated/protocol.ts";
import type { WorldState } from "./WorldState.ts";

export const INVENTORY = { bags: 19, backpack: 23, backpackSize: 16, bank: 39, bankSize: 28, bankBags: 67, keyring: 86 } as const;
export const BACKPACK = 0;
export const WORN_BAGS = 4;

export interface InventoryItem {
  guid: bigint;
  entry: number;
  count: number;
  flags: number;
  durability: number;
  maxDurability: number;
  enchantment: number;
}

const guidAt = (fields: ReadonlyMap<number, number> | undefined, field: number) =>
  BigInt(fields?.get(field) ?? 0) | (BigInt(fields?.get(field + 1) ?? 0) << 32n);

export class Inventory {
  readonly #world: WorldState;

  constructor(world: WorldState) {
    this.#world = world;
  }

  /** The item object in a 0-based inventory slot. */
  slot(slot: number): InventoryItem | undefined {
    return this.item(guidAt(this.#world.player.fields, F.PLAYER_FIELD_INV_SLOT_HEAD + slot * 2));
  }

  item(guid: bigint): InventoryItem | undefined {
    const fields = guid ? this.#world.items.get(guid) : undefined;
    if (!fields) return undefined;
    return {
      guid, entry: fields.get(O.OBJECT_FIELD_ENTRY) ?? 0, count: fields.get(I.ITEM_FIELD_STACK_COUNT) ?? 1,
      flags: fields.get(I.ITEM_FIELD_FLAGS) ?? 0, durability: fields.get(I.ITEM_FIELD_DURABILITY) ?? 0,
      maxDurability: fields.get(I.ITEM_FIELD_MAXDURABILITY) ?? 0, enchantment: fields.get(I.ITEM_FIELD_ENCHANTMENT_1_1) ?? 0,
    };
  }

  /**
   * Whether an item object is a bag (TYPEMASK_CONTAINER 0x4 in OBJECT_FIELD_TYPE) and whether one of
   * its slots holds an item (CONTAINER_FIELD_SLOT_1 on, CONTAINER_FIELD_NUM_SLOTS of them).
   */
  container(guid: bigint): { empty: boolean } | undefined {
    const fields = this.#world.items.get(guid);
    if (!fields || ((fields.get(O.OBJECT_FIELD_TYPE) ?? 0) & 0x4) === 0) return undefined;
    const size = fields.get(C.CONTAINER_FIELD_NUM_SLOTS) ?? 0;
    for (let slot = 0; slot < size; slot++) if (guidAt(fields, C.CONTAINER_FIELD_SLOT_1 + slot * 2) !== 0n) return { empty: false };
    return { empty: true };
  }

  /** How many slots a bag has: the backpack 16, a worn bag its container's count, an empty bag slot 0. */
  bagSize(bag: number): number {
    if (bag === BACKPACK) return INVENTORY.backpackSize;
    if (bag < 1 || bag > WORN_BAGS) return 0;
    const container = this.slot(INVENTORY.bags + bag - 1);
    return container ? this.#world.items.get(container.guid)?.get(C.CONTAINER_FIELD_NUM_SLOTS) ?? 0 : 0;
  }

  /** The item in a bag's 1-based slot. */
  bagItem(bag: number, slot: number): InventoryItem | undefined {
    if (slot < 1 || slot > this.bagSize(bag)) return undefined;
    if (bag === BACKPACK) return this.slot(INVENTORY.backpack + slot - 1);
    const container = this.slot(INVENTORY.bags + bag - 1);
    const fields = container && this.#world.items.get(container.guid);
    return this.item(guidAt(fields, C.CONTAINER_FIELD_SLOT_1 + (slot - 1) * 2));
  }

  /** How many of an item the player carries in the backpack and worn bags. */
  count(entry: number): number {
    let total = 0;
    for (let bag = BACKPACK; bag <= WORN_BAGS; bag++) {
      for (let slot = 1; slot <= this.bagSize(bag); slot++) {
        const item = this.bagItem(bag, slot);
        if (item?.entry === entry) total += item.count;
      }
    }
    return total;
  }

  /**
   * How many of an item the player has, worn and in the bags (Wow.exe 0x754d00, GetItemCount's counter);
   * with `charges` (its flag 0x80) an item with spell charges counts them: the stack times its charges
   * (ITEM_FIELD_SPELL_CHARGES, negative for charges that use the item up; a potion's -1 counts 1 each). Not counted: the bank (flag 8: not loaded) and the keyring.
   */
  carried(entry: number, charges = false): number {
    let total = 0;
    const add = (item: InventoryItem | undefined) => {
      if (item?.entry !== entry) return;
      const left = charges ? this.#world.items.get(item.guid)?.get(I.ITEM_FIELD_SPELL_CHARGES) ?? 0 : 0;
      total += left !== 0 ? item.count * Math.abs(left | 0) : item.count;
    };
    for (let slot = 0; slot < INVENTORY.bags; slot++) add(this.slot(slot));
    for (let bag = BACKPACK; bag <= WORN_BAGS; bag++) for (let slot = 1; slot <= this.bagSize(bag); slot++) add(this.bagItem(bag, slot));
    return total;
  }

  /** The first worn, then carried, item of an entry. */
  find(entry: number): InventoryItem | undefined {
    for (let slot = 0; slot < INVENTORY.bags; slot++) { const item = this.slot(slot); if (item?.entry === entry) return item; }
    for (let bag = BACKPACK; bag <= WORN_BAGS; bag++) for (let slot = 1; slot <= this.bagSize(bag); slot++) {
      const item = this.bagItem(bag, slot);
      if (item?.entry === entry) return item;
    }
    return undefined;
  }

  /** Whether an item is worn (equipment slots 0-18). */
  worn(entry: number): boolean {
    for (let slot = 0; slot < INVENTORY.bags; slot++) if (this.slot(slot)?.entry === entry) return true;
    return false;
  }

  /** The worn bag's own item (bags 1-4). */
  bag(bag: number): InventoryItem | undefined {
    return bag >= 1 && bag <= WORN_BAGS ? this.slot(INVENTORY.bags + bag - 1) : undefined;
  }

  /** Each bag's contents as one string, to tell which bags changed (BAG_UPDATE). */
  signatures(): string[] {
    const out: string[] = [];
    for (let bag = BACKPACK; bag <= WORN_BAGS; bag++) {
      const parts: string[] = [String(this.bagSize(bag)), String(this.bag(bag)?.entry ?? 0)];
      for (let slot = 1; slot <= this.bagSize(bag); slot++) {
        const item = this.bagItem(bag, slot);
        parts.push(item ? `${item.entry}x${item.count}` : "");
      }
      out.push(parts.join(","));
    }
    return out;
  }
}
