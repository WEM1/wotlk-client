// Interface files of the installed client, per locale: what `/v1/<locale>/file` serves.

import { ClientArchives } from "./ClientArchives.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";

/** What the interface is made of. Anything else in the archives (DBCs, maps, models) is not served here. */
const EXTENSIONS = new Set([".lua", ".xml", ".toc", ".ttf", ".blp"]);
const ROOTS = ["interface\\", "fonts\\"];

/**
 * A client path the route accepts: under `Interface\` or `Fonts\`, one of the interface file types,
 * no `..`, no drive or leading separator, plain characters only. Returned with backslashes.
 */
export function validClientFilePath(value: string | null): string | undefined {
  if (value === null || value.length === 0 || value.length > 260) return undefined;
  const path = value.replaceAll("/", "\\");
  if (!/^[A-Za-z0-9_\-. !\\]+$/.test(path)) return undefined;
  const lower = path.toLowerCase();
  if (!ROOTS.some((root) => lower.startsWith(root))) return undefined;
  if (lower.split("\\").some((part) => part === "" || part === "." || part === "..")) return undefined;
  const dot = lower.lastIndexOf(".");
  if (dot < 0 || !EXTENSIONS.has(lower.slice(dot))) return undefined;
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

  async read(locale: ClientLocale, path: string): Promise<Uint8Array | undefined> {
    return (await this.chain(locale)).read(path);
  }

  async close(): Promise<void> {
    for (const chain of this.#chains.values()) (await chain.catch(() => undefined))?.close();
    this.#chains.clear();
  }
}
