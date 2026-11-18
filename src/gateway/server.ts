// The gateway's HTTP side. Milestone 1 routes:
//   GET /health                       → {"status":"ok"}
//   GET /v1/<locale>/file?path=<path> → the interface file from that locale's MPQ chain
//   GET /v1/config                    → the installed client's WTF\Config.wtf as {name: value}
// The session proxy (WebSocket ↔ authserver/worldserver) is attached next to this (SessionProxy.ts).

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { ClientFiles, contentType, validClientFilePath } from "./ClientFiles.ts";
import { isClientLocale } from "../locale/ClientLocale.ts";

export interface GatewayServerOptions {
  readonly files: ClientFiles;
  readonly allowedOrigins: readonly string[];
  /** The installed client (for WTF\Config.wtf); without it /v1/config answers 404. */
  readonly clientDirectory?: string | undefined;
}

const FILE_ROUTE = /^\/v1\/([^/]+)\/file$/;

function end(response: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  response.writeHead(status, headers).end();
}

/** `SET name "value"` lines; the browser parses the same format (src/glue/CVars.ts). */
async function readConfigWtf(clientDirectory: string): Promise<Record<string, string> | undefined> {
  let text: string;
  try {
    text = await readFile(join(clientDirectory, "WTF", "Config.wtf"), "utf8");
  } catch {
    return undefined;
  }
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*SET\s+(\S+)\s+"(.*)"\s*$/i.exec(line);
    if (match) values[match[1]!] = match[2]!;
  }
  return values;
}

async function handle(request: IncomingMessage, response: ServerResponse, options: GatewayServerOptions): Promise<void> {
  const url = new URL(request.url ?? "/", "http://gateway.invalid");
  if (url.pathname === "/health") {
    response.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
    return;
  }
  const route = FILE_ROUTE.exec(url.pathname);
  if (!route && url.pathname !== "/v1/config") return end(response, 404);

  // Only the page's own origins may read client files or configuration.
  const origin = request.headers.origin;
  if (origin === undefined || !options.allowedOrigins.includes(origin)) return end(response, 403);
  const cors = { "access-control-allow-origin": origin, vary: "Origin" };
  if (request.method !== "GET") return end(response, 405, cors);

  if (url.pathname === "/v1/config") {
    const config = options.clientDirectory ? await readConfigWtf(options.clientDirectory) : undefined;
    if (!config) return end(response, 404, cors);
    response.writeHead(200, { ...cors, "cache-control": "no-store", "content-type": "application/json" }).end(JSON.stringify(config));
    return;
  }

  const locale = route![1];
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
