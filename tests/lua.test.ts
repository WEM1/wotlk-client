import assert from "node:assert/strict";
import test from "node:test";
import { Lua, LuaError, LuaType } from "../src/lua/Lua.ts";

test("Lua 5.1 runs, with setfenv, WoW's bit library and the client's number format", () => {
  const vm = Lua.create();
  try {
    vm.run(`
      result = { _VERSION, type(setfenv), bit.band(0xFF, 0x0F), bit.lshift(1, 4), tostring(1e15), tostring(1/0) }
    `, "=test");
    vm.getGlobal("result");
    const values: string[] = [];
    for (let index = 1; index <= 6; index++) {
      vm.rawGetI(-1, index);
      values.push(vm.toString(-1) ?? String(vm.toBoolean(-1)));
      vm.pop(1);
    }
    vm.pop(1);
    // MSVC's "%.14g", as Wow.exe prints numbers (tools/lua-wasm/BUILD.json patches).
    assert.deepEqual(values, ["Lua 5.1", "function", "15", "16", "1e+015", "1.#INF"]);
  } finally {
    vm.close();
  }
});

test("host functions take arguments and return results; their errors are Lua errors", () => {
  const vm = Lua.create();
  try {
    vm.setGlobalFunction("Add", (lua) => {
      lua.pushNumber(lua.argNumber(1) + lua.argNumber(2));
      return 1;
    });
    vm.setGlobalFunction("Greet", (lua) => {
      lua.pushString(`Hallo, ${lua.argString(1)} – äöü`);
      lua.pushBoolean(true);
      return 2;
    });
    vm.setGlobalFunction("Fail", (lua) => lua.raise("broken on purpose"));
    vm.setGlobalFunction("Throw", () => { throw new Error("from JavaScript"); });
    vm.run(`
      sum = Add(2, 40)
      text, flag = Greet("Welt")
      okFail, failMessage = pcall(Fail)
      okThrow, throwMessage = pcall(Throw)
      okArg, argMessage = pcall(Add, "x")
    `, "=test");
    const read = (name: string) => {
      vm.getGlobal(name);
      const value = vm.type(-1) === LuaType.Boolean ? vm.toBoolean(-1) : vm.toString(-1);
      vm.pop(1);
      return value;
    };
    assert.equal(read("sum"), "42");
    assert.equal(read("text"), "Hallo, Welt – äöü");
    assert.equal(read("flag"), true);
    assert.equal(read("okFail"), false);
    assert.match(String(read("failMessage")), /broken on purpose/);
    assert.equal(read("okThrow"), false);
    assert.match(String(read("throwMessage")), /from JavaScript/);
    assert.match(String(read("argMessage")), /bad argument #1 \(number expected, got string\)/);
    assert.equal(vm.top(), 0, "the stack is balanced");
  } finally {
    vm.close();
  }
});

test("compile and runtime errors throw LuaError with the chunk name and a traceback", () => {
  const vm = Lua.create();
  try {
    assert.throws(() => vm.run("this is not lua", "@Interface\\GlueXML\\Broken.lua"), (error: unknown) =>
      error instanceof LuaError && /Broken\.lua:1:/.test(error.message));
    assert.throws(() => vm.run("local t = nil\nreturn t.field", "@Interface\\GlueXML\\Nil.lua"), (error: unknown) =>
      error instanceof LuaError && /Nil\.lua:2: attempt to index local 't'/.test(error.message) && /stack traceback/.test(error.message));
    assert.equal(vm.top(), 0);
  } finally {
    vm.close();
  }
});

test("registry references keep a Lua function for later calls", () => {
  const vm = Lua.create();
  try {
    vm.run("function Handler(a) return a * 2 end", "=test");
    vm.getGlobal("Handler");
    const ref = vm.ref();
    vm.pushRef(ref);
    vm.pushNumber(21);
    vm.pcall(1, 1);
    assert.equal(vm.toNumber(-1), 42);
    vm.pop(1);
    vm.unref(ref);
  } finally {
    vm.close();
  }
});

test("format takes the client's positional arguments", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`result = format("%2$s hat %1$d Punkte, %%%s", 3, "Aelina", "ok") .. "|" .. ("%5.1f"):format(2.25)`, "=test");
    ui.runtime.lua.getGlobal("result");
    assert.equal(ui.runtime.lua.toString(-1), "Aelina hat 3 Punkte, %ok|  2.2");
  } finally {
    ui.runtime.close();
  }
});

