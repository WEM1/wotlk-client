// Melee: the player's auto attack and every swing the server reports, for the interface's frames
// and combat log.
//
// - AttackTarget / StartAttack send CMSG_ATTACKSWING (target GUID u64), StopAttack CMSG_ATTACKSTOP.
// - SMSG_ATTACKSTART (attacker u64, victim u64): the player's own attack began, PLAYER_ENTER_COMBAT;
//   SMSG_ATTACKSTOP (packed attacker, packed victim, u32 now dead): it ended, PLAYER_LEAVE_COMBAT.
// - SMSG_ATTACKERSTATEUPDATE (AzerothCore Unit::SendAttackStateUpdate): hit info u32, packed
//   attacker, packed victim, damage u32, overkill u32, a count of parts (school mask u32, f32, u32
//   damage each), absorbs per part under 0x20/0x40, resists under 0x80/0x100, victim state u8, two
//   u32, the blocked amount under 0x2000. Hit info (Unit.h): 0x4 off hand, 0x10 miss, 0x20/0x40
//   absorb, 0x80/0x100 resist, 0x200 critical, 0x2000 block, 0x10000 glancing, 0x20000 crushing.
//   Victim state: 0 intact, 1 hit, 2 dodge, 3 parry, 6 evade, 7 immune, 8 deflect.
// - Each swing becomes a combat log entry, SWING_DAMAGE (amount, overkill, school, resisted, blocked,
//   absorbed, critical, glancing, crushing) or SWING_MISSED (miss type, amount missed), the argument
//   order Blizzard_CombatLog's CombatLog_OnEvent reads; and UNIT_COMBAT (unit, action, descriptor,
//   amount, school) for the player and the target, which their frames' combat feedback shows.
// - The server's refusals of the player's swing, as the client handles them (benilla-wotlk
//   swing_refusal.rs, traced from the 3.3.5a client): SMSG_ATTACKSWING_NOTINRANGE and _BADFACING
//   latch a message, ERR_BADATTACKPOS ("too far away") and ERR_BADATTACKFACING ("facing the wrong
//   way"), shown on the next frame and again every 4 s while the attack runs, until one of the
//   player's swings lands. The server sends a refusal only when the state changes, so the repeat is
//   the client's. _DEADTARGET, _CANT_ATTACK and SMSG_CANCEL_COMBAT end the attack without a word.
// - Every unit's auto attack, SMSG_ATTACKSTART to SMSG_ATTACKSTOP, the client's "engaged" state: an
//   engaged unit holds its weapons drawn (Wow.exe 0x738180, the animation's sheath reconcile: an
//   attack target forces state 1; benilla-wotlk reconcile_sheath). The player's own attack draws at
//   once: 0x6e2610 sends CMSG_ATTACKSWING and then sets the sheath to 1 (0x736d30), which for the
//   active player sends CMSG_SET_SHEATHED 1 when the state was another.

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { SessionPort } from "../net/WorldSession.ts";

const HIT = {
  offHand: 0x4, miss: 0x10, fullAbsorb: 0x20, partialAbsorb: 0x40, fullResist: 0x80, partialResist: 0x100,
  critical: 0x200, block: 0x2000, glancing: 0x10000, crushing: 0x20000,
} as const;
const VICTIM = { intact: 0, hit: 1, dodge: 2, parry: 3, interrupt: 4, block: 5, evade: 6, immune: 7, deflect: 8 } as const;

export interface CombatParticipant { guid: bigint; name: string | undefined; flags: number }

export interface MeleeHost {
  readonly session: SessionPort;
  readonly player: bigint;
  target(): bigint | undefined;
  /** A unit's name and combat log flags (affiliation, reaction, control, type, target). */
  participant(guid: bigint): CombatParticipant;
  /** The interface token of a unit ("player", "target"), if it has one. */
  token(guid: bigint): string | undefined;
  emit(event: string, ...args: (string | number | boolean | undefined)[]): void;
  /** A GlobalStrings text in the interface's locale. */
  text(name: string): string | undefined;
  /** The player's sheath state (UNIT_FIELD_BYTES_2's first byte): 0 stowed, 1 melee, 2 ranged. */
  sheath(): number;
  log(event: string, source: CombatParticipant, dest: CombatParticipant, params: (string | number | boolean | undefined)[]): void;
}

