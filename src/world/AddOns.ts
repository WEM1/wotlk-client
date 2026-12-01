// Add-ons: the client's own (Interface\AddOns\Blizzard_* in its archives) and third-party ones from
// a folder on disk (the gateway's ADDONS_DIR), as Wow.exe handles them. Addresses are Wow.exe 12340.
//
//   0x5F86A0 LoadAddOnInfo        the TOC's `##` fields (parseToc below)
//   0x5F85D0 LoadAddOnMetadata    Title/Notes/Author/Version/X-… with a `-<locale>` suffix
//   0x5F91E0 LoadAddOnEnableState the character's AddOns.txt, else the account's
//   0x5F7D70 GetAddOnEnableState  (0x5F7570 ComputeAddOnEnableState)
//   0x5F7E90 IsAddOnLoadable      the reasons (DISABLED, INTERFACE_VERSION, DEP_…, DEMAND_LOADED)
//   0x5F80B0 LoadAddOn            optional and required dependencies, the files, SavedVariables,
//                                 ADDON_LOADED, then the add-ons that `LoadWith` it
//   0x5F84A0 LoadAddOns           at the world interface's start, in list order (LoadManagers)
//   0x5F79A0 SetAddOnInfoRequest  the list GetNumAddOns counts: the add-ons that are not Blizzard's,
//                                 sorted by title (0x5F7910)
//   0x5F5620 UnloadAddOns         SavedVariables written at logout (and /reload)
//   0x5F76A0 SaveAddOnEnableState AddOns.txt written
//   0x815400 StringToBOOL         LoadOnDemand and Secure values
// Lua functions: GetNumAddOns 0x511200, GetAddOnInfo 0x511240, GetAddOnMetadata 0x511430,
// EnableAddOn 0x511840, EnableAllAddOns 0x511900, DisableAddOn 0x511940, DisableAllAddOns 0x511A00,
// IsAddOnLoadOnDemand 0x511A60, IsAddOnLoaded 0x511B30, GetAddOnDependencies 0x5179B0, LoadAddOn
// 0x528920.
//
// LoadAddOn is synchronous in Lua, so every add-on's files and SavedVariables are fetched while the
// world loads (fetch) and run when the client asks for them.

import type { Lua } from "../lua/Lua.ts";
import type { UiLoader } from "../ui/UiLoader.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { readSavedVariables, writeSavedVariables } from "./SavedVariables.ts";

export interface AddOnEntry {
  readonly name: string;
  readonly toc: string;
  /** From the disk folder (a third-party add-on), not the client's archives. */
  readonly disk?: boolean | undefined;
}

/** The client's reason and security tokens (0xAD17B4); index = UIADDON_LOADABLE_REASON, 9 + security. */
const TOKENS = ["LOADABLE", "MISSING", "DISABLED", "BANNED", "CORRUPT", "INSECURE", "DEMAND_LOADED", "INTERFACE_VERSION", "INCOMPATIBLE", "SECURE", "INSECURE", "BANNED"] as const;
const LOADABLE = 0, MISSING = 1, DISABLED = 2, BANNED = 3, DEMAND_LOADED = 6, INTERFACE_VERSION = 7, INCOMPATIBLE = 8;
/** s_iniLocaleNames: a `-<locale>` metadata suffix is compared with these (first 4 characters). */
const INI_LOCALES = ["enus", "kokr", "frfr", "dede", "zhcn", "zhtw", "eses", "esmx", "ruru"];

export interface ParsedToc {
  interfaceVersion: number;
  revision: number;
  /** By lower-cased key (the client's case-insensitive hash), with the key as written. */
  metadata: Map<string, { key: string; value: string }>;
  optionalDeps: string[];
  requiredDeps: string[];
  loadWith: string[];
  loadManagers: string[];
  savedVariables: string[];
  savedVariablesPerCharacter: string[];
  enabledByDefault: boolean;
  loadOnDemand: boolean;
  secure: boolean;
}

