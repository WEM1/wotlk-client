// The item functions FrameXML calls (3.3.5a) and the item tooltips, from the server's item templates
// (ItemCache), the client's Item.dbc records (Items: icons) and the player's item objects
// (durability, soulbound). Until the server has described an item the functions answer nothing, as
// the native client does, and a tooltip says RETRIEVING_ITEM_INFO; GET_ITEM_INFO_RECEIVED follows.
//
// Item links are the client's 3.3.5a form: |cff<quality>|Hitem:<id>:<enchant>:<gem1>:<gem2>:<gem3>:
// <gem4>:<suffix>:<unique>:<level>|h[<name>]|h|r.

import { macroIdOf, type Macros } from "./Macros.ts";
import type { Loot } from "./Loot.ts";
import type { Merchant } from "./Merchant.ts";
import type { Trade } from "./Trade.ts";
import type { CharacterTables } from "../data/CharacterTables.ts";
import { itemQualityColor, type WorldTables } from "../data/WorldTables.ts";
import { clientBoolean } from "../ui/methods.ts";
import { LuaType, type Lua } from "../lua/Lua.ts";
import { setTooltipContent, type TooltipContent } from "../ui/tooltipMethods.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { ItemCache, ItemTemplate } from "./ItemCache.ts";
import { itemTooltip, type ItemInstance } from "./ItemTooltip.ts";
import { spellDescription } from "./SpellText.ts";
import { ACTION_TYPE, type Spells } from "./Spells.ts";
import type { Items } from "./Items.ts";
import type { WorldState } from "./WorldState.ts";
import { BACKPACK, INVENTORY, type Inventory, type InventoryItem } from "./Inventory.ts";
import { cursorHoldsAction, placeAction, type ItemLocation, serverPosition, type ItemCursor } from "./ItemCursor.ts";
import { ITEM_BONDING, OPCODES } from "../generated/protocol.ts";
import { PacketWriter } from "../net/PacketWriter.ts";

/**
 * The 1-based inventory slots an item of an inventory type goes in, as AzerothCore's
 * Player::FindEquipSlot places them (INVTYPE_* numbers).
 */
export function equipSlots(inventoryType: number): number[] {
  switch (inventoryType) {
    case 1: return [1]; case 2: return [2]; case 3: return [3]; case 4: return [4]; case 5: case 20: return [5];
    case 6: return [6]; case 7: return [7]; case 8: return [8]; case 9: return [9]; case 10: return [10];
    case 11: return [11, 12]; case 12: return [13, 14]; case 13: return [16, 17]; case 14: case 22: case 23: return [17];
    case 15: case 25: case 26: case 28: return [18]; case 16: return [15]; case 17: case 21: return [16];
    case 18: return [20, 21, 22, 23]; case 19: return [19];
    default: return [];
  }
}

/** The keyring's slots (inventory 86-117). */
const KEYRING_SIZE = 32;
/** The engine's icon for an item it has no icon for yet. */
const QUESTION_MARK = "Interface\\Icons\\INV_Misc_QuestionMark";
/** ItemFlags: ITEM_FLAG_HAS_LOOT, an item that opens (clams, lockboxes). */
const ITEM_FLAG_LOOTABLE = 0x4;

export interface ItemApiHost {
  /** The macros a held macro action names (Macros.ts). */
  readonly macros?: Macros;
  readonly world: WorldState;
  readonly items: Items;
  readonly cache: ItemCache;
  readonly spells: Spells;
  readonly tables: WorldTables;
  readonly characters: CharacterTables;
  /** Wow.exe's INVTYPE_* tokens by inventory type. */
  readonly inventoryTypes: readonly string[];
  readonly inventory: Inventory;
  readonly cursor: ItemCursor;
  /** Sends a world packet. */
  send(opcode: number, payload: Uint8Array): void;
  /** The loot window's contents (src/world/Loot.ts). */
  readonly loot?: Loot;
  /** The vendor's window (src/world/Merchant.ts). */
  readonly merchant?: Merchant;
  /** Trading (src/world/Trade.ts): the trade window's tooltips. */
  readonly trade?: Trade;
}

/** The item id in an item link or item string ("item:6948:…"), or a plain id. */
export function itemIdOf(text: string): number | undefined {
  const match = /item:(\d+)/.exec(text) ?? /^\s*(\d+)\s*$/.exec(text);
  return match ? Number(match[1]) : undefined;
}

