// The player's group, party and raid, as Wow.exe 12340 keeps it.
//
// SMSG_GROUP_LIST (handler 0x6d8870): u8 group type (1 battleground, 2 raid, 8 LFG), u8 the player's
// subgroup, u8 their flags, u8 their roles; for an LFG group u8 and u32 (the dungeon); u64 group
// GUID, u32 counter (a list for the same GUID no newer than the last within 60 s is dropped, a
// battleground group counted apart), u32 the number of others, then each: name, u64 GUID, u8 online,
// u8 subgroup, u8 flags (1 assistant, 2 main tank, 4 main assist), u8 roles; u64 leader; with others
// also u8 loot method, u64 master looter, u8 threshold, u8 dungeon and u8 raid difficulty, u8 more.
// The party slots (party1-4) are the others of the player's subgroup, in the list's order, at most
// four; a raid's roster (raid1-40) is the others in that order and the player last (0x574f10).
//
// What the list changes is told as the client tells it: ERR_JOINED_GROUP_S / ERR_LEFT_GROUP_S for a
// party member who came or went (while in a party already; the leader of a new party hears who
// joined), ERR_RAID_MEMBER_ADDED_S / REMOVED_S for a raid's, PARTY_CONVERTED_TO_RAID, RAID_ROSTER_
// UPDATE, PARTY_LEADER_CHANGED (0x52bc80), the loot rules with their messages for what changes,
// all of them for a new group (0x52bd90, PARTY_LOOT_METHOD_CHANGED), and PARTY_MEMBERS_CHANGED. A
// new party asks for the raid target icons (MSG_RAID_TARGET_UPDATE, u8 0xff).
//
// Leaving (SMSG_GROUP_DESTROYED 0x6cbe40, SMSG_GROUP_UNINVITE 0x6cbe10, SMSG_PARTY_COMMAND_RESULT for
// leaving 0x6cbec0) empties it all (0x52d6e0): PARTY_MEMBERS_CHANGED, PLAYER_ROLES_ASSIGNED, and
// CANCEL_SUMMON after. SMSG_PARTY_MEMBER_STATS[_FULL] (0x6cf9b0) carries what the party frames show
// of members out of sight.
//
// Not built yet: LFG groups' dungeon, battleground groups, raid target icons (MSG_RAID_TARGET_UPDATE
// answers), ready checks, the rows' sounds, the quest giver status refresh on joining or leaving.

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import { MESSAGE } from "./GameMessages.ts";
import { fill as fillFormat } from "./Quests.ts";

export const GROUP_TYPE = { battleground: 0x1, raid: 0x2, lfgRestricted: 0x4, lfg: 0x8 } as const;
export const MEMBER_FLAG = { assistant: 0x1, mainTank: 0x2, mainAssist: 0x4 } as const;
/** SMSG_PARTY_MEMBER_STATS status bits: 1 online, 0x10 dead, 0x20 ghost (AzerothCore GroupMemberOnlineStatus). */
export const MEMBER_STATUS = { online: 0x1, pvp: 0x2, dead: 0x4, ghost: 0x8, pvpFfa: 0x10, unk: 0x20, afk: 0x40, dnd: 0x80 } as const;

export interface GroupMember {
  name: string;
  guid: bigint;
  online: boolean;
  /** 0-based. */
  subgroup: number;
  flags: number;
  roles: number;
}

/** What SMSG_PARTY_MEMBER_STATS told of a member, field by field as they came. */
export interface MemberStats {
  status?: number;
  health?: number;
  maxHealth?: number;
  powerType?: number;
  power?: number;
  maxPower?: number;
  level?: number;
  zone?: number;
  position?: { x: number; y: number };
  /** Aura slot -> spell and flags. */
  auras?: Map<number, { spell: number; flags: number }>;
  petGuid?: bigint;
  petName?: string;
  petModel?: number;
  petHealth?: number;
  petMaxHealth?: number;
  petPowerType?: number;
  petPower?: number;
  petMaxPower?: number;
  petAuras?: Map<number, { spell: number; flags: number }>;
  vehicleSeat?: number;
}

