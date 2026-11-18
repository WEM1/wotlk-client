// Little-endian packet reading. Ported from the old project (src/protocol/PacketReader.ts).

const decoder = new TextDecoder();
const scratch = new DataView(new ArrayBuffer(8));

/** A 64-bit GUID from its two 32-bit words. */
export function guidFromWords(low: number, high: number): bigint {
  scratch.setUint32(0, low, true);
  scratch.setUint32(4, high, true);
  return scratch.getBigUint64(0, true);
}

export class PacketReader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  #offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get offset(): number {
    return this.#offset;
  }

  get remaining(): number {
    return this.#bytes.byteLength - this.#offset;
  }

  #take(length: number): number {
    if (!Number.isInteger(length) || length < 0 || length > this.remaining) {
      throw new RangeError(`Packet underflow at ${this.#offset}: need ${length}, have ${this.remaining}`);
    }
    const offset = this.#offset;
    this.#offset += length;
    return offset;
  }

  u8(): number { return this.#view.getUint8(this.#take(1)); }
  u16(): number { return this.#view.getUint16(this.#take(2), true); }
  u32(): number { return this.#view.getUint32(this.#take(4), true); }
  i32(): number { return this.#view.getInt32(this.#take(4), true); }
  u64(): bigint { return this.#view.getBigUint64(this.#take(8), true); }
  f32(): number { return this.#view.getFloat32(this.#take(4), true); }

  bytes(length: number): Uint8Array {
    const offset = this.#take(length);
    return this.#bytes.slice(offset, offset + length);
  }

  cString(): string {
    const end = this.#bytes.indexOf(0, this.#offset);
    if (end < 0) throw new RangeError(`Unterminated string at ${this.#offset}`);
    const value = decoder.decode(this.#bytes.subarray(this.#offset, end));
    this.#offset = end + 1;
    return value;
  }

  /** A mask byte, then one byte per set bit, low byte first. */
  packedGuid(): bigint {
    const mask = this.u8();
    if (mask === 0) return 0n;
    let low = 0;
    let high = 0;
    for (let index = 0; index < 4; index++) if (mask & (1 << index)) low |= this.u8() << (index * 8);
    for (let index = 4; index < 8; index++) if (mask & (1 << index)) high |= this.u8() << ((index - 4) * 8);
    return guidFromWords(low, high);
  }

  assertFinished(): void {
    if (this.remaining !== 0) throw new RangeError(`${this.remaining} unread packet bytes`);
  }
}