export function installItemApi(runtime: UiRuntime, host: ItemApiHost): void {
  const { world, items, cache, tables } = host;
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const isPlayer = (vm: Lua, at = 1) => (vm.toString(at) ?? "").toLowerCase() === "player";

  const { inventory } = host;
  /** The item object in a 1-based inventory slot. */
  const slotObject = (slot: number): InventoryItem | undefined => (slot >= 1 ? inventory.slot(slot - 1) : undefined);
  const asInstance = (item: InventoryItem | undefined): ItemInstance | undefined =>
    item && { durability: item.durability, maxDurability: item.maxDurability, flags: item.flags };
  const instance = (slot: number): ItemInstance | undefined => asInstance(slotObject(slot));
  const link = (template: ItemTemplate, enchant = 0) =>
    `${itemQualityColor(template.quality).hex}|Hitem:${template.entry}:${enchant}:0:0:0:0:0:0:${world.player.level}|h[${template.name}]|h|r`;
  const icon = (entry: number) => {
    const record = items.records.get(entry);
    if (!record) void items.want([entry]);
    return record?.icon || undefined;
  };
  /** An item from an id, an item string or link, or (once cached) a name. */
  const itemAt = (vm: Lua, at: number): ItemTemplate | undefined => {
    if (vm.type(at) === LuaType.Number) return cache.get(vm.toNumber(at)!);
    const text = vm.toString(at);
    if (!text) return undefined;
    const id = itemIdOf(text);
    return id !== undefined ? cache.get(id) : cache.byName(text);
  };

  // name, link, quality, item level, required level, class, subclass, stack size, equip location, texture, sell price
  fn("GetItemInfo", (vm) => {
    const template = itemAt(vm, 1);
    if (!template) return 0;
    const subclass = tables.itemSubclassName(template.itemClass, template.subclass);
    vm.pushString(template.name); vm.pushString(link(template)); vm.pushNumber(template.quality);
    vm.pushNumber(template.itemLevel); vm.pushNumber(template.requiredLevel);
    vm.pushString(tables.itemClassName(template.itemClass) ?? "");
    vm.pushString(subclass?.verboseName || subclass?.displayName || "");
    vm.pushNumber(template.stackable); vm.pushString(host.inventoryTypes[template.inventoryType] ?? "");
    vm.push(icon(template.entry)); vm.pushNumber(template.sellPrice);
    return 11;
  });
  // SpellTargetItem(item id | name | link) (0x8007e0): with a spell aimed at items (mask 0x4010), the first
  // worn or carried one of that item (0x754a20 by id, 0x754af0 by name) is the target (0x5210d0).
  fn("SpellTargetItem", (vm) => {
    let id: number | undefined;
    if (vm.type(1) === LuaType.Number) id = Math.trunc(vm.toNumber(1)!);
    else if (vm.type(1) === LuaType.String) { const text = vm.toString(1)!; id = itemIdOf(text) ?? cache.byName(text)?.entry; }
    else return vm.raise('Usage: SpellTargetItem(itemID|"name"|"itemlink")');
    // Protected (CanPerformAction 2, Spell_C_Scripts).
    if (!runtime.protectedActions.canPerform(2, "SpellTargetItem")) return 0;
    const found = id === undefined ? undefined : inventory.find(id);
    if (found) host.spells.castOnItem(found.guid);
    return 0;
  });
  // GetItemSpell(item) (0x517100): the name and rank of the item's use spell (0x706b90), else nil, nil.
  fn("GetItemSpell", (vm) => {
    let id: number | undefined;
    if (vm.type(1) === LuaType.Number) id = Math.trunc(vm.toNumber(1)!);
    else if (vm.type(1) === LuaType.String) { const text = vm.toString(1)!; id = itemIdOf(text) ?? cache.byName(text)?.entry; }
    const spellId = id === undefined ? 0 : cache.get(id)?.spells.find((spell) => spell.id !== 0 && spell.trigger === 0)?.id ?? 0;
    const record = spellId ? host.spells.records.get(spellId) : undefined;
    if (spellId && !record) void host.spells.want([spellId]).catch(() => undefined);
    if (!record) { vm.pushNil(); vm.pushNil(); return 2; }
    vm.pushString(record.name); vm.pushString(record.rank);
    return 2;
  });
  // GetItemCount(item[, includeBank[, includeCharges]]) (0x51c2e0): an id, a link or a name (0x709de0);
  // the flags read by 0x815500 become 0x754d00's 8 (the bank: not loaded here) and 0x80 (charges).
  fn("GetItemCount", (vm) => {
    let id: number | undefined;
    if (vm.type(1) === LuaType.Number) id = Math.trunc(vm.toNumber(1)!);
    else if (vm.type(1) === LuaType.String) {
      const text = vm.toString(1)!;
      id = itemIdOf(text) ?? cache.byName(text)?.entry;
    }
    vm.pushNumber(id ? inventory.carried(id, clientBoolean(vm, 3, false)) : 0);
    return 1;
  });
  fn("GetItemIcon", (vm) => { const id = vm.type(1) === LuaType.Number ? vm.toNumber(1) : itemIdOf(vm.toString(1) ?? ""); vm.push(id ? icon(id) : undefined); return 1; });

  const equipped = (vm: Lua) => (isPlayer(vm) ? items.equipped(vm.toNumber(2) ?? 0) : undefined);
  const equippedTemplate = (vm: Lua) => { const entry = equipped(vm); return entry ? cache.get(entry) : undefined; };
  fn("GetInventoryItemLink", (vm) => {
    const template = equippedTemplate(vm);
    if (!template) return 0;
    const enchant = slotObject(vm.toNumber(2) ?? 0)?.enchantment ?? 0;
    vm.pushString(link(template, enchant));
    return 1;
  });
  fn("GetInventoryItemQuality", (vm) => { vm.push(equippedTemplate(vm)?.quality); return 1; });
  fn("GetInventoryItemCount", (vm) => {
    const slot = vm.toNumber(2) ?? 0;
    vm.pushNumber(equipped(vm) ? slotObject(slot)?.count ?? 1 : 0);
    return 1;
  });
  // current, maximum: nothing for slots without durability.
  fn("GetInventoryItemDurability", (vm) => {
    const state = instance(vm.toNumber(1) ?? 0);
    if (!state || state.maxDurability === 0) return 0;
    vm.pushNumber(state.durability); vm.pushNumber(state.maxDurability);
    return 2;
  });
  fn("GetInventoryItemBroken", (vm) => {
    const state = isPlayer(vm) ? instance(vm.toNumber(2) ?? 0) : undefined;
    vm.push(state && state.maxDurability > 0 && state.durability === 0 ? 1 : undefined);
    return 1;
  });

  // ---------------------------------------------------------------- bags
  // The bag functions as Onixaz/benilla-wotlk traced them from the 3.3.5a Wow.exe
  // (`crates/benilla-ui/src/script/container.rs`); the bank (-1, 5-11) and the keyring (-2) answer
  // as empty until they are read.
  const bagItem = (vm: Lua) => inventory.bagItem(vm.toNumber(1) ?? -99, vm.toNumber(2) ?? 0);
  fn("GetContainerNumSlots", (vm) => { vm.pushNumber(inventory.bagSize(vm.toNumber(1) ?? -99)); return 1; });
  // freeSlots, bagFamily (0x5d7590): a bag's empty slots and its template's BagFamily; the lone 0 for what it cannot resolve.
  fn("GetContainerNumFreeSlots", (vm) => {
    const bag = vm.toNumber(1) ?? -99;
    const size = inventory.bagSize(bag);
    if (size === 0) { vm.pushNumber(0); return 1; }
    let free = 0;
    for (let slot = 1; slot <= size; slot++) if (!inventory.bagItem(bag, slot)) free++;
    vm.pushNumber(free);
    vm.pushNumber(bag === BACKPACK ? 0 : cache.get(inventory.bag(bag)?.entry ?? 0)?.bagFamily ?? 0);
    return 2;
  });
  // texture, itemCount, locked, quality, readable, lootable, link (0x5d7a90); nothing for an empty slot.
  // The quality is -1 until the server has described the item.
  fn("GetContainerItemInfo", (vm) => {
    const item = bagItem(vm);
    if (!item) return 0;
    const template = cache.get(item.entry);
    vm.push(icon(item.entry) ?? QUESTION_MARK); vm.pushNumber(item.count);
    vm.push(cursor.isLocked({ bag: vm.toNumber(1) ?? -99, slot: vm.toNumber(2) ?? 0 }) ? 1 : undefined);
    vm.pushNumber(template ? template.quality : -1);
    vm.push(template?.pageText ? 1 : undefined); vm.push(template && template.flags & ITEM_FLAG_LOOTABLE ? 1 : undefined);
    vm.push(template ? link(template, item.enchantment) : undefined);
    return 7;
  });
  fn("GetContainerItemLink", (vm) => {
    const item = bagItem(vm);
    const template = item && cache.get(item.entry);
    if (!template) return 0;
    vm.pushString(link(template, item.enchantment));
    return 1;
  });
  fn("GetContainerItemID", (vm) => { const item = bagItem(vm); if (!item) return 0; vm.pushNumber(item.entry); return 1; });
  // isQuestItem, questId, isActive (0x5d9400): always three values. The quest log is not read yet, so isActive is nil.
  fn("GetContainerItemQuestInfo", (vm) => {
    const item = bagItem(vm);
    const template = item && cache.get(item.entry);
    vm.push(template?.bonding === ITEM_BONDING.BIND_QUEST_ITEM ? 1 : undefined);
    vm.push(template?.startQuest || undefined);
    vm.pushNil();
    return 3;
  });
  // The backpack's name is the client's BACKPACK_TOOLTIP ("Rucksack"); a worn bag's is its item's.
  fn("GetBagName", (vm) => {
    const bag = vm.toNumber(1) ?? -99;
    if (bag === BACKPACK) { vm.push(runtime.globalString("BACKPACK_TOOLTIP")); return 1; }
    const own = inventory.bag(bag);
    vm.push(own ? cache.get(own.entry)?.name : undefined);
    return 1;
  });
  // ContainerIDToInventoryID (0x5d6f60): bags 1-4 to inventory 20-23, bank bags 5-11 to 68-74; anything else raises.
  fn("ContainerIDToInventoryID", (vm) => {
    const bag = vm.toNumber(1) ?? 0;
    if (bag < 1 || bag > 11) return vm.raise("Usage: ContainerIDToInventoryID(containerID)");
    vm.pushNumber(bag <= 4 ? bag + 19 : bag + 63);
    return 1;
  });
  // ---------------------------------------------------------------- the item cursor (ItemCursor.ts)
  const { cursor } = host;
  // With a spell aimed at items the click targets the item instead (0x5e85d0: 0x7fd620 and 0x7fd760, mask
  // 0x4010, then 0x5210d0).
  const aimAt = (location: ItemLocation) => {
    if (((host.spells.targeting?.mask ?? 0) & 0x4010) === 0) return false;
    const item = cursor.itemAt(location);
    return item !== undefined && host.spells.castOnItem(item.guid);
  };
  fn("PickupContainerItem", (vm) => {
    const location = { bag: vm.toNumber(1) ?? -99, slot: vm.toNumber(2) ?? 0 };
    if (!aimAt(location)) cursor.pickup(location);
    return 0;
  });
  fn("PickupInventoryItem", (vm) => {
    const location = { inventory: vm.toNumber(1) ?? 0 };
    if (!aimAt(location)) cursor.pickup(location);
    return 0;
  });
  fn("SplitContainerItem", (vm) => { cursor.split({ bag: vm.toNumber(1) ?? -99, slot: vm.toNumber(2) ?? 0 }, vm.toNumber(3) ?? 0); return 0; });
  fn("PutItemInBackpack", () => { cursor.store(BACKPACK); return 0; });
  // PutItemInBag(inventory slot 20-23): 1 when the click was used on an occupied bag slot; an empty one
  // takes a held bag. nil lets BagSlotButton_OnClick open the bag.
  fn("PutItemInBag", (vm) => {
    const slot = vm.toNumber(1) ?? 0;
    const bag = slot - INVENTORY.bags;
    if (!cursor.held || bag < 1 || bag > 4) return 0;
    if (inventory.bag(bag)) { cursor.store(bag); vm.pushNumber(1); return 1; }
    cursor.pickup({ inventory: slot });
    return 0;
  });
  fn("PickupBagFromSlot", (vm) => {
    cursor.clear();
    const slot = vm.toNumber(1) ?? 0;
    if (inventory.slot(slot - 1)) cursor.pickup({ inventory: slot });
    return 0;
  });
  // EquipCursorItem: every path that equips goes through SwapItems or AutoEquipCursorItem, both protected
  // out of combat (CanPerformAction 22); Wow.exe's two early returns that only clear the cursor (the item
  // is already in that slot, or comes from an equipment slot) are not told apart here.
  fn("EquipCursorItem", (vm) => {
    if (!cursor.held) return 0;
    if (!runtime.protectedActions.canPerform(22, "EquipCursorItem")) return 0;
    cursor.pickup({ inventory: vm.toNumber(1) ?? 0 });
    return 0;
  });
  fn("AutoEquipCursorItem", () => {
    // CGPlayer_C::AutoEquipCursorItem: protected out of combat (CanPerformAction 22).
    if (!runtime.protectedActions.canPerform(22, "AutoEquipCursorItem")) return 0;
    const held = cursor.held;
    const from = held && serverPosition(held.location);
    if (!from) return 0;
    host.send(OPCODES.CMSG_AUTOEQUIP_ITEM, new PacketWriter().u8(from[0]).u8(from[1]).toUint8Array());
    cursor.clear();
    return 0;
  });
  // The action bar and the cursor (Wow.exe): PlaceAction(slot) (0x5ab840 -> 0x5ab120) puts what the
  // cursor holds (a spell, an action bar item, or a bag item as its item action) into the slot and takes
  // the slot's old action onto the cursor (a spell 0x520960, an item 0x520d30), else empties it.
  // PickupAction(slot) (0x5ac090 -> 0x5abe70): with nothing on the cursor the slot's action goes onto it
  // and the slot empties (0x5aaa90); else it is PlaceAction. Slots 121-132 are left alone. Not built:
  // macros, equipment sets and companions, and the bar lock (0x5191c0).
  const slotOf = (vm: Lua, name: string): number | undefined => {
    const value = vm.toNumber(1);
    if (value === undefined) { vm.raise(`Usage: ${name}(slot)`); return undefined; }
    const slot = Math.trunc(value);
    return slot - 1 >= 0x78 && slot - 1 <= 0x83 ? undefined : slot;
  };
  const takeOld = (slot: number) => {
    const old = host.spells.action(slot);
    // A spell, an item or a macro (type 0x40 / 0x41) comes onto the cursor.
    if (old && (old.type === ACTION_TYPE.spell || old.type === ACTION_TYPE.item || macroIdOf(old) !== undefined)) cursor.holdAction(old.type, old.id);
    else cursor.clear();
  };
  const place = (slot: number) => placeAction(cursor, host.spells, slot);
  // PlaceAction (PutActionInSlot) and PickupAction (CGActionBar::PickupAction) check the slot, then are
  // protected out of combat (CanPerformAction 14).
  fn("PlaceAction", (vm) => {
    const slot = slotOf(vm, "PlaceAction");
    if (slot !== undefined && runtime.protectedActions.canPerform(14, "PlaceAction")) place(slot);
    return 0;
  });
  fn("PickupAction", (vm) => {
    const slot = slotOf(vm, "PickupAction");
    if (slot === undefined) return 0;
    if (!runtime.protectedActions.canPerform(14, "PickupAction")) return 0;
    if (cursorHoldsAction(cursor)) { place(slot); return 0; }
    if (!host.spells.action(slot)) return 0;
    takeOld(slot);
    host.spells.setAction(slot, 0, 0);
    return 0;
  });
  // EquipPendingItem(index) / CancelPendingEquip(index) (0x51a530 / 0x51a5c0 -> 0x6e01a0), with their usage errors.
  fn("EquipPendingItem", (vm) => {
    if (vm.toNumber(1) === undefined) return vm.raise("Usage: EquipPendingItem(index)");
    cursor.resolve(Math.round(vm.toNumber(1)!), true);
    return 0;
  });
  fn("CancelPendingEquip", (vm) => {
    if (vm.toNumber(1) === undefined) return vm.raise("Usage: CancelPendingEquip(index)");
    cursor.resolve(Math.round(vm.toNumber(1)!), false);
    return 0;
  });
  fn("ClearCursor", () => { cursor.clear(); return 0; });
  fn("CursorHasItem", (vm) => { vm.push(cursor.held || cursor.action?.type === ACTION_TYPE.item ? 1 : undefined); return 1; });
  fn("CursorHasSpell", (vm) => { vm.push(cursor.action?.type === ACTION_TYPE.spell ? 1 : undefined); return 1; });
  // "item", item id, link
  fn("GetCursorInfo", (vm) => {
    // 0x515200: a spell is "spell", its spellbook index, "spell"; an action bar item "item", id, link.
    const action = cursor.action;
    // A macro: "macro" and its place.
    const macroId = macroIdOf(action);
    if (macroId !== undefined) {
      vm.pushString("macro");
      vm.pushNumber(host.macros?.placeOf(host.macros.byId(macroId)) ?? 0);
      return 2;
    }
    if (action?.type === ACTION_TYPE.spell) {
      const index = host.spells.indexOf(action.id);
      vm.pushString("spell"); vm.pushNumber(index ?? 0); vm.pushString("spell");
      return 3;
    }
    if (action?.type === ACTION_TYPE.item) {
      const template = cache.get(action.id);
      vm.pushString("item"); vm.pushNumber(action.id); vm.push(template ? link(template, 0) : undefined);
      return 3;
    }
    const held = cursor.held;
    if (!held) return 0;
    const template = cache.get(held.item.entry);
    vm.pushString("item"); vm.pushNumber(held.item.entry); vm.push(template ? link(template, held.item.enchantment) : undefined);
    return 3;
  });
  // CursorCanGoInSlot(inventory slot): the slots the held item's inventory type equips into.
  fn("CursorCanGoInSlot", (vm) => {
    const template = cursor.held && cache.get(cursor.held.item.entry);
    vm.push(template && equipSlots(template.inventoryType).includes(vm.toNumber(1) ?? 0) ? 1 : undefined);
    return 1;
  });
  fn("IsInventoryItemLocked", (vm) => { vm.push(cursor.isLocked({ inventory: vm.toNumber(1) ?? 0 }) ? 1 : undefined); return 1; });
  // Selling, sockets: not here yet (no merchants, no sockets).
  for (const name of ["ShowContainerSellCursor", "SocketContainerItem"]) fn(name, () => 0);
  // SetBagPortraitTexture(texture, bag) (0x5d7180): bag 0 and below do nothing; a worn bag's icon is
  // set on the texture as a portrait. The engine masks it round (SetPortraitToTexture); the plain
  // icon is set here until textures can be masked.
  fn("SetBagPortraitTexture", (vm) => {
    const bag = vm.toNumber(2) ?? 0;
    if (bag <= 0) return 0;
    if (bag > 11) return vm.raise("Usage: SetBagPortraitTexture(texture, bag)");
    const own = inventory.bag(bag);
    const path = own ? icon(own.entry) : undefined;
    runtime.lua.getField(1, "SetTexture");
    runtime.lua.pushValue(1);
    runtime.lua.push(path);
    runtime.lua.pcall(2, 0);
    return 0;
  });
  // HasKey: whether the keyring (inventory slots 86-117) holds anything; MainMenuBar shows its button then.
  fn("HasKey", (vm) => {
    let has = false;
    for (let slot = INVENTORY.keyring; slot < INVENTORY.keyring + KEYRING_SIZE && !has; slot++) has = inventory.slot(slot) !== undefined;
    vm.push(has ? 1 : undefined);
    return 1;
  });
  // No currencies are tracked yet: the backpack shows none.
  fn("GetBackpackCurrencyInfo", () => 0);
  fn("GetContainerItemPurchaseInfo", () => 0);

  // ---------------------------------------------------------------- tooltips
  const tooltipHost = {
    text: (name: string) => runtime.globalString(name),
    format: (pattern: string, ...args: (string | number)[]) => {
      const { lua } = runtime;
      lua.getGlobal("format");
      lua.pushString(pattern);
      for (const arg of args) lua.push(arg);
      lua.pcall(args.length + 1, 1);
      const text = lua.toString(-1) ?? "";
      lua.pop(1);
      return text;
    },
    color: (name: string) => {
      const { lua } = runtime;
      if (lua.getGlobal(name) !== LuaType.Table) { lua.pop(1); return undefined; }
      const part = (key: string) => { lua.getField(-1, key); const value = lua.toNumber(-1) ?? 1; lua.pop(1); return value; };
      const color = { r: part("r"), g: part("g"), b: part("b") };
      lua.pop(1);
      return color;
    },
    inventoryToken: (type: number) => host.inventoryTypes[type],
    subclassName: (itemClass: number, subclass: number) => tables.itemSubclassName(itemClass, subclass)?.displayName,
    qualityColor: (quality: number) => itemQualityColor(quality),
    classes: () => host.characters.classes(world.player.gender),
    player: world.player,
    spellText: (id: number) => {
      const record = host.spells.records.get(id);
      if (!record) { void host.spells.want([id]); return undefined; }
      return spellDescription(record, spellTextHost) || undefined;
    },
  };
  const spellTextHost = {
    spell: (id: number) => host.spells.records.get(id),
    text: tooltipHost.text,
    format: tooltipHost.format,
    player: world.player,
    home: () => (world.home ? host.characters.zoneName(world.home.area) : undefined),
  };
  const retrieving = (): TooltipContent => {
    const red = tooltipHost.color("RED_FONT_COLOR");
    return { lines: [{ left: runtime.globalString("RETRIEVING_ITEM_INFO") ?? "", ...(red ? { color: red } : {}) }] };
  };
  const content = (entry: number | undefined, state: ItemInstance | undefined, returns?: (number | boolean | undefined)[]): TooltipContent | undefined => {
    if (!entry) return undefined;
    const template = cache.get(entry);
    if (!template) return { ...retrieving(), ...(returns ? { returns } : {}) };
    return { lines: itemTooltip(template, state, tooltipHost), item: { name: template.name, link: link(template) }, ...(returns ? { returns } : {}) };
  };
  // SetInventoryItem(unit, slot): hasItem, hasCooldown, repairCost
  setTooltipContent(runtime, "SetInventoryItem", (vm) => {
    if (!isPlayer(vm, 2)) return undefined;
    const slot = vm.toNumber(3) ?? 0;
    const shown = content(items.equipped(slot), instance(slot), [true, false, 0]);
    return shown && { ...shown, equipped: true };
  });
  setTooltipContent(runtime, "SetHyperlink", (vm) => content(itemIdOf(vm.toString(2) ?? ""), undefined));
  // SetBagItem(bag, slot): hasCooldown, repairCost.
  setTooltipContent(runtime, "SetBagItem", (vm) => {
    const item = inventory.bagItem(vm.toNumber(2) ?? -99, vm.toNumber(3) ?? 0);
    const shown = item ? content(item.entry, asInstance(item), [false, 0]) : undefined;
    // With a vendor open the engine adds what the stack sells for.
    const price = item && host.merchant?.open ? (cache.get(item.entry)?.sellPrice ?? 0) * item.count : 0;
    return shown && price > 0 ? { ...shown, money: price } : shown;
  });
  setTooltipContent(runtime, "SetItemByID", (vm) => content(vm.toNumber(2), undefined));
  // SetAction(slot): items on the bars (spells have no tooltip text yet).
  setTooltipContent(runtime, "SetAction", (vm) => {
    const action = host.spells.action(vm.toNumber(2) ?? 0);
    return action?.type === ACTION_TYPE.item ? content(action.id, undefined, [true]) : undefined;
  });

  // ------------------------------------------------------------------ the loot window (Loot.ts)
  const loot = host.loot;
  const lootRow = (vm: Lua) => loot?.rows()[(vm.toNumber(1) ?? 0) - 1];
  fn("GetNumLootItems", (vm) => { vm.pushNumber(loot?.rows().length ?? 0); return 1; });
  fn("LootSlotIsCoin", (vm) => { vm.push(lootRow(vm)?.coin ? 1 : undefined); return 1; });
  fn("LootSlotIsItem", (vm) => { const row = lootRow(vm); vm.push(row && !row.coin ? 1 : undefined); return 1; });
  // GetLootSlotInfo(slot): texture, item, quantity, quality, locked.
  fn("GetLootSlotInfo", (vm) => {
    const row = lootRow(vm);
    if (!row) return 0;
    vm.pushString(row.icon); vm.pushString(row.name); vm.pushNumber(row.count); vm.pushNumber(row.quality); vm.push(row.locked ? 1 : undefined);
    return 5;
  });
  fn("GetLootSlotLink", (vm) => { vm.push(lootRow(vm)?.link); return 1; });
  fn("LootSlot", (vm) => { loot?.take(vm.toNumber(1) ?? 0); return 0; });
  fn("ConfirmLootSlot", (vm) => { loot?.take(vm.toNumber(1) ?? 0); return 0; });
  fn("CloseLoot", () => { loot?.close(); return 0; });
  fn("IsFishingLoot", (vm) => { vm.push(loot?.lootType === 3 ? 1 : undefined); return 1; });
  // ------------------------------------------------------------------ the vendor's window (Merchant.ts)
  const merchant = host.merchant;
  const merchantItem = (vm: Lua, at = 1) => merchant?.items[(vm.toNumber(at) ?? 0) - 1];
  fn("GetMerchantNumItems", (vm) => { vm.pushNumber(merchant?.items.length ?? 0); return 1; });
  // GetMerchantItemInfo(index): name, texture, price, quantity, numAvailable, isUsable, extendedCost.
  fn("GetMerchantItemInfo", (vm) => {
    const item = merchantItem(vm);
    if (!item) return 0;
    const template = cache.get(item.item);
    vm.push(template?.name); vm.push(icon(item.item)); vm.pushNumber(item.price); vm.pushNumber(item.stack);
    vm.pushNumber(item.stock); vm.pushNumber(1); vm.push(item.extendedCost ? 1 : undefined);
    return 7;
  });
  fn("GetMerchantItemLink", (vm) => { const item = merchantItem(vm); const template = item && cache.get(item.item); vm.push(template ? link(template) : undefined); return 1; });
  fn("GetMerchantItemMaxStack", (vm) => { const item = merchantItem(vm); vm.pushNumber((item && cache.get(item.item)?.stackable) || 1); return 1; });
  fn("GetMerchantItemCostInfo", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; });
  fn("GetMerchantItemCostItem", () => 0);
  fn("BuyMerchantItem", (vm) => { merchant?.buy(vm.toNumber(1) ?? 0, vm.toNumber(2)); return 0; });
  // PickupMerchantItem(index): with an item of the player's on the cursor (dropped on the window) it
  // is sold; otherwise one purchase is bought (the client puts it on the cursor first; not built).
  fn("PickupMerchantItem", (vm) => {
    const held = host.cursor.held;
    if (held && merchant?.open) {
      merchant.sell(held.item.guid);
      host.cursor.clear();
      return 0;
    }
    const index = vm.toNumber(1) ?? 0;
    if (index > 0) merchant?.buy(index);
    return 0;
  });
  fn("GetNumBuybackItems", (vm) => { vm.pushNumber(merchant?.buybackItems().length ?? 0); return 1; });
  const buybackItem = (vm: Lua) => {
    const entry = merchant?.buybackItems()[(vm.toNumber(1) ?? 0) - 1];
    const object = entry ? inventory.item(entry.guid) : undefined;
    return entry && object ? { ...entry, object } : undefined;
  };
  // GetBuybackItemInfo(index): name, texture, price, quantity, numAvailable, isUsable.
  fn("GetBuybackItemInfo", (vm) => {
    const item = buybackItem(vm);
    if (!item) return 0;
    const template = cache.get(item.object.entry);
    vm.push(template?.name); vm.push(icon(item.object.entry)); vm.pushNumber(item.price); vm.pushNumber(item.object.count); vm.pushNumber(-1); vm.pushNumber(1);
    return 6;
  });
  fn("GetBuybackItemLink", (vm) => { const item = buybackItem(vm); const template = item && cache.get(item.object.entry); vm.push(template ? link(template) : undefined); return 1; });
  fn("BuybackItem", (vm) => { merchant?.buyback(vm.toNumber(1) ?? 0); return 0; });
  fn("CanMerchantRepair", (vm) => { vm.push(merchant?.canRepair() ? 1 : undefined); return 1; });
  fn("CanGuildBankRepair", (vm) => { vm.pushNil(); return 1; });
  fn("RepairAllItems", (vm) => { merchant?.repair(0n, vm.toBoolean(1)); return 0; });
  fn("CloseMerchant", () => { merchant?.close(); return 0; });
  // The repair and sell cursors (the hammer, the coin) are not drawn yet; repairing one item is not built.
  let repairMode = false;
  fn("ShowRepairCursor", () => { repairMode = true; return 0; });
  fn("HideRepairCursor", () => { repairMode = false; return 0; });
  fn("InRepairMode", (vm) => { vm.push(repairMode ? 1 : undefined); return 1; });
  for (const name of ["ShowMerchantSellCursor", "ShowBuybackSellCursor"]) fn(name, () => 0);
  for (const name of ["GetGuildBankMoney", "GetGuildBankWithdrawMoney"]) fn(name, (vm) => { vm.pushNumber(0); return 1; });
  setTooltipContent(runtime, "SetMerchantItem", (vm) => content(merchantItem(vm, 2)?.item, undefined));
  setTooltipContent(runtime, "SetBuybackItem", (vm) => {
    const entry = merchant?.buybackItems()[(vm.toNumber(2) ?? 0) - 1];
    const object = entry ? inventory.item(entry.guid) : undefined;
    return object ? content(object.entry, asInstance(object)) : undefined;
  });

  // GameTooltip:SetTradePlayerItem(index) (0x62eff0): the player's item in the slot, as a bag item's;
  // SetTradeTargetItem(index) (0x62f1e0): the other player's, from the update's durability.
  const trade = host.trade;
  setTooltipContent(runtime, "SetTradePlayerItem", (vm) => {
    const held = trade?.playerSlots[(vm.toNumber(2) ?? 0) - 1];
    const item = held && inventory.item(held.guid);
    return item ? content(item.entry, asInstance(item)) : undefined;
  });
  setTooltipContent(runtime, "SetTradeTargetItem", (vm) => {
    const item = trade?.sides[1][(vm.toNumber(2) ?? 0) - 1];
    return item ? content(item.entry, { durability: item.durability, maxDurability: item.maxDurability, flags: 0 }) : undefined;
  });

  setTooltipContent(runtime, "SetLootItem", (vm) => {
    const row = loot?.rows()[(vm.toNumber(2) ?? 0) - 1];
    return row?.link ? content(itemIdOf(row.link), undefined) : undefined;
  });
}
