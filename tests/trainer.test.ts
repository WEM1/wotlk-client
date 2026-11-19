// Trainers (src/world/Trainer.ts) with SMSG_TRAINER_LIST as AzerothCore writes it.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Trainer } from "../src/world/Trainer.ts";

test("trainer: the list grouped by skill line, a purchase, collapsing without re-entering", async () => {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: number[] = [];
  const events: string[] = [];
  const lines = new Map([[6673, "Furor"], [100, "Waffen"], [2687, "Furor"]]);
  const trainer = new Trainer({
    session: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode: number) => { sent.push(opcode); }, waitFor: () => Promise.reject(new Error("no")) } as never,
    emit: (event) => events.push(event), setNpc: () => {}, load: async () => {}, log: () => {},
    spell: (id) => ({ skillLines: [{ id: 1, category: 7, name: lines.get(id) ?? "" }] } as never),
  });
  const list = new PacketWriter().u64(9n).u32(0).u32(3);
  for (const [spell, state, cost, level] of [[6673, 0, 9, 1], [100, 1, 95, 4], [2687, 2, 0, 1]]) {
    list.u32(spell!).u8(state!).u32(cost!).u32(0).u32(0).u8(level!).u32(0).u32(0).u32(0).u32(0).u32(0);
  }
  list.cString("Hallo, $gKrieger!:Kriegerin!;");
  handlers.get(OPCODES.SMSG_TRAINER_LIST)!({ opcode: OPCODES.SMSG_TRAINER_LIST, payload: list.toUint8Array() });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events, ["TRAINER_SHOW"]);
  // "used" is filtered out by default: Furor (6673), Waffen (100).
  const rows = trainer.rows().map((row) => ("header" in row ? `[${row.header}]` : row.service.spell));
  assert.deepEqual(rows, ["[Furor]", 6673, "[Waffen]", 100]);
  trainer.buy(trainer.spells[0]!);
  assert.deepEqual(sent, [OPCODES.CMSG_TRAINER_BUY_SPELL]);
  trainer.collapse("Furor", false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events, ["TRAINER_SHOW"], "expanding an expanded line changes nothing");
  trainer.collapse("Furor", true);
  assert.deepEqual(events, ["TRAINER_SHOW"], "the update comes after the call");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events, ["TRAINER_SHOW", "TRAINER_UPDATE"]);
  assert.deepEqual(trainer.rows().map((row) => ("header" in row ? `[${row.header}]` : row.service.spell)), ["[Furor]", "[Waffen]", 100]);
});
