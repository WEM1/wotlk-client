// The character's spells and action bar: SMSG_INITIAL_SPELLS / LEARNED / REMOVED / SUPERCEDED, and
// SMSG_ACTION_BUTTONS (144 slots: 24-bit action, 8-bit type). Spell names, ranks and icons come from the
// gateway's spell records (the locale's Spell.dbc, src/gateway/SpellRecords.ts).
//
// The spellbook: a "General" tab (GENERAL_SPELLS, Interface\Icons\Ability_Kick — the strings Wow.exe's
// SpellBookFrame.cpp uses) and one tab per talent tab of the class (TalentTab.dbc, in its order), a
// spell going to the tab named like one of its class skill lines (SkillLine category 7). Spells with
// the "do not display" attribute (0x80: weapon and armor skills, languages, internal spells) or
// "not in spellbook" (AttributesEx4 0x8000, e.g. Summon Friend) are not in the book. Within a tab
// spells are sorted by name, ranks in order; the native client's order is not checked yet.
//
// The book has two views (CVar ShowAllSpellRanks): every rank, or only the highest known rank of
// each spell. GetSpellTabInfo reports both (offset and count in each); a slot of the short view maps
// to the full book's slot with GetKnownSlotFromHighestRankSlot.

import { OPCODES, SPELL_CAST_RESULTS } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import type { SpellRecord } from "../gateway/SpellRecords.ts";
import { referencedSpells } from "./SpellText.ts";

const ATTRIBUTE = { passive: 0x40, hidden: 0x80 } as const;
const ATTRIBUTE_EX4_NOT_IN_SPELLBOOK = 0x8000;
const SKILL_CATEGORY_CLASS = 7;
export const ACTION_BUTTONS = 144;
export const ACTION_TYPE = { spell: 0x00, macro: 0x40, item: 0x80 } as const;
/** The auto attack spell (FrameXML's IsAttackAction / IsAttackSpell). */
export const AUTO_ATTACK = 6603;

/** A tab's name is either its own (talent tabs) or a client string's, looked up when asked (`nameKey`). */
export interface SpellTab {
  name: string; nameKey?: string; icon: string; spells: SpellRecord[]; offset: number;
  /** The tab in the highest-rank view: the spells shown and where they start. */
  highest: SpellRecord[]; highestOffset: number;
}
export interface TalentTabInfo { name: string; icon: string; order: number }

const RESULT_NAMES: ReadonlyMap<number, string> = new Map(Object.entries(SPELL_CAST_RESULTS).map(([name, code]) => [code, name]));

export interface SpellsHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** A client string by name, once the interface runs. */
  text(name: string): string | undefined;
  /** A cast was sent (the global cooldown starts). */
  castSent?(id: number): void;
  /** The selected unit, which a cast names as its target (the server checks it per spell). */
  target?(): bigint | undefined;
  /** AttackTarget(): the auto attack turned on at the target, or off (Melee.toggle). */
  attack?(): void;
}

export class Spells {
  readonly #host: SpellsHost;
  readonly known = new Set<number>();
  readonly records = new Map<number, SpellRecord>();
  /** Packed action per slot (1-based slot n at index n - 1); 0 is empty. */
  readonly buttons = new Array<number>(ACTION_BUTTONS).fill(0);
  tabs: SpellTab[] = [];
  #castCount = 0;
  /** Set once the world tables are there: records for spell ids, the class's talent tabs, the General tab. */
  #fetch: ((ids: number[]) => Promise<SpellRecord[]>) | undefined;
  #talentTabs: TalentTabInfo[] = [];
  #general: { nameKey: string; icon: string } = { nameKey: "", icon: "" };
  /** Spells wanted outside the book (want). */
  readonly #extra = new Set<number>();
  /** Settles once configure() has been called. */
  readonly #configured: Promise<void>;
  #markConfigured!: () => void;

