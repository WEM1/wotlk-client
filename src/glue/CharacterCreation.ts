// Character creation as Wow.exe's CharacterCreation.cpp does it (the glue functions in the table at
// 0xac4228 and the helpers they call). Pure state: the glue API (GlueApi.ts) reads and changes it,
// the scene draws it, CreateCharacter sends it.
//
// - The races offered (0x4e1c20): the playable ones (ChrRaces flags bit 0x1 clear), first those
//   whose faction template's group mask has the "Alliance" faction group's bit, then "Horde"'s
//   (FactionTemplate field 3, FactionGroup.dbc maskID and internal name), each in ChrRaces order.
//   One is offered enabled when the account's expansion reaches the race's (ChrRaces field 68);
//   the classes likewise (ChrClasses field 59).
// - A race's classes are the CharBaseInfo.dbc pairs (race, class) (0x4e1ed0, 0x4dffe0).
// - The look (0x4eb150 and the others, through the CharSections table 0x4f3ba0 / 0x4f3b10 /
//   0x4f3ae0): sections by race, sex, type (0 skin, 1 face, 2 facial hair, 3 hair, 4 underwear),
//   variation and colour. Which sections a character may take (0x4f3a40 -> 0x4f39a0): flag 0x1
//   (playable) and neither 0x4 nor 0x8 for a new character; a death knight's need 0x1 and 0x4 or
//   0x10, and not 0x8.
//   - Skin (0x4eb150 / 0x4eb290): the next skin colour whose skin, current face and underwear
//     sections are all allowed.
//   - Face (0x4eb710): the next face that has a colour with face, skin and underwear allowed
//     (tried from the remembered skin on, as the client steps); the skin stays if it fits.
//   - Hair style (0x4f0490): the next style with an allowed colour; the colour stays if it fits.
//   - Hair colour (0x4eb500): the next allowed colour of the style.
//   - Facial hair (0x4ebca0): a race without facial hair sections steps through its
//     CharacterFacialHairStyles count; else the next variation with an allowed colour (the hair
//     colour changes to it if it must).
// - Each race and sex keeps its look while another is shown (0x4e20b0 / 0x4e1540 with the slots at
//   0xb6b0d0); one not seen yet gets a random look. A class the race cannot have becomes a random
//   one it can (0x4e0f50).
// - ResetCharCustomize (0x4e1fd0 via 0x4dff10): a random sex and race (of the enabled ones), a
//   random class for it and a random look.
// - The facing in radians (SetCharacterCreateFacing degrees * 0x9e2b40, Get * 0x9ed910).

import { Dbc } from "../data/Dbc.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";

const CHR_RACES = { flags: 1, factionTemplate: 2, clientFileString: 11, facialHair: 65, hair: 67, expansion: 68 } as const;
const CHR_CLASSES = { filename: 55, expansion: 59 } as const;
const CHAR_SECTIONS = { race: 1, sex: 2, type: 3, flags: 7, variation: 8, color: 9 } as const;
/** Section types. */
export const SECTION = { skin: 0, face: 1, facialHair: 2, hair: 3, underwear: 4 } as const;
/** GetSelectedClass's roles by class id (Wow.exe 0x552940, the bytes at 0xa394af): 2 tank, 4 healer, 8 damage. */
const CLASS_ROLES = [0, 11, 15, 9, 9, 13, 11, 13, 9, 9, 0, 15, 0];
const DEATH_KNIGHT = 6;

export const CREATION_TABLE_FILES = ["ChrRaces.dbc", "ChrClasses.dbc", "CharSections.dbc", "CharacterFacialHairStyles.dbc",
  "CharStartOutfit.dbc", "FactionTemplate.dbc", "FactionGroup.dbc", "CharBaseInfo.dbc"] as const;

/** A character's look: the numbers SMSG_CHAR_ENUM and CMSG_CHAR_CREATE carry. */
export interface Look { skin: number; face: number; hairStyle: number; hairColor: number; facialHair: number }

