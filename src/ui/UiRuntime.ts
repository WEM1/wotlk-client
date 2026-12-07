// The interface runtime: one Lua state, the objects in it, scripts, events and visibility.
//
// Every object is a Lua table `{ [0] = userdata }` whose metatable's `__index` is the method table of
// its type, as in the client: scripts can store their own fields on `self`. The table's address
// (`lua_topointer`) identifies the object for the host functions.

import { Lua, LuaError, LuaType } from "../lua/Lua.ts";
import { ProtectedActions } from "./ProtectedActions.ts";
import { Frame, FontObject, FontString, Region, Texture, isA, type ObjectType, type ScriptObject, type UiObject, type WidgetType } from "./objects.ts";
import { Animator } from "./animations.ts";
import type { XmlElement } from "./Xml.ts";

/** Any Lua value, by registry reference (for script arguments that are tables or functions). */
export class LuaValue {
  readonly ref: number;
  constructor(ref: number) { this.ref = ref; }
}

export type ScriptArg = string | number | boolean | undefined | UiObject | LuaValue;

export interface UiError {
  readonly message: string;
}

export interface Template {
  readonly element: XmlElement;
  /** The file the template was defined in (script chunk names, relative paths). */
  readonly file: string;
}

/** A method: `vm` has the object at index 1 and the call's arguments from 2 on. */
export type Method<T extends UiObject = UiObject> = (runtime: UiRuntime, self: T, vm: Lua) => number;

const CONCRETE_TYPES: readonly ObjectType[] = [
  "Frame", "Button", "CheckButton", "EditBox", "ScrollFrame", "Slider", "SimpleHTML", "StatusBar",
  "Model", "PlayerModel", "DressUpModel", "ModelFFX", "MovieFrame", "MessageFrame", "ScrollingMessageFrame",
  "ColorSelect", "Cooldown", "GameTooltip", "WorldFrame", "Minimap", "QuestPOIFrame", "TabardModel",
  "Texture", "FontString", "Font", "AnimationGroup", "Animation", "Alpha", "Scale", "Translate", "Rotation",
];

/** The parameters each script handler receives after `self` (3.3.5, as the client's XML scripts use them). */
export const HANDLER_PARAMS: Readonly<Record<string, readonly string[]>> = {
  OnClick: ["button", "down"], OnDoubleClick: ["button"], OnMouseDown: ["button"], OnMouseUp: ["button"],
  OnEvent: ["event"], OnUpdate: ["elapsed"], OnKeyDown: ["key"], OnKeyUp: ["key"], OnChar: ["text"],
  OnValueChanged: ["value"], OnVerticalScroll: ["offset"], OnHorizontalScroll: ["offset"],
  OnScrollRangeChanged: ["xrange", "yrange"], OnMouseWheel: ["delta"], OnEnter: ["motion"], OnLeave: ["motion"],
  OnTextChanged: ["userInput"], OnHyperlinkClick: ["link", "text", "button"], OnHyperlinkEnter: ["link", "text"],
  OnHyperlinkLeave: ["link", "text"], OnMovieShowSubtitle: ["text"], OnSizeChanged: ["width", "height"],
  OnAttributeChanged: ["name", "value"], OnCursorChanged: ["x", "y", "w", "h"],
};
/** Handlers that also receive the event's (or call's) extra arguments as `...`. */
const VARARG_HANDLERS = new Set(["OnEvent", "OnLoad", "OnShow", "OnHide"]);

export class UiRuntime {
  readonly lua: Lua;
  readonly errors: UiError[] = [];
  /** Templates (virtual elements) by lower-cased name. */
  readonly templates = new Map<string, Template>();
  /** Every frame in creation order. */
  readonly frames: Frame[] = [];
  /** Plays the animation groups (advanced in update()). */
  readonly animator = new Animator(this);
  /** Per-frame work of widget types (message fading); run after the OnUpdate scripts. */
  readonly updaters = new Set<(elapsed: number) => void>();
  /** The pointer in UIParent's units, as GetCursorPosition answers it (the common API sets it). */
  cursor: () => { x: number; y: number } | undefined = () => undefined;
  /** The pointer's image SetCursor chose (a file under Interface\Cursor or another texture); undefined: the default. */
  cursorFile: string | undefined;
  /** GetTime's clock, seconds (installLuaEnvironment sets it). */
  clock: () => number = () => performance.now() / 1000;
  readonly #objects = new Map<number, UiObject>();
  readonly #methods = new Map<string, Map<string, Method>>();
  readonly #metatables = new Map<ObjectType, number>();
  readonly #globalBodies = new Map<string, (vm: Lua) => number>();
  readonly #eventFrames = new Map<string, Frame[]>();
  /** Frames registered for all events (RegisterAllEvents), in the order they registered. */
  readonly #allEventFrames: Frame[] = [];
  /** Told about every event fired, before the frames get it (the automation's event log). */
  readonly eventObservers = new Set<(event: string, args: readonly ScriptArg[]) => void>();
  /** Report errors here as they happen (the console in the browser, the test in Node). */
  onError: ((error: UiError) => void) | undefined;

