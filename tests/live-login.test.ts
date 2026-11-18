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
