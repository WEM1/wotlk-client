// Diagnostic: print one client file of one locale. Usage: node tools/cat-client.ts <path> [locale]
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";

const [path, localeArg] = process.argv.slice(2);
if (!path) throw new Error("Usage: node tools/cat-client.ts <path> [locale]");
const chain = await ClientArchives.open(process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second", requireClientLocale(localeArg ?? "enGB", "locale"));
const bytes = chain.read(path);
if (!bytes) throw new Error(`no ${path}`);
process.stdout.write(new TextDecoder().decode(bytes));
chain.close();
