// Diagnostic: logs the test account in through an in-process gateway, enters the world with its first
// character and lists the packets the worldserver sends in the first seconds, plus what the world
// client made of them. Credentials come from `.env` (TEST_ACCOUNT/TEST_PASSWORD) and are not printed.
// Usage: node tools/probe-world.ts [seconds]

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { WebSocket as NodeWebSocket } from "ws";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { loadGatewayConfig, parseEnvFile } from "../src/gateway/config.ts";
import { createGatewayServer } from "../src/gateway/server.ts";
import { attachSessionProxy } from "../src/gateway/SessionProxy.ts";
import { OPCODES } from "../src/generated/protocol.ts";
import { logon } from "../src/net/AuthProtocol.ts";
import { WebSocketByteStream } from "../src/net/ByteStream.ts";
import { WorldSession } from "../src/net/WorldSession.ts";
import { WorldClient } from "../src/world/WorldClient.ts";

const seconds = Number(process.argv[2] ?? 4);
const env = parseEnvFile(readFileSync(resolve(import.meta.dirname, "../.env"), "utf8"));
const config = loadGatewayConfig();
const files = new ClientFiles(config.clientDirectory);
const gateway = createGatewayServer({ files, allowedOrigins: config.allowedOrigins });
attachSessionProxy(gateway, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
const base = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
const open = (route: string) => WebSocketByteStream.connect(`${base}${route}`,
  (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket);

const names = new Map(Object.entries(OPCODES).map(([name, code]) => [code, name]));
try {
  const auth = await open("/v1/auth");
  const result = await logon(auth, env.get("TEST_ACCOUNT")!, env.get("TEST_PASSWORD")!, "deDE");
  auth.close();
  const session = await WorldSession.open(await open("/v1/world"), { username: result.username, sessionKey: result.sessionKey, realmId: result.realms[0]!.id });
  const character = (await session.characters())[0];
  if (!character) throw new Error("The test account has no character (tools/create-test-character.ts)");
  const seen: string[] = [];
  for (const [name, code] of Object.entries(OPCODES)) {
    if (name.startsWith("SMSG_") || name.startsWith("MSG_")) session.on(code, (packet) => seen.push(`${names.get(packet.opcode as never)}(${packet.payload.byteLength})`));
  }
  const client = new WorldClient(session, character);
  client.log = (message, error) => console.error(`[world] ${message}`, error);
  const started = performance.now();
  const position = await client.login(character.guid);
  console.log(`entered as ${character.name} in ${Math.round(performance.now() - started)} ms:`, position);
  await new Promise((done) => setTimeout(done, seconds * 1000));
  console.log(`packets (${seen.length}):\n  ${seen.join("\n  ")}`);
  const player = client.world.player;
  console.log("player:", { name: player.name, level: player.level, zone: player.zone, map: player.map, health: `${player.health}/${player.maxHealth}`, powerType: player.powerType, power: [...player.power], maxPower: [...player.maxPower], xp: `${player.xp}/${player.nextLevelXp}`, rested: player.restedXp, money: player.money });
  console.log("game time:", client.world.gameTime(), "date:", client.date);
  client.close();
  session.close();
} finally {
  gateway.close();
  await files.close();
}
