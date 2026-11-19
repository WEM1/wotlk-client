// Diagnostic: prints DBC rows with every field as number, float and string (where the offset is a
// string), to check field positions against the client's data.
// Usage: node tools/dump-dbc.ts <File.dbc> <id> [id …] [--locale deDE]   or   --where <field>=<value>
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { Dbc } from "../src/data/Dbc.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";

const args = process.argv.slice(2);
const file = args[0];
if (!file) throw new Error("Usage: node tools/dump-dbc.ts <File.dbc> <id> [id …] | --where <field>=<value>");
const localeAt = args.indexOf("--locale");
const locale = requireClientLocale(localeAt >= 0 ? args[localeAt + 1] : "deDE", "--locale");
const chain = await ClientArchives.open(process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second", locale);
const bytes = chain.read(`DBFilesClient/${file}`.replace("/", String.fromCharCode(92)));
if (!bytes) throw new Error(`no ${file}`);
const dbc = new Dbc(bytes, file);
const whereAt = args.indexOf("--where");
let rows: number[] = [];
if (whereAt >= 0) {
  const [field, value] = args[whereAt + 1]!.split("=").map(Number);
  for (let row = 0; row < dbc.recordCount && rows.length < 20; row++) if (dbc.u32(row, field!) === value) rows.push(row);
} else rows = args.slice(1).filter((each) => /^\d+$/.test(each)).map((id) => dbc.row(Number(id))).filter((row): row is number => row !== undefined);
console.log(`${file}: ${dbc.recordCount} rows, ${dbc.fieldCount} fields`);
for (const row of rows) {
  const out: string[] = [];
  for (let field = 0; field < dbc.fieldCount; field++) {
    const u = dbc.u32(row, field);
    const f = dbc.f32(row, field);
    let s = "";
    try { s = u > 0 ? dbc.string(row, field) : ""; } catch { s = ""; }
    const show = s && /^[\x20-\x7e\u00a0-\uffff]{2,}$/.test(s) ? ` "${s}"` : Math.abs(f) > 1e-3 && Math.abs(f) < 1e6 && !Number.isInteger(f) ? ` (${f.toFixed(3)})` : "";
    out.push(`${field}=${u}${show}`);
  }
  console.log(out.join("  "));
}
