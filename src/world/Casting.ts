// The player's casts and cooldowns.
//
// Casts, from the server's answers (AzerothCore Spell::SendSpellStart / SendSpellGo / SendInterrupted;
// Spell::SendCastResult for SMSG_CAST_FAILED, handled in Spells.ts): SMSG_SPELL_START of a spell with a
// cast time starts the cast bar (UNIT_SPELLCAST_START), SMSG_SPELL_GO ends it (UNIT_SPELLCAST_SUCCEEDED,
// then UNIT_SPELLCAST_STOP), SMSG_SPELL_FAILURE interrupts it (UNIT_SPELLCAST_INTERRUPTED, then STOP).
// The events carry the unit, the spell's name and rank and the cast's id, as CastingBarFrame.lua reads them.
//
// Cooldowns, as the client keeps them (Onixaz/benilla-wotlk `benilla-app/src/spell/cooldowns.rs`,
// handlers 0x806dd0): the global cooldown (the spell's StartRecoveryCategory and StartRecoveryTime)
// starts when the cast is sent; the spell's own recovery and its category's start when our own
// SMSG_SPELL_GO arrives, from Spell.dbc, or from the item's template for an item's spell where it sets
// one (AzerothCore Player::AddSpellAndCategoryCooldowns: cooldown or category cooldown >= 0). The server
// sends SMSG_SPELL_COOLDOWN only to override; it replaces the spell's recovery. Each change fires
// SPELL_UPDATE_COOLDOWN, ACTIONBAR_UPDATE_COOLDOWN and BAG_UPDATE_COOLDOWN.
//
// At world entry SMSG_INITIAL_SPELLS re-sends every running cooldown after the spell list: spell u32,
// item u16, category u16, spell ms left u32, category ms left u32 (bit 31: on hold). The client keeps
// the full recovery started that long ago: the item's cooldown for its use spell where it sets one,
// else the spell's, at least what is left (benilla-wotlk `spell/cooldowns.rs` seed_initial, 0x805b10).
// A cooldown on hold (it starts when combat ends) is not kept yet.
//
// Times are milliseconds on GetTime's clock (performance.now()).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { WorldSession } from "../net/WorldSession.ts";
import type { SpellRecord } from "../gateway/SpellRecords.ts";
import type { ItemSpell } from "./ItemCache.ts";

export interface Cast { castId: number; spellId: number; start: number; end: number }
export interface Cooldown { start: number; duration: number }
interface InitialCooldown { spellId: number; itemId: number; category: number; spellLeft: number; categoryLeft: number }

export interface CastingHost {
  readonly session: Pick<WorldSession, "on">;
  readonly player: { guid: bigint };
  spell(id: number): SpellRecord | undefined;
  /** The item's spell entry for this spell, from its template. */
  itemSpell?(itemId: number, spellId: number): ItemSpell | undefined;
  /** Loads the spell records and item templates the initial cooldowns need. */
  load?(spellIds: number[], itemIds: number[]): Promise<void>;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  now(): number;
  /** The selected unit: its casts reach the interface as "target" (its cast bar). */
  target?(): bigint | undefined;
  /** The player's pet (SMSG_PET_SPELLS' GUID): its cooldowns are kept apart (GetPetActionCooldown). */
  pet?(): bigint | undefined;
  /** Asks for spell records (another unit's channel names its spell). */
  want?(spellIds: number[]): Promise<void>;
  /** A cast for the combat log: SPELL_CAST_START or SPELL_CAST_SUCCESS by any caster, at its first target. */
  logCast?(event: "SPELL_CAST_START" | "SPELL_CAST_SUCCESS", caster: bigint, target: bigint | undefined, spellId: number): void;
}

