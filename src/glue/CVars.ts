// Console variables, as the client keeps them in WTF\Config.wtf (`SET name "value"` lines).
//
// The initial values are the installed client's own Config.wtf over the engine's defaults (read from
// its Wow.exe, src/gateway/CVarDefaults.ts). The locale is never taken from either: it is always the
// language selected in the browser.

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
  /** Lower-cased name → the engine's default. */
  readonly #defaults: Map<string, string>;
  /** Names a script asked for that no source defines (reported, so missing defaults stay visible). */
  readonly unknown = new Set<string>();

  constructor(initial: ReadonlyMap<string, string>, locale: ClientLocale, defaults: ReadonlyMap<string, string> = new Map()) {
    const lower = (map: ReadonlyMap<string, string>) => [...map].map(([name, value]) => [name.toLowerCase(), value] as const);
    this.#defaults = new Map(lower(defaults));
    this.#values = new Map([...this.#defaults, ...lower(initial)]);
    this.#values.set("locale", locale);
  }

  /** `GetCVarDefault`: the engine's default, not the current value. */
  defaultOf(name: string): string | undefined {
    const value = this.#defaults.get(name.toLowerCase());
    if (value === undefined) this.unknown.add(name);
    return value;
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