export class CreationTables {
  readonly races: Dbc;
  readonly classes: Dbc;
  readonly #outfits: Dbc;
  readonly #templates: Dbc;
  readonly #groups: Dbc;
  /** CharBaseInfo: "race,class" pairs (two bytes a record, read without the Dbc class). */
  readonly #pairs = new Set<string>();
  /** CharSections flags by "race,sex,type,variation,colour"; colour counts by "race,sex,type,variation"; variation counts by "race,sex,type". */
  readonly #sections = new Map<string, number>();
  readonly #colors = new Map<string, number>();
  readonly #variations = new Map<string, number>();
  readonly #facialStyles = new Map<string, number>();

  constructor(files: Record<(typeof CREATION_TABLE_FILES)[number], Uint8Array>) {
    this.races = new Dbc(files["ChrRaces.dbc"], "ChrRaces.dbc");
    this.classes = new Dbc(files["ChrClasses.dbc"], "ChrClasses.dbc");
    this.#outfits = new Dbc(files["CharStartOutfit.dbc"], "CharStartOutfit.dbc", { byteFields: true });
    this.#templates = new Dbc(files["FactionTemplate.dbc"], "FactionTemplate.dbc");
    this.#groups = new Dbc(files["FactionGroup.dbc"], "FactionGroup.dbc");
    const sections = new Dbc(files["CharSections.dbc"], "CharSections.dbc");
    for (let row = 0; row < sections.recordCount; row++) {
      const [race, sex, type, flags, variation, color] = [CHAR_SECTIONS.race, CHAR_SECTIONS.sex, CHAR_SECTIONS.type, CHAR_SECTIONS.flags,
        CHAR_SECTIONS.variation, CHAR_SECTIONS.color].map((field) => sections.u32(row, field)) as [number, number, number, number, number, number];
      this.#sections.set(`${race},${sex},${type},${variation},${color}`, flags);
      const v = `${race},${sex},${type},${variation}`;
      this.#colors.set(v, Math.max(this.#colors.get(v) ?? 0, color + 1));
      const t = `${race},${sex},${type}`;
      this.#variations.set(t, Math.max(this.#variations.get(t) ?? 0, variation + 1));
    }
    const facial = new Dbc(files["CharacterFacialHairStyles.dbc"], "CharacterFacialHairStyles.dbc");
    for (let row = 0; row < facial.recordCount; row++) {
      const key = `${facial.u32(row, 0)},${facial.u32(row, 1)}`;
      this.#facialStyles.set(key, (this.#facialStyles.get(key) ?? 0) + 1);
    }
    const base = files["CharBaseInfo.dbc"];
    const view = new DataView(base.buffer, base.byteOffset, base.byteLength);
    const count = view.getUint32(4, true), size = view.getUint32(12, true);
    for (let i = 0; i < count; i++) this.#pairs.add(`${base[20 + i * size]},${base[20 + i * size + 1]}`);
  }

  static async load(read: (path: string) => Promise<Uint8Array | undefined>): Promise<CreationTables> {
    const entries = await Promise.all(CREATION_TABLE_FILES.map(async (file) => {
      const bytes = await read(`DBFilesClient\\${file}`);
      if (!bytes) throw new Error(`The client has no DBFilesClient\\${file}`);
      return [file, bytes] as const;
    }));
    return new CreationTables(Object.fromEntries(entries) as Record<(typeof CREATION_TABLE_FILES)[number], Uint8Array>);
  }

  canBe(race: number, classId: number): boolean {
    return this.#pairs.has(`${race},${classId}`);
  }

  /** The section's flags, or undefined when the client has no such section. */
  section(race: number, sex: number, type: number, variation: number, color: number): number | undefined {
    return this.#sections.get(`${race},${sex},${type},${variation},${color}`);
  }
  colors(race: number, sex: number, type: number, variation: number): number {
    return this.#colors.get(`${race},${sex},${type},${variation}`) ?? 0;
  }
  variations(race: number, sex: number, type: number): number {
    return this.#variations.get(`${race},${sex},${type}`) ?? 0;
  }
  facialStyles(race: number, sex: number): number {
    return this.#facialStyles.get(`${race},${sex}`) ?? 0;
  }

