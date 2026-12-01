// Key bindings: the commands of Interface\FrameXML\Bindings.xml (each body a Lua function of
// `keystate`, "down" or "up") and the keys bound to them. A new account's keys are the client's
// WTF\DefaultBindings.wtf ("bind <KEY> <COMMAND>" lines); SetBinding changes the current ones.
//
// The sets (Wow.exe 0x562b80): 0 the defaults, 1 the account's (account data 2), 2 the character's
// (account data 3), 3 the current one the keys use. LoadBindings(0-2) (0x564070) copies a set into the
// current one, the nearest lower set with keys when it has none, and fires UPDATE_BINDINGS;
// SaveBindings(1|2) (0x5640c0) copies the current one into it (saving the account's also makes the
// character's the same) and makes it GetCurrentBindingSet's (0x55dc30). A set's text (writer 0x55f1b0,
// reader 0x5641c0): "BINDINGMODE <n>" before the keys of mode n, "bind <KEY> <COMMAND>" lines, then
// "modifiedclick <ACTION> <KEYS>" lines, each ended by CR LF. At login the character's set is used when
// it has keys, else the account's, else the defaults. Not built: the binding modes other than 0.
//
// Every Bindings.xml goes through one loader: FrameXML's at start, and each add-on's right after the
// add-on's files and before its SavedVariables (Wow.exe 0x5F80B0 loads Interface\AddOns\<name>\
// Bindings.xml). A <Binding> needs a name; debug="true" or a platform other than windows skips it; a
// name already taken is dropped with a warning; header="X" adds the command HEADER_X before it, once;
// hidden="true" (or joystick="true", as there is no joystick) leaves it out of GetNumBindings and
// GetBinding; its body is compiled as `return function(keystate, pressure, angle, precision) … end`
// under the binding's name (FrameScript_CompileFunction); default="KEY" binds the key in the default
// set unless the key is bound there already.

import type { Lua } from "../lua/Lua.ts";
import { stringToBool } from "./AddOns.ts";
import { parseXml } from "../ui/Xml.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

interface Command {
  readonly name: string;
  readonly runOnUp: boolean;
  /** The compiled body, `function(keystate) … end`. */
  readonly ref: number;
}

/** The modifier keys and the last mouse button, for modified clicks. */
export interface ModifierState { shift: boolean; control: boolean; alt: boolean; button?: string }

/** A set's text (0x55f1b0). */
export function serializeBindings(keys: ReadonlyMap<string, string>, modifiedClicks: ReadonlyMap<string, string>): string {
  let text = keys.size > 0 ? "BINDINGMODE 0\r\n" : "";
  for (const [key, command] of keys) text += `bind ${key} ${command}\r\n`;
  for (const [action, combination] of modifiedClicks) text += `modifiedclick ${action} ${combination}\r\n`;
  return text;
}

/** Reads a set's text (0x5641c0): its keys (mode 0) and modified clicks. */
export function parseBindings(text: string): { keys: Map<string, string>; modifiedClicks: Map<string, string> } {
  const keys = new Map<string, string>();
  const modifiedClicks = new Map<string, string>();
  let mode = 0;
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/);
    if (words[0] === "BINDINGMODE") mode = Number(words[1]) || 0;
    else if (words[0] === "bind" && words[1] && words[2] && mode === 0) keys.set(words[1].toUpperCase(), words[2]);
    else if (words[0] === "modifiedclick" && words[1] && words[2]) modifiedClicks.set(words[1].toUpperCase(), words[2].toUpperCase());
  }
  return { keys, modifiedClicks };
}

/** Where the account's and the character's sets are kept (account data 2 and 3). */
export interface BindingStore {
  load(type: number, loader: (text: string) => void): void;
  save(type: number, text: string): void;
}

