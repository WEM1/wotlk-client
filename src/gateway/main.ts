import { ClientFiles } from "./ClientFiles.ts";
import { loadGatewayConfig } from "./config.ts";
import { createGatewayServer } from "./server.ts";
import { attachSessionProxy } from "./SessionProxy.ts";

const config = loadGatewayConfig();
const files = new ClientFiles(config.clientDirectory);
const server = createGatewayServer({ files, allowedOrigins: config.allowedOrigins, clientDirectory: config.clientDirectory });
const sockets = attachSessionProxy(server, { auth: config.auth, world: config.world, allowedOrigins: config.allowedOrigins });
server.listen(config.port, config.host, () => {
  console.log(`gateway listening on http://${config.host}:${config.port} (client ${config.clientDirectory})`);
  console.log(`  /v1/auth  → ${config.auth.host}:${config.auth.port}`);
  console.log(`  /v1/world → ${config.world.host}:${config.world.port}`);
});

const shutdown = (): void => {
  for (const socket of sockets.clients) socket.close(1001, "gateway stopping");
  server.close();
  void files.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
