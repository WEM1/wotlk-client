// The pet's bar and commands, as Wow.exe 12340 builds them (PetInfo.cpp; addresses at each), over
// PetBar.ts (SMSG_PET_SPELLS). The bar's entries are u32: the id in the low 24 bits, the kind in bits
// 24-29 (1 and 8-17 spells, 6 a react state, 7 a command), bit 31 autocast allowed, bit 30 autocast on.
//
// Whether the pet takes orders (0x5d3e80): the player is not charmed (UNIT_FIELD_CHARMEDBY 0); the pet
// is known and the player owns it (its UNIT_FIELD_CHARMEDBY, else its UNIT_FIELD_SUMMONEDBY); for
// anything but a spell it is not stunned, fleeing or confused either (0x5d3310: UNIT_FIELD_FLAGS
// 0x40000 / 0x800000 / 0x400000).
// An order (0x5d4210): CMSG_PET_ACTION (u64 pet, u32 entry, u64 target), the target the one given or
// the player's own. A spell is refused while the pet is stunned, fleeing or confused unless its
// AttributesEx5 allows it (0x8 / 0x20000 / 0x40000); a react state and Wait / Follow are set in the
// client first (0x5d2ff0 / 0x5d3020), Attack only when the target can be attacked (0x72bdb0, here the
// player's own reaction test), which turns IsPetAttackActive on.
// Not built: a spell's aura cancelled by a second click (0x802cb0 / 0x802f80), a spell cast as the
// controlled unit (AttributesEx4 0x20 or the pet being the unit the player moves: 0x80cce0), the
// client's own cooldown start (0x805d70), the cost test of GetPetActionSlotUsable (0x80b5d0), dragging
// actions (PickupPetAction, the 0xbd07e4 paths of CastPetAction and TogglePetAutocast), the
// GAMEABILITYACTIVATE sound, PetDismiss on a vehicle and the creature flag that keeps a pet
// (0x71d1f0 +0x14 & 0x20), PetAbandon's new stable list at a stable master.