export interface GroupHost {
  send(opcode: number, payload: Uint8Array): void;
  player(): { guid: bigint; name: string };
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** A game message by number (GameMessages.ts). */
  message(index: number, ...args: (string | number)[]): void;
  /** A GlobalStrings text (ITEM_QUALITY%d_DESC for the loot threshold message). */
  text(key: string): string | undefined;
  /** A chat line of a chat type the client writes itself (0 system, 0x34 target icons). */
  chat(type: number, text: string): void;
}

export class Group {
  readonly #host: GroupHost;
  type = 0;
  guid = 0n;
  /** The player's own subgroup (0-based), flags and roles. */
  subgroup = 0;
  flags = 0;
  roles = 0;
  /** The other members, as the last list named them. */
  members: GroupMember[] = [];
  leader = 0n;
  /** 0 free for all, 1 round robin, 2 master looter, 3 group loot (the start value, 0xacc6c8), 4 need before greed. */
  lootMethod = 3;
  looter = 0n;
  lootThreshold = 2;
  dungeonDifficulty = 0;
  raidDifficulty = 0;
  /** party1-4: GUIDs, 0n for an empty slot. */
  readonly party: bigint[] = [0n, 0n, 0n, 0n];
  /** The raid roster (raid1-40): the others in the list's order, the player last; empty outside a raid. */
  raid: GroupMember[] = [];
  /** The name of whoever invited the player, while the invitation stands. */
  inviter: string | undefined;
  readonly stats = new Map<bigint, MemberStats>();
  readonly #lastList = new Map<string, { guid: bigint; counter: number; at: number }>();

  constructor(host: GroupHost) {
    this.#host = host;
  }

  get inGroup(): boolean { return this.members.length > 0; }
  get isRaid(): boolean { return (this.type & GROUP_TYPE.raid) !== 0 && this.members.length > 0; }
  /** GetNumPartyMembers (0x52c110): the filled party slots. */
  get partyCount(): number { return this.party.filter((guid) => guid !== 0n).length; }
  /**
   * The leader's party slot (0-3), -1 when the leader is the player or outside the party (0x52bc80);
   * -1 at the start (0xacc6c4) and 0 once out of a group (0x52d6e0), as the client keeps it.
   */
  leaderSlot = -1;

  /** A game message by number, through the host (the Lua functions' refusals). */
  message(index: number, ...args: (string | number)[]): void {
    this.#host.message(index, ...args);
  }

  member(guid: bigint): GroupMember | undefined {
    return this.members.find((each) => each.guid === guid);
  }

