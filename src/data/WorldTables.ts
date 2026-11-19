// Client tables the in-world interface reads beyond the character names (CharacterTables.ts).

import type { ClientLocale } from "../locale/ClientLocale.ts";
import { Dbc } from "./Dbc.ts";

/** PaperDollItemFrame.dbc (3.3.5a): slot button name, empty-slot texture, inventory slot number. */
const PAPER_DOLL = { name: 0, icon: 1, slot: 2 } as const;
/** Languages.dbc (3.3.5a): id, localized name. */
const LANGUAGES = { name: 1 } as const;

/** Map.dbc (3.3.5a): id, internal name, instance type, flags, PvP, localized name. */
const MAP = { name: 5 } as const;

/** TalentTab.dbc (3.3.5a): 1 name (localized), 18 SpellIconID, 20 class mask, 22 order. SpellIcon.dbc: 1 path. */
const TALENT_TAB = { name: 1, icon: 18, classMask: 20, order: 22 } as const;
/** SpellShapeshiftForm.dbc (3.3.5a): 1 bonus action bar. */
const SHAPESHIFT_FORM = { bonusBar: 1 } as const;

/** ItemClass.dbc (3.3.5a): 0 class, 3 name (localized). ItemSubClass.dbc: 0 class, 1 subclass, 10 display name, 27 verbose name (localized). */
const ITEM_CLASS = { id: 0, name: 3 } as const;
const ITEM_SUBCLASS = { itemClass: 0, subclass: 1, displayName: 10, verboseName: 27 } as const;

/** CharTitles.dbc (3.3.5a): 2 name (localized, "%s" for the character's name), 19 female name, 36 bit index. */
const TITLE = { name: 2, femaleName: 19, bit: 36 } as const;

export const WORLD_TABLE_FILES = ["PaperDollItemFrame.dbc", "Languages.dbc", "Map.dbc", "TalentTab.dbc", "SpellIcon.dbc", "SpellShapeshiftForm.dbc", "gtCombatRatings.dbc",
  "ChatChannels.dbc", "EmotesText.dbc", "EmotesTextData.dbc", "CharTitles.dbc", "ItemClass.dbc", "ItemSubClass.dbc",
  "SkillLine.dbc", "SkillLineCategory.dbc", "SkillRaceClassInfo.dbc", "FactionTemplate.dbc", "Faction.dbc", "CreatureType.dbc", "QuestSort.dbc", "WorldMapArea.dbc", "WorldMapOverlay.dbc"] as const;
type WorldTableFile = (typeof WORLD_TABLE_FILES)[number];

/**
 * Item quality colors, poor (0) to heirloom (7): the string table Wow.exe 12340 keeps at 0x00AD2A84
 * (tests/world-tables.test.ts reads it back from the executable). The float components are the hex
 * bytes / 255.
 */
export const ITEM_QUALITY_HEX = Object.freeze([
  "|cff9d9d9d", "|cffffffff", "|cff1eff00", "|cff0070dd", "|cffa335ee", "|cffff8000", "|cffe6cc80", "|cffe6cc80",
]);
export const ITEM_QUALITY_TABLE_ADDRESS = 0x00ad2a84;

export function itemQualityColor(quality: number): { r: number; g: number; b: number; hex: string } {
  // Outside the table the engine's answer is not known; white is the common quality's own color.
  const hex = ITEM_QUALITY_HEX[quality] ?? ITEM_QUALITY_HEX[1]!;
  const byte = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
  return { r: byte(4), g: byte(6), b: byte(8), hex };
}

export interface InventorySlot {
  readonly slot: number;
  readonly emptyTexture: string;
}

export class WorldTables {
  readonly #locale: ClientLocale;
  readonly #slots = new Map<string, InventorySlot>();
  readonly #languages: Dbc;
  readonly #factions: Dbc;
  readonly #factionNames: Dbc;
  readonly #creatureTypes: Dbc;
  readonly #questSorts: Dbc;
  /** WorldMapArea.dbc, for the world map (src/world/WorldMap.ts). */
  readonly worldMapAreas: Dbc;
  /** WorldMapOverlay.dbc: a zone map's painted areas, shown once explored. */
  readonly worldMapOverlays: Dbc;
  readonly #maps: Dbc;
  readonly #talentTabs: Dbc;
  readonly #icons: Dbc;
  readonly #forms: Dbc;
  readonly #ratings: Dbc;
  readonly #channels: Dbc;
  readonly #emotes: Dbc;
  readonly #emoteTexts: Dbc;
  readonly #titles: Dbc;
  readonly #itemClasses = new Map<number, string>();
  readonly #skillLines: Dbc;
  readonly #skillRaceClass = new Map<number, { raceMask: number; classMask: number; flags: number; minLevel: number }[]>();
  readonly #skillCategories: { id: number; name: string; sort: number }[] = [];
  readonly #itemSubclasses = new Map<string, { displayName: string; verboseName: string }>();

