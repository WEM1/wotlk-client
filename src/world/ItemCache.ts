// Item templates from the server: CMSG_ITEM_QUERY_SINGLE (the item entry) and
// SMSG_ITEM_QUERY_SINGLE_RESPONSE, as AzerothCore builds it (Handlers/ItemHandler.cpp
// HandleItemQuerySingleOpcode; field types from Entities/Item/ItemTemplate.h, all 4 bytes but the two
// strings). The name and description come in the session's locale (item_template_locale). An unknown
// entry answers with only the entry | 0x80000000.
//
// Like the native client's item cache, each entry is asked for once; GET_ITEM_INFO_RECEIVED tells the
// interface when an answer arrives.

import { ITEM_SPELL_TRIGGERS as TRIGGER, OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";

export interface ItemStat { type: number; value: number }
export interface ItemDamage { min: number; max: number; school: number }
export interface ItemSpell { id: number; trigger: number; charges: number; cooldown: number; category: number; categoryCooldown: number }

/** An item's use spell: the first with an on-use trigger. */
export function useSpell(template: ItemTemplate | undefined): ItemSpell | undefined {
  return template?.spells.find((spell) => spell.trigger === TRIGGER.ITEM_SPELLTRIGGER_ON_USE || spell.trigger === TRIGGER.ITEM_SPELLTRIGGER_ON_NO_DELAY_USE);
}

export interface ItemTemplate {
  entry: number;
  itemClass: number;
  subclass: number;
  name: string;
  displayId: number;
  quality: number;
  flags: number;
  flags2: number;
  buyPrice: number;
  sellPrice: number;
  inventoryType: number;
  allowableClass: number;
  allowableRace: number;
  itemLevel: number;
  requiredLevel: number;
  requiredSkill: number;
  requiredSkillRank: number;
  requiredSpell: number;
  requiredReputationFaction: number;
  requiredReputationRank: number;
  maxCount: number;
  stackable: number;
  containerSlots: number;
  stats: ItemStat[];
  damages: ItemDamage[];
  armor: number;
  /** Holy, fire, nature, frost, shadow, arcane. */
  resistances: number[];
  /** Milliseconds. */
  delay: number;
  spells: ItemSpell[];
  bonding: number;
  description: string;
  startQuest: number;
  /** PageText.dbc id: a readable item (letters, books). */
  pageText: number;
  block: number;
  itemSet: number;
  maxDurability: number;
  /** Bag family mask: which items a bag takes (0 any). */
  bagFamily: number;
  /** Seconds, 0 for none. */
  duration: number;
  /** The enchanting skill disenchanting it needs; -1 when it cannot be disenchanted. */
  requiredDisenchantSkill: number;
}

export function parseItemTemplate(payload: Uint8Array): ItemTemplate | { entry: number; unknown: true } {
  const reader = new PacketReader(payload);
  const entry = reader.u32();
  if (entry & 0x80000000) return { entry: entry & 0x7fffffff, unknown: true };
  const itemClass = reader.u32();
  const subclass = reader.u32();
  reader.i32(); // sound override subclass
  const name = reader.cString();
  reader.cString(); reader.cString(); reader.cString(); // names 2–4, always empty
  const displayId = reader.u32();
  const quality = reader.u32();
  const flags = reader.u32();
  const flags2 = reader.u32();
  const buyPrice = reader.i32();
  const sellPrice = reader.u32();
  const inventoryType = reader.u32();
  const allowableClass = reader.i32();
  const allowableRace = reader.i32();
  const itemLevel = reader.u32();
  const requiredLevel = reader.u32();
  const requiredSkill = reader.u32();
  const requiredSkillRank = reader.u32();
  const requiredSpell = reader.u32();
  reader.u32(); // required honor rank
  reader.u32(); // required city rank
  const requiredReputationFaction = reader.u32();
  const requiredReputationRank = reader.u32();
  const maxCount = reader.i32();
  const stackable = reader.i32();
  const containerSlots = reader.u32();
  const statCount = reader.u32();
  const stats: ItemStat[] = [];
  for (let index = 0; index < statCount; index++) stats.push({ type: reader.u32(), value: reader.i32() });
  reader.u32(); // scaling stat distribution
  reader.u32(); // scaling stat value
  const damages: ItemDamage[] = [];
  for (let index = 0; index < 2; index++) damages.push({ min: reader.f32(), max: reader.f32(), school: reader.u32() });
  const armor = reader.u32();
  const resistances = [reader.i32(), reader.i32(), reader.i32(), reader.i32(), reader.i32(), reader.i32()];
  const delay = reader.u32();
  reader.u32(); // ammo type
  reader.f32(); // ranged range modifier
  const spells: ItemSpell[] = [];
  for (let index = 0; index < 5; index++) {
    spells.push({ id: reader.u32(), trigger: reader.u32(), charges: reader.i32(), cooldown: reader.i32(), category: reader.u32(), categoryCooldown: reader.i32() });
  }
  const bonding = reader.u32();
  const description = reader.cString();
  const pageText = reader.u32();
  reader.u32(); // language
  reader.u32(); // page material
  const startQuest = reader.u32();
  reader.u32(); // lock
  reader.i32(); // material
  reader.u32(); // sheath
  reader.i32(); // random property
  reader.i32(); // random suffix
  const block = reader.u32();
  const itemSet = reader.u32();
  const maxDurability = reader.u32();
  reader.u32(); // area
  reader.u32(); // map
  const bagFamily = reader.u32();
  reader.u32(); // totem category
  for (let index = 0; index < 3; index++) { reader.u32(); reader.u32(); } // sockets: color, content
  reader.u32(); // socket bonus
  reader.u32(); // gem properties
  const requiredDisenchantSkill = reader.i32();
  reader.f32(); // armor damage modifier
  const duration = reader.u32();
  reader.u32(); // item limit category
  reader.u32(); // holiday
  reader.assertFinished();
  return {
    entry, itemClass, subclass, name, displayId, quality, flags, flags2, buyPrice, sellPrice, inventoryType,
    allowableClass, allowableRace, itemLevel, requiredLevel, requiredSkill, requiredSkillRank, requiredSpell,
    requiredReputationFaction, requiredReputationRank, maxCount, stackable, containerSlots, stats,
    damages: damages.filter((damage) => damage.max > 0), armor, resistances, delay,
    spells: spells.filter((spell) => spell.id > 0), bonding, description, startQuest, pageText, block, itemSet, maxDurability, bagFamily, duration, requiredDisenchantSkill,
  };
}

export interface ItemCacheHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** A template arrived (before GET_ITEM_INFO_RECEIVED): what it refers to can be fetched. */
  described?(template: ItemTemplate): void;
}

