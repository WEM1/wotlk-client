// Text wrapping and the "..." truncation (src/render/Text.ts), on a stand-in canvas whose glyphs are
// all 6 px wide, recording what is drawn where.
import assert from "node:assert/strict";
import test from "node:test";
import { Fonts, TextRenderer } from "../src/render/Text.ts";
import { FontString } from "../src/ui/objects.ts";

const drawn: { text: string; y: number }[] = [];
class FakeContext {
  font = ""; textBaseline = ""; fillStyle = ""; strokeStyle = ""; lineWidth = 0; lineJoin = "";
  measureText(text: string) { return { width: [...text].length * 6 }; }
  fillText(text: string, _x: number, y: number) { drawn.push({ text, y }); }
  strokeText() {}
  clearRect() {}
}
class FakeCanvas { width = 1; height = 1; getContext() { return new FakeContext(); } }
(globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = FakeCanvas;

/** The rows drawn for `text` in a box `width` wide (interface units, one pixel per unit). */
function rows(text: string, options: { width: number; boxHeight?: number; maxLines?: number; nonSpaceWrap?: boolean }): string[] {
  const renderer = new TextRenderer(new Fonts(() => ""));
  const fontString = new FontString(undefined);
  fontString.text = text;
  fontString.font.props.height = 12;
  fontString.width = options.width;
  fontString.height = options.boxHeight ?? 0;
  fontString.maxLines = options.maxLines ?? 0;
  fontString.nonSpaceWrap = options.nonSpaceWrap ?? false;
  drawn.length = 0;
  renderer.draw(fontString, options.width, 100, 1);
  const byRow = new Map<number, string>();
  for (const run of drawn) byRow.set(run.y, (byRow.get(run.y) ?? "") + run.text);
  return [...byRow.values()];
}

test("wrapping: at spaces, after a joiner, and inside a word wider than the row", () => {
  // 60 px is 10 glyphs; the space after a word may stand past the edge.
  assert.deepEqual(rows("aaaa bbbb cccc", { width: 60 }), ["aaaa bbbb ", "cccc"]);
  assert.deepEqual(rows("Schwert-Spezialisierung", { width: 60 }), ["Schwert-", "Spezialisi", "erung"]);
});

test("the ellipsis: maxLines, a declared height, and a word wider than its row without nonspacewrap", () => {
  // maxLines 3 without nonspacewrap: the long word ends the text on its first row, behind "...".
  assert.deepEqual(rows("Entfesselungskünstler", { width: 60, maxLines: 3 }), ["Entfess..."]);
  // With nonspacewrap the word breaks and shows whole.
  assert.deepEqual(rows("Entfesselungskünstler", { width: 60, maxLines: 3, nonSpaceWrap: true }), ["Entfesselu", "ngskünstle", "r"]);
  // One line in a 12-unit box: the rest goes behind "...".
  assert.deepEqual(rows("aaaa bbbbbb", { width: 60, boxHeight: 12 }), ["aaaa bb..."]);
  // Too many lines for maxLines.
  assert.deepEqual(rows("aaaa bbbb cccc dddd", { width: 60, maxLines: 1 }), ["aaaa bb..."]);
  // No maxLines and no declared height: never cut.
  assert.deepEqual(rows("Entfesselungskünstler", { width: 60 }), ["Entfesselu", "ngskünstle", "r"]);
  // Text that fits is drawn as it is.
  assert.deepEqual(rows("Werfen", { width: 60, maxLines: 3 }), ["Werfen"]);
});