export class Bindings {
  readonly #runtime: UiRuntime;
  /** The account's (1) and the character's (2) sets as read or saved; undefined: none yet. */
  readonly #sets: [Map<string, string> | undefined, Map<string, string> | undefined] = [undefined, undefined];
  /** GetCurrentBindingSet: 1 the account's, 2 the character's. */
  currentSet = 1;
  #store: BindingStore | undefined;
  /** Modified clicks (Bindings.xml <ModifiedClick action default>): action → "SHIFT", "CTRL-BUTTON1", "NONE"…. */
  readonly #modifiedClicks = new Map<string, string>();
  #modifiers: () => ModifierState = () => ({ shift: false, control: false, alt: false });
  /** The listed commands in GetBinding's order, header commands (HEADER_<name>) among them. */
  readonly #commands: Command[] = [];
  /** Every command by upper-case name, hidden ones too. */
  readonly #byName = new Map<string, Command>();
  /** KEY (upper case, modifiers as ALT-CTRL-SHIFT-) → command name. */
  readonly #keys = new Map<string, string>();
  /** The default set: KEY → command. */
  readonly #defaults = new Map<string, string>();
  /** Whether the current keys are the default set (no account or character set had keys). */
  #fromDefaults = true;
  /** What the loader warned about (the client's load status, not a Lua error). */
  readonly warnings: string[] = [];

  constructor(runtime: UiRuntime, bindingsXml: string, defaults: string) {
    this.#runtime = runtime;
    for (const line of defaults.split(/\r?\n/)) {
      const match = /^\s*bind\s+(\S+)\s+(\S+)\s*$/i.exec(line);
      if (match) this.#defaults.set(match[1]!.toUpperCase(), match[2]!);
    }
    this.load(bindingsXml, "Interface\\FrameXML\\Bindings.xml");
    this.reset();
  }

  /** CGUIBindings::Load (0x564760): a Bindings.xml's commands and modified clicks. */
  load(xml: string, file: string): void {
    let root;
    try {
      root = parseXml(xml, file);
    } catch {
      this.#runtime.report(`Couldn't parse XML in ${file}`);
      return;
    }
    for (const element of root.children) {
      if (element.name.toUpperCase() === "BINDING") this.#loadBinding(file, element);
      else if (element.name.toUpperCase() === "MODIFIEDCLICK") this.#loadModifiedClick(file, element);
      else this.warnings.push(`Unknown node type ${element.name} in ${file}`);
    }
  }

