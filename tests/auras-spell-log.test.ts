// Auras (src/world/Auras.ts) and the spell side of the combat log (src/world/SpellLog.ts), with the
// packets as AzerothCore writes them.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Auras } from "../src/world/Auras.ts";
import { SpellLog } from "../src/world/SpellLog.ts";

function session() {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: number[] = [];
  return {
    port: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode: number) => { sent.push(opcode); }, waitFor: () => Promise.reject(new Error("no")) },
    receive: (opcode: number, writer: PacketWriter) => handlers.get(opcode)!({ opcode, payload: writer.toUint8Array() }),
    sent,
  };
}

test("auras: the first full list is state, later changes are logged; helpful and harmful apart", () => {
  const s = session();
  const logged: string[] = [];
  const changed: bigint[] = [];
  const auras = new Auras({ session: s.port as never, now: () => 1000, changed: (guid) => changed.push(guid), want: () => {}, logged: (event, aura) => logged.push(`${event} ${aura.spellId}`) });
  // The player (GUID 2): Battle Stance, self-cast, positive, no duration.
  s.receive(OPCODES.SMSG_AURA_UPDATE_ALL, new PacketWriter().packedGuid(2n).u8(0).u32(2457).u8(0x08 | 0x10).u8(1).u8(0));
  assert.deepEqual(logged, [], "the first list is not news");
  // A debuff from a wolf (GUID 7) with 10 s of 12 left.
  s.receive(OPCODES.SMSG_AURA_UPDATE, new PacketWriter().packedGuid(2n).u8(1).u32(71764).u8(0x80 | 0x20).u8(1).u8(2).packedGuid(7n).u32(12000).u32(10000));
  assert.deepEqual(logged, ["SPELL_AURA_APPLIED 71764"]);
  const [debuff] = auras.of(2n, true);
  assert.deepEqual([debuff!.caster, debuff!.stacks, debuff!.maxDuration, debuff!.expires], [7n, 2, 12000, 11000]);
  assert.deepEqual(auras.of(2n, false).map((aura) => aura.spellId), [2457]);
  // More stacks, then gone.
  s.receive(OPCODES.SMSG_AURA_UPDATE, new PacketWriter().packedGuid(2n).u8(1).u32(71764).u8(0x80 | 0x20).u8(1).u8(3).packedGuid(7n).u32(12000).u32(12000));
  s.receive(OPCODES.SMSG_AURA_UPDATE, new PacketWriter().packedGuid(2n).u8(1).u32(0));
  assert.deepEqual(logged.slice(1), ["SPELL_AURA_APPLIED_DOSE 71764", "SPELL_AURA_REMOVED 71764"]);
  assert.equal(changed.length, 4);
  auras.cancel(2457);
  assert.deepEqual(s.sent, [OPCODES.CMSG_CANCEL_AURA]);
});

test("spell log: damage, heal, a periodic tick and a miss, each with the spell's name", async () => {
  const s = session();
  const entries: string[] = [];
  const names = new Map([[133, { name: "Feuerball", school: 4 }]]);
  const log = new SpellLog({
    session: s.port as never,
    participant: (guid) => ({ guid, name: `u${guid}`, flags: 0 }),
    spell: (id) => names.get(id),
    want: async (ids) => { for (const id of ids) names.set(id, { name: `spell${id}`, school: 1 }); },
    log: (_time, event, source, dest, params) => entries.push(`${event} ${source.name}>${dest.name} ${JSON.stringify(params)}`),
  });
  void log;
  s.receive(OPCODES.SMSG_SPELLNONMELEEDAMAGELOG, new PacketWriter().packedGuid(7n).packedGuid(2n).u32(133).u32(25).u32(0).u8(4).u32(0).u32(3)
    .u8(0).u8(0).u32(0).u32(0x2).u8(0));
  s.receive(OPCODES.SMSG_SPELLHEALLOG, new PacketWriter().packedGuid(2n).packedGuid(2n).u32(133).u32(40).u32(5).u32(0).u8(0).u8(0));
  s.receive(OPCODES.SMSG_PERIODICAURALOG, new PacketWriter().packedGuid(7n).packedGuid(2n).u32(133).u32(1).u32(3).u32(6).u32(0).u32(4).u32(0).u32(0).u8(0));
  s.receive(OPCODES.SMSG_SPELLLOGMISS, new PacketWriter().u32(9999).u64(2n).u8(0).u32(1).u64(7n).u8(3));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(entries, [
    'SPELL_DAMAGE u2>u7 [133,"Feuerball",4,25,-1,4,3,null,null,true,null,null]',
    'SPELL_HEAL u2>u2 [133,"Feuerball",4,40,5,0,null]',
    'SPELL_PERIODIC_DAMAGE u2>u7 [133,"Feuerball",4,6,-1,4,null,null,null,null,null,null]',
    'SPELL_MISSED u2>u7 [9999,"spell9999",1,"DODGE",null]',
  ]);
});

test("spell log: SMSG_SPELLLOGEXECUTE (Wow.exe 0x6d3220): leech, interrupt, summon; an unknown effect ends it", async () => {
  const s = session();
  const entries: string[] = [];
  const names = new Map<number, { name: string; school: number }>([[5138, { name: "Drain", school: 32 }], [2139, { name: "Counterspell", school: 64 }], [133, { name: "Fireball", school: 4 }]]);
  new SpellLog({
    session: s.port as never,
    participant: (guid) => ({ guid, name: `u${guid}`, flags: 0 }),
    spell: (id) => names.get(id),
    want: async () => {},
    log: (_time, event, source, dest, params) => entries.push(`${event} ${source.name}>${dest.name} ${JSON.stringify(params)}`),
  });
  // Drain Mana: 100 mana with a multiplier of 0.5: a leech of 50.
  s.receive(OPCODES.SMSG_SPELLLOGEXECUTE, new PacketWriter().packedGuid(2n).u32(5138).u32(1).u32(8).u32(1).packedGuid(7n).u32(100).u32(0).f32(0.5));
  // Counterspell interrupting Fireball, then a summon, then effect 1 (not one the client reads) ending it.
  s.receive(OPCODES.SMSG_SPELLLOGEXECUTE, new PacketWriter().packedGuid(2n).u32(2139).u32(3)
    .u32(68).u32(1).packedGuid(7n).u32(133)
    .u32(28).u32(1).packedGuid(9n)
    .u32(1).u32(1).packedGuid(7n));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(entries, [
    'SPELL_LEECH u2>u7 [5138,"Drain",32,100,0,50]',
    'SPELL_INTERRUPT u2>u7 [2139,"Counterspell",64,133,"Fireball",4]',
    'SPELL_SUMMON u2>u9 [2139,"Counterspell",64]',
  ]);
});
