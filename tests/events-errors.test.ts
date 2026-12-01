// RegisterAllEvents (Wow.exe 0x49F0E0) and script errors through seterrorhandler
// (FrameScript_HandleError 0x819730), as an add-on such as Forge's test bridge relies on them.
import assert from "node:assert/strict";
import test from "node:test";
import { createInterface } from "../src/ui/Interface.ts";

function value(ui: ReturnType<typeof createInterface>, name: string): string {
  ui.runtime.lua.getGlobal(name);
  const text = ui.runtime.lua.toString(-1) ?? "nil";
  ui.runtime.lua.pop(1);
  return text;
}

test("a frame registered for all events gets every event, except those it unregisters by name", () => {
  const ui = createInterface();
  ui.runtime.lua.run(`
    seen = ""
    local all = CreateFrame("Frame")
    all:RegisterAllEvents()
    all:SetScript("OnEvent", function(_, event) seen = seen .. event .. ";" end)
    all:UnregisterEvent("UNIT_HEALTH")
    allFrame = all
    registered = tostring(all:IsEventRegistered("LOOT_OPENED")) .. "," .. tostring(all:IsEventRegistered("UNIT_HEALTH"))
  `, "=setup");
  ui.runtime.fireEvent("LOOT_OPENED", 0);
  ui.runtime.fireEvent("UNIT_HEALTH", "player");
  ui.runtime.fireEvent("CHAT_MSG_LOOT", "x");
  assert.equal(value(ui, "seen"), "LOOT_OPENED;CHAT_MSG_LOOT;");
  assert.equal(value(ui, "registered"), "true,false");
  ui.runtime.lua.run("allFrame:UnregisterAllEvents()", "=off");
  ui.runtime.fireEvent("LOOT_OPENED", 0);
  assert.equal(value(ui, "seen"), "LOOT_OPENED;CHAT_MSG_LOOT;");
});

test("a script error reaches the seterrorhandler function; the client log keeps the traceback", () => {
  const ui = createInterface();
  const reported: string[] = [];
  ui.runtime.onError = (error) => reported.push(error.message);
  ui.runtime.lua.run(`
    caught = "none"
    seterrorhandler(function(message) caught = message end)
    local f = CreateFrame("Frame")
    f:RegisterEvent("LOOT_OPENED")
    f:SetScript("OnEvent", function() error("boom") end)
  `, "@Interface\\\\AddOns\\\\Probe\\\\Probe.lua");
  ui.runtime.fireEvent("LOOT_OPENED", 0);
  assert.match(value(ui, "caught"), /Probe\.lua:\d+: boom$/);
  assert.ok(reported.some((message) => message.includes("boom")), "the client log has it too");
  // debuginfo and debugload exist and return nothing (Wow.exe 0x8E5250).
  ui.runtime.lua.run("assert(select('#', debuginfo()) == 0 and select('#', debugload()) == 0)", "=stubs");
});

test("the seterrorhandler function runs before the stack unwinds, so debugstack shows where the error was raised", () => {
  // Wow.exe 0x819BB0 installs FrameScript_HandleError (0x819730) as the lua_pcall error function: the
  // handler runs while the failing code is still on the stack (add-ons read it with debugstack).
  const ui = createInterface();
  const reported: string[] = [];
  ui.runtime.onError = (error) => reported.push(error.message);
  ui.runtime.lua.run(`
    stack = "none"
    seterrorhandler(function(message) stack = debugstack(2) end)
  `, "=setup");
  ui.runtime.lua.run(`
    local f = CreateFrame("Frame")
    f:RegisterEvent("LOOT_OPENED")
    f:SetScript("OnEvent", function() local t = nil; return t.x end)
  `, "@Interface\\AddOns\\Raiser\\Raiser.lua");
  ui.runtime.fireEvent("LOOT_OPENED", 0);
  assert.match(value(ui, "stack"), /Interface\\AddOns\\Raiser\\Raiser\.lua:4/);
  assert.equal(reported.filter((message) => message.includes("attempt to index")).length, 1, "reported once");
  // The automation path (the agent's lua command) does not reach the add-on's handler.
  ui.runtime.lua.run(`stack = "untouched"`, "=reset");
  assert.throws(() => ui.runtime.lua.run("error('probe')", "=agent"));
  assert.equal(value(ui, "stack"), "untouched");
});
