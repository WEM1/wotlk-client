// A spell's description with its placeholders filled in, as the client shows it in tooltips
// ("Stellt $s1 Gesundheit wieder her." → "Stellt 70 bis 90 Gesundheit wieder her.").
//
// Placeholders: `$` [`/N;` or `*N;`] [spell id] letter [effect 1–3] (the order Spell.dbc uses):
//   s  the effect's points (base + 1, or a range "70 bis 90" with INT_SPELL_POINTS_SPREAD_TEMPLATE)
//   m  base + 1           o  points over the whole duration (s × duration / amplitude)
//   t  amplitude in sec   a  radius        x  chain targets    e  multiple value
//   b  points per combo point             q  misc value       i  max targets
//   d  duration (INT_SPELL_DURATION_*)   h  proc chance      n  proc charges     u  stack amount
//   r  maximum range      z  the player's home (the hearthstone's bind point)
//   g  `$gmale:female;` by the player's gender    l  `$lsingular:plural;` by the number before it
//   `${expression}` [`.N` decimals]: arithmetic on placeholders ("${$m1/10}", "${$1510d/6}.2").
// Points are shown positive (a debuff's negative points read as a size). Per-level scaling of
// points and durations, spell description variables ($<name>) and conditionals ($?) are not applied
// yet; a placeholder that cannot be filled is left as it is.

import type { SpellRecord } from "../gateway/SpellRecords.ts";

export interface SpellTextHost {
  spell(id: number): SpellRecord | undefined;
  text(name: string): string | undefined;
  format(pattern: string, ...args: (string | number)[]): string;
  readonly player: { gender: number };
  /** The name of the player's home (bind point area), if known. */
  home(): string | undefined;
}

