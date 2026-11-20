// Auras (buffs and debuffs) on the units the client knows, as the server reports them.
//
// SMSG_AURA_UPDATE (one aura) and SMSG_AURA_UPDATE_ALL (all of a unit's): the unit's packed GUID,
// then per aura (AzerothCore AuraApplication::BuildUpdatePacket): slot u8, spell u32 (0: removed),
// flags u8, caster level u8, stacks or charges u8, the caster's packed GUID unless flag 0x08 (cast
// by the unit itself), max duration and duration u32 (ms) under 0x20. Flags (SpellAuraDefines.h):
// 0x08 caster is the unit, 0x10 positive, 0x20 has a duration, 0x80 negative.
// Each change fires UNIT_AURA for the units the interface names (player, target).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { SessionPort } from "../net/WorldSession.ts";

export const AURA_FLAG = { selfCast: 0x08, positive: 0x10, duration: 0x20, negative: 0x80 } as const;

export interface Aura {
  slot: number;
  spellId: number;
  flags: number;
  level: number;
  stacks: number;
  /** The caster's GUID (the unit itself under flag 0x08). */
  caster: bigint;
  /** Milliseconds; 0 without a duration. */
  maxDuration: number;
  /** When it runs out, on performance.now()'s clock; 0 without a duration. */
  expires: number;
}

export interface AuraHost {
  readonly session: SessionPort;
  now(): number;
  /** Tells the interface a unit's auras changed (UNIT_AURA for its token). */
  changed(guid: bigint): void;
  /** The spell records a unit's auras show (name, icon) are asked for here. */
  want(spellIds: number[], guid: bigint): void;
  /** An aura came, went or changed its stacks (SPELL_AURA_APPLIED, _REMOVED, _APPLIED_DOSE, _REMOVED_DOSE). */
  logged?(event: string, aura: Aura, unit: bigint, stacks?: number): void;
}

export class Auras {
  readonly #host: AuraHost;
  readonly #byUnit = new Map<bigint, Map<number, Aura>>();

  constructor(host: AuraHost) {
    this.#host = host;
    host.session.on(OPCODES.SMSG_AURA_UPDATE, (packet) => this.#read(new PacketReader(packet.payload), false));
    host.session.on(OPCODES.SMSG_AURA_UPDATE_ALL, (packet) => this.#read(new PacketReader(packet.payload), true));
  }

  #read(reader: PacketReader, all: boolean): void {
    const guid = readPackedGuid(reader);
    // A unit's first full list (it came into view) is its state, not news: the log stays quiet.
    const quiet = all && !this.#byUnit.has(guid);
    const before = new Map(this.#byUnit.get(guid) ?? []);
    let auras = this.#byUnit.get(guid);
    if (!auras || all) this.#byUnit.set(guid, (auras = new Map()));
    const wanted: number[] = [];
    const now = this.#host.now();
    while (reader.remaining >= 5) {
      const slot = reader.u8();
      const spellId = reader.u32();
      if (spellId === 0) {
        const gone = auras.get(slot);
        auras.delete(slot);
        if (gone) this.#host.logged?.("SPELL_AURA_REMOVED", gone, guid);
        continue;
      }
      const flags = reader.u8();
      const level = reader.u8();
      const stacks = reader.u8();
      const caster = flags & AURA_FLAG.selfCast ? guid : readPackedGuid(reader);
      let maxDuration = 0, expires = 0;
      if (flags & AURA_FLAG.duration) {
        maxDuration = reader.u32();
        expires = now + reader.u32();
      }
      const aura = { slot, spellId, flags, level, stacks, caster, maxDuration, expires };
      auras.set(slot, aura);
      wanted.push(spellId);
      // The log tells what changed: a new aura, or more or fewer stacks of the same.
      const was = before.get(slot);
      if (!quiet) {
        if (!was || was.spellId !== spellId) this.#host.logged?.("SPELL_AURA_APPLIED", aura, guid);
        else if (stacks > was.stacks) this.#host.logged?.("SPELL_AURA_APPLIED_DOSE", aura, guid, stacks);
        else if (stacks < was.stacks) this.#host.logged?.("SPELL_AURA_REMOVED_DOSE", aura, guid, stacks);
      }
    }
    // A full list drops what it no longer names.
    if (all) for (const [slot, gone] of before) if (!auras.has(slot)) this.#host.logged?.("SPELL_AURA_REMOVED", gone, guid);
    if (wanted.length > 0) this.#host.want(wanted, guid);
    this.#host.changed(guid);
  }

  /** A unit's auras in slot order: helpful (positive) or harmful ones. */
  of(guid: bigint, harmful: boolean): Aura[] {
    const auras = [...(this.#byUnit.get(guid)?.values() ?? [])].sort((a, b) => a.slot - b.slot);
    return auras.filter((aura) => (harmful ? !(aura.flags & AURA_FLAG.positive) : (aura.flags & AURA_FLAG.positive) !== 0));
  }

  /** Each unit's auras' spells. */
  *units(): Iterable<[bigint, Iterable<number>]> {
    for (const [guid, auras] of this.#byUnit) yield [guid, [...auras.values()].map((aura) => aura.spellId)];
  }

  /** The unit left the client's view: its auras go with it. */
  forget(guid: bigint): void {
    this.#byUnit.delete(guid);
  }

  /** CancelUnitBuff: CMSG_CANCEL_AURA (spell u32) for one of the player's own buffs. */
  cancel(spellId: number): void {
    this.#host.session.send(OPCODES.CMSG_CANCEL_AURA, new PacketWriter().u32(spellId).toUint8Array());
  }
}
