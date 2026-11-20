// The C functions Wow.exe gives GlueXML (3.3.5a), for the login and character screens, on top of the
// ones both interfaces share (src/client/CommonApi.ts).
//
// Values come from the client (its strings, via Lua globals), its configuration (CVars), the build
// (version numbers) or the session (the host). Functions whose effect does not exist in Milestone 1
// (sound, 3D models) are listed in NOT_IN_M1 and do nothing.

import { BUILD, CLIENT_EXPANSION_LEVEL, installCommonApi, type CommonHost } from "../client/CommonApi.ts";
import type { Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { isA, type Frame } from "../ui/objects.ts";
import { modelState, setModelFile } from "../ui/modelFrames.ts";
import { CharacterCreation, wornBySlot, type CreationTables } from "./CharacterCreation.ts";
import type { CharacterTables } from "../data/CharacterTables.ts";
import type { GlueCharacter } from "./GlueSession.ts";

export { BUILD, CLIENT_EXPANSION_LEVEL, SURFACE_FORMAT, type VideoCaps } from "../client/CommonApi.ts";

/** What the glue screens need from the rest of the client. */
export interface GlueHost extends CommonHost {
  readonly session: GlueSessionApi;
  /** The tables character creation needs, once read (they load in the background from the login screen on). */
  readonly creationTables?: () => CreationTables | undefined;
  /** Race and class names by sex (ChrRaces, ChrClasses). */
  readonly characterTables?: CharacterTables;
}

/** The connection to the servers, as the glue screens drive it (implemented by GlueSession). */
export interface GlueSessionApi {
  /** `DefaultServerLogin`: starts the logon; progress arrives as glue events. */
  login(account: string, password: string): void;
  cancelLogin(): void;
  statusDialogClick(): void;
  /** The realm this session is on, once the authserver has listed it. */
  realm(): { name: string; pvp: boolean; rp: boolean } | undefined;
  isConnected(): boolean;
  disconnect(): void;
  requestCharacterList(): void;
  characters(): readonly GlueCharacter[];
  selectCharacter(index: number): void;
  accountExpansion?(): number;
  deleteCharacter?(index: number): void;
  createCharacter?(name: string, choice: { race: number; classId: number; sex: number; skin: number; face: number; hairStyle: number; hairColor: number; facialHair: number }): void;
  readyForAccountDataTimes(): void;
  requestRealmSplitInfo(): void;
  enterWorld(): void;
}

/** Glue functions whose effect does not exist in Milestone 1; they are accepted and do nothing. */
export const NOT_IN_M1 = Object.freeze([
  // Glue music (Milestone 1 has no audio).
  "PlayGlueMusic", "StopGlueMusic", "PlayGlueAmbience", "StopGlueAmbience", "PlayCreditsMusic",
  // The character create scene's update (its character model is not drawn yet).
  "UpdateSelectionCustomizationScene",
  "LaunchAddOnURL",
]);

export function installGlueApi(runtime: UiRuntime, host: GlueHost): void {
  installCommonApi(runtime, host);
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const yes = (vm: Lua) => { vm.pushNumber(1); return 1; };
  const no = (vm: Lua) => { vm.pushNil(); return 1; };
  const global = (name: string) => runtime.globalString(name);

  for (const name of NOT_IN_M1) fn(name, () => 0);

  // ------------------------------------------------------------------ the character select and create scenes
  // SetCharSelectModelFrame("frameName") (Wow.exe 0x4e2f60) names the ModelFFX the character select
  // background draws in (a name no frame has keeps the one before); SetCharSelectBackground("file")
  // (0x4e44e0 -> 0x4e3c10) sets that frame's model unless it already has that file. The character
  // create pair works the same on its own frame.
  const sceneFrames = new Map<string, Frame>();
  const sceneFrame = (setter: string, background: string, key: string) => {
    fn(setter, (vm) => {
      const name = vm.toString(1);
      if (name === undefined) return vm.raise(`Usage: ${setter}("frameName")`);
      const frame = runtime.frames.find((f) => f.name?.toLowerCase() === name.toLowerCase() && isA(f.type, "Model"));
      if (frame) sceneFrames.set(key, frame);
      return 0;
    });
    fn(background, (vm) => {
      const file = vm.toString(1);
      if (file === undefined) return vm.raise(`Usage: ${background}("filename")`);
      const frame = sceneFrames.get(key);
      if (frame && file) setModelFile(frame, file);
      return 0;
    });
  };
  sceneFrame("SetCharSelectModelFrame", "SetCharSelectBackground", "select");
  sceneFrame("SetCharCustomizeFrame", "SetCharCustomizeBackground", "customize");

  // ------------------------------------------------------------------ character creation (CharacterCreation.ts)
  // The Lua functions (Wow.exe table 0xac4228): ResetCharCustomize 0x4e2460, GetNameForRace 0x4e0670,
  // GetFactionForRace 0x4e06f0, GetAvailableRaces 0x4e1880, GetAvailableClasses 0x4e0830,
  // GetClassesForRace 0x4e19a0, GetHairCustomization 0x4e0900, GetFacialHairCustomization
  // 0x4e0970, GetSelectedRace 0x4e09f0, GetSelectedSex 0x4e0a30, GetSelectedClass 0x4e0a60,
  // SetSelectedRace 0x4e2470, SetSelectedSex 0x4e1a60, SetSelectedClass 0x4e1ac0,
  // UpdateCustomizationBackground 0x4e24e0, UpdateCustomizationScene 0x4dfc90,
  // CycleCharCustomization 0x4e0b50, RandomizeCharCustomization 0x4e1b60,
  // GetCharacterCreateFacing 0x4e0be0, SetCharacterCreateFacing 0x4e0c10, CreateCharacter
  // 0x4e0c60, IsRaceClassValid 0x4e0d00, IsRaceClassRestricted 0x4dfa70, GetCreateBackgroundModel
  // 0x4e0dd0; SetCharCustomizeFrame 0x4e05b0 and SetCharCustomizeBackground 0x4e0620 above. Not
  // built: GetRandomName 0x4dfca0 (its button shows only with ALLOW_RANDOM_NAME_BUTTON, which
  // GlueXML leaves unset) and the paid services (CustomizeExistingCharacter, PaidChange_*).
  let creation: CharacterCreation | undefined;
  const made = (): CharacterCreation | undefined => {
    const tables = host.creationTables?.();
    if (!creation && tables) {
      creation = new CharacterCreation(tables, host.session.accountExpansion?.() ?? 2);
      creation.reset();
    }
    return creation;
  };
  // The character create scene shows the character being made, in its class's starting clothes.
  const showMade = () => {
    const frame = sceneFrames.get("customize");
    const c = creation;
    if (!frame || !c) return;
    modelState(frame).character = {
      race: c.race, gender: c.sex, classId: c.classId, ...c.look, ghost: false, facing: c.facing,
      equipment: wornBySlot(c.tables.outfit(c.race, c.classId, c.sex)),
    };
  };
  const names = host.characterTables;
  const raceName = (race: number, sex: number) => names?.raceName(race, sex);
  const className = (classId: number, sex: number) => names?.className(classId, sex);
  const number = (vm: Lua, index: number) => vm.toNumber(index);
  /** GetSelectedSex's values by sex (the ints at Wow.exe 0x9f3cd0): SEX_MALE 2, SEX_FEMALE 3, none 1. */
  const SEX_VALUES = [2, 3, 1];
  fn("ResetCharCustomize", () => { made(); creation?.reset(); showMade(); return 0; });
  fn("GetNameForRace", (vm) => {
    const c = made();
    const name = c && raceName(c.race, c.sex);
    if (!c || !name) { vm.pushNil(); vm.pushNil(); return 2; }
    vm.pushString(name);
    vm.pushString(c.tables.raceFile(c.race));
    return 2;
  });
  fn("GetFactionForRace", (vm) => {
    const index = number(vm, 1);
    if (index === undefined) return vm.raise("Usage: GetFactionForRace(index)");
    const c = made();
    const race = c?.races[Math.round(index) - 1];
    const faction = race === undefined ? undefined : c!.tables.faction(race, host.locale);
    if (!faction) { vm.pushNil(); vm.pushNil(); return 2; }
    vm.pushString(faction.name);
    vm.pushString(faction.internal);
    return 2;
  });
  fn("GetAvailableRaces", (vm) => {
    const c = made();
    if (!c) return 0;
    for (const race of c.races) {
      vm.push(raceName(race, c.sex));
      vm.pushString(c.tables.raceFile(race));
      vm.pushNumber(c.raceEnabled(race) ? 1 : 0);
    }
    return c.races.length * 3;
  });
  const pushClasses = (vm: Lua, c: CharacterCreation, ids: readonly number[]) => {
    for (const id of ids) {
      const name = className(id, c.sex);
      if (!name) { vm.pushNil(); vm.pushNil(); vm.pushNil(); continue; }
      vm.pushString(name);
      vm.pushString(c.tables.classFile(id));
      vm.pushNumber(c.classEnabled(id) ? 1 : 0);
    }
    return ids.length * 3;
  };
  fn("GetAvailableClasses", (vm) => { const c = made(); return c ? pushClasses(vm, c, c.tables.classIds()) : 0; });
  fn("GetClassesForRace", (vm) => {
    const c = made();
    return c ? pushClasses(vm, c, c.tables.classIds().filter((id) => c.tables.canBe(c.race, id))) : 0;
  });
  fn("GetHairCustomization", (vm) => { const c = made(); vm.pushString(c ? c.tables.hairCustomization(c.race) : "NORMAL"); return 1; });
  fn("GetFacialHairCustomization", (vm) => { const c = made(); vm.pushString(c ? c.tables.facialHairCustomization(c.race, c.sex) : "NORMAL"); return 1; });
  fn("GetSelectedRace", (vm) => { vm.pushNumber((made()?.raceIndex ?? -1) + 1); return 1; });
  fn("GetSelectedSex", (vm) => { vm.pushNumber(SEX_VALUES[made()?.sex ?? 0]!); return 1; });
  fn("GetSelectedClass", (vm) => {
    const c = made();
    const name = c && className(c.classId, c.sex);
    if (!c || !name) return 0;
    vm.pushString(name);
    vm.pushString(c.tables.classFile(c.classId));
    vm.pushNumber(c.tables.classIds().indexOf(c.classId) + 1);
    const roles = c.tables.roles(c.classId);
    vm.pushBoolean((roles & 2) !== 0);
    vm.pushBoolean((roles & 4) !== 0);
    vm.pushBoolean((roles & 8) !== 0);
    return 6;
  });
  fn("SetSelectedRace", (vm) => {
    const index = number(vm, 1);
    if (index === undefined) return vm.raise("Usage: SetSelectedRace(index)");
    made()?.selectRace(Math.round(index) - 1);
    showMade();
    return 0;
  });
  fn("SetSelectedSex", (vm) => {
    const value = number(vm, 1);
    if (value === undefined) return vm.raise("Usage: SetSelectedSex(index)");
    const sex = SEX_VALUES.indexOf(Math.trunc(value));
    if (sex >= 0) made()?.selectSex(sex);
    showMade();
    return 0;
  });
  fn("SetSelectedClass", (vm) => {
    const index = number(vm, 1);
    if (index === undefined) return vm.raise("Usage: SetSelectedClass(index)");
    const c = made();
    const id = c?.tables.classIds()[Math.round(index) - 1];
    if (c && id !== undefined) c.selectClass(id);
    showMade();
    return 0;
  });
  // The scene follows the state every frame; these two only make it current (0x4e24e0, 0x4dfc90).
  fn("UpdateCustomizationBackground", () => { showMade(); return 0; });
  fn("UpdateCustomizationScene", () => { showMade(); return 0; });
  fn("CycleCharCustomization", (vm) => {
    const index = number(vm, 1), delta = number(vm, 2);
    if (index === undefined || delta === undefined) return vm.raise("Usage: CycleCharCustomization(index, delta)");
    made()?.cycle(Math.round(index), Math.trunc(delta));
    showMade();
    return 0;
  });
  fn("RandomizeCharCustomization", () => { made()?.randomize(); showMade(); return 0; });
  fn("GetCharacterCreateFacing", (vm) => { vm.pushNumber((made()?.facing ?? 0) * (180 / Math.PI)); return 1; });
  fn("SetCharacterCreateFacing", (vm) => {
    const degrees = number(vm, 1);
    if (degrees === undefined) return vm.raise("Usage: SetCharacterCreateFacing(degrees)");
    const c = made();
    if (c) c.facing = degrees * (Math.PI / 180);
    showMade();
    return 0;
  });
  fn("IsRaceClassValid", (vm) => {
    const raceIndex = number(vm, 1), classIndex = number(vm, 2);
    if (raceIndex === undefined || classIndex === undefined) return vm.raise("Usage: IsRaceClassValid(raceIndex, classIndex)");
    const c = made();
    const classId = c?.tables.classIds()[Math.trunc(classIndex) - 1];
    if (!c || classId === undefined) return 0;
    const race = c.races[Math.trunc(raceIndex) - 1] ?? 0;
    if (c.tables.canBe(race, classId)) vm.pushNumber(1); else vm.pushNil();
    return 1;
  });
  // The realm's race and class restrictions (0x4dfa70 reads masks the realm sends; none came: 0).
  fn("IsRaceClassRestricted", (vm) => {
    const race = number(vm, 1), classId = number(vm, 2);
    if (race === undefined || classId === undefined) return vm.raise("Usage: Script_IsRaceClassRestricted(raceID, classID)");
    if (![1, 2, 3, 4, 5, 6, 7, 8, 10, 11].includes(Math.round(race))) return vm.raise(`Script_IsRaceClassRestricted: unsupported race ID(${Math.round(race)})`);
    vm.pushNumber(0);
    return 1;
  });
  fn("GetCreateBackgroundModel", (vm) => { vm.pushString(made()?.backgroundModel() ?? ""); return 1; });
  fn("CreateCharacter", (vm) => {
    const c = made();
    if (!c) return 0;
    host.session.createCharacter?.(vm.toString(1) ?? "", { race: c.race, classId: c.classId, sex: c.sex, ...c.look });
    return 0;
  });

  // ------------------------------------------------------------------ build and platform
  fn("GetBuildInfo", (vm) => {
    // Glue's variant: the build type words are the client's own strings (GlueStrings.lua).
    vm.push(global("NORMAL_BUILD"));
    vm.push(global("RELEASE_BUILD"));
    vm.pushString(BUILD.version);
    vm.pushString(BUILD.build);
    vm.pushString(BUILD.date);
    return 5;
  });
  fn("GetClientExpansionLevel", (vm) => { vm.pushNumber(CLIENT_EXPANSION_LEVEL); return 1; });
  fn("IsStreamingTrial", no);
  fn("IsSystemSupported", yes);
  fn("IsTrialAccount", no);
  fn("IsInvalidLocale", no);
  // There is no ScanDLL in a browser, and no native options that changed since the last session.
  fn("IsScanDLLFinished", yes);
  fn("ShowChangedOptionWarnings", no);
  fn("GetChangedOptionWarnings", () => 0);
  fn("SetCurrentScreen", () => 0);

  // ------------------------------------------------------------------ user agreements (Config.wtf readXXX)
  const agreements: [accepted: string, accept: string, show: string, cvar: string][] = [
    ["EULAAccepted", "AcceptEULA", "ShowEULANotice", "readEULA"],
    ["TOSAccepted", "AcceptTOS", "ShowTOSNotice", "readTOS"],
    ["TerminationWithoutNoticeAccepted", "AcceptTerminationWithoutNotice", "ShowTerminationWithoutNoticeNotice", "readTerminationWithoutNotice"],
    ["ScanningAccepted", "AcceptScanning", "ShowScanningNotice", "readScanning"],
    ["ContestAccepted", "AcceptContest", "ShowContestNotice", "readContest"],
  ];
  for (const [accepted, accept, show, cvar] of agreements) {
    fn(accepted, (vm) => { vm.push(host.cvars.bool(cvar) ? 1 : undefined); return 1; });
    fn(accept, () => { host.cvars.set(cvar, "1"); return 0; });
    fn(show, yes);
  }

  // ------------------------------------------------------------------ account and login
  fn("GetSavedAccountName", (vm) => { vm.pushString(host.cvars.get("accountName") ?? ""); return 1; });
  fn("SetSavedAccountName", (vm) => { host.cvars.set("accountName", vm.toString(1) ?? ""); return 0; });
  fn("GetSavedAccountList", (vm) => { vm.pushString(host.cvars.get("accountList") ?? ""); return 1; });
  fn("SetSavedAccountList", (vm) => { host.cvars.set("accountList", vm.toString(1) ?? ""); return 0; });
  fn("GetUsesToken", no);
  fn("SetUsesToken", () => 0);
  fn("TokenEntered", () => 0);
  const { session } = host;
  // Name, isPVP, isRP; before a logon the realm saved in Config.wtf.
  fn("GetServerName", (vm) => {
    const realm = session.realm();
    vm.push(realm?.name ?? host.cvars.get("realmName"));
    vm.push(realm?.pvp ? 1 : undefined);
    vm.push(realm?.rp ? 1 : undefined);
    return 3;
  });
  fn("DefaultServerLogin", (vm) => { session.login(vm.toString(1) ?? "", vm.toString(2) ?? ""); return 0; });
  fn("CancelLogin", () => { session.cancelLogin(); return 0; });
  fn("StatusDialogClick", () => { session.statusDialogClick(); return 0; });
  fn("IsConnectedToServer", (vm) => { vm.push(session.isConnected() ? 1 : undefined); return 1; });
  fn("DisconnectFromServer", () => { session.disconnect(); return 0; });
  fn("QuitGame", () => { session.disconnect(); return 0; });

  // ------------------------------------------------------------------ characters
  const character = (vm: Lua) => session.characters()[(vm.toNumber(1) ?? 0) - 1];
  fn("GetCharacterListUpdate", () => { session.requestCharacterList(); return 0; });
  fn("ReadyForAccountDataTimes", () => { session.readyForAccountDataTimes(); return 0; });
  fn("RequestRealmSplitInfo", () => { session.requestRealmSplitInfo(); return 0; });
  fn("GetNumCharacters", (vm) => { vm.pushNumber(session.characters().length); return 1; });
  // name, race, class, level, zone, sex, ghost, PCC, PRC, PFC. `sex` is the server's gender value
  // (0 male, 1 female); GlueXML reads it nowhere.
  fn("GetCharacterInfo", (vm) => {
    const info = character(vm);
    if (!info) return 0;
    vm.pushString(info.name);
    vm.pushString(info.race);
    vm.pushString(info.className);
    vm.pushNumber(info.level);
    vm.push(info.zone);
    vm.pushNumber(info.gender);
    vm.push(info.ghost ? 1 : undefined);
    vm.push(info.paidCustomize ? 1 : undefined);
    vm.push(info.paidRaceChange ? 1 : undefined);
    vm.push(info.paidFactionChange ? 1 : undefined);
    return 10;
  });
  // SelectCharacter(index) (Wow.exe 0x4e4580): a 1-based index; one out of range selects the first.
  // The selected character stands in the character select scene (0x4e3cd0), turned by the facing.
  let facing = 0;
  const showCharacter = () => {
    const frame = sceneFrames.get("select");
    if (!frame) return;
    const list = session.characters();
    const summary = list[selected]?.summary;
    modelState(frame).character = summary && {
      race: summary.race, gender: summary.gender, classId: summary.classId, skin: summary.skin, face: summary.face,
      hairStyle: summary.hairStyle, hairColor: summary.hairColor, facialHair: summary.facialHair,
      equipment: summary.equipment, ghost: list[selected]!.ghost, facing: facing * Math.PI / 180,
    };
  };
  let selected = 0;
  fn("SelectCharacter", (vm) => {
    const index = vm.toNumber(1);
    if (index === undefined) return vm.raise("Usage: SelectCharacter(index)");
    const count = session.characters().length;
    const wanted = Math.trunc(index) - 1;
    selected = wanted >= 0 && wanted < count ? wanted : 0;
    session.selectCharacter(index);
    showCharacter();
    return 0;
  });
  fn("EnterWorld", () => { session.enterWorld(); return 0; });
  // DeleteCharacter(index) (Wow.exe 0x4e33a0): the 1-based index of the list.
  fn("DeleteCharacter", (vm) => {
    const index = vm.toNumber(1);
    if (index === undefined) return vm.raise("Usage: DeleteCharacter(index)");
    session.deleteCharacter?.(Math.trunc(index));
    return 0;
  });
  // Without a character the screen shows its own scene (GlueParent.lua's "CHARACTERSELECT" entries).
  fn("GetSelectBackgroundModel", (vm) => { vm.pushString(character(vm)?.backgroundModel ?? "CharacterSelect"); return 1; });
  // The turn of the character in the scene, in degrees (SetCharacterSelectFacing 0x4e3030 turns it
  // to radians for 0x4e2e70).
  fn("GetCharacterSelectFacing", (vm) => { vm.pushNumber(facing); return 1; });
  fn("SetCharacterSelectFacing", (vm) => {
    const degrees = vm.toNumber(1);
    if (degrees === undefined) return vm.raise("Usage: SetCharacterSelectFacing(degrees)");
    facing = degrees;
    const frame = sceneFrames.get("select");
    const character = frame && modelState(frame).character;
    if (character) character.facing = facing * Math.PI / 180;
    return 0;
  });

  // ------------------------------------------------------------------ add-ons (Milestone 1 loads none)
  fn("GetNumAddOns", (vm) => { vm.pushNumber(0); return 1; });
  fn("IsAddonVersionCheckEnabled", yes);
  fn("SetAddonVersionCheck", () => 0);

  // ------------------------------------------------------------------ account messages (none on this server)
  fn("AccountMsg_LoadHeaders", () => 0);
  fn("AccountMsg_GetNumUnreadMsgs", (vm) => { vm.pushNumber(0); return 1; });
  fn("AccountMsg_GetIndexNextUnreadMsg", (vm) => { vm.pushNumber(0); return 1; });
}