const TOKEN = /\$(?:([/*])(\d+);)?(\d*)([a-zA-Z])(\d?)/y;

/** The last number in a text, for singular or plural after it. */
export const lastNumber = (text: string): number | undefined => {
  const numbers = text.match(/\d+(?:[.,]\d+)?/g);
  return numbers ? Number(numbers.at(-1)!.replace(",", ".")) : undefined;
};

/** Number shown in text: whole numbers plainly, others with one decimal. */
const shown = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));

export function spellDescription(record: SpellRecord, host: SpellTextHost): string {
  return fill(record.text.description, record, host);
}

function fill(source: string, record: SpellRecord, host: SpellTextHost): string {
  let out = "";
  let at = 0;
  while (at < source.length) {
    const ch = source[at]!;
    if (ch !== "$") { out += ch; at++; continue; }
    // ${expression}
    if (source[at + 1] === "{") {
      const end = source.indexOf("}", at + 2);
      if (end > 0) {
        const precision = /^\.(\d)/.exec(source.slice(end + 1));
        const value = evaluate(fill(source.slice(at + 2, end), record, host));
        out += value === undefined ? source.slice(at, end + 1 + (precision ? 2 : 0))
          : precision ? value.toFixed(Number(precision[1])) : shown(Math.round(value * 10) / 10);
        at = end + 1 + (precision ? 2 : 0);
        continue;
      }
    }
    // $gmale:female; and $lsingular:plural;
    const letter = source[at + 1]?.toLowerCase();
    if ((letter === "g" || letter === "l") && /^[^:;$]*:[^;$]*;/.test(source.slice(at + 2))) {
      const end = source.indexOf(";", at + 2);
      const [first, second] = source.slice(at + 2, end).split(":") as [string, string];
      if (letter === "g") out += host.player.gender === 1 ? second : first;
      else out += lastNumber(out) === 1 ? first : second;
      at = end + 1;
      continue;
    }
    TOKEN.lastIndex = at;
    const match = TOKEN.exec(source);
    if (!match) { out += ch; at++; continue; }
    const [whole, operator, operand, idText, key, effectText] = match as unknown as [string, string | undefined, string | undefined, string, string, string];
    const spell = idText ? host.spell(Number(idText)) : record;
    const value = spell ? valueOf(spell, key.toLowerCase(), Number(effectText || 1) - 1, host) : undefined;
    if (value === undefined) out += whole;
    else if (typeof value === "string") out += value;
    else {
      const scaled = operator === "/" ? value / Number(operand) : operator === "*" ? value * Number(operand) : value;
      out += shown(Math.abs(scaled));
    }
    at += whole.length;
  }
  return out;
}

function valueOf(spell: SpellRecord, key: string, index: number, host: SpellTextHost): number | string | undefined {
  const text = spell.text;
  const effect = text.effects[index];
  const points = effect ? effect.basePoints + 1 : 0;
  switch (key) {
    case "s": {
      if (!effect) return undefined;
      if (effect.dieSides <= 1) return Math.abs(effect.basePoints + Math.max(effect.dieSides, 1));
      const spread = host.text("INT_SPELL_POINTS_SPREAD_TEMPLATE");
      const low = Math.abs(effect.basePoints + 1);
      const high = Math.abs(effect.basePoints + effect.dieSides);
      return spread ? host.format(spread, low, high) : undefined;
    }
    case "m": return effect ? points : undefined;
    case "o": return effect && effect.amplitude > 0 && text.duration > 0 ? points * Math.floor(text.duration / effect.amplitude) : undefined;
    case "t": return effect ? effect.amplitude / 1000 : undefined;
    case "a": return effect ? effect.radius : undefined;
    case "x": return effect ? effect.chainTargets : undefined;
    case "e": return effect ? effect.multipleValue : undefined;
    case "b": return effect ? effect.pointsPerComboPoint : undefined;
    case "q": return effect ? effect.miscValue : undefined;
    case "i": return text.maxTargets;
    case "r": return spell.maxRange;
    case "h": return text.procChance;
    case "n": return text.procCharges;
    case "u": return text.stackAmount;
    case "d": return duration(text.duration, host);
    case "z": return host.home();
    default: return undefined;
  }
}

/** A duration in the client's words: whole days, hours or minutes when it is one, seconds otherwise. */
export function duration(ms: number, host: Pick<SpellTextHost, "text" | "format">): string | undefined {
  if (ms < 0) return host.text("SPELL_DURATION_UNTIL_CANCELLED");
  if (ms === 0) return undefined;
  const units: [number, string][] = [[86_400_000, "INT_SPELL_DURATION_DAYS"], [3_600_000, "INT_SPELL_DURATION_HOURS"], [60_000, "INT_SPELL_DURATION_MIN"]];
  for (const [size, name] of units) {
    if (ms >= size && ms % size === 0) {
      const pattern = host.text(name);
      return pattern ? host.format(pattern, ms / size) : undefined;
    }
  }
  const pattern = host.text("INT_SPELL_DURATION_SEC");
  return pattern ? host.format(pattern, Math.round(ms / 1000)) : undefined;
}

/** + - * / and parentheses over numbers; undefined for anything else. */
function evaluate(expression: string): number | undefined {
  if (!/^[\d\s.+\-*/()]+$/.test(expression)) return undefined;
  const tokens = expression.match(/\d+(?:\.\d+)?|[+\-*/()]/g) ?? [];
  let at = 0;
  const primary = (): number => {
    const token = tokens[at++];
    if (token === "(") { const value = sum(); at++; return value; }
    if (token === "-") return -primary();
    return Number(token);
  };
  const product = (): number => {
    let value = primary();
    while (tokens[at] === "*" || tokens[at] === "/") value = tokens[at++] === "*" ? value * primary() : value / primary();
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[at] === "+" || tokens[at] === "-") value = tokens[at++] === "+" ? value + product() : value - product();
    return value;
  };
  const value = sum();
  return at === tokens.length && Number.isFinite(value) ? value : undefined;
}

/** Spell ids a description refers to ($6788d): their records are needed to fill it. */
export function referencedSpells(description: string): number[] {
  return [...description.matchAll(/\$(?:[/*]\d+;)?(\d+)[a-zA-Z]/g)].map((match) => Number(match[1]));
}
