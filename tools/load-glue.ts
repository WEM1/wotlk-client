// Diagnostic: loads the installed client's GlueXML into the interface runtime (no rendering) and
// summarizes what was built and every error by kind. Usage: node tools/load-glue.ts [deDE|enGB] [--all]
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";
import { createInterface } from "../src/ui/Interface.ts";

const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const chain = await ClientArchives.open(process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second", locale);
const decoder = new TextDecoder();
const ui = createInterface();
const started = performance.now();
const order = await ui.loader.fetchToc("Interface\\GlueXML\\GlueXML.toc", async (path) => {
  const bytes = chain.read(path);
  return bytes ? decoder.decode(bytes) : undefined;
});
ui.loader.run(order);
const elapsed = performance.now() - started;

const errors = ui.runtime.errors.map((error) => error.message.split("\n")[0]!);
const missingGlobals = new Map<string, number>();
const missingMethods = new Map<string, number>();
const other: string[] = [];
for (const message of errors) {
  const global = /attempt to call global '([^']+)'/.exec(message);
  const method = /attempt to call method '([^']+)'/.exec(message);
  if (global) missingGlobals.set(global[1]!, (missingGlobals.get(global[1]!) ?? 0) + 1);
  else if (method) missingMethods.set(method[1]!, (missingMethods.get(method[1]!) ?? 0) + 1);
  else other.push(message);
}
const list = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(" ");
console.log(`${locale}: ${order.length} TOC files in ${elapsed.toFixed(0)} ms; ${ui.runtime.frames.length} frames, ${ui.runtime.templates.size} templates; ${errors.length} errors`);
console.log(`\nmissing C functions (${missingGlobals.size}): ${list(missingGlobals)}`);
console.log(`\nmissing methods (${missingMethods.size}): ${list(missingMethods)}`);
console.log(`\nother errors (${other.length}):`);
for (const message of process.argv.includes("--all") ? other : other.slice(0, 40)) console.log(`  ${message.slice(0, 220)}`);
ui.runtime.close();
chain.close();