  constructor(locale: ClientLocale, tables: Readonly<Record<WorldTableFile, Dbc>>) {
    this.#locale = locale;
    this.#languages = tables["Languages.dbc"];
    this.#factions = tables["FactionTemplate.dbc"];
    this.#factionNames = tables["Faction.dbc"];
    this.#creatureTypes = tables["CreatureType.dbc"];
    this.#questSorts = tables["QuestSort.dbc"];
    this.worldMapAreas = tables["WorldMapArea.dbc"];
    this.worldMapOverlays = tables["WorldMapOverlay.dbc"];
    this.#maps = tables["Map.dbc"];
    this.#talentTabs = tables["TalentTab.dbc"];
    this.#icons = tables["SpellIcon.dbc"];
    this.#forms = tables["SpellShapeshiftForm.dbc"];
    this.#ratings = tables["gtCombatRatings.dbc"];
    this.#channels = tables["ChatChannels.dbc"];
    this.#emotes = tables["EmotesText.dbc"];
    this.#emoteTexts = tables["EmotesTextData.dbc"];
    this.#titles = tables["CharTitles.dbc"];
    this.#skillLines = tables["SkillLine.dbc"];
    const skillCategories = tables["SkillLineCategory.dbc"];
    for (let row = 0; row < skillCategories.recordCount; row++) {
      this.#skillCategories.push({ id: skillCategories.u32(row, 0), name: skillCategories.localized(row, 1, locale), sort: skillCategories.u32(row, 18) });
    }
    this.#skillCategories.sort((a, b) => a.sort - b.sort || a.id - b.id);
    const raceClass = tables["SkillRaceClassInfo.dbc"];
    for (let row = 0; row < raceClass.recordCount; row++) {
      const skill = raceClass.u32(row, 1);
      this.#skillRaceClass.set(skill, [...this.#skillRaceClass.get(skill) ?? [], {
        raceMask: raceClass.u32(row, 2), classMask: raceClass.u32(row, 3), flags: raceClass.u32(row, 4), minLevel: raceClass.u32(row, 5),
      }]);
    }
    const classes = tables["ItemClass.dbc"];
    for (let row = 0; row < classes.recordCount; row++) {
      this.#itemClasses.set(classes.u32(row, ITEM_CLASS.id), classes.localized(row, ITEM_CLASS.name, locale));
    }
    const subclasses = tables["ItemSubClass.dbc"];
    for (let row = 0; row < subclasses.recordCount; row++) {
      this.#itemSubclasses.set(`${subclasses.u32(row, ITEM_SUBCLASS.itemClass)}:${subclasses.u32(row, ITEM_SUBCLASS.subclass)}`, {
        displayName: subclasses.localized(row, ITEM_SUBCLASS.displayName, locale),
        verboseName: subclasses.localized(row, ITEM_SUBCLASS.verboseName, locale),
      });
    }
    const paperDoll = tables["PaperDollItemFrame.dbc"];
    for (let row = 0; row < paperDoll.recordCount; row++) {
      this.#slots.set(paperDoll.string(row, PAPER_DOLL.name).toLowerCase(), {
        slot: paperDoll.u32(row, PAPER_DOLL.slot), emptyTexture: paperDoll.string(row, PAPER_DOLL.icon),
      });
    }
  }

  static async load(locale: ClientLocale, read: (path: string) => Promise<Uint8Array | undefined>): Promise<WorldTables> {
    const tables = await Promise.all(WORLD_TABLE_FILES.map(async (file) => {
      const path = `DBFilesClient\\${file}`;
      const bytes = await read(path);
      if (!bytes) throw new Error(`The client has no ${path}`);
      return [file, new Dbc(bytes, file)] as const;
    }));
    return new WorldTables(locale, Object.fromEntries(tables) as Record<WorldTableFile, Dbc>);
  }

  /** SkillLine.dbc (3.3.5a): 1 category, 3 name, 20 description (localized). */
  skillLine(id: number): { category: number; name: string; description: string } | undefined {
    const row = this.#skillLines.row(id);
    return row === undefined ? undefined : {
      category: this.#skillLines.u32(row, 1), name: this.#skillLines.localized(row, 3, this.#locale),
      description: this.#skillLines.localized(row, 20, this.#locale),
    };
  }

  /** SkillRaceClassInfo.dbc: the first row of a skill admitting a race and class (a zero mask admits all). */
  skillRaceClass(skill: number, race: number, classId: number): { flags: number; minLevel: number } | undefined {
    const row = this.#skillRaceClass.get(skill)?.find((each) =>
      (each.raceMask === 0 || (each.raceMask & (1 << (race - 1))) !== 0) && (each.classMask === 0 || (each.classMask & (1 << (classId - 1))) !== 0));
    return row && { flags: row.flags, minLevel: row.minLevel };
  }

  /** SkillLineCategory.dbc (1 name, 18 display order), in display order. */
  skillCategories(): { id: number; name: string }[] {
    return this.#skillCategories.map(({ id, name }) => ({ id, name }));
  }

  /** An item class's name (Waffe, Rüstung, …). */
  itemClassName(itemClass: number): string | undefined {
    return this.#itemClasses.get(itemClass);
  }

  /** A subclass's short name (tooltips: "Schwert") and long one (GetItemInfo: "Zweihandschwerter"). */
  itemSubclassName(itemClass: number, subclass: number): { displayName: string; verboseName: string } | undefined {
    return this.#itemSubclasses.get(`${itemClass}:${subclass}`);
  }

  /** Titles by bit index (PLAYER_CHOSEN_TITLE and the known-titles bits count in it): male and female names. */
  titles(): Map<number, { name: string; femaleName: string }> {
    const titles = new Map<number, { name: string; femaleName: string }>();
    for (let row = 0; row < this.#titles.recordCount; row++) {
      titles.set(this.#titles.u32(row, TITLE.bit), {
        name: this.#titles.localized(row, TITLE.name, this.#locale),
        femaleName: this.#titles.localized(row, TITLE.femaleName, this.#locale),
      });
    }
    return titles;
  }

  /** `GetInventorySlotInfo("HeadSlot")`; the client compares slot names without case. */
  inventorySlot(name: string): InventorySlot | undefined {
    return this.#slots.get(name.toLowerCase());
  }

  /** The class's talent tabs (non-pet), their names, icons and order. */
  talentTabs(classId: number): { name: string; icon: string; order: number }[] {
    const tabs: { name: string; icon: string; order: number }[] = [];
    for (let row = 0; row < this.#talentTabs.recordCount; row++) {
      if ((this.#talentTabs.u32(row, TALENT_TAB.classMask) & (1 << (classId - 1))) === 0) continue;
      tabs.push({
        name: this.#talentTabs.localized(row, TALENT_TAB.name, this.#locale),
        icon: this.iconPath(this.#talentTabs.u32(row, TALENT_TAB.icon)) ?? "",
        order: this.#talentTabs.u32(row, TALENT_TAB.order),
      });
    }
    return tabs;
  }

  /** The action bar a form brings (Battle Stance 1, Defensive 2, Berserker 3, Cat 1, Bear 3, …). */
  bonusBar(form: number): number {
    const row = form > 0 ? this.#forms.row(form) : undefined;
    return row === undefined ? 0 : this.#forms.u32(row, SHAPESHIFT_FORM.bonusBar);
  }

  /** gtCombatRatings.dbc: rating points per 1 %, 100 levels per rating (1-based rating index). */
  ratingPerPercent(rating: number, level: number): number | undefined {
    const row = (rating - 1) * 100 + Math.min(100, Math.max(1, level)) - 1;
    return row >= 0 && row < this.#ratings.recordCount ? this.#ratings.f32(row, 0) : undefined;
  }

  /** ChatChannels.dbc (3.3.5a): 0 id, 1 flags, 3 name pattern ("Allgemein - %s"), 20 name (both localized). */
  chatChannels(): { id: number; flags: number; pattern: string; name: string }[] {
    const list = [];
    for (let row = 0; row < this.#channels.recordCount; row++) {
      list.push({
        id: this.#channels.u32(row, 0), flags: this.#channels.u32(row, 1),
        pattern: this.#channels.localized(row, 3, this.#locale), name: this.#channels.localized(row, 20, this.#locale),
      });
    }
    return list.sort((a, b) => a.id - b.id);
  }

  /** EmotesText.dbc (3.3.5a): 0 id, 1 token (WAVE), 3-18 EmotesTextData ids; EmotesTextData.dbc: 1 text (localized). */
  emotes(): { id: number; token: string; texts: (string | undefined)[] }[] {
    const list = [];
    for (let row = 0; row < this.#emotes.recordCount; row++) {
      const texts: (string | undefined)[] = [];
      for (let slot = 0; slot < 16; slot++) {
        const id = this.#emotes.u32(row, 3 + slot);
        const textRow = id ? this.#emoteTexts.row(id) : undefined;
        texts.push(textRow === undefined ? undefined : this.#emoteTexts.localized(textRow, 1, this.#locale));
      }
      list.push({ id: this.#emotes.u32(row, 0), token: this.#emotes.string(row, 1).toUpperCase(), texts });
    }
    return list;
  }

  iconPath(id: number): string | undefined {
    const row = this.#icons.row(id);
    return row === undefined ? undefined : this.#icons.string(row, 1);
  }

  /** FactionTemplate.dbc (3.3.5a): faction 1, own group mask 3, friend groups 4, enemy groups 5, enemy factions 6..9, friend factions 10..13. */
  template(id: number): { faction: number; group: number; friendGroups: number; enemyGroups: number; enemies: number[]; friends: number[] } | undefined {
    const table = this.#factions;
    const row = table.row(id);
    if (row === undefined) return undefined;
    const field = (index: number) => table.u32(row, index);
    return {
      faction: field(1), group: field(3), friendGroups: field(4), enemyGroups: field(5),
      enemies: [6, 7, 8, 9].map(field).filter(Boolean), friends: [10, 11, 12, 13].map(field).filter(Boolean),
    };
  }

  /** Faction.dbc (3.3.5a): 1 reputation index (-1: none), 23 name (localized). */
  faction(id: number): { name: string; reputationIndex: number } | undefined {
    const row = this.#factionNames.row(id);
    if (row === undefined) return undefined;
    return { name: this.#factionNames.localized(row, 23, this.#locale), reputationIndex: this.#factionNames.i32(row, 1) };
  }

  /** QuestSort.dbc (3.3.5a): 1 name (localized), the quest log's header for a negative zone-or-sort. */
  questSortName(id: number): string | undefined {
    const row = this.#questSorts.row(id);
    return row === undefined ? undefined : this.#questSorts.localized(row, 1, this.#locale) || undefined;
  }

  /** CreatureType.dbc (3.3.5a): 1 name (localized), "Wildtier", "Humanoid", … */
  creatureTypeName(id: number): string | undefined {
    const row = this.#creatureTypes.row(id);
    return row === undefined ? undefined : this.#creatureTypes.localized(row, 1, this.#locale) || undefined;
  }

  /** CreatureType.dbc field 18, the flags: 1 never a TargetNearest* candidate (critter, non-combat pet, gas cloud). */
  creatureTypeFlags(id: number): number {
    const row = this.#creatureTypes.row(id);
    return row === undefined ? 0 : this.#creatureTypes.u32(row, 18);
  }

  /** Map.dbc's directory (field 1), the folder of the map's files under World\Maps. */
  mapDirectory(id: number): string | undefined {
    const row = this.#maps.row(id);
    return row === undefined ? undefined : this.#maps.string(row, 1);
  }

  /** Map.dbc's instance type (field 2): 0 none, 1 party dungeon, 2 raid, 3 battleground, 4 arena. */
  instanceType(id: number): number | undefined {
    const row = this.#maps.row(id);
    return row === undefined ? undefined : this.#maps.u32(row, 2);
  }

  mapName(id: number): string | undefined {
    const row = this.#maps.row(id);
    return row === undefined ? undefined : this.#maps.localized(row, MAP.name, this.#locale);
  }

  /** A language's id by its name in this locale (SendChatMessage names it). */
  languageId(name: string): number | undefined {
    for (let row = 0; row < this.#languages.recordCount; row++) {
      if (this.#languages.localized(row, LANGUAGES.name, this.#locale) === name) return this.#languages.u32(row, 0);
    }
    return undefined;
  }

  languageName(id: number): string | undefined {
    const row = this.#languages.row(id);
    return row === undefined ? undefined : this.#languages.localized(row, LANGUAGES.name, this.#locale);
  }
}
