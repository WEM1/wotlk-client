// How a character-model body looks (players, and NPCs drawn with a race's model): the look (race,
// sex, skin, face, hair, facial hair), which geosets (submeshes) show, and the textures. 3.3.5a
// DBCs, field positions checked against the client's data (tools/dump-dbc.ts):
//
// - CreatureDisplayInfoExtra.dbc: race 1, sex 2, skin 3, face 4, hair style 5, hair colour 6,
//   facial hair 7, the eleven worn display ids 8..18 (helm, shoulder, shirt, chest, belt, legs,
//   boots, wrist, gloves, tabard, cape), flags 19, the baked body texture 20
//   (`Textures\BakedNpcTextures\<name>`, the whole body with face and clothes painted in).
// - CharSections.dbc: race 1, sex 2, section 3 (0 skin, 1 face, 2 facial hair, 3 hair, 4 underwear),
//   three textures 4..6, flags 7, variation 8, colour 9.
// - CharHairGeosets.dbc: race 1, sex 2, style 3, geoset 4. CharacterFacialHairStyles.dbc: race 0,
//   sex 1, style 2, geosets 3..7 for groups 1, 3, 2, 16, 17.
// - ItemDisplayInfo.dbc: geoset groups 7..9, the eight region textures 15..22 (ArmUpper, ArmLower,
//   Hand, TorsoUpper, TorsoLower, LegUpper, LegLower, Foot), found as
//   `Item\TextureComponents\<Region>Texture\<name>_U.blp`, else `_M` / `_F` by sex.
//
// Geosets (Onixaz/benilla-wotlk `characters/geosets.rs`, 0x4dfda0, 0x4ea590): the region bases 1,
// 101, …, 1801 (group 7: 702) and 0 the body; group 0 the hair style's geoset (at least 1, the
// scalp); facial hair adds 100/300/200/1600/1700 to its row; ids above 1899 always show. Worn items
// then switch groups (branches B1..B8 of `visible_geosets`): gloves 401+, else the chest's sleeves
// 801+; the shirt's cuff 801+ unless the forearm is dressed; a robe (chest or pants group 3) hides the
// legs and shows its skirt 1301+, else boots 501+, else the pants' kneepads 901+; the tabard 1201+;
// the shirt's doublet 1001+ and the pants 1102+ (not under a chest robe or a tabard); the belt
// 1801+; the cloak 1501+. The helm's HelmetGeosetVisData is not applied yet.
//
// The body texture of a look without a bake is composed on a 256 × 256 atlas (benilla-wotlk
// `characters/sections.rs`): the skin, then the face (texture 0 to the lower face strip 0,192
// 128 × 64, texture 1 to the upper 0,160 128 × 32), facial hair and the hair's scalp the same way,
// and the underwear (texture 0 the pelvis to LegUpper 128,96 128 × 64, texture 1 the torso to
// TorsoUpper 128,0 128 × 64; each only where no item covers it). Worn items' region textures follow,
// per region by ascending cell (the reference's EQUIP_LAYER_COLUMN with its two choosers).

import { Dbc } from "./Dbc.ts";

export interface CharacterLook {
  race: number;
  sex: number;
  skin: number;
  face: number;
  hairStyle: number;
  hairColor: number;
  facialHair: number;
  /** The baked body texture of an NPC, or undefined for a look composed from CharSections. */
  baked: string | undefined;
}

/** One layer of the composed body texture: the first of these files that exists, drawn into a rectangle of the 256 × 256 atlas. */
export interface SkinLayer { files: string[]; rect: [number, number, number, number] | undefined }

/**
 * The display ids of what a body wears, by body slot: shirt, chest, belt, pants, boots, wrist,
 * gloves, tabard (as the reference's bodyslots 2..9), and the cloak. 0 or undefined: nothing.
 */
export interface Worn { slots: number[]; cloak: number }

