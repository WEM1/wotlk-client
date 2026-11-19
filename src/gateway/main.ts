// Usage: node src/gateway/main.ts [--test-login]
// --test-login: hand the test account in .env (TEST_ACCOUNT/TEST_PASSWORD) to the page, so that
// `?autologin` logs in by itself (development checks). Only on a loopback address.
import { ClientFiles } from "./ClientFiles.ts";
import { loadGatewayConfig, loadTestLogin } from "./config.ts";
import { createGatewayServer } from "./server.ts";
import { attachSessionProxy } from "./SessionProxy.ts";

const config = loadGatewayConfig();
const files = new ClientFiles(config.clientDirectory);
const testLogin = process.argv.includes("--test-login") ? loadTestLogin(config) : undefined;
const server = createGatewayServer({ files, allowedOrigins: config.allowedOrigins, clientDirectory: config.clientDirectory, testLogin });
const sockets = attachSessionProxy(server, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
server.listen(config.port, config.host, () => {
  console.log(`gateway listening on http://${config.host}:${config.port} (client ${config.clientDirectory})`);
  console.log(`  /v1/auth  → ${config.auth.host}:${config.auth.port}`);
  console.log(`  /v1/world → ${config.world.host}:${config.world.port}`);
  if (testLogin) console.log("  /v1/dev/test-login → the test account from .env (--test-login)");
});

const shutdown = (): void => {
  for (const socket of sockets.clients) socket.close(1001, "gateway stopping");
  server.close();
  void files.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
