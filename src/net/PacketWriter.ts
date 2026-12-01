// Building a packet body: little-endian numbers, NUL-terminated UTF-8 strings and packed GUIDs, into
// a buffer that doubles when it fills. Each method returns the writer, so calls chain.

const utf8 = new TextEncoder();
const U64_MAX = (1n << 64n) - 1n;

export class PacketWriter {
  #buffer = new Uint8Array(64);
  #view = new DataView(this.#buffer.buffer);
  #size = 0;

  /** Bytes written so far. */
  get length(): number { return this.#size; }

  /** Makes room for `count` more bytes and answers where they go. The buffer may be replaced. */
  #grow(count: number): number {
    const start = this.#size;
    const needed = start + count;
    if (needed > this.#buffer.byteLength) {
      let capacity = this.#buffer.byteLength;
      while (capacity < needed) capacity *= 2;
      const larger = new Uint8Array(capacity);
      larger.set(this.#buffer.subarray(0, start));
      this.#buffer = larger;
      this.#view = new DataView(larger.buffer);
    }
    this.#size = needed;
    return start;
  }

  u8(value: number): this {
    const at = this.#grow(1);
    this.#view.setUint8(at, value & 0xff);
    return this;
  }

  u16(value: number): this {
    const at = this.#grow(2);
    this.#view.setUint16(at, value, true);
    return this;
  }

  u32(value: number): this {
    const at = this.#grow(4);
    this.#view.setUint32(at, value, true);
    return this;
  }

  i32(value: number): this {
    const at = this.#grow(4);
    this.#view.setInt32(at, value, true);
    return this;
  }

  u64(value: bigint): this {
    if (value < 0n || value > U64_MAX) throw new RangeError("u64 is outside the unsigned 64-bit range");
    const at = this.#grow(8);
    this.#view.setBigUint64(at, value, true);
    return this;
  }

  f32(value: number): this {
    const at = this.#grow(4);
    this.#view.setFloat32(at, value, true);
    return this;
  }

  /** A mask with one bit per non-zero byte of the GUID, then those bytes, lowest first. */
  packedGuid(value: bigint): this {
    const present: number[] = [];
    let mask = 0;
    for (let index = 0; index < 8; index++) {
      const byte = Number((value >> BigInt(8 * index)) & 0xffn);
      if (byte === 0) continue;
      mask |= 1 << index;
      present.push(byte);
    }
    this.u8(mask);
    present.forEach((byte) => this.u8(byte));
    return this;
  }

  bytes(value: Uint8Array): this {
    const at = this.#grow(value.byteLength);
    this.#buffer.set(value, at);
    return this;
  }

  cString(value: string): this {
    if (value.includes("\0")) throw new TypeError("A C string cannot contain a null byte");
    this.bytes(utf8.encode(value));
    return this.u8(0);
  }

  /** A copy of what was written. */
  toUint8Array(): Uint8Array {
    return this.#buffer.slice(0, this.#size);
  }
}
