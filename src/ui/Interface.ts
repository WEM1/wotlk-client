// Puts the runtime, the widget methods, the XML loader and the global constructors together.

import { installLuaEnvironment } from "./LuaEnvironment.ts";
import { installMethods, type LayoutProvider } from "./methods.ts";
import { type Lua, LuaType } from "../lua/Lua.ts";
import { Frame } from "./objects.ts";
import { UiLoader } from "./UiLoader.ts";
import { UiRuntime } from "./UiRuntime.ts";

export interface Interface {
  readonly runtime: UiRuntime;
  readonly loader: UiLoader;
  /** Set once the layout engine exists; methods like GetLeft answer `nil` until then. */
  layout: LayoutProvider | undefined;
}

export function createInterface(): Interface {
  const runtime = new UiRuntime();
  const loader = new UiLoader(runtime);
  const ui: Interface = { runtime, loader, layout: undefined };
  installMethods(runtime, loader, () => ui.layout);
  installLuaEnvironment(runtime);

  // CreateFrame("frameType"[, "name"][, parent][, "template"][, id]) (Wow.exe 0x81bb20): the type a
  // string, the parent nil or a frame, each template (split at spaces and commas) known; the id a
  // string or a number (as an integer). The frame is made as from XML, with OnLoad.
  const USAGE = 'Usage: CreateFrame("frameType" [, "name"] [, parent] [, "template"] [, id])';
  const isText = (vm: Lua, index: number) => vm.type(index) === LuaType.String || vm.type(index) === LuaType.Number;
  runtime.setGlobalFunction("CreateFrame", (vm) => {
    if (!isText(vm, 1)) return vm.raise(USAGE);
    const parentType = vm.type(3);
    if (parentType !== LuaType.None && parentType !== LuaType.Nil && parentType !== LuaType.Table) return vm.raise(USAGE);
    const typeName = vm.toString(1) ?? "";
    let parent: Frame | undefined;
    if (parentType === LuaType.Table) {
      const object = runtime.objectAt(3);
      if (!object) return vm.raise("CreateFrame: Couldn't find 'this' in parent object");
      if (!(object instanceof Frame)) return vm.raise("CreateFrame: Wrong parent object type, expected frame");
      parent = object;
    }
    const inherits = vm.type(4) === LuaType.String ? vm.toString(4) : undefined;
    for (const template of (inherits ?? "").split(/[ ,]+/).filter(Boolean)) {
      if (!runtime.templates.has(template.toLowerCase())) return vm.raise(`CreateFrame(): Couldn't find inherited node "${template}"`);
    }
    if (!loader.knowsType(typeName)) return vm.raise(`CreateFrame: Unknown frame type '${typeName}'`);
    const id = vm.type(5) === LuaType.Number ? String(Math.trunc(vm.toNumber(5)!)) : vm.type(5) === LuaType.String ? vm.toString(5) : undefined;
    const name = isText(vm, 2) ? vm.toString(2) : undefined;
    runtime.pushObject(loader.createFrame(typeName, name, parent, inherits, id));
    return 1;
  });
  runtime.setGlobalFunction("CreateFont", (vm) => {
    const name = vm.argString(1);
    runtime.pushObject(runtime.newFont(name));
    return 1;
  });
  return ui;
}
