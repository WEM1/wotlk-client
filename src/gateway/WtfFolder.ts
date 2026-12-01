// The client's `WTF\Account\…` files that add-ons need (WTF_DIR): SavedVariables and the add-on list.
// Wow.exe reads and writes exactly these paths (s_addOnAccountName is the account, then the selected
// realm and the character):
//   0x5F80B0 LoadAddOn reads   Account\<A>\SavedVariables\<AddOn>.lua
//                              Account\<A>\<Realm>\<Character>\SavedVariables\<AddOn>.lua
//   0x5F5620 UnloadAddOns writes them, after moving the old file to `<file>.bak`
//   0x5F91E0 LoadAddOnEnableState reads Account\<A>\<Realm>\<Character>\AddOns.txt, else Account\<A>\AddOns.txt
//   0x5F76A0 SaveAddOnEnableState writes Account\<A>\<Realm>\<Character>\AddOns.txt
// Nothing else under WTF is read or written here.

import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** One name in a path: no separators, no device characters, not `.`/`..`, at most 64 characters. */
const SEGMENT = /^[^\\/:*?"<>|\u0000-\u001f]{1,64}$/;

/**
 * A WTF path this folder serves, with forward slashes, or undefined:
 * `Account/<A>/SavedVariables/<AddOn>.lua`, `Account/<A>/<Realm>/<Character>/SavedVariables/<AddOn>.lua`,
 * `Account/<A>/<Realm>/<Character>/AddOns.txt` and `Account/<A>/AddOns.txt`.
 */
export function validWtfPath(value: string | null): string | undefined {
  if (value === null) return undefined;
  const parts = value.replaceAll("\\", "/").split("/");
  if (parts.some((part) => !SEGMENT.test(part) || part === "." || part === ".." || part.trim() !== part)) return undefined;
  if (parts[0]?.toLowerCase() !== "account") return undefined;
  const last = parts[parts.length - 1]!;
  const savedVariables = parts.length >= 4 && parts[parts.length - 2]!.toLowerCase() === "savedvariables" && /\.lua$/i.test(last);
  if (savedVariables && (parts.length === 4 || parts.length === 6)) return parts.join("/");
  if (last.toLowerCase() === "addons.txt" && (parts.length === 3 || parts.length === 5)) return parts.join("/");
  return undefined;
}

export class WtfFolder {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  async read(path: string): Promise<Uint8Array | undefined> {
    const file = await this.#file(path);
    if (!file) return undefined;
    try {
      return new Uint8Array(await readFile(file));
    } catch {
      return undefined;
    }
  }

  /** Writes the file as the client does: an existing SavedVariables file becomes `<file>.bak` first. */
  async write(path: string, bytes: Uint8Array): Promise<void> {
    const file = await this.#file(path);
    if (!file) throw new Error(`not a WTF path this folder serves: ${path}`);
    await mkdir(dirname(file), { recursive: true });
    if (/\.lua$/i.test(file) && (await lstat(file).catch(() => undefined))?.isFile()) {
      await rm(`${file}.bak`, { force: true });
      await rename(file, `${file}.bak`);
    }
    await writeFile(file, bytes);
  }

  /** Deletes the file as the client does for an add-on without such variables (0x5F5620); no backup. */
  async remove(path: string): Promise<void> {
    const file = await this.#file(path);
    if (!file) throw new Error(`not a WTF path this folder serves: ${path}`);
    await rm(file, { force: true });
  }

  /** The file for a valid path; undefined when a part of it on disk is a link. */
  async #file(path: string): Promise<string | undefined> {
    const valid = validWtfPath(path);
    if (!valid) return undefined;
    let at = this.#directory;
    for (const part of valid.split("/")) {
      at = join(at, part);
      if ((await lstat(at).catch(() => undefined))?.isSymbolicLink()) return undefined;
    }
    return at;
  }
}
