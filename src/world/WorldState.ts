// What the client knows about the world it is in: the player and the other units it has been told
// about. Filled from the character list entry at login and from the server's packets after that.
// Everything not known yet is `undefined`, never a made-up value.

export interface UnitState {
  guid: bigint;
  name: string;
  race: number;
  classId: number;
  /** The server's gender value: 0 male, 1 female. */
  gender: number;
  level: number;
  health: number | undefined;
  maxHealth: number | undefined;
  /** The power type index (0 mana, 1 rage, 2 focus, 3 energy, 6 runic power). */
  powerType: number | undefined;
  /** Current and maximum value per power type. */
  power: Map<number, number>;
  maxPower: Map<number, number>;
  /** Every update field the server has sent for the player, raw 32-bit values by index. */
  readonly fields: Map<number, number>;
  /** The shapeshift form (stance), 0 for none (UNIT_FIELD_BYTES_2 byte 3). */
  shapeshiftForm: number;
  /** Main and off hand base attack time in milliseconds. */
  attackTime: [number, number] | undefined;
  /** Another unit: a player (or a creature), and a creature's entry. */
  isPlayer?: boolean;
  entry?: number | undefined;
}

export interface PlayerState extends UnitState {
  /** Copper. */
  money: number | undefined;
  xp: number | undefined;
  nextLevelXp: number | undefined;
  restedXp: number | undefined;
  zone: number;
  map: number;
}

/** TYPEID_* (AzerothCore ObjectGuid.h). */
export const TYPE_ID = { item: 1, container: 2, unit: 3, player: 4, gameObject: 5, dynamicObject: 6, corpse: 7 } as const;

/** Where a creature is moving (SMSG_MONSTER_MOVE): through points over a time (ObjectMovement.ts). */
export interface ObjectPath {
  /** From where the unit was, the destination last. */
  points: { x: number; y: number; z: number }[];
  /** The distance from the first point to each point along the segments. */
  lengths: number[];
  /** Through a Catmull-Rom curve, else segment by segment. */
  smooth: boolean;
  /** A flying path: drawn at the path's height. */
  flying: boolean;
  /** performance.now() at the start, and the duration in ms. */
  start: number;
  duration: number;
  /** The facing it ends in, when the move names one. */
  facing: number | undefined;
}

/** A unit, player or game object near the player, as the server described it. */
export interface WorldObject {
  guid: bigint;
  type: number;
  readonly fields: Map<number, number>;
  position: { x: number; y: number; z: number; facing: number } | undefined;
  path: ObjectPath | undefined;
  /**
   * The server keeps this unit's height itself (levitating, swimming, flying or hovering, by its
   * movement flags): it is not set on the ground below it.
   */
  ungrounded?: boolean;
  /** A player's movement flags from its last movement packet, and when it came (performance.now()). */
  moveFlags?: number;
  movedAt?: number;
  /** Its run speed (yards per second): the create block's, then SMSG_SPLINE_SET_RUN_SPEED's. */
  runSpeed?: number;
  /** On a vehicle or transport: its GUID, the offset on it and the seat (movement block, transport moves). */
  transport?: { guid: bigint; offset: { x: number; y: number; z: number; facing: number }; seat: number } | undefined;
  /** A vehicle's Vehicle.dbc id (UPDATEFLAG_VEHICLE). */
  vehicleId?: number;
}

/** UNIT_FIELD_TARGET (OBJECT_END + 0x0C), the GUID a unit has selected. */
const UNIT_FIELD_TARGET = 0x12;
/** UNIT_FIELD_CHARM / UNIT_FIELD_SUMMON (OBJECT_END + 0x00 / + 0x02): the "pet" token. */
const UNIT_FIELD_CHARM = 0x6, UNIT_FIELD_SUMMON = 0x8;

