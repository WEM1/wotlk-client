// Spell records for the browser, read from the locale's own DBCs. Spell.dbc is ~50 MB, too large to
// send for a handful of known spells, so the gateway answers only the spells asked for, with what the
// interface reads of them (GetSpellInfo, the spellbook, the action bar).
//
// Spell.dbc 3.3.5a (234 fields): 4 Attributes, 8 AttributesEx4, 28 CastingTimeIndex, 41 powerType, 42 manaCost,
// 46 rangeIndex, 95-97 EffectApplyAuraName, 110-112 EffectMiscValue, 133 SpellIconID,
// 136 SpellName (localized), 153 Rank (localized). SpellIcon.dbc:
// 1 path. SpellCastTimes.dbc: 1 base milliseconds. SpellRange.dbc: 1 min hostile, 3 max hostile.
// SkillLineAbility.dbc: 1 skill line, 2 spell. SkillLine.dbc: 1 category, 3 name (localized).
//
// For cooldowns: 1 Category, 205 StartRecoveryCategory (the global cooldown's), 206 StartRecoveryTime.
// For the spell's text (descriptions with $s1, $d, … in item and spell tooltips): 29 RecoveryTime,
// 30 CategoryRecoveryTime, 35 procChance, 36 procCharges, 40 DurationIndex, 49 StackAmount,
// 71-73 Effect, 74-76 EffectDieSides, 77-79 EffectRealPointsPerLevel, 80-82 EffectBasePoints,
// 92-94 EffectRadiusIndex, 98-100 EffectAmplitude, 101-103 EffectMultipleValue, 104-106
// EffectChainTarget, 116-118 EffectTriggerSpell, 119-121 EffectPointsPerComboPoint, 170 Description
// (localized), 212 MaxAffectedTargets. SpellDuration.dbc: 1 base ms (-1 until cancelled), 2 per
// level, 3 max. SpellRadius.dbc: 1 radius (float).

import { Dbc } from "../data/Dbc.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";
import type { ClientFiles } from "./ClientFiles.ts";

const SPELL = { attributes: 4, attributesEx4: 8, castTime: 28, powerType: 41, manaCost: 42, range: 46, aura: 95, misc: 110, icon: 133, name: 136, rank: 153 } as const;
const TEXT = {
  recovery: 29, categoryRecovery: 30, procChance: 35, procCharges: 36, duration: 40, stack: 49, effect: 71, dieSides: 74,
  pointsPerLevel: 77, basePoints: 80, radius: 92, amplitude: 98, multiple: 101, chain: 104, trigger: 116, perComboPoint: 119,
  description: 170, maxTargets: 212, category: 1, startRecoveryCategory: 205, startRecoveryTime: 206,
} as const;
/** SPELL_AURA_MOD_SHAPESHIFT: the effect's misc value is the form (SpellShapeshiftForm.dbc). */
const AURA_SHAPESHIFT = 36;

export interface SpellRecord {
  id: number;
  name: string;
  rank: string;
  icon: string;
  attributes: number;
  /** AttributesEx4 (0x8000: not in the spellbook). */
  attributesEx4: number;
  powerType: number;
  manaCost: number;
  /** Milliseconds. */
  castTime: number;
  minRange: number;
  maxRange: number;
  /** The shapeshift form the spell puts on (stances, druid forms), 0 for none. */
  shapeshiftForm: number;
  /** The skill lines that teach it, with each line's category and name. */
  skillLines: { id: number; category: number; name: string }[];
  /** What the spell's description refers to ($s1, $d, $h, …). */
  text: SpellText;
}

export interface SpellEffect {
  effect: number; basePoints: number; dieSides: number; pointsPerLevel: number; aura: number; miscValue: number;
  amplitude: number; radius: number; chainTargets: number; multipleValue: number; triggerSpell: number; pointsPerComboPoint: number;
}

export interface SpellText {
  description: string;
  /** Milliseconds; -1 until cancelled, 0 none. */
  duration: number;
  durationPerLevel: number;
  maxDuration: number;
  procChance: number;
  procCharges: number;
  stackAmount: number;
  recoveryTime: number;
  categoryRecoveryTime: number;
  /** SpellCategory: spells that share a cooldown. */
  category: number;
  /** The global cooldown's category (133 for most spells) and length in ms. */
  startRecoveryCategory: number;
  startRecoveryTime: number;
  maxTargets: number;
  effects: SpellEffect[];
}

interface Tables {
  spells: Dbc; icons: Dbc; castTimes: Dbc; ranges: Dbc; skillLines: Dbc; durations: Dbc; radii: Dbc;
  linesBySpell: Map<number, number[]>;
}

export class SpellRecords {
  readonly #files: ClientFiles;
  readonly #tables = new Map<ClientLocale, Promise<Tables>>();

  constructor(files: ClientFiles) {
    this.#files = files;
  }

