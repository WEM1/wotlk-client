// The engine's unit tooltip lines (src/world/UnitTooltip.ts) with the client's own strings.
import assert from "node:assert/strict";
import test from "node:test";
import { formatString, levelUnknown, skinningLine, unitTooltipLines, type UnitTooltipFacts } from "../src/world/UnitTooltip.ts";
import { isBossCreature, unitRank } from "../src/world/Units.ts";

// The deDE client's GlobalStrings for these lines (TOOLTIP_UNIT_LEVEL_TYPE is positional there).
const DE: Record<string, string> = {
  UNKNOWNOBJECT: "Unbekannt", PLAYER: "Spieler", ELITE: "Elite", BOSS: "Boss", CORPSE: "Leichnam", PVP: "PvP",
  TOOLTIP_UNIT_LEVEL: "Stufe %s", TOOLTIP_UNIT_LEVEL_CLASS: "Stufe %s - %s", TOOLTIP_UNIT_LEVEL_CLASS_TYPE: "Stufe %s - %s (%s)",
  TOOLTIP_UNIT_LEVEL_TYPE: "Stufe %1$s (%2$s)", TOOLTIP_UNIT_LEVEL_RACE_CLASS: "Stufe %s - %s, %s",
  TOOLTIP_UNIT_LEVEL_RACE_CLASS_TYPE: "Stufe %s - %s, %s (%s)", UNIT_SKINNABLE_LEATHER: "Häutbar",
};
const text = (name: string) => DE[name];
const base: UnitTooltipFacts = { name: "Koboldgräber", level: 3, levelUnknown: false, dead: false, player: false, reaction: 2, rank: 0, boss: false, pvp: false, creatureType: "Humanoid" };
const left = (facts: UnitTooltipFacts) => unitTooltipLines(facts, text).map((line) => line.left);

test("unit tooltip: a hostile creature shows its type, a friendly one does not", () => {
  assert.deepEqual(left(base), ["Koboldgräber", "Stufe 3 - Humanoid"]);
  assert.deepEqual(left({ ...base, name: "Stellvertreter Willem", reaction: 5, level: 18, subtitle: "Waffenmeister", faction: "Sturmwind" }),
    ["Stellvertreter Willem", "Waffenmeister", "Stufe 18", "Sturmwind"]);
  const [name, level] = unitTooltipLines(base, text);
  assert.deepEqual(name!.color, { r: 1, g: 210 / 255, b: 0 }, "the name is gold until FrameXML recolours it");
  assert.deepEqual(level!.color, { r: 1, g: 1, b: 1 });
});

test("unit tooltip: elite, boss with ??, corpse with skinning, player with race and class", () => {
  assert.deepEqual(left({ ...base, rank: 1, reaction: 5 }), ["Koboldgräber", "Stufe 3 (Elite)"]);
  assert.deepEqual(left({ ...base, boss: true, levelUnknown: true }), ["Koboldgräber", "Stufe ?? - Humanoid (Boss)"]);
  // Rank 3 ("worldboss") without the boss type flag has no type slot (0xad2e6c: none for 0, 3, 4).
  assert.deepEqual(left({ ...base, rank: 3 }), ["Koboldgräber", "Stufe 3 - Humanoid"]);
  assert.deepEqual(left({ ...base, rank: 2, boss: true }), ["Koboldgräber", "Stufe 3 - Humanoid (Boss)"], "BOSS before ELITE");
  const corpse = unitTooltipLines({ ...base, dead: true, skinnable: "UNIT_SKINNABLE_LEATHER" }, text);
  assert.deepEqual(corpse.map((line) => line.left), ["Koboldgräber", "Stufe 3 - Leichnam", "Häutbar"]);
  assert.equal(corpse[2]!.color!.g < 0.2, true, "the skinning line is red");
  assert.deepEqual(left({ ...base, name: "Robin", player: true, race: "Mensch", className: "Krieger", reaction: 5, faction: "Allianz", pvp: true }),
    ["Robin", "Stufe 3 - Mensch, Krieger (Spieler)", "Allianz", "PvP"]);
  assert.deepEqual(left({ ...base, name: undefined }), ["Unbekannt", "Stufe 3 - Humanoid"]);
});

test("unit tooltip: the ?? rule, skinning lines and the positional format", () => {
  assert.equal(levelUnknown({ boss: true, reaction: 5, level: 1 }, 80), true, "a boss, whatever its level");
  assert.equal(levelUnknown({ boss: false, reaction: 2, level: 11 }, 1), true);
  assert.equal(levelUnknown({ boss: false, reaction: 2, level: 10 }, 1), false);
  assert.equal(levelUnknown({ boss: false, reaction: 5, level: 70 }, 1), false, "friendly units keep their level");
  assert.equal(levelUnknown({ boss: false, reaction: 2, level: 80 }, 1), true, "a hostile player 10 levels up too (0x60f9e0 asks no type)");
  // The boss flag is the type flag 4 (0x715d70), the rank 0 for a pet (0x718a00).
  assert.equal(isBossCreature({ typeFlags: 0x4 }), true);
  assert.equal(isBossCreature({ typeFlags: 0x1 }), false);
  assert.equal(isBossCreature(undefined), false);
  assert.equal(unitRank({ rank: 1 }, 0), 1);
  assert.equal(unitRank({ rank: 1 }, 1234), 0, "a pet has rank 0");
  assert.equal(unitRank(undefined, 0), 0);
  assert.equal(skinningLine(0, 0), undefined);
  assert.equal(skinningLine(0x04000000, 0x100), "UNIT_SKINNABLE_HERB");
  assert.equal(skinningLine(0x04000000, 0x200), "UNIT_SKINNABLE_ROCK");
  assert.equal(skinningLine(0x04000000, 0), "UNIT_SKINNABLE_LEATHER");
  assert.equal(formatString("%2$s / %1$s", "a", "b"), "b / a");
});
