// ColorSelect (CSimpleColorSelect, Wow.exe 3.3.5a): a colour kept as hue, saturation and value
// (+0x2b0..0x2b8), its wheel and value textures with their thumbs (+0x2a0..0x2ac).
// - SetColorHSV(h, s, v) 0x970f50 / GetColorHSV 0x970fd0: the numbers as given.
// - SetColorRGB(r, g, b) 0x971050: the colour reader (bytes, 0x960420) to HSV (0x984f60): value the
//   largest component, saturation (max - min) / max (0 for black), hue in degrees from the largest
//   component (red, green 120 + .., blue 240 + ..; negative ones + 360), -1 for a grey.
// - GetColorRGB 0x9710d0: HSV to RGB (0x985030: sector round(h / 60 - 0.5), at most 5; saturation
//   at most 1; a grey is its value), as bytes (0x9851a0, round(x * 255)) / 255.
// - After a change (0x96e3d0): the value texture takes the hue at full value as its colour
//   (0x96e030); the wheel thumb's CENTER sits on the wheel's CENTER, moved by -cos(h) and -sin(h)
//   times the wheel's width / 2 times the saturation (0x96e0b0); the value thumb's CENTER on the
//   value texture's BOTTOM, up by the wheel's height times the value (0x96e170, as the client
//   measures it); then OnColorSelect(r, g, b) (0x96dd80).
// - Set...Texture(texture or nil) 0x9708b0 and the others: a texture, or nil to clear.
// Picking a colour with the mouse on the wheel is not built.

import type { Lua } from "../lua/Lua.ts";
import { LuaType } from "../lua/Lua.ts";
import { Texture, type Frame } from "./objects.ts";
import type { UiRuntime } from "./UiRuntime.ts";

interface Hsv { h: number; s: number; v: number }

/** RGB (0..1) to HSV as 0x984f60. */
export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const c = [r, g, b];
  const max = r > g && r > b ? 0 : g > b ? 1 : 2;
  const min = r < g && r < b ? 0 : g < b ? 1 : 2;
  const v = c[max]!;
  const s = v !== 0 ? (c[max]! - c[min]!) / c[max]! : 0;
  if (s === 0) return { h: -1, s, v };
  const span = c[max]! - c[min]!;
  let h = max === 0 ? (g - b) / span : max === 1 ? (b - r) / span + 2 : (r - g) / span + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, v };
}

/** Round half to even, as the FPU's default rounding (ROUND in the decompiled code). */
const roundEven = (x: number) => {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
};

/** HSV to RGB (0..1) as 0x985030. */
export function hsvToRgb({ h, s, v }: Hsv): [number, number, number] {
  if (s === 0) return [v, v, v];
  let hue = h;
  if (hue >= 360) hue -= 360;
  const sector = Math.min(5, roundEven(hue / 60 - 0.5));
  const f = hue / 60 - sector;
  const sat = Math.min(1, s);
  const p = (1 - sat) * v, q = (1 - sat * f) * v, t = (1 - (1 - f) * sat) * v;
  switch (sector) {
    case 0: return [v, t, p];
    case 1: return [q, v, p];
    case 2: return [p, v, t];
    case 3: return [p, q, v];
    case 4: return [t, p, v];
    default: return [v, p, q];
  }
}

/** As bytes and back (0x9851a0, then / 255 with the double at 0x9ece88). */
const asBytes = (rgb: [number, number, number]) => rgb.map((x) => Math.max(0, Math.min(255, roundEven(x * 255))) / 255) as [number, number, number];

/**
 * A texture becomes the wheel (Wow.exe 0x96e6c0: the client's own 128 x 128 image, below) or the
 * value bar (0x96e2a0: a white 8 x 8 image with a vertical gradient from black to white, tinted
 * with the hue by the vertex colour).
 */
export function makeColorSelectTexture(texture: Texture, kind: "colorWheel" | "colorValue"): void {
  texture.generated = kind;
  if (kind === "colorValue") {
    texture.gradient = { orientation: "VERTICAL", min: { r: 0, g: 0, b: 0, a: 1 }, max: { r: 1, g: 1, b: 1, a: 1 } };
  }
}

/**
 * The wheel's pixels (0x96e6c0), RGBA rows top to bottom: row y from 63 down to -64, column x from
 * -64 to 63; inside x^2 + y^2 <= 4096 the hue atan2(y, x) + pi in degrees, saturation sqrt(...) / 64,
 * value 1, opaque; outside transparent black.
 */