  raceFile(race: number): string {
    const row = this.races.row(race);
    return row === undefined ? "" : this.races.string(row, CHR_RACES.clientFileString);
  }
  raceExpansion(race: number): number {
    const row = this.races.row(race);
    return row === undefined ? 99 : this.races.u32(row, CHR_RACES.expansion);
  }
  hairCustomization(race: number): string {
    const row = this.races.row(race);
    return row === undefined ? "NORMAL" : this.races.string(row, CHR_RACES.hair);
  }
  facialHairCustomization(race: number, sex: number): string {
    const row = this.races.row(race);
    return row === undefined ? "NORMAL" : this.races.string(row, CHR_RACES.facialHair + (sex === 1 ? 1 : 0));
  }
  /** The faction group a race belongs to (its internal and localized name), as GetFactionForRace (0x4e06f0). */
  faction(race: number, locale: ClientLocale): { internal: string; name: string } | undefined {
    const row = this.races.row(race);
    const template = row === undefined ? undefined : this.#templates.row(this.races.u32(row, CHR_RACES.factionTemplate));
    if (template === undefined) return undefined;
    const mask = this.#templates.u32(template, 3);
    for (let group = 0; group < this.#groups.recordCount; group++) {
      const bit = this.#groups.u32(group, 1);
      if (bit !== 0 && (mask & (1 << bit)) !== 0) return { internal: this.#groups.string(group, 2), name: this.#groups.localized(group, 3, locale) };
    }
    return undefined;
  }

  /** The playable races, Alliance first, then Horde (0x4e1c20). */
  offeredRaces(): number[] {
    const list: number[] = [];
    for (const side of ["Alliance", "Horde"]) {
      for (let row = 0; row < this.races.recordCount; row++) {
        if ((this.races.u32(row, CHR_RACES.flags) & 1) !== 0) continue;
        const race = this.races.u32(row, 0);
        if (this.faction(race, "enGB")?.internal === side) list.push(race);
      }
    }
    return list;
  }

  /** Every class in ChrClasses order. */
  classIds(): number[] {
    return Array.from({ length: this.classes.recordCount }, (_, row) => this.classes.u32(row, 0));
  }
  classFile(classId: number): string {
    const row = this.classes.row(classId);
    return row === undefined ? "" : this.classes.string(row, CHR_CLASSES.filename);
  }
  classExpansion(classId: number): number {
    const row = this.classes.row(classId);
    return row === undefined ? 99 : this.classes.u32(row, CHR_CLASSES.expansion);
  }
  roles(classId: number): number {
    return CLASS_ROLES[classId] ?? 0;
  }

  /**
   * What a new character of this race, class and sex wears (CharStartOutfit.dbc: race, class, sex
   * and outfit as the bytes of field 1; item, display and inventory type lists of 24 from field 2).
   */
  outfit(race: number, classId: number, sex: number): { displayId: number; inventoryType: number }[] {
    for (let row = 0; row < this.#outfits.recordCount; row++) {
      const packed = this.#outfits.u32(row, 1);
      if ((packed & 0xff) !== race || ((packed >>> 8) & 0xff) !== classId || ((packed >>> 16) & 0xff) !== sex) continue;
      const items: { displayId: number; inventoryType: number }[] = [];
      for (let i = 0; i < 24; i++) {
        const display = this.#outfits.i32(row, 26 + i);
        if (display > 0) items.push({ displayId: display, inventoryType: this.#outfits.u32(row, 50 + i) });
      }
      return items;
    }
    return [];
  }
}

/** Where an inventory type is worn (equipment slots 0..18); bags, ammo and quivers are not shown. */
const SLOT_OF_INVENTORY_TYPE: Record<number, number> = {
  1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 20: 4, 6: 5, 7: 6, 8: 7, 9: 8, 10: 9, 11: 10, 12: 12, 16: 14,
  13: 15, 17: 15, 21: 15, 14: 16, 22: 16, 23: 16, 15: 17, 25: 17, 26: 17, 28: 17, 19: 18,
};

/** Items by equipment slot, as the character list gives them. */
export function wornBySlot(items: readonly { displayId: number; inventoryType: number }[]): { displayId: number; inventoryType: number }[] {
  const slots = Array.from({ length: 19 }, () => ({ displayId: 0, inventoryType: 0 }));
  for (const item of items) {
    let slot = SLOT_OF_INVENTORY_TYPE[item.inventoryType];
    if (slot === undefined) continue;
    if (slot === 10 && slots[10]!.displayId) slot = 11;
    if (slot === 12 && slots[12]!.displayId) slot = 13;
    if (slot === 15 && slots[15]!.displayId && item.inventoryType === 13) slot = 16;
    if (!slots[slot]!.displayId) slots[slot] = { displayId: item.displayId, inventoryType: item.inventoryType };
  }
  return slots;
}

/** Whether a section with these flags may be taken (0x4f39a0 with 0x4f3a40's mode for a new character). */
export function sectionAllowed(flags: number | undefined, classId: number): boolean {
  if (flags === undefined) return false;
  if (classId === DEATH_KNIGHT) return (flags & 1) !== 0 && (flags & 0x14) !== 0 && (flags & 8) === 0;
  return (flags & 1) !== 0 && (flags & 0xc) === 0;
}

/** The character being made. */
export class CharacterCreation {
  readonly #tables: CreationTables;
  readonly #expansion: number;
  readonly #random: () => number;
  readonly races: number[];
  /** Index into `races`. */
  raceIndex = 0;
  sex = 0;
  classId = 1;
  look: Look = { skin: 0, face: 0, hairStyle: 0, hairColor: 0, facialHair: 0 };
  /** The facing in radians. */
  facing = 0;
  /** The skin the face steps from (0xb6b18c). */
  #rememberedSkin = 0;
  /** The looks of the races and sexes shown before (0xb6b0d0). */
  readonly #kept = new Map<string, Look>();
  /** Goes up with every change (the scene redraws). */
  version = 0;

  constructor(tables: CreationTables, accountExpansion: number, random: () => number = Math.random) {
    this.#tables = tables;
    this.#expansion = accountExpansion;
    this.#random = random;
    this.races = tables.offeredRaces();
  }

  get race(): number {
    return this.races[this.raceIndex] ?? 0;
  }
  get tables(): CreationTables {
    return this.#tables;
  }

  raceEnabled(race: number): boolean {
    return this.#tables.raceExpansion(race) <= this.#expansion;
  }
  classEnabled(classId: number): boolean {
    return this.#tables.classExpansion(classId) <= this.#expansion;
  }

  #pick<T>(list: readonly T[]): T | undefined {
    return list.length === 0 ? undefined : list[Math.floor(this.#random() * list.length) % list.length];
  }

  /** ResetCharCustomize (0x4e1fd0): a random sex, enabled race, class and look; facing kept. */
  reset(): void {
    this.#kept.clear();
    this.sex = this.#random() < 0.5 ? 0 : 1;
    const enabled = this.races.filter((race) => this.raceEnabled(race));
    this.raceIndex = Math.max(0, this.races.indexOf(this.#pick(enabled) ?? this.races[0]!));
    this.classId = this.#randomClass();
    this.randomize();
  }

  /** A random class the race can be and the account has (0x4e0f50). */
  #randomClass(): number {
    const classes = this.#tables.classIds().filter((id) => this.#tables.canBe(this.race, id) && this.classEnabled(id));
    return this.#pick(classes) ?? this.#tables.classIds().find((id) => this.#tables.canBe(this.race, id)) ?? 1;
  }

  #allowed(type: number, variation: number, color: number): boolean {
    return sectionAllowed(this.#tables.section(this.race, this.sex, type, variation, color), this.classId);
  }
  /** A skin colour that fits a face: skin, face and underwear sections allowed. */
  #skinFits(skin: number, face: number): boolean {
    return this.#allowed(SECTION.skin, 0, skin) && this.#allowed(SECTION.face, face, skin) && this.#allowed(SECTION.underwear, 0, skin);
  }

  /** RandomizeCharCustomization (0x4e17f0): a random allowed look. */
  randomize(): void {
    const t = this.#tables, race = this.race, sex = this.sex;
    const range = (n: number) => Array.from({ length: n }, (_, i) => i);
    const faces = range(t.variations(race, sex, SECTION.face));
    const skins = range(t.colors(race, sex, SECTION.skin, 0)).filter((skin) => faces.some((face) => this.#skinFits(skin, face)));
    const skin = this.#pick(skins) ?? 0;
    const face = this.#pick(faces.filter((f) => this.#skinFits(skin, f))) ?? 0;
    const styles = range(t.variations(race, sex, SECTION.hair)).filter((s) => range(t.colors(race, sex, SECTION.hair, s)).some((c) => this.#allowed(SECTION.hair, s, c)));
    const hairStyle = this.#pick(styles) ?? 0;
    const hairColor = this.#pick(range(t.colors(race, sex, SECTION.hair, hairStyle)).filter((c) => this.#allowed(SECTION.hair, hairStyle, c))) ?? 0;
    this.look = { skin, face, hairStyle, hairColor, facialHair: 0 };
    this.look.facialHair = this.#pick(this.#facialChoices()) ?? 0;
    this.#rememberedSkin = skin;
    this.version++;
  }

  #facialChoices(): number[] {
    const t = this.#tables, race = this.race, sex = this.sex;
    const variations = t.variations(race, sex, SECTION.facialHair);
    if (variations === 0) return Array.from({ length: Math.max(1, t.facialStyles(race, sex)) }, (_, i) => i);
    return Array.from({ length: variations }, (_, i) => i).filter((v) => this.#allowed(SECTION.facialHair, v, this.look.hairColor));
  }

  /** CycleCharCustomization(index 1..5, delta) (0x4e0b50 -> 0x4e01f0). */
  cycle(index: number, delta: number): void {
    if (delta === 0) return;
    const step = delta > 0 ? 1 : -1;
    const t = this.#tables, race = this.race, sex = this.sex, look = this.look;
    const next = (from: number, count: number, accept: (value: number) => boolean): number | undefined => {
      if (count <= 0) return undefined;
      for (let value = (from + step + count) % count; value !== from; value = (value + step + count) % count) if (accept(value)) return value;
      return undefined;
    };
    switch (index) {
      case 1: {
        const skin = next(look.skin, t.colors(race, sex, SECTION.skin, 0), (c) => this.#skinFits(c, look.face));
        if (skin !== undefined) { look.skin = skin; this.#rememberedSkin = skin; }
        break;
      }
      case 2: {
        let skinFor: number | undefined;
        const face = next(look.face, t.variations(race, sex, SECTION.face), (f) => {
          const count = t.colors(race, sex, SECTION.face, f);
          // The client's walk through the colours from the remembered skin (0x4eb710).
          for (let k = 0, guard = 0; k < count && guard < count * 2; k++, guard++) {
            k = (k + this.#rememberedSkin) % count;
            if (this.#skinFits(k, f)) { skinFor = k; return true; }
          }
          return false;
        });
        if (face !== undefined) {
          if (!this.#skinFits(look.skin, face) && skinFor !== undefined) look.skin = skinFor;
          look.face = face;
        }
        break;
      }
      case 3: {
        let colorFor: number | undefined;
        const style = next(look.hairStyle, t.variations(race, sex, SECTION.hair), (s) => {
          for (let c = 0; c < t.colors(race, sex, SECTION.hair, s); c++) if (this.#allowed(SECTION.hair, s, c)) { colorFor = c; return true; }
          return false;
        });
        if (style !== undefined) {
          if (!this.#allowed(SECTION.hair, style, look.hairColor) && colorFor !== undefined) look.hairColor = colorFor;
          look.hairStyle = style;
        }
        break;
      }
      case 4: {
        const color = next(look.hairColor, t.colors(race, sex, SECTION.hair, look.hairStyle), (c) => this.#allowed(SECTION.hair, look.hairStyle, c));
        if (color !== undefined) look.hairColor = color;
        break;
      }
      case 5: {
        if (t.variations(race, sex, SECTION.facialHair) === 0) {
          const count = t.facialStyles(race, sex);
          if (count > 0) look.facialHair = (look.facialHair + step + count) % count;
          break;
        }
        let colorFor: number | undefined;
        const style = next(look.facialHair, t.variations(race, sex, SECTION.facialHair), (v) => {
          for (let c = 0; c < t.colors(race, sex, SECTION.facialHair, v); c++) if (this.#allowed(SECTION.facialHair, v, c)) { colorFor = c; return true; }
          return false;
        });
        if (style !== undefined) {
          if (!this.#allowed(SECTION.facialHair, style, look.hairColor) && colorFor !== undefined) look.hairColor = colorFor;
          look.facialHair = style;
        }
        break;
      }
      default: return;
    }
    this.version++;
  }

  /** The look kept valid after a class change (a death knight's sections differ). */
  #fixLook(): void {
    const t = this.#tables, race = this.race, sex = this.sex, look = this.look;
    const range = (n: number) => Array.from({ length: n }, (_, i) => i);
    if (!this.#skinFits(look.skin, look.face)) {
      const pair = range(t.variations(race, sex, SECTION.face)).flatMap((face) => range(t.colors(race, sex, SECTION.skin, 0)).map((skin) => ({ skin, face })))
        .find(({ skin, face }) => this.#skinFits(skin, face));
      if (pair) { look.skin = pair.skin; look.face = pair.face; }
    }
    if (!this.#allowed(SECTION.hair, look.hairStyle, look.hairColor)) {
      const color = range(t.colors(race, sex, SECTION.hair, look.hairStyle)).find((c) => this.#allowed(SECTION.hair, look.hairStyle, c));
      if (color !== undefined) look.hairColor = color;
    }
  }

  /** Remembers the shown race and sex's look, then shows another (keeping its look, else a random one). */
  #switch(raceIndex: number, sex: number): void {
    this.#kept.set(`${this.race},${this.sex}`, { ...this.look });
    this.raceIndex = raceIndex;
    this.sex = sex;
    if (!this.#tables.canBe(this.race, this.classId)) this.classId = this.#randomClass();
    const kept = this.#kept.get(`${this.race},${this.sex}`);
    if (kept) { this.look = { ...kept }; this.#fixLook(); this.version++; } else this.randomize();
  }

  /** SetSelectedRace(index) (0x4e2470 -> 0x4e20b0): a 0-based index; out of range does nothing. */
  selectRace(index: number): void {
    if (index < 0 || index >= this.races.length || index === this.raceIndex) return;
    this.#switch(index, this.sex);
  }

  /** SetSelectedSex (0x4e1a60 -> 0x4e1540): 0 male, 1 female. */
  selectSex(sex: number): void {
    if (sex < 0 || sex > 1 || sex === this.sex) return;
    this.#switch(this.raceIndex, sex);
  }

  /** SetSelectedClass (0x4e1ac0 -> 0x4e1740): only a class the race can be. */
  selectClass(classId: number): void {
    if (!this.#tables.canBe(this.race, classId)) return;
    this.classId = classId;
    this.#fixLook();
    this.version++;
  }

  /** GetCreateBackgroundModel (0x4e0dd0): a death knight's scene, gnomes in the dwarves', trolls in the orcs'. */
  backgroundModel(): string {
    if (this.classId === DEATH_KNIGHT) return this.#tables.classFile(DEATH_KNIGHT);
    const race = this.race === 7 ? 3 : this.race === 8 ? 2 : this.race;
    return this.#tables.raceFile(race);
  }
}