  /** What tainted code may do and the hardware event in progress (Wow.exe CanPerformAction). */
  readonly protectedActions: ProtectedActions;

  constructor() {
    this.lua = Lua.create();
    this.protectedActions = new ProtectedActions({ lua: this.lua, fireEvent: (event, ...args) => this.fireEvent(event, ...args) });
  }

  close(): void {
    this.lua.close();
  }

  // ------------------------------------------------------------------ methods

  /** Defines `name` for every object type that is an `ancestor` (e.g. "Region", "Button"). */
  defineMethod<T extends UiObject>(ancestor: string, name: string, method: Method<T>): void {
    let table = this.#methods.get(ancestor);
    if (!table) this.#methods.set(ancestor, (table = new Map()));
    table.set(name, method as unknown as Method);
  }

  /** Every method name defined for some object type (the API gap scan). */
  methodNames(): Set<string> {
    return new Set([...this.#methods.values()].flatMap((table) => [...table.keys()]));
  }

  /** Builds the method table and metatable of every type; call once after all `defineMethod`s. */
  finishMethods(): void {
    const vm = this.lua;
    for (const type of CONCRETE_TYPES) {
      vm.newTable();
      // Least specific first, so a subtype's method overrides its ancestor's.
      const ancestors = ["UIObject", "ParentedObject", "ScriptObject", "Region", "LayeredRegion", "FontInstance", "Frame",
        "Model", "PlayerModel", "Button", "Animation", type];
      for (const ancestor of ancestors) {
        if (!isA(type, ancestor)) continue;
        for (const [name, method] of this.#methods.get(ancestor) ?? []) {
          vm.pushFunction((lua) => {
            const self = this.objectAt(1);
            if (!self || !isA(self.type, ancestor)) return lua.raise(`Usage: ${name} must be called on a ${ancestor} object`);
            return method(this, self, lua);
          });
          vm.setField(-2, name);
        }
      }
      vm.newTable();
      vm.insert(-2);
      vm.setField(-2, "__index");
      this.#metatables.set(type, vm.ref());
    }
  }

  /**
   * Gives each type's method table a body for every name `missing(type)` lists that it lacks: the
   * body raises `<Type>:<name> is not implemented in wotlk-client` (src/client/ClientApi.ts).
   * Answers the `Type:name` pairs it added.
   */
  addMissingMethods(missing: (type: ObjectType) => readonly string[]): string[] {
    const vm = this.lua;
    const added: string[] = [];
    for (const [type, ref] of this.#metatables) {
      vm.pushRef(ref);
      vm.getField(-1, "__index");
      for (const name of missing(type)) {
        vm.getField(-1, name);
        const absent = vm.isNoneOrNil(-1);
        vm.pop(1);
        if (!absent) continue;
        vm.pushFunction((lua) => lua.raise(`${type}:${name} is not implemented in wotlk-client`));
        vm.setField(-2, name);
        added.push(`${type}:${name}`);
        this.notImplemented.add(`${type}:${name}`);
      }
      vm.pop(2);
    }
    return added;
  }

  // ------------------------------------------------------------------ objects

  /** Gives `object` its Lua table and, when named, its global. */
  register<T extends UiObject>(object: T): T {
    const vm = this.lua;
    vm.newTable();
    vm.newUserdata(4);
    vm.rawSetI(-2, 0);
    vm.pushRef(this.#metatables.get(object.type)!);
    vm.setMetatable(-2);
    object.pointer = vm.toPointer(-1);
    vm.pushValue(-1);
    object.ref = vm.ref();
    if (object.name) vm.setGlobal(object.name);
    else vm.pop(1);
    this.#objects.set(object.pointer, object);
    if (object instanceof Frame) this.frames.push(object);
    return object;
  }

  /** The object whose table is at `index`, if it is one. */
  objectAt(index: number): UiObject | undefined {
    if (this.lua.type(index) !== LuaType.Table) return undefined;
    return this.#objects.get(this.lua.toPointer(index));
  }

  pushObject(object: UiObject | undefined): void {
    if (object) this.lua.pushRef(object.ref);
    else this.lua.pushNil();
  }

  /** An object from a Lua argument: the object itself or its global name. */
  resolveObject(index: number): UiObject | undefined {
    const direct = this.objectAt(index);
    if (direct) return direct;
    const name = this.lua.type(index) === LuaType.String ? this.lua.toString(index) : undefined;
    if (!name) return undefined;
    this.lua.getGlobal(name);
    const named = this.objectAt(-1);
    this.lua.pop(1);
    return named;
  }

  newFrame(type: WidgetType, name: string | undefined, parent: Frame | undefined): Frame {
    const frame = this.register(new Frame(type, name));
    if (parent) this.setParent(frame, parent);
    return frame;
  }

  newTexture(name: string | undefined, parent: Frame): Texture {
    const texture = this.register(new Texture(name));
    texture.parent = parent;
    parent.regions.push(texture);
    return texture;
  }

  newFontString(name: string | undefined, parent: Frame): FontString {
    const text = this.register(new FontString(name));
    text.parent = parent;
    parent.regions.push(text);
    return text;
  }

  newFont(name: string | undefined): FontObject {
    return this.register(new FontObject(name));
  }

  setParent(frame: Frame, parent: Frame | undefined): void {
    if (frame.parent) {
      const siblings = frame.parent.children;
      const at = siblings.indexOf(frame);
      if (at >= 0) siblings.splice(at, 1);
    }
    frame.parent = parent;
    if (parent) {
      parent.children.push(frame);
      // A child is drawn above its parent: at least one level higher, in the parent's strata. Its own
      // children come along (strata and level), as SetFrameLevel moves them: a scroll frame that
      // QuestLogFrame reparents keeps its scroll child above it.
      const strata = frame.strata;
      const carry = (each: Frame) => {
        each.strata = parent.strata;
        for (const child of each.children) if (child.strata === strata) carry(child);
      };
      if (strata !== parent.strata) carry(frame);
      this.setFrameLevel(frame, Math.max(frame.level, parent.level + 1));
    }
  }

  /**
   * SetFrameLevel: the frame's level, and its same-strata children moved by the same amount, as the
   * 3.3.5a client does (Wow.exe 0x4910a0; samwhosung/benilla traced the same in 1.12 at 0x76a4f0):
   * the level at least 0, raised by at most 128 at a time. Children in another strata keep theirs.
   */
  setFrameLevel(frame: Frame, level: number): void {
    const next = Math.max(0, Math.floor(level));
    const delta = Math.min(0x80, next - frame.level);
    if (delta === 0) return;
    frame.level += delta;
    for (const child of frame.children) {
      if (child.strata === frame.strata) this.setFrameLevel(child, child.level + delta);
    }
  }

  /**
   * Raise: the nearest toplevel frame at or above `frame` moves above the other shown frames of its
   * strata, its children following (setFrameLevel); without a toplevel frame nothing happens.
   * CSimpleTop::Raise (0x7650f0) as samwhosung/benilla traced it (`script/object/toplevel.rs`) also
   * lifts only an overlapped frame and compacts the strata's levels first; neither is done here.
   */
  raise(frame: Frame): void {
    let top: Frame | undefined = frame;
    while (top && !top.toplevel) top = top.parent;
    if (!top) return;
    const inside = (candidate: Frame) => { for (let f: Frame | undefined = candidate; f; f = f.parent) if (f === top) return true; return false; };
    let highest = -1;
    for (const other of this.frames) {
      if (other.strata === top.strata && other.shown && !inside(other)) highest = Math.max(highest, other.level);
    }
    if (highest + 1 > top.level) this.setFrameLevel(top, highest + 1);
  }

  // ------------------------------------------------------------------ globals

  /** The string global `name`, if there is one (how `text="KEY"` attributes are resolved). */
  globalString(name: string): string | undefined {
    const vm = this.lua;
    vm.getGlobal(name);
    const value = vm.type(-1) === LuaType.String ? vm.toString(-1) : undefined;
    vm.pop(1);
    return value;
  }

  setGlobalFunction(name: string, fn: (vm: Lua) => number): void {
    this.lua.setGlobalFunction(name, fn);
    this.#globalBodies.set(name, fn);
    this.notImplemented.delete(name);
  }

  /**
   * The globals (`name`) and methods (`Type:name`) that only have the body raising "not implemented
   * in wotlk-client" (src/client/ClientApi.ts). They exist in Lua, so the API gap scan and the ledger
   * (tools/api-ledger.ts) read this list to count them as missing.
   */
  readonly notImplemented = new Set<string>();

  /** The globals that got a host function, in install order. */
  globalFunctionNames(): string[] {
    return [...this.#globalBodies.keys()];
  }

  /** The host body last installed for a global function (a later install replaces an earlier one). */
  globalBody(name: string): ((vm: Lua) => number) | undefined {
    return this.#globalBodies.get(name);
  }

  // ------------------------------------------------------------------ scripts

  /** Compiles an XML handler body as `function(self, <params>) … end`, with its file's line numbers. */
  compileHandler(handler: string, body: string, file: string, line: number): number {
    const params = ["self", ...(HANDLER_PARAMS[handler] ?? [])];
    if (VARARG_HANDLERS.has(handler) || !(handler in HANDLER_PARAMS)) params.push("...");
    // The body starts on the line of the opening tag; padding keeps error line numbers the file's.
    const source = `${"\n".repeat(Math.max(0, line - 1))}return function(${params.join(", ")}) ${body}\nend`;
    try {
      this.lua.load(source, `@${file}`);
      this.lua.pcall(0, 1);
      return this.lua.ref();
    } catch (error) {
      this.report(error instanceof Error ? error.message : String(error));
      return -1;
    }
  }

  setScript(frame: ScriptObject, handler: string, ref: number): void {
    const old = frame.scripts.get(handler);
    if (old !== undefined) this.lua.unref(old);
    if (ref < 0) frame.scripts.delete(handler);
    else frame.scripts.set(handler, ref);
  }

  /**
   * Runs `frame`'s `handler` with `self` and `args`. The 3.3.5 client also sets the old globals
   * `this` and `arg1`…`argN` for the duration of the call (GlueXML's TrialConvert.lua still reads
   * them). An error is reported and does not stop the caller.
   */
  callScript(frame: ScriptObject, handler: string, ...args: ScriptArg[]): void {
    const ref = frame.scripts.get(handler);
    if (ref === undefined) return;
    const vm = this.lua;
    const saved = Math.min(args.length, 9);
    vm.getGlobal("this");
    for (let index = 1; index <= saved; index++) vm.getGlobal(`arg${index}`);
    this.pushObject(frame);
    vm.setGlobal("this");
    args.slice(0, saved).forEach((arg, index) => {
      this.#pushArg(arg);
      vm.setGlobal(`arg${index + 1}`);
    });
    vm.pushRef(ref);
    this.pushObject(frame);
    for (const arg of args) this.#pushArg(arg);
    try {
      vm.pcall(args.length + 1, 0, true);
    } catch (error) {
      this.scriptError(error instanceof LuaError ? error : String(error));
    }
    for (let index = saved; index >= 1; index--) vm.setGlobal(`arg${index}`);
    vm.setGlobal("this");
  }

  #pushArg(arg: ScriptArg): void {
    if (arg instanceof LuaValue) this.lua.pushRef(arg.ref);
    else if (arg !== undefined && typeof arg === "object") this.pushObject(arg);
    else this.lua.push(arg);
  }

  // ------------------------------------------------------------------ attributes

  /**
   * A frame's attributes are a Lua table, so they keep any Lua value (frames, tables, numbers).
   * Names match regardless of case, as the engine's store hashes them case-folded (benilla-wotlk
   * script/object/attributes.rs): kept here lower case.
   */
  #attributeTable(frame: Frame): number {
    let ref = frame.state.get("attributes") as number | undefined;
    if (ref === undefined) {
      this.lua.newTable();
      ref = this.lua.ref();
      frame.state.set("attributes", ref);
    }
    return ref;
  }

  /** `SetAttribute` with the value on top of the stack (popped); runs OnAttributeChanged. */
  setAttributeFromStack(frame: Frame, name: string): void {
    const vm = this.lua;
    vm.pushRef(this.#attributeTable(frame));
    vm.pushValue(-2);
    vm.setField(-2, name.toLowerCase());
    vm.pop(1);
    const value = new LuaValue(vm.ref());
    try {
      this.callScript(frame, "OnAttributeChanged", name.toLowerCase(), value);
    } finally {
      vm.unref(value.ref);
    }
  }

  setAttribute(frame: Frame, name: string, value: string | number | boolean | undefined): void {
    this.lua.push(value);
    this.setAttributeFromStack(frame, name);
  }

  /** Pushes the attribute's value (nil when unset). */
  pushAttribute(frame: Frame, name: string): void {
    const vm = this.lua;
    vm.pushRef(this.#attributeTable(frame));
    vm.getField(-1, name.toLowerCase());
    vm.remove(-2);
  }

  /**
   * GetAttribute(prefix, name, suffix), the modified attribute the secure templates read
   * (SecureButton_GetModifiedAttribute): the first set of prefix..name..suffix, "*"..name..suffix,
   * prefix..name.."*", "*"..name.."*" and name (the engine's 0x49f2d0, as benilla-wotlk traced it).
   */
  pushModifiedAttribute(frame: Frame, prefix: string, name: string, suffix: string): void {
    const vm = this.lua;
    for (const key of [prefix + name + suffix, `*${name}${suffix}`, `${prefix}${name}*`, `*${name}*`, name]) {
      this.pushAttribute(frame, key);
      if (vm.type(-1) !== LuaType.Nil) return;
      vm.pop(1);
    }
    vm.pushNil();
  }

  report(message: string): void {
    const error = { message };
    this.errors.push(error);
    this.onError?.(error);
  }

  /**
   * A Lua error in interface code, as FrameScript_HandleError (Wow.exe 0x819730) hands it on: to the
   * function seterrorhandler set (the message without the traceback). While the default handler is
   * set, the error is reported here with its traceback (src/ui/LuaEnvironment.ts __CallErrorHandler).
   */
  scriptError(error: string | LuaError): void {
    if (error instanceof LuaError && error.handled) return;   // the frame-script error function did it
    const message = typeof error === "string" ? error : error.message;
    const vm = this.lua;
    const top = vm.top();
    try {
      if (vm.getGlobal("__CallErrorHandler") !== LuaType.Function) { this.report(message); return; }
      vm.pushString(message.split("\nstack traceback:")[0]!);
      vm.pushString(message);
      vm.pcall(2, 0);
    } catch (error) {
      this.report(message);
      this.report(error instanceof LuaError ? error.message : String(error));
    } finally {
      vm.setTop(top);
    }
  }

  // ------------------------------------------------------------------ events and visibility

  registerEvent(frame: Frame, event: string): void {
    if (frame.events.has(event)) return;
    frame.events.add(event);
    let list = this.#eventFrames.get(event);
    if (!list) this.#eventFrames.set(event, (list = []));
    list.push(frame);
  }

  /** RegisterAllEvents (Wow.exe 0x49F0E0 → RegisterAllScriptEvents): the frame gets every event. */
  registerAllEvents(frame: Frame): void {
    frame.allEventsExcept.clear();
    if (frame.allEvents) return;
    frame.allEvents = true;
    this.#allEventFrames.push(frame);
  }

  /** UnregisterAllEvents: the named events and the all-events registration go. */
  unregisterAllEvents(frame: Frame): void {
    for (const event of [...frame.events]) this.unregisterEvent(frame, event);
    frame.allEvents = false;
    frame.allEventsExcept.clear();
    const at = this.#allEventFrames.indexOf(frame);
    if (at >= 0) this.#allEventFrames.splice(at, 1);
  }

  /** IsEventRegistered. */
  isEventRegistered(frame: Frame, event: string): boolean {
    return frame.events.has(event) || (frame.allEvents && !frame.allEventsExcept.has(event));
  }

  unregisterEvent(frame: Frame, event: string): void {
    if (frame.allEvents) frame.allEventsExcept.add(event);
    if (!frame.events.delete(event)) return;
    const list = this.#eventFrames.get(event);
    const at = list?.indexOf(frame) ?? -1;
    if (list && at >= 0) list.splice(at, 1);
  }

  /** Delivers an event to every frame registered for it, in registration order. */
  fireEvent(event: string, ...args: ScriptArg[]): void {
    for (const observe of this.eventObservers) observe(event, args);
    const named = [...(this.#eventFrames.get(event) ?? [])];
    for (const frame of named) {
      if (frame.events.has(event)) this.callScript(frame, "OnEvent", event, ...args);
    }
    // RegisterAllScriptEvents registers each known event at the call; here such frames come after
    // the frames registered for the event by name (an approximation of that order).
    for (const frame of [...this.#allEventFrames]) {
      if (frame.allEvents && !frame.allEventsExcept.has(event) && !named.includes(frame)) this.callScript(frame, "OnEvent", event, ...args);
    }
  }

  /** `Show`/`Hide`: OnShow/OnHide run for every frame in the subtree whose visibility changed. */
  setShown(region: Region, shown: boolean): void {
    if (region.shown === shown) return;
    if (!(region instanceof Frame)) {
      region.shown = shown;
      return;
    }
    const before = new Map<Frame, boolean>();
    const walk = (frame: Frame, visit: (frame: Frame) => void) => {
      visit(frame);
      for (const child of frame.children) walk(child, visit);
    };
    walk(region, (frame) => before.set(frame, frame.isVisible()));
    region.shown = shown;
    walk(region, (frame) => {
      const now = frame.isVisible();
      if (now !== before.get(frame)) this.callScript(frame, now ? "OnShow" : "OnHide");
    });
  }

  /** The edit box that has the keyboard focus. */
  focused: Frame | undefined;

  focus(frame: Frame | undefined): void {
    if (this.focused === frame) return;
    const previous = this.focused;
    this.focused = frame;
    if (previous) this.callScript(previous, "OnEditFocusLost");
    if (frame) this.callScript(frame, "OnEditFocusGained");
  }

  /**
   * An edit box's text changed: OnTextChanged(self, userInput) follows in the box's next frame update
   * (Wow.exe 0x967670 -> 0x967020 -> 0x965460, after its OnUpdate), so only while it is shown.
   * userInput is the last change's: typing and Insert set it, SetText clears it (0x965960, bit 8).
   */
  textChanged(frame: Frame, userInput: boolean): void { this.#textChanges.set(frame, userInput); }
  readonly #textChanges = new Map<Frame, boolean>();

  /**
   * An edit box's caret moved (its layout, Wow.exe 0x964d31 -> 0x9627e0): OnCursorChanged(self, x, y,
   * w, h) in the box's units (y downward negative from the text's top) in the next frame update.
   */
  cursorChanged(frame: Frame, x: number, y: number, w: number, h: number): void { this.#cursorChanges.set(frame, [x, y, w, h]); }
  /** The renderer's caret measure: a box's caret now (x, y, w, h), for OnCursorChanged ahead of OnTextChanged. */
  caretOf: ((frame: Frame) => [number, number, number, number] | undefined) | undefined;
  readonly #cursorChanges = new Map<Frame, [number, number, number, number]>();

  /** One frame tick: OnUpdate of every visible frame that has one, then an edit box's text change. */
  update(elapsed: number): void {
    for (const frame of this.frames) {
      if (!frame.isVisible()) continue;
      if (frame.scripts.has("OnUpdate")) this.callScript(frame, "OnUpdate", elapsed);
      const userInput = this.#textChanges.get(frame);
      if (userInput !== undefined) {
        this.#textChanges.delete(frame);
        // The new text's layout places the caret first (0x964d31 -> 0x9627e0), then OnTextChanged.
        const caret = this.caretOf?.(frame);
        if (caret) {
          this.#cursorChanges.delete(frame);
          frame.state.set("caretFired", caret.join("|"));
          this.callScript(frame, "OnCursorChanged", ...caret);
        }
        this.callScript(frame, "OnTextChanged", userInput);
      }
      const caret = this.#cursorChanges.get(frame);
      if (caret) {
        this.#cursorChanges.delete(frame);
        this.callScript(frame, "OnCursorChanged", ...caret);
      }
    }
    this.animator.update(elapsed);
    for (const updater of this.updaters) updater(elapsed);
  }
}
