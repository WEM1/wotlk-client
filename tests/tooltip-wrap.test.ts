// GameTooltip line wrapping (src/ui/tooltipMethods.ts): which calls wrap, where lines break and how
// big the tooltip gets. The rule was measured in the native 3.3.5a client (see WRAP_WIDTH there).
// Text is measured here by a stand-in: every character 6 wide, every line 12 high.

import assert from "node:assert/strict";
import test from "node:test";
import { createInterface, type Interface } from "../src/ui/Interface.ts";
import type { FontString } from "../src/ui/objects.ts";
import { Frame } from "../src/ui/objects.ts";
import { setTooltipContent } from "../src/ui/tooltipMethods.ts";

const SCHEMA = `<xs:schema><xs:element name="FontString"/><xs:element name="Layer"/><xs:attribute name="parentKey"/></xs:schema>`;
const CHAR = 6;
const LINE = 12;
/** The engine adds 10.24 on each side of the text (0x808e74; measured 20.48 in all). */
const padded = (size: number) => size + 2 * 10.24;

/** Greedy word wrap as the client does it: a word fits when it does without the space after it. */
function wrap(text: string, width: number | undefined): string[] {
  if (!width) return [text];
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/(?<= )/)) {
    if (current && (current.length + word.trimEnd().length) * CHAR > width) {
      lines.push(current);
      current = "";
    }
    current += word;
  }
  lines.push(current);
  return lines;
}

async function tooltipUi(): Promise<Interface> {
  const ui = createInterface();
  const files: Record<string, string> = {
    "Interface\\FrameXML\\UI.xsd": SCHEMA,
    "Interface\\Test\\Test.toc": "Test.xml\n",
    "Interface\\Test\\Test.xml": `<Ui><Font name="GameTooltipText" font="Fonts\\FRIZQT__.TTF"><FontHeight><AbsValue val="12"/></FontHeight></Font></Ui>`,
  };
  ui.loader.run(await ui.loader.fetchToc("Interface\\Test\\Test.toc", async (path) => files[path]));
  ui.layout = {
    rect: () => undefined,
    stringWidth: (text: FontString, wrapWidth?: number) => Math.max(0, ...wrap(text.text, wrapWidth).map((line) => line.length * CHAR)),
    stringHeight: (text: FontString) => wrap(text.text, text.width || undefined).length * LINE,
  };
  run(ui, `Owner = CreateFrame("Frame", "Owner") Tip = CreateFrame("GameTooltip", "TestTip")`);
  return ui;
}

function run(ui: Interface, code: string): void {
  ui.runtime.lua.run(code, "=test");
}

function tip(ui: Interface): Frame {
  const frame = ui.runtime.frames.find((each) => each.name === "TestTip");
  assert.ok(frame instanceof Frame);
  return frame;
}

function left(ui: Interface, index: number): FontString {
  ui.runtime.lua.getGlobal(`TestTipTextLeft${index}`);
  const object = ui.runtime.objectAt(-1) as FontString;
  ui.runtime.lua.pop(1);
  return object;
}

/** 60 words of 4 letters: 7 fit in 230.4 (6 × 30 + 24 = 204; 8 would need 234), so 9 lines. */
const LONG = Array.from({ length: 60 }, () => "abcd").join(" ");

test("AddLine's wrap argument breaks a long line at 230.4 and the tooltip takes its widest line", async () => {
  const ui = await tooltipUi();
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:AddLine("Ruhestein") Tip:AddLine(LONG, 0, 1, 0, 1) Tip:Show()`.replace("LONG", JSON.stringify(LONG)));
  // The widest broken line is 7 words with its space, 210; the tooltip adds its pad.
  assert.equal(left(ui, 2).width, 210);
  assert.equal(tip(ui).width, padded(210));
  assert.equal(tip(ui).height, padded(LINE + 2 + 9 * LINE));
});

test("a wider unwrapped line sets where wrapped lines break", async () => {
  const ui = await tooltipUi();
  const title = "x".repeat(50); // 300 wide
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:AddLine("${title}") Tip:AddLine(${JSON.stringify(LONG)}, 1, 1, 1, 1) Tip:Show()`);
  // 10 words per line (9 × 30 + 24 = 294), 6 lines; the wrapped text is as wide as the tooltip's inside.
  assert.equal(left(ui, 2).width, 300);
  assert.equal(tip(ui).width, padded(300));
  assert.equal(tip(ui).height, padded(LINE + 2 + 6 * LINE));
});

test("AddLine without wrap, and AddDoubleLine even with a 9th argument, stay on one line", async () => {
  const ui = await tooltipUi();
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:AddLine(${JSON.stringify(LONG)}, 1, 1, 1) Tip:AddDoubleLine(${JSON.stringify(LONG)}, "r", 1, 1, 1, 1, 1, 1, 1) Tip:Show()`);
  assert.equal(left(ui, 1).width, 0);
  assert.equal(left(ui, 2).width, 0);
  assert.equal(tip(ui).height, padded(LINE + 2 + LINE));
});

test("SetText's wrap argument, and ClearLines drops the wrap", async () => {
  const ui = await tooltipUi();
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:SetText(${JSON.stringify(LONG)}, 1, 1, 1, 1, 1)`);
  assert.equal(left(ui, 1).width, 210);
  assert.equal(tip(ui).height, padded(9 * LINE));
  run(ui, `Tip:ClearLines() Tip:AddLine("kurz") Tip:Show()`);
  assert.equal(left(ui, 1).width, 0);
  assert.equal(tip(ui).width, padded(4 * CHAR));
});

test("a line added to a shown tooltip waits for the next Show (the micro buttons' trailing \" \")", async () => {
  const ui = await tooltipUi();
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:AddLine("a") Tip:Show() Tip:AddLine(" ")`);
  assert.equal(tip(ui).height, padded(LINE));
  run(ui, `Tip:Show()`);
  assert.equal(tip(ui).height, padded(LINE + 2 + LINE));
});

test("content lines marked wrap (item spell lines, descriptions) wrap", async () => {
  const ui = await tooltipUi();
  setTooltipContent(ui.runtime, "SetBagItem", () => ({ lines: [{ left: "Ruhestein" }, { left: LONG, wrap: true }] }));
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:SetBagItem(0, 1)`);
  assert.equal(left(ui, 2).width, 210);
  assert.equal(tip(ui).width, padded(210));
});

test("a double line's texts are 38.4 apart (0x808e70; measured \"aaa\" + \"bbb\" in a 104.75 wide tooltip)", async () => {
  const ui = await tooltipUi();
  run(ui, `Tip:SetOwner(Owner, "ANCHOR_RIGHT") Tip:AddLine("x") Tip:AddDoubleLine("aaa", "bbb") Tip:Show()`);
  assert.equal(tip(ui).width, padded(3 * CHAR + 38.4 + 3 * CHAR));
});
