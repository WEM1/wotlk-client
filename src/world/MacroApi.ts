// The macro Lua functions, as Wow.exe 12340 builds them (UIMacros.cpp; addresses at each), over
// Macros.ts. A macro is named by its place (1-72) or its name (0x566df0; the name case not counted,
// 0x566330).
// The icon lists come from the gateway's listing of Interface\Icons (Macros.macroIconLists).
// Not built: the icon a #show line or the first spell
// gives a question-mark macro (0x566ac0), macros on the cursor and the action bars (PickupMacro), the
// running macro's button (GetRunningMacro / GetRunningMacroButton), StopMacro, and the gate 0x5191c0
// the editing functions ask first.

import { type Lua, LuaType } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { macroAction, macroIdOf, type Macro, type Macros } from "./Macros.ts";
import type { ItemCursor } from "./ItemCursor.ts";

export interface MacroApiHost {
  readonly macros: Macros;
  /** The spellbook's spells by name (the highest rank without one), an item by name, a slot's item. */
  spellByName?(name: string): number | undefined;
  itemByName?(name: string): number | undefined;
  slotItem?(numbers: number[]): number | undefined;
  /** A spell's name and rank, an item's name, for GetMacroSpell / GetMacroItem. */
  spellName?(id: number): { name: string; rank: string } | undefined;
  itemName?(id: number): { name: string; link: string } | undefined;
  /** The macro and item icon lists (macroIconLists), once the gateway listed them. */
  icons?(): { macro: string[]; item: string[] } | undefined;
  readonly cursor?: ItemCursor;
  /** An action slot's content (Spells.action). */
  action(slot: number): { type: number; id: number } | undefined;
}

/** A macro's icon as a texture path (0x566ac0 for a stored icon). */
export function macroIcon(macro: Macro): string | undefined {
  return macro.icon ? `Interface\\Icons\\${macro.icon}` : undefined;
}


