// The engine side of the login and character screens: what Wow.exe does between `DefaultServerLogin`
// and the character list, told to GlueXML as the events the client's own scripts listen for
// (OPEN_STATUS_DIALOG, UPDATE_STATUS_DIALOG, CLOSE_STATUS_DIALOG, SET_GLUE_SCREEN,
// CHARACTER_LIST_UPDATE, UPDATE_SELECTED_CHARACTER, DISCONNECTED_FROM_SERVER).
//
// Every text shown is a client string of the selected locale, looked up by name (GlueStrings.lua);
// the authserver's and worldserver's result codes are mapped to those names.

import { AUTH_RESULTS, RESPONSE_CODES } from "../generated/protocol.ts";
import type { CharacterTables } from "../data/CharacterTables.ts";
import type { ClientLocale } from "../locale/ClientLocale.ts";
import { AuthProtocolError, AuthServerProofError, logon, REALM_FLAG_OFFLINE, type RealmInfo } from "../net/AuthProtocol.ts";
import { TransportClosedError, TransportConnectError, type ByteStream } from "../net/ByteStream.ts";
import { CLOSE_BACKEND_UNREACHABLE } from "../net/CloseCodes.ts";
import { OPCODES } from "../generated/protocol.ts";
import { WorldAuthError, WorldSession, type CharacterSummary } from "../net/WorldSession.ts";
import type { CVars } from "./CVars.ts";
import { CharacterLoginError, LOGIN_FAILURE_STRINGS, WorldClient } from "../world/WorldClient.ts";
import { accountDataOf } from "../world/AccountData.ts";

/** One entry of the character list, as `GetCharacterInfo` and `GetSelectBackgroundModel` answer. */
export interface GlueCharacter {
  readonly name: string;
  readonly race: string;
  readonly className: string;
  readonly level: number;
  /** Empty before the first login (AzerothCore sends zone 0 then). */
  readonly zone: string | undefined;
  readonly gender: number;
  readonly ghost: boolean;
  readonly paidCustomize: boolean;
  readonly paidRaceChange: boolean;
  readonly paidFactionChange: boolean;
  /** The glue scene for this character: `UI_<name>` under Interface\Glues\Models. */
  readonly backgroundModel: string;
  /** What the character list says of it (its look and worn items, for the scene). */
  readonly summary: CharacterSummary;
}

/** `AuthResult` → the client's string for it (GlueStrings.lua, LOGIN_*). */
const LOGON_FAILURE_STRINGS: ReadonlyMap<number, string> = new Map([
  [AUTH_RESULTS.WOW_FAIL_BANNED, "LOGIN_BANNED"],
  [AUTH_RESULTS.WOW_FAIL_UNKNOWN_ACCOUNT, "LOGIN_UNKNOWN_ACCOUNT"],
  [AUTH_RESULTS.WOW_FAIL_INCORRECT_PASSWORD, "LOGIN_INCORRECT_PASSWORD"],
  [AUTH_RESULTS.WOW_FAIL_ALREADY_ONLINE, "LOGIN_ALREADYONLINE"],
  [AUTH_RESULTS.WOW_FAIL_NO_TIME, "LOGIN_NOTIME"],
  [AUTH_RESULTS.WOW_FAIL_DB_BUSY, "LOGIN_DBBUSY"],
  [AUTH_RESULTS.WOW_FAIL_VERSION_INVALID, "LOGIN_BADVERSION"],
  [AUTH_RESULTS.WOW_FAIL_VERSION_UPDATE, "LOGIN_BADVERSION"],
  [AUTH_RESULTS.WOW_FAIL_SUSPENDED, "LOGIN_SUSPENDED"],
  [AUTH_RESULTS.WOW_FAIL_PARENTCONTROL, "LOGIN_PARENTALCONTROL"],
  [AUTH_RESULTS.WOW_FAIL_LOCKED_ENFORCED, "LOGIN_LOCKED_ENFORCED"],
  [AUTH_RESULTS.WOW_FAIL_TRIAL_ENDED, "LOGIN_TRIAL_EXPIRED"],
  [AUTH_RESULTS.WOW_FAIL_USE_BATTLENET, "LOGIN_ACCOUNT_CONVERTED"],
  [AUTH_RESULTS.WOW_FAIL_ANTI_INDULGENCE, "LOGIN_ANTI_INDULGENCE"],
  [AUTH_RESULTS.WOW_FAIL_EXPIRED, "LOGIN_EXPIRED"],
  [AUTH_RESULTS.WOW_FAIL_NO_GAME_ACCOUNT, "LOGIN_NO_GAME_ACCOUNT"],
  [AUTH_RESULTS.WOW_FAIL_CHARGEBACK, "LOGIN_CHARGEBACK"],
  [AUTH_RESULTS.WOW_FAIL_INTERNET_GAME_ROOM_WITHOUT_BNET, "LOGIN_IGR_WITHOUT_BNET"],
  [AUTH_RESULTS.WOW_FAIL_GAME_ACCOUNT_LOCKED, "LOGIN_GAME_ACCOUNT_LOCKED"],
  [AUTH_RESULTS.WOW_FAIL_UNLOCKABLE_LOCK, "LOGIN_UNLOCKABLE_LOCK"],
  [AUTH_RESULTS.WOW_FAIL_CONVERSION_REQUIRED, "LOGIN_CONVERSION_REQUIRED"],
  [AUTH_RESULTS.WOW_FAIL_DISCONNECTED, "RESPONSE_DISCONNECTED"],
]);

