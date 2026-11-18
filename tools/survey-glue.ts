// Diagnostic: what the installed client's GlueXML consists of — the TOC, the XML element types and
// attributes used, and the global functions its Lua calls that no Glue file defines (the C API the
// browser has to provide). Usage: node tools/survey-glue.ts [deDE|enGB]
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";

const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const chain = await ClientArchives.open(process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second", locale);
const text = (path: string) => {
  const bytes = chain.read(path);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
};

const toc = text("Interface\\GlueXML\\GlueXML.toc")!;
const entries = toc.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("##"));
const files = new Map<string, string>();
const queue = entries.map((entry) => `Interface\\GlueXML\\${entry}`);
while (queue.length > 0) {
  const path = queue.shift()!;
  if (files.has(path)) continue;
  const body = text(path);
  if (body === undefined) { console.log(`missing: ${path}`); continue; }
  files.set(path, body);
  if (path.toLowerCase().endsWith(".xml")) {
    for (const match of body.matchAll(/<(?:Script|Include)\s+file="([^"]+)"/g)) {
      const dir = path.slice(0, path.lastIndexOf("\\") + 1);
      queue.push(match[1]!.includes("\\") ? match[1]! : dir + match[1]!);
    }
  }
}
console.log(`TOC entries ${entries.length}; files reached ${files.size}`);
console.log([...files.keys()].map((p) => p.replace("Interface\\GlueXML\\", "")).join(" "));

const tags = new Map<string, number>();
const attributes = new Map<string, number>();
const luaDefined = new Set<string>();
const luaCalled = new Map<string, number>();
for (const [path, body] of files) {
  if (path.toLowerCase().endsWith(".xml")) {
    for (const match of body.matchAll(/<([A-Za-z]+)([^>]*)>/g)) {
      tags.set(match[1]!, (tags.get(match[1]!) ?? 0) + 1);
      for (const attribute of match[2]!.matchAll(/\s([A-Za-z]+)=/g)) attributes.set(attribute[1]!, (attributes.get(attribute[1]!) ?? 0) + 1);
    }
  }
  const lua = path.toLowerCase().endsWith(".lua") ? body
    : [...body.matchAll(/<(On[A-Za-z]+)[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]).join("\n");
  for (const match of lua.matchAll(/^\s*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm)) luaDefined.add(match[1]!);
  for (const match of lua.matchAll(/(?<![.:\w])([A-Z][A-Za-z0-9_]*)\s*\(/g)) luaCalled.set(match[1]!, (luaCalled.get(match[1]!) ?? 0) + 1);
}
const sorted = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(" ");
console.log(`\nXML elements (${tags.size}): ${sorted(tags)}`);
console.log(`\nXML attributes (${attributes.size}): ${sorted(attributes)}`);
const api = new Map([...luaCalled].filter(([name]) => !luaDefined.has(name)));
console.log(`\nGlobal functions called but not defined in GlueXML (${api.size}): ${sorted(api)}`);
chain.close();
