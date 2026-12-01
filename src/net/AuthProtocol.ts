// The authserver conversation of a 3.3.5a client: logon challenge, logon proof, realm list.
//
//   client  AUTH_LOGON_CHALLENGE  command 0, protocol 8, size u16, "WoW\0", version 3.3.5, build u16,
//                                 platform "x86", os "Win" and the locale, each reversed, timezone
//                                 u32, address u32, name length u8, name
//   server  AUTH_LOGON_CHALLENGE  command 0, 0, result u8; on success B[32], g length + g, N length
//                                 + N, salt[32], version salt[16], security flags u8 and their data
//   client  AUTH_LOGON_PROOF      command 1, A[32], M1[20], version proof[20], key count u8, flags u8
//   server  AUTH_LOGON_PROOF      command 1, result u8; on success M2[20], account flags u32,
//                                 survey u32, login flags u16
//   client  REALM_LIST            command 0x10, u32 0
//   server  REALM_LIST            command 0x10, size u16, u32, count u16, realms, 0x10 0x00
//
// The locale is required: AzerothCore stores it with the account, and the world session's server
// text follows it. Accounts that need a PIN, matrix card or authenticator are refused here.

import { PacketReader } from "./PacketReader.ts";
import { PacketWriter } from "./PacketWriter.ts";
import { concatBytes } from "./Sha1.ts";
import { computeSrpProof, equalBytes, uppercaseBasicLatin, type SrpChallenge, type SrpProof } from "./Srp6.ts";
import type { ByteStream } from "./ByteStream.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";

const ascii = new TextEncoder();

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
  override name = "AuthProtocolError";
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

/** The server's proof M2 was wrong: whoever answered does not hold the account's verifier. */
export class AuthServerProofError extends AuthProtocolError {
  override name = "AuthServerProofError";

  constructor() {
    super("The authserver returned an invalid SRP6 session proof");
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

/** A four-character code as the client sends it: the characters backwards, NUL-padded to 4 bytes. */
function fourCC(code: string): Uint8Array {
  const bytes = new Uint8Array(4);
  [...code].reverse().forEach((character, index) => { bytes[index] = character.charCodeAt(0); });
  return bytes;
}

/** AUTH_LOGON_CHALLENGE for an account and locale. */
export function buildLogonChallenge(usernameInput: string, locale: ClientLocale): Uint8Array {
  const name = ascii.encode(uppercaseBasicLatin(usernameInput));
  if (name.byteLength < 1 || name.byteLength > 16) throw new RangeError("Account name must be 1-16 bytes");
  const body = new PacketWriter()
    .bytes(ascii.encode("WoW\0"))
    .u8(3).u8(3).u8(5).u16(CLIENT_BUILD)
    .bytes(fourCC("x86")).bytes(fourCC("Win")).bytes(fourCC(locale))
    .u32(0) // timezone bias
    .u32(0) // address: the server takes the socket's
    .u8(name.byteLength).bytes(name)
    .toUint8Array();
  return new PacketWriter().u8(AUTH_LOGON_CHALLENGE).u8(8).u16(body.byteLength).bytes(body).toUint8Array();
}

/** How many bytes follow the security flags of a challenge. */
export function challengeSecurityExtraLength(flags: number): number {
  let extra = 0;
  if (flags & AUTH_SECURITY_PIN) extra += 20;    // grid seed u32 + salt[16]
  if (flags & AUTH_SECURITY_MATRIX) extra += 12; // width, height, digits, challenges, seed u64
  if (flags & AUTH_SECURITY_TOKEN) extra += 1;
  return extra;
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
  reader.bytes(16);
  const securityFlags = reader.u8();
  reader.bytes(challengeSecurityExtraLength(securityFlags));
  reader.assertFinished();
  return { B, g, N, salt, securityFlags };
}

export function buildLogonProof(proof: SrpProof, securityFlags: number): Uint8Array {
  if (securityFlags !== 0) {
    throw new AuthProtocolError("This account requires a PIN, matrix card or authenticator, which Milestone 1 does not support");
  }
  // The version proof stays zero: the authserver checks it only with StrictVersionCheck.
  return new PacketWriter().u8(AUTH_LOGON_PROOF).bytes(proof.A).bytes(proof.M1).bytes(new Uint8Array(20)).u8(0).u8(0)
    .toUint8Array();
}

/** Checks the server's answer to the proof; throws on a refusal or a wrong M2. */
export function parseLogonProof(packet: Uint8Array, expectedM2: Uint8Array): void {
  const reader = new PacketReader(packet);
  if (reader.u8() !== AUTH_LOGON_PROOF) throw new AuthProtocolError("Unexpected auth proof command");
  const result = reader.u8();
  if (result !== 0) throw new AuthProtocolError(`Logon refused with code ${result}`, result);
  const M2 = reader.bytes(20);
  reader.bytes(4 + 4 + 2); // account flags, survey, login flags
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
  const realms = Array.from({ length: count }, (): RealmInfo => {
    const type = reader.u8(), locked = reader.u8() !== 0, flags = reader.u8();
    const name = reader.cString(), address = reader.cString();
    const population = reader.f32();
    const characters = reader.u8(), timezone = reader.u8(), id = reader.u8();
    if (flags & REALM_FLAG_SPECIFY_BUILD) reader.bytes(5); // major, minor, bugfix u8, build u16
    return { type, locked, flags, name, address, population, characters, timezone, id };
  });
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

  // A refusal is three bytes long; parse what came so the error carries its code.
  const head = await stream.readExactly(3);
  if (head[2] !== 0) parseLogonChallenge(head);
  const fixed = await stream.readExactly(116);
  const extra = await stream.readExactly(challengeSecurityExtraLength(fixed[fixed.byteLength - 1]!));
  const challenge = parseLogonChallenge(concatBytes(head, fixed, extra));

  const proof = computeSrpProof(username, password, challenge);
  stream.send(buildLogonProof(proof, challenge.securityFlags));
  const answer = await stream.readExactly(2);
  if (answer[1] !== 0) parseLogonProof(answer, proof.M2);
  parseLogonProof(concatBytes(answer, await stream.readExactly(30)), proof.M2);
  onStage?.("authenticated");

  return { username, sessionKey: proof.sessionKey, realms: await readRealmList(stream) };
}

/** Asks for the realm list and reads it. */
export async function readRealmList(stream: ByteStream): Promise<RealmInfo[]> {
  stream.send(new PacketWriter().u8(REALM_LIST).u32(0).toUint8Array());
  const head = await stream.readExactly(3);
  const size = new DataView(head.buffer, head.byteOffset).getUint16(1, true);
  return parseRealmList(concatBytes(head, await stream.readExactly(size)));
}
