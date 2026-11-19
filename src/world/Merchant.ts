// Vendors: what they sell, buying, selling, buying back and repairing.
//
// Packets as AzerothCore 3.3.5 writes and reads them (ItemHandler.cpp):
//   CMSG_LIST_INVENTORY (vendor u64) → SMSG_LIST_INVENTORY: vendor u64, count u8, per item 32 bytes:
//     slot u32 (1-based), item u32, display u32, left in stock i32 (−1 unlimited), price u32, max
//     durability u32, stack count u32, extended cost u32; with no items an error byte follows.
//   CMSG_BUY_ITEM: vendor u64, item u32, vendor slot u32, purchases u32 (each one the vendor's stack),
//     bag slot u8 (0: anywhere).
//     → SMSG_BUY_ITEM: vendor u64, vendor slot u32, left in stock i32, count u32; or SMSG_BUY_FAILED:
//     vendor u64, item u32, reason u8 (0 not found, 1 or 7 sold out, 2 no money, 4 hates you,
//     5 too far, 8 can't carry more).
//   CMSG_SELL_ITEM: vendor u64, item u64, count u32 (0: the whole stack) → SMSG_SELL_ITEM on failure:
//     vendor u64, item u64, reason u8 (1 not found, 2 the vendor doesn't buy, 3 hates you, 4 not yours).
//   CMSG_BUYBACK_ITEM: vendor u64, slot u32 (74 + index, the buyback slots after the bank's).
//   CMSG_REPAIR_ITEM: vendor u64, item u64 (0: everything), guild bank u8.
// The buyback list is the player's PLAYER_FIELD_VENDORBUYBACK_SLOT_1 (12 item GUIDs) with prices
// (PLAYER_FIELD_BUYBACK_PRICE_1). The interface hears MERCHANT_SHOW, MERCHANT_UPDATE, MERCHANT_CLOSED.

import { OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";

export const BUYBACK_SLOTS = 12;
const BUYBACK_SLOT_START = 74;

export interface MerchantItem {
  slot: number;
  item: number;
  display: number;
  /** −1 for unlimited. */
  stock: number;
  price: number;
  maxDurability: number;
  /** How many come with one purchase. */
  stack: number;
  extendedCost: number;
}

const BUY_ERRORS = new Map([[0, "ERR_ITEM_NOT_FOUND"], [1, "ERR_VENDOR_SOLD_OUT"], [2, "ERR_NOT_ENOUGH_MONEY"], [4, "ERR_VENDOR_HATES_YOU"], [5, "ERR_VENDOR_TOO_FAR"], [7, "ERR_VENDOR_SOLD_OUT"]]);
const SELL_ERRORS = new Map([[1, "ERR_ITEM_NOT_FOUND"], [2, "ERR_VENDOR_DOESNT_BUY"], [3, "ERR_VENDOR_HATES_YOU"], [4, "ERR_VENDOR_NOT_INTERESTED"]]);

export interface MerchantHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  text(name: string): string | undefined;
  playerFields(): ReadonlyMap<number, number>;
  /** The vendor's NPC flags (UNIT_NPC_FLAG_REPAIR 0x1000). */
  npcFlags(guid: bigint): number;
  setNpc(guid: bigint | undefined): void;
  /** The names and icons of the items the list shows: the window opens once they are there. */
  load(items: number[]): Promise<void>;
  log(message: string, error: unknown): void;
}

export class Merchant {
  readonly #host: MerchantHost;
  vendor: bigint | undefined;
  items: MerchantItem[] = [];

