// The Cooldown widget (3.3.5a): a frame that draws its own sweep. Traced in Onixaz/benilla-wotlk
// (`benilla-ui/src/widget/kinds/cooldown.rs`, `script/cooldown_widget.rs`; factory 0x51a380, method
// table 0xad13a4):
//
// - SetCooldown(start, duration) (seconds; 0x5ece80) restarts the clock and shows the frame.
// - While shown, the dark wedge (black at 160/255 of the frame alpha, ARTWORK) covers the part of the
//   duration still to run, from the sweep point clockwise back to twelve o'clock; the point moves
//   along the square's edge, an eighth of the duration per half side (0x5ec238), not by angle.
// - A forward sweep that completes flashes for a second (Interface\Cooldown\star4.blp, ADD, tinted
//   rgb(80, 160, 255), keyed alpha, turn and size), then the frame hides (0x5ec98a).
// - SetReverse: the dark part is what has run, it holds at the end and never flashes.
// - SetDrawEdge: Interface\Cooldown\edge.blp over the rect (OVERLAY), turned with the sweep.
//
// Not yet compared with the native client on screen.

import type { Lua } from "../lua/Lua.ts";
import type { Frame } from "./objects.ts";
import type { UiRuntime } from "./UiRuntime.ts";

export const COOLDOWN_FLASH_MS = 1000;
export const COOLDOWN_FLASH_RGB = { r: 80 / 255, g: 160 / 255, b: 1 } as const;
export const COOLDOWN_SWIPE_ALPHA = 160 / 255;
export const COOLDOWN_STAR = "Interface\\Cooldown\\star4.blp";
export const COOLDOWN_EDGE = "Interface\\Cooldown\\edge.blp";

// The flash keys, one per sixth of a second, interpolated linearly (0xad1434, 0xc24254, 0xad1418).
const FLASH_ALPHA = [0, 0.5, 1, 0.75, 0.5, 0.25, 0];
const FLASH_ANGLE = [0, -0.1303761, -0.2591814, -Math.PI / 8, -0.5183628, -0.6518805, -Math.PI / 4];
const FLASH_UV_SPAN = [1, 0.6993007, 0.5405405, 0.6289308, 0.7518797, 0.625, 0.8695652];

/** The rim clockwise from twelve o'clock, x right and y down from the top-left corner. */
const RIM: readonly (readonly [number, number])[] = [[0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5], [0, 0], [0.5, 0]];

export interface CooldownState {
  startMs: number;
  durationMs: number;
  elapsedMs: number;
  flashing: boolean;
  reverse: boolean;
  drawEdge: boolean;
  /** A SetCooldown has happened; until then nothing draws. */
  armed: boolean;
}

/** UVs top-left, top-right, bottom-right, bottom-left. */
export type QuadUvs = [[number, number], [number, number], [number, number], [number, number]];

export interface CooldownPaint {
  /** The dark wedge: a fan about the centre over these rim points (unit coordinates, y down). */
  swipe: [number, number][];
  edge: QuadUvs | undefined;
  flash: { uvs: QuadUvs; alpha: number } | undefined;
}

export function newCooldownState(): CooldownState {
  return { startMs: 0, durationMs: 0, elapsedMs: 0, flashing: false, reverse: false, drawEdge: false, armed: false };
}

/** A shown cooldown's per-frame step; true when the flash ended and the frame hides. */
export function stepCooldown(state: CooldownState, nowMs: number): boolean {
  // now − start is unsigned (0x5ec91b): a start in the future counts as done.
  state.elapsedMs = (nowMs - state.startMs) >>> 0;
  if (state.elapsedMs < state.durationMs) return false;
  if (state.flashing) {
    state.flashing = false;
    return true;
  }
  if (state.reverse) state.elapsedMs = state.durationMs - 1;
  else Object.assign(state, { startMs: nowMs, flashing: true, durationMs: COOLDOWN_FLASH_MS, elapsedMs: 0 });
  return false;
}

