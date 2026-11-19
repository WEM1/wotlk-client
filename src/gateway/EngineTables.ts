// Tables Wow.exe 12340 keeps for the chat that the interface has no file for: the default color of
// each chat type, and which message groups a new character's first chat window shows. The addresses
// are this build's (the client is fixed at 3.3.5a 12340); every entry is checked as it is read, so a
// different executable fails loudly instead of yielding garbage.
//
//   0x009FA558  62 records of 76 bytes: char name[64]; u8 r, g, b, pad; u32; u32   (SYSTEM … BN_INLINE_TOAST_CONVERSATION)
//   0x009FB7C0  12-byte records: char* group; u32 inFirstWindow; u32 category      (SYSTEM … COMBAT_MISC_INFO)
//   0x00AC7FD8  char*[29]: the INVTYPE_* token of each inventory type ("" for 0, INVTYPE_HEAD … INVTYPE_RELIC);
//               GetItemInfo's equip location, and the slot name in item tooltips (GlobalStrings)

import { PeImage } from "./CVarDefaults.ts";

export const CHAT_COLOR_TABLE = { address: 0x009fa558, stride: 76, count: 62 } as const;
export const CHAT_GROUP_TABLE = { address: 0x009fb7c0, stride: 12 } as const;
export const INVENTORY_TYPE_TABLE = { address: 0x00ac7fd8, count: 29 } as const;

export interface ChatTypeColor { name: string; r: number; g: number; b: number }
export interface ChatGroupDefault { name: string; inFirstWindow: boolean }
export interface EngineTables {
  chatTypes: ChatTypeColor[];
  chatGroups: ChatGroupDefault[];
  /** INVTYPE_* tokens by inventory type; index 0 (not equippable) is "". */
  inventoryTypes: string[];
}

const CHAT_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export function readEngineTables(bytes: Uint8Array): EngineTables {
  const image = new PeImage(bytes);
  const chatTypes: ChatTypeColor[] = [];
  const colors = image.offsetOf(CHAT_COLOR_TABLE.address);
  if (colors === undefined) throw new Error("Wow.exe has no chat color table at the 12340 address");
  for (let index = 0; index < CHAT_COLOR_TABLE.count; index++) {
    const at = colors + index * CHAT_COLOR_TABLE.stride;
    const name = image.stringAt(image.addressOf(at), 64);
    if (!name || !CHAT_NAME.test(name)) throw new Error(`Wow.exe's chat color table has no chat type at entry ${index}`);
    chatTypes.push({ name, r: image.u8(at + 64) / 255, g: image.u8(at + 65) / 255, b: image.u8(at + 66) / 255 });
  }
  const chatGroups: ChatGroupDefault[] = [];
  const groups = image.offsetOf(CHAT_GROUP_TABLE.address);
  if (groups === undefined) throw new Error("Wow.exe has no chat group table at the 12340 address");
  for (let at = groups; ; at += CHAT_GROUP_TABLE.stride) {
    const name = image.stringAt(image.u32(at), 64);
    if (!name || !CHAT_NAME.test(name)) break;
    chatGroups.push({ name, inFirstWindow: image.u32(at + 4) === 1 });
  }
  if (chatGroups[0]?.name !== "SYSTEM") throw new Error("Wow.exe's chat group table does not start with SYSTEM");
  const inventoryTypes: string[] = [];
  const tokens = image.offsetOf(INVENTORY_TYPE_TABLE.address);
  if (tokens === undefined) throw new Error("Wow.exe has no inventory type table at the 12340 address");
  for (let index = 0; index < INVENTORY_TYPE_TABLE.count; index++) {
    const token = image.stringAt(image.u32(tokens + index * 4), 64);
    if (token === undefined || (index > 0 && !/^INVTYPE_[A-Z0-9_]+$/.test(token))) {
      throw new Error(`Wow.exe's inventory type table has no token at entry ${index}`);
    }
    inventoryTypes.push(token);
  }
  if (inventoryTypes[0] !== "" || inventoryTypes[1] !== "INVTYPE_HEAD" || inventoryTypes[28] !== "INVTYPE_RELIC") {
    throw new Error("Wow.exe's inventory type table is not INVTYPE_HEAD … INVTYPE_RELIC");
  }
  return { chatTypes, chatGroups, inventoryTypes };
}
