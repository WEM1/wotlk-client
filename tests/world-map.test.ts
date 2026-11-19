// The world map (src/world/WorldMap.ts) from the installed client's WorldMapArea.dbc.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { Dbc } from "../src/data/Dbc.ts";
import { WorldMap } from "../src/world/WorldMap.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("world map: Northshire on Elwynn's map, zones sorted by name, zooming out", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const areas = new Dbc(chain.read("DBFilesClient\\WorldMapArea.dbc")!, "WorldMapArea.dbc");
  const events: string[] = [];
  const names = new Map([[12, "Wald von Elwynn"], [40, "Westfall"], [10, "Dämmerwald"]]);
  const map = new WorldMap({
    areaName: (area) => names.get(area) ?? `area${area}`, mapName: (id) => `map${id}`,
    player: () => ({ map: 0, zone: 12, x: -8913, y: -136 }), emit: (event) => events.push(event),
  }, areas);
  map.toCurrentZone();
  assert.equal(map.continent, 2, "the Eastern Kingdoms are continent 2");
  assert.equal(map.current()?.file, "Elwynn");
  const [x, y] = map.position(0, -8913, -136);
  assert.ok(Math.abs(x - 0.4815) < 0.005 && Math.abs(y - 0.4196) < 0.005, `${x} ${y}`);
  assert.deepEqual(map.position(1, -8913, -136), [0, 0], "another map's position is not on it");
  const zones = map.zones(2).map((area) => names.get(area.area) ?? "");
  assert.ok(zones.indexOf("Dämmerwald") < zones.indexOf("Wald von Elwynn") && zones.indexOf("Wald von Elwynn") < zones.indexOf("Westfall"));
  map.zoomOut();
  assert.equal(map.current()?.file, "Azeroth", "the continent's own map");
  map.zoomOut();
  assert.equal(map.current(), undefined);
  assert.equal(events.length, 3);
});
