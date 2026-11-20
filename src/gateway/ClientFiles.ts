// Files of the installed client, per locale: what `/v1/<locale>/file` serves. The interface, its
// fonts, the client's database tables (their strings are in the locale's own slot), and the 3D
// world's maps, models and textures.

import { ClientArchives } from "./ClientArchives.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";

/** Which file types each served root holds. Anything else in the archives (sound, music, movies) is not served. */
const ROOTS: readonly [root: string, extensions: ReadonlySet<string>][] = [
  // Models too: the quest markers (Interface\Buttons\TalkToMe.m2 & co.) and the glue screens' scenes.
  ["interface\\", new Set([".lua", ".xml", ".toc", ".blp", ".xsd", ".m2", ".skin", ".anim"])],
  ["fonts\\", new Set([".ttf"])],
  ["dbfilesclient\\", new Set([".dbc"])],
  // The 3D world (Milestone 2): maps, buildings, models and their textures.
  ["world\\", new Set([".wdt", ".adt", ".wdl", ".wmo", ".m2", ".skin", ".anim", ".blp"])],
  ["tileset\\", new Set([".blp"])],
  // md5translate.trs: the minimap tiles' stored names.
  ["textures\\", new Set([".blp", ".trs"])],
  ["xtextures\\", new Set([".blp"])],
  ["dungeons\\", new Set([".blp"])],
  ["character\\", new Set([".m2", ".skin", ".anim", ".blp"])],
  ["creature\\", new Set([".m2", ".skin", ".anim", ".blp"])],
  ["item\\", new Set([".m2", ".skin", ".anim", ".blp"])],
  ["spells\\", new Set([".m2", ".skin", ".anim", ".blp"])],
  // Particle and effect textures and models (Particles\Green_Glow3.blp, the teleport's Particles\LoginFX.m2).
  ["particles\\", new Set([".m2", ".skin", ".anim", ".blp"])],
  ["environments\\", new Set([".m2", ".skin", ".anim", ".blp"])],
];
/** Single archive files outside those roots (read from the MPQ chain, never from the client's WTF folder). */
const ARCHIVE_FILES = new Set(["wtf\\defaultbindings.wtf"]);

/**
 * A client path the route accepts: under `Interface\`, `Fonts\` or `DBFilesClient\` with that root's
 * file types, no `..`, no drive or leading separator, and only the characters the client's own paths
 * use (letters, digits, space and `_-.!&'(),+`; e.g. `WEAPONS&ARMOR`). Returned with backslashes.
 */
export function validClientFilePath(value: string | null): string | undefined {
  if (value === null || value.length === 0 || value.length > 260) return undefined;
  const path = value.replaceAll("/", "\\");
  if (!/^[A-Za-z0-9_\-. !&'(),+\\]+$/.test(path)) return undefined;
  const lower = path.toLowerCase();
  if (ARCHIVE_FILES.has(lower)) return path;
  const extensions = ROOTS.find(([root]) => lower.startsWith(root))?.[1];
  if (!extensions) return undefined;
  if (lower.split("\\").some((part) => part === "" || part === "." || part === "..")) return undefined;
  const dot = lower.lastIndexOf(".");
  if (dot < 0 || !extensions.has(lower.slice(dot))) return undefined;
  return path;
}

export function contentType(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".lua") || lower.endsWith(".toc")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".xml")) return "application/xml; charset=utf-8";
  if (lower.endsWith(".ttf")) return "font/ttf";
  return "application/octet-stream";
}

/** One archive chain per locale, opened on first use and held for the life of the process. */
export class ClientFiles {
  readonly #clientDirectory: string;
  readonly #chains = new Map<ClientLocale, Promise<ClientArchives>>();

  constructor(clientDirectory: string) {
    this.#clientDirectory = clientDirectory;
  }

  chain(locale: ClientLocale): Promise<ClientArchives> {
    let chain = this.#chains.get(locale);
    if (!chain) {
      chain = ClientArchives.open(this.#clientDirectory, locale);
      // A chain that failed to open is not kept, so the next request tries again.
      chain.catch(() => this.#chains.delete(locale));
      this.#chains.set(locale, chain);
    }
    return chain;
  }

  /**
   * The add-ons in this locale's archives (Blizzard's load-on-demand interface parts): the folder
   * name, which is the add-on's name, and its TOC under `Interface\AddOns\<name>\`.
   */
  async addOns(locale: ClientLocale): Promise<{ name: string; toc: string }[]> {
    const chain = await this.chain(locale);
    const list: { name: string; toc: string }[] = [];
    for (const toc of chain.search("Interface\\AddOns\\*.toc")) {
      const parts = toc.split("\\");
      if (parts.length === 4) list.push({ name: parts[2]!, toc });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The icon files in this locale's archives (`Interface\Icons\*.blp` / `.tga`), their names without the folder. */
  async icons(locale: ClientLocale): Promise<string[]> {
    const chain = await this.chain(locale);
    const names = new Set<string>();
    for (const mask of ["Interface\\Icons\\*.blp", "Interface\\Icons\\*.tga"]) {
      for (const file of chain.search(mask)) {
        const parts = file.split("\\");
        if (parts.length === 3) names.add(parts[2]!);
      }
    }
    return [...names];
  }

  async read(locale: ClientLocale, path: string): Promise<Uint8Array | undefined> {
    return (await this.chain(locale)).read(path);
  }

  async close(): Promise<void> {
    for (const chain of this.#chains.values()) (await chain.catch(() => undefined))?.close();
    this.#chains.clear();
  }
}
