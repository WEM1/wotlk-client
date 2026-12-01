// Looting: the loot window's contents, taking from it, and the chat lines that report what came.
//
// Packets as AzerothCore builds them (LootMgr.cpp, LootHandler.cpp, Player::SendNewItem):
//   CMSG_LOOT (GUID u64): open a corpse's loot (a right click on a lootable dead unit).
//   SMSG_LOOT_RESPONSE: GUID u64, loot type u8, then coin u32, item count u8 and per item: wire slot
//     u8, item u32, count u32, display u32, random suffix u32, random property u32, slot type u8. The
//     error shape is loot type 0 and an error u8 (LootError: 0 didn't kill, 4 too far, 5 bad facing,
//     6 locked, 8 not standing, 9 stunned, 10 player not found, …).
//   CMSG_AUTOSTORE_LOOT_ITEM (wire slot u8), CMSG_LOOT_MONEY (empty), CMSG_LOOT_RELEASE (GUID).
//   SMSG_LOOT_REMOVED (wire slot u8), SMSG_LOOT_CLEAR_MONEY, SMSG_LOOT_RELEASE_RESPONSE (GUID, u8).
//   SMSG_LOOT_MONEY_NOTIFY (copper u32, alone u8): a CHAT_MSG_MONEY line, YOU_LOOT_MONEY or
//     LOOT_MONEY_SPLIT around the coin text (GOLD_AMOUNT, SILVER_AMOUNT, COPPER_AMOUNT joined by
//     ", ", benilla-wotlk ui_quest coin_text after 0x7e7d80).
//   SMSG_ITEM_PUSH_RESULT: player u64, received u32, created u32, show in chat u32, bag u8, slot u32,
//     item u32, suffix factor u32, random property u32, count u32, count in bags u32: a CHAT_MSG_LOOT
//     line (OnItemPushResult, Wow.exe 0x523900). The player's own: LOOT_ITEM_SELF / _PUSHED_SELF /
//     _CREATED_SELF (created over received), _MULTIPLE for more than one. Another player's, sent to
//     the group (a master-loot handout, a roll won): only when it is a player in sight and the item
//     was looted, not received, or was created: LOOT_ITEM / CREATED_ITEM (_MULTIPLE) with the
//     player's name, the link and the count.
//
// The window's rows (benilla-wotlk ui_loot/mod.rs): the coin first if the corpse had any, then the
// items in wire order; the layout stays as it opened, a taken row is a gap (LOOT_SLOT_CLEARED with
// its 1-based row). The coin row: quality 0, the icon from the client's coin ladder (GetCoinIcon's
// table), its text the coin text with the amounts on separate lines (the reference's composer joins
// them with a newline; 1.12's plain GOLD/SILVER/COPPER words are gone from 3.3.5a's strings, so
// the *_AMOUNT strings are used, not measured yet). LOOT_OPENED waits until every item's name and
// icon are known (the native client has them from its cache). Once nothing is left, the window asks
// the server to release the corpse, which closes it (LOOT_CLOSED).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";

/** LootError codes with the client's message for each. */
const LOOT_ERRORS = new Map<number, string>([
  [0, "ERR_LOOT_DIDNT_KILL"], [4, "ERR_LOOT_TOO_FAR"], [5, "ERR_LOOT_BAD_FACING"], [6, "ERR_LOOT_LOCKED"],
  [8, "ERR_LOOT_NOTSTANDING"], [9, "ERR_LOOT_STUNNED"], [10, "ERR_LOOT_PLAYER_NOT_FOUND"],
  [12, "ERR_LOOT_MASTER_INV_FULL"], [13, "ERR_LOOT_MASTER_UNIQUE_ITEM"], [14, "ERR_LOOT_MASTER_OTHER"],
  [15, "ERR_ALREADY_PICKPOCKETED"],
]);

/** The coin icon for an amount of copper (benilla-wotlk cursor/money.rs, GetCoinIcon's table). */
export function coinIcon(copper: number): string {
  const n = copper < 10 ? 5 : copper < 100 ? 6 : copper < 1000 ? 3 : copper < 10000 ? 4 : copper < 100000 ? 1 : 2;
  return `Interface\\Icons\\INV_Misc_Coin_0${n}`;
}

/** Gold, silver, copper through the client's *_AMOUNT strings, the zero ones left out. */
export function coinParts(copper: number, text: (name: string) => string | undefined): string[] {
  const amounts: [number, string][] = [[Math.floor(copper / 10000), "GOLD_AMOUNT"], [Math.floor(copper / 100) % 100, "SILVER_AMOUNT"], [copper % 100, "COPPER_AMOUNT"]];
  return amounts.filter(([n]) => n > 0).map(([n, key]) => (text(key) ?? "%d").replace("%d", String(n)));
}