const startsWithI = (text: string, prefix: string) => text.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();
/** The value after the first `:`, with the `:` and spaces after it skipped. */
const valueOf = (text: string) => text.slice(text.indexOf(":") + 1).replace(/^[: ]+/, "");
/** A list after the first `:`, split at spaces and commas (SStrTokenize " ,"). */
const listOf = (text: string) => (text.includes(":") ? text.slice(text.indexOf(":") + 1).split(/[ ,]+/).filter(Boolean) : []);
/** SStrToUnsigned: the leading digits. */
const toUnsigned = (text: string) => { const match = /^\d+/.exec(text); return match ? Number(match[0]) : 0; };

/** 0x815400 StringToBOOL with default 0. */
export function stringToBool(text: string): boolean {
  const first = text[0] ?? "";
  if ("0FNfn".includes(first) && first !== "") return false;
  if ("123456789TYty".includes(first) && first !== "") return true;
  const lower = text.toLowerCase();
  if (lower === "off" || lower === "disabled") return false;
  return lower === "on" || lower === "enabled";
}

/** The `##` fields of a TOC as 0x5F86A0 reads them; `locale` is the client's (for `Title-deDE` & co.). */
export function parseToc(name: string, text: string, locale: string): ParsedToc {
  const toc: ParsedToc = {
    interfaceVersion: 0, revision: 0, metadata: new Map([["title", { key: "Title", value: name }]]),
    optionalDeps: [], requiredDeps: [], loadWith: [], loadManagers: [], savedVariables: [], savedVariablesPerCharacter: [],
    enabledByDefault: true, loadOnDemand: false, secure: false,
  };
  const body = text.startsWith("﻿") ? text.slice(1) : text;
  for (const line of body.split(/[\r\n]+/)) {
    if (!line.startsWith("##")) continue;
    const field = line.slice(2).replace(/^ +/, "");
    if (startsWithI(field, "Interface:")) toc.interfaceVersion = toUnsigned(valueOf(field));
    else if (["Title", "Notes", "Author", "Version", "X-"].some((prefix) => startsWithI(field, prefix))) setMetadata(toc, field, locale);
    else if (startsWithI(field, "Revision:")) toc.revision = toUnsigned(valueOf(field));
    else if (startsWithI(field, "OptionalDep")) toc.optionalDeps.push(...listOf(field));
    else if (startsWithI(field, "RequiredDep") || startsWithI(field, "Dep")) toc.requiredDeps.push(...listOf(field));
    else if (startsWithI(field, "LoadWith:")) toc.loadWith.push(...listOf(field));
    else if (startsWithI(field, "LoadManagers:")) toc.loadManagers.push(...listOf(field));
    else if (startsWithI(field, "SavedVariables:")) toc.savedVariables.push(...listOf(field));
    else if (startsWithI(field, "SavedVariablesPerCharacter:")) toc.savedVariablesPerCharacter.push(...listOf(field));
    else if (startsWithI(field, "DefaultState:")) {
      const value = valueOf(field).toLowerCase();
      if (value === "enabled") toc.enabledByDefault = true;
      if (value === "disabled") toc.enabledByDefault = false;
    } else if (startsWithI(field, "LoadOnDemand:")) toc.loadOnDemand = stringToBool(valueOf(field));
    else if (startsWithI(field, "Secure:")) toc.secure = stringToBool(valueOf(field));
  }
  return toc;
}

/**
 * 0x5F85D0: a `-<locale>` suffix before the `:` that names one of the 9 locales keeps the line only
 * for the client's locale, and the key ends before the suffix; any other suffix (`X-Website`) is part
 * of the key. ASSUMPTION: an enGB client counts as enUS here (the table has no enGB; the client's
 * locale pick maps enGB to enUS, address not traced yet).
 */
function setMetadata(toc: ParsedToc, field: string, locale: string): void {
  const colon = field.includes(":") ? field.indexOf(":") : field.length;
  const dash = field.slice(0, colon).lastIndexOf("-");
  let keyEnd = colon;
  if (dash >= 0) {
    const index = INI_LOCALES.indexOf(field.slice(dash + 1, dash + 5).toLowerCase());
    if (index >= 0) {
      const own = locale.toLowerCase() === "engb" ? "enus" : locale.toLowerCase();
      if (INI_LOCALES[index] !== own) return;
      keyEnd = dash;
    }
  }
  const key = field.slice(0, keyEnd).replace(/ +$/, "");
  toc.metadata.set(key.toLowerCase(), { key, value: field.slice(colon).replace(/^[: ]+/, "") });
}

