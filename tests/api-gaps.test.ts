// The API gap scan (src/client/ApiGaps.ts) over a bare interface and made-up interface files.
import assert from "node:assert/strict";
import test from "node:test";
import { apiGaps } from "../src/client/ApiGaps.ts";
import { createInterface } from "../src/ui/Interface.ts";

test("gaps: missing engine functions and methods, what the interface defines itself left out", () => {
  const ui = createInterface();
  const sources = new Map([
    ["interface\framexml\test.lua", `
      -- NotACall(1) in a comment
      local function LocalHelper() end
      function DefinedHere() return EngineMissing(1), GetTime() end
      function MyFrame:OwnMethod() self:SetPoint("CENTER") self:NoSuchMethod() self:OwnMethod() end
      LocalHelper() DefinedLater() EngineMissing(2) print("CallInString()")
    `],
    ["interface\framexml\later.lua", "DefinedLater = function() end"],
    ["interface\framexml\test.xml", `<Ui><Frame><Scripts><OnLoad>XmlMissing(self) self:AlsoMissing()</OnLoad></Scripts></Frame></Ui>`],
  ]);
  const report = apiGaps(ui.runtime, sources);
  assert.equal(report.files, 3);
  assert.deepEqual(report.globals.map((gap) => [gap.name, gap.uses]), [["EngineMissing", 2], ["XmlMissing", 1]]);
  assert.deepEqual(report.methods.map((gap) => gap.name), ["AlsoMissing", "NoSuchMethod"]);
});
