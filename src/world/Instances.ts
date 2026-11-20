// Instances (Wow.exe 12340): dungeon and raid difficulty, resets, and the lock warning.
//
// The client keeps the player's own dungeon and raid difficulty (0xbd0898 / 0xbd089c), the group's
// (0xbd1978 / 0xbd197c, also written by SMSG_GROUP_LIST: Group.ts), the instance's difficulty and
// the player's own in it (0xbd0894 / 0xbd1980, from SMSG_INSTANCE_DIFFICULTY). All are 0-based.
// - GetDungeonDifficulty (0x515790): the group's in a party, the player's own alone or in a raid;
//   GetRaidDifficulty (0x515810): the group's in a raid, else the own. Each returns that + 1, then
//   the own + 1.
// - SetDungeonDifficulty(1..2) (0x526050) / SetRaidDifficulty(1..4) (0x5261a0): in a group only
//   its leader may (else ERR_NOT_LEADER, game message 0x54); they set the own and the group's value
//   (0x525530 / 0x5255a0) and send MSG_SET_DUNGEON_DIFFICULTY / MSG_SET_RAID_DIFFICULTY (u32).
// - The server's MSG_SET_DUNGEON_DIFFICULTY / MSG_SET_RAID_DIFFICULTY (0x526530: u32 difficulty, u32
//   set the own, u32 set the group's) go through the same setters.
// - When the difficulty in effect changes: ERR_DUNGEON_DIFFICULTY_CHANGED_S with DUNGEON_DIFFICULTY<n>
//   (0x524720); ERR_RAID_DIFFICULTY_CHANGED_S (0x524780) with, inside a raid instance, the instance's
//   MapDifficulty name, else RAID_DIFFICULTY<n>; on a map with the dynamic difficulty flag (Map.dbc
//   flags 0x100) also ERR_PLAYER_DIFFICULTY_CHANGED_S with PLAYER_DIFFICULTY<n>.
// - ResetInstances (0x515630): CMSG_RESET_INSTANCES. SMSG_INSTANCE_RESET (0x50ccd0: u32 map):
//   INSTANCE_RESET_SUCCESS with the map's name; SMSG_INSTANCE_RESET_FAILED (0x50cda0: u32 reason,
//   u32 map): INSTANCE_RESET_FAILED, _OFFLINE or _ZONING; both as system lines (0x509dd0).
// - SMSG_INSTANCE_LOCK_WARNING_QUERY (0x6e38f4: u32 ms, u32 encounter mask, u8 extending) -> 0x513b20:
//   a time above 0 sets the lock's end (now + ms), mask and extending and fires INSTANCE_LOCK_START,
//   else clears them and fires INSTANCE_LOCK_STOP. GetInstanceLockTimeRemaining (0x516340): whole
//   seconds left (0 once past), extending, then the map's bosses at the instance's difficulty and how
//   many the mask has killed (0x553830, DungeonEncounter.dbc). RespondInstanceLock(accept) (0x613ed0):
//   CMSG_INSTANCE_LOCK_RESPONSE (u8, the flag reader 0x815500).
// - SMSG_INSTANCE_SAVE_CREATED (0x52bb10, registered at 0x52d0e6: u32): 0 the system line
//   INSTANCE_SAVED and the lock warning cleared (0x513b20), 1 the same line as
//   "(Debug-Only Lock Notice) %s" (0xa07db0).
// Not built: on a dynamic difficulty map the group's raid setter asks the server to switch the
// player's difficulty instead (0x52d8d0: CMSG_CHANGEPLAYER_DIFFICULTY with its cooldown, the
// answer at 0x52c460): Icecrown Citadel's heroic switch.

