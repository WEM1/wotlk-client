// Macros (Wow.exe 12340, UIMacros.cpp): two lists, the account's (account data type 4, at most 36) and
// the character's (type 5, at most 18; 0xa0f82c), each sorted by name (0x566240 with 0x564a80, case
// not counted), seen by the interface as one array of 72 places (0xbeae20): 1-36 the account's,
// 37-72 the character's.
//
// - The text (writer 0x5668f0, reader 0x567c10): per macro `MACRO <id> "<name>" <icon>` and CR LF,
//   its body's lines each ended by CR LF, then `END` and CR LF. The reader splits the head at spaces,
//   quotes and line ends (0xa0fab8), reads at most 36 macros per list, and moves a character macro's
//   id up by 0x1000000 (0xa0f834) when it is below; new ids follow the highest (0xbeaf58).
// - A body is cut at 255 characters (0x5663a0). Each change fires UPDATE_MACROS (0x566240) and saves
//   the list (here at once; the client marks it, 0xbeaf40).
// - Running (0x564db0): each line of the body that is not empty and does not start with "-" or "#"
//   goes out as EXECUTE_CHAT_LINE(line), which FrameXML's MacroEditBox sends as typed.

export interface Macro {
  id: number;
  /** 0 the account's, 1 the character's. */
  list: 0 | 1;
  name: string;
  /** The icon's file name under Interface\Icons. */
  icon: string;
  body: string;
}

export const MACRO_LIMITS = [36, 18] as const;

/**
 * The macro icon lists (Wow.exe 0x565840): the archives' Interface\Icons files without their extension
 * (.blp or .tga, 0x565550), those named Ability_* or Spell_* for the macro list and INV_* for the item
 * list (0x565630), each led by INV_Misc_QuestionMark, sorted (0x564a20: the question mark first, then
 * by name, case not counted) and without doubles. Not built: icons from the disk's own folder (both lists).
 */
export function macroIconLists(files: readonly string[]): { macro: string[]; item: string[] } {
  const strip = (file: string) => file.replace(/\.(blp|tga)$/i, "");
  const starts = (name: string, prefix: string) => name.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();
  const order = (a: string, b: string) => {
    const q = "inv_misc_questionmark";
    const [x, y] = [a.toLowerCase(), b.toLowerCase()];
    if (x === q) return -1;
    if (y === q) return 1;
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const build = (names: string[]) => {
    const sorted = ["INV_Misc_QuestionMark", ...names].sort(order);
    return sorted.filter((name, i) => i === 0 || name.toLowerCase() !== sorted[i - 1]!.toLowerCase());
  };
  const names = files.map(strip);
  return {
    macro: build(names.filter((name) => starts(name, "Ability_") || starts(name, "Spell_"))),
    item: build(names.filter((name) => starts(name, "INV_"))),
  };
}

/**
 * A macro on the action bar: one u32, 0x40000000 | the macro's id (Wow.exe GetActionText 0x5a7d90 tests
 * the top nibble 0x4 and masks 0xbfffffff), so a character macro's id (0x1000000 up) reaches into the
 * type byte (AzerothCore: 0x41, ACTION_BUTTON_CMACRO). Here as the type and the id's low 24 bits.
 */
export function macroAction(id: number): { type: number; id: number } {
  const packed = (0x40000000 | id) >>> 0;
  return { type: packed >>> 24, id: packed & 0xffffff };
}

/** The macro id an action names, if it is a macro. */
export function macroIdOf(action: { type: number; id: number } | undefined): number | undefined {
  if (!action || (action.type & 0xf0) !== 0x40) return undefined;
  return (((action.type << 24) | action.id) & 0xbfffffff) >>> 0;
}
const ID_BASE = [0, 0x1000000] as const;
const PLACES = 36;

/** The quoted or bare words of a macro's head line. */
function words(line: string): string[] {
  const out: string[] = [];
  for (const match of line.matchAll(/"([^"]*)"|([^ "\r\n]+)/g)) out.push(match[1] ?? match[2]!);
  return out;
}

/** Reads a list's text (0x567c10). */
export function parseMacros(text: string, list: 0 | 1): Macro[] {
  const macros: Macro[] = [];
  let current: Macro | undefined;
  let body = "";
  for (const line of text.split(/\r\n|\n/)) {
    if (!line) continue;
    if (!current) {
      const [keyword, idText, name, icon] = words(line);
      if (keyword?.toUpperCase() !== "MACRO" || macros.length >= PLACES) continue;
      let id = Number.parseInt(idText ?? "", 10);
      if (!id || !name) continue;
      if (id < ID_BASE[list]) id += ID_BASE[list];
      current = { id, list, name: name.slice(0, 63), icon: (icon ?? "").slice(0, 255), body: "" };
      body = "";
    } else if (line === "END") {
      current.body = clipBody(body);
      macros.push(current);
      current = undefined;
    } else body += `${line}\n`;
  }
  return macros;
}

