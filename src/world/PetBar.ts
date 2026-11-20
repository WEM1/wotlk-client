// The controlled unit's action bar (Wow.exe 12340): SMSG_PET_SPELLS (0x5d6b90) for a pet, a possessed unit
// or a vehicle. Read here: u64 its GUID (0: none), u16 family, u32 duration, u8 react, u8 command, u16
// flags, then 10 bar entries (u32: the id in the low 24 bits, the kind in bits 24-29: 1 and 8-17 are spells,
// 0x5d4210), then the spell list and cooldowns (not read).
//
// The vehicle and possess bar (0x5d4ad0): active while the player controls that unit (UNIT_FIELD_CHARM is
// its GUID) and, on a vehicle, the seat's VehicleAbilityDisplay (VehicleSeat.dbc field 41, +0xa4) is 1.
// Then GetBonusBarOffset is 5 (0x5a83c0: page 11, action slots 121-132) and those slots name the bar's
// entries (0x10000000 | index, read through 0x5a80e0); UPDATE_BONUS_ACTIONBAR when it turns on or off,
// ACTIONBAR_PAGE_CHANGED as well when it turns off.
// The pet's own bar (PetApi.ts): the same packet's GUID heads the pet list (0x5d6900: UNIT_PET("player")
// when it changes, the attack state cleared); its u32 after the duration is the react and command state
// (0xc234c8: react in the low byte, the command in the next), which SMSG_PET_MODE (0x5d3630: u64 GUID,
// u32 state) replaces for that pet; each stored entry fires PET_BAR_UPDATE (0x5d5ad0, 0x5d5ce1).
// Not built: the spell list and cooldowns (read past), the other pets of the list (0xc23500 holds several).

/** A bar entry's kind (bits 24-29). */
export const PET_ACTION_KIND = { spell: 1, react: 6, command: 7 } as const;
/** The commands (0xa1a8c0) and react states (0xa1a860), as the global strings name them. */
export const PET_COMMANDS = ["WAIT", "FOLLOW", "ATTACK", "DISMISS"] as const;
export const PET_REACTS = ["PASSIVE", "DEFENSIVE", "AGGRESSIVE"] as const;

import { OPCODES } from "../generated/protocol.ts";
import type { PacketReader } from "../net/PacketReader.ts";

export interface PetBarHost {
  on(opcode: number, handler: (reader: PacketReader) => void): void;
  /** The unit the player controls (UNIT_FIELD_CHARM), 0n for none. */
  charm(): bigint;
  /** The player's vehicle seat's VehicleAbilityDisplay, undefined off a vehicle. */
  abilityDisplay(): number | undefined;
  emit(event: string, ...args: (string | number)[]): void;
  /** The client's clock in ms (0x86ae20). */
  now?(): number;
  /** Loads spell records (their names and icons); ACTIONBAR_SLOT_CHANGED(0) follows. */
  want(ids: number[]): Promise<void>;
}

export class PetBar {
  readonly #host: PetBarHost;
  /** The unit the bar belongs to, 0n for none. */
  guid = 0n;
  /** The 10 bar entries as sent. */
  entries: number[] = [];
  /** The react and command state (0xc234c8). */
  state = 0;
  /** When a temporary pet ends (0xc234cc: the packet's duration in ms after it came), 0 for none. */
  expires = 0;
  /** IsPetAttackActive (0xc234dc): set by an attack command, cleared by PetStopAttack and a new pet. */
  attacking = false;
  #active = false;

  constructor(host: PetBarHost) {
    this.#host = host;
    host.on(OPCODES.SMSG_PET_SPELLS, (r) => {
      const before = this.guid;
      this.guid = r.u64();
      this.entries = [];
      if (this.guid !== 0n) {
        r.u16();
        const duration = r.u32();
        this.expires = duration === 0 ? 0 : (host.now?.() ?? performance.now()) + duration;
        this.state = r.u32();
        for (let i = 0; i < 10; i++) this.entries.push(r.u32());
        const ids = this.entries.map((e) => e & 0xffffff).filter((id, i) => id !== 0 && this.#isSpell(this.entries[i]!));
        void host.want(ids).then(() => { host.emit("ACTIONBAR_SLOT_CHANGED", 0); host.emit("PET_BAR_UPDATE"); }, () => undefined);
      }
      if (this.guid !== before) {
        this.attacking = false;
        host.emit("UNIT_PET", "player");
      }
      host.emit("PET_BAR_UPDATE");
      this.refresh();
    });
    host.on(OPCODES.SMSG_PET_MODE, (r) => {
      const guid = r.u64();
      const state = r.u32();
      if (guid !== this.guid || guid === 0n) return;
      this.state = state;
      host.emit("PET_BAR_UPDATE");
    });
  }

  /** Whether slots 121-132 show this bar (0x5d4ad0). */
  get active(): boolean {
    return this.#active;
  }

  /** Recomputes the bar's state after the pet spells, the charm or the seat changed. */
  refresh(): void {
    const charm = this.#host.charm();
    const display = this.#host.abilityDisplay();
    const active = this.guid !== 0n && charm === this.guid && (display === undefined || display === 1);
    if (active === this.#active) return;
    this.#active = active;
    if (!active) this.#host.emit("ACTIONBAR_PAGE_CHANGED");
    this.#host.emit("UPDATE_BONUS_ACTIONBAR");
  }

  /** The spell an action slot 121-130 names while the bar is active (0x5a80e0: kinds 1 and 8-17). */
  spellAt(slot: number): number | undefined {
    if (!this.#active || slot < 121 || slot > 130) return undefined;
    const entry = this.entries[slot - 121] ?? 0;
    const id = entry & 0xffffff;
    return id !== 0 && this.#isSpell(entry) ? id : undefined;
  }

  /** The react state shown (0x5a7980: 0 while bit 0x8000000 is set). */
  get react(): number {
    return (this.state & 0x8000000) !== 0 ? 0 : this.state & 0xff;
  }

  /** The command state (0xc234c8 >> 8). */
  get command(): number {
    return this.state >>> 8;
  }

  /** A new react state (0x5d2ff0) or command (0x5d3020), as the client sets it before it asks the server. */
  setReact(react: number): void {
    this.state = (this.state & ~0xff) | react;
    this.#host.emit("PET_BAR_UPDATE");
  }

  setCommand(command: number): void {
    this.state = (this.state & 0x80000ff) | (command << 8);
    this.#host.emit("PET_BAR_UPDATE");
  }

  /** Kinds 1 and 8-17 are spells (0x5a80e0 / 0x5d4210). */
  isSpell(entry: number): boolean {
    return this.#isSpell(entry);
  }

  #isSpell(entry: number): boolean {
    const kind = (entry >>> 24) & 0x3f;
    return kind === 1 || (kind >= 8 && kind <= 17);
  }
}
