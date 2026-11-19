// The world session of one character after CMSG_PLAYER_LOGIN: reads the server's packets into the
// world state and tells the interface (once FrameXML runs) with the events the client fires.
//
// Packets handled so far: login verification, game time, the zone (initial world states), the
// server's time sync (which the client must answer) and the player's own fields from the update
// objects (health, power, level, experience, money).

import { OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { inflateUpdateObject, parseUpdateObject, readPackedGuid, UPDATE_TYPE, type UpdateBlock } from "../net/UpdateObject.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { CharacterSummary, WorldSession } from "../net/WorldSession.ts";
import { WorldState, playerFromCharacter } from "./WorldState.ts";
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

export class WorldClient {
  readonly session: WorldSession;
  readonly world: WorldState;
  /** Where the server put the character (SMSG_LOGIN_VERIFY_WORLD). */
  position: WorldPosition | undefined;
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
  /** Each bag's contents at the last BAG_UPDATE (Inventory.signatures). */
  #bagSignatures: string[] = [];
  /** Client strings by name, once the world interface runs. */
  text: ((name: string) => string | undefined) | undefined;
  /** Language names for chat (Languages.dbc), set once the world tables are loaded. */
  languageName: ((id: number) => string | undefined) | undefined;
  readonly #stop: (() => void)[] = [];
  /** Update objects are applied in arrival order, though compressed ones inflate asynchronously. */
  #updates: Promise<void> = Promise.resolve();
  /** Problems with a packet: logged, and the session goes on. */
  log: (message: string, error?: unknown) => void = () => {};

  constructor(session: WorldSession, character: CharacterSummary) {
    this.session = session;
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
    });
    this.casting = new Casting({
      session, player: { guid: character.guid },
      spell: (id) => this.spells.records.get(id),
      itemSpell: (itemId, spellId) => this.itemCache.get(itemId)?.spells.find((spell) => spell.id === spellId),
      load: (spellIds, itemIds) => Promise.all([this.spells.want(spellIds), ...itemIds.map((id) => this.itemCache.load(id))])
        .then(() => undefined, (error: unknown) => this.log("initial cooldowns", error)),
      emit: (event, ...args) => this.emit(event, ...args),
      now: () => performance.now(),
    });
    this.inventory = new Inventory(this.world);
    this.cursor = new ItemCursor({ session, inventory: this.inventory, emit: (event, ...args) => this.emit(event, ...args) });
    this.items = new Items({ world: this.world, inventory: this.inventory, emit: (event, ...args) => this.emit(event, ...args) });
    this.itemCache = new ItemCache({
      session, emit: (event, ...args) => this.emit(event, ...args),
      // An item's spells, and the spells their texts refer to, for its tooltip.
      described: (template) => {
        void this.spells.want(template.spells.map((spell) => spell.id)).catch((error: unknown) => this.log("item spell records", error));
      },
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
      session.send(OPCODES.MSG_MOVE_TELEPORT_ACK, new PacketWriter().packedGuid(guid).u32(counter).u32(Math.floor(performance.now()) >>> 0).toUint8Array());
    });
    on(OPCODES.SMSG_NEW_WORLD, (reader) => {
      const map = reader.u32();
      this.position = { map, x: reader.f32(), y: reader.f32(), z: reader.f32(), facing: reader.f32() };
      this.world.player.map = map;
      this.emit("PLAYER_LEAVING_WORLD");
      session.send(OPCODES.MSG_MOVE_WORLDPORT_ACK, new Uint8Array(0));
      this.emit("PLAYER_ENTERING_WORLD");
    });
    on(OPCODES.SMSG_DESTROY_OBJECT, (reader) => {
      if (this.world.items.delete(reader.u64())) this.#itemsChanged();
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
      for (const guid of block.guids) if (this.world.items.delete(guid)) this.#itemsChanged();
      return;
    }
    if (block.guid !== player.guid) return this.#applyItem(block);
    if (!block.values) return;
    const values = block.values;
    // A create block sends only the fields that are not zero (Object::BuildValuesUpdate); a values
    // block only the ones that changed.
    const created = block.type === UPDATE_TYPE.create || block.type === UPDATE_TYPE.create2;
    const get = (field: number) => values.get(field) ?? (created ? 0 : undefined);
    if (created) player.fields.clear();
    const statEvents = new Set<string>();
    const equipment: number[] = [];
    let inventoryMoved = false;
    for (const [field, value] of values) {
      if (player.fields.get(field) === value) continue;
      player.fields.set(field, value);
      for (const [from, to, event] of STAT_EVENTS) if (field >= from && field < to) statEvents.add(event);
      if (isVisibleItemEntry(field)) equipment.push(field);
      if (field >= F.PLAYER_FIELD_INV_SLOT_HEAD && field < F.PLAYER_FIELD_KEYRING_SLOT_1) inventoryMoved = true;
    }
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
  emit(event: string, ...args: (string | number | undefined)[]): void {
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
    this.world.player.map = this.position.map;
    return this.position;
  }

  close(): void {
    for (const stop of this.#stop.splice(0)) stop();
  }
}
