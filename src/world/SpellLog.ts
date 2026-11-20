// The spell side of the combat log: damage, heals, ticks, power and misses the server reports, and
// other units' casts. Each becomes the entry Blizzard_CombatLog's CombatLog_OnEvent reads: the
// prefix spellId, spellName, spellSchool, then the suffix's values.
//
// Packets (AzerothCore Unit.cpp, Object.cpp):
// - SMSG_SPELLNONMELEEDAMAGELOG: packed target, packed caster, spell, damage, overkill, school u8,
//   absorbed, resisted, physical u8, u8, blocked, hit info (0x2 critical), u8 → SPELL_DAMAGE
//   (amount, overkill, school, resisted, blocked, absorbed, critical, glancing, crushing).
// - SMSG_SPELLHEALLOG: packed target, packed caster, spell, heal, overheal, absorbed, critical u8, u8
//   → SPELL_HEAL (amount, overhealing, absorbed, critical).
// - SMSG_PERIODICAURALOG: packed target, packed caster, spell, count u32, per entry its aura type
//   and: periodic damage (3, 89) damage, overkill, school u32, absorbed, resisted, critical u8 →
//   SPELL_PERIODIC_DAMAGE; periodic heal (8, 20) heal, overheal, absorbed, critical u8 →
//   SPELL_PERIODIC_HEAL; energize (21, 24) power type, amount → SPELL_PERIODIC_ENERGIZE; mana leech
//   (64) power type, amount, f32.
// - SMSG_SPELLENERGIZELOG: packed target, packed caster, spell, power type, amount → SPELL_ENERGIZE.
// - SMSG_SPELLLOGMISS: spell, caster u64, u8, count u32, per target u64 and miss u8 (1 miss, 2 resist,
//   3 dodge, 4 parry, 5 block, 6 evade, 7/8 immune, 9 deflect, 10 absorb, 11 reflect) → SPELL_MISSED.
// - SMSG_SPELLLOGEXECUTE (Wow.exe 0x6d3730 -> 0x6d3220): packed caster, spell, effect count, per
//   effect its number and target count, per target as the effect (the jump table at 0x6d3660, index
//   0x6d368c, effect - 8): power drain and burn (8, 62) packed target, amount, power type, f32
//   multiplier -> SPELL_LEECH when amount x multiplier is above 0, else SPELL_DRAIN (amount, power
//   type, extra amount; 0x752100); extra attacks (19) packed target, count -> SPELL_EXTRA_ATTACKS
//   (0x752520); interrupt (68) packed target, spell -> SPELL_INTERRUPT (0x7523d0); durability damage
//   (111) packed target, item, slot -> SPELL_DURABILITY_DAMAGE (0x752680); the summons (28, 50, 56,
//   76, 81, 83, 104-107) packed GUID -> SPELL_SUMMON (0x7522a0); resurrect (18, 113) packed target ->
//   SPELL_RESURRECT (0x752340). Open lock (33), the created item (24, 59, 157), feeding (101) and
//   dismissing a pet (102) are read and make no entry here (the client's messages for them are not
//   built); any other effect ends the packet, as in the client.
// An entry whose spell record is not loaded yet waits for it (keeping its time), so it has its name.

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import type { CombatParticipant } from "./Melee.ts";

const MISS = ["", "MISS", "RESIST", "DODGE", "PARRY", "BLOCK", "EVADE", "IMMUNE", "IMMUNE", "DEFLECT", "ABSORB", "REFLECT"];
const AURA = { periodicDamage: 3, periodicHeal: 8, obsModHealth: 20, obsModPower: 21, periodicEnergize: 24, manaLeech: 64, periodicDamagePercent: 89 } as const;

type Value = string | number | boolean | undefined;

export interface SpellLogHost {
  readonly session: SessionPort;
  participant(guid: bigint): CombatParticipant;
  /** A spell's name and school, once its record is loaded (undefined before). */
  spell(id: number): { name: string; school: number } | undefined;
  /** Loads spell records. */
  want(ids: number[]): Promise<void>;
  log(timestamp: number, event: string, source: CombatParticipant, dest: CombatParticipant, params: Value[]): void;
}

export class SpellLog {
  readonly #host: SpellLogHost;

