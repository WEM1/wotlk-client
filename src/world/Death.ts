// Dying and coming back: the player's death, releasing the spirit, the corpse run, resurrection.
//
// From the player's fields: dead at health 0, a ghost while PLAYER_FLAGS carries PLAYER_FLAGS_GHOST
// (0x10). The interface hears PLAYER_DEAD (FrameXML shows its DEATH dialog), PLAYER_ALIVE (released
// into a ghost, or brought back where it lay), PLAYER_UNGHOST (a ghost alive again); a ghost within
// 39 yards of its corpse (CORPSE_RECLAIM_RADIUS) hears CORPSE_IN_RANGE (the RECOVER_CORPSE dialog),
// leaving it CORPSE_OUT_OF_RANGE. The corpse is the corpse object (TYPEID_CORPSE) whose owner field
// (CORPSE_FIELD_OWNER, fields 6–7) is the player.
// Packets (AzerothCore 3.3.5): CMSG_REPOP_REQUEST (u8 0) releases; SMSG_CORPSE_RECLAIM_DELAY (u32 ms)
// says how long until the corpse can be taken back; CMSG_RECLAIM_CORPSE (corpse u64);
// SMSG_RESURRECT_REQUEST (caster u64, name length u32, name, u8, u8) → CMSG_RESURRECT_RESPONSE (caster
// u64, u8 1 accept / 0 decline); SMSG_SPIRIT_HEALER_CONFIRM (healer u64) → CONFIRM_XP_LOSS →
// CMSG_SPIRIT_HEALER_ACTIVATE (healer u64). The server releases a corpse on its own after six
// minutes (GetReleaseTimeRemaining counts down from there).

import { OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import { TYPE_ID, type WorldObject } from "./WorldState.ts";

const PLAYER_FLAGS_GHOST = 0x10;
const CORPSE_OWNER = 0x06;
const CORPSE_RECLAIM_RADIUS = 39;
const AUTO_RELEASE_MS = 6 * 60 * 1000;

export type DeathState = "alive" | "dead" | "ghost";

export interface DeathHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  playerGuid(): bigint;
  playerFields(): ReadonlyMap<number, number>;
  /** The player's health as the client keeps it: a create block leaves zero fields out, so a dead player's health is 0 without a field. */
  playerHealth(): number | undefined;
  objects(): Iterable<WorldObject>;
  position(): { x: number; y: number } | undefined;
  now(): number;
}

export class Death {
  readonly #host: DeathHost;
  state: DeathState = "alive";
  #diedAt = 0;
  #reclaimAt = 0;
  #inRange = false;
  /** Who offers a resurrection (RESURRECT_REQUEST), until it is answered. */
  offer: { guid: bigint; name: string } | undefined;
  #healer: bigint | undefined;

  constructor(host: DeathHost) {
    this.#host = host;
    const { session } = host;
    session.on(OPCODES.SMSG_CORPSE_RECLAIM_DELAY, (packet) => {
      this.#reclaimAt = host.now() + new PacketReader(packet.payload).u32();
    });
    session.on(OPCODES.SMSG_RESURRECT_REQUEST, (packet) => {
      const r = new PacketReader(packet.payload);
      const guid = r.u64();
      r.u32();
      const name = r.cString();
      this.offer = { guid, name };
      host.emit("RESURRECT_REQUEST", name);
    });
    session.on(OPCODES.SMSG_SPIRIT_HEALER_CONFIRM, (packet) => {
      this.#healer = new PacketReader(packet.payload).u64();
      host.emit("CONFIRM_XP_LOSS");
    });
  }

  /** The player's fields changed (health, flags): death, release and resurrection as events. */
  update(): void {
    const fields = this.#host.playerFields();
    const health = this.#host.playerHealth();
    const ghost = ((fields.get(F.PLAYER_FLAGS) ?? 0) & PLAYER_FLAGS_GHOST) !== 0;
    const next: DeathState = ghost ? "ghost" : health === 0 ? "dead" : "alive";
    const before = this.state;
    if (next === before) return;
    this.state = next;
    if (next === "dead") {
      this.#diedAt = this.#host.now();
      this.#host.emit("PLAYER_DEAD");
    } else if (next === "ghost") {
      this.#host.emit("PLAYER_ALIVE");
    } else {
      // Alive again: a ghost is unghosted, a corpse brought back where it lay. The range latch drops,
      // firing CORPSE_OUT_OF_RANGE if it was set (the client's 0x524a30, as benilla-wotlk traced it):
      // that takes the RECOVER_CORPSE dialog down.
      if (this.#inRange) this.#host.emit("CORPSE_OUT_OF_RANGE");
      this.#inRange = false;
      this.#host.emit(before === "ghost" ? "PLAYER_UNGHOST" : "PLAYER_ALIVE");
    }
  }

  /** Each frame while a ghost: whether the corpse is within reach (CORPSE_IN_RANGE / _OUT_OF_RANGE). */
  tick(): void {
    if (this.state !== "ghost") return;
    const corpse = this.corpse();
    const at = this.#host.position();
    const near = corpse?.position !== undefined && at !== undefined && Math.hypot(corpse.position.x - at.x, corpse.position.y - at.y) <= CORPSE_RECLAIM_RADIUS;
    if (near === this.#inRange) return;
    this.#inRange = near;
    this.#host.emit(near ? "CORPSE_IN_RANGE" : "CORPSE_OUT_OF_RANGE");
  }

  /** The player's corpse object, if the server shows it. */
  corpse(): WorldObject | undefined {
    const guid = this.#host.playerGuid();
    for (const object of this.#host.objects()) {
      if (object.type !== TYPE_ID.corpse) continue;
      const owner = (BigInt((object.fields.get(CORPSE_OWNER + 1) ?? 0) >>> 0) << 32n) | BigInt((object.fields.get(CORPSE_OWNER) ?? 0) >>> 0);
      if (owner === guid) return object;
    }
    return undefined;
  }

  /** Seconds until the server releases the spirit on its own; −1 alive. */
  releaseTimeRemaining(): number {
    if (this.state !== "dead") return -1;
    return Math.max(0, Math.ceil((AUTO_RELEASE_MS - (this.#host.now() - this.#diedAt)) / 1000));
  }

  /** Seconds until the corpse can be taken back. */
  corpseRecoveryDelay(): number {
    return Math.max(0, Math.ceil((this.#reclaimAt - this.#host.now()) / 1000));
  }

  repop(): void {
    this.#host.session.send(OPCODES.CMSG_REPOP_REQUEST, Uint8Array.of(0));
  }

  retrieveCorpse(): void {
    const corpse = this.corpse();
    if (corpse) this.#host.session.send(OPCODES.CMSG_RECLAIM_CORPSE, new PacketWriter().u64(corpse.guid).toUint8Array());
  }

  answerResurrect(accept: boolean): void {
    const offer = this.offer;
    if (!offer) return;
    this.offer = undefined;
    this.#host.session.send(OPCODES.CMSG_RESURRECT_RESPONSE, new PacketWriter().u64(offer.guid).u8(accept ? 1 : 0).toUint8Array());
  }

  /** AcceptXPLoss: the spirit healer brings the ghost back (with resurrection sickness). */
  acceptSpiritHealer(): void {
    if (this.#healer === undefined) return;
    this.#host.session.send(OPCODES.CMSG_SPIRIT_HEALER_ACTIVATE, new PacketWriter().u64(this.#healer).toUint8Array());
    this.#healer = undefined;
  }
}
