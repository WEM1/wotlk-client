// WMO buildings (src/world3d/Wmo.ts) against the installed client: Northshire Abbey, and the
// placement matrix checked against the bounding boxes MODF stores for every building on the tile.
import assert from "node:assert/strict";
import test from "node:test";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { adtPath, parseAdt, parseWdt, wdtPath } from "../src/world3d/Adt.ts";
import { transformPoint } from "../src/world3d/Matrix.ts";
import { groupPath, parseWmoGroup, parseWmoRoot, placementMatrix } from "../src/world3d/Wmo.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("group file names", () => {
  assert.equal(groupPath("World/wmo/A/B.wmo", 3), "World/wmo/A/B_003.wmo");
});

test("Northshire Abbey: root, groups, and every placement's box reproduced", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const wdt = parseWdt(chain.read(wdtPath("Azeroth"))!);
  const adt = parseAdt(chain.read(adtPath("Azeroth", 32, 48))!, wdt.flags);
  const abbey = adt.wmos.find((wmo) => /nsabbey/i.test(wmo.model))!;
  const root = parseWmoRoot(chain.read(abbey.model)!);
  assert.ok(root.groupCount > 1);
  assert.ok(root.materials.length > 0 && root.materials.every((material) => material.texture === undefined || /\.blp$/i.test(material.texture)));
  const group = parseWmoGroup(chain.read(groupPath(abbey.model, 0))!);
  assert.ok(group.positions.length > 0 && group.indices.length > 0 && group.batches.length > 0);
  assert.equal(group.uvs.length / 2, group.positions.length / 3);
  assert.ok(group.batches.every((batch) => batch.start + batch.count <= group.indices.length));

  for (const placement of adt.wmos) {
    const model = parseWmoRoot(chain.read(placement.model)!);
    const matrix = placementMatrix(placement.position, placement.rotation, 1);
    const [ax, ay, az, bx, by, bz] = model.bounds;
    const corners = [[ax, ay, az], [ax, ay, bz], [ax, by, az], [ax, by, bz], [bx, ay, az], [bx, ay, bz], [bx, by, az], [bx, by, bz]].map((corner) => transformPoint(matrix, corner));
    const min = [0, 1, 2].map((axis) => Math.min(...corners.map((corner) => corner[axis]!)));
    const max = [0, 1, 2].map((axis) => Math.max(...corners.map((corner) => corner[axis]!)));
    const stored = placement.bounds!;
    const off = Math.max(...[0, 1, 2].map((axis) => Math.max(Math.abs(min[axis]! - stored[axis]!), Math.abs(max[axis]! - stored[axis + 3]!))));
    assert.ok(off < 0.5, `${placement.model}: box off by ${off.toFixed(2)} yd`);
  }
});
