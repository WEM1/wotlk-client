// The world session of one character after CMSG_PLAYER_LOGIN: reads the server's packets into the
// world state and tells the interface (once FrameXML runs) with the events the client fires.
//
// Packets handled so far: login verification, game time, the zone (initial world states), the
// server's time sync (which the client must answer) and the player's own fields from the update
// objects (health, power, level, experience, money).

import { combatText } from "./CombatText.ts";
import { Death } from "./Death.ts";
import { Trainer } from "./Trainer.ts";
import { Merchant } from "./Merchant.ts";
import { Quests } from "./Quests.ts";
import { Loot } from "./Loot.ts";
import { itemQualityColor } from "../data/WorldTables.ts";
import { OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { inflateUpdateObject, parseUpdateObject, readPackedGuid, UPDATE_TYPE, type UpdateBlock } from "../net/UpdateObject.ts";
import { opcodeName } from "../net/OpcodeNames.ts";
import { currentPosition, makePath, MOVEMENT_RELAYS, pathFacing, readMonsterMove, splinePath, UNGROUNDED_FLAGS } from "./ObjectMovement.ts";
import { Logout } from "./Logout.ts";
import { CreatureNames, unitView } from "./Units.ts";
import { Melee, type CombatParticipant } from "./Melee.ts";
import { CombatLog } from "./CombatLog.ts";
import { AURA_FLAG, Auras } from "./Auras.ts";
import { Threat } from "./Threat.ts";
import { SpellLog } from "./SpellLog.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { CharacterSummary, WorldSession } from "../net/WorldSession.ts";
import { WorldState, playerFromCharacter, TYPE_ID, type UnitState, type WorldObject } from "./WorldState.ts";
import { Chat } from "./Chat.ts";
import { Spells } from "./Spells.ts";
import { Items, isVisibleItemEntry } from "./Items.ts";
import { ItemCache } from "./ItemCache.ts";
import { Inventory } from "./Inventory.ts";
import { ItemCursor } from "./ItemCursor.ts";
import { equipErrorKey } from "./EquipErrors.ts";
import { Casting } from "./Casting.ts";
import { Channels } from "./Channels.ts";

/** AzerothCore's LoginFailureReason → the client's string for it (GlueStrings.lua CHAR_LOGIN_*). */
export const LOGIN_FAILURE_STRINGS = Object.freeze([
  "CHAR_LOGIN_FAILED", "CHAR_LOGIN_NO_WORLD", "CHAR_LOGIN_DUPLICATE_CHARACTER", "CHAR_LOGIN_NO_INSTANCES",
  "CHAR_LOGIN_DISABLED", "CHAR_LOGIN_NO_CHARACTER", "CHAR_LOGIN_LOCKED_FOR_TRANSFER", "CHAR_LOGIN_LOCKED_BY_BILLING",
  "CHAR_LOGIN_LOCKED_BY_MOBILE_AH",
]);

export class CharacterLoginError extends Error {
  readonly reason: number;

  constructor(reason: number) {
    super(`The worldserver refused the character login (reason ${reason})`);
    this.name = "CharacterLoginError";
    this.reason = reason;
  }
}

/** Update field ranges and the event the interface hears when one changes (stats, armor, damage, ratings). */
/** TYPEID_* (ObjectDefines.h). */
const OBJECT_TYPE = { item: 1, container: 2 } as const;

const STAT_EVENTS: readonly [number, number, string][] = [
  [F.UNIT_FIELD_STAT0, F.UNIT_FIELD_NEGSTAT0 + 5, "UNIT_STATS"],
  [F.UNIT_FIELD_RESISTANCES, F.UNIT_FIELD_RESISTANCEBUFFMODSNEGATIVE + 7, "UNIT_RESISTANCES"],
  [F.UNIT_FIELD_ATTACK_POWER, F.UNIT_FIELD_ATTACK_POWER_MULTIPLIER + 1, "UNIT_ATTACK_POWER"],
  [F.UNIT_FIELD_RANGED_ATTACK_POWER, F.UNIT_FIELD_RANGED_ATTACK_POWER + 3, "UNIT_RANGED_ATTACK_POWER"],
  [F.UNIT_FIELD_MINDAMAGE, F.UNIT_FIELD_MAXOFFHANDDAMAGE + 1, "UNIT_DAMAGE"],
  [F.UNIT_FIELD_MINRANGEDDAMAGE, F.UNIT_FIELD_MAXRANGEDDAMAGE + 1, "UNIT_RANGEDDAMAGE"],
  [F.PLAYER_FIELD_COMBAT_RATING_1, F.PLAYER_FIELD_COMBAT_RATING_1 + 25, "COMBAT_RATING_UPDATE"],
  [F.PLAYER_FIELD_MOD_DAMAGE_DONE_POS, F.PLAYER_FIELD_MOD_HEALING_DONE_POS + 1, "PLAYER_DAMAGE_DONE_MODS"],
  [F.PLAYER_QUEST_LOG_1_1, F.PLAYER_QUEST_LOG_1_1 + 25 * 5, "QUEST_LOG_UPDATE"],
];

/** The client's power type tokens by index (FrameXML's UNIT_MANA & co. events name them). */
const POWER_EVENTS = ["UNIT_MANA", "UNIT_RAGE", "UNIT_FOCUS", "UNIT_ENERGY", "UNIT_HAPPINESS", undefined, "UNIT_RUNIC_POWER"] as const;

/** AzerothCore's ByteBuffer::AppendPackedTime: minute, hour, weekday, day-1, month-1, year-2000. */
export function unpackTime(packed: number): { minute: number; hour: number; weekday: number; day: number; month: number; year: number } {
  return {
    minute: packed & 0x3f,
    hour: (packed >>> 6) & 0x1f,
    weekday: (packed >>> 11) & 0x7,
    day: ((packed >>> 14) & 0x3f) + 1,
    month: ((packed >>> 20) & 0xf) + 1,
    year: ((packed >>> 24) & 0x1f) + 2000,
  };
}

export interface WorldPosition { map: number; x: number; y: number; z: number; facing: number }

/** A GUID as the combat log and UnitGUID write it: 0x and sixteen upper-case hex digits. */
function combatGuid(guid: bigint): string {
  return `0x${guid.toString(16).toUpperCase().padStart(16, "0")}`;
}

export class WorldClient {
  readonly session: WorldSession;
  readonly world: WorldState;
  /** Where the server put the character (SMSG_LOGIN_VERIFY_WORLD). */
  position: WorldPosition | undefined;
  /** Counts the server's placements (login, teleports, a new map): local movement starts again from each. */
  placements = 0;
  /** The server's calendar date at login (SMSG_LOGIN_SETTIMESPEED). */
  date: { weekday: number; day: number; month: number; year: number } | undefined;
  /** The world interface's event function, once it runs (attach). */
  #fire: ((event: string, ...args: (string | number | undefined)[]) => void) | undefined;
  /** Events from before the interface ran (the message of the day comes right after login). */
  readonly #backlog: [string, (string | number | undefined)[]][] = [];
  readonly chat: Chat;
  readonly spells: Spells;
  readonly channels: Channels;
  readonly items: Items;
  readonly itemCache: ItemCache;
  readonly inventory: Inventory;
  readonly cursor: ItemCursor;
  readonly casting: Casting;
  readonly logout: Logout;
  readonly creatures: CreatureNames;
  readonly combatLog = new CombatLog();
  readonly melee: Melee;
  readonly loot: Loot;
  readonly quests: Quests;
  readonly merchant: Merchant;
  readonly trainer: Trainer;
  readonly death: Death;
  readonly auras: Auras;
  /** Each unit's threat list (the threat functions and events). */
  readonly threat: Threat;
  readonly spellLog: SpellLog;
  /** How unit a stands to unit b by their faction templates (2 hostile, 4 neutral, 5 friendly); set once the tables are there. */
  reaction: ((ours: number, theirs: number) => number | undefined) | undefined;
  /** A CVar's value (stopAutoAttackOnTargetChange). */
  cvar: ((name: string) => string | undefined) | undefined;
  /** A map change began (SMSG_TRANSFER_PENDING), and the character arrived (or it was called off). */
  transferring: ((map: number) => void) | undefined;
  arrived: (() => void) | undefined;
  /** A unit swung in melee (the 3D world plays its attack). */
  swung: ((attacker: bigint) => void) | undefined;
  /** A unit, player or object left the client's view (the mouseover lets go of it). */
  forgotten: ((guid: bigint) => void) | undefined;
  /** The mouseover unit's name (and creature data) arrived: its tooltip is built again. */
  mouseoverNamed: (() => void) | undefined;
  readonly #unitViews = new WeakMap<WorldObject, UnitState>();
  /** The character's session ended (SMSG_LOGOUT_COMPLETE, ForceQuit): `quit` leaves the game. */
  onEnded: ((quit: boolean) => void) | undefined;
  /** A pending logout or quit was called off. */
  onLogoutCancelled: (() => void) | undefined;
  /** Each bag's contents at the last BAG_UPDATE (Inventory.signatures). */
  #bagSignatures: string[] = [];
  /** Client strings by name, once the world interface runs. */
  text: ((name: string) => string | undefined) | undefined;
  /** Language names for chat (Languages.dbc), set once the world tables are loaded. */
  languageName: ((id: number) => string | undefined) | undefined;
  readonly #stop: (() => void)[] = [];
  #closed = false;
  /** Update objects are applied in arrival order, though compressed ones inflate asynchronously. */
  #updates: Promise<void> = Promise.resolve();
  /** Problems with a packet: logged, and the session goes on. */
  log: (message: string, error?: unknown) => void = () => {};

  constructor(connection: WorldSession, character: CharacterSummary) {
    this.session = connection;
    // Every part subscribes through this view: close() ends all of their subscriptions.
    const session = connection.scope(this.#stop);
    // A handler that throws loses the rest of its packet; say so instead of failing silently.
    connection.onHandlerError = (opcode, error) => this.log(`handling ${opcodeName(opcode)}`, error);
    this.world = new WorldState(playerFromCharacter(character));
    this.chat = new Chat({
      session, player: { guid: character.guid, name: character.name },
      languageName: (id) => this.languageName?.(id),
      emit: (event, ...args) => this.emit(event, ...args),
      channel: (name) => this.channels.byName(name),
    });
    this.channels = new Channels({
      session, player: { guid: character.guid, name: character.name },
      emit: (event, ...args) => this.emit(event, ...args),
      nameOf: (guid) => this.chat.nameOf(guid),
    });
    this.spells = new Spells({
      session,
      emit: (event, ...args) => this.emit(event, ...args),
      text: (name) => this.text?.(name),
      castSent: (id) => this.casting.sent(id),
      target: () => this.world.target,
      attack: () => this.melee.toggle(),
    });
    this.casting = new Casting({
      session, player: { guid: character.guid },
      spell: (id) => this.spells.records.get(id),
      itemSpell: (itemId, spellId) => this.itemCache.get(itemId)?.spells.find((spell) => spell.id === spellId),
      load: (spellIds, itemIds) => Promise.all([this.spells.want(spellIds), ...itemIds.map((id) => this.itemCache.load(id))])
        .then(() => undefined, (error: unknown) => this.log("initial cooldowns", error)),
      emit: (event, ...args) => this.emit(event, ...args),
      now: () => performance.now(),
      target: () => this.world.target,
      want: (ids) => this.spells.want(ids),
      logCast: (event, caster, target, spellId) => this.spellLog.entry(event, caster, target ?? 0n, spellId, (base) => base),
    });
    this.logout = new Logout({
      session, emit: (event, ...args) => this.emit(event, ...args), text: (name) => this.text?.(name),
      ended: (quit) => this.onEnded?.(quit),
      cancelled: () => this.onLogoutCancelled?.(),
    });
    this.creatures = new CreatureNames(session);
    this.creatures.onName = (entry) => {
      const target = this.world.target === undefined ? undefined : this.world.objects.get(this.world.target);
      if (target?.fields.get(3) === entry) this.emit("UNIT_NAME_UPDATE", "target");
      this.quests.namesArrived();
      const mouseover = this.world.mouseover === undefined ? undefined : this.world.objects.get(this.world.mouseover);
      if (mouseover?.fields.get(3) === entry) {
        this.emit("UNIT_NAME_UPDATE", "mouseover");
        this.mouseoverNamed?.();
      }
    };
    this.world.resolveUnit = (guid) => {
      const object = this.world.objects.get(guid);
      if (!object || (object.type !== TYPE_ID.unit && object.type !== TYPE_ID.player)) return undefined;
      const name = object.type === TYPE_ID.player ? this.chat.nameOf(guid) ?? "" : this.creatures.get(object.fields.get(3) ?? 0, guid)?.name ?? "";
      const view = unitView(object, name, this.#unitViews.get(object));
      this.#unitViews.set(object, view);
      return view;
    };
    this.melee = new Melee({
      session, player: character.guid,
      target: () => this.world.target,
      participant: (guid) => this.#participant(guid),
      token: (guid) => (guid === this.world.player.guid ? "player" : guid === this.world.target ? "target" : undefined),
      emit: (event, ...args) => this.emit(event, ...args.map((arg) => (typeof arg === "boolean" ? (arg ? 1 : undefined) : arg))),
      text: (name) => this.text?.(name),
      sheath: () => (this.world.player.fields.get(F.UNIT_FIELD_BYTES_2) ?? 0) & 0xff,
      log: (event, source, dest, params) => this.combatLog.add({
        timestamp: Date.now() / 1000, event, params,
        source: { guid: combatGuid(source.guid), name: source.name, flags: source.flags },
        dest: { guid: combatGuid(dest.guid), name: dest.name, flags: dest.flags },
      }),
    });
    this.threat = new Threat({
      session,
      held: (guid) => guid === this.world.player.guid || this.world.objects.has(guid),
      // Melee range as the client measures it for the percent to pull (0x4f5f40): max(reach + reach + 4/3, 5).
      inMelee: (a, b) => {
        const unit = (guid: bigint) => (guid === this.world.player.guid ? { fields: this.world.player.fields, at: this.position } : (() => { const object = this.world.objects.get(guid); return object && { fields: object.fields, at: object.position }; })());
        const [x, y] = [unit(a), unit(b)];
        if (!x?.at || !y?.at) return false;
        const reach = (fields: Map<number, number>) => new Float32Array(Uint32Array.of(fields.get(F.UNIT_FIELD_COMBATREACH) ?? 0).buffer)[0]!;
        const range = Math.max(reach(x.fields) + reach(y.fields) + 4 / 3, 5);
        return (x.at.x - y.at.x) ** 2 + (x.at.y - y.at.y) ** 2 + (x.at.z - y.at.z) ** 2 <= range * range;
      },
    });
    this.auras = new Auras({
      session, now: () => performance.now(),
      changed: (guid) => {
        if (guid === this.world.player.guid) this.emit("UNIT_AURA", "player");
        for (const token of this.#tokensOf(guid)) this.emit("UNIT_AURA", token);
      },
      want: (ids) => { void this.spells.want(ids).catch((error: unknown) => this.log("aura spell records", error)); },
      logged: (event, aura, unit, stacks) => {
        const auraType = aura.flags & AURA_FLAG.positive ? "BUFF" : "DEBUFF";
        this.spellLog.entry(event, aura.caster, unit, aura.spellId, (base) => (stacks === undefined ? [...base, auraType] : [...base, auraType, stacks]));
      },
    });
    this.spellLog = new SpellLog({
      session, participant: (guid) => this.#participant(guid),
      spell: (id) => {
        const record = this.spells.records.get(id);
        return record && { name: record.name, school: record.school };
      },
      want: (ids) => this.spells.want(ids),
      log: (timestamp, event, source, dest, params) => this.combatLog.add({
        timestamp, event, params,
        source: { guid: combatGuid(source.guid), name: source.name, flags: source.flags },
        dest: { guid: combatGuid(dest.guid), name: dest.name, flags: dest.flags },
      }),
    });
    this.inventory = new Inventory(this.world);
    this.cursor = new ItemCursor({ session, inventory: this.inventory, emit: (event, ...args) => this.emit(event, ...args) });
    this.items = new Items({ world: this.world, inventory: this.inventory, emit: (event, ...args) => this.emit(event, ...args) });
    this.itemCache = new ItemCache({
      session, emit: (event, ...args) => this.emit(event, ...args),
      // An item's spells, and the spells their texts refer to, for its tooltip.
      described: (template) => {
        this.quests.namesArrived();
        void this.spells.want(template.spells.map((spell) => spell.id)).catch((error: unknown) => this.log("item spell records", error));
      },
    });
    this.loot = new Loot({
      session, emit: (event, ...args) => this.emit(event, ...args), text: (name) => this.text?.(name),
      item: (entry) => {
        const template = this.itemCache.get(entry);
        if (!template) return undefined;
        const icon = this.items.records.get(entry)?.icon ?? "";
        const link = `${itemQualityColor(template.quality).hex}|Hitem:${entry}:0:0:0:0:0:0:0:${this.world.player.level}|h[${template.name}]|h|r`;
        return { name: template.name, quality: template.quality, icon, link };
      },
      load: async (entries) => {
        await Promise.all([this.items.want(entries), ...entries.map((entry) => this.itemCache.load(entry))]);
      },
      chat: (type, text) => this.chat.local(type, text),
      player: () => this.world.player.guid,
      log: (message, error) => this.log(message, error),
    });
    this.quests = new Quests({
      session, emit: (event, ...args) => this.emit(event, ...args), text: (name) => this.text?.(name),
      playerFields: () => this.world.player.fields,
      npcGender: (guid) => ((this.world.objects.get(guid)?.fields.get(F.UNIT_FIELD_BYTES_0) ?? 0) >>> 16) & 0xff,
      setNpc: (guid) => { this.world.npc = guid; if (guid !== undefined) this.world.resolveUnit?.(guid); },
      creatureName: (entry) => this.creatures.get(entry, 0n)?.name,
      itemName: (entry) => this.itemCache.get(entry)?.name,
      itemCount: (entry) => this.inventory.count(entry),
      log: (message, error) => this.log(message, error),
    });
    this.merchant = new Merchant({
      session, emit: (event, ...args) => this.emit(event, ...args), text: (name) => this.text?.(name),
      playerFields: () => this.world.player.fields,
      npcFlags: (guid) => this.world.objects.get(guid)?.fields.get(F.UNIT_NPC_FLAGS) ?? 0,
      setNpc: (guid) => { this.world.npc = guid; },
      load: async (items) => {
        await Promise.all([this.items.want(items), ...items.map((item) => this.itemCache.load(item))]);
      },
      log: (message, error) => this.log(message, error),
    });
    this.trainer = new Trainer({
      session, emit: (event, ...args) => this.emit(event, ...args),
      setNpc: (guid) => { this.world.npc = guid; },
      load: (spells) => this.spells.want(spells),
      spell: (id) => this.spells.records.get(id),
      log: (message, error) => this.log(message, error),
    });
    // The floating combat text: what the combat log says happened to the player.
    this.combatLog.onEntry = (entry) => {
      const text = combatText(entry, (guid) => guid === combatGuid(this.world.player.guid));
      if (text) this.emit("COMBAT_TEXT_UPDATE", ...text);
      if (entry.event === "SWING_DAMAGE" || entry.event === "SWING_MISSED") {
        try { this.swung?.(BigInt(entry.source.guid)); } catch { /* not a GUID */ }
      }
    };
    this.death = new Death({
      session, emit: (event, ...args) => this.emit(event, ...args),
      playerGuid: () => this.world.player.guid, playerFields: () => this.world.player.fields, playerHealth: () => this.world.player.health,
      objects: () => this.world.objects.values(), position: () => this.position, now: () => performance.now(),
    });
    // Items on the action bars need their icons too (after Spells has read the buttons).
    this.#stop.push(session.on(OPCODES.SMSG_ACTION_BUTTONS, () => {
      void this.items.want(this.spells.itemActions()).catch((error: unknown) => this.log("item records", error));
      for (const entry of this.spells.itemActions()) this.itemCache.get(entry);
    }));
    const on = (opcode: number, handler: (reader: PacketReader) => void) =>
      this.#stop.push(session.on(opcode, (packet) => handler(new PacketReader(packet.payload))));

    on(OPCODES.SMSG_LOGIN_SETTIMESPEED, (reader) => {
      const time = unpackTime(reader.u32());
      const speed = reader.f32();
      this.date = { weekday: time.weekday, day: time.day, month: time.month, year: time.year };
      this.world.date = this.date;
      this.world.setGameTime(time.hour * 60 + time.minute, speed);
    });
    on(OPCODES.SMSG_INIT_WORLD_STATES, (reader) => {
      this.world.player.map = reader.u32();
      const zone = reader.u32();
      const changed = zone !== this.world.player.zone;
      this.world.player.zone = zone;
      if (changed) this.emit("ZONE_CHANGED_NEW_AREA");
    });
    this.#stop.push(session.on(OPCODES.SMSG_UPDATE_OBJECT, (packet) => this.#queueUpdate(Promise.resolve(packet.payload))));
    this.#stop.push(session.on(OPCODES.SMSG_COMPRESSED_UPDATE_OBJECT, (packet) => this.#queueUpdate(inflateUpdateObject(packet.payload))));
    on(OPCODES.SMSG_BINDPOINTUPDATE, (reader) => {
      reader.f32(); reader.f32(); reader.f32();
      this.world.home = { map: reader.u32(), area: reader.u32() };
    });
    // A refused item move: the client's red error line for the result (EquipErrors.ts); a level
    // requirement fills the line's %d.
    on(OPCODES.SMSG_INVENTORY_CHANGE_FAILURE, (reader) => {
      const result = reader.u8();
      if (result === 0) return;
      reader.u64(); reader.u64(); reader.u8();
      const level = result === 1 || result === 87 ? reader.u32() : undefined;
      const key = equipErrorKey(result);
      const pattern = key ? this.text?.(key) : undefined;
      if (pattern) this.emit("UI_ERROR_MESSAGE", level === undefined ? pattern : pattern.replace(/%(?:\d\$)?d/, String(level)));
    });
    // Teleports. Near (the same map): MSG_MOVE_TELEPORT_ACK carries the movement counter and the new
    // position; the client answers with the counter (AzerothCore Player::SendTeleportAckPacket,
    // HandleMoveTeleportAck: packed GUID, counter, time). Far: SMSG_NEW_WORLD names the map and position;
    // the client answers MSG_MOVE_WORLDPORT_ACK once it has loaded, and the server sends the world anew.
    on(OPCODES.MSG_MOVE_TELEPORT_ACK, (reader) => {
      const guid = readPackedGuid(reader);
      const counter = reader.u32();
      reader.u32(); reader.u16(); reader.u32(); // movement flags, flags2, time
      const [x, y, z, facing] = [reader.f32(), reader.f32(), reader.f32(), reader.f32()];
      if (this.position) this.position = { ...this.position, x, y, z, facing };
      this.placements++;
      session.send(OPCODES.MSG_MOVE_TELEPORT_ACK, new PacketWriter().packedGuid(guid).u32(counter).u32(Math.floor(performance.now()) >>> 0).toUint8Array());
    });
    // A map change is announced first (SMSG_TRANSFER_PENDING: the map u32, then a transport's entry
    // and map when on one): the loading screen rises; SMSG_TRANSFER_ABORTED takes it down.
    on(OPCODES.SMSG_TRANSFER_PENDING, (reader) => this.transferring?.(reader.u32()));
    on(OPCODES.SMSG_TRANSFER_ABORTED, () => this.arrived?.());
    on(OPCODES.SMSG_NEW_WORLD, (reader) => {
      const map = reader.u32();
      this.position = { map, x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32() };
      this.placements++;
      this.world.player.map = map;
      this.emit("PLAYER_LEAVING_WORLD");
      session.send(OPCODES.MSG_MOVE_WORLDPORT_ACK, new Uint8Array(0));
      this.emit("PLAYER_ENTERING_WORLD");
      this.arrived?.();
    });
    on(OPCODES.SMSG_DESTROY_OBJECT, (reader) => {
      const guid = reader.u64();
      if (this.world.items.delete(guid)) this.#itemsChanged();
      this.world.objects.delete(guid);
      this.auras.forget(guid);
      this.threat.forget(guid);
      this.melee.forget(guid);
      if (guid === this.world.target) this.select(undefined);
      this.forgotten?.(guid);
    });
    // Others' movement: a player's own MSG_MOVE_* relayed (packed GUID, MovementInfo), and a creature's
    // path (SMSG_MONSTER_MOVE), followed through its points from where it is over its time.
    for (const opcode of MOVEMENT_RELAYS) {
      on(opcode, (reader) => {
        const object = this.world.objects.get(readPackedGuid(reader));
        if (!object) return;
        object.moveFlags = reader.u32();
        reader.u16(); reader.u32(); // flags2, time
        object.position = { x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32() };
        object.movedAt = performance.now();
        object.path = undefined;
      });
    }
    on(OPCODES.SMSG_MONSTER_MOVE, (reader) => {
      const move = readMonsterMove(reader);
      const object = move && this.world.objects.get(move.guid);
      if (!move || !object) return;
      const now = performance.now();
      const from = currentPosition(object, now) ?? move.start;
      const facing = (object.path && now < object.path.start + object.path.duration ? pathFacing(object.path, now) : undefined) ?? object.position?.facing ?? 0;
      object.position = { ...from, facing: move.facing ?? facing };
      object.path = move.end && move.duration > 0 ? makePath(from, move.points, move.smooth, now, move.duration, move.facing, move.flying) : undefined;
      if (move.end && move.duration <= 0) object.position = { ...move.end, facing: object.position.facing };
      // Once there it keeps the facing it arrived with (or the one the move names).
      if (object.path) object.position.facing = pathFacing(object.path, now + move.duration) ?? object.position.facing;
    });
    // The server measures the client's clock with these; an unanswered request is a desync.
    on(OPCODES.SMSG_TIME_SYNC_REQ, (reader) => {
      const counter = reader.u32();
      session.send(OPCODES.CMSG_TIME_SYNC_RESP, new PacketWriter().u32(counter).u32(Math.floor(performance.now()) >>> 0).toUint8Array());
    });
  }

  #queueUpdate(payload: Promise<Uint8Array>): void {
    this.#updates = this.#updates.then(async () => {
      for (const block of parseUpdateObject(await payload)) this.#apply(block);
    }).catch((error: unknown) => this.log("update object", error));
  }

  #apply(block: UpdateBlock): void {
    const player = this.world.player;
    if (block.guids) {
      // Objects gone out of range: the player's own items never are, but a traded or destroyed one is.
      for (const guid of block.guids) {
        if (this.world.items.delete(guid)) this.#itemsChanged();
        this.world.objects.delete(guid);
        this.auras.forget(guid);
        this.threat.forget(guid);
        this.melee.forget(guid);
        if (guid === this.world.target) this.select(undefined);
        this.forgotten?.(guid);
      }
      return;
    }
    if (block.guid !== player.guid) {
      const known = this.world.objects.get(block.guid);
      // Corpses too: a ghost finds its own by it (Death.ts); the renderer leaves them out. Dynamic
      // objects (a spell's area on the ground) for their visuals (SpellVisuals.ts).
      const isObject = block.objectType === TYPE_ID.unit || block.objectType === TYPE_ID.player || block.objectType === TYPE_ID.gameObject || block.objectType === TYPE_ID.corpse
        || block.objectType === TYPE_ID.dynamicObject;
      return known || isObject ? this.#applyObject(block, known) : this.#applyItem(block);
    }
    if (!block.values) return;
    const values = block.values;
    // A create block sends only the fields that are not zero (Object::BuildValuesUpdate); a values
    // block only the ones that changed.
    const created = block.type === UPDATE_TYPE.create || block.type === UPDATE_TYPE.create2;
    const get = (field: number) => values.get(field) ?? (created ? 0 : undefined);
    if (created) player.fields.clear();
    const statEvents = new Set<string>();
    let questLogMoved = false;
    const equipment: number[] = [];
    let inventoryMoved = false;
    for (const [field, value] of values) {
      if (player.fields.get(field) === value) continue;
      // UNIT_FLAG_IN_COMBAT (0x80000): the player entered or left combat (PLAYER_REGEN_*).
      if (field === F.UNIT_FIELD_FLAGS && !created) {
        const was = ((player.fields.get(field) ?? 0) & 0x80000) !== 0, is = (value & 0x80000) !== 0;
        if (was !== is) queueMicrotask(() => this.emit(is ? "PLAYER_REGEN_DISABLED" : "PLAYER_REGEN_ENABLED"));
      }
      player.fields.set(field, value);
      for (const [from, to, event] of STAT_EVENTS) if (field >= from && field < to) statEvents.add(event);
      if (isVisibleItemEntry(field)) equipment.push(field);
      if (field >= F.PLAYER_FIELD_INV_SLOT_HEAD && field < F.PLAYER_FIELD_KEYRING_SLOT_1) inventoryMoved = true;
      if (field >= F.PLAYER_QUEST_LOG_1_1 && field < F.PLAYER_QUEST_LOG_1_1 + 25 * 5) questLogMoved = true;
    }
    if (questLogMoved) queueMicrotask(() => this.quests.logChanged());
    if (created || values.has(F.UNIT_FIELD_HEALTH) || values.has(F.PLAYER_FLAGS)) queueMicrotask(() => this.death.update());
    const events = new Set<string>();
    const set = <K extends keyof typeof player>(key: K, value: (typeof player)[K] | undefined, event: string) => {
      if (value === undefined || player[key] === value) return;
      player[key] = value;
      events.add(event);
    };
    set("health", get(F.UNIT_FIELD_HEALTH), "UNIT_HEALTH");
    set("maxHealth", get(F.UNIT_FIELD_MAXHEALTH), "UNIT_MAXHEALTH");
    set("level", get(F.UNIT_FIELD_LEVEL), "UNIT_LEVEL");
    const bytes0 = get(F.UNIT_FIELD_BYTES_0);
    // UNIT_FIELD_BYTES_0: race, class, gender, power type.
    if (bytes0 !== undefined) set("powerType", (bytes0 >>> 24) & 0xff, "UNIT_DISPLAYPOWER");
    for (let type = 0; type < 7; type++) {
      const current = get(F.UNIT_FIELD_POWER1 + type);
      const maximum = get(F.UNIT_FIELD_MAXPOWER1 + type);
      const event = POWER_EVENTS[type];
      if (current !== undefined && player.power.get(type) !== current) {
        player.power.set(type, current);
        if (event) events.add(event);
      }
      if (maximum !== undefined && player.maxPower.get(type) !== maximum) {
        player.maxPower.set(type, maximum);
        if (event) events.add(event.replace("UNIT_", "UNIT_MAX"));
      }
    }
    const mainHand = get(F.UNIT_FIELD_BASEATTACKTIME);
    const offHand = get(F.UNIT_FIELD_BASEATTACKTIME + 1);
    if (mainHand !== undefined || offHand !== undefined) {
      player.attackTime = [mainHand ?? player.attackTime?.[0] ?? 0, offHand ?? player.attackTime?.[1] ?? 0];
      events.add("UNIT_ATTACK_SPEED");
    }
    const bytes2 = get(F.UNIT_FIELD_BYTES_2);
    if (bytes2 !== undefined && ((bytes2 >>> 24) & 0xff) !== player.shapeshiftForm) {
      player.shapeshiftForm = (bytes2 >>> 24) & 0xff;
      events.add("UPDATE_SHAPESHIFT_FORM");
      events.add("UPDATE_BONUS_ACTIONBAR");
    }
    set("xp", get(F.PLAYER_XP), "PLAYER_XP_UPDATE");
    set("nextLevelXp", get(F.PLAYER_NEXT_LEVEL_XP), "PLAYER_XP_UPDATE");
    set("restedXp", get(F.PLAYER_REST_STATE_EXPERIENCE), "UPDATE_EXHAUSTION");
    set("money", get(F.PLAYER_FIELD_COINAGE), "PLAYER_MONEY");
    for (const event of statEvents) events.add(event);
    // The pet (UNIT_FIELD_SUMMON / _CHARM): UNIT_PET("player") whenever it changes, and when the player
    // object is created, as the client's pet setter fires it on each change (benilla-wotlk set_pet_tail,
    // 0x5d6a2f). FrameXML hides the character window's pet tab on it when there is nothing to show.
    // That the native client fires it at login is not checked yet.
    const petFields = [F.UNIT_FIELD_SUMMON, F.UNIT_FIELD_SUMMON + 1, F.UNIT_FIELD_CHARM, F.UNIT_FIELD_CHARM + 1];
    if (created || petFields.some((field) => values.has(field))) this.emit("UNIT_PET", "player");
    // An equipment slot changed: PLAYER_EQUIPMENT_CHANGED(slot, hasItem), and the slot's item is looked up.
    for (const field of equipment) {
      const slot = (field - F.PLAYER_VISIBLE_ITEM_1_ENTRYID) / 2 + 1;
      this.emit("PLAYER_EQUIPMENT_CHANGED", slot, player.fields.get(field) ? 1 : undefined);
    }
    if (inventoryMoved) this.#itemsChanged();
    if (equipment.length > 0) {
      events.add("UNIT_INVENTORY_CHANGED");
      void this.items.want().catch((error: unknown) => this.log("item records", error));
      // The server's descriptions (names, quality, tooltips), asked for once per item as the client does.
      for (const field of equipment) { const entry = player.fields.get(field); if (entry) this.itemCache.get(entry); }
    }
    for (const event of events) {
      // Unit events name the unit; the player-only ones have no argument.
      if (event.startsWith("UNIT_")) this.emit(event, "player");
      else this.emit(event);
    }
  }

  /** Item and container objects (TYPEID_ITEM 1, TYPEID_CONTAINER 2): the fields the item tooltips read. */
  /**
   * A unit as the combat log names it: its name and flags (Constants.lua COMBATLOG_OBJECT_*): mine
   * 0x1 or outsider 0x8; friendly 0x10, neutral 0x20 or hostile 0x40 towards the player; player
   * controlled 0x100 or NPC 0x200; player 0x400 or NPC 0x800; the target 0x10000.
   */
  #participant(guid: bigint): CombatParticipant {
    // No unit (a cast at the ground or at nothing): GUID 0, no name, COMBATLOG_OBJECT_NONE.
    if (guid === 0n) return { guid, name: undefined, flags: 0x80000000 };
    const player = this.world.player;
    if (guid === player.guid) return { guid, name: player.name, flags: 0x1 | 0x10 | 0x100 | 0x400 | (this.world.target === guid ? 0x10000 : 0) };
    const unit = this.world.resolveUnit?.(guid);
    const object = this.world.objects.get(guid);
    const isPlayer = object?.type === TYPE_ID.player;
    const r = object ? this.reaction?.(player.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0, object.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0) : undefined;
    const reactionFlag = r === undefined ? 0x20 : r <= 3 ? 0x40 : r === 4 ? 0x20 : 0x10;
    const flags = 0x8 | reactionFlag | (isPlayer ? 0x100 | 0x400 : 0x200 | 0x800) | (this.world.target === guid ? 0x10000 : 0);
    return { guid, name: unit?.name || undefined, flags };
  }

  /**
   * Selects a unit (or nothing): CMSG_SET_SELECTION (GUID u64, 0 for none) and PLAYER_TARGET_CHANGED,
   * as the engine does when the player clicks a unit or presses Escape.
   */
  /**
   * A right click on a unit in the world: a dead unit the player may loot opens its loot
   * (UNIT_DYNFLAG_LOOTABLE 0x1); a living one is selected, and attacked when the player can attack it.
   */
  interact(guid: bigint, canAttack: boolean): void {
    const object = this.world.objects.get(guid);
    if (!object || (object.type !== TYPE_ID.unit && object.type !== TYPE_ID.player)) return;
    const dead = object.fields.get(F.UNIT_FIELD_HEALTH) === 0;
    if (dead) {
      if ((object.fields.get(F.UNIT_DYNAMIC_FLAGS) ?? 0) & 0x1) this.loot.open(guid);
      return;
    }
    this.select(guid);
    if (canAttack) this.melee.attack(guid);
    else {
      // Gossip first (its options lead on to the vendor and the rest), then quests, then a vendor's list.
      const npcFlags = object.fields.get(F.UNIT_NPC_FLAGS) ?? 0;
      if (npcFlags & 0x3) this.quests.talkTo(guid, npcFlags);
      else if (npcFlags & 0x80) this.merchant.list(guid);
      else if (npcFlags & 0x10) this.trainer.list(guid);
    }
  }

  select(guid: bigint | undefined): void {
    // As Wow.exe 0x524bf0: the target before becomes the last target; a unit the player can attack
    // becomes the last enemy, one it can assist the last friend. Changing targets during the auto
    // attack carries the attack to the new one unless stopAutoAttackOnTargetChange is set.
    if (guid === this.world.target) return;
    const before = this.world.target;
    if (before !== undefined) this.world.lastTarget = before;
    if (guid !== undefined) {
      const stance = this.#stance(guid);
      if (stance === "enemy") this.world.lastEnemy = guid;
      else if (stance === "friend") this.world.lastFriend = guid;
    }
    const attacking = this.melee.attacking !== undefined;
    this.world.target = guid;
    this.session.send(OPCODES.CMSG_SET_SELECTION, new PacketWriter().u64(guid ?? 0n).toUint8Array());
    if (guid !== undefined) this.world.resolveUnit?.(guid); // asks for the name now
    this.emit("PLAYER_TARGET_CHANGED");
    if (guid !== undefined && attacking) {
      if (this.cvar?.("stopAutoAttackOnTargetChange") === "1") this.melee.stop();
      else if (this.#stance(guid) === "enemy") this.melee.attack(guid);
    }
  }

  /** The focus (FocusUnit, ClearFocus; Wow.exe 0x51ff20): client side only, PLAYER_FOCUS_CHANGED on a change. */
  setFocus(guid: bigint | undefined): void {
    if (guid === this.world.focus) return;
    this.world.focus = guid;
    if (guid !== undefined) this.world.resolveUnit?.(guid);
    this.emit("PLAYER_FOCUS_CHANGED");
  }

  /** The tokens other than "player" that name a unit now: target, focus. */
  #tokensOf(guid: bigint): string[] {
    const tokens: string[] = [];
    if (guid === this.world.target) tokens.push("target");
    if (guid === this.world.focus) tokens.push("focus");
    return tokens;
  }

  /** Whether the player can attack a unit (CanAttack, 0x729740) or assist it (0x7293d0), by the factions' reaction. */
  #stance(guid: bigint): "enemy" | "friend" | undefined {
    const object = this.world.objects.get(guid);
    if (!object || (object.type !== TYPE_ID.unit && object.type !== TYPE_ID.player)) return undefined;
    const r = this.reaction?.(object.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0, this.world.player.fields.get(F.UNIT_FIELD_FACTIONTEMPLATE) ?? 0);
    if (r === undefined) return undefined;
    if (r >= 5) return "friend";
    return object.type === TYPE_ID.player && r === 4 ? undefined : "enemy";
  }

  /** A unit, player or game object: its fields and where it is. */
  #applyObject(block: UpdateBlock, known: WorldObject | undefined): void {
    const created = block.type === UPDATE_TYPE.create || block.type === UPDATE_TYPE.create2;
    let object = known;
    if (!object || created) {
      object = { guid: block.guid, type: block.objectType ?? known?.type ?? 0, fields: new Map(), position: undefined, path: undefined };
      this.world.objects.set(block.guid, object);
    }
    // A quest giver coming into view is asked for its status (the marker over its head).
    if (created && ((block.values?.get(F.UNIT_NPC_FLAGS) ?? 0) & 0x2)) {
      this.session.send(OPCODES.CMSG_QUESTGIVER_STATUS_QUERY, new PacketWriter().u64(block.guid).toUint8Array());
    }
    if (block.values) {
      const changed = new Set<number>();
      for (const [field, value] of block.values) {
        if (object.fields.get(field) !== value) changed.add(field);
        object.fields.set(field, value);
      }
      // The target's and the focus's changes reach their frames, as the engine's unit events do (one
      // event for each token naming the unit).
      for (const token of created ? [] : this.#tokensOf(block.guid)) {
        if (changed.has(F.UNIT_FIELD_HEALTH)) this.emit("UNIT_HEALTH", token);
        if (changed.has(F.UNIT_FIELD_MAXHEALTH)) this.emit("UNIT_MAXHEALTH", token);
        if (changed.has(F.UNIT_FIELD_LEVEL)) this.emit("UNIT_LEVEL", token);
        if (changed.has(F.UNIT_FIELD_FACTIONTEMPLATE)) this.emit("UNIT_FACTION", token);
        for (let i = 0; i < 7; i++) {
          const event = POWER_EVENTS[i];
          if (event && (changed.has(F.UNIT_FIELD_POWER1 + i) || changed.has(F.UNIT_FIELD_MAXPOWER1 + i))) {
            this.emit(event, token);
            this.emit(`UNIT_MAX${event.slice(5)}`, token);
          }
        }
        if (changed.has(F.UNIT_FIELD_DISPLAYID)) this.emit("UNIT_MODEL_CHANGED", token);
      }
    }
    if (block.position) {
      const { flags, spline, ...position } = block.position;
      object.position = position;
      object.path = spline ? splinePath(spline, performance.now()) : undefined;
      if (flags !== undefined) object.ungrounded = (flags & UNGROUNDED_FLAGS) !== 0;
    }
  }

  #applyItem(block: UpdateBlock): void {
    if (!block.values) return;
    const created = block.type === UPDATE_TYPE.create || block.type === UPDATE_TYPE.create2;
    if (created && block.objectType !== OBJECT_TYPE.item && block.objectType !== OBJECT_TYPE.container) return;
    const fields = created ? new Map<number, number>() : this.world.items.get(block.guid);
    if (!fields) return;
    for (const [field, value] of block.values) fields.set(field, value);
    this.world.items.set(block.guid, fields);
    this.#itemsChanged();
  }

  #itemEventQueued = false;
  /** One UNIT_INVENTORY_CHANGED for all item changes of a frame. */
  #itemsChanged(): void {
    if (this.#itemEventQueued) return;
    this.#itemEventQueued = true;
    queueMicrotask(() => {
      this.#itemEventQueued = false;
      this.emit("UNIT_INVENTORY_CHANGED", "player");
      this.#bagsChanged();
    });
  }

  /** BAG_UPDATE(bag) for each bag whose contents changed; the items in them are looked up. */
  #bagsChanged(): void {
    const now = this.inventory.signatures();
    const entries: number[] = [];
    now.forEach((signature, bag) => {
      if (signature === this.#bagSignatures[bag]) return;
      this.emit("BAG_UPDATE", bag);
      for (let slot = 1; slot <= this.inventory.bagSize(bag); slot++) {
        const entry = this.inventory.bagItem(bag, slot)?.entry;
        if (entry) entries.push(entry);
      }
      const own = this.inventory.bag(bag)?.entry;
      if (own) entries.push(own);
    });
    this.#bagSignatures = now;
    if (entries.length === 0) return;
    void this.items.want(entries).catch((error: unknown) => this.log("item records", error));
    for (const entry of entries) this.itemCache.get(entry);
  }

  /** Tells the interface, or holds the event until it runs. */
  /** Once a frame: the threat events owed, for each token naming their unit (the client's 0x6143f0). */
  frame(): void {
    this.melee.frame(performance.now());
    for (const [guid, event] of this.threat.drain()) {
      for (const token of ["player", "target", "mouseover"] as const) {
        if (this.world.guidOf(token) === guid) this.emit(event, token);
      }
    }
  }

  emit(event: string, ...args: (string | number | undefined)[]): void {
    if (this.#closed) return;
    if (this.#fire) this.#fire(event, ...args);
    else this.#backlog.push([event, args]);
  }

  /** The world interface runs: held events reach it now, in order, and later ones directly. */
  attach(fire: (event: string, ...args: (string | number | undefined)[]) => void): void {
    this.#fire = fire;
    for (const [event, args] of this.#backlog.splice(0)) fire(event, ...args);
  }

  /** CMSG_PLAYER_LOGIN; resolves when the server has placed the character in the world. */
  async login(guid: bigint): Promise<WorldPosition> {
    const verified = this.session.waitFor(OPCODES.SMSG_LOGIN_VERIFY_WORLD);
    const failed = this.session.waitFor(OPCODES.SMSG_CHARACTER_LOGIN_FAILED);
    this.session.send(OPCODES.CMSG_PLAYER_LOGIN, new PacketWriter().u64(guid).toUint8Array());
    const first = await Promise.race([verified.then((packet) => ({ packet, ok: true })), failed.then((packet) => ({ packet, ok: false }))]);
    // The other wait stays pending until the session ends; it must not count as an unhandled rejection.
    verified.catch(() => undefined);
    failed.catch(() => undefined);
    if (!first.ok) throw new CharacterLoginError(first.packet.payload[0] ?? 0);
    const reader = new PacketReader(first.packet.payload);
    this.position = { map: reader.u32(), x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32() };
    this.placements++;
    this.world.player.map = this.position.map;
    return this.position;
  }

  /** The character's session is over for this client: no packet reaches it, no event leaves it. */
  close(): void {
    for (const stop of this.#stop.splice(0)) stop();
    this.#fire = undefined;
    this.#closed = true;
    this.#backlog.length = 0;
  }
}