/** The region tiles of the 256 × 256 atlas, ArmUpper … Foot (benilla-wotlk sections.rs EQUIP_TILES). */
const REGION_TILES: [number, number, number, number][] = [
  [0, 0, 128, 64], [0, 64, 128, 64], [0, 128, 128, 32], [128, 0, 128, 64],
  [128, 64, 128, 32], [128, 96, 128, 64], [128, 160, 128, 64], [128, 224, 128, 32],
];
const REGION_DIRS = ["ArmUpperTexture", "ArmLowerTexture", "HandTexture", "TorsoUpperTexture", "TorsoLowerTexture", "LegUpperTexture", "LegLowerTexture", "FootTexture"];
/** Per body slot and region, the cell an item's texture takes, -1 never (sections.rs EQUIP_LAYER_COLUMN). */
const LAYER_CELL = [
  [0, 0, -1, 0, 0, -1, -1, -1], [1, 1, -1, 1, 1, 1, 1, -1], [-1, -1, -1, -1, -1, 2, -1, -1], [-1, -1, -1, -1, -1, 0, 0, -1],
  [-1, -1, -1, -1, -1, -1, 2, 0], [-1, 2, -1, -1, -1, -1, -1, -1], [-1, 3, 0, -1, -1, -1, -1, -1], [-1, -1, -1, 4, 4, -1, -1, -1],
];
const SLOT = { shirt: 0, chest: 1, belt: 2, pants: 3, boots: 4, wrist: 5, gloves: 6, tabard: 7 } as const;
const NAKED: Worn = { slots: [], cloak: 0 };

const SECTION = { skin: 0, face: 1, facialHair: 2, hair: 3, underwear: 4 } as const;
const REGION_BASES = [1, 101, 201, 301, 401, 501, 601, 702, 801, 901, 1001, 1101, 1201, 1301, 1401, 1501, 1601, 1701, 1801];
const FACE_LOWER: [number, number, number, number] = [0, 192, 128, 64];
const FACE_UPPER: [number, number, number, number] = [0, 160, 128, 32];
const LEG_UPPER: [number, number, number, number] = [128, 96, 128, 64];
const TORSO_UPPER: [number, number, number, number] = [128, 0, 128, 64];

export const CHARACTER_TABLE_FILES = ["CreatureDisplayInfoExtra.dbc", "CharSections.dbc", "CharHairGeosets.dbc", "CharacterFacialHairStyles.dbc", "ItemDisplayInfo.dbc", "ChrRaces.dbc"] as const;

/** Which of an item display's models a slot shows. */
export type ItemModelKind = "weapon" | "shield" | "shoulderLeft" | "shoulderRight" | "helm";

/** An attached item's model file and its texture (the M2's texture type 2, "object skin"). */
export interface ItemModel { model: string; texture: string | undefined }

export class CharacterModels {
  readonly #extra: Dbc;
  /** (race, sex, section, variation, colour) → the three texture names. */
  readonly #sections = new Map<string, [string, string, string]>();
  readonly #hair = new Map<string, number>();
  readonly #facial = new Map<string, number[]>();
  readonly #items: Dbc;

  /** ChrRaces.dbc field 6, the race's ClientPrefix ("Hu", "Sc", …): a helm's file per race. */
  readonly #racePrefixes = new Map<number, string>();
  /** ChrRaces.dbc fields 4 and 5: the race's male and female display (CreatureDisplayInfo). */
  readonly #raceDisplays = new Map<number, [number, number]>();

