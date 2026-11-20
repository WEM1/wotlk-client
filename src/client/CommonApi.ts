// The C functions Wow.exe gives both interfaces (GlueXML and FrameXML) alike: build and platform,
// the drawing surface, CVars, modifier keys and the cursor. Glue- and world-only functions live in
// src/glue/GlueApi.ts and src/world/WorldApi.ts.

import { type Lua, LuaType } from "../lua/Lua.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { CVars } from "../glue/CVars.ts";
import type { Frame } from "../ui/objects.ts";

/** The 3.3.5a build this client is. */
export const BUILD = Object.freeze({ version: "3.3.5", build: "12340", date: "Jun 24 2010", tocVersion: 30300 });
/** Wrath of the Lich King: expansion level 2. */
export const CLIENT_EXPANSION_LEVEL = 2;
/** The browser canvas this client draws to (the renderer requests exactly this format). */
export const SURFACE_FORMAT = Object.freeze({ colorBits: 24, depthBits: 24, multisample: 1 });

export interface VideoCaps {
  anisotropic: boolean;
  pixelShaders: boolean;
  vertexShaders: boolean;
  trilinear: boolean;
  tripleBuffering: boolean;
  maxAnisotropy: number;
  hardwareCursor: boolean;
}

/** Keyboard modifiers and the pointer, as the input layer last saw them. */
export interface InputState {
  shift: boolean;
  control: boolean;
  alt: boolean;
  /** Pointer position in interface units at scale 1 (768 high), origin bottom left. */
  cursorX: number;
  cursorY: number;
  /** The mouse-enabled frame under the pointer. */
  mouseFocus: Frame | undefined;
  /** The mouse button of the last press ("LeftButton", …), for modified clicks naming a button. */
  button?: string;
}

export function idleInput(): InputState {
  return { shift: false, control: false, alt: false, cursorX: 0, cursorY: 0, mouseFocus: undefined };
}

export interface CommonHost {
  readonly locale: ClientLocale;
  readonly cvars: CVars;
  /** The drawing surface in pixels. */
  screen(): { width: number; height: number };
  /** What the browser's graphics can do, for `GetVideoCaps`. */
  videoCaps(): VideoCaps;
  readonly input: InputState;
}

/** Functions whose effect does not exist in Milestone 1 (no audio, no leaving the page); they do nothing. */
export const COMMON_NOT_IN_M1 = Object.freeze([
  "StopMusic", "StopAllSFX",
  "LaunchURL", "Screenshot", "ShowCursor", "HideCursor",
  "SetGamma", "SetTerrainMip", "SetScreenResolution", "SetMultisampleFormat",
]);

