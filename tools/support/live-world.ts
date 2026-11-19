// For diagnostics against the running AzerothCore: logs the test account in through an in-process
// gateway and enters the world with its first character. Credentials come from `.env`
// (TEST_ACCOUNT/TEST_PASSWORD) and are never printed.

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { WebSocket as NodeWebSocket } from "ws";
import { ClientFiles } from "../../src/gateway/ClientFiles.ts";
import { loadGatewayConfig, parseEnvFile } from "../../src/gateway/config.ts";
import { createGatewayServer } from "../../src/gateway/server.ts";
import { attachSessionProxy } from "../../src/gateway/SessionProxy.ts";
import type { ClientLocale } from "../../src/locale/ClientLocale.ts";
import { logon } from "../../src/net/AuthProtocol.ts";
import { WebSocketByteStream } from "../../src/net/ByteStream.ts";
import { WorldSession } from "../../src/net/WorldSession.ts";
import { WorldClient } from "../../src/world/WorldClient.ts";

export interface LiveWorld {
  readonly client: WorldClient;
  close(): Promise<void>;
}

/** `beforeLogin` runs with the session before CMSG_PLAYER_LOGIN, to register extra handlers. */
export async function enterLiveWorld(locale: ClientLocale, beforeLogin?: (session: WorldSession) => void): Promise<LiveWorld> {
  const env = parseEnvFile(readFileSync(resolve(import.meta.dirname, "../../.env"), "utf8"));
  const account = env.get("TEST_ACCOUNT");
  const password = env.get("TEST_PASSWORD");
  if (!account || !password) throw new Error("No TEST_ACCOUNT/TEST_PASSWORD in .env (tools/create-test-account.ts)");
  const config = loadGatewayConfig();
  const files = new ClientFiles(config.clientDirectory);
  const gateway = createGatewayServer({ files, allowedOrigins: config.allowedOrigins });
  attachSessionProxy(gateway, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
  await new Promise<void>((done) => gateway.listen(0, "127.0.0.1", done));
  const base = `ws://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const open = (route: string) => WebSocketByteStream.connect(`${base}${route}`,
    (url) => new NodeWebSocket(url, { origin: config.allowedOrigins[0] }) as unknown as WebSocket);
  const shutDown = async () => { gateway.close(); await files.close(); };
  try {
    const auth = await open("/v1/auth");
    const result = await logon(auth, account, password, locale);
    auth.close();
    const session = await WorldSession.open(await open("/v1/world"), { username: result.username, sessionKey: result.sessionKey, realmId: result.realms[0]!.id });
    const character = (await session.characters())[0];
    if (!character) throw new Error("The test account has no character (tools/create-test-character.ts)");
    beforeLogin?.(session);
    const client = new WorldClient(session, character);
    client.log = (message, error) => console.error(`[world] ${message}`, error);
    await client.login(character.guid);
    return { client, close: async () => { client.close(); session.close(); await shutDown(); } };
  } catch (error) {
    await shutDown();
    throw error;
  }
}