export function colorWheelPixels(): Uint8Array {
  const pixels = new Uint8Array(128 * 128 * 4);
  let at = 0;
  for (let y = 63; y > -65; y--) {
    for (let x = -64; x < 64; x++, at += 4) {
      const d = x * x + y * y;
      if (d > 0x1000) continue;
      const h = Math.fround((Math.atan2(y, x) + Math.PI) * 57.29578);
      const rgb = hsvToRgb({ h, s: Math.sqrt(d) * 0.015625, v: 1 });
      for (let c = 0; c < 3; c++) pixels[at + c] = Math.max(0, Math.min(255, roundEven(rgb[c]! * 255)));
      pixels[at + 3] = 255;
    }
  }
  return pixels;
}

const TEXTURES = {
  ColorWheelTexture: "colorWheelTexture", ColorWheelThumbTexture: "colorWheelThumbTexture",
  ColorValueTexture: "colorValueTexture", ColorValueThumbTexture: "colorValueThumbTexture",
} as const;

export function installColorSelectMethods(runtime: UiRuntime, size: (texture: Texture) => { width: number; height: number }, readColor: (vm: Lua, at: number) => { r: number; g: number; b: number }): void {
  const def = (name: string, method: (self: Frame, vm: Lua) => number) =>
    runtime.defineMethod<Frame>("ColorSelect", name, (_rt, self, vm) => method(self, vm));
  const hsvOf = (self: Frame): Hsv => (self.state.get("hsv") as Hsv | undefined) ?? { h: 0, s: 0, v: 0 };
  const texture = (self: Frame, key: string) => self.state.get(key) as Texture | undefined;

  const changed = (self: Frame) => {
    const hsv = hsvOf(self);
    const value = texture(self, "colorValueTexture");
    if (value) {
      const [r, g, b] = asBytes(hsvToRgb({ h: hsv.h, s: hsv.s, v: 1 }));
      value.vertexColor = { r, g, b, a: value.vertexColor.a };
    }
    const wheel = texture(self, "colorWheelTexture");
    const wheelThumb = texture(self, "colorWheelThumbTexture");
    if (wheel && wheelThumb) {
      const radians = hsv.h * (Math.PI / 180);
      const radius = size(wheel).width * 0.5 * hsv.s;
      wheelThumb.anchors = [{ point: "CENTER", relativeTo: wheel, relativePoint: "CENTER", x: -(Math.cos(radians) * radius), y: -(Math.sin(radians) * radius) }];
    }
    const valueThumb = texture(self, "colorValueThumbTexture");
    if (value && valueThumb && wheel) {
      valueThumb.anchors = [{ point: "CENTER", relativeTo: value, relativePoint: "BOTTOM", x: 0, y: size(wheel).height * hsv.v }];
    }
    const [r, g, b] = asBytes(hsvToRgb(hsv));
    runtime.callScript(self, "OnColorSelect", r, g, b);
  };

  def("SetColorHSV", (self, vm) => {
    self.state.set("hsv", { h: vm.toNumber(2) ?? 0, s: vm.toNumber(3) ?? 0, v: vm.toNumber(4) ?? 0 });
    changed(self);
    return 0;
  });
  def("GetColorHSV", (self, vm) => {
    const { h, s, v } = hsvOf(self);
    vm.pushNumber(Math.fround(h)); vm.pushNumber(Math.fround(s)); vm.pushNumber(Math.fround(v));
    return 3;
  });
  def("SetColorRGB", (self, vm) => {
    const { r, g, b } = readColor(vm, 2);
    self.state.set("hsv", rgbToHsv(r, g, b));
    changed(self);
    return 0;
  });
  def("GetColorRGB", (self, vm) => {
    for (const x of asBytes(hsvToRgb(hsvOf(self)))) vm.pushNumber(x);
    return 3;
  });
  for (const [kind, key] of Object.entries(TEXTURES)) {
    def(`Get${kind}`, (self) => { runtime.pushObject(texture(self, key)); return 1; });
    def(`Set${kind}`, (self, vm) => {
      const name = self.name ?? "<unnamed>";
      if (vm.type(2) === LuaType.Nil || vm.type(2) === LuaType.None) { self.state.delete(key); return 0; }
      if (vm.type(2) !== LuaType.Table) return vm.raise(`Usage: ${name}:Set${kind}(texture or nil)`);
      const object = runtime.resolveObject(2);
      if (!object) return vm.raise(`${name}:Set${kind}(): Couldn't find 'this' in texture`);
      if (!(object instanceof Texture)) return vm.raise(`${name}:Set${kind}(): Wrong object type, expected texture`);
      self.state.set(key, object);
      if (key === "colorWheelTexture") makeColorSelectTexture(object, "colorWheel");
      if (key === "colorValueTexture") makeColorSelectTexture(object, "colorValue");
      changed(self);
      return 0;
    });
  }
}
