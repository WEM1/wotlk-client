// getglobal and setglobal (Wow.exe 0x816910 and 0x8168d0). Blizzard_DebugTools calls getglobal while
// it loads, which the default error frame does on the first Lua error (Forge live run 0278b0191f63).
import assert from "node:assert/strict";
import test from "node:test";
import { createInterface } from "../src/ui/Interface.ts";

function value(ui: ReturnType<typeof createInterface>, name: string): string {
  ui.runtime.lua.getGlobal(name);
  const text = ui.runtime.lua.toString(-1) ?? "nil";
  ui.runtime.lua.pop(1);
  return text;
}

test("getglobal reads a global by its name; a name that is no string or number gives nil", () => {
  const ui = createInterface();
  ui.runtime.lua.run(`
    ForgeValue = "yes"
    _G["7"] = "seven"
    got = tostring(getglobal("ForgeValue")) .. "," .. tostring(getglobal("Missing")) .. ","
      .. tostring(getglobal(7)) .. "," .. tostring(getglobal({})) .. "," .. tostring(getglobal())
  `, "=getglobal");
  assert.equal(value(ui, "got"), "yes,nil,seven,nil,nil");
});

test("setglobal sets a global by its name and refuses a name that is no string", () => {
  const ui = createInterface();
  ui.runtime.lua.run(`
    setglobal("ForgeSet", 42)
    ForgeCleared = 1
    setglobal("ForgeCleared")
    local ok, message = pcall(setglobal, {}, 1)
    got = tostring(ForgeSet) .. "," .. tostring(ForgeCleared) .. "," .. tostring(ok) .. "," .. message
  `, "=setglobal");
  assert.equal(value(ui, "got"), "42,nil,false,bad argument #1 to 'setglobal' (string expected, got table)");
});
