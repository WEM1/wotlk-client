// MessageFrame and ScrollingMessageFrame (3.3.5a): the chat windows and the error/info message
// frames. Messages keep their color and id; the visible ones are font strings of the frame (not
// visible to Lua), stacked from the insert side (newest at the bottom for BOTTOM, at the top for TOP),
// each wrapped to the frame's width. A message fades out `fadeDuration` seconds after it has been
// shown for `displayDuration` seconds, while fading is on.

import { type Lua, LuaType } from "../lua/Lua.ts";
import { FontObject, FontString, Frame } from "./objects.ts";
import { type LayoutProvider, readColor } from "./methods.ts";
import type { UiRuntime } from "./UiRuntime.ts";

interface Message {
  text: string;
  r: number;
  g: number;
  b: number;
  a: number;
  /** AddMessage's typeID (UpdateColorByID), accessID and extraData (Wow.exe 0x972f20). */
  id: number | undefined;
  accessID?: number | undefined;
  extraData?: number | undefined;
  /** Seconds since it was added (for fading). */
  age: number;
}

interface MessageState {
  messages: Message[];
  maxLines: number;
  displayDuration: number;
  fadeDuration: number;
  fading: boolean;
  insertMode: "TOP" | "BOTTOM";
  /** Lines scrolled up from the newest (ScrollingMessageFrame). */
  offset: number;
  hyperlinks: boolean;
  /** The font strings that show the messages right now, and which message each shows. */
  lines: FontString[];
  shown: Map<FontString, Message>;
  dirty: boolean;
  /** The size the lines were laid out for. */
  size: { width: number; height: number };
}

/** Used where the XML gives none (UIErrorsFrame has no maxLines); not yet checked against the native client. */
const DEFAULTS = { maxLines: 8, displayDuration: 10, fadeDuration: 3 } as const;

export function messageState(frame: Frame): MessageState {
  let state = frame.state.get("messages") as MessageState | undefined;
  if (!state) {
    state = {
      messages: [], maxLines: DEFAULTS.maxLines, displayDuration: DEFAULTS.displayDuration, fadeDuration: DEFAULTS.fadeDuration,
      fading: true, insertMode: "BOTTOM", offset: 0, hyperlinks: false, lines: [], shown: new Map(), dirty: true,
      size: { width: 0, height: 0 },
    };
    frame.state.set("messages", state);
  }
  return state;
}

const isMessageFrame = (frame: Frame) => frame.type === "MessageFrame" || frame.type === "ScrollingMessageFrame";

