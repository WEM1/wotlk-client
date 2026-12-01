// Protected actions (src/ui/ProtectedActions.ts): what add-on code may do outside a click or key
// press, and in combat, after Wow.exe's CanPerformAction (0x5191C0).
import assert from "node:assert/strict";
import test from "node:test";
import { createInterface } from "../src/ui/Interface.ts";
import { Bindings } from "../src/world/Bindings.ts";

function setup() {
  const ui = createInterface();
  const runtime = ui.runtime;
  const events: unknown[][] = [];
  runtime.eventObservers.add((event, args) => { if (event.startsWith("ADDON_ACTION")) events.push([event, ...args]); });
  const done: string[] = [];
  // Host functions standing for the client's checked functions.
  for (const [name, action] of [["Calendar", 19], ["Regroup", 11], ["Cast", 0]] as const) {
    runtime.setGlobalFunction(name, () => { if (runtime.protectedActions.canPerform(action, name)) done.push(name); return 0; });
  }
  const load = (source: string, chunk: string) => { runtime.lua.load(source, chunk); runtime.lua.pcall(0, 0); };
  const call = (name: string) => { runtime.lua.getGlobal(name); runtime.lua.pcall(0, 0); };
  return { ui, runtime, events, done, load, call };
}

test("add-on code: a hardware-event action only inside a click or key press, with ADDON_ACTION_BLOCKED", () => {
  const { runtime, events, done, load, call } = setup();
  load("function Ledger_Create() Calendar() end", "@Interface\\AddOns\\Ledger\\Core.lua");
  call("Ledger_Create");
  assert.deepEqual(done, [], "from a timer or event it is refused");
  assert.deepEqual(events, [["ADDON_ACTION_BLOCKED", "Ledger", "Calendar()"]]);
  runtime.protectedActions.duringHardwareEvent(() => call("Ledger_Create"));
  assert.deepEqual(done, ["Calendar"], "inside the click it goes through");
  assert.equal(runtime.protectedActions.hardwareEvent, false, "the hardware event ends with the handler");
});

test("Blizzard's code and other untainted code may always; Blizzard_ add-ons count as Blizzard's", () => {
  const { events, done, load, call } = setup();
  load("function Blizz() Calendar() Cast() end", "@Interface\\AddOns\\Blizzard_Calendar\\Blizzard_Calendar.lua");
  call("Blizz");
  load("Calendar()", "@Interface\\FrameXML\\UIParent.lua");
  assert.deepEqual(done, ["Calendar", "Cast", "Calendar"]);
  assert.deepEqual(events, []);
});

test("taint follows the call stack: Blizzard code called from an add-on is tainted", () => {
  const { runtime, events, done, load, call } = setup();
  load("function Blizz_Create() Calendar() end", "@Interface\\FrameXML\\Calendar.lua");
  load("function Ledger_Go() Blizz_Create() end", "@Interface\\AddOns\\Ledger\\Core.lua");
  call("Ledger_Go");
  assert.deepEqual(done, []);
  assert.deepEqual(events.at(-1), ["ADDON_ACTION_BLOCKED", "Ledger", "Calendar()"]);
  assert.equal(runtime.protectedActions.taintedBy(), undefined, "nothing tainted once the add-on returned");
});

test("forbidden actions never from add-on code, even in a click; combat actions only out of combat", () => {
  const { runtime, events, done, load, call } = setup();
  load("function Ledger_Cast() Cast() end function Ledger_Regroup() Regroup() end", "@Interface\\AddOns\\Ledger\\Core.lua");
  runtime.protectedActions.duringHardwareEvent(() => call("Ledger_Cast"));
  assert.deepEqual(events.at(-1), ["ADDON_ACTION_FORBIDDEN", "Ledger", "Cast()"]);
  call("Ledger_Regroup");
  assert.deepEqual(done, ["Regroup"], "out of combat it needs no click");
  runtime.protectedActions.allowProtected = () => false;
  call("Ledger_Regroup");
  assert.deepEqual(done, ["Regroup"]);
  assert.deepEqual(events.at(-1), ["ADDON_ACTION_BLOCKED", "Ledger", "Regroup()"]);
});

test("a key binding runs as a hardware event (CGUIBindings::ExecKey 0x563150)", () => {
  const { runtime, done, load } = setup();
  load("function Ledger_Create() Calendar() end", "@Interface\\AddOns\\Ledger\\Core.lua");
  const bindings = new Bindings(runtime, `<Bindings><Binding name="LEDGER_CREATE">Ledger_Create()</Binding></Bindings>`, "bind CTRL-K LEDGER_CREATE");
  assert.equal(bindings.press("CTRL-K", true), true);
  assert.deepEqual(done, ["Calendar"]);
});

test("the action that moves the character ends the hardware event (action 0)", () => {
  const { runtime, done, load, call } = setup();
  load("function Blizz_Move() Cast() end", "@Interface\\FrameXML\\Move.lua");
  load("function Ledger_Create() Calendar() end", "@Interface\\AddOns\\Ledger\\Core.lua");
  runtime.protectedActions.duringHardwareEvent(() => { call("Blizz_Move"); call("Ledger_Create"); });
  assert.deepEqual(done, ["Cast"], "after action 0 the rest of the click is no hardware event");
  runtime.protectedActions.duringHardwareEvent(() => call("Ledger_Create"));
  assert.deepEqual(done, ["Cast", "Calendar"], "the next click is a hardware event again");
});

test("the client's own checked functions refuse add-on code as Wow.exe does", () => {
  const { runtime, events, load, call } = setup();
  const bindings = new Bindings(runtime, "<Bindings/>", "");
  bindings.install();
  load(`function Ledger_Bind() LedgerBound = SetBinding("CTRL-J", "TOGGLEAUTORUN") end
        function Ledger_Run() RunMacroText("/say hi") end`, "@Interface\\AddOns\\Ledger\\Core.lua");
  // RunMacroText as MacroApi checks it (the macro runner itself is not needed here).
  runtime.lua.setGlobalFunction("RunMacroText", () => { runtime.protectedActions.canPerform(3, "RunMacroText"); return 0; });
  call("Ledger_Bind");
  runtime.lua.getGlobal("LedgerBound");
  assert.equal(runtime.lua.toNumber(-1), 1, "out of combat an add-on may bind keys");
  runtime.lua.pop(1);
  runtime.protectedActions.allowProtected = () => false;
  call("Ledger_Bind");
  runtime.lua.getGlobal("LedgerBound");
  assert.equal(runtime.lua.isNoneOrNil(-1), true, "in combat SetBinding answers nil");
  runtime.lua.pop(1);
  assert.deepEqual(events.at(-1), ["ADDON_ACTION_BLOCKED", "Ledger", "SetBinding()"]);
  runtime.protectedActions.allowProtected = () => true;
  runtime.protectedActions.duringHardwareEvent(() => call("Ledger_Run"));
  assert.deepEqual(events.at(-1), ["ADDON_ACTION_FORBIDDEN", "Ledger", "RunMacroText()"], "macro text never from an add-on");
});
