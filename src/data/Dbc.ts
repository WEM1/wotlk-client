// The client's database files (DBFilesClient\*.dbc, format WDBC): a header, fixed-size records of
// 32-bit fields, and a string block. Localized strings are 16 string offsets (one per client locale
// slot) plus a flags field; a locale's archive fills its own slot.

import { DBC_SLOT, type ClientLocale } from "../locale/ClientLocale.ts";

const MAGIC = 0x43424457; // "WDBC", little-endian
const HEADER_SIZE = 20;
const decoder = new TextDecoder();

export class DbcFormatError extends Error {
  constructor(name: string, problem: string) {
    super(`${name} is not a valid DBC file: ${problem}`);
    this.name = "DbcFormatError";
  }
}

export class Dbc {
  readonly name: string;
  readonly recordCount: number;
  readonly fieldCount: number;
  readonly #view: DataView;
  readonly #bytes: Uint8Array;
  readonly #recordSize: number;
  readonly #strings: number;
  readonly #stringSize: number;
  readonly #rowById = new Map<number, number>();

  /**
   * `byteFields`: the table packs some fields into bytes (CharStartOutfit's race, class, sex and
   * outfit share one u32; the header counts them one by one), so its fields are read as the
   * record's 4-byte words.
   */
  constructor(bytes: Uint8Array, name: string, options: { byteFields?: boolean } = {}) {
    this.name = name;
    if (bytes.byteLength < HEADER_SIZE) throw new DbcFormatError(name, "shorter than its header");
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (this.#view.getUint32(0, true) !== MAGIC) throw new DbcFormatError(name, "no WDBC signature");
    this.recordCount = this.#view.getUint32(4, true);
    this.#recordSize = this.#view.getUint32(12, true);
    this.fieldCount = options.byteFields ? this.#recordSize / 4 : this.#view.getUint32(8, true);
    this.#stringSize = this.#view.getUint32(16, true);
    if (this.#recordSize !== this.fieldCount * 4) throw new DbcFormatError(name, `record size ${this.#recordSize} for ${this.fieldCount} fields`);
    this.#strings = HEADER_SIZE + this.recordCount * this.#recordSize;
    if (this.#strings + this.#stringSize !== bytes.byteLength) throw new DbcFormatError(name, "size does not match its header");
    // Field 0 is the record's id in every table this client reads.
    for (let row = 0; row < this.recordCount; row++) this.#rowById.set(this.u32(row, 0), row);
  }

  /** The row holding the record with this id. */
  row(id: number): number | undefined {
    return this.#rowById.get(id);
  }

  u32(row: number, field: number): number {
    return this.#view.getUint32(this.#offset(row, field), true);
  }

  i32(row: number, field: number): number {
    return this.#view.getInt32(this.#offset(row, field), true);
  }

  f32(row: number, field: number): number {
    return this.#view.getFloat32(this.#offset(row, field), true);
  }

  /** A plain string field (an offset into the string block). */
  string(row: number, field: number): string {
    const start = this.u32(row, field);
    if (start >= this.#stringSize) throw new DbcFormatError(this.name, `string offset ${start} outside the string block`);
    const from = this.#strings + start;
    let end = from;
    while (end < this.#strings + this.#stringSize && this.#bytes[end] !== 0) end++;
    return decoder.decode(this.#bytes.subarray(from, end));
  }

  /** A localized string starting at `field`: the slot of `locale`. */
  localized(row: number, field: number, locale: ClientLocale): string {
    return this.string(row, field + DBC_SLOT[locale]);
  }

  #offset(row: number, field: number): number {
    if (row < 0 || row >= this.recordCount || field < 0 || field >= this.fieldCount) {
      throw new RangeError(`${this.name}: no field ${field} in row ${row}`);
    }
    return HEADER_SIZE + row * this.#recordSize + field * 4;
  }
}