import { type Lua, LuaType } from "../lua/Lua.ts";
import { OBJECT_FIELDS as O, OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { PET_ACTION_KIND, PET_COMMANDS, PET_REACTS, type PetBar } from "./PetBar.ts";
import type { WorldState } from "./WorldState.ts";

export interface PetApiHost {
  readonly world: WorldState;
  readonly petBar: PetBar | undefined;
  spell(id: number): { name: string; rank: string; icon: string; attributesEx5?: number } | undefined;
  /** CreatureFamily.dbc's icon, PetPersonality.dbc's row, a creature's family. */
  familyIcon?(family: number): string | undefined;
  personality?(id: number): { thresholds: number[]; damage: number[] } | undefined;
  family?(guid: bigint): number | undefined;
  now?(): number;
  /** A pet spell's running cooldown, start and duration in ms of now(). */
  petCooldown?(spellId: number): { start: number; duration: number } | undefined;
  /** Whether the player may attack a unit (the attack command's test). */
  canAttack(guid: bigint): boolean;
  send(opcode: number, payload: Uint8Array): void;
  emit(event: string, ...args: (string | number)[]): void;
}

const UNIT_FLAG = { stunned: 0x40000, confused: 0x400000, fleeing: 0x800000 } as const;
const ATTR5 = { stunned: 0x8, fleeing: 0x20000, confused: 0x40000 } as const;
/** The pet flags (UNIT_FIELD_BYTES_2 byte 2): renamable 1, abandonable 2. */
const PET_FLAG = { rename: 0x1, abandon: 0x2 } as const;

export function installPetApi(runtime: UiRuntime, host: PetApiHost): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const flag = (vm: Lua, value: boolean) => { vm.push(value ? 1 : undefined); return 1; };
  const { world } = host;
  const word = (fields: ReadonlyMap<number, number>, field: number) =>
    (BigInt((fields.get(field + 1) ?? 0) >>> 0) << 32n) | BigInt((fields.get(field) ?? 0) >>> 0);
  const petGuid = () => host.petBar?.guid ?? 0n;
  const pet = () => (petGuid() === 0n ? undefined : world.objects.get(petGuid()));
  const slotEntry = (slot: number) => (petGuid() !== 0n && slot >= 0 && slot < 10 ? host.petBar?.entries[slot] ?? 0 : 0);
  const kindOf = (entry: number) => (entry >>> 24) & 0x3f;
  const isSpell = (entry: number) => host.petBar?.isSpell(entry) === true;

  /** 0x5d3310: not stunned, fleeing or confused. */
  const free = (flags: number) => (flags & (UNIT_FLAG.stunned | UNIT_FLAG.fleeing | UNIT_FLAG.confused)) === 0;

  /** 0x5d3e80: the pet takes orders (spells also while it is stunned, fleeing or confused). */
  const usable = (spell: boolean): boolean => {
    if (word(world.player.fields, F.UNIT_FIELD_CHARMEDBY) !== 0n) return false;
    const unit = pet();
    if (!unit) return false;
    const charmer = word(unit.fields, F.UNIT_FIELD_CHARMEDBY);
    const owner = charmer !== 0n ? charmer : word(unit.fields, F.UNIT_FIELD_SUMMONEDBY);
    return owner === world.player.guid && (spell || free(unit.fields.get(F.UNIT_FIELD_FLAGS) ?? 0));
  };

  /** 0x5d3fd0 / 0x5d4210: a spell refused by the pet's state (stunned, fleeing, confused) unless its AttributesEx5 allows it. */
  const spellBlocked = (attributesEx5: number): boolean => {
    const flags = pet()?.fields.get(F.UNIT_FIELD_FLAGS) ?? 0;
    if ((attributesEx5 & ATTR5.stunned) === 0 && (flags & UNIT_FLAG.stunned) !== 0) return true;
    if ((attributesEx5 & ATTR5.fleeing) === 0 && (flags & UNIT_FLAG.fleeing) !== 0) return true;
    return (attributesEx5 & ATTR5.confused) === 0 && (flags & UNIT_FLAG.confused) !== 0;
  };

  /** 0x71b630: a hunter's pet (a pet number, made by a hunter). */
  const hunterPet = (fields: ReadonlyMap<number, number>): boolean => {
    if ((fields.get(F.UNIT_FIELD_PETNUMBER) ?? 0) === 0) return false;
    const creator = word(fields, F.UNIT_FIELD_CREATEDBY);
    const owner = creator === world.player.guid ? world.player.fields : world.objects.get(creator)?.fields;
    if (!owner || ((owner.get(O.OBJECT_FIELD_TYPE) ?? 0) & 0x10) === 0) return false;
    return (((owner.get(F.UNIT_FIELD_BYTES_0) ?? 0) >>> 8) & 0xff) === 3;
  };

  /** 0x5d4210: an order to the pet. `explicit`: the target was named (else none means the player's target). */
  const order = (entry: number, target: bigint, explicit: boolean): void => {
    const bar = host.petBar;
    if (!bar || bar.guid === 0n) return;
    const aim = !explicit && target === 0n ? world.target ?? 0n : target;
    const kind = kindOf(entry);
    const id = entry & 0xffffff;
    if (isSpell(entry)) {
      if (!usable(true)) return;
      const record = host.spell(id);
      if (!record || spellBlocked(record.attributesEx5 ?? 0)) return;
    } else {
      if (!usable(false)) return;
      if (kind === PET_ACTION_KIND.react) bar.setReact(id);
      else if (kind === PET_ACTION_KIND.command && id < 2) bar.setCommand(id);
      else if (kind === PET_ACTION_KIND.command && id === 2) {
        if (aim !== 0n && host.canAttack(aim)) bar.attacking = true;
        if (!bar.attacking) return;
        host.emit("PET_BAR_UPDATE");
      }
    }
    host.send(OPCODES.CMSG_PET_ACTION, new PacketWriter().u64(bar.guid).u32(entry >>> 0).u64(aim).toUint8Array());
  };

  const index = (vm: Lua, usage: string): number | undefined => {
    if (vm.type(1) !== LuaType.Number && vm.toNumber(1) === undefined) { vm.raise(usage); return undefined; }
    return Math.round(vm.toNumber(1)!);
  };

  // HasPetUI (0x5d3960): hasUI, isHunterPet; the pet a creature (no player) with a pet number.
  fn("HasPetUI", (vm) => {
    const fields = pet()?.fields;
    if (!fields || ((fields.get(O.OBJECT_FIELD_TYPE) ?? 0) & 0x10) !== 0 || (fields.get(F.UNIT_FIELD_PETNUMBER) ?? 0) === 0) {
      vm.pushNil(); vm.pushNil(); return 2;
    }
    vm.pushNumber(1);
    vm.push(hunterPet(fields) ? 1 : undefined);
    return 2;
  });
  // PetHasActionBar (0x5d3720 -> 0x5d35b0): a pet, the possess or vehicle bar not shown (0xc1e5a0 bit 1,
  // set by 0x5d4ad0), the pet known and alive (UNIT_FIELD_HEALTH at least 1). Not built: 0x7226b0's
  // movement and seat tests, and 0x5d35b0's 0xc234d8 / 0xc234e0 clause (set from 0x6e5042).
  fn("PetHasActionBar", (vm) => {
    if (petGuid() === 0n || host.petBar?.active) return flag(vm, false);
    const unit = pet();
    return flag(vm, unit !== undefined && (unit.fields.get(F.UNIT_FIELD_HEALTH) ?? 0) >= 1);
  });
  // GetPetActionInfo(index) (0x5d4ec0): name, subtext, texture, isToken, isActive, autoCastAllowed,
  // autoCastEnabled. A spell gives its name, rank and icon (the active icon, 0x802cb0, not built);
  // a react state and a command give global string names (PET_MODE_<state> / PET_ACTION_<command>,
  // PET_<name>_TEXTURE) and isToken 1, active for the current state (Attack: IsPetAttackActive).
  fn("GetPetActionInfo", (vm) => {
    const at = index(vm, "Usage: GetPetActionInfo(index)");
    if (at === undefined) return 0;
    const entry = slotEntry(at - 1);
    const bar = host.petBar;
    const values: (string | number | undefined)[] = [];
    const id = entry & 0xffffff;
    const kind = kindOf(entry);
    if (entry !== 0 && bar && isSpell(entry)) {
      const record = host.spell(id);
      values.push(record?.name, record?.rank, record?.icon, undefined, undefined,
        record && entry & 0x80000000 ? 1 : undefined, record && entry & 0x40000000 ? 1 : undefined);
    } else if (entry !== 0 && bar && kind === PET_ACTION_KIND.react && PET_REACTS[id]) {
      values.push(`PET_MODE_${PET_REACTS[id]}`, undefined, `PET_${PET_REACTS[id]}_TEXTURE`, 1, bar.react === id ? 1 : undefined);
    } else if (entry !== 0 && bar && kind === PET_ACTION_KIND.command && PET_COMMANDS[id]) {
      const active = id === 2 ? bar.attacking : bar.command === id;
      values.push(`PET_ACTION_${PET_COMMANDS[id]}`, undefined, `PET_${PET_COMMANDS[id]}_TEXTURE`, 1, active ? 1 : undefined);
    }
    for (let i = 0; i < 7; i++) vm.push(values[i]);
    return 7;
  });
  fn("IsPetAttackAction", (vm) => {
    const at = index(vm, "Usage: IsPetAttackAction(index)");
    if (at === undefined) return 0;
    const entry = slotEntry(at - 1);
    vm.pushBoolean(kindOf(entry) === PET_ACTION_KIND.command && (entry & 0xffffff) === 2);
    return 1;
  });
  // GetPetActionCooldown(index) (0x5d5280 -> 0x809000 with the pet flag): start and duration in seconds
  // and enable (1) for a spell entry, else 0, 0, 0.
  fn("GetPetActionCooldown", (vm) => {
    const at = index(vm, "Usage: GetPetActionCooldown(index)");
    if (at === undefined) return 0;
    const entry = slotEntry(at - 1);
    if (!isSpell(entry)) { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; }
    const cooldown = host.petCooldown?.(entry & 0xffffff);
    vm.pushNumber(cooldown ? cooldown.start / 1000 : 0);
    vm.pushNumber(cooldown ? cooldown.duration / 1000 : 0);
    vm.pushNumber(1);
    return 3;
  });
  fn("IsPetAttackActive", (vm) => { vm.pushBoolean(host.petBar?.attacking === true); return 1; });
  fn("GetPetActionsUsable", (vm) => flag(vm, usable(false)));
  // GetPetActionSlotUsable(index) (0x5d5400 -> 0x5d3fd0; its usage error names it "...SlotsUsable").
  fn("GetPetActionSlotUsable", (vm) => {
    const at = index(vm, "Usage: GetPetActionSlotsUsable(index)");
    if (at === undefined) return 0;
    if (petGuid() === 0n || at - 1 < 0 || at - 1 >= 10) return flag(vm, true);
    const entry = slotEntry(at - 1);
    if (!isSpell(entry)) return flag(vm, usable(false));
    const record = host.spell(entry & 0xffffff);
    return flag(vm, usable(true) && record !== undefined && !spellBlocked(record.attributesEx5 ?? 0));
  });
  // CastPetAction(index[, target]) (0x5d67b0): slots 1-11 or "Invalid slot in CastPetAction"; the target
  // a unit token, none the player's target.
  fn("CastPetAction", (vm) => {
    const at = index(vm, "Usage: CastPetAction(index, target)");
    if (at === undefined) return 0;
    if (at - 1 < 0 || at - 1 > 10) return vm.raise("Invalid slot in CastPetAction");
    const entry = slotEntry(at - 1);
    if (entry === 0) return 0;
    if (!runtime.protectedActions.canPerform(2, "CastPetAction")) return 0;
    const token = vm.type(2) === LuaType.String ? vm.toString(2) : undefined;
    let target = world.target ?? 0n;
    if (token) {
      const guid = world.guidOf(token);
      if (guid === undefined) return 0;
      target = guid;
    }
    order(entry, target, false);
    return 0;
  });
  // TogglePetAutocast(index) (0x5d66f0 -> 0x5d5d20): an entry that allows autocast flips bit 30 and is
  // sent as CMSG_PET_SET_ACTION (u64 pet, u32 slot, u32 entry); PET_BAR_UPDATE.
  fn("TogglePetAutocast", (vm) => {
    const at = index(vm, "Usage: TogglePetAutocast(index)");
    if (at === undefined) return 0;
    if (at - 1 < 0 || at - 1 > 10) return vm.raise("Invalid slot in TogglePetAutocast");
    if (!runtime.protectedActions.canPerform(2, "TogglePetAutocast")) return 0;
    const bar = host.petBar;
    if (!bar || !usable(false)) return 0;
    const slot = at - 1;
    const entry = slotEntry(slot);
    if (entry & 0x80000000) {
      const next = ((entry & 0x40000000) !== 0 ? entry & ~0x40000000 : entry | 0x40000000) >>> 0;
      bar.entries[slot] = next;
      host.send(OPCODES.CMSG_PET_SET_ACTION, new PacketWriter().u64(bar.guid).u32(slot).u32(next).toUint8Array());
    }
    host.emit("PET_BAR_UPDATE");
    return 0;
  });
  // PetAttack([target]) (0x5d55b0): the attack command at the named unit, else at the player's target.
  // PetAttack and CastPetAction send through CGPetInfo::SendPetAction, TogglePetAutocast through
  // SetAutocast: both protected (CanPerformAction 2) before anything is sent.
  fn("PetAttack", (vm) => {
    if (!runtime.protectedActions.canPerform(2, "PetAttack")) return 0;
    const token = vm.type(1) === LuaType.String ? vm.toString(1) : undefined;
    if (token) order(0x7000002, world.guidOf(token) ?? 0n, true);
    else order(0x7000002, 0n, false);
    return 0;
  });
  // The command and react buttons (0x5d5550 / 0x5d5580, 0x5d54c0 / 0x5d54f0 / 0x5d5520).
  fn("PetWait", () => { order(0x7000000, 0n, false); return 0; });
  fn("PetFollow", () => { order(0x7000001, 0n, false); return 0; });
  fn("PetPassiveMode", () => { order(0x6000000, 0n, false); return 0; });
  fn("PetDefensiveMode", () => { order(0x6000001, 0n, false); return 0; });
  fn("PetAggressiveMode", () => { order(0x6000002, 0n, false); return 0; });
  // PetStopAttack (0x5d5640 -> 0x5d4650): while attacking, CMSG_PET_STOP_ATTACK (u64 pet).
  fn("PetStopAttack", () => {
    const bar = host.petBar;
    if (bar?.attacking) {
      host.send(OPCODES.CMSG_PET_STOP_ATTACK, new PacketWriter().u64(bar.guid).toUint8Array());
      bar.attacking = false;
    }
    return 0;
  });
  // PetAbandon (0x5d5650 -> 0x5d4900): CMSG_PET_ABANDON (u64 pet).
  fn("PetAbandon", () => {
    host.send(OPCODES.CMSG_PET_ABANDON, new PacketWriter().u64(petGuid()).toUint8Array());
    return 0;
  });
  // PetDismiss (0x5d5660 -> 0x5d46f0): the dismiss command (0x7000003, no target), PET_DISMISS_START(10000).
  fn("PetDismiss", () => {
    if (!usable(false)) return 0;
    host.send(OPCODES.CMSG_PET_ACTION, new PacketWriter().u64(petGuid()).u32(0x7000003).u64(0n).toUint8Array());
    host.emit("PET_DISMISS_START", 10000);
    return 0;
  });
  // PetCanBeAbandoned / PetCanBeRenamed (0x5d3780 / 0x5d38c0): the player's summon with pet flag 2 / 1;
  // PetCanBeDismissed (0x5d3820): 1 (the creature flag that keeps a pet is not built).
  const ownFlag = (bit: number) => {
    const unit = pet();
    if (!unit || word(unit.fields, F.UNIT_FIELD_SUMMONEDBY) !== world.player.guid) return false;
    return (((unit.fields.get(F.UNIT_FIELD_BYTES_2) ?? 0) >>> 16) & bit) !== 0;
  };
  // GetPetExperience (0x5d3a20): a hunter's pet's UNIT_FIELD_PETEXPERIENCE and PETNEXTLEVELEXP, else 0, 0.
  fn("GetPetExperience", (vm) => {
    const fields = pet()?.fields;
    const own = fields !== undefined && hunterPet(fields);
    vm.pushNumber(own ? (fields.get(F.UNIT_FIELD_PETEXPERIENCE) ?? 0) >>> 0 : 0);
    vm.pushNumber(own ? (fields.get(F.UNIT_FIELD_PETNEXTLEVELEXP) ?? 0) >>> 0 : 0);
    return 2;
  });
  // GetPetHappiness (0x5d3b00): a hunter's pet's happiness 1-3 by PetPersonality.dbc row 1's thresholds
  // (0x71f400: UNIT_FIELD_POWER5 under the second, under the third, else), and that level's damage
  // times 100; else nil, 100.
  fn("GetPetHappiness", (vm) => {
    const fields = pet()?.fields;
    const personality = fields && hunterPet(fields) ? host.personality?.(1) : undefined;
    if (!fields || !personality) { vm.pushNil(); vm.pushNumber(100); return 2; }
    const power = fields.get(F.UNIT_FIELD_POWER5) ?? 0;
    let level = 0;
    while (level < 2 && power >= personality.thresholds[level + 1]!) level++;
    vm.pushNumber(level + 1);
    vm.pushNumber((personality.damage[level] ?? 0) * 100);
    return 2;
  });
  // GetPetIcon (0x5d3ce0): a hunter's pet's CreatureFamily.dbc icon.
  fn("GetPetIcon", (vm) => {
    const unit = pet();
    const family = unit && hunterPet(unit.fields) ? host.family?.(unit.guid) : undefined;
    vm.push(family ? host.familyIcon?.(family) : undefined);
    return 1;
  });
  // GetPetTimeRemaining (0x5d3180): ms until a temporary pet ends, nil for none.
  fn("GetPetTimeRemaining", (vm) => {
    const expires = host.petBar?.expires ?? 0;
    if (expires === 0) { vm.pushNil(); return 1; }
    vm.pushNumber(Math.max(0, Math.round(expires - (host.now?.() ?? performance.now()))));
    return 1;
  });
  fn("PetCanBeAbandoned", (vm) => flag(vm, ownFlag(PET_FLAG.abandon)));
  fn("PetCanBeRenamed", (vm) => flag(vm, ownFlag(PET_FLAG.rename)));
  fn("PetCanBeDismissed", (vm) => flag(vm, true));
}
