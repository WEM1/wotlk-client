// The C functions Wow.exe gives FrameXML (3.3.5a) in the world, on top of the ones both interfaces
// share (src/client/CommonApi.ts).
//
// Answers come from the world state (src/world/WorldState.ts: the player and what the server has
// told), the client's tables (DBCs and Wow.exe constants) and the client's own Lua constants. Where a
// part of the game is not running for this character (no group, no queue, no pet, no instance), the
// answer is that empty state, as the native client gives it to a fresh character. Functions whose
// effect does not exist in Milestone 1 are listed in WORLD_NOT_IN_M1.

import { BUILD, CLIENT_EXPANSION_LEVEL, installCommonApi, type CommonHost } from "../client/CommonApi.ts";
import type { CharacterTables } from "../data/CharacterTables.ts";
import { itemQualityColor, type WorldTables } from "../data/WorldTables.ts";
import { LuaType, type Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { Frame } from "../ui/objects.ts";
import { CHAT_MESSAGE_TYPES, OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { UnitState, WorldState } from "./WorldState.ts";
import { ChatWindows, chatDefaults, installChatWindowApi } from "./ChatWindows.ts";
import { CombatLog } from "./CombatLog.ts";
import type { Chat } from "./Chat.ts";
import type { Spells } from "./Spells.ts";
import type { Channels } from "./Channels.ts";
import type { Items } from "./Items.ts";
import type { ItemCache } from "./ItemCache.ts";
import type { Inventory } from "./Inventory.ts";
import type { ItemCursor } from "./ItemCursor.ts";
import type { Casting } from "./Casting.ts";
import { installCastApi } from "./CastApi.ts";
import { installItemApi } from "./ItemApi.ts";
import { installSkillApi } from "./SkillApi.ts";
import { installSpellApi } from "./SpellApi.ts";
import { installStatsApi } from "./StatsApi.ts";
import type { EngineTables } from "../gateway/EngineTables.ts";

export interface WorldHost extends CommonHost {
  readonly world: WorldState;
  readonly characters: CharacterTables;
  readonly tables: WorldTables;
  /** The world session's last measured round trip in milliseconds. */
  latency(): number;
  /** Wow.exe's chat tables (default chat type colors and chat window groups). */
  readonly engine: EngineTables;
  readonly chat: Chat;
  readonly spells: Spells;
  readonly channels: Channels;
  readonly items: Items;
  readonly itemCache: ItemCache;
  readonly inventory: Inventory;
  readonly cursor: ItemCursor;
  readonly casting: Casting;
  /** Sends a world packet (title choice and other requests without a module of their own). */
  send(opcode: number, payload: Uint8Array): void;
}

/** What each runtime's world API does when the character enters the world (see worldStart). */
const STARTS = new WeakMap<UiRuntime, () => void>();

/**
 * The events the engine fires once the world interface is loaded: saved settings, the chat colors,
 * the chat windows (applied by FloatingChatFrame_Update), login, entering the world.
 */
export function worldStart(runtime: UiRuntime): void {
  const start = STARTS.get(runtime);
  if (!start) throw new Error("installWorldApi was not called for this runtime");
  start();
}

/** Tank, healer, damage per class file name (the 3.3.5 dungeon finder's roles). */
const CLASS_ROLES: Readonly<Record<string, readonly [boolean, boolean, boolean]>> = {
  WARRIOR: [true, false, true], PALADIN: [true, true, true], HUNTER: [false, false, true], ROGUE: [false, false, true],
  PRIEST: [false, true, true], DEATHKNIGHT: [true, false, true], SHAMAN: [false, true, true], MAGE: [false, false, true],
  WARLOCK: [false, false, true], DRUID: [true, true, true],
};

/** Engine actions of game systems outside Milestone 1, named directly by FrameXML handlers. */
export const WORLD_ACTIONS_NOT_IN_M1 = Object.freeze([
  "AcceptTrade", "CancelTrade", "GuildRoster", "QueryGuildEventLog", "LeaveBattlefield", "RequestBattlefieldScoreData",
  "VehicleAimUpStart", "VehicleAimUpStop", "VehicleAimDownStart", "VehicleAimDownStop", "SignPetition", "OfferPetition",
  "TurnInGuildCharter", "ConvertToRaid", "RefreshLFGList", "CancelSkillUps", "DropCursorMoney", "SetupFullscreenScale",
]);

/** World functions whose effect does not exist in Milestone 1 (no sound, no 3D, no voice chat). */
export const WORLD_NOT_IN_M1 = Object.freeze([
  "PlayMusic", "StopMusic", "VoiceChat_StopPlayingLoopbackSound", "SetPortraitTexture",
  // The world map's and minimap's drawing (Milestone 2).
  "SetMapToCurrentZone", "SetMapZoom", "UpdateMapHighlight",
]);

export function installWorldApi(runtime: UiRuntime, host: WorldHost): void {
  installCommonApi(runtime, host);
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const nothing = () => 0;
  const nil = (vm: Lua) => { vm.pushNil(); return 1; };
  const zero = (vm: Lua) => { vm.pushNumber(0); return 1; };
  const yes = (vm: Lua) => { vm.pushNumber(1); return 1; };
  const flag = (vm: Lua, value: boolean) => { vm.push(value ? 1 : undefined); return 1; };
  const { world, characters, tables, cvars } = host;
  const firstWindowGroups = host.engine.chatGroups.filter((group) => group.inFirstWindow).map((group) => group.name);
  const chatWindows = new ChatWindows(() => ({ ...chatDefaults(runtime), firstWindowGroups, firstWindowChannels: host.channels.startingChannels() }));
  // Chat type colors: Wow.exe's defaults until ChangeChatColor changes one.
  const defaultColors = new Map(host.engine.chatTypes.map((type) => [type.name, { r: type.r, g: type.g, b: type.b }]));
  const chatColors = new Map(defaultColors);
  const fireColor = (name: string) => {
    const color = chatColors.get(name);
    if (color) runtime.fireEvent("UPDATE_CHAT_COLOR", name, color.r, color.g, color.b);
  };
  STARTS.set(runtime, () => {
    // Numbered channels (CHANNEL1 … MAX_WOW_CHAT_CHANNELS) have no entry of their own in Wow.exe's
    // table; each starts with the CHANNEL color (1, 0.75, 0.75), General's pink in the native client.
    const channel = defaultColors.get("CHANNEL");
    runtime.lua.getGlobal("MAX_WOW_CHAT_CHANNELS");
    const channels = runtime.lua.toNumber(-1) ?? 0;
    runtime.lua.pop(1);
    for (let number = 1; channel && number <= channels; number++) {
      if (!defaultColors.has(`CHANNEL${number}`)) defaultColors.set(`CHANNEL${number}`, channel);
      if (!chatColors.has(`CHANNEL${number}`)) chatColors.set(`CHANNEL${number}`, channel);
    }
    runtime.fireEvent("VARIABLES_LOADED");
    runtime.fireEvent("UPDATE_BINDINGS");
    for (const name of chatColors.keys()) fireColor(name);
    for (const event of ["UPDATE_CHAT_WINDOWS", "UPDATE_FLOATING_CHAT_WINDOWS", "PLAYER_LOGIN", "PLAYER_ENTERING_WORLD"]) runtime.fireEvent(event);
  });
  fn("ChangeChatColor", (vm) => {
    const name = vm.argString(1).toUpperCase();
    chatColors.set(name, { r: vm.toNumber(2) ?? 1, g: vm.toNumber(3) ?? 1, b: vm.toNumber(4) ?? 1 });
    fireColor(name);
    return 0;
  });
  fn("ResetChatColors", () => {
    for (const [name, color] of defaultColors) chatColors.set(name, color);
    for (const name of chatColors.keys()) fireColor(name);
    return 0;
  });
  // SendChatMessage(text, type, language, target): the language by name (nil: the race's own).
  fn("SendChatMessage", (vm) => {
    const languageName = vm.toString(3);
    const language = (languageName ? tables.languageId(languageName) : undefined) ?? characters.raceLanguage(world.player.race) ?? 0;
    let target = vm.isNoneOrNil(4) ? undefined : vm.toString(4);
    // A channel is named by its number (ChatEdit sends "1" for /1); the server wants the channel's name.
    if ((vm.toString(2) ?? "").toUpperCase() === "CHANNEL" && target !== undefined && /^\d+$/.test(target)) {
      const channel = host.channels.byNumber(Number(target));
      if (!channel) return 0;
      target = channel.name;
    }
    try {
      host.chat.send(vm.argString(1), vm.toString(2) ?? "SAY", language, target);
    } catch (error) {
      return vm.raise(error instanceof Error ? error.message : String(error));
    }
    return 0;
  });

  for (const name of WORLD_NOT_IN_M1) fn(name, nothing);

  // ------------------------------------------------------------------ build and account
  fn("GetBuildInfo", (vm) => {
    vm.pushString(BUILD.version); vm.pushString(BUILD.build); vm.pushString(BUILD.date); vm.pushNumber(BUILD.tocVersion);
    return 4;
  });
  fn("GetExpansionLevel", (vm) => { vm.pushNumber(CLIENT_EXPANSION_LEVEL); return 1; });
  fn("GetAccountExpansionLevel", (vm) => { vm.pushNumber(CLIENT_EXPANSION_LEVEL); return 1; });
  // The selected locale is the only one this client has loaded.
  fn("GetExistingLocales", (vm) => { vm.pushString(host.locale); return 1; });
  // Saved variables are kept by the browser session; there is nothing to register with an engine.
  fn("RegisterForSave", nothing);
  fn("RegisterForSavePerCharacter", nothing);
  // Battle.net features do not exist on an AzerothCore realm.
  fn("BNFeaturesEnabled", nil);
  fn("BNFeaturesEnabledAndConnected", nil);
  fn("BNConnected", nil);
  fn("BNGetMaxPlayersInConversation", zero);
  fn("BNGetNumFriends", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("BNGetNumFriendInvites", zero);
  fn("BNGetNumBlocked", zero);
  fn("BNGetNumBlockedToons", zero);
  fn("BNGetInfo", nil);

  // ------------------------------------------------------------------ client tables
  fn("GetItemQualityColor", (vm) => {
    const color = itemQualityColor(vm.toNumber(1) ?? 1);
    vm.pushNumber(color.r); vm.pushNumber(color.g); vm.pushNumber(color.b); vm.pushString(color.hex);
    return 4;
  });
  // FillLocalizedClassList(table, female): class file name → this locale's class name.
  fn("FillLocalizedClassList", (vm) => {
    if (vm.type(1) !== LuaType.Table) vm.raise("Usage: FillLocalizedClassList(classTable[, isFemale])");
    for (const entry of characters.classes(vm.toBoolean(2) ? 1 : 0)) {
      vm.pushString(entry.name);
      vm.setField(1, entry.file);
    }
    vm.pushValue(1);
    return 1;
  });
  fn("GetInventorySlotInfo", (vm) => {
    const slot = tables.inventorySlot(vm.argString(1));
    if (!slot) return vm.raise(`Invalid inventory slot in GetInventorySlotInfo: ${vm.argString(1)}`);
    vm.pushNumber(slot.slot);
    vm.pushString(slot.emptyTexture);
    // Only the ranged slot can hold a relic (paladins, druids, shamans, death knights).
    vm.push(slot.slot === 18 ? 1 : undefined);
    return 3;
  });

  // ------------------------------------------------------------------ units
  const unitAt = (vm: Lua, index: number): UnitState | undefined => {
    const token = vm.toString(index);
    return token ? world.unit(token) : undefined;
  };
  fn("UnitExists", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  fn("UnitIsPlayer", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  fn("UnitPlayerControlled", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  fn("UnitIsUnit", (vm) => {
    const a = unitAt(vm, 1);
    return flag(vm, a !== undefined && a === unitAt(vm, 2));
  });
  fn("UnitGUID", (vm) => {
    const unit = unitAt(vm, 1);
    vm.push(unit ? `0x${unit.guid.toString(16).toUpperCase().padStart(16, "0")}` : undefined);
    return 1;
  });
  fn("UnitName", (vm) => {
    const unit = unitAt(vm, 1);
    if (!unit) return 0;
    vm.pushString(unit.name);
    vm.pushNil(); // the realm: same realm
    return 2;
  });
  fn("UnitLevel", (vm) => { vm.pushNumber(unitAt(vm, 1)?.level ?? 0); return 1; });
  fn("UnitSex", (vm) => {
    const unit = unitAt(vm, 1);
    // 1 unknown, 2 male, 3 female.
    vm.pushNumber(!unit ? 1 : unit.gender === 1 ? 3 : 2);
    return 1;
  });
  fn("UnitClass", (vm) => {
    const unit = unitAt(vm, 1);
    if (!unit) return 0;
    vm.push(characters.className(unit.classId, unit.gender));
    vm.push(characters.classFile(unit.classId));
    vm.pushNumber(unit.classId);
    return 3;
  });
  fn("UnitRace", (vm) => {
    const unit = unitAt(vm, 1);
    if (!unit) return 0;
    vm.push(characters.raceName(unit.race, unit.gender));
    vm.push(characters.raceFile(unit.race));
    return 2;
  });
  fn("UnitFactionGroup", (vm) => {
    const unit = unitAt(vm, 1);
    const side = unit ? characters.raceSide(unit.race) : undefined;
    if (side === undefined) return 0;
    // The engine's faction tokens are the client's PLAYER_FACTION_GROUP (Constants.lua: 0 Horde, 1 Alliance);
    // the names shown are FACTION_HORDE / FACTION_ALLIANCE.
    let english: string | undefined;
    if (vm.getGlobal("PLAYER_FACTION_GROUP") === LuaType.Table) {
      vm.rawGetI(-1, side === 0 ? 1 : 0);
      english = vm.toString(-1);
      vm.pop(1);
    }
    vm.pop(1);
    vm.push(english);
    vm.push(runtime.globalString(side === 0 ? "FACTION_ALLIANCE" : "FACTION_HORDE"));
    return 2;
  });
  // Health and power: unknown (0) until the server's values for the unit arrive.
  fn("UnitHealth", (vm) => { vm.pushNumber(unitAt(vm, 1)?.health ?? 0); return 1; });
  fn("UnitHealthMax", (vm) => { vm.pushNumber(unitAt(vm, 1)?.maxHealth ?? 0); return 1; });
  /** The server's power type for the unit; before it has said, the class's own (ChrClasses). */
  const unitPowerType = (unit: UnitState) => unit.powerType ?? characters.classPowerType(unit.classId) ?? 0;
  const powerType = (vm: Lua, unit: UnitState | undefined) => vm.toNumber(2) ?? (unit ? unitPowerType(unit) : 0);
  // Rage and runic power are kept in tenths (the server's 1000 is the interface's 100), as the
  // native client shows them.
  const shownPower = (type: number, value: number | undefined) => Math.floor((value ?? 0) / (type === 1 || type === 6 ? 10 : 1));
  fn("UnitPower", (vm) => { const unit = unitAt(vm, 1); const type = powerType(vm, unit); vm.pushNumber(shownPower(type, unit?.power.get(type))); return 1; });
  fn("UnitPowerMax", (vm) => { const unit = unitAt(vm, 1); const type = powerType(vm, unit); vm.pushNumber(shownPower(type, unit?.maxPower.get(type))); return 1; });
  fn("UnitMana", (vm) => { vm.pushNumber(unitAt(vm, 1)?.power.get(0) ?? 0); return 1; });
  fn("UnitManaMax", (vm) => { vm.pushNumber(unitAt(vm, 1)?.maxPower.get(0) ?? 0); return 1; });
  // Index and token (MANA, RAGE, FOCUS, ENERGY, …, from the client's own power type names in Constants.lua).
  fn("UnitPowerType", (vm) => {
    const unit = unitAt(vm, 1);
    const type = unit ? unitPowerType(unit) : 0;
    vm.pushNumber(type);
    return 1;
  });
  fn("UnitXP", (vm) => { vm.pushNumber(unitAt(vm, 1) === world.player ? world.player.xp ?? 0 : 0); return 1; });
  fn("UnitXPMax", (vm) => { vm.pushNumber(unitAt(vm, 1) === world.player ? world.player.nextLevelXp ?? 0 : 0); return 1; });
  fn("GetXPExhaustion", (vm) => { vm.push(world.player.restedXp || undefined); return 1; });
  fn("GetRestState", (vm) => { vm.pushNumber(world.player.restedXp ? 1 : 2); return 1; });
  fn("UnitIsDead", (vm) => flag(vm, unitAt(vm, 1)?.health === 0 && unitAt(vm, 1)?.maxHealth !== undefined));
  fn("UnitIsGhost", nil);
  fn("UnitIsDeadOrGhost", (vm) => flag(vm, unitAt(vm, 1)?.health === 0 && unitAt(vm, 1)?.maxHealth !== undefined));
  fn("UnitIsConnected", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  fn("UnitAffectingCombat", nil);
  fn("UnitIsPVP", nil);
  fn("UnitIsPVPFreeForAll", nil);
  fn("UnitIsPVPSanctuary", nil);
  fn("UnitIsAFK", nil);
  fn("UnitIsDND", nil);
  fn("UnitIsCharmed", nil);
  fn("UnitIsPossessed", nil);
  fn("UnitInVehicle", nil);
  fn("UnitHasVehicleUI", nil);
  fn("UnitUsingVehicle", nil);
  fn("UnitControllingVehicle", nil);
  fn("UnitInParty", (vm) => flag(vm, unitAt(vm, 1) === world.player));
  fn("UnitInRaid", nil);
  fn("UnitIsPartyLeader", nil);
  fn("UnitIsRaidOfficer", nil);
  fn("UnitBuff", nothing);
  fn("UnitDebuff", nothing);
  fn("UnitAura", nothing);
  fn("UnitThreatSituation", nil);
  fn("UnitDetailedThreatSituation", nothing);
  fn("UnitCanAttack", nil);
  fn("UnitCanAssist", (vm) => flag(vm, unitAt(vm, 1) !== undefined && unitAt(vm, 2) !== undefined));
  fn("UnitCanCooperate", (vm) => flag(vm, unitAt(vm, 1) !== undefined && unitAt(vm, 2) !== undefined));
  fn("UnitIsEnemy", nil);
  fn("UnitIsFriend", (vm) => flag(vm, unitAt(vm, 1) !== undefined && unitAt(vm, 2) !== undefined));
  fn("UnitReaction", nil);
  fn("UnitClassification", (vm) => { vm.push(unitAt(vm, 1) ? "normal" : undefined); return 1; });
  fn("UnitCreatureType", nil);
  fn("UnitIsTapped", nil);
  fn("UnitIsTappedByPlayer", nil);
  fn("UnitIsTrivial", nil);
  fn("UnitIsVisible", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  fn("UnitOnTaxi", nil);
  fn("UnitIsCorpse", nil);
  fn("UnitPVPName", (vm) => { vm.push(unitAt(vm, 1)?.name); return 1; });
  fn("UnitPVPRank", zero);
  fn("UnitCharacterPoints", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetUnitName", (vm) => { vm.push(unitAt(vm, 1)?.name); return 1; });
  fn("IsResting", (vm) => flag(vm, Boolean(world.player.restedXp)));
  fn("GetComboPoints", zero);
  fn("IsPossessBarVisible", nil);
  fn("HasVehicleActionBar", nil);
  fn("VehicleExit", nothing);

  // ------------------------------------------------------------------ the cursor
  // The page uses the system cursor (VideoCaps hardwareCursor); the client's cursor images
  // (Interface\Cursor) are not drawn yet, so SetCursor and ResetCursor change nothing.
  fn("SetCursor", nothing);
  fn("ResetCursor", nothing);
  // Repair mode is a merchant's; there are no merchants yet.
  fn("InRepairMode", nil);

  // ------------------------------------------------------------------ the player's things
  fn("GetMoney", (vm) => { vm.pushNumber(world.player.money ?? 0); return 1; });
  // Titles, by bit index (CharTitles.dbc): PLAYER__FIELD_KNOWN_TITLES holds one bit per title,
  // PLAYER_CHOSEN_TITLE the chosen one (0: none). GetTitleName gives the title without the name's
  // place holder (FrameXML trims what is left).
  const titles = tables.titles();
  const titleKnown = (bit: number) => ((world.player.fields.get(F.PLAYER__FIELD_KNOWN_TITLES + (bit >> 5)) ?? 0) >>> (bit & 31)) & 1;
  fn("GetNumTitles", (vm) => { vm.pushNumber(Math.max(0, ...titles.keys())); return 1; });
  fn("IsTitleKnown", (vm) => { vm.pushNumber(titleKnown(vm.toNumber(1) ?? 0)); return 1; });
  fn("GetCurrentTitle", (vm) => { vm.pushNumber(world.player.fields.get(F.PLAYER_CHOSEN_TITLE) ?? 0); return 1; });
  fn("GetTitleName", (vm) => {
    const title = titles.get(vm.toNumber(1) ?? 0);
    if (!title) return 0;
    const name = world.player.gender === 1 && title.femaleName ? title.femaleName : title.name;
    vm.pushString(name.replace("%s", ""));
    return 1;
  });
  // CMSG_SET_TITLE: the bit index, -1 for none (AzerothCore's HandleSetTitleOpcode).
  fn("SetCurrentTitle", (vm) => { host.send(OPCODES.CMSG_SET_TITLE, new PacketWriter().i32(vm.toNumber(1) ?? -1).toUint8Array()); return 0; });
  // Equipped items (inventory slots 1–19) by their client-side record; bags and the bank are not here yet.
  const isPlayerUnit = (vm: Lua) => (vm.toString(1) ?? "").toLowerCase() === "player";
  fn("GetInventoryItemTexture", (vm) => {
    vm.push(isPlayerUnit(vm) ? host.items.equippedRecord(vm.toNumber(2) ?? 0)?.icon || undefined : undefined);
    return 1;
  });
  fn("GetInventoryItemID", (vm) => { vm.push(isPlayerUnit(vm) ? host.items.equipped(vm.toNumber(2) ?? 0) : undefined); return 1; });
  fn("GetInventoryAlertStatus", zero);
  fn("GetWeaponEnchantInfo", nothing);
  fn("GetNumShapeshiftForms", zero);
  fn("GetShapeshiftFormInfo", nothing);
  fn("GetShapeshiftForm", zero);
  fn("GetBonusBarOffset", zero);
  fn("GetNumCompanions", zero);
  fn("GetCompanionInfo", nothing);
  fn("HasPetUI", nil);
  fn("HasPetSpells", nil);
  fn("PetHasActionBar", nil);
  fn("GetPetActionInfo", nothing);
  fn("GetPetActionCooldown", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; });
  fn("GetPetActionsUsable", nil);
  fn("GetPetHappiness", nil);
  fn("GetNumTrackingTypes", zero);
  fn("GetTrackingInfo", nothing);
  fn("GetTrackingTexture", nil);
  fn("GetGuildInfo", nothing);
  fn("IsInGuild", nil);
  fn("GetNumTalentTabs", zero);
  fn("GetNumTalentGroups", yes);
  fn("GetActiveTalentGroup", yes);
  fn("GetUnspentTalentPoints", zero);
  fn("GetNumQuestLogEntries", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetNumQuestWatches", zero);
  // There is no quest log or achievement tracking yet: no timed quests, no tracked achievements,
  // nothing to sort, no quests on the map.
  fn("GetQuestTimers", nothing);
  // The stable (PetStable.lua runs on UNIT_PET): no pet and no stable list, which the server sends
  // only at a stable master (SMSG_PET_STABLE_LIST). -1 is "none selected".
  fn("GetSelectedStablePet", (vm) => { vm.pushNumber(-1); return 1; });
  fn("GetPetIcon", nil);
  fn("GetStablePetInfo", nothing);
  fn("GetStablePetFoodTypes", nothing);
  fn("GetNumStableSlots", zero);
  fn("GetNumStablePets", zero);
  fn("GetNextStableSlotCost", zero);
  fn("IsAtStableMaster", nil);
  fn("ClickStablePet", nothing);
  fn("SetPetStablePaperdoll", nothing);
  fn("GetPetFoodTypes", nothing);
  fn("GetPetTalentTree", nil);
  fn("UnitCreatureFamily", nil);
  fn("GetTrackedAchievements", nothing);
  fn("SortQuestWatches", nothing);
  fn("QuestMapUpdateAllQuests", zero);
  fn("GetNumTrackedAchievements", zero);
  fn("GetTabardCreationCost", zero);
  fn("GetMirrorTimerInfo", (vm) => {
    // No breath, fatigue or feign death timer is running.
    vm.pushString("UNKNOWN"); vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); vm.pushString("");
    return 6;
  });

  // ------------------------------------------------------------------ action bars (empty until the server sends the buttons)
  fn("GetActionTexture", nil);
  fn("GetActionInfo", nothing);
  fn("HasAction", nil);
  fn("GetActionText", nil);
  fn("GetActionCount", zero);
  fn("IsUsableAction", nothing);
  fn("IsConsumableAction", nil);
  fn("IsStackableAction", nil);
  fn("IsAttackAction", nil);
  fn("IsAutoRepeatAction", nil);
  fn("IsCurrentAction", nil);
  fn("IsEquippedAction", nil);
  fn("IsActionInRange", nil);
  fn("GetActionBarPage", yes);
  fn("ChangeActionBarPage", nothing);
  // Which of the four extra bars are shown: none, as for a new character.
  fn("GetActionBarToggles", nothing);
  fn("SetActionBarToggles", nothing);
  fn("GetMultiCastTotemSpells", nothing);
  fn("GetMultiCastBarOffset", zero);

  // ------------------------------------------------------------------ groups, PvP, queues, instances (none)
  fn("GetNumPartyMembers", zero);
  fn("GetNumRaidMembers", zero);
  fn("GetPartyMember", nil);
  fn("IsPartyLeader", nil);
  fn("IsRaidLeader", nil);
  fn("IsRaidOfficer", nil);
  fn("GetLootMethod", (vm) => { vm.pushString("freeforall"); return 1; });
  fn("GetRealNumPartyMembers", zero);
  fn("GetRealNumRaidMembers", zero);
  fn("RequestRaidInfo", nothing);
  fn("GetNumSavedInstances", zero);
  fn("IsInInstance", (vm) => { vm.pushNil(); vm.pushString("none"); return 2; });
  fn("GetZonePVPInfo", nothing);
  fn("GetBattlefieldStatus", (vm) => { vm.pushString("none"); return 1; });
  fn("GetMaxBattlefieldID", zero);
  fn("GetNumBattlegroundTypes", zero);
  fn("GetNumWorldStateUI", zero);
  fn("GetWorldStateUIInfo", nothing);
  fn("GetPVPYesterdayStats", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetPVPLifetimeStats", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; });
  fn("GetHonorCurrency", zero);
  fn("GetArenaCurrency", zero);
  fn("GetArenaTeam", nothing);
  fn("GetLFGProposal", nothing);
  fn("GetLFGInfoServer", nothing);
  fn("GetLFGQueuedList", nothing);
  fn("GetLFGQueueStats", nothing);
  fn("HasLFGRestrictions", nil);
  fn("GetGMTicket", nothing);
  fn("GetNumVoiceSessions", zero);
  fn("IsVoiceChatEnabled", nil);
  fn("IsVoiceChatAllowed", nil);
  fn("IsVoiceChatAllowedByServer", nil);
  fn("GetSelectedDisplayChannel", nil);
  fn("GetNumDisplayChannels", zero);

  // ------------------------------------------------------------------ zone
  fn("GetMinimapZoneText", (vm) => { vm.pushString(characters.zoneName(world.player.zone) ?? ""); return 1; });
  fn("GetZoneText", (vm) => { vm.pushString(characters.zoneName(world.player.zone) ?? ""); return 1; });
  fn("GetRealZoneText", (vm) => { vm.pushString(characters.zoneName(world.player.zone) ?? ""); return 1; });
  fn("GetSubZoneText", (vm) => { vm.pushString(""); return 1; });

  // ------------------------------------------------------------------ modified clicks
  // Key bindings come from src/world/Bindings.ts. The modified-click defaults (SELFCAST, …) have no
  // client source found yet: none is set.
  fn("GetModifiedClick", nil);
  fn("IsModifiedClick", nil);

  // ------------------------------------------------------------------ more of the game, not running for this character
  fn("GetCursorMoney", zero);
  fn("IsThreatWarningEnabled", nil);
  fn("UnitInBattleground", nil);
  fn("RequestBattlefieldPositions", nothing);
  fn("GetNumBattlefieldPositions", zero);
  fn("GetLFGRoleUpdate", nothing);
  fn("GetLFGRoles", nothing);
  fn("GetLFGDeserterExpiration", nil);
  fn("GetLFGRandomCooldownExpiration", nil);
  fn("GetNumArenaOpponents", zero);
  fn("GetWorldPVPQueueStatus", (vm) => { vm.pushString("none"); return 1; });
  fn("GetVoiceCurrentSessionID", nil);
  fn("GetActiveVoiceChannel", nil);
  fn("GetVoiceSessionInfo", nothing);
  fn("Sound_GameSystem_GetOutputDriverNameByIndex", nil);
  fn("Sound_ChatSystem_GetNumInputDrivers", zero);
  fn("Sound_ChatSystem_GetNumOutputDrivers", zero);
  fn("HasCompletedAnyAchievement", nil);
  fn("GetPVPSessionStats", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("OffhandHasWeapon", nil);
  fn("GetSpellTabInfo", nothing);
  fn("GetNumSpellTabs", zero);
  fn("GetAdjustedSkillPoints", zero);
  fn("SelectQuestLogEntry", nothing);
  fn("GetQuestLogSelection", zero);
  fn("GetMasterLootCandidate", nil);
  fn("SetWhoToUI", nothing);
  fn("SetGuildRosterSelection", nothing);
  fn("GetGuildRosterSelection", zero);
  fn("IsPetAttackAction", nil);
  fn("GetPossessInfo", nothing);
  fn("IsXPUserDisabled", nil);
  // Bank bag slots bought, and whether all are.
  fn("GetNumBankSlots", (vm) => { vm.pushNumber(0); vm.pushNil(); return 2; });
  fn("GetTotemInfo", nothing);
  // Tutorials are shown from the server's tutorial flags; none are triggered by the client here.
  fn("TriggerTutorial", nothing);
  // Primary stats (base, effective, positive, negative) are unknown until the server sends them.
  fn("UnitStat", (vm) => { for (let index = 0; index < 4; index++) vm.pushNumber(0); return 4; });
  // The base rune of each of the six slots (AzerothCore Player::InitRunes: blood, unholy, frost), counted from 1.
  fn("GetRuneType", (vm) => {
    const rune = vm.toNumber(1) ?? 0;
    if (rune < 1 || rune > 6) return 0;
    vm.pushNumber(Math.floor((rune - 1) / 2) + 1);
    return 1;
  });
  fn("GetRuneCooldown", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushBoolean(true); return 3; });
  // The client's chat type index is the wire value of AzerothCore's ChatMsg (CHAT_MSG_SAY = 1, …).
  fn("GetChatTypeIndex", (vm) => {
    const value = (CHAT_MESSAGE_TYPES as Record<string, number>)[`CHAT_MSG_${vm.argString(1).toUpperCase()}`];
    vm.push(value);
    return 1;
  });
  // Bandwidth in, out (KB/s, not measured) and the world session's latency.
  fn("GetNetStats", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(host.latency()); return 3; });
  // Decimal commas for the locales that write them (Localization.lua calls this for deDE). Kept;
  // nothing the engine formats in Milestone 1 uses it yet.
  let europeanNumbers = false;
  fn("SetEuropeanNumbers", (vm) => { europeanNumbers = vm.toBoolean(1); return 0; });
  fn("IsEuropeanNumbers", (vm) => flag(vm, europeanNumbers));
  // The world map's player arrow (Milestone 2 draws the map).
  // CWorldMap::CreatePlayerArrowFrame (WorldMapFrame.lua's comment): the player's arrow and its effect
  // on the map, model frames the engine names PlayerArrowFrame and PlayerArrowEffectFrame.
  fn("CreateWorldMapArrowFrame", (vm) => {
    const parent = runtime.resolveObject(1);
    if (!(parent instanceof Frame)) return vm.raise("Usage: CreateWorldMapArrowFrame(parent)");
    for (const name of ["PlayerArrowFrame", "PlayerArrowEffectFrame"]) runtime.newFrame("Model", name, parent);
    return 0;
  });
  fn("UpdateWorldMapArrowFrames", nothing);
  fn("PositionWorldMapArrowFrame", nothing);
  // Constants the client registers for secure code: nothing to do outside the native engine.
  fn("RegisterStaticConstants", nothing);

  fn("GetPlayerTradeMoney", zero);
  fn("GetTargetTradeMoney", zero);
  // The race's own language (ChrRaces base language, named in Languages.dbc): what /say speaks.
  fn("GetDefaultLanguage", (vm) => {
    const id = characters.raceLanguage(world.player.race);
    if (id === undefined) return 0;
    vm.push(tables.languageName(id));
    vm.pushNumber(id);
    return 2;
  });
  // Known languages come with the character's skills; until those arrive, the race's own one.
  fn("GetNumLanguages", (vm) => { vm.pushNumber(characters.raceLanguage(world.player.race) === undefined ? 0 : 1); return 1; });
  fn("GetLanguageByIndex", (vm) => {
    const id = characters.raceLanguage(world.player.race);
    if (vm.toNumber(1) !== 1 || id === undefined) return 0;
    vm.push(tables.languageName(id));
    vm.pushNumber(id);
    return 2;
  });
  // The group's loot threshold; without a group, the default (uncommon).
  fn("GetLootThreshold", (vm) => { vm.pushNumber(2); return 1; });
  // Server time of day (hours, minutes), from the server's SMSG_LOGIN_SETTIMESPEED.
  fn("GetGameTime", (vm) => {
    const time = world.gameTime();
    if (!time) return 0;
    vm.pushNumber(time.hours);
    vm.pushNumber(time.minutes);
    return 2;
  });
  fn("IsListedInLFR", nil);
  fn("IsReferAFriendLinked", nil);
  fn("CanHearthAndResurrectFromArea", nil);
  fn("GetChannelDisplayInfo", nothing);
  fn("GetNumVoiceSessionMembersBySessionID", zero);
  // The player's 5-man difficulty setting: normal until the server says otherwise.
  fn("GetDungeonDifficulty", yes);
  fn("GetRaidDifficulty", yes);
  fn("SetAbandonQuest", nothing);
  fn("GetGuildRosterMOTD", (vm) => { vm.pushString(""); return 1; });
  fn("InitWorldMapPing", nothing);
  fn("GetAttackPowerForStat", zero);
  fn("CalendarGetNumPendingInvites", zero);
  // Rank name and number; rank 0 (no PvP rank) has no name.
  fn("GetPVPRankInfo", (vm) => { vm.pushNil(); vm.pushNumber(0); return 2; });
  fn("GetCurrentArenaSeason", zero);
  // Seconds until the next Wintergrasp battle: not known (the server sends it as a world state).
  fn("GetWintergraspWaitTime", nil);
  fn("GetPreviousArenaSeason", zero);
  // name, type, difficulty index, difficulty name, max players, player difficulty, dynamic: the open world.
  fn("GetInstanceInfo", (vm) => {
    vm.push(tables.mapName(world.player.map));
    vm.pushString("none");
    vm.pushNumber(0); vm.pushString(""); vm.pushNumber(0); vm.pushNumber(0); vm.pushNil();
    return 7;
  });
  // The world map is drawn from Milestone 2 on; until then it shows the whole world (WORLDMAP_WORLD_ID 0).
  fn("GetCurrentMapContinent", zero);
  fn("GetCurrentMapZone", zero);
  fn("GetMapZones", nothing);
  fn("GetMapContinents", nothing);
  fn("GetUnitMaxHealthModifier", yes);
  fn("GetUnitHealthRegenRateFromSpirit", zero);
  // Refer-a-friend summoning: not linked, so no cooldown.
  fn("GetSummonFriendCooldown", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetReadyCheckStatus", nil);
  fn("GetCurrentMapDungeonLevel", zero);
  fn("UnitIsTalking", nil);
  fn("GetPVPRankProgress", zero);
  fn("CanPartyLFGBackfill", nil);
  fn("GetPartyLeaderIndex", zero);
  fn("DungeonUsesTerrainMap", nil);
  fn("IsPVPTimerRunning", nil);
  // base, effective, armor, positive, negative: not read from the update fields yet.
  fn("UnitArmor", (vm) => { for (let index = 0; index < 5; index++) vm.pushNumber(0); return 5; });
  // Roles are assigned in a dungeon-finder group; there is none.
  fn("UnitGroupRolesAssigned", (vm) => { vm.pushNil(); vm.pushNil(); vm.pushNil(); return 3; });
  // Tank, healer, damage: the roles each class can take in the 3.3.5 dungeon finder.
  fn("GetAvailableRoles", (vm) => {
    const roles = CLASS_ROLES[characters.classFile(world.player.classId) ?? ""] ?? [false, false, true];
    for (const role of roles) vm.pushBoolean(role);
    return 3;
  });
  // weekday (1 Sunday), month, day, year: the server's date at login.
  fn("CalendarGetDate", (vm) => {
    const date = world.date;
    if (!date) return 0;
    vm.pushNumber(date.weekday + 1); vm.pushNumber(date.month); vm.pushNumber(date.day); vm.pushNumber(date.year);
    return 4;
  });
  fn("IsActiveBattlefieldArena", nil);
  // Pass on loot rolls: off, the default.
  fn("GetOptOutOfLoot", nil);
  fn("IsPartyLFG", nil);
  fn("GetNumFriends", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetNumIgnores", zero);
  // Play-time limits (China) are not active.
  fn("PartialPlayTime", nil);
  fn("NoPlayTime", nil);
  fn("GetMapInfo", nothing);
  fn("GetSendMailPrice", zero);
  fn("GetCritChanceFromAgility", zero);
  fn("GetSpellCritChanceFromIntellect", zero);

  // Engine actions some XML handlers name directly (function="AcceptTrade" and the like). Trading,
  // guilds, battlegrounds, vehicles and petitions are outside Milestone 1; the actions do nothing.
  for (const name of WORLD_ACTIONS_NOT_IN_M1) fn(name, nothing);

  // Add-on functions (LoadAddOn & co.) come from src/world/AddOns.ts, which holds the client's add-ons.

  // ------------------------------------------------------------------ chat windows
  installChatWindowApi(runtime, chatWindows);
  fn("UpdateSpells", nothing);
  fn("CanExitVehicle", nil);
  new CombatLog().install(runtime, cvars);
  // Floating combat text follows this unit (the player, or the vehicle it drives).
  fn("CombatTextSetActiveUnit", nothing);
  // The world map's zoom (Milestone 2 draws the map).
  fn("IsZoomOutAvailable", nil);
  fn("GetNumMapLandmarks", zero);
  fn("GetNumMapOverlays", zero);
  // No merchant is open: nothing to repair.
  fn("GetRepairAllCost", (vm) => { vm.pushNumber(0); vm.pushNil(); return 2; });
  fn("GetNumMapDebugObjects", zero);
  fn("GetNumDungeonMapLevels", zero);
  fn("GetCritChance", zero);
  fn("GetRangedCritChance", zero);
  fn("GetSpellCritChance", zero);
  // base, total, positive, negative of a resistance: not read from the update fields yet.
  fn("UnitResistance", (vm) => { for (let index = 0; index < 4; index++) vm.pushNumber(0); return 4; });
  // The classes with a relic instead of a ranged slot.
  fn("UnitHasRelicSlot", (vm) => {
    const unit = unitAt(vm, 1);
    return flag(vm, unit !== undefined && ["PALADIN", "DRUID", "SHAMAN", "DEATHKNIGHT"].includes(characters.classFile(unit.classId) ?? ""));
  });
  fn("GetArmorPenetration", zero);
  // Main and off hand expertise: not read from the update fields yet.
  fn("GetExpertise", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("HasDebugZoneMap", nil);
  // base, positive, negative: not read from the update fields yet.
  fn("UnitAttackPower", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; });
  fn("UnitRangedAttackPower", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; });
  // Combat ratings (crit, haste, …) are update fields not read yet.
  fn("GetCombatRating", zero);
  fn("GetCombatRatingBonus", zero);
  // min, max, off-hand min, max, positive, negative, percent: not read from the update fields yet.
  fn("UnitDamage", (vm) => { for (let index = 0; index < 6; index++) vm.pushNumber(0); vm.pushNumber(1); return 7; });
  // Main and off hand swing time in seconds (UNIT_FIELD_BASEATTACKTIME, milliseconds).
  fn("UnitAttackSpeed", (vm) => {
    const unit = unitAt(vm, 1);
    if (!unit?.attackTime) return 0;
    vm.pushNumber(unit.attackTime[0] / 1000);
    vm.push(unit.attackTime[1] ? unit.attackTime[1] / 1000 : undefined);
    return 2;
  });

  // ------------------------------------------------------------------ chat channels and emotes
  const { channels } = host;
  // id1, name1, id2, name2, …: the joined channels by number.
  fn("GetChannelList", (vm) => {
    for (const channel of channels.joined) { vm.pushNumber(channel.number); vm.pushString(channel.name); }
    return channels.joined.length * 2;
  });
  // number, name, instance id — by number or by name.
  // A channel by number or name; a numeric string is a number (ChatEdit passes "1" for /1, as lua_isnumber reads it).
  const channelArgument = (vm: Lua) => {
    const text = vm.toString(1) ?? "";
    return vm.type(1) === LuaType.Number || /^\s*\d+\s*$/.test(text) ? channels.byNumber(Number(text)) : channels.byName(text);
  };
  fn("GetChannelName", (vm) => {
    const channel = channelArgument(vm);
    if (!channel) { vm.pushNumber(0); vm.pushNil(); vm.pushNumber(0); return 3; }
    vm.pushNumber(channel.number); vm.pushString(channel.name); vm.pushNumber(0);
    return 3;
  });
  for (const name of ["JoinChannelByName", "JoinPermanentChannel", "JoinTemporaryChannel"]) {
    fn(name, (vm) => { channels.join(vm.argString(1), 0, vm.toString(2) ?? ""); return 0; });
  }
  fn("LeaveChannelByName", (vm) => {
    const channel = channelArgument(vm);
    channels.leave(channel?.name ?? vm.toString(1) ?? "");
    return 0;
  });
  // DoEmote(token[, unit]): the target is the unit's, if the client knows it.
  fn("DoEmote", (vm) => {
    const unit = vm.toString(2) ? world.unit(vm.toString(2)!) : undefined;
    vm.push(channels.emote(vm.argString(1), unit?.guid ?? 0n) ? 1 : undefined);
    return 1;
  });

  // Last, so they replace any empty answer defined above: the character's spells, action bar and stats.
  installSpellApi(runtime, host.spells, host.items, {
    power: (type) => world.player.power.get(type) ?? 0,
    form: () => world.player.shapeshiftForm,
    bonusBar: (form) => tables.bonusBar(form),
  });
  installSkillApi(runtime, world, tables);
  installItemApi(runtime, {
    world, items: host.items, cache: host.itemCache, spells: host.spells, tables, characters, inventoryTypes: host.engine.inventoryTypes, inventory: host.inventory, cursor: host.cursor,
    send: (opcode, payload) => host.send(opcode, payload),
  });
  installCastApi(runtime, { casting: host.casting, spells: host.spells, inventory: host.inventory, cache: host.itemCache, send: (opcode, payload) => host.send(opcode, payload) });
  installStatsApi(runtime, { world, ratingPerPercent: (rating, level) => tables.ratingPerPercent(rating, level), hasOffHandWeapon: () => host.items.hasOffHandWeapon() });

  void cvars;
}
