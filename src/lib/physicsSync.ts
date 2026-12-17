/* ==========================================================================
   DSH-ZW-DYNAMIC-BALANCE-001 · P4: MuJoCo ↔ three.js pose conversion.

   Pure, framework-free helpers used by the 3D viewport to place the GLB root at
   the MuJoCo pelvis pose and to draw the estimate overlay (CoM / CoP / support /
   foot contact / capture point).

   Coordinate systems
   ------------------
   MuJoCo world : x forward, y left, z up (right-handed). Ground z = 0.
   three.js world: robot faces +X, up is +Y, ground y = 0. Robot faces +X.
   Change of basis C: (x, y, z)_mj -> (x, z, -y)_three   (a rotation about +X by -90°).

   The GLB (Unitree H1, Menagerie) is authored Z-up with its root node `pelvis`
   at local (0, 0, 1.06); `gltf.scene` is rotated by C at load. Because the root
   node's internal coordinates ARE the MuJoCo pelvis body frame:
     - root orientation  R_root = C · R_pelvis               (q_root = q_C ⊗ q_mj)
     - root position     p_root = C · (p_pelvis - R_pelvis · p_pelvisLocal)
   so the pelvis node lands at C · p_pelvis in the three world.
   ========================================================================== */

export type Vec3 = [number, number, number];
export type QuatWXYZ = [number, number, number, number];

export interface RootPoseThree {
  /** Root object position in three world coordinates. */
  position: Vec3;
  /** Root object orientation (w, x, y, z) in three world coordinates. */
  quaternion: QuatWXYZ;
}

/** q_C: rotation about +X by -90° that maps MuJoCo (x,y,z) to three (x,z,-y). */
export const Q_C: QuatWXYZ = [Math.SQRT1_2, -Math.SQRT1_2, 0, 0];
/** Pelvis root node rest offset inside the GLB (Z-up, metres) — from the GLB JSON. */
export const PELVIS_LOCAL: Vec3 = [0, 0, 1.06];

/** World-vector change of basis: MuJoCo (x, y, z) -> three (x, z, -y). */
export function mujocoToThree(v: Vec3): Vec3 {
  return [v[0], v[2], -v[1]];
}

export function qMul(a: QuatWXYZ, b: QuatWXYZ): QuatWXYZ {
  const [w1, x1, y1, z1] = a;
  const [w2, x2, y2, z2] = b;
  return [
    w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
    w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
    w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
  ];
}

export function qConj(q: QuatWXYZ): QuatWXYZ {
  return [q[0], -q[1], -q[2], -q[3]];
}

export function qNorm(q: QuatWXYZ): QuatWXYZ {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Rotate a vector by a unit quaternion (w,x,y,z). */
export function qRotate(q: QuatWXYZ, v: Vec3): Vec3 {
  const [w, x, y, z] = q;
  const [vx, vy, vz] = v;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/** Orientation of a MuJoCo body expressed in three-world coordinates: R_three = C · R_mj · Cᵀ. */
export function mujocoOrientationToThree(q: QuatWXYZ): QuatWXYZ {
  return qNorm(qMul(qMul(Q_C, qNorm(q)), qConj(Q_C)));
}

/** Root object orientation for a MuJoCo pelvis orientation: R_root = C · R_pelvis. */
export function rootQuaternionFromPelvis(q: QuatWXYZ): QuatWXYZ {
  return qNorm(qMul(Q_C, qNorm(q)));
}

/**
 * GLB root pose for a MuJoCo pelvis pose (world position + orientation, w,x,y,z).
 * `pelvisLocal` is the pelvis node's rest offset inside the GLB (default (0,0,1.06)).
 */
export function rootPoseFromPelvis(pelvisPos: Vec3, pelvisQuat: QuatWXYZ, pelvisLocal: Vec3 = PELVIS_LOCAL): RootPoseThree {
  const q = qNorm(pelvisQuat);
  const rp = qRotate(q, pelvisLocal);
  const rootPosMj: Vec3 = [pelvisPos[0] - rp[0], pelvisPos[1] - rp[1], pelvisPos[2] - rp[2]];
  return { position: mujocoToThree(rootPosMj), quaternion: rootQuaternionFromPelvis(q) };
}

/** Convert a quaternion (w,x,y,z) to an XYZ Euler triple in degrees (for readouts/tests). */
export function quatToEulerDeg(q: QuatWXYZ): Vec3 {
  const [w, x, y, z] = qNorm(q);
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  const d = 180 / Math.PI;
  return [roll * d, pitch * d, yaw * d];
}

/** Estimate overlay payload (all coordinates in MuJoCo world). */
export interface PhysicsOverlay {
  com: Vec3 | null;
  cop: [number, number] | null;
  capturePoint: [number, number] | null;
  support: { x_min: number; x_max: number; y_min: number; y_max: number } | null;
  feet: { left: Vec3 | null; right: Vec3 | null };
  contacts: { left: boolean; right: boolean };
}

export interface RootPoseInput {
  /** MuJoCo pelvis world position (m). */
  pos: Vec3;
  /** MuJoCo pelvis orientation (w, x, y, z). */
  quat: QuatWXYZ;
}
