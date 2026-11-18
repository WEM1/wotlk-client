import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { parseXml, XmlError } from "../src/ui/Xml.ts";

const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };

test("elements, attributes, entities, CDATA, comments and line numbers", () => {
  const root = parseXml(`<?xml version="1.0"?>
<Ui xmlns="http://www.blizzard.com/wow/ui/">
  <!-- a comment -->
  <Frame name="Test" hidden='true'>
    <Size><AbsDimension x="10" y="20"/></Size>
    <Scripts><OnLoad>if a &lt; b and c &gt; d then x = "&amp;" end</OnLoad>
      <OnShow><![CDATA[ if a < b then end ]]></OnShow></Scripts>
  </Frame>
</Ui>`, "Test.xml");
  assert.equal(root.name, "Ui");
  const frame = root.children[0]!;
  assert.equal(frame.name, "Frame");
  assert.equal(frame.line, 4);
  assert.equal(frame.attributes.get("hidden"), "true");
  assert.equal(frame.children[0]!.children[0]!.attributes.get("y"), "20");
  const scripts = frame.children[1]!;
  assert.equal(scripts.children[0]!.text, 'if a < b and c > d then x = "&" end');
  assert.equal(scripts.children[1]!.text.trim(), "if a < b then end");
});

test("malformed documents fail with the file and line", () => {
  assert.throws(() => parseXml("<Ui>\n<Frame>\n</Ui>", "Bad.xml"), (error: unknown) =>
    error instanceof XmlError && /Bad\.xml:3: <\/Ui> closes <Frame> from line 2/.test(error.message));
  assert.throws(() => parseXml("<Ui a=1/>", "Bad.xml"), /not quoted/);
  assert.throws(() => parseXml("<Ui>&nope;</Ui>", "Bad.xml"), /unknown entity/);
});

test("every GlueXML file of both locales parses", withClient, async () => {
  for (const locale of ["enGB", "deDE"] as const) {
    const chain = await ClientArchives.open(CLIENT_DIR, locale);
    try {
      const toc = new TextDecoder().decode(chain.read("Interface\\GlueXML\\GlueXML.toc")!);
      const xmlFiles = toc.split(/\r?\n/).map((line) => line.trim()).filter((line) => !line.startsWith("#") && line.toLowerCase().endsWith(".xml"));
      assert.ok(xmlFiles.length > 20, `${locale}: ${xmlFiles.length} XML files in the TOC`);
      for (const file of xmlFiles) {
        const path = `Interface\\GlueXML\\${file}`;
        const root = parseXml(new TextDecoder().decode(chain.read(path)!), path);
        assert.equal(root.name, "Ui", path);
      }
    } finally {
      chain.close();
    }
  }
});
