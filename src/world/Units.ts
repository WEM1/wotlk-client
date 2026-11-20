// Other units as the interface sees them (the target first): a UnitState view of a WorldObject's
// fields, the names the server gives creatures, and how two units stand to each other.
//
// - Fields (AzerothCore UpdateFields.h): level UNIT_FIELD_LEVEL, health / max health, power 1..7 and
//   their maxima, UNIT_FIELD_BYTES_0 (race, class, gender, power type), the faction template.
// - Creature names: CMSG_CREATURE_QUERY (entry u32, GUID u64) → SMSG_CREATURE_QUERY_RESPONSE
//   (Handlers/QueryHandler.cpp: entry, name, three empty names, title, icon, type flags, type,
//   family, rank, …), in the session's locale. Players' names come from the chat's name cache.
// - Reaction (FactionTemplate.dbc, 3.3.5a: faction 1, flags 2, own group mask 3, friend mask 4,
//   enemy mask 5, enemy factions 6..9, friend factions 10..13), with the comparator Onixaz/benilla-
//   wotlk traced (`benilla-formats/src/factions.rs` reaction_toward) asked in both directions:
//   hostile (2) where either template's enemy mask or enemies name the other (the player's template
//   is enemy-masked against the monster group 8, the kobolds' names none), friendly (5) where a
//   friend mask or friends name the other, neutral (4) otherwise. The reference colours by the unit's
//   reaction towards the player alone (`target/ring.rs` ring_reaction), which would leave Northshire's
//   kobolds neutral; which direction 3.3.5a shows is to be measured in the native client.
//   Not yet: factions with a reputation (Faction.dbc), whose reaction is the player's standing.

import { OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import { TYPE_ID, type UnitState, type WorldObject } from "./WorldState.ts";

export interface CreatureInfo { name: string; title: string; typeFlags: number; type: number; family: number; rank: number; /** IconName: its pointer's file name. */ icon?: string; /** HealthModifier / PowerModifier (the cache's +0x34 / +0x38). */ healthMod?: number; powerMod?: number }

/**
 * A boss to the client (Wow.exe 0x715d70: the creature record's type flags & 4,
 * CREATURE_TYPE_FLAG_BOSS_MOB): "??" for its level, BOSS in the tooltip, the skull on its plate.
 * Not the rank: rank 3 ("worldboss") alone shows none of these.
 */
export function isBossCreature(creature: { typeFlags: number } | undefined): boolean {
  return ((creature?.typeFlags ?? 0) & 0x4) !== 0;
}

/** The rank the client reads (0x718a00): the creature record's, but 0 for a pet (UNIT_FIELD_PETNUMBER set) or without a record. */
export function unitRank(creature: { rank: number } | undefined, petNumber: number): number {
  return creature && petNumber === 0 ? creature.rank : 0;
}

export class CreatureNames {
  readonly #session: SessionPort;
  readonly #names = new Map<number, CreatureInfo | "pending">();
  /** Called when a creature's name arrives (the interface may show it: UNIT_NAME_UPDATE). */
  onName: ((entry: number) => void) | undefined;

  constructor(session: SessionPort) {
    this.#session = session;
    session.on(OPCODES.SMSG_CREATURE_QUERY_RESPONSE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const raw = reader.u32();
      const entry = raw & 0x7fffffff;
      if (raw & 0x80000000) return; // unknown entry
      const name = reader.cString();
      reader.cString(); reader.cString(); reader.cString();
      const title = reader.cString();
      const icon = reader.cString();
      const typeFlags = reader.u32();
      const type = reader.u32();
      const family = reader.u32();
      const rank = reader.u32();
      // KillCredit[2], CreatureDisplayID[4], then the health and power multipliers.
      for (let i = 0; i < 6; i++) reader.u32();
      const healthMod = reader.f32();
      const powerMod = reader.f32();
      this.#names.set(entry, { name, title, typeFlags, type, family, rank, icon, healthMod, powerMod });
      this.onName?.(entry);
    });
  }

  get(entry: number, guid: bigint): CreatureInfo | undefined {
    const known = this.#names.get(entry);
    if (known === "pending") return undefined;
    if (known) return known;
    this.#names.set(entry, "pending");
    this.#session.send(OPCODES.CMSG_CREATURE_QUERY, new PacketWriter().u32(entry).u64(guid).toUint8Array());
    return undefined;
  }
}

