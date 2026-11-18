// SRP6 as the 3.3.5a client and AzerothCore's authserver run it. Ported from the old project
// (src/auth/Srp6.ts); hashing is synchronous here (plain SHA-1, see Sha1.ts).

import { sha1Of } from "./Sha1.ts";

const encoder = new TextEncoder();
export const WOW_N = 0x894b645e89e1535bbdad5b8b290650530801b18ebfbf5e8fab3c82872a3e9bb7n;
export const WOW_G = 7n;

export interface SrpChallenge {
  readonly B: Uint8Array;
  readonly g: Uint8Array;
  readonly N: Uint8Array;
  readonly salt: Uint8Array;
}

export interface SrpProof {
  readonly A: Uint8Array;
  readonly M1: Uint8Array;
  readonly M2: Uint8Array;
  readonly sessionKey: Uint8Array;
}

/** The client upper-cases account names and passwords in the ASCII range only. */
export function uppercaseBasicLatin(value: string): string {
  return value.replace(/[a-z]/g, (character) => character.toUpperCase());
}

export function littleEndianToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = bytes.byteLength - 1; index >= 0; index--) value = (value << 8n) | BigInt(bytes[index]!);
  return value;
}

export function bigIntToLittleEndian(value: bigint, length: number): Uint8Array {
  if (value < 0n) throw new RangeError("Cannot encode a negative bigint");
  const output = new Uint8Array(length);
  let remaining = value;
  for (let index = 0; index < length; index++) {
    output[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  if (remaining !== 0n) throw new RangeError(`Bigint does not fit in ${length} bytes`);
  return output;
}

export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus <= 0n || exponent < 0n) throw new RangeError("Invalid modular exponentiation");
  let result = 1n;
  let factor = ((base % modulus) + modulus) % modulus;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
    power >>= 1n;
  }
  return result;
}

/** WoW's session-key derivation from the 32-byte shared secret (SHA1_Interleave). */
export function sessionKeyFromSecret(secret: Uint8Array): Uint8Array {
  if (secret.byteLength !== 32) throw new RangeError("WoW SRP secret must be 32 bytes");
  const even = new Uint8Array(16);
  const odd = new Uint8Array(16);
  for (let index = 0; index < 16; index++) {
    even[index] = secret[index * 2]!;
    odd[index] = secret[index * 2 + 1]!;
  }
  let first = 0;
  while (first < secret.byteLength && secret[first] === 0) first++;
  if (first & 1) first++;
  const halfOffset = first / 2;
  const evenHash = sha1Of(even.subarray(halfOffset));
  const oddHash = sha1Of(odd.subarray(halfOffset));
  const key = new Uint8Array(40);
  for (let index = 0; index < 20; index++) {
    key[index * 2] = evenHash[index]!;
    key[index * 2 + 1] = oddHash[index]!;
  }
  return key;
}

/** `x = SHA1(salt, SHA1(USER:PASS))` as a little-endian integer. */
export function srpPrivateX(username: string, password: string, salt: Uint8Array): bigint {
  const identity = sha1Of(encoder.encode(`${uppercaseBasicLatin(username)}:${uppercaseBasicLatin(password)}`));
  return littleEndianToBigInt(sha1Of(salt, identity));
}

/** The verifier AzerothCore stores in `account.verifier` (32 bytes, little-endian). */
export function srpVerifier(username: string, password: string, salt: Uint8Array): Uint8Array {
  return bigIntToLittleEndian(modPow(WOW_G, srpPrivateX(username, password, salt), WOW_N), 32);
}

export function computeSrpProof(
  usernameInput: string,
  passwordInput: string,
  challenge: SrpChallenge,
  privateKey: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(19)),
): SrpProof {
  const username = uppercaseBasicLatin(usernameInput);
  const N = littleEndianToBigInt(challenge.N);
  const g = littleEndianToBigInt(challenge.g);
  const B = littleEndianToBigInt(challenge.B);

  if (challenge.N.byteLength !== 32 || N !== WOW_N || challenge.g.byteLength !== 1 || g !== WOW_G) {
    throw new Error("Authserver supplied unsupported SRP6 parameters");
  }
  if (challenge.B.byteLength !== 32 || B % N === 0n || challenge.salt.byteLength !== 32) {
    throw new Error("Authserver supplied an invalid SRP6 challenge");
  }

  const a = littleEndianToBigInt(privateKey);
  if (a === 0n) throw new Error("SRP6 private key cannot be zero");

  const x = srpPrivateX(username, passwordInput, challenge.salt);
  const A = bigIntToLittleEndian(modPow(g, a, N), 32);
  const u = littleEndianToBigInt(sha1Of(A, challenge.B));
  if (u === 0n) throw new Error("SRP6 scrambling parameter cannot be zero");

  const verifier = modPow(g, x, N);
  const base = ((B - 3n * verifier) % N + N) % N;
  const sessionKey = sessionKeyFromSecret(bigIntToLittleEndian(modPow(base, a + u * x, N), 32));

  const nHash = sha1Of(challenge.N);
  const gHash = sha1Of(challenge.g);
  const ngHash = nHash.map((value, index) => value ^ gHash[index]!);
  const M1 = sha1Of(ngHash, sha1Of(encoder.encode(username)), challenge.salt, A, challenge.B, sessionKey);
  const M2 = sha1Of(A, M1, sessionKey);
  return { A, M1, M2, sessionKey };
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index++) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}