  constructor(host: SpellsHost) {
    this.#host = host;
    this.#configured = new Promise((resolve) => { this.#markConfigured = resolve; });
    const { session } = host;
    session.on(OPCODES.SMSG_INITIAL_SPELLS, (packet) => {
      const reader = new PacketReader(packet.payload);
      reader.u8();
      const count = reader.u16();
      for (let index = 0; index < count; index++) { this.known.add(reader.u32()); reader.u16(); }
      void this.#refresh();
    });
    session.on(OPCODES.SMSG_LEARNED_SPELL, (packet) => {
      const id = new PacketReader(packet.payload).u32();
      this.known.add(id);
      void this.#refresh().then(() => this.#host.emit("LEARNED_SPELL_IN_TAB", this.tabOf(id)));
    });
    session.on(OPCODES.SMSG_REMOVED_SPELL, (packet) => {
      this.known.delete(new PacketReader(packet.payload).u32());
      void this.#refresh();
    });
    session.on(OPCODES.SMSG_SUPERCEDED_SPELL, (packet) => {
      const reader = new PacketReader(packet.payload);
      this.known.delete(reader.u32());
      this.known.add(reader.u32());
      void this.#refresh();
    });
    session.on(OPCODES.SMSG_ACTION_BUTTONS, (packet) => {
      const reader = new PacketReader(packet.payload);
      const state = reader.u8();
      // State 2 clears the bars; otherwise all 144 slots follow.
      for (let slot = 0; slot < ACTION_BUTTONS; slot++) this.buttons[slot] = state === 2 ? 0 : reader.u32();
      void this.#refresh().then(() => this.#host.emit("ACTIONBAR_SLOT_CHANGED", 0));
    });
    session.on(OPCODES.SMSG_CAST_FAILED, (packet) => {
      const reader = new PacketReader(packet.payload);
      reader.u8();
      reader.u32();
      const name = RESULT_NAMES.get(reader.u8());
      // The client says why in the error frame, in its own words (SPELL_FAILED_*).
      const text = name ? this.#host.text(name) : undefined;
      if (text) this.#host.emit("UI_ERROR_MESSAGE", text);
    });
  }

  /** The world tables are loaded: spells can be named and placed in the book. */
  configure(fetch: (ids: number[]) => Promise<SpellRecord[]>, general: { nameKey: string; icon: string }, talentTabs: TalentTabInfo[]): Promise<void> {
    this.#fetch = fetch;
    this.#markConfigured();
    this.#general = general;
    this.#talentTabs = [...talentTabs].sort((a, b) => a.order - b.order);
    // The tabs are there from now on, as in the native client (FrameXML asks for tab 1 when it loads).
    this.#build();
    return this.#refresh();
  }

  /**
   * Records for spells outside the book (item spells), with the spells their descriptions refer to
   * ($6788d). Asked for before the tables are there, they are fetched once they are, and the promise
   * settles then.
   */
  async want(ids: Iterable<number>): Promise<void> {
    for (const id of ids) if (id > 0) this.#extra.add(id);
    await this.#configured;
    await this.#fetchMissing([...this.#extra]);
  }

