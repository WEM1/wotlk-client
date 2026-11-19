// Against the running AzerothCore, through a gateway started here. Runs only with LIVE=1 and the
// test account in .env (tools/create-test-account.ts):  LIVE=1 node --test tests/live-login.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocket as NodeWebSocket } from "ws";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { loadGatewayConfig } from "../src/gateway/config.ts";
import { createGatewayServer } from "../src/gateway/server.ts";
import { attachSessionProxy } from "../src/gateway/SessionProxy.ts";
import { AuthProtocolError, logon } from "../src/net/AuthProtocol.ts";
import { WebSocketByteStream } from "../src/net/ByteStream.ts";
import { WorldSession } from "../src/net/WorldSession.ts";
import { AUTH_RESULTS } from "../src/generated/protocol.ts";
import { CharacterTables } from "../src/data/CharacterTables.ts";
import { CVars } from "../src/glue/CVars.ts";
import { GlueSession } from "../src/glue/GlueSession.ts";

const live = process.env["LIVE"] === "1";
const config = live ? loadGatewayConfig() : undefined;
const env = live ? (await import("../src/gateway/config.ts")).parseEnvFile(
  (await import("node:fs")).readFileSync(new URL("../.env", import.meta.url), "utf8")) : new Map<string, string>();
const account = env.get("TEST_ACCOUNT");
const password = env.get("TEST_PASSWORD");
const skip = !live ? "set LIVE=1" : !account || !password ? "no test account in .env" : false;
const ORIGIN = config?.allowedOrigins[0] ?? "";

function accountLocale(name: string): number {
  const out = execFileSync("docker", ["exec", "-i", "wotlk-browser-ac-database", "sh", "-c",
    'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N 2>/dev/null'],
  { input: `SELECT locale FROM acore_auth.account WHERE username = '${name}';`, encoding: "utf8" });
  return Number(out.trim());
}

test("logon in each locale, realm list, world session and character list", { skip }, async (t) => {
  const gateway = createGatewayServer({ files: new ClientFiles(config!.clientDirectory), allowedOrigins: config!.allowedOrigins });
  attachSessionProxy(gateway, { auth: config!.auth, world: config!.world, allowedOrigins: config!.allowedOrigins });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => gateway.close());
  const base = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const open = (path: string) => WebSocketByteStream.connect(`${base}${path}`,
    (url) => new NodeWebSocket(url, { origin: ORIGIN }) as unknown as WebSocket);

  // AzerothCore's locale slots: enUS (enGB) 0, deDE 3.
  for (const [locale, slot] of [["deDE", 3], ["enGB", 0]] as const) {
    const auth = await open("/v1/auth");
    const result = await logon(auth, account!, password!, locale);
    auth.close();
    assert.ok(result.realms.length > 0, "the realm list has a realm");
    assert.equal(accountLocale(account!), slot, `account.locale after a ${locale} logon`);

    const world = await WorldSession.open(await open("/v1/world"), {
      username: result.username, sessionKey: result.sessionKey, realmId: result.realms[0]!.id,
    });
    const characters = await world.characters();
    assert.ok(Array.isArray(characters));
    world.close();
    t.diagnostic(`${locale}: realm "${result.realms[0]!.name}", ${characters.length} characters`);
  }

  // A wrong password: AzerothCore answers a failed SRP6 proof with WOW_FAIL_UNKNOWN_ACCOUNT, not
  // INCORRECT_PASSWORD, so as not to reveal that the account exists (authserver/Server/AuthSession.cpp,
  // HandleLogonProof's else branch).
  const auth = await open("/v1/auth");
  await assert.rejects(logon(auth, account!, "WRONGPASSWORD1", "deDE"),
    (error: unknown) => error instanceof AuthProtocolError && error.code === AUTH_RESULTS.WOW_FAIL_UNKNOWN_ACCOUNT);
  auth.close();
});

test("the glue session logs in, opens the character screen and lists the characters", { skip }, async (t) => {
  const files = new ClientFiles(config!.clientDirectory);
  const gateway = createGatewayServer({ files, allowedOrigins: config!.allowedOrigins });
  attachSessionProxy(gateway, { auth: config!.auth, world: config!.world, allowedOrigins: config!.allowedOrigins });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(async () => { gateway.close(); await files.close(); });
  const base = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;

  for (const locale of ["deDE", "enGB"] as const) {
    const tables = await CharacterTables.load(locale, (path) => files.read(locale, path));
    const events: (string | number | undefined)[][] = [];
    let wake: () => void = () => {};
    const session = new GlueSession({
      locale, tables, cvars: new CVars(new Map(), locale),
      connect: (route) => WebSocketByteStream.connect(`${base}${route}`, (url) => new NodeWebSocket(url, { origin: ORIGIN }) as unknown as WebSocket),
      text: (name) => `<${name}>`,
      fire: (...event) => { events.push(event); wake(); },
    });
    const until = (event: string) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${event}; got ${JSON.stringify(events)}`)), 15_000);
      const check = () => { if (events.some((e) => e[0] === event)) { clearTimeout(timer); resolve(); } };
      wake = check;
      check();
    });

    session.login(account!, password!);
    await until("SET_GLUE_SCREEN");
    assert.deepEqual(events.map((e) => e.join(" ")), [
      "OPEN_STATUS_DIALOG CANCEL <LOGIN_STATE_CONNECTING>",
      "UPDATE_STATUS_DIALOG <LOGIN_STATE_AUTHENTICATING>",
      "UPDATE_STATUS_DIALOG <REALM_LIST_IN_PROGRESS>",
      "UPDATE_STATUS_DIALOG <CSTATUS_CONNECTING>",
      "UPDATE_STATUS_DIALOG <CSTATUS_AUTHENTICATING>",
      "CLOSE_STATUS_DIALOG",
      "SET_GLUE_SCREEN charselect",
    ]);
    assert.equal(session.isConnected(), true);
    assert.ok(session.realm()?.name, "the realm is known");

    session.requestCharacterList();
    session.requestRealmSplitInfo();
    session.readyForAccountDataTimes();
    await until("CHARACTER_LIST_UPDATE");
    t.diagnostic(`${locale}: ${session.characters().map((c) => `${c.name} (${c.level} ${c.race} ${c.className}, ${c.zone ?? "-"})`).join("; ") || "no characters"}`);
    for (const character of session.characters()) assert.ok(character.race && character.className, character.name);
    session.disconnect();
    assert.equal(session.isConnected(), false);
  }

  // A wrong password ends on the client's dialog for AzerothCore's answer (WOW_FAIL_UNKNOWN_ACCOUNT).
  const events: (string | number | undefined)[][] = [];
  const wrong = new GlueSession({
    locale: "deDE", tables: await CharacterTables.load("deDE", (path) => files.read("deDE", path)), cvars: new CVars(new Map(), "deDE"),
    connect: (route) => WebSocketByteStream.connect(`${base}${route}`, (url) => new NodeWebSocket(url, { origin: ORIGIN }) as unknown as WebSocket),
    text: (name) => `<${name}>`,
    fire: (...event) => events.push(event),
  });
  wrong.login(account!, "WRONGPASSWORD1");
  for (let waited = 0; waited < 100 && !events.some((e) => e[1] === "OKAY"); waited++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(events.at(-1), ["OPEN_STATUS_DIALOG", "OKAY", "<LOGIN_UNKNOWN_ACCOUNT>"]);
});
