// Which mouse clicks a button answers with OnClick (Wow.exe 3.3.5a). RegisterForClicks (0x9781d0)
// replaces the set with the names given (0x96e9c0, compared ignoring case): "<button>Down" and
// "<button>Up" for LeftButton, MiddleButton, RightButton and Button4 to Button31, or AnyDown, AnyUp.
// A new button (and check button) answers LeftButtonUp only (the constructor 0x970520).
// The press (0x96fa90) clicks with down = true when "Down" is registered; the release (0x96fb60) of a
// pushed button under the pointer clicks with down = false when "Up" is.

import type { Frame } from "./objects.ts";

interface Clicks { down: Set<number>; up: Set<number>; }

/** A mouse button's number: LeftButton 0, MiddleButton 1, RightButton 2, ButtonN N - 1. */
export function buttonIndex(button: string): number | undefined {
  const name = button.toLowerCase();
  if (name === "leftbutton") return 0;
  if (name === "middlebutton") return 1;
  if (name === "rightbutton") return 2;
  const match = /^button(\d+)$/.exec(name);
  const n = match ? Number(match[1]) : 0;
  return n >= 4 && n <= 31 ? n - 1 : undefined;
}

const ALL = Array.from({ length: 31 }, (_, index) => index);

/** Adds what one RegisterForClicks name stands for; an unknown name adds nothing. */
export function addClickName(clicks: Clicks, name: string): void {
  const lower = name.toLowerCase();
  if (lower === "anydown") { for (const index of ALL) clicks.down.add(index); return; }
  if (lower === "anyup") { for (const index of ALL) clicks.up.add(index); return; }
  const match = /^(.*)(down|up)$/.exec(lower);
  const index = match ? buttonIndex(match[1]!) : undefined;
  if (match && index !== undefined) (match[2] === "down" ? clicks.down : clicks.up).add(index);
}

export function setClicks(frame: Frame, names: readonly string[]): void {
  const clicks: Clicks = { down: new Set(), up: new Set() };
  for (const name of names) addClickName(clicks, name);
  frame.state.set("clicks", clicks);
}

/** Whether the button answers this mouse button's press (down) or release with OnClick. */
export function answersClick(frame: Frame, button: string, down: boolean): boolean {
  const index = buttonIndex(button);
  if (index === undefined) return false;
  const clicks = frame.state.get("clicks") as Clicks | undefined;
  if (!clicks) return !down && index === 0;
  return (down ? clicks.down : clicks.up).has(index);
}
