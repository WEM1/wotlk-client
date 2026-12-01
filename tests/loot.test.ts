// The loot window (src/world/Loot.ts) with the packets as AzerothCore writes them.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { coinIcon, coinParts, Loot } from "../src/world/Loot.ts";

const TEXT: Record<string, string> = {
  GOLD_AMOUNT: "%d Gold", SILVER_AMOUNT: "%d Silber", COPPER_AMOUNT: "%d Kupfer", YOU_LOOT_MONEY: "Ihr plündert %s",
  LOOT_ITEM_SELF: "Ihr erhaltet Beute: %s.", LOOT_ITEM_SELF_MULTIPLE: "Ihr erhaltet Beute: %sx%d.", ERR_LOOT_TOO_FAR: "Zu weit.",
};

function setup() {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: [number, number[]][] = [];
  const events: string[] = [];
  const chat: string[] = [];
  const loot = new Loot({
    session: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode: number, payload: Uint8Array) => { sent.push([opcode, [...payload]]); }, waitFor: () => Promise.reject(new Error("no")) } as never,
    emit: (event, ...args) => events.push([event, ...args].join(" ")),
    text: (name) => TEXT[name],
    item: (entry) => ({ name: `item${entry}`, quality: 0, icon: `icon${entry}`, link: `[item${entry}]` }),
    load: async () => {},
    chat: (type, text) => chat.push(`${type}: ${text}`),
    player: () => 2n,
    log: () => {},
  });
  const receive = (opcode: number, writer: PacketWriter) => handlers.get(opcode)!({ opcode, payload: writer.toUint8Array() });
  return { loot, receive, sent, events, chat };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("loot: the coin row first, items after; taking each, then the window lets go", async () => {
  const { loot, receive, sent, events, chat } = setup();
  loot.open(7n);
  // 1 silver 5 copper and two items in wire slots 0 and 1.
  const item = (w: PacketWriter, slot: number, entry: number, count: number) => w.u8(slot).u32(entry).u32(count).u32(0).u32(0).u32(0).u8(0);
  const response = new PacketWriter().u64(7n).u8(1).u32(105).u8(2);
  item(response, 0, 7074, 1); item(response, 1, 4865, 3);
  receive(OPCODES.SMSG_LOOT_RESPONSE, response);
  await tick();
  assert.deepEqual(events, ["LOOT_OPENED 0"]);
  const rows = loot.rows();
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[0]!.coin, rows[0]!.name, rows[0]!.icon, rows[0]!.quality], [true, "1 Silber\n5 Kupfer", "Interface\\Icons\\INV_Misc_Coin_03", 0]);
  assert.deepEqual([rows[2]!.name, rows[2]!.count], ["item4865", 3]);
  loot.take(1);
  loot.take(3);
  assert.deepEqual(sent.slice(1).map(([opcode, bytes]) => [opcode, bytes]), [[OPCODES.CMSG_LOOT_MONEY, []], [OPCODES.CMSG_AUTOSTORE_LOOT_ITEM, [1]]]);
  receive(OPCODES.SMSG_LOOT_CLEAR_MONEY, new PacketWriter());
  receive(OPCODES.SMSG_LOOT_MONEY_NOTIFY, new PacketWriter().u32(105).u8(1));
  receive(OPCODES.SMSG_LOOT_REMOVED, new PacketWriter().u8(1));
  assert.deepEqual(events.slice(1), ["LOOT_SLOT_CLEARED 1", "LOOT_SLOT_CLEARED 3"]);
  assert.equal(loot.rows()[0], undefined, "a taken row stays a gap");
  assert.equal(loot.rows().length, 3);
  receive(OPCODES.SMSG_LOOT_REMOVED, new PacketWriter().u8(0));
  // Everything taken: CMSG_LOOT_RELEASE, and the server's answer closes the window.
  assert.deepEqual(sent.at(-1), [OPCODES.CMSG_LOOT_RELEASE, [7, 0, 0, 0, 0, 0, 0, 0]]);
  receive(OPCODES.SMSG_LOOT_RELEASE_RESPONSE, new PacketWriter().u64(7n).u8(1));
  assert.equal(events.at(-1), "LOOT_CLOSED");
  assert.deepEqual(chat, ["MONEY: Ihr plündert 1 Silber, 5 Kupfer"]);
});