test("strlenutf8 counts characters, not bytes", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  ui.runtime.lua.run('RESULT = strlenutf8("Grüße") .. "," .. strlenutf8("") .. "," .. #"Grüße"', "=test");
  ui.runtime.lua.getGlobal("RESULT");
  assert.equal(ui.runtime.lua.toString(-1), "5,0,7");
});

test("frame attributes: names in any case, and the modified lookup the secure templates use", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local f = CreateFrame("Button", "AttributeTestButton")
      f:SetAttribute("Type", "action")
      f:SetAttribute("action", 73)
      f:SetAttribute("shift-type2", "macro")
      f:SetAttribute("*unit2", "focus")
      f:SetAttribute("alt-spell*", "Heal")
      RESULT = table.concat({
        tostring(f:GetAttribute("type")), tostring(f:GetAttribute("TYPE")),
        -- prefix, name, suffix: exact, then "*"..name..suffix, prefix..name.."*", "*"..name.."*", name
        tostring(f:GetAttribute("", "type", "1")), tostring(f:GetAttribute("shift-", "type", "2")),
        tostring(f:GetAttribute("ctrl-", "unit", "2")), tostring(f:GetAttribute("alt-", "spell", "1")),
        tostring(f:GetAttribute("", "action", "1")), tostring(f:GetAttribute("", "missing", "1")),
        tostring(SecureButton_GetModifiedAttribute and SecureButton_GetModifiedAttribute(f, "type", "LeftButton")),
      }, ",")`, "=test");
    ui.runtime.lua.getGlobal("RESULT");
    const expected = "action,action,action,macro,focus,Heal,73,nil";
    assert.ok(ui.runtime.lua.toString(-1)!.startsWith(expected), ui.runtime.lua.toString(-1));
  } finally {
    ui.runtime.close();
  }
});

test("SetFrameLevel as Wow.exe 0x49e9d0 / 0x4910a0: children follow, at most 128 up at a time, negative is an error", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local parent = CreateFrame("Frame", "LevelTestParent")
      local child = CreateFrame("Frame", nil, parent)
      local base, childBase = parent:GetFrameLevel(), child:GetFrameLevel()
      parent:SetFrameLevel(base + 5)
      local a, b = parent:GetFrameLevel() - base, child:GetFrameLevel() - childBase
      parent:SetFrameLevel(1000)
      local c = parent:GetFrameLevel() - base
      local ok, err = pcall(parent.SetFrameLevel, parent, -1)
      RESULT = table.concat({ a, b, c, tostring(ok), err:match("Passed negative frame level: %-1") or err }, ",")`, "=test");
    ui.runtime.lua.getGlobal("RESULT");
    assert.equal(ui.runtime.lua.toString(-1), "5,5,133,false,Passed negative frame level: -1");
  } finally {
    ui.runtime.close();
  }
});

