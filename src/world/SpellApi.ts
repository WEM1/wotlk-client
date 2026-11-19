// The spellbook and action bar functions FrameXML calls (3.3.5a), answered from the character's spells
// (src/world/Spells.ts). The pet's book ("pet") is empty: there is no pet.

import { LuaType, type Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { SpellRecord } from "../gateway/SpellRecords.ts";
import { ACTION_TYPE, AUTO_ATTACK, type Spells } from "./Spells.ts";
import type { Items } from "./Items.ts";

export interface SpellApiHost {
  /** Current power of a type (mana, rage, …). */
  power(type: number): number;
  /** The player's shapeshift form, 0 for none. */
  form(): number;
  /** The action bar a form brings (SpellShapeshiftForm.dbc). */
  bonusBar(form: number): number;
}

export function installSpellApi(runtime: UiRuntime, spells: Spells, items: Items, host: SpellApiHost): void {
  const power = (type: number) => host.power(type);
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const flag = (vm: Lua, value: boolean) => { vm.push(value ? 1 : undefined); return 1; };

  /** A spell from (index, bookType), a spell id, or a spell name. */
  const spellAt = (vm: Lua, at: number): SpellRecord | undefined => {
    const book = vm.toString(at + 1);
    if (book && book.toLowerCase() === "pet") return undefined;
    if (vm.type(at) === LuaType.Number) {
      const value = vm.toNumber(at)!;
      return book !== undefined ? spells.atIndex(value) : spells.records.get(value) ?? spells.atIndex(value);
    }
    const name = vm.toString(at);
    if (!name) return undefined;
    const plain = name.replace(/\(.*\)$/, "");
    for (const record of spells.records.values()) if (record.name === plain && spells.known.has(record.id)) return record;
    return undefined;
  };
  const actionSpell = (vm: Lua): SpellRecord | undefined => {
    const action = spells.action(vm.toNumber(1) ?? 0);
    return action?.type === ACTION_TYPE.spell ? spells.records.get(action.id) : undefined;
  };
  const usable = (record: SpellRecord) => record.manaCost <= power(record.powerType);

  // ---------------------------------------------------------------- spellbook
  fn("GetNumSpellTabs", (vm) => { vm.pushNumber(spells.tabs.length); return 1; });
  // name, texture, offset, numSpells, highestRankOffset, highestRankNumSpells (SpellBookFrame.lua's
  // SpellBook_GetTabInfo uses the last two unless ShowAllSpellRanks is set)
  fn("GetSpellTabInfo", (vm) => {
    const tab = spells.tabs[(vm.toNumber(1) ?? 0) - 1];
    if (!tab) return 0;
    vm.pushString(tab.nameKey ? runtime.globalString(tab.nameKey) ?? "" : tab.name);
    vm.pushString(tab.icon); vm.pushNumber(tab.offset); vm.pushNumber(tab.spells.length);
    vm.pushNumber(tab.highestOffset); vm.pushNumber(tab.highest.length);
    return 6;
  });
  fn("GetKnownSlotFromHighestRankSlot", (vm) => { vm.push(spells.slotFromHighestRank(vm.toNumber(1) ?? 0)); return 1; });
  fn("GetSpellName", (vm) => {
    const record = spellAt(vm, 1);
    if (!record) return 0;
    vm.pushString(record.name); vm.pushString(record.rank);
    return 2;
  });
  fn("GetSpellTexture", (vm) => { vm.push(spellAt(vm, 1)?.icon); return 1; });
  fn("IsPassiveSpell", (vm) => { const record = spellAt(vm, 1); return flag(vm, record !== undefined && spells.isPassive(record)); });
  // name, rank, icon, cost, isFunnel, powerType, castTime, minRange, maxRange
  fn("GetSpellInfo", (vm) => {
    const record = spellAt(vm, 1);
    if (!record) return 0;
    vm.pushString(record.name); vm.pushString(record.rank); vm.pushString(record.icon); vm.pushNumber(record.manaCost);
    vm.pushBoolean(false); vm.pushNumber(record.powerType); vm.pushNumber(record.castTime);
    vm.pushNumber(record.minRange); vm.pushNumber(record.maxRange);
    return 9;
  });
  // The client's spell link, |cff71d5ff|Hspell:<id>|h[<name>]|h|r: 71d5ff is the link color in Wow.exe's color strings.
  fn("GetSpellLink", (vm) => {
    const record = spellAt(vm, 1);
    if (!record) return 0;
    vm.pushString(`|cff71d5ff|Hspell:${record.id}|h[${record.name}]|h|r`);
    vm.pushNumber(record.id);
    return 2;
  });
  // start, duration, enabled: no cooldowns are tracked yet.
  fn("GetSpellCooldown", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(1); return 3; });
  fn("GetSpellCount", (vm) => { vm.pushNumber(0); return 1; });
  fn("IsSpellKnown", (vm) => flag(vm, spells.known.has(vm.toNumber(1) ?? 0)));
  fn("IsUsableSpell", (vm) => {
    const record = spellAt(vm, 1);
    if (!record) return 0;
    vm.push(usable(record) ? 1 : undefined); vm.push(usable(record) ? undefined : 1);
    return 2;
  });
  fn("IsAttackSpell", (vm) => flag(vm, spellAt(vm, 1)?.id === AUTO_ATTACK));
  fn("IsAutoRepeatSpell", (vm) => { vm.pushNil(); return 1; });
  fn("IsCurrentSpell", (vm) => { vm.pushNil(); return 1; });
  fn("IsSelectedSpell", (vm) => { vm.pushNil(); return 1; });
  fn("IsSpellInRange", (vm) => { vm.pushNil(); return 1; });
  fn("SpellHasRange", (vm) => { const record = spellAt(vm, 1); return flag(vm, (record?.maxRange ?? 0) > 0); });
  fn("GetSpellAutocast", () => 0);
  fn("SpellIsTargeting", (vm) => { vm.pushNil(); return 1; });
  fn("SpellCanTargetItem", (vm) => { vm.pushNil(); return 1; });
  fn("FindSpellBookSlotByID", (vm) => { vm.push(spells.indexOf(vm.toNumber(1) ?? 0)); return 1; });
  fn("CastSpell", (vm) => { const record = spellAt(vm, 1); if (record) spells.cast(record.id); return 0; });
  fn("CastSpellByName", (vm) => { const record = spellAt(vm, 1); if (record) spells.cast(record.id); return 0; });
  fn("CastSpellByID", (vm) => { spells.cast(vm.toNumber(1) ?? 0); return 0; });

  // ---------------------------------------------------------------- stances and forms
  // The known spells that put on a form, in form order (warrior: Battle, Defensive, Berserker). The
  // native order for druid forms is not checked yet.
  const forms = () => [...spells.known].map((id) => spells.records.get(id))
    .filter((record): record is SpellRecord => record !== undefined && record.shapeshiftForm > 0)
    .sort((a, b) => a.shapeshiftForm - b.shapeshiftForm);
  fn("GetNumShapeshiftForms", (vm) => { vm.pushNumber(forms().length); return 1; });
  // icon, name, active, castable
  fn("GetShapeshiftFormInfo", (vm) => {
    const record = forms()[(vm.toNumber(1) ?? 0) - 1];
    if (!record) return 0;
    vm.pushString(record.icon); vm.pushString(record.name);
    vm.push(record.shapeshiftForm === host.form() ? 1 : undefined); vm.pushNumber(1);
    return 4;
  });
  fn("GetShapeshiftForm", (vm) => { vm.pushNumber(forms().findIndex((record) => record.shapeshiftForm === host.form()) + 1); return 1; });
  fn("GetShapeshiftFormCooldown", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(1); return 3; });
  fn("CastShapeshiftForm", (vm) => { const record = forms()[(vm.toNumber(1) ?? 0) - 1]; if (record) spells.cast(record.id); return 0; });
  fn("GetBonusBarOffset", (vm) => { vm.pushNumber(host.bonusBar(host.form())); return 1; });

  // ---------------------------------------------------------------- action bar
  fn("HasAction", (vm) => flag(vm, spells.action(vm.toNumber(1) ?? 0) !== undefined));
  // type, id, subtype
  fn("GetActionInfo", (vm) => {
    const action = spells.action(vm.toNumber(1) ?? 0);
    if (!action) return 0;
    vm.pushString(action.type === ACTION_TYPE.item ? "item" : action.type >= ACTION_TYPE.macro && action.type < ACTION_TYPE.item ? "macro" : "spell");
    vm.pushNumber(action.id);
    vm.pushString(action.type === ACTION_TYPE.spell ? "spell" : "");
    return 3;
  });
  // Spells by their icon; items by theirs from the client's Item.dbc (src/world/Items.ts).
  fn("GetActionTexture", (vm) => {
    const action = spells.action(vm.toNumber(1) ?? 0);
    const icon = action?.type === ACTION_TYPE.spell ? spells.records.get(action.id)?.icon
      : action?.type === ACTION_TYPE.item ? items.records.get(action.id)?.icon : undefined;
    vm.push(icon || undefined);
    return 1;
  });
  fn("IsUsableAction", (vm) => {
    const record = actionSpell(vm);
    if (!record) return 0;
    vm.push(usable(record) ? 1 : undefined); vm.push(usable(record) ? undefined : 1);
    return 2;
  });
  fn("IsAttackAction", (vm) => flag(vm, actionSpell(vm)?.id === AUTO_ATTACK));
  fn("ActionHasRange", (vm) => flag(vm, (actionSpell(vm)?.maxRange ?? 0) > 0));
  fn("UseAction", (vm) => {
    const action = spells.action(vm.toNumber(1) ?? 0);
    if (action?.type === ACTION_TYPE.spell) spells.cast(action.id);
    return 0;
  });
}
