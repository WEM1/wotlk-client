// Mouse and keyboard for the interface. A focused edit box is backed by a hidden HTML input, so the
// browser's keyboard layouts, dead keys and umlauts work; its text is mirrored into the edit box.

import type { InputState } from "../client/CommonApi.ts";
import { Frame } from "../ui/objects.ts";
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

export class Input implements InteractionState {
  hover: Frame | undefined;
  pressed: Frame | undefined;
  now = 0;
  readonly #runtime: UiRuntime;
  readonly #renderer: UiRenderer;
  readonly #canvas: HTMLCanvasElement;
  readonly #field: HTMLInputElement;
  readonly #state: InputState;
  readonly #listeners = new AbortController();
  #fieldOwner: Frame | undefined;

  /** `state` is kept current here: modifier keys and the pointer, for IsShiftKeyDown & co. */
  constructor(canvas: HTMLCanvasElement, runtime: UiRuntime, renderer: UiRenderer, state: InputState) {
    this.#canvas = canvas;
    this.#state = state;
    this.#runtime = runtime;
    this.#renderer = renderer;
    const field = document.createElement("input");
    field.setAttribute("aria-hidden", "true");
    field.autocomplete = "off";
    field.style.cssText = "position:fixed;left:-1000px;top:0;width:10px;opacity:0;";
    document.body.append(field);
    this.#field = field;

    const options = { signal: this.#listeners.signal };
    canvas.addEventListener("pointermove", (event) => this.#move(event), options);
    canvas.addEventListener("pointerdown", (event) => this.#down(event), options);
    window.addEventListener("pointerup", (event) => this.#up(event), options);
    canvas.addEventListener("contextmenu", (event) => event.preventDefault(), options);
    window.addEventListener("keydown", (event) => this.#keyDown(event), options);
    window.addEventListener("keyup", (event) => this.#keyUp(event), options);
    field.addEventListener("input", () => this.#typed(), options);
  }

  /** Stops listening and removes the hidden input (the interface it served is gone). */
  dispose(): void {
    this.#listeners.abort();
    this.#field.remove();
  }

  /** Screen units of a pointer event (origin bottom left). */
  #point(event: PointerEvent): { x: number; y: number } {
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

  #move(event: PointerEvent): void {
    this.#modifiers(event);
    const { x, y } = this.#point(event);
    this.#state.cursorX = x;
    this.#state.cursorY = y;
    const target = this.#renderer.hitTest(x, y);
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
    if (!target) return;
    this.pressed = target;
    this.#runtime.callScript(target, "OnMouseDown", button);
    if (target.type === "EditBox") this.#runtime.focus(target);
    // Keys typed right after the click belong to the new edit box, before any frame is drawn.
    this.sync();
    event.preventDefault();
  }

  #up(event: PointerEvent): void {
    const pressed = this.pressed;
    this.pressed = undefined;
    if (!pressed) return;
    const button = MOUSE_BUTTONS[event.button] ?? "LeftButton";
    this.#runtime.callScript(pressed, "OnMouseUp", button);
    const isButton = pressed.type === "Button" || pressed.type === "CheckButton";
    if (isButton && pressed === this.hover && !pressed.state.get("disabled")) {
      // A check button toggles itself before its OnClick runs, as in the client.
      if (pressed.type === "CheckButton") pressed.state.set("checked", !pressed.state.get("checked"));
      this.#runtime.callScript(pressed, "OnClick", button, false);
    }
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
      if (key === "ENTER") { this.#runtime.callScript(focused, "OnEnterPressed"); event.preventDefault(); return; }
      if (key === "ESCAPE") { this.#runtime.callScript(focused, "OnEscapePressed"); event.preventDefault(); return; }
      if (key === "TAB") { this.#runtime.callScript(focused, "OnTabPressed"); event.preventDefault(); return; }
      this.#runtime.callScript(focused, "OnKeyDown", key);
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

  #keyUp(event: KeyboardEvent): void {
    this.#modifiers(event);
    const key = keyName(event);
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
    owner.state.set("cursor", [...value].length);
    if (value.startsWith(before) && value.length > before.length) {
      for (const char of [...value.slice(before.length)]) this.#runtime.callScript(owner, "OnChar", char);
    }
    this.#runtime.callScript(owner, "OnTextChanged", true);
  }

  /** Once per frame: keep the hidden input on the edit box Lua focused (SetFocus, ClearFocus). */
  sync(): void {
    const focused = this.#runtime.focused;
    const owner = focused && focused.isVisible() ? focused : undefined;
    if (owner !== this.#fieldOwner) {
      this.#fieldOwner = owner;
      if (owner) {
        this.#field.type = owner.state.get("password") ? "password" : "text";
        this.#field.value = (owner.state.get("text") as string | undefined) ?? "";
        this.#field.focus();
      } else this.#field.blur();
    } else if (owner) {
      const text = (owner.state.get("text") as string | undefined) ?? "";
      if (text !== this.#field.value) this.#field.value = text; // changed by a script (SetText)
      if (document.activeElement !== this.#field) this.#field.focus();
    }
  }
}
