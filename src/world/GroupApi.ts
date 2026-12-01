// The group's Lua functions, as Wow.exe 12340 builds them (addresses at each), over Group.ts.

import { type Lua, LuaType } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { CharacterTables } from "../data/CharacterTables.ts";
import { MEMBER_FLAG, type Group } from "./Group.ts";
import { MESSAGE } from "./GameMessages.ts";
import type { UnitState, WorldState } from "./WorldState.ts";

export interface GroupApiHost {
  readonly group: Group | undefined;
  readonly world: WorldState;
  readonly characters: CharacterTables;
  /** The player's level (ConvertToRaid needs 10). */
  level(): number;
  /** The zone the player is in (a raid member's zone when it is the player). */
  zone(): number;
  /** Whether a unit is in sight (a world object, not just a group member). */
  visible(guid: bigint): boolean;
  /** Whether a unit in sight has an aura of this spell. */
  hasAura(guid: bigint, spellId: number): boolean;
  /** Whether the player can assist a unit in sight (its reaction). */
  canAssist(guid: bigint): boolean;
  /** Whether a unit in sight is a player. */
  isPlayer(guid: bigint): boolean;
  /** Milliseconds, the client's clock. */
  now(): number;
}

const LOOT_METHODS = ["freeforall", "roundrobin", "master", "group", "needbeforegreed"];

