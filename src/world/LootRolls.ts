// Group loot rolls and the master looter's list (Wow.exe LootRoll.cpp; the handlers behind 0x6d84f0).
// - SMSG_LOOT_START_ROLL (0x6fb2c0): u64 looted object, u32 map (another map's roll is dropped),
//   u32 slot, u32 item, u32 random suffix, u32 random property, u32 count, u32 roll time (ms),
//   u8 vote mask (0x1 pass, 0x2 need, 0x4 greed, 0x8 disenchant). Each roll gets the next roll id of
//   the client's own count. Once the item's template is there its reasons are worked out (0x6fa7a0)
//   and START_LOOT_ROLL(id, time) runs, at most four at a time; the rest wait their turn (0x6fb180).
// - The reasons (GetLootRollItemInfo's last values): need 0 when allowed, else 2 when the player
//   cannot use the item, else 1, or 5 when the item's flags2 has 0x100 (need disabled); greed
//   ~(mask >> 1) & 2; disenchant 0 when allowed, else 4 with a disenchant skill, 3 without.
// - RollOnLoot(id, type) / ConfirmLootRoll(id, type) (0x588d60 / 0x588dd0 -> 0x6fbc70): a choice the
//   mask allows goes out as CMSG_LOOT_ROLL (object, slot, type); first, unless confirmed, a
//   disenchant of an item above green asks CONFIRM_DISENCHANT_ROLL(id, 3) and a bind-on-pickup item
//   CONFIRM_LOOT_ROLL(id, type). Then CANCEL_LOOT_ROLL(id) and the next waiting roll shows.
// - SMSG_LOOT_ROLL (0x6fae40): object, slot, player, item, suffix, property, u8 roll number, u8 roll
//   type, u8 auto pass; a CHAT_MSG_LOOT line (0x6fa840) as AzerothCore sends them: the choice (number
//   0 with type 0: need; number 128 with type 2 greed, 3 disenchant, else pass) or the roll (number
//   1..100, type 1 need, 2 greed, 3 disenchant): LOOT_ROLL_NEED_SELF / LOOT_ROLL_NEED and the others,
//   LOOT_ROLL_ROLLED_NEED (number, item, name), LOOT_ROLL_PASSED(_AUTO)(_SELF). The others' lines show
//   only with showLootSpam; the player's own auto pass always.
// - SMSG_LOOT_ROLL_WON (0x6fbb10): object, slot, item, suffix, property, winner, u8 number, u8 type:
//   LOOT_ROLL_YOU_WON / LOOT_ROLL_WON (verbose), else the _NO_SPAM_ forms by type. SMSG_LOOT_ALL_PASSED
//   (0x6fb600): LOOT_ROLL_ALL_PASSED. Both end the roll (CANCEL_LOOT_ROLL if it was not rolled yet).
// - SMSG_LOOT_MASTER_LIST (0x6fa690): u8 count, then GUIDs: the master looter's candidates
//   (GetMasterLootCandidate 0x588920; GiveMasterLoot 0x589600 -> CMSG_LOOT_MASTER_GIVE).
// - SetOptOutOfLoot(flag) (0x52cf00 -> 0x52cb40): the flag (0xbd19a0) and CMSG_OPT_OUT_OF_LOOT (u32), then
//   the system line OPT_OUT_LOOT_TOGGLE_ON / _OFF; GetOptOutOfLoot (0x52c2d0): 1 or nil.
// Not built: a raid's candidate order by subgroup (0x549670), the class and proficiency test of
// "cannot use" (0x754dd0: taken as the item's allowed classes and races).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { formatString } from "./UnitTooltip.ts";

export interface RollItem { name: string; quality: number; icon: string; link: string; bonding: number; flags2: number; allowableClass: number; allowableRace: number; requiredDisenchantSkill: number }

export interface LootRollHost {
  readonly session: { on(opcode: number, handler: (packet: { payload: Uint8Array }) => void): unknown; send(opcode: number, payload: Uint8Array): void };
  emit(event: string, ...args: (string | number | undefined)[]): void;
  text(name: string): string | undefined;
  /** An item's look, once its template and record are there (`load` brings them). */
  item(entry: number, suffix: number, property: number): RollItem | undefined;
  load(entries: number[]): Promise<void>;
  chat(text: string): void;
  /** A system line (0x509dd0). */
  system(text: string): void;
  player(): { guid: bigint; map: number; classId: number; race: number };
  nameOf(guid: bigint): string | undefined;
  cvar(name: string): string | undefined;
  now(): number;
}

export interface Roll {
  id: number; object: bigint; slot: number; item: number; suffix: number; property: number; count: number;
  end: number; mask: number; reasons: [number, number, number];
  /** Shown (START_LOOT_ROLL ran) and not yet rolled or over. */
  shown: boolean;
  /** The player chose, or it ended (0x42 in the client's record). */
  done: boolean;
}

