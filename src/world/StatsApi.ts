// The character's stats for the paper doll (3.3.5a), decoded from the update fields the server sent
// (WorldState.player.fields; indices from AzerothCore's UpdateFields.h through src/generated/protocol.ts).
// Rating bonuses convert with the client's gtCombatRatings.dbc for the player's level.

import { UNIT_FIELDS as F } from "../generated/protocol.ts";
import type { Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { WorldState } from "./WorldState.ts";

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
  const isPlayer = (vm: Lua) => (vm.toString(1) ?? "").toLowerCase() === "player";
  const numbers = (vm: Lua, values: number[]) => { for (const value of values) vm.pushNumber(value); return values.length; };

  // base, effective, positive, negative (the negative modifier is stored negative)
  fn("UnitStat", (vm) => {
    if (!isPlayer(vm)) return numbers(vm, [0, 0, 0, 0]);
    const index = (vm.toNumber(2) ?? 1) - 1;
    const effective = int(F.UNIT_FIELD_STAT0 + index);
    const positive = int(F.UNIT_FIELD_POSSTAT0 + index);
    const negative = int(F.UNIT_FIELD_NEGSTAT0 + index);
    return numbers(vm, [effective - positive - negative, effective, positive, negative]);
  });
  const resistance = (school: number) => {
    const total = int(F.UNIT_FIELD_RESISTANCES + school);
    const positive = int(F.UNIT_FIELD_RESISTANCEBUFFMODSPOSITIVE + school);
    const negative = int(F.UNIT_FIELD_RESISTANCEBUFFMODSNEGATIVE + school);
    return { base: total - positive - negative, total, positive, negative };
  };
  // base, effective, armor, positive, negative
  fn("UnitArmor", (vm) => {
    if (!isPlayer(vm)) return numbers(vm, [0, 0, 0, 0, 0]);
    const armor = resistance(0);
    return numbers(vm, [armor.base, armor.total, armor.total, armor.positive, armor.negative]);
  });
  // base, total, positive, negative
  fn("UnitResistance", (vm) => {
    if (!isPlayer(vm)) return numbers(vm, [0, 0, 0, 0]);
    const school = resistance(vm.toNumber(2) ?? 0);
    return numbers(vm, [school.base, school.total, school.positive, school.negative]);
  });
  // base, positive, negative (UNIT_FIELD_ATTACK_POWER_MODS: two shorts)
  const attackPower = (base: number, mods: number) => {
    const packed = raw(mods);
    const positive = (packed << 16) >> 16;
    const negative = packed >> 16;
    return [int(base), positive, negative];
  };
  fn("UnitAttackPower", (vm) => numbers(vm, isPlayer(vm) ? attackPower(F.UNIT_FIELD_ATTACK_POWER, F.UNIT_FIELD_ATTACK_POWER_MODS) : [0, 0, 0]));
  fn("UnitRangedAttackPower", (vm) => numbers(vm, isPlayer(vm) ? attackPower(F.UNIT_FIELD_RANGED_ATTACK_POWER, F.UNIT_FIELD_RANGED_ATTACK_POWER + 1) : [0, 0, 0]));
  // min, max, off-hand min, max, positive, negative, percent
  fn("UnitDamage", (vm) => {
    if (!isPlayer(vm)) return numbers(vm, [0, 0, 0, 0, 0, 0, 1]);
    return numbers(vm, [float(F.UNIT_FIELD_MINDAMAGE), float(F.UNIT_FIELD_MAXDAMAGE),
      float(F.UNIT_FIELD_MINOFFHANDDAMAGE), float(F.UNIT_FIELD_MAXOFFHANDDAMAGE), 0, 0, 1]);
  });
  // speed, min, max, positive, negative, percent
  fn("UnitRangedDamage", (vm) => {
    if (!isPlayer(vm)) return numbers(vm, [0, 0, 0, 0, 0, 1]);
    return numbers(vm, [int(F.UNIT_FIELD_RANGEDATTACKTIME) / 1000, float(F.UNIT_FIELD_MINRANGEDDAMAGE), float(F.UNIT_FIELD_MAXRANGEDDAMAGE), 0, 0, 1]);
  });
  fn("UnitAttackSpeed", (vm) => {
    if (!isPlayer(vm)) return 0;
    // The server keeps an off-hand attack time even with nothing in the off hand.
    const off = host.hasOffHandWeapon() ? int(F.UNIT_FIELD_BASEATTACKTIME + 1) : 0;
    vm.pushNumber(int(F.UNIT_FIELD_BASEATTACKTIME) / 1000);
    vm.push(off ? off / 1000 : undefined);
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