/** Writes a list's text (0x5668f0). */
export function serializeMacros(macros: readonly Macro[]): string {
  return macros.map((macro) => {
    const lines = macro.body.split(/\r\n|\n/).filter((line) => line !== "");
    return `MACRO ${macro.id} "${macro.name}" ${macro.icon}\r\n${lines.map((line) => `${line}\r\n`).join("")}END\r\n`;
  }).join("");
}

/** A body cut at 255 characters (0x5663a0). */
export function clipBody(body: string): string {
  return [...body].slice(0, 255).join("");
}

/** The lines a macro runs (0x564db0). */
export function macroLines(body: string): string[] {
  return body.split(/\r\n|\n/).filter((line) => line !== "" && !line.startsWith("-") && !line.startsWith("#"));
}

/**
 * What a macro's spell or item is found with (MacroApi sets it): the locale's slash commands, the
 * macro conditions (SecureCmdOptionParse, the same parser as the engine's 0x5f0df0), and lookups.
 */
export interface MacroResolver {
  /** The commands of a SLASH_ name in this locale (its SLASH_<NAME>1-9 globals). */
  slash(name: string): string[];
  /** An argument's value under its [conditions], undefined when no clause holds. */
  options(text: string): string | undefined;
  itemByName(name: string): number | undefined;
  spellByName(name: string): number | undefined;
  /** The item in an equipment slot (one number, 1-based) or a bag slot (bag, slot). */
  slotItem(numbers: number[]): number | undefined;
}

/** The commands whose argument names a macro's spell or item (0x565c40), with their kind. */
const MACRO_COMMANDS: readonly [string, number][] = [
  ["CAST", 2], ["CASTRANDOM", 3], ["CASTSEQUENCE", 4], ["USE", 2], ["USERANDOM", 3], ["EQUIP", 5], ["EQUIP_TO_SLOT", 6],
];

/**
 * A macro's spell or item (0x565c40 -> 0x5650c0): the arguments of its #show / #showtooltip line and
 * of its /cast, /castrandom, /castsequence, /use, /userandom, /equip and /equipslot lines, read in order
 * until one that is not conditional ("[...]", a /castsequence, a slot number) or a #show one; "none"
 * ends the search with nothing. Then the first that applies: a conditional one when its conditions
 * hold; /castrandom its first choice, /equipslot without the slot; a number is a slot's item, a name an
 * item (0x709de0) or else, but for /equip, a spell (0x540200). Not built: /castsequence's current step
 * (its first is taken), and the unit a target= names.
 */
export function resolveMacro(body: string, resolver: MacroResolver): { spell?: number; item?: number } {
  const commands = new Map<string, number>();
  for (const [name, kind] of MACRO_COMMANDS) for (const command of resolver.slash(name)) commands.set(command.toLowerCase(), kind);
  const args: [number, string][] = [];
  for (const line of body.split(/\r?\n/)) {
    const space = line.search(/\s/);
    const head = space < 0 ? line : line.slice(0, space);
    const rest = space < 0 ? "" : line.slice(space).trim();
    let kind: number | undefined;
    if (line.startsWith("#") && head.slice(0, 5).toLowerCase() === "#show") kind = 1;
    else if (line.startsWith("/")) kind = commands.get(head.toLowerCase());
    if (kind === undefined || rest === "") continue;
    if (rest.toLowerCase() === "none") return {};
    let tail = rest;
    if (kind === 6) tail = tail.replace(/^\d+\s*/, "");
    const dynamic = kind === 4 || rest.startsWith("[") || /^\d/.test(tail);
    args.push([kind, rest]);
    if (kind === 1 || !dynamic) break;
  }
  for (const [kind, raw] of args) {
    let text: string | undefined = raw;
    if (raw.startsWith("[")) text = resolver.options(raw);
    if (!text) continue;
    if (kind === 3 || kind === 4) text = text.split(",")[0]!.trim();
    if (kind === 6) text = text.replace(/^\d+\s*/, "");
    if (/^\d/.test(text)) {
      const item = resolver.slotItem(text.split(/\s+/).map(Number).filter(Number.isFinite));
      return item ? { item } : {};
    }
    const item = resolver.itemByName(text);
    if (item) return { item };
    if (kind === 5 || kind === 6) return {};
    const spell = resolver.spellByName(text);
    return spell ? { spell } : {};
  }
  return {};
}

export interface MacrosHost {
  /** Saves a list's text (account data 4 or 5). */
  save(list: 0 | 1, text: string): void;
  emit(event: string, ...args: string[]): void;
  /** A macro changed (0x5aa920): the action slots holding it are refreshed. */
  changed?(id: number): void;
}

