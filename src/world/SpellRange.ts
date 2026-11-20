// Whether a spell can reach a unit, as Wow.exe 12340 answers IsSpellInRange (0x541c60) and
// IsActionInRange (0x5a9d50 -> 0x5a94c0): both ask 0x809610, which first decides whether the unit is
// a target the spell can take at all (else the answer is nil), then measures (0x803850).
//
// The target (0x809610). The spell's Targets mask (Spell.dbc field 16, the record's +0x40) as its
// EffectImplicitTargetA (86-88, +0x158) adjusts it: 1 the caster clears 0x400; 5 the pet; 6 and 53
// add 0x80 (an enemy); 21 and 45 add 0x100 (an ally); 23 adds 0x800; 25 and 63..75 add 2 (any
// unit); 26 adds 0x4000; 35 adds 8 (party); 57 and 61 add 4 (raid). For a unit:
// - UNIT_FIELD_FLAGS 0x10000 bars it unless AttributesEx6 (field 10) has 0x1000000;
// - TargetCreatureType (field 17), when set, must hold the unit's creature type;
// - a dead one (health below 1) only when it looks dead (UNIT_DYNAMIC_FLAGS 0x20), the mask has
//   0x8600, or AttributesEx2 (field 6) allows dead targets (0x1); a living one not with 0x400;
// - then it is taken when: 8 and a friendly party member, 4 and a friendly raid member, 0x100 and
//   friendly, 0x80 and attackable, 2 and not UNIT_FIELD_FLAGS 0x100; else with 0x8000 a dead
//   friendly player; else with 0x200 a dead player who is not friendly.
//
// The range (0x7ff480, the min and max; SpellRange.dbc: 1-2 min hostile/friendly, 3-4 max, 5 flags):
// - Attributes (field 4) 0x404 (next swing): 0 to 100 yards (0xa42178).
// - Melee (flags 0x1): 0 to both combat reaches + 4/3 (0x9f987c), at least 5 (0x9ebf34).
// - Ranged (flags 0x2): the min is the same reach + the row's min.
// - Otherwise the row's min and max, the friendly pair for a friendly target (0x7293d0); for a unit
//   both combat reaches are added to the max, and to a min above 0.
// - Both moving (MOVEMENTFLAG 0x100d) and the spell melee or the target a player: 8/3 more
//   (0xa437d0).
// In range (0x803850): the squared 3D distance between the two is at least min^2 and at most max^2.
//
// Not built: the pet as target (5), game objects, items and corpses as targets, the AttributesEx5 0x800
// test (0x7ffc40), the dead player's corpse field of the 0x8000 case (+0x114), the ranged weapon's range
// for ammo spells (Attributes 0x2: the item's RangedModRange), and talents' range mods (SPELLMOD_RANGE 5,
// 0x7fd970).

export interface RangeSpell {
  attributes: number;
  attributesEx2: number;
  attributesEx6: number;
  /** Spell.dbc field 16. */
  targets: number;
  targetCreatureType: number;
  implicitTargets: readonly number[];
  range: { minHostile: number; minFriendly: number; maxHostile: number; maxFriendly: number; flags: number } | undefined;
}

export interface RangeUnit {
  x: number; y: number; z: number;
  combatReach: number;
  /** Moving by its movement flags (0x100d: forward, backward, strafing, falling). */
  moving: boolean;
}

export interface RangeTarget extends RangeUnit {
  health: number;
  dynamicFlags: number;
  unitFlags: number;
  creatureType: number;
  isPlayer: boolean;
  friendly: boolean;
  attackable: boolean;
  inParty: boolean;
  inRaid: boolean;
}

/** The spell's target mask with its implicit targets (0x809610's loop); `pet` when one is the pet. */
export function targetMask(spell: RangeSpell): { mask: number; pet: boolean } {
  let mask = spell.targets & 0xffff;
  let pet = false;
  for (const target of spell.implicitTargets.slice(0, 3)) {
    if (target === 1) mask &= ~0x400;
    else if (target === 5) { pet = true; mask &= ~0x8000; }
    else if (target === 6 || target === 0x35) mask |= 0x80;
    else if (target === 0x15 || target === 0x2d) mask |= 0x100;
    else if (target === 0x17) mask |= 0x800;
    else if (target === 0x19 || (target >= 0x3f && target <= 0x47) || target === 0x4a || target === 0x4b) mask |= 2;
    else if (target === 0x1a) mask |= 0x4000;
    else if (target === 0x23) mask |= 8;
    else if (target === 0x39 || target === 0x3d) mask |= 4;
  }
  return { mask, pet };
}

