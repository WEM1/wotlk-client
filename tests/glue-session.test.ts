// The glue session tells GlueXML what happens with the client's own status dialogs and strings
// (src/glue/GlueSession.ts). Failure paths and cancelling, without a server.
import assert from "node:assert/strict";
import test from "node:test";
import type { CharacterTables } from "../src/data/CharacterTables.ts";
import { CVars } from "../src/glue/CVars.ts";
import { GlueSession } from "../src/glue/GlueSession.ts";
import { TransportClosedError, TransportConnectError, type ByteStream } from "../src/net/ByteStream.ts";
import { CLOSE_BACKEND_CLOSED, CLOSE_BACKEND_UNREACHABLE } from "../src/net/CloseCodes.ts";

type Event = (string | number | undefined)[];

/** Strings stand for themselves (`<NAME>`), so the test sees which client string was chosen. */
function session(connect: (route: string) => Promise<ByteStream>) {
  const events: Event[] = [];
  const glue = new GlueSession({
    locale: "deDE",
    cvars: new CVars(new Map([["realmname", "AzerothCore"]]), "deDE"),
    tables: {} as CharacterTables,
    connect,
    text: (name) => name === "LOGIN_UNKNOWN_ACCOUNT" ? `<html><body>${name}</body></html>` : `<${name}>`,
    fire: (...event) => events.push(event),
  });
  return { glue, events };
}

/** A stream whose reads fail like a gateway that closed it with `code`. */
function closedStream(code: number): ByteStream & { closed: boolean } {
  const stream = {
    closed: false,
    send: () => {},
    readExactly: () => Promise.reject(new TransportClosedError(code, "")),
    close: () => { stream.closed = true; },
  };
  return stream;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("an empty account name or password is answered with the client's prompt", () => {
  const { glue, events } = session(() => assert.fail("must not connect"));
  glue.login("", "secret");
  glue.login("WEBTEST", "");
  assert.deepEqual(events, [["OPEN_STATUS_DIALOG", "OKAY", "<LOGIN_ENTER_NAME>"], ["OPEN_STATUS_DIALOG", "OKAY", "<LOGIN_ENTER_PASSWORD>"]]);
  assert.equal(glue.isConnected(), false);
});

test("an unreachable gateway or authserver is RESPONSE_FAILED_TO_CONNECT", async () => {
  for (const connect of [
    () => Promise.reject(new TransportConnectError("ws://127.0.0.1:1/v1/auth")),
    () => Promise.resolve(closedStream(CLOSE_BACKEND_UNREACHABLE)),
  ]) {
    const { glue, events } = session(connect);
    glue.login("WEBTEST", "secret");
    await settle();
    assert.deepEqual(events[0], ["OPEN_STATUS_DIALOG", "CANCEL", "<LOGIN_STATE_CONNECTING>"]);
    assert.deepEqual(events.at(-1), ["OPEN_STATUS_DIALOG", "OKAY", "<RESPONSE_FAILED_TO_CONNECT>"]);
    // The failed attempt is over: a new one may start.
    glue.login("WEBTEST", "secret");
    await settle();
    assert.deepEqual(events.at(-1), ["OPEN_STATUS_DIALOG", "OKAY", "<RESPONSE_FAILED_TO_CONNECT>"]);
  }
});

test("a server that hangs up mid-logon is RESPONSE_DISCONNECTED", async () => {
  const { glue, events } = session(() => Promise.resolve(closedStream(CLOSE_BACKEND_CLOSED)));
  glue.login("WEBTEST", "secret");
  await settle();
  assert.deepEqual(events.at(-1), ["OPEN_STATUS_DIALOG", "OKAY", "<RESPONSE_DISCONNECTED>"]);
});

test("the status dialog's Cancel drops the attempt and closes its connection", async () => {
  let open: (stream: ByteStream) => void = () => {};
  const { glue, events } = session(() => new Promise((resolve) => { open = resolve; }));
  glue.login("WEBTEST", "secret");
  glue.statusDialogClick();
  const stream = closedStream(CLOSE_BACKEND_CLOSED);
  open(stream);
  await settle();
  assert.deepEqual(events, [["OPEN_STATUS_DIALOG", "CANCEL", "<LOGIN_STATE_CONNECTING>"]]);
  assert.equal(stream.closed, true, "the late connection is closed");
  assert.equal(glue.isConnected(), false);
});
