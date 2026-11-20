// Which units get a name above their head and where it goes (src/world3d/UnitNames.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { nameLines, nameScale, unitLabels, type NameSubject } from "../src/world3d/UnitNames.ts";

// The Wow.exe defaults: NPC and own names off, players' names on.
const DEFAULTS: Record<string, string> = { UnitNameOwn: "0", UnitNameNPC: "0", UnitNameFriendlyPlayerName: "1", UnitNameEnemyPlayerName: "1", UnitNameNonCombatCreatureName: "0" };
const cvar = (name: string) => DEFAULTS[name];
const npc: NameSubject = { name: "Stellvertreter Willem", subtitle: undefined, self: false, player: false, target: false, cooperates: false, creatureType: 7, unitFlags: 0 };

test("unit names: the target always, NPCs and the own name by their options, players by default", () => {
  assert.equal(nameLines(npc, cvar), undefined);
  assert.deepEqual(nameLines({ ...npc, target: true }, cvar), ["Stellvertreter Willem"]);
  assert.deepEqual(nameLines({ ...npc, subtitle: "Waffenschmied" }, (name) => (name === "UnitNameNPC" ? "1" : cvar(name))), ["Stellvertreter Willem", "<Waffenschmied>"]);
  assert.equal(nameLines({ ...npc, self: true, player: true }, cvar), undefined);
  assert.deepEqual(nameLines({ ...npc, name: "Robin", player: true, cooperates: true }, cvar), ["Robin"]);
  assert.equal(nameLines({ ...npc, creatureType: 8 }, (name) => (name === "UnitNameNPC" ? "1" : cvar(name))), undefined, "critters follow their own option");
  assert.equal(nameLines({ ...npc, target: true, unitFlags: 0x02000000 }, cvar), undefined, "not selectable: no name");
  assert.equal(nameScale(1.8), 0.2);
  assert.equal(nameScale(8), 0.6000000000000001);
});

test("unit names: labels stand over the model's top, the name above the subtitle", () => {
  const labels = unitLabels({
    placed: () => [[{ guid: 7n }, { x: 0, y: 0, z: 0, top: 2 }]],
    project: (point) => ({ x: 500 + point[0]!, y: 100 * point[2]! }),
    subject: () => ({ ...npc, subtitle: "Waffenschmied", target: true }),
    color: () => [0, 1, 0],
    cvar,
  }, 1024);
  // A line is 0.2 yd in the world: 20 units with this projection (100 a yard).
  assert.deepEqual(labels.map((label) => [label.text, label.x, Math.round(label.y), Math.round(label.height)]), [["Stellvertreter Willem", 500, 245, 20], ["<Waffenschmied>", 500, 225, 20]]);
  assert.deepEqual(labels[0]!.color, { r: 0, g: 1, b: 0 });
});