export class Macros {
  readonly #host: MacrosHost;
  readonly lists: [Macro[], Macro[]] = [[], []];
  /** Set by the interface (MacroApi): how a macro's spell or item is found. */
  resolver: MacroResolver | undefined;

  /** A macro's spell or item now (resolveMacro), none without a resolver. */
  resolve(macro: Macro): { spell?: number; item?: number } {
    return this.resolver ? resolveMacro(macro.body, this.resolver) : {};
  }
  readonly #highest: number[] = [ID_BASE[0], ID_BASE[1]];

  constructor(host: MacrosHost) {
    this.#host = host;
  }

  /** A list read from the account data. */
  load(list: 0 | 1, text: string): void {
    this.lists[list] = parseMacros(text, list);
    this.#highest[list] = Math.max(ID_BASE[list], ...this.lists[list].map((macro) => macro.id));
    this.#sort();
    // The bar's macro slots show what came (the account data arrives after the bar's first update).
    for (const macro of this.lists[list]) this.#host.changed?.(macro.id);
  }

  /** The macro at an interface place (1-72), or by name. */
  at(place: number): Macro | undefined {
    const index = place - 1;
    if (index < 0 || index >= 72) return undefined;
    return this.lists[index < PLACES ? 0 : 1][index % PLACES];
  }

  byId(id: number): Macro | undefined {
    return this.lists[0].find((macro) => macro.id === id) ?? this.lists[1].find((macro) => macro.id === id);
  }

  byName(name: string): Macro | undefined {
    const lower = name.toLowerCase();
    return [...this.lists[0], ...this.lists[1]].find((macro) => macro.name.toLowerCase() === lower);
  }

  /** A macro's place (1-72), 0 when it has none. */
  placeOf(macro: Macro | undefined): number {
    if (!macro) return 0;
    const index = this.lists[macro.list].indexOf(macro);
    return index < 0 ? 0 : macro.list * PLACES + index + 1;
  }

  /** CreateMacro's work (0x568020): undefined when the list is full. */
  create(name: string, icon: string, body: string | undefined, list: 0 | 1): Macro | undefined {
    if (!name || this.lists[list].length >= MACRO_LIMITS[list]) return undefined;
    this.#highest[list] = (this.#highest[list] ?? 0) + 1;
    const macro: Macro = { id: this.#highest[list]!, list, name: name.slice(0, 63), icon, body: clipBody(body ?? "") };
    this.lists[list].push(macro);
    this.#changed(list);
    this.#host.changed?.(macro.id);
    return macro;
  }

  /** EditMacro's work (0x566cd0): what is given changes. */
  edit(macro: Macro, name: string | undefined, icon: string | undefined, body: string | undefined): void {
    if (name) macro.name = name.slice(0, 63);
    if (icon) macro.icon = icon;
    if (body !== undefined) macro.body = clipBody(body);
    this.#changed(macro.list);
    this.#host.changed?.(macro.id);
  }

  /** DeleteMacro's work (0x566d50). */
  delete(macro: Macro): void {
    const list = this.lists[macro.list];
    const index = list.indexOf(macro);
    if (index < 0) return;
    list.splice(index, 1);
    this.#changed(macro.list);
  }

  /** The macro running now (0xbeaf4c; undefined for RunMacroText's text) and its button (0xbeaf48). */
  running: Macro | undefined;
  runningButton: string | undefined;
  #active = false;

  /**
   * Runs a body (0x564db0): EXECUTE_CHAT_LINE for each line while it is not stopped (StopMacro,
   * 0x564b90); the macro and button running before come back after it.
   */
  run(body: string, macro?: Macro, button?: string): void {
    const before = [this.running, this.runningButton, this.#active] as const;
    this.running = macro;
    this.runningButton = button;
    this.#active = true;
    for (const line of macroLines(body)) {
      if (!this.#active) break;
      this.#host.emit("EXECUTE_CHAT_LINE", line);
    }
    [this.running, this.runningButton, this.#active] = before;
  }

  /** StopMacro (0x564b90): no further line of the running macro. */
  stop(): void {
    this.#active = false;
    this.running = undefined;
    this.runningButton = undefined;
  }

  #changed(list: 0 | 1): void {
    this.#sort();
    this.#host.save(list, serializeMacros(this.lists[list]));
  }

  /** 0x566240: each list sorted by name, then UPDATE_MACROS. */
  #sort(): void {
    for (const list of this.lists) {
      list.sort((a, b) => {
        const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
        return x < y ? -1 : x > y ? 1 : 0;
      });
    }
    this.#host.emit("UPDATE_MACROS");
  }
}
