// The authserver's packets (logon challenge, proof, realm list). Ported from the old project
// (src/auth/AuthProtocol.ts and login.ts); the locale is required here, with no default.

import { PacketReader } from "./PacketReader.ts";
import { PacketWriter } from "./PacketWriter.ts";
import { concatBytes } from "./Sha1.ts";
import { computeSrpProof, equalBytes, uppercaseBasicLatin, type SrpChallenge, type SrpProof } from "./Srp6.ts";
import type { ByteStream } from "./ByteStream.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";

const encoder = new TextEncoder();

export const AUTH_LOGON_CHALLENGE = 0x00;
export const AUTH_LOGON_PROOF = 0x01;
export const REALM_LIST = 0x10;
export const AUTH_SECURITY_PIN = 0x01;
export const AUTH_SECURITY_MATRIX = 0x02;
export const AUTH_SECURITY_TOKEN = 0x04;
export const REALM_FLAG_OFFLINE = 0x02;
export const REALM_FLAG_SPECIFY_BUILD = 0x04;

/** The client this project is: 3.3.5a build 12340. */
export const CLIENT_BUILD = 12340;

/** A refusal from the authserver; `code` is AzerothCore's `AuthResult` (see src/generated/protocol.ts). */
export class AuthProtocolError extends Error {
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "AuthProtocolError";
    this.code = code;
  }
}

/** The authserver's session proof (M2) did not match: whoever answered does not hold the verifier. */
export class AuthServerProofError extends AuthProtocolError {
  constructor() {
    super("The authserver returned an invalid SRP6 session proof");
    this.name = "AuthServerProofError";
  }
}

export interface LogonChallenge extends SrpChallenge {
  readonly securityFlags: number;
}

export interface RealmInfo {
  readonly type: number;
  readonly locked: boolean;
  readonly flags: number;
  readonly name: string;
  readonly address: string;
  readonly population: number;
  readonly characters: number;
  readonly timezone: number;
  readonly id: number;
}

function reversedAscii(value: string, includeNull: boolean): Uint8Array {
  const bytes = encoder.encode(value.split("").reverse().join(""));
  return includeNull ? concatBytes(bytes, Uint8Array.of(0)) : bytes;
}

/**
 * `AUTH_LOGON_CHALLENGE`. The locale travels in it; AzerothCore stores it in `account.locale` on a
 * successful logon, and the next world session answers server text in that language.
 */
export function buildLogonChallenge(usernameInput: string, locale: ClientLocale): Uint8Array {
  const username = encoder.encode(uppercaseBasicLatin(usernameInput));
  if (username.byteLength === 0 || username.byteLength > 16) throw new RangeError("Account name must be 1-16 bytes");
  return new PacketWriter()
    .u8(AUTH_LOGON_CHALLENGE)
    .u8(8) // protocol version as the 3.3.5a client sends it
    .u16(30 + username.byteLength)
    .bytes(Uint8Array.of(0x57, 0x6f, 0x57, 0)) // "WoW\0"
    .u8(3).u8(3).u8(5)
    .u16(CLIENT_BUILD)
    .bytes(reversedAscii("x86", true))
    .bytes(reversedAscii("Win", true))
    .bytes(reversedAscii(locale, false))
    .u32(0) // timezone bias
    .u32(0) // client IP (the server uses the socket's)
    .u8(username.byteLength)
    .bytes(username)
    .toUint8Array();
}

export function challengeSecurityExtraLength(flags: number): number {
  return (flags & AUTH_SECURITY_PIN ? 20 : 0) + (flags & AUTH_SECURITY_MATRIX ? 12 : 0) + (flags & AUTH_SECURITY_TOKEN ? 1 : 0);
}

export function parseLogonChallenge(packet: Uint8Array): LogonChallenge {
  const reader = new PacketReader(packet);
  if (reader.u8() !== AUTH_LOGON_CHALLENGE) throw new AuthProtocolError("Unexpected auth challenge command");
  reader.u8();
  const result = reader.u8();
  if (result !== 0) throw new AuthProtocolError(`Logon challenge refused with code ${result}`, result);
  const B = reader.bytes(32);
  const g = reader.bytes(reader.u8());
  const N = reader.bytes(reader.u8());
  const salt = reader.bytes(32);
  reader.bytes(16); // CRC salt for the client version proof
  const securityFlags = reader.u8();
  reader.bytes(challengeSecurityExtraLength(securityFlags));
  reader.assertFinished();
  return { B, g, N, salt, securityFlags };
}

