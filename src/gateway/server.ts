// The gateway's HTTP side. Milestone 1 routes:
//   GET /health                       → {"status":"ok"}
//   GET /v1/<locale>/file?path=<path> → the interface file from that locale's MPQ chain
//   GET /v1/config                    → the installed client's WTF\Config.wtf as {name: value}
//   GET /v1/<locale>/cvar-defaults    → the engine's CVar defaults from its Wow.exe for that locale as {name: value}
//   GET /v1/cvar-scopes               → the CVars kept in the account data, {name: 0 account | 1 character}
//   GET /v1/<locale>/addons           → the add-ons as [{name, toc, disk}]: the client's own (Blizzard_*,
//                                       from the archives) first, then those in ADDONS_DIR (disk: true)
//   GET|POST /v1/wtf?path=<path>      → read or write (&delete=1: delete) a SavedVariables file or
//                                       AddOns.txt in WTF_DIR
//   GET /v1/<locale>/icons            → the icon files under Interface\Icons (names, the macro icon lists)
//   GET /v1/engine-tables             → chat type colors and default chat groups from Wow.exe
//   GET /v1/<locale>/spells?ids=…     → those spells' records from the locale's DBCs (SpellRecords.ts)
//   GET /v1/<locale>/items?ids=…      → those items' class, inventory type and icon (ItemRecords.ts)
//   GET /v1/dev/test-login[?slot=2]   → a test account from .env, only when the gateway runs with
//                                       --test-login on a loopback address (the page's ?autologin[=2])
//   /v1/dev/agent/…                   → automation commands for the page, only with --agent (AgentBridge.ts)
// The session proxy (WebSocket ↔ authserver/worldserver) is attached next to this (SessionProxy.ts).

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { ClientFiles, contentType, validClientFilePath } from "./ClientFiles.ts";
import { readCVarDefaults, type CVarDefault } from "./CVarDefaults.ts";
import { readEngineTables, type EngineTables } from "./EngineTables.ts";
import { SpellRecords } from "./SpellRecords.ts";
import { ItemRecords } from "./ItemRecords.ts";
import { isClientLocale } from "../locale/ClientLocale.ts";
import type { AgentBridge } from "./AgentBridge.ts";
import type { DiskAddOns } from "./DiskAddOns.ts";
import { validWtfPath, type WtfFolder } from "./WtfFolder.ts";

export interface GatewayServerOptions {
  readonly files: ClientFiles;
  /** Third-party add-ons (ADDONS_DIR); absent: only the archives' add-ons. */
  readonly diskAddOns?: DiskAddOns | undefined;
  /** SavedVariables and AddOns.txt (WTF_DIR); absent: /v1/wtf answers 404. */
  readonly wtf?: WtfFolder | undefined;
  readonly allowedOrigins: readonly string[];
  /** The installed client (WTF\Config.wtf, Wow.exe); without it /v1/config and /v1/<locale>/cvar-defaults answer 404. */
  readonly clientDirectory?: string | undefined;
  /** The local test account, for development only (main.ts --test-login); absent: the route answers 404. */
  readonly testLogin?: ReadonlyMap<string, { readonly account: string; readonly password: string }> | undefined;
  /** Automation commands for the page, for development only (main.ts --agent); absent: 404. */
  readonly agent?: AgentBridge | undefined;
}

const FILE_ROUTE = /^\/v1\/([^/]+)\/file$/;
const ADDONS_ROUTE = /^\/v1\/([^/]+)\/addons$/;
const ICONS_ROUTE = /^\/v1\/([^/]+)\/icons$/;
const SPELLS_ROUTE = /^\/v1\/([^/]+)\/spells$/;
const ITEMS_ROUTE = /^\/v1\/([^/]+)\/items$/;
/** Spell records per gateway (their tables are held per files object). */
const spellRecords = new WeakMap<ClientFiles, SpellRecords>();
const itemRecords = new WeakMap<ClientFiles, ItemRecords>();

/** `ids=1,2,3`: whole non-negative numbers, at most 2000. */
function recordIds(url: URL): number[] | undefined {
  const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(Number);
  return ids.length > 2000 || ids.some((id) => !Number.isInteger(id) || id < 0) ? undefined : ids;
}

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

/** Read once per client directory: the executable cannot change under a running gateway. */
const cvarDefaults = new Map<string, Promise<CVarDefault[] | undefined>>();

