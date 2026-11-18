// The interface runtime: one Lua state, the objects in it, scripts, events and visibility.
//
// Every object is a Lua table `{ [0] = userdata }` whose metatable's `__index` is the method table of
// its type, as in the client: scripts can store their own fields on `self`. The table's address
// (`lua_topointer`) identifies the object for the host functions.

import { Lua, LuaError, LuaType } from "../lua/Lua.ts";
import { Frame, FontObject, FontString, Region, Texture, isA, type ObjectType, type UiObject, type WidgetType } from "./objects.ts";
import type { XmlElement } from "./Xml.ts";

export type ScriptArg = string | number | boolean | undefined | UiObject;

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
  "ColorSelect", "Cooldown", "GameTooltip", "Texture", "FontString", "Font",
];

/** The parameters each script handler receives after `self` (3.3.5, as the client's XML scripts use them). */
export const HANDLER_PARAMS: Readonly<Record<string, readonly string[]>> = {
  OnClick: ["button", "down"], OnDoubleClick: ["button"], OnMouseDown: ["button"], OnMouseUp: ["button"],
  OnEvent: ["event"], OnUpdate: ["elapsed"], OnKeyDown: ["key"], OnKeyUp: ["key"], OnChar: ["text"],
  OnValueChanged: ["value"], OnVerticalScroll: ["offset"], OnHorizontalScroll: ["offset"],
  OnScrollRangeChanged: ["xrange", "yrange"], OnMouseWheel: ["delta"], OnEnter: ["motion"], OnLeave: ["motion"],
  OnTextChanged: ["userInput"], OnHyperlinkClick: ["link", "text", "button"], OnHyperlinkEnter: ["link", "text"],
  OnHyperlinkLeave: ["link", "text"], OnMovieShowSubtitle: ["text"], OnSizeChanged: ["width", "height"],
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
  readonly #objects = new Map<number, UiObject>();
  readonly #methods = new Map<string, Map<string, Method>>();
  readonly #metatables = new Map<ObjectType, number>();
  readonly #eventFrames = new Map<string, Frame[]>();
  /** Report errors here as they happen (the console in the browser, the test in Node). */
  onError: ((error: UiError) => void) | undefined;

  constructor() {
    this.lua = Lua.create();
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

  /** Builds the method table and metatable of every type; call once after all `defineMethod`s. */
  finishMethods(): void {
    const vm = this.lua;
    for (const type of CONCRETE_TYPES) {
      vm.newTable();
      // Least specific first, so a subtype's method overrides its ancestor's.
      const ancestors = ["UIObject", "ParentedObject", "Region", "LayeredRegion", "FontInstance", "Frame", "Model",
        "PlayerModel", "Button", type];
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
      // A child is drawn above its parent: at least one level higher, in the parent's strata.
      frame.strata = parent.strata;
      frame.level = Math.max(frame.level, parent.level + 1);
    }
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

  setScript(frame: Frame, handler: string, ref: number): void {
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
  callScript(frame: Frame, handler: string, ...args: ScriptArg[]): void {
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
      vm.pcall(args.length + 1, 0);
    } catch (error) {
      this.report(error instanceof LuaError ? error.message : String(error));
    }
    for (let index = saved; index >= 1; index--) vm.setGlobal(`arg${index}`);
    vm.setGlobal("this");
  }

  #pushArg(arg: ScriptArg): void {
    if (arg !== undefined && typeof arg === "object") this.pushObject(arg);
    else this.lua.push(arg);
  }

  report(message: string): void {
    const error = { message };
    this.errors.push(error);
    this.onError?.(error);
  }

  // ------------------------------------------------------------------ events and visibility

  registerEvent(frame: Frame, event: string): void {
    if (frame.events.has(event)) return;
    frame.events.add(event);
    let list = this.#eventFrames.get(event);
    if (!list) this.#eventFrames.set(event, (list = []));
    list.push(frame);
  }

  unregisterEvent(frame: Frame, event: string): void {
    if (!frame.events.delete(event)) return;
    const list = this.#eventFrames.get(event);
    const at = list?.indexOf(frame) ?? -1;
    if (list && at >= 0) list.splice(at, 1);
  }

  /** Delivers an event to every frame registered for it, in registration order. */
  fireEvent(event: string, ...args: ScriptArg[]): void {
    for (const frame of [...(this.#eventFrames.get(event) ?? [])]) {
      if (frame.events.has(event)) this.callScript(frame, "OnEvent", event, ...args);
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

  /** One frame tick: OnUpdate of every visible frame that has one. */
  update(elapsed: number): void {
    for (const frame of this.frames) {
      if (frame.scripts.has("OnUpdate") && frame.isVisible()) this.callScript(frame, "OnUpdate", elapsed);
    }
  }
}
