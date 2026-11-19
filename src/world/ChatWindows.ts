// The engine's side of the chat windows: what the client stores per character for each of its
// NUM_CHAT_WINDOWS windows (name, font size, background color, shown/locked/docked, position, the
// message groups and channels it shows). FrameXML reads it with GetChatWindowInfo & co. and writes it
// with SetChatWindow* (FloatingChatFrame.lua, ChatFrame.lua).

import { LuaType, type Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

export interface ChatWindow {
  name: string;
  fontSize: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  shown: boolean;
  locked: boolean;
  /** Dock position (1 first), 0 not docked. */
  docked: number;
  uninteractable: boolean;
  position: { point: string; x: number; y: number } | undefined;
  dimensions: { width: number; height: number } | undefined;
  messageGroups: string[];
  /** Channel name and zone channel id (0 for a custom channel). */
  channels: { name: string; zoneId: number }[];
}

/** The client's window count (FloatingChatFrame.lua NUM_CHAT_WINDOWS). */
export const NUM_CHAT_WINDOWS = 10;

export interface ChatDefaults {
  r: number; g: number; b: number; alpha: number; fontSize: number;
  /** The first two windows' names: the client's GENERAL and COMBAT_LOG. */
  names: readonly [string, string];
  /** The message groups the first window shows (Wow.exe's chat group table). */
  firstWindowGroups?: readonly string[];
  /** The channels the first window shows: the starting channels (ChatChannels.dbc INITIAL). */
  firstWindowChannels?: readonly { name: string; zoneId: number }[];
}

/**
 * The windows of a character without saved chat settings, as FrameXML's own reset sets them up
 * (FCF_ResetChatWindows): General docked first, the combat log docked second, every window in
 * DEFAULT_CHATFRAME_COLOR and DEFAULT_CHATFRAME_ALPHA at font size 14. Read from the client's Lua
 * when first needed. The first window shows the groups Wow.exe marks for it (src/gateway/EngineTables.ts).
 */
export function chatDefaults(runtime: UiRuntime): ChatDefaults {
  const vm = runtime.lua;
  const color = { r: 0, g: 0, b: 0 };
  if (vm.getGlobal("DEFAULT_CHATFRAME_COLOR") === LuaType.Table) {
    for (const key of ["r", "g", "b"] as const) {
      vm.getField(-1, key);
      color[key] = vm.toNumber(-1) ?? 0;
      vm.pop(1);
    }
  }
  vm.pop(1);
  vm.getGlobal("DEFAULT_CHATFRAME_ALPHA");
  const alpha = vm.toNumber(-1) ?? 0;
  vm.pop(1);
  return { ...color, alpha, fontSize: 14, names: [runtime.globalString("GENERAL") ?? "", runtime.globalString("COMBAT_LOG") ?? ""] };
}

export class ChatWindows {
  readonly #defaults: () => ChatDefaults;
  #windows: ChatWindow[] | undefined;

  constructor(defaults: () => ChatDefaults) {
    this.#defaults = defaults;
  }

  /** Window `id` (1-based), if the client has it. */
  get(id: number): ChatWindow | undefined {
    return this.#all()[id - 1];
  }

  /** `ResetChatWindows`: every window back to a fresh character's. */
  reset(): void {
    const defaults = this.#defaults();
    this.#windows = [];
    for (let index = 0; index < NUM_CHAT_WINDOWS; index++) {
      this.#windows.push({
        name: index < 2 ? defaults.names[index]! : "", fontSize: defaults.fontSize,
        r: defaults.r, g: defaults.g, b: defaults.b, alpha: defaults.alpha,
        shown: index < 2, locked: false, docked: index < 2 ? index + 1 : 0, uninteractable: false,
        position: undefined, dimensions: undefined, messageGroups: index === 0 ? [...defaults.firstWindowGroups ?? []] : [],
        channels: index === 0 ? [...defaults.firstWindowChannels ?? []] : [],
      });
    }
  }

  #all(): ChatWindow[] {
    if (!this.#windows) this.reset();
    return this.#windows!;
  }
}

