// The gateway's automation bridge (src/gateway/AgentBridge.ts): a command from a terminal reaches the
// polling page and its answer comes back; other origins are refused; no page means 503.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { AgentBridge } from "../src/gateway/AgentBridge.ts";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { createGatewayServer } from "../src/gateway/server.ts";

const PAGE = "http://localhost:5174";

test("agent bridge: command → page → answer; origins checked", async () => {
  const files = new ClientFiles("F:/nowhere");
  const server = createGatewayServer({ files, allowedOrigins: [PAGE], agent: new AgentBridge() });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/dev/agent`;
  const command = (body: unknown, origin?: string) => fetch(`${base}/command`, {
    method: "POST", body: JSON.stringify(body), headers: origin ? { origin } : {},
  });
  try {
    assert.equal((await command({ command: "state" })).status, 503, "no page polled yet");
    assert.equal((await fetch(`${base}/next`)).status, 403, "the page's routes need its origin");
    assert.equal((await command({ command: "state" }, "http://evil.example")).status, 403);

    // The page polls; the command arrives; the page answers.
    const poll = fetch(`${base}/next`, { headers: { origin: PAGE } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const answered = command({ command: "lua", args: { code: "1 + 1" } });
    const delivered = await (await poll).json() as { id: number; command: string; args: { code: string } };
    assert.deepEqual([delivered.command, delivered.args.code], ["lua", "1 + 1"]);
    const reply = await fetch(`${base}/reply/${delivered.id}`, { method: "POST", headers: { origin: PAGE }, body: JSON.stringify({ ok: true, result: 2 }) });
    assert.equal(reply.status, 204);
    const response = await answered;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, result: 2 });
  } finally {
    server.closeAllConnections();
    server.close();
    await files.close();
  }
});

test("without --agent the routes are not there", async () => {
  const files = new ClientFiles("F:/nowhere");
  const server = createGatewayServer({ files, allowedOrigins: [PAGE] });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/dev/agent/command`, { method: "POST", body: "{}" });
    assert.equal(response.status, 404);
  } finally {
    server.close();
    await files.close();
  }
});