test("colours and alphas are the client's bytes; GetText answers nil for no text (Wow.exe 0x48bd20, 0x48c1c0, 0x48d730)", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local f = CreateFrame("Frame")
      local t = f:CreateTexture()
      t:SetVertexColor(2, 0.5, -1, 0.5)
      local r, g, b, a = t:GetVertexColor()
      t:SetVertexColor(0.2, 0.2, 0.2)
      local _, _, _, kept = t:GetVertexColor()
      t:SetAlpha(0.333)
      local fs = f:CreateFontString()
      fs:SetFont("Fonts\FRIZQT__.TTF", 12)
      fs:SetText("x") fs:SetText("")
      local empty = fs:GetText()
      fs:SetText(nil)
      f:SetAlpha(0.333)
      RESULT = string.format("%.7f %.7f %.7f %.7f %.7f %.8f %s %s %.8f", r, g, b, a, kept, t:GetAlpha(), tostring(empty), tostring(fs:GetText()), f:GetAlpha())`, "=test");
    ui.runtime.lua.getGlobal("RESULT");
    // r clamped to 1 → 255 × 0.00392156 (float); g 0.5 → byte 128; b clamped to 0; a 0.5 → 128 and kept.
    const k = Math.fround(0.003921560011804104);
    const f = (byte: number) => Math.fround(byte * k).toFixed(7);
    const alpha = Math.fround(85 * Math.fround(0.003921568859368563)).toFixed(8);
    assert.equal(ui.runtime.lua.toString(-1), `${f(255)} ${f(128)} ${f(0)} ${f(128)} ${f(128)} ${alpha} nil nil ${(85 / 255).toFixed(8)}`);
  } finally {
    ui.runtime.close();
  }
});

test("IsModifiedClick: Bindings.xml's modified clicks against the held modifiers (Wow.exe 0x55f940)", async () => {
  const { Bindings } = await import("../src/world/Bindings.ts");
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    const xml = `<Bindings><ModifiedClick action="SELFCAST" default="ALT"/><ModifiedClick action="CHATLINK" default="SHIFT-BUTTON1"/>
      <ModifiedClick action="FOCUSCAST" default="NONE"/><ModifiedClick action="ONLYBUTTON" default="BUTTON2"/></Bindings>`;
    const bindings = new Bindings(ui.runtime, xml, "");
    const state = { shift: false, control: false, alt: false, button: "LeftButton" };
    bindings.setModifiers(() => state);
    assert.equal(bindings.isModifiedClick(undefined), false);
    assert.equal(bindings.isModifiedClick("SELFCAST"), false);
    state.alt = true;
    assert.equal(bindings.isModifiedClick("SELFCAST"), true);
    assert.equal(bindings.isModifiedClick(undefined), true, "any modifier");
    state.shift = true;
    assert.equal(bindings.isModifiedClick("SELFCAST"), true, "other modifiers may be down too");
    state.button = "RightButton";
    assert.equal(bindings.isModifiedClick("CHATLINK"), true, "with modifiers the button is not tested");
    assert.equal(bindings.isModifiedClick("FOCUSCAST"), false, "NONE never");
    assert.equal(bindings.isModifiedClick("ONLYBUTTON"), true, "a button alone: the last one pressed");
    assert.equal(bindings.isModifiedClick("UNKNOWN"), false);
  } finally {
    ui.runtime.close();
  }
});

test("EditBox text as Wow.exe 0x965960: limits, numeric, OnTextSet now and OnTextChanged in the next update", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    const lua = ui.runtime.lua;
    lua.run(`
      LOG = {}
      local e = CreateFrame("EditBox", "TestEdit")
      e:SetScript("OnTextSet", function() LOG[#LOG + 1] = "set" end)
      e:SetScript("OnTextChanged", function(_, userInput) LOG[#LOG + 1] = "changed " .. tostring(userInput) end)
      e:SetMaxBytes(4)
      e:SetText("äbcd")
      CUT, BYTES = e:GetText(), e:GetMaxBytes()
      e:SetText("äb")
      LOG[#LOG + 1] = "same"
      e:SetMaxBytes(0) e:SetMaxLetters(5)
      e:SetCursorPosition(1)
      e:Insert("XYZW")
      INSERTED, CURSOR = e:GetText(), e:GetUTF8CursorPosition()
      local n = CreateFrame("EditBox")
      n:SetNumeric(true)
      n:SetText("12a")
      NUMERIC = n:GetText()
      n:Insert("3") n:Insert("x")
      NUMERIC2 = n:GetText()
      OK = pcall(e.SetText, e, nil)`, "=test");
    const global = (name: string) => { lua.getGlobal(name); const value = lua.toString(-1) ?? String(lua.toBoolean(-1)); lua.pop(1); return value; };
    // "äbcd" is 5 bytes; SetMaxBytes(4) keeps 3: "äb". GetMaxBytes answers 4.
    assert.equal(global("CUT"), "äb");
    assert.equal(global("BYTES"), "4");
    // Five letters at most: "ä" + "XYZ" + "b" (one of "XYZW" has no room); the cursor after it.
    assert.equal(global("INSERTED"), "äXYZb");
    assert.equal(global("CURSOR"), "4");
    assert.equal(global("NUMERIC"), "");
    assert.equal(global("NUMERIC2"), "3");
    assert.equal(global("OK"), "false");
    lua.run(`BEFORE = table.concat(LOG, ",")`, "=test");
    assert.equal(global("BEFORE"), "set,same");
    ui.runtime.update(0.016);
    lua.run(`AFTER = table.concat(LOG, ",")`, "=test");
    assert.equal(global("AFTER"), "set,same,changed true");
  } finally {
    ui.runtime.close();
  }
});

test("a font string without a font refuses SetText (Wow.exe 0x48d780)", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local fs = CreateFrame("Frame"):CreateFontString("TestNoFont")
      OK, MESSAGE = pcall(fs.SetText, fs, "x")
      TEXT = tostring(fs:GetText())`, "=test");
    const global = (name: string) => { ui.runtime.lua.getGlobal(name); const value = ui.runtime.lua.toString(-1) ?? String(ui.runtime.lua.toBoolean(-1)); ui.runtime.lua.pop(1); return value; };
    assert.equal(global("OK"), "false");
    assert.match(global("MESSAGE"), /TestNoFont:SetText\(\): Font not set$/);
    assert.equal(global("TEXT"), "nil");
  } finally {
    ui.runtime.close();
  }
});

test("AddMessage as Wow.exe 0x972f20 / 0x9747c0: optional colour, the font's colour, backFill, usage", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const { messageState } = await import("../src/ui/messageFrames.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local s = CreateFrame("ScrollingMessageFrame", "TestScroll")
      s:SetTextColor(0, 1, 0)
      s:SetMaxLines(2)
      s:AddMessage("plain", 7, nil, 9)
      s:AddMessage("red", 2, 0, 0, 5)
      s:AddMessage("old", 0, 0, 1, 1, true)
      s:AddMessage("")
      OK = pcall(s.AddMessage, s, nil)
      local m = CreateFrame("MessageFrame", "TestMessages")
      m:AddMessage("half", 1, 0)
      m:AddMessage({})`, "=test");
    const frame = (name: string) => ui.runtime.frames.find((each) => each.name === name)!;
    const scroll = messageState(frame("TestScroll")).messages.map(({ text, r, g, b, id, accessID }) => ({ text, r, g, b, id, accessID }));
    // Full at 2: the backFilled "old" took the oldest's ("plain") place.
    assert.deepEqual(scroll, [
      { text: "old", r: 0, g: 0, b: 1, id: 1, accessID: 0 },
      { text: "red", r: 1, g: 0, b: 0, id: 5, accessID: 0 },
    ]);
    const messages = messageState(frame("TestMessages")).messages.map(({ text, r, g, b }) => ({ text, r, g, b }));
    assert.deepEqual(messages, [{ text: "half", r: 1, g: 1, b: 1 }]);
    ui.runtime.lua.getGlobal("OK");
    assert.equal(ui.runtime.lua.toBoolean(-1), false);
  } finally {
    ui.runtime.close();
  }
});

test("AddMessage without a colour takes the font's and reads typeID from argument 3", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const { messageState } = await import("../src/ui/messageFrames.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local s = CreateFrame("ScrollingMessageFrame", "TestScroll2")
      s:SetTextColor(0, 1, 0)
      s:AddMessage("plain", 7, false, 3, 4)`, "=test");
    const [message] = messageState(ui.runtime.frames.find((each) => each.name === "TestScroll2")!).messages;
    assert.deepEqual({ ...message, age: 0 }, { text: "plain", r: 0, g: 1, b: 0, a: 1, id: 7, accessID: 3, extraData: 4, age: 0 });
  } finally {
    ui.runtime.close();
  }
});

