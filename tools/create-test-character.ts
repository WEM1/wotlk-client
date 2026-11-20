// Creates the character the automated in-world checks play (owner approval of 18 Nov 2026): one
// level-1 human warrior on the test account, through the normal CMSG_CHAR_CREATE a client sends.
// Logs in with TEST_ACCOUNT/TEST_PASSWORD from `.env` (never printed), through an in-process gateway.
// Does nothing if the account already has a character.
//
// Usage: node tools/create-test-character.ts [--name Webtest] [--slot 2]
// --slot 2: on the second test account (TEST_ACCOUNT_2 / TEST_PASSWORD_2).

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { WebSocket as NodeWebSocket } from "ws";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { loadGatewayConfig, parseEnvFile } from "../src/gateway/config.ts";
import { createGatewayServer } from "../src/gateway/server.ts";
import { attachSessionProxy } from "../src/gateway/SessionProxy.ts";
import { OPCODES, RESPONSE_CODES } from "../src/generated/protocol.ts";
import { logon } from "../src/net/AuthProtocol.ts";
import { WebSocketByteStream } from "../src/net/ByteStream.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { WorldSession } from "../src/net/WorldSession.ts";

const nameIndex = process.argv.indexOf("--name");
const name = nameIndex >= 0 ? process.argv[nameIndex + 1]! : "Webtest";
// AzerothCore's default rules: letters only, 2-12 characters, first upper case, rest lower case.
if (!/^[A-Z][a-z]{1,11}$/.test(name)) throw new Error("The name must be 2-12 letters, first upper case, the rest lower case");

const env = parseEnvFile(readFileSync(resolve(import.meta.dirname, "../.env"), "utf8"));
const slotIndex = process.argv.indexOf("--slot");
const suffix = slotIndex >= 0 && process.argv[slotIndex + 1] === "2" ? "_2" : "";
const account = env.get(`TEST_ACCOUNT${suffix}`);
const password = env.get(`TEST_PASSWORD${suffix}`);
if (!account || !password) throw new Error(`No TEST_ACCOUNT${suffix}/TEST_PASSWORD${suffix} in .env (tools/create-test-account.ts)`);

const config = loadGatewayConfig();
const files = new ClientFiles(config.clientDirectory);
const gateway = createGatewayServer({ files, allowedOrigins: config.allowedOrigins });
attachSessionProxy(gateway, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
const base = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
const open = (route: string) => WebSocketByteStream.connect(`${base}${route}`,
  (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket);

const RACE_HUMAN = 1;
const CLASS_WARRIOR = 1;
const GENDER_MALE = 0;

try {
  const auth = await open("/v1/auth");
  const result = await logon(auth, account, password, "enGB");
  auth.close();
  const realm = result.realms[0];
  if (!realm) throw new Error("The authserver lists no realm");
  const world = await WorldSession.open(await open("/v1/world"), { username: result.username, sessionKey: result.sessionKey, realmId: realm.id });
  try {
    const existing = await world.characters();
    if (existing.length > 0) {
      console.log(`The test account already has ${existing.map((c) => c.name).join(", ")}; nothing created.`);
    } else {
      const answer = world.waitFor(OPCODES.SMSG_CHAR_CREATE);
      world.send(OPCODES.CMSG_CHAR_CREATE, new PacketWriter()
        .cString(name).u8(RACE_HUMAN).u8(CLASS_WARRIOR).u8(GENDER_MALE)
        .u8(0).u8(0).u8(0).u8(0).u8(0) // skin, face, hair style, hair color, facial hair
        .u8(0) // outfit
        .toUint8Array());
      const code = (await answer).payload[0]!;
      const label = Object.entries(RESPONSE_CODES).find(([, value]) => value === code)?.[0] ?? String(code);
      if (code !== RESPONSE_CODES.CHAR_CREATE_SUCCESS) throw new Error(`The worldserver refused the character: ${label}`);
      const created = (await world.characters()).find((c) => c.name === name);
      console.log(`Created ${name} (guid ${created?.guid}) on realm "${realm.name}".`);
    }
  } finally {
    world.close();
  }
} finally {
  gateway.close();
  await files.close();
}