  /** LoadBinding (0x564470). */
  #loadBinding(file: string, element: { attributes: ReadonlyMap<string, string>; text: string }): void {
    const attribute = (name: string) => element.attributes.get(name);
    const name = attribute("name");
    if (!name) { this.warnings.push(`Found binding with no name in ${file}`); return; }
    const debug = attribute("debug");
    if (debug && stringToBool(debug)) return;
    const platform = attribute("platform");
    if (platform && platform.toLowerCase() !== "windows") return;
    if (this.#byName.has(name.toUpperCase())) { this.warnings.push(`Binding ${name} is defined more than once in ${file}`); return; }
    const header = attribute("header");
    if (header) {
      const headerName = `HEADER_${header}`;
      if (this.#byName.has(headerName.toUpperCase())) this.warnings.push(`Binding header ${header} is defined more than once in ${file}`);
      else {
        const command = { name: headerName, runOnUp: false, ref: -1 };
        this.#commands.push(command);
        this.#byName.set(headerName.toUpperCase(), command);
      }
    }
    let ref = -1;
    if (element.text.trim()) {
      const vm = this.#runtime.lua;
      try {
        vm.load(`return function(keystate, pressure, angle, precision) ${element.text} end`, name);
        vm.pcall(0, 1);
        ref = vm.ref();
      } catch (error) {
        this.#runtime.report(error instanceof Error ? error.message : String(error));
      }
    }
    const runOnUp = attribute("runOnUp");
    const command = { name, runOnUp: runOnUp ? stringToBool(runOnUp) : false, ref };
    this.#byName.set(name.toUpperCase(), command);
    const hidden = attribute("hidden"), joystick = attribute("joystick");
    // There is no joystick, so a joystick binding is hidden too.
    if (!((hidden && stringToBool(hidden)) || (joystick && stringToBool(joystick)))) this.#commands.push(command);
    const key = attribute("default")?.toUpperCase();
    if (key && !this.#defaults.has(key)) {
      this.#defaults.set(key, name);
      // At login the current keys are copied from the defaults after the add-ons load (CGGameUI::InitializeFrameXML 0x52A980).
      if (this.#fromDefaults && !this.#keys.has(key)) this.#keys.set(key, name);
    }
  }

  /** LoadModifiedClick (0x562dd0). */
  #loadModifiedClick(file: string, element: { attributes: ReadonlyMap<string, string> }): void {
    const action = element.attributes.get("action");
    if (!action) { this.warnings.push(`Found modified click with no action in ${file}`); return; }
    if (this.#modifiedClicks.has(action.toUpperCase())) { this.warnings.push(`Modified click ${action} is defined more than once in ${file}`); return; }
    this.#modifiedClicks.set(action.toUpperCase(), (element.attributes.get("default") || "NONE").toUpperCase());
  }

  reset(): void {
    this.#keys.clear();
    for (const [key, command] of this.#defaults) this.#keys.set(key, command);
  }

  /** The account data that keeps the sets: read now (or when they come), the character's set first. */
  attach(store: BindingStore): void {
    this.#store = store;
    // Each set that comes makes the best one so far current: the character's, else the account's.
    const loaded = (set: 1 | 2) => (text: string) => {
      const parsed = parseBindings(text);
      this.#sets[set - 1] = parsed.keys.size > 0 ? parsed.keys : undefined;
      for (const [action, combination] of parsed.modifiedClicks) this.#modifiedClicks.set(action, combination);
      this.#load(this.#sets[1] ? 2 : 1);
    };
    store.load(2, loaded(1));
    store.load(3, loaded(2));
  }

  /** LoadBindings' copy (0x562b80): set n, else the nearest lower set with keys, into the current one. */
  #load(set: number): void {
    this.reset();
    this.#fromDefaults = true;
    for (let n = set; n >= 1; n--) {
      const keys = this.#sets[n - 1];
      if (!keys) continue;
      this.#fromDefaults = false;
      this.#keys.clear();
      for (const [key, command] of keys) this.#keys.set(key, command);
      if (set >= 1) this.currentSet = set;
      break;
    }
    this.#runtime.fireEvent("UPDATE_BINDINGS");
  }

  /** SaveBindings' copy and upload (0x5640c0). */
  #save(set: 1 | 2): void {
    this.currentSet = set;
    const copy = new Map(this.#keys);
    this.#sets[set - 1] = copy;
    this.#store?.save(set + 1, serializeBindings(copy, this.#modifiedClicks));
    if (set === 1) {
      this.#sets[1] = new Map(copy);
      this.#store?.save(3, serializeBindings(copy, this.#modifiedClicks));
    }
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
    // A key binding runs as a hardware event (CGUIBindings::ExecKey 0x563150).
    if (down || command.runOnUp) this.#runtime.protectedActions.duringHardwareEvent(() => this.#run(command, down ? "down" : "up"));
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

  /** Where the modifier keys and the mouse button are read from. */
  setModifiers(read: () => ModifierState): void {
    this.#modifiers = read;
  }

  /**
   * IsModifiedClick([action]) (Wow.exe 0x55fcc0, 0x55f940): without an action, whether any modifier
   * is down; with one, whether each modifier its combination names ("SHIFT", "ALT-CTRL",
   * "SHIFT-BUTTON1") is down (others may be too; a sided LSHIFT needs that side, SHIFT either). With
   * modifiers the button part is not tested; a combination of a button alone tests the last mouse
   * button pressed. "NONE" or an unknown action never. Not built: telling left from right keys.
   */
  isModifiedClick(action: string | undefined): boolean {
    const state = this.#modifiers();
    if (action === undefined) return state.shift || state.control || state.alt;
    const combination = this.#modifiedClicks.get(action.toUpperCase());
    if (!combination || combination === "NONE") return false;
    const parts = combination.split("-");
    const named = (key: string) => parts.some((part) => part === key || part === `L${key}` || part === `R${key}`);
    const wants = { shift: named("SHIFT"), control: named("CTRL"), alt: named("ALT") };
    if (wants.shift || wants.control || wants.alt) {
      return (!wants.shift || state.shift) && (!wants.control || state.control) && (!wants.alt || state.alt);
    }
    const button = parts.find((part) => /^BUTTON\d$/.test(part));
    const pressed = { LeftButton: "BUTTON1", RightButton: "BUTTON2", MiddleButton: "BUTTON3", Button4: "BUTTON4", Button5: "BUTTON5" }[state.button ?? ""];
    return button !== undefined && button === pressed;
  }

  install(): void {
    const fn = (name: string, body: (vm: Lua) => number) => this.#runtime.setGlobalFunction(name, body);
    fn("IsModifiedClick", (vm) => { vm.push(this.isModifiedClick(vm.toString(1) ?? undefined) ? 1 : undefined); return 1; });
    fn("GetModifiedClick", (vm) => { vm.push(this.#modifiedClicks.get((vm.toString(1) ?? "").toUpperCase())); return 1; });
    fn("SetModifiedClick", (vm) => {
      const action = vm.toString(1);
      const combination = vm.toString(2);
      if (action && combination) this.#modifiedClicks.set(action.toUpperCase(), combination.toUpperCase());
      return 0;
    });
    fn("GetNumModifiedClickActions", (vm) => { vm.pushNumber(this.#modifiedClicks.size); return 1; });
    fn("GetModifiedClickAction", (vm) => { vm.push([...this.#modifiedClicks.keys()][(vm.toNumber(1) ?? 0) - 1]); return 1; });
    fn("GetBindingKey", (vm) => {
      const keys = this.keysOf(vm.argString(1));
      for (const key of keys) vm.pushString(key);
      return keys.length;
    });
    fn("GetBindingAction", (vm) => { vm.pushString(this.#keys.get(vm.argString(1).toUpperCase()) ?? ""); return 1; });
    fn("GetBindingByKey", (vm) => { vm.push(this.#keys.get(vm.argString(1).toUpperCase())); return 1; });
    fn("GetNumBindings", (vm) => { vm.pushNumber(this.#commands.length); return 1; });
    // Script_GetBinding: the command (HEADER_<name> for a header, "" past the end), then each key bound to it.
    fn("GetBinding", (vm) => {
      if (vm.toNumber(1) === undefined) return vm.raise("Usage: GetBinding(index[, mode])");
      const name = this.#commands[Math.trunc(vm.toNumber(1)!) - 1]?.name ?? "";
      const keys = name ? this.keysOf(name) : [];
      vm.pushString(name);
      for (const key of keys) vm.pushString(key);
      return 1 + keys.length;
    });
    fn("SetBinding", (vm) => {
      const key = vm.argString(1).toUpperCase();
      // CGUIBindings::Bind is protected out of combat (CanPerformAction 13); refused, SetBinding answers nil.
      if (!this.#runtime.protectedActions.canPerform(13, "SetBinding")) { vm.pushNil(); return 1; }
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
    fn("GetCurrentBindingSet", (vm) => { vm.pushNumber(this.currentSet); return 1; });
    fn("SaveBindings", (vm) => {
      const set = Math.trunc(vm.toNumber(1) ?? 0);
      if (set !== 1 && set !== 2) return vm.raise("Usage: SaveBindings(1||2)");
      this.#save(set);
      return 0;
    });
    fn("LoadBindings", (vm) => {
      const set = Math.trunc(vm.toNumber(1) ?? 0);
      if (set > 2) return vm.raise("Usage: LoadBindings(0||1||2)");
      // CopyBindings (0x562B80) is protected out of combat (CanPerformAction 13).
      if (!this.#runtime.protectedActions.canPerform(13, "LoadBindings")) return 0;
      this.#load(set);
      return 0;
    });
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
