// Race, class and zone names for the character screens, from the selected locale's DBCs. Field
// positions are the 3.3.5a (12340) layouts, checked against the enGB and deDE files.

import type { ClientLocale } from "../locale/ClientLocale.ts";
import { Dbc } from "./Dbc.ts";

/** Field indices; each name is a localized string (16 slots + flags). */
const CHR_RACES = { baseLanguage: 7, clientFileString: 11, alliance: 13, name: 14, nameFemale: 31, nameMale: 48 } as const;
const CHR_CLASSES = { powerType: 2, name: 4, nameFemale: 21, nameMale: 38, filename: 55 } as const;
const AREA_TABLE = { map: 1, exploreBit: 3, flags: 4, name: 11 } as const;
/** AreaTable flags: a city or a city's subzone (AzerothCore AREA_FLAG_SLAVE_CAPITAL). */
const AREA_FLAG_CITY = 0x8;

/** The server's gender values in SMSG_CHAR_ENUM. */
export const GENDER = { male: 0, female: 1 } as const;

export const CHARACTER_TABLE_FILES = ["ChrRaces.dbc", "ChrClasses.dbc", "AreaTable.dbc"] as const;

export class CharacterTables {
  readonly #locale: ClientLocale;
  readonly #races: Dbc;
  readonly #classes: Dbc;
  readonly #areas: Dbc;

  constructor(locale: ClientLocale, files: { races: Dbc; classes: Dbc; areas: Dbc }) {
    this.#locale = locale;
    this.#races = files.races;
    this.#classes = files.classes;
    this.#areas = files.areas;
  }

  /** AreaTable.dbc field 3: the area's bit in the player's explored zones (PLAYER_EXPLORED_ZONES). */
  exploreBit(area: number): number | undefined {
    const row = this.#areas.row(area);
    return row === undefined ? undefined : this.#areas.u32(row, AREA_TABLE.exploreBit);
  }

  /** Reads the three tables with `read` (a path under `DBFilesClient\`). */
  static async load(locale: ClientLocale, read: (path: string) => Promise<Uint8Array | undefined>): Promise<CharacterTables> {
    const [races, classes, areas] = await Promise.all(CHARACTER_TABLE_FILES.map(async (file) => {
      const path = `DBFilesClient\\${file}`;
      const bytes = await read(path);
      if (!bytes) throw new Error(`The client has no ${path}`);
      return new Dbc(bytes, file);
    }));
    return new CharacterTables(locale, { races: races!, classes: classes!, areas: areas! });
  }

  /** The race's name for this gender (deDE has female forms, e.g. «Blutelfe»). */
  raceName(race: number, gender: number): string | undefined {
    return this.#gendered(this.#races, race, CHR_RACES, gender);
  }

  /** The race's file name (`Human`, `BloodElf`, …): the glue screens build model paths from it. */
  raceFile(race: number): string | undefined {
    const row = this.#races.row(race);
    return row === undefined ? undefined : this.#races.string(row, CHR_RACES.clientFileString);
  }

  /** The race's side: 0 Alliance, 1 Horde (ChrRaces "alliance" field). */
  raceSide(race: number): number | undefined {
    const row = this.#races.row(race);
    return row === undefined ? undefined : this.#races.u32(row, CHR_RACES.alliance);
  }

  /** The language the race speaks by default (Languages.dbc id). */
  raceLanguage(race: number): number | undefined {
    const row = this.#races.row(race);
    return row === undefined ? undefined : this.#races.u32(row, CHR_RACES.baseLanguage);
  }

  /** The class's power: 0 mana, 1 rage, 3 energy, 6 runic power. */
  classPowerType(classId: number): number | undefined {
    const row = this.#classes.row(classId);
    return row === undefined ? undefined : this.#classes.u32(row, CHR_CLASSES.powerType);
  }

  /** Every playable class's id, file name and name, in DBC order (for FillLocalizedClassList). */
  classes(gender: number): { id: number; file: string; name: string }[] {
    const list: { id: number; file: string; name: string }[] = [];
    for (let row = 0; row < this.#classes.recordCount; row++) {
      const id = this.#classes.u32(row, 0);
      const name = this.className(id, gender);
      if (name) list.push({ id, file: this.#classes.string(row, CHR_CLASSES.filename), name });
    }
    return list;
  }

  className(classId: number, gender: number): string | undefined {
    return this.#gendered(this.#classes, classId, CHR_CLASSES, gender);
  }

  /** The class's plain localized name, whatever the gender (ChrClasses name, UnitClassBase). */
  classBaseName(classId: number): string | undefined {
    const row = this.#classes.row(classId);
    return row === undefined ? undefined : this.#classes.localized(row, CHR_CLASSES.name, this.#locale);
  }

  /** The class's file name (`WARRIOR`, `DEATHKNIGHT`, …). */
  classFile(classId: number): string | undefined {
    const row = this.#classes.row(classId);
    return row === undefined ? undefined : this.#classes.string(row, CHR_CLASSES.filename);
  }

  /** AreaTable.dbc field 1: the map an area is on (the minimap's group dots, Wow.exe 0x7f3f40). */
  areaMap(area: number): number | undefined {
    const row = this.#areas.row(area);
    return row === undefined ? undefined : this.#areas.u32(row, AREA_TABLE.map);
  }

  /** Whether an area is a city (where the city-only chat channels are). */
  isCity(area: number): boolean {
    const row = this.#areas.row(area);
    return row !== undefined && (this.#areas.u32(row, AREA_TABLE.flags) & AREA_FLAG_CITY) !== 0;
  }

  zoneName(area: number): string | undefined {
    const row = this.#areas.row(area);
    return row === undefined ? undefined : this.#areas.localized(row, AREA_TABLE.name, this.#locale);
  }

  #gendered(dbc: Dbc, id: number, fields: { name: number; nameFemale: number; nameMale: number }, gender: number): string | undefined {
    const row = dbc.row(id);
    if (row === undefined) return undefined;
    // The gendered forms are empty where the language has none (all of enGB); then the plain name stands.
    const gendered = gender === GENDER.female ? fields.nameFemale : fields.nameMale;
    return dbc.localized(row, gendered, this.#locale) || dbc.localized(row, fields.name, this.#locale);
  }
}
