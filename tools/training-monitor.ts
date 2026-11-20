// Watches the boss training as it runs, from the world server's log (server/mod-wotlk-training's run
// log): `mgt-run` (a run starts or stops), `mgt-tick` (each second: the boss and every raid member)
// and `mgt-anomaly` (what is not as intended).
//
//   node tools/training-monitor.ts                 follow the log; anomalies as they come, a line
//                                                  every 5 s, a summary when a run stops
//   node tools/training-monitor.ts --since 10m     the runs of the last ten minutes, summarised, then exit
//   options: --container <name> (wotlk-browser-ac-worldserver), --every <s> (5), --quiet (no 5 s lines)
//
// The summary per run: anomalies by kind and by player, the bots' last actions when they were off
// their plan (what took them there), the phases, how far the stack stood from its planned spots,
// Coldflame hits by player, deaths, impales.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const container = option("--container", "wotlk-browser-ac-worldserver")!;
const since = option("--since");
const every = Number(option("--every", "5"));
const quiet = args.includes("--quiet");
const follow = since === undefined;

interface Member { n: string; r: string; mode: string; x: number; y: number; boss: number; ang: number; off: number; mv: number; hp: number; imp: number; dead: number; cf: number; act: string; actAge: number }
interface Tick { t: number; phase: string; boss: { x: number; y: number; o: number; hp: number; storm: number; combat: number; victim: string; middleOff: number }; stack: { x: number; y: number }; raid: Member[] }
interface Anomaly { t: number; kind: string; who: string; [key: string]: unknown }

class Run {
  start = "";
  ticks = 0;
  stormTicks = 0;
  anomalies: Anomaly[] = [];
  coldflame = new Map<string, number>();
  awayActions = new Map<string, number>();
  phases = new Map<string, number>();
  stackSpread: number[] = [];
  impaled = new Set<string>();
  lastHp = 100;
  /** The phases in the order they came, with the second each began. */
  sequence: string[] = [];
  lastPhase = "";
  /** Bone Storm charges (target, how far) and reactions such as Disengage. */
  charges: string[] = [];
  reactions: string[] = [];
}

