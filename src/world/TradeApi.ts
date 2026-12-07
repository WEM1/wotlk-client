// The trade window's Lua functions, as Wow.exe 12340 builds them (addresses at each), over Trade.ts.
// The tooltips (GameTooltip:SetTradePlayerItem, SetTradeTargetItem) are in ItemApi.ts.

import { type Lua, LuaType } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { itemQualityColor } from "../data/WorldTables.ts";
import { INVENTORY, type Inventory, type InventoryItem } from "./Inventory.ts";
import type { ItemCache, ItemTemplate } from "./ItemCache.ts";
import { serverPosition, type ItemCursor } from "./ItemCursor.ts";
import { ENCHANT_SLOT, TRADE_MESSAGE, TRADE_SLOTS, type Trade, type TradeSlotItem } from "./Trade.ts";
import { ITEM_BONDING } from "../generated/protocol.ts";

export interface TradeApiHost {
  readonly trade: Trade;
  readonly cursor: ItemCursor;
  readonly inventory: Inventory;
  readonly cache: ItemCache;
  /** A unit token's GUID. */
  guidOf(token: string): bigint | undefined;
  readonly playerGuid: () => bigint;
  readonly playerLevel: () => number;
  /** Whether the player object of this GUID is in sight. */
  playerInSight(guid: bigint): boolean;
  /** Whether the player is dead (vtable 0x128). */
  dead(): boolean;
  /** Whether the player may trade with this player by faction (0x729b30). */
  sameSide(guid: bigint): boolean;
  /** An item's icon from Item.dbc, once known. */
  icon(entry: number): string | undefined;
  /** A spell's name (the enchanting spell of the seventh slot). */
  spellName(id: number): string | undefined;
}

/** The engine's icon for an item it has no icon for yet. */
const QUESTION_MARK = "Interface\\Icons\\INV_Misc_QuestionMark";

