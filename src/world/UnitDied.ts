// UNIT_DIED: the combat-log entry the client makes itself when a unit dies; the server sends no
// message for it (SMSG_PARTYKILLLOG is the killer's PARTY_KILL).
//
// Wow.exe: the unit's death handling (call sites 0x72929d and 0x748cf2) calls 0x7561e0, which makes
// the entry at 0x752ed0 unless 0x718a90 holds it back. 0x752ed0 builds event 0x2c of the combat
// log's event table at 0xadb758 (index 44, "UNIT_DIED") with no source (GUID 0) and the dead unit as
// the destination, and stamps it with the current time. 0x718a90 holds it back for a creature whose
// cache record is not loaded yet, or whose type flags (record + 0xc) carry bit 0x400; a player's
// entry is always made. 0x752ed0 picks UNIT_DISSIPATES (0x31) or UNIT_DESTROYED (0x2d, a totem)
// instead for some units; those two are not built here (TO DO, not guessed).
//
// The trigger here is the unit's health falling to 0 in an update, the client's own sign of a dead
// unit (Death.ts, WorldApi's UnitIsDead). The death handling around the two call sites is not
// traced further.

/** What decides whether a unit's update makes an UNIT_DIED entry. */
export interface UnitDeathFacts {
  /** The unit's health before and after the update (undefined: not known before). */
  healthBefore: number | undefined;
  healthAfter: number | undefined;
  isPlayer: boolean;
  /** A creature's cache record type flags; undefined while the record is not loaded. */
  creatureTypeFlags: number | undefined;
}

/** The type flag that keeps a creature's death out of the combat log (0x718a90). */
export const NO_DEATH_LOG_TYPE_FLAG = 0x400;

export function makesUnitDied(facts: UnitDeathFacts): boolean {
  if (facts.healthAfter !== 0 || facts.healthBefore === undefined || facts.healthBefore === 0) return false;
  if (facts.isPlayer) return true;
  if (facts.creatureTypeFlags === undefined) return false;
  return (facts.creatureTypeFlags & NO_DEATH_LOG_TYPE_FLAG) === 0;
}
