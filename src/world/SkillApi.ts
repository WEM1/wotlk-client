// The skill list FrameXML's SkillFrame shows ("Fertigkeiten"), from the player's skill update fields
// and the client's tables. PLAYER_SKILL_INFO_1_1 holds 128 skills of three fields each (AzerothCore's
// Player::SetSkill): id | step << 16, rank | max << 16, temporary bonus | permanent bonus << 16 (signed).
//
// The list build follows the client's as Onixaz/benilla-wotlk traced it from the 3.3.5a Wow.exe
// (`crates/benilla-ui/src/script/skills.rs`, list build 0x5cd5e0, ranks 0x5ce0c8;
// `crates/benilla-app/src/ui_char.rs` skills_row). Not yet confirmed against the native client:
//   - a line shows only with a SkillRaceClassInfo.dbc row for the player's race and class, and not
//     when that row has flag 0x2 (Dual Wield, the racials, the mount and companion lines,
//     ALLGEMEIN (DND)); an untrained line (rank 0) only with flag 0x1, or 0x4 from the row's level;
//   - one header per SkillLineCategory.dbc category in its display order (id breaks a tie); within a
//     category trained lines first, then by name, ignoring case;
//   - a collapsed category's entries move behind the visible rows (GetNumSkillLines counts only those);
//   - the rank shown folds in the permanent bonus (floored at 0); a single-value line (flag 0x400)
//     shows 1/1; the modifier is the temporary bonus; abandonable with flag 0x20 and a skill step.
//
// SkillLine.dbc (3.3.5a): 1 category, 3 name, 20 description (localized). SkillRaceClassInfo.dbc:
// 1 skill, 2 race mask, 3 class mask, 4 flags, 5 required level.

