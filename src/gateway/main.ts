// Usage: node src/gateway/main.ts [--test-login] [--agent]
// --test-login: hand the test account in .env (TEST_ACCOUNT/TEST_PASSWORD) to the page, so that
// `?autologin` logs in by itself (development checks). Only on a loopback address.
// --agent: carry automation commands to the page (tools/agent.ts). Only on a loopback address.
// ADDONS_DIR / WTF_DIR (.env or environment, optional): third-party add-ons and their SavedVariables
// (DiskAddOns.ts, WtfFolder.ts). Only on a loopback address.
import { ClientFiles } from "./ClientFiles.ts";
import { AgentBridge } from "./AgentBridge.ts";
import { checkAddOnHost, checkAgentHost, loadGatewayConfig, loadTestLogin } from "./config.ts";
import { DiskAddOns } from "./DiskAddOns.ts";
import { WtfFolder } from "./WtfFolder.ts";
import { createGatewayServer } from "./server.ts";
import { attachSessionProxy } from "./SessionProxy.ts";

const config = loadGatewayConfig();
checkAddOnHost(config);
const files = new ClientFiles(config.clientDirectory);
const diskAddOns = config.addOnsDirectory ? new DiskAddOns(config.addOnsDirectory) : undefined;
const wtf = config.wtfDirectory ? new WtfFolder(config.wtfDirectory) : undefined;
const testLogin = process.argv.includes("--test-login") ? loadTestLogin(config) : undefined;
const agent = process.argv.includes("--agent") ? (checkAgentHost(config), new AgentBridge()) : undefined;
const server = createGatewayServer({ files, diskAddOns, wtf, allowedOrigins: config.allowedOrigins, clientDirectory: config.clientDirectory, testLogin, agent });
const sockets = attachSessionProxy(server, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
server.listen(config.port, config.host, () => {
  console.log(`gateway listening on http://${config.host}:${config.port} (client ${config.clientDirectory})`);
  console.log(`  /v1/auth  → ${config.auth.host}:${config.auth.port}`);
  console.log(`  /v1/world → ${config.world.host}:${config.world.port}`);
  if (testLogin) console.log(`  /v1/dev/test-login → the test accounts from .env (--test-login, slots ${[...testLogin.keys()].join(", ")})`);
  if (diskAddOns) console.log(`  add-ons on disk    → ${config.addOnsDirectory}`);
  if (wtf) console.log(`  /v1/wtf            → ${config.wtfDirectory} (SavedVariables, AddOns.txt)`);
  if (agent) console.log("  /v1/dev/agent/…    → automation commands for the page (--agent, tools/agent.ts)");
});

const shutdown = (): void => {
  for (const socket of sockets.clients) socket.close(1001, "gateway stopping");
  server.close();
  void files.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
