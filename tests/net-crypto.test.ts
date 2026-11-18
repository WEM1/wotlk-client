import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { hmacSha1, sha1, sha1Of } from "../src/net/Sha1.ts";
import {
  WOW_G, WOW_N, bigIntToLittleEndian, computeSrpProof, littleEndianToBigInt, modPow, sessionKeyFromSecret, srpVerifier,
} from "../src/net/Srp6.ts";

test("SHA-1 and HMAC-SHA1 agree with node:crypto", () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 1000]) {
    const data = randomBytes(length);
    assert.equal(Buffer.from(sha1(data)).toString("hex"), createHash("sha1").update(data).digest("hex"), `length ${length}`);
    const key = randomBytes(length % 80 + 1);
    assert.equal(Buffer.from(hmacSha1(key, data)).toString("hex"), createHmac("sha1", key).update(data).digest("hex"));
  }
});

/** The authserver's side of WoW SRP6 (k = 3), written from the protocol, not from the client code. */
function serverSide(verifier: Uint8Array, A: Uint8Array) {
  const v = littleEndianToBigInt(verifier);
  const b = littleEndianToBigInt(randomBytes(19));
  const B = (3n * v + modPow(WOW_G, b, WOW_N)) % WOW_N;
  const Bbytes = bigIntToLittleEndian(B, 32);
  return {
    B: Bbytes,
    secret(): Uint8Array {
      const u = littleEndianToBigInt(sha1Of(A, Bbytes));
      const S = modPow((littleEndianToBigInt(A) * modPow(v, u, WOW_N)) % WOW_N, b, WOW_N);
      return bigIntToLittleEndian(S, 32);
    },
  };
}

test("SRP6: client and an independent server computation agree on the shared secret", () => {
  const salt = new Uint8Array(randomBytes(32));
  const verifier = srpVerifier("tester", "Secret123", salt);
  // The client needs B before it can compute A's proof, and the server needs A for S: run the client
  // with a fixed private key so A is known up front.
  const a = new Uint8Array(randomBytes(19));
  const A = bigIntToLittleEndian(modPow(WOW_G, littleEndianToBigInt(a), WOW_N), 32);
  const server = serverSide(verifier, A);
  const challenge = { B: server.B, g: Uint8Array.of(7), N: bigIntToLittleEndian(WOW_N, 32), salt };
  const proof = computeSrpProof("TESTER", "secret123", challenge, a); // the client upper-cases both
  assert.deepEqual(proof.A, A);
  assert.equal(proof.sessionKey.byteLength, 40);

  // The server's S gives the client's session key, and the server's M1 equals the client's.
  const serverKey = sessionKeyFromSecret(server.secret());
  assert.deepEqual(proof.sessionKey, serverKey);
  const hashN = sha1Of(challenge.N);
  const hashG = sha1Of(challenge.g);
  const serverM1 = sha1Of(hashN.map((byte, index) => byte ^ hashG[index]!),
    sha1Of(new TextEncoder().encode("TESTER")), salt, A, server.B, serverKey);
  assert.deepEqual(proof.M1, serverM1);
  assert.deepEqual(proof.M2, sha1Of(A, serverM1, serverKey));

  // A wrong password gives a different key, which the server would refuse.
  const wrong = computeSrpProof("TESTER", "wrong", challenge, a);
  assert.notDeepEqual(wrong.sessionKey, serverKey);
});

test("SRP6 rejects foreign parameters", () => {
  const salt = new Uint8Array(32);
  const bad = { B: new Uint8Array(32).fill(1), g: Uint8Array.of(2), N: bigIntToLittleEndian(WOW_N, 32), salt };
  assert.throws(() => computeSrpProof("a", "b", bad), /unsupported SRP6 parameters/);
  const zeroB = { B: new Uint8Array(32), g: Uint8Array.of(7), N: bigIntToLittleEndian(WOW_N, 32), salt };
  assert.throws(() => computeSrpProof("a", "b", zeroB), /invalid SRP6 challenge/);
});
