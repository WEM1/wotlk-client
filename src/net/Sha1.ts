// SHA-1 (FIPS 180-4) and HMAC-SHA1 (RFC 2104), synchronous and in plain TypeScript.
//
// The browser's `crypto.subtle` is asynchronous and exists only in secure contexts, while SRP6 and the
// world header keys need SHA-1 in the middle of synchronous code, so the client carries its own.

const BLOCK = 64;
const DIGEST = 20;

/** A streaming SHA-1: feed bytes with `update`, then take the 20-byte `digest` once. */
class Sha1Hasher {
  readonly #state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  readonly #block = new Uint8Array(BLOCK);
  readonly #words = new Uint32Array(80);
  #filled = 0;
  #total = 0;

  update(data: Uint8Array): this {
    let at = 0;
    this.#total += data.byteLength;
    while (at < data.byteLength) {
      const take = Math.min(BLOCK - this.#filled, data.byteLength - at);
      this.#block.set(data.subarray(at, at + take), this.#filled);
      this.#filled += take;
      at += take;
      if (this.#filled === BLOCK) {
        this.#compress();
        this.#filled = 0;
      }
    }
    return this;
  }

  digest(): Uint8Array {
    const bits = this.#total * 8;
    // 0x80, zeros up to 8 bytes before a block's end, then the length in bits, big-endian.
    const tail = new Uint8Array((this.#filled + 9 > BLOCK ? 2 * BLOCK : BLOCK) - this.#filled);
    tail[0] = 0x80;
    const length = new DataView(tail.buffer, tail.byteLength - 8);
    length.setUint32(0, Math.floor(bits / 2 ** 32));
    length.setUint32(4, bits >>> 0);
    this.update(tail);
    const out = new Uint8Array(DIGEST);
    const view = new DataView(out.buffer);
    for (let index = 0; index < 5; index++) view.setUint32(index * 4, this.#state[index]!);
    return out;
  }

  #compress(): void {
    const w = this.#words;
    const block = new DataView(this.#block.buffer);
    for (let t = 0; t < 16; t++) w[t] = block.getUint32(t * 4);
    for (let t = 16; t < 80; t++) w[t] = rotl(w[t - 3]! ^ w[t - 8]! ^ w[t - 14]! ^ w[t - 16]!, 1);
    const s = this.#state;
    let a = s[0]!, b = s[1]!, c = s[2]!, d = s[3]!, e = s[4]!;
    for (let t = 0; t < 80; t++) {
      let mix: number, constant: number;
      if (t < 20) { mix = (b & c) | (~b & d); constant = 0x5a827999; }
      else if (t < 40) { mix = b ^ c ^ d; constant = 0x6ed9eba1; }
      else if (t < 60) { mix = (b & c) | (b & d) | (c & d); constant = 0x8f1bbcdc; }
      else { mix = b ^ c ^ d; constant = 0xca62c1d6; }
      const next = (rotl(a, 5) + mix + e + constant + w[t]!) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = next;
    }
    s[0] = s[0]! + a; s[1] = s[1]! + b; s[2] = s[2]! + c; s[3] = s[3]! + d; s[4] = s[4]! + e;
  }
}

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

/** The SHA-1 digest of `bytes`. */
export function sha1(bytes: Uint8Array): Uint8Array {
  return new Sha1Hasher().update(bytes).digest();
}

/** SHA-1 of the parts one after another. */
export function sha1Of(...parts: readonly Uint8Array[]): Uint8Array {
  const hasher = new Sha1Hasher();
  for (const part of parts) hasher.update(part);
  return hasher.digest();
}

/** HMAC-SHA1. Not constant-time: its only caller keys it with the client's public constants. */
export function hmacSha1(key: Uint8Array, data: Uint8Array): Uint8Array {
  const padded = new Uint8Array(BLOCK);
  padded.set(key.byteLength > BLOCK ? sha1(key) : key);
  const pad = (byte: number) => padded.map((value) => value ^ byte);
  const inner = new Sha1Hasher().update(pad(0x36)).update(data).digest();
  return new Sha1Hasher().update(pad(0x5c)).update(inner).digest();
}

/** The parts joined into one array. */
export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let size = 0;
  for (const part of parts) size += part.byteLength;
  const joined = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.byteLength;
  }
  return joined;
}
