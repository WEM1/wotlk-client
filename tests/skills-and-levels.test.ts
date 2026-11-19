// The skill list (src/world/SkillApi.ts), frame level propagation and Raise (src/ui/UiRuntime.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { installSkillApi, type SkillTables } from "../src/world/SkillApi.ts";
import { WorldState, playerFromCharacter } from "../src/world/WorldState.ts";

const run = (ui: ReturnType<typeof createInterface>, source: string) => {
  ui.runtime.lua.run(`RESULT = (function() ${source} end)()`, "=test");
  ui.runtime.lua.getGlobal("RESULT");
  const value = ui.runtime.lua.toString(-1);
  ui.runtime.lua.pop(1);
  return value;
};

test("skills: hidden lines left out, categories in order, trained first, single-value lines 1/1", () => {
  const ui = createInterface();
  try {
    const world = new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 1, gender: 0, level: 1, zone: 12, map: 0 }));
    const skill = (slot: number, id: number, rank: number, max: number, step = 0, bonus = 0) => {
      world.player.fields.set(F.PLAYER_SKILL_INFO_1_1 + slot * 3, id | (step << 16));
      world.player.fields.set(F.PLAYER_SKILL_INFO_1_1 + slot * 3 + 1, rank | (max << 16));
      world.player.fields.set(F.PLAYER_SKILL_INFO_1_1 + slot * 3 + 2, bonus);
    };
    skill(0, 43, 1, 5);      // Schwerter
    skill(1, 26, 5, 5);      // Waffen (single value)
    skill(2, 778, 1, 5);     // Reittiere (hidden)
    skill(3, 44, 0, 5);      // Äxte, untrained
    skill(4, 95, 3, 5, 0, 2); // Verteidigung, +2 temporary
    const lines: Record<number, { category: number; name: string; description: string }> = {
      43: { category: 6, name: "Schwerter", description: "" }, 26: { category: 7, name: "Waffen", description: "" },
      778: { category: 7, name: "Reittiere", description: "" }, 44: { category: 6, name: "Äxte", description: "" },
      95: { category: 6, name: "Verteidigung", description: "Mehr Verteidigung." },
    };
    const flags: Record<number, number> = { 43: 0, 26: 0x400, 778: 0x2, 44: 0x1, 95: 0 };
    const tables: SkillTables = {
      skillLine: (id) => lines[id],
      skillRaceClass: (id) => (id in flags ? { flags: flags[id]!, minLevel: 0 } : undefined),
      skillCategories: () => [{ id: 7, name: "Klassenfertigkeiten" }, { id: 11, name: "Berufe" }, { id: 6, name: "Waffenfertigkeiten" }],
    };
    installSkillApi(ui.runtime, world, tables);
    const list = () => run(ui, `local t = {} for i = 1, GetNumSkillLines() do local n, h, e, r, _, m, x = GetSkillLineInfo(i)
      t[#t + 1] = h and ("#" .. n) or (n .. " " .. r .. "/" .. x .. (m ~= 0 and (" " .. m) or "")) end return table.concat(t, ", ")`);
    // An untrained line: rank 0, its maximum as the server sends it.
    assert.equal(list(), "#Klassenfertigkeiten, Waffen 1/1, #Waffenfertigkeiten, Schwerter 1/5, Verteidigung 3/5 2, Äxte 0/5");
    // Nothing selected: an empty row whose rank is a number (SkillFrame.lua adds to it).
    assert.equal(run(ui, `local n, h, e, r, t = GetSkillLineInfo(0) return tostring(n) .. " " .. (r + t)`), "nil 0");
    // Collapsing a header moves its entries behind the visible rows.
    run(ui, "CollapseSkillHeader(1) return ''");
    assert.equal(list(), "#Klassenfertigkeiten, #Waffenfertigkeiten, Schwerter 1/5, Verteidigung 3/5 2, Äxte 0/5");
    assert.equal(run(ui, "return (GetSkillLineInfo(6))"), "Waffen");
    // The selection follows the skill.
    run(ui, "SetSelectedSkill(3) ExpandSkillHeader(0) return ''");
    assert.equal(run(ui, "return tostring(GetSelectedSkill())"), "4");
  } finally {
    ui.runtime.close();
  }
});

test("frame levels: children follow SetFrameLevel and Raise; Lower does nothing", () => {
  const ui = createInterface();
  try {
    const result = run(ui, `
      local root = CreateFrame("Frame", "RootFrame")
      local top = CreateFrame("Frame", "TopFrame", root) top:SetToplevel(true)
      local child = CreateFrame("Frame", "TopChild", top)
      local other = CreateFrame("Frame", "OtherFrame", root) other:SetFrameLevel(7)
      local a = top:GetFrameLevel() .. "/" .. child:GetFrameLevel()
      top:SetFrameLevel(4)
      local b = top:GetFrameLevel() .. "/" .. child:GetFrameLevel()
      child:Raise()
      local c = top:GetFrameLevel() .. "/" .. child:GetFrameLevel()
      top:Lower()
      return a .. " " .. b .. " " .. c .. " " .. top:GetFrameLevel()`);
    assert.equal(result, "1/2 4/5 8/9 8");
  } finally {
    ui.runtime.close();
  }
});
