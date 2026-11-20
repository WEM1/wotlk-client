// The player's own movement (3.3.5a): what the movement bindings start and stop, moved here each
// frame and told to the server as the native client does it.
//
// - Each change of a direction flag sends its MSG_MOVE_* (start forward/backward, stop, start
//   strafe left/right, stop strafe, start turn left/right, stop turn); a heartbeat follows every
//   500 ms while a direction is held (benilla-wotlk `player/movement_net.rs`, the reference's
//   deadline [mgr+0x130]); a facing change without turning keys (the mouse) sends MSG_MOVE_SET_FACING.
// - The packet: packed GUID, then MovementInfo as AzerothCore reads it: u32 flags, u16 flags2,
//   u32 time (the client's ms clock, answered in CMSG_TIME_SYNC_RESP), f32 x, y, z, facing, u32 fall
//   time (no transport, swimming or falling parts yet).
// - Flags (AzerothCore UnitDefines.h): forward 0x1, backward 0x2, strafe left 0x4, right 0x8, turn
//   left 0x10, right 0x20, walking 0x100.
// - Speeds: the server's for this unit, AzerothCore's defaults until it sends them: walk 2.5, run
//   7.0, backward 4.5 yd/s, turning π rad/s. Strafing and diagonal moves go at the forward speed.
// - The character follows the ground (terrain height). A jump (JumpOrAscendStart) or a step off an
//   edge falls under gravity 19.291105 yd/s² from a take-off of 7.955547 yd/s up to 60.148 yd/s
//   down (benilla-wotlk `player/state.rs`, the reference's constants), keeping the ground speed and
//   direction it left with; MSG_MOVE_JUMP starts it, heartbeats follow while falling, and
//   MSG_MOVE_FALL_LAND ends it. Under FALLING (0x1000) the packet carries the fall time and the jump:
//   zspeed (down-positive), the direction's cos and sin, the ground speed (benilla-wotlk
//   `messages/movement.rs` JumpInfo, read 0x4f4e82). Swimming and collision with buildings are not
//   here yet.

import { OPCODES } from "../generated/protocol.ts";
import { PacketWriter } from "../net/PacketWriter.ts";

export const MOVE = {
  forward: 0x1, backward: 0x2, strafeLeft: 0x4, strafeRight: 0x8, turnLeft: 0x10, turnRight: 0x20, walking: 0x100, root: 0x800, falling: 0x1000,
  canFly: 0x1000000, waterWalk: 0x10000000, slowFall: 0x20000000, hover: 0x40000000,
} as const;
/** The player's step-up height and the snap slack (benilla-wotlk player/state.rs STEP_UP_HEIGHT, STEP_SNAP_SLACK). */
export const STEP_UP_HEIGHT = 1.0;
export const STEP_SLACK = 1 / 36;
/** The body's radius against walls (the reference's capsule, CAPSULE_RADIUS). */
const BODY_RADIUS = 1 / 3;
const DIRECTIONS = MOVE.forward | MOVE.backward | MOVE.strafeLeft | MOVE.strafeRight;
export const GRAVITY = 19.291105;
export const JUMP_SPEED = 7.955547;
export const TERMINAL_VELOCITY = 60.148003;
/** The fall speed's cap under slow fall (MOVE.slowFall; Wow.exe 0x986e10 reads 7.0 at 0xb2d9ec instead of 60.148). */
export const SLOW_FALL_VELOCITY = 7.0;
/** A drop deeper than this under the feet starts a fall (a step down is followed). */
const STEP_DOWN = 0.9;

export interface Jump { zspeed: number; cos: number; sin: number; xySpeed: number }
const HEARTBEAT_MS = 500;

export interface Speeds { walk: number; run: number; runBack: number; turn: number; swim: number; swimBack: number; flight: number; flightBack: number; pitch: number }
export const DEFAULT_SPEEDS: Speeds = { walk: 2.5, run: 7.0, runBack: 4.5, turn: 3.141594, swim: 4.722222, swimBack: 2.5, flight: 7.0, flightBack: 4.5, pitch: 3.141594 };

export interface MoverPosition { map: number; x: number; y: number; z: number; facing: number }

