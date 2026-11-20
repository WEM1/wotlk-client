// Moving and sizing frames with the mouse, and dragging (CSimpleFrame / CSimpleTop, Wow.exe 3.3.5a).
// - StartMoving (0x4a0a40) on a movable frame (flag 0x100), StartSizing(point) (0x4a0b10, point
//   BOTTOMRIGHT by default) on a resizable one (0x200): only when no frame moves already; the frame
//   is put on one anchor, its TOPLEFT on the screen's TOPLEFT where it is now, with its current
//   size (0x48a5f0), it becomes user placed (0x1000) and follows the cursor (0x494060 -> 0x493ce0).
// - Each step (0x48abd0): moving shifts the anchor by the cursor's movement (in the frame's scale);
//   sizing moves the dragged point's edges: a left edge narrows as the cursor goes right (the anchor
//   moves with it), a right edge widens, a top edge grows up (the anchor moves), a bottom edge
//   grows down, each kept within SetMinResize / SetMaxResize (0 for no limit), the anchor moving
//   only as far as the size could change.
// - StopMovingOrSizing (0x4a0c20 -> 0x493a10): only the frame that moves stops.
// - Dragging (0x48fc30, 0x48f950, 0x48fce0): a press of a button RegisterForDrag named arms the
//   drag; once the cursor has moved 1 % of the screen (squared normalized distance 0.0001,
//   0xac1264) OnDragStart(button) runs; the release then runs OnDragStop and OnReceiveDrag on the
//   frame under the cursor, instead of OnMouseUp.

import type { FramePoint, Frame } from "./objects.ts";
import type { UiRuntime } from "./UiRuntime.ts";

interface Moving { frame: Frame; point: FramePoint | "MOVE" }

const MOVING = new WeakMap<UiRuntime, Moving>();

export const isMoving = (runtime: UiRuntime, frame: Frame) => MOVING.get(runtime)?.frame === frame;

/** Starts moving ("MOVE") or sizing (a point) when nothing moves; `rect` is the frame's rectangle in its own scale. */
export function startMoving(runtime: UiRuntime, frame: Frame, point: FramePoint | "MOVE", rect: { left: number; bottom: number; width: number; height: number } | undefined): void {
  if (MOVING.get(runtime) || !rect) return;
  const screenTop = 768 / frame.effectiveScale();
  frame.anchors = [{ point: "TOPLEFT", relativeTo: undefined, relativeToScreen: true, relativePoint: "TOPLEFT", x: rect.left, y: rect.bottom + rect.height - screenTop }];
  frame.width = rect.width;
  frame.height = rect.height;
  frame.state.set("userPlaced", true);
  MOVING.set(runtime, { frame, point });
}

export function stopMoving(runtime: UiRuntime, frame: Frame): void {
  if (MOVING.get(runtime)?.frame === frame) MOVING.delete(runtime);
}

/** The cursor moved by (dx, dy) screen units: the moving frame follows. */
export function moveBy(runtime: UiRuntime, dx: number, dy: number): void {
  const moving = MOVING.get(runtime);
  if (!moving || (dx === 0 && dy === 0)) return;
  const { frame, point } = moving;
  const anchor = frame.anchors[0];
  if (!anchor) return;
  const scale = frame.effectiveScale();
  const x = dx / scale, y = dy / scale;
  if (point === "MOVE") {
    anchor.x += x;
    anchor.y += y;
    return;
  }
  const min = (frame.state.get("minResize") as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
  const max = (frame.state.get("maxResize") as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
  const clamp = (value: number, low: number, high: number) => Math.max(low > 0 ? low : -Infinity, Math.min(high > 0 ? high : Infinity, value));
  if (point.endsWith("LEFT")) {
    const width = clamp(frame.width - x, min.x, max.x);
    anchor.x += frame.width - width;
    frame.width = width;
  } else if (point.endsWith("RIGHT")) frame.width = clamp(frame.width + x, min.x, max.x);
  if (point.startsWith("TOP")) {
    const height = clamp(frame.height + y, min.y, max.y);
    anchor.y += height - frame.height;
    frame.height = height;
  } else if (point.startsWith("BOTTOM")) frame.height = clamp(frame.height - y, min.y, max.y);
}

interface Drag { frame: Frame; button: string; x: number; y: number; started: boolean }

const DRAGS = new WeakMap<UiRuntime, Drag>();

/** A press: arms a drag when the frame registered the button (`buttons` its RegisterForDrag names). */
export function pressForDrag(runtime: UiRuntime, frame: Frame, button: string, x: number, y: number): void {
  const buttons = frame.state.get("dragButtons") as Set<string> | undefined;
  if (buttons?.has(button)) DRAGS.set(runtime, { frame, button, x, y, started: false });
}

/** A cursor move (screen units, the screen `width` x 768): OnDragStart once it went far enough. */
export function dragMoved(runtime: UiRuntime, x: number, y: number, width: number): void {
  const drag = DRAGS.get(runtime);
  if (!drag || drag.started) return;
  const nx = (x - drag.x) / width, ny = (y - drag.y) / 768;
  if (nx * nx + ny * ny < 0.0001) return;
  drag.started = true;
  runtime.callScript(drag.frame, "OnDragStart", drag.button);
}

/** A release: true when it ended a started drag (OnDragStop, OnReceiveDrag ran; no OnMouseUp then). */
export function releaseDrag(runtime: UiRuntime, button: string, under: Frame | undefined): boolean {
  const drag = DRAGS.get(runtime);
  if (!drag || drag.button !== button) return false;
  DRAGS.delete(runtime);
  if (!drag.started) return false;
  runtime.callScript(drag.frame, "OnDragStop");
  if (under) runtime.callScript(under, "OnReceiveDrag");
  return true;
}
