// Threat lists: each unit's list of who threatens it, as the server sends it, and what the
// interface reads of it (UnitThreatSituation, UnitDetailedThreatSituation, the threat events).
//
// After the client as Onixaz/benilla-wotlk traced it (benilla-app ui_threat.rs, benilla-ui
// script/threat.rs; the 12340 handlers 0x741c90, 0x737b20, 0x734b00):
// - SMSG_HIGHEST_THREAT_UPDATE: the unit, the new highest (packed GUIDs), u32 count, then per entry a
//   packed GUID and u32 threat; SMSG_THREAT_UPDATE the same without the highest; SMSG_THREAT_REMOVE
//   the unit and the victim; SMSG_THREAT_CLEAR the unit. (AzerothCore sends threat × 100.)
// - An entry is made at status 1, percent 255, threat 0. On an update the highest is set first (and
//   gets an entry), then the threats; the percents recompute against the highest's threat (over the
//   whole list when the highest is in it or the packet named it, else over the packet's entries):
//   100 when the highest has none, 0 without threat, else 100 · threat / highest's, whole, capped at
//   250; status 1 under 100, 2 at or over. The highest's own status is 3 when anyone else is at 2,
//   else 4 (it keeps its percent).
// - Lua reads status − 1: 0 not tanking and under the tank, 1 over it, 2 tanking insecurely, 3
//   securely. The percent to pull is 100 for the highest, else the raw percent / 1.1 within melee
//   range (max(reach + reach + 4/3, 5) yards), / 1.3 outside.
// - UNIT_THREAT_SITUATION_UPDATE (for the entry's unit) and UNIT_THREAT_LIST_UPDATE (for the list's
//   unit) are queued once per unit and fired once a frame for each token naming it.
//
// Not built: the aggro sounds (threatPlaySounds), the threat tutorial, the tooltip's threat line.

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { SessionPort } from "../net/WorldSession.ts";

interface Entry { guid: bigint; status: number; percent: number; threat: number }
interface List { highest: bigint; entries: Entry[] }

export interface ThreatHost {
  readonly session: Pick<SessionPort, "on">;
  /** Whether a unit is in the client's view (lists of units not held are dropped). */
  held(guid: bigint): boolean;
  /** Whether two units are within melee range of each other. */
  inMelee(a: bigint, b: bigint): boolean;
}

export interface ThreatReading { tanking: boolean; status: number; percent: number; rawPercent: number; threat: number }

export class Threat {
  readonly #host: ThreatHost;
  readonly #lists = new Map<bigint, List>();
  /** (unit, event) pairs owed to the interface, in order. */
  readonly #signals: [bigint, "UNIT_THREAT_SITUATION_UPDATE" | "UNIT_THREAT_LIST_UPDATE"][] = [];

