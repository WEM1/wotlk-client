import assert from "node:assert/strict";
import test from "node:test";
import { PacketReader } from "../src/net/PacketReader.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";

test("the writer keeps every byte across buffer growth, for each write kind", () => {
  // Cross the initial 64-byte buffer with each kind of write, at every alignment.
  for (let lead = 0; lead < 70; lead++) {
    const writer = new PacketWriter();
    for (let index = 0; index < lead; index++) writer.u8(index);
    writer.u8(0xab).u16(0x1234).u32(0xdeadbeef).i32(-2).u64(0x0102030405060708n).f32(1.5)
      .bytes(Uint8Array.from({ length: 100 }, (_, index) => index)).cString("Grüße");
    const reader = new PacketReader(writer.toUint8Array());
    for (let index = 0; index < lead; index++) assert.equal(reader.u8(), index & 0xff, `lead ${lead} byte ${index}`);
    assert.equal(reader.u8(), 0xab);
    assert.equal(reader.u16(), 0x1234);
    assert.equal(reader.u32(), 0xdeadbeef);
    assert.equal(reader.i32(), -2);
    assert.equal(reader.u64(), 0x0102030405060708n);
    assert.equal(reader.f32(), 1.5);
    assert.deepEqual([...reader.bytes(100)], Array.from({ length: 100 }, (_, index) => index));
    assert.equal(reader.cString(), "Grüße");
    reader.assertFinished();
  }
});

test("the reader reports underflow and packed GUIDs round-trip their mask", () => {
  assert.throws(() => new PacketReader(new Uint8Array(3)).u32(), /Packet underflow/);
  const reader = new PacketReader(Uint8Array.of(0b1000_0001, 0x2a, 0xf1));
  assert.equal(reader.packedGuid(), 0xf1000000_0000002an);
});
