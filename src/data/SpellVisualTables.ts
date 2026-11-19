// What a spell shows (3.3.5a DBCs), after Onixaz/benilla-wotlk benilla-formats spell_visual (the
// 12340 record readers at 0x8b93f0, 0x8b9120, 0x8b8fe0):
//
// - SpellVisual.dbc (32 fields): 1 precast kit, 2 cast kit, 3 impact kit, 4 state kit (an aura's),
//   5 state-done kit, 6 channel kit, 7 has missile, 8 missile model (SpellVisualEffectName),
//   10 missile destination attachment (an index into MISSILE_ATTACH_TABLE, or the attachment id
//   itself under flag 0x200), 13 flags, 14 caster impact kit, 15 target impact kit, 16 missile
//   source attachment (same encoding, -1 none), 23 instant area kit, 24 impact area kit,
//   25 persistent area kit, 26–28 the missile's cast offset, 29–31 its impact offset.
// - SpellVisualKit.dbc (38 fields): 1 start animation, 2 animation (AnimationData ids, -1 none);
//   effect slots 3 head, 4 chest, 5 base, 6 left hand, 7 right hand, 8 breath, 11–13 special 1–3
//   on the attachments KIT_SLOT_ATTACHMENTS; 9 and 10 the left and right weapon effects (at the
//   left and right hand, 2 and 1); 14 the world effect (planted at the unit's feet in the world);
//   17–20 four CharProc types (-1 none), 21–24, 25–28, 29–32, 33–36 their four float parameters.
//   CharProc 14 makes the body translucent: parameter 0 the alpha factor, parameter 2 the fade in
//   whole ms (0: 1000), a ghost's 0.5 and stealth's 0.3 (benilla-wotlk aura_visual.rs).
// - SpellVisualEffectName.dbc (7 fields): 2 model path (.mdx: the file is the .m2), 4 scale.

import { Dbc } from "./Dbc.ts";

export const SPELL_VISUAL_FILES = ["SpellVisual.dbc", "SpellVisualKit.dbc", "SpellVisualEffectName.dbc"] as const;

/** The kit columns of the attached effect slots and each slot's M2 attachment (the client's slot walk, 0x745230). */
const KIT_SLOT_COLUMNS = [3, 4, 5, 6, 7, 8, 11, 12, 13];
export const KIT_SLOT_ATTACHMENTS = [0x14, 0x22, 0x13, 0x15, 0x16, 0x11, 0x17, 0x18, 0x19];
/** The attachments of kit columns 9 and 10, the weapon effects (left, right hand). */
const WEAPON_EFFECT_ATTACHMENTS = [2, 1];
/** The client's missile destination attachments (0xadaa20), indexed by SpellVisual column 10. */
export const MISSILE_ATTACH_TABLE = [0x14, 0x22, 0x13, 0x15, 0x16, 0x11, 0x17, 0x18, 0x19, 0x0f, 0x10, 0x25, 0x26, 0x16, 0x2f, 0x30];
/** Where a kit's world effect goes: in the world at the unit's feet, not on a bone. */
export const WORLD_EFFECT = -1;

export interface SpellVisual {
  precast: number; cast: number; impact: number; state: number; stateDone: number; channel: number;
  /** The missile's model (an effect name id), 0 for none. */
  missileModel: number;
  /** Where the missile flies to on the target, and where it leaves the caster (attachment ids). */
  missileDestination: number | undefined;
  missileSource: number | undefined;
  casterImpact: number; targetImpact: number;
  instantArea: number; impactArea: number; persistentArea: number;
}

export interface SpellVisualKit {
  /** AnimationData ids the unit plays: at a precast's start, and the kit's own; undefined for none. */
  startAnimation: number | undefined;
  animation: number | undefined;
  /** Effect models and the attachment each hangs on (WORLD_EFFECT: in the world). */
  effects: { attachment: number; model: string; scale: number }[];
  /** CharProc 14: the body's alpha while the kit plays, and its fade in ms. */
  alpha?: { factor: number; fadeMs: number };
}