interface AddOn extends ParsedToc {
  readonly name: string;
  /** Blizzard's own (the server confirms them, 0x5F79A0); not in GetNumAddOns' list. */
  readonly blizzard: boolean;
  /** 0 SECURE, 1 INSECURE, 2 BANNED (GetAddOnSecurity 0x5F7670). */
  readonly status: number;
  /** The files to run, in TOC order (fetched). */
  readonly order: readonly string[];
  /** The add-on's Bindings.xml text; undefined: it has none. */
  readonly bindings: string | undefined;
  /** The SavedVariables files' texts as fetched; undefined: no file. */
  readonly savedText: { readonly account?: string | undefined; readonly character?: string | undefined };
  loading: boolean;
  loaded: boolean;
  checkingLoadable: boolean;
  readonly loadWithMe: AddOn[];
}

export interface AddOnsHost {
  /** The client's locale (enGB, deDE). */
  readonly locale: string;
  /** The account (as the client stores it, upper case), realm and character of the WTF paths. */
  readonly names: () => { account: string; realm: string; character: string };
  /** A CVar's value (checkAddonVersion). */
  readonly cvar: (name: string) => string | undefined;
  /** Reads a WTF file (forward slashes, below WTF); undefined when there is none. */
  readonly readWtf?: ((path: string) => Promise<string | undefined>) | undefined;
  /** Writes a WTF file (text), or deletes it (undefined). */
  readonly writeWtf?: ((path: string, text: string | undefined) => Promise<void>) | undefined;
  /** Loads an add-on's Bindings.xml into the key bindings (Bindings.load). */
  readonly loadBindings?: ((xml: string, file: string) => void) | undefined;
}

interface Loadable { loadable: boolean; reason: number; dependencyReason: number }

export class AddOns {
  readonly #runtime: UiRuntime;
  readonly #loader: UiLoader;
  readonly #host: AddOnsHost;
  /** In the client's list order: the archives' add-ons, then the disk's (0x5F8F50). */
  readonly #addOns = new Map<string, AddOn>();
  /** GetNumAddOns' list (0x5F79A0). */
  #list: AddOn[] = [];
  /** The character's enable states (0x5F91E0), by lower-cased name. */
  #states = new Map<string, { name: string; enabled: boolean }>();
  /** Changed, or taken from the account's file: written at logout (0x5F76A0). */
  #statesDirty = false;

  private constructor(runtime: UiRuntime, loader: UiLoader, host: AddOnsHost) {
    this.#runtime = runtime;
    this.#loader = loader;
    this.#host = host;
  }

  /** Fetches each add-on's TOC, the files it reaches, its SavedVariables, and the AddOns.txt. */
  static async fetch(runtime: UiRuntime, loader: UiLoader, entries: readonly AddOnEntry[],
    read: (path: string) => Promise<string | undefined>, host: AddOnsHost): Promise<AddOns> {
    const addOns = new AddOns(runtime, loader, host);
    const { account, realm, character } = host.names();
    const fetched = await Promise.all(entries.map(async (entry): Promise<AddOn | undefined> => {
      const toc = await read(entry.toc);
      if (toc === undefined) return undefined;
      const parsed = parseToc(entry.name, toc, host.locale);
      const [order, bindings, accountText, characterText] = await Promise.all([
        loader.fetchToc(entry.toc, read),
        read(`Interface\\AddOns\\${entry.name}\\Bindings.xml`),
        host.readWtf?.(`Account/${account}/SavedVariables/${entry.name}.lua`),
        host.readWtf?.(`Account/${account}/${realm}/${character}/SavedVariables/${entry.name}.lua`),
      ]);
      // ASSUMPTION: the server answers state 2 (Blizzard's) for the archives' secure add-ons, as
      // AzerothCore does for the native client, and their signature check passes: SECURE.
      const blizzard = entry.disk !== true && parsed.secure;
      return {
        ...parsed, name: entry.name, blizzard, status: blizzard ? 0 : 1, order, bindings,
        savedText: { account: accountText, character: characterText },
        loading: false, loaded: false, checkingLoadable: false, loadWithMe: [],
      };
    }));
    for (const addOn of fetched) {
      if (addOn && !addOns.#addOns.has(addOn.name.toLowerCase())) addOns.#addOns.set(addOn.name.toLowerCase(), addOn);
    }
    for (const addOn of addOns.#addOns.values()) {
      for (const target of addOn.loadWith) addOns.#get(target)?.loadWithMe.push(addOn);
    }
    addOns.#list = [...addOns.#addOns.values()].filter((addOn) => !addOn.blizzard).sort((a, b) =>
      compareI(a.metadata.get("title")?.value ?? a.name, b.metadata.get("title")?.value ?? b.name));
    await addOns.#readStates(account, realm, character);
    return addOns;
  }

