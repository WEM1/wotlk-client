// 4 × 4 matrices for the 3D world, column-major as WebGL takes them.

export type Mat4 = Float32Array;

export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

export function lookAt(eye: readonly number[], target: readonly number[], up: readonly number[]): Mat4 {
  const z = normalize([eye[0]! - target[0]!, eye[1]! - target[1]!, eye[2]! - target[2]!]);
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  const out = new Float32Array(16);
  out[0] = x[0]!; out[4] = x[1]!; out[8] = x[2]!;
  out[1] = y[0]!; out[5] = y[1]!; out[9] = y[2]!;
  out[2] = z[0]!; out[6] = z[1]!; out[10] = z[2]!;
  out[12] = -dot(x, eye); out[13] = -dot(y, eye); out[14] = -dot(z, eye);
  out[15] = 1;
  return out;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function cross(a: readonly number[], b: readonly number[]): number[] {
  return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
}

export function dot(a: readonly number[], b: readonly number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

export function normalize(v: readonly number[]): number[] {
  const length = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
  return [v[0]! / length, v[1]! / length, v[2]! / length];
}

/** A point through a matrix (w divided out). */
export function transformPoint(m: Mat4, p: readonly number[]): number[] {
  const x = p[0]!, y = p[1]!, z = p[2]!;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  return [
    (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w,
    (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w,
    (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w,
  ];
}

/** The six frustum planes (a, b, c, d; inside where a·x + b·y + c·z + d >= 0) of a view-projection matrix. */
export function frustumPlanes(m: Mat4): number[][] {
  const row = (i: number) => [m[i]!, m[4 + i]!, m[8 + i]!, m[12 + i]!];
  const [r0, r1, r2, r3] = [row(0), row(1), row(2), row(3)];
  const planes = [
    r3.map((v, i) => v + r0[i]!), r3.map((v, i) => v - r0[i]!),
    r3.map((v, i) => v + r1[i]!), r3.map((v, i) => v - r1[i]!),
    r3.map((v, i) => v + r2[i]!), r3.map((v, i) => v - r2[i]!),
  ];
  return planes.map((p) => {
    const length = Math.hypot(p[0]!, p[1]!, p[2]!) || 1;
    return p.map((v) => v / length);
  });
}

export function sphereVisible(planes: readonly number[][], x: number, y: number, z: number, radius: number): boolean {
  for (const p of planes) if (p[0]! * x + p[1]! * y + p[2]! * z + p[3]! < -radius) return false;
  return true;
}

/** The inverse of a 4 × 4 matrix (undefined when singular). */
export function invert(m: Mat4): Mat4 | undefined {
  const out = new Float32Array(16);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = Array.from(m);
  const b00 = a00! * a11! - a01! * a10!, b01 = a00! * a12! - a02! * a10!, b02 = a00! * a13! - a03! * a10!;
  const b03 = a01! * a12! - a02! * a11!, b04 = a01! * a13! - a03! * a11!, b05 = a02! * a13! - a03! * a12!;
  const b06 = a20! * a31! - a21! * a30!, b07 = a20! * a32! - a22! * a30!, b08 = a20! * a33! - a23! * a30!;
  const b09 = a21! * a32! - a22! * a31!, b10 = a21! * a33! - a23! * a31!, b11 = a22! * a33! - a23! * a32!;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return undefined;
  const d = 1 / det;
  out[0] = (a11! * b11 - a12! * b10 + a13! * b09) * d; out[1] = (a02! * b10 - a01! * b11 - a03! * b09) * d;
  out[2] = (a31! * b05 - a32! * b04 + a33! * b03) * d; out[3] = (a22! * b04 - a21! * b05 - a23! * b03) * d;
  out[4] = (a12! * b08 - a10! * b11 - a13! * b07) * d; out[5] = (a00! * b11 - a02! * b08 + a03! * b07) * d;
  out[6] = (a32! * b02 - a30! * b05 - a33! * b01) * d; out[7] = (a20! * b05 - a22! * b02 + a23! * b01) * d;
  out[8] = (a10! * b10 - a11! * b08 + a13! * b06) * d; out[9] = (a01! * b08 - a00! * b10 - a03! * b06) * d;
  out[10] = (a30! * b04 - a31! * b02 + a33! * b00) * d; out[11] = (a21! * b02 - a20! * b04 - a23! * b00) * d;
  out[12] = (a11! * b07 - a10! * b09 - a12! * b06) * d; out[13] = (a00! * b09 - a01! * b07 + a02! * b06) * d;
  out[14] = (a31! * b01 - a30! * b03 - a32! * b00) * d; out[15] = (a20! * b03 - a21! * b01 + a22! * b00) * d;
  return out;
}
