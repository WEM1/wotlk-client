// Draws what spells show (src/world/SpellVisuals.ts): each playing kit's effect models on their
// units' attachment points or in the world, with their particles, and the missiles in flight.
//
// The models' animation by stage, after the client as Onixaz/benilla-wotlk traced it
// (entities/spell_fx/lifecycle.rs): every effect model starts on its Stand (AnimationData 0); a
// one-shot kit (cast, impact) ends after one pass; a held kit (precast, channel) repeats it until
// the hold ends; an aura's state kit plays its birth, then Hold (158) repeating if the model has
// it, and Decay (159) once when the aura goes. A model without the attachment its slot names
// draws nothing, as in the client. Once a model ends, its emitters stop and the particles still
// alive play out. A world effect is planted once at the unit's feet with its facing. A missile
// flies straight from the caster's source attachment to the target's destination attachment
// (both from SpellVisual; the middle of the unit when it has none), turned along its flight.

import { findSequence } from "./M2Animation.ts";
import { multiply, type Mat4 } from "./Matrix.ts";
import { ParticleEmitter, Vertices, type ParticleDraw, type ParticleRenderer } from "./Particles.ts";
import type { EffectModel, UnitRenderer } from "./UnitRenderer.ts";
import { WORLD_EFFECT } from "../data/SpellVisualTables.ts";
import type { ActiveKit, Missile } from "../world/SpellVisuals.ts";

const ANIMATION = { stand: 0, hold: 158, decay: 159 } as const;
/** How long a model without animations shows, in ms. */
const FALLBACK_SPAN = 1000;
/** How long an effect may wait for its model before it is given up, in ms. */
const PENDING_TIMEOUT = 10_000;

interface Instance {
  model: string;
  scale: number;
  attachment: number;
  /** A world effect's place, fixed at its first frame. */
  planted: Mat4 | undefined;
  emitters: ParticleEmitter[] | undefined;
  /** The model's part being played: birth (Stand), hold, decay; over once its model has ended. */
  phase: "birth" | "hold" | "decay" | "over";
  since: number;
  /** The last frame the emitters were placed in (for the particles that outlive the model). */
  frame: Mat4[];
}

interface Flight { emitters: ParticleEmitter[] | undefined; frames: Mat4[]; ended: boolean }

export interface EffectView {
  viewProjection: Mat4;
  /** The camera's right and up axes in the world. */
  right: readonly number[];
  up: readonly number[];
}

export class SpellEffects {
  readonly #units: UnitRenderer;
  readonly #particles: ParticleRenderer;
  /** The particles' vertices, kept from frame to frame. */
  readonly #vertices = new Vertices();
  readonly #instances = new WeakMap<ActiveKit, Instance[]>();
  readonly #flights = new WeakMap<Missile, Flight>();
  /** Emitters whose model is gone: their particles play out. */
  readonly #leftovers: { emitters: ParticleEmitter[]; frames: Mat4[] }[] = [];
  #last = performance.now();
  /** How many effect models and particles were drawn last frame. */
  drawn = { models: 0, particles: 0 };

  constructor(units: UnitRenderer, particles: ParticleRenderer) {
    this.#units = units;
    this.#particles = particles;
  }

