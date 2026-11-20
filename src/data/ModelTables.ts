// Which model a unit or game object shows (3.3.5a DBCs, from the locale's chain):
//
// - CreatureDisplayInfo.dbc: 1 model (CreatureModelData id), 3 extra display (CreatureDisplayInfoExtra,
//   the composed humanoids), 4 scale (f32), 6..8 the three skin textures (names without folder or
//   extension: the model's folder and `.blp` complete them).
// - CreatureModelData.dbc: 2 model path (often `.mdx`; the file is the `.m2`), 4 model scale (f32).
//
// A unit's model scale (Wow.exe 0x71c110): the race's own display scale for a composed humanoid
// (0x71c050, through CreatureDisplayInfoExtra and ChrRaces; 1 otherwise) x the model's scale x the
// display's scale, 1 when that is not positive; OBJECT_FIELD_SCALE_X multiplies it when drawn.
// Not built here: the composed humanoid's race factor (taken as 1).
// - GameObjectDisplayInfo.dbc: 1 model path (an M2 or a WMO).

import { Dbc } from "./Dbc.ts";

export interface CreatureModel {
  model: string;
  scale: number;
  /** Full texture paths for the model's skin textures (M2 texture types 11, 12, 13). */
  skins: [string | undefined, string | undefined, string | undefined];
  /** CreatureDisplayInfoExtra id of a composed humanoid, or 0. */
  extra: number;
}

export const MODEL_TABLE_FILES = ["CreatureDisplayInfo.dbc", "CreatureModelData.dbc", "GameObjectDisplayInfo.dbc"] as const;

export class ModelTables {
  readonly #display: Dbc;
  readonly #models: Dbc;
  readonly #gameObjects: Dbc;

  constructor(display: Dbc, models: Dbc, gameObjects: Dbc) {
    this.#display = display;
    this.#models = models;
    this.#gameObjects = gameObjects;
  }

  static async load(read: (path: string) => Promise<Uint8Array | undefined>): Promise<ModelTables> {
    const [display, models, gameObjects] = await Promise.all(MODEL_TABLE_FILES.map(async (file) => {
      const bytes = await read(`DBFilesClient\\${file}`);
      if (!bytes) throw new Error(`The client has no DBFilesClient\\${file}`);
      return new Dbc(bytes, file);
    }));
    return new ModelTables(display!, models!, gameObjects!);
  }

  creature(displayId: number): CreatureModel | undefined {
    const row = this.#display.row(displayId);
    if (row === undefined) return undefined;
    const modelRow = this.#models.row(this.#display.u32(row, 1));
    if (modelRow === undefined) return undefined;
    const model = this.#models.string(modelRow, 2).replace(/\.(mdx|mdl)$/i, ".m2");
    const folder = model.slice(0, model.lastIndexOf("\\") + 1);
    const skin = (field: number) => {
      const name = this.#display.string(row, field);
      return name ? `${folder}${name}.blp` : undefined;
    };
    const scale = this.#models.f32(modelRow, 4) * this.#display.f32(row, 4);
    return { model, scale: scale > 0 ? scale : 1, skins: [skin(6), skin(7), skin(8)], extra: this.#display.u32(row, 3) };
  }

  gameObject(displayId: number): string | undefined {
    const row = this.#gameObjects.row(displayId);
    if (row === undefined) return undefined;
    const model = this.#gameObjects.string(row, 1);
    return model ? model.replace(/\.(mdx|mdl)$/i, ".m2") : undefined;
  }
}