/** The defaults for one locale: a few the engine picks by locale (timeMgrUseMilitaryTime). */
async function readDefaults(clientDirectory: string, locale: string): Promise<Record<string, string> | undefined> {
  let defaults = cvarDefaults.get(clientDirectory);
  if (!defaults) {
    defaults = readFile(join(clientDirectory, "Wow.exe")).then((bytes) => [...readCVarDefaults(bytes).values()], () => undefined);
    cvarDefaults.set(clientDirectory, defaults);
  }
  const list = await defaults;
  return list && Object.fromEntries(list.map((cvar) => [cvar.name, cvar.localeDefaults?.[locale] ?? cvar.defaultValue]));
}

/**
 * The CVars saved in the account data (Wow.exe 0x529080 registers 0x512890 for account data 0 with
 * scope 0x10 and for 1 with 0x20; the filter 0x767030 takes flags & 0x30 and leaves out 0x80): name ->
 * 0 the account's, 1 the character's.
 */
async function readScopes(clientDirectory: string): Promise<Record<string, number> | undefined> {
  let defaults = cvarDefaults.get(clientDirectory);
  if (!defaults) {
    defaults = readFile(join(clientDirectory, "Wow.exe")).then((bytes) => [...readCVarDefaults(bytes).values()], () => undefined);
    cvarDefaults.set(clientDirectory, defaults);
  }
  const list = await defaults;
  if (!list) return undefined;
  const scopes: Record<string, number> = {};
  for (const cvar of list) {
    if (!Number.isFinite(cvar.flags) || (cvar.flags & 0x80) !== 0) continue;
    if ((cvar.flags & 0x30) === 0x10) scopes[cvar.name] = 0;
    else if ((cvar.flags & 0x30) === 0x20) scopes[cvar.name] = 1;
  }
  return scopes;
}

const engineTables = new Map<string, Promise<EngineTables | undefined>>();

function readTables(clientDirectory: string): Promise<EngineTables | undefined> {
  let tables = engineTables.get(clientDirectory);
  if (!tables) {
    tables = readFile(join(clientDirectory, "Wow.exe")).then((bytes) => readEngineTables(bytes), () => undefined);
    engineTables.set(clientDirectory, tables);
  }
  return tables;
}

const JSON_ROUTES = new Set(["/v1/config", "/v1/engine-tables"]);
const CVAR_DEFAULTS_ROUTE = /^\/v1\/([^/]+)\/cvar-defaults$/;
const CVAR_SCOPES_ROUTE = /^\/v1\/cvar-scopes$/;
const TEST_LOGIN_ROUTE = "/v1/dev/test-login";
const WTF_ROUTE = "/v1/wtf";
/** A SavedVariables file larger than this is refused (the page sends it whole). */
const MAX_WTF_BYTES = 16 << 20;

