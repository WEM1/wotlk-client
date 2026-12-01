// The player's auto attack (src/world/Melee.ts): start and stop, and the server's refusals of a
// swing as the client shows them (benilla-wotlk swing_refusal.rs).
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { Melee, attackTarget, startAttack } from "../src/world/Melee.ts";

const ME = 0x10n, MOB = 0xf130_0000_0c35_0001n;
const TEXT: Record<string, string> = { ERR_BADATTACKPOS: "<ERR_BADATTACKPOS>", ERR_BADATTACKFACING: "<ERR_BADATTACKFACING>" };

function setup(sheath = 1) {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const events: unknown[][] = [];
  const sent: number[] = [];
  const session = {
    on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; },
    send: (opcode: number, payload: Uint8Array) => { sent.push(opcode); payloads.push(payload); },
  };
  const payloads: Uint8Array[] = [];
  const melee = new Melee({
    session: session as never,
    player: ME, target: () => MOB, sheath: () => sheath,
    participant: (guid) => ({ guid, name: undefined, flags: 0 }),
    token: (guid) => (guid === ME ? "player" : guid === MOB ? "target" : undefined),
    emit: (event, ...args) => events.push([event, ...args]),
    log: () => {},
    text: (name) => TEXT[name],
  });
  const receive = (opcode: number, payload = new PacketWriter()) => handlers.get(opcode)!({ opcode, payload: payload.toUint8Array() });
  const errors = () => events.filter((e) => e[0] === "UI_ERROR_MESSAGE").map((e) => e[1]);
  return { melee, receive, events, sent, payloads, errors };
}

test("an auto attacking unit holds its weapons drawn; the player's attack draws at once", () => {
  const { melee, receive, sent, payloads } = setup(0);
  receive(OPCODES.SMSG_ATTACKSTART, new PacketWriter().u64(MOB).u64(ME));
  assert.equal(melee.engaged(MOB), true);
  assert.equal(melee.engaged(ME), false);
  // 0x6e2610: CMSG_ATTACKSWING, then the sheath to 1 (CMSG_SET_SHEATHED), before the server answers.
  melee.attack(MOB);
  assert.deepEqual(sent, [OPCODES.CMSG_ATTACKSWING, OPCODES.CMSG_SET_SHEATHED]);
  assert.deepEqual([...payloads[1]!], [1, 0, 0, 0], "sheath state 1, melee drawn");
  receive(OPCODES.SMSG_ATTACKSTART, new PacketWriter().u64(ME).u64(MOB));
  assert.equal(melee.engaged(ME), true);
  assert.equal(sent.length, 2, "nothing more on the server's answer");
  receive(OPCODES.SMSG_ATTACKSTOP, new PacketWriter().packedGuid(MOB).packedGuid(ME).u32(0));
  assert.equal(melee.engaged(MOB), false);
  melee.forget(ME);
  assert.equal(melee.engaged(ME), false);
  // Already drawn: nothing to tell; from ranged (2) it draws the melee weapon.
  const drawn = setup(1);
  drawn.melee.attack(MOB);
  assert.deepEqual(drawn.sent, [OPCODES.CMSG_ATTACKSWING]);
  const ranged = setup(2);
  ranged.melee.attack(MOB);
  assert.deepEqual(ranged.sent, [OPCODES.CMSG_ATTACKSWING, OPCODES.CMSG_SET_SHEATHED]);
});

/** SMSG_ATTACKERSTATEUPDATE: a plain hit of `damage` by `attacker` on `victim`. */
function swing(attacker: bigint, victim: bigint, damage: number): PacketWriter {
  return new PacketWriter().u32(0x2).packedGuid(attacker).packedGuid(victim).u32(damage).u32(0).u8(1).u32(1).f32(damage).u32(0).u8(1).u32(0).u32(0);
}