export function installMessageFrameMethods(runtime: UiRuntime, layout: () => LayoutProvider | undefined): void {
  const frames = new Set<Frame>();
  const def = (ancestor: "MessageFrame" | "ScrollingMessageFrame", name: string, method: (frame: Frame, state: MessageState, vm: Lua) => number) =>
    runtime.defineMethod<Frame>(ancestor, name, (_rt, self, vm) => { frames.add(self); return method(self, messageState(self), vm); });
  const both = (name: string, method: (frame: Frame, state: MessageState, vm: Lua) => number) => {
    def("MessageFrame", name, method);
    def("ScrollingMessageFrame", name, method);
  };
  const none = 0;

  /** Rebuilds the visible lines: as many messages as fit, from the insert side. */
  const arrange = (frame: Frame, state: MessageState) => {
    for (const line of state.lines) frame.regions.splice(frame.regions.indexOf(line), 1);
    state.lines = [];
    state.shown.clear();
    state.dirty = false;
    const measure = layout();
    const rect = measure?.rect(frame);
    if (!measure || !rect || rect.width <= 0) return;
    state.size = { width: rect.width, height: rect.height };
    const font = frame.state.get("font") as FontObject | undefined;
    const bottom = state.insertMode === "BOTTOM";
    // Newest first from the insert side; scrolling skips the newest `offset` messages.
    const ordered = bottom ? [...state.messages].reverse() : state.messages;
    let used = 0;
    let previous: FontString | undefined;
    for (const message of ordered.slice(bottom ? state.offset : 0)) {
      const line = new FontString(undefined);
      line.parent = frame;
      line.font.parentFont = font;
      line.font.props.color = { r: message.r, g: message.g, b: message.b, a: message.a };
      line.text = message.text;
      line.width = rect.width;
      const height = measure.stringHeight(line);
      if (used + height > rect.height + 0.5 && previous) break;
      used += height;
      line.anchors = bottom
        ? [{ point: "BOTTOMLEFT", relativeTo: previous, relativePoint: previous ? "TOPLEFT" : "BOTTOMLEFT", x: 0, y: 0 }]
        : [{ point: "TOPLEFT", relativeTo: previous, relativePoint: previous ? "BOTTOMLEFT" : "TOPLEFT", x: 0, y: 0 }];
      line.alpha = alphaOf(state, message);
      state.shown.set(line, message);
      frame.regions.push(line);
      state.lines.push(line);
      previous = line;
    }
  };

  const alphaOf = (state: MessageState, message: Message) => {
    if (!state.fading || message.age <= state.displayDuration) return 1;
    return state.fadeDuration > 0 ? Math.max(0, 1 - (message.age - state.displayDuration) / state.fadeDuration) : 0;
  };

  runtime.updaters.add((elapsed) => {
    for (const frame of frames) {
      if (!isMessageFrame(frame)) continue;
      const state = messageState(frame);
      for (const message of state.messages) message.age += elapsed;
      if (!state.dirty && state.messages.length > 0) {
        const rect = layout()?.rect(frame);
        if (rect && (rect.width !== state.size.width || rect.height !== state.size.height)) state.dirty = true;
      }
      if (state.dirty) arrange(frame, state);
      for (const line of state.lines) line.alpha = alphaOf(state, state.shown.get(line)!);
    }
  });

  const isNumber = (vm: Lua, index: number) => vm.type(index) === LuaType.Number || (vm.type(index) === LuaType.String && vm.toNumber(index) !== undefined);
  const isText = (vm: Lua, index: number) => vm.type(index) === LuaType.String || vm.type(index) === LuaType.Number;
  const integer = (vm: Lua, index: number) => (isNumber(vm, index) ? Math.trunc(vm.toNumber(index)!) : undefined);
  // ScrollingMessageFrame:AddMessage("text", [r, g, b,] typeID, backFill, accessID, extraData)
  // (Wow.exe 0x972f20, 0x96a9f0). No text: nothing; not a string: the usage error. Without all three
  // of r, g, b the frame's font colour is taken and the rest move up three places. The colour is
  // clamped bytes, alpha 1 (0x61be50). backFill puts the message in as the oldest (over the oldest
  // when the history is full); otherwise the oldest goes when it is full.
  def("ScrollingMessageFrame", "AddMessage", (frame, state, vm) => {
    if (!isText(vm, 2)) return vm.raise(`Usage: ${frame.name ?? "<unnamed>"}:AddMessage("text", [r, g, b,] typeID, backFill, accessID, extraData)`);
    const text = vm.toString(2) ?? "";
    if (text === "") return none;
    const colored = isNumber(vm, 3) && isNumber(vm, 4) && isNumber(vm, 5);
    const color = colored
      ? { ...readColor(vm, 3), a: 1 }
      : { r: 1, g: 1, b: 1, a: 1, ...((frame.state.get("font") as FontObject | undefined)?.resolve("color") ?? {}) };
    const at = colored ? 6 : 3;
    const message: Message = {
      text, r: color.r, g: color.g, b: color.b, a: color.a ?? 1, id: integer(vm, at) ?? 0,
      accessID: integer(vm, at + 2) ?? 0, extraData: integer(vm, at + 3) ?? 0, age: 0,
    };
    if (vm.type(at + 1) === LuaType.Boolean && vm.toBoolean(at + 1)) {
      if (state.messages.length >= state.maxLines) state.messages.shift();
      state.messages.unshift(message);
    } else {
      state.messages.push(message);
      if (state.messages.length > state.maxLines) state.messages.splice(0, state.messages.length - state.maxLines);
    }
    state.dirty = true;
    return none;
  });
  // MessageFrame:AddMessage("text"[, r, g, b[, a]]) (0x9747c0): no text or not a string, nothing;
  // white unless r, g and b are all numbers (the colour reader 0x960420).
  def("MessageFrame", "AddMessage", (_frame, state, vm) => {
    if (!isText(vm, 2)) return none;
    const text = vm.toString(2) ?? "";
    if (text === "") return none;
    const color = isNumber(vm, 3) && isNumber(vm, 4) && isNumber(vm, 5) ? readColor(vm, 3) : { r: 1, g: 1, b: 1, a: 1 };
    state.messages.push({ text, r: color.r, g: color.g, b: color.b, a: color.a ?? 1, id: undefined, age: 0 });
    if (state.messages.length > state.maxLines) state.messages.splice(0, state.messages.length - state.maxLines);
    state.dirty = true;
    return none;
  });
  // GetMessageInfo(index[, accessID]) (0x973150 -> 0x969670): the index-th message, oldest first,
  // of all or of those with the accessID; text, accessID, typeID, extraData (the record's fields at
  // 0x18, 0x14, 0x1c, as 0x96a9f0 stores AddMessage's values).
  def("ScrollingMessageFrame", "GetMessageInfo", (frame, state, vm) => {
    const index = vm.toNumber(2);
    if (index === undefined) return vm.raise(`Usage: ${frame.name ?? "<unnamed>"}:GetMessageInfo(index[, accessID])`);
    const wanted = Math.round(index) - 1;
    const accessID = integer(vm, 3) ?? 0;
    const list = accessID === 0 ? state.messages : state.messages.filter((m) => m.accessID === accessID);
    const message = wanted >= 0 ? list[wanted] : undefined;
    if (!message) return vm.raise(`${frame.name ?? "<unnamed>"}:GetMessageInfo - A line with accessID ${accessID} and index ${wanted} does not exist.`);
    vm.pushString(message.text);
    vm.pushNumber(message.accessID ?? 0);
    vm.pushNumber(message.id ?? 0);
    vm.pushNumber(message.extraData ?? 0);
    return 4;
  });
  // RemoveMessagesByAccessID(accessID) (0x973270 -> 0x96a510).
  def("ScrollingMessageFrame", "RemoveMessagesByAccessID", (frame, state, vm) => {
    if (vm.toNumber(2) === undefined) return vm.raise(`Usage: ${frame.name ?? "<unnamed>"}:RemoveMessagesByAccessID(accessID)`);
    const accessID = integer(vm, 2) ?? 0;
    state.messages = state.messages.filter((m) => m.accessID !== accessID);
    state.offset = Math.min(state.offset, Math.max(0, state.messages.length - 1));
    state.dirty = true;
    return none;
  });
  both("Clear", (_frame, state) => { state.messages = []; state.offset = 0; state.dirty = true; return none; });
  both("SetFading", (_frame, state, vm) => { state.fading = vm.toBoolean(2); return none; });
  both("GetFading", (_frame, state, vm) => { vm.pushBoolean(state.fading); return 1; });
  both("SetTimeVisible", (_frame, state, vm) => { state.displayDuration = vm.toNumber(2) ?? state.displayDuration; return none; });
  both("GetTimeVisible", (_frame, state, vm) => { vm.pushNumber(state.displayDuration); return 1; });
  both("SetFadeDuration", (_frame, state, vm) => { state.fadeDuration = vm.toNumber(2) ?? state.fadeDuration; return none; });
  both("GetFadeDuration", (_frame, state, vm) => { vm.pushNumber(state.fadeDuration); return 1; });
  both("SetInsertMode", (_frame, state, vm) => { state.insertMode = (vm.toString(2) ?? "BOTTOM").toUpperCase() === "TOP" ? "TOP" : "BOTTOM"; state.dirty = true; return none; });
  both("GetInsertMode", (_frame, state, vm) => { vm.pushString(state.insertMode); return 1; });
  both("SetIndentedWordWrap", () => none);
  both("GetIndentedWordWrap", (_frame, _state, vm) => { vm.pushBoolean(false); return 1; });
  // Recolor the messages added with this id (a chat type's color changed).
  both("UpdateColorByID", (_frame, state, vm) => {
    const id = vm.toNumber(2);
    for (const message of state.messages) {
      if (message.id !== undefined && message.id === id) {
        message.r = vm.toNumber(3) ?? message.r; message.g = vm.toNumber(4) ?? message.g; message.b = vm.toNumber(5) ?? message.b;
      }
    }
    state.dirty = true;
    return none;
  });

  def("ScrollingMessageFrame", "SetMaxLines", (_frame, state, vm) => {
    state.maxLines = Math.max(1, vm.toNumber(2) ?? state.maxLines);
    if (state.messages.length > state.maxLines) state.messages.splice(0, state.messages.length - state.maxLines);
    state.dirty = true;
    return none;
  });
  def("ScrollingMessageFrame", "GetMaxLines", (_frame, state, vm) => { vm.pushNumber(state.maxLines); return 1; });
  def("ScrollingMessageFrame", "GetNumMessages", (_frame, state, vm) => { vm.pushNumber(state.messages.length); return 1; });
  def("ScrollingMessageFrame", "GetNumLinesDisplayed", (_frame, state, vm) => { vm.pushNumber(state.lines.length); return 1; });
  def("ScrollingMessageFrame", "GetCurrentScroll", (_frame, state, vm) => { vm.pushNumber(state.offset); return 1; });
  def("ScrollingMessageFrame", "GetCurrentLine", (_frame, state, vm) => { vm.pushNumber(Math.max(0, state.messages.length - 1)); return 1; });
  const scroll = (state: MessageState, lines: number) => {
    state.offset = Math.min(Math.max(0, state.messages.length - 1), Math.max(0, state.offset + lines));
    state.dirty = true;
  };
  def("ScrollingMessageFrame", "ScrollUp", (_frame, state) => { scroll(state, 1); return none; });
  def("ScrollingMessageFrame", "ScrollDown", (_frame, state) => { scroll(state, -1); return none; });
  def("ScrollingMessageFrame", "PageUp", (_frame, state) => { scroll(state, Math.max(1, state.lines.length - 1)); return none; });
  def("ScrollingMessageFrame", "PageDown", (_frame, state) => { scroll(state, -Math.max(1, state.lines.length - 1)); return none; });
  def("ScrollingMessageFrame", "ScrollToTop", (_frame, state) => { scroll(state, state.messages.length); return none; });
  def("ScrollingMessageFrame", "ScrollToBottom", (_frame, state) => { state.offset = 0; state.dirty = true; return none; });
  def("ScrollingMessageFrame", "SetScrollOffset", (_frame, state, vm) => { state.offset = 0; scroll(state, vm.toNumber(2) ?? 0); return none; });
  def("ScrollingMessageFrame", "AtBottom", (_frame, state, vm) => { vm.pushBoolean(state.offset === 0); return 1; });
  def("ScrollingMessageFrame", "AtTop", (_frame, state, vm) => { vm.pushBoolean(state.offset >= Math.max(0, state.messages.length - state.lines.length)); return 1; });
  def("ScrollingMessageFrame", "SetHyperlinksEnabled", (_frame, state, vm) => { state.hyperlinks = vm.toBoolean(2); return none; });
  def("ScrollingMessageFrame", "GetHyperlinksEnabled", (_frame, state, vm) => { vm.pushBoolean(state.hyperlinks); return 1; });
}

/** The XML attributes of a message frame. */
export function applyMessageAttributes(frame: Frame, attributes: ReadonlyMap<string, string>, number: (value: string | undefined, fallback?: number) => number): void {
  if (!isMessageFrame(frame)) return;
  const state = messageState(frame);
  if (attributes.has("maxLines")) state.maxLines = number(attributes.get("maxLines"), DEFAULTS.maxLines);
  if (attributes.has("displayDuration")) state.displayDuration = number(attributes.get("displayDuration"), DEFAULTS.displayDuration);
  if (attributes.has("fadeDuration")) state.fadeDuration = number(attributes.get("fadeDuration"), DEFAULTS.fadeDuration);
  if (attributes.has("fade")) state.fading = attributes.get("fade") !== "false";
  if (attributes.get("insertMode")?.toUpperCase() === "TOP") state.insertMode = "TOP";
}
