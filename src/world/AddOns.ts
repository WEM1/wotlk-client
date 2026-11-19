// The client's own add-ons (Interface\AddOns\Blizzard_*): the load-on-demand parts of the in-world
// interface (combat log, talents, achievements, …). LoadAddOn is synchronous in Lua, so every one of
// them is fetched while the world loads and run when FrameXML asks for it, dependencies first.

import type { Lua } from "../lua/Lua.ts";
import type { UiLoader } from "../ui/UiLoader.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

export interface AddOnEntry { readonly name: string; readonly toc: string }

interface AddOn {
  readonly name: string;
  /** The TOC's `## Key: value` lines. */
  readonly metadata: ReadonlyMap<string, string>;
  /** The files to run, in TOC order (fetched). */
  readonly order: readonly string[];
  loaded: boolean;
}

export class AddOns {
  readonly #runtime: UiRuntime;
  readonly #loader: UiLoader;
  readonly #addOns = new Map<string, AddOn>();

  private constructor(runtime: UiRuntime, loader: UiLoader) {
    this.#runtime = runtime;
    this.#loader = loader;
  }

  /** Fetches each add-on's TOC and the files it reaches into `loader`. */
  static async fetch(runtime: UiRuntime, loader: UiLoader, entries: readonly AddOnEntry[], read: (path: string) => Promise<string | undefined>): Promise<AddOns> {
    const addOns = new AddOns(runtime, loader);
    await Promise.all(entries.map(async (entry) => {
      const toc = await read(entry.toc);
      if (toc === undefined) return;
      const metadata = new Map<string, string>();
      for (const line of toc.split(/\r?\n/)) {
        const match = /^##\s*([^:]+):\s*(.*)$/.exec(line.trim());
        if (match) metadata.set(match[1]!.trim().toLowerCase(), match[2]!.trim());
      }
      const order = await loader.fetchToc(entry.toc, read);
      addOns.#addOns.set(entry.name.toLowerCase(), { name: entry.name, metadata, order, loaded: false });
    }));
    return addOns;
  }

  isLoaded(name: string): boolean {
    return this.#addOns.get(name.toLowerCase())?.loaded ?? false;
  }

  has(name: string): boolean {
    return this.#addOns.has(name.toLowerCase());
  }

  metadata(name: string, key: string): string | undefined {
    return this.#addOns.get(name.toLowerCase())?.metadata.get(key.toLowerCase());
  }

  /** `LoadAddOn`: loaded, or why not (the client's ADDON_* reason tokens). */
  load(name: string, chain: string[] = []): { loaded: boolean; reason?: string } {
    const addOn = this.#addOns.get(name.toLowerCase());
    if (!addOn) return { loaded: false, reason: "MISSING" };
    if (addOn.loaded) return { loaded: true };
    if (chain.includes(addOn.name)) return { loaded: false, reason: "DEP_LOADED" };
    const dependencies = (addOn.metadata.get("dependencies") ?? addOn.metadata.get("requireddeps") ?? "")
      .split(",").map((each) => each.trim()).filter(Boolean);
    for (const dependency of dependencies) {
      if (!this.load(dependency, [...chain, addOn.name]).loaded) return { loaded: false, reason: "DEP_MISSING" };
    }
    addOn.loaded = true;
    this.#loader.run(addOn.order);
    this.#runtime.fireEvent("ADDON_LOADED", addOn.name);
    return { loaded: true };
  }

  /** The add-ons that are not load-on-demand load after FrameXML, as at the native client's start (Blizzard_TokenUI, Blizzard_VehicleUI). */
  loadAtStart(): void {
    for (const addOn of [...this.#addOns.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      if (addOn.metadata.get("loadondemand") !== "1") this.load(addOn.name);
    }
  }

  install(): void {
    const fn = (name: string, body: (vm: Lua) => number) => this.#runtime.setGlobalFunction(name, body);
    fn("LoadAddOn", (vm) => {
      const result = this.load(vm.argString(1));
      vm.push(result.loaded ? 1 : undefined);
      vm.push(result.reason);
      return 2;
    });
    fn("IsAddOnLoaded", (vm) => { vm.push(this.isLoaded(vm.argString(1)) ? 1 : undefined); return 1; });
    fn("IsAddOnLoadOnDemand", (vm) => { vm.push(this.metadata(vm.argString(1), "loadondemand") === "1" ? 1 : undefined); return 1; });
    // GetNumAddOns and the add-on list count the player's own add-ons; Milestone 1 runs none.
    fn("GetNumAddOns", (vm) => { vm.pushNumber(0); return 1; });
    // name, title, notes, enabled, loadable, reason, security — for a Blizzard add-on by name.
    fn("GetAddOnInfo", (vm) => {
      const name = vm.toString(1);
      if (!name || !this.has(name)) return 0;
      vm.pushString(this.#addOns.get(name.toLowerCase())!.name);
      vm.push(this.metadata(name, "title"));
      vm.push(this.metadata(name, "notes"));
      vm.pushNumber(1);
      vm.pushNumber(1);
      vm.pushNil();
      vm.pushString(this.metadata(name, "secure") === "1" ? "SECURE" : "INSECURE");
      return 7;
    });
    fn("GetAddOnMetadata", (vm) => { vm.push(this.metadata(vm.argString(1), vm.argString(2))); return 1; });
    fn("EnableAddOn", () => 0);
    fn("DisableAddOn", () => 0);
  }
}
