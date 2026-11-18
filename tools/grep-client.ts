// Diagnostic: search the client's interface files of one locale.
// Usage: node tools/grep-client.ts <regex> [locale] [path prefix]   e.g.  "\bthis\b" deDE Interface\GlueXML\
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";

const [pattern, localeArg, prefixArg] = process.argv.slice(2);
if (!pattern) throw new Error("Usage: node tools/grep-client.ts <regex> [locale] [path prefix]");
const locale = requireClientLocale(localeArg ?? "enGB", "locale argument");
const prefix = (prefixArg ?? "Interface\\GlueXML\\").replaceAll("/", "\\");
const chain = await ClientArchives.open(process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second", locale);
const toc = new TextDecoder().decode(chain.read(`${prefix}GlueXML.toc`) ?? chain.read(`${prefix}FrameXML.toc`) ?? new Uint8Array());
const files = toc.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"))
  .flatMap((entry) => [entry, ...(entry.toLowerCase().endsWith(".xml") ? [entry.replace(/\.xml$/i, ".lua")] : [])]);
const regex = new RegExp(pattern);
let hits = 0;
for (const file of [...new Set(files)]) {
  const bytes = chain.read(prefix + file);
  if (!bytes) continue;
  new TextDecoder().decode(bytes).split(/\r?\n/).forEach((line, index) => {
    if (regex.test(line)) {
      hits++;
      console.log(`${file}:${index + 1}: ${line.trim().slice(0, 160)}`);
    }
  });
}
console.log(`${hits} matching lines`);
chain.close();