  /** SMSG_GROUP_LIST (0x6d8870). */
  list(payload: Uint8Array, now = Date.now()): void {
    const reader = new PacketReader(payload);
    const type = reader.u8();
    const subgroup = reader.u8();
    const flags = reader.u8();
    const roles = reader.u8();
    if (type & GROUP_TYPE.lfg) { reader.u8(); reader.u32(); }
    const guid = reader.u64();
    const counter = reader.u32();
    if (guid !== 0n && counter !== 0) {
      const slot = type & GROUP_TYPE.battleground ? "battleground" : "group";
      const last = this.#lastList.get(slot);
      if (last && last.guid === guid && counter <= last.counter && now - last.at < 60_000) return;
      this.#lastList.set(slot, { guid, counter, at: now });
    }
    const count = reader.u32();
    const members: GroupMember[] = [];
    for (let index = 0; index < count; index++) {
      const name = reader.cString();
      const memberGuid = reader.u64();
      const online = reader.u8() !== 0;
      const memberSubgroup = reader.u8();
      const memberFlags = reader.u8();
      const memberRoles = reader.u8();
      members.push({ name, guid: memberGuid, online, subgroup: memberSubgroup, flags: memberFlags, roles: memberRoles });
    }
    const leader = reader.u64();
    const player = this.#host.player();
    const wasGroup = this.inGroup;
    const wasRaid = this.isRaid;
    const oldParty = [...this.party];
    const oldMembers = this.members;
    const raid = (type & GROUP_TYPE.raid) !== 0;

    this.type = type;
    this.guid = guid;
    this.subgroup = subgroup;
    this.flags = flags;
    this.roles = roles;
    this.members = members;

    // The party slots: the others of the player's subgroup, at most four.
    const party = members.filter((each) => each.subgroup === subgroup && each.guid !== player.guid).slice(0, 4);
    let joined: string | undefined;
    for (let slot = 0; slot < 4; slot++) this.party[slot] = party[slot]?.guid ?? 0n;
    if (!raid) {
      for (const each of party) {
        if (oldParty.includes(each.guid)) continue;
        if (wasGroup) this.#host.message(MESSAGE.JOINED_GROUP_S, each.name);
        else joined = each.name;
      }
      for (const old of oldParty) {
        if (old === 0n || this.party.includes(old)) continue;
        const name = oldMembers.find((each) => each.guid === old)?.name;
        if (name) this.#host.message(MESSAGE.LEFT_GROUP_S, name);
        this.stats.delete(old);
      }
    }

    // The raid roster.
    if (raid && members.length > 0) {
      const self: GroupMember = { name: player.name, guid: player.guid, online: true, subgroup, flags, roles };
      const roster = [...members, self];
      if (wasRaid) {
        for (const each of roster) if (!this.raid.some((old) => old.guid === each.guid)) this.#host.message(MESSAGE.RAID_MEMBER_ADDED_S, each.name);
        for (const old of this.raid) if (!roster.some((each) => each.guid === old.guid)) this.#host.message(MESSAGE.RAID_MEMBER_REMOVED_S, old.name);
      }
      this.raid = roster;
      if (!wasRaid && wasGroup) this.#host.emit("PARTY_CONVERTED_TO_RAID");
      // 0x574f10: RAID_ROSTER_UPDATE, PLAYER_ROLES_ASSIGNED, and a new roster asks for the icons.
      this.#host.emit("RAID_ROSTER_UPDATE");
      this.#host.emit("PLAYER_ROLES_ASSIGNED");
      if (!wasRaid) this.#host.send(OPCODES.MSG_RAID_TARGET_UPDATE, Uint8Array.of(0xff));
    } else if (this.raid.length > 0) {
      this.raid = [];
      this.#host.emit("RAID_ROSTER_UPDATE");
    }

    this.#setLeader(leader);
    if (members.length > 0) {
      const method = reader.u8();
      const looter = reader.u64();
      const threshold = reader.u8();
      this.dungeonDifficulty = reader.u8();
      this.raidDifficulty = reader.u8();
      this.#setLoot(method, looter, threshold, !wasGroup);
    }
    this.#host.emit("PARTY_MEMBERS_CHANGED");
    // A party that just formed: the joining sound, and its leader hears who joined.
    if (!wasGroup && members.length > 0) {
      if (joined && leader === player.guid) this.#host.message(MESSAGE.JOINED_GROUP_S, joined);
      if (!raid) this.#host.send(OPCODES.MSG_RAID_TARGET_UPDATE, Uint8Array.of(0xff));
    }
    if (members.length === 0 && wasGroup) this.clear();
  }

