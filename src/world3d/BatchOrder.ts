// The order alpha-blended M2 batches draw in, as the client sorts them: Wow.exe 0x821a20 fills one
// record per batch, 0x81ef30 compares two records:
//   1. the model's distance from the eye (record field 4), the far one first;
//   2. priority plane (skin batch +1) ascending;
//   3. the distance of the batch's sort point (record field 5), the far one first;
//   4. material layer (skin batch +0x0c) ascending; ties keep the skin's order.
// The sort point is the submesh's sort centre (+0x20) moved with its bone (+0x12); a batch with flag
// 0x1 takes its sphere's near side, 0x2 its far side (radius +0x2c times the bone's scale), and those
// two count negative behind the eye.

import type { M2Batch } from "./M2.ts";
import { multiply, transformPoint, type Mat4 } from "./Matrix.ts";

/** Record field 5: the squared distance of a batch's sort point from the eye (negative behind it for flags 0x1 / 0x2). */
export function batchDistance(batch: M2Batch, bones: Float32Array | undefined, matrix: Mat4, eye: readonly number[], viewProjection: Mat4): number {
  const b = batch.sortBone * 16;
  const bone = bones && b + 16 <= bones.length ? bones.subarray(b, b + 16) : undefined;
  const place = bone ? multiply(matrix, bone) : matrix;
  let p = transformPoint(place, batch.sortCenter);
  const squared = () => (p[0]! - eye[0]!) ** 2 + (p[1]! - eye[1]!) ** 2 + (p[2]! - eye[2]!) ** 2;
  if ((batch.sortFlags & 3) === 0) return squared();
  const scale = Math.hypot(place[0]!, place[1]!, place[2]!) * batch.sortRadius;
  const to = [p[0]! - eye[0]!, p[1]! - eye[1]!, p[2]! - eye[2]!];
  const length = Math.hypot(to[0]!, to[1]!, to[2]!);
  const sign = (batch.sortFlags & 1) !== 0 ? -1 : 1;
  if (length > 1e-6) p = p.map((v, i) => v + sign * scale * to[i]! / length);
  const w = viewProjection[3]! * p[0]! + viewProjection[7]! * p[1]! + viewProjection[11]! * p[2]! + viewProjection[15]!;
  return w < 0 ? -squared() : squared();
}

/** A blended batch to draw: what it belongs to, and its record's distances. */
export interface BlendedDraw<T> { batch: M2Batch; index: number; modelDistance: number; distance: number; owner: T }

/** 0x81ef30's order. */
export function compareBlended<T>(a: BlendedDraw<T>, b: BlendedDraw<T>): number {
  return b.modelDistance - a.modelDistance || a.batch.priority - b.batch.priority || b.distance - a.distance || a.batch.layer - b.batch.layer || a.index - b.index;
}

/**
 * A frame's blended batches from every renderer of M2s (doodads, units, held items, spell effect
 * models), drawn together once all opaque geometry is down, as the client draws a scene's M2s
 * from one list (0x821a20 walks the scene's models). Each entry draws itself (its own program,
 * buffers, bones and state).
 */
export class BlendedQueue {
  readonly draws: BlendedDraw<() => void>[] = [];
  /** How many batches the last flush drew. */
  drawn = 0;

  push(batch: M2Batch, index: number, modelDistance: number, distance: number, draw: () => void): void {
    this.draws.push({ batch, index, modelDistance, distance, owner: draw });
  }

  /** Draws everything queued, back to front, and empties the queue. */
  flush(): void {
    this.draws.sort(compareBlended);
    for (const draw of this.draws) draw.owner();
    this.drawn = this.draws.length;
    this.draws.length = 0;
  }
}

/** One model's blended batches in the client's order (`bones` its pose, `matrix` its place). */
export function blendedOrder(batches: readonly M2Batch[], bones: Float32Array, matrix: Mat4, eye: readonly number[], viewProjection: Mat4): M2Batch[] {
  return batches.map((batch, index) => ({ batch, index, modelDistance: 0, distance: batchDistance(batch, bones, matrix, eye, viewProjection), owner: undefined }))
    .sort(compareBlended).map((draw) => draw.batch);
}
