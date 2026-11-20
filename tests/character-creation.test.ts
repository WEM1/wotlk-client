// Character creation (src/glue/CharacterCreation.ts) against the installed client's tables.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { CharacterCreation, CreationTables, SECTION, sectionAllowed, wornBySlot } from "../src/glue/CharacterCreation.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

const load = async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  return CreationTables.load(async (path) => chain.read(path));
};

test("The races offered, Alliance then Horde (0x4e1c20), their factions, classes and expansions", withClient, async () => {
  const tables = await load();
  assert.deepEqual(tables.offeredRaces(), [1, 3, 4, 7, 11, 2, 5, 6, 8, 10]);
  assert.deepEqual(tables.faction(2, "deDE"), { internal: "Horde", name: "Horde" });
  assert.deepEqual(tables.faction(1, "deDE"), { internal: "Alliance", name: "Allianz" });
  assert.equal(tables.canBe(1, 6), true);
  assert.equal(tables.canBe(6, 4), false, "no tauren rogue");
  assert.equal(tables.classExpansion(6), 2);
  assert.equal(tables.raceExpansion(10), 1);
  assert.equal(tables.facialHairCustomization(4, 1), "MARKINGS");
  assert.equal(tables.hairCustomization(6), "HORNS");
  // A human warrior's starting clothes by slot: shirt, legs and feet, a weapon.
  const worn = wornBySlot(tables.outfit(1, 1, 0));
  assert.ok(worn[3]!.displayId && worn[6]!.displayId && worn[15]!.displayId, JSON.stringify(worn));
});

test("A new character's look stays within the allowed sections and cycles through them", withClient, async () => {
  const tables = await load();
  let seed = 1;
  const creation = new CharacterCreation(tables, 2, () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; });
  creation.reset();
  const allowed = () => {
    const { race, sex, classId, look } = creation;
    const ok = (type: number, variation: number, color: number) => sectionAllowed(tables.section(race, sex, type, variation, color), classId);
    return ok(SECTION.skin, 0, look.skin) && ok(SECTION.face, look.face, look.skin) && ok(SECTION.hair, look.hairStyle, look.hairColor);
  };
  for (let i = 0; i < 10; i++) {
    creation.selectRace(i);
    creation.selectSex(i % 2);
    assert.ok(tables.canBe(creation.race, creation.classId), `race ${creation.race} class ${creation.classId}`);
    assert.ok(allowed(), `race ${creation.race} sex ${creation.sex}: ${JSON.stringify(creation.look)}`);
    for (let index = 1; index <= 5; index++) {
      creation.cycle(index, 1);
      assert.ok(allowed(), `after cycling ${index}: race ${creation.race} ${JSON.stringify(creation.look)}`);
      creation.cycle(index, -1);
    }
  }
  // A race and sex shown again keeps its look.
  creation.selectRace(0);
  creation.selectSex(0);
  const look = { ...creation.look };
  creation.selectRace(5);
  creation.selectRace(0);
  assert.deepEqual(creation.look, look);
  // A death knight's look: its own sections (0x4f39a0 mode 1).
  creation.selectClass(6);
  assert.equal(creation.classId, 6);
  assert.ok(allowed(), JSON.stringify(creation.look));
  assert.equal(creation.backgroundModel(), "DEATHKNIGHT");
  creation.selectClass(1);
  creation.selectRace(3); // gnomes stand in the dwarves' scene
  assert.equal(creation.backgroundModel(), "Dwarf");
});

test("Section flags as Wow.exe 0x4f39a0: playable and not death-knight-only; a death knight needs 0x4 or 0x10", () => {
  assert.equal(sectionAllowed(1, 1), true);
  assert.equal(sectionAllowed(0, 1), false);
  assert.equal(sectionAllowed(5, 1), false);
  assert.equal(sectionAllowed(5, 6), true);
  assert.equal(sectionAllowed(0x11, 6), true);
  assert.equal(sectionAllowed(1, 6), false);
  assert.equal(sectionAllowed(0xd, 6), false);
  assert.equal(sectionAllowed(undefined, 1), false);
});
