// Little-endian packet writing. Ported from the old project (src/protocol/PacketWriter.ts).

const encoder = new TextEncoder();
const MAX_U64 = 0xffff_ffff_ffff_ffffn;

export class PacketWriter {
  #bytes = new Uint8Array(64);
  #length = 0;

  get length(): number {
    return this.#length;
  }

  #reserve(count: number): number {
    const at = this.#length;
    if (at + count > this.#bytes.byteLength) {
      const grown = new Uint8Array(Math.max(this.#bytes.byteLength * 2, at + count));
      grown.set(this.#bytes.subarray(0, at));
      this.#bytes = grown;
    }
    this.#length += count;
    return at;
  }

  #view(at: number, count: number): DataView {
    return new DataView(this.#bytes.buffer, this.#bytes.byteOffset + at, count);
  }

  // `#reserve` may replace `#bytes`, so it runs before `#bytes` is read: `this.#bytes[this.#reserve(1)]`
  // would evaluate the old array first and write into it.
  u8(value: number): this {
    const at = this.#reserve(1);
    this.#bytes[at] = value & 0xff;
    return this;
  }

  u16(value: number): this {
    this.#view(this.#reserve(2), 2).setUint16(0, value, true);
    return this;
  }

  u32(value: number): this {
    this.#view(this.#reserve(4), 4).setUint32(0, value, true);
    return this;
  }

  i32(value: number): this {
    this.#view(this.#reserve(4), 4).setInt32(0, value, true);
    return this;
  }

  u64(value: bigint): this {
    if (value < 0n || value > MAX_U64) throw new RangeError("u64 is outside the unsigned 64-bit range");
    this.#view(this.#reserve(8), 8).setBigUint64(0, value, true);
    return this;
  }

  f32(value: number): this {
    this.#view(this.#reserve(4), 4).setFloat32(0, value, true);
    return this;
  }

  /** A packed GUID: a mask of the non-zero bytes, then those bytes, low to high. */
  packedGuid(value: bigint): this {
    let mask = 0;
    const bytes: number[] = [];
    for (let index = 0; index < 8; index++) {
      const byte = Number((value >> BigInt(index * 8)) & 0xffn);
      if (byte !== 0) { mask |= 1 << index; bytes.push(byte); }
    }
    this.u8(mask);
    for (const byte of bytes) this.u8(byte);
    return this;
  }

  bytes(value: Uint8Array): this {
    const at = this.#reserve(value.byteLength);
    this.#bytes.set(value, at);
    return this;
  }

  cString(value: string): this {
    if (value.includes("\0")) throw new TypeError("A C string cannot contain a null byte");
    return this.bytes(encoder.encode(value)).u8(0);
  }

  toUint8Array(): Uint8Array {
    return this.#bytes.slice(0, this.#length);
  }
}
