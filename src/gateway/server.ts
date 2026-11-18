// The gateway's HTTP side. Milestone 1 routes:
//   GET /health                       → {"status":"ok"}
//   GET /v1/<locale>/file?path=<path> → the interface file from that locale's MPQ chain
// The session proxy (WebSocket ↔ authserver/worldserver) is added next to this.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ClientFiles, contentType, validClientFilePath } from "./ClientFiles.ts";
import { isClientLocale } from "../locale/ClientLocale.ts";

export interface GatewayServerOptions {
  readonly files: ClientFiles;
  readonly allowedOrigins: readonly string[];
}

const FILE_ROUTE = /^\/v1\/([^/]+)\/file$/;

function end(response: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  response.writeHead(status, headers).end();
}

async function handle(request: IncomingMessage, response: ServerResponse, options: GatewayServerOptions): Promise<void> {
  const url = new URL(request.url ?? "/", "http://gateway.invalid");
  if (url.pathname === "/health") {
    response.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
    return;
  }
  const route = FILE_ROUTE.exec(url.pathname);
  if (!route) return end(response, 404);

  // Only the page's own origins may read client files.
  const origin = request.headers.origin;
  if (origin === undefined || !options.allowedOrigins.includes(origin)) return end(response, 403);
  const cors = { "access-control-allow-origin": origin, vary: "Origin" };
  if (request.method !== "GET") return end(response, 405, cors);

  const locale = route[1];
  const path = validClientFilePath(url.searchParams.get("path"));
  if (!isClientLocale(locale) || path === undefined) return end(response, 400, cors);

  const bytes = await options.files.read(locale, path);
  if (bytes === undefined) return end(response, 404, cors);
  // The archives cannot change under a running process, so the content hash is a stable validator.
  const etag = `"${createHash("sha1").update(bytes).digest("hex")}"`;
  const headers = { ...cors, etag, "cache-control": "no-cache", "content-type": contentType(path) };
  if (request.headers["if-none-match"] === etag) return end(response, 304, headers);
  response.writeHead(200, { ...headers, "content-length": String(bytes.byteLength) }).end(bytes);
}

export function createGatewayServer(options: GatewayServerOptions): Server {
  return createServer((request, response) => {
    handle(request, response, options).catch((error: unknown) => {
      console.error("[gateway]", error);
      if (!response.headersSent) end(response, 500);
      else response.destroy();
    });
  });
}
