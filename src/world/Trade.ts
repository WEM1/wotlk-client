// Trading between two players, as Wow.exe 12340 does it (Trade_C.cpp 0x703c10-0x704910, the UI side
// TradeFrame.cpp 0x586010-0x5880xx). Facts from the binary, addresses at each.
//
// Packets the client sends (each built at the address named):
//   CMSG_INITIATE_TRADE 0x116: u64 the other player (0x703cf0; one a second at most, 0xca0ff8).
//   CMSG_BEGIN_TRADE 0x117 (0x703e00), CMSG_BUSY_TRADE 0x118 (0x703e70), CMSG_IGNORE_TRADE 0x119
//     (0x703ee0), CMSG_UNACCEPT_TRADE 0x11b (0x703fd0), CMSG_CANCEL_TRADE 0x11c (0x704040): empty.
//   CMSG_ACCEPT_TRADE 0x11a: u32 the other side's revision from its last update (0x703f50, 0xca0b70).
//   CMSG_SET_TRADE_ITEM 0x11d: u8 trade slot (0-6), u8 bag, u8 bag slot (0x7040b0).
//   CMSG_CLEAR_TRADE_ITEM 0x11e: u8 trade slot (0x7041a0).
//   CMSG_SET_TRADE_GOLD 0x11f: u32 the whole amount offered, at most the player's coinage (0x7043c0).
//   Each of the last three counts the player's own changes (0xca0b7c, 1 when the window opens).
//
// SMSG_TRADE_STATUS 0x120 (0x7044a0, then the UI's 0x5873e0): u32 status, then
//   1: u64 who asks; 2: u32 the trade's id; 12: u32 inventory result, u8 about the other player,
//   u32 item limit category; 22, 23: u8 trade slot (0xff: the money).
// SMSG_TRADE_STATUS_EXTENDED 0x121 (0x704680): u8 side (0 the player's, 1 the other's), u32 trade id
//   (another id: CMSG_CANCEL_TRADE), u32 the player's change count it answers (an update of the
//   player's own side older than 0xca0b7c is dropped), u32 revision, u32 money, u32 enchanting spell,
//   then per filled slot u8 slot and 72 bytes, in the order 0x704680 reads them: u32 entry, display,
//   count, wrapped, u64 gift creator, u32 permanent enchantment, 3 × u32 gems, u64 creator, u32 charges,
//   suffix factor, random property, lock, max durability, durability (kept as a 0x50-byte record).
//
// Events (numbers of the table at 0xc24eb0): TRADE_SHOW 0x131, TRADE_CLOSED 0x132, TRADE_UPDATE 0x133
// (an item's description arrived, 0x586080), TRADE_ACCEPT_UPDATE 0x134 (player, other), TRADE_TARGET_ITEM_CHANGED
// 0x135 and TRADE_PLAYER_ITEM_CHANGED 0x136 (slot), TRADE_MONEY_CHANGED 0x137, PLAYER_TRADE_MONEY 0x138,
// TRADE_REQUEST_CANCEL 0x10d, TRADE_POTENTIAL_BIND_ENCHANT 0x18c. TRADE_REQUEST (0x10c) is registered
// but nothing in Wow.exe 12340 fires it: a request is answered at once (status 1 below).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import { equipErrorKey } from "./EquipErrors.ts";
import type { ItemLocation } from "./ItemCursor.ts";

export const TRADE_SLOTS = 7;
/** A slot's bytes in SMSG_TRADE_STATUS_EXTENDED after its slot number (kept as 0x50 bytes in memory). */
const SLOT_BYTES = 72;
/** The seventh slot: an item the other player may enchant, which is not traded (TRADE_ENCHANT_SLOT). */
export const ENCHANT_SLOT = 6;

/** One slot of a side as SMSG_TRADE_STATUS_EXTENDED describes it (the 0x50-byte record). */
export interface TradeSlotItem {
  entry: number;
  display: number;
  count: number;
  enchantment: number;
  gems: [number, number, number];
  creator: bigint;
  wrapped: number;
  giftCreator: bigint;
  charges: number;
  suffixFactor: number;
  randomProperty: number;
  lock: number;
  maxDurability: number;
  durability: number;
}

