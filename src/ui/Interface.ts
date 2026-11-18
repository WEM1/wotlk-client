// Puts the runtime, the widget methods, the XML loader and the global constructors together.

import { installLuaEnvironment } from "./LuaEnvironment.ts";
import { installMethods, type LayoutProvider } from "./methods.ts";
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

  runtime.setGlobalFunction("CreateFrame", (vm) => {
    const type = vm.argString(1);
    const parent = vm.isNoneOrNil(3) ? undefined : runtime.resolveObject(3);
    const frame = loader.createFrame(type, vm.optString(2), parent instanceof Frame ? parent : undefined, vm.optString(4));
    runtime.pushObject(frame);
    return 1;
  });
  runtime.setGlobalFunction("CreateFont", (vm) => {
    const name = vm.argString(1);
    runtime.pushObject(runtime.newFont(name));
    return 1;
  });
  return ui;
}