export interface LootItem {
  /** The wire slot the server numbers it by. */
  slot: number;
  entry: number;
  count: number;
  /** LootSlotType: 0 may be looted, 1 a roll is on, 2 master loot, 3 locked, 4 owner. */
  slotType: number;
}

export interface LootRow {
  coin: boolean;
  icon: string;
  name: string;
  count: number;
  quality: number;
  locked: boolean;
  link: string | undefined;
}

export interface LootHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  text(name: string): string | undefined;
  /** An item's name, quality, icon and link once they are known; `load` waits for them. */
  item(entry: number): { name: string; quality: number; icon: string; link: string } | undefined;
  load(entries: number[]): Promise<void>;
  /** A line the client writes into the chat (CHAT_MSG_LOOT, CHAT_MSG_MONEY). */
  chat(type: "LOOT" | "MONEY", text: string): void;
  /** The player's GUID. */
  player(): bigint;
  /** Another player's name, only while that player is in sight (a player object); else undefined. */
  playerInSight?(guid: bigint): string | undefined;
  log(message: string, error: unknown): void;
}

export class Loot {
  readonly #host: LootHost;
  /** The corpse being looted, while the window is open (or opening). */
  guid: bigint | undefined;
  lootType = 0;
  #coin = 0;
  #hadCoin = false;
  #items: LootItem[] = [];
  readonly #taken = new Set<number>();
  #opened = false;
  #releasing = false;