/** AzerothCore's `ResponseCodes` carry the client's own string names (AUTH_*, RESPONSE_*, CHAR_*). */
const RESPONSE_NAMES: ReadonlyMap<number, string> = new Map(Object.entries(RESPONSE_CODES).map(([name, code]) => [code, name]));

/** AzerothCore realm types that are PvP or roleplaying (`RealmType`). */
const PVP_REALM_TYPES = new Set([1, 8, 16]);
const RP_REALM_TYPES = new Set([6, 8]);

/** `CHARACTER_FLAG_GHOST` and the `CHAR_CUSTOMIZE_FLAG_*` values of SMSG_CHAR_ENUM (Player.cpp). */
const CHARACTER_FLAG_GHOST = 0x2000;
const CUSTOMIZE_FLAG = { customize: 0x1, faction: 0x10000, race: 0x100000 } as const;

/** A character of SMSG_CHAR_ENUM as the glue screens show it, named from the locale's DBCs. */
export function describeCharacter(character: CharacterSummary, tables: CharacterTables): GlueCharacter {
  const classFile = tables.classFile(character.classId);
  return {
    name: character.name,
    race: tables.raceName(character.race, character.gender) ?? "",
    className: tables.className(character.classId, character.gender) ?? "",
    level: character.level,
    zone: character.zone ? tables.zoneName(character.zone) : undefined,
    gender: character.gender,
    ghost: (character.flags & CHARACTER_FLAG_GHOST) !== 0,
    paidCustomize: (character.customizeFlags & CUSTOMIZE_FLAG.customize) !== 0,
    paidRaceChange: (character.customizeFlags & CUSTOMIZE_FLAG.race) !== 0,
    paidFactionChange: (character.customizeFlags & CUSTOMIZE_FLAG.faction) !== 0,
    // Death knights stand in their own scene; everyone else in their race's.
    backgroundModel: (classFile === "DEATHKNIGHT" ? classFile : tables.raceFile(character.race)) ?? "CharacterSelect",
    summary: character,
  };
}

export interface GlueSessionOptions {
  readonly locale: ClientLocale;
  readonly cvars: CVars;
  readonly tables: CharacterTables;
  /** Opens a gateway route (`/v1/auth` or `/v1/world`) as a byte stream. */
  connect(route: "/v1/auth" | "/v1/world"): Promise<ByteStream>;
  /** A client string of the selected locale by its global name. */
  text(name: string): string | undefined;
  /** Fires an event to the interface. */
  fire(event: string, ...args: (string | number | undefined)[]): void;
  /** Problems the player sees as a client dialog, logged for whoever debugs them. */
  log?(message: string, error?: unknown): void;
  /** The character is in the world: the page replaces GlueXML with FrameXML. */
  enterWorld?(client: WorldClient): void;
  /** The world session ended unasked (the page leaves the world for the login screen, if it is there). */
  connectionLost?(): void;
}

type Phase = "idle" | "logging-in" | "connected";

export class GlueSession {
  readonly #options: GlueSessionOptions;
  /** Bumped by every new attempt and every cancel; an older attempt's results are dropped. */
  #attempt = 0;
  #phase: Phase = "idle";
  #auth: ByteStream | undefined;
  #world: WorldSession | undefined;
  #realm: RealmInfo | undefined;
  #characters: GlueCharacter[] = [];
  #summaries: CharacterSummary[] = [];
  #selected = 0;
  #listing = false;
  #creating = false;
  #deleting = false;
  #entering = false;