export function installTradeApi(runtime: UiRuntime, host: TradeApiHost): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const { trade, cursor, inventory, cache } = host;
  /** Slot argument 1, 0-based, after the usage check (lua_isnumber, 0x84df20). */
  const slotArg = (vm: Lua, usage: string): number => {
    if (vm.type(1) !== LuaType.Number && !(vm.type(1) === LuaType.String && Number.isFinite(Number(vm.toString(1))))) vm.raise(usage);
    return Math.trunc(vm.toNumber(1) ?? 0) - 1;
  };
  /** A template, or its load started: TRADE_UPDATE when it arrives (the cache callback 0x586080). */
  const template = (entry: number): ItemTemplate | undefined => {
    const known = cache.get(entry);
    if (!known && entry) void cache.load(entry).then((loaded) => { if (loaded && trade.open) runtime.fireEvent("TRADE_UPDATE"); }, () => {});
    return known;
  };
  const playerItem = (slot: number): InventoryItem | undefined => {
    const held = slot >= 0 && slot < TRADE_SLOTS ? trade.playerSlots[slot] : undefined;
    return held && inventory.item(held.guid);
  };
  const targetItem = (slot: number): TradeSlotItem | undefined => (slot >= 0 && slot < TRADE_SLOTS ? trade.sides[1][slot] : undefined);

  // InitiateTrade("unit") (0x522600): a player in sight; a dead player sees ERR_PLAYER_DEAD, the player
  // ERR_TRADE_SELF, a player of the other side ERR_PLAYER_WRONG_FACTION; then the request (0x703cf0).
  fn("InitiateTrade", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: InitiateTrade("unit")');
    const guid = host.guidOf(vm.toString(1) ?? "");
    if (guid === undefined || guid === 0n) return 0;
    if (guid !== host.playerGuid() && !host.playerInSight(guid)) return 0;
    if (host.dead()) { trade.message(TRADE_MESSAGE.PLAYER_DEAD); return 0; }
    if (guid === host.playerGuid()) { trade.message(TRADE_MESSAGE.TRADE_SELF); return 0; }
    if (!host.sameSide(guid)) { trade.message(TRADE_MESSAGE.PLAYER_WRONG_FACTION); return 0; }
    trade.initiate(guid);
    return 0;
  });
  // BeginTrade (0x5109d0), CancelTrade (0x5109e0), CloseTrade (0x587940).
  fn("BeginTrade", () => { trade.begin(); return 0; });
  fn("CancelTrade", () => { trade.cancel(); return 0; });
  fn("CloseTrade", () => { trade.close(); return 0; });
  // AcceptTrade (0x5866e0) and CancelTradeAccept (0x586730): protected action 7, a hardware event
  // for tainted code (ProtectedActions.ts).
  fn("AcceptTrade", () => { if (runtime.protectedActions.canPerform(7, "AcceptTrade")) trade.accept(); return 0; });
  fn("CancelTradeAccept", () => { if (runtime.protectedActions.canPerform(7, "CancelTradeAccept")) trade.unaccept(); return 0; });

  // ClickTradeButton(index[, right]) (0x5879d0). A left click puts the cursor's item into the slot
  // (an item already there comes onto the cursor; the same item goes back to its bag) or, with an empty
  // cursor, takes the slot's item onto the cursor. Into slots 1-6 a soulbound item is refused
  // (ERR_TRADE_QUEST_ITEM for a quest item, else ERR_TRADE_BOUND_ITEM), a worn bag and a bag with
  // items too. A right click empties the slot. The item stays locked while it is in a slot.
  // Not built: money on the cursor (0xbd079c, AddTradeMoney), the temporary enchantment test (0x7073e0).
  fn("ClickTradeButton", (vm) => {
    const slot = slotArg(vm, "Usage: ClickTradeButton(index)");
    if (slot < 0 || slot >= TRADE_SLOTS) return 0;
    const old = trade.playerSlots[slot];
    if (vm.toBoolean(2)) { trade.release(slot); return 0; }
    const held = cursor.held;
    if (held?.split !== undefined) return 0;
    if (held && slot < ENCHANT_SLOT) {
      const refusal = refuse(held.item, held.location);
      if (refusal !== undefined) { trade.message(refusal); return 0; }
    }
    if (held && old?.guid === held.item.guid) { cursor.clear(); return 0; }
    if (held) {
      const position = serverPosition(held.location);
      if (!position) return 0;
      trade.setItem(slot, { guid: held.item.guid, location: held.location }, position, (held.item.flags & 0x1) !== 0);
      cursor.clear();
    } else {
      trade.clearItem(slot);
    }
    if (old) cursor.pickup(old.location);
    return 0;
  });
  const refuse = (item: InventoryItem, location: Parameters<typeof serverPosition>[0]): number | undefined => {
    if ((item.flags & 0x1) !== 0) {
      return cache.get(item.entry)?.bonding === ITEM_BONDING.BIND_QUEST_ITEM ? TRADE_MESSAGE.TRADE_QUEST_ITEM : TRADE_MESSAGE.TRADE_BOUND_ITEM;
    }
    // A bag (TYPEMASK_CONTAINER in the item's type, +8 of its fields): one with items (0x5125b0), or one
    // worn in the bag slots (0x754040: inventory 19-22, 0-based).
    const bag = inventory.container(item.guid);
    if (bag) {
      if (!bag.empty) return TRADE_MESSAGE.TRADE_BAG;
      if ("inventory" in location && location.inventory - 1 >= INVENTORY.bags && location.inventory - 1 < INVENTORY.bags + 4) return TRADE_MESSAGE.TRADE_EQUIPPED_BAG;
    }
    return undefined;
  };
  // ClickTargetTradeButton(index) (0x586c80): the seventh slot takes the spell being targeted (an
  // enchantment for the other player's item, 0x5198a0). Not built: spells targeting a trade slot.
  fn("ClickTargetTradeButton", (vm) => { slotArg(vm, "Usage: ClickTargetTradeButton(index)"); return 0; });

  // GetTradePlayerItemInfo(index) (0x587eb0): name, texture, count, quality (-1 until the item is
  // described), and for the seventh slot the other player's enchantment; nil, nil, 0, 0, nil for an
  // empty slot.
  fn("GetTradePlayerItemInfo", (vm) => {
    const slot = slotArg(vm, "Usage: GetTradePlayerItemInfo(index)");
    const item = playerItem(slot);
    if (!item) { vm.pushNil(); vm.pushNil(); vm.pushNumber(0); vm.pushNumber(0); vm.pushNil(); return 5; }
    const known = template(item.entry);
    vm.push(known?.name);
    vm.push(host.icon(item.entry) ?? QUESTION_MARK);
    vm.pushNumber(item.count);
    vm.pushNumber(known ? known.quality : -1);
    vm.push(slot === ENCHANT_SLOT && trade.spell[1] ? host.spellName(trade.spell[1]) : undefined);
    return 5;
  });
  // GetTradeTargetItemInfo(index) (0x587c60): name, texture, count, quality, isUsable, enchantment;
  // nothing but nil, nil, 0, 0, nil, nil until the item is described. Not built: the random property's
  // name suffix (0x706d70) and the can-use test (0x6dc3f0): every item answers usable.
  fn("GetTradeTargetItemInfo", (vm) => {
    const slot = slotArg(vm, "Usage: GetTradeTargetItemInfo(index)");
    const item = targetItem(slot);
    const known = item && template(item.entry);
    if (!item || !known) { vm.pushNil(); vm.pushNil(); vm.pushNumber(0); vm.pushNumber(0); vm.pushNil(); vm.pushNil(); return 6; }
    vm.pushString(known.name);
    vm.push(host.icon(item.entry) ?? QUESTION_MARK);
    vm.pushNumber(item.count);
    vm.pushNumber(known.quality);
    vm.pushNumber(1);
    vm.push(slot === ENCHANT_SLOT && trade.spell[0] ? host.spellName(trade.spell[0]) : undefined);
    return 6;
  });
  // GetTradePlayerItemLink(index) (0x586d00): the item's link (0x61e3a0).
  fn("GetTradePlayerItemLink", (vm) => {
    const item = playerItem(slotArg(vm, "Usage: GetTradePlayerItemLink(index)"));
    const known = item && cache.get(item.entry);
    if (!item || !known) return 0;
    vm.pushString(itemLink(known, item.enchantment, [0, 0, 0], 0, 0, host.playerLevel()));
    return 1;
  });
  // GetTradeTargetItemLink(index) (0x5865f0): from the update's record (0x61e290): enchantment, gems,
  // random property and suffix factor.
  fn("GetTradeTargetItemLink", (vm) => {
    const item = targetItem(slotArg(vm, "Usage: GetTradeTargetItemLink(index)"));
    const known = item && cache.get(item.entry);
    if (!item || !known) return 0;
    vm.pushString(itemLink(known, item.enchantment, item.gems, item.randomProperty, item.suffixFactor, host.playerLevel()));
    return 1;
  });

  // GetPlayerTradeMoney (0x586780): the money offered while the window is open; GetTargetTradeMoney
  // (0x5867d0): the other player's.
  fn("GetPlayerTradeMoney", (vm) => { vm.pushNumber(trade.open ? trade.money[0] : 0); return 1; });
  fn("GetTargetTradeMoney", (vm) => { vm.pushNumber(trade.money[1]); return 1; });
  // SetTradeMoney(amount) (0x586870 -> 0x7043c0): rounded; more than the player has is not sent.
  fn("SetTradeMoney", (vm) => {
    if (vm.type(1) !== LuaType.Number && !(vm.type(1) === LuaType.String && Number.isFinite(Number(vm.toString(1))))) return vm.raise("Usage: SetTradeMoney(amount)");
    trade.setMoney(Math.round(vm.toNumber(1) ?? 0));
    return 0;
  });
  // PickupTradeMoney(amount) (0x586810) moves offered money onto the cursor, AddTradeMoney (0x586d90)
  // the cursor's money into the trade: money on the cursor is not built, so neither does anything.
  fn("PickupTradeMoney", (vm) => { if (vm.type(1) !== LuaType.Number) return vm.raise("Usage: PickupTradeMoney(amount)"); return 0; });
  fn("AddTradeMoney", () => 0);
}

/**
 * An item link as 0x61e290 writes it: |cff<quality>|Hitem:id:enchant:gem1:gem2:gem3:gem4:suffix:
 * unique (the suffix factor for a random suffix):level|h[name]|h|r.
 */
export function itemLink(template: ItemTemplate, enchant: number, gems: readonly number[], random: number, suffixFactor: number, level: number): string {
  return `${itemQualityColor(template.quality).hex}|Hitem:${template.entry}:${enchant}:${gems[0] ?? 0}:${gems[1] ?? 0}:${gems[2] ?? 0}:0:${random | 0}:${suffixFactor | 0}:${level}|h[${template.name}]|h|r`;
}
