// What GameTooltip:SetUnit shows for a unit (the world mouseover, unit frames' OnEnter). The engine
// builds these lines; FrameXML only recolours the name afterwards (GameTooltip.xml OnTooltipSetUnit).
//
// Line order and colours as Onixaz/benilla-wotlk traced them (crates/benilla-ui/src/script/
// tooltip_unit.rs): the name in gold (UNKNOWNOBJECT without one), the creature's subtitle in white,
// the level line in white, the faction in white, "PvP", the skinning line in red. The level line
// takes one of the client's TOOLTIP_UNIT_LEVEL* strings: the class slot is CORPSE for the dead, the
// creature type for hostile and neutral creatures, race and class for players (TOOLTIP_UNIT_LEVEL_
// RACE_CLASS*, which the client has for exactly this; the reference joins them into the class slot);
// the type slot is PLAYER for players, ELITE for ranks 1 and 2, BOSS for rank 3. Not measured in the
// native client yet: the faction rule (shown when the faction has a reputation entry) and the
// players' faction line (FACTION_ALLIANCE / FACTION_HORDE).
// Not built yet: guild names, the civilian and leader lines, looters, threat.

import type { TooltipLine } from "../ui/tooltipMethods.ts";

const GOLD = { r: 1, g: 210 / 255, b: 0 };
const WHITE = { r: 1, g: 1, b: 1 };
const RED = { r: 1, g: 32 / 255, b: 32 / 255 };

/** What the tooltip says about a unit, already in the session's language. */
export interface UnitTooltipFacts {
  name: string | undefined;
  /** A creature's subtitle (its query's title), e.g. "Waffenschmied". */
  subtitle?: string | undefined;
  level: number;
  /** The level reads "??" (UnitLevel answers -1). */
  levelUnknown: boolean;
  dead: boolean;
  player: boolean;
  race?: string | undefined;
  className?: string | undefined;
  /** The creature type's name (CreatureType.dbc), shown for hostile and neutral creatures. */
  creatureType?: string | undefined;
  /** Towards the player: 1–2 hostile, 4 neutral, 5+ friendly. */
  reaction: number | undefined;
  /** The creature's rank: 0 normal, 1 elite, 2 rare elite, 3 boss, 4 rare. */
  rank: number;
  faction?: string | undefined;
  pvp: boolean;
  /** The global string of the skinning line (UNIT_SKINNABLE_LEATHER & co.), for a skinnable corpse. */
  skinnable?: string | undefined;
}

/** `%s` in order or `%N$s` by position, as the client's string.format reads its strings. */
export function formatString(format: string, ...args: string[]): string {
  let next = 0;
  return format.replace(/%(?:(\d)\$)?s/g, (_whole, position: string | undefined) => args[position ? Number(position) - 1 : next++] ?? "");
}

/** The level text "??" rule (benilla-wotlk `level_reads_unknown`): bosses, and hostile units 10 or more levels above the player. */
export function levelUnknown(facts: { player: boolean; rank: number; reaction: number | undefined; level: number }, playerLevel: number): boolean {
  if (facts.player) return false;
  if (facts.rank === 3) return true;
  return facts.reaction !== undefined && facts.reaction <= 2 && facts.level >= playerLevel + 10;
}

export function unitTooltipLines(facts: UnitTooltipFacts, text: (name: string) => string | undefined): TooltipLine[] {
  const lines: TooltipLine[] = [];
  const name = facts.name || text("UNKNOWNOBJECT");
  if (name) lines.push({ left: name, color: GOLD });
  if (facts.subtitle) lines.push({ left: facts.subtitle, color: WHITE });

  const level = facts.levelUnknown ? "??" : String(facts.level);
  const type = facts.player ? text("PLAYER") : facts.rank === 1 || facts.rank === 2 ? text("ELITE") : facts.rank === 3 ? text("BOSS") : undefined;
  let levelLine: string | undefined;
  if (facts.dead || !facts.player) {
    const reaction = facts.reaction;
    const slot = facts.dead ? text("CORPSE") : reaction !== undefined && reaction >= 1 && reaction <= 4 ? facts.creatureType : undefined;
    const key = slot ? (type ? "TOOLTIP_UNIT_LEVEL_CLASS_TYPE" : "TOOLTIP_UNIT_LEVEL_CLASS") : type ? "TOOLTIP_UNIT_LEVEL_TYPE" : "TOOLTIP_UNIT_LEVEL";
    const format = text(key);
    if (format) levelLine = formatString(format, level, ...(slot ? [slot] : []), ...(type ? [type] : []));
  } else if (facts.race && facts.className) {
    const format = text(type ? "TOOLTIP_UNIT_LEVEL_RACE_CLASS_TYPE" : "TOOLTIP_UNIT_LEVEL_RACE_CLASS");
    if (format) levelLine = formatString(format, level, facts.race, facts.className, ...(type ? [type] : []));
  } else {
    const format = text(type ? "TOOLTIP_UNIT_LEVEL_TYPE" : "TOOLTIP_UNIT_LEVEL");
    if (format) levelLine = formatString(format, level, ...(type ? [type] : []));
  }
  if (levelLine) lines.push({ left: levelLine, color: WHITE });

  if (facts.faction) lines.push({ left: facts.faction, color: WHITE });
  const pvp = facts.pvp ? text("PVP") : undefined;
  if (pvp) lines.push({ left: pvp, color: WHITE });
  const skinning = facts.skinnable ? text(facts.skinnable) : undefined;
  if (skinning) lines.push({ left: skinning, color: RED });
  return lines;
}

/** UNIT_FLAG_SKINNABLE (0x04000000) and the creature's type flags (CreatureTemplate.type_flags) pick the line. */
export function skinningLine(unitFlags: number, typeFlags: number): string | undefined {
  if (!(unitFlags & 0x04000000)) return undefined;
  if (typeFlags & 0x100) return "UNIT_SKINNABLE_HERB";
  if (typeFlags & 0x200) return "UNIT_SKINNABLE_ROCK";
  if (typeFlags & 0x8000) return "UNIT_SKINNABLE_BOLTS";
  return "UNIT_SKINNABLE_LEATHER";
}
