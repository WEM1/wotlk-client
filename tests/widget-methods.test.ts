import assert from "node:assert/strict";
import test from "node:test";
import { colorWheelPixels, hsvToRgb, rgbToHsv } from "../src/ui/colorSelect.ts";

const run = async (code: string): Promise<string> => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(code, "=test");
    ui.runtime.lua.getGlobal("E");
    return ui.runtime.lua.toString(-1) ?? "";
  } finally {
    ui.runtime.close();
  }
};

test("ColorSelect as Wow.exe 0x984f60 / 0x985030: RGB to HSV and back through bytes; a grey has hue -1", async () => {
  const blue = rgbToHsv(0.2, 0.6, 1);
  assert.deepEqual([Math.round(blue.h), Math.round(blue.s * 100) / 100, blue.v], [210, 0.8, 1]);
  assert.equal(rgbToHsv(0.5, 0.5, 0.5).h, -1);
  assert.deepEqual(hsvToRgb({ h: 0, s: 1, v: 1 }), [1, 0, 0]);
  assert.deepEqual(hsvToRgb({ h: 120, s: 1, v: 0.5 }), [0, 0.5, 0]);
  assert.equal(await run(`
    local c = CreateFrame("ColorSelect")
    c:SetColorRGB(0.2, 0.6, 1)
    local r, g, b = c:GetColorRGB()
    local h, s, v = c:GetColorHSV()
    E = string.format("%.3f %.3f %.3f %d %.2f %d", r, g, b, h, s, v)`), "0.200 0.600 1.000 210 0.80 1");
  // The wheel (0x96e6c0): its middle white, red at the left edge, transparent in the corner.
  const wheel = colorWheelPixels();
  const at = (x: number, y: number) => [...wheel.subarray((y * 128 + x) * 4, (y * 128 + x) * 4 + 4)];
  assert.deepEqual(at(64, 63), [255, 255, 255, 255]);
  assert.deepEqual(at(1, 64).slice(0, 2), [255, 8]);
  assert.deepEqual(at(0, 0), [0, 0, 0, 0]);
});