test("RegisterForClicks as Wow.exe 0x9781d0 / 0x96e9c0: LeftButtonUp by default, names ignore case, the call replaces", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const { answersClick } = await import("../src/ui/clicks.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      CreateFrame("Button", "TestNew")
      local b = CreateFrame("Button", "TestClicks")
      b:RegisterForClicks("leftbuttondown", "RightButtonUp", "Nonsense")
      local c = CreateFrame("CheckButton", "TestAny")
      c:RegisterForClicks("LeftButtonUp") c:RegisterForClicks("AnyDown")
      local n = CreateFrame("Button", "TestNone") n:RegisterForClicks()`, "=test");
    const frame = (name: string) => ui.runtime.frames.find((each) => each.name === name)!;
    const answers = (name: string) => ["LeftButton", "RightButton", "Button5"].flatMap((button) =>
      [true, false].filter((down) => answersClick(frame(name), button, down)).map((down) => `${button}${down ? "Down" : "Up"}`));
    assert.deepEqual(answers("TestNew"), ["LeftButtonUp"]);
    assert.deepEqual(answers("TestClicks"), ["LeftButtonDown", "RightButtonUp"]);
    assert.deepEqual(answers("TestAny"), ["LeftButtonDown", "RightButtonDown", "Button5Down"]);
    assert.deepEqual(answers("TestNone"), []);
  } finally {
    ui.runtime.close();
  }
});

test("CreateFrame as Wow.exe 0x81bb20: the id, and the client's errors", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local function err(...) local ok, message = pcall(CreateFrame, ...) return ok and "ok" or message:gsub("^.-: ", "", 0) end
      local f = CreateFrame("button", "TestId", UIParent, nil, 7.9)
      ID = f:GetID()
      local fs = f:CreateFontString()
      E = table.concat({ err(nil), err("Frame", nil, 5), err("Frame", nil, {}), err("Frame", nil, fs),
        err("Frame", nil, nil, "NoSuchTemplate"), err("Nonsense") }, "|")`, "=test");
    ui.runtime.lua.getGlobal("ID");
    assert.equal(ui.runtime.lua.toNumber(-1), 7);
    ui.runtime.lua.getGlobal("E");
    assert.deepEqual(ui.runtime.lua.toString(-1)!.split("|").map((message) => message.replace(/^\[string "=test"\]:\d+: /, "")), [
      'Usage: CreateFrame("frameType" [, "name"] [, parent] [, "template"] [, id])',
      'Usage: CreateFrame("frameType" [, "name"] [, parent] [, "template"] [, id])',
      "CreateFrame: Couldn't find 'this' in parent object",
      "CreateFrame: Wrong parent object type, expected frame",
      'CreateFrame(): Couldn\'t find inherited node "NoSuchTemplate"',
      "CreateFrame: Unknown frame type 'Nonsense'",
    ]);
  } finally {
    ui.runtime.close();
  }
});

