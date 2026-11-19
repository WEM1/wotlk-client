// Starts the client's GlueXML headless, as the engine does: load the TOC, FRAMES_LOADED, the login
// screen, a few frame ticks. Shared by the glue tests.
import { existsSync, readFileSync } from "node:fs";
import { ClientArchives } from "../../src/gateway/ClientArchives.ts";
import { idleInput } from "../../src/client/CommonApi.ts";
import { cvarDefaultValues } from "../../src/gateway/CVarDefaults.ts";
import { CVars, parseConfigWtf } from "../../src/glue/CVars.ts";
import { installGlueApi, type GlueSessionApi } from "../../src/glue/GlueApi.ts";
import type { ClientLocale } from "../../src/locale/ClientLocale.ts";
import { LuaType } from "../../src/lua/Lua.ts";
import { createInterface } from "../../src/ui/Interface.ts";
import { FontString } from "../../src/ui/objects.ts";

export const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
export const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };

/** A WebGL2 browser with anisotropic filtering. */
export const VIDEO_CAPS = { anisotropic: true, pixelShaders: true, vertexShaders: true, trilinear: true, tripleBuffering: false, maxAnisotropy: 16, hardwareCursor: true };

/** A session that never connects; tests replace the parts they drive. */
export function offlineSession(overrides: Partial<GlueSessionApi> = {}): GlueSessionApi {
  return {
    login: () => {}, cancelLogin: () => {}, statusDialogClick: () => {}, realm: () => undefined,
    isConnected: () => false, disconnect: () => {}, requestCharacterList: () => {}, characters: () => [],
    selectCharacter: () => {}, readyForAccountDataTimes: () => {}, requestRealmSplitInfo: () => {}, enterWorld: () => {},
    ...overrides,
  };
}

export type Glue = Awaited<ReturnType<typeof startGlue>>;

export async function startGlue(
  locale: ClientLocale,
  session: (chain: ClientArchives) => GlueSessionApi | Promise<GlueSessionApi> = () => offlineSession(),
) {
  const chain = await ClientArchives.open(CLIENT_DIR, locale);
  const ui = createInterface();
  const config = parseConfigWtf(readFileSync(`${CLIENT_DIR}/WTF/Config.wtf`, "utf8"));
  const cvars = new CVars(config, locale, cvarDefaultValues(readFileSync(`${CLIENT_DIR}/Wow.exe`), locale));
  installGlueApi(ui.runtime, {
    locale, cvars, input: idleInput(), screen: () => ({ width: 1920, height: 1080 }), videoCaps: () => VIDEO_CAPS, session: await session(chain),
  });
  const order = await ui.loader.fetchToc("Interface\\GlueXML\\GlueXML.toc", async (path) => {
    const bytes = chain.read(path);
    return bytes ? new TextDecoder().decode(bytes) : undefined;
  });
  ui.loader.run(order);
  ui.runtime.fireEvent("FRAMES_LOADED");
  ui.runtime.fireEvent("SET_GLUE_SCREEN", "login");
  tick(ui, 5);
  return { ui, config, cvars, chain, close: () => { ui.runtime.close(); chain.close(); } };
}

export function tick(ui: Glue["ui"], count: number, seconds = 0.1): void {
  for (let index = 0; index < count; index++) ui.runtime.update(seconds);
}

export function global(ui: Glue["ui"], name: string): string | undefined {
  ui.runtime.lua.getGlobal(name);
  const value = ui.runtime.lua.toString(-1);
  ui.runtime.lua.pop(1);
  return value;
}

/** Every string-valued global of the loaded interface: the client's GlueStrings and friends. */
export function stringGlobals(ui: Glue["ui"]): Set<string> {
  const vm = ui.runtime.lua;
  const values = new Set<string>();
  vm.getGlobal("_G");
  vm.pushNil();
  while (vm.next(-2)) {
    if (vm.type(-1) === LuaType.String) values.add(vm.toString(-1)!);
    vm.pop(1);
  }
  vm.pop(1);
  return values;
}

export function visibleTexts(ui: Glue["ui"]): string[] {
  const texts = new Set<string>();
  for (const frame of ui.runtime.frames) {
    if (!frame.isVisible()) continue;
    for (const region of frame.regions) {
      if (region instanceof FontString && region.isVisible() && region.text.trim()) texts.add(region.text);
    }
  }
  return [...texts];
}
