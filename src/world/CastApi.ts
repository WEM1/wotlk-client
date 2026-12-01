// The cast bar, cooldowns and using items, for FrameXML (3.3.5a): UnitCastingInfo, SpellStopCasting,
// GetSpellCooldown, GetActionCooldown, the item cooldowns, and UseContainerItem / UseInventoryItem /
// UseItemByName / UseAction, which equip an equippable item or cast an item's use spell.
//
// CMSG_USE_ITEM as AzerothCore reads it (Handlers/SpellHandler.cpp HandleUseItemOpcode, then
// SpellCastTargets::Read): bag u8, slot u8, cast count u8, spell u32, item GUID u64, glyph index u32,
// cast flags u8, target mask u32 (0: the caster). CMSG_CANCEL_CAST: a counter u8, the spell u32.
// Equipping is CMSG_AUTOEQUIP_ITEM (bag, slot). Positions are the server's (ItemCursor.serverPosition).
// Installed after the spell and item functions: these answers replace theirs.

import { macroIdOf, type Macros } from "./Macros.ts";
import { OPCODES } from "../generated/protocol.ts";
import { LuaType, type Lua } from "../lua/Lua.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { Casting, Cooldown } from "./Casting.ts";
import { useSpell, type ItemCache } from "./ItemCache.ts";
import { BACKPACK, WORN_BAGS, type Inventory, type InventoryItem } from "./Inventory.ts";
import { cursorHoldsAction, needsBindConfirm, placeAction, serverPosition, type ItemCursor, type ItemLocation } from "./ItemCursor.ts";
import { ACTION_TYPE, TARGET_FLAG, type Spells } from "./Spells.ts";
import type { PetBar } from "./PetBar.ts";

export interface CastApiHost {
  /** The macros a macro action runs (Macros.ts). */
  readonly macros?: Macros;
  readonly casting: Casting;
  readonly spells: Spells;
  readonly inventory: Inventory;
  readonly cache: ItemCache;
  send(opcode: number, payload: Uint8Array): void;
  /** The selected unit's GUID (its cast bar). */
  target?(): bigint | undefined;
  /** The controlled unit's bar: its slots cast as that unit. */
  readonly petBar?: PetBar;
  /** The cursor: UseAction puts down what it holds. */
  readonly cursor?: ItemCursor;
  /** With a vendor's window open a bag item is sold instead of used (answers whether it was). */
  sell?(item: bigint): boolean;
}

/** CMSG_USE_ITEM on the caster itself (target mask 0), no glyph, no cast flags. */
export function useItemPayload([bag, slot]: [number, number], castCount: number, spellId: number, itemGuid: bigint): Uint8Array {
  return new PacketWriter().u8(bag).u8(slot).u8(castCount).u32(spellId).u64(itemGuid).u32(0).u8(0).u32(0).toUint8Array();
}