  constructor(extra: Dbc, sections: Dbc, hair: Dbc, facial: Dbc, items: Dbc, races?: Dbc) {
    this.#extra = extra;
    this.#items = items;
    if (races) {
      for (let row = 0; row < races.recordCount; row++) {
        this.#racePrefixes.set(races.u32(row, 0), races.string(row, 6));
        this.#raceDisplays.set(races.u32(row, 0), [races.u32(row, 4), races.u32(row, 5)]);
      }
    }
    for (let row = 0; row < sections.recordCount; row++) {
      const key = [1, 2, 3, 8, 9].map((field) => sections.u32(row, field)).join(",");
      if (!this.#sections.has(key)) this.#sections.set(key, [sections.string(row, 4), sections.string(row, 5), sections.string(row, 6)]);
    }
    for (let row = 0; row < hair.recordCount; row++) this.#hair.set([1, 2, 3].map((field) => hair.u32(row, field)).join(","), hair.u32(row, 4));
    for (let row = 0; row < facial.recordCount; row++) {
      this.#facial.set([0, 1, 2].map((field) => facial.u32(row, field)).join(","), [3, 4, 5, 6, 7].map((field) => facial.u32(row, field)));
    }
  }

  /** A race's body (CreatureDisplayInfo id) for a sex (0 male, 1 female). */
  raceDisplay(race: number, sex: number): number | undefined {
    return this.#raceDisplays.get(race)?.[sex === 1 ? 1 : 0];
  }

  static async load(read: (path: string) => Promise<Uint8Array | undefined>): Promise<CharacterModels> {
    const tables = await Promise.all(CHARACTER_TABLE_FILES.map(async (file) => {
      const bytes = await read(`DBFilesClient\\${file}`);
      if (!bytes) throw new Error(`The client has no DBFilesClient\\${file}`);
      return new Dbc(bytes, file);
    }));
    return new CharacterModels(tables[0]!, tables[1]!, tables[2]!, tables[3]!, tables[4]!, tables[5]!);
  }

  /** An NPC's worn displays from CreatureDisplayInfoExtra (fields 8..18: helm, shoulder, shirt, …, cape). */
  npcWorn(extraId: number): Worn {
    const row = this.#extra.row(extraId);
    if (row === undefined) return NAKED;
    return { slots: [10, 11, 12, 13, 14, 15, 16, 17].map((field) => this.#extra.u32(row, field)), cloak: this.#extra.u32(row, 18) };
  }

  /** An NPC's helm and shoulder displays (CreatureDisplayInfoExtra fields 8 and 9). */
  npcHeadAndShoulders(extraId: number): { helm: number; shoulder: number } {
    const row = this.#extra.row(extraId);
    return row === undefined ? { helm: 0, shoulder: 0 } : { helm: this.#extra.u32(row, 8), shoulder: this.#extra.u32(row, 9) };
  }

  /**
   * An item display's model for a slot (ItemDisplayInfo.dbc: 1 and 2 the left and right model, 3 and
   * 4 their textures; files under Item\ObjectComponents\<kind>\, .mdx read as .m2). A helm's file is
   * per race and sex, `<model>_<ClientPrefix><M|F>.m2` (benilla-wotlk equipment helm_file, after
   * 0x4e7800); a shoulder pair is the left and the right model.
   */
  itemModel(display: number, kind: ItemModelKind, race = 0, sex = 0): ItemModel | undefined {
    const row = display ? this.#items.row(display) : undefined;
    if (row === undefined) return undefined;
    const right = kind === "shoulderRight";
    const model = this.#items.string(row, right ? 2 : 1);
    if (!model) return undefined;
    const texture = this.#items.string(row, right ? 4 : 3);
    const folder = kind === "weapon" ? "Weapon" : kind === "shield" ? "Shield" : kind === "helm" ? "Head" : "Shoulder";
    let stem = model.replace(/\.(mdx|mdl|m2)$/i, "");
    if (kind === "helm") {
      const prefix = this.#racePrefixes.get(race);
      if (!prefix) return undefined;
      stem = `${stem}_${prefix}${sex === 1 ? "F" : "M"}`;
    }
    const base = `Item\\ObjectComponents\\${folder}\\`;
    return { model: `${base}${stem}.m2`, texture: texture ? `${base}${texture.replace(/\.blp$/i, "")}.blp` : undefined };
  }

  /**
   * A cloak's texture (Wow.exe 0x4f21e0): `Item\ObjectComponents\Cape\` + ItemDisplayInfo field 3 +
   * `.blp`, the body model's texture of type 2. Undefined without a name.
   */
  capeTexture(display: number): string | undefined {
    const row = display ? this.#items.row(display) : undefined;
    const name = row === undefined ? "" : this.#items.string(row, 3);
    return name ? `Item\\ObjectComponents\\Cape\\${name.replace(/\.blp$/i, "")}.blp` : undefined;
  }

  /** An item display's three geoset groups. */
  #groups(display: number | undefined): [number, number, number] {
    const row = display ? this.#items.row(display) : undefined;
    return row === undefined ? [0, 0, 0] : [this.#items.u32(row, 7), this.#items.u32(row, 8), this.#items.u32(row, 9)];
  }

  #regionTexture(display: number | undefined, region: number): string {
    const row = display ? this.#items.row(display) : undefined;
    return row === undefined ? "" : this.#items.string(row, 15 + region);
  }

  /** An NPC's look from CreatureDisplayInfoExtra. */
  npcLook(extraId: number): CharacterLook | undefined {
    const row = this.#extra.row(extraId);
    if (row === undefined) return undefined;
    const field = (index: number) => this.#extra.u32(row, index);
    const bake = this.#extra.string(row, 20);
    return {
      race: field(1), sex: field(2), skin: field(3), face: field(4), hairStyle: field(5), hairColor: field(6), facialHair: field(7),
      baked: bake ? `Textures\\BakedNpcTextures\\${bake}` : undefined,
    };
  }

  /** Whether a submesh with this geoset id shows for the look and what it wears. */
  geosets(look: CharacterLook, worn: Worn = NAKED): (geoset: number) => boolean {
    const set = [...REGION_BASES];
    const hair = this.#hair.get(`${look.race},${look.sex},${look.hairStyle}`);
    if (hair !== undefined) set[0] = Math.max(1, hair);
    const facial = this.#facial.get(`${look.race},${look.sex},${look.facialHair}`);
    if (facial) {
      set[1] = facial[0]! + 100;
      set[3] = facial[1]! + 300;
      set[2] = facial[2]! + 200;
      set[16] = facial[3]! + 1600;
      set[17] = facial[4]! + 1700;
    }
    // The worn items' branches (B1..B8).
    const g = (slot: number, sub: number) => this.#groups(worn.slots[slot])[sub] || undefined;
    let ids = [0, ...set];
    const disable = (lo: number, hi: number) => { ids = ids.filter((id) => id < lo || id > hi); };
    const robe = g(SLOT.chest, 2) ?? g(SLOT.pants, 2);
    const gloves = g(SLOT.gloves, 0), sleeves = g(SLOT.chest, 0);
    if (gloves !== undefined) { disable(401, 499); ids.push(401 + gloves); } else if (sleeves !== undefined) ids.push(801 + sleeves);
    const forearmDressed = [SLOT.chest, SLOT.wrist, SLOT.gloves].some((slot) => this.#regionTexture(worn.slots[slot], 1) !== "");
    const cuff = g(SLOT.shirt, 0);
    if (!forearmDressed && cuff !== undefined) ids.push(801 + cuff);
    const boots = g(SLOT.boots, 0), knees = g(SLOT.pants, 1);
    if (robe !== undefined) {
      disable(501, 599); disable(902, 999); disable(1100, 1199); disable(1300, 1399);
      ids.push(1301 + robe);
    } else if (boots !== undefined) { disable(501, 599); ids.push(901, 501 + boots); } else if (knees !== undefined) ids.push(901 + knees);
    else ids.push(901);
    const tabard = g(SLOT.tabard, 0);
    if (robe === undefined && tabard !== undefined) ids.push(1201 + tabard);
    if (g(SLOT.chest, 2) === undefined && tabard === undefined) {
      const doublet = g(SLOT.shirt, 1), legs = g(SLOT.pants, 0);
      if (doublet !== undefined) ids.push(1001 + doublet);
      if (legs !== undefined) ids.push(1102 + legs);
    }
    const belt = g(SLOT.belt, 0);
    if (belt !== undefined) { disable(1800, 1899); ids.push(1801 + belt); }
    const cloak = this.#groups(worn.cloak)[0];
    if (cloak) { disable(1500, 1599); ids.push(1501 + cloak); }
    const visible = new Set(ids);
    return (geoset) => geoset > 1899 || visible.has(geoset);
  }

  #section(look: CharacterLook, section: number, variation: number, color: number): [string, string, string] | undefined {
    return this.#sections.get(`${look.race},${look.sex},${section},${variation},${color}`);
  }

  /** The texture of the hair (M2 texture type 6): the style's row, else style 1's at that colour. */
  hairTexture(look: CharacterLook): string | undefined {
    const name = this.#section(look, SECTION.hair, look.hairStyle, look.hairColor)?.[0] || this.#section(look, SECTION.hair, 1, look.hairColor)?.[0];
    return name || undefined;
  }

  /** The layers of a composed body texture (M2 texture type 1), in drawing order. */
  skinLayers(look: CharacterLook, worn: Worn = NAKED): SkinLayer[] {
    const layers: SkinLayer[] = [];
    const add = (file: string | undefined, rect: SkinLayer["rect"]) => { if (file) layers.push({ files: [file], rect }); };
    add(this.#section(look, SECTION.skin, 0, look.skin)?.[0], undefined);
    const face = this.#section(look, SECTION.face, look.face, look.skin);
    add(face?.[0], FACE_LOWER);
    add(face?.[1], FACE_UPPER);
    const facial = this.#section(look, SECTION.facialHair, look.facialHair, look.hairColor);
    add(facial?.[0], FACE_LOWER);
    add(facial?.[1], FACE_UPPER);
    const hair = this.#section(look, SECTION.hair, look.hairStyle, look.hairColor);
    add(hair?.[1], FACE_LOWER);
    add(hair?.[2], FACE_UPPER);
    // Each worn item's region textures, per region by ascending cell (sections.rs equip_column).
    const groups = (slot: number) => this.#groups(worn.slots[slot]);
    const cell = (slot: number, region: number): number => {
      if (region === 1 && slot === SLOT.gloves && groups(slot)[0]) return 6;
      if (region === 1 && slot === SLOT.chest && groups(slot)[0]) return 5;
      if (region === 6 && slot === SLOT.boots && groups(slot)[0]) return 3;
      if (region === 6 && slot === SLOT.chest && groups(slot)[2]) return 4;
      if (region === 6 && slot === SLOT.pants && groups(slot)[2]) return groups(SLOT.chest)[2] ? 3 : 4;
      return LAYER_CELL[slot]![region]!;
    };
    const items: { region: number; cell: number; name: string }[] = [];
    for (let slot = 0; slot < 8; slot++) {
      for (let region = 0; region < 8; region++) {
        const name = this.#regionTexture(worn.slots[slot], region);
        const at = cell(slot, region);
        if (name && at >= 0) items.push({ region, cell: at, name });
      }
    }
    // The underwear only where nothing covers it: the pelvis under pants or a chest, the torso under a shirt, chest or tabard.
    const covered = (region: number) => items.some((item) => item.region === region);
    const underwear = this.#section(look, SECTION.underwear, 0, look.skin);
    if (!covered(5)) add(underwear?.[0], LEG_UPPER);
    if (!covered(3)) add(underwear?.[1], TORSO_UPPER);
    const letter = look.sex === 1 ? "F" : "M";
    items.sort((a, b) => a.region - b.region || a.cell - b.cell);
    for (const item of items) {
      const base = `Item\\TextureComponents\\${REGION_DIRS[item.region]}\\${item.name}`;
      layers.push({ files: [`${base}_U.blp`, `${base}_${letter}.blp`], rect: REGION_TILES[item.region] });
    }
    return layers;
  }
}
