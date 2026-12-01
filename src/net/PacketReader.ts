// Reading a packet body: little-endian numbers, NUL-terminated UTF-8 strings and packed GUIDs, with
// a RangeError instead of a silent zero when a field runs past the end.

const utf8 = new TextDecoder();

/** A 64-bit GUID from its low and high 32-bit words. */
export function guidFromWords(low: number, high: number): bigint {
  return (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0);
}

export class PacketReader {
  readonly #data: Uint8Array;
  readonly #view: DataView;
  #at = 0;

  constructor(data: Uint8Array) {
    this.#data = data;
    this.#view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  /** Bytes read so far. */
  get offset(): number { return this.#at; }
  /** Bytes still to read. */
  get remaining(): number { return this.#data.byteLength - this.#at; }

  /** Moves past `size` bytes and answers where they start. */
  #advance(size: number): number {
    if (!Number.isInteger(size) || size < 0 || this.#at + size > this.#data.byteLength) {
      throw new RangeError(`Packet underflow at ${this.#at}: need ${size}, have ${this.remaining}`);
    }
    const start = this.#at;
    this.#at = start + size;
    return start;
  }

  u8(): number { return this.#data[this.#advance(1)]!; }
  u16(): number { return this.#view.getUint16(this.#advance(2), true); }
  u32(): number { return this.#view.getUint32(this.#advance(4), true); }
  i32(): number { return this.#view.getInt32(this.#advance(4), true); }
  u64(): bigint { return this.#view.getBigUint64(this.#advance(8), true); }
  f32(): number { return this.#view.getFloat32(this.#advance(4), true); }

  /** A copy of the next `size` bytes. */
  bytes(size: number): Uint8Array {
    const start = this.#advance(size);
    return this.#data.slice(start, start + size);
  }

  /** UTF-8 up to the next NUL, which is consumed. */
  cString(): string {
    let end = this.#at;
    while (end < this.#data.byteLength && this.#data[end] !== 0) end++;
    if (end === this.#data.byteLength) throw new RangeError(`Unterminated string at ${this.#at}`);
    const text = utf8.decode(this.#data.subarray(this.#at, end));
    this.#at = end + 1;
    return text;
  }

  /** A packed GUID: a mask byte, then one byte for each set bit, lowest byte first. */
  packedGuid(): bigint {
    const mask = this.u8();
    let guid = 0n;
    for (let index = 0; index < 8; index++) {
      if (mask & (1 << index)) guid |= BigInt(this.u8()) << BigInt(8 * index);
    }
    return guid;
  }

  /** Throws when bytes are left over. */
  assertFinished(): void {
    if (this.remaining !== 0) throw new RangeError(`${this.remaining} unread packet bytes`);
  }
}
