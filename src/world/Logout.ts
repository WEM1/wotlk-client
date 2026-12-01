// Leaving the world: the game menu's Logout and Exit Game (3.3.5a). The server owns the clock
// (AzerothCore Handlers/MiscHandler.cpp HandleLogoutRequestOpcode): CMSG_LOGOUT_REQUEST is answered
// with SMSG_LOGOUT_RESPONSE (u32 reason, u8 instant):
//
// - reason != 0: refused (1 in combat, 3 jumping or falling); the client shows ERR_LOGOUT_FAILED.
// - instant: out at once (resting, on a taxi, an account allowed to); nothing is signalled, the
//   completion follows.
// - otherwise a 20 s server timer: PLAYER_CAMPING (logout) or PLAYER_QUITING (quit), which the
//   CAMP and QUIT dialogs count down (UIParent.lua); CancelLogout() calls it off.
//
// SMSG_LOGOUT_COMPLETE ends the character's session: back to character select, or for a quit out of
// the game. SMSG_LOGOUT_CANCEL_ACK fires LOGOUT_CANCEL only while a request is pending, as our own
// CancelLogout clears that as it sends (Onixaz/benilla-wotlk `ui_logout.rs`, handlers 0x6b0900,
// 0x6b1902). A second request while one is pending is dropped.
//
// In the browser, leaving the game (a completed quit, ForceQuit) ends the session and shows the
// login screen: a page cannot close itself.

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import type { WorldSession } from "../net/WorldSession.ts";

export interface LogoutHost {
  readonly session: Pick<WorldSession, "on" | "send">;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** A client string by name. */
  text(name: string): string | undefined;
  /** The character's session ended: `quit` leaves the game, otherwise back to character select. */
  ended(quit: boolean): void;
  /** The pending logout or quit was called off (by the player or the server). */
  cancelled?(): void;
}

export class Logout {
  readonly #host: LogoutHost;
  #pending = false;
  #quitting = false;

  constructor(host: LogoutHost) {
    this.#host = host;
    const { session } = host;
    session.on(OPCODES.SMSG_LOGOUT_RESPONSE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const reason = reader.u32();
      const instant = reader.u8() !== 0;
      if (reason !== 0) {
        this.#pending = false;
        this.#quitting = false;
        const text = host.text("ERR_LOGOUT_FAILED");
        if (text) host.emit("UI_ERROR_MESSAGE", text);
        return;
      }
      if (!instant) host.emit(this.#quitting ? "PLAYER_QUITING" : "PLAYER_CAMPING");
    });
    session.on(OPCODES.SMSG_LOGOUT_CANCEL_ACK, () => {
      this.#quitting = false;
      if (this.#pending) {
        this.#pending = false;
        host.emit("LOGOUT_CANCEL");
      }
      host.cancelled?.();
    });
    session.on(OPCODES.SMSG_LOGOUT_COMPLETE, () => {
      const quit = this.#quitting;
      this.#pending = false;
      this.#quitting = false;
      host.ended(quit);
    });
  }

  /** Logout() and Quit(): asks the server; dropped while a request is pending. */
  request(quit: boolean): void {
    if (this.#pending) return;
    this.#pending = true;
    this.#quitting = quit;
    this.#host.session.send(OPCODES.CMSG_LOGOUT_REQUEST, new Uint8Array());
  }

  /** CancelLogout(). */
  cancel(): void {
    this.#pending = false;
    this.#quitting = false;
    this.#host.cancelled?.();
    this.#host.session.send(OPCODES.CMSG_LOGOUT_CANCEL, new Uint8Array());
  }

  /** CharacterAbortLogout before a reload (Wow.exe 0x512500): a pending logout is cancelled. */
  abortPending(): void {
    if (this.#pending) this.cancel();
  }

  /** ForceLogout(): the request without the pending guard. */
  force(): void {
    this.#host.session.send(OPCODES.CMSG_LOGOUT_REQUEST, new Uint8Array());
  }

  /** ForceQuit(): out of the game at once. */
  quitNow(): void {
    this.#pending = false;
    this.#quitting = false;
    this.#host.ended(true);
  }
}
