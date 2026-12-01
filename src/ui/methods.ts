// The client's widget methods (3.3.5a), as data operations on the objects in objects.ts.
// Positions and text metrics (GetLeft, GetStringWidth, …) come from the layout engine.

import type { Lua } from "../lua/Lua.ts";
import { LuaType } from "../lua/Lua.ts";
import {
  DRAW_LAYERS, FRAME_POINTS, STRATA, FontObject, FontString, Frame, Region, Texture,
  type Backdrop, type Color, type DrawLayer, type FramePoint, type FrameStrata, type ScriptObject, type UiObject,
} from "./objects.ts";
import { parseSimpleHtml } from "./SimpleHtml.ts";
import { installTooltipMethods } from "./tooltipMethods.ts";
import { installAnimationMethods } from "./animations.ts";
import { installMessageFrameMethods } from "./messageFrames.ts";
import { setClicks } from "./clicks.ts";
import { installCooldownMethods } from "./cooldowns.ts";
import { addLight, modelState, readLight, setModelFile, type LightSet } from "./modelFrames.ts";
import { addHistoryLine, clearHistory, setHistoryLines } from "./editHistory.ts";
import { installColorSelectMethods } from "./colorSelect.ts";
import { startMoving, stopMoving } from "./frameMoving.ts";
import type { UiRuntime } from "./UiRuntime.ts";

/** Answers a region's computed rectangle once layout exists (stage 3); `undefined` before that. */
export interface LayoutProvider {
  rect(region: Region): { left: number; bottom: number; width: number; height: number } | undefined;
  /** The widest line of the text: unwrapped, or after word wrapping to `wrapWidth`. */
  stringWidth(text: FontString, wrapWidth?: number): number;
  /** The text's height, word wrapped to the font string's width when it has one. */
  stringHeight(text: FontString): number;
}

export interface CreateHooks {
  /** `CreateFrame` and `CreateTexture`/`CreateFontString` with templates, from the XML loader. */
  createFrame(type: string, name: string | undefined, parent: Frame | undefined, inherits: string | undefined): Frame;
  createTexture(parent: Frame, name: string | undefined, layer: DrawLayer, inherits: string | undefined): Texture;
  createFontString(parent: Frame, name: string | undefined, layer: DrawLayer, inherits: string | undefined): FontString;
}

const point = (value: string | undefined): FramePoint | undefined => {
  const upper = value?.toUpperCase();
  return (FRAME_POINTS as readonly string[]).includes(upper ?? "") ? upper as FramePoint : undefined;
};

// Colours and alphas are bytes in the client (a CImVector). Wow.exe 0x960420 reads r, g, b, a from
// Lua, each clamped to 0..1 (a 1 when absent), and 0x48bd20 makes each a byte, trunc(v × 255 + 0.5).
// SetAlpha rounds v × 255 to the nearest (the FPU's mode; 0x48c3e0, 0x49f9e0). The getters answer
// byte × 0.00392156 as a float (GetVertexColor, GetTextColor 0x48c0e0, 0x48d890: the float at
// 0x9ead78, so white reads 0.9999978), a region's alpha byte × 0.0039215689 (0x48c4c0, 0xa45564), a
// frame's byte / 255 (0x49f980). Kept here as byte / 255 and turned into those on reading.
const clamp01 = (v: number) => (v >= 1 ? 1 : v > 0 ? v : 0);
const colorByte = (v: number) => Math.trunc(clamp01(v) * 255 + 0.5);
const nearestEven = (x: number) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; };
const alphaByte = (v: number) => nearestEven(clamp01(v) * 255);
const byteOf = (v: number) => Math.round(clamp01(v) * 255);
const COLOR_SCALE = Math.fround(0.003921560011804104);
const REGION_ALPHA_SCALE = Math.fround(0.003921568859368563);
/**
 * A flag argument as the client reads it (Wow.exe 0x815500, behind SetChecked and 182 other
 * callers): nil false; a boolean itself; a number true unless it truncates to 0 (SetChecked(0)
 * unchecks); a string by 0x815400 (first letter 0 F N f n false, 1-9 T Y t y true, else "off" and
 * "disabled" false, "on" and "enabled" true); no argument or any other type `otherwise`.
 */
export function clientBoolean(vm: Lua, index: number, otherwise: boolean): boolean {
  switch (vm.type(index)) {
    case LuaType.Nil: return false;
    case LuaType.Boolean: return vm.toBoolean(index);
    case LuaType.Number: return Math.trunc(vm.toNumber(index) ?? 0) !== 0;
    case LuaType.String: {
      const text = vm.toString(index) ?? "";
      const first = text[0] ?? "";
      if ("0FNfn".includes(first) && first) return false;
      if ("123456789TYty".includes(first) && first) return true;
      const lower = text.toLowerCase();
      if (lower === "off" || lower === "disabled") return false;
      if (lower === "on" || lower === "enabled") return true;
      return otherwise;
    }
    default: return otherwise;
  }
}

export function readColor(vm: Lua, from: number, alphaDefault = 1): Color {
  const at = (index: number, otherwise: number) => colorByte(vm.toNumber(index) ?? otherwise) / 255;
  return { r: at(from, 0), g: at(from + 1, 0), b: at(from + 2, 0), a: at(from + 3, alphaDefault) };
}
function pushColor(vm: Lua, color: Color | undefined): number {
  const c = color ?? { r: 1, g: 1, b: 1, a: 1 };
  for (const v of [c.r, c.g, c.b, c.a]) vm.pushNumber(Math.fround(byteOf(v) * COLOR_SCALE));
  return 4;
}

function fontOf(runtime: UiRuntime, self: UiObject): FontObject {
  if (self instanceof FontObject) return self;
  if (self instanceof FontString) return self.font;
  const frame = self as Frame;
  let font = frame.state.get("font") as FontObject | undefined;
  if (!font) {
    font = new FontObject(undefined);
    frame.state.set("font", font);
  }
  void runtime;
  return font;
}

/** `string.format` through Lua itself, so `SetFormattedText` formats exactly as the client's Lua. */
function luaFormat(vm: Lua, from: number): string {
  const count = vm.top() - from + 1;
  vm.getGlobal("string");
  vm.getField(-1, "format");
  vm.remove(-2);
  for (let index = 0; index < count; index++) vm.pushValue(from + index);
  vm.pcall(count, 1);
  const text = vm.toString(-1) ?? "";
  vm.pop(1);
  return text;
}

function setTextureFromArgs(runtime: UiRuntime, texture: Texture, vm: Lua, from: number): void {
  texture.portrait = undefined;
  texture.round = false;
  if (vm.type(from) === LuaType.Number) {
    texture.solid = readColor(vm, from);
    texture.file = undefined;
  } else {
    texture.file = vm.optString(from) || undefined;
    texture.solid = undefined;
  }
  void runtime;
}

/** A button's state texture: created on first use, as the client creates it for `SetNormalTexture(path)`. */
function buttonTexture(runtime: UiRuntime, button: Frame, key: string, layer: DrawLayer): Texture {
  let texture = button.state.get(key) as Texture | undefined;
  if (!texture) {
    texture = runtime.newTexture(undefined, button);
    texture.layer = layer;
    texture.anchors = [];
    button.state.set(key, texture);
  }
  return texture;
}

function setButtonTexture(runtime: UiRuntime, button: Frame, key: string, layer: DrawLayer, vm: Lua): void {
  const given = runtime.objectAt(2);
  if (given instanceof Texture) {
    button.state.set(key, given);
    return;
  }
  const path = vm.optString(2);
  if (path === undefined) {
    button.state.delete(key);
    return;
  }
  buttonTexture(runtime, button, key, layer).file = path;
  if (key === "highlightTexture") buttonTexture(runtime, button, key, layer).blendMode = vm.optString(3) ?? "ADD";
}

/** SimpleHTML fonts by block type (the XML's FontString, FontStringHeader1-3). */
export const HTML_FONT_KEYS = { P: "font", H1: "htmlFont.H1", H2: "htmlFont.H2", H3: "htmlFont.H3" } as const;

/**
 * `SimpleHTML:SetText`: each block becomes a font string of the widget (not visible to Lua), stacked
 * top to bottom across the widget's width, so layout and drawing treat it as any other text.
 */
function setHtml(frame: Frame, text: string): void {
  frame.state.set("text", text);
  for (const old of (frame.state.get("htmlBlocks") as FontString[] | undefined) ?? []) {
    frame.regions.splice(frame.regions.indexOf(old), 1);
  }
  const blocks: FontString[] = [];
  for (const block of parseSimpleHtml(text, frame.state.get("hyperlinkFormat") as string | undefined)) {
    const fontString = new FontString(undefined);
    fontString.parent = frame;
    fontString.font.parentFont = (frame.state.get(HTML_FONT_KEYS[block.type]) ?? frame.state.get("font")) as FontObject | undefined;
    if (block.align) fontString.font.props.justifyH = block.align;
    fontString.text = block.text;
    const above = blocks.at(-1);
    fontString.anchors.push(
      { point: "TOPLEFT", relativeTo: above, relativePoint: above ? "BOTTOMLEFT" : "TOPLEFT", x: 0, y: 0 },
      { point: "TOPRIGHT", relativeTo: above, relativePoint: above ? "BOTTOMRIGHT" : "TOPRIGHT", x: 0, y: 0 },
    );
    frame.regions.push(fontString);
    blocks.push(fontString);
  }
  frame.state.set("htmlBlocks", blocks);
}

