// Game objects the player uses: what the client knows of them (the server's template answer) and what a
// right click on one does (CGGameObject_C::OnRightClick, Wow.exe 0x711140).
//
// - Templates: CMSG_GAMEOBJECT_QUERY (entry u32, GUID u64) → SMSG_GAMEOBJECT_QUERY_RESPONSE: entry u32
//   (high bit: unknown), then as GameObjectStats_C::Unpack (0x98d750) reads it: type u32, display id
//   u32, four names, icon name, cast bar caption, close text, 24 u32 data values, scale f32, six quest
//   items u32.
// - A template's data values are its properties; CGameObjectDef::GetPropNum (0x746190) finds the slot of
//   a property number in the type's list. Only the chest's list is here (type 3: 4 lock, 31 level,
//   62 not in combat), the type this client uses objects of so far.
// - Fields (AzerothCore UpdateFields.h): GAMEOBJECT_FLAGS 0x9, GAMEOBJECT_DYNAMIC 0xe (low 16 bits),
//   GAMEOBJECT_FACTION 0xf, GAMEOBJECT_LEVEL 0x10, GAMEOBJECT_BYTES_1 0x11 (byte 0 the state).
//
// A right click (0x711140): CanUse (0x7112a0) or nothing; CloseLoot; then UseObject (0x70f680): CanUseNow
// (0x711470), Use (0x7116c0), CMSG_GAMEOBJ_REPORT_USE. Use reads the lock (IsLocked 0x70f160): a lock the
// player's open-lock spells (effect 33 OPEN_LOCK, misc value the lock type, points at least the lock's
// skill or 5 × the object's level) can open is cast at the object; an unlocked object is CMSG_GAMEOBJ_USE;
// a lock nothing opens says why in the error frame.
// Not built: CheckRange (0x70fa70: the display's box grown by the interact or spell range; the server
// still refuses a use from too far), the click-to-move walk to a far object (CTMInteractGO), item keys
// (lock type 1: the bag search and the key's enchantment spell), dismount and unshift before a use, the
// trap (type 6) and creator-only rules of CanUse, and every type's own Use (mailbox, text, meeting stone).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import { TYPE_ID, type WorldObject } from "./WorldState.ts";

export const GAMEOBJECT_FIELD = { flags: 0x9, dynamic: 0xe, faction: 0xf, level: 0x10, bytes1: 0x11 } as const;
const OBJECT_FIELD_ENTRY = 0x3;
const UNIT_FIELD_FLAGS = 0x3b;
/** UNIT_FLAG_STUNNED 0x40000, UNIT_FLAG_IN_COMBAT 0x80000, UNIT_FLAG_IMMUNE 0x80000000 (as CanUseNow reads them). */
const UNIT_FLAG = { stunned: 0x40000, inCombat: 0x80000, immune: 0x80000000 } as const;
const SPELL_EFFECT_OPEN_LOCK = 33;
const LOCK_KEY = { item: 1, skill: 2, spell: 3 } as const;
/** GameObjectDef.cpp s_props3: the chest's property numbers in data slot order. */
const CHEST_PROPS = [4, 6, 7, 8, 25, 26, 13, 30, 20, 31, 55, 56, 62, 66, 89, 92, 19, 85] as const;
const GAMEOBJECT_TYPE_CHEST = 3;

export interface GameObjectInfo {
  type: number;
  displayId: number;
  name: string;
  iconName: string;
  castBarCaption: string;
  data: number[];
  scale: number;
}

/** Lock.dbc's row (WorldTables.lock): eight keys, each a type (1 item, 2 skill, 3 spell), index, skill and action. */
export interface LockRecord { type: number[]; index: number[]; skill: number[]; action: number[] }

/** A spell the player knows, as far as opening a lock reads it (Spell.dbc's effects). */
export interface OpenLockSpell { id: number; effects: { effect: number; miscValue: number; basePoints: number; dieSides: number }[] }

export interface GameObjectsHost {
  session: SessionPort;
  object(guid: bigint): WorldObject | undefined;
  /** The player (its unit fields: flags for combat and stuns). */
  player(): { readonly fields: ReadonlyMap<number, number> } | undefined;
  playerDead(): boolean;
  /** Lock.dbc (set once the world tables are there). */
  lock?(id: number): LockRecord | undefined;
  /** The spells the player knows (s_openLockSpells are those with an OPEN_LOCK effect). */
  knownSpells(): OpenLockSpell[];
  /** The object's faction template's reaction to the player (2 hostile … 5 friendly); undefined when unknown. */
  reaction?(faction: number): number | undefined;
  closeLoot(): void;
  /** Cast `spell` at the object (TARGET_FLAG_GAMEOBJECT). */
  castAt(spell: number, guid: bigint): void;
  /** A message for the error frame by its GlobalStrings name, with its format values. */
  error(name: string, ...args: (string | number)[]): void;
  /** A spell's name (for "locked with %s"). */
  spellName?(id: number): string | undefined;
}

