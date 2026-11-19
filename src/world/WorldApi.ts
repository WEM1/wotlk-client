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
import { Frame, Texture } from "../ui/objects.ts";
import { installMacroConditions } from "./MacroConditions.ts";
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
import type { Logout } from "./Logout.ts";
import { isBossCreature, reaction, selectionColor, unitRank } from "./Units.ts";
import type { Auras } from "./Auras.ts";
import type { Threat } from "./Threat.ts";
import type { Loot } from "./Loot.ts";
import type { Quests } from "./Quests.ts";
import type { Merchant } from "./Merchant.ts";
import { installTrainerApi, type Trainer } from "./Trainer.ts";
import type { Death } from "./Death.ts";
import { WorldMap } from "./WorldMap.ts";
import { installQuestApi, personalize } from "./QuestApi.ts";
import { spellDescription } from "./SpellText.ts";
import type { EngineTables } from "../gateway/EngineTables.ts";
import { setTooltipContent, setTooltipUnits } from "../ui/tooltipMethods.ts";
import { levelUnknown, skinningLine, unitTooltipLines } from "./UnitTooltip.ts";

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
  readonly logout?: Logout;
  /** The client's combat log (its entries come from the server's combat messages). */
  readonly combatLog?: CombatLog;
  /** Buffs and debuffs on the units the client knows. */
  readonly auras?: Auras;
  /** Each unit's threat list. */
  readonly threat?: Threat;
  /** The loot window's contents. */
  readonly loot?: Loot;
  /** Gossip, quest giver panels and the quest log. */
  readonly quests?: Quests;
  /** The vendor's window. */
  readonly merchant?: Merchant;
  /** The trainer's window. */
  readonly trainer?: Trainer;
  /** Death, release and resurrection. */
  readonly death?: Death;
  /** The player's world position (the map position functions). */
  position?(): { x: number; y: number } | undefined;
  /** The player's auto attack (AttackTarget, StartAttack, StopAttack). */
  readonly melee?: { attack(guid?: bigint): void; stop(): void; toggle(): void; attacking: bigint | undefined };
  /** Selects a unit or nothing (CMSG_SET_SELECTION); undefined before the world session has a target API. */
  select?(guid: bigint | undefined): void;
  /** A TargetNearest* press (TabTarget.ts): mode 0 any, 1 enemy, 2 enemy player, 3 friend, 4 friend player, 5 party, 6 raid. */
  nearest?(mode: number, reverse: boolean): void;
  /** The focus (FocusUnit, ClearFocus). */
  setFocus?(guid: bigint | undefined): void;
  /** A right click's interaction with a unit (InteractUnit): loot, talk, or select and attack. */
  interact?(guid: bigint): void;
  /** The assistAttack CVar. */
  cvar?(name: string): string | undefined;
  /** A creature's name, title, type, family and rank (rank 0 normal, 1 elite, 2 rare elite, 3 boss, 4 rare). */
  creature?(entry: number): { rank: number; type: number; title: string; typeFlags: number } | undefined;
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
  "PlayMusic", "StopMusic", "VoiceChat_StopPlayingLoopbackSound",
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
  const isPlayer = (unit: UnitState | undefined) => unit !== undefined && (unit === world.player || unit.isPlayer === true);
  fn("UnitIsPlayer", (vm) => flag(vm, isPlayer(unitAt(vm, 1))));
  fn("UnitPlayerControlled", (vm) => flag(vm, isPlayer(unitAt(vm, 1))));
  const pvpFlagged = (unit: UnitState | undefined) => unit !== undefined && (((unit.fields.get(F.UNIT_FIELD_BYTES_2) ?? 0) >>> 8) & 0x1) !== 0;
  // The unit's creature record (none for players), its rank and boss flag as the client reads them.
  const creatureOf = (unit: UnitState) => (!isPlayer(unit) && unit.entry ? host.creature?.(unit.entry) : undefined);
  const rankOf = (unit: UnitState) => unitRank(creatureOf(unit), unit.fields.get(F.UNIT_FIELD_PETNUMBER) ?? 0);
  const unknownLevel = (unit: UnitState) =>
    levelUnknown({ boss: isBossCreature(creatureOf(unit)), reaction: reactionOf(unit, world.player), level: unit.level }, world.player.level) || unit.level <= 0;
  /** How two units stand (2 hostile, 4 neutral, 5 friendly), from their faction templates. */
  const reactionOf = (a: UnitState | undefined, b: UnitState | undefined): number | undefined => {
    if (!a || !b) return undefined;
    if (a === b) return 5;
    return reaction(tables, a.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0, b.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0);
  };
  fn("UnitIsUnit", (vm) => {
    const a = unitAt(vm, 1);
    return flag(vm, a !== undefined && a === unitAt(vm, 2));
  });
  fn("UnitGUID", (vm) => {
    const unit = unitAt(vm, 1);
    vm.push(unit ? `0x${unit.guid.toString(16).toUpperCase().padStart(16, "0")}` : undefined);
    return 1;
  });
  // UnitName("unit") (Wow.exe 0x60e740): the name and the realm (nil for the player and for units of
  // this realm here); a unit not known by name yet reads UNKNOWNOBJECT; none, nil and nil.
  fn("UnitName", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: UnitName("unit")');
    const unit = unitAt(vm, 1);
    if (!unit) { vm.pushNil(); vm.pushNil(); return 2; }
    vm.pushString(unit.name || runtime.globalString("UNKNOWNOBJECT") || "");
    vm.pushNil();
    return 2;
  });
  // -1 where the level reads "??": bosses, hostile units 10 or more levels above the player.
  fn("UnitLevel", (vm) => {
    const unit = unitAt(vm, 1);
    vm.pushNumber(unit && unknownLevel(unit) ? -1 : unit?.level ?? 0);
    return 1;
  });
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
  // A ghost: the player by its death state, another player by PLAYER_FLAGS_GHOST (0x10).
  const isGhost = (unit: UnitState | undefined) => unit !== undefined && (unit === world.player ? host.death?.state === "ghost" : ((unit.fields.get(F.PLAYER_FLAGS) ?? 0) & 0x10) !== 0);
  fn("UnitIsGhost", (vm) => flag(vm, isGhost(unitAt(vm, 1))));
  fn("UnitIsDeadOrGhost", (vm) => flag(vm, unitAt(vm, 1)?.health === 0 && unitAt(vm, 1)?.maxHealth !== undefined));
  fn("UnitIsConnected", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  // UNIT_FLAG_IN_COMBAT (0x80000) in UNIT_FIELD_FLAGS.
  fn("UnitAffectingCombat", (vm) => flag(vm, ((unitAt(vm, 1)?.fields.get(F.UNIT_FIELD_FLAGS) ?? 0) & 0x80000) !== 0));
  // IsMounted: the player shows a mount (UNIT_FIELD_MOUNTDISPLAYID); IsStealthed: one of its auras
  // is SPELL_AURA_MOD_STEALTH (16).
  fn("IsMounted", (vm) => flag(vm, (world.player.fields.get(F.UNIT_FIELD_MOUNTDISPLAYID) ?? 0) !== 0));
  fn("IsStealthed", (vm) => {
    const auras = host.auras ? [...host.auras.of(world.player.guid, false), ...host.auras.of(world.player.guid, true)] : [];
    return flag(vm, auras.some((aura) => host.spells.records.get(aura.spellId)?.text.effects.some((effect) => effect.aura === 16)));
  });
  // UNIT_BYTE2_FLAG_PVP (0x01) in UNIT_FIELD_BYTES_2's second byte.
  fn("UnitIsPVP", (vm) => flag(vm, pvpFlagged(unitAt(vm, 1))));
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
  // UnitAura(unit, index | name [, rank] [, filter]): name, rank, icon, count, debuffType, duration,
  // expirationTime (GetTime's clock), unitCaster, isStealable, shouldConsolidate, spellId. Filters:
  // HELPFUL (the default) or HARMFUL, PLAYER (cast by the player). UnitBuff and UnitDebuff are
  // UnitAura with HELPFUL and HARMFUL. Dispel types are not known yet (debuffType nil).
  const auraQuery = (vm: Lua, base: "HELPFUL" | "HARMFUL" | undefined) => {
    const unit = unitAt(vm, 1);
    const auras = host.auras;
    if (!unit || !auras) return 0;
    const byIndex = vm.type(2) === LuaType.Number;
    const filterArg = vm.toString(byIndex ? 3 : 4) ?? (byIndex ? undefined : vm.toString(3)) ?? "";
    const filter = filterArg.toUpperCase();
    const harmful = base === "HARMFUL" || (base === undefined && filter.includes("HARMFUL"));
    let list = auras.of(unit.guid, harmful);
    if (filter.includes("PLAYER")) list = list.filter((aura) => aura.caster === world.player.guid);
    const record = (id: number) => host.spells.records.get(id);
    const aura = byIndex ? list[(vm.toNumber(2) ?? 0) - 1] : list.find((each) => record(each.spellId)?.name === vm.toString(2));
    if (!aura) return 0;
    const spell = record(aura.spellId);
    const casterToken = world.tokenOf(aura.caster);
    vm.push(spell?.name ?? "");
    vm.push(spell?.rank ?? "");
    vm.push(spell?.icon ?? "");
    vm.pushNumber(aura.stacks);
    vm.pushNil();
    vm.pushNumber(aura.maxDuration / 1000);
    vm.pushNumber(aura.expires / 1000);
    vm.push(casterToken);
    vm.pushNil();
    vm.pushNil();
    vm.pushNumber(aura.spellId);
    return 11;
  };
  fn("UnitAura", (vm) => auraQuery(vm, undefined));
  fn("UnitBuff", (vm) => auraQuery(vm, "HELPFUL"));
  fn("UnitDebuff", (vm) => auraQuery(vm, "HARMFUL"));
  fn("CancelUnitBuff", (vm) => {
    const unit = unitAt(vm, 1);
    if (unit !== world.player || !host.auras) return 0;
    const buff = host.auras.of(unit.guid, false)[(vm.toNumber(2) ?? 0) - 1];
    if (buff) host.auras.cancel(buff.spellId);
    return 0;
  });
  // The threat functions (the client's 0x613a60, 0x613b40, as benilla-wotlk traced them): an unknown
  // token raises the usage line; the status Lua sees is the list's less one, nothing for none.
  const threatGuid = (vm: Lua, index: number, usage: string) => {
    const token = vm.toString(index);
    if (token === undefined) throw new Error(usage);
    return world.guidOf(token);
  };
  // SetPortraitTexture(texture, unit): the texture shows the unit's portrait, drawn by the 3D world;
  // a unit the client does not know leaves it as it was.
  fn("SetPortraitTexture", (vm) => {
    const texture = runtime.objectAt(1);
    const token = vm.toString(2);
    const guid = token === undefined ? undefined : world.guidOf(token);
    if (!(texture instanceof Texture) || guid === undefined) return 0;
    texture.portrait = guid;
    texture.file = undefined;
    texture.solid = undefined;
    return 0;
  });
  fn("UnitThreatSituation", (vm) => {
    const usage = 'Usage: UnitThreatSituation("unit" [, "mob"])';
    const guid = threatGuid(vm, 1, usage);
    if (guid === undefined || !host.threat) return 0;
    const mobGiven = vm.toString(2) !== undefined;
    const mob = mobGiven ? threatGuid(vm, 2, usage) : undefined;
    const status = mobGiven ? (mob === undefined ? 0 : host.threat.reading(guid, mob)?.status ?? 0) : host.threat.maxStatus(guid);
    if (status === 0) return 0;
    vm.push(status - 1);
    return 1;
  });
  fn("UnitDetailedThreatSituation", (vm) => {
    const usage = 'Usage: UnitDetailedThreatSituation("unit" [, "mob"])';
    const guid = threatGuid(vm, 1, usage) ?? 0n;
    const mob = threatGuid(vm, 2, usage) ?? 0n;
    const reading = host.threat?.reading(guid, mob);
    if (!reading || reading.status === 0) return 0;
    vm.push(reading.tanking ? 1 : undefined);
    vm.push(reading.status - 1);
    vm.push(reading.percent);
    vm.push(reading.rawPercent);
    vm.push(reading.threat);
    return 5;
  });
  // GetThreatStatusColor(status) (0x511fe0): trunc(status + 1) into the colour table 0xad2d70,
  // entry 1 outside it; each byte times 0.00392156.
  fn("GetThreatStatusColor", (vm) => {
    const colors = [0xffffff, 0xb0b0b0, 0xffff77, 0xff9900, 0xff0000];
    const index = Math.trunc((vm.toNumber(1) ?? 0) + 1);
    const rgb = colors[Number.isFinite(index) && index >= 0 && index < colors.length ? index : 1]!;
    const scale = Math.fround(0.00392156);
    for (const shift of [16, 8, 0]) vm.push(((rgb >> shift) & 0xff) * scale);
    return 3;
  });
  // IsThreatWarningEnabled (0x519df0): threatWarning 0 never, 1 on a dungeon or raid map, 2 in a
  // party or raid (no groups yet), anything else always.
  fn("IsThreatWarningEnabled", (vm) => {
    const mode = Number.parseInt(String(host.cvars.get("threatWarning") ?? "3").trim(), 10) || 0;
    const instance = host.tables.instanceType(world.player.map) ?? 0;
    return flag(vm, mode === 0 ? false : mode === 1 ? instance === 1 || instance === 2 : mode === 2 ? false : true);
  });
  fn("UnitCanAttack", (vm) => {
    const [a, b] = [unitAt(vm, 1), unitAt(vm, 2)];
    const r = reactionOf(a, b);
    return flag(vm, r !== undefined && r <= 4 && !(isPlayer(a) && isPlayer(b) && r === 4));
  });
  fn("UnitCanAssist", (vm) => flag(vm, (reactionOf(unitAt(vm, 1), unitAt(vm, 2)) ?? 0) >= 5));
  fn("UnitCanCooperate", (vm) => flag(vm, (reactionOf(unitAt(vm, 1), unitAt(vm, 2)) ?? 0) >= 5 && isPlayer(unitAt(vm, 2))));
  fn("UnitIsEnemy", (vm) => flag(vm, reactionOf(unitAt(vm, 1), unitAt(vm, 2)) === 2));
  fn("UnitIsFriend", (vm) => flag(vm, (reactionOf(unitAt(vm, 1), unitAt(vm, 2)) ?? 0) >= 5));
  fn("UnitReaction", (vm) => { vm.push(reactionOf(unitAt(vm, 1), unitAt(vm, 2))); return 1; });
  // UnitSelectionColor(unit): r, g, b, a of the unit's selection colour (Onixaz/benilla-wotlk
  // target/relations.rs, 0x521bf0): a creature by its reaction to the player (hated and hostile red,
  // unfriendly orange, neutral yellow, friendly and above green); a player-controlled unit red when it
  // is PvP-flagged and hostile, its reaction's colour when flagged otherwise, else blue. The attack
  // checks both ways (duels, arenas, sanctuaries, parties) are not modelled yet.
  fn("UnitSelectionColor", (vm) => {
    const unit = unitAt(vm, 1);
    const color = unit ? selectionColor(reactionOf(unit, world.player), isPlayer(unit), pvpFlagged(unit)) : [0, 0, 1];
    for (const c of color) vm.pushNumber(c);
    vm.pushNumber(1);
    return 4;
  });
  // The creature's rank from its query: 0 normal, 1 elite, 2 rare elite, 3 world boss, 4 rare.
  // UnitClassification (Wow.exe 0x60d970): the rank (0 for pets, 0x718a00) in the table 0xad21bc;
  // "normal" without a unit.
  fn("UnitClassification", (vm) => {
    const unit = unitAt(vm, 1);
    vm.push(["normal", "elite", "rareelite", "worldboss", "rare", "trivial"][unit ? rankOf(unit) : 0] ?? "normal");
    return 1;
  });
  // ToggleSheath (Z): weapons drawn or stowed, CMSG_SET_SHEATHED (state u32: 0 stowed, 1 melee drawn,
  // 2 ranged drawn); the server answers through UNIT_FIELD_BYTES_2's first byte.
  fn("ToggleSheath", () => {
    const state = (world.player.fields.get(F.UNIT_FIELD_BYTES_2) ?? 0) & 0xff;
    host.send(OPCODES.CMSG_SET_SHEATHED, new PacketWriter().u32(state === 0 ? 1 : 0).toUint8Array());
    return 0;
  });
  fn("UnitCreatureType", (vm) => {
    const unit = unitAt(vm, 1);
    const type = unit && !isPlayer(unit) && unit.entry ? host.creature?.(unit.entry)?.type : undefined;
    vm.push(type ? tables.creatureTypeName(type) : undefined);
    return 1;
  });
  // GameTooltip:SetUnit(token): the engine's unit lines (UnitTooltip.ts) and the health bar.
  setTooltipUnits(runtime, (token) => world.guidOf(token));
  setTooltipContent(runtime, "SetUnit", (vm) => {
    const token = vm.toString(2) ?? "";
    const unit = world.unit(token);
    if (!unit) return undefined;
    const player = isPlayer(unit);
    const creature = !player && unit.entry ? host.creature?.(unit.entry) : undefined;
    const dead = unit.health === 0 && unit.maxHealth !== undefined;
    const template = tables.template(unit.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0);
    const faction = template ? tables.faction(template.faction) : undefined;
    const side = player ? characters.raceSide(unit.race) : undefined;
    const lines = unitTooltipLines({
      name: unit.name || undefined,
      subtitle: creature?.title,
      level: unit.level,
      levelUnknown: unknownLevel(unit),
      dead, player,
      race: player ? characters.raceName(unit.race, unit.gender) : undefined,
      className: player ? characters.className(unit.classId, unit.gender) : undefined,
      creatureType: creature?.type ? tables.creatureTypeName(creature.type) : undefined,
      reaction: reactionOf(unit, world.player),
      rank: rankOf(unit), boss: isBossCreature(creature),
      faction: side !== undefined ? runtime.globalString(side === 0 ? "FACTION_HORDE" : "FACTION_ALLIANCE")
        : faction && faction.reputationIndex >= 0 ? faction.name : undefined,
      pvp: pvpFlagged(unit),
      skinnable: dead && creature ? skinningLine(unit.fields.get(F.UNIT_FIELD_FLAGS) ?? 0, creature.typeFlags) : undefined,
    }, (name) => runtime.globalString(name));
    const max = Math.max(1, unit.maxHealth ?? 1);
    return { lines, unit: { name: unit.name, token, guid: unit.guid }, statusBar: { min: 0, max, value: unit.health ?? 0 } };
  });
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
  // Cinematics come with the 3D world (Milestone 2): none ever plays.
  fn("InCinematic", nil);
  // Not tracked yet, so nothing to report: raid target icons (SMSG_RAID_TARGET_UPDATE), vehicles,
  // the focus, the raid roster, tapping by threat list, the PvP flag's timer, billing.
  fn("GetRaidTargetIndex", nil);
  fn("UnitVehicleSkin", nil);
  fn("ClearFocus", nothing);
  fn("GetRaidRosterInfo", nothing);
  fn("UnitIsTappedByAllThreatList", nil);
  fn("GetPVPTimer", (vm) => { vm.pushNumber(0); return 1; });
  fn("GetBillingTimeRested", nil);
  // SetUIVisibility shows or hides what the engine draws into the 3D world (names, nameplates); there
  // is no 3D world yet (Milestone 2), and UIParent itself is shown by the caller.
  fn("SetUIVisibility", nothing);
  // No spell waits for a target and nothing can be targeted before Milestone 3: nothing to stop or clear.
  fn("SpellStopTargeting", nil);
  // ClearTarget answers whether there was a target to clear (ToggleGameMenu tests it).
  fn("ClearTarget", (vm) => {
    const had = world.target !== undefined;
    host.select?.(undefined);
    return flag(vm, had);
  });
  // TargetLastTarget (Wow.exe 0x525d70): the target before the current one; without one the target
  // is cleared and remembered (so the next press brings it back). TargetLastEnemy / TargetLastFriend
  // (0x525df0, 0x525e50): the last attackable / assistable unit selected, while the client knows it.
  const known = (guid: bigint | undefined) => guid !== undefined && (guid === world.player.guid || world.objects.has(guid));
  fn("TargetLastTarget", () => {
    if (world.lastTarget !== undefined) { if (known(world.lastTarget)) host.select?.(world.lastTarget); }
    else if (world.target !== undefined) host.select?.(undefined);
    return 0;
  });
  fn("TargetLastEnemy", () => { if (known(world.lastEnemy)) host.select?.(world.lastEnemy); return 0; });
  fn("TargetLastFriend", () => { if (known(world.lastFriend)) host.select?.(world.lastFriend); return 0; });
  // The red error line for a token that names no unit (0x525eb0): ERR_UNIT_NOT_FOUND for a token other
  // than "target", else ERR_GENERIC_NO_TARGET.
  const noUnit = (token: string | undefined) => {
    const key = token && token.toLowerCase() !== "target" ? "ERR_UNIT_NOT_FOUND" : "ERR_GENERIC_NO_TARGET";
    const message = runtime.globalString(key);
    if (message) runtime.fireEvent("UI_ERROR_MESSAGE", message);
  };
  // AssistUnit([token]) (0x525eb0): selects the unit's target (the target's when none is named); with
  // the assistAttack CVar it also starts the auto attack.
  fn("AssistUnit", (vm) => {
    const token = vm.toString(1) ?? undefined;
    const guid = world.guidOf(token || "target");
    if (guid === undefined || (guid !== world.player.guid && !world.objects.has(guid))) { noUnit(token); return 0; }
    const theirs = world.targetOf(guid);
    if (theirs !== undefined && known(theirs)) {
      host.select?.(theirs);
      if (host.cvar?.("assistAttack") === "1") host.melee?.attack(theirs);
    }
    return 0;
  });
  // FocusUnit([token]) (0x522480): the unit a token names, the target without one; ClearFocus (0x5225e0).
  fn("FocusUnit", (vm) => { const guid = world.guidOf(vm.toString(1) || "target"); if (guid !== undefined) host.setFocus?.(guid); return 0; });
  fn("ClearFocus", () => { host.setFocus?.(undefined); return 0; });
  // InteractUnit(token) (0x527f00): what a right click on the unit does; answers whether it did something.
  fn("InteractUnit", (vm) => {
    const token = vm.toString(1);
    if (token === undefined) return vm.raise("Usage: InteractUnit(unitToken[, exactMatch])");
    const guid = world.guidOf(token);
    if (guid === undefined || !world.objects.has(guid)) { vm.pushNil(); return 1; }
    host.interact?.(guid);
    vm.pushNumber(1);
    return 1;
  });

  // TargetNearest*(reverse): one cycle in seven modes (Wow.exe 0x525a90 … 0x525c00, src/world/TabTarget.ts).
  const NEAREST = ["TargetNearest", "TargetNearestEnemy", "TargetNearestEnemyPlayer", "TargetNearestFriend", "TargetNearestFriendPlayer", "TargetNearestPartyMember", "TargetNearestRaidMember"];
  NEAREST.forEach((name, mode) => fn(name, (vm) => { host.nearest?.(mode, vm.toBoolean(1)); return 0; }));
  // TargetUnit(token): the unit a token names (player, target); names of others come with M3.
  fn("TargetUnit", (vm) => {
    const unit = unitAt(vm, 1);
    if (unit) host.select?.(unit.guid);
    return 0;
  });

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

  // ------------------------------------------------------------------ more of the game, not running for this character
  fn("GetCursorMoney", zero);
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
  (host.combatLog ?? new CombatLog()).install(runtime, cvars);
  // The auto attack: AttackTarget toggles it on the target, StartAttack(unit) starts it, StopAttack stops it.
  fn("AttackTarget", () => {
    host.melee?.toggle();
    return 0;
  });
  fn("StartAttack", (vm) => { host.melee?.attack(unitAt(vm, 1)?.guid); return 0; });
  fn("StopAttack", () => { host.melee?.stop(); return 0; });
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
    send: (opcode, payload) => host.send(opcode, payload), ...(host.loot ? { loot: host.loot } : {}), ...(host.merchant ? { merchant: host.merchant } : {}),
  });
  // Logout (game menu), Exit Game and their countdown dialogs (src/world/Logout.ts).
  const logout = host.logout;
  fn("Logout", () => { logout?.request(false); return 0; });
  fn("Quit", () => { logout?.request(true); return 0; });
  fn("CancelLogout", () => { logout?.cancel(); return 0; });
  fn("ForceLogout", () => { logout?.force(); return 0; });
  fn("ForceQuit", () => { logout?.quitNow(); return 0; });
  installCastApi(runtime, {
    casting: host.casting, spells: host.spells, inventory: host.inventory, cache: host.itemCache, send: (opcode, payload) => host.send(opcode, payload), target: () => world.target,
    sell: (item) => { if (!host.merchant?.open) return false; host.merchant.sell(item); return true; },
  });
  if (host.quests) installQuestApi(runtime, {
    quests: host.quests, playerLevel: () => world.player.level,
    header: (zoneOrSort) => (zoneOrSort > 0 ? characters.zoneName(zoneOrSort) : tables.questSortName(-zoneOrSort)) ?? "",
    item: (entry) => {
      const template = host.itemCache.get(entry);
      const record = host.items.records.get(entry);
      if (!record) void host.items.want([entry]);
      return template && { name: template.name, icon: record?.icon ?? "", quality: template.quality,
        link: `${itemQualityColor(template.quality).hex}|Hitem:${entry}:0:0:0:0:0:0:0:${world.player.level}|h[${template.name}]|h|r` };
    },
    send: (opcode, payload) => host.send(opcode, payload),
    removeQuest: (slot) => host.send(OPCODES.CMSG_QUESTLOG_REMOVE_QUEST, Uint8Array.of(slot)),
    player: () => ({
      name: world.player.name, gender: world.player.gender,
      race: characters.raceName(world.player.race, world.player.gender) ?? "", className: characters.className(world.player.classId, world.player.gender) ?? "",
    }),
  });
  if (host.trainer) {
    const format = (pattern: string, ...args: (string | number)[]) => {
      const { lua } = runtime;
      lua.getGlobal("format");
      lua.pushString(pattern);
      for (const arg of args) lua.push(arg);
      lua.pcall(args.length + 1, 1);
      const text = lua.toString(-1) ?? "";
      lua.pop(1);
      return text;
    };
    const spellText = {
      spell: (id: number) => host.spells.records.get(id), text: (name: string) => runtime.globalString(name), format, player: world.player,
      home: () => (world.home ? characters.zoneName(world.home.area) : undefined),
    };
    installTrainerApi(runtime, host.trainer, (id) => host.spells.records.get(id), () => world.player.level, (text) => personalize(text, {
      name: world.player.name, gender: world.player.gender,
      race: characters.raceName(world.player.race, world.player.gender) ?? "", className: characters.className(world.player.classId, world.player.gender) ?? "",
    }), (record) => spellDescription(record, spellText));
  }
  // Death, release, the corpse run and resurrection (src/world/Death.ts); soulstones are not built.
  const death = host.death;
  if (death) {
    fn("GetReleaseTimeRemaining", (vm) => { vm.pushNumber(death.releaseTimeRemaining()); return 1; });
    fn("RepopMe", () => { death.repop(); return 0; });
    fn("RetrieveCorpse", () => { death.retrieveCorpse(); return 0; });
    fn("GetCorpseRecoveryDelay", (vm) => { vm.pushNumber(death.corpseRecoveryDelay()); return 1; });
    fn("AcceptResurrect", () => { death.answerResurrect(true); return 0; });
    fn("DeclineResurrect", () => { death.answerResurrect(false); return 0; });
    fn("ResurrectGetOfferer", (vm) => { vm.push(death.offer?.name); return 1; });
    fn("ResurrectHasSickness", nil);
    fn("ResurrectHasTimer", (vm) => { vm.pushNumber(1); return 1; });
    fn("AcceptXPLoss", () => { death.acceptSpiritHealer(); return 0; });
    fn("CheckSpiritHealerDist", (vm) => { vm.pushNumber(1); return 1; });
    // GetResSicknessDuration: how long resurrection sickness would last, as text, or nil without
    // any: AzerothCore's defaults (Death.SicknessLevel 11) give none up to level 10, a minute per
    // level above it, at most ten (Player::ResurrectPlayer).
    fn("GetResSicknessDuration", (vm) => {
      const level = world.player.level;
      if (level <= 10) { vm.pushNil(); return 1; }
      vm.getGlobal("SecondsToTime");
      vm.pushNumber(Math.min(10, level - 10) * 60);
      vm.pcall(1, 1);
      return 1;
    });
    for (const name of ["HasSoulstone", "CanUseSoulstone", "CannotBeResurrected"]) fn(name, nil);
    fn("UseSoulstone", () => { host.send(OPCODES.CMSG_SELF_RES, new Uint8Array(0)); return 0; });
  }
  // The world map (src/world/WorldMap.ts): which map is shown and where units stand on it.
  const worldMap = new WorldMap({
    areaName: (area) => characters.zoneName(area) ?? "", mapName: (map) => tables.mapName(map) ?? "",
    player: () => { const at = host.position?.(); return at && { map: world.player.map, zone: world.player.zone, x: at.x, y: at.y }; },
    emit: (event) => runtime.fireEvent(event),
    explored: (area) => {
      const bit = characters.exploreBit(area);
      if (bit === undefined) return false;
      return (((world.player.fields.get(F.PLAYER_EXPLORED_ZONES_1 + (bit >> 5)) ?? 0) >>> (bit & 31)) & 1) === 1;
    },
  }, tables.worldMapAreas, tables.worldMapOverlays);
  fn("SetMapToCurrentZone", () => { worldMap.toCurrentZone(); return 0; });
  fn("GetCurrentMapContinent", (vm) => { vm.pushNumber(worldMap.continent); return 1; });
  fn("GetCurrentMapZone", (vm) => { vm.pushNumber(worldMap.zone); return 1; });
  fn("GetCurrentMapAreaID", (vm) => { vm.pushNumber(worldMap.current()?.id ?? 0); return 1; });
  // GetMapInfo: the map's file name (its pictures are Interface\WorldMap\<name>\<name>1..12), texture height.
  fn("GetMapInfo", (vm) => { const area = worldMap.current(); if (!area) return 0; vm.pushString(area.file); vm.pushNumber(0); return 2; });
  fn("GetMapContinents", (vm) => { const names = worldMap.continents(); for (const name of names) vm.pushString(name); return names.length; });
  fn("GetMapZones", (vm) => { const zones = worldMap.zones(vm.toNumber(1) ?? 0); for (const zone of zones) vm.pushString(characters.zoneName(zone.area) ?? ""); return zones.length; });
  fn("SetMapZoom", (vm) => { worldMap.zoom(vm.toNumber(1) ?? 0, vm.toNumber(2) ?? 0); return 0; });
  fn("SetMapByID", (vm) => {
    const id = vm.toNumber(1) ?? 0;
    const area = worldMap.areas.find((each) => each.id === id);
    if (area) {
      const continent = [1, 0, 530, 571].indexOf(area.map) + 1;
      worldMap.zoom(continent, area.area ? worldMap.zones(continent).indexOf(area) + 1 : 0);
    }
    return 0;
  });
  fn("ZoomOut", () => { worldMap.zoomOut(); return 0; });
  // GetPlayerMapPosition(unit): x, y on the map shown (0, 0 off it). Only the player's own place is known.
  fn("GetPlayerMapPosition", (vm) => {
    const at = (vm.toString(1) ?? "").toLowerCase() === "player" ? host.position?.() : undefined;
    const [x, y] = at ? worldMap.position(world.player.map, at.x, at.y) : [0, 0];
    vm.pushNumber(x); vm.pushNumber(y);
    return 2;
  });
  fn("GetCorpseMapPosition", (vm) => {
    const corpse = host.death?.corpse()?.position;
    const [x, y] = corpse ? worldMap.position(world.player.map, corpse.x, corpse.y) : [0, 0];
    vm.pushNumber(x); vm.pushNumber(y);
    return 2;
  });
  fn("GetDeathReleasePosition", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetNumMapOverlays", (vm) => { vm.pushNumber(worldMap.overlays().length); return 1; });
  // GetMapOverlayInfo(i): texture name, width, height, offset x, offset y, map point x, y.
  fn("GetMapOverlayInfo", (vm) => {
    const overlay = worldMap.overlays()[(vm.toNumber(1) ?? 0) - 1];
    if (!overlay) return 0;
    vm.pushString(overlay.texture);
    for (const value of [overlay.width, overlay.height, overlay.offsetX, overlay.offsetY, overlay.pointX, overlay.pointY]) vm.pushNumber(value);
    return 7;
  });
  for (const name of ["GetNumMapLandmarks", "GetNumDungeonMapLevels", "GetCurrentMapDungeonLevel"]) fn(name, (vm) => { vm.pushNumber(0); return 1; });
  for (const name of ["GetMapLandmarkInfo", "UpdateMapHighlight", "SetDungeonMapLevel", "ProcessMapClick", "ClickLandmark"]) fn(name, () => 0);
  // The player's arrow on the world map: the engine makes PlayerArrowFrame and PlayerArrowEffectFrame
  // (CWorldMap::CreatePlayerArrowFrame, as WorldMapFrame.lua's comment says) and places them where the
  // map's code asks. Made here as plain frames with the minimap's arrow; it does not turn with the
  // facing yet. The mini world map (battlefield) arrow is not built.
  installMacroConditions(runtime);
  runtime.lua.run(`
    function CreateWorldMapArrowFrame(parent)
      local arrow = CreateFrame("Frame", "PlayerArrowFrame", parent)
      arrow:SetWidth(28); arrow:SetHeight(28); arrow:SetFrameLevel(parent:GetFrameLevel() + 20)
      local texture = arrow:CreateTexture(nil, "OVERLAY")
      texture:SetAllPoints(arrow)
      texture:SetTexture("Interface\\\\Minimap\\\\MinimapArrow")
      arrow:Hide()
      local effect = CreateFrame("Frame", "PlayerArrowEffectFrame", parent)
      effect:SetWidth(28); effect:SetHeight(28)
    end
    function PositionWorldMapArrowFrame(point, relativeTo, relativePoint, x, y)
      if not PlayerArrowFrame then return end
      PlayerArrowFrame:ClearAllPoints()
      PlayerArrowFrame:SetPoint(point, relativeTo, relativePoint, x, y)
    end
    function ShowWorldMapArrowFrame(show)
      if not PlayerArrowFrame then return end
      if show then PlayerArrowFrame:Show() else PlayerArrowFrame:Hide() end
    end
  `, "=engine world map arrow");
  for (const name of ["CreateMiniWorldMapArrowFrame", "PositionMiniWorldMapArrowFrame", "ShowMiniWorldMapArrowFrame", "UpdateWorldMapArrowFrames"]) fn(name, () => 0);
  // Battleground positions and quest points of interest on the map: none yet (no group, no POI data).
  fn("GetNumBattlefieldPositions", (vm) => { vm.pushNumber(0); return 1; });
  fn("GetBattlefieldPosition", (vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNil(); return 3; });
  for (const name of ["GetNumBattlefieldFlagPositions", "GetNumBattlefieldVehicles", "GetNumQuestItemDrops"]) fn(name, (vm) => { vm.pushNumber(0); return 1; });
  fn("GetBattlefieldMapIconScale", (vm) => { vm.pushNumber(1); return 1; });
  for (const name of ["GetBattlefieldFlagPosition", "GetBattlefieldVehicleInfo", "QuestPOIUpdateIcons", "QuestPOIGetIconInfo", "QuestPOIGetQuestIDByVisibleIndex", "GetQuestPOILeaderBoard", "GetQuestLogItemDrop"]) fn(name, () => 0);
  fn("GetQuestWorldMapAreaID", (vm) => { vm.pushNumber(0); return 1; });
  installStatsApi(runtime, { world, ratingPerPercent: (rating, level) => tables.ratingPerPercent(rating, level), hasOffHandWeapon: () => host.items.hasOffHandWeapon() });

  void cvars;
}