test("EditBox history as Wow.exe 0x976110 / 0x976770 / 0x9761a0, and its usage errors", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const { browseHistory } = await import("../src/ui/editHistory.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local e = CreateFrame("EditBox", "TestEdit")
      e:SetHistoryLines(3)
      for _, line in ipairs({ "a", "b", "c", "d" }) do e:AddHistoryLine(line) end
      local ok1, m1 = pcall(e.AddHistoryLine, e)
      local ok2, m2 = pcall(e.SetHistoryLines, e, 0)
      E = m1 .. "|" .. m2 .. "|" .. e:GetHistoryLines()`, "=test");
    ui.runtime.lua.getGlobal("E");
    assert.equal(ui.runtime.lua.toString(-1), 'Usage: TestEdit:AddHistoryLine("text")|Usage: TestEdit:SetHistoryLines(numLines)|3');
    const edit = ui.runtime.frames.find((f) => f.name === "TestEdit")!;
    // Three slots: "d" replaced "a". Back: d, c, b, then round to d; forward from there: b.
    assert.deepEqual([-1, -1, -1, -1].map(() => browseHistory(edit, -1)), ["d", "c", "b", "d"]);
    assert.equal(browseHistory(edit, 1), "b");
    ui.runtime.lua.run(`TestEdit:ClearHistory()`, "=test");
    assert.equal(browseHistory(edit, -1), undefined);
  } finally {
    ui.runtime.close();
  }
});

test("GetMessageInfo / RemoveMessagesByAccessID (0x973150 / 0x973270), tooltip anchor and minimum width (0x61d3d0 / 0x61d0d0), GetFieldSize", async () => {
  assert.equal(await run(`
    local f = CreateFrame("ScrollingMessageFrame", "TestChat")
    f:AddMessage("one", 1, 1, 1, 7, false, 2, 9)
    f:AddMessage("two", 1, 1, 1, 8, false, 3, 10)
    f:AddMessage("three", 1, 1, 1, 9, false, 2, 11)
    local t = {}
    local text, access, id, extra = f:GetMessageInfo(2, 2)
    t[#t + 1] = table.concat({ text, access, id, extra }, ",")
    t[#t + 1] = (f:GetMessageInfo(2))
    f:RemoveMessagesByAccessID(2)
    t[#t + 1] = (f:GetMessageInfo(1))
    local ok, message = pcall(f.GetMessageInfo, f, 2)
    t[#t + 1] = message
    local tip = CreateFrame("GameTooltip", "TestTip")
    tip:SetOwner(CreateFrame("Frame"), "ANCHOR_RIGHT")
    tip:SetAnchorType("ANCHOR_BOTTOM", 5, 6)
    tip:SetMinimumWidth(120, 1)
    local w, forced = tip:GetMinimumWidth()
    t[#t + 1] = tip:GetAnchorType() .. " " .. w .. " " .. tostring(forced)
    t[#t + 1] = tostring(tip:CreateFontString():GetFieldSize())
    E = table.concat(t, "|")`),
  "three,2,9,11|two|two|TestChat:GetMessageInfo - A line with accessID 0 and index 1 does not exist.|ANCHOR_BOTTOM 120 1|8191");
});

test("Moving and sizing as Wow.exe 0x48a5f0 / 0x48abd0: one TOPLEFT anchor on the screen, edges within the resize bounds", async () => {
  const { createInterface } = await import("../src/ui/Interface.ts");
  const { moveBy, startMoving, stopMoving } = await import("../src/ui/frameMoving.ts");
  const ui = createInterface();
  try {
    ui.runtime.lua.run(`
      local f = CreateFrame("Frame", "TestSizer")
      f:SetResizable(true) f:SetMinResize(50, 40) f:SetMaxResize(200, 0)
      local ok, message = pcall(CreateFrame("Frame", "TestFixed").StartMoving, TestFixed)
      E = message`, "=test");
    ui.runtime.lua.getGlobal("E");
    assert.equal(ui.runtime.lua.toString(-1), "Frame TestFixed is not movable");
    const frame = ui.runtime.frames.find((f) => f.name === "TestSizer")!;
    startMoving(ui.runtime, frame, "TOPLEFT", { left: 100, bottom: 300, width: 100, height: 80 });
    assert.deepEqual(frame.anchors.map((a) => [a.point, a.relativeToScreen, a.x, a.y]), [["TOPLEFT", true, 100, 380 - 768]]);
    // The left edge goes right by 70: only 50 narrower is allowed (min 50); the anchor moves 50.
    moveBy(ui.runtime, 70, 0);
    assert.deepEqual([frame.width, frame.anchors[0]!.x], [50, 150]);
    // The top edge up by 30: taller, the anchor up with it (no height limit above).
    moveBy(ui.runtime, 0, 30);
    assert.deepEqual([frame.height, frame.anchors[0]!.y], [110, 380 - 768 + 30]);
    stopMoving(ui.runtime, frame);
    moveBy(ui.runtime, 10, 10);
    assert.equal(frame.width, 50, "stopped");
    assert.equal(frame.state.get("userPlaced"), true);
  } finally {
    ui.runtime.close();
  }
});

test("Raid instance texts: %d filled, the |4 plural chosen by the number before it, the difficulty in the name", async () => {
  const { formatString } = await import("../src/world/UnitTooltip.ts");
  const { parseText } = await import("../src/render/Text.ts");
  const line = formatString("ACHTUNG! Eure Instanzzuordnung für '%s' läuft in %d |4Stunde:Stunden; aus.", formatString("%1$s (%2$s)", "Naxxramas", "10 Spieler"), 1.9);
  assert.equal(line, "ACHTUNG! Eure Instanzzuordnung für 'Naxxramas (10 Spieler)' läuft in 1 |4Stunde:Stunden; aus.");
  assert.equal(parseText(line).flat().map((run) => run.text).join(""), "ACHTUNG! Eure Instanzzuordnung für 'Naxxramas (10 Spieler)' läuft in 1 Stunde aus.");
  assert.equal(parseText("in 1 |4Tag:Tage; 12 |4Stunde:Stunden;").flat().map((run) => run.text).join(""), "in 1 Tag 12 Stunden");
});

test("The world's pointer as Wow.exe 0x4f7a50 picks it, and SetCursor's files (0x5104a0, 0xad2808)", async () => {
  const { worldCursor, CURSOR } = await import("../src/world/WorldCursor.ts");
  const { cursorFile, cursorFileById } = await import("../src/ui/cursorFiles.ts");
  const unit = { npcFlags: 0, dynamicFlags: 0, unitFlags: 0, combatReach: 1.5, dead: false, friendly: false, attackable: true, distance2: 4 };
  assert.equal(worldCursor(unit, 1.5, false), CURSOR.attack);
  assert.equal(worldCursor({ ...unit, distance2: 400 }, 1.5, false), CURSOR.attack + 26, "out of reach: UnableAttack");
  // A repairing vendor: repair comes first; the vendor alone gets the bag.
  const vendor = { ...unit, friendly: true, attackable: false, npcFlags: 0x80 | 0x1000 | 0x1 };
  assert.equal(worldCursor(vendor, 1.5, false), CURSOR.repairNpc);
  assert.equal(worldCursor({ ...vendor, npcFlags: 0x80 | 0x1 }, 1.5, false), CURSOR.pickup);
  assert.equal(worldCursor({ ...unit, dead: true, dynamicFlags: 1 }, 1.5, true), CURSOR.lootAll);
  assert.equal(worldCursor({ ...unit, friendly: true, attackable: false }, 1.5, false), undefined, "a plain friendly unit: the default");
  assert.equal(cursorFileById(CURSOR.attack + 26), "Interface\\Cursor\\UnableAttack.blp");
  // A quest giver's status comes before its NPC flags (0x715ea0); then the creature's own pointer.
  const giver = { ...unit, friendly: true, attackable: false, npcFlags: 0x2 | 0x1 };
  assert.equal(worldCursor({ ...giver, questStatus: 8 }, 1.5, false), CURSOR.quest);
  assert.equal(worldCursor({ ...giver, questStatus: 10, distance2: 400 }, 1.5, false), CURSOR.questTurnIn + 26);
  assert.equal(worldCursor({ ...giver, icon: "Speak", distance2: 400 }, 1.5, false), CURSOR.speak + 26, "UnableSpeak from the table");
  assert.equal(worldCursor({ ...giver, icon: "Gunner" }, 1.5, false), "Interface\\Cursor\\Gunner.blp", "a file of its own");
  assert.equal(cursorFile("GATHER_CURSOR"), "Interface\\Cursor\\GatherHerbs.blp");
  assert.equal(cursorFile("LOCK_ERROR_CURSOR"), "Interface\\Cursor\\UnablePickLock.blp");
  assert.equal(cursorFile("Interface\\Icons\\INV_Misc_Bag_08"), "Interface\\Icons\\INV_Misc_Bag_08.blp");
});