export function installCastApi(runtime: UiRuntime, host: CastApiHost): void {
  const { casting, spells, inventory, cache } = host;
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  /** start (s), duration (s), enable: no cooldown reads 0, 0, 1. */
  const pushCooldown = (vm: Lua, cooldown: Cooldown | undefined) => {
    vm.pushNumber(cooldown ? cooldown.start / 1000 : 0);
    vm.pushNumber(cooldown ? cooldown.duration / 1000 : 0);
    vm.pushNumber(1);
    return 3;
  };
  const itemCooldown = (entry: number | undefined) => {
    const spell = entry ? useSpell(cache.get(entry)) : undefined;
    return spell ? casting.cooldown(spell.id, spell) : undefined;
  };
  /** The first bag slot holding an item (UseItemByName, an item on the action bar). */
  const findItem = (entry: number): ItemLocation | undefined => {
    for (let bag = BACKPACK; bag <= WORN_BAGS; bag++) {
      for (let slot = 1; slot <= inventory.bagSize(bag); slot++) if (inventory.bagItem(bag, slot)?.entry === entry) return { bag, slot };
    }
    return undefined;
  };
  const itemAt = (location: ItemLocation): InventoryItem | undefined =>
    "inventory" in location ? inventory.slot(location.inventory - 1) : inventory.bagItem(location.bag, location.slot);

  /** Use an item where it lies: put it on if it can be worn (from a bag), else cast its use spell. */
  const use = (location: ItemLocation) => {
    const item = itemAt(location);
    if (item && "bag" in location && host.sell?.(item.guid)) return;
    const template = item && cache.get(item.entry);
    const position = serverPosition(location);
    if (!item || !template || !position) return;
    const spell = useSpell(template);
    if (!spell) {
      if (template.inventoryType > 0 && "bag" in location) {
        const payload = new PacketWriter().u8(position[0]).u8(position[1]).toUint8Array();
        // An unbound bind-on-equip item asks first (Wow.exe 0x6dfda6..0x6dfe31: AUTOEQUIP_BIND_CONFIRM 0x110 with
        // the pending index; on the yes CMSG_AUTOEQUIP_ITEM, 0x6dfe89), ItemCursor.needsBindConfirm.
        if (host.cursor && needsBindConfirm(item, template.bonding)) {
          runtime.fireEvent("AUTOEQUIP_BIND_CONFIRM", host.cursor.queue({ opcode: OPCODES.CMSG_AUTOEQUIP_ITEM, payload }));
          return;
        }
        host.send(OPCODES.CMSG_AUTOEQUIP_ITEM, payload);
      }
      return;
    }
    const cooldown = casting.cooldown(spell.id, spell);
    if (cooldown) return; // the client refuses a cooling item itself
    // A use spell aimed at an item or a spot waits for one (targeting mode, Spells.startTargeting).
    const aim = (record: { targets: number } | undefined) => {
      const mask = record?.targets ?? 0;
      if ((mask & (TARGET_FLAG.destination | TARGET_FLAG.item | TARGET_FLAG.tradeItem)) !== 0) {
        spells.startTargeting(spell.id, mask, { position, guid: item.guid });
        return;
      }
      host.send(OPCODES.CMSG_USE_ITEM, useItemPayload(position, spells.nextCastCount(), spell.id, item.guid));
      casting.sent(spell.id, spell);
    };
    const record = spells.records.get(spell.id);
    if (record) aim(record);
    else void spells.want([spell.id]).then(() => aim(spells.records.get(spell.id)), () => aim(undefined));
  };

  // name, rank, display name, icon, start (ms), end (ms), trade skill, cast id, not interruptible
  fn("UnitCastingInfo", (vm) => {
    const token = (vm.toString(1) ?? "").toLowerCase();
    const target = host.target?.();
    const cast = token === "player" ? casting.cast : token === "target" && target !== undefined ? casting.castOf(target) : undefined;
    const record = cast && spells.records.get(cast.spellId);
    if (!cast || !record) return 0;
    vm.pushString(record.name); vm.pushString(record.rank); vm.pushString(record.name); vm.pushString(record.icon);
    vm.pushNumber(cast.start); vm.pushNumber(cast.end); vm.pushNil(); vm.pushNumber(cast.castId); vm.pushNil();
    return 9;
  });
  // name, rank, display name, icon, start (ms), end (ms), trade skill, not interruptible
  fn("UnitChannelInfo", (vm) => {
    const token = (vm.toString(1) ?? "").toLowerCase();
    const target = host.target?.();
    const channel = token === "player" ? casting.channel : token === "target" && target !== undefined ? casting.channelOf(target) : undefined;
    const record = channel && spells.records.get(channel.spellId);
    if (!channel || !record) return 0;
    vm.pushString(record.name); vm.pushString(record.rank); vm.pushString(record.name); vm.pushString(record.icon);
    vm.pushNumber(channel.start); vm.pushNumber(channel.end); vm.pushNil(); vm.pushNil();
    return 8;
  });
  fn("SpellStopCasting", (vm) => {
    // Protected (CanPerformAction 2): refused, it answers nil.
    if (!runtime.protectedActions.canPerform(2, "SpellStopCasting")) { vm.pushNil(); return 1; }
    const cast = casting.cast;
    if (!cast) { vm.pushNil(); return 1; }
    host.send(OPCODES.CMSG_CANCEL_CAST, new PacketWriter().u8(0).u32(cast.spellId).toUint8Array());
    vm.pushNumber(1);
    return 1;
  });

  // GetSpellCooldown(spell): by spellbook index (with a book type), id or name.
  fn("GetSpellCooldown", (vm) => {
    let id: number | undefined;
    if (vm.type(1) === LuaType.Number) id = vm.isNoneOrNil(2) ? spells.records.get(vm.toNumber(1)!)?.id ?? vm.toNumber(1)! : spells.atIndex(vm.toNumber(1)!)?.id;
    else {
      const name = (vm.toString(1) ?? "").replace(/\(.*\)$/, "");
      id = [...spells.records.values()].find((record) => record.name === name && spells.known.has(record.id))?.id;
    }
    return pushCooldown(vm, id === undefined ? undefined : casting.cooldown(id));
  });
  fn("GetActionCooldown", (vm) => {
    const action = spells.action(vm.toNumber(1) ?? 0);
    // A macro's spell or item (Macros.resolveMacro) gives the macro's cooldown.
    const macroId = macroIdOf(action);
    const macro = macroId === undefined ? undefined : host.macros?.byId(macroId);
    const shown = macro ? host.macros!.resolve(macro) : undefined;
    const cooldown = shown ? (shown.spell !== undefined ? casting.cooldown(shown.spell) : shown.item !== undefined ? itemCooldown(shown.item) : undefined)
      : action?.type === ACTION_TYPE.spell ? casting.cooldown(action.id) : action?.type === ACTION_TYPE.item ? itemCooldown(action.id) : undefined;
    return pushCooldown(vm, cooldown);
  });
  fn("GetContainerItemCooldown", (vm) => pushCooldown(vm, itemCooldown(inventory.bagItem(vm.toNumber(1) ?? -99, vm.toNumber(2) ?? 0)?.entry)));
  fn("GetInventoryItemCooldown", (vm) => pushCooldown(vm, itemCooldown(inventory.slot((vm.toNumber(2) ?? 0) - 1)?.entry)));
  fn("GetItemCooldown", (vm) => pushCooldown(vm, itemCooldown(vm.toNumber(1) ?? undefined)));

  fn("UseContainerItem", (vm) => { use({ bag: vm.toNumber(1) ?? -99, slot: vm.toNumber(2) ?? 0 }); return 0; });
  fn("UseInventoryItem", (vm) => { use({ inventory: vm.toNumber(1) ?? 0 }); return 0; });
  fn("UseItemByName", (vm) => {
    const name = vm.toString(1) ?? "";
    const entry = cache.byName(name)?.entry ?? Number(/item:(\d+)/.exec(name)?.[1] ?? NaN);
    const location = Number.isFinite(entry) ? findItem(entry) : undefined;
    if (location) use(location);
    return 0;
  });
  // UseAction(slot): a spell is cast, an item used from the bags.
  // UseAction(slot[, unit[, button]]) (0x5ac000 -> 0x5abbc0): with something on the cursor it is PlaceAction
  // (0x5ab120); else the slot's spell is cast or its item used.
  fn("UseAction", (vm) => {
    const slot = Math.trunc(vm.toNumber(1) ?? 0);
    if (host.cursor && cursorHoldsAction(host.cursor) && (slot - 1 < 0x78 || slot - 1 > 0x83)) { placeAction(host.cursor, spells, slot); return 0; }
    // A vehicle or possess bar slot (121-130 while PetBar is active) is the controlled unit's own cast
    // (0x5abbc0 -> 0x5d4210): CMSG_PET_CAST_SPELL (u64 caster, u8 cast count, u32 spell, u8 cast flags,
    // the targets: the target unit, else none). Not built: its own checks and targeting mode.
    const vehicleSpell = host.petBar?.spellAt(slot);
    if (vehicleSpell !== undefined && host.petBar) {
      // One aimed at a spot (Targets 0x40) waits for it, as a cast of the vehicle's own.
      const mask = spells.records.get(vehicleSpell)?.targets ?? 0;
      if ((mask & TARGET_FLAG.destination) !== 0) {
        spells.startTargeting(vehicleSpell, mask, undefined, host.petBar.guid);
        return 0;
      }
      const target = host.target?.();
      const packet = new PacketWriter().u64(host.petBar.guid).u8(spells.nextCastCount()).u32(vehicleSpell).u8(0);
      if (target !== undefined) packet.u32(0x2).packedGuid(target); else packet.u32(0);
      host.send(OPCODES.CMSG_PET_CAST_SPELL, packet.toUint8Array());
      return 0;
    }
    const action = spells.action(slot);
    // A macro action runs its macro (0x5abbc0 -> 0x564db0).
    const macroId = macroIdOf(action);
    if (macroId !== undefined) {
      const macro = host.macros?.byId(macroId);
      if (macro) host.macros!.run(macro.body, macro, vm.toString(3) ?? undefined);
      return 0;
    }
    if (action?.type === ACTION_TYPE.spell) spells.cast(action.id);
    else if (action?.type === ACTION_TYPE.item) {
      const location = findItem(action.id);
      if (location) use(location);
    }
    return 0;
  });
}
