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
}

/** UNIT_FIELD_TARGET (OBJECT_END + 0x0C), the GUID a unit has selected. */
const UNIT_FIELD_TARGET = 0x12;

export class WorldState {
  /** Units, other players and game objects in range, by GUID. */
  readonly objects = new Map<bigint, WorldObject>();
  /** The selected unit (CMSG_SET_SELECTION), if any. */
  target: bigint | undefined;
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
   * "focustarget"). Not built: vehicle, pet, party, raid and arena tokens, names.
   */
  guidOf(token: string): bigint | undefined {
    const lower = token.toLowerCase();
    const base = /^(player|target|mouseover|focus|questnpc|npc|none)/.exec(lower)?.[1];
    if (!base) return undefined;
    let guid: bigint | undefined;
    if (base === "player") guid = this.player.guid;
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