/** An item of the player's in a trade slot: the item and where it lies (0xbfa620, 0xbfa5e8, 0xbfa5dc). */
export interface PlayerTradeSlot {
  guid: bigint;
  location: ItemLocation;
}

/** The game message numbers trading shows (rows of the table at 0xac8af0, GameMessages.ts). */
export const TRADE_MESSAGE = {
  TRADE_EQUIPPED_BAG: 0x10, TRADE_BOUND_ITEM: 0x2b, TRADE_QUEST_ITEM: 0x2c, TRADE_BAG: 0x2f,
  PLAYER_BUSY_S: 0x44, PLAYER_DEAD: 0x87, GENERIC_NO_TARGET: 0xc7, INITIATE_TRADE_S: 0xc8, TRADE_BLOCKED_S: 0xca,
  TRADE_TARGET_DEAD: 0xcb, TRADE_TOO_FAR: 0xcc, TRADE_CANCELLED: 0xcd, TRADE_COMPLETE: 0xce,
  ALREADY_TRADING: 0xd3, PLAYER_WRONG_FACTION: 0x10d, IGNORING_YOU_S: 0x150, GENERIC_STUNNED: 0x1b2,
  TARGET_STUNNED: 0x1b3, LOGGING_OUT: 0x1be, TARGET_LOGGING_OUT: 0x1bf, RESTRICTED_ACCOUNT: 0x1e8,
  TRADE_WRONG_REALM: 0x1f8, TRADE_NOT_ON_TAPLIST: 0x1f9, TRADE_SELF: 0x270,
} as const;

export interface TradeHost {
  readonly session: Pick<SessionPort, "on" | "send">;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** A game message by number (GameMessages.ts). */
  message(index: number, ...args: (string | number)[]): void;
  /** A GlobalStrings text (an inventory result's red line for status 12). */
  text(name: string): string | undefined;
  /** The unit the interface calls "NPC" (TradeFrame's partner, 0x51fce0 / 0x518d50). */
  setNpc(guid: bigint | undefined): void;
  /** A player's name once it is known (0x67d770). */
  whenNamed(guid: bigint, then: (name: string) => void): void;
  /** Whether the player object of this GUID is in sight (0x4d4db0 with type 0x10). */
  playerInSight(guid: bigint): boolean;
  /** Whether the player is dead (the player object's vtable 0x128). */
  dead(): boolean;
  /** The player's coinage (PLAYER_FIELD_COINAGE, +0xff8 of the player's fields). */
  money(): number;
  /** A client CVar's value ("BlockTrades"). */
  cvar(name: string): string | undefined;
  /** An item lock changed: ITEM_LOCK_CHANGED for its bag slot (0x513770 unlocks an item leaving a slot). */
  lockChanged(location: ItemLocation): void;
  /** Milliseconds, the client's clock (0xcd76ac). */
  now(): number;
}

const emptySlots = (): (TradeSlotItem | undefined)[] => Array.from({ length: TRADE_SLOTS }, () => undefined);

const sameItem = (a: TradeSlotItem | undefined, b: TradeSlotItem | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.entry === b.entry && a.count === b.count && a.enchantment === b.enchantment
    && a.gems.every((gem, i) => gem === b.gems[i]) && a.creator === b.creator && a.wrapped === b.wrapped
    && a.giftCreator === b.giftCreator && a.charges === b.charges && a.suffixFactor === b.suffixFactor
    && a.randomProperty === b.randomProperty && a.lock === b.lock && a.maxDurability === b.maxDurability && a.durability === b.durability);

export class Trade {
  readonly #host: TradeHost;

