// After a login the engine switches GlueXML to the character screen and hands it the realm's
// character list; the screen names races, classes and zones from the selected locale's DBCs
// (SPEC-M1 §7). The session here is scripted; tests/live-login.test.ts drives the real one.
import assert from "node:assert/strict";
import test from "node:test";
import { CharacterTables } from "../src/data/CharacterTables.ts";
import { describeCharacter, type GlueCharacter } from "../src/glue/GlueSession.ts";
import type { CharacterSummary } from "../src/net/WorldSession.ts";
import { global, offlineSession, startGlue, stringGlobals, tick, visibleTexts, withClient, type Glue } from "./support/glue.ts";

function summary(fields: Partial<CharacterSummary>): CharacterSummary {
  return {
    guid: 1n, name: "Test", race: 1, classId: 1, gender: 0, skin: 0, face: 0, hairStyle: 0, hairColor: 0, facialHair: 0,
    level: 1, zone: 0, map: 0, x: 0, y: 0, z: 0, guildId: 0, flags: 0, customizeFlags: 0, firstLogin: false,
    petDisplayId: 0, petLevel: 0, petFamily: 0, equipment: [], ...fields,
  };
}

const ROSTER = [
  // A female human warrior in Stormwind, a male blood elf death knight who is a ghost, a new orc.
  summary({ guid: 1n, name: "Aelina", race: 1, classId: 1, gender: 1, level: 80, zone: 1519 }),
  summary({ guid: 2n, name: "Theron", race: 10, classId: 6, gender: 0, level: 58, zone: 4298, flags: 0x2000 }),
  summary({ guid: 3n, name: "Grokk", race: 2, classId: 1, gender: 0, level: 1, zone: 0, customizeFlags: 0x1 }),
];

async function startCharacterScreen(locale: "enGB" | "deDE") {
  let glue: Glue | undefined;
  let list: GlueCharacter[] = [];
  const selected: number[] = [];
  const started = await startGlue(locale, async (chain) => {
    const tables = await CharacterTables.load(locale, async (path) => chain.read(path));
    const roster = ROSTER.map((character) => describeCharacter(character, tables));
    return offlineSession({
      isConnected: () => true,
      realm: () => ({ name: "AzerothCore", pvp: true, rp: false }),
      characters: () => list,
      requestCharacterList: () => {
        list = roster;
        glue!.ui.runtime.fireEvent("CHARACTER_LIST_UPDATE");
      },
      selectCharacter: (index) => {
        selected.push(index);
        glue!.ui.runtime.fireEvent("UPDATE_SELECTED_CHARACTER", index);
      },
    });
  });
  glue = started;
  // What the engine does once the world session is open: GlueParent fades the login screen out.
  started.ui.runtime.fireEvent("SET_GLUE_SCREEN", "charselect");
  tick(started.ui, 40);
  return { ...started, selected, roster: () => list };
}

function text(glue: Glue, name: string): string | undefined {
  glue.ui.runtime.lua.getGlobal(name);
  const object = glue.ui.runtime.objectAt(-1);
  glue.ui.runtime.lua.pop(1);
  return object && "text" in object ? String(object.text) : undefined;
}

test("the character screen lists the realm's characters in the client's words", withClient, async () => {
  const expected = {
    deDE: { warrior: "Kriegerin", deathKnight: "Todesritter", zone: "Sturmwind" },
    enGB: { warrior: "Warrior", deathKnight: "Death Knight", zone: "Stormwind City" },
  } as const;
  for (const locale of ["deDE", "enGB"] as const) {
    const glue = await startCharacterScreen(locale);
    try {
      assert.deepEqual(glue.ui.runtime.errors.map((e) => e.message), [], `${locale}: errors`);
      assert.equal(global(glue.ui, "CURRENT_GLUE_SCREEN"), "charselect");
      const info = glue.ui.runtime.globalString("CHARACTER_SELECT_INFO")!;
      const ghost = glue.ui.runtime.globalString("CHARACTER_SELECT_INFO_GHOST")!;
      const formatted = (pattern: string, level: number, className: string) => pattern.replace("%d", String(level)).replace("%s", className);

      assert.equal(text(glue, "CharSelectCharacterButton1ButtonTextName"), "Aelina");
      assert.equal(text(glue, "CharSelectCharacterButton1ButtonTextInfo"), formatted(info, 80, expected[locale].warrior));
      assert.equal(text(glue, "CharSelectCharacterButton1ButtonTextLocation"), expected[locale].zone);
      assert.equal(text(glue, "CharSelectCharacterButton2ButtonTextInfo"), formatted(ghost, 58, expected[locale].deathKnight));
      assert.equal(text(glue, "CharSelectCharacterButton3ButtonTextLocation"), "");
      // The first character is selected and its name stands above the list.
      assert.equal(glue.selected[0], 1);
      assert.equal(text(glue, "CharSelectCharacterName"), "Aelina");
      assert.match(text(glue, "CharSelectRealmName") ?? "", /^AzerothCore /);

      // Every visible text is the client's, a character's, or put together from them.
      const client = stringGlobals(glue.ui);
      const own = new Set(glue.roster().flatMap((character) => [character.name, character.zone ?? ""]));
      for (const shown of visibleTexts(glue.ui)) {
        const composed = shown.startsWith("AzerothCore ") || /^\S+ \d+ /.test(shown) || /\d/.test(shown);
        assert.ok(client.has(shown) || own.has(shown) || composed, `${locale}: «${shown}» has no source`);
      }
    } finally {
      glue.close();
    }
  }
});