export function buildLogonProof(proof: SrpProof, securityFlags: number): Uint8Array {
  if (securityFlags !== 0) {
    throw new AuthProtocolError("This account requires a PIN, matrix card or authenticator, which Milestone 1 does not support");
  }
  return new PacketWriter()
    .u8(AUTH_LOGON_PROOF)
    .bytes(proof.A)
    .bytes(proof.M1)
    .bytes(new Uint8Array(20)) // client version proof; the authserver does not check it without StrictVersionCheck
    .u8(0) // number of keys
    .u8(securityFlags)
    .toUint8Array();
}

export function parseLogonProof(packet: Uint8Array, expectedM2: Uint8Array): void {
  const reader = new PacketReader(packet);
  if (reader.u8() !== AUTH_LOGON_PROOF) throw new AuthProtocolError("Unexpected auth proof command");
  const result = reader.u8();
  if (result !== 0) throw new AuthProtocolError(`Logon refused with code ${result}`, result);
  const M2 = reader.bytes(20);
  reader.u32(); // account flags
  reader.u32(); // survey id
  reader.u16(); // login flags
  reader.assertFinished();
  if (!equalBytes(M2, expectedM2)) throw new AuthServerProofError();
}

export function parseRealmList(packet: Uint8Array): RealmInfo[] {
  const reader = new PacketReader(packet);
  if (reader.u8() !== REALM_LIST) throw new AuthProtocolError("Unexpected realm-list command");
  if (reader.u16() !== reader.remaining) throw new AuthProtocolError("Invalid realm-list length");
  reader.u32();
  const count = reader.u16();
  if (count > 1024) throw new AuthProtocolError(`Unreasonable realm count ${count}`);
  const realms: RealmInfo[] = [];
  for (let index = 0; index < count; index++) {
    const type = reader.u8();
    const locked = reader.u8() !== 0;
    const flags = reader.u8();
    const name = reader.cString();
    const address = reader.cString();
    const population = reader.f32();
    const characters = reader.u8();
    const timezone = reader.u8();
    const id = reader.u8();
    if (flags & REALM_FLAG_SPECIFY_BUILD) reader.bytes(5);
    realms.push({ type, locked, flags, name, address, population, characters, timezone, id });
  }
  if (reader.u8() !== 0x10 || reader.u8() !== 0x00) throw new AuthProtocolError("Invalid realm-list terminator");
  reader.assertFinished();
  return realms;
}

export interface LogonResult {
  readonly username: string;
  readonly sessionKey: Uint8Array;
  readonly realms: readonly RealmInfo[];
}

/** How far a logon got, for the status the player sees. */
export type LogonStage = "authenticated";

/** Challenge, proof and realm list over one authserver connection. */
export async function logon(
  stream: ByteStream, usernameInput: string, password: string, locale: ClientLocale,
  onStage?: (stage: LogonStage) => void,
): Promise<LogonResult> {
  const username = uppercaseBasicLatin(usernameInput);
  stream.send(buildLogonChallenge(username, locale));

  const challengeHeader = await stream.readExactly(3);
  if (challengeHeader[2] !== 0) parseLogonChallenge(challengeHeader); // throws with the result code
  const challengeBody = await stream.readExactly(116);
  const securityFlags = challengeBody[115]!;
  const securityExtra = await stream.readExactly(challengeSecurityExtraLength(securityFlags));
  const challenge = parseLogonChallenge(concatBytes(challengeHeader, challengeBody, securityExtra));

  const proof = computeSrpProof(username, password, challenge);
  stream.send(buildLogonProof(proof, challenge.securityFlags));
  const proofHeader = await stream.readExactly(2);
  if (proofHeader[1] !== 0) parseLogonProof(proofHeader, proof.M2); // throws with the result code
  parseLogonProof(concatBytes(proofHeader, await stream.readExactly(30)), proof.M2);
  onStage?.("authenticated");

  return { username, sessionKey: proof.sessionKey, realms: await readRealmList(stream) };
}

export async function readRealmList(stream: ByteStream): Promise<RealmInfo[]> {
  stream.send(new PacketWriter().u8(REALM_LIST).u32(0).toUint8Array());
  const header = await stream.readExactly(3);
  const length = header[1]! | (header[2]! << 8);
  return parseRealmList(concatBytes(header, await stream.readExactly(length)));
}
