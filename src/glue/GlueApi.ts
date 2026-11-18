// The C functions Wow.exe gives GlueXML (3.3.5a), for the login and character screens.
//
// Values come from the client (its strings, via Lua globals), its configuration (CVars), the build
// (version numbers) or the session (the host). Functions whose effect does not exist in Milestone 1
// (sound, 3D models, URLs, screenshots) are listed in NOT_IN_M1 and do nothing.

import type { Lua } from "../lua/Lua.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { CVars } from "./CVars.ts";

/** The 3.3.5a build this client is. */
export const BUILD = Object.freeze({ version: "3.3.5", build: "12340", date: "Jun 24 2010", tocVersion: 30300 });
/** Wrath of the Lich King: expansion level 2. */
export const CLIENT_EXPANSION_LEVEL = 2;
/** The browser canvas this client draws to (the renderer requests exactly this format). */
export const SURFACE_FORMAT = Object.freeze({ colorBits: 24, depthBits: 24, multisample: 1 });

/** What the glue screens need from the rest of the client. */
export interface GlueHost {
  readonly locale: ClientLocale;
  readonly cvars: CVars;
  /** The drawing surface in pixels. */
  screen(): { width: number; height: number };
  /** `DefaultServerLogin`: starts the logon; progress arrives as glue events. */
  login(account: string, password: string): void;
  cancelLogin(): void;
  /** The selected realm's name, once the authserver has listed it. */
  serverName(): string | undefined;
  isConnected(): boolean;
  disconnect(): void;
}

/** Functions whose effect does not exist in Milestone 1; they are accepted and do nothing. */
export const NOT_IN_M1 = Object.freeze([
  // Sound (Milestone 1 has no audio).
  "PlaySound", "PlaySoundFile", "PlayMusic", "StopMusic", "PlayGlueMusic", "StopGlueMusic", "PlayGlueAmbience",
  "StopGlueAmbience", "PlayCreditsMusic", "StopAllSFX",
  // 3D models and lighting behind the glue screens (Milestone 2).
  "SetCharSelectModelFrame", "SetCharCustomizeFrame", "SetCharSelectBackground", "SetCharCustomizeBackground", "ResetLights",
  // Leaving the browser page, files and the operating system.
  "LaunchURL", "LaunchAddOnURL", "Screenshot", "ShowCursor",
  // Hardware options of the native client.
  "SetGamma", "SetTerrainMip", "SetScreenResolution", "SetMultisampleFormat",
]);

export function installGlueApi(runtime: UiRuntime, host: GlueHost): void {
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
  fn("GetLocale", (vm) => { vm.pushString(host.locale); return 1; });
  fn("IsMacClient", no);
  fn("IsWindowsClient", yes);
  fn("IsLinuxClient", no);
  fn("IsStreamingTrial", no);
  fn("IsStereoVideoAvailable", no);
  fn("IsSystemSupported", yes);
  fn("IsTrialAccount", no);
  fn("IsInvalidLocale", no);

  // ------------------------------------------------------------------ screen
  // The interface is 768 units high; its width follows the surface's aspect ratio.
  const uiWidth = () => { const s = host.screen(); return 768 * s.width / s.height; };
  fn("GetScreenWidth", (vm) => { vm.pushNumber(uiWidth()); return 1; });
  fn("GetScreenHeight", (vm) => { vm.pushNumber(768); return 1; });
  fn("GetScreenResolutions", (vm) => { const s = host.screen(); vm.pushString(`${s.width}x${s.height}`); return 1; });
  // Indices into GetScreenResolutions / the one multisample format the browser surface has.
  fn("GetCurrentResolution", (vm) => { vm.pushNumber(1); return 1; });
  fn("GetCurrentMultisampleFormat", (vm) => { vm.pushNumber(1); return 1; });
  // One format: the canvas. The client lists (colorBits, depthBits, multisample) triples.
  fn("GetMultisampleFormats", (vm) => {
    vm.pushNumber(SURFACE_FORMAT.colorBits); vm.pushNumber(SURFACE_FORMAT.depthBits); vm.pushNumber(SURFACE_FORMAT.multisample);
    return 3;
  });
  // A single 0 is the client's "refresh rate cannot be set" (windowed), which disables the dropdown.
  fn("GetRefreshRates", (vm) => { vm.pushNumber(0); return 1; });
  fn("GetGamma", (vm) => { vm.pushNumber(1); return 1; });
  // No audio output in Milestone 1.
  fn("Sound_GameSystem_GetNumOutputDrivers", (vm) => { vm.pushNumber(0); return 1; });
  // There is no ScanDLL in a browser, and no native options that changed since the last session.
  fn("IsScanDLLFinished", yes);
  fn("ShowChangedOptionWarnings", no);
  fn("GetChangedOptionWarnings", () => 0);
  fn("GetTerrainMip", (vm) => { vm.pushNumber(0); return 1; });
  fn("GetCursorPosition", (vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  for (const key of ["IsShiftKeyDown", "IsControlKeyDown", "IsAltKeyDown"]) fn(key, no);
  fn("SetCurrentScreen", () => 0);

  // ------------------------------------------------------------------ CVars
  fn("GetCVar", (vm) => { vm.push(host.cvars.get(vm.argString(1))); return 1; });
  fn("GetCVarBool", (vm) => { vm.push(host.cvars.bool(vm.argString(1)) ? 1 : undefined); return 1; });
  fn("GetCVarDefault", (vm) => { vm.push(host.cvars.get(vm.argString(1))); return 1; });
  fn("SetCVar", (vm) => { host.cvars.set(vm.argString(1), vm.toString(2) ?? ""); return 0; });
  fn("RegisterCVar", (vm) => {
    if (host.cvars.get(vm.argString(1)) === undefined) host.cvars.set(vm.argString(1), vm.toString(2) ?? "");
    return 0;
  });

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
  fn("GetServerName", (vm) => { vm.push(host.serverName() ?? host.cvars.get("realmName")); return 1; });
  fn("DefaultServerLogin", (vm) => { host.login(vm.toString(1) ?? "", vm.toString(2) ?? ""); return 0; });
  fn("CancelLogin", () => { host.cancelLogin(); return 0; });
  fn("IsConnectedToServer", (vm) => { vm.push(host.isConnected() ? 1 : undefined); return 1; });
  fn("DisconnectFromServer", () => { host.disconnect(); return 0; });
  fn("QuitGame", () => { host.disconnect(); return 0; });

  // ------------------------------------------------------------------ characters (filled with the session in the next step)
  fn("GetNumCharacters", (vm) => { vm.pushNumber(0); return 1; });

  // ------------------------------------------------------------------ add-ons (Milestone 1 loads none)
  fn("GetNumAddOns", (vm) => { vm.pushNumber(0); return 1; });
  fn("IsAddonVersionCheckEnabled", yes);
  fn("SetAddonVersionCheck", () => 0);

  // ------------------------------------------------------------------ account messages (none on this server)
  fn("AccountMsg_LoadHeaders", () => 0);
  fn("AccountMsg_GetNumUnreadMsgs", (vm) => { vm.pushNumber(0); return 1; });
  fn("AccountMsg_GetIndexNextUnreadMsg", (vm) => { vm.pushNumber(0); return 1; });
}
