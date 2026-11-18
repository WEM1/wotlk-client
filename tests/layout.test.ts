import assert from "node:assert/strict";
import test from "node:test";
import { Layout } from "../src/ui/Layout.ts";
import { FontString, Frame, Texture } from "../src/ui/objects.ts";

const screen = { left: 0, bottom: 0, width: 1365.33, height: 768 };
const measure = { width: (t: FontString) => t.text.length * 10, height: () => 12 };

function frame(name: string, parent?: Frame): Frame {
  const f = new Frame("Frame", name);
  if (parent) { f.parent = parent; parent.children.push(f); }
  return f;
}

test("anchors to the screen, the parent and siblings, with offsets", () => {
  const root = frame("Root");
  root.anchors = [
    { point: "TOPLEFT", relativeTo: undefined, relativePoint: "TOPLEFT", x: 0, y: 0 },
    { point: "BOTTOMRIGHT", relativeTo: undefined, relativePoint: "BOTTOMRIGHT", x: 0, y: 0 },
  ];
  const box = frame("Box", root);
  box.width = 100; box.height = 50;
  box.anchors = [{ point: "CENTER", relativeTo: undefined, relativePoint: "CENTER", x: 10, y: -20 }];
  const below = frame("Below", root);
  below.width = 40; below.height = 10;
  below.anchors = [{ point: "TOP", relativeTo: box, relativePoint: "BOTTOM", x: 0, y: -5 }];
  const layout = new Layout(screen, measure, () => undefined);

  assert.deepEqual(layout.rect(root), screen);
  const b = layout.rect(box)!;
  assert.equal(b.width, 100);
  assert.ok(Math.abs(b.left - (screen.width / 2 - 50 + 10)) < 1e-9);
  assert.equal(b.bottom, 768 / 2 - 25 - 20);
  const c = layout.rect(below)!;
  assert.equal(c.bottom + c.height, b.bottom - 5, "TOP of Below is 5 under the BOTTOM of Box");
  assert.ok(Math.abs(c.left + 20 - (b.left + 50)) < 1e-9, "centered under Box");
});

test("two anchors on one axis set the size; scale multiplies sizes and offsets", () => {
  const root = frame("Root");
  root.anchors = [{ point: "BOTTOMLEFT", relativeTo: undefined, relativePoint: "BOTTOMLEFT", x: 0, y: 0 }];
  root.width = 400; root.height = 300; root.scale = 2;
  const inner = frame("Inner", root);
  inner.anchors = [
    { point: "TOPLEFT", relativeTo: undefined, relativePoint: "TOPLEFT", x: 10, y: -10 },
    { point: "BOTTOMRIGHT", relativeTo: undefined, relativePoint: "BOTTOMRIGHT", x: -10, y: 10 },
  ];
  const layout = new Layout(screen, measure, () => undefined);
  assert.deepEqual(layout.rect(root), { left: 0, bottom: 0, width: 800, height: 600 });
  assert.deepEqual(layout.rect(inner), { left: 20, bottom: 20, width: 760, height: 560 });
});

test("unplaced regions, font strings sized by their text, late-bound and cyclic anchors", () => {
  const root = frame("Root");
  root.anchors = [{ point: "BOTTOMLEFT", relativeTo: undefined, relativePoint: "BOTTOMLEFT", x: 0, y: 0 }];
  root.width = 300; root.height = 300;
  const unplaced = new Texture("Unplaced");
  unplaced.parent = root;
  const text = new FontString("Label");
  text.parent = root;
  text.text = "Login";
  text.anchors = [{ point: "LEFT", relativeTo: undefined, relativePoint: "LEFT", x: 5, y: 0 }];
  const late = frame("Late", root);
  late.width = 10; late.height = 10;
  late.anchors = [{ point: "TOPLEFT", relativeTo: undefined, relativeName: "Target", relativePoint: "BOTTOMLEFT", x: 0, y: 0 }];
  const target = frame("Target", root);
  target.width = 20; target.height = 20;
  target.anchors = [{ point: "TOPLEFT", relativeTo: undefined, relativePoint: "TOPLEFT", x: 0, y: 0 }];
  const a = frame("A", root); const b = frame("B", root);
  a.anchors = [{ point: "TOPLEFT", relativeTo: b, relativePoint: "TOPLEFT", x: 0, y: 0 }];
  b.anchors = [{ point: "TOPLEFT", relativeTo: a, relativePoint: "TOPLEFT", x: 0, y: 0 }];
  const layout = new Layout(screen, measure, (name) => (name === "Target" ? target : undefined));

  assert.equal(layout.rect(unplaced), undefined);
  assert.deepEqual(layout.rect(text), { left: 5, bottom: 150 - 6, width: 50, height: 12 });
  assert.deepEqual(layout.rect(late), { left: 0, bottom: 300 - 20 - 10, width: 10, height: 10 });
  assert.equal(layout.rect(a), undefined);
});
