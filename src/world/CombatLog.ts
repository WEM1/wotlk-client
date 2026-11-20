// The engine's combat log: the entries the client keeps from the server's combat messages, the
// filters Blizzard_CombatLog sets on them, and a cursor over them.
//
// An entry is what COMBAT_LOG_EVENT_UNFILTERED carries: timestamp (seconds, with fractions), event,
// source GUID, name, flags, destination GUID, name, flags, then the event's own values (the order
// Blizzard_CombatLog's CombatLog_OnEvent reads). Every entry fires COMBAT_LOG_EVENT_UNFILTERED; one
// that passes a filter (CombatLogAddFilter: an event list and source and destination masks, tested
// with CombatLog_Object_IsA and the client's own COMBATLOG_OBJECT_* masks) also COMBAT_LOG_EVENT.
// Entries older than combatLogRetentionTime seconds are dropped.

import type { Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { CVars } from "../glue/CVars.ts";

/**
 * CombatLog_Object_IsA(unitFlags, mask): whether a unit's flags fall in every category of the mask
 * (affiliation, reaction, control, type), or share a special flag (raid target, …). The category
 * masks are the client's own (Constants.lua COMBATLOG_OBJECT_*_MASK).
 */
const OBJECT_IS_A = `
function CombatLog_Object_IsA(unitFlags, mask)
  if not unitFlags or not mask then return false end
  if mask == COMBATLOG_FILTER_EVERYTHING then return true end
  local both = bit.band(unitFlags, mask)
  if bit.band(both, COMBATLOG_OBJECT_SPECIAL_MASK) ~= 0 then return true end
  return bit.band(both, COMBATLOG_OBJECT_AFFILIATION_MASK) ~= 0
    and bit.band(both, COMBATLOG_OBJECT_REACTION_MASK) ~= 0
    and bit.band(both, COMBATLOG_OBJECT_CONTROL_MASK) ~= 0
    and bit.band(both, COMBATLOG_OBJECT_TYPE_MASK) ~= 0
end`;

interface Masks { special: number; affiliation: number; reaction: number; control: number; type: number; everything: number }

export interface CombatLogFilter { events: Set<string>; source: number; destination: number }
export type CombatLogValue = string | number | boolean | undefined;

export interface CombatLogEntry {
  /** Seconds since the epoch, with fractions. */
  timestamp: number;
  event: string;
  source: { guid: string; name: string | undefined; flags: number };
  dest: { guid: string; name: string | undefined; flags: number };
  params: CombatLogValue[];
}

export class CombatLog {
  readonly filters: CombatLogFilter[] = [];
  readonly entries: CombatLogEntry[] = [];
  cursor = 0;
  #runtime: UiRuntime | undefined;
  #cvars: CVars | undefined;
  /** The client's COMBATLOG_OBJECT_* masks, read from the interface once it runs. */
  #masks: Masks | undefined;

  /** `cvars` holds the retention time (combatLogRetentionTime, 300 seconds by Wow.exe's default). */
  install(runtime: UiRuntime, cvars: CVars): void {
    this.#runtime = runtime;
    this.#cvars = cvars;
    this.#masks = undefined;
    const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
    fn("CombatLogResetFilter", () => { this.filters.length = 0; return 0; });
    fn("CombatLogAddFilter", (vm) => {
      const events = new Set((vm.toString(1) ?? "").split(",").map((each) => each.trim()).filter(Boolean));
      this.filters.push({ events, source: vm.toNumber(2) ?? 0, destination: vm.toNumber(3) ?? 0 });
      return 0;
    });
    fn("CombatLogGetNumEntries", (vm) => { vm.pushNumber(this.entries.length); return 1; });
    // The entry at the cursor (1-based): its values as COMBAT_LOG_EVENT carries them.
    fn("CombatLogGetCurrentEntry", (vm) => {
      const entry = this.entries[this.cursor - 1];
      if (!entry) return 0;
      const values = this.#values(entry);
      for (const value of values) vm.push(value);
      return values.length;
    });
    fn("CombatLogSetCurrentEntry", (vm) => { this.cursor = Math.max(0, Math.min(this.entries.length, vm.toNumber(1) ?? 0)); return 0; });
    // Moves the cursor; answers whether there is an entry there.
    fn("CombatLogAdvanceEntry", (vm) => {
      this.cursor += vm.toNumber(1) ?? 1;
      vm.push(this.cursor >= 1 && this.cursor <= this.entries.length ? 1 : undefined);
      return 1;
    });
    fn("CombatLogClearEntries", () => { this.entries.length = 0; this.cursor = 0; return 0; });
    fn("CombatLogGetRetentionTime", (vm) => { vm.pushNumber(Number(cvars.get("combatLogRetentionTime") ?? 0)); return 1; });
    fn("CombatLogSetRetentionTime", (vm) => { cvars.set("combatLogRetentionTime", String(vm.toNumber(1) ?? 0)); return 0; });
    runtime.lua.run(OBJECT_IS_A, "=combat log");
  }

  #values(entry: CombatLogEntry): CombatLogValue[] {
    return [entry.timestamp, entry.event, entry.source.guid, entry.source.name, entry.source.flags, entry.dest.guid, entry.dest.name, entry.dest.flags, ...entry.params];
  }

  #readMasks(): Masks | undefined {
    const runtime = this.#runtime;
    if (!runtime) return undefined;
    const number = (name: string) => {
      runtime.lua.getGlobal(name);
      const value = runtime.lua.toNumber(-1);
      runtime.lua.pop(1);
      return value ?? 0;
    };
    return {
      special: number("COMBATLOG_OBJECT_SPECIAL_MASK"), affiliation: number("COMBATLOG_OBJECT_AFFILIATION_MASK"),
      reaction: number("COMBATLOG_OBJECT_REACTION_MASK"), control: number("COMBATLOG_OBJECT_CONTROL_MASK"),
      type: number("COMBATLOG_OBJECT_TYPE_MASK"), everything: number("COMBATLOG_FILTER_EVERYTHING"),
    };
  }

  /** CombatLog_Object_IsA with the client's masks. */
  #isA(flags: number, mask: number): boolean {
    const m = (this.#masks ??= this.#readMasks());
    if (!m) return false;
    if (mask === m.everything) return true;
    const both = (flags & mask) >>> 0;
    if ((both & m.special) !== 0) return true;
    return (both & m.affiliation) !== 0 && (both & m.reaction) !== 0 && (both & m.control) !== 0 && (both & m.type) !== 0;
  }

  /** Every entry as it comes (the floating combat text reads the player's). */
  onEntry: ((entry: CombatLogEntry) => void) | undefined;

  /** Further readers of every entry (the browser's training panel). */
  readonly listeners = new Set<(entry: CombatLogEntry) => void>();

  add(entry: CombatLogEntry): void {
    this.onEntry?.(entry);
    for (const listener of this.listeners) listener(entry);
    const retention = Number(this.#cvars?.get("combatLogRetentionTime") ?? 300);
    this.entries.push(entry);
    while (this.entries.length > 0 && entry.timestamp - this.entries[0]!.timestamp > retention) {
      this.entries.shift();
      this.cursor = Math.max(0, this.cursor - 1);
    }
    const runtime = this.#runtime;
    if (!runtime) return;
    const values = this.#values(entry);
    runtime.fireEvent("COMBAT_LOG_EVENT_UNFILTERED", ...values);
    const passes = this.filters.length === 0 || this.filters.some((filter) =>
      (filter.events.size === 0 || filter.events.has(entry.event)) && this.#isA(entry.source.flags, filter.source) && this.#isA(entry.dest.flags, filter.destination));
    if (passes) runtime.fireEvent("COMBAT_LOG_EVENT", ...values);
  }
}
