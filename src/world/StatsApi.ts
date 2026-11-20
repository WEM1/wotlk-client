// The character's stats for the paper doll (3.3.5a), decoded from the update fields the server sent
// (WorldState.player.fields; indices from AzerothCore's UpdateFields.h through src/generated/protocol.ts).
// Rating bonuses convert with the client's gtCombatRatings.dbc for the player's level.

import { UNIT_FIELDS as F } from "../generated/protocol.ts";
import { type Lua, LuaType } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { UnitState, WorldState } from "./WorldState.ts";

const scratch = new DataView(new ArrayBuffer(4));
const asInt = (value: number) => { scratch.setUint32(0, value); return scratch.getInt32(0); };
const asFloat = (value: number) => { scratch.setUint32(0, value); return scratch.getFloat32(0); };

export interface StatsHost {
  readonly world: WorldState;
  /** Rating points per 1 % at a level (gtCombatRatings.dbc), for a 1-based rating index. */
  ratingPerPercent(rating: number, level: number): number | undefined;
  /** Whether the off hand holds a weapon: only then is there an off-hand speed (PaperDollFrame shows "main / off"). */
  hasOffHandWeapon(): boolean;
}

export function installStatsApi(runtime: UiRuntime, host: StatsHost): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const { world } = host;
  const raw = (field: number) => world.player.fields.get(field) ?? 0;
  const int = (field: number) => asInt(raw(field));
  const float = (field: number) => asFloat(raw(field));
  const numbers = (vm: Lua, values: number[]) => { for (const value of values) vm.pushNumber(value); return values.length; };

  // The unit functions (Wow.exe 0x610300 UnitStat, 0x610ec0 UnitArmor, 0x6101a0 UnitResistance, 0x610b60 /
  // 0x610ca0 UnitAttackPower / UnitRangedAttackPower, 0x610860 / 0x610550 UnitDamage / UnitRangedDamage,
  // 0x610a00 UnitAttackSpeed) read any unit's own fields, which the server sends for the player and the
  // units it owns; the first argument must be a string (else the usage error).
  const OBJECT_FIELD_TYPE = 0x2;
  const unitOf = (vm: Lua, usage: string): UnitState | undefined | false => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) { vm.raise(usage); return false; }
    return world.unit(vm.toString(1) ?? "");
  };
  const isPlayerType = (unit: UnitState) => unit === world.player || ((unit.fields.get(OBJECT_FIELD_TYPE) ?? 0) & 0x10) !== 0;
  const get = (unit: UnitState, field: number) => unit.fields.get(field) ?? 0;
  const intOf = (unit: UnitState, field: number) => asInt(get(unit, field));
  const floatOf = (unit: UnitState, field: number) => asFloat(get(unit, field));
  /** 0x4f54d0: a school's base, total (0 when negative), positive and negative resistance. */
  const resistance = (unit: UnitState, school: number) => {
    const total = intOf(unit, F.UNIT_FIELD_RESISTANCES + school);
    const positive = intOf(unit, F.UNIT_FIELD_RESISTANCEBUFFMODSPOSITIVE + school);
    const negative = intOf(unit, F.UNIT_FIELD_RESISTANCEBUFFMODSNEGATIVE + school);
    return { base: total - positive - negative, total: Math.max(0, total), positive, negative };
  };
  // UnitStat(unit, index 1-5): the stat, the stat not under 0 (0x5774b0), its positive and negative buffs.
  fn("UnitStat", (vm) => {
    if ((vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) || vm.toNumber(2) === undefined) return vm.raise('Usage: UnitStat("unit", statIndex)');
    const unit = world.unit(vm.toString(1) ?? "");
    const index = Math.trunc(vm.toNumber(2)!) - 1;
    if (index < 0 || index > 4) return vm.raise("Invalid stat index in UnitStat");
    if (!unit) return numbers(vm, [0, 0, 0, 0]);
    const stat = intOf(unit, F.UNIT_FIELD_STAT0 + index);
    return numbers(vm, [stat, Math.max(0, stat), intOf(unit, F.UNIT_FIELD_POSSTAT0 + index), intOf(unit, F.UNIT_FIELD_NEGSTAT0 + index)]);
  });
  // UnitArmor(unit): base, effective, armor, positive, negative (school 0, 0x6337a0).
  fn("UnitArmor", (vm) => {
    const unit = unitOf(vm, 'Usage: UnitArmor("unit")');
    if (unit === false) return 0;
    if (!unit) return numbers(vm, [0, 0, 0, 0, 0]);
    const armor = resistance(unit, 0);
    return numbers(vm, [armor.base, armor.total, armor.total, armor.positive, armor.negative]);
  });
  // UnitResistance(unit, index 0-6): base, total, positive, negative; another unit than the player only
  // its total (at least 0) as base and total.
  fn("UnitResistance", (vm) => {
    if ((vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) || vm.toNumber(2) === undefined) return vm.raise('Usage: UnitResistance("unit", resistanceIndex)');
    const unit = world.unit(vm.toString(1) ?? "");
    const school = Math.trunc(vm.toNumber(2)!);
    if (school < 0 || school > 6) return vm.raise("Invalid resistance index in UnitResistance");
    if (!unit) return numbers(vm, [0, 0, 0, 0]);
    if (unit !== world.player) {
      const total = Math.max(0, intOf(unit, F.UNIT_FIELD_RESISTANCES + school));
      return numbers(vm, [total, total, 0, 0]);
    }
    const value = resistance(unit, school);
    return numbers(vm, [value.base, value.total, value.positive, value.negative]);
  });
  // base, positive, negative: each times (1 + the multiplier), rounded; the mods are two shorts.
  const attackPower = (unit: UnitState, base: number, mods: number, multiplier: number) => {
    const scale = Math.fround(floatOf(unit, multiplier) + 1);
    const packed = get(unit, mods);
    return [intOf(unit, base), (packed << 16) >> 16, packed >> 16].map((v) => Math.round(Math.fround(scale * v)));
  };
  fn("UnitAttackPower", (vm) => {
    const unit = unitOf(vm, 'Usage: UnitAttackPower("unit")');
    if (unit === false) return 0;
    return numbers(vm, unit ? attackPower(unit, F.UNIT_FIELD_ATTACK_POWER, F.UNIT_FIELD_ATTACK_POWER_MODS, F.UNIT_FIELD_ATTACK_POWER_MULTIPLIER) : [0, 0, 0]);
  });
  fn("UnitRangedAttackPower", (vm) => {
    const unit = unitOf(vm, 'Usage: UnitRangedAttackPower("unit")');
    if (unit === false) return 0;
    return numbers(vm, unit ? attackPower(unit, F.UNIT_FIELD_RANGED_ATTACK_POWER, F.UNIT_FIELD_RANGED_ATTACK_POWER_MODS, F.UNIT_FIELD_RANGED_ATTACK_POWER_MULTIPLIER) : [0, 0, 0]);
  });
  /** The player's damage bonuses of a school (0x578210 / 0x578250 / 0x578290): 0 for anyone else. */
  const damageMods = (unit: UnitState, school: number) => unit === world.player
    ? [intOf(unit, F.PLAYER_FIELD_MOD_DAMAGE_DONE_POS + school), intOf(unit, F.PLAYER_FIELD_MOD_DAMAGE_DONE_NEG + school), floatOf(unit, F.PLAYER_FIELD_MOD_DAMAGE_DONE_PCT + school)]
    : [0, 0, 0];
  // UnitDamage(unit): min, max, off-hand min, max, positive, negative, percent (0, 0, 1 for a creature).
  fn("UnitDamage", (vm) => {
    const unit = unitOf(vm, 'Usage: UnitDamage("unit")');
    if (unit === false) return 0;
    if (!unit) return numbers(vm, [0, 0, 0, 0, 0, 0, 0]);
    const hands = [F.UNIT_FIELD_MINDAMAGE, F.UNIT_FIELD_MAXDAMAGE, F.UNIT_FIELD_MINOFFHANDDAMAGE, F.UNIT_FIELD_MAXOFFHANDDAMAGE].map((f) => floatOf(unit, f));
    return numbers(vm, [...hands, ...(isPlayerType(unit) ? damageMods(unit, 0) : [0, 0, 1])]);
  });
  // UnitRangedDamage(unit): speed, min, max, positive, negative, percent. Not built: the school of the
  // ranged weapon's damage (0x6de330 / 0x67ca30), taken as physical.
  fn("UnitRangedDamage", (vm) => {
    const unit = unitOf(vm, 'Usage: UnitRangedDamage("unit")');
    if (unit === false) return 0;
    if (!unit) return numbers(vm, [0, 0, 0, 0, 0, 0]);
    return numbers(vm, [(get(unit, F.UNIT_FIELD_RANGEDATTACKTIME) >>> 0) * Math.fround(0.001), floatOf(unit, F.UNIT_FIELD_MINRANGEDDAMAGE),
      floatOf(unit, F.UNIT_FIELD_MAXRANGEDDAMAGE), ...(isPlayerType(unit) ? damageMods(unit, 0) : [0, 0, 1])]);
  });
  // UnitAttackSpeed(unit): the main hand's swing in seconds; the off hand's only for a player with a
  // weapon there (0x707220: item class 2), else nil. Not built: 0x6ceb00's dual wield test, other
  // players' off hands.
  fn("UnitAttackSpeed", (vm) => {
    const unit = unitOf(vm, 'Usage: UnitAttackSpeed("unit")');
    if (unit === false) return 0;
    if (!unit) { vm.pushNumber(0); vm.pushNil(); return 2; }
    vm.pushNumber((get(unit, F.UNIT_FIELD_BASEATTACKTIME) >>> 0) * Math.fround(0.001));
    const off = unit === world.player && host.hasOffHandWeapon() ? get(unit, F.UNIT_FIELD_BASEATTACKTIME + 1) >>> 0 : 0;
    vm.push(off ? off * Math.fround(0.001) : undefined);
    return 2;
  });
  fn("GetCritChance", (vm) => numbers(vm, [float(F.PLAYER_CRIT_PERCENTAGE)]));
  fn("GetRangedCritChance", (vm) => numbers(vm, [float(F.PLAYER_RANGED_CRIT_PERCENTAGE)]));
  fn("GetSpellCritChance", (vm) => numbers(vm, [float(F.PLAYER_SPELL_CRIT_PERCENTAGE1 + (vm.toNumber(1) ?? 1) - 1)]));
  fn("GetDodgeChance", (vm) => numbers(vm, [float(F.PLAYER_DODGE_PERCENTAGE)]));
  fn("GetParryChance", (vm) => numbers(vm, [float(F.PLAYER_PARRY_PERCENTAGE)]));
  fn("GetBlockChance", (vm) => numbers(vm, [float(F.PLAYER_BLOCK_PERCENTAGE)]));
  fn("GetShieldBlock", (vm) => numbers(vm, [int(F.PLAYER_SHIELD_BLOCK)]));
  fn("GetExpertise", (vm) => numbers(vm, [int(F.PLAYER_EXPERTISE), int(F.PLAYER_OFFHAND_EXPERTISE)]));
  // Dodge and parry reduction in percent, as AzerothCore computes it (Player::GetExpertiseDodgeOrParryReduction: expertise / 4).
  fn("GetExpertisePercent", (vm) => numbers(vm, [int(F.PLAYER_EXPERTISE) / 4, int(F.PLAYER_OFFHAND_EXPERTISE) / 4]));
  fn("GetCombatRating", (vm) => numbers(vm, [int(F.PLAYER_FIELD_COMBAT_RATING_1 + (vm.toNumber(1) ?? 1) - 1)]));
  fn("GetCombatRatingBonus", (vm) => {
    const rating = vm.toNumber(1) ?? 1;
    const per = host.ratingPerPercent(rating, world.player.level);
    return numbers(vm, [per ? int(F.PLAYER_FIELD_COMBAT_RATING_1 + rating - 1) / per : 0]);
  });
  // GetSpellPenetration (0x60e470): minus PLAYER_FIELD_MOD_TARGET_RESISTANCE (the player descriptor's +0x105c).
  fn("GetSpellPenetration", (vm) => numbers(vm, [-(raw(F.PLAYER_FIELD_MOD_TARGET_RESISTANCE) | 0)]));
  // GetPetSpellBonusDamage (0x60e410): PLAYER_PET_SPELL_POWER (the player descriptor's +0x1264).
  fn("GetPetSpellBonusDamage", (vm) => numbers(vm, [int(F.PLAYER_PET_SPELL_POWER)]));
  fn("GetSpellBonusDamage", (vm) => numbers(vm, [int(F.PLAYER_FIELD_MOD_DAMAGE_DONE_POS + (vm.toNumber(1) ?? 1) - 1)]));
  fn("GetSpellBonusHealing", (vm) => numbers(vm, [int(F.PLAYER_FIELD_MOD_HEALING_DONE_POS)]));
  // Mana per second out of and in combat (UNIT_FIELD_POWER_REGEN_FLAT_MODIFIER / _INTERRUPTED_, mana).
  fn("GetManaRegen", (vm) => numbers(vm, [float(F.UNIT_FIELD_POWER_REGEN_FLAT_MODIFIER), float(F.UNIT_FIELD_POWER_REGEN_INTERRUPTED_FLAT_MODIFIER)]));
  // Armor penetration in percent: the rating's bonus (PaperDollFrame.lua CR_ARMOR_PENETRATION = 25).
  fn("GetArmorPenetration", (vm) => {
    const per = host.ratingPerPercent(25, world.player.level);
    return numbers(vm, [per ? int(F.PLAYER_FIELD_COMBAT_RATING_1 + 24) / per : 0]);
  });
}