import { UNIT_FIELDS as F } from "../generated/protocol.ts";
import type { Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import type { WorldState } from "./WorldState.ts";

const SKILL_SLOTS = 128;
const FLAG = { alwaysDisplay: 0x1, hidden: 0x2, trainableAtLevel: 0x4, unlearnable: 0x20, monoValue: 0x400 } as const;

export interface SkillTables {
  skillLine(id: number): { category: number; name: string; description: string } | undefined;
  /** The skill's SkillRaceClassInfo row for a race and class (1-based). */
  skillRaceClass(skill: number, race: number, classId: number): { flags: number; minLevel: number } | undefined;
  /** Categories in display order: id and name. */
  skillCategories(): { id: number; name: string }[];
}

interface SkillEntry {
  id: number; name: string; description: string; category: number;
  rank: number; max: number; modifier: number; abandonable: boolean;
}
type SkillRow = { header: true; category: number; name: string } | ({ header: false } & SkillEntry);

const signed16 = (value: number) => (value << 16) >> 16;
const byName = (a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase()) || (a < b ? -1 : a > b ? 1 : 0);

export function installSkillApi(runtime: UiRuntime, world: WorldState, tables: SkillTables): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const collapsed = new Set<number>();
  /** The selection, by skill id. */
  let selected: number | undefined;

  const entries = (): SkillEntry[] => {
    const { player } = world;
    const list: SkillEntry[] = [];
    for (let slot = 0; slot < SKILL_SLOTS; slot++) {
      const base = F.PLAYER_SKILL_INFO_1_1 + slot * 3;
      const head = player.fields.get(base) ?? 0;
      const id = head & 0xffff;
      if (!id) continue;
      const line = tables.skillLine(id);
      const raceClass = tables.skillRaceClass(id, player.race, player.classId);
      if (!line || !raceClass || raceClass.flags & FLAG.hidden) continue;
      const values = player.fields.get(base + 1) ?? 0;
      const bonuses = player.fields.get(base + 2) ?? 0;
      const value = values & 0xffff;
      if (value === 0 && !(raceClass.flags & FLAG.alwaysDisplay)
        && !(raceClass.flags & FLAG.trainableAtLevel && player.level >= raceClass.minLevel)) continue;
      const permanent = signed16(bonuses >>> 16);
      const fold = (raw: number) => (raw > 0 ? Math.max(0, raw + permanent) : 0);
      const mono = (raceClass.flags & FLAG.monoValue) !== 0;
      const rank = fold(value);
      list.push({
        id, name: line.name, description: line.description, category: line.category,
        rank: mono ? Math.min(rank, 1) : rank, max: mono ? 1 : fold(values >>> 16), modifier: signed16(bonuses),
        abandonable: (head >>> 16) !== 0 && (raceClass.flags & FLAG.unlearnable) !== 0,
      });
    }
    return list;
  };
  /** Every row: headers with their expanded entries, then the collapsed categories' entries. */
  const rows = (): { rows: SkillRow[]; visible: number } => {
    const all = entries();
    const out: SkillRow[] = [];
    const folded: SkillRow[] = [];
    for (const category of tables.skillCategories()) {
      const members = all.filter((entry) => entry.category === category.id)
        .sort((a, b) => Number(a.rank === 0) - Number(b.rank === 0) || byName(a.name, b.name));
      if (members.length === 0) continue;
      out.push({ header: true, category: category.id, name: category.name });
      (collapsed.has(category.id) ? folded : out).push(...members.map((entry) => ({ header: false as const, ...entry })));
    }
    return { rows: [...out, ...folded], visible: out.length };
  };

  fn("GetNumSkillLines", (vm) => { vm.pushNumber(rows().visible); return 1; });
  // name, isHeader, isExpanded, rank, numTempPoints, modifier, maxRank, isAbandonable, stepCost,
  // rankCost, minLevel, skillCostType, description (a header has the first 12)
  fn("GetSkillLineInfo", (vm) => {
    const row = rows().rows[(vm.toNumber(1) ?? 0) - 1];
    if (!row) {
      // Out of range (0: nothing selected): numbers where SkillFrame.lua:194 adds them unguarded.
      vm.pushNil(); vm.pushNil(); vm.pushNil();
      for (let n = 0; n < 4; n++) vm.pushNumber(0);
      vm.pushNil(); vm.pushNil(); vm.pushNil(); vm.pushNumber(0); vm.pushNumber(0); vm.pushNil();
      return 13;
    }
    vm.pushString(row.name);
    if (row.header) {
      vm.pushNumber(1); vm.push(collapsed.has(row.category) ? undefined : 1);
      for (let n = 0; n < 4; n++) vm.pushNumber(0);
      vm.pushNil(); vm.pushNil(); vm.pushNil(); vm.pushNumber(0); vm.pushNumber(0);
      return 12;
    }
    vm.pushNil(); vm.pushNil();
    vm.pushNumber(row.rank); vm.pushNumber(0); vm.pushNumber(row.modifier); vm.pushNumber(row.max);
    vm.push(row.abandonable ? 1 : undefined);
    vm.pushNil(); vm.pushNil(); vm.pushNumber(0); vm.pushNumber(0);
    vm.pushString(row.description);
    return 13;
  });
  const setCollapsed = (index: number, collapse: boolean) => {
    const categories = index === 0 ? tables.skillCategories().map((category) => category.id)
      : [rows().rows[index - 1]].flatMap((row) => (row?.header ? [row.category] : []));
    for (const category of categories) collapse ? collapsed.add(category) : collapsed.delete(category);
    runtime.fireEvent("SKILL_LINES_CHANGED");
  };
  fn("ExpandSkillHeader", (vm) => { setCollapsed(vm.toNumber(1) ?? 0, false); return 0; });
  fn("CollapseSkillHeader", (vm) => { setCollapsed(vm.toNumber(1) ?? 0, true); return 0; });
  // The selection is held by skill id; its index is among the visible rows, 0 when none or folded.
  fn("GetSelectedSkill", (vm) => {
    const { rows: list, visible } = rows();
    const at = list.slice(0, visible).findIndex((row) => !row.header && row.id === selected);
    vm.pushNumber(at + 1);
    return 1;
  });
  fn("SetSelectedSkill", (vm) => {
    const row = rows().rows[(vm.toNumber(1) ?? 0) - 1];
    selected = row && !row.header ? row.id : undefined;
    return 0;
  });
}