test("out of range: 'too far away' on the next frame, again every 4 s, until a swing lands", () => {
  const { melee, receive, errors } = setup();
  receive(OPCODES.SMSG_ATTACKSTART, new PacketWriter().u64(ME).u64(MOB));
  receive(OPCODES.SMSG_ATTACKSWING_NOTINRANGE);
  assert.deepEqual(errors(), [], "not in the packet handler");
  melee.frame(1000);
  assert.deepEqual(errors(), ["<ERR_BADATTACKPOS>"]);
  melee.frame(4999);
  assert.equal(errors().length, 1);
  melee.frame(5000);
  assert.equal(errors().length, 2);
  // A second refusal shows at once.
  receive(OPCODES.SMSG_ATTACKSWING_BADFACING);
  melee.frame(5100);
  assert.deepEqual(errors().slice(2), ["<ERR_BADATTACKFACING>"]);
  // The player's swing lands: no more messages.
  receive(OPCODES.SMSG_ATTACKERSTATEUPDATE, swing(ME, MOB, 7));
  melee.frame(20000);
  assert.equal(errors().length, 3);
});

test("a refusal shows only while the attack runs; the mob's swings do not clear it", () => {
  const { melee, receive, errors } = setup();
  receive(OPCODES.SMSG_ATTACKSWING_NOTINRANGE);
  melee.frame(1000);
  assert.deepEqual(errors(), [], "no attack running");
  receive(OPCODES.SMSG_ATTACKSTART, new PacketWriter().u64(ME).u64(MOB));
  receive(OPCODES.SMSG_ATTACKERSTATEUPDATE, swing(MOB, ME, 3));
  melee.frame(1100);
  assert.equal(errors().length, 1);
});

test("a dead or unattackable target ends the attack silently", () => {
  for (const opcode of [OPCODES.SMSG_ATTACKSWING_DEADTARGET, OPCODES.SMSG_ATTACKSWING_CANT_ATTACK, OPCODES.SMSG_CANCEL_COMBAT]) {
    const { melee, receive, events, sent, errors } = setup();
    receive(OPCODES.SMSG_ATTACKSTART, new PacketWriter().u64(ME).u64(MOB));
    assert.equal(melee.attacking, MOB);
    receive(opcode);
    melee.frame(1000);
    assert.equal(melee.attacking, undefined);
    assert.deepEqual(sent, [OPCODES.CMSG_ATTACKSTOP]);
    assert.deepEqual(events.map((e) => e[0]), ["PLAYER_ENTER_COMBAT", "PLAYER_LEAVE_COMBAT"]);
    assert.deepEqual(errors(), []);
  }
});

test("the Attack action turns the auto attack on at the target, and off while it runs there", () => {
  const { melee, receive, sent } = setup();
  melee.toggle();
  assert.deepEqual(sent, [OPCODES.CMSG_ATTACKSWING], "already drawn (sheath 1 in this setup)");
  receive(OPCODES.SMSG_ATTACKSTART, new PacketWriter().u64(ME).u64(MOB));
  melee.toggle();
  assert.deepEqual(sent, [OPCODES.CMSG_ATTACKSWING, OPCODES.CMSG_ATTACKSTOP]);
});

test("starting an attack is a protected action; stopping one and a running attack are not asked about", () => {
  const calls: string[] = [];
  const auto = { attacking: undefined as bigint | undefined, attack: (guid?: bigint) => calls.push(`attack ${guid}`), toggle: () => calls.push("toggle") };
  let asked = 0;
  const refuse = () => { asked++; return false; };
  const allow = () => { asked++; return true; };
  attackTarget(auto, MOB, ME, refuse);
  assert.deepEqual(calls, [], "a refused start does nothing");
  attackTarget(auto, MOB, ME, allow);
  assert.deepEqual(calls, ["toggle"]);
  auto.attacking = MOB;
  asked = 0;
  attackTarget(auto, MOB, ME, refuse);
  assert.deepEqual(calls, ["toggle", "toggle"], "stopping the attack on the target needs no permission");
  assert.equal(asked, 0);
  startAttack(auto, MOB, ME, allow);
  assert.deepEqual(calls, ["toggle", "toggle"], "StartAttack does nothing while an attack runs");
  auto.attacking = undefined;
  startAttack(auto, ME, ME, refuse);
  assert.deepEqual(calls.at(-1), `attack ${ME}`, "the player as the target is not asked about (Wow.exe refuses it elsewhere)");
  startAttack(auto, MOB, ME, refuse);
  assert.deepEqual(calls.at(-1), `attack ${ME}`, "a refused StartAttack does nothing");
});