export function swipeRim(fraction: number, reverse: boolean): [number, number][] {
  const eighths = Math.max(0, fraction * 8);
  const n = Math.min(8, Math.trunc(eighths));
  if (n >= 8) return reverse ? RIM.map(([x, y]) => [x, y]) : [];
  const f = eighths - n;
  const [a, b] = [RIM[n]!, RIM[n + 1]!];
  const point: [number, number] = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  return reverse
    ? [...RIM.slice(0, n + 1).map(([x, y]): [number, number] => [x, y]), point]
    : [point, ...RIM.slice(n + 1).map(([x, y]): [number, number] => [x, y])];
}

export function rotatedUvs(angle: number, span: number): QuadUvs {
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  const corner = (u: number, v: number): [number, number] =>
    [0.5 + span * (cos * (u - 0.5) - sin * (v - 0.5)), 0.5 + span * (sin * (u - 0.5) + cos * (v - 0.5))];
  return [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
}

export function cooldownPaint(state: CooldownState, layoutScale = 1): CooldownPaint | undefined {
  if (!state.armed) return undefined;
  if (state.flashing) {
    if (state.reverse) return undefined;
    const t = state.elapsedMs * 0.006;
    const i = Math.min(5, Math.trunc(t));
    const f = t - i;
    const lerp = (keys: number[]) => keys[i]! + (keys[i + 1]! - keys[i]!) * f;
    return { swipe: [], edge: undefined, flash: { uvs: rotatedUvs(lerp(FLASH_ANGLE), lerp(FLASH_UV_SPAN)), alpha: lerp(FLASH_ALPHA) } };
  }
  const fraction = state.durationMs === 0 ? 1 : state.elapsedMs / state.durationMs;
  return {
    swipe: swipeRim(fraction, state.reverse),
    edge: state.drawEdge ? rotatedUvs(fraction * -2 * Math.PI, layoutScale) : undefined,
    flash: undefined,
  };
}

export function cooldownState(frame: Frame): CooldownState | undefined {
  return frame.state.get("cooldown") as CooldownState | undefined;
}

export function installCooldownMethods(runtime: UiRuntime): void {
  const state = (frame: Frame) => {
    let each = cooldownState(frame);
    if (!each) frame.state.set("cooldown", each = newCooldownState());
    return each;
  };
  const def = (name: string, method: (frame: Frame, vm: Lua) => number) =>
    runtime.defineMethod<Frame>("Cooldown", name, (_rt, self, vm) => method(self, vm));
  // Seconds, truncated to whole milliseconds (× 1000, fistp under a truncating control word).
  const ms = (vm: Lua, index: number) => {
    const value = vm.toNumber(index);
    return value === undefined ? undefined : Math.trunc(value * 1000) >>> 0;
  };
  def("SetCooldown", (frame, vm) => {
    const [start, duration] = [ms(vm, 2), ms(vm, 3)];
    if (start === undefined || duration === undefined) return vm.raise(`Usage: ${frame.name ?? "<unnamed>"}:SetCooldown(start, duration)`);
    Object.assign(state(frame), { startMs: start, durationMs: duration, elapsedMs: 0, flashing: false, armed: true });
    runtime.setShown(frame, true);
    return 0;
  });
  def("SetReverse", (frame, vm) => { state(frame).reverse = vm.toBoolean(2); return 0; });
  def("GetReverse", (frame, vm) => { vm.pushBoolean(state(frame).reverse); return 1; });
  def("SetDrawEdge", (frame, vm) => { state(frame).drawEdge = vm.toBoolean(2); return 0; });
  def("GetDrawEdge", (frame, vm) => { vm.pushBoolean(state(frame).drawEdge); return 1; });

  // Shown cooldowns advance; a hidden one's clock stands still until it shows again.
  runtime.updaters.add(() => {
    const now = (runtime.clock() * 1000) >>> 0;
    for (const frame of runtime.frames) {
      if (frame.type !== "Cooldown" || !frame.isVisible()) continue;
      if (stepCooldown(state(frame), now)) runtime.setShown(frame, false);
    }
  });
}
