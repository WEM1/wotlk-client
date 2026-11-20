// Spell descriptions with their placeholders filled in (src/world/SpellText.ts), the client's
// `|4singular:plural;` markup (src/render/Text.ts) and the spell records' text data from Spell.dbc
// (src/gateway/SpellRecords.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { ClientFiles } from "../src/gateway/ClientFiles.ts";
import { SpellRecords, type SpellEffect, type SpellRecord } from "../src/gateway/SpellRecords.ts";
import { parseText } from "../src/render/Text.ts";
import { duration, referencedSpells, spellDescription, type SpellTextHost } from "../src/world/SpellText.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

const effect = (basePoints: number, dieSides = 1, more: Partial<SpellEffect> = {}): SpellEffect => ({
  effect: 6, basePoints, dieSides, pointsPerLevel: 0, aura: 0, miscValue: 0, amplitude: 0, radius: 0, chainTargets: 0,
  multipleValue: 0, triggerSpell: 0, pointsPerComboPoint: 0, ...more,
});
const spell = (id: number, description: string, effects: SpellEffect[], duration = 0, more: Partial<SpellRecord["text"]> = {}): SpellRecord => ({
  id, name: "", rank: "", icon: "", attributes: 0, attributesEx4: 0, attributesEx5: 0, school: 1, powerType: 0, manaCost: 0, castTime: 0, minRange: 0, maxRange: 0, reagents: [], attributesEx2: 0, attributesEx6: 0, targets: 0, targetCreatureType: 0, implicitTargets: [], range: undefined,
  shapeshiftForm: 0, visual: 0, speed: 0, auraVision: 0, skillLines: [],
  text: { description, duration, durationPerLevel: 0, maxDuration: duration, procChance: 101, procCharges: 0, stackAmount: 0,
    recoveryTime: 0, categoryRecoveryTime: 0, category: 0, startRecoveryCategory: 0, startRecoveryTime: 0, maxTargets: 0, effects, ...more },
});

const STRINGS: Record<string, string> = {
  INT_SPELL_POINTS_SPREAD_TEMPLATE: "%1$d bis %2$d", INT_SPELL_DURATION_SEC: "%d Sek.", INT_SPELL_DURATION_MIN: "%d Min.",
  INT_SPELL_DURATION_HOURS: "%d |4Stunde:Stunden;", SPELL_DURATION_UNTIL_CANCELLED: "bis Abbruch",
};
const format = (pattern: string, ...args: (string | number)[]) => {
  let next = 0;
  return pattern.replace(/%(?:(\d)\$)?([ds])/g, (_all, position: string | undefined) => String(args[position ? Number(position) - 1 : next++]));
};
const host = (spells: SpellRecord[] = [], gender = 0): SpellTextHost => ({
  spell: (id) => spells.find((each) => each.id === id), text: (name) => STRINGS[name], format, player: { gender }, home: () => "Goldhain",
});

test("spell descriptions: points, ranges, durations, references, home, gender and plural", () => {
  // Heiltrank (439): 69 + 1d21.
  assert.equal(spellDescription(spell(439, "Stellt $s1 Gesundheit wieder her.", [effect(69, 21)]), host()), "Stellt 70 bis 90 Gesundheit wieder her.");
  // Kampfhaltung (2457): $s2 of 9 + 1.
  assert.equal(spellDescription(spell(2457, "um $s2% erhöht.", [effect(-1), effect(9)]), host()), "um 10% erhöht.");
  // Machtwort: Schild (17): its own duration and another spell's ($6788d).
  const weakened = spell(6788, "", [effect(0)], 15000);
  assert.equal(spellDescription(spell(17, "absorbiert $s1. Hält $d lang an. Nicht für $6788d.", [effect(43)], 30000), host([weakened])),
    "absorbiert 44. Hält 30 Sek. lang an. Nicht für 15 Sek..");
  // Periodic: $o1 over the duration, $t1 seconds apart; negative points shown as a size.
  assert.equal(spellDescription(spell(1, "$o1 Schaden über $d, alle $t1 Sek.", [effect(-11, 1, { amplitude: 3000 })], 18000), host()),
    "60 Schaden über 18 Sek., alle 3 Sek.");
  assert.equal(spellDescription(spell(8690, "Bringt Euch zurück nach: $z.", [effect(-1)]), host()), "Bringt Euch zurück nach: Goldhain.");
  assert.equal(spellDescription(spell(2, "$gEin Held:Eine Heldin; für $s1 $lMinute:Minuten;.", [effect(0)]), host([], 1)), "Eine Heldin für 1 Minute.");
  assert.equal(spellDescription(spell(3, "${$m1/10} Wut und $/10;s1 mehr, ${$m1/7}.2", [effect(99)]), host()), "10 Wut und 10 mehr, 14.29");
  // What cannot be filled stays.
  assert.equal(spellDescription(spell(4, "$99999s1 und $?s1234[a][b]", [effect(0)]), host()), "$99999s1 und $?s1234[a][b]");
  assert.deepEqual(referencedSpells("$6788d und $/10;12345s1, aber $s1"), [6788, 12345]);
});

test("durations in the client's words", () => {
  const words = { text: (name: string) => STRINGS[name], format };
  assert.equal(duration(30000, words), "30 Sek.");
  assert.equal(duration(90000, words), "90 Sek.");
  assert.equal(duration(1800000, words), "30 Min.");
  assert.equal(duration(7200000, words), "2 |4Stunde:Stunden;");
  assert.equal(duration(-1, words), "bis Abbruch");
});

test("|4singular:plural; takes the form of the last number before it", () => {
  const plain = (text: string) => parseText(text).map((line) => line.map((run) => run.text).join("")).join("\n");
  assert.equal(plain("1 |4Stunde:Stunden;"), "1 Stunde");
  assert.equal(plain("2 |4Stunde:Stunden;"), "2 Stunden");
  assert.equal(plain("Noch |cffff00001|r |4Sekunde:Sekunden;"), "Noch 1 Sekunde");
});

test("Spell.dbc text data: the healing potion and the hearthstone (deDE)", withClient, async () => {
  const records = new SpellRecords(new ClientFiles(CLIENT_DIR));
  const [potion, hearthstone, shield] = await records.records("deDE", [439, 8690, 17]);
  assert.equal(potion?.text.description, "Stellt $s1 Gesundheit wieder her.");
  assert.deepEqual([potion?.text.effects[0]?.basePoints, potion?.text.effects[0]?.dieSides], [69, 21]);
  assert.match(hearthstone?.text.description ?? "", /\$z/);
  assert.equal(hearthstone?.text.categoryRecoveryTime, 1800000);
  assert.equal(shield?.text.duration, 30000);
});
