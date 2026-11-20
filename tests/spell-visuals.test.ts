// What spells show (src/world/SpellVisuals.ts), the effect tracks (src/world3d/M2Effects.ts) and
// particle emission (src/world3d/Particles.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import type { SpellVisual, SpellVisualKit, SpellVisualTables } from "../src/data/SpellVisualTables.ts";
import { SpellVisuals } from "../src/world/SpellVisuals.ts";
import { sampleLife, type EmitterDef } from "../src/world3d/M2Effects.ts";
import { ParticleEmitter, Vertices } from "../src/world3d/Particles.ts";
import type { Track } from "../src/world3d/M2Animation.ts";

const CASTER = 0x2an, TARGET = 0xf130_0000_4500_0001n;
const FIREBALL = 133, SHOUT = 6673, DETECT = 18950;

const kit = (animation: number | undefined, model: string): SpellVisualKit => ({ startAnimation: undefined, animation, effects: [{ attachment: 0x16, model, scale: 1 }] });
const KITS = new Map<number, SpellVisualKit>([[1, kit(51, "precast.m2")], [2, kit(54, "cast.m2")], [3, kit(undefined, "impact.m2")], [4, kit(undefined, "state.m2")], [5, kit(undefined, "done.m2")]]);
const visual = (overrides: Partial<SpellVisual>): SpellVisual => ({
  precast: 0, cast: 0, impact: 0, state: 0, stateDone: 0, channel: 0, missileModel: 0, missileDestination: undefined, missileSource: undefined,
  casterImpact: 0, targetImpact: 0, instantArea: 0, impactArea: 0, persistentArea: 0, ...overrides,
});
const VISUALS = new Map<number, SpellVisual>([[10, visual({ precast: 1, cast: 2, impact: 3, missileModel: 7 })], [20, visual({ state: 4, stateDone: 5 })], [30, visual({ state: 4 })]]);
const TABLES = {
  visual: (id: number) => VISUALS.get(id),
  kit: (id: number) => KITS.get(id),
  effect: (id: number) => (id === 7 ? { model: "missile.m2", scale: 1 } : undefined),
} as unknown as SpellVisualTables;
const SPELLS = new Map([[FIREBALL, { visual: 10, speed: 20, auraVision: 0 }], [SHOUT, { visual: 20, speed: 0, auraVision: 0 }], [DETECT, { visual: 30, speed: 0, auraVision: 0x20 }]]);

function setup() {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  let now = 1000;
  const auras = new Map<bigint, number[]>();
  let vision = 0;
  const visuals = new SpellVisuals({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; } },
    now: () => now,
    spell: (id) => SPELLS.get(id),
    vision: () => vision,
    want: async () => {},
    tables: () => TABLES,
    auras: () => auras,
    areas: () => [],
    log: () => {},
  });
  const receive = (opcode: number, payload: PacketWriter) => handlers.get(opcode)!({ opcode, payload: payload.toUint8Array() });
  return { visuals, receive, auras, advance: (ms: number) => { now += ms; }, see: (mask: number) => { vision = mask; } };
}

test("spell visuals: precast held while casting, then the cast kit, a missile to the target and its impact on arrival", () => {
  const { visuals, receive } = setup();
  receive(OPCODES.SMSG_SPELL_START, new PacketWriter().packedGuid(CASTER).packedGuid(CASTER).u8(1).u32(FIREBALL).u32(0).i32(3000).u32(0x2).packedGuid(TARGET));
  assert.deepEqual(visuals.kits.map((each) => [each.kit, each.stage, each.unit]), [[KITS.get(1), "hold", CASTER]]);
  assert.deepEqual(visuals.animation(CASTER), { id: 51, since: 1000, loop: true, hold: `${CASTER}` }, "the caster plays the precast's animation while it lasts");
  // SMSG_SPELL_GO: one hit, no misses, the unit target.
  receive(OPCODES.SMSG_SPELL_GO, new PacketWriter().packedGuid(CASTER).packedGuid(CASTER).u8(1).u32(FIREBALL).u32(0x100).u32(0).u8(1).u64(TARGET).u8(0).u32(0x2).packedGuid(TARGET));
  assert.ok(visuals.kits[0]!.ended !== undefined, "the precast ends");
  assert.deepEqual(visuals.kits.slice(1).map((each) => [each.kit, each.stage, each.unit]), [[KITS.get(2), "oneShot", CASTER]]);
  assert.equal(visuals.animation(CASTER)?.id, 54, "then the cast kit's animation, once");
  assert.deepEqual(visuals.missiles.map((each) => [each.model, each.source, each.target, each.speed]), [["missile.m2", CASTER, TARGET, 20]]);
  // The renderer says it arrived: the impact plays on the target.
  visuals.missiles[0]!.arrived = true;
  visuals.update();
  assert.equal(visuals.missiles.length, 0);
  assert.deepEqual(visuals.kits.filter((each) => each.unit === TARGET).map((each) => [each.kit, each.stage]), [[KITS.get(3), "oneShot"]]);
});

test("spell visuals: a failed cast ends its precast; an aura shows its state kit, and the state-done kit as it goes", () => {
  const { visuals, receive, auras, advance } = setup();
  receive(OPCODES.SMSG_SPELL_START, new PacketWriter().packedGuid(CASTER).packedGuid(CASTER).u8(1).u32(FIREBALL).u32(0).i32(3000).u32(0));
  receive(OPCODES.SMSG_SPELL_FAILED_OTHER, new PacketWriter().packedGuid(CASTER).u8(1).u32(FIREBALL).u8(0));
  assert.ok(visuals.kits[0]!.ended !== undefined);
  assert.equal(visuals.animation(CASTER), undefined);
  auras.set(TARGET, [SHOUT]);
  visuals.update();
  const state = visuals.kits.find((each) => each.stage === "state")!;
  assert.equal(state.kit, KITS.get(4));
  advance(500);
  auras.set(TARGET, []);
  visuals.update();
  assert.equal(state.ended, 1500, "the state ends with its aura");
  assert.ok(visuals.kits.some((each) => each.kit === KITS.get(5) && each.stage === "oneShot"), "the state-done kit plays once");
});