async function handle(request: IncomingMessage, response: ServerResponse, options: GatewayServerOptions): Promise<void> {
  const url = new URL(request.url ?? "/", "http://gateway.invalid");
  if (url.pathname === "/health") {
    response.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
    return;
  }
  if (options.agent?.handle(request, response, url, options.allowedOrigins)) return;
  const route = FILE_ROUTE.exec(url.pathname);
  const addons = ADDONS_ROUTE.exec(url.pathname);
  const icons = ICONS_ROUTE.exec(url.pathname);
  const spells = SPELLS_ROUTE.exec(url.pathname);
  const items = ITEMS_ROUTE.exec(url.pathname);
  const cvarDefaultsRoute = CVAR_DEFAULTS_ROUTE.exec(url.pathname);
  const cvarScopesRoute = CVAR_SCOPES_ROUTE.exec(url.pathname);
  const testLogin = url.pathname === TEST_LOGIN_ROUTE;
  const wtfRoute = url.pathname === WTF_ROUTE;
  if (!route && !wtfRoute && !addons && !icons && !spells && !items && !cvarDefaultsRoute && !cvarScopesRoute && !testLogin && !JSON_ROUTES.has(url.pathname)) return end(response, 404);

  // Only the page's own origins may read client files or configuration.
  const origin = request.headers.origin;
  if (origin === undefined || !options.allowedOrigins.includes(origin)) return end(response, 403);
  const cors = { "access-control-allow-origin": origin, vary: "Origin" };

  if (wtfRoute) {
    const path = validWtfPath(url.searchParams.get("path"));
    if (!options.wtf) return end(response, 404, cors);
    if (path === undefined) return end(response, 400, cors);
    if (request.method === "GET") {
      const bytes = await options.wtf.read(path);
      if (bytes === undefined) return end(response, 404, cors);
      response.writeHead(200, { ...cors, "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" }).end(bytes);
      return;
    }
    // POST with a text body is a simple request: no preflight, and only the page's origins get here.
    if (request.method !== "POST") return end(response, 405, cors);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_WTF_BYTES) return end(response, 413, cors);
      chunks.push(chunk);
    }
    if (url.searchParams.get("delete") === "1") await options.wtf.remove(path);
    else await options.wtf.write(path, new Uint8Array(Buffer.concat(chunks)));
    return end(response, 204, cors);
  }

  if (request.method !== "GET") return end(response, 405, cors);

  if (JSON_ROUTES.has(url.pathname)) {
    const directory = options.clientDirectory;
    const body = !directory ? undefined
      : url.pathname === "/v1/config" ? await readConfigWtf(directory)
      : await readTables(directory);
    if (!body) return end(response, 404, cors);
    response.writeHead(200, { ...cors, "cache-control": "no-store", "content-type": "application/json" }).end(JSON.stringify(body));
    return;
  }

  if (cvarScopesRoute) {
    const body = options.clientDirectory ? await readScopes(options.clientDirectory) : undefined;
    if (!body) return end(response, 404, cors);
    response.writeHead(200, { ...cors, "cache-control": "no-store", "content-type": "application/json" }).end(JSON.stringify(body));
    return;
  }

  if (cvarDefaultsRoute) {
    const locale = cvarDefaultsRoute[1];
    if (!isClientLocale(locale)) return end(response, 400, cors);
    const body = options.clientDirectory ? await readDefaults(options.clientDirectory, locale) : undefined;
    if (!body) return end(response, 404, cors);
    response.writeHead(200, { ...cors, "cache-control": "no-store", "content-type": "application/json" }).end(JSON.stringify(body));
    return;
  }

  if (testLogin) {
    // ?slot=2: the second test account (a second page).
    const login = options.testLogin?.get(url.searchParams.get("slot") ?? "1");
    if (!login) return end(response, 404, cors);
    response.writeHead(200, { ...cors, "cache-control": "no-store", "content-type": "application/json" }).end(JSON.stringify(login));
    return;
  }

  if (items) {
    const locale = items[1];
    const ids = recordIds(url);
    if (!isClientLocale(locale) || !ids) return end(response, 400, cors);
    let records = itemRecords.get(options.files);
    if (!records) itemRecords.set(options.files, (records = new ItemRecords(options.files)));
    response.writeHead(200, { ...cors, "cache-control": "no-cache", "content-type": "application/json" })
      .end(JSON.stringify(await records.records(locale, ids)));
    return;
  }

  if (spells) {
    const locale = spells[1];
    const ids = recordIds(url);
    if (!isClientLocale(locale) || !ids) return end(response, 400, cors);
    let records = spellRecords.get(options.files);
    if (!records) spellRecords.set(options.files, (records = new SpellRecords(options.files)));
    response.writeHead(200, { ...cors, "cache-control": "no-cache", "content-type": "application/json" })
      .end(JSON.stringify(await records.records(locale, ids)));
    return;
  }

  if (icons) {
    const locale = icons[1];
    if (!isClientLocale(locale)) return end(response, 400, cors);
    response.writeHead(200, { ...cors, "cache-control": "no-cache", "content-type": "application/json" })
      .end(JSON.stringify(await options.files.icons(locale)));
    return;
  }

  if (addons) {
    const locale = addons[1];
    if (!isClientLocale(locale)) return end(response, 400, cors);
    const archive = (await options.files.addOns(locale)).map((addOn) => ({ ...addOn, disk: false }));
    // Wow.exe 0x5F8F50: the archives first; a disk folder of a name already known is not read again.
    const known = new Set(archive.map((addOn) => addOn.name.toLowerCase()));
    const disk = (await options.diskAddOns?.list() ?? []).filter((addOn) => !known.has(addOn.name.toLowerCase()))
      .map((addOn) => ({ ...addOn, disk: true }));
    response.writeHead(200, { ...cors, "cache-control": "no-cache", "content-type": "application/json" })
      .end(JSON.stringify([...archive, ...disk]));
    return;
  }

  const locale = route![1];
  const path = validClientFilePath(url.searchParams.get("path"));
  if (!isClientLocale(locale) || path === undefined) return end(response, 400, cors);

  const fromDisk = options.diskAddOns && await options.diskAddOns.owns(path)
    && !(await options.files.addOns(locale)).some((addOn) => path.toLowerCase().startsWith(`interface\\addons\\${addOn.name.toLowerCase()}\\`));
  const bytes = fromDisk ? await options.diskAddOns!.read(path) : await options.files.read(locale, path);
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
