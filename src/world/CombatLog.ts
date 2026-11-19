// The engine's combat log: the entries the client keeps from the server's combat messages, the
// filters Blizzard_CombatLog sets on them, and a cursor over them. Entries come with combat
// (Milestone 3); until then the log is empty, and its filters and cursor behave as on an empty log.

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

export interface CombatLogFilter { events: string; source: number; destination: number }

export class CombatLog {
  readonly filters: CombatLogFilter[] = [];
  /** No entries yet; the cursor stands before the first. */
  readonly entries: unknown[] = [];
  cursor = 0;

  /** `cvars` holds the retention time (combatLogRetentionTime, 300 seconds by Wow.exe's default). */
  install(runtime: UiRuntime, cvars: CVars): void {
    const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
    fn("CombatLogResetFilter", () => { this.filters.length = 0; return 0; });
    fn("CombatLogAddFilter", (vm) => {
      this.filters.push({ events: vm.toString(1) ?? "", source: vm.toNumber(2) ?? 0, destination: vm.toNumber(3) ?? 0 });
      return 0;
    });
    fn("CombatLogGetNumEntries", (vm) => { vm.pushNumber(this.entries.length); return 1; });
    // The entry at the cursor: none on an empty log.
    fn("CombatLogGetCurrentEntry", () => 0);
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
}
