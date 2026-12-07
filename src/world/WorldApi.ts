// The C functions Wow.exe gives FrameXML (3.3.5a) in the world, on top of the ones both interfaces
// share (src/client/CommonApi.ts).
//
// Answers come from the world state (src/world/WorldState.ts: the player and what the server has
// told), the client's tables (DBCs and Wow.exe constants) and the client's own Lua constants. Where a
// part of the game is not running for this character (no group, no queue, no pet, no instance), the
// answer is that empty state, as the native client gives it to a fresh character. Functions whose
// effect does not exist in Milestone 1 are listed in WORLD_NOT_IN_M1.

import { BUILD, CLIENT_EXPANSION_LEVEL, installCommonApi, type CommonHost } from "../client/CommonApi.ts";
import { attackTarget, startAttack } from "./Melee.ts";
import type { CharacterTables } from "../data/CharacterTables.ts";
import { itemQualityColor, type WorldTables } from "../data/WorldTables.ts";
import { LuaType, type Lua } from "../lua/Lua.ts";
import { clientBoolean } from "../ui/methods.ts";
import { cursorFile } from "../ui/cursorFiles.ts";
import type { Instances } from "./Instances.ts";
import type { PetBar } from "./PetBar.ts";
import { installPetApi } from "./PetApi.ts";
import { installMacroApi } from "./MacroApi.ts";
import type { Macros } from "./Macros.ts";
import { actionCount, isConsumableAction, isEquippedAction, isStackableAction, type ActionCountHost } from "./ActionCounts.ts";
import type { LootRolls } from "./LootRolls.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { Frame, Texture } from "../ui/objects.ts";
import { installMacroConditions } from "./MacroConditions.ts";
import { CHAT_MESSAGE_TYPES, ITEM_FIELDS as I, OBJECT_FIELDS as O, OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { formatString } from "./UnitTooltip.ts";
import { TYPE_ID, type UnitState, type WorldState } from "./WorldState.ts";
import { closestUnitMatch } from "./ClosestMatch.ts";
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
import type { Calendar } from "./Calendar.ts";
import { isBossCreature, reaction, selectionColor, unitRank } from "./Units.ts";
import type { Auras } from "./Auras.ts";
import type { Threat } from "./Threat.ts";
import type { Loot } from "./Loot.ts";
import type { Quests } from "./Quests.ts";
import type { Merchant } from "./Merchant.ts";
import type { Trade } from "./Trade.ts";
import { installTradeApi } from "./TradeApi.ts";
import { installTrainerApi, type Trainer } from "./Trainer.ts";
import type { Death } from "./Death.ts";
import { WorldMap } from "./WorldMap.ts";
import { installQuestApi, personalize } from "./QuestApi.ts";
import { spellDescription } from "./SpellText.ts";
import type { EngineTables } from "../gateway/EngineTables.ts";
import { setTooltipContent, setTooltipUnits } from "../ui/tooltipMethods.ts";
import { levelUnknown, skinningLine, unitTooltipLines } from "./UnitTooltip.ts";
import type { Group } from "./Group.ts";
import { installGroupApi } from "./GroupApi.ts";
import { pathSpeed } from "./ObjectMovement.ts";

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
  /** The in-game calendar (src/world/Calendar.ts): OpenCalendar, CalendarGetDate and the Calendar* functions. */
  readonly calendar?: Calendar;
  /** The client's combat log (its entries come from the server's combat messages). */
  readonly combatLog?: CombatLog;
  /** Buffs and debuffs on the units the client knows. */
  readonly auras?: Auras;
  /** Each unit's threat list. */
  readonly threat?: Threat;
  /** The loot window's contents. */
  readonly loot?: Loot;
  readonly lootRolls?: LootRolls;
  /** Gossip, quest giver panels and the quest log. */
  readonly quests?: Quests;
  /** The vendor's window. */
  readonly merchant?: Merchant;
  /** Trading with another player. */
  readonly trade?: Trade;
  /** The trainer's window. */
  readonly trainer?: Trainer;
  /** Death, release and resurrection. */
  readonly death?: Death;
  /** The player's world position (the map position functions). */
  position?(): { x: number; y: number } | undefined;
  /** When an item's enchantment slot runs out (performance.now() ms), 0 or undefined for none. */
  enchantExpiry?(item: bigint, slot: number): number | undefined;
  /** The controlled unit's bar (PetBar). */
  readonly petBar?: PetBar;
  /** The player's ride (WorldClient.vehicle), its seat and vehicle records, leaving it, another unit's transport. */
  vehicle?(): { guid: bigint; seat: number; seated: boolean } | undefined;
  vehicleSeat?(): { seat: { flags: number; uiSkin: number; flagsB: number }; vehicle: { flags: number; seats: number[]; uiIndicator: number } } | undefined;
  switchSeat?(seat: number): void;
  vehicleIndicator?(id: number): { texture: string; seats: { seat: number; x: number; y: number }[] } | undefined;
  exitVehicle?(): void;
  transportOf?(guid: bigint): bigint | undefined;
  /** The pending summon (summoner, area, deadline in performance.now() ms). */
  summon?(): { summoner: bigint; area: number; until: number } | undefined;
  controlled?(): boolean;
  framerate?(): number;
  heldButtons?(): ReadonlySet<string>;
  /** GetInventoryAlertStatus's table. */
  inventoryAlerts?(): readonly number[];
  /** The player's combo points and the unit they are on. */
  combo?(): { target: bigint; points: number };
  /** What the action bar's counts read (ActionCounts.ts). */
  readonly actionCounts?: ActionCountHost;
  /** The player's movement flags (the page's mover). */
  playerMoveFlags?(): number;
  /** Whether a unit moves now (a path, or a player's movement flags). */
  unitMoving?(guid: bigint): boolean;
  /** Where a known object (or the player) is now, as it is drawn. */
  positionOf?(guid: bigint): { x: number; y: number; z: number } | undefined;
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
  creature?(entry: number): { rank: number; type: number; family?: number; title: string; typeFlags: number; healthMod?: number; powerMod?: number } | undefined;
  /** The player's party or raid. */
  readonly group?: Group;
  /** The saved instances (SMSG_RAID_INSTANCE_INFO). */
  readonly savedInstances?: () => { map: number; difficulty: number; id: bigint; locked: boolean; extended: boolean; reset: number }[];
  /** An instance's name with its difficulty (Wow.exe 0x4fe070). */
  readonly instanceName?: (map: number, difficulty: number) => string | undefined;
  /** Dungeon and raid difficulty, and resetting instances (Difficulty.ts). */
  readonly instances?: Instances;
  /** The macros (Macros.ts) and the macro icon lists (macroIconLists). */
  readonly macros?: Macros;
  macroIcons?(): { macro: string[]; item: string[] } | undefined;
  /** The player's speed now (the mover's), for GetUnitSpeed. */
  playerSpeed?(): number;
  /** Sends a world packet (title choice and other requests without a module of their own). */
  send(opcode: number, payload: Uint8Array): void;
}

/** What each runtime's world API does when the character enters the world (see worldStart). */
const STARTS = new WeakMap<UiRuntime, () => void>();

/**
 * The events the engine fires once the world interface is loaded: saved settings, the chat colors,
 * the chat windows (applied by FloatingChatFrame_Update), login, entering the world.
 */
/**
 * The placeholder bodies of engine functions this client does not do yet (the RE ledger's "stub"
 * rows). Blizzard's interface keeps calling them quietly; an add-on that calls one gets a named
 * error (src/client/ClientApi.ts guardPlaceholders).
 */
export const PLACEHOLDERS = Object.freeze({
  nothing: (() => 0) as (vm: Lua) => number,
  nil: (vm: Lua) => { vm.pushNil(); return 1; },
  zero: (vm: Lua) => { vm.pushNumber(0); return 1; },
});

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
  "GuildRoster", "QueryGuildEventLog", "LeaveBattlefield", "RequestBattlefieldScoreData",
  "VehicleAimUpStart", "VehicleAimUpStop", "VehicleAimDownStart", "VehicleAimDownStop", "SignPetition", "OfferPetition",
  "TurnInGuildCharter", "RefreshLFGList", "CancelSkillUps", "DropCursorMoney", "SetupFullscreenScale",
]);

/** World functions whose effect does not exist in Milestone 1 (no sound, no 3D, no voice chat). */
export const WORLD_NOT_IN_M1 = Object.freeze([
  "PlayMusic", "StopMusic", "VoiceChat_StopPlayingLoopbackSound",
  // The world map's and minimap's drawing (Milestone 2).
  "SetMapToCurrentZone", "SetMapZoom", "UpdateMapHighlight",
]);

