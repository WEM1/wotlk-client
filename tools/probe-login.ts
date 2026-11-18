// Diagnostic: the login one step at a time with a timeout per step, printing where it stops.
// Usage: node tools/probe-login.ts [deDE|enGB]
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { WebSocket as NodeWebSocket } from "ws";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { loadGatewayConfig, parseEnvFile } from "../src/gateway/config.ts";
import { createGatewayServer } from "../src/gateway/server.ts";
import { attachSessionProxy } from "../src/gateway/SessionProxy.ts";
import { buildLogonChallenge, logon } from "../src/net/AuthProtocol.ts";
import { WorldConnection } from "../src/net/WorldConnection.ts";
import { WorldSession } from "../src/net/WorldSession.ts";
import { WebSocketByteStream } from "../src/net/ByteStream.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";

const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const config = loadGatewayConfig();
const env = parseEnvFile(readFileSync(new URL("../.env", import.meta.url), "utf8"));
const gateway = createGatewayServer({ files: new ClientFiles(config.clientDirectory), allowedOrigins: config.allowedOrigins });
attachSessionProxy(gateway, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
const base = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;

function step<T>(name: string, work: Promise<T>, ms = 5000): Promise<T> {
  return Promise.race([
    work.then((value) => { console.log(`ok   ${name}`); return value; }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timeout: ${name}`)), ms)),
  ]);
}

try {
  const auth = await step("open /v1/auth", WebSocketByteStream.connect(`${base}/v1/auth`,
    (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket));
  const challenge = buildLogonChallenge(env.get("TEST_ACCOUNT")!, locale);
  console.log(`sent challenge (${challenge.byteLength} bytes): ${Buffer.from(challenge).toString("hex")}`);
  auth.send(challenge);
  const header = await step("challenge header (3 bytes)", auth.readExactly(3));
  console.log(`     header ${Buffer.from(header).toString("hex")}`);
  auth.close();

  const auth2 = await step("open /v1/auth again", WebSocketByteStream.connect(`${base}/v1/auth`,
    (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket));
  const result = await step("logon (challenge, proof, realm list)", logon(auth2, env.get("TEST_ACCOUNT")!, env.get("TEST_PASSWORD")!, locale));
  console.log(`     realms: ${result.realms.map((realm) => `${realm.id} ${realm.name} @${realm.address} flags=${realm.flags}`).join("; ")}`);
  auth2.close();

  const worldStream = await step("open /v1/world", WebSocketByteStream.connect(`${base}/v1/world`,
    (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket));
  const connection = new WorldConnection(worldStream);
  const first = await step("first world packet", connection.read());
  console.log(`     opcode 0x${first.opcode.toString(16)} (${first.payload.byteLength} bytes)`);
  worldStream.close();

  const worldStream2 = await step("open /v1/world again", WebSocketByteStream.connect(`${base}/v1/world`,
    (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket));
  const session = await step("world session (challenge → auth session → response)", WorldSession.open(worldStream2,
    { username: result.username, sessionKey: result.sessionKey, realmId: result.realms[0]!.id }), 10000);
  const characters = await step("character list", session.characters());
  console.log(`     ${characters.length} characters`);
  session.close();
} catch (error) {
  console.log(`FAIL ${(error as Error).stack}`);
} finally {
  gateway.close();
  process.exit(0);
}