test("SetPoint as Wow.exe 0x49db10: $parent names, offsets as a pair, the client's errors", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local function err(r, ...) local ok, message = pcall(r.SetPoint, r, ...) return ok and "ok" or message end
      local box = CreateFrame("Frame", "TestBox")
      local mid = CreateFrame("Frame", nil, box)
      local a = CreateFrame("Frame", "TestA", mid)
      local b = CreateFrame("Frame", "TestBoxB", mid)
      a:SetPoint("LEFT", "$parentB", "RIGHT", 5)
      local p, rel, rp, x, y = a:GetPoint(1)
      R = table.concat({ p, rel:GetName(), rp, x, y }, " ")
      local c = CreateFrame("Frame", "TestC") c:SetPoint("TOP", a)
      E = table.concat({ err(a, "MIDDLE"), err(a, "LEFT", "NoSuchFrame"), err(a, "LEFT", a), err(a, "TOP", c), err(a, "TOP", b, "UP"), err(a, 7) }, "|")`, "=test");
    ui.runtime.lua.getGlobal("R");
    assert.equal(ui.runtime.lua.toString(-1), "LEFT TestBoxB RIGHT 0 0");
    ui.runtime.lua.getGlobal("E");
    assert.deepEqual(ui.runtime.lua.toString(-1)!.split("|").map((message) => message.replace(/^\[string "=test"\]:\d+: /, "")), [
      "TestA:SetPoint(): Unknown region point",
      "TestA:SetPoint(): Couldn't find region named 'NoSuchFrame'",
      "TestA:SetPoint(): trying to anchor to itself",
      "TestA:SetPoint(): TestC is dependent on this",
      "TestA:SetPoint(): Unknown region point",
      "TestA:SetPoint(): Unknown region point",
    ]);
  } finally {
    ui.runtime.close();
  }
});

test("SetFontObject as Wow.exe 0x48d380 / 0x4a3790: fonts only, by name, nil clears, no loops", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local function err(o, ...) local ok, message = pcall(o.SetFontObject, o, ...) return ok and "ok" or message end
      local a = CreateFont("TestFontA") local b = CreateFont("TestFontB")
      b:SetFontObject("TestFontA")
      local fs = CreateFrame("Frame"):CreateFontString("TestString")
      E = table.concat({ err(fs, "TestFontB"), err(fs, nil), err(fs), err(fs, fs), err(fs, "NoFont"), err(a, b) }, "|")`, "=test");
    ui.runtime.lua.getGlobal("E");
    assert.deepEqual(ui.runtime.lua.toString(-1)!.split("|"), [
      "ok", "ok",
      'Usage: TestString:SetFontObject(font or "font" or nil)',
      "TestString:SetFontObject(): Wrong object type, expected font",
      "TestString:SetFontObject(): Couldn't find font named NoFont",
      "TestFontA:SetFontObject(): Can't create a font object loop",
    ]);
  } finally {
    ui.runtime.close();
  }
});