export class WorldState {
  /** Units, other players and game objects in range, by GUID. */
  readonly objects = new Map<bigint, WorldObject>();
  /** The selected unit (CMSG_SET_SELECTION), if any. */
  target: bigint | undefined;
  /**
   * SetUIVisibility (Wow.exe 0x517c20, the flag at 0xac80a8, on by default): off, the engine's drawing
   * into the 3D world goes: the nameplates (0x72b060 tests it at 0x72b0a0) and each object's world
   * text (0x745140 for every object).
   */
  uiVisible = true;
  /** The unit under the pointer in the 3D world ("mouseover"), if any. */
  mouseover: bigint | undefined;
  /** The NPC the player talks to ("npc", "questnpc"), while a gossip or quest panel is open. */
  npc: bigint | undefined;
  /** The focus ("focus", FocusUnit; Wow.exe 0xbd07d0), kept in the client only. */
  focus: bigint | undefined;
  /** The target before the current one (TargetLastTarget, 0xbd07b8), the last attackable and the last assistable unit selected (0xbd07c0, 0xbd07c8). */
  lastTarget: bigint | undefined;
  lastEnemy: bigint | undefined;
  lastFriend: bigint | undefined;
  /** Another unit as the interface sees it (WorldClient fills this in). */
  resolveUnit: ((guid: bigint) => UnitState | undefined) | undefined;
  readonly player: PlayerState;
  /** The player's item and container objects by GUID: their update fields (durability, flags, stack). */
  readonly items = new Map<bigint, Map<number, number>>();
  /** Where the hearthstone takes the player (SMSG_BINDPOINTUPDATE): map and area. */
  home: { map: number; area: number } | undefined;
  /** The server's calendar date at login (SMSG_LOGIN_SETTIMESPEED); weekday 0 is Sunday. */
  date: { weekday: number; day: number; month: number; year: number } | undefined;
  /** Server game time at a moment of the local clock (SMSG_LOGIN_SETTIMESPEED), and its speed. */
  #clock: { minutesOfDay: number; at: number; speed: number } | undefined;

  constructor(player: PlayerState) {
    this.player = player;
  }

  /** The server's game time of day, from SMSG_LOGIN_SETTIMESPEED onwards. */
  setGameTime(minutesOfDay: number, speed: number, now = Date.now()): void {
    this.#clock = { minutesOfDay, at: now, speed };
  }

