// Development (gateway started with --agent, loopback only): carries automation commands from a
// terminal to the page and its answers back, so scripts and AI agents can drive the running client
// (`node tools/agent.ts`, src/browser/Automation.ts).
//
//   POST /v1/dev/agent/command   {command, args, timeoutMs, page} → the page's answer (terminal side)
//   GET  /v1/dev/agent/next?page=N  the next command for page N, held up to 20 s, else 204 (the page polls)
// Pages are told apart by N ("1" by default; "2" for the page logged in with ?autologin=2).
//   POST /v1/dev/agent/reply/<id>  the page's answer {ok, result | error}
//
// The page's routes need one of its origins. The command route refuses any other origin, so a web
// page in the user's browser cannot use it; tools without an Origin header may.

import type { IncomingMessage, ServerResponse } from "node:http";

interface Command { id: number; command: string; args: unknown }
interface Reply { ok: boolean; result?: unknown; error?: string }

const POLL_HOLD_MS = 20_000;
/** A page that has not polled for this long is gone. */
const PAGE_GONE_MS = POLL_HOLD_MS + 10_000;
const MAX_BODY = 1 << 20;

interface Page {
  readonly queue: Command[];
  readonly polls: ((command: Command | undefined) => void)[];
  /** When the page last polled; undefined: never. */
  lastPoll: number | undefined;
}

export class AgentBridge {
  readonly #pages = new Map<string, Page>();
  readonly #replies = new Map<number, (reply: Reply) => void>();
  #nextId = 1;

  #page(id: string): Page {
    let page = this.#pages.get(id);
    if (!page) { page = { queue: [], polls: [], lastPoll: undefined }; this.#pages.set(id, page); }
    return page;
  }

  /** Answers the request if it is one of the agent routes; false otherwise. */
  handle(request: IncomingMessage, response: ServerResponse, url: URL, allowedOrigins: readonly string[]): boolean {
    if (!url.pathname.startsWith("/v1/dev/agent/")) return false;
    const origin = request.headers.origin;
    const fromPage = origin !== undefined && allowedOrigins.includes(origin);
    const cors: Record<string, string> = fromPage ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
    const json = (status: number, body: unknown) =>
      response.writeHead(status, { ...cors, "cache-control": "no-store", "content-type": "application/json" }).end(JSON.stringify(body));
    const route = url.pathname.slice("/v1/dev/agent/".length);

    if (route === "command" && request.method === "POST") {
      if (origin !== undefined && !fromPage) { json(403, { error: "origin not allowed" }); return true; }
      void readJson(request).then(async (body) => {
        const { command, args, timeoutMs, page: pageId } = body as { command?: string; args?: unknown; timeoutMs?: number; page?: string };
        if (typeof command !== "string") return json(400, { error: "command missing" });
        const id = String(pageId ?? "1");
        const page = this.#page(id);
        if (page.lastPoll === undefined || performance.now() - page.lastPoll > PAGE_GONE_MS) {
          return json(503, { error: `no page ${id} is connected (open the page in development mode${id === "1" ? "" : `, with ?autologin=${id}`})` });
        }
        const reply = await this.#send(page, command, args ?? {}, Math.min(timeoutMs ?? 30_000, 600_000));
        json(reply ? 200 : 504, reply ?? { ok: false, error: "the page did not answer in time" });
      }, (error: unknown) => json(400, { error: String(error) }));
      return true;
    }
    if (!fromPage) { json(403, { error: "origin not allowed" }); return true; }
    if (route === "next" && request.method === "GET") {
      const page = this.#page(url.searchParams.get("page") ?? "1");
      page.lastPoll = performance.now();
      const queued = page.queue.shift();
      if (queued) { json(200, queued); return true; }
      const timer = setTimeout(() => answer(undefined), POLL_HOLD_MS);
      const answer = (command: Command | undefined) => {
        clearTimeout(timer);
        const index = page.polls.indexOf(answer);
        if (index >= 0) page.polls.splice(index, 1);
        page.lastPoll = performance.now();
        if (command) json(200, command);
        else response.writeHead(204, cors).end();
      };
      page.polls.push(answer);
      request.on("close", () => {
        const index = page.polls.indexOf(answer);
        if (index >= 0) { page.polls.splice(index, 1); clearTimeout(timer); }
      });
      return true;
    }
    const reply = /^reply\/(\d+)$/.exec(route);
    if (reply && request.method === "POST") {
      void readJson(request).then((body) => {
        this.#replies.get(Number(reply[1]))?.(body as Reply);
        this.#replies.delete(Number(reply[1]));
        response.writeHead(204, cors).end();
      }, (error: unknown) => json(400, { error: String(error) }));
      return true;
    }
    json(404, { error: "unknown agent route" });
    return true;
  }

  #send(page: Page, command: string, args: unknown, timeoutMs: number): Promise<Reply | undefined> {
    const entry: Command = { id: this.#nextId++, command, args };
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#replies.delete(entry.id); resolve(undefined); }, timeoutMs);
      this.#replies.set(entry.id, (reply) => { clearTimeout(timer); resolve(reply); });
      const poll = page.polls.shift();
      if (poll) poll(entry);
      else page.queue.push(entry);
    });
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).byteLength;
    if (size > MAX_BODY * 16) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}
