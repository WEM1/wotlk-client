// Floating combat text over units (Wow.exe 12340, PlayerName.cpp): the numbers that rise from what the
// player hits.
//
// Spawning (0x7e6030 -> 0x7e5c30 -> 0x7e6dc0): up to four texts per unit at once (a fifth is dropped);
// each starts a third of a yard (0xa12098) under the unit's name point, with its kind, text, colour (the
// kind's own when none is given) and the time it began.
// The kinds (the table at 0xaf4748, 0x1c bytes each): the speed it rises in yards over its whole life
// (0x7e6590: rise = t / life * speed), the fade-in and fade-out start and the lifetime in ms (0x7e6850:
// alpha 255 * t / fadeIn while fading in, 255 down to 0 from fadeOut to the end; the shadow 127 the
// same way), two sizes (0x7e6cc0: the first to the second linearly, never under 0.001; kinds 2 and 7, a
// critical hit, follow the curve at 0xa41618 instead: 0.1 -> 2 over the first tenth of the life, 2 -> 1
// by a fifth, then 1, times the second size) and a colour.
// Damage (0x722340): kind 2 for a critical hit, else 0; the text "%d".
// Not built: the clamp under the screen's top (0x7e5c30's -1 / ... test), the other kinds' callers
// (0x71f990: COMBAT_TEXT_* words), and the size's unit: taken as a share of the screen's height.

export interface FloatingKind {
  speed: number;
  fadeIn: number;
  fadeOut: number;
  life: number;
  sizes: [number, number];
}

/** The kinds 0-10 as Wow.exe 0xaf4748 holds them (their colours there are all 0: the text's own white). */
export const FLOATING_KINDS: readonly FloatingKind[] = [
  { speed: 2, fadeIn: 150, fadeOut: 760, life: 1500, sizes: [0.01833, 0.01833] },
  { speed: 2, fadeIn: 150, fadeOut: 90, life: 1500, sizes: [0.01833, 0.01833] },
  { speed: 0, fadeIn: 150, fadeOut: 1000, life: 1500, sizes: [0, 0.0275] },
  { speed: 2, fadeIn: 150, fadeOut: 1000, life: 1500, sizes: [0.01833, 0.01833] },
  { speed: 0, fadeIn: 500, fadeOut: 2000, life: 4500, sizes: [0.01833, 0.01833] },
  { speed: 0, fadeIn: 500, fadeOut: 2000, life: 4500, sizes: [0.01833, 0.01833] },
  { speed: 2, fadeIn: 150, fadeOut: 760, life: 1500, sizes: [0.01833, 0.01833] },
  { speed: 0, fadeIn: 150, fadeOut: 1000, life: 1500, sizes: [0, 0.0275] },
  { speed: 6, fadeIn: 150, fadeOut: 760, life: 1500, sizes: [0.0275, 0.0275] },
  { speed: 6, fadeIn: 150, fadeOut: 760, life: 1500, sizes: [0.0275, 0.0275] },
  { speed: 2, fadeIn: 150, fadeOut: 760, life: 1500, sizes: [0.01833, 0.01833] },
];

/** The critical hit's size curve (0xa41618): [from, to, size at from, size at to] by the life's share. */
const CRIT_CURVE: readonly [number, number, number, number][] = [[0, 0.1, 0.1, 2], [0.1, 0.2, 2, 1], [0.2, 1, 1, 1]];

export interface FloatingText {
  guid: bigint;
  kind: number;
  text: string;
  color: { r: number; g: number; b: number };
  start: number;
}

/** A text's state `age` ms after it began: rise (yards), size, alpha (0-1); undefined once over. */
export function floatingState(kind: number, age: number): { rise: number; size: number; alpha: number } | undefined {
  const k = FLOATING_KINDS[kind];
  if (!k || age < 0 || age >= k.life) return undefined;
  const f = age / k.life;
  let alpha = 1;
  if (age < k.fadeIn) alpha = age / k.fadeIn;
  else if (age >= k.fadeOut) alpha = k.life === k.fadeOut ? 0 : 1 - (age - k.fadeOut) / (k.life - k.fadeOut);
  let size: number;
  if (kind === 2 || kind === 7) {
    const segment = CRIT_CURVE.find(([from, to]) => f >= from && f < to);
    size = (segment ? segment[2] + (segment[3] - segment[2]) * ((f - segment[0]) / (segment[1] - segment[0])) : 1) * k.sizes[1];
  } else size = k.sizes[0] + (k.sizes[1] - k.sizes[0]) * f;
  return { rise: f * k.speed, size: Math.max(0.001, size), alpha: Math.max(0, Math.min(1, alpha)) };
}

export class FloatingTexts {
  readonly texts: FloatingText[] = [];

  /** 0x7e5c30: a free one of the unit's four places, else nothing. */
  spawn(guid: bigint, kind: number, text: string, color: { r: number; g: number; b: number } | undefined, now: number): void {
    this.prune(now);
    if (this.texts.filter((t) => t.guid === guid).length >= 4) return;
    this.texts.push({ guid, kind, text, color: color ?? { r: 1, g: 1, b: 1 }, start: now });
  }

  prune(now: number): void {
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i]!;
      if (!floatingState(t.kind, now - t.start)) this.texts.splice(i, 1);
    }
  }
}