  // ---- the session side (Trade_C.cpp)
  /** The player asked for this trade (0xca0fe0); with an item from the cursor (0xca0fe4). */
  #requested = false;
  /** Who the trade is with, from the request either way (0xca0fe8). */
  partner = 0n;
  /** The trade's id from status 2 (0xca0b68). */
  #id = 0;
  /** The player's own changes sent (0xca0b7c). */
  #changes = 1;
  /** Each side's revision from its last update (0xca0b6c, 0xca0b70). */
  #revision: [number, number] = [1, 1];
  /** Each side's money (0xca0b74 the player's, 0xca0b78 the other's). */
  money: [number, number] = [0, 0];
  /** Each side's enchanting spell (0xca0ff0, 0xca0ff4). */
  spell: [number, number] = [0, 0];
  /** Each side's slots as the server described them (0xca0b80, 0xca0db0). */
  readonly sides: [(TradeSlotItem | undefined)[], (TradeSlotItem | undefined)[]] = [emptySlots(), emptySlots()];
  #lastRequest = 0;

  // ---- the window (TradeFrame.cpp)
  /** The open window's partner (0xbfa658), undefined while it is closed. */
  window: bigint | undefined;
  /** Whether the player (0xbfa660) and the other player (0xbfa664) accepted. */
  accepted = false;
  targetAccepted = false;
  /** The player's items in the slots (0xbfa620 on). */
  readonly playerSlots: (PlayerTradeSlot | undefined)[] = Array.from({ length: TRADE_SLOTS }, () => undefined);
  /** What the window last showed of the other side, to fire the change events (0xbfa400-0xbfa5c0, 0xbfa668-0xbfa674). */
  #shown = emptySlots();
  #shownSpell: [number, number] = [0, 0];
  #shownMoney: [number, number] = [0, 0];
  /** The trade closed complete (0xbfa678): CloseTrade then leaves PLAYER_TRADE_MONEY out. */
  #completed = false;