  /** 0x5F91E0: the character's AddOns.txt, else the account's (then it counts as changed). */
  async #readStates(account: string, realm: string, character: string): Promise<void> {
    this.#states = new Map();
    this.#statesDirty = false;
    if (!this.#host.readWtf) return;
    let text = await this.#host.readWtf(`Account/${account}/${realm}/${character}/AddOns.txt`);
    if (text === undefined) {
      text = await this.#host.readWtf(`Account/${account}/AddOns.txt`);
      if (text === undefined) return;
      this.#statesDirty = true;
    }
    for (const [name, enabled] of parseAddOnsTxt(text)) this.#states.set(name.toLowerCase(), { name, enabled });
  }

  #get(name: string): AddOn | undefined {
    return this.#addOns.get(name.toLowerCase());
  }

  isLoaded(name: string): boolean { return this.#get(name)?.loaded ?? false; }
  has(name: string): boolean { return this.#addOns.has(name.toLowerCase()); }
  metadata(name: string, key: string): string | undefined { return this.#get(name)?.metadata.get(key.toLowerCase())?.value; }
  /** The names in GetNumAddOns' list. */
  listed(): string[] { return this.#list.map((addOn) => addOn.name); }

  /** 0x5F7D70 for the world's one list, the character's. */
  #enabled(addOn: AddOn): boolean {
    return this.#states.get(addOn.name.toLowerCase())?.enabled ?? addOn.enabledByDefault;
  }

  /** 0x5F7E90. A dependency's own reason goes to `dependencyReason` (the token then reads DEP_…). */
  loadable(name: string, demandLoad: boolean): Loadable {
    const result: Loadable = { loadable: false, reason: LOADABLE, dependencyReason: LOADABLE };
    const check = (addOnName: string, demand: boolean, into: "reason" | "dependencyReason"): boolean => {
      const addOn = this.#get(addOnName);
      if (!addOn) { result[into] = MISSING; return false; }
      if (addOn.checkingLoadable) return true;
      if (!this.#enabled(addOn)) { result[into] = DISABLED; return false; }
      if (addOn.status === 2) { result[into] = BANNED; return false; }
      if (addOn.interfaceVersion < 20000) { result[into] = INCOMPATIBLE; return false; }
      if (addOn.interfaceVersion !== 30300) {
        result[into] = INTERFACE_VERSION;
        // CVar checkAddonVersion ("Load out of date AddOns" unticked): refused.
        if (this.#host.cvar("checkAddonVersion") !== "0") return false;
      }
      result[into] = LOADABLE;
      addOn.checkingLoadable = true;
      let ok = true;
      for (const dependency of addOn.requiredDeps) {
        if (!(this.#get(dependency)?.loading ?? false) && !check(dependency, true, "dependencyReason")) { ok = false; break; }
      }
      addOn.checkingLoadable = false;
      if (!ok) return false;
      if (!demand && addOn.loadOnDemand) { result[into] = DEMAND_LOADED; return false; }
      return true;
    };
    result.loadable = check(name, demandLoad, "reason");
    return result;
  }

  /** 0x5F80B0. */
  load(name: string, demandLoad: boolean): boolean {
    const addOn = this.#get(name);
    if (!addOn) return false;
    if (addOn.loading) return true;
    if (!this.loadable(addOn.name, demandLoad).loadable) return false;
    addOn.loading = true;
    for (const dependency of addOn.optionalDeps) this.load(dependency, true);
    for (const dependency of addOn.requiredDeps) {
      if (!this.load(dependency, true)) { addOn.loading = false; return false; }
    }
    this.#loader.run(addOn.order, addOn.name);
    // The add-on's Bindings.xml, after its files and before its SavedVariables (0x5F80B0).
    if (addOn.bindings !== undefined) {
      const file = `Interface\\AddOns\\${addOn.name}\\Bindings.xml`;
      if (this.#host.loadBindings) this.#host.loadBindings(addOn.bindings, file);
      else this.#runtime.report(`${file}: no key bindings are loaded in this interface`);
    }
    const { account, realm, character } = this.#host.names();
    const files = [
      [addOn.savedText.account, `WTF\\Account\\${account}\\SavedVariables\\${addOn.name}.lua`],
      [addOn.savedText.character, `WTF\\Account\\${account}\\${realm}\\${character}\\SavedVariables\\${addOn.name}.lua`],
    ] as const;
    for (const [text, path] of files) {
      if (text === undefined) continue;
      try {
        readSavedVariables(this.#runtime.lua, text, `@${path}`);
      } catch (error) {
        this.#runtime.report(error instanceof Error ? error.message : String(error));
      }
    }
    addOn.loaded = true;
    this.#runtime.fireEvent("ADDON_LOADED", addOn.name);
    for (const other of addOn.loadWithMe) this.load(other.name, demandLoad);
    return true;
  }

  /** 0x5F84A0: at the world interface's start, in list order. */
  loadAtStart(): void {
    for (const addOn of this.#addOns.values()) {
      for (const manager of addOn.loadManagers) {
        if (this.load(manager, false)) { addOn.loadOnDemand = true; break; }
      }
      if (!addOn.loadOnDemand) this.load(addOn.name, false);
    }
  }

  /**
   * At logout and /reload (0x5F5620, then 0x5F76A0): each add-on that loaded writes its
   * SavedVariables (a file it no longer has variables for is deleted), then the changed AddOns.txt.
   * Afterwards no add-on counts as loaded.
   */
  async save(): Promise<void> {
    const write = this.#host.writeWtf;
    const { account, realm, character } = this.#host.names();
    const writes: Promise<void>[] = [];
    for (const addOn of this.#addOns.values()) {
      if (!addOn.loading) continue;
      if (write) {
        const accountPath = `Account/${account}/SavedVariables/${addOn.name}.lua`;
        const characterPath = `Account/${account}/${realm}/${character}/SavedVariables/${addOn.name}.lua`;
        if (addOn.savedVariables.length > 0) writes.push(write(accountPath, writeSavedVariables(this.#runtime.lua, addOn.savedVariables)));
        else if (addOn.savedText.account !== undefined) writes.push(write(accountPath, undefined));
        if (addOn.savedVariablesPerCharacter.length > 0) writes.push(write(characterPath, writeSavedVariables(this.#runtime.lua, addOn.savedVariablesPerCharacter)));
        else if (addOn.savedText.character !== undefined) writes.push(write(characterPath, undefined));
      }
      addOn.loading = false;
      addOn.loaded = false;
    }
    if (write && this.#statesDirty) {
      this.#statesDirty = false;
      const text = [...this.#states.values()].map((state) => `${state.name}: ${state.enabled ? "enabled" : "disabled"}\r\n`).join("");
      writes.push(write(`Account/${account}/${realm}/${character}/AddOns.txt`, text));
    }
    await Promise.all(writes);
  }

  /** 0x5F90B0 for the character. */
  #setEnabled(name: string, enabled: boolean): void {
    const state = this.#states.get(name.toLowerCase());
    if (state) {
      if (state.enabled !== enabled) { state.enabled = enabled; this.#statesDirty = true; }
    } else {
      this.#states.set(name.toLowerCase(), { name, enabled });
      this.#statesDirty = true;
    }
  }

  install(): void {
    const fn = (name: string, body: (vm: Lua) => number) => this.#runtime.setGlobalFunction(name, body);
    // The first argument: an index into GetNumAddOns' list (any number, as lua_isnumber) or a name.
    const target = (vm: Lua, usage: string): string => {
      const index = vm.toNumber(1);
      if (index !== undefined) {
        const addOn = index >= 1 ? this.#list[Math.trunc(index) - 1] : undefined;
        if (!addOn) return vm.raise(`AddOn index must be in the range of 1 to ${this.#list.length}`);
        return addOn.name;
      }
      const name = vm.type(1) === 4 ? vm.toString(1) : undefined;
      if (name === undefined) return vm.raise(`Usage: ${usage}(index or "name")`);
      return name;
    };
    // 0x5F4C40 AddOnUnloadableToken.
    const token = (result: Loadable) => (result.reason ? TOKENS[result.reason]! : `DEP_${TOKENS[result.dependencyReason]}`);
    fn("GetNumAddOns", (vm) => { vm.pushNumber(this.#list.length); return 1; });
    fn("GetAddOnInfo", (vm) => {
      const name = target(vm, "GetAddOnInfo");
      const addOn = this.#get(name);
      vm.pushString(name);
      vm.push(addOn?.metadata.get("title")?.value);
      vm.push(addOn?.metadata.get("notes")?.value);
      vm.push(addOn && this.#enabled(addOn) ? 1 : undefined);
      if (addOn?.loaded) {
        vm.pushNumber(1);
        vm.pushNil();
      } else {
        const result = this.loadable(name, true);
        vm.push(result.loadable ? 1 : undefined);
        vm.push(result.reason || result.dependencyReason ? token(result) : undefined);
      }
      vm.pushString(TOKENS[9 + (addOn?.status ?? 1)]!);
      return 7;
    });
    fn("GetAddOnMetadata", (vm) => {
      const name = target(vm, "GetAddOnMetadata");
      const key = vm.type(2) === 4 || vm.type(2) === 3 ? vm.toString(2) : undefined;
      if (key === undefined) return vm.raise('Usage: GetAddOnMetadata(index or "name", "variable")');
      vm.push(this.metadata(name, key));
      return 1;
    });
    fn("GetAddOnDependencies", (vm) => {
      const addOn = this.#get(target(vm, "GetAddOnDependencies"));
      if (!addOn) return 0;
      for (const dependency of addOn.requiredDeps) vm.pushString(dependency);
      return addOn.requiredDeps.length;
    });
    fn("IsAddOnLoadOnDemand", (vm) => { vm.push(this.#get(target(vm, "IsAddOnLoadOnDemand"))?.loadOnDemand ? 1 : undefined); return 1; });
    // Two values: loading (set once LoadAddOn starts the add-on), then loaded.
    fn("IsAddOnLoaded", (vm) => {
      const addOn = this.#get(target(vm, "IsAddOnLoaded"));
      vm.push(addOn?.loading ? 1 : undefined);
      vm.push(addOn?.loaded ? 1 : undefined);
      return 2;
    });
    fn("LoadAddOn", (vm) => {
      const name = target(vm, "LoadAddOn");
      if (this.load(name, true)) { vm.pushNumber(1); vm.pushNil(); return 2; }
      vm.pushNil();
      const result = this.loadable(name, true);
      vm.pushString(!result.loadable && (result.reason || result.dependencyReason) ? token(result) : "UNKNOWN_ERROR");
      return 2;
    });
    fn("EnableAddOn", (vm) => { this.#setEnabled(target(vm, "EnableAddOn"), true); return 0; });
    fn("DisableAddOn", (vm) => { this.#setEnabled(target(vm, "DisableAddOn"), false); return 0; });
    fn("EnableAllAddOns", () => { for (const addOn of this.#list) this.#setEnabled(addOn.name, true); return 0; });
    fn("DisableAllAddOns", () => { for (const addOn of this.#list) this.#setEnabled(addOn.name, false); return 0; });
  }
}

/**
 * AddOns.txt as 0x5F91E0 reads it: tokens split at CR, LF and `"`; `Name: value`, where any value but
 * `disabled` means enabled; a token that the end of the file follows directly is not read (the loop
 * stops before it), so the last line needs its line break.
 */
export function parseAddOnsTxt(text: string): [name: string, enabled: boolean][] {
  const out: [string, boolean][] = [];
  const pattern = /[^\r\n"]+/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index + match[0].length >= text.length) break;
    const colon = match[0].indexOf(":");
    if (colon < 0) continue;
    const value = match[0].slice(colon + 1).replace(/^ +/, "");
    if (value) out.push([match[0].slice(0, colon), value.toLowerCase() !== "disabled"]);
  }
  return out;
}

/** SStrCmpI over titles (0x5F7910). */
function compareI(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}
