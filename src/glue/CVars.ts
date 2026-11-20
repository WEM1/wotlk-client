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
    const lower = name.toLowerCase();
    const before = this.#values.get(lower);
    this.#values.set(lower, value);
    const scope = this.#scopes.get(lower);
    if (scope !== undefined && before !== value && this.#store) this.#store.save(scope, this.configText(scope));
  }

  /** Lower-cased name -> 0 kept in the account's account data (type 0), 1 in the character's (type 1). */
  readonly #scopes = new Map<string, number>();
  /** Lower-cased name -> the CVar's own spelling, as the text writes it. */
  readonly #spelled = new Map<string, string>();
  #store: { save(type: number, text: string): void } | undefined;

  /**
   * The account data's CVars (config-cache; Wow.exe 0x512890 / 0x767030 / 0x766640): account data 0 the
   * account's, 1 the character's, each the `SET name "value"` lines of its CVars that differ from
   * their defaults. Read when they come; written again whenever one of them changes (the client marks
   * them and saves later).
   */
  attachAccountData(store: { load(type: number, loader: (text: string) => void): void; save(type: number, text: string): void }, scopes: ReadonlyMap<string, number>): void {
    for (const [name, scope] of scopes) { this.#scopes.set(name.toLowerCase(), scope); this.#spelled.set(name.toLowerCase(), name); }
    this.#store = undefined;
    const apply = (text: string) => { for (const [name, value] of parseConfigWtf(text)) if (name !== "locale") this.#values.set(name, value); };
    store.load(0, apply);
    store.load(1, apply);
    this.#store = store;
  }

  /** A scope's `SET name "value"` lines (0x766640), its CVars that differ from their defaults. */
  configText(scope: number): string {
    let text = "";
    for (const [name, wanted] of this.#scopes) {
      if (wanted !== scope) continue;
      const value = this.#values.get(name);
      if (value !== undefined && value !== this.#defaults.get(name)) text += `SET ${this.#spelled.get(name) ?? name} "${value}"\n`;
    }
    return text;
  }

  /** The client's truthiness for a CVar: "1" is true, anything else (or unset) false. */
  bool(name: string): boolean {
    return this.get(name) === "1";
  }
}
