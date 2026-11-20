// The game camera: orbits a pivot above the character at a distance, looking at it.
//
// Values from Onixaz/benilla-wotlk (traced from 12340): the vertical field of view is π/2 × 0.6 =
// 54° at any aspect (`benilla-world/src/view.rs`, 0x607cb0, 0x6bf370); the pitch is clamped to
// ±89°; the pivot is the model's head height, 1.8 yards before a model is attached
// (`benilla-app/src/player/camera.rs`). The distance is the client's own `cameraDistance` CVar.
// World axes: x north, y west, z up; a facing of 0 looks north, growing towards west.

import { lookAt, multiply, perspective, type Mat4 } from "./Matrix.ts";

export const CAMERA_FOV_Y = (Math.PI / 2) * 0.6;
export const PITCH_LIMIT = (89 * Math.PI) / 180;
export const PIVOT_HEIGHT = 1.8;

/** Seconds the camera takes back out after a pull-in (Wow.exe float at 0xa4040c: 2.0). */
const RETURN_SECONDS = 2;
/** How far a hit must come inside the arm to start a return (0xa1e354: 1/9 yard). */
const RETURN_SLACK = 0.1111111119389534;
/** Where a return starts past the hit (0xa1ea80: 0.1111120656). */
const RETURN_LEAD = 0.1111120656132698;

/**
 * The camera's distance after world collision, kept apart from the zoom so the chosen distance
 * survives an obstruction (the client's camera arm, 0x606f90, stepped at 0x603d30, as
 * benilla-wotlk's player/camera.rs CollisionArm traced it; its three constants read from Wow.exe):
 * a hit pulls the camera in at once; once clear it comes back to the zoom over two seconds on the
 * cosine smoothstep. A hit during the return restarts it, so it runs whole from the frame the arm
 * comes clear.
 */
export class CollisionArm {
  #length: number | undefined;
  #return: { from: number; elapsed: number } | undefined;

  /** One frame: `open` is how far the way out is clear, `full` the zoom, `seconds` since the last. */
  step(open: number, full: number, seconds: number): number {
    if (this.#return) {
      this.#return.elapsed += seconds;
      const s = this.#return.elapsed / RETURN_SECONDS;
      if (s < 1) this.#length = this.#return.from + (full - this.#return.from) * ((1 - Math.cos(Math.PI * s)) / 2);
      else { this.#return = undefined; this.#length = full; }
    } else this.#length = full;
    const seated = Math.min(open, this.#length);
    if (this.#length - seated > RETURN_SLACK) {
      this.#length = seated + RETURN_LEAD;
      this.#return = { from: this.#length, elapsed: 0 };
    }
    return seated;
  }
}

export class Camera {
  /** The point the camera looks at (the character's feet; the pivot is above it). */
  target: [number, number, number] = [0, 0, 0];
  /** Where the camera looks from, as an angle around the pivot: the direction it looks in. */
  yaw = 0;
  /** Down is positive. */
  pitch = 0.3;
  distance = 5.55;
  near = 0.2;
  far = 1000;

  eye(): [number, number, number] {
    const [x, y, z] = this.target;
    const pivotZ = z + PIVOT_HEIGHT;
    const horizontal = Math.cos(this.pitch) * this.distance;
    return [x - Math.cos(this.yaw) * horizontal, y - Math.sin(this.yaw) * horizontal, pivotZ + Math.sin(this.pitch) * this.distance];
  }

  view(): Mat4 {
    const [x, y, z] = this.target;
    return lookAt(this.eye(), [x, y, z + PIVOT_HEIGHT], [0, 0, 1]);
  }

  viewProjection(aspect: number): Mat4 {
    return multiply(perspective(CAMERA_FOV_Y, aspect, this.near, this.far), this.view());
  }

  turn(yaw: number, pitch: number): void {
    this.yaw = (this.yaw + yaw) % (Math.PI * 2);
    this.pitch = Math.min(PITCH_LIMIT, Math.max(-PITCH_LIMIT, this.pitch + pitch));
  }
}
