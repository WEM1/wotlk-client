// Console variables, as the client keeps them in WTF\Config.wtf (`SET name "value"` lines).
//
// The initial values are the installed client's own Config.wtf. Two are never taken from it: the
// locale (always the language selected in the browser) and anything the browser sets itself.

import type { ClientLocale } from "../locale/ClientLocale.ts";

/** `SET name "value"` lines of a Config.wtf. */
export function parseConfigWtf(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*SET\s+(\S+)\s+"(.*)"\s*$/i.exec(line);
    if (match) values.set(match[1]!.toLowerCase(), match[2]!);
  }
  return values;
}

export class CVars {
  /** Lower-cased name → value. CVar names are case-insensitive in the client. */
  readonly #values: Map<string, string>;
  /** Names a script asked for that no source defines (reported, so missing defaults stay visible). */
  readonly unknown = new Set<string>();

  constructor(initial: ReadonlyMap<string, string>, locale: ClientLocale) {
    this.#values = new Map(initial);
    this.#values.set("locale", locale);
  }

  get(name: string): string | undefined {
    const value = this.#values.get(name.toLowerCase());
    if (value === undefined) this.unknown.add(name);
    return value;
  }

  set(name: string, value: string): void {
    if (name.toLowerCase() === "locale") return; // the locale changes only through the language switch
    this.#values.set(name.toLowerCase(), value);
  }

  /** The client's truthiness for a CVar: "1" is true, anything else (or unset) false. */
  bool(name: string): boolean {
    return this.get(name) === "1";
  }
}
