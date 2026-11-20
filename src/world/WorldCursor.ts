// The pointer over the 3D world (Wow.exe 0x4f7a50, which the engine runs for the unit under the
// cursor): an id of SetCursor's list (1 POINT .. 26 VEHICLE; +26 its UNABLE twin), as the client
// chooses it, in this order:
// - A friendly unit with NPC flags (UNIT_NPC_FLAGS), "unable" beyond its combat reach + 4 yards
//   (the squared distance against (UNIT_FIELD_COMBATREACH + 4)^2): repair 0x1000 RepairNPC, innkeeper
//   0x10000 Innkeeper, flight master 0x2000 Taxi, trainer 0x10 Trainer, spirit healer or guide
//   0x4000 / 0x8000 Speak, banker 0x20000 or guild banker 0x800000 Buy, petitioner 0x40000, tabard
//   designer 0x80000 or battlemaster 0x100000 Speak, auctioneer 0x200000 Buy, stable master
//   0x400000 Speak, vendor 0x80 Pickup, gossip 0x1 Speak, spell click 0x1000000 Interact.
// - A lootable corpse (UNIT_DYNAMIC_FLAGS 0x1): Pickup within reach (LootAll when auto loot is on),
//   else its unable twin.
// - A skinnable one (UNIT_FLAG_SKINNABLE 0x04000000): Skin (the skinning skill's kind picks Mine,
//   GatherHerbs or Skin; only Skin is built).
// - An attackable one: Attack; UnableAttack beyond reach.
// - Anything else: the default (0x616920).
// Before the NPC flags (0x715ea0): a quest giver's status (unit +0x90, SMSG_QUESTGIVER_STATUS; 0x744640)
// 2-5, 7, 8 Quest, 6 QuestRepeatable, 9-10 QuestTurnIn; else the creature's own pointer (its IconName,
// the creature cache record's +8): a name of the file table (0x616280, "Unable" before it beyond
// reach), else its own file Interface\Cursor\[Unable]<name>.blp (0x715f20).
// Not built: player corpses' race skins (the table at 0x9f9864), vehicles (0x723050), and the weapon
// reach of the attack test (0x4f5f40: taken as melee reach 5 yards + combat reaches).

import { cursorIdByFile } from "../ui/cursorFiles.ts";

export const CURSOR = { quest: 23, questRepeatable: 24, questTurnIn: 25, point: 1, buy: 3, attack: 4, interact: 5, speak: 6, pickup: 8, taxi: 9, trainer: 10, skin: 12, lootAll: 16, repairNpc: 18, innkeeper: 22 } as const;
const UNABLE = 26;

export interface CursorUnit {
  npcFlags: number;
  dynamicFlags: number;
  unitFlags: number;
  combatReach: number;
  dead: boolean;
  /** Friendly enough to talk to (reaction 4 and above). */
  friendly: boolean;
  attackable: boolean;
  /** Squared distance from the player. */
  distance2: number;
  /** The quest giver status the server sent (0 none). */
  questStatus?: number;
  /** The creature's IconName. */
  icon?: string | undefined;
}

const NPC_ORDER: [number, number][] = [
  [0x1000, CURSOR.repairNpc], [0x10000, CURSOR.innkeeper], [0x2000, CURSOR.taxi], [0x10, CURSOR.trainer],
  [0x4000 | 0x8000, CURSOR.speak], [0x20000 | 0x800000, CURSOR.buy], [0x40000 | 0x80000 | 0x100000, CURSOR.speak],
  [0x200000, CURSOR.buy], [0x400000, CURSOR.speak], [0x80, CURSOR.pickup], [0x1, CURSOR.speak], [0x1000000, CURSOR.interact],
];

/** The cursor id for a unit under the pointer, a file of its own, or undefined for the default. */
export function worldCursor(unit: CursorUnit, playerReach: number, autoLoot: boolean): number | string | undefined {
  const interactReach = (unit.combatReach + 4) ** 2;
  const far = unit.distance2 > interactReach;
  if (unit.friendly && !unit.dead && unit.npcFlags !== 0) {
    const status = unit.questStatus ?? 0;
    const quest = [2, 3, 4, 5, 7, 8].includes(status) ? CURSOR.quest : status === 6 ? CURSOR.questRepeatable : status === 9 || status === 10 ? CURSOR.questTurnIn : undefined;
    if (quest !== undefined) return far ? quest + UNABLE : quest;
    if (unit.icon) {
      const id = cursorIdByFile(far ? `Unable${unit.icon}` : unit.icon);
      return id ?? `Interface\\Cursor\\${far ? "Unable" : ""}${unit.icon}.blp`;
    }
    for (const [flags, cursor] of NPC_ORDER) if ((unit.npcFlags & flags) !== 0) return far ? cursor + UNABLE : cursor;
  }
  if (unit.dead && (unit.dynamicFlags & 0x1) !== 0) {
    const cursor = autoLoot ? CURSOR.lootAll : CURSOR.pickup;
    return far ? cursor + UNABLE : cursor;
  }
  if (unit.dead && (unit.unitFlags & 0x04000000) !== 0) return far ? CURSOR.skin + UNABLE : CURSOR.skin;
  if (!unit.dead && unit.attackable) {
    const reach = (5 + unit.combatReach + playerReach) ** 2;
    return unit.distance2 > reach ? CURSOR.attack + UNABLE : CURSOR.attack;
  }
  return undefined;
}
