// The client's GlueXML, started as the engine starts it, shows the login screen with only the
// client's own words in the selected language (SPEC-M1 §7, acceptance 1-2).
import assert from "node:assert/strict";
import test from "node:test";
import { Frame } from "../src/ui/objects.ts";
import { global, startGlue, stringGlobals, tick, visibleTexts, withClient } from "./support/glue.ts";

test("the login screen starts without errors and shows only the client's words", withClient, async () => {
  const seen: Record<string, string[]> = {};
  for (const locale of ["enGB", "deDE"] as const) {
    const { ui, config, close } = await startGlue(locale);
    try {
      assert.deepEqual(ui.runtime.errors.map((e) => e.message), [], `${locale}: errors`);
      assert.equal(global(ui, "CURRENT_GLUE_SCREEN"), "login");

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
      close();
    }
  }
  // The two languages really differ where the client's words differ.
  assert.ok(seen["deDE"]!.includes("Passwort") && !seen["deDE"]!.includes("Password"));
  assert.ok(seen["enGB"]!.includes("Password") && !seen["enGB"]!.includes("Passwort"));
});

test("a refused login opens the client's HTML error dialog with its own words", withClient, async () => {
  const { ui, close } = await startGlue("deDE");
  try {
    const text = ui.runtime.globalString("LOGIN_UNKNOWN_ACCOUNT")!;
    assert.match(text, /^<html>/);
    // What GlueSession fires for AzerothCore's WOW_FAIL_UNKNOWN_ACCOUNT.
    ui.runtime.fireEvent("OPEN_STATUS_DIALOG", "OKAY_HTML", text);
    tick(ui, 2);
    assert.deepEqual(ui.runtime.errors.map((e) => e.message), []);
    ui.runtime.lua.getGlobal("GlueDialog");
    const dialog = ui.runtime.objectAt(-1);
    ui.runtime.lua.pop(1);
    assert.ok(dialog instanceof Frame && dialog.isVisible(), "GlueDialog is shown");
    const shown = visibleTexts(ui);
    assert.ok(shown.some((t) => t.startsWith("Die eingegebenen Informationen sind ungültig.")), shown.join(" | "));
    assert.ok(shown.includes(ui.runtime.globalString("OKAY")!), "the dialog's button");
  } finally {
    close();
  }
});
