// Mouse and keyboard for the interface. A focused edit box is backed by a hidden HTML input, so the
// browser's keyboard layouts, dead keys and umlauts work; its text is mirrored into the edit box.

import { dragMoved, moveBy, pressForDrag, releaseDrag } from "../ui/frameMoving.ts";
import { browseHistory } from "../ui/editHistory.ts";
import type { InputState } from "../client/CommonApi.ts";
import { Frame } from "../ui/objects.ts";
import { answersClick } from "../ui/clicks.ts";
import { bindingKey } from "../world/Bindings.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { InteractionState, UiRenderer } from "./UiRenderer.ts";

const MOUSE_BUTTONS = ["LeftButton", "MiddleButton", "RightButton", "Button4", "Button5"];

/** The client's key names for browser keys. */
export function keyName(event: KeyboardEvent): string {
  const named: Record<string, string> = {
    Enter: "ENTER", Escape: "ESCAPE", Tab: "TAB", " ": "SPACE", Backspace: "BACKSPACE", Delete: "DELETE",
    ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT", Home: "HOME", End: "END",
    PageUp: "PAGEUP", PageDown: "PAGEDOWN", Insert: "INSERT", PrintScreen: "PRINTSCREEN",
    Shift: "LSHIFT", Control: "LCTRL", Alt: "LALT",
  };
  if (named[event.key]) return named[event.key]!;
  if (/^F\d{1,2}$/.test(event.key)) return event.key;
  return event.key.length === 1 ? event.key.toUpperCase() : event.key.toUpperCase();
}

/**
 * The 3D world under the interface: what a press, drag or wheel on no frame does (the engine's, not
 * a binding): left drag turns the camera, right drag turns the camera and the character, the wheel
 * zooms (Onixaz/benilla-wotlk `player/camera.rs`, `camera_zoom.rs`: one yard per notch).
 */
export interface WorldPointer {
  look(dx: number, dy: number, buttons: ReadonlySet<string>): void;
  /** A press and release without dragging, at a point in interface units (the screen's width given). */
  click(button: string, x: number, y: number, screenWidth: number): void;
  press(button: string, down: boolean, buttons: ReadonlySet<string>): void;
  wheel(notches: number): void;
  /** The pointer rests on the world (no frame) at a point in interface units, or left it (undefined). */
  hover?(at: { x: number; y: number; screenWidth: number } | undefined): void;
}

export class Input implements InteractionState {
  /** Set while the 3D world runs. */
  world: WorldPointer | undefined;
  readonly #looking = new Set<string>();
  /** The mouse buttons held now (IsMouseButtonDown). */
  readonly heldButtons = new Set<string>();
  /** How far the pointer moved since a world press, in pixels: a click below 4. */
  #lookTravel = 0;
  hover: Frame | undefined;
  pressed: Frame | undefined;
  now = 0;
  readonly #runtime: UiRuntime;
  readonly #renderer: UiRenderer;
  readonly #canvas: HTMLCanvasElement;
  /** The hidden field typing goes to: the one-line input, or the textarea for a multi-line box. */
  #field: HTMLInputElement | HTMLTextAreaElement;
  readonly #line: HTMLInputElement;
  readonly #area: HTMLTextAreaElement;
  readonly #state: InputState;
  readonly #listeners = new AbortController();
  #fieldOwner: Frame | undefined;