export function installMacroApi(runtime: UiRuntime, host: MacroApiHost): void {
  const { macros } = host;
  // A macro's spell or item (Macros.resolveMacro): the conditions through the interface's own
  // SecureCmdOptionParse, the commands from the locale's SLASH_* globals.
  const vm = runtime.lua;
  macros.resolver = {
    slash: (name) => {
      const out: string[] = [];
      for (let i = 1; i <= 9; i++) { const value = runtime.globalString(`SLASH_${name}${i}`); if (value) out.push(value); }
      return out;
    },
    options: (text) => {
      vm.getGlobal("SecureCmdOptionParse");
      vm.pushString(text);
      try { vm.pcall(1, 1); } catch { return undefined; }
      const value = vm.type(-1) === LuaType.String ? vm.toString(-1) : undefined;
      vm.pop(1);
      return value;
    },
    itemByName: (name) => host.itemByName?.(name),
    spellByName: (name) => host.spellByName?.(name),
    slotItem: (numbers) => host.slotItem?.(numbers),
  };
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const iconPath = (icon: string) => (icon ? `Interface\\Icons\\${icon}` : undefined);
  /** 0x566df0: a place or a name. */
  const macroAt = (vm: Lua, index: number): Macro | undefined => {
    if (vm.type(index) === LuaType.Number) return macros.at(Math.round(vm.toNumber(index)!));
    if (vm.type(index) === LuaType.String) return macros.byName(vm.toString(index)!);
    return undefined;
  };
  const lists = () => host.icons?.() ?? { macro: ["INV_Misc_QuestionMark"], item: ["INV_Misc_QuestionMark"] };
  const iconAt = (index: number | undefined) => { const list = lists().macro; return index !== undefined && index >= 1 && index <= list.length ? list[index - 1] : undefined; };

  // GetNumMacros (0x564bb0): the account's count, the character's.
  fn("GetNumMacros", (vm) => { vm.pushNumber(macros.lists[0].length); vm.pushNumber(macros.lists[1].length); return 2; });
  // GetMacroInfo(place or name) (0x566eb0): name, the icon's texture, body.
  fn("GetMacroInfo", (vm) => {
    const macro = macroAt(vm, 1);
    if (!macro) return 0;
    vm.pushString(macro.name);
    vm.push(iconPath(macro.icon));
    vm.pushString(macro.body);
    return 3;
  });
  fn("GetMacroBody", (vm) => {
    const macro = macroAt(vm, 1);
    if (!macro) return 0;
    vm.pushString(macro.body);
    return 1;
  });
  // GetMacroIndexByName(name) (0x5666a0): its place, 0 for none.
  fn("GetMacroIndexByName", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise("Usage: GetMacroIndexByName(name)");
    vm.pushNumber(macros.placeOf(macros.byName(vm.toString(1)!)));
    return 1;
  });
  // CreateMacro(name, iconIndex, body, perCharacter) (0x568160 -> 0x568020): the new macro's place.
  fn("CreateMacro", (vm) => {
    if ((vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) || vm.toNumber(2) === undefined) {
      return vm.raise("Usage: CreateMacro(name, iconIndex, body, perCharacter)");
    }
    // Protected out of combat (CanPerformAction 12, UIMacros_Scripts).
    if (!runtime.protectedActions.canPerform(12, "CreateMacro")) return 0;
    const name = vm.toString(1) ?? "";
    if (!name) return vm.raise("CreateMacro() failed, no name specified");
    const icon = iconAt(Math.round(vm.toNumber(2)!)) ?? "";
    const body = vm.type(3) === LuaType.String || vm.type(3) === LuaType.Number ? vm.toString(3) : undefined;
    const perCharacter = vm.toBoolean(4);
    const macro = macros.create(name, icon, body, perCharacter ? 1 : 0);
    if (!macro) return vm.raise("CreateMacro() failed, already have 36 macros");
    vm.pushNumber(macros.placeOf(macro));
    return 1;
  });
  // EditMacro(place or name, name, iconIndex, body) (0x566fa0 -> 0x566cd0): its place after.
  fn("EditMacro", (vm) => {
    if (!runtime.protectedActions.canPerform(12, "EditMacro")) return 0;
    const macro = macroAt(vm, 1);
    if (macro) {
      const name = vm.type(2) === LuaType.String || vm.type(2) === LuaType.Number ? vm.toString(2) : undefined;
      const icon = vm.toNumber(3) !== undefined ? iconAt(Math.round(vm.toNumber(3)!)) : undefined;
      const body = vm.type(4) === LuaType.String || vm.type(4) === LuaType.Number ? vm.toString(4) : undefined;
      macros.edit(macro, name, icon, body);
    }
    vm.pushNumber(macros.placeOf(macro));
    return 1;
  });
  // DeleteMacro(place or name) (0x566f70 -> 0x566d50).
  fn("DeleteMacro", (vm) => {
    if (!runtime.protectedActions.canPerform(12, "DeleteMacro")) return 0;
    const macro = macroAt(vm, 1);
    if (macro) macros.delete(macro);
    return 0;
  });
  // RunMacro(place or name[, button]) (0x566e80) and RunMacroText(text[, button]) (0x566400): 0x564db0.
  // RunMacro and RunMacroText run through CGUIMacros::RunMacro, protected (CanPerformAction 3) before
  // it looks at the macro.
  fn("RunMacro", (vm) => {
    const macro = macroAt(vm, 1);
    if (!runtime.protectedActions.canPerform(3, "RunMacro")) return 0;
    if (macro) macros.run(macro.body, macro, vm.toString(2) ?? undefined);
    return 0;
  });
  // StopMacro (0x564b90), GetRunningMacro (0x564c10: its place, nil for text), GetRunningMacroButton (0x564c70).
  // StopMacro: protected (CanPerformAction 3).
  fn("StopMacro", () => { if (runtime.protectedActions.canPerform(3, "StopMacro")) macros.stop(); return 0; });
  fn("GetRunningMacro", (vm) => { vm.push(macros.running ? macros.placeOf(macros.running) : undefined); return 1; });
  fn("GetRunningMacroButton", (vm) => { vm.push(macros.runningButton); return 1; });
  fn("RunMacroText", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: RunMacroText("text" [, "button"])');
    if (!runtime.protectedActions.canPerform(3, "RunMacroText")) return 0;
    macros.run([...vm.toString(1)!].slice(0, 1023).join(""), undefined, vm.toString(2) ?? undefined);
    return 0;
  });
  // GetMacroSpell(place or name) / GetMacroItem: the spell's name and rank, the item's name and link,
  // that the macro shows now.
  fn("GetMacroSpell", (vm) => {
    const macro = macroAt(vm, 1);
    const spell = macro ? macros.resolve(macro).spell : undefined;
    const named = spell === undefined ? undefined : host.spellName?.(spell);
    if (!named) return 0;
    vm.pushString(named.name); vm.pushString(named.rank);
    return 2;
  });
  fn("GetMacroItem", (vm) => {
    const macro = macroAt(vm, 1);
    const item = macro ? macros.resolve(macro).item : undefined;
    const named = item === undefined ? undefined : host.itemName?.(item);
    if (!named) return 0;
    vm.pushString(named.name); vm.pushString(named.link);
    return 2;
  });
  // PickupMacro(place or name) (0x5674f0 -> 0x520be0): the macro onto the cursor, as an action.
  fn("PickupMacro", (vm) => {
    // Protected out of combat (CanPerformAction 14).
    if (!runtime.protectedActions.canPerform(14, "PickupMacro")) return 0;
    const macro = macroAt(vm, 1);
    if (macro && host.cursor) { const action = macroAction(macro.id); host.cursor.holdAction(action.type, action.id); }
    return 0;
  });
  // CursorHasMacro (0x515180).
  fn("CursorHasMacro", (vm) => { vm.push(macroIdOf(host.cursor?.action) !== undefined ? 1 : undefined); return 1; });
  // GetActionText(slot) (0x5a7d90): a macro's name, else nil (equipment sets not built).
  fn("GetActionText", (vm) => {
    if (vm.toNumber(1) === undefined) return vm.raise("Usage: GetActionText(slot)");
    const id = macroIdOf(host.action(Math.trunc(vm.toNumber(1)!)));
    vm.push(id === undefined ? undefined : macros.byId(id)?.name);
    return 1;
  });
  // The icon lists (0x565c20 / 0x564d70): GetMacroIconInfo(index) (0x564e90) and GetMacroItemIconInfo
  // (0x564f60) give "Interface\Icons\<name>", "" past the end.
  const iconInfo = (list: "macro" | "item", usage: string) => (vm: Lua) => {
    if (vm.toNumber(1) === undefined) return vm.raise(usage);
    const names = lists()[list];
    const index = Math.round(vm.toNumber(1)!);
    vm.pushString(index >= 1 && index <= names.length ? iconPath(names[index - 1]!)! : "");
    return 1;
  };
  fn("GetNumMacroIcons", (vm) => { vm.pushNumber(lists().macro.length); return 1; });
  fn("GetNumMacroItemIcons", (vm) => { vm.pushNumber(lists().item.length); return 1; });
  fn("GetMacroIconInfo", iconInfo("macro", "Usage: GetMacroIconInfo(index)"));
  fn("GetMacroItemIconInfo", iconInfo("item", "Usage: GetMacroItemIconInfo(index)"));
}