export function installChatWindowApi(runtime: UiRuntime, windows: ChatWindows): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const window = (vm: Lua) => windows.get(vm.toNumber(1) ?? 0);
  const set = (name: string, apply: (target: ChatWindow, vm: Lua) => void) =>
    fn(name, (vm) => { const target = window(vm); if (target) apply(target, vm); return 0; });

  fn("GetChatWindowInfo", (vm) => {
    const w = window(vm);
    if (!w) return 0;
    vm.pushString(w.name); vm.pushNumber(w.fontSize);
    vm.pushNumber(w.r); vm.pushNumber(w.g); vm.pushNumber(w.b); vm.pushNumber(w.alpha);
    vm.push(w.shown ? 1 : undefined); vm.push(w.locked ? 1 : undefined);
    vm.push(w.docked || undefined); vm.push(w.uninteractable ? 1 : undefined);
    return 10;
  });
  set("SetChatWindowName", (w, vm) => { w.name = vm.toString(2) ?? ""; });
  set("SetChatWindowSize", (w, vm) => { w.fontSize = vm.toNumber(2) ?? w.fontSize; });
  set("SetChatWindowColor", (w, vm) => { w.r = vm.toNumber(2) ?? 0; w.g = vm.toNumber(3) ?? 0; w.b = vm.toNumber(4) ?? 0; });
  set("SetChatWindowAlpha", (w, vm) => { w.alpha = vm.toNumber(2) ?? 0; });
  set("SetChatWindowShown", (w, vm) => { w.shown = vm.toBoolean(2); });
  set("SetChatWindowLocked", (w, vm) => { w.locked = vm.toBoolean(2); });
  set("SetChatWindowDocked", (w, vm) => { w.docked = vm.toNumber(2) ?? (vm.toBoolean(2) ? 1 : 0); });
  set("SetChatWindowUninteractable", (w, vm) => { w.uninteractable = vm.toBoolean(2); });
  set("SetChatWindowSavedPosition", (w, vm) => { w.position = { point: vm.toString(2) ?? "BOTTOMLEFT", x: vm.toNumber(3) ?? 0, y: vm.toNumber(4) ?? 0 }; });
  fn("GetChatWindowSavedPosition", (vm) => {
    const position = window(vm)?.position;
    if (!position) return 0;
    vm.pushString(position.point); vm.pushNumber(position.x); vm.pushNumber(position.y);
    return 3;
  });
  set("SetChatWindowSavedDimensions", (w, vm) => { w.dimensions = { width: vm.toNumber(2) ?? 0, height: vm.toNumber(3) ?? 0 }; });
  fn("GetChatWindowSavedDimensions", (vm) => {
    const dimensions = window(vm)?.dimensions;
    if (!dimensions) return 0;
    vm.pushNumber(dimensions.width); vm.pushNumber(dimensions.height);
    return 2;
  });
  fn("GetChatWindowMessages", (vm) => {
    const groups = window(vm)?.messageGroups ?? [];
    for (const group of groups) vm.pushString(group);
    return groups.length;
  });
  set("AddChatWindowMessages", (w, vm) => {
    const group = vm.toString(2);
    if (group && !w.messageGroups.includes(group)) w.messageGroups.push(group);
  });
  set("RemoveChatWindowMessages", (w, vm) => { w.messageGroups = w.messageGroups.filter((group) => group !== vm.toString(2)); });
  // Channel name and zone channel id pairs.
  fn("GetChatWindowChannels", (vm) => {
    const channels = window(vm)?.channels ?? [];
    for (const channel of channels) { vm.pushString(channel.name); vm.pushNumber(channel.zoneId); }
    return channels.length * 2;
  });
  set("AddChatWindowChannel", (w, vm) => {
    const name = vm.toString(2);
    if (name && !w.channels.some((channel) => channel.name === name)) w.channels.push({ name, zoneId: 0 });
  });
  set("RemoveChatWindowChannel", (w, vm) => { w.channels = w.channels.filter((channel) => channel.name !== vm.toString(2)); });
  fn("ResetChatWindows", () => { windows.reset(); return 0; });
}
