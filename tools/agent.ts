// Drives the running page from a terminal (development): the gateway started with --agent carries the
// command to the page (src/gateway/AgentBridge.ts, src/browser/Automation.ts) and prints its answer
// as JSON. Made for scripts and AI agents: no screenshots or pixel coordinates needed.
//
// Usage: node tools/agent.ts <command> [arguments] [--json '{…}'] [--timeout ms] [--page 2]
// --page 2: the second page, the one opened with ?autologin=2 (the second test account).
//   state                                screen, player, cast, focus, open windows, log positions
//   enter-world                          from login or character select into the world (with ?autologin)
//   lua "<code>"                         e.g. lua "GetContainerItemCooldown(0, 1)"
//   frames [match] [--hidden] [--all]    visible frames with name, type, rect, text
//   texts                                every visible text
//   click <name or text> [--right] [--force]
//   hover <name or text>
//   key <KEY> [--hold ms]                ENTER, ESCAPE, B, SHIFT-B, F1 …; --hold keeps it down (walking)
//   type "<text>"                        into the focused edit box
//   errors | events | packets [--since n] [--match text]
//   screenshot [file.png] [--frame <name or text>] [--region left,bottom,width,height] [--scale s]
//   wait "<lua condition>" | wait --event NAME   [--timeout ms]
//   gaps [--limit n] [--match file-regex]  engine functions/methods the interface calls that are missing
//   locale enGB|deDE                     the language switch, as the page's buttons do it
//   camera [--yaw rad] [--pitch rad] [--distance yd] [--at entry|guid] [--face]
//   click-unit <entry|guid> [--right]    clicks a unit in the 3D world (a right click interacts: loot, attack)
//   hover-unit <entry|guid>              points at a unit in the 3D world (mouseover, tooltip)
//   walk-to <entry|guid|x,y> [--within yd] walks there round walls with the client's movement
//   perf [--since ms]                    login screen and world interface times, long tasks, frame times
//   reload [--search "?locale=deDE&autologin"]

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadGatewayConfig } from "../src/gateway/config.ts";

const argv = process.argv.slice(2);
const flags = new Map<string, string | true>();
const words: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  if (arg.startsWith("--")) {
    const next = argv[i + 1];
    const takesValue = ["--json", "--timeout", "--hold", "--at", "--yaw", "--pitch", "--distance", "--since", "--match", "--region", "--frame", "--scale", "--event", "--search", "--limit", "--within", "--page"].includes(arg);
    flags.set(arg.slice(2), takesValue && next !== undefined ? (i++, next) : true);
  } else words.push(arg);
}
const [command, ...rest] = words;
if (!command) {
  console.error("usage: node tools/agent.ts <command> … (see the comment at the top of tools/agent.ts)");
  process.exit(2);
}

const text = rest.join(" ");
const number = (name: string) => (typeof flags.get(name) === "string" ? Number(flags.get(name)) : undefined);
const timeoutMs = number("timeout");
let args: Record<string, unknown> = {};
switch (command) {
  case "lua": args = { code: text }; break;
  case "frames": args = { match: text || undefined, hidden: flags.has("hidden"), all: flags.has("all"), limit: number("limit") }; break;
  case "click": args = { target: text, button: flags.has("right") ? "RightButton" : "LeftButton", force: flags.has("force") }; break;
  case "hover": args = { target: text }; break;
  case "key": args = { key: text, hold: number("hold") }; break;
  case "type": args = { text }; break;
  case "errors": case "events": case "packets":
    args = { since: number("since"), match: flags.get("match"), limit: number("limit") }; break;
  case "screenshot": {
    const region = flags.get("region");
    if (typeof region === "string") {
      const [left, bottom, width, height] = region.split(",").map(Number);
      args = { region: { left, bottom, width, height } };
    }
    if (typeof flags.get("frame") === "string") args["frame"] = flags.get("frame");
    if (number("scale")) args["scale"] = number("scale");
    break;
  }
  case "wait": args = { lua: text || undefined, event: flags.get("event"), timeoutMs: timeoutMs ?? 10000 }; break;
  case "reload": args = { search: flags.get("search") }; break;
  case "locale": args = { locale: text }; break;
  case "perf": args = { since: number("since") }; break;
  case "objects": args = { limit: number("limit") }; break;
  case "walk-to": {
    const [x, y] = text.split(",").map(Number);
    args = text.includes(",") ? { x, y } : { target: text };
    if (number("within") !== undefined) args["within"] = number("within");
    break;
  }
  case "click-unit": case "hover-unit": args = { target: text, button: flags.has("right") ? "RightButton" : "LeftButton" }; break;
  case "camera": args = { yaw: number("yaw"), pitch: number("pitch"), distance: number("distance"), at: flags.get("at"), face: flags.has("face") }; break;
  case "gaps": args = { limit: number("limit"), match: flags.get("match") }; break;
}
const extra = flags.get("json");
if (typeof extra === "string") args = { ...args, ...JSON.parse(extra) as Record<string, unknown> };

const config = loadGatewayConfig();
const url = `http://${config.host}:${config.port}/v1/dev/agent/command`;

/** One command to the page; exits with its error. */
/** How long a command may take by default: a walk across a few tiles takes minutes. */
const DEFAULT_WAIT_MS: Record<string, number> = { "walk-to": 300_000 };

async function call(name: string, callArgs: Record<string, unknown>, waitMs = timeoutMs ?? DEFAULT_WAIT_MS[name] ?? 30000): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: name, args: callArgs, timeoutMs: waitMs + 5000, page: typeof flags.get("page") === "string" ? flags.get("page") : "1" }),
    });
  } catch {
    console.error(`the gateway is not reachable at ${url} (start it with --agent)`);
    process.exit(1);
  }
  if (response.status === 404) {
    console.error("the gateway has no agent route: start it with --agent");
    process.exit(1);
  }
  const reply = await response.json() as { ok: boolean; result?: unknown; error?: string };
  if (!reply.ok) {
    console.error(reply.error ?? `the gateway answered ${response.status}`);
    process.exit(1);
  }
  return reply.result;
}

/** Waits for a Lua condition; exits when it does not come true in time. */
async function until(lua: string, what: string, waitMs = 30000): Promise<void> {
  const result = await call("wait", { lua, timeoutMs: waitMs }, waitMs) as { ok: boolean };
  if (!result.ok) {
    console.error(`timed out waiting for ${what}`);
    process.exit(1);
  }
}

let result: unknown;
if (command === "enter-world") {
  // From wherever the page is (login with ?autologin, character select) into the world.
  await until("CURRENT_GLUE_SCREEN == 'charselect' and CharSelectEnterWorldButton:IsShown() or (PlayerFrame and PlayerFrame:IsShown())", "character select or the world");
  const state = await call("state", {}) as { screen: string };
  if (state.screen !== "world") {
    await call("click", { target: "CharSelectEnterWorldButton" });
    await until("PlayerFrame and PlayerFrame:IsShown()", "the world");
  }
  result = await call("state", {});
} else result = await call(command, args);
if (command === "screenshot") {
  const shot = result as { png: string; width: number; height: number };
  const file = resolve(rest[0] ?? join(tmpdir(), `wotlk-agent-${Date.now()}.png`));
  writeFileSync(file, Buffer.from(shot.png.replace(/^data:image\/png;base64,/, ""), "base64"));
  result = { file, width: shot.width, height: shot.height };
}
console.log(JSON.stringify(result, null, 2));
