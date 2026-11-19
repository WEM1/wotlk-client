// Leaving the world (src/world/Logout.ts): the server's answers to a logout or quit, the countdown
// events, a refusal in the client's words, cancelling, and the end of the session.
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Logout } from "../src/world/Logout.ts";

function setup() {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: number[] = [];
  const events: unknown[][] = [];
  const ended: boolean[] = [];
  let cancelled = 0;
  const logout = new Logout({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode) => { sent.push(opcode); } },
    emit: (...args) => events.push(args),
    text: (name) => (name === "ERR_LOGOUT_FAILED" ? "Ihr könnt Euch jetzt nicht ausloggen." : undefined),
    ended: (quit) => ended.push(quit),
    cancelled: () => { cancelled++; },
  });
  const receive = (opcode: number, payload = new PacketWriter()) => handlers.get(opcode)!({ opcode, payload: payload.toUint8Array() });
  const response = (reason: number, instant: number) => receive(OPCODES.SMSG_LOGOUT_RESPONSE, new PacketWriter().u32(reason).u8(instant));
  return { logout, sent, events, ended, receive, response, cancels: () => cancelled };
}

test("logout: countdown, then back to character select; a second request while pending is dropped", () => {
  const { logout, sent, events, ended, receive, response } = setup();
  logout.request(false);
  logout.request(true);
  assert.deepEqual(sent, [OPCODES.CMSG_LOGOUT_REQUEST]);
  response(0, 0);
  assert.deepEqual(events, [["PLAYER_CAMPING"]]);
  receive(OPCODES.SMSG_LOGOUT_COMPLETE);
  assert.deepEqual(ended, [false]);
});

test("quit: PLAYER_QUITING, and the end leaves the game; instant answers signal nothing", () => {
  const { logout, events, ended, receive, response } = setup();
  logout.request(true);
  response(0, 0);
  assert.deepEqual(events, [["PLAYER_QUITING"]]);
  receive(OPCODES.SMSG_LOGOUT_COMPLETE);
  assert.deepEqual(ended, [true]);
  logout.request(false);
  response(0, 1);
  assert.equal(events.length, 1, "an instant logout shows no countdown");
});

test("refused: the client's ERR_LOGOUT_FAILED, and the player may ask again", () => {
  const { logout, sent, events, response } = setup();
  logout.request(false);
  response(1, 0);
  assert.deepEqual(events, [["UI_ERROR_MESSAGE", "Ihr könnt Euch jetzt nicht ausloggen."]]);
  logout.request(false);
  assert.equal(sent.length, 2);
});

test("cancel: our own cancel fires no LOGOUT_CANCEL; the server's does; ForceQuit ends at once", () => {
  const { logout, sent, events, ended, receive, response, cancels } = setup();
  logout.request(true);
  response(0, 0);
  logout.cancel();
  assert.equal(sent.at(-1), OPCODES.CMSG_LOGOUT_CANCEL);
  receive(OPCODES.SMSG_LOGOUT_CANCEL_ACK);
  assert.deepEqual(events.map((each) => each[0]), ["PLAYER_QUITING"]);
  logout.request(false);
  receive(OPCODES.SMSG_LOGOUT_CANCEL_ACK);
  assert.deepEqual(events.map((each) => each[0]), ["PLAYER_QUITING", "LOGOUT_CANCEL"]);
  assert.ok(cancels() >= 2);
  logout.quitNow();
  assert.deepEqual(ended, [true]);
});
