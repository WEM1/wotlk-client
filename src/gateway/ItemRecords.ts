// Item records for the browser from the client's own Item.dbc and ItemDisplayInfo.dbc: what the
// client knows of an item before the server has described it (class, inventory type, icon). Names,
// quality and stats come from the server's item query, not from here.
//
// Item.dbc 3.3.5a (8 fields): 0 id, 1 class, 2 subclass, 3 sound override, 4 material, 5 display id,
// 6 inventory type, 7 sheath. ItemDisplayInfo.dbc: 5 inventory icon (a file in Interface\Icons).

import { Dbc } from "../data/Dbc.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";
import type { ClientFiles } from "./ClientFiles.ts";

const ITEM = { itemClass: 1, subclass: 2, display: 5, inventoryType: 6, sheath: 7 } as const;
const DISPLAY = { icon: 5 } as const;

export interface ItemRecord {
  id: number;
  /** ItemClass.dbc: 2 weapon, 4 armor, … */
  itemClass: number;
  subclass: number;
  /** INVTYPE_* index (13 one-hand, 14 shield, 17 two-hand, 21 main hand, 22 off hand, 23 holdable, …). */
  inventoryType: number;
  /** The icon's path, empty when the display has none. */
  icon: string;
  /** ItemDisplayInfo id: the item's look (its model and textures). */
  display: number;
  /** Where the item hangs when stowed: 1 back, 2 lower back (staves), 3 hip, 4 shield on the back, 0 nowhere. */
  sheath: number;
}

export class ItemRecords {
  readonly #files: ClientFiles;
  readonly #tables = new Map<ClientLocale, Promise<{ items: Dbc; displays: Dbc }>>();

  constructor(files: ClientFiles) {
    this.#files = files;
  }

  async records(locale: ClientLocale, ids: readonly number[]): Promise<ItemRecord[]> {
    const { items, displays } = await this.#load(locale);
    const records: ItemRecord[] = [];
    for (const id of ids) {
      const row = items.row(id);
      if (row === undefined) continue;
      const displayRow = displays.row(items.u32(row, ITEM.display));
      const icon = displayRow === undefined ? "" : displays.string(displayRow, DISPLAY.icon);
      records.push({
        id,
        itemClass: items.u32(row, ITEM.itemClass),
        subclass: items.u32(row, ITEM.subclass),
        inventoryType: items.u32(row, ITEM.inventoryType),
        icon: icon ? `Interface\\Icons\\${icon}` : "",
        display: items.u32(row, ITEM.display),
        sheath: items.u32(row, ITEM.sheath),
      });
    }
    return records;
  }

  #load(locale: ClientLocale): Promise<{ items: Dbc; displays: Dbc }> {
    let tables = this.#tables.get(locale);
    if (!tables) {
      tables = (async () => {
        const dbc = async (file: string) => {
          const bytes = await this.#files.read(locale, `DBFilesClient\\${file}`);
          if (!bytes) throw new Error(`The ${locale} client has no ${file}`);
          return new Dbc(bytes, file);
        };
        const [items, displays] = await Promise.all([dbc("Item.dbc"), dbc("ItemDisplayInfo.dbc")]);
        return { items, displays };
      })();
      tables.catch(() => this.#tables.delete(locale));
      this.#tables.set(locale, tables);
    }
    return tables;
  }
}
