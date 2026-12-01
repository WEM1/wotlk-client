// SRP6 as the 3.3.5a client logs in to an authserver: the server's fixed 256-bit prime N and
// generator g = 7, multiplier k = 3, SHA-1 throughout, every number little-endian on the wire.
//
//   x  = H(salt | H(USER ":" PASS))           v = g^x mod N   (the verifier the server stores)
//   A  = g^a mod N                            u = H(A | B)
//   S  = (B - k·v)^(a + u·x) mod N            K = interleaved hash of S (sessionKeyFromSecret)
//   M1 = H(H(N) xor H(g) | H(USER) | salt | A | B | K)        M2 = H(A | M1 | K)
//
// The account name and password are upper-cased in the ASCII range only, as the client does.

import { sha1Of } from "./Sha1.ts";

const ascii = new TextEncoder();

export const WOW_N = 0x894b645e89e1535bbdad5b8b290650530801b18ebfbf5e8fab3c82872a3e9bb7n;
export const WOW_G = 7n;
const K = 3n;
const KEY_BYTES = 32;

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

/** a-z to A-Z, nothing else. */
export function uppercaseBasicLatin(value: string): string {
  let out = "";
  for (const character of value) out += character >= "a" && character <= "z" ? character.toUpperCase() : character;
  return out;
}

/** The unsigned integer whose least significant byte comes first. */
export function littleEndianToBigInt(bytes: Uint8Array): bigint {
  let hex = "";
  for (let index = bytes.byteLength - 1; index >= 0; index--) hex += bytes[index]!.toString(16).padStart(2, "0");
  return hex === "" ? 0n : BigInt(`0x${hex}`);
}

/** `value` as exactly `length` little-endian bytes; a RangeError when it is negative or too large. */
export function bigIntToLittleEndian(value: bigint, length: number): Uint8Array {
  if (value < 0n) throw new RangeError("Cannot encode a negative bigint");
  const hex = value.toString(16);
  if (hex.length > length * 2 && value !== 0n) throw new RangeError(`Bigint does not fit in ${length} bytes`);
  const padded = hex.padStart(length * 2, "0");
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) {
    const at = padded.length - 2 * (index + 1);
    bytes[index] = parseInt(padded.slice(at, at + 2), 16);
  }
  return bytes;
}

/** base^exponent mod modulus, by squaring from the exponent's top bit down. */
export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus <= 0n || exponent < 0n) throw new RangeError("Invalid modular exponentiation");
  const reduced = ((base % modulus) + modulus) % modulus;
  let result = 1n % modulus;
  for (const bit of exponent.toString(2)) {
    result = (result * result) % modulus;
    if (bit === "1") result = (result * reduced) % modulus;
  }
  return exponent === 0n ? 1n % modulus : result;
}

/**
 * The 40-byte session key from the 32-byte secret S: leading zero bytes are dropped (an even number of
 * them, so the halves stay aligned), the even- and odd-indexed bytes of the rest are hashed apart, and
 * the two digests are woven together byte by byte.
 */
export function sessionKeyFromSecret(secret: Uint8Array): Uint8Array {
  if (secret.byteLength !== KEY_BYTES) throw new RangeError("WoW SRP secret must be 32 bytes");
  let skip = secret.findIndex((byte) => byte !== 0);
  if (skip < 0) skip = KEY_BYTES;
  skip += skip % 2;
  const rest = secret.subarray(skip);
  const half = (parity: number) => rest.filter((_byte, index) => index % 2 === parity);
  const [evenDigest, oddDigest] = [sha1Of(half(0)), sha1Of(half(1))];
  const key = new Uint8Array(2 * evenDigest.byteLength);
  evenDigest.forEach((byte, index) => { key[2 * index] = byte; key[2 * index + 1] = oddDigest[index]!; });
  return key;
}

/** x = H(salt | H(USER:PASS)) as a little-endian integer. */
export function srpPrivateX(username: string, password: string, salt: Uint8Array): bigint {
  const credentials = ascii.encode(`${uppercaseBasicLatin(username)}:${uppercaseBasicLatin(password)}`);
  return littleEndianToBigInt(sha1Of(salt, sha1Of(credentials)));
}

/** The verifier AzerothCore keeps in `account.verifier`: g^x mod N, 32 bytes little-endian. */
export function srpVerifier(username: string, password: string, salt: Uint8Array): Uint8Array {
  return bigIntToLittleEndian(modPow(WOW_G, srpPrivateX(username, password, salt), WOW_N), KEY_BYTES);
}

/** A, M1, the expected M2 and the session key for a challenge; `privateKey` is a (19 random bytes by default). */
export function computeSrpProof(
  usernameInput: string,
  passwordInput: string,
  challenge: SrpChallenge,
  privateKey: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(19)),
): SrpProof {
  const { B: serverB, g: generator, N: prime, salt } = challenge;
  const N = littleEndianToBigInt(prime);
  const g = littleEndianToBigInt(generator);
  if (prime.byteLength !== KEY_BYTES || N !== WOW_N || generator.byteLength !== 1 || g !== WOW_G) {
    throw new Error("Authserver supplied unsupported SRP6 parameters");
  }
  const B = littleEndianToBigInt(serverB);
  if (serverB.byteLength !== KEY_BYTES || B % N === 0n || salt.byteLength !== KEY_BYTES) {
    throw new Error("Authserver supplied an invalid SRP6 challenge");
  }
  const a = littleEndianToBigInt(privateKey);
  if (a === 0n) throw new Error("SRP6 private key cannot be zero");

  const user = uppercaseBasicLatin(usernameInput);
  const A = bigIntToLittleEndian(modPow(g, a, N), KEY_BYTES);
  const u = littleEndianToBigInt(sha1Of(A, serverB));
  if (u === 0n) throw new Error("SRP6 scrambling parameter cannot be zero");
  const x = srpPrivateX(user, passwordInput, salt);
  const base = (((B - K * modPow(g, x, N)) % N) + N) % N;
  const sessionKey = sessionKeyFromSecret(bigIntToLittleEndian(modPow(base, a + u * x, N), KEY_BYTES));

  const hashN = sha1Of(prime);
  const hashG = sha1Of(generator);
  for (let index = 0; index < hashN.byteLength; index++) hashN[index] = hashN[index]! ^ hashG[index]!;
  const M1 = sha1Of(hashN, sha1Of(ascii.encode(user)), salt, A, serverB, sessionKey);
  return { A, M1, M2: sha1Of(A, M1, sessionKey), sessionKey };
}

/** Byte-wise equality that looks at every byte (for the server's proof). */
export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  return left.reduce((difference, byte, index) => difference | (byte ^ right[index]!), 0) === 0;
}
