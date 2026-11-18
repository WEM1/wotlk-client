// SHA-1 and HMAC-SHA1 in plain TypeScript. Ported from the old project (src/auth/Sha1.ts).
//
// `crypto.subtle` exists only in secure contexts (HTTPS or a loopback address). SRP6 and the world
// header keys are SHA-1 throughout, so a page without `subtle` still needs these to log in.

export function sha1(bytes: Uint8Array): Uint8Array {
  const bitLength = bytes.byteLength * 8;
  // Message, 0x80, zero padding to 56 mod 64, then the 64-bit big-endian bit length.
  const padded = new Uint8Array((((bytes.byteLength + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.byteLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  view.setUint32(padded.byteLength - 4, bitLength >>> 0);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let block = 0; block < padded.byteLength; block += 64) {
    for (let index = 0; index < 16; index++) w[index] = view.getUint32(block + index * 4);
    for (let index = 16; index < 80; index++) {
      const value = w[index - 3]! ^ w[index - 8]! ^ w[index - 14]! ^ w[index - 16]!;
      w[index] = (value << 1) | (value >>> 31);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let index = 0; index < 80; index++) {
      const [f, k] = index < 20 ? [(b & c) | (~b & d), 0x5a827999]
        : index < 40 ? [b ^ c ^ d, 0x6ed9eba1]
        : index < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
        : [b ^ c ^ d, 0xca62c1d6];
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[index]!) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const digest = new Uint8Array(20);
  const out = new DataView(digest.buffer);
  [h0, h1, h2, h3, h4].forEach((word, index) => out.setUint32(index * 4, word));
  return digest;
}

const HMAC_BLOCK_BYTES = 64;

/** HMAC-SHA1 (RFC 2104). Not constant-time; its only caller keys it with public client constants. */
export function hmacSha1(key: Uint8Array, data: Uint8Array): Uint8Array {
  const block = new Uint8Array(HMAC_BLOCK_BYTES);
  block.set(key.byteLength > HMAC_BLOCK_BYTES ? sha1(key) : key);
  const inner = new Uint8Array(HMAC_BLOCK_BYTES + data.byteLength);
  const outer = new Uint8Array(HMAC_BLOCK_BYTES + 20);
  for (let index = 0; index < HMAC_BLOCK_BYTES; index++) {
    const byte = block[index]!;
    inner[index] = byte ^ 0x36;
    outer[index] = byte ^ 0x5c;
  }
  inner.set(data, HMAC_BLOCK_BYTES);
  outer.set(sha1(inner), HMAC_BLOCK_BYTES);
  return sha1(outer);
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

/** SHA-1 of the concatenated parts. */
export function sha1Of(...parts: readonly Uint8Array[]): Uint8Array {
  return sha1(concatBytes(...parts));
}