  constructor(host: SpellLogHost) {
    this.#host = host;
    const on = (opcode: number, read: (reader: PacketReader) => void) => host.session.on(opcode, (packet) => read(new PacketReader(packet.payload)));
    on(OPCODES.SMSG_SPELLLOGEXECUTE, (r) => this.#execute(r));
    on(OPCODES.SMSG_SPELLNONMELEEDAMAGELOG, (r) => {
      const target = readPackedGuid(r), caster = readPackedGuid(r);
      const spell = r.u32(), damage = r.u32(), overkill = r.u32(), school = r.u8(), absorbed = r.u32(), resisted = r.u32();
      r.u8(); r.u8();
      const blocked = r.u32(), hit = r.u32();
      this.entry("SPELL_DAMAGE", caster, target, spell, (base) => [...base, damage, overkill > 0 ? overkill : -1, school, resisted || undefined,
        blocked || undefined, absorbed || undefined, (hit & 0x2) !== 0 || undefined, undefined, undefined]);
    });
    on(OPCODES.SMSG_SPELLHEALLOG, (r) => {
      const target = readPackedGuid(r), caster = readPackedGuid(r);
      const spell = r.u32(), heal = r.u32(), overheal = r.u32(), absorbed = r.u32(), critical = r.u8() !== 0;
      this.entry("SPELL_HEAL", caster, target, spell, (base) => [...base, heal, overheal, absorbed, critical || undefined]);
    });
    on(OPCODES.SMSG_SPELLENERGIZELOG, (r) => {
      const target = readPackedGuid(r), caster = readPackedGuid(r);
      const spell = r.u32(), power = r.u32(), amount = r.u32();
      this.entry("SPELL_ENERGIZE", caster, target, spell, (base) => [...base, amount, power]);
    });
    on(OPCODES.SMSG_PERIODICAURALOG, (r) => {
      const target = readPackedGuid(r), caster = readPackedGuid(r);
      const spell = r.u32(), count = r.u32();
      for (let i = 0; i < count && r.remaining >= 4; i++) {
        const type = r.u32();
        if (type === AURA.periodicDamage || type === AURA.periodicDamagePercent) {
          const damage = r.u32(), overkill = r.u32(), school = r.u32(), absorbed = r.u32(), resisted = r.u32(), critical = r.u8() !== 0;
          this.entry("SPELL_PERIODIC_DAMAGE", caster, target, spell, (base) => [...base, damage, overkill > 0 ? overkill : -1, school, resisted || undefined,
            undefined, absorbed || undefined, critical || undefined, undefined, undefined]);
        } else if (type === AURA.periodicHeal || type === AURA.obsModHealth) {
          const heal = r.u32(), overheal = r.u32(), absorbed = r.u32(), critical = r.u8() !== 0;
          this.entry("SPELL_PERIODIC_HEAL", caster, target, spell, (base) => [...base, heal, overheal, absorbed, critical || undefined]);
        } else if (type === AURA.obsModPower || type === AURA.periodicEnergize) {
          const power = r.u32(), amount = r.u32();
          this.entry("SPELL_PERIODIC_ENERGIZE", caster, target, spell, (base) => [...base, amount, power]);
        } else if (type === AURA.manaLeech) {
          r.u32(); r.u32(); r.f32();
        } else break; // a type whose values are not known: the rest cannot be read
      }
    });
    on(OPCODES.SMSG_SPELLLOGMISS, (r) => {
      const spell = r.u32(), caster = r.u64();
      r.u8();
      const count = r.u32();
      for (let i = 0; i < count && r.remaining >= 9; i++) {
        const target = r.u64(), miss = r.u8();
        this.entry("SPELL_MISSED", caster, target, spell, (base) => [...base, MISS[miss] ?? "MISS", undefined]);
      }
    });
  }

  /** SMSG_SPELLLOGEXECUTE (see the top of the file). */
  #execute(r: PacketReader): void {
    const caster = readPackedGuid(r);
    const spell = r.u32();
    const effects = r.u32();
    const SUMMONS = new Set([28, 50, 56, 76, 81, 83, 104, 105, 106, 107]);
    for (let e = 0; e < effects; e++) {
      const effect = r.u32();
      const targets = r.u32();
      for (let t = 0; t < targets; t++) {
        if (effect === 8 || effect === 62) {
          const target = readPackedGuid(r);
          const amount = r.u32(), power = r.u32(), multiplier = r.f32();
          if (amount === 0 || power === 4) continue;
          const extra = Math.trunc(amount * multiplier);
          this.entry(extra > 0 ? "SPELL_LEECH" : "SPELL_DRAIN", caster, target, spell, (base) => [...base, amount, power, extra]);
        } else if (effect === 19) {
          const target = readPackedGuid(r);
          const count = r.u32();
          this.entry("SPELL_EXTRA_ATTACKS", caster, target, spell, (base) => [...base, count]);
        } else if (effect === 68) {
          const target = readPackedGuid(r);
          const interrupted = r.u32();
          void this.#host.want([interrupted]).catch(() => undefined);
          this.entry("SPELL_INTERRUPT", caster, target, spell, (base) => {
            const other = this.#host.spell(interrupted);
            return [...base, interrupted, other?.name, other?.school ?? 1];
          });
        } else if (effect === 111) {
          const target = readPackedGuid(r);
          const item = r.u32();
          r.u32(); // the slot
          this.entry("SPELL_DURABILITY_DAMAGE", caster, target, spell, (base) => [...base, item, undefined]);
        } else if (SUMMONS.has(effect)) {
          const summoned = readPackedGuid(r);
          this.entry("SPELL_SUMMON", caster, summoned, spell, (base) => base);
        } else if (effect === 18 || effect === 113) {
          const target = readPackedGuid(r);
          this.entry("SPELL_RESURRECT", caster, target, spell, (base) => base);
        } else if (effect === 33 || effect === 102) readPackedGuid(r);
        else if (effect === 24 || effect === 59 || effect === 157 || effect === 101) r.u32();
        else return;
      }
    }
  }

  /** One spell entry: now if the spell's record is there, else once it has loaded. */
  entry(event: string, caster: bigint, target: bigint, spellId: number, params: (base: Value[]) => Value[]): void {
    const host = this.#host;
    const timestamp = Date.now() / 1000;
    const source = host.participant(caster), dest = host.participant(target);
    const write = () => {
      const spell = host.spell(spellId);
      host.log(timestamp, event, source, dest, params([spellId, spell?.name, spell?.school ?? 1]));
    };
    if (host.spell(spellId)) write();
    else void host.want([spellId]).then(write, write);
  }
}
