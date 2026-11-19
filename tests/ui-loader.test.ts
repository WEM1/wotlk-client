import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { createInterface, type Interface } from "../src/ui/Interface.ts";
import { Frame, FontString, Texture } from "../src/ui/objects.ts";

const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };

/** The part of the client's UI.xsd these tests rely on: names the loader reads in the schema's spelling. */
const SCHEMA = `<xs:schema><xs:element name="FontString"/><xs:element name="Layer"/><xs:attribute name="parentKey"/></xs:schema>`;

/** Loads files given as `path → text` (TOC first) into a fresh interface. */
async function load(files: Record<string, string>): Promise<Interface> {
  const ui = createInterface();
  const all: Record<string, string> = { "Interface\\FrameXML\\UI.xsd": SCHEMA, ...files };
  const order = await ui.loader.fetchToc("Interface\\Test\\Test.toc", async (path) => all[path]);
  ui.loader.run(order);
  return ui;
}

function global(ui: Interface, name: string): string | undefined {
  ui.runtime.lua.getGlobal(name);
  const value = ui.runtime.lua.toString(-1) ?? (ui.runtime.lua.toBoolean(-1) ? "true" : undefined);
  ui.runtime.lua.pop(1);
  return value;
}

test("templates, $parent names, layers, fonts, text from globals and the OnLoad order", async () => {
  const ui = await load({
    "Interface\\Test\\Test.toc": "Strings.lua\nTest.xml\n",
    "Interface\\Test\\Strings.lua": 'LOGIN = "Anmelden"\nloads = ""\n',
    "Interface\\Test\\Test.xml": `<Ui>
      <Font name="TestFont" font="Fonts\\FRIZQT__.TTF"><FontHeight><AbsValue val="12"/></FontHeight><Color r="1" g="0.82" b="0"/></Font>
      <Button name="TestButtonTemplate" virtual="true">
        <Size><AbsDimension x="100" y="20"/></Size>
        <Layers><Layer level="BACKGROUND"><Texture name="$parentBack" file="Interface\\Test\\Back"/></Layer></Layers>
        <NormalFont style="TestFont"/>
        <Scripts><OnLoad>loads = loads .. "template:" .. self:GetName() .. ";"</OnLoad></Scripts>
      </Button>
      <Frame name="TestParent">
        <Frames>
          <Button name="$parentLogin" inherits="TestButtonTemplate" text="LOGIN">
            <Scripts><OnClick>clicked = button .. ":" .. tostring(down) .. ":" .. this:GetName() .. ":" .. arg1</OnClick></Scripts>
          </Button>
        </Frames>
        <Layers><Layer level="OVERLAY"><FontString name="$parentTitle" inherits="TestFont" text="LOGIN"/></Layer></Layers>
        <Scripts><OnLoad>loads = loads .. "parent;"</OnLoad></Scripts>
      </Frame>
    </Ui>`,
  });
  try {
    assert.deepEqual(ui.runtime.errors, []);
    // The template's OnLoad is the button's (the element itself has none), and children load before parents.
    assert.equal(global(ui, "loads"), "template:TestParentLogin;parent;");
    ui.runtime.lua.getGlobal("TestParentLogin");
    const button = ui.runtime.objectAt(-1);
    ui.runtime.lua.pop(1);
    assert.ok(button instanceof Frame && button.type === "Button");
    assert.equal(button.width, 100);
    assert.equal(button.parent?.name, "TestParent");
    const back = button.regions.find((region) => region.name === "TestParentLoginBack");
    assert.ok(back instanceof Texture && back.layer === "BACKGROUND" && back.file === "Interface\\Test\\Back");
    // text="LOGIN" is the global string LOGIN, in the client's language.
    const label = button.state.get("fontString");
    assert.ok(label instanceof FontString && label.text === "Anmelden");
    assert.equal(label.font.resolve("height"), 12);
    const title = button.parent!.regions.find((region) => region.name === "TestParentTitle");
    assert.ok(title instanceof FontString && title.text === "Anmelden" && title.layer === "OVERLAY");

    // Handlers get self and their named parameters, plus the old this/arg1 globals.
    ui.runtime.lua.run('TestParentLogin:Click("LeftButton")', "=test");
    assert.equal(global(ui, "clicked"), "LeftButton:false:TestParentLogin:LeftButton");
    assert.equal(global(ui, "this"), undefined, "this is restored after the call");
  } finally {
    ui.runtime.close();
  }
});

