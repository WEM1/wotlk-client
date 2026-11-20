// The numbers and kinds of action bar slots that hold items or use reagents (Wow.exe 12340):
// - GetActionCount(slot) (0x5a7d10) reads a table per slot (0xc1e118) that 0x5aa5c0 fills whenever an
//   item's count changes, firing ACTIONBAR_SLOT_CHANGED(slot) for each slot it sets:
//   - an item's slot: 0x5a8a60, the item carried with charges (0x754d00 flag 0x80); for a single item
//     (Stackable below 2) whose use spell is used up by its charges (charges below 0) the charges
//     (0x754d50), and for one whose use spell takes reagents, the casts they allow;
//   - a spell's slot whose spell takes that item as a reagent: the casts its reagents allow
//     (0x7ffa30: the least of carried / needed over Reagent 52-59 and ReagentCount 60-67).
// - IsConsumableAction (0x5a9c80 -> 0x5a9360): an item that is ammunition or thrown (inventory type
//   24, 25), or whose use spell's charges run out; else the spell (the slot's, or the item's use spell)
//   takes reagents.
// - IsStackableAction (0x5a8720 -> 0x5a8470): the item stacks (Stackable above 1).
// - IsEquippedAction (0x5a8bc0 -> 0x5a88b0): an equippable item that is worn (0x754a20).
// Computed when asked rather than kept: the same numbers, as every item change refreshes them.
// Not built: macros' items and spells, equipment sets, and 0x5a86b0's case of a worn item without a
// use spell (its charges from 0x706f40).

import type { SpellRecord } from "../gateway/SpellRecords.ts";
import type { ItemTemplate } from "./ItemCache.ts";
import { ACTION_TYPE } from "./Spells.ts";

export interface ActionCountHost {
  action(slot: number): { type: number; id: number } | undefined;
  spell(id: number): SpellRecord | undefined;
  template(entry: number): ItemTemplate | undefined;
  /** Inventory.carried. */
  carried(entry: number, charges: boolean): number;
  worn(entry: number): boolean;
}

/** The charges of an item's use spell (0x706bf0: the first spell with an id and trigger 0). */
function useCharges(template: ItemTemplate): number {
  return template.spells.find((spell) => spell.id !== 0 && spell.trigger === 0)?.charges ?? 0;
}

function useSpellId(template: ItemTemplate | undefined): number {
  return template?.spells.find((spell) => spell.id !== 0 && spell.trigger === 0)?.id ?? 0;
}

/** 0x7ffa30: how many casts the carried reagents allow. */
export function castsAllowed(spell: SpellRecord | undefined, host: Pick<ActionCountHost, "carried">): number {
  let casts = Infinity;
  for (const reagent of spell?.reagents ?? []) casts = Math.min(casts, Math.trunc(host.carried(reagent.item, false) / reagent.count));
  return casts === Infinity ? 0 : casts;
}

/** 0x5a8a60: an item's count as its slot shows it. */
export function itemActionCount(entry: number, host: ActionCountHost): number {
  const carried = host.carried(entry, true);
  if (carried === 0) return 0;
  const template = host.template(entry);
  if (!template || template.stackable >= 2) return carried;
  if (useCharges(template) < 0) return carried;
  const use = host.spell(useSpellId(template));
  return use && use.reagents.length > 0 ? castsAllowed(use, host) : carried;
}

/** GetActionCount (0x5a7d10). */
export function actionCount(slot: number, host: ActionCountHost): number {
  const action = host.action(slot);
  if (!action) return 0;
  if (action.type === ACTION_TYPE.item) return itemActionCount(action.id, host);
  if (action.type === ACTION_TYPE.spell) return castsAllowed(host.spell(action.id), host);
  return 0;
}

/** IsConsumableAction (0x5a9360). */
export function isConsumableAction(slot: number, host: ActionCountHost): boolean {
  const action = host.action(slot);
  if (!action) return false;
  let spell: SpellRecord | undefined;
  if (action.type === ACTION_TYPE.item) {
    const template = host.template(action.id);
    if (template) {
      if (template.inventoryType === 24 || template.inventoryType === 25) return true;
      if (useCharges(template) < 0) return true;
    }
    spell = host.spell(useSpellId(template));
  } else if (action.type === ACTION_TYPE.spell) spell = host.spell(action.id);
  return (spell?.reagents.length ?? 0) > 0;
}

/** IsStackableAction (0x5a8470). */
export function isStackableAction(slot: number, host: ActionCountHost): boolean {
  const action = host.action(slot);
  return action?.type === ACTION_TYPE.item && (host.template(action.id)?.stackable ?? 0) > 1;
}

/** IsEquippedAction (0x5a88b0). */
export function isEquippedAction(slot: number, host: ActionCountHost): boolean {
  const action = host.action(slot);
  if (action?.type !== ACTION_TYPE.item) return false;
  const template = host.template(action.id);
  return template !== undefined && template.inventoryType !== 0 && host.worn(action.id);
}

/** The slots whose count changed since the last call: ACTIONBAR_SLOT_CHANGED for each (0x5aa5c0). */
export class ActionCountWatch {
  readonly #last = new Map<number, number>();

  changed(host: ActionCountHost, slots = 144): number[] {
    const out: number[] = [];
    for (let slot = 1; slot <= slots; slot++) {
      const action = host.action(slot);
      const count = action ? actionCount(slot, host) : 0;
      const before = this.#last.get(slot) ?? 0;
      if (count !== before) out.push(slot);
      if (count === 0) this.#last.delete(slot); else this.#last.set(slot, count);
    }
    return out;
  }
}