export class Casting {
  readonly #host: CastingHost;
  cast: Cast | undefined;
  /**
   * Spells the player asked to cast whose cast has not gone off or failed yet: the client keeps a
   * cast object for each (the list at Wow.exe 0xaf5254 that IsCurrentAction reads, 0x805f30), which
   * holds a next-swing spell (Heroic Strike) until its swing (SMSG_SPELL_GO).
   */
  readonly pending = new Set<number>();
  #settle(spellId: number): void {
    if (this.pending.delete(spellId)) this.#host.emit("ACTIONBAR_UPDATE_STATE");
  }
  #castIds = 0;
  /** Each unit's channel in progress (the player's too). */
  readonly #channels = new Map<bigint, Cast>();

  /** The player's channel in progress. */
  get channel(): Cast | undefined {
    return this.#channels.get(this.#host.player.guid);
  }

  /** A unit's channel in progress. */
  channelOf(guid: bigint): Cast | undefined {
    return this.#channels.get(guid);
  }
  readonly #spellCooldowns = new Map<number, Cooldown>();
  /** The pet's spell cooldowns (0x809000 / 0x805230 with the pet flag). */
  readonly #petCooldowns = new Map<number, Cooldown>();
  readonly #categoryCooldowns = new Map<number, Cooldown>();
  #global: (Cooldown & { category: number }) | undefined;
  /** The item spell a cast was sent for, whose template cooldowns apply when it goes off. */
  #pendingItemSpells = new Map<number, ItemSpell>();
  /** Other units' casts with a cast time, by caster: the target's cast bar reads them. */
  readonly #others = new Map<bigint, Cast>();

  /** A unit's cast in progress (the player's own, or another unit's). */
  castOf(guid: bigint): Cast | undefined {
    return guid === this.#host.player.guid ? this.cast : this.#others.get(guid);
  }

  constructor(host: CastingHost) {
    this.#host = host;
    const { session } = host;
    const mine = (reader: PacketReader) => readPackedGuid(reader) === host.player.guid;
    // SMSG_SPELL_START and SMSG_SPELL_GO: the item or caster, the caster, cast count, spell, flags,
    // then the cast time (start) or a time and the hit and miss lists (go; AzerothCore SendSpellGo).
    session.on(OPCODES.SMSG_SPELL_START, (packet) => {
      const reader = new PacketReader(packet.payload);
      readPackedGuid(reader); // the item, or the caster
      const caster = readPackedGuid(reader);
      reader.u8(); // cast count
      const spellId = reader.u32();
      reader.u32(); // cast flags
      const castTime = reader.i32();
      host.logCast?.("SPELL_CAST_START", caster, castTarget(reader), spellId);
      if (castTime <= 0) return;
      const now = host.now();
      if (caster !== host.player.guid) {
        const cast = { castId: ++this.#castIds, spellId, start: now, end: now + castTime };
        this.#others.set(caster, cast);
        if (caster === host.target?.()) this.#event("UNIT_SPELLCAST_START", spellId, cast.castId, "target");
        return;
      }
      this.cast = { castId: ++this.#castIds, spellId, start: now, end: now + castTime };
      this.#event("UNIT_SPELLCAST_START", spellId, this.cast.castId);
    });
    session.on(OPCODES.SMSG_SPELL_GO, (packet) => {
      const reader = new PacketReader(packet.payload);
      readPackedGuid(reader);
      const caster = readPackedGuid(reader);
      reader.u8();
      const spellId = reader.u32();
      reader.u32(); reader.u32(); // flags, time
      const hits = reader.remaining >= 1 ? reader.u8() : 0;
      const first = hits > 0 && reader.remaining >= 8 ? reader.u64() : undefined;
      host.logCast?.("SPELL_CAST_SUCCESS", caster, first, spellId);
      if (caster !== host.player.guid) {
        const cast = this.#others.get(caster);
        if (cast?.spellId === spellId) {
          this.#others.delete(caster);
          if (caster === host.target?.()) {
            this.#event("UNIT_SPELLCAST_SUCCEEDED", spellId, cast.castId, "target");
            this.#event("UNIT_SPELLCAST_STOP", spellId, cast.castId, "target");
          }
        }
        return;
      }
      this.#settle(spellId);
      const cast = this.cast?.spellId === spellId ? this.cast : undefined;
      const castId = cast?.castId ?? ++this.#castIds;
      if (cast) this.cast = undefined;
      this.#event("UNIT_SPELLCAST_SUCCEEDED", spellId, castId);
      if (cast) this.#event("UNIT_SPELLCAST_STOP", spellId, castId);
      this.#startCooldowns(spellId);
    });
    // Channels (AzerothCore Spell::SendChannelStart / SendChannelUpdate): MSG_CHANNEL_START the
    // caster (packed GUID), the spell u32 and the duration i32 (ms); MSG_CHANNEL_UPDATE the caster
    // and the time left u32, 0 when it ends (done, broken or cancelled). The channel bars read them
    // through UnitChannelInfo and the UNIT_SPELLCAST_CHANNEL_* events, for the player and the target.
    const channelUnit = (caster: bigint) => (caster === host.player.guid ? "player" : caster === host.target?.() ? "target" : undefined);
    session.on(OPCODES.MSG_CHANNEL_START, (packet) => {
      const reader = new PacketReader(packet.payload);
      const caster = readPackedGuid(reader);
      const spellId = reader.u32();
      const duration = reader.i32();
      const now = host.now();
      const channel = { castId: ++this.#castIds, spellId, start: now, end: now + Math.max(0, duration) };
      this.#channels.set(caster, channel);
      const fire = () => {
        const unit = channelUnit(caster);
        if (unit && this.#channels.get(caster) === channel) this.#event("UNIT_SPELLCAST_CHANNEL_START", spellId, channel.castId, unit);
      };
      if (host.spell(spellId) || !host.want) fire();
      else void host.want([spellId]).then(fire, () => undefined);
    });
    session.on(OPCODES.MSG_CHANNEL_UPDATE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const caster = readPackedGuid(reader);
      const left = reader.u32();
      const channel = this.#channels.get(caster);
      if (!channel) return;
      const unit = channelUnit(caster);
      if (left === 0) {
        this.#channels.delete(caster);
        if (unit) this.#event("UNIT_SPELLCAST_CHANNEL_STOP", channel.spellId, channel.castId, unit);
        return;
      }
      channel.end = host.now() + left;
      if (unit) this.#event("UNIT_SPELLCAST_CHANNEL_UPDATE", channel.spellId, channel.castId, unit);
    });
    // Another unit's cast broken off (SMSG_SPELL_FAILED_OTHER: packed caster, count, spell, reason).
    session.on(OPCODES.SMSG_SPELL_FAILED_OTHER, (packet) => {
      const reader = new PacketReader(packet.payload);
      const caster = readPackedGuid(reader);
      reader.u8();
      const spellId = reader.u32();
      const cast = this.#others.get(caster);
      if (!cast || cast.spellId !== spellId) return;
      this.#others.delete(caster);
      if (caster === host.target?.()) {
        this.#event("UNIT_SPELLCAST_INTERRUPTED", spellId, cast.castId, "target");
        this.#event("UNIT_SPELLCAST_STOP", spellId, cast.castId, "target");
      }
    });
    // SMSG_CAST_FAILED (cast count, spell, result): the asked-for cast is over.
    session.on(OPCODES.SMSG_CAST_FAILED, (packet) => {
      const reader = new PacketReader(packet.payload);
      reader.u8();
      this.#settle(reader.u32());
    });
    session.on(OPCODES.SMSG_SPELL_FAILURE, (packet) => {
      const reader = new PacketReader(packet.payload);
      if (!mine(reader)) return;
      reader.u8();
      const spellId = reader.u32();
      this.#settle(spellId);
      const cast = this.cast?.spellId === spellId ? this.cast : undefined;
      if (!cast) return;
      this.cast = undefined;
      this.#pendingItemSpells.delete(spellId);
      this.#event("UNIT_SPELLCAST_INTERRUPTED", spellId, cast.castId);
      this.#event("UNIT_SPELLCAST_STOP", spellId, cast.castId);
    });
    session.on(OPCODES.SMSG_INITIAL_SPELLS, (packet) => {
      const reader = new PacketReader(packet.payload);
      reader.u8();
      const spells = reader.u16();
      reader.bytes(spells * 6); // spell u32, u16 each
      const count = reader.u16();
      const cooldowns: InitialCooldown[] = [];
      // AzerothCore writes the count before it leaves out cooldowns it does not send
      // (Player::SendInitialSpells, needSendToClient): read only what the packet holds.
      for (let index = 0; index < count && reader.remaining >= 16; index++) {
        cooldowns.push({ spellId: reader.u32(), itemId: reader.u16(), category: reader.u16(), spellLeft: reader.u32(), categoryLeft: reader.u32() });
      }
      if (cooldowns.length > 0) void this.#seed(cooldowns, host.now());
    });
    // SMSG_SPELL_COOLDOWN (0x806dd0): the player's or the pet's (u64 GUID, u8 flags, then spell u32 and
    // ms u32 pairs; 0 ms: the spell's own recovery). Not built: the recovery's spell modifiers (0x7fd970)
    // and the flags (1: the category's, 2: ...).
    session.on(OPCODES.SMSG_SPELL_COOLDOWN, (packet) => {
      const reader = new PacketReader(packet.payload);
      const guid = reader.u64();
      const pet = guid !== host.player.guid;
      if (pet && (guid === 0n || guid !== host.pet?.())) return;
      reader.u8(); // flags
      const now = host.now();
      const store = pet ? this.#petCooldowns : this.#spellCooldowns;
      while (reader.remaining >= 8) {
        const spellId = reader.u32();
        const duration = reader.u32() || (host.spell(spellId)?.text.recoveryTime ?? 0);
        if (duration > 0) store.set(spellId, { start: now, duration });
      }
      if (pet) host.emit("PET_BAR_UPDATE_COOLDOWN");
      else this.#changed();
    });
    // SMSG_PET_SPELLS (0x5d6b90): after the pet's bar and spells, u8 count and per running cooldown
    // u32 spell, u16 category, u32 ms left, u32 the category's ms left (bit 31: held), seeded into the
    // pet's store (0x805b10 with the pet flag). A new pet (or none) starts the store over. Not built:
    // back-dating to the full recovery as the player's are, held ones.
    session.on(OPCODES.SMSG_PET_SPELLS, (packet) => {
      const reader = new PacketReader(packet.payload);
      const guid = reader.u64();
      this.#petCooldowns.clear();
      if (guid === 0n || reader.remaining < 2 + 4 + 4 + 40 + 1) return;
      reader.u16(); reader.u32(); reader.u32();
      for (let i = 0; i < 10; i++) reader.u32();
      const spells = reader.u8();
      for (let i = 0; i < spells && reader.remaining >= 4; i++) reader.u32();
      if (reader.remaining < 1) return;
      const count = reader.u8();
      const now = host.now();
      for (let i = 0; i < count && reader.remaining >= 14; i++) {
        const spellId = reader.u32();
        reader.u16();
        const left = reader.u32();
        const categoryLeft = reader.u32() & 0x7fffffff;
        const duration = Math.max(left, categoryLeft);
        if (duration > 0) this.#petCooldowns.set(spellId, { start: now, duration });
      }
      host.emit("PET_BAR_UPDATE_COOLDOWN");
    });
    // SMSG_CLEAR_COOLDOWN / SMSG_COOLDOWN_EVENT (0x804010 -> 0x802ba0 / 0x802970: u32 spell, u64 GUID, the
    // player's or the pet's): the spell's cooldown ends, or one held until now starts. Held cooldowns are
    // not kept (see above), so an event starts the spell's recovery now.
    for (const opcode of [OPCODES.SMSG_CLEAR_COOLDOWN, OPCODES.SMSG_COOLDOWN_EVENT]) {
      session.on(opcode, (packet) => {
        const reader = new PacketReader(packet.payload);
        const spellId = reader.u32();
        const guid = reader.u64();
        const pet = guid !== host.player.guid;
        if (pet && (guid === 0n || guid !== host.pet?.())) return;
        const store = pet ? this.#petCooldowns : this.#spellCooldowns;
        if (opcode === OPCODES.SMSG_CLEAR_COOLDOWN) store.delete(spellId);
        else {
          const recovery = host.spell(spellId)?.text.recoveryTime ?? 0;
          if (recovery > 0) store.set(spellId, { start: host.now(), duration: recovery });
        }
        if (pet) host.emit("PET_BAR_UPDATE_COOLDOWN");
        else this.#changed();
      });
    }
  }

  /** A cast is being sent: the global cooldown starts; an item's spell remembers its template cooldowns. */
  sent(spellId: number, itemSpell?: ItemSpell): void {
    const record = this.#host.spell(spellId);
    if (!this.pending.has(spellId)) { this.pending.add(spellId); this.#host.emit("ACTIONBAR_UPDATE_STATE"); }
    if (itemSpell) this.#pendingItemSpells.set(spellId, itemSpell);
    const length = record?.text.startRecoveryTime ?? 0;
    if (length > 0) {
      this.#global = { start: this.#host.now(), duration: length, category: record!.text.startRecoveryCategory };
      this.#changed();
    }
  }

  /** start, duration (ms) of a pet spell's cooldown, while it runs. */
  petCooldown(spellId: number): Cooldown | undefined {
    const cooldown = this.#petCooldowns.get(spellId);
    return cooldown && cooldown.start + cooldown.duration > this.#host.now() ? cooldown : undefined;
  }

  /** start, duration (ms) of a spell's cooldown: the longest of its own, its category's and the global one. */
  cooldown(spellId: number, itemSpell?: ItemSpell): Cooldown | undefined {
    const record = this.#host.spell(spellId);
    // An item's spell shares its template's category where the template sets one.
    const category = itemSpell && itemSpell.categoryCooldown >= 0 ? itemSpell.category : record?.text.category;
    const now = this.#host.now();
    const live = (cooldown: Cooldown | undefined) => (cooldown && cooldown.start + cooldown.duration > now ? cooldown : undefined);
    const candidates = [
      live(this.#spellCooldowns.get(spellId)),
      category ? live(this.#categoryCooldowns.get(category)) : undefined,
      record?.text.startRecoveryTime && this.#global?.category === record.text.startRecoveryCategory ? live(this.#global) : undefined,
    ].filter((each): each is Cooldown => each !== undefined);
    const longest = candidates.sort((a, b) => b.start + b.duration - (a.start + a.duration))[0];
    return longest && { start: longest.start, duration: longest.duration };
  }

  async #seed(cooldowns: InitialCooldown[], receivedAt: number): Promise<void> {
    const host = this.#host;
    await host.load?.(cooldowns.map((each) => each.spellId), cooldowns.map((each) => each.itemId).filter((id) => id > 0));
    // The full recovery, started (full − left) before the packet came.
    const backDated = (full: number, left: number): Cooldown => {
      const duration = Math.max(full, left);
      return { start: receivedAt - (duration - left), duration };
    };
    for (const each of cooldowns) {
      const record = host.spell(each.spellId);
      if (!record) continue;
      const item = each.itemId ? host.itemSpell?.(each.itemId, each.spellId) : undefined;
      if (each.spellLeft > 0) {
        const base = item && item.cooldown >= 0 ? item.cooldown : record.text.recoveryTime;
        this.#spellCooldowns.set(each.spellId, backDated(base, each.spellLeft));
      }
      const categoryLeft = each.categoryLeft & 0x7fffffff;
      if (categoryLeft > 0 && !(each.categoryLeft & 0x80000000) && each.category > 0) {
        const base = item && item.categoryCooldown >= 0 ? item.categoryCooldown : record.text.categoryRecoveryTime;
        this.#categoryCooldowns.set(each.category, backDated(base, categoryLeft));
      }
    }
    this.#changed();
  }

  #startCooldowns(spellId: number): void {
    const record = this.#host.spell(spellId);
    const item = this.#pendingItemSpells.get(spellId);
    this.#pendingItemSpells.delete(spellId);
    let recovery = record?.text.recoveryTime ?? 0;
    let categoryRecovery = record?.text.categoryRecoveryTime ?? 0;
    let category = record?.text.category ?? 0;
    if (item && (item.cooldown >= 0 || item.categoryCooldown >= 0)) {
      recovery = Math.max(0, item.cooldown);
      categoryRecovery = Math.max(0, item.categoryCooldown);
      category = item.category;
    }
    const now = this.#host.now();
    if (recovery > 0) this.#spellCooldowns.set(spellId, { start: now, duration: recovery });
    if (categoryRecovery > 0 && category > 0) this.#categoryCooldowns.set(category, { start: now, duration: categoryRecovery });
    if (recovery > 0 || categoryRecovery > 0) this.#changed();
  }

  #event(event: string, spellId: number, castId: number, unit = "player"): void {
    const record = this.#host.spell(spellId);
    this.#host.emit(event, unit, record?.name ?? "", record?.rank ?? "", castId);
  }

  #changed(): void {
    for (const event of ["SPELL_UPDATE_COOLDOWN", "ACTIONBAR_UPDATE_COOLDOWN", "BAG_UPDATE_COOLDOWN"]) this.#host.emit(event);
  }
}

/** SpellCastTargets' unit, if the cast names one (mask 0x2 unit, then its packed GUID). */
function castTarget(reader: PacketReader): bigint | undefined {
  if (reader.remaining < 4) return undefined;
  const mask = reader.u32();
  return mask & 0x2 && reader.remaining >= 1 ? readPackedGuid(reader) : undefined;
}
