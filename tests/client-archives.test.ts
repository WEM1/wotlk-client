import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { ClientArchives, archiveOrder } from "../src/gateway/ClientArchives.ts";

const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };

test("each locale's chain holds only its own locale archives, patches first", () => {
  for (const locale of ["enGB", "deDE"] as const) {
    const order = archiveOrder(locale);
    assert.equal(order[0], `${locale}/patch-${locale}-3.MPQ`);
    assert.equal(order.at(-1), "common.MPQ");
    const other = locale === "enGB" ? "deDE" : "enGB";
    assert.ok(order.every((name) => !name.includes(other)), `${locale} chain mentions ${other}`);
    assert.ok(order.every((name) => !/speech|backup|base-/i.test(name)));
  }
});

test("the real client: GlobalStrings.lua and GlueStrings.lua come from the locale's own patch", withClient, async () => {
  const expected = {
    enGB: { ACCEPT: "Accept", QUIT: "Quit" },
    deDE: { ACCEPT: "Annehmen", QUIT: "Beenden" },
  } as const;
  for (const locale of ["enGB", "deDE"] as const) {
    const chain = await ClientArchives.open(CLIENT_DIR, locale);
    try {
      const globals = new TextDecoder().decode(chain.read("Interface/FrameXML/GlobalStrings.lua"));
      const glue = new TextDecoder().decode(chain.read("Interface\\GlueXML\\GlueStrings.lua"));
      assert.match(globals, new RegExp(`^ACCEPT = "${expected[locale].ACCEPT}";`, "m"), locale);
      assert.match(glue, new RegExp(`^QUIT = "${expected[locale].QUIT}";`, "m"), locale);
      assert.equal(chain.sourceOf("Interface/FrameXML/GlobalStrings.lua"), `${locale}/patch-${locale}-3.MPQ`);
      assert.ok(chain.has("Fonts/FRIZQT__.TTF"), `${locale} has the interface font`);
      assert.equal(chain.read("Interface/FrameXML/NoSuchFile.lua"), undefined);
      // The bytes survive the file being closed and other files being read afterwards.
      const toc = chain.read("Interface/GlueXML/GlueXML.toc")!;
      chain.read("Interface/GlueXML/AccountLogin.xml");
      chain.read("Fonts/FRIZQT__.TTF");
      const text = new TextDecoder().decode(toc);
      assert.match(text, /^##DebugHook\.lua\r?\nGlueStrings\.lua\r?\n/, `${locale} GlueXML.toc starts as the client wrote it`);
      assert.match(text, /^GlueStrings\.lua\r?$/m);
      assert.ok(!text.includes("\0"), "no heap garbage in the text");
    } finally {
      chain.close();
    }
  }
});