test("loot: an error answer, pushed items in chat, the coin ladder", async () => {
  const { receive, events, chat } = setup();
  receive(OPCODES.SMSG_LOOT_RESPONSE, new PacketWriter().u64(7n).u8(0).u8(4));
  assert.deepEqual(events, ["UI_ERROR_MESSAGE Zu weit."]);
  const push = (count: number, player = 2n) => new PacketWriter().u64(player).u32(0).u32(0).u32(1).u8(255).u32(23).u32(7074).u32(0).u32(0).u32(count).u32(count);
  receive(OPCODES.SMSG_ITEM_PUSH_RESULT, push(1));
  receive(OPCODES.SMSG_ITEM_PUSH_RESULT, push(2));
  receive(OPCODES.SMSG_ITEM_PUSH_RESULT, push(1, 9n));
  await tick();
  assert.deepEqual(chat, ["LOOT: Ihr erhaltet Beute: [item7074].", "LOOT: Ihr erhaltet Beute: [item7074]x2."]);
  assert.deepEqual([9, 50, 500, 5000, 50000, 500000].map(coinIcon).map((path) => path.slice(-2)), ["05", "06", "03", "04", "01", "02"]);
  assert.deepEqual(coinParts(10203, (name) => TEXT[name]), ["1 Gold", "2 Silber", "3 Kupfer"]);
});

test("loot: another player's handout in sight is a LOOT_ITEM line (OnItemPushResult 0x523900)", async () => {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const chat: string[] = [];
  const text: Record<string, string> = { ...TEXT, LOOT_ITEM: "%s bekommt Beute: %s.", LOOT_ITEM_MULTIPLE: "%s bekommt Beute: %sx%d.", CREATED_ITEM: "%s stellt her: %s." };
  new Loot({
    session: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: () => {}, waitFor: () => Promise.reject(new Error("no")) } as never,
    emit: () => {}, text: (name) => text[name],
    item: (entry) => ({ name: `item${entry}`, quality: 2, icon: "", link: `[item${entry}]` }),
    load: async () => {}, chat: (type, line) => chat.push(`${type}: ${line}`), player: () => 2n, log: () => {},
    playerInSight: (guid) => (guid === 9n ? "Floleadxwslo" : undefined),
  });
  const push = (player: bigint, received: number, created: number, count: number) =>
    handlers.get(OPCODES.SMSG_ITEM_PUSH_RESULT)!({ opcode: 0, payload: new PacketWriter().u64(player).u32(received).u32(created).u32(1).u8(255).u32(23).u32(20513).u32(0).u32(0).u32(count).u32(count).toUint8Array() });
  push(9n, 0, 0, 1);      // looted (a master-loot handout)
  push(9n, 0, 0, 3);
  push(9n, 1, 0, 1);      // received (a trade, a mail): no line for another player
  push(9n, 1, 1, 1);      // created
  push(77n, 0, 0, 1);     // a player out of sight: no line
  await tick();
  assert.deepEqual(chat, ["LOOT: Floleadxwslo bekommt Beute: [item20513].", "LOOT: Floleadxwslo bekommt Beute: [item20513]x3.",
    "LOOT: Floleadxwslo stellt her: [item20513]."]);
});

test("loot: GlobalStrings formats in order and with positions", async () => {
  const { formatText } = await import("../src/world/Loot.ts");
  assert.equal(formatText("%s bekommt Beute: %sx%d.", ["A", "[x]", 3]), "A bekommt Beute: [x]x3.");
  assert.equal(formatText("%2$s für %1$s (%3$d)", ["A", "[x]", 2.7]), "[x] für A (2)");
});

test("loot: a row's server slot skips the coin row (what GiveMasterLoot sends)", async () => {
  const { loot, receive } = setup();
  loot.open(7n);
  const item = (w: PacketWriter, slot: number, entry: number) => w.u8(slot).u32(entry).u32(1).u32(0).u32(0).u32(0).u8(2);
  const response = new PacketWriter().u64(7n).u8(1).u32(250).u8(2);
  item(response, 0, 17922); item(response, 3, 4865);
  receive(OPCODES.SMSG_LOOT_RESPONSE, response);
  await tick();
  assert.deepEqual([1, 2, 3, 4].map((row) => loot.wireSlot(row)), [undefined, 0, 3, undefined], "coin, items by their wire slots, out of range");
});