  constructor(host: TradeHost) {
    this.#host = host;
    host.session.on(OPCODES.SMSG_TRADE_STATUS, (packet) => this.#status(new PacketReader(packet.payload)));
    host.session.on(OPCODES.SMSG_TRADE_STATUS_EXTENDED, (packet) => this.#extended(new PacketReader(packet.payload)));
  }

  /** A game message by number (GameMessages.ts). */
  message(index: number, ...args: (string | number)[]): void {
    this.#host.message(index, ...args);
  }

  get open(): boolean {
    return this.window !== undefined;
  }

  /** Whether an item of the player's lies in a trade slot (it shows locked, as its lock bit stays set). */
  holds(location: ItemLocation): boolean {
    return this.playerSlots.some((slot) => slot !== undefined && sameLocation(slot.location, location));
  }

  // ------------------------------------------------------------------ requests

  /**
   * InitiateTrade's request (0x703cf0): refused while a trade is asked or open (ERR_ALREADY_TRADING);
   * at most one a second; ERR_INITIATE_TRADE_S with the name.
   */
  initiate(guid: bigint): void {
    if (this.partner !== 0n) { this.#host.message(TRADE_MESSAGE.ALREADY_TRADING); return; }
    const now = this.#host.now();
    if (this.#lastRequest !== 0 && now < this.#lastRequest) return;
    this.#lastRequest = now + 1000;
    this.#send(OPCODES.CMSG_INITIATE_TRADE, new PacketWriter().u64(guid));
    this.#requested = true;
    this.partner = guid;
    this.#host.whenNamed(guid, (name) => this.#host.message(TRADE_MESSAGE.INITIATE_TRADE_S, name));
  }

  /** BeginTrade (0x5109d0 -> 0x703e00). */
  begin(): void { this.#send(OPCODES.CMSG_BEGIN_TRADE); }

  /** CancelTrade (0x5109e0 -> 0x704040). */
  cancel(): void { this.#send(OPCODES.CMSG_CANCEL_TRADE); }

  // ------------------------------------------------------------------ the window

  /**
   * CloseTrade (0x587940): PLAYER_TRADE_MONEY unless the trade completed; an open window closes
   * (TRADE_CLOSED); CMSG_CANCEL_TRADE goes either way.
   */
  close(): void {
    if (!this.#completed) this.#host.emit("PLAYER_TRADE_MONEY");
    if (this.window !== undefined) {
      this.#completed = false;
      this.#host.setNpc(undefined);
      this.window = undefined;
      this.#host.emit("TRADE_CLOSED");
    }
    this.cancel();
  }

  /** AcceptTrade (0x5866e0, after CanPerformAction 7): TRADE_ACCEPT_UPDATE(1, other), CMSG_ACCEPT_TRADE. */
  accept(): void {
    if (this.accepted) return;
    this.accepted = true;
    this.#host.emit("TRADE_ACCEPT_UPDATE", 1, this.targetAccepted ? 1 : 0);
    this.#send(OPCODES.CMSG_ACCEPT_TRADE, new PacketWriter().u32(this.#revision[1]));
  }

  /** CancelTradeAccept (0x586730, after CanPerformAction 7). */
  unaccept(): void {
    if (!this.accepted) return;
    this.accepted = false;
    this.#host.emit("TRADE_ACCEPT_UPDATE", 0, this.targetAccepted ? 1 : 0);
    this.#send(OPCODES.CMSG_UNACCEPT_TRADE);
  }

  /**
   * An item into a slot (0x5869a0 -> 0x7040b0): CMSG_SET_TRADE_ITEM, kept as the slot's, and
   * TRADE_PLAYER_ITEM_CHANGED(slot). `position` is its server bag and slot. Into the enchant slot,
   * TRADE_POTENTIAL_BIND_ENCHANT tells whether the item is soulbound (0x708520; the second test,
   * 0x709550, is not built and taken as false).
   */
  setItem(slot: number, item: PlayerTradeSlot, position: [number, number], soulbound = false): void {
    if (slot < 0 || slot >= TRADE_SLOTS) return;
    this.#changes++;
    this.#send(OPCODES.CMSG_SET_TRADE_ITEM, new PacketWriter().u8(slot).u8(position[0]).u8(position[1]));
    if (slot === ENCHANT_SLOT) this.#host.emit("TRADE_POTENTIAL_BIND_ENCHANT", soulbound ? 1 : undefined);
    this.playerSlots[slot] = item;
    this.#host.emit("TRADE_PLAYER_ITEM_CHANGED", slot + 1);
  }

  /** A slot emptied by the player (0x5869a0 with no item -> 0x7041a0): CMSG_CLEAR_TRADE_ITEM. Answers what it held. */
  clearItem(slot: number): PlayerTradeSlot | undefined {
    if (slot < 0 || slot >= TRADE_SLOTS) return undefined;
    const held = this.playerSlots[slot];
    this.#changes++;
    this.#send(OPCODES.CMSG_CLEAR_TRADE_ITEM, new PacketWriter().u8(slot));
    if (slot === ENCHANT_SLOT) this.#host.emit("TRADE_POTENTIAL_BIND_ENCHANT", undefined);
    this.playerSlots[slot] = undefined;
    this.#host.emit("TRADE_PLAYER_ITEM_CHANGED", slot + 1);
    return held;
  }

  /** A right click on a slot (0x5879d0's second branch): emptied, and its item unlocks (0x513770). */
  release(slot: number): void {
    const held = this.playerSlots[slot];
    if (!held) return;
    this.clearItem(slot);
    this.#host.lockChanged(held.location);
  }

  /** SetTradeMoney (0x586870 -> 0x7043c0): the whole amount, at most the player's money. */
  setMoney(amount: number): boolean {
    if (amount < 0 || amount > this.#host.money()) return false;
    this.#changes++;
    this.money[0] = amount;
    this.#send(OPCODES.CMSG_SET_TRADE_GOLD, new PacketWriter().u32(amount));
    return true;
  }

  // ------------------------------------------------------------------ the server

  #status(r: PacketReader): void {
    const status = r.u32();
    let ends = false;
    let result = 0, aboutTarget = false, slot = 0;
    // The session side (0x7044a0).
    switch (status) {
      case 0: case 5: case 6: case 10: case 11: case 14: case 15: case 16: case 17: case 18: case 19: case 20: case 21:
        ends = true;
        break;
      case 1: {
        const asker = r.u64();
        if (!this.#requested) this.partner = asker;
        else this.#send(OPCODES.CMSG_BUSY_TRADE);
        break;
      }
      case 2:
        this.#changes = 1;
        this.#revision = [1, 1];
        this.#clearSides();
        this.spell = [0, 0];
        this.#id = r.u32();
        break;
      case 3: case 13:
        ends = true;
        this.#clearSides();
        this.#host.emit("PLAYER_MONEY");
        break;
      case 12:
        result = r.u32();
        aboutTarget = r.u8() !== 0;
        r.u32();
        ends = true;
        this.#clearSides();
        break;
      case 8:
        ends = true;
        this.#clearSides();
        break;
      case 22: case 23:
        slot = r.u8();
        if (slot === 0xff) this.money[0] = 0;
        break;
    }
    // The window (0x5873e0).
    const partner = this.partner;
    const named = (index: number) => {
      if (this.#requested && this.#host.playerInSight(partner)) this.#host.whenNamed(partner, (name) => this.#host.message(index, name));
    };
    switch (status) {
      case 0: case 5: named(TRADE_MESSAGE.PLAYER_BUSY_S); break;
      case 1: if (!this.#requested) this.#asked(partner); break;
      case 2: this.#openWindow(partner); break;
      case 3:
        this.#host.emit("TRADE_REQUEST_CANCEL");
        this.#unlockAll();
        this.#closeWindow(false);
        this.#host.message(TRADE_MESSAGE.TRADE_CANCELLED);
        break;
      case 4: this.#setTargetAccepted(true); break;
      case 6: this.#host.message(TRADE_MESSAGE.GENERIC_NO_TARGET); break;
      case 7: this.#backToTrade(); break;
      case 8:
        this.#unlockAll();
        this.#closeWindow(true);
        this.#host.message(TRADE_MESSAGE.TRADE_COMPLETE);
        break;
      case 9: this.#setTargetAccepted(false); break;
      case 10: this.#host.message(TRADE_MESSAGE.TRADE_TOO_FAR); break;
      case 11: this.#host.message(TRADE_MESSAGE.PLAYER_WRONG_FACTION); break;
      case 12: {
        this.#unlockAll();
        const text = tradeErrorText(result, aboutTarget, (name) => this.#host.text(name));
        if (text) this.#host.emit("UI_ERROR_MESSAGE", text);
        this.#closeWindow(false);
        break;
      }
      case 14: named(TRADE_MESSAGE.IGNORING_YOU_S); break;
      case 15: this.#host.message(TRADE_MESSAGE.GENERIC_STUNNED); break;
      case 16: this.#host.message(TRADE_MESSAGE.TARGET_STUNNED); break;
      case 17: this.#host.message(TRADE_MESSAGE.PLAYER_DEAD); break;
      case 18: this.#host.message(TRADE_MESSAGE.TRADE_TARGET_DEAD); break;
      case 19: this.#host.message(TRADE_MESSAGE.LOGGING_OUT); break;
      case 20: this.#host.message(TRADE_MESSAGE.TARGET_LOGGING_OUT); break;
      case 21: this.#host.message(TRADE_MESSAGE.RESTRICTED_ACCOUNT); break;
      case 22: this.#host.message(TRADE_MESSAGE.TRADE_WRONG_REALM); this.#clearPlayerSlot(slot); break;
      case 23: this.#host.message(TRADE_MESSAGE.TRADE_NOT_ON_TAPLIST); this.#clearPlayerSlot(slot); break;
    }
    if (ends) {
      this.#requested = false;
      this.partner = 0n;
    }
  }

  /**
   * Another player asks (0x5873e0 case 1): with the asker in sight, a dead player answers busy, a
   * player with BlockTrades set answers busy and sees ERR_TRADE_BLOCKED_S; otherwise the trade begins
   * at once. Not built: the ignore list (0x6b52e0, CMSG_IGNORE_TRADE) and the other busy states the
   * client tests (0xbd07fc, 0xbcfb8c, 0xc0f3e8).
   */
  #asked(asker: bigint): void {
    if (!this.#host.playerInSight(asker)) return;
    if (this.#host.dead()) { this.#send(OPCODES.CMSG_BUSY_TRADE); return; }
    if ((Number.parseInt(this.#host.cvar("BlockTrades") ?? "0", 10) || 0) === 0) { this.begin(); return; }
    this.#send(OPCODES.CMSG_BUSY_TRADE);
    this.#host.whenNamed(asker, (name) => this.#host.message(TRADE_MESSAGE.TRADE_BLOCKED_S, name));
  }

  /**
   * The window opens (0x5870a0 with a GUID): "NPC" is the other player, both accept states and every
   * slot start empty, TRADE_SHOW. Not built: a trade asked by dropping an item or money on a player,
   * which puts it into the first slot here.
   */
  #openWindow(partner: bigint): void {
    this.#host.setNpc(partner);
    this.window = partner;
    this.accepted = false;
    this.targetAccepted = false;
    this.#completed = false;
    this.#shown = emptySlots();
    this.#shownSpell = [0, 0];
    this.#shownMoney = [0, 0];
    this.playerSlots.fill(undefined);
    this.#host.emit("TRADE_SHOW");
  }

  /** The window closes (0x5870a0 without a GUID): TRADE_CLOSED, then CMSG_CANCEL_TRADE either way. */
  #closeWindow(completed: boolean): void {
    if (this.window !== undefined) {
      this.#completed = completed;
      this.#host.setNpc(undefined);
      this.window = undefined;
      this.#host.emit("TRADE_CLOSED");
    }
    this.cancel();
  }

  /** The player's items leave the slots unlocked (0x5864a0). */
  #unlockAll(): void {
    for (const slot of this.playerSlots) if (slot) this.#host.lockChanged(slot.location);
    this.playerSlots.fill(undefined);
  }

  /** A slot the server emptied (0x586410): unlocked, TRADE_PLAYER_ITEM_CHANGED; 0xff is the money. */
  #clearPlayerSlot(slot: number): void {
    if (slot === 0xff) {
      this.#shownMoney[0] = 0;
      this.#host.emit("PLAYER_TRADE_MONEY");
      this.#host.emit("PLAYER_MONEY");
      return;
    }
    if (slot >= TRADE_SLOTS) return;
    const held = this.playerSlots[slot];
    this.playerSlots[slot] = undefined;
    if (held) this.#host.lockChanged(held.location);
    this.#host.emit("TRADE_PLAYER_ITEM_CHANGED", slot + 1);
  }

  #setTargetAccepted(accepted: boolean): void {
    if (this.targetAccepted === accepted) return;
    this.targetAccepted = accepted;
    this.#host.emit("TRADE_ACCEPT_UPDATE", this.accepted ? 1 : 0, accepted ? 1 : 0);
  }

  /**
   * Back to trading (0x586930, also before each update): the player's accept is taken back
   * (CMSG_UNACCEPT_TRADE), then the other's; TRADE_ACCEPT_UPDATE for each.
   */
  #backToTrade(): void {
    if (this.accepted) {
      this.accepted = false;
      this.#host.emit("TRADE_ACCEPT_UPDATE", 0, this.targetAccepted ? 1 : 0);
      this.#send(OPCODES.CMSG_UNACCEPT_TRADE);
    }
    if (this.targetAccepted) {
      this.targetAccepted = false;
      this.#host.emit("TRADE_ACCEPT_UPDATE", 0, 0);
    }
  }

  #clearSides(): void {
    this.sides[0] = emptySlots();
    this.sides[1] = emptySlots();
    this.money = [0, 0];
  }

  #extended(r: PacketReader): void {
    const side = r.u8() === 0 ? 0 : 1;
    const id = r.u32();
    const answers = r.u32();
    if (id !== this.#id) { this.cancel(); return; }
    if (side === 0 && answers < this.#changes) return;
    this.#revision[side] = r.u32();
    this.money[side] = r.u32();
    this.spell[side] = r.u32();
    const seen = new Set<number>();
    const slots = this.sides[side];
    while (r.remaining >= 1 + SLOT_BYTES) {
      const slot = r.u8();
      const entry = r.u32(), display = r.u32(), count = r.u32(), wrapped = r.u32(), giftCreator = r.u64(), enchantment = r.u32();
      const gems: [number, number, number] = [r.u32(), r.u32(), r.u32()];
      const creator = r.u64();
      const item: TradeSlotItem = {
        entry, display, count, enchantment, gems, creator, wrapped, giftCreator,
        charges: r.u32(), suffixFactor: r.u32(), randomProperty: r.u32(), lock: r.u32(), maxDurability: r.u32(), durability: r.u32(),
      };
      if (slot >= TRADE_SLOTS) continue;
      if (side === 0 && slots[slot] && entry === 0) this.#clearPlayerSlot(slot);
      slots[slot] = entry === 0 ? undefined : item;
      seen.add(slot);
    }
    for (let slot = 0; slot < TRADE_SLOTS; slot++) {
      if (seen.has(slot)) continue;
      if (side === 0 && slots[slot]) this.#clearPlayerSlot(slot);
      slots[slot] = undefined;
    }
    this.#refresh();
  }

  /** What changed for the window (0x586dc0): accepts taken back, then the other side's slots, the spells, the money. */
  #refresh(): void {
    this.#backToTrade();
    const target = this.sides[1];
    for (let slot = 0; slot < TRADE_SLOTS; slot++) {
      if (sameItem(this.#shown[slot], target[slot])) continue;
      this.#shown[slot] = target[slot];
      this.#host.emit("TRADE_TARGET_ITEM_CHANGED", slot + 1);
    }
    if (this.#shownSpell[0] !== this.spell[0]) { this.#shownSpell[0] = this.spell[0]; this.#host.emit("TRADE_TARGET_ITEM_CHANGED", 7); }
    if (this.#shownSpell[1] !== this.spell[1]) { this.#shownSpell[1] = this.spell[1]; this.#host.emit("TRADE_PLAYER_ITEM_CHANGED", 7); }
    if (this.#shownMoney[0] !== this.money[0]) {
      this.#shownMoney[0] = this.money[0];
      this.#host.emit("PLAYER_TRADE_MONEY");
      this.#host.emit("PLAYER_MONEY");
    }
    if (this.#shownMoney[1] !== this.money[1]) { this.#shownMoney[1] = this.money[1]; this.#host.emit("TRADE_MONEY_CHANGED"); }
  }

  #send(opcode: number, writer = new PacketWriter()): void {
    this.#host.session.send(opcode, writer.toUint8Array());
  }
}

const sameLocation = (a: ItemLocation, b: ItemLocation) =>
  "inventory" in a ? "inventory" in b && a.inventory === b.inventory : "bag" in b && a.bag === b.bag && a.slot === b.slot;

/**
 * Status 12's red line (0x586520): an inventory result about either player. A full bag and too many
 * of an item have their own lines for each side; the rest is the inventory result's own line (0x753bb0,
 * EquipErrors.ts). Not built: result 84 with the item limit category's name (ItemLimitCategory.dbc).
 */
export function tradeErrorText(result: number, aboutTarget: boolean, text: (name: string) => string | undefined): string | undefined {
  switch (result) {
    case 4: return text(aboutTarget ? "ERR_TRADE_BAG_FULL" : "ERR_TRADE_TARGET_BAG_FULL");
    case 17: return text(aboutTarget ? "ERR_TRADE_TARGET_MAX_COUNT_EXCEEDED" : "ERR_TRADE_MAX_COUNT_EXCEEDED");
    case 28: return aboutTarget ? undefined : text("ERR_SPELL_FAILED_REAGENTS_GENERIC");
    default: {
      const key = equipErrorKey(result);
      return key ? text(key) : undefined;
    }
  }
}