/** A unit's view of a world object, refreshed from its fields on each call. */
export function unitView(object: WorldObject, name: string, into?: UnitState): UnitState {
  const fields = object.fields;
  const get = (field: number) => fields.get(field);
  const bytes0 = get(F.UNIT_FIELD_BYTES_0) ?? 0;
  const unit: UnitState = into ?? {
    guid: object.guid, name, race: 0, classId: 0, gender: 0, level: 0, health: undefined, maxHealth: undefined, powerType: undefined,
    power: new Map(), maxPower: new Map(), fields, shapeshiftForm: 0, attackTime: undefined,
  };
  unit.name = name;
  unit.race = bytes0 & 0xff;
  unit.classId = (bytes0 >>> 8) & 0xff;
  unit.gender = (bytes0 >>> 16) & 0xff;
  unit.powerType = bytes0 >>> 24;
  unit.level = get(F.UNIT_FIELD_LEVEL) ?? 0;
  unit.health = get(F.UNIT_FIELD_HEALTH);
  unit.maxHealth = get(F.UNIT_FIELD_MAXHEALTH);
  for (let i = 0; i < 7; i++) {
    const value = get(F.UNIT_FIELD_POWER1 + i);
    const max = get(F.UNIT_FIELD_MAXPOWER1 + i);
    if (value !== undefined) unit.power.set(i, value);
    if (max !== undefined) unit.maxPower.set(i, max);
  }
  unit.isPlayer = object.type === TYPE_ID.player;
  unit.entry = get(3);
  return unit;
}

export interface FactionTable {
  /** A faction template's row: faction, own group mask, friend mask, enemy mask, enemies, friends. */
  template(id: number): { faction: number; group: number; friendGroups: number; enemyGroups: number; enemies: number[]; friends: number[] } | undefined;
}

/** How the unit with template `theirs` stands towards the viewer with `ours`: 2 hostile, 4 neutral, 5 friendly; undefined when a template is unknown. */
export function reaction(table: FactionTable, ours: number, theirs: number): number | undefined {
  const viewer = table.template(ours);
  const unit = table.template(theirs);
  if (!viewer || !unit) return undefined;
  if ((unit.enemyGroups & viewer.group) !== 0 || unit.enemies.includes(viewer.faction)) return 2;
  if ((viewer.enemyGroups & unit.group) !== 0 || viewer.enemies.includes(unit.faction)) return 2;
  if ((unit.friendGroups & viewer.group) !== 0 || unit.friends.includes(viewer.faction)) return 5;
  if ((viewer.friendGroups & unit.group) !== 0 || viewer.friends.includes(unit.faction)) return 5;
  return 4;
}

/**
 * A unit's selection colour (Onixaz/benilla-wotlk target/relations.rs, 0x521bf0), which
 * UnitSelectionColor answers and the names above heads use: a creature by its reaction to the player
 * (hated and hostile red, unfriendly orange, neutral yellow, friendly and above green); a player
 * its reaction's colour when PvP-flagged, else blue.
 */
export function selectionColor(reactionToPlayer: number | undefined, player: boolean, pvp: boolean): [number, number, number] {
  if (reactionToPlayer === undefined || (player && !pvp)) return [0, 0, 1];
  return SELECTION_PALETTE[Math.min(7, Math.max(0, reactionToPlayer - 1))]!;
}

const SELECTION_PALETTE: readonly [number, number, number][] = [[1, 0, 0], [1, 0, 0], [1, 0.5, 0], [1, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0]];