export function installGroupApi(runtime: UiRuntime, host: GroupApiHost): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const flag = (vm: Lua, value: boolean) => { vm.push(value ? 1 : undefined); return 1; };
  const { world, characters } = host;
  const group = () => host.group;
  const player = () => world.player.guid;
  const guidAt = (vm: Lua, index: number) => {
    const token = vm.toString(index);
    return token ? world.guidOf(token) : undefined;
  };

  // GetNumPartyMembers (0x52c110): the filled party slots. GetRealNumPartyMembers (0x52c190): the
  // party's count the list gave. GetNumRaidMembers (0x572b40), GetRealNumRaidMembers (0x572b80).
  fn("GetNumPartyMembers", (vm) => { vm.pushNumber(group()?.partyCount ?? 0); return 1; });
  fn("GetRealNumPartyMembers", (vm) => { vm.pushNumber(group()?.partyCount ?? 0); return 1; });
  fn("GetNumRaidMembers", (vm) => { vm.pushNumber(group()?.raid.length ?? 0); return 1; });
  fn("GetRealNumRaidMembers", (vm) => { vm.pushNumber(group()?.raid.length ?? 0); return 1; });
  // GetPartyMember(1-4) (0x52c1d0): 1 for a filled slot.
  fn("GetPartyMember", (vm) => {
    const index = vm.type(1) === LuaType.Number ? Math.round(vm.toNumber(1)!) - 1 : -1;
    if (index < 0 || index > 3) return vm.raise("Usage: GetPartyMember(1-4)");
    return flag(vm, (group()?.party[index] ?? 0n) !== 0n);
  });
  // GetPartyLeaderIndex (0x52c270): the leader's party slot + 1 (0 when the player leads).
  fn("GetPartyLeaderIndex", (vm) => { vm.pushNumber((group()?.leaderSlot ?? -1) + 1); return 1; });
  // UnitHasLFGDeserter(unit) (0x555840) and UnitHasLFGRandomCooldown(unit) (0x555760): the aura
  // Dungeon Deserter (71041) or Random Dungeon Cooldown (71328), on a unit in sight or in a
  // member's stats; nothing for a unit the client does not know.
  for (const [name, spell] of [["UnitHasLFGDeserter", 71041], ["UnitHasLFGRandomCooldown", 71328]] as const) {
    fn(name, (vm) => {
      if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise(`Usage: ${name}("unit")`);
      const guid = guidAt(vm, 1);
      if (guid === undefined) return 0;
      if (guid === player() || host.visible(guid)) { vm.pushBoolean(host.hasAura(guid, spell)); return 1; }
      const stats = group()?.stats.get(guid);
      if (!stats) return 0;
      vm.pushBoolean([...(stats.auras?.values() ?? [])].some((aura) => aura.spell === spell));
      return 1;
    });
  }
  // IsBattlefieldArena (0x54bae0): the open battlemaster list is an arena's; no list is open here
  // (SMSG_BATTLEFIELD_LIST is not built), so nil.
  fn("IsBattlefieldArena", (vm) => { vm.pushNil(); return 1; });
  // GetVoiceStatus(unit[, channel]) (0x7db8d0): nil without a voice chat session (none here).
  fn("GetVoiceStatus", (vm) => (vm.type(1) === LuaType.String || vm.type(1) === LuaType.Number ? (vm.pushNil(), 1) : 0));
  // GetMuteStatus(unit[, channel]) (0x4fcdf0): 1 for a player on the mute list or muted in voice chat;
  // neither exists here (the mute list is not built), so nil.
  fn("GetMuteStatus", (vm) => (vm.type(1) === LuaType.String || vm.type(1) === LuaType.Number ? (vm.pushNil(), 1) : 0));
  // SetLFGComment(text) (0x553f50, 0x5539a0): kept; sent (CMSG 0x366) only while looking for a group.
  let lfgComment = "";
  fn("SetLFGComment", (vm) => { lfgComment = vm.toString(1) ?? ""; void lfgComment; return 0; });

  // IsPartyLeader (0x52ccd0), IsRaidLeader (0x573a60): the player leads.
  fn("IsPartyLeader", (vm) => flag(vm, (group()?.leader ?? 0n) !== 0n && group()?.leader === player()));
  fn("IsRaidLeader", (vm) => flag(vm, group()?.leader === player()));
  // IsRaidOfficer (0x573b00), UnitIsRaidOfficer(unit) (0x60c8a0): a raid member of rank 1 or 2.
  const rank = (guid: bigint | undefined) => {
    const g = group();
    if (!g || guid === undefined) return 0;
    const member = g.raid.find((each) => each.guid === guid);
    if (!member) return 0;
    return guid === g.leader ? 2 : member.flags & MEMBER_FLAG.assistant ? 1 : 0;
  };
  fn("IsRaidOfficer", (vm) => flag(vm, rank(player()) > 0));
  fn("UnitIsRaidOfficer", (vm) => flag(vm, rank(guidAt(vm, 1)) > 0));
  // UnitIsPartyLeader(unit) (0x60c770): the group's leader (or a player flagged as one).
  fn("UnitIsPartyLeader", (vm) => {
    const guid = guidAt(vm, 1);
    return flag(vm, guid !== undefined && guid === group()?.leader);
  });
  // UnitInParty(unit) (0x60c920, 0x52c680): the player, or a party member.
  const inParty = (guid: bigint | undefined) => guid !== undefined && guid !== 0n && (guid === player() || (group()?.party.includes(guid) ?? false));
  fn("UnitInParty", (vm) => flag(vm, inParty(guidAt(vm, 1))));
  fn("UnitPlayerOrPetInParty", (vm) => flag(vm, inParty(guidAt(vm, 1))));
  // UnitInRaid(unit) (0x60ca20, 0x608130): the 0-based index in the raid roster, or nil.
  const raidIndex = (guid: bigint | undefined) => (guid === undefined ? -1 : (group()?.raid.findIndex((each) => each.guid === guid) ?? -1));
  fn("UnitInRaid", (vm) => {
    const index = raidIndex(guidAt(vm, 1));
    vm.push(index >= 0 ? index : undefined);
    return 1;
  });
  fn("UnitPlayerOrPetInRaid", (vm) => flag(vm, raidIndex(guidAt(vm, 1)) >= 0));
  // SetRaidRosterSelection(index) (0x572bc0): the roster member at that index is the raid window's
  // selection (by GUID, 0xbeb610), none outside the roster; GetRaidRosterSelection (0x572c50 -> 0x572690):
  // its roster index + 1, 0 when none or no longer in the raid.
  let selection = 0n;
  fn("SetRaidRosterSelection", (vm) => {
    if (vm.toNumber(1) === undefined) return vm.raise("Usage: SetRaidRosterSelection(index)");
    selection = group()?.raid[Math.round(vm.toNumber(1)!) - 1]?.guid ?? 0n;
    return 0;
  });
  fn("GetRaidRosterSelection", (vm) => { vm.pushNumber(selection === 0n ? 0 : raidIndex(selection) + 1); return 1; });

  // GetRaidRosterInfo(index) (0x573690): name, rank, subgroup, level, class, fileName, zone, online,
  // isDead, role ("MAINTANK" / "MAINASSIST"), isML, and the roles (tank, healer, damage); out of the
  // roster nil, 0, 1, 1 and nils. Offline: zone PLAYER_OFFLINE, online nil.
  fn("GetRaidRosterInfo", (vm) => {
    if (vm.type(1) !== LuaType.Number) return vm.raise("Usage: GetRaidRosterInfo(index)");
    const g = group();
    const member = g?.raid[Math.round(vm.toNumber(1)!) - 1];
    if (!g || !member) {
      vm.pushNil(); vm.pushNumber(0); vm.pushNumber(1); vm.pushNumber(1);
      for (let i = 0; i < 10; i++) vm.pushNil();
      return 14;
    }
    const unit: UnitState | undefined = member.guid === player() ? world.player : world.resolveUnit?.(member.guid);
    const stats = g.stats.get(member.guid);
    vm.pushString(member.name);
    vm.pushNumber(rank(member.guid));
    vm.pushNumber(member.subgroup + 1);
    vm.pushNumber(unit?.level ?? stats?.level ?? 0);
    const classId = unit?.classId ?? 0;
    if (classId > 0) { vm.push(characters.className(classId, unit?.gender ?? 0)); vm.push(characters.classFile(classId)); }
    else { vm.pushNil(); vm.pushNil(); }
    const online = member.guid === player() || member.online;
    const visible = member.guid === player() || host.visible(member.guid);
    if (!online) { vm.push(runtime.globalString("PLAYER_OFFLINE")); vm.pushNil(); }
    else {
      const zone = visible ? host.zone() : stats?.zone;
      vm.push(zone === undefined ? undefined : characters.zoneName(zone));
      vm.pushNumber(1);
    }
    const dead = visible && online ? (unit?.health ?? 1) <= 0 : stats?.status !== undefined && (stats.status & 1) !== 0 && (stats.status & 4) !== 0;
    vm.push(dead ? 1 : undefined);
    vm.push(member.flags & MEMBER_FLAG.mainTank ? "MAINTANK" : member.flags & MEMBER_FLAG.mainAssist ? "MAINASSIST" : undefined);
    vm.push(g.lootMethod === 2 && g.looter === member.guid ? 1 : undefined);
    vm.push(member.roles & 2 ? 1 : undefined);
    vm.push(member.roles & 4 ? 1 : undefined);
    vm.push(member.roles & 8 ? 1 : undefined);
    return 14;
  });

  // UnitClassBase(unit) (0x610040): the class's plain name (not by gender) and its file name; nils for
  // a unit the client does not know. A member out of sight: the class from the name query.
  fn("UnitClassBase", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: UnitClassBase("unit")');
    const unit = world.unit(vm.toString(1) ?? "");
    const classId = unit?.classId ?? 0;
    vm.push(classId > 0 ? characters.classBaseName(classId) : undefined);
    vm.push(classId > 0 ? characters.classFile(classId) : undefined);
    return 2;
  });

  // SetRaidTarget(unit, index) (0x574ab0): a group member, or a unit in sight (else ERR_GENERIC_NO_TARGET);
  // not another player the player cannot assist (ERR_INVALID_RAID_TARGET).
  fn("SetRaidTarget", (vm) => {
    const isText = vm.type(1) === LuaType.String || vm.type(1) === LuaType.Number;
    if (!isText || vm.type(2) !== LuaType.Number) return vm.raise("Usage: SetRaidTarget(unit, index)");
    const g = group();
    const guid = guidAt(vm, 1);
    if (!g || guid === undefined || guid === 0n) return 0;
    const index = Math.round(vm.toNumber(2)!);
    const member = guid === player() || g.raid.some((each) => each.guid === guid) || g.party.includes(guid);
    if (index >= 1 && index <= 8 && !member) {
      if (!host.visible(guid)) { g.message(MESSAGE.GENERIC_NO_TARGET); return 0; }
      if (host.isPlayer(guid) && !host.canAssist(guid)) { g.message(MESSAGE.INVALID_RAID_TARGET); return 0; }
    }
    g.setRaidTarget(guid, index);
    return 0;
  });
  // GetRaidTargetIndex(unit) (0x572ab0): the unit's icon 1-8, or nil.
  fn("GetRaidTargetIndex", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise("Usage: GetRaidTargetIndex(unit)");
    const guid = guidAt(vm, 1);
    const icon = guid === undefined ? 8 : (group()?.iconOf(guid) ?? 8);
    vm.push(icon < 8 ? icon + 1 : undefined);
    return 1;
  });

  // The ready check (Group.ts): DoReadyCheck (0x5740b0), ConfirmReadyCheck(isReady) (0x5740c0),
  // GetReadyCheckStatus(unit) (0x574180), GetReadyCheckTimeLeft (0x572c80: whole seconds, 0 outside
  // a group or a check).
  fn("DoReadyCheck", () => { group()?.doReadyCheck(host.now()); return 0; });
  fn("ConfirmReadyCheck", (vm) => { group()?.confirmReadyCheck(vm.toBoolean(1), host.now()); return 0; });
  fn("GetReadyCheckStatus", (vm) => {
    const guid = guidAt(vm, 1);
    vm.push(guid === undefined ? undefined : group()?.readyCheckStatus(guid, host.now()));
    return 1;
  });
  fn("GetReadyCheckTimeLeft", (vm) => {
    const g = group();
    const ends = g?.readyCheck?.ends ?? 0;
    const left = g?.inGroup && ends > host.now() ? Math.floor((ends - host.now()) / 1000) : 0;
    vm.pushNumber(left);
    return 1;
  });

  // A member by unit token or name (the client's FUN_00520190 over the group).
  const memberGuid = (which: string): bigint | undefined => {
    const g = group();
    const byToken = world.guidOf(which);
    if (byToken !== undefined) return byToken === player() || g?.member(byToken) ? byToken : undefined;
    const lower = which.toLowerCase();
    if (lower === world.player.name.toLowerCase()) return player();
    return g?.members.find((each) => each.name.toLowerCase() === lower)?.guid;
  };
  const isOfficer = () => group()?.leader === player() || rank(player()) > 0;

  // SetRaidSubgroup(index, subgroup) (0x573b50): moves raid member `index` to group 1-8 (by name).
  fn("SetRaidSubgroup", (vm) => {
    if (vm.type(1) !== LuaType.Number || vm.type(2) !== LuaType.Number) return vm.raise("Usage: SetRaidSubgroup(index, subgroup)");
    // A protected action (CanPerformAction 11, 0x5191C0): not from add-on code in combat.
    if (!runtime.protectedActions.canPerform(11, "SetRaidSubgroup")) return 0;
    const subgroup = Math.round(vm.toNumber(2)!) - 1;
    if (subgroup < 0 || subgroup >= 8) return vm.raise("Usage: SetRaidSubgroup(index, subgroup)");
    const member = group()?.raid[Math.round(vm.toNumber(1)!) - 1];
    if (member && member.subgroup !== subgroup) group()!.moveToSubgroup(member.name, subgroup);
    return 0;
  });
  // SwapRaidSubgroup(index1, index2) (0x573c90): two raid members of different groups trade places.
  fn("SwapRaidSubgroup", (vm) => {
    if (vm.type(1) !== LuaType.Number || vm.type(2) !== LuaType.Number) return vm.raise("Usage: SwapRaidSubgroup(index1, index2)");
    if (!runtime.protectedActions.canPerform(11, "SwapRaidSubgroup")) return 0;
    const raid = group()?.raid ?? [];
    const [first, second] = [raid[Math.round(vm.toNumber(1)!) - 1], raid[Math.round(vm.toNumber(2)!) - 1]];
    if (first && second && first.subgroup !== second.subgroup) group()!.swapSubgroups(first.name, second.name);
    return 0;
  });
  // PromoteToAssistant(name) / DemoteAssistant(name) (0x573ef0, 0x573fd0).
  for (const [name, on] of [["PromoteToAssistant", true], ["DemoteAssistant", false]] as const) {
    fn(name, (vm) => {
      if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise(`Usage: ${name}(name)`);
      const guid = memberGuid(vm.toString(1) ?? "");
      if (guid !== undefined && guid !== 0n) group()?.setAssistant(guid, on);
      return 0;
    });
  }
  // SetLootMethod("method"[, master]) (0x52dc20): in a group (ERR_NOT_IN_GROUP), by its leader
  // (ERR_NOT_LEADER); "master" needs a member's name (ERR_SPECIFY_MASTER_LOOTER, else
  // ERR_TARGET_NOT_IN_GROUP_S).
  fn("SetLootMethod", (vm) => {
    const g = group();
    if (!g?.inGroup) { g?.message(MESSAGE.NOT_IN_GROUP); return 0; }
    if (g.leader !== player()) { g.message(MESSAGE.NOT_LEADER); return 0; }
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: SetLootMethod("method" [,master])');
    const method = LOOT_METHODS.indexOf((vm.toString(1) ?? "").toLowerCase());
    if (method < 0) return vm.raise("Invalid loot method");
    let looter = 0n;
    if (method === 2) {
      const name = vm.type(2) === LuaType.String || vm.type(2) === LuaType.Number ? vm.toString(2) ?? "" : "";
      if (name === "") { g.message(MESSAGE.SPECIFY_MASTER_LOOTER); return 0; }
      const guid = memberGuid(name);
      if (guid === undefined) { g.message(MESSAGE.TARGET_NOT_IN_GROUP_S, name); return 0; }
      looter = guid;
    }
    g.setLoot(method, looter, g.lootThreshold);
    return 0;
  });
  // SetLootThreshold(threshold) (0x52de60): 2-6, the leader's.
  fn("SetLootThreshold", (vm) => {
    const g = group();
    if (!g?.inGroup) { g?.message(MESSAGE.NOT_IN_GROUP); return 0; }
    if (g.leader !== player()) { g.message(MESSAGE.NOT_LEADER); return 0; }
    if (vm.type(1) !== LuaType.Number) return vm.raise("Usage: SetLooThreshold(threshold)");
    const threshold = Math.trunc(vm.toNumber(1)!);
    if (threshold < 2 || threshold > 6) return vm.raise("SetLootThreshold(): threshold must be between 2 and 6");
    g.setLoot(g.lootMethod, g.looter, threshold);
    return 0;
  });
  // SetPartyAssignment / ClearPartyAssignment("MAINTANK" | "MAINASSIST"[, member]) (0x52e1b0,
  // 0x52df40): by the leader or an officer; GetPartyAssignment(assignment[, member]) (0x52cf60): the
  // member (the player without one) has it.
  const assignment = (vm: Lua, function_: string): 0 | 1 | undefined => {
    const which = (vm.toString(1) ?? "").toUpperCase();
    if (which === "MAINTANK") return 0;
    if (which === "MAINASSIST") return 1;
    vm.raise(function_ === "GetPartyAssignment" ? "GetPartyAssignment(): Invalid party assignment" : "Invalid Party assignment");
    return undefined;
  };
  for (const [name, on] of [["SetPartyAssignment", true], ["ClearPartyAssignment", false]] as const) {
    fn(name, (vm) => {
      const g = group();
      if (!g?.inGroup) { g?.message(MESSAGE.NOT_IN_GROUP); return 0; }
      if (!isOfficer()) { g.message(MESSAGE.NOT_LEADER); return 0; }
      if (vm.type(1) !== LuaType.String) return vm.raise(`Usage: ${name}("assignment" [,"raidmember"] [,exactMatch])`);
      const kind = assignment(vm, name);
      if (kind === undefined) return 0;
      const guid = vm.type(2) === LuaType.String ? memberGuid(vm.toString(2) ?? "") : 0n;
      if (guid === undefined) { g.message(MESSAGE.GENERIC_NO_TARGET); return 0; }
      g.assign(kind, guid, on);
      return 0;
    });
  }
  fn("GetPartyAssignment", (vm) => {
    if (vm.type(1) !== LuaType.String) return vm.raise('Usage: GetPartyAssignment("assignment" [,"raidmember"] [,exactMatch])');
    const kind = assignment(vm, "GetPartyAssignment");
    if (kind === undefined) return 0;
    const guid = vm.type(2) === LuaType.String ? memberGuid(vm.toString(2) ?? "") : player();
    const g = group();
    const flags = guid === undefined || !g ? 0 : guid === player() ? g.flags : g.member(guid)?.flags ?? 0;
    return flag(vm, (flags & (kind === 0 ? MEMBER_FLAG.mainTank : MEMBER_FLAG.mainAssist)) !== 0);
  });

  // GetLootMethod (0x52cd90): the method's name, the master looter's party index (0 the player)
  // and raid index, or nil.
  fn("GetLootMethod", (vm) => {
    const g = group();
    vm.pushString(LOOT_METHODS[g?.lootMethod ?? 3] ?? "ERROR!");
    const looter = g?.looter ?? 0n;
    let partyIndex: number | undefined;
    if (looter !== 0n) {
      const slot = g?.party.indexOf(looter) ?? -1;
      partyIndex = looter === player() ? 0 : slot >= 0 ? slot + 1 : undefined;
    }
    vm.push(partyIndex);
    const raid = looter === 0n ? -1 : raidIndex(looter);
    vm.push(raid >= 0 ? raid + 1 : undefined);
    return 3;
  });
  // GetLootThreshold (0x52c2a0).
  fn("GetLootThreshold", (vm) => { vm.pushNumber(group()?.lootThreshold ?? 2); return 1; });

  // InviteUnit(name) (0x51a6e0): a name of at most 48 bytes ("Name too long"), roles from arguments 2-4.
  fn("InviteUnit", (vm) => {
    const name = vm.toString(1);
    if (!name) return 0;
    if (new TextEncoder().encode(name).length > 0x30) return vm.raise("Name too long");
    const roles = (vm.toBoolean(2) ? 2 : 0) | (vm.toBoolean(3) ? 4 : 0) | (vm.toBoolean(4) ? 8 : 0);
    group()?.invite(name, roles);
    return 0;
  });
  // UninviteUnit(unit[, reason]) (0x51a7a0): a unit token or a member's name.
  fn("UninviteUnit", (vm) => {
    const g = group();
    const which = vm.toString(1) ?? "";
    const guid = world.guidOf(which) ?? g?.members.find((each) => each.name.toLowerCase() === which.toLowerCase())?.guid;
    if (g && guid !== undefined) g.uninvite(guid, vm.toString(2) ?? "");
    return 0;
  });
  // AcceptGroup (0x51ab20), DeclineGroup (0x51aba0), LeaveParty (0x52d990).
  fn("AcceptGroup", (vm) => { group()?.accept((vm.toBoolean(1) ? 2 : 0) | (vm.toBoolean(2) ? 4 : 0) | (vm.toBoolean(3) ? 8 : 0)); return 0; });
  fn("DeclineGroup", () => { group()?.decline(); return 0; });
  fn("LeaveParty", () => { group()?.leave(); return 0; });
  // ConvertToRaid (0x574a00).
  fn("ConvertToRaid", () => { group()?.convertToRaid(host.level()); return 0; });
  // PromoteToLeader(name) (0x573e10): a unit token or a member's name.
  fn("PromoteToLeader", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise("Usage: PromoteToLeader(name)");
    const g = group();
    const which = vm.toString(1) ?? "";
    const guid = world.guidOf(which) ?? g?.members.find((each) => each.name.toLowerCase() === which.toLowerCase())?.guid;
    if (g && guid !== undefined && guid !== 0n) g.promote(guid);
    return 0;
  });
}