export function installWorldApi(runtime: UiRuntime, host: WorldHost): void {
  installCommonApi(runtime, host);
  installGroupApi(runtime, {
    group: host.group, world: host.world, characters: host.characters,
    level: () => host.world.player.level, zone: () => host.world.player.zone,
    visible: (guid) => host.world.objects.has(guid),
    canAssist: (guid) => (reactionOf(host.world.player, host.world.resolveUnit?.(guid)) ?? 0) >= 5,
    isPlayer: (guid) => host.world.resolveUnit?.(guid)?.isPlayer === true,
    now: () => performance.now(),
    hasAura: (guid, spellId) => [...(host.auras?.of(guid, false) ?? []), ...(host.auras?.of(guid, true) ?? [])].some((aura) => aura.spellId === spellId),
  });
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  // GetUnitSpeed(unit) (Wow.exe 0x613290): the speed of the unit's movement now (0 standing; 0 for a
  // unit the client does not know): the player's from the mover, another's from its path.
  fn("GetUnitSpeed", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: GetUnitSpeed("unit")');
    const guid = host.world.guidOf(vm.toString(1) ?? "");
    let speed = 0;
    if (guid === host.world.player.guid) speed = host.playerSpeed?.() ?? 0;
    else if (guid !== undefined) {
      const path = host.world.objects.get(guid)?.path;
      const now = performance.now();
      if (path && now < path.start + path.duration) speed = pathSpeed(path);
    }
    vm.pushNumber(speed);
    return 1;
  });
  const { nothing, nil, zero } = PLACEHOLDERS;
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

  // SendAddonMessage(prefix, text[, type[, target]]) (Wow.exe 0x500560): "prefix<TAB>text" (at most
  // 2999 bytes) as CMSG_MESSAGECHAT in LANG_ADDON (0xFFFFFFFF). PARTY by default; RAID outside a raid
  // goes to PARTY; only PARTY, RAID, GUILD, BATTLEGROUND and WHISPER, any case; PARTY without a party
  // sends nothing; WHISPER needs a target. The receiving side is Chat.#addon (CHAT_MSG_ADDON).
  fn("SendAddonMessage", (vm) => {
    const prefix = vm.toString(1) ?? "";
    const text = vm.toString(2) ?? "";
    if (!prefix && !text) return vm.raise('Usage: SendAddonMessage("prefix", "message" [,"type"] [,"target"])');
    let type = "PARTY";
    if (vm.type(3) === LuaType.String || vm.type(3) === LuaType.Number) {
      type = (vm.toString(3) ?? "").toUpperCase();
      if (!["PARTY", "RAID", "GUILD", "BATTLEGROUND", "WHISPER"].includes(type)) return vm.raise("Unknown addon chat type");
      if (type === "RAID" && (world.group?.raid.length ?? 0) === 0) type = "PARTY";
    }
    if (type === "PARTY" && !(world.group?.party.some((guid) => guid !== 0n) ?? false)) return 0;
    const target = vm.toString(4);
    if (type === "WHISPER" && !target) return vm.raise("SendAddonMessage(): Whisper message missing target player!");
    const bytes = new TextEncoder().encode(`${prefix}\t${text}`);
    const message = bytes.length > 2999 ? new TextDecoder().decode(bytes.subarray(0, 2999)).replace(/�$/, "") : `${prefix}\t${text}`;
    host.chat.send(message, type, 0xffffffff, type === "WHISPER" ? target : undefined);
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
  const floatField = (unit: UnitState, field: number) => new Float32Array(Uint32Array.of(unit.fields.get(field) ?? 0).buffer)[0]!;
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
  /**
   * Whether two players may trade (0x729b30): neither charms anything (UNIT_FIELD_CHARM) and their
   * faction templates are of one group (FactionTemplate.dbc field 3; either unknown counts as one),
   * and the player cannot attack the other (as UnitCanAttack answers).
   */
  const sameSide = (a: UnitState | undefined, b: UnitState | undefined): boolean => {
    if (!a || !b || a === b) return false;
    const charm = (unit: UnitState) => (unit.fields.get(F.UNIT_FIELD_CHARM) ?? 0) | (unit.fields.get(F.UNIT_FIELD_CHARM + 1) ?? 0);
    if (charm(a) !== 0 || charm(b) !== 0) return false;
    const group = (unit: UnitState) => tables.template(unit.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0)?.group;
    const [ga, gb] = [group(a), group(b)];
    if (ga !== undefined && gb !== undefined && ga !== gb) return false;
    const r = reactionOf(a, b);
    return !(r !== undefined && r <= 4 && !(isPlayer(a) && isPlayer(b) && r === 4));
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
  // UnitIsDead (0x60f480) and UnitIsDeadOrGhost (0x60f680). A unit in sight is dead at health 0;
  // UnitIsDeadOrGhost asks the object's own test (vtable +0x128): health 0 for a creature
  // (CGUnit_C 0x716490), health 0 or PLAYER_FLAGS_GHOST 0x10 for a player (CGPlayer_C 0x6dac10).
  // One feigning death (UNIT_DYNAMIC_FLAGS 0x20) counts as dead for anyone outside its group
  // (0x512a30). A group member out of sight: its SMSG_PARTY_MEMBER_STATS status, dead 0x4, ghost 0x8.
  const deadTest = (vm: Lua, name: string, ghost: boolean): number => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise(`Usage: ${name}("unit")`);
    const unit = unitAt(vm, 1);
    if (unit === undefined) return flag(vm, false);
    if (unit !== world.player && !world.objects.has(unit.guid)) {
      const status = host.group?.stats.get(unit.guid)?.status ?? 0;
      return flag(vm, (status & (ghost ? 0xc : 0x4)) !== 0);
    }
    const dead = unit.maxHealth !== undefined && (unit.health ?? 0) <= 0;
    const ghostFlag = ghost && (unit === world.player || unit.isPlayer === true) && ((unit.fields.get(F.PLAYER_FLAGS) ?? 0) & 0x10) !== 0;
    if (dead || ghostFlag) return flag(vm, true);
    const member = unit !== world.player && (world.group?.members.some((m) => m.guid === unit.guid) ?? false);
    return flag(vm, ((unit.fields.get(F.UNIT_DYNAMIC_FLAGS) ?? 0) & 0x20) !== 0 && !member);
  };
  fn("UnitIsDead", (vm) => deadTest(vm, "UnitIsDead", false));
  // UnitIsGhost(unit) (0x60f580): a player in sight with PLAYER_FLAGS_GHOST (0x10); a group member
  // out of sight by its SMSG_PARTY_MEMBER_STATS status, ghost 0x8.
  const isGhost = (unit: UnitState | undefined) => {
    if (unit === undefined) return false;
    if (unit !== world.player && !world.objects.has(unit.guid)) return ((host.group?.stats.get(unit.guid)?.status ?? 0) & 0x8) !== 0;
    return (unit === world.player || unit.isPlayer === true) && ((unit.fields.get(F.PLAYER_FLAGS) ?? 0) & 0x10) !== 0;
  };
  fn("UnitIsGhost", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: UnitIsGhost("unit")');
    return flag(vm, isGhost(unitAt(vm, 1)));
  });
  fn("UnitIsDeadOrGhost", (vm) => deadTest(vm, "UnitIsDeadOrGhost", true));
  // A group member out of sight is connected while the group list says so.
  fn("UnitIsConnected", (vm) => {
    const unit = unitAt(vm, 1);
    const member = unit && host.group?.member(unit.guid);
    return flag(vm, unit !== undefined && (member === undefined || member.online));
  });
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
  // Unit states from their fields (Wow.exe; +0xd0 is the unit's own fields):
  // - UnitIsPVPFreeForAll 0x60cfb0: UNIT_FIELD_BYTES_2 byte 1 bit 0x04 (UNIT_BYTE2_FLAG_FFA_PVP);
  //   UnitIsPVPSanctuary 0x60cf20: its bit 0x08.
  // - UnitIsAFK 0x60cc30 / UnitIsDND 0x60cd50: PLAYER_FLAGS bits 0x2 / 0x4.
  // - UnitIsCharmed 0x60d7d0: UNIT_FIELD_CHARMEDBY set; UnitIsPossessed 0x60d860: UNIT_FLAG_POSSESSED
  //   (0x01000000). UnitOnTaxi 0x60f350: UNIT_FLAG_TAXI_FLIGHT (0x100000).
  // - UnitIsTapped 0x611130 / ByPlayer 0x6111b0 / ByAllThreatList 0x611230: UNIT_DYNAMIC_FLAGS 0x4 /
  //   0x8 / 0x80. UnitIsCorpse 0x60c6f0: the object's type mask has 0x80.
  // - UnitIsTrivial 0x6112b0 -> 0x6de130: not a player, and the player is more levels above it than
  //   the table at 0xa31bb8 allows for the player's level / 5 (4 4 5 5 6 6 7 7, then 8).
  // The usage errors for no unit string where the client gives them.
  const unitString = (vm: Lua, name: string) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise(`Usage: ${name}("unit")`);
    return unitAt(vm, 1);
  };
  const fieldBit = (unit: UnitState | undefined, field: number, bit: number) => ((unit?.fields.get(field) ?? 0) & bit) !== 0;
  fn("UnitIsPVPFreeForAll", (vm) => flag(vm, fieldBit(unitString(vm, "UnitIsPVPFreeForAll"), F.UNIT_FIELD_BYTES_2, 0x04 << 8)));
  fn("UnitIsPVPSanctuary", (vm) => flag(vm, fieldBit(unitAt(vm, 1), F.UNIT_FIELD_BYTES_2, 0x08 << 8)));
  fn("UnitIsAFK", (vm) => flag(vm, fieldBit(unitString(vm, "UnitIsAFK"), F.PLAYER_FLAGS, 0x2)));
  fn("UnitIsDND", (vm) => flag(vm, fieldBit(unitString(vm, "UnitIsDND"), F.PLAYER_FLAGS, 0x4)));
  fn("UnitIsCharmed", (vm) => {
    const unit = unitAt(vm, 1);
    return flag(vm, (unit?.fields.get(F.UNIT_FIELD_CHARMEDBY) ?? 0) !== 0 || (unit?.fields.get(F.UNIT_FIELD_CHARMEDBY + 1) ?? 0) !== 0);
  });
  fn("UnitIsPossessed", (vm) => flag(vm, fieldBit(unitAt(vm, 1), F.UNIT_FIELD_FLAGS, 0x01000000)));
  // Vehicles (WorldClient.vehicle, the player's passenger state): UnitInVehicle 0x6133d0 (seated, state 3),
  // UnitUsingVehicle 0x6134a0 (boarding too), UnitControllingVehicle 0x613570 (seated in the control seat,
  // VehicleSeat flags 0x800), UnitHasVehicleUI 0x613740 (seat flags 0x20000000), UnitVehicleSkin 0x6137d0
  // (UISkin 0 "Natural", 1 "Mechanical"). Another unit counts as riding while it is on a vehicle
  // (its movement's transport is one); its seat's data are not read (not built).
  const ride = (vm: Lua) => {
    const token = vm.toString(1);
    const guid = token ? world.guidOf(token) : undefined;
    if (guid === undefined) return undefined;
    if (guid === world.player.guid) {
      const vehicle = host.vehicle?.();
      return vehicle ? { seated: vehicle.seated, seat: host.vehicleSeat?.()?.seat } : undefined;
    }
    const transport = host.transportOf?.(guid);
    return transport !== undefined && (transport >> 48n) === 0xf150n ? { seated: true, seat: undefined } : undefined;
  };
  // The vehicle bar (Wow.exe): IsVehicleAimAngleAdjustable 0x5f9f70 / IsVehicleAimPowerAdjustable 0x5f9fe0
  // (the controlled vehicle's Vehicle.dbc flags 0x400 / 0x800), CanSwitchVehicleSeat 0x608580 (seat flag
  // 0x4000000), UnitTargetsVehicleInRaidUI 0x613780 (the seat's FlagsB & 8), UnitVehicleSeatCount 0x613830
  // (seats with an id, 0x757470), GetVehicleUIIndicator(id) 0x614e60 (texture, seats) and
  // GetVehicleUIIndicatorSeat(id, index) 0x614ef0 (seat index, x, y), UnitSwitchToVehicleSeat 0x6139b0.
  // Not built: aiming (VehicleAimRequestNormAngle 0x5fb8c0 asks nothing yet), UnitVehicleSeatInfo
  // (0x7579e0), other units' seat counts.
  const controlled = () => { const v = host.vehicle?.(); const info = host.vehicleSeat?.(); return v?.seated && info && (info.seat.flags & 0x800) ? info : undefined; };
  fn("IsVehicleAimAngleAdjustable", (vm) => flag(vm, ((controlled()?.vehicle.flags ?? 0) & 0x400) !== 0));
  fn("IsVehicleAimPowerAdjustable", (vm) => flag(vm, ((controlled()?.vehicle.flags ?? 0) & 0x800) !== 0));
  fn("VehicleAimRequestNormAngle", () => 0);
  fn("CanSwitchVehicleSeat", (vm) => { vm.push(host.vehicle?.()?.seated === true && ((host.vehicleSeat?.()?.seat.flags ?? 0) & 0x4000000) !== 0); return 1; });
  fn("UnitTargetsVehicleInRaidUI", (vm) => { const r = ride(vm); vm.push(((r?.seat?.flagsB ?? 0) & 8) !== 0); return 1; });
  fn("UnitVehicleSeatCount", (vm) => {
    const token = vm.toString(1);
    const own = token !== undefined && world.guidOf(token) === world.player.guid ? host.vehicleSeat?.()?.vehicle : undefined;
    vm.pushNumber(own ? own.seats.filter((seat) => seat > 0).length : 0);
    return 1;
  });
  fn("GetVehicleUIIndicator", (vm) => {
    const id = vm.toNumber(1);
    if (id === undefined) return vm.raise("Usage: GetVehicleUIIndicator(indicatorID)");
    const indicator = host.vehicleIndicator?.(Math.trunc(id));
    if (!indicator) return 0;
    vm.pushString(indicator.texture); vm.pushNumber(indicator.seats.length);
    return 2;
  });
  fn("GetVehicleUIIndicatorSeat", (vm) => {
    const id = vm.toNumber(1), index = vm.toNumber(2);
    if (id === undefined || index === undefined) return vm.raise("Usage: GetVehicleUIIndicatorSeat(indicatorID, indicatorSeatIndex)");
    const seat = host.vehicleIndicator?.(Math.trunc(id))?.seats[Math.trunc(index) - 1];
    if (!seat) return 0;
    vm.pushNumber(seat.seat); vm.pushNumber(seat.x); vm.pushNumber(seat.y);
    return 3;
  });
  fn("UnitSwitchToVehicleSeat", (vm) => {
    const token = vm.toString(1);
    if (token !== undefined && world.guidOf(token) === world.player.guid) host.switchSeat?.(Math.trunc(vm.toNumber(2) ?? 0) - 1);
    return 0;
  });
  fn("UnitInVehicle", (vm) => {
    if (vm.toString(1) === undefined) return vm.raise('Usage: UnitInVehicle("unit")');
    return flag(vm, ride(vm)?.seated === true);
  });
  fn("UnitUsingVehicle", (vm) => {
    if (vm.toString(1) === undefined) return vm.raise('Usage: UnitUsingVehicle("unit")');
    return flag(vm, ride(vm) !== undefined);
  });
  fn("UnitControllingVehicle", (vm) => { const r = ride(vm); vm.push(r?.seated === true && ((r.seat?.flags ?? 0) & 0x800) !== 0); return 1; });
  fn("UnitHasVehicleUI", (vm) => { const r = ride(vm); vm.push(((r?.seat?.flags ?? 0) & 0x20000000) !== 0); return 1; });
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
  // UnitIsFeignDeath(unit) (0x60f3d0): a party or raid member (0x512a30) with UNIT_DYNAMIC_FLAGS 0x20.
  fn("UnitIsFeignDeath", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: UnitIsFeignDeath("unit")');
    const unit = unitAt(vm, 1);
    const member = unit !== undefined && unit !== world.player && (world.group?.members.some((m) => m.guid === unit.guid) ?? false);
    return flag(vm, member && ((unit!.fields.get(F.UNIT_DYNAMIC_FLAGS) ?? 0) & 0x20) !== 0);
  });
  // UnitIsControlling(unit) (0x613c90): its UNIT_FIELD_CHARM, else its UNIT_FIELD_SUMMON, is set.
  fn("UnitIsControlling", (vm) => {
    const unit = unitAt(vm, 1);
    const word = (field: number) => ((unit?.fields.get(field) ?? 0) | (unit?.fields.get(field + 1) ?? 0)) !== 0;
    return flag(vm, unit !== undefined && (word(F.UNIT_FIELD_CHARM) || word(F.UNIT_FIELD_SUMMON)));
  });
  // UnitInVehicleControlSeat(unit) (0x613700 -> 0x613600): its seat's flag 0x800 (the seat controls).
  // Not built: another unit's seat (only the player's is known here).
  fn("UnitInVehicleControlSeat", (vm) => { vm.pushBoolean(((ride(vm)?.seat?.flags ?? 0) & 0x800) !== 0); return 1; });
  // CancelShapeshiftForm (0x53de60 -> 0x726ce0): in a form, the player's aura whose spell shapeshifts
  // (an effect with aura 36) is cancelled.
  fn("CancelShapeshiftForm", () => {
    if (!world.player.shapeshiftForm || !host.auras) return 0;
    const form = host.auras.of(world.player.guid, false)
      .find((aura) => host.spells.records.get(aura.spellId)?.text.effects.some((effect) => effect.aura === 36));
    if (form) host.auras.cancel(form.spellId);
    return 0;
  });
  // CancelItemTempEnchantment(1 | 2) (0x8021d0): the main or off hand's temporary enchantment, when an
  // item is there: CMSG_CANCEL_TEMP_ENCHANTMENT (u32 slot 15 | 16, 0x6d7120).
  fn("CancelItemTempEnchantment", (vm) => {
    const slot = vm.toNumber(1);
    if (slot === undefined || (Math.trunc(slot) !== 1 && Math.trunc(slot) !== 2)) return vm.raise("Usage: CancelItemTempEnchantment(slot)");
    if (!host.inventory.slot(Math.trunc(slot) + 14)) return 0;
    host.send(OPCODES.CMSG_CANCEL_TEMP_ENCHANTMENT, new PacketWriter().u32(Math.trunc(slot) + 14).toUint8Array());
    return 0;
  });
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
  // ShowingHelm / ShowingCloak (0x51bfd0 / 0x51c040): PLAYER_FLAGS 0x400 / 0x800 clear. ShowHelm(flag) /
  // ShowCloak(flag) (0x51c0b0 / 0x51c100, the flag read by 0x815500, 1 by default): when it differs from
  // the flag, CMSG_SHOWING_HELM / CMSG_SHOWING_CLOAK (u8 show) (0x6e0e00 / 0x6dd0f0 and their twins).
  // Not built: the model's own change before the server's answer.
  const playerFlag = (bit: number) => ((world.player.fields.get(F.PLAYER_FLAGS) ?? 0) & bit) !== 0;
  fn("ShowingHelm", (vm) => flag(vm, !playerFlag(0x400)));
  fn("ShowingCloak", (vm) => flag(vm, !playerFlag(0x800)));
  fn("ShowHelm", (vm) => {
    const show = clientBoolean(vm, 1, true);
    if (show === playerFlag(0x400)) host.send(OPCODES.CMSG_SHOWING_HELM, Uint8Array.of(show ? 1 : 0));
    return 0;
  });
  fn("ShowCloak", (vm) => {
    const show = clientBoolean(vm, 1, true);
    if (show === playerFlag(0x800)) host.send(OPCODES.CMSG_SHOWING_CLOAK, Uint8Array.of(show ? 1 : 0));
    return 0;
  });
  // SetPortraitToTexture(texture or its name, file) (Wow.exe 0x516970 -> 0x619330): the file, cut round, on
  // the texture; its errors for a name no texture has or an object that is not one.
  fn("SetPortraitToTexture", (vm) => {
    let texture: unknown;
    if (vm.type(1) === LuaType.String) {
      vm.getGlobal(vm.toString(1)!);
      texture = runtime.objectAt(-1);
      vm.pop(1);
    }
    else if (vm.type(1) === LuaType.Table) {
      texture = runtime.objectAt(1);
      if (!texture) return vm.raise("SetPortraitToTexture(): Couldn't find 'this' in texture object");
      if (!(texture instanceof Texture)) return vm.raise("SetPortraitToTexture(): Wrong object type, expected texture");
    }
    if (!(texture instanceof Texture)) return vm.raise(`SetPortraitToTexture(): Couldn't find texture named '${vm.toString(1) ?? ""}'`);
    const file = vm.toString(2);
    if (file) { texture.file = file; texture.round = true; texture.portrait = undefined; texture.solid = undefined; }
    return 0;
  });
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
      // raceSide: 0 Alliance, 1 Horde (ChrRaces), as UnitFactionGroup reads it.
      faction: side !== undefined ? runtime.globalString(side === 0 ? "FACTION_ALLIANCE" : "FACTION_HORDE")
        : faction && faction.reputationIndex >= 0 ? faction.name : undefined,
      pvp: pvpFlagged(unit),
      skinnable: dead && creature ? skinningLine(unit.fields.get(F.UNIT_FIELD_FLAGS) ?? 0, creature.typeFlags) : undefined,
    }, (name) => runtime.globalString(name));
    const max = Math.max(1, unit.maxHealth ?? 1);
    return { lines, unit: { name: unit.name, token, guid: unit.guid }, statusBar: { min: 0, max, value: unit.health ?? 0 } };
  });
  fn("UnitIsTapped", (vm) => flag(vm, fieldBit(unitString(vm, "UnitIsTapped"), F.UNIT_DYNAMIC_FLAGS, 0x4)));
  fn("UnitIsTappedByPlayer", (vm) => flag(vm, fieldBit(unitString(vm, "UnitIsTappedByPlayer"), F.UNIT_DYNAMIC_FLAGS, 0x8)));
  fn("UnitIsTappedByAllThreatList", (vm) => flag(vm, fieldBit(unitString(vm, "UnitIsTappedByAllThreatList"), F.UNIT_DYNAMIC_FLAGS, 0x80)));
  const TRIVIAL_LEVELS = [4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8];
  fn("UnitIsTrivial", (vm) => {
    const unit = unitString(vm, "UnitIsTrivial");
    if (!unit || isPlayer(unit)) return flag(vm, false);
    const level = world.player.fields.get(F.UNIT_FIELD_LEVEL) ?? 0;
    const above = level - (unit.fields.get(F.UNIT_FIELD_LEVEL) ?? 0);
    const allowed = Math.trunc(level / 5) < 20 ? TRIVIAL_LEVELS[Math.trunc(level / 5)]! : 8;
    return flag(vm, above > 0 && above > allowed);
  });
  fn("UnitIsVisible", (vm) => flag(vm, unitAt(vm, 1) !== undefined));
  fn("UnitOnTaxi", (vm) => flag(vm, fieldBit(unitString(vm, "UnitOnTaxi"), F.UNIT_FIELD_FLAGS, 0x100000)));
  fn("UnitIsCorpse", (vm) => flag(vm, fieldBit(unitAt(vm, 1), O.OBJECT_FIELD_TYPE, 0x80)));
  fn("UnitPVPName", (vm) => { vm.push(unitAt(vm, 1)?.name); return 1; });
  fn("UnitPVPRank", zero);
  fn("UnitCharacterPoints", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetUnitName", (vm) => { vm.push(unitAt(vm, 1)?.name); return 1; });
  fn("IsResting", (vm) => flag(vm, Boolean(world.player.restedXp)));
  // GetComboPoints("unit"[, "target"]) (0x611670): for the player as a rogue (4) or druid (11) (its class,
  // UNIT_FIELD_BYTES_0 byte 1), the points when the second unit (else the target) is the one they are on
  // (0x513920); else 0. Not built: a vehicle's points (0x5d3520).
  fn("GetComboPoints", (vm) => {
    const token = vm.toString(1);
    if (token === undefined) return vm.raise('Usage: GetComboPoints("unit"[, "target"]');
    const combo = host.combo?.();
    let points = 0;
    if (combo && world.guidOf(token) === world.player.guid) {
      const classId = ((world.player.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0) >>> 8) & 0xff;
      const on = vm.toString(2) ? world.guidOf(vm.toString(2)!) ?? 0n : world.target ?? 0n;
      if ((classId === 4 || classId === 11) && on !== 0n && on === combo.target) points = combo.points;
    }
    vm.pushNumber(points);
    return 1;
  });
  fn("IsPossessBarVisible", nil);
  fn("HasVehicleActionBar", nil);
  fn("VehicleExit", () => { host.exitVehicle?.(); return 0; });

  // ------------------------------------------------------------------ the cursor
  // SetCursor(name or file) (Wow.exe 0x5104a0): one of its 52 names (POINT_CURSOR .. VEHICLE_ERROR_CURSOR)
  // or a texture file; nil puts the default back (0x616920), as ResetCursor (0x510920). The page shows
  // the image as its pointer (src/browser/Cursors.ts). Not built: the world's own cursor over units.
  fn("SetCursor", (vm) => {
    if (vm.type(1) === LuaType.None || vm.type(1) === LuaType.Nil) { runtime.cursorFile = undefined; return 0; }
    const name = vm.toString(1);
    if (!name) return vm.raise("Usage: SetCursor(\"cursor\" or nil)");
    runtime.cursorFile = cursorFile(name);
    vm.pushNumber(1);
    return 1;
  });
  fn("ResetCursor", () => { runtime.cursorFile = undefined; return 0; });
  // Repair mode is a merchant's; there are no merchants yet.
  // Cinematics come with the 3D world (Milestone 2): none ever plays.
  fn("InCinematic", nil);
  // Not tracked yet, so nothing to report: raid target icons (SMSG_RAID_TARGET_UPDATE), vehicles,
  // the focus, the raid roster, tapping by threat list, the PvP flag's timer, billing.
  fn("UnitVehicleSkin", (vm) => {
    const seat = ride(vm)?.seat;
    if (!seat) return 0;
    vm.pushString(["Natural", "Mechanical"][seat.uiSkin] ?? "");
    return 1;
  });
  fn("GetPVPTimer", (vm) => { vm.pushNumber(0); return 1; });
  fn("GetBillingTimeRested", nil);
  // SetUIVisibility(shown) (0x517c20: a boolean, true by default): WorldState.uiVisible. UIParent
  // itself is hidden or shown by the caller (TOGGLEUI).
  fn("SetUIVisibility", (vm) => { world.uiVisible = clientBoolean(vm, 1, true); return 0; });
  // No spell waits for a target and nothing can be targeted before Milestone 3: nothing to stop or clear.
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
  // TargetUnit("unit" or "name"[, exact]) (Wow.exe 0x525A30): a unit token targets its unit;
  // otherwise ClosestObjectMatch (0x520190, src/world/ClosestMatch.ts) picks the nearest visible unit
  // by name. Not done: group members out of sight by their cached names, the hostile-totem skip.
  fn("TargetUnit", (vm) => {
    const unit = unitAt(vm, 1);
    if (unit) { host.select?.(unit.guid); return 0; }
    const text = vm.toString(1);
    if (!text) return 0;
    const here = host.positionOf?.(world.player.guid);
    const candidates = [...world.objects.values()]
      .filter((object) => object.type === TYPE_ID.unit || object.type === TYPE_ID.player)
      .map((object) => {
        const self = object.guid === world.player.guid;
        const candidate = self ? world.player : world.resolveUnit?.(object.guid);
        const at = host.positionOf?.(object.guid);
        return {
          guid: object.guid, name: candidate?.name, self,
          distance: here && at ? Math.hypot(at.x - here.x, at.y - here.y, at.z - here.z) : undefined,
          deadOrFeigning: candidate !== undefined && ((candidate.maxHealth !== undefined && (candidate.health ?? 0) <= 0)
            || ((candidate.fields.get(F.UNIT_DYNAMIC_FLAGS) ?? 0) & 0x20) !== 0),
        };
      });
    const guid = closestUnitMatch(candidates, text, clientBoolean(vm, 2, false));
    if (guid !== undefined) host.select?.(guid);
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
  // RandomRoll(min, max) (0x516610): both strings or numbers, else its usage error; atoi each; nothing for
  // 0 and 0 or a negative min; MSG_RANDOM_ROLL (u32 min, u32 max) when min <= max <= 1000000.
  fn("RandomRoll", (vm) => {
    const isText = (i: number) => vm.type(i) === LuaType.String || vm.type(i) === LuaType.Number;
    if (!isText(1) || !isText(2)) return vm.raise('Usage: RandomRoll("max") or RandomRoll("min", "max")');
    const atoi = (i: number) => Number.parseInt(vm.toString(i) ?? "", 10) || 0;
    const min = atoi(1), max = atoi(2);
    if ((min === 0 && max === 0) || min < 0) return 0;
    if (min <= max && max <= 1000000) host.send(OPCODES.MSG_RANDOM_ROLL, new PacketWriter().u32(min).u32(max).toUint8Array());
    return 0;
  });
  // The summon (SMSG_SUMMON_REQUEST): GetSummonConfirmSummoner 0x516510 (the name, "" until known),
  // GetSummonConfirmAreaName 0x516580 (AreaTable's name), GetSummonConfirmTimeLeft 0x5164b0 (whole
  // seconds), ConfirmSummon 0x51b050 (refused while dead, stunned, fleeing, confused or in combat:
  // UNIT_FIELD_FLAGS 0x40000, 0x800000, 0x400000, 0x80000) and CancelSummon 0x51b110: CMSG_SUMMON_RESPONSE
  // (u64 summoner, u8 1 or 0).
  fn("GetSummonConfirmSummoner", (vm) => { const s = host.summon?.(); vm.pushString(s ? host.chat.nameOf(s.summoner) ?? "" : ""); return 1; });
  fn("GetSummonConfirmAreaName", (vm) => { const s = host.summon?.(); vm.pushString(s ? characters.zoneName(s.area) ?? "" : ""); return 1; });
  fn("GetSummonConfirmTimeLeft", (vm) => {
    const s = host.summon?.();
    vm.pushNumber(s ? Math.max(0, Math.trunc((s.until - performance.now()) / 1000)) : 0);
    return 1;
  });
  const answerSummon = (accept: boolean) => {
    const s = host.summon?.();
    if (s) host.send(OPCODES.CMSG_SUMMON_RESPONSE, new PacketWriter().u64(s.summoner).u8(accept ? 1 : 0).toUint8Array());
  };
  fn("ConfirmSummon", () => {
    const flags = world.player.fields.get(F.UNIT_FIELD_FLAGS) ?? 0;
    const dead = (world.player.fields.get(F.UNIT_FIELD_HEALTH) ?? 1) === 0;
    if (!dead && (flags & (0x40000 | 0x800000 | 0x400000 | 0x80000)) === 0) answerSummon(true);
    return 0;
  });
  fn("CancelSummon", () => { answerSummon(false); return 0; });
  // HasFullControl (0x611600): control not taken away (SMSG_CLIENT_CONTROL_UPDATE) and alive.
  fn("HasFullControl", (vm) => flag(vm, (host.controlled?.() ?? true) && (world.player.fields.get(F.UNIT_FIELD_HEALTH) ?? 1) > 0));
  // GetFramerate (0x510470): the frames drawn per second.
  fn("GetFramerate", (vm) => { vm.pushNumber(host.framerate?.() ?? 0); return 1; });
  // IsMouseButtonDown([button]) (0x5148b0): a number (1 left, 2 right, 3 middle, 4, 5) or a name; none: any.
  fn("IsMouseButtonDown", (vm) => {
    const held = host.heldButtons?.() ?? new Set<string>();
    const names = ["LeftButton", "RightButton", "MiddleButton", "Button4", "Button5"];
    if (vm.type(1) === LuaType.Number) return flag(vm, held.has(names[Math.trunc(vm.toNumber(1)!) - 1] ?? ""));
    if (vm.type(1) === LuaType.String) return flag(vm, held.has(vm.toString(1)!));
    return flag(vm, held.size > 0);
  });
  // GetInventoryAlertStatus(index) (0x5e7fa0): 0 fine, 1 low, 2 broken (InventoryAlerts.ts); 0 out of 1..12.
  fn("GetInventoryAlertStatus", (vm) => {
    const index = vm.toNumber(1);
    if (index === undefined) return vm.raise("Usage: GetInventoryAlertStatus(index)");
    vm.pushNumber(host.inventoryAlerts?.()[Math.round(index) - 1] ?? 0);
    return 1;
  });
  // GetWeaponEnchantInfo (0x5eaca0): for the main and the off hand (slots 15, 16), with a temporary
  // enchantment (ITEM_FIELD_ENCHANTMENT_2_1): 1, the milliseconds left (0x707120, from
  // SMSG_ITEM_ENCHANT_TIME_UPDATE; nil when the slot has no duration field, 0x5e8290) and the charges
  // (0x5e82c0, ITEM_FIELD_ENCHANTMENT_2_3 as a short); else nil, nil, nil. Not built: the item state bit
  // 0x2000 its first check reads.
  fn("GetWeaponEnchantInfo", (vm) => {
    for (const slot of [15, 16]) {
      const item = host.inventory?.slot(slot);
      const fields = item && world.items.get(item.guid);
      const id = fields?.get(I.ITEM_FIELD_ENCHANTMENT_1_1 + 3) ?? 0;
      if (!item || !fields || id === 0) { vm.pushNil(); vm.pushNil(); vm.pushNil(); continue; }
      vm.pushNumber(1);
      if ((fields.get(I.ITEM_FIELD_ENCHANTMENT_1_1 + 4) ?? 0) === 0) vm.pushNil();
      else vm.pushNumber(Math.max(0, Math.round((host.enchantExpiry?.(item.guid, 1) ?? 0) - performance.now())));
      vm.pushNumber(((fields.get(I.ITEM_FIELD_ENCHANTMENT_1_1 + 5) ?? 0) << 16) >> 16);
    }
    return 6;
  });
  fn("GetNumCompanions", zero);
  fn("GetCompanionInfo", nothing);
  fn("HasPetSpells", nil);
  fn("GetNumTrackingTypes", zero);
  fn("GetTrackingInfo", nothing);
  fn("GetTrackingTexture", nil);
  fn("GetGuildInfo", nothing);
  // IsInGuild() (Wow.exe 0x60DB20): 1 while the player's PLAYER_GUILDID field is set, else nil.
  fn("IsInGuild", (vm) => flag(vm, (world.player.fields.get(F.PLAYER_GUILDID) ?? 0) !== 0));
  fn("GetNumTalentTabs", zero);
  fn("GetNumTalentGroups", yes);
  fn("GetActiveTalentGroup", yes);
  fn("GetUnspentTalentPoints", zero);
  fn("GetNumQuestLogEntries", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  // There is no quest log or achievement tracking yet: no timed quests, no tracked achievements,
  // nothing to sort, no quests on the map.
  fn("GetQuestTimers", nothing);
  // The stable (PetStable.lua runs on UNIT_PET): no pet and no stable list, which the server sends
  // only at a stable master (SMSG_PET_STABLE_LIST). -1 is "none selected".
  fn("GetSelectedStablePet", (vm) => { vm.pushNumber(-1); return 1; });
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
  // UnitCreatureFamily (0x611820): the creature template's family (0x7153e0), CreatureFamily.dbc's name.
  // RequestRaidInfo (0x500be0): CMSG_REQUEST_RAID_INFO, no body. GetNumSavedInstances (0x4fca50).
  // GetSavedInstanceInfo(index) (0x4ff2c0): name (Map.dbc), instance id (its low word), seconds to
  // reset, difficulty + 1, locked, extended, the id's high word, isRaid (instance type 2), max
  // players (0x634ab0), difficulty name (MapDifficulty's global string); out of range: nil, 0, nil,
  // 0, false, false, 0, false, 0, "".
  // Action bar pages (Wow.exe): ChangeActionBarPage(page) 0x5a7f60, 1..6 ("ChangeActionBarPage() needs a
  // page in the range 1 to 6"), ACTIONBAR_PAGE_CHANGED when it is another; GetActionBarPage 0x5a7fd0.
  // GetActionBarToggles 0x5a8790: the four extra bars from PLAYER_FIELD_BYTES' third byte (1 or nil
  // each); SetActionBarToggles 0x5a8290: the four flags (0x815500) as a mask in CMSG_SET_ACTIONBAR_TOGGLES.
  // Not built: the possess bar's page 1 (0xc1e5a0) and the combat lockdown check (0x5191c0).
  let actionBarPage = 0;
  fn("ChangeActionBarPage", (vm) => {
    const page = Math.trunc(vm.toNumber(1) ?? 0) - 1;
    if (page < 0 || page > 5) return vm.raise("ChangeActionBarPage() needs a page in the range 1 to 6");
    // Protected out of combat (CanPerformAction 14, ActionBarFrame_Scripts).
    if (!runtime.protectedActions.canPerform(14, "ChangeActionBarPage")) return 0;
    if (page !== actionBarPage) { actionBarPage = page; runtime.fireEvent("ACTIONBAR_PAGE_CHANGED"); }
    return 0;
  });
  fn("GetActionBarPage", (vm) => { vm.pushNumber(actionBarPage + 1); return 1; });
  fn("GetActionBarToggles", (vm) => {
    const toggles = ((world.player.fields.get(F.PLAYER_FIELD_BYTES) ?? 0) >>> 16) & 0xff;
    for (let bar = 0; bar < 4; bar++) vm.push((toggles & (1 << bar)) !== 0 ? 1 : undefined);
    return 4;
  });
  fn("SetActionBarToggles", (vm) => {
    let mask = 0;
    for (let bar = 0; bar < 4; bar++) if (clientBoolean(vm, bar + 1, false)) mask |= 1 << bar;
    host.send(OPCODES.CMSG_SET_ACTIONBAR_TOGGLES, Uint8Array.of(mask));
    return 0;
  });
  fn("RequestRaidInfo", () => { host.send(OPCODES.CMSG_REQUEST_RAID_INFO, new Uint8Array()); return 0; });
  fn("GetNumSavedInstances", (vm) => { vm.pushNumber(host.savedInstances?.().length ?? 0); return 1; });
  fn("GetSavedInstanceInfo", (vm) => {
    const index = vm.toNumber(1);
    if (index === undefined) return vm.raise("Usage: GetSavedInstanceInfo(index)");
    const saved = host.savedInstances?.()[Math.round(index) - 1];
    const name = saved && tables.mapName(saved.map);
    if (!saved || name === undefined) {
      vm.pushNil(); vm.pushNumber(0); vm.pushNil(); vm.pushNumber(0); vm.pushBoolean(false); vm.pushBoolean(false);
      vm.pushNumber(0); vm.pushBoolean(false); vm.pushNumber(0); vm.pushString("");
      return 10;
    }
    const difficulty = tables.mapDifficulty(saved.map, saved.difficulty);
    vm.pushString(name);
    vm.pushNumber(Number(saved.id & 0xffffffffn));
    vm.pushNumber(saved.reset);
    vm.pushNumber(saved.difficulty + 1);
    vm.pushBoolean(saved.locked);
    vm.pushBoolean(saved.extended);
    vm.pushNumber(Number(saved.id >> 32n));
    vm.pushBoolean(tables.instanceType(saved.map) === 2);
    vm.pushNumber(difficulty?.maxPlayers ?? tables.mapMaxPlayers(saved.map));
    vm.pushString(difficulty?.difficultyString ? runtime.globalString(difficulty.difficultyString) ?? "" : "");
    return 10;
  });
  fn("UnitCreatureFamily", (vm) => {
    const unit = unitString(vm, "UnitCreatureFamily");
    const family = unit && !isPlayer(unit) && unit.entry ? host.creature?.(unit.entry)?.family : undefined;
    vm.push(family ? tables.creatureFamilyName(family) : undefined);
    return 1;
  });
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
  // GetActionText (0x5a7d90): a macro's or an equipment set's name; neither is built, so nil.
  // GetActionCount 0x5a7d10, IsConsumableAction 0x5a9c80, IsStackableAction 0x5a8720, IsEquippedAction
  // 0x5a8bc0 (ActionCounts.ts); each wants a number ("Usage: …(slot)").
  const counts = host.actionCounts;
  const slotArg = (vm: Lua, name: string) => (vm.toNumber(1) === undefined ? vm.raise(`Usage: ${name}(slot)`) : Math.trunc(vm.toNumber(1)!));
  fn("GetActionCount", (vm) => { const slot = slotArg(vm, "GetActionCount"); vm.pushNumber(counts ? actionCount(slot, counts) : 0); return 1; });
  fn("IsConsumableAction", (vm) => flag(vm, counts !== undefined && isConsumableAction(slotArg(vm, "IsConsumableAction"), counts)));
  fn("IsStackableAction", (vm) => flag(vm, counts !== undefined && isStackableAction(slotArg(vm, "IsStackableAction"), counts)));
  fn("IsEquippedAction", (vm) => flag(vm, counts !== undefined && isEquippedAction(slotArg(vm, "IsEquippedAction"), counts)));
  // Which of the four extra bars are shown: none, as for a new character.
  fn("GetMultiCastTotemSpells", nothing);
  fn("GetMultiCastBarOffset", zero);

  // ------------------------------------------------------------------ groups, PvP, queues, instances (none)
  fn("IsInInstance", (vm) => { vm.pushNil(); vm.pushString("none"); return 2; });
  fn("GetZonePVPInfo", nothing);
  fn("GetBattlefieldStatus", (vm) => { vm.pushString("none"); return 1; });
  fn("GetMaxBattlefieldID", zero);
  // GetBattlefieldInfo() (Wow.exe 0x54d770): the open battlemaster's list (SMSG_BATTLEFIELD_LIST, not
  // built); with none open it answers nothing, and BattlefieldFrame_Update stops there.
  fn("GetBattlefieldInfo", () => 0);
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
  // OffhandHasWeapon (0x5eac10): the off hand slot (16, 0x754390) holds an item of class 2, weapons (Item.dbc
  // field 1, 0x707220).
  fn("OffhandHasWeapon", (vm) => {
    const item = host.inventory?.slot(16);
    return flag(vm, item !== undefined && host.itemCache.get(item.entry)?.itemClass === 2);
  });
  fn("GetAdjustedSkillPoints", zero);
  // Loot rolls (LootRolls.ts): GetLootRollItemInfo(id) 0x5889d0 (texture, name, count, quality,
  // bindOnPickUp, canNeed, canGreed, canDisenchant, the three reasons, the disenchant skill),
  // GetLootRollItemLink 0x588c00, GetLootRollTimeLeft 0x588cc0 (ms), RollOnLoot 0x588d60 /
  // ConfirmLootRoll 0x588dd0. The master looter: GetMasterLootCandidate(index) 0x588920 (the
  // candidate's name), GiveMasterLoot(slot, index) 0x589600 (CMSG_LOOT_MASTER_GIVE: the loot's
  // object, the slot, the candidate).
  const rollOf = (vm: Lua, name: string) => {
    const id = vm.toNumber(1);
    if (id === undefined) return vm.raise(`Usage: ${name}(id)`);
    return host.lootRolls?.rolls.get(Math.round(id));
  };
  fn("GetLootRollItemInfo", (vm) => {
    const roll = rollOf(vm, "GetLootRollItemInfo");
    const item = roll && host.items.records.get(roll.item);
    const template = roll && host.itemCache.get(roll.item);
    if (!roll || !template) return 0;
    vm.pushString(item?.icon || "Interface\Icons\INV_Misc_QuestionMark");
    vm.pushString(template.name);
    vm.pushNumber(roll.count);
    vm.pushNumber(template.quality);
    vm.push(template.bonding === 1 ? 1 : undefined);
    for (const bit of [2, 4, 8]) vm.push((roll.mask & bit) !== 0 ? 1 : undefined);
    for (const reason of roll.reasons) vm.pushNumber(reason);
    vm.pushNumber(template.requiredDisenchantSkill);
    return 12;
  });
  fn("GetLootRollItemLink", (vm) => {
    const roll = rollOf(vm, "GetLootRollItemLink");
    const template = roll && host.itemCache.get(roll.item);
    vm.push(roll && template ? `${itemQualityColor(template.quality).hex}|Hitem:${roll.item}:0:0:0:0:0:${roll.property}:0:${world.player.level}|h[${template.name}]|h|r` : undefined);
    return 1;
  });
  fn("GetLootRollTimeLeft", (vm) => {
    const roll = rollOf(vm, "GetLootRollTimeLeft");
    vm.pushNumber(roll ? Math.max(0, roll.end - performance.now()) : 0);
    return 1;
  });
  for (const [name, confirmed] of [["RollOnLoot", false], ["ConfirmLootRoll", true]] as const) {
    fn(name, (vm) => {
      const id = vm.toNumber(1), type = vm.toNumber(2);
      if (id === undefined || type === undefined) return vm.raise(`Usage: ${name}(id, rollType)`);
      host.lootRolls?.roll(Math.round(id), Math.trunc(type), confirmed);
      return 0;
    });
  }
  fn("GetMasterLootCandidate", (vm) => {
    const index = vm.toNumber(1);
    if (index === undefined) return vm.raise("Usage: GetMasterLootCandidate(index)");
    const guid = host.lootRolls?.candidates[Math.round(index) - 1];
    vm.push(guid ? host.chat?.nameOf(guid) ?? (guid === world.player.guid ? world.player.name : undefined) : undefined);
    return 1;
  });
  fn("GiveMasterLoot", (vm) => {
    const slot = vm.toNumber(1), index = vm.toNumber(2);
    if (slot === undefined || index === undefined) return vm.raise("Usage: GiveMasterLoot(slot, index)");
    const target = host.lootRolls?.candidates[Math.round(index) - 1];
    const object = host.loot?.guid;
    // The row's own server slot: with coin on the corpse, row 1 is the coin and row 2 the first item.
    const wire = host.loot?.wireSlot(Math.round(slot));
    if (target && object !== undefined && wire !== undefined) host.send(OPCODES.CMSG_LOOT_MASTER_GIVE, new PacketWriter().u64(object).u8(wire).u64(target).toUint8Array());
    return 0;
  });
  fn("SetWhoToUI", nothing);
  fn("SetGuildRosterSelection", nothing);
  fn("GetGuildRosterSelection", zero);
  fn("GetPossessInfo", nothing);
  fn("IsXPUserDisabled", nil);
  // Bank bag slots bought, and whether all are.
  fn("GetNumBankSlots", (vm) => { vm.pushNumber(0); vm.pushNil(); return 2; });
  fn("GetTotemInfo", nothing);
  // Tutorials are shown from the server's tutorial flags; none are triggered by the client here.
  fn("TriggerTutorial", nothing);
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
  // Difficulty (Difficulty.ts): GetDungeonDifficulty 0x515790 / GetRaidDifficulty 0x515810 (the one in
  // effect + 1, the own + 1), SetDungeonDifficulty 0x526050 / SetRaidDifficulty 0x5261a0 (a number,
  // else their usage error), ResetInstances 0x515630.
  const instances = host.instances;
  fn("GetDungeonDifficulty", (vm) => { vm.pushNumber((instances?.currentDungeon ?? 0) + 1); vm.pushNumber((instances?.dungeon ?? 0) + 1); return 2; });
  fn("GetRaidDifficulty", (vm) => { vm.pushNumber((instances?.currentRaid ?? 0) + 1); vm.pushNumber((instances?.raid ?? 0) + 1); return 2; });
  fn("SetDungeonDifficulty", (vm) => {
    const value = vm.toNumber(1);
    if (value === undefined) return vm.raise("Usage: SetDungeonDifficulty(difficulty)");
    instances?.luaSetDungeon(value);
    return 0;
  });
  fn("SetRaidDifficulty", (vm) => {
    const value = vm.toNumber(1);
    if (value === undefined) return vm.raise("Usage: SetRaidDifficulty(difficulty)");
    instances?.luaSetRaid(value);
    return 0;
  });
  fn("ResetInstances", () => { instances?.resetInstances(); return 0; });
  // The difficulty switch inside a raid (the portrait menu): CanChangePlayerDifficulty (0x52d000)
  // answers whether the player may (0x52cbc0: the map is a raid, Map.dbc instance type 2, whose
  // difficulty can be switched inside, flag 0x100 (0x519640), and the player leads the group) and
  // whether the switch's cooldown is over (0xbd1984, set by SMSG_CHANGEPLAYER_DIFFICULTY_RESULT
  // code 6: not built, AzerothCore never sends it). ChangePlayerDifficulty(difficulty) (0x52e420 ->
  // 0x52d8d0): 0 or 1 sends CMSG_CHANGEPLAYER_DIFFICULTY (u32), when allowed. AzerothCore ignores it.
  const mayChangeDifficulty = () => {
    const map = world.player.map;
    const leader = host.group?.leader;
    return tables.instanceType(map) === 2 && (tables.mapFlags(map) & 0x100) !== 0 && (host.group?.members.length ?? 0) > 0 && leader === world.player.guid;
  };
  fn("CanChangePlayerDifficulty", (vm) => { vm.pushBoolean(mayChangeDifficulty()); vm.pushBoolean(true); return 2; });
  fn("ChangePlayerDifficulty", (vm) => {
    if (vm.type(1) !== LuaType.Number && vm.type(1) !== LuaType.String) return vm.raise('Usage: SetPlayerDifficulty("difficulty")');
    const difficulty = Math.trunc(vm.toNumber(1) ?? -1);
    if (mayChangeDifficulty() && difficulty >= 0 && difficulty < 2) host.send(OPCODES.CMSG_CHANGEPLAYER_DIFFICULTY, new PacketWriter().u32(difficulty).toUint8Array());
    return 0;
  });
  // The lock warning (Instances.ts): GetInstanceLockTimeRemaining 0x516340, RespondInstanceLock 0x613ed0.
  fn("GetInstanceLockTimeRemaining", (vm) => {
    const [seconds, extending, total, killed] = instances?.lockRemaining() ?? [0, false, 0, 0];
    vm.pushNumber(seconds); vm.push(extending); vm.pushNumber(total); vm.pushNumber(killed);
    return 4;
  });
  fn("GetInstanceBootTimeRemaining", (vm) => { vm.pushNumber(instances?.bootRemaining() ?? 0); return 1; });
  fn("RespondInstanceLock", (vm) => { instances?.respondLock(clientBoolean(vm, 1, false)); return 0; });
  // SetSavedInstanceExtend(index, extend) (0x50dc10): a number and a boolean, else nothing; a saved
  // instance's extended flag, the system line RAID_INSTANCE_LOCK_EXTENDED / _NOT_EXTENDED with its
  // name and difficulty (0x4fe070), and CMSG_SET_SAVED_INSTANCE_EXTEND (u32 map, u32 difficulty, u8).
  fn("SetSavedInstanceExtend", (vm) => {
    const index = vm.toNumber(1);
    if (index === undefined || vm.type(2) !== LuaType.Boolean) return 0;
    const extend = vm.toBoolean(2);
    const saved = host.savedInstances?.()[Math.round(index) - 1];
    if (!saved) return 0;
    saved.extended = extend;
    const format = runtime.globalString(extend ? "RAID_INSTANCE_LOCK_EXTENDED" : "RAID_INSTANCE_LOCK_NOT_EXTENDED");
    if (format) runtime.fireEvent("CHAT_MSG_SYSTEM", formatString(format, host.instanceName?.(saved.map, saved.difficulty) ?? ""), "", "", "", "", "", 0, 0, "", 0, 0, "");
    host.send(OPCODES.CMSG_SET_SAVED_INSTANCE_EXTEND, new PacketWriter().u32(saved.map).u32(saved.difficulty).u8(extend ? 1 : 0).toUint8Array());
    return 0;
  });
  // UnitInRange("unit") (0x612f10): 1 for a party (0x52d310) or raid (0x573200) member in sight within 40
  // yards (0xa0ff3c; 3D, at most), else nil. CheckInteractDistance("unit", 1..4) (0x51b240): 1 when the
  // squared 3D distance is under the index's (0xac8a64..0xac8a70: 1 inspect 900, 2 trade 123.46,
  // 3 duel 100, 4 follow 900), else nil.
  const between = (guid: bigint | undefined) => {
    const a = guid === undefined ? undefined : host.positionOf?.(guid);
    const b = host.positionOf?.(world.player.guid);
    return a && b ? (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2 : undefined;
  };
  fn("UnitInRange", (vm) => {
    const token = vm.toString(1);
    if (token === undefined) return vm.raise('Usage: UnitInRange("unit")');
    const guid = world.guidOf(token);
    const group = host.group;
    const member = guid !== undefined && group !== undefined && (group.party.includes(guid) || group.raid.some((m) => m.guid === guid));
    const d2 = member ? between(guid) : undefined;
    vm.push(d2 !== undefined && Math.sqrt(d2) <= 40 ? 1 : undefined);
    return 1;
  });
  const INTERACT_DISTANCE2 = [900, 123.45677947998047, 100, 900];
  fn("CheckInteractDistance", (vm) => {
    const token = vm.toString(1), index = vm.toNumber(2);
    if (token === undefined || index === undefined) return vm.raise('Usage: CheckInteractDistance("unit", distIndex)');
    const limit = INTERACT_DISTANCE2[Math.round(index) - 1];
    const d2 = limit === undefined ? undefined : between(world.guidOf(token));
    vm.push(d2 !== undefined && d2 < limit! ? 1 : undefined);
    return 1;
  });
  fn("GetGuildRosterMOTD", (vm) => { vm.pushString(""); return 1; });
  fn("InitWorldMapPing", nothing);
  fn("GetAttackPowerForStat", zero);
  // Rank name and number; rank 0 (no PvP rank) has no name.
  fn("GetPVPRankInfo", (vm) => { vm.pushNil(); vm.pushNumber(0); return 2; });
  fn("GetCurrentArenaSeason", zero);
  // Seconds until the next Wintergrasp battle: not known (the server sends it as a world state).
  fn("GetWintergraspWaitTime", nil);
  fn("GetPreviousArenaSeason", zero);
  // name, type, difficulty index, difficulty name, max players, player difficulty, dynamic: the open world.
  // GetInstanceInfo (0x51a8c0): the map's name, its instance type ("none", "party", "raid", "pvp",
  // "arena", 0xac8074), the instance's difficulty + 1 (0xbd0894, SMSG_INSTANCE_DIFFICULTY), its
  // MapDifficulty.dbc row's difficulty string (as a global string) and max players (0x634950: the
  // row's own, +0x14), the dynamic difficulty (0xbd1980) and whether the map's flag 0x100 lets it
  // change inside. Without a Map.dbc row: nil, "none", 0, "", 0, 0, nil. GetInstanceDifficulty
  // (0x515750): the instance's difficulty + 1.
  const INSTANCE_TYPES = ["none", "party", "raid", "pvp", "arena"];
  const instanceDifficulty = () => host.instances?.instance ?? 0;
  fn("GetInstanceInfo", (vm) => {
    const map = world.player.map;
    const type = tables.instanceType(map);
    if (type === undefined) {
      vm.pushNil(); vm.pushString("none"); vm.pushNumber(0); vm.pushString(""); vm.pushNumber(0); vm.pushNumber(0); vm.pushNil();
      return 7;
    }
    vm.push(tables.mapName(map));
    vm.pushString(INSTANCE_TYPES[type] ?? "none");
    vm.pushNumber(instanceDifficulty() + 1);
    const row = tables.mapDifficulty(map, instanceDifficulty());
    vm.pushString(row?.difficultyString ? runtime.globalString(row.difficultyString) ?? "" : "");
    vm.pushNumber(row?.players ?? 0);
    vm.pushNumber(host.instances?.player ?? 0);
    vm.pushBoolean((tables.mapFlags(map) & 0x100) !== 0);
    return 7;
  });
  fn("GetInstanceDifficulty", (vm) => { vm.pushNumber(instanceDifficulty() + 1); return 1; });
  // The world map is drawn from Milestone 2 on; until then it shows the whole world (WORLDMAP_WORLD_ID 0).
  // The unit's stat modifiers (0x6127f0 / 0x612870 / 0x612900 / 0x612980 / 0x612a00): for the player or a
  // pet (UNIT_FIELD_PETNUMBER set), else 0; the argument must be a string.
  // Health and power: a hunter's pet 1, else the creature's HealthModifier / PowerModifier (0x71b8d0 /
  // 0x71b960, the creature cache +0x34 / +0x38). Max health: UNIT_FIELD_MAXHEALTHMODIFIER + 1.
  // Health from spirit (0x71ba60): the first 50 spirit at gtOCTRegenHP, the rest at gtRegenHPPerSpt.
  // Mana from spirit (0x71b9f0): sqrt(intellect) * spirit * gtRegenMPPerSpt, + 0.001 (0x9e1134).
  const statUnit = (vm: Lua, name: string): UnitState | undefined => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) { vm.raise(`Usage: ${name}("unit")`); return undefined; }
    const unit = unitAt(vm, 1);
    return unit && (unit === world.player || (unit.fields.get(F.UNIT_FIELD_PETNUMBER) ?? 0) !== 0) ? unit : undefined;
  };
  const hunterPetOf = (unit: UnitState): boolean => {
    if ((unit.fields.get(F.UNIT_FIELD_PETNUMBER) ?? 0) === 0) return false;
    const creator = (BigInt((unit.fields.get(F.UNIT_FIELD_CREATEDBY + 1) ?? 0) >>> 0) << 32n) | BigInt((unit.fields.get(F.UNIT_FIELD_CREATEDBY) ?? 0) >>> 0);
    const owner = creator === world.player.guid ? world.player : world.resolveUnit?.(creator);
    return owner !== undefined && isPlayer(owner) && (((owner.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0) >>> 8) & 0xff) === 3;
  };
  const creatureMod = (unit: UnitState, key: "healthMod" | "powerMod") =>
    hunterPetOf(unit) ? 1 : unit.entry && !isPlayer(unit) ? host.creature?.(unit.entry)?.[key] ?? 0 : 0;
  const classLevel = (unit: UnitState) => [((unit.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0) >>> 8) & 0xff, unit.fields.get(F.UNIT_FIELD_LEVEL) ?? 1] as const;
  fn("GetUnitHealthModifier", (vm) => {
    const unit = statUnit(vm, "GetUnitHealthModifier");
    vm.pushNumber(unit ? creatureMod(unit, "healthMod") : 0);
    return 1;
  });
  fn("GetUnitPowerModifier", (vm) => {
    const unit = statUnit(vm, "GetUnitPowerModifier");
    vm.pushNumber(unit ? creatureMod(unit, "powerMod") : 0);
    return 1;
  });
  fn("GetUnitMaxHealthModifier", (vm) => {
    const unit = statUnit(vm, "GetUnitMaxHealthModifier");
    const bits = unit?.fields.get(F.UNIT_FIELD_MAXHEALTHMODIFIER) ?? 0;
    vm.pushNumber(unit ? new Float32Array(new Uint32Array([bits >>> 0]).buffer)[0]! + 1 : 0);
    return 1;
  });
  fn("GetUnitHealthRegenRateFromSpirit", (vm) => {
    const unit = statUnit(vm, "GetUnitHealthRegenRateFromSpirit");
    if (!unit) { vm.pushNumber(0); return 1; }
    const spirit = Math.max(0, unit.fields.get(F.UNIT_FIELD_STAT4) ?? 0);
    const base = Math.min(spirit, 50);
    const [classId, level] = classLevel(unit);
    vm.pushNumber(base * Math.fround(tables.regenRatio("baseHp", classId, level)) + tables.regenRatio("hp", classId, level) * (spirit - base));
    return 1;
  });
  fn("GetUnitManaRegenRateFromSpirit", (vm) => {
    const unit = statUnit(vm, "GetUnitManaRegenRateFromSpirit");
    if (!unit) { vm.pushNumber(0); return 1; }
    const [classId, level] = classLevel(unit);
    const spirit = Math.max(0, unit.fields.get(F.UNIT_FIELD_STAT4) ?? 0);
    const intellect = Math.max(0, unit.fields.get(F.UNIT_FIELD_STAT3) ?? 0);
    vm.pushNumber(Math.sqrt(intellect) * tables.regenRatio("mp", classId, level) * spirit + Math.fround(0.001));
    return 1;
  });
  // Refer-a-friend summoning: not linked, so no cooldown.
  fn("GetSummonFriendCooldown", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetCurrentMapDungeonLevel", zero);
  fn("UnitIsTalking", nil);
  fn("GetPVPRankProgress", zero);
  fn("CanPartyLFGBackfill", nil);
  fn("DungeonUsesTerrainMap", nil);
  fn("IsPVPTimerRunning", nil);
  // Roles are assigned in a dungeon-finder group; there is none.
  fn("UnitGroupRolesAssigned", (vm) => { vm.pushNil(); vm.pushNil(); vm.pushNil(); return 3; });
  // Tank, healer, damage: the roles each class can take in the 3.3.5 dungeon finder.
  fn("GetAvailableRoles", (vm) => {
    const roles = CLASS_ROLES[characters.classFile(world.player.classId) ?? ""] ?? [false, false, true];
    for (const role of roles) vm.pushBoolean(role);
    return 3;
  });
  // The calendar's functions, CalendarGetDate among them (the game's date now).
  host.calendar?.install(runtime, (guid) => {
    const details = host.chat?.detailsOf(guid);
    const name = details && characters.className(details.classId, details.gender);
    const file = details && characters.classFile(details.classId);
    return name && file ? { name, file } : undefined;
  });
  fn("IsActiveBattlefieldArena", nil);
  // Pass on loot rolls: off, the default.
  fn("GetOptOutOfLoot", (vm) => { vm.push(host.lootRolls?.optOut ? 1 : undefined); return 1; });
  fn("SetOptOutOfLoot", (vm) => { host.lootRolls?.setOptOut(vm.toBoolean(1)); return 0; });
  fn("IsPartyLFG", nil);
  fn("GetNumFriends", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("GetNumIgnores", zero);
  // Play-time limits (China) are not active.
  fn("PartialPlayTime", nil);
  fn("NoPlayTime", nil);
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
  // CanExitVehicle (0x5fb9c0 -> 0x5fb560): seated, and the seat has flag 0x2000000.
  fn("CanExitVehicle", (vm) => flag(vm, host.vehicle?.()?.seated === true && ((host.vehicleSeat?.()?.seat.flags ?? 0) & 0x2000000) !== 0));
  (host.combatLog ?? new CombatLog()).install(runtime, cvars);
  // The auto attack: AttackTarget toggles it on the target, StartAttack(unit) starts it, StopAttack stops it.
  // Starting one is protected (CanPerformAction 1): see attackTarget and startAttack in Melee.ts.
  fn("AttackTarget", () => {
    if (host.melee) attackTarget(host.melee, world.target, world.player.guid, () => runtime.protectedActions.canPerform(1, "AttackTarget"));
    return 0;
  });
  fn("StartAttack", (vm) => {
    const guid = vm.isNoneOrNil(1) ? world.target : unitAt(vm, 1)?.guid;
    if (host.melee) startAttack(host.melee, guid, world.player.guid, () => runtime.protectedActions.canPerform(1, "StartAttack"));
    return 0;
  });
  fn("StopAttack", () => { host.melee?.stop(); return 0; });
  // Floating combat text follows this unit (the player, or the vehicle it drives).
  fn("CombatTextSetActiveUnit", nothing);
  // The world map's zoom (Milestone 2 draws the map).
  fn("IsZoomOutAvailable", nil);
  fn("GetNumMapLandmarks", zero);
  // No merchant is open: nothing to repair.
  fn("GetRepairAllCost", (vm) => { vm.pushNumber(0); vm.pushNil(); return 2; });
  fn("GetNumMapDebugObjects", zero);
  fn("GetNumDungeonMapLevels", zero);
  // The classes with a relic instead of a ranged slot.
  fn("UnitHasRelicSlot", (vm) => {
    const unit = unitAt(vm, 1);
    return flag(vm, unit !== undefined && ["PALADIN", "DRUID", "SHAMAN", "DEATHKNIGHT"].includes(characters.classFile(unit.classId) ?? ""));
  });
  // Main and off hand expertise: not read from the update fields yet.
  fn("GetExpertise", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  fn("HasDebugZoneMap", nil);
  // UnitStat, UnitArmor, UnitResistance, UnitAttackPower, UnitDamage, UnitAttackSpeed: StatsApi.ts.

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
  // DoEmote("emote"[, "target"]) (Wow.exe 0x500980, 0x6dd9e0): an emote that sets a stand state
  // (Emotes.dbc type 1: sitting, sleeping, kneeling, standing; the states the mask 0xada2e0 = 0x10b
  // allows) sends CMSG_STANDSTATECHANGE u32 state (0x6dcb40) while the character is alive; asleep
  // only those. Then CMSG_TEXT_EMOTE (Channels.ts). Not built: the client playing the animation
  // before the server's SMSG_EMOTE, the emote's sound number in the packet (0x4ceb70), DANCE's studio.
  fn("DoEmote", (vm) => {
    if (vm.type(1) !== LuaType.String && vm.type(1) !== LuaType.Number) return vm.raise('Usage: DoEmote("emote"[, "target"])');
    const record = channels.emoteNamed(vm.toString(1) ?? "");
    if (!record) return 0;
    const state = record.emote === undefined ? undefined : tables.emoteStandState(record.emote);
    const current = (world.player.fields.get(F.UNIT_FIELD_BYTES_1) ?? 0) & 0xff;
    if (current === 3 && state === undefined) return 0;
    const alive = (world.player.fields.get(F.UNIT_FIELD_HEALTH) ?? 1) > 0;
    if (state !== undefined && state < 11 && (0x10b >> state) & 1 && alive) {
      host.send?.(OPCODES.CMSG_STANDSTATECHANGE, new PacketWriter().u32(state).toUint8Array());
    }
    const unit = vm.toString(2) ? world.unit(vm.toString(2)!) : undefined;
    channels.emote(record.token, unit && unit.guid !== world.player.guid ? unit.guid : 0n);
    return 0;
  });

  // Last, so they replace any empty answer defined above: the character's spells, action bar and stats.
  installSpellApi(runtime, host.spells, host.items, {
    ...(host.macros ? { macros: host.macros } : {}),
    power: (type) => world.player.power.get(type) ?? 0,
    form: () => world.player.shapeshiftForm,
    // GetBonusBarOffset (0x5a7f20 / 0x5a83c0): 5 while the vehicle or possess bar is active, else the form's.
    bonusBar: (form) => (host.petBar?.active ? 5 : tables.bonusBar(form)),
    currentSpell: () => host.casting.cast?.spellId ?? host.casting.channel?.spellId,
    pendingSpell: (id) => host.casting.pending.has(id),
    autoAttacking: () => host.melee?.attacking !== undefined,
    unitGuid: (token) => world.guidOf(token),
    cursorSpell: () => (host.cursor?.action?.type === 0 ? host.cursor.action.id : undefined),
    holdSpell: (id) => host.cursor?.holdAction(0, id),
    clearCursor: () => host.cursor?.clear(),
    rangeCaster: () => {
      const at = host.positionOf?.(world.player.guid);
      return at && { ...at, combatReach: floatField(world.player, F.UNIT_FIELD_COMBATREACH), moving: ((host.playerMoveFlags?.() ?? 0) & 0x100d) !== 0 };
    },
    rangeTarget: (token) => {
      const unit = token === undefined ? (world.target === undefined ? undefined : world.resolveUnit?.(world.target)) : world.unit(token);
      const at = unit && host.positionOf?.(unit.guid);
      if (!unit || !at) return undefined;
      const r = reactionOf(world.player, unit);
      const group = host.group;
      return {
        ...at, combatReach: floatField(unit, F.UNIT_FIELD_COMBATREACH), moving: host.unitMoving?.(unit.guid) ?? false,
        health: unit.fields.get(F.UNIT_FIELD_HEALTH) ?? 0, dynamicFlags: unit.fields.get(F.UNIT_DYNAMIC_FLAGS) ?? 0,
        unitFlags: unit.fields.get(F.UNIT_FIELD_FLAGS) ?? 0, creatureType: creatureOf(unit)?.type ?? 0, isPlayer: isPlayer(unit),
        friendly: (r ?? 0) >= 5, attackable: r !== undefined && r <= 4 && !(isPlayer(unit) && r === 4),
        inParty: unit === world.player || (group?.party.includes(unit.guid) ?? false), inRaid: group?.raid.some((m) => m.guid === unit.guid) ?? false,
      };
    },
  });
  installSkillApi(runtime, world, tables);
  installItemApi(runtime, {
    world, items: host.items, cache: host.itemCache, spells: host.spells, tables, characters, inventoryTypes: host.engine.inventoryTypes, inventory: host.inventory, cursor: host.cursor, ...(host.macros ? { macros: host.macros } : {}),
    send: (opcode, payload) => host.send(opcode, payload), ...(host.loot ? { loot: host.loot } : {}), ...(host.merchant ? { merchant: host.merchant } : {}),
    ...(host.trade ? { trade: host.trade } : {}),
  });
  if (host.trade) {
    installTradeApi(runtime, {
      trade: host.trade, cursor: host.cursor, inventory: host.inventory, cache: host.itemCache,
      guidOf: (token) => world.guidOf(token), playerGuid: () => world.player.guid, playerLevel: () => world.player.level,
      playerInSight: (guid) => world.objects.get(guid)?.type === TYPE_ID.player,
      dead: () => (world.player.fields.get(F.UNIT_FIELD_HEALTH) ?? 1) === 0,
      sameSide: (guid) => sameSide(world.player, world.resolveUnit?.(guid)),
      icon: (entry) => { const record = host.items.records.get(entry); if (!record) void host.items.want([entry]); return record?.icon || undefined; },
      spellName: (id) => { const record = host.spells.records.get(id); if (!record) void host.spells.want([id]); return record?.name; },
    });
  }
  // Logout (game menu), Exit Game and their countdown dialogs (src/world/Logout.ts).
  const logout = host.logout;
  fn("Logout", () => { logout?.request(false); return 0; });
  fn("Quit", () => { logout?.request(true); return 0; });
  fn("CancelLogout", () => { logout?.cancel(); return 0; });
  fn("ForceLogout", () => { logout?.force(); return 0; });
  fn("ForceQuit", () => { logout?.quitNow(); return 0; });
  installCastApi(runtime, {
    casting: host.casting, spells: host.spells, inventory: host.inventory, cache: host.itemCache, cursor: host.cursor, ...(host.petBar ? { petBar: host.petBar } : {}), ...(host.macros ? { macros: host.macros } : {}), send: (opcode, payload) => host.send(opcode, payload), target: () => world.target,
    sell: (item) => { if (!host.merchant?.open) return false; host.merchant.sell(item); return true; },
  });
  // A spellbook spell by name, "Name(Rank n)" for one rank, else the highest (0x540200).
  const spellByName = (text: string): number | undefined => {
    const match = /^(.*?)\s*(?:\((.*)\))?$/.exec(text.trim());
    const name = (match?.[1] ?? "").toLowerCase();
    const rank = match?.[2]?.toLowerCase();
    let best: { id: number; level: number } | undefined;
    for (const id of host.spells.known) {
      const record = host.spells.records.get(id);
      if (!record || record.name.toLowerCase() !== name) continue;
      if (rank !== undefined) { if (record.rank.toLowerCase() === rank) return id; continue; }
      const level = Number(/\d+/.exec(record.rank)?.[0] ?? 0);
      if (!best || level > best.level) best = { id, level };
    }
    return best?.id;
  };
  if (host.macros) {
    installMacroApi(runtime, {
      macros: host.macros, cursor: host.cursor, action: (slot) => host.spells.action(slot), icons: () => host.macroIcons?.(),
      spellByName, itemByName: (name) => host.itemCache.byName(name)?.entry,
      slotItem: (numbers) => numbers.length === 1 ? host.inventory.slot(numbers[0]! - 1)?.entry
        : numbers.length === 2 ? host.inventory.bagItem(numbers[0]!, numbers[1]!)?.entry : undefined,
      spellName: (id) => { const record = host.spells.records.get(id); return record ? { name: record.name, rank: record.rank } : undefined; },
      itemName: (id) => { const template = host.itemCache.get(id); return template ? { name: template.name, link: `${itemQualityColor(template.quality).hex}|Hitem:${id}:0:0:0:0:0:0:0:${world.player.level}|h[${template.name}]|h|r` } : undefined; },
    });
  }
  installPetApi(runtime, {
    world, petBar: host.petBar, spell: (id) => host.spells.records.get(id),
    familyIcon: (family) => tables.creatureFamilyIcon(family), personality: (id) => tables.petPersonality(id),
    petCooldown: (id) => host.casting.petCooldown(id),
    family: (guid) => { const unit = world.resolveUnit?.(guid); return unit?.entry ? host.creature?.(unit.entry)?.family : undefined; },
    canAttack: (guid) => {
      const unit = world.resolveUnit?.(guid);
      const r = reactionOf(world.player, unit);
      return r !== undefined && r <= 4 && !(isPlayer(world.player) && isPlayer(unit) && r === 4);
    },
    send: (opcode, payload) => host.send(opcode, payload), emit: (event, ...args) => runtime.fireEvent(event, ...args),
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