export class GameObjects {
  readonly #host: GameObjectsHost;
  readonly #templates = new Map<number, GameObjectInfo | "pending">();
  /** Called when a template arrives (a tooltip or name may show it). */
  onTemplate: ((entry: number) => void) | undefined;

  constructor(host: GameObjectsHost) {
    this.#host = host;
    host.session.on(OPCODES.SMSG_GAMEOBJECT_QUERY_RESPONSE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const raw = reader.u32();
      if (raw & 0x80000000) return;
      const entry = raw;
      const type = reader.u32();
      const displayId = reader.u32();
      const names = [reader.cString(), reader.cString(), reader.cString(), reader.cString()];
      const iconName = reader.cString();
      const castBarCaption = reader.cString();
      reader.cString();   // close text
      const data = Array.from({ length: 24 }, () => reader.u32());
      const scale = reader.f32();
      this.#templates.set(entry, { type, displayId, name: names[0]!, iconName, castBarCaption, data, scale });
      this.onTemplate?.(entry);
    });
  }

  /** The object's template; asks the server the first time (undefined until it answers). */
  info(entry: number, guid: bigint): GameObjectInfo | undefined {
    const known = this.#templates.get(entry);
    if (known === "pending") return undefined;
    if (known) return known;
    this.#templates.set(entry, "pending");
    this.#host.session.send(OPCODES.CMSG_GAMEOBJECT_QUERY, new PacketWriter().u32(entry).u64(guid).toUint8Array());
    return undefined;
  }

  #infoOf(object: WorldObject): GameObjectInfo | undefined {
    return this.info(object.fields.get(OBJECT_FIELD_ENTRY) ?? 0, object.guid);
  }

  /** The value of a property (GetPropNum 0x746190, then the template's data slot); 0 where the type lacks it. */
  #prop(info: GameObjectInfo, prop: number): number {
    if (info.type !== GAMEOBJECT_TYPE_CHEST) return 0;
    const slot = CHEST_PROPS.indexOf(prop as (typeof CHEST_PROPS)[number]);
    return slot < 0 ? 0 : info.data[slot] ?? 0;
  }

  #lock(info: GameObjectInfo): LockRecord | undefined {
    const id = this.#prop(info, 4);
    return id ? this.#host.lock?.(id) : undefined;
  }

  /** CGGameObject_C_TypeBase::CanUse (0x7112a0) for the types other than a trap: whether a right click does anything. */
  canUse(guid: bigint): boolean {
    const object = this.#host.object(guid);
    if (!object || object.type !== TYPE_ID.gameObject || !this.#host.player()) return false;
    const info = this.#infoOf(object);
    if (!info) return false;
    const faction = object.fields.get(GAMEOBJECT_FIELD.faction) ?? 0;
    const reaction = faction ? this.#host.reaction?.(faction) : undefined;
    if (reaction !== undefined && reaction <= 2) return false;   // UNIT_REACTION_HOSTILE
    const dynamic = (object.fields.get(GAMEOBJECT_FIELD.dynamic) ?? 0) & 0xffff;
    if (dynamic & 0x4) return false;
    const flags = object.fields.get(GAMEOBJECT_FIELD.flags) ?? 0;
    if ((flags & 0x11) !== 0 || ((flags & 0x4) !== 0 && (dynamic & 0x1) === 0)) return false;
    return true;
  }

  /** CGGameObject_C::OnRightClick (0x711140): CanUse, CloseLoot, then UseObject (0x70f680). */
  rightClick(guid: bigint): void {
    if (!this.canUse(guid)) return;
    this.#host.closeLoot();
    const object = this.#host.object(guid)!;
    const info = this.#infoOf(object)!;
    const error = this.#canUseNow(object, info);
    if (error) {
      this.#host.error(error);
      return;
    }
    this.#use(object, info);
    this.#host.session.send(OPCODES.CMSG_GAMEOBJ_REPORT_USE, new PacketWriter().u64(guid).toUint8Array());
  }

  /** CGGameObject_C_TypeBase::CanUseNow (0x711470): the error that stops a use now, or undefined. */
  #canUseNow(object: WorldObject, info: GameObjectInfo): string | undefined {
    if (this.#host.playerDead()) return "ERR_PLAYER_DEAD";
    const playerFlags = this.#host.player()?.fields.get(UNIT_FIELD_FLAGS) ?? 0;
    if (playerFlags & UNIT_FLAG.stunned) return "ERR_GENERIC_STUNNED";
    if ((playerFlags & UNIT_FLAG.inCombat) && this.#prop(info, 62)) return "ERR_NOT_IN_COMBAT";
    // IsUsableWhileImmune (0x7103c0): never a chest.
    if ((playerFlags & UNIT_FLAG.immune) && info.type === GAMEOBJECT_TYPE_CHEST) return "ERR_USE_CANT_IMMUNE";
    const flags = object.fields.get(GAMEOBJECT_FIELD.flags) ?? 0;
    // ASSUMPTION: the type's m_useErrorType is ERR_USE_LOCKED for a chest (its value is not traced).
    if ((flags & 0x2) && this.#locked(object, info).locked) return "ERR_USE_LOCKED";
    return undefined;
  }

  /** CGGameObject_C::IsValidOpenAction (0x70ef90): whether a lock key's action fits the object's state. */
  #validAction(object: WorldObject, action: number): boolean {
    const state = (object.fields.get(GAMEOBJECT_FIELD.bytes1) ?? 0) & 0xff;
    const flags = object.fields.get(GAMEOBJECT_FIELD.flags) ?? 0;
    if (action === 4) return state !== 2;
    if (state === 2) return false;
    if ((action === 0 || action === 1 || action === 3) && state !== 1) return false;
    if (action === 0) return (flags & 0x2) === 0;
    if (action === 1) return (flags & 0x2) !== 0;
    if (action === 2 && state) return false;
    return true;
  }

  /**
   * CGGameObject_C::IsLocked (0x70f160): unlocked when a key of the lock opens it (the spell that does);
   * locked when it has keys and none opens it.
   */
  #locked(object: WorldObject, info: GameObjectInfo): { locked: boolean; spell?: number } {
    const lock = this.#lock(info);
    if (!lock) return { locked: false };
    const level = object.fields.get(GAMEOBJECT_FIELD.level) ?? 0;
    let locked = false;
    for (let i = 0; i < 8; i++) {
      const type = lock.type[i] ?? 0;
      if (!type) continue;
      locked = true;
      if (!this.#validAction(object, lock.action[i] ?? 0)) continue;
      if (type === LOCK_KEY.skill) {
        const required = lock.skill[i] || 5 * level;
        for (const spell of this.#host.knownSpells()) {
          for (const effect of spell.effects) {
            if (effect.effect !== SPELL_EFFECT_OPEN_LOCK || effect.miscValue !== lock.index[i]) continue;
            // Spell_C_GetMinMaxPoints: the least points are base points + 1 (a die of at least one side).
            const points = effect.basePoints + (effect.dieSides > 0 ? 1 : 0);
            if (points >= required) return { locked: false, spell: spell.id };
          }
        }
      } else if (type === LOCK_KEY.spell) {
        return { locked: false, spell: lock.index[i] ?? 0 };
      }
      // LOCK_KEY.item: a key in the bags; not built.
    }
    return { locked };
  }

  /** CGGameObject_C_TypeBase::Use (0x7116c0). */
  #use(object: WorldObject, info: GameObjectInfo): void {
    const { locked, spell } = this.#locked(object, info);
    if (locked) {
      const lock = this.#lock(info)!;
      if (!this.#validAction(object, lock.action[0] ?? 0)) {
        const state = (object.fields.get(GAMEOBJECT_FIELD.bytes1) ?? 0) & 0xff;
        if (info.type === GAMEOBJECT_TYPE_CHEST && state === 0) this.#host.error("ERR_CHEST_IN_USE");
        return;
      }
      if (lock.type[0] === LOCK_KEY.spell) {
        const name = this.#host.spellName?.(lock.index[0] ?? 0);
        if (name) this.#host.error("ERR_USE_LOCKED_WITH_SPELL_S", name);
      } else if (lock.type[0] !== LOCK_KEY.item && lock.type[0] !== LOCK_KEY.skill) {
        this.#host.error("ERR_USE_CANT_OPEN");
      }
      // A skill lock names its lock type (LockType.dbc) and an item lock its key: not built.
      return;
    }
    if (spell) {
      this.#host.castAt(spell, object.guid);
      return;
    }
    this.#host.session.send(OPCODES.CMSG_GAMEOBJ_USE, new PacketWriter().u64(object.guid).toUint8Array());
  }
}