const MAX_SHOWN = 4;

export class LootRolls {
  readonly #host: LootRollHost;
  readonly rolls = new Map<number, Roll>();
  #nextId = 1;
  #shown = 0;
  /** SetOptOutOfLoot's flag: the server passes this player's rolls for them. */
  optOut = false;
  /** The master looter's candidates (up to 40). */
  candidates: bigint[] = [];

  constructor(host: LootRollHost) {
    this.#host = host;
    const on = (opcode: number, handler: (reader: PacketReader) => void) => host.session.on(opcode, (packet) => handler(new PacketReader(packet.payload)));
    on(OPCODES.SMSG_LOOT_START_ROLL, (r) => this.#start(r));
    on(OPCODES.SMSG_LOOT_ROLL, (r) => this.#rolled(r));
    on(OPCODES.SMSG_LOOT_ROLL_WON, (r) => this.#won(r));
    on(OPCODES.SMSG_LOOT_ALL_PASSED, (r) => this.#allPassed(r));
    on(OPCODES.SMSG_LOOT_MASTER_LIST, (r) => {
      const count = r.u8();
      this.candidates = Array.from({ length: Math.min(count, 40) }, () => r.u64());
    });
  }

  #start(r: PacketReader): void {
    const object = r.u64();
    const map = r.u32();
    if (map !== this.#host.player().map) return;
    const roll: Roll = {
      id: this.#nextId++, object, slot: r.u32(), item: r.u32(), suffix: r.u32(), property: r.u32(), count: r.u32(),
      end: 0, mask: 0, reasons: [0, 0, 0], shown: false, done: false,
    };
    roll.end = this.#host.now() + r.u32();
    roll.mask = r.u8();
    this.rolls.set(roll.id, roll);
    void this.#host.load([roll.item]).then(() => {
      const item = this.#host.item(roll.item, roll.suffix, roll.property);
      if (!item || roll.done) return;
      roll.reasons = this.#reasons(roll, item);
      this.#show(roll);
    }).catch(() => undefined);
  }

  #reasons(roll: Roll, item: RollItem): [number, number, number] {
    const player = this.#host.player();
    const classOk = item.allowableClass === -1 || item.allowableClass === 0 || (item.allowableClass & (1 << (player.classId - 1))) !== 0;
    const raceOk = item.allowableRace === -1 || item.allowableRace === 0 || (item.allowableRace & (1 << (player.race - 1))) !== 0;
    const need = (roll.mask & 2) !== 0 ? 0 : !(classOk && raceOk) ? 2 : ((item.flags2 >>> 6) & 4) | 1;
    const greed = ~(roll.mask >> 1) & 2;
    const disenchant = (roll.mask & 8) !== 0 ? 0 : item.requiredDisenchantSkill >= 0 ? 4 : 3;
    return [need, greed, disenchant];
  }

  #show(roll: Roll): void {
    if (roll.shown || roll.done || this.#shown >= MAX_SHOWN) return;
    roll.shown = true;
    this.#shown++;
    this.#host.emit("START_LOOT_ROLL", roll.id, Math.max(0, roll.end - this.#host.now()));
  }

  /** The waiting rolls in turn (0x6fb180). */
  #next(): void {
    for (const roll of this.rolls.values()) if (!roll.shown && !roll.done && this.#host.item(roll.item, roll.suffix, roll.property)) this.#show(roll);
  }

  #close(roll: Roll): void {
    if (!roll.done) {
      roll.done = true;
      if (roll.shown) { this.#shown--; this.#host.emit("CANCEL_LOOT_ROLL", roll.id); }
    }
  }

  #find(object: bigint, slot: number): Roll | undefined {
    for (const roll of this.rolls.values()) if (roll.object === object && roll.slot === slot) return roll;
    return undefined;
  }

  /** SetOptOutOfLoot (0x52cf00). */
  setOptOut(flag: boolean): void {
    this.optOut = flag;
    this.#host.session.send(OPCODES.CMSG_OPT_OUT_OF_LOOT, new PacketWriter().u32(flag ? 1 : 0).toUint8Array());
    const line = this.#host.text(flag ? "OPT_OUT_LOOT_TOGGLE_ON" : "OPT_OUT_LOOT_TOGGLE_OFF");
    if (line) this.#host.system(line);
  }