  /** `beforeParticles`: runs once the effect models are queued, before the particles draw (the frame's blended list). */
  render(kits: readonly ActiveKit[], missiles: readonly Missile[], view: EffectView, beforeParticles?: () => void): void {
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - this.#last) / 1000));
    this.#last = now;
    const vertices = this.#vertices;
    vertices.clear();
    const draws: ParticleDraw[] = [];
    this.drawn = { models: 0, particles: 0 };
    const emit = (emitters: ParticleEmitter[], frames: Mat4[], scale: number) => {
      emitters.forEach((emitter, i) => {
        const frame = frames[i];
        if (!frame) return;
        const first = vertices.length / 9;
        emitter.quads(frame, view.right, view.up, scale, 1, vertices);
        const count = vertices.length / 9 - first;
        if (count > 0) draws.push({ texture: emitter.def.texture, blend: emitter.def.blend, first, count });
        this.drawn.particles += emitter.particles.length;
      });
    };
    for (const active of kits) {
      let instances = this.#instances.get(active);
      if (!instances) {
        instances = active.kit.effects.map((effect) => ({
          model: effect.model, scale: effect.scale, attachment: effect.attachment, planted: undefined, emitters: undefined, phase: "birth" as const, since: active.start, frame: [],
        }));
        this.#instances.set(active, instances);
      }
      let alive = false;
      for (const instance of instances) {
        if (this.#instance(active, instance, now, dt, emit)) alive = true;
      }
      if (!alive && (active.ended !== undefined || active.stage === "oneShot" || instances.length === 0)) active.done = true;
    }
    for (const missile of missiles) this.#missile(missile, now, dt, emit);
    for (let i = this.#leftovers.length - 1; i >= 0; i--) {
      const left = this.#leftovers[i]!;
      for (const [k, emitter] of left.emitters.entries()) emitter.update(dt, left.frames[k]!, 0, 0, [], true);
      emit(left.emitters, left.frames, 1);
      if (left.emitters.every((emitter) => emitter.particles.length === 0)) this.#leftovers.splice(i, 1);
    }
    beforeParticles?.();
    this.#particles.render(vertices, draws, view.viewProjection);
  }

  /** One effect model of a kit for this frame; false once it has ended and its particles are gone. */
  #instance(active: ActiveKit, instance: Instance, now: number, dt: number, emit: (emitters: ParticleEmitter[], frames: Mat4[], scale: number) => void): boolean {
    const model = this.#units.effectModel(instance.model);
    if (!model) return now - active.start < PENDING_TIMEOUT;
    // Where it is.
    let place: Mat4 | undefined;
    if (active.point) {
      const { x, y, z, facing } = active.point;
      place = rotationAt(x, y, z, facing);
    } else if (active.unit !== undefined) {
      if (instance.attachment === WORLD_EFFECT) {
        if (!instance.planted) {
          const unit = this.#units.unitFrame(active.unit);
          if (unit) instance.planted = unit.matrix;
        }
        place = instance.planted;
      } else place = this.#units.attachmentMatrix(active.unit, instance.attachment);
    }
    if (!place) return now - active.start < PENDING_TIMEOUT && instance.phase !== "over";
    const matrix = instance.scale !== 1 ? multiply(place, scaling(instance.scale)) : place;
    // Which part of its animation plays.
    const { sequence, time, over } = this.#pose(active, instance, model, now);
    if (!instance.emitters) instance.emitters = model.effects.emitters.map((def) => new ParticleEmitter(def));
    const ending = over || instance.phase === "over";
    let bones: Float32Array | undefined;
    if (!ending) {
      bones = this.#units.drawEffect(instance.model, matrix, sequence, time);
      this.drawn.models++;
    }
    instance.frame = model.effects.emitters.map((def, i) => {
      if (!bones) return instance.frame[i] ?? matrix;
      const b = def.bone * 16;
      return def.bone < model.skeleton.bones.length ? multiply(matrix, bones.subarray(b, b + 16)) : matrix;
    });
    instance.emitters.forEach((emitter, i) => emitter.update(dt, instance.frame[i]!, sequence, time, model.skeleton.globalSequences, ending));
    emit(instance.emitters, instance.frame, instance.scale);
    if (ending) {
      instance.phase = "over";
      return instance.emitters.some((emitter) => emitter.particles.length > 0);
    }
    return true;
  }

