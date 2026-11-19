// The engine's floating combat text: COMBAT_TEXT_UPDATE(type, data, arg3) for what happens to the
// player, which the client's Blizzard_CombatText shows over the character. Derived from the combat
// log entries whose destination is the player, with the argument layout Blizzard_CombatText.lua
// reads: damage and spell damage (amount; _CRIT when critical; a partial resist, block or absorb as
// RESIST / BLOCK / ABSORB with the amount and the part kept off), heals (HEAL / HEAL_CRIT /
// PERIODIC_HEAL with the healer's name and the amount), misses (MISS, DODGE, PARRY, …, SPELL_ for
// spells), energize (amount and the power's token), auras gained and lost (SPELL_AURA_START /
// _END, _HARMFUL for debuffs, the spell's name). Outgoing damage numbers over targets (the
// CombatDamage option) are another system, not built yet.

import type { CombatLogEntry } from "./CombatLog.ts";

const POWER_TOKENS = ["MANA", "RAGE", "FOCUS", "ENERGY", "HAPPINESS", "RUNES", "RUNIC_POWER"];

export type CombatTextArgs = [string, string | number, (string | number)?];

/** The COMBAT_TEXT_UPDATE for an entry, if it is one the player sees about itself. */
export function combatText(entry: CombatLogEntry, isPlayer: (guid: string) => boolean): CombatTextArgs | undefined {
  if (!isPlayer(entry.dest.guid)) return undefined;
  const p = entry.params;
  const num = (i: number) => (typeof p[i] === "number" ? p[i] as number : 0);
  const damage = (prefix: string, at: number): CombatTextArgs | undefined => {
    // amount, overkill, school, resisted, blocked, absorbed, critical
    const amount = num(at), resisted = num(at + 3), blocked = num(at + 4), absorbed = num(at + 5);
    if (resisted > 0) return [`${prefix}RESIST`, amount, resisted];
    if (blocked > 0) return [`${prefix}BLOCK`, amount, blocked];
    if (absorbed > 0) return [`${prefix}ABSORB`, amount, absorbed];
    return [p[at + 6] ? `${prefix}DAMAGE_CRIT` : `${prefix}DAMAGE`, amount];
  };
  switch (entry.event) {
    case "SWING_DAMAGE": return damage("", 0);
    case "RANGE_DAMAGE": return damage("", 3);
    case "SPELL_DAMAGE": return damage("SPELL_", 3);
    case "SPELL_PERIODIC_DAMAGE": return damage("", 3);
    case "SWING_MISSED": return [String(p[0] ?? "MISS"), num(1)];
    case "SPELL_MISSED": case "RANGE_MISSED": return [`SPELL_${String(p[3] ?? "MISS")}`, num(4)];
    case "SPELL_HEAL": return [p[6] ? "HEAL_CRIT" : "HEAL", entry.source.name ?? "", num(3)];
    case "SPELL_PERIODIC_HEAL": return ["PERIODIC_HEAL", entry.source.name ?? "", num(3)];
    case "SPELL_ENERGIZE": case "SPELL_PERIODIC_ENERGIZE": {
      const token = POWER_TOKENS[num(4)];
      return token ? [entry.event === "SPELL_ENERGIZE" ? "ENERGIZE" : "PERIODIC_ENERGIZE", num(3), token] : undefined;
    }
    // An aura without a name (its spell record not loaded) would show as an empty "<>": left out.
    case "SPELL_AURA_APPLIED": return p[1] ? [p[3] === "DEBUFF" ? "SPELL_AURA_START_HARMFUL" : "SPELL_AURA_START", String(p[1])] : undefined;
    case "SPELL_AURA_REMOVED": return p[1] ? [p[3] === "DEBUFF" ? "SPELL_AURA_END_HARMFUL" : "SPELL_AURA_END", String(p[1])] : undefined;
    default: return undefined;
  }
}