  constructor(host: ThreatHost) {
    this.#host = host;
    const update = (withHighest: boolean) => (packet: { payload: Uint8Array }) => {
      const reader = new PacketReader(packet.payload);
      const unit = readPackedGuid(reader);
      const highest = withHighest ? readPackedGuid(reader) : undefined;
      const count = reader.u32();
      const entries: [bigint, number][] = [];
      for (let i = 0; i < count && reader.remaining >= 5; i++) entries.push([readPackedGuid(reader), reader.i32()]);
      if (host.held(unit)) this.update(unit, highest, entries);
    };
    host.session.on(OPCODES.SMSG_HIGHEST_THREAT_UPDATE, update(true));
    host.session.on(OPCODES.SMSG_THREAT_UPDATE, update(false));
    host.session.on(OPCODES.SMSG_THREAT_REMOVE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const unit = readPackedGuid(reader);
      const victim = readPackedGuid(reader);
      if (host.held(unit)) this.remove(unit, victim);
    });
    host.session.on(OPCODES.SMSG_THREAT_CLEAR, (packet) => {
      const unit = readPackedGuid(new PacketReader(packet.payload));
      if (host.held(unit)) this.clear(unit);
    });
  }

  #signal(guid: bigint, event: "UNIT_THREAT_SITUATION_UPDATE" | "UNIT_THREAT_LIST_UPDATE"): void {
    if (!this.#signals.some(([g, e]) => g === guid && e === event)) this.#signals.push([guid, event]);
  }

  /** The events owed since the last call, in order. */
  drain(): [bigint, string][] {
    return this.#signals.splice(0);
  }

  #entry(list: List, guid: bigint): Entry {
    let entry = list.entries.find((each) => each.guid === guid);
    if (!entry) list.entries.push((entry = { guid, status: 1, percent: 255, threat: 0 }));
    return entry;
  }

  update(unit: bigint, highest: bigint | undefined, entries: [bigint, number][]): void {
    let list = this.#lists.get(unit);
    if (!list) this.#lists.set(unit, (list = { highest: 0n, entries: [] }));
    let highestInList = highest !== undefined;
    if (highest !== undefined) {
      list.highest = highest;
      if (highest !== 0n) this.#entry(list, highest);
    }
    const touched: Entry[] = [];
    for (const [guid, threat] of entries) {
      const entry = this.#entry(list, guid);
      entry.threat = threat;
      if (guid === list.highest) highestInList = true;
      touched.push(entry);
    }
    let changed = false;
    const top = list.entries.find((each) => each.guid === list!.highest);
    if (list.highest !== 0n && top) {
      for (const entry of highestInList ? list.entries : touched) {
        if (entry.guid !== list.highest && this.#updateEntry(entry, top.threat)) changed = true;
      }
    }
    if (highest !== undefined || changed) this.#updateStatus(list);
    this.#signal(unit, "UNIT_THREAT_LIST_UPDATE");
  }

  /** An entry's percent of the highest's threat and its status from it; true on a status change. */
  #updateEntry(entry: Entry, highest: number): boolean {
    const percent = highest === 0 ? 100 : entry.threat <= 0 ? 0 : Math.min(250, Math.trunc((100 * entry.threat) / highest)) & 0xff;
    if (percent === entry.percent) return false;
    entry.percent = percent;
    const status = percent < 100 ? 1 : 2;
    if (status === entry.status) return false;
    entry.status = status;
    this.#signal(entry.guid, "UNIT_THREAT_SITUATION_UPDATE");
    return true;
  }

  /** The highest's status: 3 with anyone else at or over its threat, else 4. */
  #updateStatus(list: List): void {
    const top = list.entries.find((each) => each.guid === list.highest);
    if (!top) return;
    const status = list.entries.some((each) => each.guid !== list.highest && each.status === 2) ? 3 : 4;
    if (status === top.status) return;
    top.status = status;
    this.#signal(top.guid, "UNIT_THREAT_SITUATION_UPDATE");
  }

  remove(unit: bigint, victim: bigint): void {
    const list = this.#lists.get(unit);
    const index = list?.entries.findIndex((each) => each.guid === victim) ?? -1;
    if (!list || index < 0) return;
    let update = false;
    if (victim === list.highest) list.highest = 0n;
    else if (list.entries[index]!.status > 1) update = true;
    list.entries.splice(index, 1);
    this.#signal(victim, "UNIT_THREAT_SITUATION_UPDATE");
    if (update) this.#updateStatus(list);
    this.#signal(unit, "UNIT_THREAT_LIST_UPDATE");
  }

  clear(unit: bigint): void {
    const list = this.#lists.get(unit);
    if (!list || list.entries.length === 0) return;
    for (const entry of list.entries.splice(0)) this.#signal(entry.guid, "UNIT_THREAT_SITUATION_UPDATE");
    list.highest = 0n;
    this.#signal(unit, "UNIT_THREAT_LIST_UPDATE");
  }

  /** A unit left the client's view: its list goes. */
  forget(unit: bigint): void {
    this.clear(unit);
    this.#lists.delete(unit);
  }

  /** `guid`'s reading on `mob`'s list (0x7374c0): status 0 off the list, 1 on one without a highest. */
  reading(guid: bigint, mob: bigint): ThreatReading | undefined {
    const list = this.#lists.get(mob);
    if (!list) return undefined;
    const entry = list.entries.find((each) => each.guid === guid);
    if (!entry || list.highest === 0n) return { tanking: false, status: entry ? 1 : 0, percent: 0, rawPercent: 0, threat: 0 };
    const percent = guid === list.highest ? 100 : Math.fround(entry.percent * (this.#host.inMelee(guid, mob) ? Math.fround(0.9090909) : Math.fround(0.7692308)));
    return { tanking: guid === list.highest, status: entry.status, percent, rawPercent: entry.percent, threat: entry.threat };
  }

  /** The highest status `guid` holds on any list (0x52a1a0): a 3 (tanking with someone at its threat) outranks a 4. */
  maxStatus(guid: bigint): number {
    let level = 0;
    for (const [mob, list] of this.#lists) {
      if (!list.entries.some((each) => each.guid === guid)) continue;
      const status = this.reading(guid, mob)?.status ?? 0;
      if (level <= 2) level = Math.max(level, status);
      else if (level === 4 && status === 3) level = 3;
    }
    return level;
  }
}