  /** The sequence and time an effect model plays now, and whether it has ended. */
  #pose(active: ActiveKit, instance: Instance, model: EffectModel, now: number): { sequence: number; time: number; over: boolean } {
    const sequences = model.skeleton.sequences;
    const find = (id: number) => findSequence(model.skeleton, id);
    let stand = find(ANIMATION.stand);
    if (stand < 0 && sequences.length > 0) stand = 0;
    const length = (index: number) => sequences[index]?.duration || FALLBACK_SPAN;
    const loops = (index: number) => ((sequences[index]?.flags ?? 0) & 1) === 0;
    if (instance.phase === "over") return { sequence: stand, time: 0, over: true };
    if (active.stage === "oneShot") {
      const time = now - active.start;
      return { sequence: stand, time: Math.min(time, length(stand) - 1), over: time >= length(stand) };
    }
    if (active.stage === "hold") {
      if (active.ended !== undefined) return { sequence: stand, time: 0, over: true };
      return { sequence: stand, time: (now - active.start) % length(stand), over: false };
    }
    // An aura's state: birth, hold, decay.
    const hold = find(ANIMATION.hold), decay = find(ANIMATION.decay);
    if (active.ended !== undefined && instance.phase !== "decay") {
      if (decay < 0) return { sequence: stand, time: 0, over: true };
      instance.phase = "decay";
      instance.since = active.ended;
    }
    if (instance.phase === "decay") {
      const time = now - instance.since;
      return { sequence: decay, time: Math.min(time, length(decay) - 1), over: time >= length(decay) };
    }
    if (instance.phase === "birth" && hold >= 0 && now - active.start >= length(stand)) {
      instance.phase = "hold";
      instance.since = active.start + length(stand);
    }
    if (instance.phase === "hold") return { sequence: hold, time: (now - instance.since) % length(hold), over: false };
    const time = now - active.start;
    return { sequence: stand, time: loops(stand) ? time % length(stand) : Math.min(time, length(stand) - 1), over: false };
  }

  /** A missile for this frame: where it is now, its model turned along its flight, its trail. */
  #missile(missile: Missile, now: number, dt: number, emit: (emitters: ParticleEmitter[], frames: Mat4[], scale: number) => void): void {
    const point = (unit: bigint | undefined, attachment: number | undefined): [number, number, number] | undefined => {
      if (unit === undefined) return undefined;
      const at = attachment !== undefined ? this.#units.attachmentMatrix(unit, attachment) : undefined;
      if (at) return [at[12]!, at[13]!, at[14]!];
      const frame = this.#units.unitFrame(unit);
      return frame && [frame.matrix[12]!, frame.matrix[13]!, frame.matrix[14]! + frame.top / 2];
    };
    missile.from ??= point(missile.source, missile.sourceAttachment);
    const to = point(missile.target, missile.targetAttachment) ?? (missile.to && [missile.to.x, missile.to.y, missile.to.z]) ?? missile.at;
    if (!missile.from || !to) {
      if (now - missile.start > PENDING_TIMEOUT) missile.arrived = true;
      return;
    }
    const total = Math.hypot(to[0] - missile.from[0], to[1] - missile.from[1], to[2] - missile.from[2]);
    const travelled = ((now - missile.start) / 1000) * missile.speed;
    const f = total > 0 ? Math.min(1, travelled / total) : 1;
    const at: [number, number, number] = [missile.from[0] + (to[0] - missile.from[0]) * f, missile.from[1] + (to[1] - missile.from[1]) * f, missile.from[2] + (to[2] - missile.from[2]) * f];
    missile.at = at;
    let flight = this.#flights.get(missile);
    if (!flight) this.#flights.set(missile, (flight = { emitters: undefined, frames: [], ended: false }));
    const model = this.#units.effectModel(missile.model);
    if (f >= 1) {
      missile.arrived = true;
      if (flight.emitters && !flight.ended) this.#leftovers.push({ emitters: flight.emitters, frames: flight.frames });
      flight.ended = true;
      return;
    }
    if (!model) return;
    const dx = to[0] - missile.from[0], dy = to[1] - missile.from[1], dz = to[2] - missile.from[2];
    const yaw = Math.atan2(dy, dx), pitch = Math.atan2(dz, Math.hypot(dx, dy));
    const matrix = multiply(multiply(rotationAt(at[0], at[1], at[2], yaw), pitchMatrix(pitch)), scaling(missile.scale));
    let stand = findSequence(model.skeleton, ANIMATION.stand);
    if (stand < 0 && model.skeleton.sequences.length > 0) stand = 0;
    const time = (now - missile.start) % (model.skeleton.sequences[stand]?.duration || FALLBACK_SPAN);
    const bones = this.#units.drawEffect(missile.model, matrix, stand, time);
    this.drawn.models++;
    flight.emitters ??= model.effects.emitters.map((def) => new ParticleEmitter(def));
    flight.frames = model.effects.emitters.map((def) => {
      const b = def.bone * 16;
      return bones && def.bone < model.skeleton.bones.length ? multiply(matrix, bones.subarray(b, b + 16)) : matrix;
    });
    flight.emitters.forEach((emitter, i) => emitter.update(dt, flight.frames[i]!, stand, time, model.skeleton.globalSequences, false));
    emit(flight.emitters, flight.frames, missile.scale);
  }
}

/** A place in the world turned about z by `facing`. */
function rotationAt(x: number, y: number, z: number, facing: number): Mat4 {
  const c = Math.cos(facing), s = Math.sin(facing);
  return Float32Array.of(c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x, y, z, 1);
}

/** A turn about y that lifts +x by `pitch`. */
function pitchMatrix(pitch: number): Mat4 {
  const c = Math.cos(pitch), s = Math.sin(pitch);
  return Float32Array.of(c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1);
}

function scaling(k: number): Mat4 {
  return Float32Array.of(k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1);
}
