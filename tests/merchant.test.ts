// Vendors (src/world/Merchant.ts) with the packets as AzerothCore writes and reads them.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Merchant } from "../src/world/Merchant.ts";

test("merchant: the list, a purchase counted in stacks, selling, buyback from the player's fields", async () => {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: [number, number[]][] = [];
  const events: string[] = [];
  const fields = new Map<number, number>([[F.PLAYER_FIELD_VENDORBUYBACK_SLOT_1, 0x55], [F.PLAYER_FIELD_VENDORBUYBACK_SLOT_1 + 1, 0x4000000], [F.PLAYER_FIELD_BUYBACK_PRICE_1, 4]]);
  const merchant = new Merchant({
    session: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode: number, payload: Uint8Array) => { sent.push([opcode, [...payload]]); }, waitFor: () => Promise.reject(new Error("no")) } as never,
    emit: (event, ...args) => events.push([event, ...args].join(" ")),
    text: (name) => ({ ERR_NOT_ENOUGH_MONEY: "Ihr habt nicht genug Geld." } as Record<string, string>)[name],
    playerFields: () => fields, npcFlags: () => 0x1080, setNpc: () => {}, load: async () => {}, log: () => {},
  });
  const receive = (opcode: number, writer: PacketWriter) => handlers.get(opcode)!({ opcode, payload: writer.toUint8Array() });
  const row = (w: PacketWriter, slot: number, item: number, price: number, stack: number) => w.u32(slot).u32(item).u32(0).i32(-1).u32(price).u32(0).u32(stack).u32(0);
  const list = new PacketWriter().u64(7n).u8(2);
  row(list, 1, 159, 23, 5); row(list, 2, 2512, 9, 200);
  receive(OPCODES.SMSG_LIST_INVENTORY, list);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events, ["MERCHANT_SHOW"]);
  assert.equal(merchant.items[1]!.stack, 200);
  merchant.buy(2);
  merchant.buy(1, 12);
  const buys = sent.filter(([opcode]) => opcode === OPCODES.CMSG_BUY_ITEM).map(([, bytes]) => new DataView(Uint8Array.from(bytes).buffer).getUint32(16, true));
  assert.deepEqual(buys, [1, 3], "one purchase, then twelve items as three stacks of five");
  merchant.sell(0x99n);
  assert.equal(sent.at(-1)![0], OPCODES.CMSG_SELL_ITEM);
  assert.deepEqual(merchant.buybackItems(), [{ guid: 0x0400000000000055n, price: 4 }]);
  assert.equal(merchant.canRepair(), true);
  receive(OPCODES.SMSG_BUY_FAILED, new PacketWriter().u64(7n).u32(159).u8(2));
  assert.equal(events.at(-1), "UI_ERROR_MESSAGE Ihr habt nicht genug Geld.");
  merchant.close();
  assert.equal(events.at(-1), "MERCHANT_CLOSED");
});
