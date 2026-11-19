// Diagnostic: the test character's known spells (SMSG_INITIAL_SPELLS), with each spell's name, rank,
// attributes and skill lines (SkillLineAbility → SkillLine name and category) from the client's DBCs.
// Usage: node tools/probe-spells.ts [deDE|enGB]
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { Dbc } from "../src/data/Dbc.ts";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketReader } from "../src/net/PacketReader.ts";
import { requireClientLocale } from "../src/locale/ClientLocale.ts";
import { enterLiveWorld } from "./support/live-world.ts";

const locale = requireClientLocale(process.argv[2] ?? "deDE", "locale argument");
const chain = await ClientArchives.open(process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second", locale);
const dbc = (file: string) => new Dbc(chain.read(`DBFilesClient\\${file}`)!, file);
const spells = dbc("Spell.dbc");
const lines = dbc("SkillLine.dbc");
const abilities = dbc("SkillLineAbility.dbc");
const bySpell = new Map<number, number[]>();
for (let row = 0; row < abilities.recordCount; row++) {
  const spell = abilities.u32(row, 2);
  bySpell.set(spell, [...bySpell.get(spell) ?? [], abilities.u32(row, 1)]);
}
let known: number[] = [];
const live = await enterLiveWorld(locale, (session) => session.on(OPCODES.SMSG_INITIAL_SPELLS, (packet) => {
  const reader = new PacketReader(packet.payload);
  reader.u8();
  const count = reader.u16();
  for (let index = 0; index < count; index++) { known.push(reader.u32()); reader.u16(); }
}));
await new Promise((done) => setTimeout(done, 1000));
for (const id of known) {
  const row = spells.row(id);
  if (row === undefined) { console.log(id, "not in Spell.dbc"); continue; }
  const attributes = spells.u32(row, 4);
  const skill = (bySpell.get(id) ?? []).map((line) => {
    const r = lines.row(line);
    return r === undefined ? `${line}?` : `${line}:${lines.localized(r, 3, locale)}(cat ${lines.u32(r, 1)})`;
  }).join(", ");
  console.log(String(id).padStart(6), spells.localized(row, 136, locale).padEnd(28), spells.localized(row, 153, locale).padEnd(8),
    `attr0=0x${attributes.toString(16)}${attributes & 0x40 ? " PASSIVE" : ""}${attributes & 0x80 ? " HIDDEN" : ""}`, skill);
}
await live.close();
chain.close();
