// Other units as the interface sees them (src/world/Units.ts): the view of an object's fields and
// how two units stand to each other.
import assert from "node:assert/strict";
import test from "node:test";
import { UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { reaction, unitView } from "../src/world/Units.ts";
import { TYPE_ID, type WorldObject } from "../src/world/WorldState.ts";

test("a unit's view: level, health, power, race, class, gender from its fields", () => {
  const object: WorldObject = { guid: 7n, type: TYPE_ID.unit, fields: new Map([
    [3, 823], [F.UNIT_FIELD_LEVEL, 18], [F.UNIT_FIELD_HEALTH, 400], [F.UNIT_FIELD_MAXHEALTH, 417],
    [F.UNIT_FIELD_BYTES_0, 1 | (1 << 8) | (0 << 16) | (1 << 24)], [F.UNIT_FIELD_POWER1 + 1, 50],
  ]), position: undefined, path: undefined };
  const view = unitView(object, "Stellvertreter Willem");
  assert.deepEqual([view.name, view.level, view.health, view.maxHealth, view.race, view.classId, view.gender, view.powerType, view.power.get(1), view.isPlayer, view.entry],
    ["Stellvertreter Willem", 18, 400, 417, 1, 1, 0, 1, 50, false, 823]);
  object.fields.set(F.UNIT_FIELD_HEALTH, 10);
  assert.equal(unitView(object, "x", view).health, 10, "the same view refreshed");
});

test("reaction: enemies by faction or group are hostile, friends friendly, the rest neutral", () => {
  const rows: Record<number, ReturnType<Parameters<typeof reaction>[0]["template"]>> = {
    12: { faction: 72, group: 2, friendGroups: 2, enemyGroups: 4, enemies: [], friends: [72] }, // Stormwind
    1: { faction: 1, group: 2, friendGroups: 2, enemyGroups: 4, enemies: [], friends: [] }, // a human player
    16: { faction: 14, group: 0, friendGroups: 0, enemyGroups: 1 | 2 | 4, enemies: [], friends: [] }, // monsters
    7: { faction: 7, group: 0, friendGroups: 0, enemyGroups: 0, enemies: [], friends: [] }, // critters
    2: { faction: 2, group: 4, friendGroups: 4, enemyGroups: 2, enemies: [], friends: [] }, // an orc player
  };
  const table = { template: (id: number) => rows[id] };
  assert.equal(reaction(table, 1, 12), 5);
  assert.equal(reaction(table, 1, 16), 2);
  assert.equal(reaction(table, 1, 7), 4);
  assert.equal(reaction(table, 1, 2), 2);
  // Northshire's diseased young wolf (template 32) names no relation to players: neutral; its kobolds
  // (template 25, monster group 8) are hostile because the player's template names that group.
  rows[32] = { faction: 29, group: 0, friendGroups: 0, enemyGroups: 0, enemies: [28], friends: [] };
  rows[25] = { faction: 25, group: 8, friendGroups: 0, enemyGroups: 0, enemies: [], friends: [25] };
  rows[1] = { faction: 1, group: 3, friendGroups: 2, enemyGroups: 12, enemies: [], friends: [] };
  assert.equal(reaction(table, 1, 32), 4);
  assert.equal(reaction(table, 1, 25), 2);
  assert.equal(reaction(table, 1, 99), undefined);
});