export interface MoverHost {
  /** The unit moved: the character, or a vehicle it drives (read on every packet). */
  readonly guid: bigint;
  send(opcode: number, payload: Uint8Array): void;
  /** The ground under a column for a body at height z (terrain or a building's floor), if loaded. */
  ground(x: number, y: number, z: number): number | undefined;
  /** Where a segment first meets a wall (0..1 of its length), if it does. */
  blocked?(from: readonly number[], to: readonly number[]): number | undefined;
  now(): number;
}

export class Mover {
  readonly #host: MoverHost;
  position: MoverPosition;
  flags = 0;
  speeds: Speeds = { ...DEFAULT_SPEEDS };
  autoRun = false;
  #held = new Set<string>();
  #lastHeartbeat = 0;
  #facingSent: number;
  /** While falling: the vertical speed (up-positive), when the fall began, and the jump it left with. */
  #vz = 0;
  #fallStart = 0;
  #jump: Jump | undefined;

  constructor(host: MoverHost, position: MoverPosition) {
    this.#host = host;
    this.position = { ...position };
    this.#facingSent = position.facing;
  }

  /** The server placed the character (login, teleport): local movement starts again from there. */
  placed(position: MoverPosition): void {
    this.position = { ...position };
    this.#facingSent = position.facing;
  }

  /** A movement binding went down or up ("forward", "backward", "strafeLeft", …). */
  key(name: "forward" | "backward" | "strafeLeft" | "strafeRight" | "turnLeft" | "turnRight", down: boolean): void {
    if (down) this.#held.add(name);
    else this.#held.delete(name);
    if (name === "forward" || name === "backward") this.autoRun = this.autoRun && !down && name !== "backward";
    this.#apply();
  }

  /**
   * Both mouse buttons held over the world (Wow.exe 0x5fa170: the input control bits 0x1 and 0x2 together
   * count as moving, 0x600090) run forward; their start ends autorun (0x5fa3d1 clears bit 0x1000).
   */
  mouseRun(on: boolean): void {
    if (on === this.#mouseRun) return;
    this.#mouseRun = on;
    if (on) this.autoRun = false;
    this.#apply();
  }
  #mouseRun = false;

  toggleAutoRun(): void {
    this.autoRun = !this.autoRun;
    this.#apply();
  }

  /** JumpOrAscendStart: a jump from the ground, carrying on in the direction and at the speed it moves. */
  jump(): void {
    if (this.flags & MOVE.falling) return;
    this.#startFall(JUMP_SPEED);
    this.#send(OPCODES.MSG_MOVE_JUMP);
  }

  #startFall(upSpeed: number): void {
    const { cos, sin, speed } = this.#groundVelocity();
    this.#vz = upSpeed;
    this.#fallStart = this.#host.now();
    this.#jump = { zspeed: -upSpeed, cos, sin, xySpeed: speed };
    this.flags |= MOVE.falling;
  }

  /** The speed the character moves at now: 0 standing, else the speed of its movement (GetUnitSpeed). */
  currentSpeed(): number {
    return this.#groundVelocity().speed;
  }

