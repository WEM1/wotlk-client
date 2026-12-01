// The spellbook and action bar functions FrameXML calls (3.3.5a), answered from the character's spells
// (src/world/Spells.ts). The pet's book ("pet") is empty: there is no pet.

import { macroIdOf, type Macros } from "./Macros.ts";
import { macroIcon } from "./MacroApi.ts";
import { LuaType, type Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { SpellRecord } from "../gateway/SpellRecords.ts";
import { inSpellRange, type RangeTarget, type RangeUnit } from "./SpellRange.ts";
import { ACTION_TYPE, AUTO_ATTACK, type Spells } from "./Spells.ts";
import type { Items } from "./Items.ts";

export interface SpellApiHost {
  /** A unit token's GUID (0x60c1c0). */
  unitGuid?(token: string): bigint | undefined;
  /** The macros the action bar's macro actions name (Macros.ts). */
  readonly macros?: Macros;
  /** Current power of a type (mana, rage, …). */
  power(type: number): number;
  /** The player's shapeshift form, 0 for none. */
  form(): number;
  /** The action bar a form brings (SpellShapeshiftForm.dbc). */
  bonusBar(form: number): number;
  /** The spell the player casts or channels now. */
  currentSpell?(): number | undefined;
  /** Whether a cast of this spell was asked for and has not gone off or failed (0x805f30's list). */
  pendingSpell?(id: number): boolean;
  /** Whether the player auto attacks (has an attack target). */
  autoAttacking?(): boolean;
  /** A unit token's GUID. */
  unitGuid?(token: string): bigint | undefined;
  /** The cursor's spell, and holding one or emptying it (ItemCursor). */
  cursorSpell?(): number | undefined;
  holdSpell?(id: number): void;
  clearCursor?(): void;
  /** The player and a unit for the range test (SpellRange.ts); no token: the target. Undefined when unknown. */
  rangeCaster?(): RangeUnit | undefined;
  rangeTarget?(token: string | undefined): RangeTarget | undefined;
  /** The spell the player repeats automatically (Shoot, Auto Shot), when it does. */
  autoRepeatSpell?(): number | undefined;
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
    if (action?.type === ACTION_TYPE.spell) return spells.records.get(action.id);
    // A macro's spell (Macros.resolveMacro).
    const macroId = macroIdOf(action);
    const macro = macroId === undefined ? undefined : host.macros?.byId(macroId);
    const spell = macro ? host.macros!.resolve(macro).spell : undefined;
    return spell === undefined ? undefined : spells.records.get(spell);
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
  // IsCurrentSpell(spell[, book]) (0x541500 -> 0x806030): the spell is being cast or waits for its
  // target (0x805f30); one whose first effect is 78 (Attack) while the auto attack runs (the player's
  // +0xa20); the spell repeating. Not built: effect 47 (the open trade skill window's) and the
  // active stance or form test (0x7fde50 / 0x802cb0).
  fn("IsCurrentSpell", (vm) => {
    const record = spellAt(vm, 1);
    if (!record) return flag(vm, false);
    if (host.currentSpell?.() === record.id || host.pendingSpell?.(record.id)) return flag(vm, true);
    if (record.text.effects[0]?.effect === 78) return flag(vm, host.autoAttacking?.() === true);
    return flag(vm, host.autoRepeatSpell?.() === record.id);
  });
  fn("IsSelectedSpell", (vm) => { vm.pushNil(); return 1; });
  // IsSpellInRange(spell[, book], unit) (0x541c60) and IsActionInRange(slot[, unit]) (0x5a9d50 -> 0x5a94c0):
  // 1, 0, or nil when the spell cannot take the unit (0x809610, SpellRange.ts). IsSpellInRange needs a
  // unit token; IsActionInRange without one measures to the target. Items' actions: nil (not built).
  const rangeAnswer = (vm: Lua, record: SpellRecord | undefined, token: string | undefined) => {
    const caster = host.rangeCaster?.();
    const target = host.rangeTarget?.(token);
    vm.push(record && caster && target ? inSpellRange(record, caster, target) : undefined);
    return 1;
  };
  fn("IsSpellInRange", (vm) => {
    const book = vm.toString(2)?.toLowerCase();
    const tokenAt = book === "spell" || book === "pet" ? 3 : 2;
    const token = vm.toString(tokenAt);
    if (token === undefined) { vm.pushNil(); return 1; }
    return rangeAnswer(vm, spellAt(vm, 1), token);
  });
  fn("SpellHasRange", (vm) => { const record = spellAt(vm, 1); return flag(vm, (record?.maxRange ?? 0) > 0); });
  fn("GetSpellAutocast", () => 0);
  // Targeting mode (Spells.targeting): SpellIsTargeting 0x7fdcd0, SpellCanTargetItem 0x7fdd10 (mask 0x4010),
  // SpellStopTargeting 0x809e30 (1 when one was aimed), SpellTargetUnit 0x80dc00.
  fn("SpellIsTargeting", (vm) => flag(vm, spells.targeting !== undefined));
  // SpellCanTargetUnit(unit) (0x804190): with a spell waiting for a target, whether it takes the unit.
  fn("SpellCanTargetUnit", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: SpellCanTargetUnit("unit")');
    const guid = host.unitGuid?.(vm.toString(1)!);
    return flag(vm, guid !== undefined && spells.canTargetUnit(guid));
  });
  fn("SpellCanTargetItem", (vm) => flag(vm, ((spells.targeting?.mask ?? 0) & 0x4010) !== 0));
  // SpellStopTargeting and SpellTargetUnit (Spell_C_Scripts): protected (CanPerformAction 2).
  fn("SpellStopTargeting", (vm) => { if (!runtime.protectedActions.canPerform(2, "SpellStopTargeting")) return 0; return flag(vm, spells.stopTargeting()); });
  fn("SpellTargetUnit", (vm) => {
    if (!runtime.protectedActions.canPerform(2, "SpellTargetUnit")) return 0;
    const guid = host.unitGuid?.(vm.toString(1) ?? "");
    if (guid !== undefined) spells.castOnUnit(guid);
    return 0;
  });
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
    // A macro (0x5a8f10): "macro" and the macro's place (0x564ab0 + 1).
    const macroId = macroIdOf(action);
    if (macroId !== undefined) {
      vm.pushString("macro");
      vm.pushNumber(host.macros?.placeOf(host.macros.byId(macroId)) ?? 0);
      return 2;
    }
    vm.pushString(action.type === ACTION_TYPE.item ? "item" : "spell");
    vm.pushNumber(action.id);
    vm.pushString(action.type === ACTION_TYPE.spell ? "spell" : "");
    return 3;
  });
  // Spells by their icon; items by theirs from the client's Item.dbc (src/world/Items.ts).
  fn("GetActionTexture", (vm) => {
    const action = spells.action(vm.toNumber(1) ?? 0);
    const macroId = macroIdOf(action);
    const macro = macroId === undefined ? undefined : host.macros?.byId(macroId);
    // A question-mark macro shows its spell's or item's icon (0x566ac0).
    const shown = macro && macro.icon.toLowerCase() === "inv_misc_questionmark" ? host.macros!.resolve(macro) : {};
    const icon = shown.spell !== undefined ? spells.records.get(shown.spell)?.icon
      : shown.item !== undefined ? items.records.get(shown.item)?.icon
      : macro ? macroIcon(macro) : action?.type === ACTION_TYPE.spell ? spells.records.get(action.id)?.icon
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
  // IsCurrentAction(slot) (Wow.exe 0x5aad40 -> 0x5aa240 -> 0x806030): a spell action that is being
  // cast or channelled; one whose first effect is SPELL_EFFECT_ATTACK (78) while the player has an
  // attack target, and one asked for whose cast is still open (a next-swing spell until its swing).
  // Not built: the open trade skill (effect 47), auras that make a spell current, macros, items, companions.
  fn("IsCurrentAction", (vm) => {
    if (vm.toNumber(1) === undefined) return vm.raise("Usage: IsCurrentAction(slot)");
    const record = actionSpell(vm);
    if (!record) return flag(vm, false);
    if (host.currentSpell?.() === record.id || host.pendingSpell?.(record.id)) return flag(vm, true);
    return flag(vm, record.text.effects[0]?.effect === 78 && host.autoAttacking?.() === true);
  });
  // IsAutoRepeatAction(slot) (0x5a9c10 -> 0x5a9470): the action's spell is the one repeating (0xd397d0 / 0xd397cc).
  fn("IsAutoRepeatAction", (vm) => {
    if (vm.toNumber(1) === undefined) return vm.raise("Usage: IsAutorepeatAction(slot)");
    const record = actionSpell(vm);
    return flag(vm, record !== undefined && host.autoRepeatSpell?.() === record.id);
  });
  // PickupSpell(spell[, book]) (0x541200 -> 0x53baf0): the cursor empties (0x519280); the same spell again
  // stays dropped, otherwise a spell goes onto it only when it held none. Not built: the pet book
  // (0x520a80) and the pickup and drop sounds.
  fn("PickupSpell", (vm) => {
    const record = spellAt(vm, 1);
    // CGSpellBook::PickupSpell: protected out of combat (CanPerformAction 14).
    if (!runtime.protectedActions.canPerform(14, "PickupSpell")) return 0;
    const current = host.cursorSpell?.();
    host.clearCursor?.();
    if (record && record.id !== current && current === undefined) host.holdSpell?.(record.id);
    return 0;
  });
  fn("ActionHasRange", (vm) => flag(vm, (actionSpell(vm)?.maxRange ?? 0) > 0));
  fn("IsActionInRange", (vm) => {
    if (vm.toNumber(1) === undefined) { vm.pushNil(); return 1; }
    return rangeAnswer(vm, actionSpell(vm), vm.toString(2));
  });
}
