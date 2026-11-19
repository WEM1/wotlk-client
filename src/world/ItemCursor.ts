// The item on the cursor: picking an item up from a bag or an equipment slot and putting it down
// elsewhere, which the server does (CMSG_SWAP_ITEM, CMSG_SWAP_INV_ITEM, CMSG_SPLIT_ITEM,
// CMSG_AUTOSTORE_BAG_ITEM; layouts from AzerothCore's ItemPackets.cpp). The client only holds the
// item and locks its slot meanwhile; the result arrives as update fields.
//
// The verbs follow the client as Onixaz/benilla-wotlk traced it (`crates/benilla-ui/src/script/
// cursor/bag_verbs.rs`, `doll.rs`): putting an item back on its own slot cancels; PutItemInBag on
// an occupied bag slot stores into that bag and answers 1, on an empty one it equips a held bag; a
// split stack stays held when it cannot be placed. Destroying an item (a click on the world) is not
// done yet.
//
// Server positions: bag 255 is the player's own inventory (equipment 0-18, bag slots 19-22,
// backpack 23-38); a worn bag is bag 19-22 with slots from 0.

import { OPCODES } from "../generated/protocol.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { WorldSession } from "../net/WorldSession.ts";
import { BACKPACK, INVENTORY, WORN_BAGS, type Inventory, type InventoryItem } from "./Inventory.ts";

/** The player's own inventory as a server bag. */
export const INVENTORY_BAG = 255;

/** Where an item lies: a bag and its 1-based slot, or a 1-based inventory slot (equipment, bag slots). */
export type ItemLocation = { bag: number; slot: number } | { inventory: number };

export interface HeldItem {
  location: ItemLocation;
  item: InventoryItem;
  /** Set for a split stack: how many are held. */
  split?: number;
}

export interface ItemCursorHost {
  readonly session: Pick<WorldSession, "send">;
  readonly inventory: Inventory;
  emit(event: string, ...args: (string | number | undefined)[]): void;
}

/** A location's server bag and slot. */
export function serverPosition(location: ItemLocation): [number, number] | undefined {
  if ("inventory" in location) return location.inventory >= 1 ? [INVENTORY_BAG, location.inventory - 1] : undefined;
  if (location.bag === BACKPACK) return [INVENTORY_BAG, INVENTORY.backpack + location.slot - 1];
  if (location.bag >= 1 && location.bag <= WORN_BAGS) return [INVENTORY.bags + location.bag - 1, location.slot - 1];
  return undefined;
}

const same = (a: ItemLocation, b: ItemLocation) =>
  "inventory" in a ? "inventory" in b && a.inventory === b.inventory : "bag" in b && a.bag === b.bag && a.slot === b.slot;

export class ItemCursor {
  readonly #host: ItemCursorHost;
  held: HeldItem | undefined;

  constructor(host: ItemCursorHost) {
    this.#host = host;
  }

  itemAt(location: ItemLocation): InventoryItem | undefined {
    return "inventory" in location ? this.#host.inventory.slot(location.inventory - 1) : this.#host.inventory.bagItem(location.bag, location.slot);
  }

  /** Whether a location is the held item's own (shown locked). */
  isLocked(location: ItemLocation): boolean {
    return this.held !== undefined && same(this.held.location, location);
  }

  /** PickupContainerItem / PickupInventoryItem: take the item, or put the held one down here. */
  pickup(location: ItemLocation): void {
    const held = this.held;
    if (!held) {
      const item = this.itemAt(location);
      if (!item) return;
      this.#hold({ location, item });
      return;
    }
    if (same(held.location, location)) return this.clear();
    const from = serverPosition(held.location);
    const to = serverPosition(location);
    if (!from || !to) return;
    if (held.split !== undefined) {
      // A split goes only onto an empty slot or onto a stack of the same item; otherwise it stays held.
      const there = this.itemAt(location);
      if (there && there.entry !== held.item.entry) return;
      this.#send(OPCODES.CMSG_SPLIT_ITEM, new PacketWriter().u8(from[0]).u8(from[1]).u8(to[0]).u8(to[1]).u32(held.split));
    } else if (from[0] === INVENTORY_BAG && to[0] === INVENTORY_BAG) {
      this.#send(OPCODES.CMSG_SWAP_INV_ITEM, new PacketWriter().u8(to[1]).u8(from[1]));
    } else {
      this.#send(OPCODES.CMSG_SWAP_ITEM, new PacketWriter().u8(to[0]).u8(to[1]).u8(from[0]).u8(from[1]));
    }
    this.clear();
  }

  /** SplitContainerItem: hold `count` of a stack. */
  split(location: ItemLocation, count: number): void {
    const item = this.itemAt(location);
    if (this.held || !item || count < 1 || count >= item.count) return;
    this.#hold({ location, item, split: count });
  }

  /** PutItemInBackpack / PutItemInBag: store the held item into a bag (the server picks the slot). */
  store(bag: number): boolean {
    const held = this.held;
    const from = held && serverPosition(held.location);
    if (!held || !from) return false;
    const target = bag === BACKPACK ? INVENTORY_BAG : INVENTORY.bags + bag - 1;
    if (held.split !== undefined) {
      this.#send(OPCODES.CMSG_SPLIT_ITEM, new PacketWriter().u8(from[0]).u8(from[1]).u8(target).u8(0xff).u32(held.split));
    } else {
      this.#send(OPCODES.CMSG_AUTOSTORE_BAG_ITEM, new PacketWriter().u8(from[0]).u8(from[1]).u8(target));
    }
    this.clear();
    return true;
  }

  /** ClearCursor: the item goes back where it was. */
  clear(): void {
    const held = this.held;
    if (!held) return;
    this.held = undefined;
    this.#locked(held.location);
    this.#host.emit("CURSOR_UPDATE");
  }

  #hold(held: HeldItem): void {
    this.held = held;
    this.#locked(held.location);
    this.#host.emit("CURSOR_UPDATE");
  }

  /** ITEM_LOCK_CHANGED: (bag, slot) for a bag slot, (inventory slot) for an equipment or bag slot. */
  #locked(location: ItemLocation): void {
    if ("inventory" in location) this.#host.emit("ITEM_LOCK_CHANGED", location.inventory);
    else this.#host.emit("ITEM_LOCK_CHANGED", location.bag, location.slot);
  }

  #send(opcode: number, writer: PacketWriter): void {
    this.#host.session.send(opcode, writer.toUint8Array());
  }
}