  /** RollOnLoot (confirmed false) and ConfirmLootRoll (true). */
  roll(id: number, type: number, confirmed: boolean): void {
    const roll = this.rolls.get(id);
    if (!roll || roll.done) return;
    if (type !== 0 && !confirmed) {
      const item = this.#host.item(roll.item, roll.suffix, roll.property);
      if (item && type === 3 && item.quality > 2) { this.#host.emit("CONFIRM_DISENCHANT_ROLL", id, 3); return; }
      if (item && type !== 3 && item.bonding === 1) { this.#host.emit("CONFIRM_LOOT_ROLL", id, type); return; }
    }
    if ((roll.mask & (1 << type)) === 0) return;
    this.#host.session.send(OPCODES.CMSG_LOOT_ROLL, new PacketWriter().u64(roll.object).u32(roll.slot).u8(type).toUint8Array());
    this.#close(roll);
    this.#next();
  }

  #rolled(r: PacketReader): void {
    const object = r.u64(), slot = r.u32(), player = r.u64(), item = r.u32(), suffix = r.u32(), property = r.u32();
    const raw = r.u8(), type = r.u8(), autoPass = r.u8() !== 0;
    const number = raw > 127 ? raw - 256 : raw;
    void this.#host.load([item]).then(() => this.#announce(player, item, suffix, property, number, type, autoPass)).catch(() => undefined);
    void object; void slot;
  }

  #announce(player: bigint, entry: number, suffix: number, property: number, number: number, type: number, autoPass: boolean): void {
    const self = player === this.#host.player().guid;
    const verbose = this.#host.cvar("showLootSpam") !== "0";
    if (!verbose && !(self && autoPass)) return;
    const link = this.#host.item(entry, suffix, property)?.link ?? "";
    const name = this.#host.nameOf(player) ?? "";
    const text = (key: string) => this.#host.text(key);
    let line: string | undefined;
    const rolledKey = type === 2 ? "LOOT_ROLL_ROLLED_GREED" : type === 3 ? "LOOT_ROLL_ROLLED_DE" : "LOOT_ROLL_ROLLED_NEED";
    if (type === 2 && number < 0) line = self ? formatString(text("LOOT_ROLL_GREED_SELF") ?? "", link) : formatString(text("LOOT_ROLL_GREED") ?? "", name, link);
    else if (type === 3 && number < 0) line = self ? formatString(text("LOOT_ROLL_DISENCHANT_SELF") ?? "", link) : formatString(text("LOOT_ROLL_DISENCHANT") ?? "", name, link);
    else if (number >= 0) {
      if (type === 0) line = self ? formatString(text("LOOT_ROLL_NEED_SELF") ?? "", link) : formatString(text("LOOT_ROLL_NEED") ?? "", name, link);
      else line = formatString(text(rolledKey) ?? "", number, link, name);
    } else {
      const key = autoPass ? (self ? "LOOT_ROLL_PASSED_SELF_AUTO" : "LOOT_ROLL_PASSED_AUTO") : self ? "LOOT_ROLL_PASSED_SELF" : "LOOT_ROLL_PASSED";
      line = self ? formatString(text(key) ?? "", link) : formatString(text(key) ?? "", name, link);
    }
    if (line) this.#host.chat(line);
  }

  #won(r: PacketReader): void {
    const object = r.u64(), slot = r.u32(), item = r.u32(), suffix = r.u32(), property = r.u32();
    const winner = r.u64();
    r.u8();
    const type = r.u8();
    const roll = this.#find(object, slot);
    void this.#host.load([item]).then(() => {
      const link = this.#host.item(item, suffix, property)?.link ?? "";
      const self = winner === this.#host.player().guid;
      const verbose = this.#host.cvar("showLootSpam") !== "0";
      const kind = type === 1 ? "NEED" : type === 2 ? "GREED" : type === 3 ? "DE" : undefined;
      const key = verbose ? (self ? "LOOT_ROLL_YOU_WON" : "LOOT_ROLL_WON") : kind ? (self ? `LOOT_ROLL_YOU_WON_NO_SPAM_${kind}` : `LOOT_ROLL_WON_NO_SPAM_${kind}`) : undefined;
      const format = key && this.#host.text(key);
      if (format) this.#host.chat(self ? formatString(format, link) : formatString(format, this.#host.nameOf(winner) ?? "", link));
    }).catch(() => undefined);
    if (roll) { this.#close(roll); this.rolls.delete(roll.id); }
    this.#next();
  }

  #allPassed(r: PacketReader): void {
    const object = r.u64(), slot = r.u32(), item = r.u32(), suffix = r.u32(), property = r.u32();
    const roll = this.#find(object, slot);
    void this.#host.load([item]).then(() => {
      const format = this.#host.text("LOOT_ROLL_ALL_PASSED");
      if (format) this.#host.chat(formatString(format, this.#host.item(item, suffix, property)?.link ?? ""));
    }).catch(() => undefined);
    if (roll) { this.#close(roll); this.rolls.delete(roll.id); }
    this.#next();
  }
}
