// The mouse pointer's images by SetCursor's names (Wow.exe 0x5104a0 lists the names, 0xad2808 the files
// Interface\Cursor\<name>.blp it loads at 0x6163b0).

/** SetCursor's names (Wow.exe 0x5104a0) by cursor id 1..52, and the file each id loads. */
const NAMES = ["POINT", "CAST", "BUY", "ATTACK", "INTERACT", "SPEAK", "INSPECT", "PICKUP", "TAXI", "TRAINER", "MINE", "SKIN",
  "GATHER", "LOCK", "MAIL", "LOOT_ALL", "REPAIR", "REPAIRNPC", "ITEM", "SKIN_HORDE", "SKIN_ALLIANCE", "INNKEEPER", "QUEST",
  "QUEST_REPEATABLE", "QUEST_TURNIN", "VEHICLE"];
const FILES = ["Point", "Cast", "Buy", "Attack", "Interact", "Speak", "Inspect", "Pickup", "Taxi", "Trainer", "Mine", "Skin",
  "GatherHerbs", "PickLock", "Mail", "LootAll", "Repair", "RepairNPC", "Item", "SkinHorde", "SkinAlliance", "Innkeeper", "Quest",
  "QuestRepeatable", "QuestTurnIn", "vehichleCursor"];

/** The file a SetCursor argument names: "ATTACK_CURSOR" -> Interface\Cursor\Attack.blp, "..._ERROR_CURSOR" the Unable one; else a path. */
/** The file of a cursor id (1 POINT .. 26 VEHICLE, 27.. their UNABLE twins), as 0x6163b0 loads them. */
export function cursorFileById(id: number): string | undefined {
  const unable = id > FILES.length;
  const file = FILES[(unable ? id - FILES.length : id) - 1];
  return file ? `Interface\\Cursor\\${unable ? "Unable" : ""}${file}.blp` : undefined;
}

export function cursorFile(name: string): string {
  const upper = name.toUpperCase();
  const error = upper.endsWith("_ERROR_CURSOR");
  const stem = upper.replace(/(_ERROR)?_CURSOR$/, "");
  const index = upper.endsWith("_CURSOR") ? NAMES.indexOf(stem) : -1;
  if (index >= 0) return `Interface\\Cursor\\${error ? "Unable" : ""}${FILES[index]}.blp`;
  return /\.blp$/i.test(name) ? name : `${name}.blp`;
}


/** A pointer file name's id (Wow.exe 0x616280: ids 1..52 against the table at 0xad2808, case ignored). */
export function cursorIdByFile(name: string): number | undefined {
  const lower = name.toLowerCase();
  for (let id = 1; id <= FILES.length * 2; id++) {
    const unable = id > FILES.length;
    const file = `${unable ? "Unable" : ""}${FILES[(unable ? id - FILES.length : id) - 1]}`;
    if (file.toLowerCase() === lower) return id;
  }
  return undefined;
}