import { OPCODES } from "../generated/protocol.ts";
import type { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { formatString } from "./UnitTooltip.ts";

const MESSAGE = { notLeader: 0x54, dungeonChanged: 0x1f7, raidChanged: 0x29e, playerChanged: 0x2a0 } as const;
/** Map.dbc flags: the instance's difficulty can be switched inside (Icecrown Citadel, Ruby Sanctum). */
const MAP_FLAG_DYNAMIC_DIFFICULTY = 0x100;

export interface InstancesGroup {
  readonly inGroup: boolean;
  readonly isRaid: boolean;
  readonly leader: bigint;
  dungeonDifficulty: number;
  raidDifficulty: number;
}

export interface InstancesHost {
  readonly group: InstancesGroup;
  on(opcode: number, handler: (reader: PacketReader) => void): void;
  send(opcode: number, payload: Uint8Array): void;
  playerGuid(): bigint;
  map(): number;
  mapFlags(map: number): number;
  instanceType(map: number): number | undefined;
  mapName(map: number): string | undefined;
  /** The MapDifficulty.dbc name of a map at a difficulty (0x634950), a GlobalStrings key's text. */
  mapDifficultyName(map: number, difficulty: number): string | undefined;
  text(key: string): string | undefined;
  message(index: number, ...args: string[]): void;
  system(text: string): void;
  emit(event: string): void;
  /** The map's bosses at a difficulty and how many a lock's mask killed (DungeonEncounter.dbc). */
  encounters(map: number, difficulty: number, mask: number): { total: number; killed: number };
  now(): number;
}

export class Instances {
  readonly #host: InstancesHost;
  dungeon = 0;
  raid = 0;
  /** The instance's difficulty and the player's own in it (SMSG_INSTANCE_DIFFICULTY). */
  instance = 0;
  player = 0;
  /** When the boot out of the instance comes (host.now() ms), 0 for none. */
  bootEnd = 0;

  bootRemaining(): number {
    return this.bootEnd ? Math.max(0, Math.trunc((this.bootEnd - this.#host.now()) / 1000)) : 0;
  }

  /** The lock warning: when it runs out (host.now() ms), the bosses killed, whether the lock is extended. */
  lock: { end: number; mask: number; extending: boolean } | undefined;

  constructor(host: InstancesHost) {
    this.#host = host;
    host.on(OPCODES.MSG_SET_DUNGEON_DIFFICULTY, (r) => this.setDungeon(r.u32(), r.u32() !== 0, r.u32() !== 0));
    host.on(OPCODES.MSG_SET_RAID_DIFFICULTY, (r) => this.setRaid(r.u32(), r.u32() !== 0, r.u32() !== 0));
    host.on(OPCODES.SMSG_INSTANCE_DIFFICULTY, (r) => { this.instance = r.u32(); this.player = r.u32(); });
    // SMSG_RAID_GROUP_ONLY (0x6e2e90's case 0x286): u32 ms until the boot, u32 reason. A time of 0 with
    // reason 1-4 is the game message ERR_RAID_GROUP_LOWLEVEL / _ONLY / _FULL / _REQUIREMENTS_UNMATCH
    // (0x1a7-0x1aa); then 0x513ad0: a time above 0 starts the boot timer (INSTANCE_BOOT_START), else it stops
    // (INSTANCE_BOOT_STOP). GetInstanceBootTimeRemaining (0x5162e0): whole seconds left.
    host.on(OPCODES.SMSG_RAID_GROUP_ONLY, (r) => {
      const ms = r.u32() | 0, reason = r.u32();
      if (ms === 0 && reason >= 1 && reason <= 4) host.message(0x1a6 + reason);
      if (ms > 0) { this.bootEnd = host.now() + ms; host.emit("INSTANCE_BOOT_START"); }
      else { this.bootEnd = 0; host.emit("INSTANCE_BOOT_STOP"); }
    });
    host.on(OPCODES.SMSG_INSTANCE_LOCK_WARNING_QUERY, (r) => this.#lockWarning(r.u32(), r.u32(), r.u8() !== 0));
    host.on(OPCODES.SMSG_INSTANCE_SAVE_CREATED, (r) => {
      const kind = r.u32();
      const saved = host.text("INSTANCE_SAVED") ?? "";
      if (kind === 0) { host.system(saved); this.#lockWarning(0, 0, false); }
      else if (kind === 1) host.system(`(Debug-Only Lock Notice) ${saved}`);
    });
    host.on(OPCODES.SMSG_INSTANCE_RESET, (r) => {
      const format = host.text("INSTANCE_RESET_SUCCESS");
      if (format) host.system(formatString(format, this.#mapName(r.u32())));
    });
    host.on(OPCODES.SMSG_INSTANCE_RESET_FAILED, (r) => {
      const reason = r.u32();
      const key = ["INSTANCE_RESET_FAILED", "INSTANCE_RESET_FAILED_OFFLINE", "INSTANCE_RESET_FAILED_ZONING"][reason];
      const format = key && host.text(key);
      if (format) host.system(formatString(format, this.#mapName(r.u32())));
    });
  }

  /** 0x513b20. */
  #lockWarning(ms: number, mask: number, extending: boolean): void {
    const time = ms | 0;
    if (time > 0) {
      this.lock = { end: this.#host.now() + time, mask, extending };
      this.#host.emit("INSTANCE_LOCK_START");
    } else {
      this.lock = undefined;
      this.#host.emit("INSTANCE_LOCK_STOP");
    }
  }

  /** GetInstanceLockTimeRemaining (0x516340): seconds left, extending, the bosses there, those killed. */
  lockRemaining(): [number, boolean, number, number] {
    const left = this.lock ? this.lock.end - this.#host.now() : 0;
    const lock = left > 0 ? this.lock : undefined;
    const { total, killed } = this.#host.encounters(this.#host.map(), this.instance, lock?.mask ?? 0);
    return [lock ? Math.trunc(left / 1000) : 0, lock?.extending ?? false, total, killed];
  }

  /** RespondInstanceLock (0x613ed0). */
  respondLock(accept: boolean): void {
    this.#host.send(OPCODES.CMSG_INSTANCE_LOCK_RESPONSE, Uint8Array.of(accept ? 1 : 0));
  }

  /** The map's name, or its number when Map.dbc has none (the "%d" at 0x9e289c). */
  #mapName(map: number): string {
    return this.#host.mapName(map) ?? String(map);
  }

  /** 0x515790's choice: the group's in a party, the own alone or in a raid. */
  get currentDungeon(): number {
    const group = this.#host.group;
    return group.inGroup && !group.isRaid ? group.dungeonDifficulty : this.dungeon;
  }

  /** 0x515810's choice: the group's in a raid, else the own. */
  get currentRaid(): number {
    const group = this.#host.group;
    return group.isRaid ? group.raidDifficulty : this.raid;
  }

  /** 0x525530. */
  setDungeon(difficulty: number, own: boolean, group: boolean): void {
    const before = this.currentDungeon;
    if (own) this.dungeon = difficulty;
    if (group) this.#host.group.dungeonDifficulty = difficulty;
    if (this.currentDungeon !== before) this.#dungeonChanged();
  }

  /** 0x5255a0. */
  setRaid(difficulty: number, own: boolean, group: boolean): void {
    const before = this.currentRaid;
    if (own) this.raid = difficulty;
    if (group && (this.#host.mapFlags(this.#host.map()) & MAP_FLAG_DYNAMIC_DIFFICULTY) === 0) this.#host.group.raidDifficulty = difficulty;
    if (this.currentRaid !== before) this.#raidChanged();
  }

  /** SetDungeonDifficulty (0x526050): 1 normal, 2 heroic. */
  luaSetDungeon(value: number): void {
    const difficulty = Math.round(value - 1);
    if (difficulty < 0 || difficulty > 1 || !this.#leading()) return;
    const before = this.currentDungeon;
    this.dungeon = difficulty;
    this.#host.group.dungeonDifficulty = difficulty;
    if (this.currentDungeon !== before) this.#dungeonChanged();
    this.#host.send(OPCODES.MSG_SET_DUNGEON_DIFFICULTY, new PacketWriter().u32(difficulty).toUint8Array());
  }

  /** SetRaidDifficulty (0x5261a0): 1 10 players, 2 25, 3 10 heroic, 4 25 heroic. */
  luaSetRaid(value: number): void {
    const difficulty = Math.round(value - 1);
    if (difficulty < 0 || difficulty > 3 || !this.#leading()) return;
    this.setRaid(difficulty, true, true);
    this.#host.send(OPCODES.MSG_SET_RAID_DIFFICULTY, new PacketWriter().u32(difficulty).toUint8Array());
  }

  /** ResetInstances (0x515630). */
  resetInstances(): void {
    this.#host.send(OPCODES.CMSG_RESET_INSTANCES, new Uint8Array(0));
  }

  /** Alone, or the group's leader; else ERR_NOT_LEADER. */
  #leading(): boolean {
    const host = this.#host;
    if (!host.group.inGroup || host.group.leader === host.playerGuid()) return true;
    host.message(MESSAGE.notLeader);
    return false;
  }

  #dungeonChanged(): void {
    this.#host.message(MESSAGE.dungeonChanged, this.#host.text(`DUNGEON_DIFFICULTY${this.currentDungeon + 1}`) ?? "");
  }

  #raidChanged(): void {
    const host = this.#host;
    const map = host.map();
    if ((host.mapFlags(map) & MAP_FLAG_DYNAMIC_DIFFICULTY) !== 0) {
      host.message(MESSAGE.raidChanged, host.text(`RAID_DIFFICULTY${this.currentRaid + 1}`) ?? "");
      host.message(MESSAGE.playerChanged, host.text(`PLAYER_DIFFICULTY${this.player + 1}`) ?? "");
      return;
    }
    const name = host.instanceType(map) === 2 ? host.mapDifficultyName(map, this.instance) : host.text(`RAID_DIFFICULTY${this.currentRaid + 1}`);
    host.message(MESSAGE.raidChanged, name ?? "");
  }
}
