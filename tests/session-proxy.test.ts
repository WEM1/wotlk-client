import assert from "node:assert/strict";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import test from "node:test";
import { WebSocket } from "ws";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { createGatewayServer } from "../src/gateway/server.ts";
import { attachSessionProxy, CLOSE_BACKEND_UNREACHABLE } from "../src/gateway/SessionProxy.ts";

const ORIGIN = "http://127.0.0.1:5174";

async function listen(server: { listen(port: number, host: string, cb: () => void): unknown; address(): unknown }): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

test("the proxy forwards bytes both ways exactly and refuses foreign origins", async (t) => {
  // A TCP "authserver" that echoes every byte back, reversed per chunk so the test sees it was the server.
  const backend = createTcpServer((socket: Socket) => socket.on("data", (chunk) => socket.write(Buffer.from(chunk).reverse())));
  const backendPort = await listen(backend);
  const gateway = createGatewayServer({ files: new ClientFiles("unused"), allowedOrigins: [ORIGIN] });
  const target = { host: "127.0.0.1", port: backendPort };
  // `world` points at a port with nothing behind it, to see the failure reason.
  const dead = createTcpServer();
  const deadPort = await listen(dead);
  await new Promise((resolve) => dead.close(resolve));
  attachSessionProxy(gateway, { auth: target, world: { host: "127.0.0.1", port: deadPort }, allowedOrigins: [ORIGIN] });
  const gatewayPort = await listen(gateway);
  t.after(() => { gateway.close(); backend.close(); });
  const url = (path: string) => `ws://127.0.0.1:${gatewayPort}${path}`;

  const socket = new WebSocket(url("/v1/auth"), { origin: ORIGIN });
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  const reply = new Promise<Buffer>((resolve) => socket.once("message", (data) => resolve(data as Buffer)));
  socket.send(Uint8Array.of(0, 1, 2, 255, 128));
  assert.deepEqual([...await reply], [128, 255, 2, 1, 0]);
  socket.close();

  const refused = new WebSocket(url("/v1/auth"), { origin: "http://evil.test" });
  const status = await new Promise<number>((resolve) => refused.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0)));
  assert.equal(status, 403);
  const unknown = new WebSocket(url("/v1/other"), { origin: ORIGIN });
  assert.equal(await new Promise<number>((resolve) => unknown.once("unexpected-response", (_r, response) => resolve(response.statusCode ?? 0))), 404);

  const world = new WebSocket(url("/v1/world"), { origin: ORIGIN });
  const closed = await new Promise<[number, string]>((resolve) => world.once("close", (code, reason) => resolve([code, reason.toString()])));
  assert.deepEqual(closed, [CLOSE_BACKEND_UNREACHABLE, "worldserver unreachable"]);
});
