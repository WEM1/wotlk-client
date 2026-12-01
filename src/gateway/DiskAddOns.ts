// Third-party add-ons from a folder on disk (ADDONS_DIR): the folder the native client reads as
// `Interface\AddOns\` next to its archives. Wow.exe 0x5F8F50 (InitializeAddOns) lists the add-ons in
// the archives first, then every folder on disk whose name does not start with '.' (0x5F8F30); an
// add-on is a folder `<Name>` with `<Name>\<Name>.toc` (0x5F86A0), and a name the archives already
// have is not read again from disk.
//
// Paths are matched without regard to case, as on the client's file system, and nothing outside the
// folder is served: no `..`, no symbolic links.

import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface DiskAddOn { readonly name: string; readonly toc: string }

const PREFIX = "interface\\addons\\";

export class DiskAddOns {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  /**
   * The add-on folders with their TOC, in the order the client's folder listing gives them.
   * ASSUMPTION: the client's listing (OsFileList over FindFirstFile) comes back as NTFS stores names,
   * ordered by their upper-case form; that order is used on every system.
   */
  async list(): Promise<DiskAddOn[]> {
    let entries;
    try {
      entries = await readdir(this.#directory, { withFileTypes: true });
    } catch {
      return [];
    }
    const list: DiskAddOn[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const files = await readdir(join(this.#directory, entry.name), { withFileTypes: true }).catch(() => []);
      const toc = files.find((file) => file.isFile() && file.name.toLowerCase() === `${entry.name.toLowerCase()}.toc`);
      if (toc) list.push({ name: entry.name, toc: `Interface\\AddOns\\${entry.name}\\${entry.name}.toc` });
    }
    return list.sort((a, b) => (a.name.toUpperCase() < b.name.toUpperCase() ? -1 : a.name.toUpperCase() > b.name.toUpperCase() ? 1 : 0));
  }

  /** Whether `path` (backslashes) lies in one of the folder's add-ons. */
  async owns(path: string): Promise<boolean> {
    const name = addOnOf(path);
    if (name === undefined) return false;
    return (await this.list()).some((addOn) => addOn.name.toLowerCase() === name);
  }

  /** The file's bytes; undefined when it is missing, outside the folder or reached through a link. */
  async read(path: string): Promise<Uint8Array | undefined> {
    if (!path.toLowerCase().startsWith(PREFIX)) return undefined;
    const parts = path.slice(PREFIX.length).split("\\");
    if (parts.some((part) => part === "" || part === "." || part === "..")) return undefined;
    let at = this.#directory;
    for (const part of parts) {
      const entries = await readdir(at).catch(() => undefined);
      const match = entries?.find((entry) => entry.toLowerCase() === part.toLowerCase());
      if (match === undefined) return undefined;
      at = join(at, match);
      const info = await lstat(at).catch(() => undefined);
      if (!info || info.isSymbolicLink()) return undefined;
    }
    const info = await lstat(at);
    if (!info.isFile()) return undefined;
    return new Uint8Array(await readFile(at));
  }
}

/** The lower-cased add-on folder name of an `Interface\AddOns\<Name>\…` path. */
function addOnOf(path: string): string | undefined {
  const lower = path.toLowerCase();
  if (!lower.startsWith(PREFIX)) return undefined;
  const name = lower.slice(PREFIX.length).split("\\")[0];
  return name ? name : undefined;
}