  /**
   * The game's date and time now (g_clientGameTime): the login date and time plus the game minutes
   * since, so midnight moves the date on. Year since 2000, month and day from 0.
   */
  dateTime(now = Date.now()): { year: number; month: number; day: number; hour: number; minute: number } | undefined {
    if (!this.#clock || !this.date) return undefined;
    const elapsed = Math.floor(this.#clock.minutesOfDay + (now - this.#clock.at) / 1000 * this.#clock.speed);
    const at = new Date(Date.UTC(this.date.year, this.date.month - 1, this.date.day) + elapsed * 60_000);
    return { year: at.getUTCFullYear() - 2000, month: at.getUTCMonth(), day: at.getUTCDate() - 1, hour: at.getUTCHours(), minute: at.getUTCMinutes() };
  }

  gameTime(now = Date.now()): { hours: number; minutes: number } | undefined {
    if (!this.#clock) return undefined;
    // `speed` is game minutes per real second (AzerothCore sends 0.01666667: one per real minute).
    const elapsedMinutes = (now - this.#clock.at) / 1000 * this.#clock.speed;
    const minutes = Math.floor(this.#clock.minutesOfDay + elapsedMinutes) % (24 * 60);
    return { hours: Math.floor(minutes / 60), minutes: minutes % 60 };
  }

  /**
   * The GUID a unit token names (Wow.exe 0x60abf0): player, target, mouseover, focus, npc, questnpc,
   * none, each followed by any number of "target" (the unit's UNIT_FIELD_TARGET: "targettarget",
   * "focustarget"); "pet" is the player's UNIT_FIELD_CHARM, else its UNIT_FIELD_SUMMON (0x60acac).
   * Not built: vehicle, partypet, raidpet and arena tokens.
   */
  /**
   * The encounter's units (boss1-4, the client's list at 0xc24300): SMSG_UPDATE_INSTANCE_ENCOUNTER_UNIT
   * adds (with a priority), removes and reorders them; sorted by priority, then by when they came
   * (0x5ed750, 0x5ed590).
   */
  encounter: { guid: bigint; priority: number }[] = [];

  /** The player's party or raid, when in the world (WorldClient sets it). */
  group: { readonly party: readonly bigint[]; readonly raid: readonly { guid: bigint; name: string }[]; readonly members: readonly { guid: bigint; name: string }[] } | undefined;

  guidOf(token: string): bigint | undefined {
    const lower = token.toLowerCase();
    // party1-4, raid1-40 and boss1-4 (the client's unit tokens, 0x60abf0), and their "target" chains.
    const grouped = /^(party|raid|boss)(\d+)/.exec(lower);
    if (grouped) {
      const index = Number(grouped[2]) - 1;
      let guid = grouped[1] === "party" ? (index < 4 ? this.group?.party[index] : undefined)
        : grouped[1] === "boss" ? this.encounter[index]?.guid : this.group?.raid[index]?.guid;
      if (!guid) return undefined;
      let rest = lower.slice(grouped[0].length);
      while (rest.startsWith("target") && guid !== undefined) {
        guid = this.targetOf(guid);
        rest = rest.slice("target".length);
      }
      return rest === "" ? guid : undefined;
    }
    const base = /^(player|pet|target|mouseover|focus|questnpc|npc|none)/.exec(lower)?.[1];
    if (!base) return this.#byName(token);
    let guid: bigint | undefined;
    if (base === "player") guid = this.player.guid;
    else if (base === "pet") guid = this.pet();
    else if (base === "target") guid = this.target;
    else if (base === "mouseover") guid = this.mouseover;
    else if (base === "focus") guid = this.focus;
    else if (base === "npc" || base === "questnpc") guid = this.npc;
    let rest = lower.slice(base.length);
    while (rest.startsWith("target") && guid !== undefined) {
      guid = this.targetOf(guid);
      rest = rest.slice("target".length);
    }
    return rest === "" ? guid : undefined;
  }

  /**
   * A unit by name, when the text is no token (Wow.exe 0x60a630): the player's own name, else a raid
   * member's (or a party member's), compared exactly; "-target" after the name follows its target.
   */
  #byName(token: string): bigint | undefined {
    const dash = token.indexOf("-");
    const name = dash < 0 ? token : token.slice(0, dash);
    if (name === "") return undefined;
    let guid: bigint | undefined;
    if (name === this.player.name) guid = this.player.guid;
    else guid = (this.group?.raid.length ? this.group.raid : this.group?.members ?? []).find((each) => each.name === name)?.guid;
    let rest = dash < 0 ? "" : token.slice(dash).toLowerCase();
    while (rest.startsWith("-target") && guid !== undefined) {
      guid = this.targetOf(guid);
      rest = rest.slice("-target".length);
    }
    return rest === "" ? guid : undefined;
  }

  /** The player's pet (the "pet" token, 0x60acac): UNIT_FIELD_CHARM, else UNIT_FIELD_SUMMON. */
  pet(): bigint | undefined {
    const word = (field: number) => (BigInt(this.player.fields.get(field + 1) ?? 0) << 32n) | BigInt((this.player.fields.get(field) ?? 0) >>> 0);
    const charm = word(UNIT_FIELD_CHARM);
    const guid = charm !== 0n ? charm : word(UNIT_FIELD_SUMMON);
    return guid === 0n ? undefined : guid;
  }

  /** The unit a unit has selected (UNIT_FIELD_TARGET, two words), if any. */
  targetOf(guid: bigint): bigint | undefined {
    const fields = guid === this.player.guid ? this.player.fields : this.objects.get(guid)?.fields;
    if (!fields) return undefined;
    const target = (BigInt(fields.get(UNIT_FIELD_TARGET + 1) ?? 0) << 32n) | BigInt((fields.get(UNIT_FIELD_TARGET) ?? 0) >>> 0);
    return target === 0n ? undefined : target;
  }

  /** The token the interface knows a unit by ("player", "target", "mouseover"), if any. */
  tokenOf(guid: bigint): string | undefined {
    if (guid === this.player.guid) return "player";
    if (guid === this.pet()) return "pet";
    if (guid === this.target) return "target";
    if (guid === this.mouseover) return "mouseover";
    if (guid === this.focus) return "focus";
    return undefined;
  }

  /** The unit a token names, as far as this client knows it. */
  unit(token: string): UnitState | undefined {
    const guid = this.guidOf(token);
    if (guid === undefined) return undefined;
    return guid === this.player.guid ? this.player : this.resolveUnit?.(guid);
  }
}

export function playerFromCharacter(character: {
  guid: bigint; name: string; race: number; classId: number; gender: number; level: number; zone: number; map: number;
}): PlayerState {
  return {
    guid: character.guid, name: character.name, race: character.race, classId: character.classId,
    gender: character.gender, level: character.level, zone: character.zone, map: character.map,
    health: undefined, maxHealth: undefined, powerType: undefined, power: new Map(), maxPower: new Map(), attackTime: undefined, shapeshiftForm: 0, fields: new Map(),
    money: undefined, xp: undefined, nextLevelXp: undefined, restedXp: undefined,
  };
}

/**
 * An encounter unit change (SMSG_UPDATE_INSTANCE_ENCOUNTER_UNIT, Wow.exe 0x5ed930): 0 engage (at most
 * 16), 1 disengage, 2 a new priority, 7 sort again; the list is sorted by priority, equal ones in the
 * order they came (0x5ed750, 0x5ed590). Answers whether INSTANCE_ENCOUNTER_ENGAGE_UNIT follows.
 */
export function updateEncounter(list: { guid: bigint; priority: number }[], type: number, guid: bigint, priority: number): boolean {
  const at = list.findIndex((each) => each.guid === guid);
  if (type === 0 && at < 0 && list.length < 16) list.push({ guid, priority });
  else if (type === 1 && at >= 0) list.splice(at, 1);
  else if (type === 2 && at >= 0) list[at] = { guid, priority };
  else if (type !== 7) return false;
  const sorted = list.map((each, index) => ({ each, index })).sort((a, b) => a.each.priority - b.each.priority || a.index - b.index).map(({ each }) => each);
  list.splice(0, list.length, ...sorted);
  return true;
}
