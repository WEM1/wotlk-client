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
  /** An item's template bonding (2: bind on equip), when its template is known. */
  bonding?(entry: number): number | undefined;
  /** Whether an item is locked elsewhere: in a trade slot (Trade.ts; its lock bit stays set, 0x513770 clears it). */
  lockedElsewhere?(location: ItemLocation): boolean;
}

/**
 * Equipping an item that binds when worn and is not bound yet waits for the player's yes (Wow.exe
 * 0x6df890, the soulbound test 0x708520, the template's Bonding 2 at +0x178): the move is kept as a
 * pending equip (0x6df850, the list at 0xc9eb6c) and EQUIP_BIND_CONFIRM(index) fires (an auto-equip's
 * AUTOEQUIP_BIND_CONFIRM, 0x6dfd00's branch at 0x6dfdc8). EquipPendingItem(index) sends it, CancelPendingEquip(index) drops it
 * (0x6e01a0). Not built: the can-equip test before it (0x6dc3f0: level, class, race, skill, …), so an
 * item the player cannot wear asks too and the server refuses it.
 */
export function needsBindConfirm(item: InventoryItem, bonding: number | undefined): boolean {
  return bonding === 2 && (item.flags & 0x1) === 0;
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
  /** Equips waiting for EquipPendingItem / CancelPendingEquip: the packet each would send. */
  readonly pending: ({ opcode: number; payload: Uint8Array; held: boolean } | undefined)[] = [];
  /**
   * A spell (cursor kind 3, 0xbd07e0, Wow.exe 0x520960) or an action bar's item (kind 7, 0xbd0758,
   * 0x520d30) on the cursor: picking one up shows the bars' empty slots (ACTIONBAR_SHOWGRID, 0x5a7a70);
   * clearing it hides them again.
   */
  action: { type: number; id: number } | undefined;

  constructor(host: ItemCursorHost) {
    this.#host = host;
  }

  itemAt(location: ItemLocation): InventoryItem | undefined {
    return "inventory" in location ? this.#host.inventory.slot(location.inventory - 1) : this.#host.inventory.bagItem(location.bag, location.slot);
  }

  /** Whether a location is the held item's own or lies in a trade slot (shown locked). */
  isLocked(location: ItemLocation): boolean {
    return (this.held !== undefined && same(this.held.location, location)) || this.#host.lockedElsewhere?.(location) === true;
  }

  /** A spell (type 0) or an item (0x80) onto the cursor; whatever it held goes back first (0x519280). */
  holdAction(type: number, id: number): void {
    this.clear();
    this.action = { type, id };
    this.#host.emit("ACTIONBAR_SHOWGRID");
    this.#host.emit("CURSOR_UPDATE");
  }

  /** PickupContainerItem / PickupInventoryItem: take the item, or put the held one down here. */
  pickup(location: ItemLocation): void {
    if (this.action) this.clear();
    const held = this.held;
    if (!held) {
      const item = this.itemAt(location);
      if (!item || this.#host.lockedElsewhere?.(location)) return;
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
    } else {
      const swap = from[0] === INVENTORY_BAG && to[0] === INVENTORY_BAG
        ? { opcode: OPCODES.CMSG_SWAP_INV_ITEM, payload: new PacketWriter().u8(to[1]).u8(from[1]).toUint8Array() }
        : { opcode: OPCODES.CMSG_SWAP_ITEM, payload: new PacketWriter().u8(to[0]).u8(to[1]).u8(from[0]).u8(from[1]).toUint8Array() };
      // Onto an equipment slot (inventory 0-18) an unbound bind-on-equip item asks first; it stays held.
      const toEquipment = to[0] === INVENTORY_BAG && to[1] < INVENTORY.bags;
      if (toEquipment && needsBindConfirm(held.item, this.#host.bonding?.(held.item.entry))) {
        this.#host.emit("EQUIP_BIND_CONFIRM", this.queue(swap, true));
        return;
      }
      this.#host.session.send(swap.opcode, swap.payload);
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

  /**
   * A pending equip's index (0x6df850: the first free place). `held`: a swap of the held item, which stays
   * on the cursor until it is resolved; an auto-equip (0x6dfd00's branch at 0x6dfdc8) holds nothing.
   */
  queue(packet: { opcode: number; payload: Uint8Array }, held = false): number {
    let index = this.pending.findIndex((p) => p === undefined);
    if (index < 0) index = this.pending.length;
    this.pending[index] = { ...packet, held };
    return index;
  }

  /** EquipPendingItem (send) and CancelPendingEquip (drop) (0x6e01a0); a held item is let go either way. */
  resolve(index: number, equip: boolean): void {
    const packet = this.pending[index];
    if (!packet) return;
    this.pending[index] = undefined;
    if (equip) this.#host.session.send(packet.opcode, packet.payload);
    if (packet.held) this.clear();
  }

  /** ClearCursor: the item goes back where it was; a spell or action item is let go. */
  clear(): void {
    if (this.action) {
      this.action = undefined;
      this.#host.emit("ACTIONBAR_HIDEGRID");
      if (!this.held) { this.#host.emit("CURSOR_UPDATE"); return; }
    }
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

/** The action bar side of the cursor (Spells.action / setAction). */
export interface ActionSlots {
  action(slot: number): { type: number; id: number } | undefined;
  setAction(slot: number, type: number, id: number): void;
}

/** Whether the cursor holds something PlaceAction would put down (0x5abbc0's test: a spell, an item). */
export function cursorHoldsAction(cursor: ItemCursor): boolean {
  return cursor.action !== undefined || cursor.held !== undefined;
}

/**
 * PlaceAction's swap (Wow.exe 0x5ab120): what the cursor holds (a spell, an action bar item, or a bag
 * item as its item action) goes into the slot, the slot's old spell or item onto the cursor (0x520960 /
 * 0x520d30), else the cursor empties. Slots 121-132 are left alone.
 */
export function placeAction(cursor: ItemCursor, slots: ActionSlots, slot: number): void {
  if (slot - 1 >= 0x78 && slot - 1 <= 0x83) return;
  const placed = cursor.action ?? (cursor.held ? { type: 0x80, id: cursor.held.item.entry } : undefined);
  if (!placed) return;
  const old = slots.action(slot);
  cursor.clear();
  slots.setAction(slot, placed.type, placed.id);
  // A macro (type 0x40, with a character macro's id bit 0x41) comes up too.
  if (old && (old.type === 0 || old.type === 0x80 || (old.type & 0xf0) === 0x40)) cursor.holdAction(old.type, old.id);
}
