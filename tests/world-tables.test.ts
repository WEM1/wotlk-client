// World data the in-world interface reads: client tables, Wow.exe constants, and the server's
// update objects and packed time.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { PeImage } from "../src/gateway/CVarDefaults.ts";
import { ITEM_QUALITY_HEX, ITEM_QUALITY_TABLE_ADDRESS, WorldTables } from "../src/data/WorldTables.ts";
import { parseUpdateObject, UPDATE_TYPE } from "../src/net/UpdateObject.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { unpackTime } from "../src/world/WorldClient.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("the item quality colors are Wow.exe's table at 0x00AD2A84", withClient, () => {
  const image = new PeImage(readFileSync(`${CLIENT_DIR}/Wow.exe`));
  const offset = image.offsetOf(ITEM_QUALITY_TABLE_ADDRESS)!;
  const table = ITEM_QUALITY_HEX.map((_, index) => image.stringAt(image.u32(offset + index * 4)));
  assert.deepEqual(table, [...ITEM_QUALITY_HEX]);
});

test("inventory slots, languages and map names come from the locale's DBCs", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  try {
    const tables = await WorldTables.load("deDE", async (path) => chain.read(path));
    assert.deepEqual(tables.inventorySlot("HEADSLOT"), { slot: 1, emptyTexture: "interface\\paperdoll\\UI-PaperDoll-Slot-Head.blp" });
    assert.equal(tables.inventorySlot("RangedSlot")?.slot, 18);
    assert.equal(tables.languageName(7), "Gemeinsprache");
    assert.equal(tables.mapName(0), "Östliche Königreiche");
  } finally {
    chain.close();
  }
});

test("AzerothCore's packed time unpacks to the date and time it was packed from", () => {
  // AppendPackedTime: (year-100)<<24 | month<<20 | (mday-1)<<14 | wday<<11 | hour<<6 | min (tm fields).
  const packed = (126 - 100) << 24 | 10 << 20 | (18 - 1) << 14 | 3 << 11 | 20 << 6 | 46;
  assert.deepEqual(unpackTime(packed), { minute: 46, hour: 20, weekday: 3, day: 18, month: 11, year: 2026 });
});

test("an update object's create block gives the object's position and fields", () => {
  const values = new PacketWriter()
    .u8(2).u32(1 << 24).u32(1) // two mask blocks: field 24 (health) and field 32 (max health)
    .u32(60).u32(60)
    .toUint8Array();
  const movement = new PacketWriter()
    .u16(0x0020 | 0x0001) // living, self
    .u32(0).u16(0).u32(1234) // movement flags, extra flags, time
    .f32(-8949.95).f32(-132.49).f32(83.53).f32(0) // position
    .u32(0) // fall time
    .bytes(new Uint8Array(9 * 4)) // speeds
    .toUint8Array();
  const payload = new PacketWriter()
    .u32(1) // one block
    .u8(UPDATE_TYPE.create2).u8(0x01).u8(2) // packed guid 2
    .u8(4) // TYPEID_PLAYER
    .bytes(movement).bytes(values)
    .toUint8Array();
  const [block] = parseUpdateObject(payload);
  assert.equal(block?.guid, 2n);
  assert.equal(block?.objectType, 4);
  assert.ok(Math.abs(block!.position!.x + 8949.95) < 0.01);
  assert.deepEqual([...block!.values!], [[24, 60], [32, 60]]);
});
