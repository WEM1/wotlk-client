// The player's inventory from the slot fields and item/container objects (src/world/Inventory.ts),
// and the bag functions FrameXML calls (src/world/ItemApi.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { CONTAINER_FIELDS as C, ITEM_FIELDS as I, OBJECT_FIELDS as O, OPCODES, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { Inventory, INVENTORY } from "../src/world/Inventory.ts";
import { installCastApi, useItemPayload } from "../src/world/CastApi.ts";
import { Casting } from "../src/world/Casting.ts";
import { installItemApi } from "../src/world/ItemApi.ts";
import { ItemCursor } from "../src/world/ItemCursor.ts";
import { WorldState, playerFromCharacter } from "../src/world/WorldState.ts";

function world() {
  const state = new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 1, gender: 0, level: 1, zone: 12, map: 0 }));
  const put = (slot: number, guid: bigint) => {
    state.player.fields.set(F.PLAYER_FIELD_INV_SLOT_HEAD + slot * 2, Number(guid & 0xffffffffn));
    state.player.fields.set(F.PLAYER_FIELD_INV_SLOT_HEAD + slot * 2 + 1, Number(guid >> 32n));
  };
  const item = (guid: bigint, entry: number, count = 1) => state.items.set(guid, new Map([[O.OBJECT_FIELD_ENTRY, entry], [I.ITEM_FIELD_STACK_COUNT, count]]));
  // The hearthstone in the backpack's first slot, five potions in its third.
  item(0x4000000000000010n, 6948); put(INVENTORY.backpack, 0x4000000000000010n);
  item(0x4000000000000011n, 118, 5); put(INVENTORY.backpack + 2, 0x4000000000000011n);
  // A 6-slot bag in the first bag slot, with linen in its second slot.
  const bag = 0x4000000000000020n;
  state.items.set(bag, new Map([[O.OBJECT_FIELD_ENTRY, 4496], [C.CONTAINER_FIELD_NUM_SLOTS, 6],
    [C.CONTAINER_FIELD_SLOT_1 + 2, 0x21], [C.CONTAINER_FIELD_SLOT_1 + 3, 0x40000000]]));
  put(INVENTORY.bags, bag);
  item(0x4000000000000021n, 2589, 20);
  return state;
}

test("inventory: the backpack, a worn bag and its contents", () => {
  const inventory = new Inventory(world());
  assert.equal(inventory.bagSize(0), 16);
  assert.equal(inventory.bagSize(1), 6);
  assert.equal(inventory.bagSize(2), 0);
  assert.equal(inventory.bagItem(0, 1)?.entry, 6948);
  assert.deepEqual([inventory.bagItem(0, 3)?.entry, inventory.bagItem(0, 3)?.count], [118, 5]);
  assert.equal(inventory.bagItem(0, 2), undefined);
  assert.deepEqual([inventory.bagItem(1, 2)?.entry, inventory.bagItem(1, 2)?.count], [2589, 20]);
  assert.equal(inventory.bag(1)?.entry, 4496);
  // A change shows in that bag's signature only.
  const before = inventory.signatures();
  const state = world();
  state.items.get(0x4000000000000011n)!.set(I.ITEM_FIELD_STACK_COUNT, 4);
  const after = new Inventory(state).signatures();
  assert.notEqual(after[0], before[0]);
  assert.equal(after[1], before[1]);
});

