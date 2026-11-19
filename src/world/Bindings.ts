// Key bindings: the commands of Interface\FrameXML\Bindings.xml (each body a Lua function of
// `keystate`, "down" or "up") and the keys bound to them. A new account's keys are the client's
// WTF\DefaultBindings.wtf ("bind <KEY> <COMMAND>" lines); SetBinding changes them for the session.

import type { Lua } from "../lua/Lua.ts";
import { parseXml } from "../ui/Xml.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

interface Command {
  readonly name: string;
  readonly header: string | undefined;
  readonly runOnUp: boolean;
  /** The compiled body, `function(keystate) … end`. */
  readonly ref: number;
}

export class Bindings {
  readonly #runtime: UiRuntime;
  readonly #commands: Command[] = [];
  readonly #byName = new Map<string, Command>();
  /** KEY (upper case, modifiers as ALT-CTRL-SHIFT-) → command name. */
  readonly #keys = new Map<string, string>();
  readonly #defaults: [string, string][];

  constructor(runtime: UiRuntime, bindingsXml: string, defaults: string) {
    this.#runtime = runtime;
    const root = parseXml(bindingsXml, "Interface\\FrameXML\\Bindings.xml");
    for (const element of root.children) {
      if (element.name !== "Binding") continue;
      const name = element.attributes.get("name");
      if (!name) continue;
      const vm = runtime.lua;
      let ref = -1;
      try {
        vm.load(`${"\n".repeat(Math.max(0, element.line - 1))}return function(keystate) ${element.text} end`, "@Interface\\FrameXML\\Bindings.xml");
        vm.pcall(0, 1);
        ref = vm.ref();
      } catch (error) {
        runtime.report(error instanceof Error ? error.message : String(error));
      }
      const command = { name, header: element.attributes.get("header"), runOnUp: element.attributes.get("runOnUp") === "true", ref };
      this.#commands.push(command);
      this.#byName.set(name.toUpperCase(), command);
    }
    this.#defaults = [];
    for (const line of defaults.split(/\r?\n/)) {
      const match = /^\s*bind\s+(\S+)\s+(\S+)\s*$/i.exec(line);
      if (match) this.#defaults.push([match[1]!.toUpperCase(), match[2]!]);
    }
    this.reset();
  }

  reset(): void {
    this.#keys.clear();
    for (const [key, command] of this.#defaults) this.#keys.set(key, command);
  }

  keysOf(command: string): string[] {
    const wanted = command.toUpperCase();
    return [...this.#keys].filter(([, bound]) => bound.toUpperCase() === wanted).map(([key]) => key);
  }

  /** Runs the command bound to `key`; answers whether a binding took the key. */
  press(key: string, down: boolean): boolean {
    const name = this.#keys.get(key.toUpperCase());
    if (!name) return false;
    const command = this.#byName.get(name.toUpperCase());
    if (!command) return false;
    if (down || command.runOnUp) this.#run(command, down ? "down" : "up");
    return true;
  }

  #run(command: Command, keystate: string): void {
    if (command.ref < 0) return;
    const vm = this.#runtime.lua;
    vm.pushRef(command.ref);
    vm.pushString(keystate);
    try {
      vm.pcall(1, 0);
    } catch (error) {
      this.#runtime.report(error instanceof Error ? error.message : String(error));
    }
  }

  install(): void {
    const fn = (name: string, body: (vm: Lua) => number) => this.#runtime.setGlobalFunction(name, body);
    fn("GetBindingKey", (vm) => {
      const keys = this.keysOf(vm.argString(1));
      for (const key of keys) vm.pushString(key);
      return keys.length;
    });
    fn("GetBindingAction", (vm) => { vm.pushString(this.#keys.get(vm.argString(1).toUpperCase()) ?? ""); return 1; });
    fn("GetBindingByKey", (vm) => { vm.push(this.#keys.get(vm.argString(1).toUpperCase())); return 1; });
    fn("GetNumBindings", (vm) => { vm.pushNumber(this.#commands.length); return 1; });
    // command, header, key1, key2
    fn("GetBinding", (vm) => {
      const command = this.#commands[(vm.toNumber(1) ?? 0) - 1];
      if (!command) return 0;
      const keys = this.keysOf(command.name);
      vm.pushString(command.name);
      vm.push(command.header);
      for (const key of keys.slice(0, 2)) vm.pushString(key);
      return 2 + Math.min(2, keys.length);
    });
    fn("SetBinding", (vm) => {
      const key = vm.argString(1).toUpperCase();
      const command = vm.toString(2);
      if (command) this.#keys.set(key, command);
      else this.#keys.delete(key);
      vm.pushNumber(1);
      return 1;
    });
    fn("RunBinding", (vm) => {
      const command = this.#byName.get(vm.argString(1).toUpperCase());
      if (command) this.#run(command, vm.toString(2) ?? "down");
      return 0;
    });
    // The account's set (1); kept for this session.
    fn("GetCurrentBindingSet", (vm) => { vm.pushNumber(1); return 1; });
    fn("SaveBindings", () => { this.#runtime.fireEvent("UPDATE_BINDINGS"); return 0; });
    fn("LoadBindings", () => { this.#runtime.fireEvent("UPDATE_BINDINGS"); return 0; });
  }
}

/** The client's key name for a key event, with ALT-CTRL-SHIFT- modifiers (bindings and OnKeyDown). */
export function bindingKey(event: KeyboardEvent): string | undefined {
  const named: Record<string, string> = {
    Enter: "ENTER", NumpadEnter: "ENTER", Escape: "ESCAPE", Tab: "TAB", Space: "SPACE", Backspace: "BACKSPACE",
    Delete: "DELETE", Insert: "INSERT", Home: "HOME", End: "END", PageUp: "PAGEUP", PageDown: "PAGEDOWN",
    ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT", PrintScreen: "PRINTSCREEN",
    NumpadAdd: "NUMPADPLUS", NumpadSubtract: "NUMPADMINUS", NumpadMultiply: "NUMPADMULTIPLY", NumpadDivide: "NUMPADDIVIDE",
    NumpadDecimal: "NUMPADDECIMAL",
  };
  if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return undefined;
  let key: string;
  let usesShift = true;
  if (named[event.code]) key = named[event.code]!;
  else if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Numpad\d$/.test(event.code)) key = `NUMPAD${event.code.slice(6)}`;
  else if (/^F\d{1,2}$/.test(event.code)) key = event.code;
  else if (event.key.length === 1 && !/[0-9a-z]/i.test(event.key)) {
    // A character the layout makes, possibly with Shift (German "/" is Shift+7): bound by the character.
    key = event.key;
    usesShift = false;
  } else if (/^Digit\d$/.test(event.code)) key = event.code.slice(5);
  else key = event.key.toUpperCase();
  const prefix = `${event.altKey ? "ALT-" : ""}${event.ctrlKey ? "CTRL-" : ""}${event.shiftKey && usesShift ? "SHIFT-" : ""}`;
  return prefix + key;
}