test("Show and Hide run OnShow/OnHide for the subtree, events reach registered frames", async () => {
  const ui = await load({
    "Interface\\Test\\Test.toc": "Test.xml\n",
    "Interface\\Test\\Test.xml": `<Ui>
      <Frame name="Outer" hidden="true">
        <Frames><Frame name="Inner"><Scripts>
          <OnShow>shows = (shows or 0) + 1</OnShow><OnHide>hides = (hides or 0) + 1</OnHide>
          <OnLoad>self:RegisterEvent("TEST_EVENT")</OnLoad>
          <OnEvent>seen = event .. ":" .. (...)</OnEvent>
        </Scripts></Frame></Frames>
      </Frame>
    </Ui>`,
  });
  try {
    assert.deepEqual(ui.runtime.errors, []);
    ui.runtime.lua.run("Outer:Show() Outer:Show() Outer:Hide() Inner:Hide() Outer:Show()", "=test");
    assert.equal(global(ui, "shows"), "1", "Inner became visible once; it was hidden before Outer's last Show");
    assert.equal(global(ui, "hides"), "1");
    ui.runtime.fireEvent("TEST_EVENT", "payload");
    assert.equal(global(ui, "seen"), "TEST_EVENT:payload");
  } finally {
    ui.runtime.close();
  }
});

test("CreateFrame with a template, in any case of the type name", async () => {
  const ui = await load({
    "Interface\\Test\\Test.toc": "Test.xml\n",
    "Interface\\Test\\Test.xml": `<Ui><Frame name="Tpl" virtual="true"><Size><AbsDimension x="7" y="9"/></Size></Frame></Ui>`,
  });
  try {
    ui.runtime.lua.run('local f = CreateFrame("BUTTON", "Made", nil, "Tpl") made = f:GetObjectType() .. f:GetWidth()', "=test");
    assert.equal(global(ui, "made"), "Button7");
  } finally {
    ui.runtime.close();
  }
});

test("the client's GlueXML loads; what remains are only C functions not provided yet", withClient, async () => {
  for (const locale of ["enGB", "deDE"] as const) {
    const chain = await ClientArchives.open(CLIENT_DIR, locale);
    const ui = createInterface();
    try {
      const order = await ui.loader.fetchToc("Interface\\GlueXML\\GlueXML.toc", async (path) => {
        const bytes = chain.read(path);
        return bytes ? new TextDecoder().decode(bytes) : undefined;
      });
      ui.loader.run(order);
      assert.ok(ui.runtime.frames.length > 900, `${locale}: ${ui.runtime.frames.length} frames`);
      const other = ui.runtime.errors.map((e) => e.message.split("\n")[0]!).filter((m) => !/attempt to call global '[A-Z]/.test(m));
      assert.deepEqual(other, [], `${locale}: errors other than missing C functions`);
    } finally {
      ui.runtime.close();
      chain.close();
    }
  }
});

test("element and attribute names are read in the schema's spelling, whatever their case", async () => {
  // FrameXML writes <Fontstring> in places (PartyFrameTemplates.xml, FloatingChatFrame.xml).
  const ui = await load({
    "Interface\\Test\\Test.toc": "Test.xml\n",
    "Interface\\Test\\Test.xml": `<Ui>
      <Frame name="TestOwner">
        <Layers><layer level="ARTWORK"><Fontstring name="$parentName" parentkey="label" text="x"/></layer></Layers>
      </Frame>
    </Ui>`,
  });
  try {
    assert.deepEqual(ui.runtime.errors.map((e) => e.message), []);
    ui.runtime.lua.run("labelIsName = TestOwner.label == TestOwnerName", "=test");
    ui.runtime.lua.getGlobal("labelIsName");
    assert.equal(ui.runtime.lua.toBoolean(-1), true);
    ui.runtime.lua.pop(1);
  } finally {
    ui.runtime.close();
  }
});

test("a FontString template that inherits a font object gives the font string that font", async () => {
  const ui = await load({
    "Interface\\Test\\Test.toc": "Test.xml\n",
    "Interface\\Test\\Test.xml": `<Ui>
      <Font name="TestFont" font="Fonts\\FRIZQT__.TTF"><FontHeight><AbsValue val="12"/></FontHeight></Font>
      <FontString name="TestFontTemplate" inherits="TestFont" virtual="true"/>
      <Frame name="TestFrame"><Layers><Layer><FontString name="$parentText" inherits="TestFontTemplate"/></Layer></Layers></Frame>
    </Ui>`,
  });
  try {
    ui.runtime.lua.run(`local file, height = TestFrameText:GetFont() RESULT = file .. " " .. height .. " " .. TestFrameText:GetFontObject():GetName()`, "=test");
    assert.equal(global(ui, "RESULT"), "Fonts\\FRIZQT__.TTF 12 TestFont");
  } finally {
    ui.runtime.close();
  }
});
