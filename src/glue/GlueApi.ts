// The C functions Wow.exe gives GlueXML (3.3.5a), for the login and character screens, on top of the
// ones both interfaces share (src/client/CommonApi.ts).
//
// Values come from the client (its strings, via Lua globals), its configuration (CVars), the build
// (version numbers) or the session (the host). Functions whose effect does not exist in Milestone 1
// (sound, 3D models) are listed in NOT_IN_M1 and do nothing.

import { BUILD, CLIENT_EXPANSION_LEVEL, installCommonApi, type CommonHost } from "../client/CommonApi.ts";
import type { Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { GlueCharacter } from "./GlueSession.ts";

export { BUILD, CLIENT_EXPANSION_LEVEL, SURFACE_FORMAT, type VideoCaps } from "../client/CommonApi.ts";

/** What the glue screens need from the rest of the client. */
export interface GlueHost extends CommonHost {
  readonly session: GlueSessionApi;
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
  readyForAccountDataTimes(): void;
  requestRealmSplitInfo(): void;
  enterWorld(): void;
}

/** Glue functions whose effect does not exist in Milestone 1; they are accepted and do nothing. */
export const NOT_IN_M1 = Object.freeze([
  // Glue music (Milestone 1 has no audio).
  "PlayGlueMusic", "StopGlueMusic", "PlayGlueAmbience", "StopGlueAmbience", "PlayCreditsMusic",
  // 3D models and lighting behind the glue screens (Milestone 2).
  "SetCharSelectModelFrame", "SetCharCustomizeFrame", "SetCharSelectBackground", "SetCharCustomizeBackground", "ResetLights",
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
  fn("SelectCharacter", (vm) => { session.selectCharacter(vm.toNumber(1) ?? 0); return 0; });
  fn("EnterWorld", () => { session.enterWorld(); return 0; });
  // Without a character the screen shows its own scene (GlueParent.lua's "CHARACTERSELECT" entries).
  fn("GetSelectBackgroundModel", (vm) => { vm.pushString(character(vm)?.backgroundModel ?? "CharacterSelect"); return 1; });
  // The turn of the character model; the model itself is drawn from Milestone 2 on.
  let facing = 0;
  fn("GetCharacterSelectFacing", (vm) => { vm.pushNumber(facing); return 1; });
  fn("SetCharacterSelectFacing", (vm) => { facing = vm.toNumber(1) ?? 0; return 0; });

  // ------------------------------------------------------------------ add-ons (Milestone 1 loads none)
  fn("GetNumAddOns", (vm) => { vm.pushNumber(0); return 1; });
  fn("IsAddonVersionCheckEnabled", yes);
  fn("SetAddonVersionCheck", () => 0);

  // ------------------------------------------------------------------ account messages (none on this server)
  fn("AccountMsg_LoadHeaders", () => 0);
  fn("AccountMsg_GetNumUnreadMsgs", (vm) => { vm.pushNumber(0); return 1; });
  fn("AccountMsg_GetIndexNextUnreadMsg", (vm) => { vm.pushNumber(0); return 1; });
}
