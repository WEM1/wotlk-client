// Diagnostic: asks the running AzerothCore for item templates (CMSG_ITEM_QUERY_SINGLE) as the test
// character and prints what came back. Usage: node tools/probe-items.ts [deDE|enGB] <entry>...
import { requireClientLocale } from "../src/locale/ClientLocale.ts";
import { ItemCache } from "../src/world/ItemCache.ts";
import { enterLiveWorld } from "./support/live-world.ts";

const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const entries = process.argv.slice(3).map(Number);
const live = await enterLiveWorld(locale);
try {
  const cache = new ItemCache({ session: live.client.session, emit: () => {} });
  for (const entry of entries) console.log(JSON.stringify(await cache.load(entry)));
} finally {
  await live.close();
}