  async #fetchMissing(ids: number[]): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.records.has(id));
    if (missing.length === 0 || !this.#fetch) return;
    const fetched = await this.#fetch(missing);
    for (const record of fetched) this.records.set(record.id, record);
    const referenced = fetched.flatMap((record) => referencedSpells(record.text.description)).filter((id) => !this.records.has(id));
    if (referenced.length > 0) for (const record of await this.#fetch([...new Set(referenced)])) this.records.set(record.id, record);
  }

  async #refresh(): Promise<void> {
    if (!this.#fetch) return;
    const wanted = new Set(this.known);
    for (const packed of this.buttons) if (packed && (packed >>> 24) === ACTION_TYPE.spell) wanted.add(packed & 0xffffff);
    await this.#fetchMissing([...wanted, ...this.#extra]);
    this.#build();
    this.#host.emit("SPELLS_CHANGED");
  }

  #build(): void {
    const tab = (name: string, icon: string, nameKey?: string): SpellTab =>
      ({ name, ...(nameKey ? { nameKey } : {}), icon, spells: [], offset: 0, highest: [], highestOffset: 0 });
    const general = tab("", this.#general.icon, this.#general.nameKey);
    const classTabs = this.#talentTabs.map((talentTab) => tab(talentTab.name, talentTab.icon));
    for (const id of this.known) {
      const record = this.records.get(id);
      if (!record || record.attributes & ATTRIBUTE.hidden || record.attributesEx4 & ATTRIBUTE_EX4_NOT_IN_SPELLBOOK) continue;
      if (record.skillLines.length === 0) continue;
      const lines = record.skillLines.filter((line) => line.category === SKILL_CATEGORY_CLASS).map((line) => line.name);
      (classTabs.find((each) => lines.includes(each.name)) ?? general).spells.push(record);
    }
    this.tabs = [general, ...classTabs];
    let offset = 0;
    let highestOffset = 0;
    for (const each of this.tabs) {
      each.spells.sort((a, b) => a.name.localeCompare(b.name) || a.rank.localeCompare(b.rank, undefined, { numeric: true }) || a.id - b.id);
      // The highest rank is the last of its name.
      each.highest = each.spells.filter((spell, at) => each.spells[at + 1]?.name !== spell.name);
      each.offset = offset;
      each.highestOffset = highestOffset;
      offset += each.spells.length;
      highestOffset += each.highest.length;
    }
  }

  /** GetKnownSlotFromHighestRankSlot: the full book's slot of a slot in the highest-rank view. */
  slotFromHighestRank(slot: number): number | undefined {
    for (const each of this.tabs) {
      if (slot > each.highestOffset && slot <= each.highestOffset + each.highest.length) {
        return this.indexOf(each.highest[slot - each.highestOffset - 1]!.id);
      }
    }
    return undefined;
  }

  /** The spell at a 1-based spellbook index. */
  atIndex(index: number): SpellRecord | undefined {
    for (const tab of this.tabs) {
      if (index > tab.offset && index <= tab.offset + tab.spells.length) return tab.spells[index - tab.offset - 1];
    }
    return undefined;
  }

  indexOf(id: number): number | undefined {
    for (const tab of this.tabs) {
      const at = tab.spells.findIndex((spell) => spell.id === id);
      if (at >= 0) return tab.offset + at + 1;
    }
    return undefined;
  }

  tabOf(id: number): number {
    return this.tabs.findIndex((tab) => tab.spells.some((spell) => spell.id === id)) + 1;
  }

  isPassive(record: SpellRecord): boolean {
    return (record.attributes & ATTRIBUTE.passive) !== 0;
  }

  /** The item entries on the action bars. */
  itemActions(): number[] {
    return this.buttons.filter((packed) => packed && (packed >>> 24) === ACTION_TYPE.item).map((packed) => packed & 0xffffff);
  }

  /** What is in action slot `slot` (1-based). */
  action(slot: number): { type: number; id: number } | undefined {
    const packed = this.buttons[slot - 1] ?? 0;
    return packed ? { type: packed >>> 24, id: packed & 0xffffff } : undefined;
  }

  /** CMSG_CAST_SPELL on the player (target mask 0); a spell that needs a target answers SMSG_CAST_FAILED. */
  /**
   * CMSG_CAST_SPELL: cast count, spell, cast flags 0, then SpellCastTargets: the selected unit
   * (TARGET_FLAG_UNIT 0x2 and its packed GUID) where there is one, else none (mask 0, the caster).
   * The server picks each effect's own targets from that (AzerothCore Spell::SelectSpellTargets).
   */
  cast(id: number): void {
    // Attack (6603, the one spell with SPELL_EFFECT_ATTACK) is never sent as a cast: the client's
    // cast attempt turns the auto attack on or off instead (benilla-wotlk ui_action SPELL_ATTACK,
    // "toggles melee rather than casting"); the server ignores a CMSG_CAST_SPELL of it.
    if (id === AUTO_ATTACK && this.#host.attack) {
      this.#host.attack();
      return;
    }
    const target = this.#host.target?.();
    const packet = new PacketWriter().u8(this.nextCastCount()).u32(id).u8(0);
    if (target !== undefined) packet.u32(0x2).packedGuid(target);
    else packet.u32(0);
    this.#host.session.send(OPCODES.CMSG_CAST_SPELL, packet.toUint8Array());
    this.#host.castSent?.(id);
  }

  /** The cast counter the client numbers its casts with (CMSG_CAST_SPELL, CMSG_USE_ITEM). */
  nextCastCount(): number {
    this.#castCount = (this.#castCount + 1) & 0xff;
    return this.#castCount;
  }
}
