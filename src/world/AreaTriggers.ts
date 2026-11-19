// Area triggers: the client notices the character entering an AreaTrigger.dbc volume (an instance
// portal, an inn, a quest's place to explore) and tells the server (CMSG_AREATRIGGER, the id u32);
// the server alone decides what it does.
//
// After the client as Onixaz/benilla-wotlk traced it (benilla-formats area_trigger.rs,
// benilla-app area_trigger.rs): AreaTrigger.dbc rows are id, map, x, y, z (world), radius, box
// length, width and height, box yaw. A row with a radius is a sphere (inside when the distance is
// at most the radius); otherwise an oriented box, strictly inside half its sizes in its own frame
// (turned by the yaw about z). Every 100 ms (0x6dbe30) only the current map's rows count; while the
// character is still inside the latched trigger nothing is sent; once out of it, the first row in
// file order that contains it is latched and sent, a MSG_MOVE_HEARTBEAT first (the server checks
// the claim against the last reported position, AzerothCore MiscHandler.cpp). A map change ends
// the latch.

import { Dbc } from "../data/Dbc.ts";

export interface AreaTrigger { id: number; map: number; x: number; y: number; z: number; radius: number; length: number; width: number; height: number; yaw: number }

/** Whether a point is inside a trigger (the client's 0x6ce140). */
export function contains(trigger: AreaTrigger, x: number, y: number, z: number): boolean {
  if (trigger.radius !== 0) return trigger.radius ** 2 >= (trigger.x - x) ** 2 + (trigger.y - y) ** 2 + (trigger.z - z) ** 2;
  const sin = Math.sin(-trigger.yaw), cos = Math.cos(-trigger.yaw);
  const dx = x - trigger.x, dy = y - trigger.y;
  const local = [dx * cos - dy * sin, dx * sin + dy * cos, z - trigger.z];
  const half = [trigger.length / 2, trigger.width / 2, trigger.height / 2];
  return local.every((value, i) => value > -half[i]! && value < half[i]!);
}

export class AreaTriggers {
  readonly #byMap = new Map<number, AreaTrigger[]>();
  #latched: { map: number; trigger: AreaTrigger } | undefined;

  constructor(triggers: AreaTrigger[]) {
    for (const trigger of triggers) {
      let list = this.#byMap.get(trigger.map);
      if (!list) this.#byMap.set(trigger.map, (list = []));
      list.push(trigger);
    }
  }

  static fromDbc(dbc: Dbc): AreaTriggers {
    if (dbc.fieldCount !== 10) throw new Error(`AreaTrigger.dbc has ${dbc.fieldCount} fields, not 10`);
    const rows: AreaTrigger[] = [];
    for (let row = 0; row < dbc.recordCount; row++) {
      const f = (field: number) => dbc.f32(row, field);
      rows.push({ id: dbc.u32(row, 0), map: dbc.u32(row, 1), x: f(2), y: f(3), z: f(4), radius: f(5), length: f(6), width: f(7), height: f(8), yaw: f(9) });
    }
    return new AreaTriggers(rows);
  }

  /** One check: the trigger just entered, if any. */
  step(map: number, x: number, y: number, z: number): number | undefined {
    const latched = this.#latched;
    if (latched) {
      if (latched.map === map && contains(latched.trigger, x, y, z)) return undefined;
      this.#latched = undefined;
    }
    const entered = this.#byMap.get(map)?.find((trigger) => contains(trigger, x, y, z));
    if (!entered) return undefined;
    this.#latched = { map, trigger: entered };
    return entered.id;
  }
}
