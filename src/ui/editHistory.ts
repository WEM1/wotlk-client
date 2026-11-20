// An EditBox's history (CSimpleEditBox, Wow.exe 3.3.5a): a ring of `historyLines` slots (+0x310) and
// the slot the next line goes into (+0x314), each slot a text and whether it was added in combat
// lockdown (0x964690 keeps that flag; secure commands are not built here, so it is not kept).
// - AddHistoryLine("text") (0x976110 -> 0x964690): into the slot, then the slot after it.
// - SetHistoryLines(numLines) (0x976770 -> 0x966fd0): more than 0; the slot pulled back inside.
// - ClearHistory (0x9761a0 -> 0x964720): every slot emptied, back to the first.
// - The keys (0x967760): Up or Ctrl+P the previous filled slot (0x966670), Down or Ctrl+N the next
//   (0x966600), each going round once at most; the found line becomes the text (0x966580).

import type { Frame } from "./objects.ts";

interface History { lines: (string | undefined)[]; next: number }

function historyOf(frame: Frame): History {
  let history = frame.state.get("history") as History | undefined;
  if (!history) {
    const size = Math.max(0, Math.trunc(Number(frame.state.get("historyLines") ?? 0)));
    history = { lines: new Array<string | undefined>(size).fill(undefined), next: 0 };
    frame.state.set("history", history);
  }
  return history;
}

export function addHistoryLine(frame: Frame, text: string): void {
  const history = historyOf(frame);
  const size = history.lines.length;
  if (size === 0) return;
  history.lines[history.next] = text;
  history.next = (history.next + 1) % size;
}

export function setHistoryLines(frame: Frame, size: number): void {
  const history = historyOf(frame);
  history.lines.length = size;
  for (let i = 0; i < size; i++) history.lines[i] ??= undefined;
  frame.state.set("historyLines", size);
  if (size <= history.next) history.next = size !== 0 ? size - 1 : 0;
}

export function clearHistory(frame: Frame): void {
  const history = historyOf(frame);
  history.next = 0;
  history.lines.fill(undefined);
}

/** The previous (-1) or next (+1) filled slot's line, which becomes the current slot; undefined when none is filled. */
export function browseHistory(frame: Frame, step: -1 | 1): string | undefined {
  const history = historyOf(frame);
  const size = history.lines.length;
  let at = history.next;
  for (let tried = 1; tried <= size; tried++) {
    at = (at + step + size) % size;
    const line = history.lines[at];
    if (line !== undefined) {
      history.next = at;
      return line;
    }
  }
  return undefined;
}