  /** 0x52bc80: the leader, and PARTY_LEADER_CHANGED when it changes. */
  #setLeader(leader: bigint): void {
    if (leader === this.leader) return;
    this.leader = leader;
    this.leaderSlot = leader === 0n ? -1 : this.party.indexOf(leader);
    this.#host.emit("PARTY_LEADER_CHANGED");
  }

  /**
   * 0x52bd90: the loot rules. What changed is told (ERR_SET_LOOT_*, ERR_NEW_LOOT_MASTER_S for a master
   * looter, ERR_SET_LOOT_THRESHOLD_S with ITEM_QUALITY%d_DESC); a new group tells all three.
   */
  #setLoot(method: number, looter: bigint, threshold: number, isNew: boolean): void {
    let changed = false;
    if (isNew || method !== this.lootMethod) {
      this.lootMethod = method;
      const index = MESSAGE.LOOT_METHOD[method];
      if (index !== undefined) this.#host.message(index);
      changed = true;
    }
    if (isNew || looter !== this.looter) {
      this.looter = looter;
      if (looter !== 0n && method === 2) {
        const player = this.#host.player();
        const name = looter === player.guid ? player.name : this.member(looter)?.name;
        if (name) this.#host.message(MESSAGE.MASTER_LOOTER_S, name);
      }
      changed = true;
    }
    if (isNew || threshold !== this.lootThreshold) {
      this.lootThreshold = threshold;
      this.#host.message(MESSAGE.LOOT_THRESHOLD_S, this.#host.text(`ITEM_QUALITY${threshold}_DESC`) ?? "");
      changed = true;
    }
    if (changed) this.#host.emit("PARTY_LOOT_METHOD_CHANGED");
  }

  /** 0x52d6e0: out of the group. */
  clear(): void {
    const wasRaid = this.raid.length > 0;
    this.members = [];
    this.party.fill(0n);
    this.raid = [];
    this.leader = 0n;
    this.leaderSlot = 0;
    this.type = 0;
    this.guid = 0n;
    this.subgroup = 0;
    this.flags = 0;
    this.roles = 0;
    this.stats.clear();
    if (wasRaid) this.#host.emit("RAID_ROSTER_UPDATE");
    this.#host.emit("PARTY_MEMBERS_CHANGED");
    this.#host.emit("PLAYER_ROLES_ASSIGNED");
  }

  /** SMSG_GROUP_INVITE (0x6df1a0): u8 can accept, name, u32, u8 n, n × u32, u32. */
  invited(payload: Uint8Array): void {
    const reader = new PacketReader(payload);
    const canAccept = reader.u8() !== 0;
    const name = reader.cString();
    if (canAccept) {
      this.inviter = name;
      this.#host.emit("PARTY_INVITE_REQUEST", name);
      this.#host.message(MESSAGE.INVITED_TO_GROUP_SS, name, name);
    } else this.#host.message(MESSAGE.INVITED_ALREADY_IN_GROUP_SS, name, name);
  }

  /** SMSG_GROUP_CANCEL (0x6cbd10): the invitation is withdrawn. */
  inviteCancelled(): void {
    this.inviter = undefined;
    this.#host.emit("PARTY_INVITE_CANCEL");
  }

  /** SMSG_GROUP_DECLINE (0x6cbd40): name. */
  declined(payload: Uint8Array): void {
    this.#host.message(MESSAGE.DECLINE_GROUP_S, new PacketReader(payload).cString());
  }

  /** SMSG_GROUP_SET_LEADER (0x6cbd70): name; the guide variants in an LFG group. */
  leaderNamed(payload: Uint8Array): void {
    const name = new PacketReader(payload).cString();
    const guide = (this.type & GROUP_TYPE.lfg) !== 0;
    if (name.toLowerCase() === this.#host.player().name.toLowerCase()) this.#host.message(guide ? MESSAGE.NEW_GUIDE_YOU : MESSAGE.NEW_LEADER_YOU);
    else this.#host.message(guide ? MESSAGE.NEW_GUIDE_S : MESSAGE.NEW_LEADER_S, name);
  }

  /** SMSG_GROUP_DESTROYED (0x6cbe40). */
  destroyed(): void {
    if (this.inGroup) this.#host.message(MESSAGE.GROUP_DISBANDED);
    this.clear();
    this.#host.emit("CANCEL_SUMMON");
  }

  /** SMSG_GROUP_UNINVITE (0x6cbe10). */
  uninvited(): void {
    this.clear();
    this.#host.message(MESSAGE.UNINVITE_YOU);
    this.#host.emit("CANCEL_SUMMON");
  }

  /**
   * SMSG_PARTY_COMMAND_RESULT (0x6cbec0): u32 operation (0 invite, 2 leave), name, u32 result, u32
   * value. Result 0: "you invited X", or for leaving out of the group; else the error of the result.
   */
  commandResult(payload: Uint8Array): void {
    const reader = new PacketReader(payload);
    const operation = reader.u32();
    const name = reader.cString();
    const result = reader.u32();
    if (result === 0) {
      if (operation === 0 && name !== "") this.#host.message(MESSAGE.INVITE_PLAYER_S, name);
      else if (operation === 2) {
        this.clear();
        this.#host.message(MESSAGE.LEFT_GROUP_YOU);
        this.#host.emit("CANCEL_SUMMON");
      }
      return;
    }
    const RESULT_MESSAGES: Record<number, [number, boolean]> = {
      1: [MESSAGE.BAD_PLAYER_NAME_S, true], 2: [MESSAGE.TARGET_NOT_IN_GROUP_S, true], 3: [MESSAGE.TARGET_NOT_IN_INSTANCE_S, true],
      4: [MESSAGE.GROUP_FULL, false], 5: [MESSAGE.ALREADY_IN_GROUP_S, true], 6: [MESSAGE.NOT_IN_GROUP, false], 7: [MESSAGE.NOT_LEADER, false],
      8: [0x10d, false], 9: [0x150, true], 0xc: [0x203, false], 0xd: [0x235, false], 0xf: [0x282, false], 0x10: [0x283, false],
      0x11: [0x284, false], 0x12: [0x285, false], 0x13: [0x286, true], 0x14: [0x287, false], 0x16: [0x28a, false], 0x17: [0x28b, false],
      0x19: [0x292, false], 0x1a: [0x28e, false], 0x1c: [0x28f, false], 0x1d: [0x290, false], 0x1e: [0x291, false],
    };
    if (result === 0xe) {
      this.#host.message(operation === 4 ? 0x27a : 0x27b);
      if (operation === 4) this.#host.emit("RAID_ROSTER_UPDATE");
      return;
    }
    const entry = RESULT_MESSAGES[result];
    if (entry) this.#host.message(entry[0], ...(entry[1] ? [name] : []));
  }

  /** SMSG_PARTY_MEMBER_STATS (0x7e) and _FULL (0x2f2, a leading u8) (0x6cf9b0). Answers the member's GUID. */
  memberStats(payload: Uint8Array, full: boolean): bigint {
    const reader = new PacketReader(payload);
    if (full) reader.u8();
    const guid = readPackedGuid(reader);
    const mask = reader.u32();
    const stats: MemberStats = full ? {} : { ...this.stats.get(guid) };
    const auras = () => {
      const bits = reader.u64();
      const map = new Map<number, { spell: number; flags: number }>();
      for (let slot = 0; slot < 64; slot++) if ((bits >> BigInt(slot)) & 1n) map.set(slot, { spell: reader.u32(), flags: reader.u8() });
      return map;
    };
    if (mask & 0x1) stats.status = reader.u16();
    if (mask & 0x2) stats.health = reader.u32();
    if (mask & 0x4) stats.maxHealth = reader.u32();
    if (mask & 0x8) stats.powerType = reader.u8();
    if (mask & 0x10) stats.power = reader.u16();
    if (mask & 0x20) stats.maxPower = reader.u16();
    if (mask & 0x40) stats.level = reader.u16();
    if (mask & 0x80) stats.zone = reader.u16();
    if (mask & 0x100) stats.position = { x: (reader.u16() << 16) >> 16, y: (reader.u16() << 16) >> 16 };
    if (mask & 0x200) stats.auras = auras();
    if (mask & 0x400) stats.petGuid = reader.u64();
    if (mask & 0x800) stats.petName = reader.cString();
    if (mask & 0x1000) stats.petModel = reader.u16();
    if (mask & 0x2000) stats.petHealth = reader.u32();
    if (mask & 0x4000) stats.petMaxHealth = reader.u32();
    if (mask & 0x8000) stats.petPowerType = reader.u8();
    if (mask & 0x10000) stats.petPower = reader.u16();
    if (mask & 0x20000) stats.petMaxPower = reader.u16();
    if (mask & 0x40000) stats.petAuras = auras();
    if (mask & 0x80000) stats.vehicleSeat = reader.u32();
    this.stats.set(guid, stats);
    return guid;
  }

  // ---------------------------------------------------------------- raid target icons

  /**
   * The eight raid target icons (RaidInfo.cpp, 0xbeb528): the unit each marks, 0n for none.
   * MSG_RAID_TARGET_UPDATE (0x5743b0): u8 1 and then all icons (u8 index, u64 GUID) until the end, or
   * u8 0, u64 who set it and one icon; then RAID_TARGET_UPDATE, and for one icon set on a unit in
   * sight TARGET_ICON_SET as a CHAT_MSG_TARGETICONS line (0x50b0f0).
   */
  readonly raidTargets: bigint[] = new Array<bigint>(8).fill(0n);

  /** A unit's icon (0-7), or 8 for none (0x5728c0). */
  iconOf(guid: bigint): number {
    if (guid === 0n) return 8;
    const index = this.raidTargets.indexOf(guid);
    return index < 0 ? 8 : index;
  }

  raidTargetUpdate(payload: Uint8Array, nameOf: (guid: bigint) => string | undefined): void {
    const reader = new PacketReader(payload);
    const full = reader.u8() !== 0;
    let setter = 0n;
    if (full) this.raidTargets.fill(0n);
    else setter = reader.u64();
    let last: { index: number; guid: bigint } | undefined;
    while (reader.remaining >= 9) {
      const index = reader.u8();
      const guid = reader.u64();
      if (index < 8) this.raidTargets[index] = guid;
      last = { index, guid };
    }
    this.#host.emit("RAID_TARGET_UPDATE");
    if (!full && setter !== 0n && last && last.guid !== 0n) {
      const target = nameOf(last.guid);
      const who = nameOf(setter);
      const format = this.#host.text("TARGET_ICON_SET");
      if (target !== undefined && who !== undefined && format) {
        this.#host.chat(0x34, fillFormat(format, who, who, last.index + 1, target || this.#host.text("UNKNOWNOBJECT") || ""));
      }
    }
  }

  /**
   * SetRaidTarget(unit, index) (0x574ab0): index 1-8 marks the unit, anything else clears its icon.
   * In a group it asks the server (MSG_RAID_TARGET_UPDATE u8 index, u64 GUID); alone the client marks
   * it itself (RAID_TARGET_UPDATE).
   */
  setRaidTarget(guid: bigint, index: number): void {
    let slot = (index & 0xff) - 1;
    let unit = guid;
    if (slot < 0 || slot >= 8) { slot = this.iconOf(guid); unit = 0n; }
    if (slot >= 8) return;
    if (!this.inGroup) {
      const current = this.iconOf(unit);
      if (unit !== 0n && current < 8) this.raidTargets[current] = 0n;
      this.raidTargets[slot] = unit;
      this.#host.emit("RAID_TARGET_UPDATE");
      return;
    }
    this.#host.send(OPCODES.MSG_RAID_TARGET_UPDATE, new PacketWriter().u8(slot).u64(unit).toUint8Array());
  }

  // ---------------------------------------------------------------- ready check

  /**
   * A ready check running (RaidInfo.cpp): who started it, when it ends (30 s, 0xbeb61c), and what each
   * member answered as far as the player is told (the leader, or a raid's officers).
   */
  readyCheck: { initiator: bigint; ends: number; answers: Map<bigint, "waiting" | "ready" | "notready"> } | undefined;
  #readyTimer: ReturnType<typeof setTimeout> | undefined;

  /** Whether the player may see the answers and start a check: a party's leader, a raid's officer. */
  #leads(): boolean {
    const player = this.#host.player().guid;
    if (this.raid.length === 0) return this.leader === player;
    const self = this.raid.find((each) => each.guid === player);
    return this.leader === player || ((self?.flags ?? 0) & MEMBER_FLAG.assistant) !== 0;
  }

  /** MSG_RAID_READY_CHECK from the server (0x574d50): u64 who started it. */
  readyCheckStarted(payload: Uint8Array, now: number): void {
    const initiator = new PacketReader(payload).u64();
    const player = this.#host.player();
    const answers = new Map<bigint, "waiting" | "ready" | "notready">();
    if (this.#leads()) {
      const everyone = this.raid.length > 0 ? this.raid.map((each) => each.guid) : [...this.party.filter((each) => each !== 0n), player.guid];
      for (const guid of everyone) answers.set(guid, guid === initiator ? "ready" : "waiting");
    }
    this.readyCheck = { initiator, ends: now + 30_000, answers };
    if (initiator === player.guid) {
      const text = this.#host.text("READY_CHECK_START");
      if (text) this.#host.chat(0, text);
    }
    const name = initiator === player.guid ? player.name : this.member(initiator)?.name ?? "";
    // READY_CHECK (0x5747d0): who started it and the seconds left.
    this.#host.emit("READY_CHECK", name, 30);
    if (initiator !== player.guid) this.#host.message(MESSAGE.RAID_LEADER_READY_CHECK_START_S, name);
    else {
      if (this.#readyTimer !== undefined) clearTimeout(this.#readyTimer);
      this.#readyTimer = setTimeout(() => this.#readyCheckOver(), 30_000);
    }
  }

  /** MSG_RAID_READY_CHECK_CONFIRM (0x5744f0): u64 the member, u8 ready. */
  readyCheckAnswered(payload: Uint8Array, tokens: (guid: bigint) => string[]): void {
    const reader = new PacketReader(payload);
    const guid = reader.u64();
    const ready = reader.remaining > 0 ? reader.u8() !== 0 : false;
    const check = this.readyCheck;
    if (!check) return;
    if (check.answers.has(guid)) check.answers.set(guid, ready ? "ready" : "notready");
    const player = this.#host.player();
    if (!ready && (this.raid.length === 0 || check.initiator === player.guid)) {
      const name = this.member(guid)?.name;
      const format = this.#host.text("RAID_MEMBER_NOT_READY");
      if (name && format) this.#host.chat(0, fillFormat(format, name));
    }
    for (const token of tokens(guid)) this.#host.emit("READY_CHECK_CONFIRM", token, ready ? 1 : 0);
    // Everyone answered: over now.
    if (check.answers.size > 0 && ![...check.answers.values()].includes("waiting")) this.#readyCheckOver();
  }

  /**
   * The check is over for the one who started it (0x573390): those who did not answer
   * (RAID_MEMBERS_AFK), else READY_CHECK_ALL_READY or READY_CHECK_FINISHED; then
   * MSG_RAID_READY_CHECK_FINISHED to the server.
   */
  #readyCheckOver(): void {
    const check = this.readyCheck;
    if (this.#readyTimer !== undefined) { clearTimeout(this.#readyTimer); this.#readyTimer = undefined; }
    if (!check || check.initiator !== this.#host.player().guid || check.ends === 0) return;
    check.ends = 0;
    const away = [...check.answers].filter(([, answer]) => answer === "waiting").map(([guid]) => this.member(guid)?.name).filter((name): name is string => !!name);
    if (away.length > 0) {
      const format = this.#host.text("RAID_MEMBERS_AFK");
      if (format) this.#host.chat(0, fillFormat(format, away.join(", ")));
    } else {
      const all = [...check.answers.values()].every((answer) => answer === "ready");
      const text = this.#host.text(all ? "READY_CHECK_ALL_READY" : "READY_CHECK_FINISHED");
      if (text) this.#host.chat(0, text);
    }
    this.#host.send(OPCODES.MSG_RAID_READY_CHECK_FINISHED, new Uint8Array(0));
  }

  /** MSG_RAID_READY_CHECK_FINISHED from the server (0x572560): READY_CHECK_FINISHED. */
  readyCheckFinished(): void {
    this.readyCheck = undefined;
    if (this.#readyTimer !== undefined) { clearTimeout(this.#readyTimer); this.#readyTimer = undefined; }
    this.#host.emit("READY_CHECK_FINISHED");
  }

  /** SMSG_RAID_READY_CHECK_ERROR (0x5725a0): ERR_READY_CHECK_THROTTLED. */
  readyCheckThrottled(): void {
    this.#host.message(MESSAGE.READY_CHECK_THROTTLED);
  }

  /** DoReadyCheck (0x5740b0, 0x5732b0): a party's leader or a raid's officer; not while one runs. */
  doReadyCheck(now: number): void {
    if (!this.inGroup || !this.#leads()) return;
    if (this.readyCheck && this.readyCheck.ends > now) { this.#host.message(MESSAGE.READY_CHECK_IN_PROGRESS); return; }
    this.#host.send(OPCODES.MSG_RAID_READY_CHECK, new Uint8Array(0));
  }

  /** ConfirmReadyCheck(isReady) (0x5740c0): while a check runs, MSG_RAID_READY_CHECK u8 ready. */
  confirmReadyCheck(ready: boolean, now: number): void {
    if (!this.inGroup || !this.readyCheck || this.readyCheck.ends <= now) return;
    this.#host.send(OPCODES.MSG_RAID_READY_CHECK, Uint8Array.of(ready ? 1 : 0));
  }

  /**
   * GetReadyCheckStatus(unit) (0x574180): for a party's leader or a raid's officer while a check runs,
   * "ready" (the one who started it too), "notready" or "waiting"; else nil.
   */
  readyCheckStatus(guid: bigint, now: number): "ready" | "notready" | "waiting" | undefined {
    const check = this.readyCheck;
    if (!check || check.ends <= now || !this.inGroup || !this.#leads()) return undefined;
    if (guid === check.initiator) return "ready";
    return check.answers.get(guid);
  }

  // ---------------------------------------------------------------- the player's commands

  /** InviteUnit(name) (0x51a6e0, 0x6d4300): CMSG_GROUP_INVITE name, u32 roles; not oneself (ERR_INVITE_SELF). */
  invite(name: string, roles = 0): void {
    if (name.toLowerCase() === this.#host.player().name.toLowerCase()) { this.#host.message(MESSAGE.INVITE_SELF); return; }
    this.#host.send(OPCODES.CMSG_GROUP_INVITE, new PacketWriter().cString(name).u32(roles).toUint8Array());
  }

  /** AcceptGroup (0x51ab20, 0x6d4450): CMSG_GROUP_ACCEPT u32 roles. */
  accept(roles = 0): void {
    this.inviter = undefined;
    this.#host.send(OPCODES.CMSG_GROUP_ACCEPT, new PacketWriter().u32(roles).toUint8Array());
  }

  /** DeclineGroup (0x51aba0, 0x6d44d0): CMSG_GROUP_DECLINE. */
  decline(): void {
    this.inviter = undefined;
    this.#host.send(OPCODES.CMSG_GROUP_DECLINE, new Uint8Array(0));
  }

  /** LeaveParty (0x52d990, 0x6d4540): CMSG_GROUP_DISBAND. */
  leave(): void {
    this.#host.send(OPCODES.CMSG_GROUP_DISBAND, new Uint8Array(0));
  }

  /** UninviteUnit(unit[, reason]) (0x51a7a0, 0x6d43c0): CMSG_GROUP_UNINVITE_GUID u64, reason. */
  uninvite(guid: bigint, reason = ""): void {
    this.#host.send(OPCODES.CMSG_GROUP_UNINVITE_GUID, new PacketWriter().u64(guid).cString(reason).toUint8Array());
  }

  /** PromoteToLeader(name) (0x573e10): CMSG_GROUP_SET_LEADER u64. */
  promote(guid: bigint): void {
    this.#host.send(OPCODES.CMSG_GROUP_SET_LEADER, new PacketWriter().u64(guid).toUint8Array());
  }

  /** SetRaidSubgroup (0x573b50): CMSG_GROUP_CHANGE_SUB_GROUP name, u8 subgroup (0-based). */
  moveToSubgroup(name: string, subgroup: number): void {
    this.#host.send(OPCODES.CMSG_GROUP_CHANGE_SUB_GROUP, new PacketWriter().cString(name).u8(subgroup).toUint8Array());
  }

  /** SwapRaidSubgroup (0x573c90): CMSG_GROUP_SWAP_SUB_GROUP name, name. */
  swapSubgroups(first: string, second: string): void {
    this.#host.send(OPCODES.CMSG_GROUP_SWAP_SUB_GROUP, new PacketWriter().cString(first).cString(second).toUint8Array());
  }

  /** PromoteToAssistant / DemoteAssistant (0x573ef0, 0x573fd0): CMSG_GROUP_ASSISTANT_LEADER u64, u8 1 / 0. */
  setAssistant(guid: bigint, on: boolean): void {
    this.#host.send(OPCODES.CMSG_GROUP_ASSISTANT_LEADER, new PacketWriter().u64(guid).u8(on ? 1 : 0).toUint8Array());
  }

  /** SetLootMethod / SetLootThreshold (0x52dc20, 0x52de60, 0x6d46d0): CMSG_LOOT_METHOD u32, u64 master, u32 threshold. */
  setLoot(method: number, looter: bigint, threshold: number): void {
    this.#host.send(OPCODES.CMSG_LOOT_METHOD, new PacketWriter().u32(method).u64(looter).u32(threshold).toUint8Array());
  }

  /** Set/ClearPartyAssignment (0x52e1b0, 0x52df40, 0x6d7200): MSG_PARTY_ASSIGNMENT u8 0 main tank / 1 main assist, u8 set, u64. */
  assign(assignment: 0 | 1, guid: bigint, on: boolean): void {
    this.#host.send(OPCODES.MSG_PARTY_ASSIGNMENT, new PacketWriter().u8(assignment).u8(on ? 1 : 0).u64(guid).toUint8Array());
  }

  /** ConvertToRaid (0x574a00): the party's leader at level 10 or more, CMSG_GROUP_RAID_CONVERT. */
  convertToRaid(level: number): void {
    if (this.party[0] === 0n || this.leader !== this.#host.player().guid || level < 10) return;
    this.#host.send(OPCODES.CMSG_GROUP_RAID_CONVERT, new Uint8Array(0));
  }
}