  constructor(host: MerchantHost) {
    this.#host = host;
    const { session } = host;
    session.on(OPCODES.SMSG_LIST_INVENTORY, (packet) => {
      const r = new PacketReader(packet.payload);
      const vendor = r.u64();
      const count = r.u8();
      const items: MerchantItem[] = [];
      for (let i = 0; i < count && r.remaining >= 32; i++) {
        items.push({ slot: r.u32(), item: r.u32(), display: r.u32(), stock: r.i32(), price: r.u32(), maxDurability: r.u32(), stack: r.u32(), extendedCost: r.u32() });
      }
      const opening = this.vendor !== vendor;
      this.vendor = vendor;
      this.items = items;
      host.setNpc(vendor);
      // As the native client has them from its cache: the window opens with names and icons.
      void host.load(items.map((item) => item.item))
        .catch((error: unknown) => host.log("merchant items", error))
        .then(() => { if (this.vendor === vendor) host.emit(opening ? "MERCHANT_SHOW" : "MERCHANT_UPDATE"); });
    });
    session.on(OPCODES.SMSG_BUY_ITEM, (packet) => {
      const r = new PacketReader(packet.payload);
      r.u64();
      const slot = r.u32();
      const left = r.i32();
      const item = this.items.find((each) => each.slot === slot);
      if (item && item.stock >= 0) item.stock = left;
      host.emit("MERCHANT_UPDATE");
    });
    session.on(OPCODES.SMSG_BUY_FAILED, (packet) => {
      const r = new PacketReader(packet.payload);
      r.u64(); r.u32();
      const message = host.text(BUY_ERRORS.get(r.u8()) ?? "ERR_ITEM_NOT_FOUND");
      if (message) host.emit("UI_ERROR_MESSAGE", message);
    });
    session.on(OPCODES.SMSG_SELL_ITEM, (packet) => {
      const r = new PacketReader(packet.payload);
      r.u64(); r.u64();
      const reason = r.remaining >= 1 ? r.u8() : 0;
      const message = reason ? host.text(SELL_ERRORS.get(reason) ?? "ERR_VENDOR_NOT_INTERESTED") : undefined;
      if (message) host.emit("UI_ERROR_MESSAGE", message);
    });
  }

  get open(): boolean {
    return this.vendor !== undefined;
  }

  /** A vendor's list (a right click on a vendor without gossip). */
  list(guid: bigint): void {
    this.#host.session.send(OPCODES.CMSG_LIST_INVENTORY, new PacketWriter().u64(guid).toUint8Array());
  }

  /**
   * BuyMerchantItem(index, quantity): `quantity` items, rounded up to whole purchases of the vendor's
   * stack (one without a quantity). The packet counts purchases; the server multiplies by the stack.
   */
  buy(index: number, quantity?: number): void {
    const item = this.items[index - 1];
    if (this.vendor === undefined || !item) return;
    const count = Math.max(1, quantity === undefined ? 1 : Math.ceil(quantity / Math.max(1, item.stack)));
    this.#host.session.send(OPCODES.CMSG_BUY_ITEM, new PacketWriter().u64(this.vendor).u32(item.item).u32(item.slot).u32(count).u8(0).toUint8Array());
  }

  /** Sells an item of the player's (its whole stack). */
  sell(itemGuid: bigint): void {
    if (this.vendor === undefined) return;
    this.#host.session.send(OPCODES.CMSG_SELL_ITEM, new PacketWriter().u64(this.vendor).u64(itemGuid).u32(0).toUint8Array());
  }

  /** The buyback list, oldest first: item GUID and price, by 1-based index. */
  buybackItems(): { guid: bigint; price: number }[] {
    const fields = this.#host.playerFields();
    const list: { guid: bigint; price: number }[] = [];
    for (let i = 0; i < BUYBACK_SLOTS; i++) {
      const low = fields.get(F.PLAYER_FIELD_VENDORBUYBACK_SLOT_1 + i * 2) ?? 0;
      const high = fields.get(F.PLAYER_FIELD_VENDORBUYBACK_SLOT_1 + i * 2 + 1) ?? 0;
      const guid = (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0);
      if (guid !== 0n) list.push({ guid, price: fields.get(F.PLAYER_FIELD_BUYBACK_PRICE_1 + i) ?? 0 });
    }
    return list;
  }

  buyback(index: number): void {
    if (this.vendor === undefined || index < 1 || index > BUYBACK_SLOTS) return;
    this.#host.session.send(OPCODES.CMSG_BUYBACK_ITEM, new PacketWriter().u64(this.vendor).u32(BUYBACK_SLOT_START + index - 1).toUint8Array());
  }

  canRepair(): boolean {
    return this.vendor !== undefined && (this.#host.npcFlags(this.vendor) & 0x1000) !== 0;
  }

  /** RepairAllItems (item 0) or one item. */
  repair(itemGuid = 0n, guildBank = false): void {
    if (this.vendor === undefined) return;
    this.#host.session.send(OPCODES.CMSG_REPAIR_ITEM, new PacketWriter().u64(this.vendor).u64(itemGuid).u8(guildBank ? 1 : 0).toUint8Array());
  }

  /** CloseMerchant: the window closes (MERCHANT_CLOSED); the server needs no word of it. */
  close(): void {
    if (this.vendor === undefined) return;
    this.vendor = undefined;
    this.items = [];
    this.#host.emit("MERCHANT_CLOSED");
    this.#host.setNpc(undefined);
  }
}