/** Whether the spell can take this unit at all (0x809610 for a unit). */
export function canTarget(spell: RangeSpell, target: Omit<RangeTarget, "x" | "y" | "z" | "combatReach" | "moving">): boolean {
  const { mask, pet } = targetMask(spell);
  if (pet && (mask & 2) === 0) return false; // the pet: not built
  if ((target.unitFlags & 0x10000) !== 0 && (spell.attributesEx6 & 0x1000000) === 0) return false;
  if (spell.targetCreatureType !== 0) {
    if (target.creatureType === 0 || (spell.targetCreatureType & (1 << (target.creatureType - 1))) === 0) return false;
  }
  const dead = target.health < 1;
  if (dead) {
    if ((target.dynamicFlags & 0x20) === 0 && (mask & 0x8600) === 0 && (spell.attributesEx2 & 1) === 0) return false;
  } else if ((mask & 0x400) !== 0) return false;
  if (((mask & 8) !== 0 && target.inParty && target.friendly) || ((mask & 4) !== 0 && target.inRaid && target.friendly)
    || ((mask & 0x100) !== 0 && target.friendly) || ((mask & 0x80) !== 0 && target.attackable)
    || ((mask & 2) !== 0 && (target.unitFlags & 0x100) === 0)) return true;
  if ((mask & 0x8000) !== 0 && dead && target.isPlayer) return target.friendly;
  return (mask & 0x200) !== 0 && dead && target.isPlayer && !target.friendly;
}

/** The spell's min and max range against a unit (0x7ff480). */
export function spellRange(spell: RangeSpell, caster: RangeUnit, target: RangeTarget | undefined): { min: number; max: number } {
  if ((spell.attributes & 0x404) !== 0) return { min: 0, max: 100 };
  const row = spell.range;
  let min = 0, max = 0, extra = 0;
  if (row) {
    const friendly = target?.friendly ?? false;
    const reach = (target?.combatReach ?? caster.combatReach) + caster.combatReach + 4 / 3;
    if ((row.flags & 1) !== 0) {
      extra = Math.max(reach, 5);
    } else {
      const rowMin = friendly ? row.minFriendly : row.minHostile;
      min = (row.flags & 2) !== 0 ? Math.max(reach, 5) + rowMin : rowMin;
      max = friendly ? row.maxFriendly : row.maxHostile;
      if (target) {
        extra = caster.combatReach + target.combatReach;
        if (min !== 0 && (row.flags & 2) === 0) min += extra;
      }
    }
    if (target && caster.moving && target.moving && ((row.flags & 1) !== 0 || target.isPlayer)) extra += 8 / 3;
  }
  return { min, max: max + extra };
}

/** 1 in range, 0 out of it, undefined when the spell cannot take the unit (0x809610 / 0x803850). */
export function inSpellRange(spell: RangeSpell, caster: RangeUnit, target: RangeTarget): 0 | 1 | undefined {
  if (!canTarget(spell, target)) return undefined;
  const { min, max } = spellRange(spell, caster, target);
  const d2 = (target.x - caster.x) ** 2 + (target.y - caster.y) ** 2 + (target.z - caster.z) ** 2;
  return d2 >= min * min && d2 <= max * max ? 1 : 0;
}

/** Like inSpellRange, telling too far from too close (0x803850's flag): what the cast's error names. */
export function spellReach(spell: RangeSpell, caster: RangeUnit, target: RangeTarget): "in" | "far" | "close" | undefined {
  if (!canTarget(spell, target)) return undefined;
  const { min, max } = spellRange(spell, caster, target);
  const d2 = (target.x - caster.x) ** 2 + (target.y - caster.y) ** 2 + (target.z - caster.z) ** 2;
  return d2 < min * min ? "close" : d2 > max * max ? "far" : "in";
}