  constructor(host: LootHost) {
    this.#host = host;
    const { session } = host;
    session.on(OPCODES.SMSG_LOOT_RESPONSE, (packet) => this.#response(new PacketReader(packet.payload)));
    session.on(OPCODES.SMSG_LOOT_REMOVED, (packet) => {
      const slot = new PacketReader(packet.payload).u8();
      const index = this.#items.findIndex((item) => item.slot === slot);
      if (index < 0 || this.#taken.has(slot)) return;
      this.#taken.add(slot);
      if (this.#opened) this.#host.emit("LOOT_SLOT_CLEARED", index + 1 + (this.#hadCoin ? 1 : 0));
      this.#emptied();
    });
    session.on(OPCODES.SMSG_LOOT_CLEAR_MONEY, () => {
      if (this.#coin === 0) return;
      this.#coin = 0;
      if (this.#opened && this.#hadCoin) this.#host.emit("LOOT_SLOT_CLEARED", 1);
      this.#emptied();
    });
    session.on(OPCODES.SMSG_LOOT_RELEASE_RESPONSE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const guid = reader.u64();
      if (guid !== this.guid) return;
      this.#close();
    });
    session.on(OPCODES.SMSG_LOOT_MONEY_NOTIFY, (packet) => {
      const reader = new PacketReader(packet.payload);
      const copper = reader.u32();
      const alone = reader.remaining >= 1 ? reader.u8() !== 0 : true;
      const format = host.text(alone ? "YOU_LOOT_MONEY" : "LOOT_MONEY_SPLIT");
      if (copper > 0 && format) host.chat("MONEY", format.replace("%s", coinParts(copper, (name) => host.text(name)).join(", ")));
    });
    session.on(OPCODES.SMSG_ITEM_PUSH_RESULT, (packet) => this.#pushed(new PacketReader(packet.payload)));
  }

  /** Opens a corpse's loot (CMSG_LOOT). */
  open(guid: bigint): void {
    this.#host.session.send(OPCODES.CMSG_LOOT, new PacketWriter().u64(guid).toUint8Array());
  }

  /** The window's rows in their fixed layout, a taken one undefined (GetNumLootItems counts them all). */
  rows(): (LootRow | undefined)[] {
    if (!this.#opened) return [];
    const rows: (LootRow | undefined)[] = [];
    if (this.#hadCoin) {
      rows.push(this.#coin > 0 ? {
        coin: true, icon: coinIcon(this.#coin), name: coinParts(this.#coin, (name) => this.#host.text(name)).join("\n"),
        count: 0, quality: 0, locked: false, link: undefined,
      } : undefined);
    }
    for (const item of this.#items) {
      if (this.#taken.has(item.slot)) { rows.push(undefined); continue; }
      const known = this.#host.item(item.entry);
      rows.push({
        coin: false, icon: known?.icon ?? "", name: known?.name ?? "", count: item.count, quality: known?.quality ?? 1,
        locked: item.slotType === 3, link: known?.link,
      });
    }
    return rows;
  }

  /**
   * The server's loot slot of a 1-based row of the layout (the coin row has none): what
   * GiveMasterLoot and LootSlot send. undefined for the coin row, a gap or a row out of range.
   */
  wireSlot(row: number): number | undefined {
    if (!this.#opened) return undefined;
    const coinRow = this.#hadCoin ? 1 : 0;
    if (row === 1 && coinRow) return undefined;
    const item = this.#items[row - 1 - coinRow];
    return item && !this.#taken.has(item.slot) ? item.slot : undefined;
  }

  /** LootSlot(row): takes the coin or an item (1-based row of the layout). */
  take(row: number): void {
    if (!this.#opened) return;
    const coinRow = this.#hadCoin ? 1 : 0;
    if (row === 1 && coinRow) {
      if (this.#coin > 0) this.#host.session.send(OPCODES.CMSG_LOOT_MONEY, new Uint8Array(0));
      return;
    }
    const item = this.#items[row - 1 - coinRow];
    if (!item || this.#taken.has(item.slot)) return;
    this.#host.session.send(OPCODES.CMSG_AUTOSTORE_LOOT_ITEM, Uint8Array.of(item.slot));
  }

  /** CloseLoot: asks the server to release the corpse; its answer closes the window. */
  close(): void {
    const guid = this.guid;
    if (guid === undefined || this.#releasing) return;
    this.#releasing = true;
    this.#host.session.send(OPCODES.CMSG_LOOT_RELEASE, new PacketWriter().u64(guid).toUint8Array());
  }

  #response(reader: PacketReader): void {
    const guid = reader.u64();
    const lootType = reader.u8();
    if (lootType === 0) {
      const error = reader.remaining >= 1 ? reader.u8() : 0;
      const message = this.#host.text(LOOT_ERRORS.get(error) ?? "ERR_LOOT_NO_UI");
      if (message) this.#host.emit("UI_ERROR_MESSAGE", message);
      return;
    }
    const coin = reader.u32();
    const count = reader.u8();
    const items: LootItem[] = [];
    for (let index = 0; index < count && reader.remaining >= 22; index++) {
      const slot = reader.u8();
      const entry = reader.u32();
      const itemCount = reader.u32();
      reader.u32(); reader.u32(); reader.u32(); // display, random suffix, random property
      items.push({ slot, entry, count: itemCount, slotType: reader.u8() });
    }
    if (this.guid !== undefined && this.guid !== guid) this.#close();
    this.guid = guid;
    this.lootType = lootType;
    this.#coin = coin;
    this.#hadCoin = coin > 0;
    this.#items = items;
    this.#taken.clear();
    this.#opened = false;
    this.#releasing = false;
    void this.#host.load(items.map((item) => item.entry))
      .catch((error: unknown) => this.#host.log("loot items", error))
      .then(() => {
        if (this.guid !== guid || this.#opened) return;
        this.#opened = true;
        this.#host.emit("LOOT_OPENED", 0);
      });
  }

  /** Everything taken: the window lets go of the corpse. */
  #emptied(): void {
    if (this.#coin === 0 && this.#items.every((item) => this.#taken.has(item.slot))) this.close();
  }

  #close(): void {
    const wasOpen = this.#opened;
    this.guid = undefined;
    this.#opened = false;
    this.#releasing = false;
    this.#items = [];
    this.#coin = 0;
    this.#hadCoin = false;
    if (wasOpen) this.#host.emit("LOOT_CLOSED");
  }

  #pushed(reader: PacketReader): void {
    const player = reader.u64();
    const received = reader.u32() !== 0;
    const created = reader.u32() !== 0;
    const show = reader.u32() !== 0;
    reader.u8(); reader.u32(); // bag, slot
    const entry = reader.u32();
    reader.u32(); reader.u32(); // suffix factor, random property
    const count = reader.u32();
    if (!show) return;
    const own = player === this.#host.player();
    if (!own && received && !created) return;
    void this.#host.load([entry]).then(() => {
      const link = this.#host.item(entry)?.link;
      if (!link) return;
      if (own) {
        const base = created ? "LOOT_ITEM_CREATED_SELF" : received ? "LOOT_ITEM_PUSHED_SELF" : "LOOT_ITEM_SELF";
        const format = this.#host.text(count > 1 ? `${base}_MULTIPLE` : base);
        if (format) this.#host.chat("LOOT", formatText(format, count > 1 ? [link, count] : [link]));
        return;
      }
      // The name as the client has it when the line is made: a player out of sight gets no line.
      const name = this.#host.playerInSight?.(player);
      if (name === undefined) return;
      const base = created ? "CREATED_ITEM" : "LOOT_ITEM";
      const format = this.#host.text(count > 1 ? `${base}_MULTIPLE` : base);
      if (format) this.#host.chat("LOOT", formatText(format, count > 1 ? [name, link, count] : [name, link]));
    }, (error: unknown) => this.#host.log("pushed item", error));
  }
}

/** A GlobalStrings format with `%s`/`%d` in order or positional (`%2$s`), filled with `args`. */
export function formatText(format: string, args: readonly (string | number)[]): string {
  let next = 0;
  return format.replace(/%(?:(\d+)\$)?([sd])/g, (_match, position: string | undefined, kind: string) => {
    const value = args[position ? Number(position) - 1 : next++];
    if (value === undefined) return "";
    return kind === "d" ? String(Math.trunc(Number(value))) : String(value);
  });
}