export class Melee {
  readonly #host: MeleeHost;
  /** The unit the player's auto attack is on, if it runs. */
  attacking: bigint | undefined;
  /** Every unit auto attacking, by attacker: its victim. */
  readonly #engaged = new Map<bigint, bigint>();
  /** A latched swing refusal: its GlobalStrings key, and when it shows next (performance.now() ms). */
  #refusal: { key: string; due: number } | undefined;

  constructor(host: MeleeHost) {
    this.#host = host;
    const { session } = host;
    session.on(OPCODES.SMSG_ATTACKSTART, (packet) => {
      const reader = new PacketReader(packet.payload);
      const attacker = reader.u64();
      const victim = reader.u64();
      this.#engaged.set(attacker, victim);
      if (attacker !== host.player) return;
      const started = this.attacking === undefined;
      this.attacking = victim;
      if (started) host.emit("PLAYER_ENTER_COMBAT");
    });
    session.on(OPCODES.SMSG_ATTACKSTOP, (packet) => {
      const reader = new PacketReader(packet.payload);
      const attacker = readPackedGuid(reader);
      this.#engaged.delete(attacker);
      if (attacker !== host.player || this.attacking === undefined) return;
      this.attacking = undefined;
      host.emit("PLAYER_LEAVE_COMBAT");
    });
    session.on(OPCODES.SMSG_ATTACKERSTATEUPDATE, (packet) => this.#swing(new PacketReader(packet.payload)));
    // A second refusal shows at once again (it moves the deadline to now).
    const latch = (key: string) => { this.#refusal = { key, due: -Infinity }; };
    session.on(OPCODES.SMSG_ATTACKSWING_NOTINRANGE, () => latch("ERR_BADATTACKPOS"));
    session.on(OPCODES.SMSG_ATTACKSWING_BADFACING, () => latch("ERR_BADATTACKFACING"));
    for (const opcode of [OPCODES.SMSG_ATTACKSWING_DEADTARGET, OPCODES.SMSG_ATTACKSWING_CANT_ATTACK, OPCODES.SMSG_CANCEL_COMBAT]) {
      session.on(opcode, () => {
        if (this.attacking === undefined) return;
        this.stop();
        this.attacking = undefined;
        this.#engaged.delete(host.player);
        host.emit("PLAYER_LEAVE_COMBAT");
      });
    }
  }

  /** Whether a unit is auto attacking (it holds its weapons drawn). */
  engaged(guid: bigint): boolean {
    return this.#engaged.has(guid);
  }

  /** A unit gone from view. */
  forget(guid: bigint): void {
    this.#engaged.delete(guid);
  }

  /** Once a frame: a latched refusal's message, while the attack runs, every 4 s. */
  frame(now: number): void {
    const refusal = this.#refusal;
    if (!refusal || this.attacking === undefined || now < refusal.due) return;
    refusal.due = now + 4000;
    const message = this.#host.text(refusal.key);
    if (message) this.#host.emit("UI_ERROR_MESSAGE", message);
  }

  /** AttackTarget(): the auto attack on the current target. */
  attack(guid = this.#host.target()): void {
    if (guid === undefined || guid === this.#host.player) return;
    this.#host.session.send(OPCODES.CMSG_ATTACKSWING, new PacketWriter().u64(guid).toUint8Array());
    if (this.#host.sheath() !== 1) this.#host.session.send(OPCODES.CMSG_SET_SHEATHED, new PacketWriter().u32(1).toUint8Array());
  }

  stop(): void {
    this.#host.session.send(OPCODES.CMSG_ATTACKSTOP, new Uint8Array());
  }

  /** AttackTarget() and the Attack action: off while it runs at the target, else on at the target. */
  toggle(): void {
    if (this.attacking !== undefined && this.attacking === this.#host.target()) this.stop();
    else this.attack();
  }

  #swing(reader: PacketReader): void {
    const host = this.#host;
    const hit = reader.u32();
    const attacker = readPackedGuid(reader);
    const victim = readPackedGuid(reader);
    const damage = reader.u32();
    const overkill = reader.u32();
    const count = reader.u8();
    let school = 1;
    for (let i = 0; i < count; i++) {
      const mask = reader.u32();
      if (i === 0) school = mask;
      reader.f32(); reader.u32();
    }
    let absorbed = 0, resisted = 0;
    if (hit & (HIT.fullAbsorb | HIT.partialAbsorb)) for (let i = 0; i < count; i++) absorbed += reader.u32();
    if (hit & (HIT.fullResist | HIT.partialResist)) for (let i = 0; i < count; i++) resisted += reader.u32();
    const state = reader.u8();
    reader.u32(); reader.u32();
    const blocked = hit & HIT.block ? reader.u32() : 0;
    // One of the player's swings reached its victim: the refusal is over.
    if (attacker === host.player) this.#refusal = undefined;

    const source = host.participant(attacker);
    const dest = host.participant(victim);
    let missType: string | undefined;
    if (hit & HIT.miss) missType = "MISS";
    else if (state === VICTIM.dodge) missType = "DODGE";
    else if (state === VICTIM.parry) missType = "PARRY";
    else if (state === VICTIM.evade) missType = "EVADE";
    else if (state === VICTIM.immune) missType = "IMMUNE";
    else if (state === VICTIM.deflect) missType = "DEFLECT";
    else if (damage === 0 && hit & HIT.fullAbsorb) missType = "ABSORB";
    else if (damage === 0 && hit & HIT.fullResist) missType = "RESIST";
    else if (damage === 0 && hit & HIT.block) missType = "BLOCK";
    const critical = (hit & HIT.critical) !== 0, glancing = (hit & HIT.glancing) !== 0, crushing = (hit & HIT.crushing) !== 0;
    if (missType) host.log("SWING_MISSED", source, dest, [missType, missType === "ABSORB" ? absorbed : missType === "RESIST" ? resisted : missType === "BLOCK" ? blocked : undefined]);
    else {
      host.log("SWING_DAMAGE", source, dest, [damage, overkill > 0 ? overkill : -1, school, resisted || undefined, blocked || undefined, absorbed || undefined,
        critical || undefined, glancing || undefined, crushing || undefined]);
    }
    // UNIT_COMBAT(unit, action, descriptor, amount, school) for the units the interface names.
    const token = host.token(victim);
    if (token) {
      const action = missType ? (missType === "MISS" ? "MISS" : missType) : "WOUND";
      const descriptor = critical ? "CRITICAL" : crushing ? "CRUSHING" : glancing ? "GLANCING" : "";
      host.emit("UNIT_COMBAT", token, action, descriptor, missType ? 0 : damage, school);
    }
  }
}

/** What AttackTarget and StartAttack use of the auto attack. */
export interface AutoAttack { attacking: bigint | undefined; attack(guid?: bigint): void; toggle(): void }

/**
 * AttackTarget() (Wow.exe OnAttackIconPressed 0x72C2B0): toggles the auto attack on the target. Starting
 * one is a protected action (CombatModeEnter, CanPerformAction 1): `mayStart` asks, and only when an
 * attack would start on a unit other than the player; stopping one is never asked about. Wow.exe's
 * other target checks (VerifyAttackIconPressed) are not mirrored here.
 */
export function attackTarget(melee: AutoAttack, target: bigint | undefined, player: bigint, mayStart: () => boolean): void {
  const stopping = melee.attacking !== undefined && melee.attacking === target;
  if (!stopping && target !== undefined && target !== player && !mayStart()) return;
  melee.toggle();
}

/** StartAttack([unit]): nothing while an attack runs (IsInMelee), else as AttackTarget starts one. */
export function startAttack(melee: AutoAttack, guid: bigint | undefined, player: bigint, mayStart: () => boolean): void {
  if (melee.attacking !== undefined) return;
  if (guid !== undefined && guid !== player && !mayStart()) return;
  melee.attack(guid);
}
