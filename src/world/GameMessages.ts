// The client's game messages by number (FUN_005216f0 of Wow.exe 12340): the row of the table at
// 0xac8af0 (src/generated/game-messages.ts) names the GlobalStrings text and how it is shown:
// 0 a chat line of the row's chat type (CHAT_MSG_SYSTEM for type 0), 1 UI_INFO_MESSAGE, 2
// UI_ERROR_MESSAGE (events 0xbc, 0xbb), 3 the console (not shown here). The text is filled in with
// the arguments, printf style. Not built: the row's sound.

import { GAME_MESSAGES } from "../generated/game-messages.ts";
import { fill } from "./Quests.ts";

export interface GameMessageHost {
  /** A GlobalStrings text of the interface's locale. */
  text(key: string): string | undefined;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** The chat event name for a chat type number (0 SYSTEM, 26 SKILL, …), if known. */
  chatEvent(type: number): string | undefined;
}

/** Shows game message `index` with its arguments; answers the text shown, if any. */
export function showGameMessage(host: GameMessageHost, index: number, ...args: (string | number)[]): string | undefined {
  const row = GAME_MESSAGES[index];
  if (!row || row[0] === "") return undefined;
  const format = host.text(row[0]);
  if (format === undefined) return undefined;
  const text = fill(format, ...args);
  if (row[1] === 0) {
    const event = host.chatEvent(row[2]);
    if (event) host.emit(event, text, "", "", "", "", "", 0, 0, "", 0, 0, "");
  } else if (row[1] === 1) {
    if (text !== "") host.emit("UI_INFO_MESSAGE", text);
  } else if (row[1] === 2) {
    if (text !== "") host.emit("UI_ERROR_MESSAGE", text);
  }
  return text;
}

/** Message numbers the group code shows (rows of the table at 0xac8af0). */
export const MESSAGE = {
  INVITE_PLAYER_S: 0x3f, INVITE_SELF: 0x40, INVITED_TO_GROUP_SS: 0x41, INVITED_ALREADY_IN_GROUP_SS: 0x42,
  ALREADY_IN_GROUP_S: 0x43, NEW_LEADER_S: 0x45, NEW_LEADER_YOU: 0x46, NEW_GUIDE_S: 0x47, NEW_GUIDE_YOU: 0x48,
  LEFT_GROUP_S: 0x49, LEFT_GROUP_YOU: 0x4a, GROUP_DISBANDED: 0x4b, DECLINE_GROUP_S: 0x4c, JOINED_GROUP_S: 0x4d,
  UNINVITE_YOU: 0x4e, BAD_PLAYER_NAME_S: 0x4f, NOT_IN_GROUP: 0x50, TARGET_NOT_IN_GROUP_S: 0x51,
  TARGET_NOT_IN_INSTANCE_S: 0x52, GROUP_FULL: 0x53, NOT_LEADER: 0x54, RAID_MEMBER_ADDED_S: 0x1b7, RAID_MEMBER_REMOVED_S: 0x1b8,
  LOOT_METHOD: [0xf5, 0xf6, 0xf7, 0xf8, 0xf9], LOOT_THRESHOLD_S: 0xfa, MASTER_LOOTER_S: 0xfb,
  GENERIC_NO_TARGET: 0xc7, INVALID_RAID_TARGET: 0x1f2, RAID_LEADER_READY_CHECK_START_S: 0x1f3, READY_CHECK_IN_PROGRESS: 0x1f4,
  READY_CHECK_THROTTLED: 0x1f5, SPECIFY_MASTER_LOOTER: 0xfc,
} as const;