let run: Run | undefined;
const stripAnsi = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");
const count = <K>(map: Map<K, number>, key: K, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const top = (map: Map<string, number>, n = 8) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join(", ") || "none";

function summary(r: Run): void {
  const byKind = new Map<string, number>(), byWho = new Map<string, number>();
  for (const a of r.anomalies) { count(byKind, a.kind); count(byWho, `${a.who}:${a.kind}`); }
  const spread = r.stackSpread.length ? (r.stackSpread.reduce((a, b) => a + b, 0) / r.stackSpread.length).toFixed(1) : "-";
  const worst = r.stackSpread.length ? Math.max(...r.stackSpread).toFixed(1) : "-";
  console.log(`\n=== run "${r.start}": ${r.ticks} s (${r.stormTicks} s Bone Storm), boss at ${r.lastHp.toFixed(0)} %`);
  console.log(`anomalies: ${top(byKind)}`);
  console.log(`by player: ${top(byWho, 12)}`);
  console.log(`phases (s): ${top(r.phases)}`);
  console.log(`phase order: ${r.sequence.join(" > ") || "-"}`);
  console.log(`storm charges: ${r.charges.join(", ") || "none"}`);
  console.log(`reactions: ${r.reactions.join(", ") || "none"}`);
  console.log(`actions when off the plan: ${top(r.awayActions)}`);
  console.log(`melee, ranged, healers off their planned spot once he stands: mean ${spread} yd, worst ${worst} yd`);
  console.log(`Coldflame hits: ${top(r.coldflame, 12)}`);
  console.log(`impaled: ${[...r.impaled].join(", ") || "none"}`);
}

function onLine(raw: string): void {
  const line = stripAnsi(raw);
  const at = line.search(/mgt-(run|tick|anomaly|charge|react) /);
  if (at < 0) return;
  const [tag, ...rest] = line.slice(at).split(" ");
  let data: any;
  try { data = JSON.parse(rest.join(" ")); } catch { return; }
  if (tag === "mgt-run") {
    if (data.start !== undefined) {
      if (run) summary(run);
      run = new Run();
      run.start = `${data.start}${data.hc ? " hc" : ""}`;
      if (follow) console.log(`--- run starts: ${run.start}`);
    } else if (data.stop !== undefined && run) {
      summary(run);
      run = undefined;
    }
    return;
  }
  run ??= Object.assign(new Run(), { start: "(started before the log)" });
  if (tag === "mgt-charge") {
    const text = `#${data.n} ${data.who} (${Number(data.dist).toFixed(0)} yd) t${run.ticks}`;
    if (data.n === 1) run.charges.push("|");
    run.charges.push(text);
    if (follow) console.log(`> charge ${text}`);
    return;
  }
  if (tag === "mgt-react") {
    // result: SpellCastResult, 255 (SPELL_CAST_OK) when it went off.
    const text = `${data.who} ${data.react} at ${Number(data.boss).toFixed(1)} yd t${run.ticks}${data.result !== undefined && data.result !== 255 ? ` failed (${data.result})` : ""}`;
    run.reactions.push(text);
    if (follow) console.log(`> ${text}`);
    return;
  }
  if (tag === "mgt-anomaly") {
    const a = data as Anomaly;
    run.anomalies.push(a);
    if (a.kind === "off-plan" && typeof a["act"] === "string") count(run.awayActions, `${a["role"]}:${a["act"]}`);
    if (follow) console.log(`! t${a.t} ${a.kind} ${a.who} ${JSON.stringify(Object.fromEntries(Object.entries(a).filter(([k]) => !["t", "kind", "who"].includes(k))))}`);
    return;
  }
  const tick = data as Tick;
  run.ticks = tick.t;
  run.lastHp = tick.boss.hp;
  if (tick.boss.storm) run.stormTicks++;
  count(run.phases, tick.phase ?? "?");
  if (tick.phase !== run.lastPhase) { run.sequence.push(`${tick.phase} t${tick.t}`); run.lastPhase = tick.phase; if (follow) console.log(`> phase ${tick.phase} at t${tick.t}`); }
  const stack = tick.raid.filter((m) => m.r === "melee" || m.r === "ranged" || m.r === "healer");
  for (const m of tick.raid) {
    if (m.cf) count(run.coldflame, m.n, m.cf);
    if (m.imp) run.impaled.add(m.n);
  }
  if (!tick.boss.storm && tick.boss.combat && tick.t > 10) for (const m of stack) if (!m.imp && !m.dead && m.off >= 0) run.stackSpread.push(m.off);
  if (follow && !quiet && tick.t % every === 0) {
    const tanks = tick.raid.filter((m) => m.r === "tank").map((m) => `${m.n} ${m.boss.toFixed(0)}yd`).join(" ");
    const spread = stack.length ? Math.max(...stack.map((m) => m.off)).toFixed(1) : "-";
    const moving = stack.filter((m) => m.mv).map((m) => `${m.n}(${m.act})`).join(" ");
    console.log(`t${tick.t} ${tick.phase} boss ${tick.boss.hp.toFixed(0)}% on ${tick.boss.victim || "-"} middle+${tick.boss.middleOff.toFixed(0)} | tanks ${tanks} | stack worst ${spread} yd off plan | moving: ${moving || "none"}`);
  }
}

const docker = spawn("docker", ["logs", ...(follow ? ["-f", "--since", "1s"] : ["--since", since!]), container], { stdio: ["ignore", "pipe", "pipe"] });
for (const stream of [docker.stdout, docker.stderr]) createInterface({ input: stream }).on("line", onLine);
docker.on("close", () => { if (run && !follow) summary(run); process.exit(0); });
process.on("SIGINT", () => { if (run) summary(run); docker.kill(); process.exit(0); });
