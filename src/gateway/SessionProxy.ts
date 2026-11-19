// WebSocket ↔ TCP for the authserver (`/v1/auth`) and worldserver (`/v1/world`), byte-exact.
// One WebSocket per TCP connection; either side closing closes the other. A failure is reported in
// the close reason, which the browser shows (docs/BROWSER-TEXT.md).

import { connect, type Socket } from "node:net";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { CLOSE_BACKEND_CLOSED, CLOSE_BACKEND_FAILED, CLOSE_BACKEND_UNREACHABLE } from "../net/CloseCodes.ts";

export interface ProxyTarget {
  readonly host: string;
  readonly port: number;
}

export interface SessionProxyOptions {
  readonly auth: ProxyTarget;
  readonly world: ProxyTarget;
  readonly allowedOrigins: readonly string[];
}

export { CLOSE_BACKEND_CLOSED, CLOSE_BACKEND_FAILED, CLOSE_BACKEND_UNREACHABLE };

const ROUTES = { "/v1/auth": "auth", "/v1/world": "world" } as const;

function bridge(socket: WebSocket, target: ProxyTarget, label: string): void {
  let open = false;
  const tcp: Socket = connect({ host: target.host, port: target.port });
  tcp.setNoDelay(true);
  tcp.on("connect", () => { open = true; });
  tcp.on("data", (chunk: Buffer) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(chunk, { binary: true });
  });
  tcp.on("error", () => {
    if (socket.readyState === WebSocket.OPEN) {
      if (open) socket.close(CLOSE_BACKEND_FAILED, `${label} connection failed`);
      else socket.close(CLOSE_BACKEND_UNREACHABLE, `${label} unreachable`);
    }
  });
  tcp.on("close", () => {
    if (socket.readyState === WebSocket.OPEN) socket.close(CLOSE_BACKEND_CLOSED, `${label} closed the connection`);
  });
  socket.on("message", (data, isBinary) => {
    if (!isBinary) {
      socket.close(1003, "binary messages only");
      return;
    }
    const chunk = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (tcp.writable) tcp.write(chunk);
  });
  socket.on("close", () => tcp.destroy());
  socket.on("error", () => tcp.destroy());
}

/** Adds the two session routes to `server`'s upgrade handling; other upgrade paths are refused. */
export function attachSessionProxy(server: Server, options: SessionProxyOptions): WebSocketServer {
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on("upgrade", (request: IncomingMessage, stream: Duplex, head: Buffer) => {
    const path = new URL(request.url ?? "/", "http://gateway.invalid").pathname;
    const route = ROUTES[path as keyof typeof ROUTES];
    const origin = request.headers.origin;
    if (!route || origin === undefined || !options.allowedOrigins.includes(origin)) {
      stream.end(`HTTP/1.1 ${route ? "403 Forbidden" : "404 Not Found"}\r\nConnection: close\r\n\r\n`);
      return;
    }
    sockets.handleUpgrade(request, stream, head, (socket) => bridge(socket, options[route], route === "auth" ? "authserver" : "worldserver"));
  });
  return sockets;
}
