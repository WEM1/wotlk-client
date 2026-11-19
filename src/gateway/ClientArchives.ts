// The installed client's MPQ chain for one locale, searched highest priority first.
//
// New code (not ported): the old project's reader was built around TSWoW patch directories and
// rankings. This one opens the stock 3.3.5a archives of one locale only, in the stock order.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { FS, MPQ, type StormArchive } from "@wowserhq/stormjs";
import type { ClientLocale } from "../locale/ClientLocale.ts";

/**
 * The archives one locale reads, highest priority first, relative to `<client>\Data`.
 *
 * The locale archives come before the root archives. On the installed client (measured 18 Nov 2026)
 * no file in any enGB or deDE locale archive also exists in `patch.MPQ`, `patch-2.MPQ` or
 * `patch-3.MPQ`, so the relative order of those two groups cannot change which copy of a file wins.
 *
 * Left out: `speech-*` (sound only; Milestone 1 has no sound), `backup-*` (the installer's rollback
 * copy) and `base-*` (launcher data, not game content).
 */
export function archiveOrder(locale: ClientLocale): readonly string[] {
  const l = locale;
  return Object.freeze([
    `${l}/patch-${l}-3.MPQ`,
    `${l}/patch-${l}-2.MPQ`,
    `${l}/patch-${l}.MPQ`,
    `${l}/lichking-locale-${l}.MPQ`,
    `${l}/expansion-locale-${l}.MPQ`,
    `${l}/locale-${l}.MPQ`,
    "patch-3.MPQ",
    "patch-2.MPQ",
    "patch.MPQ",
    "lichking.MPQ",
    "expansion.MPQ",
    "common-2.MPQ",
    "common.MPQ",
  ]);
}

/** MPQ names use backslashes; the client is case-insensitive about them (StormLib's hash is too). */
export function mpqPath(path: string): string {
  return path.replaceAll("/", "\\");
}

let mountCounter = 0;

export class ClientArchives {
  readonly locale: ClientLocale;
  /** The archives that were opened, highest priority first. */
  readonly sources: readonly string[];
  readonly #archives: readonly StormArchive[];

  private constructor(locale: ClientLocale, sources: readonly string[], archives: readonly StormArchive[]) {
    this.locale = locale;
    this.sources = sources;
    this.#archives = archives;
  }

  /** Opens every archive of `locale`. A missing archive is an error: the chain must be complete. */
  static async open(clientDirectory: string, locale: ClientLocale): Promise<ClientArchives> {
    const dataDirectory = join(clientDirectory, "Data");
    const order = archiveOrder(locale);
    const missing = order.filter((relative) => !existsSync(join(dataDirectory, relative)));
    if (missing.length > 0) throw new Error(`The ${locale} client chain is incomplete: missing ${missing.join(", ")}`);
    // StormLib runs under Emscripten and sees only its own filesystem; each chain gets a mount.
    const mount = `/client-${mountCounter++}`;
    FS.mkdir(mount);
    FS.mount(FS.filesystems.NODEFS, { root: dataDirectory }, mount);
    const archives: StormArchive[] = [];
    try {
      for (const relative of order) archives.push(await MPQ.open(`${mount}/${relative}`, "r"));
    } catch (error) {
      for (const archive of archives) archive.close();
      throw error;
    }
    return new ClientArchives(locale, order, archives);
  }

  has(path: string): boolean {
    const name = mpqPath(path);
    return this.#archives.some((archive) => archive.hasFile(name));
  }

  /** The highest-priority copy of `path`, or `undefined` when no archive of this locale has it. */
  read(path: string): Uint8Array | undefined {
    const name = mpqPath(path);
    for (const archive of this.#archives) {
      if (!archive.hasFile(name)) continue;
      const file = archive.openFile(name);
      try {
        // `read()` is a view into StormLib's WebAssembly heap, which `close()` frees and the next
        // allocation reuses: copy it out before closing, or the first bytes get overwritten.
        return file.read().slice();
      } finally {
        file.close();
      }
    }
    return undefined;
  }

  /** Every file of the chain whose name matches the wildcard `mask` (`*`, `?`), each name once. */
  search(mask: string): string[] {
    const found = new Map<string, string>();
    for (const archive of this.#archives) {
      for (const entry of archive.search(mpqPath(mask)) as { fileName: string }[]) {
        if (!found.has(entry.fileName.toLowerCase())) found.set(entry.fileName.toLowerCase(), entry.fileName);
      }
    }
    return [...found.values()];
  }

  /** Which archive answers `path` (for diagnostics and tests). */
  sourceOf(path: string): string | undefined {
    const name = mpqPath(path);
    const index = this.#archives.findIndex((archive) => archive.hasFile(name));
    return index < 0 ? undefined : this.sources[index];
  }

  close(): void {
    for (const archive of this.#archives) archive.close();
  }
}