export function installMethods(runtime: UiRuntime, hooks: CreateHooks, layout: () => LayoutProvider | undefined): void {
  const def = <T extends UiObject>(ancestor: string, name: string, method: (self: T, vm: Lua) => number) =>
    runtime.defineMethod<T>(ancestor, name, (_rt, self, vm) => method(self, vm));
  const none = 0;

  // ---------------------------------------------------------------- UIObject
  def("UIObject", "GetName", (self, vm) => { vm.push(self.name); return 1; });
  def("UIObject", "GetObjectType", (self, vm) => { vm.pushString(self.type); return 1; });
  def("UIObject", "IsObjectType", (self, vm) => {
    const wanted = vm.argString(2);
    vm.pushBoolean(wanted === self.type || (wanted === "Frame" && self instanceof Frame) || (wanted === "Region" && self instanceof Region));
    return 1;
  });
  def("UIObject", "IsForbidden", (_self, vm) => { vm.pushBoolean(false); return 1; });

  // ---------------------------------------------------------------- Region
  def<Region>("Region", "GetParent", (self) => { runtime.pushObject(self.parent); return 1; });
  // Show and Hide (Texture 0x48c530 / 0x48c570, FontString 0x48d1c0 / 0x48d200, Frame 0x49fd70 /
  // 0x49fdd0). A frame's are refused (ADDON_ACTION_BLOCKED, 0x488540) for a protected frame when the
  // calling code is tainted in combat; the interface here runs untainted, so they always act.
  def<Region>("Region", "Show", (self) => { runtime.setShown(self, true); return none; });
  def<Region>("Region", "Hide", (self) => { runtime.setShown(self, false); return none; });
  def<Region>("Region", "IsShown", (self, vm) => { vm.pushBoolean(self.shown); return 1; });
  def<Region>("Region", "IsVisible", (self, vm) => { vm.pushBoolean(self.isVisible()); return 1; });
  // SetAlpha / GetAlpha: a frame's own alpha byte (0x49f9e0, 0x49f980); a texture's or font string's
  // is the alpha of its vertex colour (0x48c3e0, 0x48d030), which SetVertexColor's fourth value sets too.
  def<Region>("Region", "SetAlpha", (self, vm) => {
    const value = vm.toNumber(2);
    if (value === undefined) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:SetAlpha(alpha${self instanceof Frame ? " 0 to 1" : ""})`);
    const a = alphaByte(value) / 255;
    if (self instanceof Texture) self.vertexColor = { ...self.vertexColor, a };
    else if (self instanceof FontString) self.font.props.color = { ...(self.font.resolve("color") ?? { r: 1, g: 1, b: 1, a: 1 }), a };
    else self.alpha = a;
    return none;
  });
  def<Region>("Region", "GetAlpha", (self, vm) => {
    if (self instanceof Texture) vm.pushNumber(Math.fround(byteOf(self.vertexColor.a) * REGION_ALPHA_SCALE));
    else if (self instanceof FontString) vm.pushNumber(Math.fround(byteOf(self.font.resolve("color")?.a ?? 1) * REGION_ALPHA_SCALE));
    else vm.pushNumber(byteOf(self.alpha) / 255);
    return 1;
  });
  def<Region>("Region", "SetWidth", (self, vm) => { self.width = vm.argNumber(2); return none; });
  def<Region>("Region", "SetHeight", (self, vm) => { self.height = vm.argNumber(2); return none; });
  def<Region>("Region", "SetSize", (self, vm) => { self.width = vm.argNumber(2); self.height = vm.argNumber(3); return none; });
  const size = (self: Region) => {
    const provider = layout();
    const rect = provider?.rect(self);
    if (rect) return { width: rect.width, height: rect.height };
    // Not placed (yet): a font string without a set size is as large as its text, as when placed.
    if (self instanceof FontString && provider) {
      return { width: self.width || provider.stringWidth(self), height: self.height || provider.stringHeight(self) };
    }
    return { width: self.width, height: self.height };
  };
  def<Region>("Region", "GetWidth", (self, vm) => { vm.pushNumber(size(self).width); return 1; });
  def<Region>("Region", "GetHeight", (self, vm) => { vm.pushNumber(size(self).height); return 1; });
  def<Region>("Region", "GetSize", (self, vm) => { const s = size(self); vm.pushNumber(s.width); vm.pushNumber(s.height); return 2; });
  const edge = (name: string, value: (rect: { left: number; bottom: number; width: number; height: number }) => number[]) =>
    def<Region>("Region", name, (self, vm) => {
      const rect = layout()?.rect(self);
      if (!rect) { vm.pushNil(); return 1; }
      const values = value(rect);
      for (const v of values) vm.pushNumber(v);
      return values.length;
    });
  edge("GetLeft", (r) => [r.left]);
  edge("GetRight", (r) => [r.left + r.width]);
  edge("GetTop", (r) => [r.bottom + r.height]);
  edge("GetBottom", (r) => [r.bottom]);
  edge("GetCenter", (r) => [r.left + r.width / 2, r.bottom + r.height / 2]);
  edge("GetRect", (r) => [r.left, r.bottom, r.width, r.height]);
  def<Region>("Region", "ClearAllPoints", (self) => { self.anchors = []; return none; });
  // SetPoint("point"[, region or name or nil][, "relativePoint"][, x, y]) (Wow.exe 0x49db10): without a
  // region the parent, nil the screen; a name must name a region. The relative point defaults to the
  // point; the offsets count only as a pair. A region may not anchor to itself or to one whose anchors
  // lead back to it (0x4891d0).
  const nameOf = (region: Region) => region.name ?? "<unnamed>";
  const dependsOn = (region: Region, on: Region, seen = new Set<Region>()): boolean => {
    if (seen.has(region)) return false;
    seen.add(region);
    return region.anchors.some((anchor) => anchor.relativeTo === on || (anchor.relativeTo !== undefined && dependsOn(anchor.relativeTo, on, seen)));
  };
  // A region by name for SetPoint (0x4884d0, 0x48b540): a leading "$parent" (any case) is the name of
  // the region's nearest named ancestor.
  const regionNamed = (self: Region, name: string): UiObject | undefined => {
    let expanded = name;
    if (name.toLowerCase().startsWith("$parent")) {
      let named: Frame | undefined = self.parent;
      while (named && !named.name) named = named.parent;
      expanded = (named?.name ?? "") + name.slice("$parent".length);
    }
    runtime.lua.getGlobal(expanded);
    const object = runtime.objectAt(-1);
    runtime.lua.pop(1);
    return object;
  };
  def<Region>("Region", "SetPoint", (self, vm) => {
    const isText = (index: number) => vm.type(index) === LuaType.String || vm.type(index) === LuaType.Number;
    if (!isText(2)) return vm.raise(`Usage: ${nameOf(self)}:SetPoint("point" [, region or nil] [, "relativePoint"] [, offsetX, offsetY])`);
    const at = point(vm.toString(2)) ?? vm.raise(`${nameOf(self)}:SetPoint(): Unknown region point`);
    let relativeTo: Region | undefined = self.parent;
    let next = 3;
    const third = vm.type(3);
    if (third === LuaType.String || third === LuaType.Table) {
      const resolved = third === LuaType.String ? regionNamed(self, vm.toString(3) ?? "") : runtime.objectAt(3);
      if (!(resolved instanceof Region)) return vm.raise(`${nameOf(self)}:SetPoint(): Couldn't find region named '${vm.toString(3) ?? "(null)"}'`);
      relativeTo = resolved;
      next = 4;
    } else if (third === LuaType.Nil) {
      relativeTo = undefined;
      next = 4;
    }
    if (relativeTo === self) return vm.raise(`${nameOf(self)}:SetPoint(): trying to anchor to itself`);
    if (relativeTo && dependsOn(relativeTo, self)) return vm.raise(`${nameOf(self)}:SetPoint(): ${nameOf(relativeTo)} is dependent on this`);
    let relativePoint = at;
    if (vm.type(next) === LuaType.String) {
      relativePoint = point(vm.toString(next)) ?? vm.raise(`${nameOf(self)}:SetPoint(): Unknown region point`);
      next++;
    }
    const pair = vm.type(next) === LuaType.Number && vm.type(next + 1) === LuaType.Number;
    const x = pair ? vm.toNumber(next)! : 0;
    const y = pair ? vm.toNumber(next + 1)! : 0;
    self.anchors = self.anchors.filter((anchor) => anchor.point !== at);
    self.anchors.push({ point: at, relativeTo, relativePoint, x, y });
    return none;
  });
  def<Region>("Region", "SetAllPoints", (self, vm) => {
    const resolved = vm.isNoneOrNil(2) ? self.parent : runtime.resolveObject(2);
    const relativeTo = resolved instanceof Region ? resolved : self.parent;
    self.anchors = [
      { point: "TOPLEFT", relativeTo, relativePoint: "TOPLEFT", x: 0, y: 0 },
      { point: "BOTTOMRIGHT", relativeTo, relativePoint: "BOTTOMRIGHT", x: 0, y: 0 },
    ];
    return none;
  });
  def<Region>("Region", "GetNumPoints", (self, vm) => { vm.pushNumber(self.anchors.length); return 1; });
  def<Region>("Region", "GetPoint", (self, vm) => {
    const anchor = self.anchors[(vm.toNumber(2) ?? 1) - 1];
    if (!anchor) return 0;
    vm.pushString(anchor.point);
    runtime.pushObject(anchor.relativeTo);
    vm.pushString(anchor.relativePoint);
    vm.pushNumber(anchor.x);
    vm.pushNumber(anchor.y);
    return 5;
  });
  def<Region>("Region", "IsProtected", (_self, vm) => { vm.pushBoolean(false); return 1; });
  def<Region>("Region", "CanChangeProtectedState", (_self, vm) => { vm.pushBoolean(true); return 1; });
  // IsMouseOver([top, bottom, left, right]) (Wow.exe 0x49e100, 0x488570): whether the pointer is
  // inside the region's rectangle with each edge moved by its offset (default 0), strictly inside;
  // false for a region not placed. The pointer is taken in the region's scale (cursor / effective
  // scale, as GetLeft and the rest answer).
  def<Region>("Region", "IsMouseOver", (self, vm) => {
    const offset = (index: number) => (vm.type(index) === LuaType.Number ? vm.toNumber(index)! : 0);
    const rect = layout()?.rect(self);
    const cursor = runtime.cursor();
    if (!rect || !cursor) { vm.pushBoolean(false); return 1; }
    const scale = self instanceof Frame ? self.effectiveScale() : self.parent?.effectiveScale() ?? 1;
    const x = cursor.x / scale, y = cursor.y / scale;
    vm.pushBoolean(rect.left + offset(4) < x && x < rect.left + rect.width + offset(5) &&
      rect.bottom + offset(3) < y && y < rect.bottom + rect.height + offset(2));
    return 1;
  });

  // ---------------------------------------------------------------- LayeredRegion (Texture, FontString)
  def<Texture | FontString>("LayeredRegion", "SetDrawLayer", (self, vm) => {
    const layer = vm.argString(2).toUpperCase();
    if ((DRAW_LAYERS as readonly string[]).includes(layer)) self.layer = layer as DrawLayer;
    return none;
  });
  def<Texture | FontString>("LayeredRegion", "GetDrawLayer", (self, vm) => { vm.pushString(self.layer); return 1; });
  // SetVertexColor(r, g, b[, a]) (0x48c1c0, 0x48cf30): without a the alpha stays.
  def<Texture | FontString>("LayeredRegion", "SetVertexColor", (self, vm) => {
    const keep = vm.isNoneOrNil(5);
    if (self instanceof Texture) {
      const color = readColor(vm, 2);
      self.vertexColor = keep ? { ...color, a: self.vertexColor.a } : color;
    } else {
      const color = readColor(vm, 2);
      self.font.props.color = keep ? { ...color, a: self.font.resolve("color")?.a ?? 1 } : color;
    }
    return none;
  });
  def<Texture | FontString>("LayeredRegion", "SetParent", (self, vm) => {
    const parent = runtime.resolveObject(2);
    if (!(parent instanceof Frame)) return vm.raise("SetParent: a frame is required");
    if (self.parent) self.parent.regions.splice(self.parent.regions.indexOf(self), 1);
    self.parent = parent;
    parent.regions.push(self);
    return none;
  });

  // ---------------------------------------------------------------- Texture
  // SetTexture(path | r, g, b[, a]) (Wow.exe 0x48c6f0) answers 1. Not built: nil for a file that
  // cannot be loaded (the files come later from the gateway).
  def<Texture>("Texture", "SetTexture", (self, vm) => { setTextureFromArgs(runtime, self, vm, 2); vm.pushNumber(1); return 1; });
  def<Texture>("Texture", "GetTexture", (self, vm) => { vm.push(self.file ?? (self.solid ? "SolidTexture" : undefined)); return 1; });
  // SetTexCoord (0x48e170): exactly 4 (left, right, top, bottom) or 8 (UL, LL, UR, LR) numbers, each
  // within ±10000 (0x9ea4cc, 0x9ea4c8), else "TexCoord out of range"; any other count a usage error.
  def<Texture>("Texture", "SetTexCoord", (self, vm) => {
    const count = vm.top() - 1;
    if (count !== 4 && count !== 8) {
      return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:SetTexCoord(minX, maxX, minY, maxY) or SetTexCoord(ULx, ULy, LLx, LLy, URx, URy, LRx, LRy)`);
    }
    const values = Array.from({ length: count }, (_, i) => vm.toNumber(i + 2) ?? 0);
    if (values.some((v) => !(v >= -10000 && v <= 10000))) return vm.raise("TexCoord out of range");
    if (count === 8) self.texCoord = values;
    else {
      const [left, right, top, bottom] = values as [number, number, number, number];
      self.texCoord = [left, top, left, bottom, right, top, right, bottom];
    }
    return none;
  });
  def<Texture>("Texture", "GetTexCoord", (self, vm) => { for (const value of self.texCoord) vm.pushNumber(value); return 8; });
  def<Texture>("Texture", "GetVertexColor", (self, vm) => pushColor(vm, self.vertexColor));
  def<Texture>("Texture", "SetBlendMode", (self, vm) => { self.blendMode = vm.argString(2).toUpperCase(); return none; });
  def<Texture>("Texture", "GetBlendMode", (self, vm) => { vm.pushString(self.blendMode); return 1; });
  def<Texture>("Texture", "SetDesaturated", (self, vm) => { self.desaturated = vm.toBoolean(2); vm.pushBoolean(true); return 1; });
  def<Texture>("Texture", "IsDesaturated", (self, vm) => { vm.pushBoolean(self.desaturated); return 1; });
  def<Texture>("Texture", "SetGradient", (self, vm) => {
    self.gradient = { orientation: vm.argString(2), min: readColor(vm, 3), max: { ...readColor(vm, 6), a: 1 } };
    self.gradient.min.a = 1;
    return none;
  });
  def<Texture>("Texture", "SetGradientAlpha", (self, vm) => {
    self.gradient = { orientation: vm.argString(2), min: readColor(vm, 3), max: readColor(vm, 7) };
    return none;
  });
  def<Texture>("Texture", "SetNonBlocking", () => none);

  // ---------------------------------------------------------------- FontInstance
  // SetFontObject(font or "font" or nil) (Wow.exe 0x48d380; fonts, message frames, SimpleHTML and edit
  // boxes 0x4a3790): a Font object, a font by name, or nil (none at all is the usage error). A font
  // or frame may not inherit, through the fonts' chain, from its own font.
  def("FontInstance", "SetFontObject", (self, vm) => {
    const name = self.name ?? "<unnamed>";
    let font: FontObject | undefined;
    const type = vm.type(2);
    if (type === LuaType.Table) {
      const object = runtime.objectAt(2);
      if (!object) return vm.raise(`${name}:SetFontObject(): Couldn't find 'this' in font object`);
      if (!(object instanceof FontObject)) return vm.raise(`${name}:SetFontObject(): Wrong object type, expected font`);
      font = object;
    } else if (type === LuaType.String) {
      vm.getGlobal(vm.toString(2) ?? "");
      const object = runtime.objectAt(-1);
      vm.pop(1);
      if (!(object instanceof FontObject)) return vm.raise(`${name}:SetFontObject(): Couldn't find font named ${vm.toString(2)}`);
      font = object;
    } else if (type !== LuaType.Nil) return vm.raise(`Usage: ${name}:SetFontObject(font or "font" or nil)`);
    const own = fontOf(runtime, self);
    if (!(self instanceof FontString)) {
      for (let each = font; each; each = each.parentFont) {
        if (each === own) return vm.raise(`${name}:SetFontObject(): Can't create a font object loop`);
      }
    }
    own.parentFont = font;
    return none;
  });
  def("FontInstance", "GetFontObject", (self, vm) => {
    const parent = fontOf(runtime, self).parentFont;
    runtime.pushObject(parent?.ref !== undefined && parent.ref >= 0 ? parent : undefined);
    void vm;
    return 1;
  });
  def("FontInstance", "SetFont", (self, vm) => {
    const font = fontOf(runtime, self);
    font.props.file = vm.argString(2);
    font.props.height = vm.argNumber(3);
    font.props.flags = vm.optString(4) ?? "";
    vm.pushBoolean(true);
    return 1;
  });
  def("FontInstance", "GetFont", (self, vm) => {
    const font = fontOf(runtime, self);
    vm.push(font.resolve("file")); vm.push(font.resolve("height")); vm.push(font.resolve("flags") ?? "");
    return 3;
  });
  // SetTextColor(r, g, b[, a]) of fonts, message frames, SimpleHTML and edit boxes (Wow.exe 0x48d970,
  // 0x4a4500, 0x9729e0, 0x973f00, 0x974b90, 0x975490): the colour reader 0x960420 (bytes, readColor).
  def("FontInstance", "SetTextColor", (self, vm) => { fontOf(runtime, self).props.color = readColor(vm, 2); return none; });
  def("FontInstance", "GetTextColor", (self, vm) => pushColor(vm, fontOf(runtime, self).resolve("color")));
  def("FontInstance", "SetShadowColor", (self, vm) => { fontOf(runtime, self).props.shadowColor = readColor(vm, 2); return none; });
  def("FontInstance", "GetShadowColor", (self, vm) => pushColor(vm, fontOf(runtime, self).resolve("shadowColor") ?? { r: 0, g: 0, b: 0, a: 0 }));
  def("FontInstance", "SetShadowOffset", (self, vm) => { fontOf(runtime, self).props.shadowOffset = { x: vm.argNumber(2), y: vm.argNumber(3) }; return none; });
  def("FontInstance", "GetShadowOffset", (self, vm) => {
    const offset = fontOf(runtime, self).resolve("shadowOffset") ?? { x: 0, y: 0 };
    vm.pushNumber(offset.x); vm.pushNumber(offset.y);
    return 2;
  });
  def("FontInstance", "SetJustifyH", (self, vm) => { fontOf(runtime, self).props.justifyH = vm.argString(2).toUpperCase(); return none; });
  def("FontInstance", "GetJustifyH", (self, vm) => { vm.pushString(fontOf(runtime, self).resolve("justifyH") ?? "CENTER"); return 1; });
  def("FontInstance", "SetJustifyV", (self, vm) => { fontOf(runtime, self).props.justifyV = vm.argString(2).toUpperCase(); return none; });
  def("FontInstance", "GetJustifyV", (self, vm) => { vm.pushString(fontOf(runtime, self).resolve("justifyV") ?? "MIDDLE"); return 1; });
  def("FontInstance", "SetSpacing", (self, vm) => { fontOf(runtime, self).props.spacing = vm.argNumber(2); return none; });
  def("FontInstance", "GetSpacing", (self, vm) => { vm.pushNumber(fontOf(runtime, self).resolve("spacing") ?? 0); return 1; });
  def<FontObject>("Font", "CopyFontObject", (self) => {
    const source = runtime.resolveObject(2);
    if (source instanceof FontObject) { Object.assign(self.props, source.props); self.parentFont = source.parentFont; }
    return none;
  });
  def<FontObject>("Font", "SetAlpha", (self, vm) => { const color = self.resolve("color") ?? { r: 1, g: 1, b: 1, a: 1 }; self.props.color = { ...color, a: vm.argNumber(2) }; return none; });
  def<FontObject>("Font", "GetAlpha", (self, vm) => { vm.pushNumber(self.resolve("color")?.a ?? 1); return 1; });

  // ---------------------------------------------------------------- FontString
  // SetText(text) (0x48d780): nil clears; GetText (0x48d730) answers nil for no text.
  // SetText and SetFormattedText of a font string (Wow.exe 0x48d780, 0x48d800) need its font: without
  // one (no SetFont, no font object with a file) they raise "Font not set" and change nothing.
  const needFont = (self: FontString, vm: Lua, method: string) => {
    if (!self.font.resolve("file")) vm.raise(`${self.name ?? "<unnamed>"}:${method}(): Font not set`);
  };
  def<FontString>("FontString", "SetText", (self, vm) => { needFont(self, vm, "SetText"); self.text = vm.toString(2) ?? ""; return none; });
  // SetAlphaGradient(start, length): the quest text's fade-in, character by character (QuestInfo.lua
  // grows `start` each frame). Answers true while characters are still hidden; a length of 0 shows all.
  def<FontString>("FontString", "SetAlphaGradient", (self, vm) => {
    const start = Math.max(0, vm.toNumber(2) ?? 0);
    const length = Math.max(0, vm.toNumber(3) ?? 0);
    self.alphaGradient = length > 0 ? { start, length } : undefined;
    const characters = [...self.text.replace(/\|c[0-9a-fA-F]{8}|\|r/g, "")].length;
    vm.push(length > 0 && start < characters ? 1 : undefined);
    return 1;
  });
  def<FontString>("FontString", "GetText", (self, vm) => { vm.push(self.text === "" ? undefined : self.text); return 1; });
  def<FontString>("FontString", "SetFormattedText", (self, vm) => { needFont(self, vm, "SetFormattedText"); self.text = luaFormat(vm, 2); return none; });
  def<FontString>("FontString", "GetStringWidth", (self, vm) => { vm.pushNumber(layout()?.stringWidth(self) ?? 0); return 1; });
  def<FontString>("FontString", "GetStringHeight", (self, vm) => { vm.pushNumber(layout()?.stringHeight(self) ?? 0); return 1; });
  def<FontString>("FontString", "SetNonSpaceWrap", (self, vm) => { self.nonSpaceWrap = vm.toBoolean(2); return none; });
  def<FontString>("FontString", "CanNonSpaceWrap", (self, vm) => { vm.pushBoolean(self.nonSpaceWrap); return 1; });
  def<FontString>("FontString", "SetWordWrap", (self, vm) => { self.wordWrap = vm.toBoolean(2); return none; });
  def<FontString>("FontString", "CanWordWrap", (self, vm) => { vm.pushBoolean(self.wordWrap); return 1; });
  def<FontString>("FontString", "SetTextHeight", (self, vm) => { self.font.props.height = vm.argNumber(2); return none; });

  // ---------------------------------------------------------------- Frame
  def<Frame>("Frame", "SetParent", (self, vm) => {
    const parent = vm.isNoneOrNil(2) ? undefined : runtime.resolveObject(2);
    runtime.setParent(self, parent instanceof Frame ? parent : undefined);
    return none;
  });
  // SetScript("type", function | nil) (0x49ec80): anything else as the handler is a usage error. Not
  // built: the error for a script type the object does not have.
  def<ScriptObject>("ScriptObject", "SetScript", (self, vm) => {
    const handler = vm.toString(2);
    if (handler === undefined || (vm.type(3) !== LuaType.Function && !vm.isNoneOrNil(3))) {
      return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:SetScript("type", function)`);
    }
    if (vm.type(3) === LuaType.Function) {
      vm.pushValue(3);
      runtime.setScript(self, handler, vm.ref());
    } else runtime.setScript(self, handler, -1);
    return none;
  });
  def<ScriptObject>("ScriptObject", "GetScript", (self, vm) => {
    const ref = self.scripts.get(vm.argString(2));
    if (ref === undefined) vm.pushNil();
    else vm.pushRef(ref);
    return 1;
  });
  def<ScriptObject>("ScriptObject", "HasScript", (_self, vm) => { vm.pushBoolean(true); return 1; });
  // HookScript: the hook runs after the existing handler, with the same arguments.
  def<ScriptObject>("ScriptObject", "HookScript", (self, vm) => {
    const handler = vm.argString(2);
    if (vm.type(3) !== LuaType.Function) return vm.raise("Usage: HookScript(handler, function)");
    const existing = self.scripts.get(handler);
    if (existing === undefined) {
      vm.pushValue(3);
      runtime.setScript(self, handler, vm.ref());
      return none;
    }
    vm.load("local original, hook = ...\nreturn function(...) original(...) hook(...) end", "=HookScript");
    vm.pushRef(existing);
    vm.pushValue(3);
    vm.pcall(2, 1);
    runtime.setScript(self, handler, vm.ref());
    return none;
  });
  // RegisterEvent / UnregisterEvent("event") (0x49efe0, 0x49f060).
  def<Frame>("Frame", "RegisterEvent", (self, vm) => {
    const event = vm.type(2) === LuaType.String || vm.type(2) === LuaType.Number ? vm.toString(2) : undefined;
    if (event === undefined) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:RegisterEvent("event")`);
    runtime.registerEvent(self, event);
    return none;
  });
  def<Frame>("Frame", "UnregisterEvent", (self, vm) => {
    const event = vm.type(2) === LuaType.String || vm.type(2) === LuaType.Number ? vm.toString(2) : undefined;
    if (event === undefined) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:UnregisterEvent("event")`);
    runtime.unregisterEvent(self, event);
    return none;
  });
  def<Frame>("Frame", "UnregisterAllEvents", (self) => { runtime.unregisterAllEvents(self); return none; });
  def<Frame>("Frame", "RegisterAllEvents", (self) => { runtime.registerAllEvents(self); return none; });
  def<Frame>("Frame", "IsEventRegistered", (self, vm) => { vm.pushBoolean(runtime.isEventRegistered(self, vm.argString(2))); return 1; });
  def<Frame>("Frame", "SetFrameStrata", (self, vm) => {
    const strata = vm.argString(2).toUpperCase();
    if ((STRATA as readonly string[]).includes(strata)) self.strata = strata as FrameStrata;
    return none;
  });
  def<Frame>("Frame", "GetFrameStrata", (self, vm) => { vm.pushString(self.strata); return 1; });
  // SetFrameLevel(level) (Wow.exe 0x49e9d0): the level truncated; a negative one is an error.
  def<Frame>("Frame", "SetFrameLevel", (self, vm) => {
    const name = self.name ?? "<unnamed>";
    const value = vm.toNumber(2);
    if (value === undefined) return vm.raise(`Usage: ${name}:SetFrameLevel(level)`);
    const level = Math.trunc(value);
    if (level < 0) return vm.raise(`${name}:SetFrameLevel(): Passed negative frame level: ${level}`);
    runtime.setFrameLevel(self, level);
    return none;
  });
  def<Frame>("Frame", "GetFrameLevel", (self, vm) => { vm.pushNumber(self.level); return 1; });
  def<Frame>("Frame", "SetID", (self, vm) => { self.id = vm.argNumber(2); return none; });
  def<Frame>("Frame", "GetID", (self, vm) => { vm.pushNumber(self.id); return 1; });
  def<Frame>("Frame", "GetChildren", (self) => { for (const child of self.children) runtime.pushObject(child); return self.children.length; });
  def<Frame>("Frame", "GetNumChildren", (self, vm) => { vm.pushNumber(self.children.length); return 1; });
  def<Frame>("Frame", "GetRegions", (self) => { for (const region of self.regions) runtime.pushObject(region); return self.regions.length; });
  def<Frame>("Frame", "GetNumRegions", (self, vm) => { vm.pushNumber(self.regions.length); return 1; });
  const flag = (setter: string, getter: string, key: "mouseEnabled" | "keyboardEnabled" | "mouseWheelEnabled" | "movable" | "toplevel" | "clampedToScreen") => {
    def<Frame>("Frame", setter, (self, vm) => { self[key] = vm.isNoneOrNil(2) ? setter.startsWith("Enable") : vm.toBoolean(2); return none; });
    def<Frame>("Frame", getter, (self, vm) => { vm.pushBoolean(self[key]); return 1; });
  };
  flag("EnableMouse", "IsMouseEnabled", "mouseEnabled");
  flag("EnableKeyboard", "IsKeyboardEnabled", "keyboardEnabled");
  flag("EnableMouseWheel", "IsMouseWheelEnabled", "mouseWheelEnabled");
  flag("SetMovable", "IsMovable", "movable");
  flag("SetToplevel", "IsToplevel", "toplevel");
  flag("SetClampedToScreen", "IsClampedToScreen", "clampedToScreen");
  def<Frame>("Frame", "SetScale", (self, vm) => { self.scale = vm.argNumber(2); return none; });
  def<Frame>("Frame", "GetScale", (self, vm) => { vm.pushNumber(self.scale); return 1; });
  def<Frame>("Frame", "GetEffectiveScale", (self, vm) => { vm.pushNumber(self.effectiveScale()); return 1; });
  def<Frame>("Frame", "Raise", (self) => { runtime.raise(self); return none; });
  // Lower does nothing in the client (0x7652a0 is `xor eax, eax; ret 4`, benilla toplevel.rs).
  def<Frame>("Frame", "Lower", () => none);
  // AllowAttributeChanges (0x49f210): out of combat lockdown it lets a protected frame's attributes
  // change (0x48ecf0(1)); attributes are never locked here, so it only answers.
  def<Frame>("Frame", "AllowAttributeChanges", () => none);
  // Moving, sizing and dragging (frameMoving.ts): StartMoving 0x4a0a40, StartSizing 0x4a0b10,
  // StopMovingOrSizing 0x4a0c20, SetUserPlaced 0x4a0c70 / IsUserPlaced 0x4a0d00, SetResizable 0x4a0980
  // / IsResizable 0x4a09d0, SetMinResize 0x4a0520 / GetMinResize 0x4a0480, SetMaxResize 0x4a06e0 /
  // GetMaxResize 0x4a0640, RegisterForDrag 0x4a0e20.
  const unnamed = (self: Frame) => self.name ?? "<unnamed>";
  const ownRect = (self: Frame) => layout()?.rect(self);
  def<Frame>("Frame", "StartMoving", (self, vm) => {
    if (!self.movable) return vm.raise(`Frame ${unnamed(self)} is not movable`);
    startMoving(runtime, self, "MOVE", ownRect(self));
    return none;
  });
  def<Frame>("Frame", "StartSizing", (self, vm) => {
    if (!self.state.get("resizable")) return vm.raise(`Frame ${unnamed(self)} is not resizable`);
    startMoving(runtime, self, point(vm.toString(2)) ?? "BOTTOMRIGHT", ownRect(self));
    return none;
  });
  def<Frame>("Frame", "StopMovingOrSizing", (self) => { stopMoving(runtime, self); return none; });
  def<Frame>("Frame", "SetUserPlaced", (self, vm) => {
    if (!self.movable && !self.state.get("resizable")) return vm.raise(`Frame ${unnamed(self)} is not movable or resizable`);
    self.state.set("userPlaced", clientBoolean(vm, 2, true));
    return none;
  });
  def<Frame>("Frame", "IsUserPlaced", (self, vm) => { vm.pushBoolean(Boolean(self.state.get("userPlaced"))); return 1; });
  def<Frame>("Frame", "SetResizable", (self, vm) => { self.state.set("resizable", clientBoolean(vm, 2, true)); return none; });
  def<Frame>("Frame", "IsResizable", (self, vm) => { vm.pushBoolean(Boolean(self.state.get("resizable"))); return 1; });
  for (const [setter, getter, key] of [["SetMinResize", "GetMinResize", "minResize"], ["SetMaxResize", "GetMaxResize", "maxResize"]] as const) {
    def<Frame>("Frame", setter, (self, vm) => {
      const width = vm.toNumber(2), height = vm.toNumber(3);
      if (width === undefined || height === undefined) return vm.raise(`Usage: ${unnamed(self)}:${setter}(${key === "minResize" ? "minWidth, minHeight" : "maxWidth, maxHeight"})`);
      self.state.set(key, { x: width, y: height });
      return none;
    });
    def<Frame>("Frame", getter, (self, vm) => {
      const size = (self.state.get(key) as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
      vm.pushNumber(size.x); vm.pushNumber(size.y);
      return 2;
    });
  }
  def<Frame>("Frame", "RegisterForDrag", (self, vm) => {
    const buttons = new Set<string>();
    for (let i = 2; vm.type(i) === LuaType.String; i++) buttons.add(vm.toString(i)!);
    self.state.set("dragButtons", buttons);
    return none;
  });
  def<Frame>("Frame", "SetHitRectInsets", (self, vm) => {
    self.hitRectInsets = { left: vm.argNumber(2), right: vm.argNumber(3), top: vm.argNumber(4), bottom: vm.argNumber(5) };
    return none;
  });
  def<Frame>("Frame", "GetHitRectInsets", (self, vm) => {
    const insets = self.hitRectInsets;
    vm.pushNumber(insets.left); vm.pushNumber(insets.right); vm.pushNumber(insets.top); vm.pushNumber(insets.bottom);
    return 4;
  });
  def<Frame>("Frame", "SetAttribute", (self, vm) => {
    const name = vm.argString(2);
    vm.setTop(3);
    runtime.setAttributeFromStack(self, name);
    return none;
  });
  // GetAttribute(name), or with exactly three arguments and a string name the modified attribute
  // (prefix, name, suffix); a prefix or suffix that is not a string reads as empty.
  def<Frame>("Frame", "GetAttribute", (self, vm) => {
    if (vm.top() === 4 && vm.type(3) === LuaType.String) {
      const text = (index: number) => (vm.type(index) === LuaType.String ? vm.toString(index) ?? "" : "");
      runtime.pushModifiedAttribute(self, text(2), vm.toString(3) ?? "", text(4));
      return 1;
    }
    runtime.pushAttribute(self, vm.argString(2));
    return 1;
  });
  def<Frame>("Frame", "SetBackdrop", (self, vm) => {
    if (vm.type(2) !== LuaType.Table) { self.backdrop = undefined; return none; }
    const field = (name: string) => { vm.getField(2, name); const index = vm.top(); return index; };
    const read = (name: string): string | undefined => { field(name); const v = vm.toString(-1); vm.pop(1); return v; };
    const number = (name: string): number => { field(name); const v = vm.toNumber(-1) ?? 0; vm.pop(1); return v; };
    const bool = (name: string): boolean => { field(name); const v = vm.toBoolean(-1); vm.pop(1); return v; };
    const insets = { left: 0, right: 0, top: 0, bottom: 0 };
    vm.getField(2, "insets");
    if (vm.type(-1) === LuaType.Table) {
      for (const side of ["left", "right", "top", "bottom"] as const) { vm.getField(-1, side); insets[side] = vm.toNumber(-1) ?? 0; vm.pop(1); }
    }
    vm.pop(1);
    const backdrop: Backdrop = {
      bgFile: read("bgFile"), edgeFile: read("edgeFile"), tile: bool("tile"), tileSize: number("tileSize"), edgeSize: number("edgeSize"),
      insets, color: { r: 1, g: 1, b: 1, a: 1 }, borderColor: { r: 1, g: 1, b: 1, a: 1 },
    };
    self.backdrop = backdrop;
    return none;
  });
  def<Frame>("Frame", "SetBackdropColor", (self, vm) => { if (self.backdrop) self.backdrop.color = readColor(vm, 2); return none; });
  def<Frame>("Frame", "GetBackdropColor", (self, vm) => pushColor(vm, self.backdrop?.color));
  // SetBackdropBorderColor (0x4a1bd0): the colour reader 0x960420; nothing without a backdrop.
  def<Frame>("Frame", "SetBackdropBorderColor", (self, vm) => { if (self.backdrop) self.backdrop.borderColor = readColor(vm, 2); return none; });
  def<Frame>("Frame", "GetBackdropBorderColor", (self, vm) => pushColor(vm, self.backdrop?.borderColor));
  def<Frame>("Frame", "CreateTexture", (self, vm) => {
    const layer = (vm.optString(3)?.toUpperCase() ?? "ARTWORK") as DrawLayer;
    runtime.pushObject(hooks.createTexture(self, vm.optString(2), layer, vm.optString(4)));
    return 1;
  });
  def<Frame>("Frame", "CreateFontString", (self, vm) => {
    const layer = (vm.optString(3)?.toUpperCase() ?? "ARTWORK") as DrawLayer;
    runtime.pushObject(hooks.createFontString(self, vm.optString(2), layer, vm.optString(4)));
    return 1;
  });

  // ---------------------------------------------------------------- Button
  const buttonText = (self: Frame): FontString => {
    let text = self.state.get("fontString") as FontString | undefined;
    if (!text) {
      text = runtime.newFontString(undefined, self);
      text.layer = "OVERLAY"; // above the button's state textures
      text.anchors = [{ point: "CENTER", relativeTo: self, relativePoint: "CENTER", x: 0, y: 0 }];
      text.font.parentFont = self.state.get("normalFont") as FontObject | undefined;
      self.state.set("fontString", text);
    }
    return text;
  };
  // Button SetText and SetFormattedText (0x977960, 0x9779b0): the button's font string's text.
  def<Frame>("Button", "SetText", (self, vm) => { buttonText(self).text = vm.toString(2) ?? ""; return none; });
  // Button:GetText (0x977a10): its font string's text, nil without one or when empty.
  def<Frame>("Button", "GetText", (self, vm) => { vm.push((self.state.get("fontString") as FontString | undefined)?.text || undefined); return 1; });
  def<Frame>("Button", "SetFormattedText", (self, vm) => { buttonText(self).text = luaFormat(vm, 2); return none; });
  def<Frame>("Button", "GetFontString", (self) => { runtime.pushObject(self.state.get("fontString") as FontString | undefined); return 1; });
  def<Frame>("Button", "SetFontString", (self) => {
    const text = runtime.objectAt(2);
    if (text instanceof FontString) self.state.set("fontString", text);
    return none;
  });
  def<Frame>("Button", "GetTextWidth", (self, vm) => {
    const text = self.state.get("fontString") as FontString | undefined;
    vm.pushNumber(text ? layout()?.stringWidth(text) ?? 0 : 0);
    return 1;
  });
  def<Frame>("Button", "GetTextHeight", (self, vm) => {
    const text = self.state.get("fontString") as FontString | undefined;
    vm.pushNumber(text ? layout()?.stringHeight(text) ?? 0 : 0);
    return 1;
  });
  for (const [setter, getter, key] of [
    ["SetNormalFontObject", "GetNormalFontObject", "normalFont"], ["SetTextFontObject", "GetTextFontObject", "normalFont"],
    ["SetHighlightFontObject", "GetHighlightFontObject", "highlightFont"], ["SetDisabledFontObject", "GetDisabledFontObject", "disabledFont"],
  ] as const) {
    def<Frame>("Button", setter, (self) => {
      const font = runtime.resolveObject(2);
      self.state.set(key, font instanceof FontObject ? font : undefined);
      if (key === "normalFont") {
        const text = self.state.get("fontString") as FontString | undefined;
        if (text) text.font.parentFont = font instanceof FontObject ? font : undefined;
      }
      return none;
    });
    def<Frame>("Button", getter, (self) => { runtime.pushObject(self.state.get(key) as FontObject | undefined); return 1; });
  }
  def<Frame>("Button", "Enable", (self) => { self.state.set("disabled", false); return none; });
  def<Frame>("Button", "Disable", (self) => { self.state.set("disabled", true); return none; });
  def<Frame>("Button", "IsEnabled", (self, vm) => { vm.push(self.state.get("disabled") ? undefined : 1); return 1; });
  def<Frame>("Button", "Click", (self, vm) => {
    if (!self.state.get("disabled")) runtime.callScript(self, "OnClick", vm.optString(2) ?? "LeftButton", vm.toBoolean(3));
    return none;
  });
  def<Frame>("Button", "RegisterForClicks", (self, vm) => {
    const names: string[] = [];
    for (let index = 2; vm.type(index) === LuaType.String || vm.type(index) === LuaType.Number; index++) names.push(vm.toString(index) ?? "");
    setClicks(self, names);
    return none;
  });
  def<Frame>("Button", "SetMotionScriptsWhileDisabled", () => none);
  // LockHighlight / UnlockHighlight (0x9782e0, 0x978320): the highlight shown, or following the pointer again.
  def<Frame>("Button", "LockHighlight", (self) => { self.state.set("highlightLocked", true); return none; });
  def<Frame>("Button", "UnlockHighlight", (self) => { self.state.set("highlightLocked", false); return none; });
  def<Frame>("Button", "SetButtonState", (self, vm) => { self.state.set("buttonState", vm.argString(2).toUpperCase()); return none; });
  def<Frame>("Button", "GetButtonState", (self, vm) => { vm.pushString((self.state.get("buttonState") as string | undefined) ?? "NORMAL"); return 1; });
  def<Frame>("Button", "SetPushedTextOffset", (self, vm) => { self.state.set("pushedTextOffset", { x: vm.argNumber(2), y: vm.argNumber(3) }); return none; });
  def<Frame>("Button", "GetPushedTextOffset", (self, vm) => {
    const offset = (self.state.get("pushedTextOffset") as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
    vm.pushNumber(offset.x); vm.pushNumber(offset.y);
    return 2;
  });
  for (const [kind, layer] of [["Normal", "ARTWORK"], ["Pushed", "ARTWORK"], ["Highlight", "HIGHLIGHT"], ["Disabled", "ARTWORK"]] as const) {
    const key = `${kind.toLowerCase()}Texture`;
    def<Frame>("Button", `Set${kind}Texture`, (self, vm) => { setButtonTexture(runtime, self, key, layer, vm); return none; });
    def<Frame>("Button", `Get${kind}Texture`, (self) => { runtime.pushObject(self.state.get(key) as Texture | undefined); return 1; });
  }

  // ---------------------------------------------------------------- CheckButton
  // SetChecked (0x976b40): the flag through 0x815500, checked when no argument is given.
  def<Frame>("CheckButton", "SetChecked", (self, vm) => { self.state.set("checked", clientBoolean(vm, 2, true)); return none; });
  def<Frame>("CheckButton", "GetChecked", (self, vm) => { vm.push(self.state.get("checked") ? 1 : undefined); return 1; });
  for (const kind of ["Checked", "DisabledChecked"] as const) {
    const key = `${kind[0]!.toLowerCase()}${kind.slice(1)}Texture`;
    def<Frame>("CheckButton", `Set${kind}Texture`, (self, vm) => { setButtonTexture(runtime, self, key, "OVERLAY", vm); return none; });
    def<Frame>("CheckButton", `Get${kind}Texture`, (self) => { runtime.pushObject(self.state.get(key) as Texture | undefined); return 1; });
  }

  // ---------------------------------------------------------------- EditBox
  const text = (self: Frame) => (self.state.get("text") as string | undefined) ?? "";
  // What an edit box keeps of a text put in (Wow.exe 0x965960): a numeric box takes digits only and
  // nothing of a text with anything else; then the text is cut, whole characters at a time, to the
  // byte limit (SetMaxBytes(n) and bytes="n" keep n - 1 bytes, 0x9764e0, 0x96755e) and to the letter
  // limit (SetMaxLetters, letters="n", 0x9765d0).
  const encoder = new TextEncoder();
  const kept = (self: Frame, value: string) => {
    if (self.state.get("numeric") && !/^[0-9]*$/.test(value)) return "";
    const bytes = Number(self.state.get("maxBytes") ?? 0) - 1;
    let chars = [...value];
    if (bytes >= 0) {
      let used = 0, count = 0;
      for (const char of chars) { used += encoder.encode(char).length; if (used > bytes) break; count++; }
      chars = chars.slice(0, count);
    }
    const letters = (self.state.get("maxLetters") as number | undefined) ?? 0;
    if (letters > 0) chars = chars.slice(0, letters);
    return chars.join("");
  };
  // EditBox:SetText("text") (0x975e80, 0x966580): a string (or number) only; the same text again
  // changes nothing; else the text is replaced (kept as above), the cursor at its end, OnTextSet runs
  // now (0x9654e0) and OnTextChanged(self, false) in the next frame update.
  def<Frame>("EditBox", "SetText", (self, vm) => {
    if (vm.type(2) !== LuaType.String && vm.type(2) !== LuaType.Number) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:SetText("text")`);
    const given = vm.toString(2) ?? "";
    if (given === text(self)) return none;
    const value = kept(self, given);
    self.state.set("text", value);
    self.state.set("cursor", [...value].length);
    runtime.textChanged(self, false);
    runtime.callScript(self, "OnTextSet");
    return none;
  });
  def<Frame>("EditBox", "GetText", (self, vm) => { vm.pushString(text(self)); return 1; });
  // Insert("text") (0x975e10): a string only (else nothing), put in at the cursor as typed text is
  // (0x965960 with user input): a numeric box refuses it unless all digits, and of the inserted
  // characters only as many stay as the byte and letter limits leave room for; the cursor follows.
  def<Frame>("EditBox", "Insert", (self, vm) => {
    if (vm.type(2) !== LuaType.String && vm.type(2) !== LuaType.Number) return none;
    const inserted = [...(vm.toString(2) ?? "")];
    if (self.state.get("numeric") && !inserted.every((char) => char >= "0" && char <= "9")) return none;
    const chars = [...text(self)];
    const cursor = Math.min(cursorOf(self), chars.length);
    const before = chars.slice(0, cursor), after = chars.slice(cursor);
    let count = inserted.length;
    while (count > 0 && [...kept(self, [...before, ...inserted.slice(0, count), ...after].join(""))].length < before.length + count + after.length) count--;
    if (count === 0) return none;
    self.state.set("text", [...before, ...inserted.slice(0, count), ...after].join(""));
    self.state.set("cursor", cursor + count);
    runtime.textChanged(self, true);
    return none;
  });
  def<Frame>("EditBox", "GetNumber", (self, vm) => { vm.pushNumber(Number(text(self)) || 0); return 1; });
  def<Frame>("EditBox", "SetNumber", (self, vm) => { self.state.set("text", String(vm.argNumber(2))); return none; });
  def<Frame>("EditBox", "GetNumLetters", (self, vm) => { vm.pushNumber([...text(self)].length); return 1; });
  // SetFocus (0x976410 -> 0x965120): the keyboard focus moves to the box.
  def<Frame>("EditBox", "SetFocus", (self) => { runtime.focus(self); return none; });
  def<Frame>("EditBox", "ClearFocus", (self) => { if (runtime.focused === self) runtime.focus(undefined); return none; });
  def<Frame>("EditBox", "HasFocus", (self, vm) => { vm.pushBoolean(runtime.focused === self); return 1; });
  def<Frame>("EditBox", "HighlightText", () => none);
  def<Frame>("EditBox", "SetCursorPosition", (self, vm) => { self.state.set("cursor", vm.argNumber(2)); self.state.set("cursorFromScript", true); return none; });
  // The cursor is kept in characters; GetCursorPosition counts the UTF-8 bytes before it, as Lua's
  // string functions do, GetUTF8CursorPosition the characters.
  const cursorOf = (self: Frame) => (self.state.get("cursor") as number | undefined) ?? 0;
  def<Frame>("EditBox", "GetCursorPosition", (self, vm) => {
    const before = [...((self.state.get("text") as string | undefined) ?? "")].slice(0, cursorOf(self)).join("");
    vm.pushNumber(new TextEncoder().encode(before).length);
    return 1;
  });
  def<Frame>("EditBox", "GetUTF8CursorPosition", (self, vm) => { vm.pushNumber(cursorOf(self)); return 1; });
  for (const [setter, getter, key] of [
    ["SetMaxLetters", "GetMaxLetters", "maxLetters"], ["SetBlinkSpeed", "GetBlinkSpeed", "blinkSpeed"],
  ] as const) {
    def<Frame>("EditBox", setter, (self, vm) => { self.state.set(key, vm.argNumber(2)); return none; });
    def<Frame>("EditBox", getter, (self, vm) => { vm.pushNumber((self.state.get(key) as number | undefined) ?? 0); return 1; });
  }
  for (const [setter, getter, key] of [
    ["SetNumeric", "IsNumeric", "numeric"], ["SetPassword", "IsPassword", "password"], ["SetAutoFocus", "IsAutoFocus", "autoFocus"],
    ["SetMultiLine", "IsMultiLine", "multiLine"], ["SetAltArrowKeyMode", "GetAltArrowKeyMode", "altArrowKeyMode"],
  ] as const) {
    def<Frame>("EditBox", setter, (self, vm) => { self.state.set(key, vm.toBoolean(2)); return none; });
    def<Frame>("EditBox", getter, (self, vm) => { vm.pushBoolean(Boolean(self.state.get(key))); return 1; });
  }
  // The history (editHistory.ts): AddHistoryLine 0x976110, SetHistoryLines 0x976770, GetHistoryLines
  // 0x976720, ClearHistory 0x9761a0.
  def<Frame>("EditBox", "AddHistoryLine", (self, vm) => {
    if (vm.top() !== 2) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:AddHistoryLine("text")`);
    addHistoryLine(self, vm.toString(2) ?? "");
    return none;
  });
  def<Frame>("EditBox", "SetHistoryLines", (self, vm) => {
    const lines = Math.trunc(vm.toNumber(2) ?? 0);
    if (!(lines > 0)) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:SetHistoryLines(numLines)`);
    setHistoryLines(self, lines);
    return none;
  });
  def<Frame>("EditBox", "GetHistoryLines", (self, vm) => { vm.pushNumber(Number(self.state.get("historyLines") ?? 0)); return 1; });
  def<Frame>("EditBox", "ClearHistory", (self) => { clearHistory(self); return none; });
  // FontString:GetFieldSize (0x48bc70): the constant 8191 (the double at 0x9ead70).
  def<FontString>("FontString", "GetFieldSize", (_self, vm) => { vm.pushNumber(8191); return 1; });
  def<Frame>("EditBox", "SetTextInsets", (self, vm) => { self.state.set("textInsets", [2, 3, 4, 5].map((i) => vm.argNumber(i))); return none; });
  def<Frame>("EditBox", "GetTextInsets", (self, vm) => {
    const insets = (self.state.get("textInsets") as number[] | undefined) ?? [0, 0, 0, 0];
    for (const value of insets) vm.pushNumber(value);
    return 4;
  });
  def<Frame>("EditBox", "ToggleInputLanguage", () => none);
  def<Frame>("EditBox", "GetInputLanguage", (_self, vm) => { vm.pushString("ROMAN"); return 1; });

  // ---------------------------------------------------------------- Slider and StatusBar
  for (const type of ["Slider", "StatusBar"]) {
    def<Frame>(type, "SetMinMaxValues", (self, vm) => {
      self.state.set("min", vm.argNumber(2));
      self.state.set("max", vm.argNumber(3));
      return none;
    });
    def<Frame>(type, "GetMinMaxValues", (self, vm) => {
      vm.pushNumber((self.state.get("min") as number | undefined) ?? 0);
      vm.pushNumber((self.state.get("max") as number | undefined) ?? 0);
      return 2;
    });
    def<Frame>(type, "SetValue", (self, vm) => {
      const min = (self.state.get("min") as number | undefined) ?? 0;
      const max = (self.state.get("max") as number | undefined) ?? 0;
      const value = Math.min(Math.max(vm.argNumber(2), min), Math.max(min, max));
      if (self.state.get("value") !== value) {
        self.state.set("value", value);
        runtime.callScript(self, "OnValueChanged", value);
      }
      return none;
    });
    def<Frame>(type, "GetValue", (self, vm) => { vm.pushNumber((self.state.get("value") as number | undefined) ?? 0); return 1; });
    def<Frame>(type, "SetOrientation", (self, vm) => { self.state.set("orientation", vm.argString(2).toUpperCase()); return none; });
    def<Frame>(type, "GetOrientation", (self, vm) => { vm.pushString((self.state.get("orientation") as string | undefined) ?? "HORIZONTAL"); return 1; });
  }
  def<Frame>("Slider", "SetValueStep", (self, vm) => { self.state.set("step", vm.argNumber(2)); return none; });
  def<Frame>("Slider", "GetValueStep", (self, vm) => { vm.pushNumber((self.state.get("step") as number | undefined) ?? 0); return 1; });
  def<Frame>("Slider", "Enable", (self) => { self.state.set("disabled", false); return none; });
  def<Frame>("Slider", "Disable", (self) => { self.state.set("disabled", true); return none; });
  def<Frame>("Slider", "IsEnabled", (self, vm) => { vm.push(self.state.get("disabled") ? undefined : 1); return 1; });
  def<Frame>("Slider", "SetThumbTexture", (self, vm) => { setButtonTexture(runtime, self, "thumbTexture", "ARTWORK", vm); return none; });
  def<Frame>("Slider", "GetThumbTexture", (self) => { runtime.pushObject(self.state.get("thumbTexture") as Texture | undefined); return 1; });
  def<Frame>("StatusBar", "SetStatusBarTexture", (self, vm) => { setButtonTexture(runtime, self, "barTexture", "ARTWORK", vm); return none; });
  def<Frame>("StatusBar", "GetStatusBarTexture", (self) => { runtime.pushObject(self.state.get("barTexture") as Texture | undefined); return 1; });
  def<Frame>("StatusBar", "SetStatusBarColor", (self, vm) => { self.state.set("barColor", readColor(vm, 2)); return none; });

  // ---------------------------------------------------------------- ScrollFrame
  def<Frame>("ScrollFrame", "SetScrollChild", (self) => {
    const child = runtime.objectAt(2);
    if (child instanceof Frame) {
      self.state.set("scrollChild", child);
      runtime.setParent(child, self);
    }
    return none;
  });
  def<Frame>("ScrollFrame", "GetScrollChild", (self) => { runtime.pushObject(self.state.get("scrollChild") as Frame | undefined); return 1; });
  for (const axis of ["Vertical", "Horizontal"] as const) {
    def<Frame>("ScrollFrame", `Set${axis}Scroll`, (self, vm) => { self.state.set(`${axis}Scroll`, vm.argNumber(2)); return none; });
    def<Frame>("ScrollFrame", `Get${axis}Scroll`, (self, vm) => { vm.pushNumber((self.state.get(`${axis}Scroll`) as number | undefined) ?? 0); return 1; });
    def<Frame>("ScrollFrame", `Get${axis}ScrollRange`, (self, vm) => {
      const child = self.state.get("scrollChild") as Frame | undefined;
      const provider = layout();
      const own = provider?.rect(self);
      const inner = child ? provider?.rect(child) : undefined;
      const range = own && inner ? Math.max(0, axis === "Vertical" ? inner.height - own.height : inner.width - own.width) : 0;
      vm.pushNumber(range);
      return 1;
    });
  }
  def<Frame>("ScrollFrame", "UpdateScrollChildRect", () => none);

  // ---------------------------------------------------------------- SimpleHTML
  // SimpleHTML:SetText (0x9750d0): the text, parsed as HTML when it is.
  def<Frame>("SimpleHTML", "SetText", (self, vm) => { setHtml(self, vm.toString(2) ?? ""); return none; });
  def<Frame>("SimpleHTML", "GetText", (self, vm) => { vm.push(self.state.get("text") as string | undefined); return 1; });
  def<Frame>("SimpleHTML", "SetHyperlinkFormat", (self, vm) => { self.state.set("hyperlinkFormat", vm.argString(2)); return none; });
  def<Frame>("SimpleHTML", "GetHyperlinkFormat", (self, vm) => { vm.push(self.state.get("hyperlinkFormat") as string | undefined); return 1; });
  // left, bottom, width, height of the laid-out text.
  def<Frame>("SimpleHTML", "GetBoundsRect", (self, vm) => {
    const blocks = (self.state.get("htmlBlocks") as FontString[] | undefined) ?? [];
    const frame = layout()?.rect(self);
    const first = blocks[0] && layout()?.rect(blocks[0]);
    const last = blocks.at(-1) && layout()?.rect(blocks.at(-1)!);
    if (!frame || !first || !last) {
      for (let index = 0; index < 4; index++) vm.pushNumber(0);
      return 4;
    }
    const top = first.bottom + first.height;
    vm.pushNumber(frame.left);
    vm.pushNumber(last.bottom);
    vm.pushNumber(frame.width);
    vm.pushNumber(top - last.bottom);
    return 4;
  });

  // ---------------------------------------------------------------- Model (see modelFrames.ts)
  for (const name of ["SetSequenceTime", "SetPosition", "SetFacing", "SetModelScale", "AdvanceTime",
    "ReplaceIconTexture", "SetUnit", "SetRotation", "RefreshUnit"]) {
    def<Frame>("Model", name, (self, vm) => { self.state.set(`model.${name}`, vm.toString(2) ?? vm.toNumber(2)); return none; });
  }
  const modelName = (self: Frame) => self.name ?? "<unnamed>";
  def<Frame>("Model", "SetModel", (self, vm) => {
    if (vm.type(2) !== LuaType.String && vm.type(2) !== LuaType.Number) return vm.raise(`Usage: ${modelName(self)}:SetModel("file")`);
    setModelFile(self, vm.toString(2));
    return none;
  });
  def<Frame>("Model", "ClearModel", (self) => { setModelFile(self, undefined); return none; });
  def<Frame>("Model", "SetCamera", (self, vm) => {
    const index = vm.toNumber(2);
    if (index === undefined) return vm.raise(`Usage: ${modelName(self)}:SetCamera(index)`);
    modelState(self).camera = Math.round(index);
    return none;
  });
  def<Frame>("Model", "SetSequence", (self, vm) => {
    const id = vm.toNumber(2);
    if (id === undefined) return vm.raise(`Usage: ${modelName(self)}:SetSequence(sequence)`);
    const sequence = Math.round(id) >>> 0;
    if (sequence > 0x1f9) return vm.raise(`Error: ${modelName(self)}:SetSequence(sequence) exceeds valid range of 0 - ${0x1fa}`);
    const state = modelState(self);
    if (state.path) { state.sequence = sequence; state.since = performance.now(); }
    return none;
  });
  def<Frame>("Model", "SetFogColor", (self, vm) => {
    const { r, g, b } = readColor(vm, 2);
    const fog = modelState(self).fog;
    fog.on = true;
    fog.color = [r, g, b];
    return none;
  });
  def<Frame>("Model", "ClearFog", (self) => { modelState(self).fog.on = false; return none; });
  for (const [name, key] of [["SetFogNear", "near"], ["SetFogFar", "far"]] as const) {
    def<Frame>("Model", name, (self, vm) => {
      const value = vm.toNumber(2);
      if (value === undefined) return vm.raise(`Usage: ${modelName(self)}:${name}(value)`);
      modelState(self).fog[key] = value;
      return none;
    });
  }
  def<Frame>("Model", "SetGlow", (self, vm) => { modelState(self).glow = vm.toNumber(2) ?? 0; return none; });
  def<Frame>("Model", "SetLight", (self, vm) => {
    const light = readLight(vm, 2);
    if (!light) return vm.raise(`Usage: ${modelName(self)}:SetLight(enabled[, omni, dirX, dirY, dirZ, ambIntensity[, ambR, ambG, ambB], dirIntensity[, dirR, dirG, dirB]])`);
    modelState(self).light = light;
    return none;
  });
  def<Frame>("ModelFFX", "ResetLights", (self) => { modelState(self).sets.clear(); return none; });
  for (const [name, set] of [["AddLight", "background"], ["AddCharacterLight", "character"], ["AddPetLight", "pet"]] as [string, LightSet][]) {
    def<Frame>("ModelFFX", name, (self, vm) => {
      const index = vm.toNumber(2) !== undefined && Math.trunc(vm.toNumber(2)!) !== 0 ? 1 : 0;
      const light = readLight(vm, 3);
      if (!light) return vm.raise(`Usage: ${modelName(self)}:${name}(index, enabled[, omni, dirX, dirY, dirZ, ambIntensity[, ambR, ambG, ambB], dirIntensity[, dirR, dirG, dirB]])`);
      if (light.enabled) addLight(modelState(self), set, index, light);
      return none;
    });
  }
  def<Frame>("Model", "GetFacing", (self, vm) => { vm.pushNumber(Number(self.state.get("model.SetFacing") ?? 0)); return 1; });
  def<Frame>("Model", "GetModelScale", (self, vm) => { vm.pushNumber(Number(self.state.get("model.SetModelScale") ?? 1)); return 1; });
  def<Frame>("Model", "GetPosition", (_self, vm) => { vm.pushNumber(0); vm.pushNumber(0); vm.pushNumber(0); return 3; });

  // ---------------------------------------------------------------- MovieFrame (no movie playback in Milestone 1)
  def<Frame>("MovieFrame", "StartMovie", (_self, vm) => { vm.pushBoolean(false); return 1; });
  def<Frame>("MovieFrame", "StopMovie", () => none);
  def<Frame>("MovieFrame", "EnableSubtitles", () => none);

  // ---------------------------------------------------------------- odds and ends
  def<Frame>("Frame", "SetClampRectInsets", (self, vm) => {
    self.state.set("clampRectInsets", [vm.toNumber(2) ?? 0, vm.toNumber(3) ?? 0, vm.toNumber(4) ?? 0, vm.toNumber(5) ?? 0]);
    return none;
  });
  def<Frame>("Frame", "GetClampRectInsets", (self, vm) => {
    for (const value of (self.state.get("clampRectInsets") as number[] | undefined) ?? [0, 0, 0, 0]) vm.pushNumber(value);
    return 4;
  });
  // Depth (3D stereo) settings of a frame: there is no stereo rendering in the browser.
  def<Frame>("Frame", "IgnoreDepth", (self, vm) => { self.state.set("ignoreDepth", vm.toBoolean(2)); return none; });
  def<Frame>("Frame", "IsIgnoringDepth", (self, vm) => { vm.pushBoolean(Boolean(self.state.get("ignoreDepth"))); return 1; });
  // SetMaxBytes(max) (0x9764e0) keeps max - 1 bytes, none for max <= 0; GetMaxBytes (0x976580) answers
  // the limit + 1, so 0 when there is none.
  def<Frame>("EditBox", "SetMaxBytes", (self, vm) => {
    if (vm.top() !== 2) return vm.raise(`Usage: ${self.name ?? "<unnamed>"}:SetMaxBytes(max)`);
    self.state.set("maxBytes", Math.max(0, Math.trunc(vm.toNumber(2) ?? 0)));
    return none;
  });
  def<Frame>("EditBox", "GetMaxBytes", (self, vm) => { vm.pushNumber(Number(self.state.get("maxBytes") ?? 0)); return 1; });
  // The minimap's drawing (Milestone 2): its textures and sizes are kept.
  for (const name of ["SetPlayerTexture", "SetPlayerTextureHeight", "SetPlayerTextureWidth", "SetBlipTexture",
    "SetIconTexture", "SetMaskTexture", "SetPOIArrowTexture", "SetCorpsePOIArrowTexture", "SetStaticPOIArrowTexture",
    "SetArrowModel", "SetPlayerModel"]) {
    def<Frame>("Minimap", name, (self, vm) => { self.state.set(`minimap.${name}`, vm.toString(2) ?? vm.toNumber(2)); return none; });
  }
  def<Frame>("Minimap", "SetZoom", (self, vm) => { self.state.set("minimap.zoom", vm.toNumber(2) ?? 0); return none; });
  def<Frame>("Minimap", "GetZoom", (self, vm) => { vm.pushNumber(Number(self.state.get("minimap.zoom") ?? 0)); return 1; });
  // Six zoom steps (Minimap.lua's buttons stop at GetZoomLevels() - 1); the count is not yet checked against the native client.
  def<Frame>("Minimap", "GetZoomLevels", (_self, vm) => { vm.pushNumber(6); return 1; });
  def<Frame>("Minimap", "GetPingPosition", (_self, vm) => { vm.pushNumber(0); vm.pushNumber(0); return 2; });
  def<Frame>("Minimap", "PingLocation", () => none);
  // QuestPOIFrame and ColorSelect drawing parts, kept as state.
  def<Frame>("QuestPOIFrame", "SetFillTexture", (self, vm) => { self.state.set("fillTexture", vm.toString(2)); return none; });
  def<Frame>("QuestPOIFrame", "SetBorderTexture", (self, vm) => { self.state.set("borderTexture", vm.toString(2)); return none; });
  def<Frame>("QuestPOIFrame", "SetFillAlpha", (self, vm) => { self.state.set("fillAlpha", vm.toNumber(2)); return none; });
  def<Frame>("QuestPOIFrame", "SetBorderAlpha", (self, vm) => { self.state.set("borderAlpha", vm.toNumber(2)); return none; });
  def<Frame>("QuestPOIFrame", "SetBorderScalar", (self, vm) => { self.state.set("borderScalar", vm.toNumber(2)); return none; });
  def<Frame>("QuestPOIFrame", "DrawQuestBlob", () => none);
  def<Frame>("QuestPOIFrame", "DrawNone", () => none);
  def<Frame>("QuestPOIFrame", "UpdateMouseOverTooltip", () => none);
  def<Frame>("QuestPOIFrame", "UpdateQuestPOI", () => none);

  installTooltipMethods(runtime, hooks, layout);
  installAnimationMethods(runtime);
  installMessageFrameMethods(runtime, layout);
  installCooldownMethods(runtime);
  installColorSelectMethods(runtime, (texture) => size(texture), (vm, at) => readColor(vm, at));
  runtime.finishMethods();
}