/** The CharProc type that makes the body translucent. */
const CHAR_PROC_ALPHA = 14;

export class SpellVisualTables {
  readonly #visuals: Dbc;
  readonly #kits: Dbc;
  readonly #names: Dbc;
  readonly #kitCache = new Map<number, SpellVisualKit | undefined>();

  constructor(visuals: Dbc, kits: Dbc, names: Dbc) {
    const expect = (dbc: Dbc, fields: number) => {
      if (dbc.fieldCount !== fields) throw new Error(`${dbc.name} has ${dbc.fieldCount} fields, not ${fields}`);
    };
    expect(visuals, 32);
    expect(kits, 38);
    expect(names, 7);
    this.#visuals = visuals;
    this.#kits = kits;
    this.#names = names;
  }

  static async load(read: (path: string) => Promise<Uint8Array | undefined>): Promise<SpellVisualTables> {
    const [visuals, kits, names] = await Promise.all(SPELL_VISUAL_FILES.map(async (file) => {
      const bytes = await read(`DBFilesClient\\${file}`);
      if (!bytes) throw new Error(`The client has no DBFilesClient\\${file}`);
      return new Dbc(bytes, file);
    }));
    return new SpellVisualTables(visuals!, kits!, names!);
  }

  visual(id: number): SpellVisual | undefined {
    const row = id > 0 ? this.#visuals.row(id) : undefined;
    if (row === undefined) return undefined;
    const v = (field: number) => this.#visuals.u32(row, field);
    const flags = v(13);
    // Column 10 and 16: an index into the table, or (flag 0x200) the attachment id itself; index 13 is the held weapon, read as its table entry.
    const attachment = (column: number) => {
      const value = this.#visuals.i32(row, column);
      if (value < 0) return undefined;
      return flags & 0x200 ? value : MISSILE_ATTACH_TABLE[value];
    };
    return {
      precast: v(1), cast: v(2), impact: v(3), state: v(4), stateDone: v(5), channel: v(6),
      missileModel: v(8), missileDestination: attachment(10), missileSource: attachment(16),
      casterImpact: v(14), targetImpact: v(15), instantArea: v(23), impactArea: v(24), persistentArea: v(25),
    };
  }

  /** An effect name's model (the .m2) and scale. */
  effect(id: number): { model: string; scale: number } | undefined {
    const row = id > 0 && id !== 0xffffffff ? this.#names.row(id) : undefined;
    if (row === undefined) return undefined;
    const path = this.#names.string(row, 2);
    if (!path) return undefined;
    return { model: path.replace(/\.(mdx|mdl)$/i, ".m2"), scale: this.#names.f32(row, 4) || 1 };
  }

  kit(id: number): SpellVisualKit | undefined {
    if (this.#kitCache.has(id)) return this.#kitCache.get(id);
    const row = id > 0 ? this.#kits.row(id) : undefined;
    let kit: SpellVisualKit | undefined;
    if (row !== undefined) {
      const effects: SpellVisualKit["effects"] = [];
      const add = (column: number, attachment: number) => {
        const effect = this.effect(this.#kits.u32(row, column));
        if (effect) effects.push({ attachment, ...effect });
      };
      KIT_SLOT_COLUMNS.forEach((column, i) => add(column, KIT_SLOT_ATTACHMENTS[i]!));
      [9, 10].forEach((column, i) => add(column, WEAPON_EFFECT_ATTACHMENTS[i]!));
      add(14, WORLD_EFFECT);
      const anim = (field: number) => {
        const value = this.#kits.i32(row, field);
        return value >= 0 ? value : undefined;
      };
      kit = { startAnimation: anim(1), animation: anim(2), effects };
      for (let slot = 0; slot < 4; slot++) {
        if (this.#kits.i32(row, 17 + slot) !== CHAR_PROC_ALPHA) continue;
        kit.alpha = { factor: this.#kits.f32(row, 21 + slot), fadeMs: Math.trunc(this.#kits.f32(row, 29 + slot)) || 1000 };
        break;
      }
    }
    this.#kitCache.set(id, kit);
    return kit;
  }
}
