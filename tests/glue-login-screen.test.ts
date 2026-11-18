// The client's GlueXML, started as the engine starts it, shows the login screen with only the
// client's own words in the selected language (SPEC-M1 §7, acceptance 1-2).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { CVars, parseConfigWtf } from "../src/glue/CVars.ts";
import { installGlueApi } from "../src/glue/GlueApi.ts";
import { LuaType } from "../src/lua/Lua.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { FontString } from "../src/ui/objects.ts";

const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };

async function startLoginScreen(locale: "enGB" | "deDE") {
  const chain = await ClientArchives.open(CLIENT_DIR, locale);
  const ui = createInterface();
  const config = parseConfigWtf(readFileSync(`${CLIENT_DIR}/WTF/Config.wtf`, "utf8"));
  installGlueApi(ui.runtime, {
    locale, cvars: new CVars(config, locale), screen: () => ({ width: 1920, height: 1080 }),
    login: () => {}, cancelLogin: () => {}, serverName: () => undefined, isConnected: () => false, disconnect: () => {},
  });
  const order = await ui.loader.fetchToc("Interface\\GlueXML\\GlueXML.toc", async (path) => {
    const bytes = chain.read(path);
    return bytes ? new TextDecoder().decode(bytes) : undefined;
  });
  chain.close();
  ui.loader.run(order);
  ui.runtime.fireEvent("FRAMES_LOADED");
  ui.runtime.lua.run('SetGlueScreen("login")', "=engine");
  for (let tick = 0; tick < 5; tick++) ui.runtime.update(0.1);
  return { ui, config };
}

/** Every string-valued global of the loaded interface: the client's GlueStrings and friends. */
function stringGlobals(ui: Awaited<ReturnType<typeof startLoginScreen>>["ui"]): Set<string> {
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

function visibleTexts(ui: Awaited<ReturnType<typeof startLoginScreen>>["ui"]): string[] {
  const texts = new Set<string>();
  for (const frame of ui.runtime.frames) {
    if (!frame.isVisible()) continue;
    for (const region of frame.regions) {
      if (region instanceof FontString && region.isVisible() && region.text.trim()) texts.add(region.text);
    }
  }
  return [...texts];
}

test("the login screen starts without errors and shows only the client's words", withClient, async () => {
  const seen: Record<string, string[]> = {};
  for (const locale of ["enGB", "deDE"] as const) {
    const { ui, config } = await startLoginScreen(locale);
    try {
      assert.deepEqual(ui.runtime.errors.map((e) => e.message), [], `${locale}: errors`);
      ui.runtime.lua.getGlobal("CURRENT_GLUE_SCREEN");
      assert.equal(ui.runtime.lua.toString(-1), "login");
      ui.runtime.lua.pop(1);

      const client = stringGlobals(ui);
      const versionLine = `${ui.runtime.globalString("NORMAL_BUILD")} 3.3.5 (12340) (${ui.runtime.globalString("RELEASE_BUILD")})\nJun 24 2010`;
      const texts = visibleTexts(ui);
      assert.ok(texts.length >= 10, `${locale}: ${texts.length} visible texts`);
      for (const text of texts) {
        const known = client.has(text) || text === versionLine || text === config.get("realmname");
        assert.ok(known, `${locale}: «${text}» is not one of the client's strings, the version line or the realm name`);
      }
      seen[locale] = texts;
    } finally {
      ui.runtime.close();
    }
  }
  // The two languages really differ where the client's words differ.
  assert.ok(seen["deDE"]!.includes("Passwort") && !seen["deDE"]!.includes("Password"));
  assert.ok(seen["enGB"]!.includes("Password") && !seen["enGB"]!.includes("Passwort"));
});