test("spell visuals: a detection aura's state kit shows only to a player with that vision", () => {
  const { visuals, auras, see } = setup();
  auras.set(TARGET, [DETECT]);
  visuals.update();
  assert.equal(visuals.kits.length, 0, "a guard's stealth detection eye is hidden from who cannot detect stealth");
  see(0x20);
  visuals.update();
  assert.deepEqual(visuals.kits.map((each) => each.kit), [KITS.get(4)]);
});

test("M2 particle life channels: two keys span the life, three split at the middle key, one is constant", () => {
  assert.deepEqual(sampleLife({ times: [0, 0.2], values: [[0], [10]] }, 0.5, [1]), [5], "two keys: the whole life, whatever their times");
  const three = { times: [0, 0.25, 1], values: [[0], [1], [0]] };
  assert.deepEqual(sampleLife(three, 0.125, [1]), [0.5]);
  assert.deepEqual(sampleLife(three, 0.625, [1]), [0.5]);
  assert.deepEqual(sampleLife({ times: [0], values: [[7, 8]] }, 0.9, [1, 1]), [7, 8]);
  assert.deepEqual(sampleLife({ times: [], values: [] }, 0.5, [1, 1]), [1, 1]);
});

const constant = (value: number): Track => ({ globalSequence: -1, times: [Uint32Array.of(0)], values: [Float32Array.of(value)] });
const emitter = (overrides: Partial<EmitterDef>): EmitterDef => ({
  flags: 0, position: [0, 0, 0], bone: 0, texture: undefined, blend: 4, shape: 1, rows: 1, columns: 1,
  speed: constant(0), speedVariation: constant(0), latitude: constant(0), longitude: constant(0), gravity: constant(0), lifespan: constant(1),
  rate: constant(10), areaLength: constant(2), areaWidth: constant(4), zSource: constant(0), enabled: constant(1),
  lifespanVary: 0, rateVary: 0, scaleVary: [0, 0], tailTime: 0, drag: 0, baseSpin: 0, baseSpinVary: 0, spin: 0, spinVary: 0,
  color: { times: [], values: [] }, alpha: { times: [], values: [] }, scale: { times: [], values: [] }, headCell: { times: [], values: [] }, tailCell: { times: [], values: [] },
  ...overrides,
});
const IDENTITY = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);

test("M2 particles: rate · dt births on a plane (length along y, width along x after the emitter's 90° turn), aged out after their life", () => {
  const plane = new ParticleEmitter(emitter({ speed: constant(1) }));
  for (let i = 0; i < 10; i++) plane.update(0.05, IDENTITY, 0, 0, [], false);
  assert.equal(plane.particles.length, 5, "10 a second for half a second");
  for (const p of plane.particles) {
    assert.ok(Math.abs(p.x) <= 2 + 1e-6 && Math.abs(p.y) <= 1 + 1e-6, "inside ±½ width on x, ±½ length on y");
    assert.ok(p.vz > 0.99, "straight up without a cone");
  }
  for (let i = 0; i < 25; i++) plane.update(0.05, IDENTITY, 0, 0, [], true);
  assert.equal(plane.particles.length, 0, "draining: no births, the old ones die after a second");
  // A burst emitter births trunc(rate) once as its gate opens.
  const burst = new ParticleEmitter(emitter({ flags: 0x8000, rate: constant(7.9) }));
  burst.update(0.016, IDENTITY, 0, 0, [], false);
  burst.update(0.016, IDENTITY, 0, 0, [], false);
  assert.equal(burst.particles.length, 7);
  // Quads: two triangles per live particle.
  const vertices = new Vertices();
  burst.quads(IDENTITY, [1, 0, 0], [0, 0, 1], 1, 1, vertices);
  assert.equal(vertices.length, 7 * 6 * 9);
});

test("spell visuals: a dynamic object shows its spell's persistent area model while it exists", () => {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const area = { guid: 0xf1000000_00000001n, spellId: 99, position: { x: 1, y: 2, z: 3, facing: 0.5 } };
  let areas = [area];
  const kits = new Map<number, SpellVisualKit>([[8, { startAnimation: undefined, animation: undefined, effects: [{ attachment: 0x13, model: "base.m2", scale: 1 }, { attachment: -1, model: "consecration.m2", scale: 2 }] }]]);
  const visuals = new SpellVisuals({
    session: { on: (opcode, handler) => { handlers.set(opcode, handler); return () => {}; } },
    now: () => 0, spell: (id) => (id === 99 ? { visual: 40, speed: 0, auraVision: 0 } : undefined), vision: () => 0, want: async () => {},
    tables: () => ({ visual: (id: number) => (id === 40 ? visual({ persistentArea: 8 }) : undefined), kit: (id: number) => kits.get(id), effect: () => undefined }) as unknown as SpellVisualTables,
    auras: () => [], areas: () => areas, log: () => {},
  });
  visuals.update();
  assert.deepEqual(visuals.kits.map((each) => [each.kit.effects.map((effect) => effect.model), each.point, each.stage]), [[["consecration.m2"], area.position, "hold"]], "the world effect before the base slot");
  areas = [];
  visuals.update();
  assert.ok(visuals.kits[0]!.ended !== undefined, "gone with its object");
});
