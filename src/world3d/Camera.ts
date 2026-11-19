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