  async records(locale: ClientLocale, ids: readonly number[]): Promise<SpellRecord[]> {
    const t = await this.#load(locale);
    const records: SpellRecord[] = [];
    for (const id of ids) {
      const row = t.spells.row(id);
      if (row === undefined) continue;
      const iconRow = t.icons.row(t.spells.u32(row, SPELL.icon));
      const castRow = t.castTimes.row(t.spells.u32(row, SPELL.castTime));
      const rangeRow = t.ranges.row(t.spells.u32(row, SPELL.range));
      records.push({
        id,
        name: t.spells.localized(row, SPELL.name, locale),
        rank: t.spells.localized(row, SPELL.rank, locale),
        icon: iconRow === undefined ? "" : t.icons.string(iconRow, 1),
        attributes: t.spells.u32(row, SPELL.attributes),
        attributesEx4: t.spells.u32(row, SPELL.attributesEx4),
        powerType: t.spells.i32(row, SPELL.powerType),
        manaCost: t.spells.u32(row, SPELL.manaCost),
        castTime: castRow === undefined ? 0 : t.castTimes.i32(castRow, 1),
        minRange: rangeRow === undefined ? 0 : t.ranges.f32(rangeRow, 1),
        maxRange: rangeRow === undefined ? 0 : t.ranges.f32(rangeRow, 3),
        shapeshiftForm: [0, 1, 2].map((effect) => t.spells.u32(row, SPELL.aura + effect) === AURA_SHAPESHIFT ? t.spells.i32(row, SPELL.misc + effect) : 0)
          .find((form) => form > 0) ?? 0,
        skillLines: (t.linesBySpell.get(id) ?? []).flatMap((line) => {
          const lineRow = t.skillLines.row(line);
          return lineRow === undefined ? [] : [{ id: line, category: t.skillLines.u32(lineRow, 1), name: t.skillLines.localized(lineRow, 3, locale) }];
        }),
        text: this.#text(t, row, locale),
      });
    }
    return records;
  }

  #text(t: Tables, row: number, locale: ClientLocale): SpellText {
    const spell = t.spells;
    const durationRow = t.durations.row(spell.u32(row, TEXT.duration));
    const effects = [0, 1, 2].map((n): SpellEffect => {
      const radiusRow = t.radii.row(spell.u32(row, TEXT.radius + n));
      return {
        effect: spell.u32(row, TEXT.effect + n), basePoints: spell.i32(row, TEXT.basePoints + n), dieSides: spell.i32(row, TEXT.dieSides + n),
        pointsPerLevel: spell.f32(row, TEXT.pointsPerLevel + n), aura: spell.u32(row, SPELL.aura + n), miscValue: spell.i32(row, SPELL.misc + n),
        amplitude: spell.i32(row, TEXT.amplitude + n), radius: radiusRow === undefined ? 0 : t.radii.f32(radiusRow, 1),
        chainTargets: spell.u32(row, TEXT.chain + n), multipleValue: spell.f32(row, TEXT.multiple + n),
        triggerSpell: spell.u32(row, TEXT.trigger + n), pointsPerComboPoint: spell.f32(row, TEXT.perComboPoint + n),
      };
    });
    return {
      description: spell.localized(row, TEXT.description, locale),
      duration: durationRow === undefined ? 0 : t.durations.i32(durationRow, 1),
      durationPerLevel: durationRow === undefined ? 0 : t.durations.i32(durationRow, 2),
      maxDuration: durationRow === undefined ? 0 : t.durations.i32(durationRow, 3),
      procChance: spell.u32(row, TEXT.procChance), procCharges: spell.u32(row, TEXT.procCharges), stackAmount: spell.u32(row, TEXT.stack),
      recoveryTime: spell.u32(row, TEXT.recovery), categoryRecoveryTime: spell.u32(row, TEXT.categoryRecovery),
      category: spell.u32(row, TEXT.category), startRecoveryCategory: spell.u32(row, TEXT.startRecoveryCategory),
      startRecoveryTime: spell.u32(row, TEXT.startRecoveryTime),
      maxTargets: spell.u32(row, TEXT.maxTargets), effects,
    };
  }

  #load(locale: ClientLocale): Promise<Tables> {
    let tables = this.#tables.get(locale);
    if (!tables) {
      tables = (async () => {
        const dbc = async (file: string) => {
          const bytes = await this.#files.read(locale, `DBFilesClient\\${file}`);
          if (!bytes) throw new Error(`The ${locale} client has no ${file}`);
          return new Dbc(bytes, file);
        };
        const [spells, icons, castTimes, ranges, skillLines, abilities, durations, radii] = await Promise.all(
          ["Spell.dbc", "SpellIcon.dbc", "SpellCastTimes.dbc", "SpellRange.dbc", "SkillLine.dbc", "SkillLineAbility.dbc",
            "SpellDuration.dbc", "SpellRadius.dbc"].map(dbc));
        const linesBySpell = new Map<number, number[]>();
        for (let row = 0; row < abilities!.recordCount; row++) {
          const spell = abilities!.u32(row, 2);
          linesBySpell.set(spell, [...linesBySpell.get(spell) ?? [], abilities!.u32(row, 1)]);
        }
        return { spells: spells!, icons: icons!, castTimes: castTimes!, ranges: ranges!, skillLines: skillLines!, durations: durations!, radii: radii!, linesBySpell };
      })();
      tables.catch(() => this.#tables.delete(locale));
      this.#tables.set(locale, tables);
    }
    return tables;
  }
}