  /** `state` is kept current here: modifier keys and the pointer, for IsShiftKeyDown & co. */
  constructor(canvas: HTMLCanvasElement, runtime: UiRuntime, renderer: UiRenderer, state: InputState) {
    this.#canvas = canvas;
    this.#state = state;
    // The state outlives an interface (login screen, world, a /reload); the new one has no hovered frame
    // yet (this.hover), so GetMouseFocus must not keep answering the old interface's frame until the
    // hover changes (Forge live run b06cfa780355: a login screen options frame, long gone).
    state.mouseFocus = undefined;
    this.#runtime = runtime;
    this.#renderer = renderer;
    const field = document.createElement("input");
    field.setAttribute("aria-hidden", "true");
    field.autocomplete = "off";
    field.style.cssText = "position:fixed;left:-1000px;top:0;width:10px;opacity:0;";
    document.body.append(field);
    // A multi-line box (the macro editor) keeps its line breaks: an input element drops them.
    const area = document.createElement("textarea");
    area.setAttribute("aria-hidden", "true");
    area.autocomplete = "off";
    area.style.cssText = "position:fixed;left:-1000px;top:0;width:10px;height:10px;opacity:0;";
    document.body.append(area);
    this.#line = field;
    this.#area = area;
    this.#field = field;

    const options = { signal: this.#listeners.signal };
    canvas.addEventListener("pointermove", (event) => this.#move(event), options);
    canvas.addEventListener("pointerdown", (event) => { this.#buttons = event.buttons; this.#down(event); }, options);
    window.addEventListener("pointerup", (event) => { this.#buttons = event.buttons; this.#up(event); }, options);
    canvas.addEventListener("contextmenu", (event) => event.preventDefault(), options);
    canvas.addEventListener("wheel", (event) => this.#wheel(event), { ...options, passive: false });
    window.addEventListener("keydown", (event) => this.#keyDown(event), options);
    window.addEventListener("keyup", (event) => this.#keyUp(event), options);
    field.addEventListener("input", () => this.#typed(), options);
    area.addEventListener("input", () => this.#typed(), options);
  }

  /** Stops listening and removes the hidden input (the interface it served is gone). */
  dispose(): void {
    this.#listeners.abort();
    this.#line.remove();
    this.#area.remove();
  }

  /** Screen units of a pointer event (origin bottom left). */
  #point(event: MouseEvent): { x: number; y: number } {
    const box = this.#canvas.getBoundingClientRect();
    const height = 768;
    const width = height * box.width / box.height;
    return { x: (event.clientX - box.left) / box.width * width, y: (1 - (event.clientY - box.top) / box.height) * height };
  }

  #modifiers(event: MouseEvent | KeyboardEvent): void {
    this.#state.shift = event.shiftKey;
    this.#state.control = event.ctrlKey;
    this.#state.alt = event.altKey;
  }

  /** The mouse buttons as the last pointer event had them (PointerEvent.buttons). */
  #buttons = 0;

  /**
   * Chorded buttons: a browser sends pointerdown only for the first button and pointerup only for the
   * last; one pressed or let go while another is held comes as a pointermove with other `buttons`. Each
   * such change goes through #down / #up as its own press (both buttons over the world: Mover.mouseRun).
   */
  #chord(event: PointerEvent): void {
    const changed = event.buttons ^ this.#buttons;
    if (changed === 0 || event.type !== "pointermove") return;
    this.#buttons = event.buttons;
    // PointerEvent.buttons bits by PointerEvent.button: left 1, middle 4, right 2, back 8, forward 16.
    for (const [bit, button] of [[1, 0], [4, 1], [2, 2], [8, 3], [16, 4]] as const) {
      if ((changed & bit) === 0) continue;
      const pressed = (event.buttons & bit) !== 0;
      const copy = new PointerEvent(pressed ? "pointerdown" : "pointerup", {
        clientX: event.clientX, clientY: event.clientY, button, buttons: event.buttons, pointerId: event.pointerId,
        pointerType: event.pointerType, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey,
      });
      if (pressed) this.#down(copy);
      else this.#up(copy);
    }
  }

  #move(event: PointerEvent): void {
    this.#chord(event);
    this.#modifiers(event);
    const { x, y } = this.#point(event);
    if (this.#looking.size > 0) {
      // Dragging on the world: the pointer turns the camera and keeps no hover.
      this.#lookTravel += Math.abs(event.movementX) + Math.abs(event.movementY);
      this.world?.look(event.movementX, event.movementY, this.#looking);
      return;
    }
    // A frame being moved or sized follows the cursor; a pressed drag button may start a drag.
    moveBy(this.#runtime, x - this.#state.cursorX, y - this.#state.cursorY);
    const box = this.#canvas.getBoundingClientRect();
    dragMoved(this.#runtime, x, y, 768 * box.width / box.height);
    this.#state.cursorX = x;
    this.#state.cursorY = y;
    const target = this.#renderer.hitTest(x, y);
    // On the world (no frame, or the WorldFrame) the unit under the pointer is the mouseover.
    if (!target || target.name === "WorldFrame") {
      const box = this.#canvas.getBoundingClientRect();
      this.world?.hover?.({ x, y, screenWidth: 768 * box.width / box.height });
    } else this.world?.hover?.(undefined);
    if (target === this.hover) return;
    const previous = this.hover;
    this.hover = target;
    this.#state.mouseFocus = target;
    if (previous) this.#runtime.callScript(previous, "OnLeave", true);
    if (target) this.#runtime.callScript(target, "OnEnter", true);
  }

  #down(event: PointerEvent): void {
    this.#move(event);
    const target = this.hover;
    const button = MOUSE_BUTTONS[event.button] ?? "LeftButton";
    this.#state.button = button;
    this.heldButtons.add(button);
    if (!target || target.name === "WorldFrame") {
      if (!this.world) return;
      if (this.#looking.size === 0) this.#lookTravel = 0;
      this.#looking.add(button);
      // Keeps the drag when the pointer leaves the canvas (a synthetic event has no pointer to capture).
      try { this.#canvas.setPointerCapture?.(event.pointerId); } catch { /* no active pointer */ }
      this.world.press(button, true, this.#looking);
      event.preventDefault();
      return;
    }
    this.pressed = target;
    pressForDrag(this.#runtime, target, button, this.#state.cursorX, this.#state.cursorY);
    this.#runtime.callScript(target, "OnMouseDown", button);
    if (this.#enabledButton(target) && answersClick(target, button, true)) this.#click(target, button, true);
    if (target.type === "EditBox") this.#runtime.focus(target);
    // Keys typed right after the click belong to the new edit box, before any frame is drawn.
    this.sync();
    event.preventDefault();
  }

  #up(event: PointerEvent): void {
    const released = MOUSE_BUTTONS[event.button] ?? "LeftButton";
    this.heldButtons.delete(released);
    if (this.#looking.delete(released)) {
      this.world?.press(released, false, this.#looking);
      if (this.#lookTravel < 4 && this.#looking.size === 0) {
        const box = this.#canvas.getBoundingClientRect();
        this.world?.click(released, this.#state.cursorX, this.#state.cursorY, 768 * box.width / box.height);
      }
      return;
    }
    const pressed = this.pressed;
    this.pressed = undefined;
    if (!pressed) return;
    const button = MOUSE_BUTTONS[event.button] ?? "LeftButton";
    // A drag that started ends here (OnDragStop, OnReceiveDrag), without OnMouseUp or a click.
    if (releaseDrag(this.#runtime, button, this.hover)) return;
    this.#runtime.callScript(pressed, "OnMouseUp", button);
    if (this.#enabledButton(pressed) && pressed === this.hover && answersClick(pressed, button, false)) this.#click(pressed, button, false);
  }

  #enabledButton(frame: Frame): boolean {
    return (frame.type === "Button" || frame.type === "CheckButton") && !frame.state.get("disabled");
  }

  #click(frame: Frame, button: string, down: boolean): void {
    // A check button toggles itself before its OnClick runs, as in the client.
    if (frame.type === "CheckButton") frame.state.set("checked", !frame.state.get("checked"));
    // A real click is a hardware event while its OnClick runs (CSimpleButton 0x96FB60).
    this.#runtime.protectedActions.duringHardwareEvent(() => this.#runtime.callScript(frame, "OnClick", button, down));
  }

  #wheel(event: WheelEvent): void {
    event.preventDefault();
    const notches = event.deltaY < 0 ? 1 : event.deltaY > 0 ? -1 : 0;
    if (notches === 0) return;
    const { x, y } = this.#point(event);
    // A frame that takes the wheel (chat, scroll frames) gets it; on the world it zooms the camera.
    for (let frame = this.#renderer.hitTest(x, y); frame; frame = frame.parent) {
      if (frame.mouseWheelEnabled && frame.isVisible()) {
        if (frame.scripts.has("OnMouseWheel")) this.#runtime.callScript(frame, "OnMouseWheel", notches);
        return;
      }
    }
    this.world?.wheel(notches);
  }

  #keyDown(event: KeyboardEvent): void {
    this.#modifiers(event);
    // A script may move the focus (OnTabPressed → SetFocus); the browser inserts this key's character
    // after keydown, so the hidden input must already belong to the box that has the focus now.
    this.sync();
    this.#dispatchKeyDown(event);
    this.sync();
  }

  #dispatchKeyDown(event: KeyboardEvent): void {
    const focused = this.#runtime.focused;
    const key = keyName(event);
    if (focused && focused.isVisible()) {
      // Enter (0x967760, key 0x201): a line break in a multi-line box without OnEnterPressed, else that script.
      if (key === "ENTER") {
        if (focused.state.get("multiLine") && !focused.scripts.has("OnEnterPressed")) this.type("\n");
        else this.#runtime.protectedActions.duringHardwareEvent(() => this.#runtime.callScript(focused, "OnEnterPressed"));
        event.preventDefault();
        return;
      }
      if (key === "ESCAPE") { this.#runtime.callScript(focused, "OnEscapePressed"); event.preventDefault(); return; }
      if (key === "TAB") { this.#runtime.callScript(focused, "OnTabPressed"); event.preventDefault(); return; }
      this.#runtime.callScript(focused, "OnKeyDown", key);
      // The edit box's own keys (Wow.exe 0x967760). In alt-arrow-key mode an arrow without Alt is
      // not the box's: it goes on to the key bindings (the chat box lets the character walk).
      const arrow = key === "UP" || key === "DOWN" || key === "LEFT" || key === "RIGHT";
      if (arrow && focused.state.get("altArrowKeyMode") && !event.altKey) {
        const bound = bindingKey(event);
        if (bound && !event.repeat && this.bindings?.(bound, true)) this.#passedKeys.add(event.code);
        event.preventDefault();
        return;
      }
      // Up or Ctrl+P: the previous history line; Down or Ctrl+N: the next (one-line boxes for the arrows).
      const multiLine = Boolean(focused.state.get("multiLine"));
      const step = (key === "UP" && !multiLine) || (event.ctrlKey && key === "P") ? -1
        : (key === "DOWN" && !multiLine) || (event.ctrlKey && key === "N") ? 1 : 0;
      if (step !== 0) {
        const line = browseHistory(focused, step);
        if (line !== undefined) {
          focused.state.set("text", line);
          focused.state.set("cursor", [...line].length);
          this.#runtime.textChanged(focused, false);
        }
        event.preventDefault();
        return;
      }
      // The caret keys (0x967760): Left and Right a character, Home and End to the ends; the box's
      // own, so the field's caret follows it (Up and Down in a multi-line box stay the browser's).
      if (key === "LEFT" || key === "RIGHT" || key === "HOME" || key === "END") {
        const text = (focused.state.get("text") as string | undefined) ?? "";
        const length = [...text].length;
        const at = (focused.state.get("cursor") as number | undefined) ?? length;
        const next = key === "HOME" ? 0 : key === "END" ? length : Math.max(0, Math.min(length, at + (key === "LEFT" ? -1 : 1)));
        focused.state.set("cursor", next);
        focused.state.set("cursorFromScript", true);
        this.sync();
        event.preventDefault();
        return;
      }
      if (arrow && event.altKey) event.preventDefault(); // Alt+Left is the browser's Back
      return; // the hidden input does the typing
    }
    if (key === "TAB") event.preventDefault();
    for (const frame of this.#keyboardFrames()) {
      if (frame.scripts.has("OnKeyDown")) {
        this.#runtime.callScript(frame, "OnKeyDown", key);
        event.preventDefault();
        return;
      }
    }
    // Otherwise the key's binding (Enter opens the chat, Escape the game menu). Its character is not
    // typed into a box the binding opens: OPENCHATSLASH puts in its own "/".
    const bound = bindingKey(event);
    if (bound && !event.repeat && this.bindings?.(bound, true)) event.preventDefault();
  }

  /** Runs a key's binding (world interface); answers whether one took the key. */
  bindings: ((key: string, down: boolean) => boolean) | undefined;

  /** Arrow keys an alt-arrow-key-mode box passed on to the bindings: their release goes there too. */
  readonly #passedKeys = new Set<string>();

  #keyUp(event: KeyboardEvent): void {
    this.#modifiers(event);
    const key = keyName(event);
    if (this.#passedKeys.delete(event.code)) {
      const bound = bindingKey(event);
      if (bound) this.bindings?.(bound, false);
      return;
    }
    for (const frame of this.#keyboardFrames()) {
      if (frame.scripts.has("OnKeyUp")) {
        this.#runtime.callScript(frame, "OnKeyUp", key);
        return;
      }
    }
    const bound = bindingKey(event);
    if (bound && !this.#runtime.focused) this.bindings?.(bound, false);
  }

  /** Visible keyboard-enabled frames, the most recently created (topmost) first. */
  #keyboardFrames(): Frame[] {
    return this.#runtime.frames.filter((frame) => frame.keyboardEnabled && frame.isVisible()).reverse();
  }

  #typed(): void {
    const owner = this.#fieldOwner;
    if (!owner) return;
    const before = (owner.state.get("text") as string | undefined) ?? "";
    let value = this.#field.value;
    const max = (owner.state.get("maxLetters") as number | undefined) ?? 0;
    if (max > 0 && [...value].length > max) value = [...value].slice(0, max).join("");
    if (owner.state.get("numeric")) value = value.replace(/[^0-9]/g, "");
    if (value !== this.#field.value) this.#field.value = value;
    if (value === before) return;
    owner.state.set("text", value);
    owner.state.set("cursor", this.#fieldCursor());
    // OnChar for what was put in, wherever the caret stood: the new text between the unchanged start and end.
    if (value.length > before.length) {
      let head = 0;
      while (head < before.length && value[head] === before[head]) head++;
      let tail = 0;
      while (tail < before.length - head && value[value.length - 1 - tail] === before[before.length - 1 - tail]) tail++;
      if (head + tail === before.length) {
        for (const char of [...value.slice(head, value.length - tail)]) this.#runtime.callScript(owner, "OnChar", char);
      }
    }
    this.#runtime.textChanged(owner, true);
  }

  /**
   * Types text into the focused edit box as the browser would (automation): the hidden input gets
   * it and the box follows, with OnChar and OnTextChanged. Answers false when no box has the focus.
   */
  type(text: string): boolean {
    this.sync();
    if (!this.#fieldOwner) return false;
    // At the caret, as typing does.
    const start = this.#field.selectionStart ?? this.#field.value.length;
    const end = this.#field.selectionEnd ?? start;
    this.#field.setRangeText(text, start, end, "end");
    this.#typed();
    return true;
  }

  /** Once per frame: keep the hidden input on the edit box Lua focused (SetFocus, ClearFocus). */
  /** The hidden field's caret, in characters (code points) as the box counts them. */
  #fieldCursor(): number {
    const at = this.#field.selectionStart ?? this.#field.value.length;
    return [...this.#field.value.slice(0, at)].length;
  }

  sync(): void {
    const focused = this.#runtime.focused;
    const owner = focused && focused.isVisible() ? focused : undefined;
    if (owner !== this.#fieldOwner) {
      this.#fieldOwner = owner;
      if (owner) {
        if (this.#field !== this.#line && this.#field !== this.#area) this.#field = this.#line;
        const wanted = owner.state.get("multiLine") ? this.#area : this.#line;
        if (wanted !== this.#field) { this.#field.blur(); this.#field = wanted; }
        if (this.#field === this.#line) this.#line.type = owner.state.get("password") ? "password" : "text";
        this.#field.value = (owner.state.get("text") as string | undefined) ?? "";
        this.#field.focus();
      } else this.#field.blur();
    } else if (owner) {
      const text = (owner.state.get("text") as string | undefined) ?? "";
      if (text !== this.#field.value) this.#field.value = text; // changed by a script (SetText)
      if (document.activeElement !== this.#field) this.#field.focus();
      // The caret: a script's SetCursorPosition / Insert moves the field's; else the field's (arrow
      // keys, Home, End, clicks) is the box's.
      const cursor = (owner.state.get("cursor") as number | undefined) ?? [...text].length;
      if (owner.state.get("cursorSet") !== cursor) {
        const units = [...text].slice(0, cursor).join("").length;
        if (owner.state.get("cursorFromScript")) {
          this.#field.setSelectionRange(units, units);
          owner.state.delete("cursorFromScript");
        } else owner.state.set("cursor", this.#fieldCursor());
        owner.state.set("cursorSet", owner.state.get("cursor"));
      } else if (this.#fieldCursor() !== cursor) {
        owner.state.set("cursor", this.#fieldCursor());
        owner.state.set("cursorSet", owner.state.get("cursor"));
      }
    }
  }
}