  /** The direction and speed the held keys move in on the ground. */
  #groundVelocity(): { cos: number; sin: number; speed: number } {
    let ahead = 0, left = 0;
    if (this.flags & MOVE.forward) ahead += 1;
    if (this.flags & MOVE.backward) ahead -= 1;
    if (this.flags & MOVE.strafeLeft) left += 1;
    if (this.flags & MOVE.strafeRight) left -= 1;
    const facing = this.position.facing;
    if (ahead === 0 && left === 0) return { cos: Math.cos(facing), sin: Math.sin(facing), speed: 0 };
    const angle = facing + Math.atan2(left, ahead);
    const speed = ahead < 0 ? this.speeds.runBack : this.flags & MOVE.walking ? this.speeds.walk : this.speeds.run;
    return { cos: Math.cos(angle), sin: Math.sin(angle), speed };
  }

  toggleRun(): void {
    this.flags ^= MOVE.walking;
    this.#send((this.flags & MOVE.walking) ? OPCODES.MSG_MOVE_SET_WALK_MODE : OPCODES.MSG_MOVE_SET_RUN_MODE);
  }

  /** Reports the position now (MSG_MOVE_HEARTBEAT), as the client does before an area trigger. */
  heartbeat(): void {
    this.#send(OPCODES.MSG_MOVE_HEARTBEAT);
  }

  /** The mouse turned the character (right-button look): facing only. */
  face(facing: number): void {
    this.position.facing = normalizeAngle(facing);
  }

  /** The flags the held keys mean; each change goes to the server as its own packet. */
  #apply(): void {
    const held = this.#held;
    // In the air the keys change the flags (and what is sent), not the arc.
    let flags = this.flags & ~(DIRECTIONS | MOVE.turnLeft | MOVE.turnRight);
    const forward = held.has("forward") || this.autoRun || this.#mouseRun;
    if (forward && !held.has("backward")) flags |= MOVE.forward;
    if (held.has("backward") && !forward) flags |= MOVE.backward;
    if (held.has("strafeLeft") && !held.has("strafeRight")) flags |= MOVE.strafeLeft;
    if (held.has("strafeRight") && !held.has("strafeLeft")) flags |= MOVE.strafeRight;
    if (held.has("turnLeft") && !held.has("turnRight")) flags |= MOVE.turnLeft;
    if (held.has("turnRight") && !held.has("turnLeft")) flags |= MOVE.turnRight;
    const before = this.flags;
    this.flags = flags;
    const changed = (mask: number) => (before & mask) !== (flags & mask);
    if (changed(MOVE.forward | MOVE.backward)) {
      this.#send(flags & MOVE.forward ? OPCODES.MSG_MOVE_START_FORWARD : flags & MOVE.backward ? OPCODES.MSG_MOVE_START_BACKWARD : OPCODES.MSG_MOVE_STOP);
    }
    if (changed(MOVE.strafeLeft | MOVE.strafeRight)) {
      this.#send(flags & MOVE.strafeLeft ? OPCODES.MSG_MOVE_START_STRAFE_LEFT : flags & MOVE.strafeRight ? OPCODES.MSG_MOVE_START_STRAFE_RIGHT : OPCODES.MSG_MOVE_STOP_STRAFE);
    }
    if (changed(MOVE.turnLeft | MOVE.turnRight)) {
      this.#send(flags & MOVE.turnLeft ? OPCODES.MSG_MOVE_START_TURN_LEFT : flags & MOVE.turnRight ? OPCODES.MSG_MOVE_START_TURN_RIGHT : OPCODES.MSG_MOVE_STOP_TURN);
    }
  }

  /** One frame: turn, move, follow the ground or fall, and the heartbeat or a facing report. */
  update(seconds: number): void {
    const p = this.position;
    if (this.flags & MOVE.turnLeft) p.facing = normalizeAngle(p.facing + this.speeds.turn * seconds);
    if (this.flags & MOVE.turnRight) p.facing = normalizeAngle(p.facing - this.speeds.turn * seconds);
    if (this.flags & MOVE.falling) {
      this.#fall(seconds);
      return;
    }
    let ahead = 0, left = 0;
    if (this.flags & MOVE.forward) ahead += 1;
    if (this.flags & MOVE.backward) ahead -= 1;
    if (this.flags & MOVE.strafeLeft) left += 1;
    if (this.flags & MOVE.strafeRight) left -= 1;
    // Rooted (SMSG_FORCE_MOVE_ROOT): turning only.
    if ((ahead !== 0 || left !== 0) && !(this.flags & MOVE.root)) {
      const speed = ahead < 0 ? this.speeds.runBack : this.flags & MOVE.walking ? this.speeds.walk : this.speeds.run;
      const length = Math.hypot(ahead, left);
      const step = (speed * seconds) / length;
      // Facing 0 looks north (+x); left of that is west (+y).
      const [cos, sin] = [Math.cos(p.facing), Math.sin(p.facing)];
      const dx = (ahead * cos - left * sin) * step, dy = (ahead * sin + left * cos) * step;
      const [mx, my] = this.#slide(dx, dy);
      p.x += mx;
      p.y += my;
      const ground = this.#host.ground(p.x, p.y, p.z);
      if (ground !== undefined && ground < p.z - STEP_DOWN) {
        // Off an edge: falling from here, with the speed it walked at.
        this.#startFall(0);
        this.#send(OPCODES.MSG_MOVE_HEARTBEAT);
        return;
      }
      if (ground !== undefined) p.z = ground;
    }
    const now = this.#host.now();
    if (this.flags & DIRECTIONS) {
      if (now - this.#lastHeartbeat >= HEARTBEAT_MS) this.#send(OPCODES.MSG_MOVE_HEARTBEAT);
    } else if (!(this.flags & (MOVE.turnLeft | MOVE.turnRight)) && Math.abs(angleBetween(p.facing, this.#facingSent)) > 0.0001) {
      this.#send(OPCODES.MSG_MOVE_SET_FACING);
    }
  }

  /**
   * A step against the walls: the body's radius tested just above the height it can step up and at
   * chest height; blocked, it slides along whichever axis is free, else it stays. What is lower than
   * the step height the body climbs (the ground follows it). An approximation of the reference's
   * capsule sweep (benilla-wotlk player/state.rs: radius 1/3, height 2.03, step up 1.0 yards for the
   * player); doodads and units do not block yet.
   */
  #slide(dx: number, dy: number): [number, number] {
    const blocked = this.#host.blocked;
    if (!blocked) return [dx, dy];
    const p = this.position;
    const free = (mx: number, my: number) => {
      const length = Math.hypot(mx, my);
      if (length === 0) return true;
      const reach = (length + BODY_RADIUS) / length;
      for (const h of [STEP_UP_HEIGHT + STEP_SLACK, 1.5]) {
        if (blocked([p.x, p.y, p.z + h], [p.x + mx * reach, p.y + my * reach, p.z + h]) !== undefined) return false;
      }
      return true;
    };
    if (free(dx, dy)) return [dx, dy];
    if (free(dx, 0)) return [dx, 0];
    if (free(0, dy)) return [0, dy];
    return [0, 0];
  }

  /** A frame in the air: the arc under gravity, a heartbeat every 500 ms, the landing on the ground. */
  #fall(seconds: number): void {
    const p = this.position;
    const jump = this.#jump!;
    const [mx, my] = this.#slide(jump.cos * jump.xySpeed * seconds, jump.sin * jump.xySpeed * seconds);
    p.x += mx;
    p.y += my;
    this.#vz = Math.max(-((this.flags & MOVE.slowFall) ? SLOW_FALL_VELOCITY : TERMINAL_VELOCITY), this.#vz - GRAVITY * seconds);
    p.z += this.#vz * seconds;
    const ground = this.#host.ground(p.x, p.y, p.z);
    const now = this.#host.now();
    if (ground !== undefined && p.z <= ground && this.#vz <= 0) {
      p.z = ground;
      this.#send(OPCODES.MSG_MOVE_FALL_LAND);
      this.flags &= ~MOVE.falling;
      this.#jump = undefined;
      return;
    }
    if (now - this.#lastHeartbeat >= HEARTBEAT_MS) this.#send(OPCODES.MSG_MOVE_HEARTBEAT);
  }

  #send(opcode: number): void {
    const p = this.position;
    const now = this.#host.now();
    this.#lastHeartbeat = now;
    this.#facingSent = p.facing;
    const falling = (this.flags & MOVE.falling) !== 0;
    const fallTime = falling || opcode === OPCODES.MSG_MOVE_FALL_LAND ? Math.floor(now - this.#fallStart) : 0;
    this.#host.send(opcode, movementPacket(this.#host.guid, this.flags, Math.floor(now) >>> 0, p, fallTime, falling ? this.#jump : undefined));
  }

  /**
   * A knockback (SMSG_MOVE_KNOCK_BACK, Wow.exe 0x7307a0 case 0xef -> 0x72d1b0): direction cos and sin,
   * horizontal speed and the vertical one as the jump keeps it (down-positive; AzerothCore sends
   * -speedZ). The character falls along that arc from here, and answers CMSG_MOVE_KNOCK_BACK_ACK
   * (packed GUID, counter, MovementInfo with the jump; AzerothCore HandleMoveKnockBackAck).
   */
  knockBack(cos: number, sin: number, xySpeed: number, zspeed: number, counter: number, ack: number): void {
    this.#vz = -zspeed;
    this.#fallStart = this.#host.now();
    this.#jump = { zspeed, cos, sin, xySpeed };
    this.flags |= MOVE.falling;
    this.#acknowledge(ack, counter);
  }

  /** Rooted or free again (SMSG_FORCE_MOVE_[UN]ROOT, 0x6eed70): the ROOT flag, then the _ACK. */
  root(on: boolean, counter: number, ack: number): void {
    if (on) this.flags |= MOVE.root;
    else this.flags &= ~MOVE.root;
    this.#acknowledge(ack, counter);
  }

  /**
   * A movement state the server sets or clears (Wow.exe 0x7307a0: SMSG_MOVE_WATER_WALK / LAND_WALK ->
   * 0x6eed70, FEATHER_FALL / NORMAL_FALL -> 0x6eee50, SET_HOVER / UNSET_HOVER -> 0x6eeef0, SET_CAN_FLY /
   * UNSET_CAN_FLY -> 0x6ef060): the flag, then the _ACK with the counter, MovementInfo and f32 1 or 0
   * (0x6ed512: fld1 / fldz; 0x7151f0 names the opcodes that carry the float). Not built: what water
   * walking and hovering do to the character's height.
   */
  setState(flag: number, on: boolean, counter: number, ack: number): void {
    if (on) this.flags = (this.flags | flag) >>> 0;
    else this.flags = (this.flags & ~flag) >>> 0;
    this.#acknowledge(ack, counter, (writer) => writer.f32(on ? 1 : 0));
  }

  /** The collision height (SMSG_MOVE_SET_COLLISION_HGT, a mount's): kept and acknowledged with the height. */
  collisionHeight = 0;
  setCollisionHeight(height: number, counter: number, ack: number): void {
    this.collisionHeight = height;
    this.#acknowledge(ack, counter, (writer) => writer.f32(height));
  }

  /** An acknowledgement: packed GUID, u32 counter, MovementInfo (and what follows, for a speed). */
  #acknowledge(opcode: number, counter: number, tail?: (writer: PacketWriter) => void): void {
    const p = this.position;
    const now = this.#host.now();
    const falling = (this.flags & MOVE.falling) !== 0;
    const info = movementPacket(this.#host.guid, this.flags, Math.floor(now) >>> 0, p, falling ? Math.floor(now - this.#fallStart) : 0, falling ? this.#jump : undefined);
    const guid = new PacketWriter().packedGuid(this.#host.guid).toUint8Array();
    const writer = new PacketWriter().packedGuid(this.#host.guid).u32(counter).bytes(info.subarray(guid.length));
    tail?.(writer);
    this.#host.send(opcode, writer.toUint8Array());
  }

  /**
   * A speed the server sets (SMSG_FORCE_*_SPEED_CHANGE, Wow.exe 0x732450 -> 0x7307a0): it holds from
   * now, and the client answers with the counter, its MovementInfo and the speed (AzerothCore
   * HandleForceSpeedChangeAck: packed GUID, u32 counter, MovementInfo, f32).
   */
  forceSpeed(kind: keyof Speeds, speed: number, counter: number, ack: number): void {
    this.speeds = { ...this.speeds, [kind]: speed };
    this.#acknowledge(ack, counter, (writer) => writer.f32(speed));
  }
}

/** Packed GUID and MovementInfo, as the client sends its own movement; the jump under FALLING. */
export function movementPacket(guid: bigint, flags: number, time: number, p: { x: number; y: number; z: number; facing: number },
  fallTime = 0, jump?: Jump): Uint8Array {
  const writer = new PacketWriter().packedGuid(guid).u32(flags).u16(0).u32(time).f32(p.x).f32(p.y).f32(p.z).f32(p.facing).u32(fallTime >>> 0);
  if (flags & MOVE.falling && jump) writer.f32(jump.zspeed).f32(jump.cos).f32(jump.sin).f32(jump.xySpeed);
  return writer.toUint8Array();
}

export function normalizeAngle(angle: number): number {
  const full = Math.PI * 2;
  return ((angle % full) + full) % full;
}

function angleBetween(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}
