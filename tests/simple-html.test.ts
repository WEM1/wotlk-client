// The HTML subset of the client's strings (LOGIN_* dialogs) as SimpleHTML shows it.
import assert from "node:assert/strict";
import test from "node:test";
import { formatHyperlink, parseSimpleHtml } from "../src/ui/SimpleHtml.ts";
import { parseText } from "../src/render/Text.ts";

const FORMAT = "|cff06ff07|H%s|h[%s]|h|r"; // GlueDialog.xml's GlueDialogHTML

test("paragraphs keep their alignment, links take the widget's hyperlink format", () => {
  const blocks = parseSimpleHtml('<html><body><p align="CENTER">Falsch. Siehe <a href="https://x.test/?a=1&amp;b=2">https://x.test</a> dazu.</p><p>Zwei<br/>Zeilen</p></body></html>', FORMAT);
  assert.deepEqual(blocks, [
    { type: "P", align: "CENTER", text: "Falsch. Siehe |cff06ff07|Hhttps://x.test/?a=1&b=2|h[https://x.test]|h|r dazu." },
    { type: "P", align: undefined, text: "Zwei|nZeilen" },
  ]);
});

test("text without <html> is one plain paragraph; headers are their own blocks", () => {
  assert.deepEqual(parseSimpleHtml("Bitte warten", FORMAT), [{ type: "P", align: undefined, text: "Bitte warten" }]);
  assert.deepEqual(parseSimpleHtml("<html><body><h1>Titel</h1>Text &lt;1&gt;</body></html>", undefined).map((b) => [b.type, b.text]),
    [["H1", "Titel"], ["P", "Text <1>"]]);
});

test("positional hyperlink arguments and drawn link text", () => {
  assert.equal(formatHyperlink("%2$s at %1$s", "url", "text"), "text at url");
  // Only the link's shown text is drawn, in its color.
  const [line] = parseText("Siehe |cff06ff07|Hhttps://x.test|h[https://x.test]|h|r.");
  assert.deepEqual(line!.map((run) => run.text), ["Siehe ", "[https://x.test]", "."]);
});