test("bag functions: slots, free slots, item info, ids, the backpack's name, auto-equip and item use", () => {
  const ui = createInterface();
  try {
    const state = world();
    const sent: { opcode: number; payload: Uint8Array }[] = [];
    const events: string[] = [];
    const templates: Record<number, object> = {
      118: { entry: 118, name: "Schwacher Heiltrank", quality: 1, inventoryType: 0, flags: 0, pageText: 0, bonding: 0, startQuest: 0, spells: [] },
      2589: { entry: 2589, name: "Leinenstoff", quality: 1, inventoryType: 0, flags: 0, pageText: 0, bonding: 0, startQuest: 0, spells: [] },
      6948: { entry: 6948, name: "Ruhestein", quality: 1, inventoryType: 0, flags: 0, pageText: 0, bonding: 1, startQuest: 0,
        spells: [{ id: 8690, trigger: 0, charges: 0, cooldown: -1, category: 0, categoryCooldown: -1 }] },
      4496: { entry: 4496, name: "Kleiner brauner Beutel", quality: 1, inventoryType: 18, flags: 0, bagFamily: 0, spells: [] },
    };
    ui.runtime.lua.run('BACKPACK_TOOLTIP = "Rucksack"', "=strings");
    installItemApi(ui.runtime, {
      world: state, inventory: new Inventory(state),
      cursor: new ItemCursor({ session: { send: (opcode: number, payload: Uint8Array) => { sent.push({ opcode, payload }); } }, inventory: new Inventory(state), emit: (event, ...args) => events.push([event, ...args].join(" ")) }),
      items: { records: new Map([[118, { icon: "Interface\\Icons\\INV_Potion_49" }]]), want: async () => {}, equipped: () => undefined } as never,
      cache: { get: (entry: number) => templates[entry], byName: () => undefined } as never,
      spells: {} as never, tables: {} as never, characters: {} as never, inventoryTypes: [],
      send: (opcode, payload) => sent.push({ opcode, payload }),
    });
    const casting = new Casting({ session: { on: () => () => {} }, player: { guid: 2n }, spell: () => undefined, emit: () => {}, now: () => 0 });
    installCastApi(ui.runtime, {
      casting, spells: { nextCastCount: () => 1, records: new Map([[8690, { targets: 0 }]]) } as never, inventory: new Inventory(state),
      cache: { get: (entry: number) => templates[entry], byName: () => undefined } as never,
      send: (opcode, payload) => sent.push({ opcode, payload }),
    });
    ui.runtime.lua.run(`
      local free, family = GetContainerNumFreeSlots(0)
      local tex, count, locked, quality, readable, lootable, link = GetContainerItemInfo(0, 3)
      RESULT = table.concat({ GetContainerNumSlots(0), GetContainerNumSlots(1), free, family, tostring(GetContainerNumFreeSlots(2)),
        tex, count, quality, link, GetContainerItemID(1, 2), GetBagName(0), GetBagName(1), ContainerIDToInventoryID(1),
        ContainerIDToInventoryID(5), tostring(select("#", GetContainerItemInfo(0, 2))), tostring(pcall(ContainerIDToInventoryID, 0)) }, "|")`, "=test");
    ui.runtime.lua.getGlobal("RESULT");
    assert.equal(ui.runtime.lua.toString(-1), [16, 6, 14, 0, 0, "Interface\\Icons\\INV_Potion_49", 5, 1,
      "|cffffffff|Hitem:118:0:0:0:0:0:0:0:1|h[Schwacher Heiltrank]|h|r", 2589, "Rucksack", "Kleiner brauner Beutel", 20, 68, 0, false].join("|"));
    ui.runtime.lua.pop(1);
    // An item without an icon record shows the engine's question mark until its icon arrives.
    ui.runtime.lua.run("RESULT = (GetContainerItemInfo(0, 1))", "=test");
    ui.runtime.lua.getGlobal("RESULT");
    assert.equal(ui.runtime.lua.toString(-1), "Interface\\Icons\\INV_Misc_QuestionMark");
    ui.runtime.lua.pop(1);
    // Right-click equips an equippable item (here the potion's template made a pair of legs) and uses
    // one with a use spell (the hearthstone casts 8690); linen does nothing.
    (templates[118] as { inventoryType: number }).inventoryType = 7;
    ui.runtime.lua.run("UseContainerItem(0, 3) UseContainerItem(0, 1) UseContainerItem(1, 2)", "=test");
    assert.deepEqual(sent.map((packet) => [packet.opcode, ...packet.payload]), [[OPCODES.CMSG_AUTOEQUIP_ITEM, 255, INVENTORY.backpack + 2],
      [OPCODES.CMSG_USE_ITEM, ...useItemPayload([255, INVENTORY.backpack], 1, 8690, 0x4000000000000010n)]]);
    sent.length = 0;

    // The cursor: pick the hearthstone up (its slot locks), put it on backpack slot 5 (a swap inside the
    // player's own inventory), take the linen from the bag into the backpack (a swap between bags), split
    // two potions onto an empty slot, and store into the bag.
    const packet = () => { const p = sent.shift()!; return [p.opcode, ...p.payload]; };
    ui.runtime.lua.run(`PickupContainerItem(0, 1) LOCKED = select(3, GetContainerItemInfo(0, 1)) HAS = CursorHasItem()
      KIND, ID = GetCursorInfo() PickupContainerItem(0, 5)`, "=test");
    ui.runtime.lua.getGlobal("LOCKED"); assert.equal(ui.runtime.lua.toNumber(-1), 1); ui.runtime.lua.pop(1);
    ui.runtime.lua.getGlobal("ID"); assert.equal(ui.runtime.lua.toNumber(-1), 6948); ui.runtime.lua.pop(1);
    assert.deepEqual(packet(), [OPCODES.CMSG_SWAP_INV_ITEM, INVENTORY.backpack + 4, INVENTORY.backpack]);
    assert.deepEqual(events.slice(0, 2), ["ITEM_LOCK_CHANGED 0 1", "CURSOR_UPDATE"]);
    ui.runtime.lua.run("PickupContainerItem(1, 2) PickupContainerItem(0, 7)", "=test");
    assert.deepEqual(packet(), [OPCODES.CMSG_SWAP_ITEM, 255, INVENTORY.backpack + 6, INVENTORY.bags, 1]);
    ui.runtime.lua.run("SplitContainerItem(0, 3, 2) PickupContainerItem(0, 8)", "=test");
    assert.deepEqual(packet(), [OPCODES.CMSG_SPLIT_ITEM, 255, INVENTORY.backpack + 2, 255, INVENTORY.backpack + 7, 2, 0, 0, 0]);
    // Putting it back on its own slot cancels and sends nothing.
    ui.runtime.lua.run("PickupContainerItem(0, 3) PickupContainerItem(0, 3) RESULT = tostring(CursorHasItem())", "=test");
    assert.equal(sent.length, 0);
    ui.runtime.lua.run("PickupContainerItem(0, 3) RESULT = PutItemInBag(20)", "=test");
    assert.deepEqual(packet(), [OPCODES.CMSG_AUTOSTORE_BAG_ITEM, 255, INVENTORY.backpack + 2, INVENTORY.bags]);
    ui.runtime.lua.getGlobal("RESULT"); assert.equal(ui.runtime.lua.toNumber(-1), 1); ui.runtime.lua.pop(1);
    // A bag goes only in the bag slots.
    ui.runtime.lua.run("PickupBagFromSlot(20) CAN = tostring(CursorCanGoInSlot(21)) .. tostring(CursorCanGoInSlot(1)) ClearCursor()", "=test");
    ui.runtime.lua.getGlobal("CAN"); assert.equal(ui.runtime.lua.toString(-1), "1nil"); ui.runtime.lua.pop(1);
  } finally {
    ui.runtime.close();
  }
});

