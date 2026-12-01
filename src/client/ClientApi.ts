// The Lua API Wow.exe registers (tools/re/wow-api.json, made by tools/re/api-inventory.py from the
// client's registration tables), grouped as tools/api-ledger.ts reads it, and the named error for a
// function this client does not have yet.
//
// The same holds for widget methods: a method table of Wow.exe whose type (METHOD_KINDS) a widget
// type is or inherits from gives that type every method of the table it lacks, raising
// `<Type>:<name> is not implemented in wotlk-client`.
//
// A function the native client has but this one lacks must not look absent (an add-on would take
// another path, `if Func then`) nor do nothing: it exists and raises
// `<name> is not implemented in wotlk-client` when called, so whoever tests an add-on sees the gap.

import tables from "../../tools/re/wow-api.json" with { type: "json" };
import { isA, type ObjectType } from "../ui/objects.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

export interface ApiTable { readonly table: string; readonly entries: readonly (readonly [string, string])[] }

/** The widget type a method table belongs to, by a method only that type has (checked in this order). */
export const METHOD_KINDS: readonly (readonly [marker: string, kind: string])[] = [
  ["CreateTexture", "Frame"], ["SetTexCoord", "Texture"], ["SetMaxLetters", "EditBox"], ["GetStringWidth", "FontString"],
  ["ScrollUp", "ScrollingMessageFrame"], ["AddMessage", "MessageFrame"], ["SetHyperlinkFormat", "SimpleHTML"],
  ["SetChecked", "CheckButton"], ["GetButtonState", "Button"], ["SetThumbTexture", "Slider"], ["SetStatusBarColor", "StatusBar"],
  ["SetScrollChild", "ScrollFrame"], ["Undress", "DressUpModel"], ["InitializeTabardColors", "TabardModel"], ["SetCreature", "PlayerModel"],
  // ModelFFX: its four light methods on top of Model's (Wow.exe 0x4e6bc0: 0x9603d0, then 0x8167e0 with 0xac465c).
  ["AddCharacterLight", "ModelFFX"], ["SetModel", "Model"], ["StartMovie", "MovieFrame"], ["SetColorWheelTexture", "ColorSelect"], ["SetCooldown", "Cooldown"],
  ["SetMaskTexture", "Minimap"], ["AddFontStrings", "GameTooltip"], ["CreateAnimation", "AnimationGroup"], ["SetDegrees", "Rotation"],
  ["SetCurve", "Path"], ["SetDuration", "Animation"], ["SetOrder", "ControlPoint"], ["SetOrigin", "Scale"], ["Finish", "Animation"], ["IsProtected", "Region"],
  ["SetFontObject", "Font"],
];
/** GlueXML's own registration tables lie in this address range. */
export const isGlueTable = (address: number) => address >= 0xac3e00 && address < 0xac4700;
/** The Lua libraries' tables: their functions live in the library's table, not in _G. */
export const LIBRARY_TABLES: Readonly<Record<string, string>> = { "0xa475a0": "bit", "0xa47600": "math", "0xa47798": "table", "0xa478e0": "string", "0xa47d28": "coroutine" };

export const API_TABLES = tables as unknown as readonly ApiTable[];

export function kindOf(table: ApiTable): string {
  const names = new Set(table.entries.map(([name]) => name));
  for (const [marker, kind] of METHOD_KINDS) if (names.has(marker)) return kind;
  return "global";
}

/** The global functions Wow.exe registers for the in-world interface (FrameXML), with their addresses. */
export function worldGlobals(): Map<string, string> {
  const names = new Map<string, string>();
  for (const table of API_TABLES) {
    if (kindOf(table) !== "global" || LIBRARY_TABLES[table.table] || isGlueTable(Number(table.table))) continue;
    for (const [name, address] of table.entries) if (!names.has(name)) names.set(name, address);
  }
  return names;
}

/**
 * Gives every global function of the native client that this interface still lacks a body that
 * raises `<name> is not implemented in wotlk-client`. Call it after every install, before the
 * interface's files run. Answers the names it filled.
 */
export function installMissingGlobals(runtime: UiRuntime, names: ReadonlyMap<string, string> = worldGlobals()): string[] {
  const filled: string[] = [];
  const lua = runtime.lua;
  for (const name of names.keys()) {
    lua.getGlobal(name);
    const absent = lua.isNoneOrNil(-1);
    lua.pop(1);
    if (!absent) continue;
    runtime.setGlobalFunction(name, (vm) => vm.raise(`${name} is not implemented in wotlk-client`));
    filled.push(name);
  }
  return filled;
}

/** The methods Wow.exe registers per widget kind (METHOD_KINDS' names). */
export function methodsByKind(): Map<string, Set<string>> {
  const kinds = new Map<string, Set<string>>();
  for (const table of API_TABLES) {
    const kind = kindOf(table);
    if (kind === "global") continue;
    const names = kinds.get(kind) ?? new Set<string>();
    for (const [name] of table.entries) names.add(name);
    kinds.set(kind, names);
  }
  return kinds;
}

/** installMissingGlobals for methods: every type gets the methods of its kinds that it lacks. */
export function installMissingMethods(runtime: UiRuntime, kinds: ReadonlyMap<string, ReadonlySet<string>> = methodsByKind()): string[] {
  return runtime.addMissingMethods((type: ObjectType) => {
    const names = new Set<string>();
    for (const [kind, methods] of kinds) if (isA(type, kind)) for (const name of methods) names.add(name);
    return [...names];
  });
}
