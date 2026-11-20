// The automation's inspection functions (src/client/Inspect.ts) over a bare interface.
import assert from "node:assert/strict";
import test from "node:test";
import { findTarget, frames, plainText, runLua, texts } from "../src/client/Inspect.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { Layout } from "../src/ui/Layout.ts";

function setup() {
  const ui = createInterface();
  const layout = new Layout({ left: 0, bottom: 0, width: 1024, height: 768 }, { width: (text) => text.text.length * 6, height: () => 12 }, () => undefined);
  ui.runtime.lua.run(`
    local button = CreateFrame("Button", "TestButton", nil)
    button:SetPoint("BOTTOMLEFT", nil, "BOTTOMLEFT", 100, 200)
    button:SetWidth(80) button:SetHeight(20)
    local label = button:CreateFontString("TestButtonLabel")
    label:SetFont("Fonts\FRIZQT__.TTF", 12)
    label:SetPoint("CENTER", button, "CENTER") label:SetWidth(80) label:SetHeight(20)
    label:SetText("|cffffd200Welt betreten|r")
    local hidden = CreateFrame("Frame", "TestHidden") hidden:Hide()
  `, "=test");
  return { ui, layout };
}

test("runLua: expressions and statements, values as JSON, print captured, errors with a trace", () => {
  const { ui } = setup();
  assert.deepEqual(runLua(ui.runtime, "1 + 1, 'ä', nil, true"), { ok: true, values: [2, "ä", null, true], printed: [] });
  assert.deepEqual(runLua(ui.runtime, "local t = { 1, 2, x = { y = 3 } } print('hi', 4) return t.x, { 5, 6 }"),
    { ok: true, values: [{ y: 3 }, [5, 6]], printed: ["hi 4"] });
  assert.deepEqual(runLua(ui.runtime, "TestButton").values, [{ $object: "Button", name: "TestButton" }]);
  const failed = runLua(ui.runtime, "error('kaputt')");
  assert.equal(failed.ok, false);
  assert.match(failed.error!, /kaputt/);
  assert.equal(runLua(ui.runtime, "this is not lua").ok, false);
  // print is back to normal afterwards.
  assert.equal(runLua(ui.runtime, "print == __AGENT_RUN").values?.[0], false);
});

test("frames, texts and targets: by name or by visible text, hidden frames left out", () => {
  const { ui, layout } = setup();
  assert.equal(plainText("|cffffd200Welt betreten|r"), "Welt betreten");
  const listed = frames(ui.runtime, layout, { match: "test" });
  assert.deepEqual(listed.map((each) => each.name), ["TestButton"]);
  assert.deepEqual(listed[0]!.rect, { left: 100, bottom: 200, width: 80, height: 20 });
  assert.equal(listed[0]!.text, "Welt betreten");
  assert.ok(texts(ui.runtime, layout).some((each) => each.text === "Welt betreten" && each.owner === "TestButtonLabel"));
  for (const wanted of ["TestButton", "Welt betreten", "betreten"]) {
    const target = findTarget(ui.runtime, layout, wanted);
    assert.deepEqual([target?.frame.name, target?.x, target?.y], ["TestButton", 140, 210], wanted);
  }
  assert.equal(findTarget(ui.runtime, layout, "nirgends"), undefined);
});