test("an unbound bind-on-equip item asks before it is worn: EQUIP_BIND_CONFIRM, then EquipPendingItem / CancelPendingEquip", () => {
  const state = world();
  // A bind-on-equip cloak in the backpack's second slot, not bound (ITEM_FIELD_FLAGS bit 0x1 clear).
  state.items.set(0x4000000000000030n, new Map([[O.OBJECT_FIELD_ENTRY, 9999], [I.ITEM_FIELD_STACK_COUNT, 1], [I.ITEM_FIELD_FLAGS, 0]]));
  state.player.fields.set(F.PLAYER_FIELD_INV_SLOT_HEAD + (INVENTORY.backpack + 1) * 2, 0x30);
  state.player.fields.set(F.PLAYER_FIELD_INV_SLOT_HEAD + (INVENTORY.backpack + 1) * 2 + 1, 0x40000000);
  const sent: number[][] = [];
  const events: string[] = [];
  const cursor = new ItemCursor({
    session: { send: (_opcode: number, payload: Uint8Array) => { sent.push([...payload]); } }, inventory: new Inventory(state),
    emit: (event, ...args) => events.push([event, ...args].join(" ")), bonding: (entry) => (entry === 9999 ? 2 : 0),
  });
  cursor.pickup({ bag: 0, slot: 2 });
  cursor.pickup({ inventory: 15 });
  assert.deepEqual(sent, [], "nothing is sent before the yes");
  assert.ok(events.includes("EQUIP_BIND_CONFIRM 0"));
  cursor.resolve(0, true);
  assert.deepEqual(sent, [[14, INVENTORY.backpack + 1]], "CMSG_SWAP_INV_ITEM onto the back slot (inventory 15)");
  assert.equal(cursor.held, undefined);
  // Cancelled: nothing is sent and the cursor is empty; a bound one (flags 0x1) is moved at once.
  cursor.pickup({ bag: 0, slot: 2 });
  cursor.pickup({ inventory: 15 });
  cursor.resolve(0, false);
  assert.equal(sent.length, 1);
  assert.equal(cursor.held, undefined);
  state.items.get(0x4000000000000030n)!.set(I.ITEM_FIELD_FLAGS, 1);
  cursor.pickup({ bag: 0, slot: 2 });
  cursor.pickup({ inventory: 15 });
  assert.equal(sent.length, 2);
});