export class ItemCache {
  readonly #host: ItemCacheHost;
  readonly #templates = new Map<number, ItemTemplate>();
  readonly #asked = new Set<number>();
  readonly #waiting = new Map<number, ((template: ItemTemplate | undefined) => void)[]>();

  constructor(host: ItemCacheHost) {
    this.#host = host;
    host.session.on(OPCODES.SMSG_ITEM_QUERY_SINGLE_RESPONSE, (packet) => {
      const answer = parseItemTemplate(packet.payload);
      const template = "unknown" in answer ? undefined : answer;
      if (template) { this.#templates.set(template.entry, template); this.#host.described?.(template); }
      for (const done of this.#waiting.get(answer.entry) ?? []) done(template);
      this.#waiting.delete(answer.entry);
      if (template) this.#host.emit("GET_ITEM_INFO_RECEIVED");
    });
  }

  /** The template if the server has described the item; otherwise asks (once) and answers undefined. */
  get(entry: number): ItemTemplate | undefined {
    const template = this.#templates.get(entry);
    if (!template && entry > 0) this.#ask(entry);
    return template;
  }

  /** A described item by its name (GetItemInfo takes names of items the client has seen). */
  byName(name: string): ItemTemplate | undefined {
    for (const template of this.#templates.values()) if (template.name === name) return template;
    return undefined;
  }

  /** Waits for the server's description (undefined for an entry the server does not know). */
  load(entry: number): Promise<ItemTemplate | undefined> {
    const template = this.#templates.get(entry);
    if (template) return Promise.resolve(template);
    return new Promise((done) => {
      this.#waiting.set(entry, [...this.#waiting.get(entry) ?? [], done]);
      this.#ask(entry);
    });
  }

  #ask(entry: number): void {
    if (this.#asked.has(entry)) return;
    this.#asked.add(entry);
    this.#host.session.send(OPCODES.CMSG_ITEM_QUERY_SINGLE, new PacketWriter().u32(entry).toUint8Array());
  }
}