export function installCommonApi(runtime: UiRuntime, host: CommonHost): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const yes = (vm: Lua) => { vm.pushNumber(1); return 1; };
  const no = (vm: Lua) => { vm.pushNil(); return 1; };
  const flag = (vm: Lua, value: boolean) => { vm.push(value ? 1 : undefined); return 1; };

  for (const name of COMMON_NOT_IN_M1) fn(name, () => 0);

  // ------------------------------------------------------------------ sound (no audio in Milestone 1)
  // The arguments and answers are the client's; nothing is heard yet.
  const isText = (vm: Lua, index: number) => vm.type(index) === LuaType.String || vm.type(index) === LuaType.Number;
  // PlaySound(id | "name") (Wow.exe 0x9858b0): a SoundEntries id or name; answers nothing.
  fn("PlaySound", (vm) => (isText(vm, 1) ? 0 : vm.raise('Usage: PlaySound("sound")')));
  // PlaySoundFile("file") (0x9859b0) and PlayMusic("file") (0x985950) answer 1.
  fn("PlaySoundFile", (vm) => { if (!isText(vm, 1)) return vm.raise('Usage: PlaySoundFile("soundfile")'); vm.pushNumber(1); return 1; });
  fn("PlayMusic", (vm) => { if (!isText(vm, 1)) return vm.raise('Usage: PlayMusic("musicfile")'); vm.pushNumber(1); return 1; });

  // ------------------------------------------------------------------ build and platform
  fn("GetLocale", (vm) => { vm.pushString(host.locale); return 1; });
  fn("IsMacClient", no);
  fn("IsWindowsClient", yes);
  fn("IsLinuxClient", no);
  fn("IsStereoVideoAvailable", no);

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
  fn("GetVideoCaps", (vm) => {
    const caps = host.videoCaps();
    flag(vm, caps.anisotropic); flag(vm, caps.pixelShaders); flag(vm, caps.vertexShaders); flag(vm, caps.trilinear);
    flag(vm, caps.tripleBuffering);
    vm.pushNumber(caps.maxAnisotropy);
    flag(vm, caps.hardwareCursor);
    return 7;
  });
  fn("GetTerrainMip", (vm) => { vm.pushNumber(0); return 1; });
  // High-resolution character textures: the browser reads the same client textures, so they are.
  fn("IsPlayerResolutionAvailable", yes);
  // No audio output in Milestone 1.
  fn("Sound_GameSystem_GetNumOutputDrivers", (vm) => { vm.pushNumber(0); return 1; });

  // ------------------------------------------------------------------ input
  const { input } = host;
  fn("IsShiftKeyDown", (vm) => flag(vm, input.shift));
  fn("IsControlKeyDown", (vm) => flag(vm, input.control));
  fn("IsAltKeyDown", (vm) => flag(vm, input.alt));
  fn("IsModifierKeyDown", (vm) => flag(vm, input.shift || input.control || input.alt));
  // The left/right variants: the browser reports which side only on the key events themselves.
  fn("IsLeftShiftKeyDown", (vm) => flag(vm, input.shift));
  fn("IsLeftControlKeyDown", (vm) => flag(vm, input.control));
  fn("IsLeftAltKeyDown", (vm) => flag(vm, input.alt));
  fn("IsRightShiftKeyDown", no);
  fn("IsRightControlKeyDown", no);
  fn("IsRightAltKeyDown", no);
  runtime.cursor = () => ({ x: input.cursorX, y: input.cursorY });
  fn("GetCursorPosition", (vm) => { vm.pushNumber(input.cursorX); vm.pushNumber(input.cursorY); return 2; });
  fn("GetMouseFocus", () => { runtime.pushObject(input.mouseFocus); return 1; });

  // ------------------------------------------------------------------ CVars
  const { cvars } = host;
  fn("GetCVar", (vm) => { vm.push(cvars.get(vm.argString(1))); return 1; });
  fn("GetCVarBool", (vm) => flag(vm, cvars.bool(vm.argString(1))));
  fn("GetCVarDefault", (vm) => { vm.push(cvars.defaultOf(vm.argString(1))); return 1; });
  // The engine's CVar bounds are not known here; nil makes the options panels use their own limits.
  fn("GetCVarMin", no);
  fn("GetCVarMax", no);
  fn("SetCVar", (vm) => { cvars.set(vm.argString(1), vm.toString(2) ?? ""); return 0; });
  // ConsoleExec("command") (Wow.exe 0x608270 -> the console's 0x7658a0): leading spaces off, the first
  // word looked up among the console commands (0x768900), and a name that is none goes to the CVar
  // handler (DAT_00caba2c): `name value` sets that CVar (as `/console cameraDistanceMaxFactor 3`
  // does), `name` alone only shows it on the console. Not built: the console's own commands
  // (reloadui, gxRestart, ...); an unknown name writes "Unknown command" to the console, which the
  // browser does not show.
  fn("ConsoleExec", (vm) => {
    if (!isText(vm, 1)) return vm.raise('Usage: ConsoleExec("console_command")');
    const [name, ...rest] = (vm.toString(1) ?? "").trimStart().split(/\s+/);
    const value = rest.join(" ").replace(/^"(.*)"$/, "$1");
    if (name && value !== "" && cvars.get(name) !== undefined) cvars.set(name, value);
    return 0;
  });
  fn("RegisterCVar", (vm) => {
    if (cvars.get(vm.argString(1)) === undefined) cvars.set(vm.argString(1), vm.toString(2) ?? "");
    return 0;
  });
}
