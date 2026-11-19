// TargetNearestEnemy (Tab) and the other TargetNearest* functions, as Wow.exe 3.3.5a (12340) does
// them. Read from the binary (capstone, 19 Nov 2026), the addresses in the comments; the measurement
// in the native client against this AzerothCore agrees (docs/NIGHT-REPORT.md "Tab"), and so do the
// notes of the old project (F:\wotlk-browser-clean src/world/TargetSearch.ts), except for the view
// test, which they missed.
//
// The Lua functions (0x525a90 … 0x525c00) all call one cycle, 0x524fc0(reverse, mode); TargetNearest
// is mode 0, …Enemy 1, …EnemyPlayer 2, …Friend 3, …FriendPlayer 4, …PartyMember 5, …RaidMember 6.
//
// A candidate (0x524440, for every object the client knows, ClntObjMgrEnumVisibleObjects 0x4d4b30):
// - not the mover, and it passes the mode's filter (0x518e40, see `passes`);
// - by the angle from the mover to it less its facing, in [0, 2π): within 30° (0.5236 at 0xa02d20)
//   either way it counts up to 41 yards (distance² ≤ 1681.0 at 0x9fe7f8, 3D), any other way up to
//   10 yards (≤ 100.0 at 0x9fe7fc);
// - not a creature type with flag 1 in CreatureType.dbc (critter, non-combat pet, gas cloud);
// - its model in the scene and not culled (unit+0xb8, 0x77f0b0: byte +0x25 zero): a unit behind
//   the camera is not picked even straight ahead of the character (measured).
// The list is sorted (qsort, 0x5131d0): the 30° ones first, then by distance.
//
// The cycle (0x524fc0; state at 0xbd08c8 index, 0xbd08cc built, 0xbd08d0 last press, 0xbd08d4 mode):
// - The list is kept while presses come less than 3 s apart (0xbb8) in the same mode. When the
//   selection is still the entry the index stands on, the press steps: back for reverse (wrapping
//   to the end), else forward; stepping past the end goes to 0, and when the list is a second old
//   (0x3e8) it is taken anew instead. When the selection moved elsewhere, the press takes the entry
//   the index stands on.
// - Otherwise the list is taken anew and the press takes its first entry. An empty list keeps the
//   selection.
// - The entry taken must still pass the mode's filter (not the range, angle or view); else the next
//   one, wrapping (and taken anew past the end once the list is a second old). When none passes, the
//   list is dropped and the selection stays.
// Not done: a vehicle or charmed body as the mover (0x6dd060), and 0x6de980's exception for players.

export const TAB_RANGE_SQUARED = 1681;
export const TAB_NEAR_RANGE_SQUARED = 100;
export const TAB_HALF_ARC = 0.5235987901687622;
const LIST_LIFETIME_MS = 3000;
const WRAP_REBUILD_MS = 1000;

export interface TabMover { x: number; y: number; z: number; facing: number }
export interface TabUnit { guid: bigint; x: number; y: number; z: number }
interface Entry { guid: bigint; distanceSquared: number; ahead: boolean }

/** Where a unit stands for Tab: its distance² and whether it is within the 30° either way; undefined out of reach. */
export function tabReach(mover: TabMover, unit: TabUnit): { distanceSquared: number; ahead: boolean } | undefined {
  const dx = unit.x - mover.x, dy = unit.y - mover.y, dz = unit.z - mover.z;
  const distanceSquared = dx * dx + dy * dy + dz * dz;
  const turn = (((Math.atan2(dy, dx) - mover.facing + 4 * Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ahead = turn < TAB_HALF_ARC || turn >= 2 * Math.PI - TAB_HALF_ARC;
  return distanceSquared <= (ahead ? TAB_RANGE_SQUARED : TAB_NEAR_RANGE_SQUARED) ? { distanceSquared, ahead } : undefined;
}

export interface TabSearch {
  now: number;
  mode: number;
  reverse: boolean;
  /** The selection now. */
  current: bigint | undefined;
  /** The candidates (0x524440): the units that pass the mode, the creature type and the view tests, with the mover. */
  collect(): { mover: TabMover; units: TabUnit[] } | undefined;
  /** The mode's filter alone (0x518e40), as the pick checks it again. */
  passes(guid: bigint): boolean;
}

export class TabTargeting {
  #list: Entry[] = [];
  #index = 0;
  #built = 0;
  #lastPress = 0;
  #mode = -1;

  /** The unit a press selects, or undefined to keep the selection. */
  press(search: TabSearch): bigint | undefined {
    const { now } = search;
    for (;;) {
      const keep = this.#built !== 0 && this.#lastPress !== 0 && now < this.#lastPress + LIST_LIFETIME_MS
        && this.#list.length > 0 && this.#mode === search.mode;
      let rebuild = !keep;
      if (keep && this.#list[this.#index]?.guid === search.current) {
        if (search.reverse) this.#index = this.#index === 0 ? this.#list.length - 1 : this.#index - 1;
        else if (++this.#index >= this.#list.length) {
          this.#index = 0;
          if (now >= this.#built + WRAP_REBUILD_MS) { this.#built = 0; rebuild = true; }
        }
      }
      if (rebuild) {
        this.#index = 0; this.#built = 0; this.#lastPress = 0; this.#mode = search.mode;
        this.#list = this.#take(search);
        if (this.#list.length === 0) return undefined;
        this.#built = now || 1;
      }
      this.#lastPress = now;
      const start = this.#index;
      let i = start;
      for (;;) {
        const entry = this.#list[i]!;
        if (search.passes(entry.guid)) { this.#index = i; return entry.guid; }
        if (++i >= this.#list.length) {
          i = 0;
          if (now >= this.#built + WRAP_REBUILD_MS) { this.#built = 0; break; }
        }
        if (i === start) { this.#list = []; return undefined; }
      }
    }
  }

  #take(search: TabSearch): Entry[] {
    const found = search.collect();
    if (!found) return [];
    const entries: Entry[] = [];
    for (const unit of found.units) {
      const reach = tabReach(found.mover, unit);
      if (reach) entries.push({ guid: unit.guid, ...reach });
    }
    // 0x5131d0: the ones ahead first, then the nearer; the guid only keeps equal ones in one order.
    return entries.sort((a, b) => (a.ahead !== b.ahead ? (a.ahead ? -1 : 1) : a.distanceSquared - b.distanceSquared || (a.guid < b.guid ? -1 : 1)));
  }
}

/** UNIT_FIELD_FLAGS a target is never attacked with (CanAttack 0x729740): non attackable 0x2, 0x80, 0x10000, on taxi 0x100000, uninteractible 0x2000000. */
export const UNIT_FLAGS_NEVER_ATTACKABLE = 0x2 | 0x80 | 0x10000 | 0x100000 | 0x2000000;