  constructor(options: GlueSessionOptions) {
    this.#options = options;
  }

  realm(): { name: string; pvp: boolean; rp: boolean } | undefined {
    const realm = this.#realm;
    return realm && { name: realm.name, pvp: PVP_REALM_TYPES.has(realm.type), rp: RP_REALM_TYPES.has(realm.type) };
  }

  isConnected(): boolean {
    return this.#phase === "connected";
  }

  characters(): readonly GlueCharacter[] {
    return this.#characters;
  }

  /** `DefaultServerLogin`: logon, realm, world session, then the character screen. */
  login(account: string, password: string): void {
    if (this.#phase !== "idle") return;
    if (!account) return this.#fail("LOGIN_ENTER_NAME");
    if (!password) return this.#fail("LOGIN_ENTER_PASSWORD");
    const attempt = ++this.#attempt;
    this.#phase = "logging-in";
    void this.#login(attempt, account, password);
  }

  /** `CancelLogin`. */
  cancelLogin(): void {
    if (this.#phase !== "logging-in") return;
    this.#abandon();
    this.#phase = "idle";
  }

  /** `StatusDialogClick`: the status dialog's button. It cancels whatever the dialog was waiting for. */
  statusDialogClick(): void {
    if (this.#phase === "logging-in") this.cancelLogin();
    else if (this.#listing) {
      this.disconnect();
      this.#options.fire("SET_GLUE_SCREEN", "login");
    }
  }

  /** `DisconnectFromServer`. */
  disconnect(): void {
    this.#abandon();
    this.#world?.close();
    this.#world = undefined;
    this.#characters = [];
    this.#phase = "idle";
  }

  /** `GetCharacterListUpdate`: asks the realm for the list; CHARACTER_LIST_UPDATE follows. */
  requestCharacterList(): void {
    const world = this.#world;
    if (!world || this.#listing) return;
    const attempt = this.#attempt;
    this.#listing = true;
    this.#open("CANCEL", "CHAR_LIST_RETRIEVING");
    world.characters().then((list) => {
      if (attempt !== this.#attempt) return;
      this.#summaries = list;
      this.#characters = list.map((character) => describeCharacter(character, this.#options.tables));
      this.#options.fire("CLOSE_STATUS_DIALOG");
      this.#options.fire("CHARACTER_LIST_UPDATE");
    }, (error: unknown) => {
      if (attempt !== this.#attempt) return;
      this.#options.log?.("character list failed", error);
      this.#fail("CHAR_LIST_FAILED");
    }).finally(() => { this.#listing = false; });
  }

  /** `SelectCharacter`: the engine confirms with UPDATE_SELECTED_CHARACTER. */
  selectCharacter(index: number): void {
    this.#selected = index >= 1 && index <= this.#characters.length ? index : 0;
    this.#options.fire("UPDATE_SELECTED_CHARACTER", this.#selected);
  }

  /** `EnterWorld`: logs the selected character in; the page switches interfaces when it is placed. */
  enterWorld(): void {
    const world = this.#world;
    const character = this.#summaries[this.#selected - 1];
    if (!world || !character || this.#entering) return;
    this.#entering = true;
    const attempt = this.#attempt;
    this.#open("CANCEL", "CHAR_LOGIN_IN_PROGRESS");
    const client = new WorldClient(world, character);
    client.login(character.guid).then(() => {
      if (attempt !== this.#attempt) return client.close();
      this.#options.fire("CLOSE_STATUS_DIALOG");
      this.#options.enterWorld?.(client);
    }, (error: unknown) => {
      client.close();
      if (attempt !== this.#attempt) return;
      this.#options.log?.("character login failed", error);
      this.#fail(error instanceof CharacterLoginError ? LOGIN_FAILURE_STRINGS[error.reason] ?? "CHAR_LOGIN_FAILED" : "CHAR_LOGIN_FAILED");
    }).finally(() => { this.#entering = false; });
  }

  /** The account's expansion as the realm told it (2 until a session is up). */
  accountExpansion(): number {
    return this.#world?.expansion ?? 2;
  }

  /**
   * `CreateCharacter(name)` (Wow.exe 0x4e0380): no name is CHAR_NAME_NO_NAME at once; otherwise the
   * status dialog says CHAR_CREATE_IN_PROGRESS with Cancel (0x4d8c60), the packet goes, and the
   * answer's code is shown by its client string. On success the character screen comes back with
   * the new character selected (SELECT_LAST_CHARACTER, then the list again).
   * The client also checks the name itself first (0x6b0f90 -> 0x7e1e90, the reserved and profane
   * name lists); here the realm's check alone answers.
   */
  createCharacter(name: string, choice: Parameters<WorldSession["createCharacter"]>[1]): void {
    const world = this.#world;
    if (!world || this.#creating) return;
    if (!name) return this.#fail("CHAR_NAME_NO_NAME");
    this.#creating = true;
    const attempt = this.#attempt;
    this.#open("CANCEL", "CHAR_CREATE_IN_PROGRESS");
    world.createCharacter(name, choice).then((code) => {
      if (attempt !== this.#attempt) return;
      if (code === RESPONSE_CODES.CHAR_CREATE_SUCCESS) {
        this.#options.fire("CLOSE_STATUS_DIALOG");
        this.#options.fire("SELECT_LAST_CHARACTER");
        this.#options.fire("SET_GLUE_SCREEN", "charselect");
        return;
      }
      const key = Object.entries(RESPONSE_CODES).find(([, value]) => value === code)?.[0];
      this.#fail(key && this.#options.text(key) !== undefined ? key : "CHAR_CREATE_ERROR");
    }, (error: unknown) => {
      if (attempt !== this.#attempt) return;
      this.#options.log?.("character create failed", error);
      this.#fail("CHAR_CREATE_ERROR");
    }).finally(() => { this.#creating = false; });
  }

  /**
   * `DeleteCharacter(index)` (Wow.exe 0x4e33a0 -> 0x4d8cc0): a 1-based index into the list (others do
   * nothing); CHAR_DELETE_IN_PROGRESS with Cancel, CMSG_CHAR_DELETE, then on success the list again,
   * else the answer's client string.
   */
  deleteCharacter(index: number): void {
    const world = this.#world;
    const character = this.#summaries[index - 1];
    if (!world || !character || this.#deleting) return;
    this.#deleting = true;
    const attempt = this.#attempt;
    this.#open("CANCEL", "CHAR_DELETE_IN_PROGRESS");
    world.deleteCharacter(character.guid).then((code) => {
      if (attempt !== this.#attempt) return;
      if (code === RESPONSE_CODES.CHAR_DELETE_SUCCESS) {
        this.#options.fire("CLOSE_STATUS_DIALOG");
        this.requestCharacterList();
        return;
      }
      const key = Object.entries(RESPONSE_CODES).find(([, value]) => value === code)?.[0];
      this.#fail(key && this.#options.text(key) !== undefined ? key : "CHAR_DELETE_FAILED");
    }, (error: unknown) => {
      if (attempt !== this.#attempt) return;
      this.#options.log?.("character delete failed", error);
      this.#fail("CHAR_DELETE_FAILED");
    }).finally(() => { this.#deleting = false; });
  }

  /** `ReadyForAccountDataTimes`: the character screen asks for the account data timestamps. */
  readyForAccountDataTimes(): void {
    if (this.#world && !this.#world.closed) this.#world.send(OPCODES.CMSG_READY_FOR_ACCOUNT_DATA_TIMES);
  }

  /** `RequestRealmSplitInfo`. AzerothCore always answers "realm normal" (state 0), which shows nothing. */
  requestRealmSplitInfo(): void {
    const world = this.#world;
    if (!world || world.closed) return;
    world.waitFor(OPCODES.SMSG_REALM_SPLIT).then((packet) => {
      const state = new DataView(packet.payload.buffer, packet.payload.byteOffset, packet.payload.byteLength).getUint32(4, true);
      if (state !== 0) this.#options.log?.(`realm split state ${state} is not shown in Milestone 1`);
    }, () => { /* the session ended; DISCONNECTED_FROM_SERVER tells the player */ });
    world.send(OPCODES.CMSG_REALM_SPLIT, new Uint8Array(4));
  }

  async #login(attempt: number, account: string, password: string): Promise<void> {
    const { connect, cvars, locale } = this.#options;
    const current = () => attempt === this.#attempt;
    try {
      this.#open("CANCEL", "LOGIN_STATE_CONNECTING");
      const auth = await connect("/v1/auth");
      if (!current()) return auth.close();
      this.#auth = auth;
      this.#update("LOGIN_STATE_AUTHENTICATING");
      const result = await logon(auth, account, password, locale, () => {
        if (current()) this.#update("REALM_LIST_IN_PROGRESS");
      });
      auth.close();
      this.#auth = undefined;
      if (!current()) return;

      const realm = this.#chooseRealm(result.realms);
      if (!realm) return this.#failLogin("REALM_LIST_REALM_NOT_FOUND");
      this.#realm = realm;
      cvars.set("realmName", realm.name);

      this.#update("CSTATUS_CONNECTING");
      const stream = await connect("/v1/world");
      if (!current()) return stream.close();
      this.#update("CSTATUS_AUTHENTICATING");
      const world = await WorldSession.open(stream, { username: result.username, sessionKey: result.sessionKey, realmId: realm.id },
        (position) => { if (current()) this.#updateText(this.#text("AUTH_WAIT_QUEUE").replace("%d", String(position))); });
      if (!current()) return world.close();
      this.#world = world;
      // The account data's times come now (CMSG_READY_FOR_ACCOUNT_DATA_TIMES); its store keeps them for the world.
      accountDataOf(world).account = result.username.toUpperCase();
      world.onDisconnect = (error) => {
        if (this.#world !== world) return;
        this.#options.log?.("world session ended", error);
        this.disconnect();
        this.#options.connectionLost?.();
        this.#options.fire("DISCONNECTED_FROM_SERVER");
      };
      this.#phase = "connected";
      this.#options.fire("CLOSE_STATUS_DIALOG");
      // GlueParent fades the login screen out; CharacterSelect_OnShow then asks for the list.
      this.#options.fire("SET_GLUE_SCREEN", "charselect");
    } catch (error) {
      if (!current()) return;
      this.#options.log?.("login failed", error);
      this.#failLogin(this.#failureString(error));
    }
  }

  /** The saved realm (`realmName`) if the list has it; a list of one is that realm. */
  #chooseRealm(realms: readonly RealmInfo[]): RealmInfo | undefined {
    const saved = this.#options.cvars.get("realmName");
    const realm = realms.find((candidate) => candidate.name === saved) ?? (realms.length === 1 ? realms[0] : undefined);
    // Several realms and none saved needs the realm list screen, which Milestone 1 does not have.
    return realm && (realm.flags & REALM_FLAG_OFFLINE) === 0 ? realm : undefined;
  }

  #failureString(error: unknown): string {
    if (error instanceof AuthServerProofError) return "LOGIN_BAD_SERVER_PROOF";
    if (error instanceof AuthProtocolError) return LOGON_FAILURE_STRINGS.get(error.code ?? -1) ?? "LOGIN_FAILED";
    if (error instanceof WorldAuthError) {
      const name = RESPONSE_NAMES.get(error.code);
      return name && this.#options.text(name) !== undefined ? name : "AUTH_FAILED";
    }
    if (error instanceof TransportConnectError) return "RESPONSE_FAILED_TO_CONNECT";
    if (error instanceof TransportClosedError) {
      return error.code === CLOSE_BACKEND_UNREACHABLE ? "RESPONSE_FAILED_TO_CONNECT" : "RESPONSE_DISCONNECTED";
    }
    return "LOGIN_FAILED";
  }

  #failLogin(name: string): void {
    this.#abandon();
    this.#phase = "idle";
    this.#fail(name);
  }

  /** Drops the running attempt and its connections (not the world session of a finished login). */
  #abandon(): void {
    this.#attempt++;
    this.#auth?.close();
    this.#auth = undefined;
    if (this.#phase === "logging-in") {
      this.#world?.close();
      this.#world = undefined;
    }
  }

  #text(name: string): string {
    const text = this.#options.text(name);
    if (text === undefined) throw new Error(`The client has no string ${name}`);
    return text;
  }

  #open(which: string, name: string): void {
    this.#options.fire("OPEN_STATUS_DIALOG", which, this.#text(name));
  }

  #update(name: string): void {
    this.#updateText(this.#text(name));
  }

  #updateText(text: string): void {
    this.#options.fire("UPDATE_STATUS_DIALOG", text);
  }

  /** An error dialog; texts written as HTML (many LOGIN_* strings) need the HTML variant. */
  #fail(name: string): void {
    const text = this.#text(name);
    this.#options.fire("OPEN_STATUS_DIALOG", /^\s*<html>/i.test(text) ? "OKAY_HTML" : "OKAY", text);
  }
}
