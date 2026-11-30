// skeleton.js — pure-maths core for procedurally animated, ragdoll-capable humanoids.
// No three.js, no DOM, no allocation per frame (typed arrays + numbers only). Runs in Node and the browser.
//
// CONVENTIONS
//   Model space: Y up, character faces +Z, character's LEFT is +X, feet on y = 0. Metres, radians.
//   Quaternions are (x, y, z, w). Matrices are column-major 4x4 (three.js / WebGL layout).
//   Bones (NB = 18):  0 hips 1 spine 2 chest 3 neck 4 head 5 jaw | 6 upperArmL 7 foreArmL 8 handL |
//                     9 upperArmR 10 foreArmR 11 handR | 12 thighL 13 shinL 14 footL | 15 thighR 16 shinR 17 footR
//   Points (NP = 23): 0..17 = the joint (head end) of each bone, then 18 handTipL 19 handTipR 20 toeL 21 toeR 22 headTop.
//   A pose is MODEL-SPACE DELTA ROTATIONS: pose.q[i] is bone i's rotation relative to its rest orientation,
//   expressed in its parent's (rotated) model axes. World delta wq[i] = wq[parent] * q[i]; wq[0] = root * q[0].
//   Joint position: wp[i] = wp[parent] + sq[parent] * (rest[i] - rest[parent]) * ws[parent]   (sq = wq * restCorrection).
//   Skin matrix i = T(wp[i]) * R(sq[i]) * ws[i] * T(-rest[i])  ==  animatedWorld * inverseBind, so a mesh authored in
//   model space in the rig's rest pose is skinned directly (identity at rest). Root: R = Ry(yaw) * Rx(pitch) * Rz(roll),
//   pivot = model origin (between the feet); pose.hip is an extra model-space translation of the hips joint (bob/crouch).
//
// API
//   createRig({height = 1.78, joints, tips, jawTip}) -> rig     canonical rest pose, or one built from 18 joint positions
//   restCorrection(rig, ref = canonical rig, bones = limbs)     T/A-pose rig -> driven by canonical animation
//   createPose() / resetPose(pose)                              pose = {pos, yaw, pitch, roll, hip, q, s | wq, sq, wp, ws, pwp}
//   fk(rig, pose)                                               -> pose.wq, pose.sq, pose.wp (23 points), pose.ws
//   skin(rig, pose, out, offset)                                18 mat4 (288 floats) from the last fk()
//   solvePose(rig, pose, out, offset)                           fk + skin
//   setBoneEuler(pose, bone, pitchX, yawY, rollZ)               local delta from Euler angles (R = Ry * Rx * Rz)
//   setBoneWorld(pose, bone, x, y, z, w)                        local delta so that the bone's WORLD delta is the given quat
//   ikTwoBone(out6, a, target, pole, l1, l2, soft)              raw analytic solve: mid + end positions, returns reached
//   ikLimb(rig, pose, upperBone, tx,ty,tz, px,py,pz, soft = 0)  writes q[upper], q[upper+1], re-runs FK for that limb
//   ikLimbV(rig, pose, upperBone, v, o, soft = 0)               same, target = v[o..o+2], pole = v[o+3..o+5]
//   lookAt(rig, pose, tx,ty,tz, weight, neckShare, maxYaw, maxPitch)   clamped neck + head deltas, re-runs FK for the head
//   lookAtV(rig, pose, v, o, weight, ...)                       same, target = v[o..o+2]
//   createRagdoll(opts) -> rd                                   poolable, rig independent
//   ragdollStart(rd, rig, pose, prevWp, dt, vx, vy, vz)         take over from the animated pose (after fk) with velocities
//   ragdollStep(rd, dt, walls, nWalls) -> asleep                fixed sub-steps; walls = [cx, cz, nx, nz, halfWidth, height] * n
//   ragdollImpulse(rd, point, vx, vy, vz)                       velocity change (m/s) on one particle
//   ragdollImpulseAt(rd, x,y,z, vx,vy,vz, radius) -> point      velocity change on the nearest particle, falling off with distance
//   ragdollToPose(rd, rig, pose)                                particles -> pose (then solvePose as usual)
//   ragdollEnergy(rd) / ragdollHinge(rd, limb)                  energy (J) / knee-elbow bend (m), for tests and tuning
//   createHit() / rayZones(rig, pose, ox,oy,oz, dx,dy,dz, maxT, hit) -> bool      nearest hit {zone, bone, index, t, point}
//   rayZonesV(rig, pose, ray, o, maxT, hit)                     same, origin = ray[o..o+2], direction = ray[o+3..o+5]
//
// GARBAGE   Nothing here allocates per call (no objects, arrays or closures; state lives in typed arrays). One JS-engine
//   caveat: V8 boxes a computed double (12-16 B) when it is passed to a function the JIT did not inline, and boxes every
//   double while code is still interpreted (the first ~100 ms of use). Internally the larger helpers exchange numbers
//   through typed-array scratch, and the two small ones that take doubles (qmulT, qrotT) get inlined (measured). The ...V
//   forms take their vectors from a typed array for the same reason; the scalar forms are thin wrappers around them
//   (free when the JIT inlines the wrapper, a few boxed numbers per call otherwise). Check: alloc.mjs.
//
// TYPICAL FRAME (animated):   pose.pwp.set(pose.wp); set pose.pos/yaw/q[...]; fk(rig, pose);
//                             ikLimb(...legs/arms); lookAt(...); skin(rig, pose, boneMatrices, slot * 288);
// DEATH:                      ragdollStart(rd, rig, pose, pose.pwp, dt); ragdollImpulseAt(rd, hit.point..., shot dir * speed);
// TYPICAL FRAME (ragdoll):    const was = rd.asleep; ragdollStep(rd, dt, walls);   // returns true once settled (asleep)
//                             if (!was) { ragdollToPose(rd, rig, pose); solvePose(rig, pose, mats, o); }
//                             (an asleep ragdoll costs nothing: its last matrices and hit zones stay valid)
// WARM-UP:                    run one throw-away ragdoll for ~2 simulated seconds and a few hundred solvePose / ikLimb /
//                             lookAt calls behind the loading screen so the JIT has compiled everything before play.

export const NB = 18;
export const NP = 23;
export const BONE = {
  HIPS: 0, SPINE: 1, CHEST: 2, NECK: 3, HEAD: 4, JAW: 5,
  UPPER_ARM_L: 6, FORE_ARM_L: 7, HAND_L: 8, UPPER_ARM_R: 9, FORE_ARM_R: 10, HAND_R: 11,
  THIGH_L: 12, SHIN_L: 13, FOOT_L: 14, THIGH_R: 15, SHIN_R: 16, FOOT_R: 17,
};
export const POINT = { HAND_TIP_L: 18, HAND_TIP_R: 19, TOE_L: 20, TOE_R: 21, HEAD_TOP: 22 };
export const PARENT = new Int8Array([-1, 0, 1, 2, 3, 4, 2, 6, 7, 2, 9, 10, 0, 12, 13, 0, 15, 16]);
// point at which each bone ends (-1: jaw, which has its own tail stored on the rig only)
export const TAIL = new Int8Array([1, 2, 3, 4, 22, -1, 7, 8, 18, 10, 11, 19, 13, 14, 20, 16, 17, 21]);
// extra tip point owned by a bone (-1: none)
const TIP = new Int8Array([-1, -1, -1, -1, 22, -1, -1, -1, 18, -1, -1, 19, -1, -1, 20, -1, -1, 21]);
const LIMB_BONES = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const REF_HEIGHT = 1.78;

// ------------------------------------------------------------------------------------------ scratch + small maths
// Results of the internal helpers land in T, and the larger helpers take their inputs from V (typed arrays): a double
// passed to or returned from a function that the JIT did not inline is boxed on the heap, so they never travel that way.
const T = new Float64Array(4);
const V = new Float64Array(16);
const A = new Float64Array(8); // arguments of the scalar convenience forms on their way to the ...V forms

function qmulT(ax, ay, az, aw, bx, by, bz, bw) {
  T[0] = aw * bx + ax * bw + ay * bz - az * by;
  T[1] = aw * by - ax * bz + ay * bw + az * bx;
  T[2] = aw * bz + ax * by - ay * bx + az * bw;
  T[3] = aw * bw - ax * bx - ay * by - az * bz;
}

function qrotT(qx, qy, qz, qw, vx, vy, vz) {
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  T[0] = vx + qw * tx + (qy * tz - qz * ty);
  T[1] = vy + qw * ty + (qz * tx - qx * tz);
  T[2] = vz + qw * tz + (qx * ty - qy * tx);
}

// Array forms (any mix of Float32Array / Float64Array; the output may alias an input): nothing but references and small
// integers crosses the call, so they stay allocation-free even where the JIT declines to inline them.
function qmulA(A, a, B, b, O, o) { // O = A * B
  const ax = A[a], ay = A[a + 1], az = A[a + 2], aw = A[a + 3], bx = B[b], by = B[b + 1], bz = B[b + 2], bw = B[b + 3];
  O[o] = aw * bx + ax * bw + ay * bz - az * by;
  O[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  O[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  O[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
function qmulCA(A, a, B, b, O, o) { // O = conjugate(A) * B
  const ax = -A[a], ay = -A[a + 1], az = -A[a + 2], aw = A[a + 3], bx = B[b], by = B[b + 1], bz = B[b + 2], bw = B[b + 3];
  O[o] = aw * bx + ax * bw + ay * bz - az * by;
  O[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  O[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  O[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
function qrotA(Q, q, X, x, O, o) { // O = Q rotating the vector X
  const qx = Q[q], qy = Q[q + 1], qz = Q[q + 2], qw = Q[q + 3], vx = X[x], vy = X[x + 1], vz = X[x + 2];
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  O[o] = vx + qw * tx + (qy * tz - qz * ty);
  O[o + 1] = vy + qw * ty + (qz * tx - qx * tz);
  O[o + 2] = vz + qw * tz + (qx * ty - qy * tx);
}

// shortest-arc rotation taking unit vector a = V[0..2] to unit vector b = V[3..5]
function qfromToT() {
  const ax = V[0], ay = V[1], az = V[2], bx = V[3], by = V[4], bz = V[5];
  const d = ax * bx + ay * by + az * bz;
  if (d < -0.999999) { // antiparallel: half a turn about any axis perpendicular to a
    let px, py, pz;
    if (Math.abs(ax) < 0.9) { px = 0; py = -az; pz = ay; } else { px = az; py = 0; pz = -ax; }
    const l = 1 / Math.sqrt(px * px + py * py + pz * pz);
    T[0] = px * l; T[1] = py * l; T[2] = pz * l; T[3] = 0;
    return;
  }
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx, w = 1 + d;
  const l = 1 / Math.sqrt(cx * cx + cy * cy + cz * cz + w * w);
  T[0] = cx * l; T[1] = cy * l; T[2] = cz * l; T[3] = w * l;
}

// rotation matrix (row-major in V[6..14]) -> quaternion
function qfromMatT() {
  const m00 = V[6], m01 = V[7], m02 = V[8], m10 = V[9], m11 = V[10], m12 = V[11], m20 = V[12], m21 = V[13], m22 = V[14];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2; w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2; w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2; w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4;
  }
  const l = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  T[0] = x * l; T[1] = y * l; T[2] = z * l; T[3] = w * l;
}

// orientation of the frame whose X axis is along l = V[0..2] and whose Y axis is u = V[3..5] made perpendicular to it
function qframeT() {
  let lx = V[0], ly = V[1], lz = V[2], ux = V[3], uy = V[4], uz = V[5];
  let n = 1 / (Math.sqrt(lx * lx + ly * ly + lz * lz) || 1);
  lx *= n; ly *= n; lz *= n;
  const d = ux * lx + uy * ly + uz * lz;
  ux -= lx * d; uy -= ly * d; uz -= lz * d;
  n = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1);
  ux *= n; uy *= n; uz *= n;
  const zx = ly * uz - lz * uy, zy = lz * ux - lx * uz, zz = lx * uy - ly * ux;
  V[6] = lx; V[7] = ux; V[8] = zx; V[9] = ly; V[10] = uy; V[11] = zy; V[12] = lz; V[13] = uz; V[14] = zz;
  qfromMatT();
}

// rotation taking the orthonormal pair (c, h) = (C[o..], H[o..]) to the orthonormal pair (u, k) = (V[0..2], V[3..5])
function qframesT(C, H, o) {
  const cx = C[o], cy = C[o + 1], cz = C[o + 2], hx = H[o], hy = H[o + 1], hz = H[o + 2];
  const ux = V[0], uy = V[1], uz = V[2], kx = V[3], ky = V[4], kz = V[5];
  const ax = cy * hz - cz * hy, ay = cz * hx - cx * hz, az = cx * hy - cy * hx; // c x h
  const bx = uy * kz - uz * ky, by = uz * kx - ux * kz, bz = ux * ky - uy * kx; // u x k
  V[6] = ux * cx + kx * hx + bx * ax; V[7] = ux * cy + kx * hy + bx * ay; V[8] = ux * cz + kx * hz + bx * az;
  V[9] = uy * cx + ky * hx + by * ax; V[10] = uy * cy + ky * hy + by * ay; V[11] = uy * cz + ky * hz + by * az;
  V[12] = uz * cx + kz * hx + bz * ax; V[13] = uz * cy + kz * hy + bz * ay; V[14] = uz * cz + kz * hz + bz * az;
  qfromMatT();
}

// R = Ry(yaw) * Rx(pitch) * Rz(roll)   (three.js Euler order 'YXZ'); pitch, yaw, roll = V[0..2]
function qeulerT() {
  const pitch = V[0], yaw = V[1], roll = V[2];
  const c1 = Math.cos(pitch / 2), c2 = Math.cos(yaw / 2), c3 = Math.cos(roll / 2);
  const s1 = Math.sin(pitch / 2), s2 = Math.sin(yaw / 2), s3 = Math.sin(roll / 2);
  T[0] = s1 * c2 * c3 + c1 * s2 * s3;
  T[1] = c1 * s2 * c3 - s1 * c2 * s3;
  T[2] = c1 * c2 * s3 - s1 * s2 * c3;
  T[3] = c1 * c2 * c3 + s1 * s2 * s3;
}

// ------------------------------------------------------------------------------------------------------- rig
function canonicalJoints(s) {
  const j = new Float64Array(NB * 3), t = new Float64Array(15);
  const set = (a, i, x, y, z) => { a[i * 3] = x * s; a[i * 3 + 1] = y * s; a[i * 3 + 2] = z * s; };
  set(j, 0, 0, 0.98, 0); set(j, 1, 0, 1.08, 0); set(j, 2, 0, 1.25, 0); set(j, 3, 0, 1.50, 0);
  set(j, 4, 0, 1.60, 0); set(j, 5, 0, 1.63, 0.03);
  const out = 10 * Math.PI / 180, sx = Math.sin(out), cy = Math.cos(out); // arms hang 10 degrees out from the body
  const UA = 0.30, FA = 0.26, HA = 0.18;
  for (let side = 0; side < 2; side++) {
    const m = side ? -1 : 1, b = 6 + side * 3;
    let x = 0.19, y = 1.46;
    set(j, b, m * x, y, 0); x += UA * sx; y -= UA * cy;
    set(j, b + 1, m * x, y, 0); x += FA * sx; y -= FA * cy;
    set(j, b + 2, m * x, y, 0); x += HA * sx; y -= HA * cy;
    set(t, side, m * x, y, 0);
    const l = 12 + side * 3;
    set(j, l, m * 0.095, 0.93, 0); set(j, l + 1, m * 0.095, 0.51, 0); set(j, l + 2, m * 0.095, 0.085, 0);
    set(t, 2 + side, m * 0.095, 0.02, 0.165);
  }
  set(t, 4, 0, 1.78, 0);
  return { j, t };
}

function computeHinges(rig) {
  // rest hinge axis of each limb bone = cdir x pole, pole = +Z for legs (knee forward), -Z for arms (elbow back)
  const c = rig.cdir, h = rig.hinge;
  for (let i = 6; i < NB; i++) {
    const pz = i >= 12 ? 1 : -1, i3 = i * 3;
    let hx = c[i3 + 1] * pz, hy = -c[i3] * pz, hz = 0; // c x (0,0,pz)
    let n = Math.sqrt(hx * hx + hy * hy);
    if (n < 1e-5) { hx = pz; hy = 0; n = 1; } // bone along Z at rest: fall back to the lateral axis
    h[i3] = hx / n; h[i3 + 1] = hy / n; h[i3 + 2] = hz;
  }
}

/** Build a rig (rest pose). With no arguments: the canonical 1.78 m adult.
 *  opts.height  uniform scale of the canonical rig.
 *  opts.joints  18*3 model-space joint positions (e.g. bone world positions of an imported GLB's bind pose).
 *  opts.tips    optional 5*3: handTipL, handTipR, toeL, toeR, headTop (any NaN/missing entry is derived).
 *  opts.jawTip  optional 3: chin. */
export function createRig(opts = {}) {
  const rest = new Float32Array(NP * 3);
  let scale;
  if (opts.joints) {
    for (let i = 0; i < NB * 3; i++) rest[i] = opts.joints[i];
    scale = rest[4 * 3 + 1] / 1.60; // head joint height
    const tips = opts.tips;
    for (let k = 0; k < 5; k++) {
      const o = (NB + k) * 3;
      if (tips && tips[k * 3] === tips[k * 3] && tips[k * 3] !== undefined) {
        rest[o] = tips[k * 3]; rest[o + 1] = tips[k * 3 + 1]; rest[o + 2] = tips[k * 3 + 2];
      } else if (k < 2) { // hand tip: continue the forearm
        const w = (8 + k * 3) * 3, e = (7 + k * 3) * 3;
        const dx = rest[w] - rest[e], dy = rest[w + 1] - rest[e + 1], dz = rest[w + 2] - rest[e + 2];
        rest[o] = rest[w] + dx * 0.69; rest[o + 1] = rest[w + 1] + dy * 0.69; rest[o + 2] = rest[w + 2] + dz * 0.69;
      } else if (k < 4) { // toe: forward of the ankle, near the floor
        const a = (14 + (k - 2) * 3) * 3;
        rest[o] = rest[a]; rest[o + 1] = rest[a + 1] * 0.25; rest[o + 2] = rest[a + 2] + 0.165 * scale;
      } else { // head top: continue the neck
        const hd = 12, nk = 9;
        const dx = rest[hd] - rest[nk], dy = rest[hd + 1] - rest[nk + 1], dz = rest[hd + 2] - rest[nk + 2];
        const n = 0.18 * scale / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1);
        rest[o] = rest[hd] + dx * n; rest[o + 1] = rest[hd + 1] + dy * n; rest[o + 2] = rest[hd + 2] + dz * n;
      }
    }
    if (tips && tips[13] === tips[13] && tips[13] !== undefined) scale = tips[13] / REF_HEIGHT;
  } else {
    scale = (opts.height || REF_HEIGHT) / REF_HEIGHT;
    const c = canonicalJoints(scale);
    rest.set(c.j); rest.set(c.t, NB * 3);
  }
  const rig = {
    scale,
    height: rest[POINT.HEAD_TOP * 3 + 1],
    rest,                               // NP*3  rest positions of joints + tips (model space)
    off: new Float32Array(NB * 3),      // rest[i] - rest[parent]
    tailOff: new Float32Array(NB * 3),  // bone end - joint
    len: new Float32Array(NB),          // bone length
    dir: new Float32Array(NB * 3),      // unit rest direction of the bone in THIS rig
    cdir: new Float32Array(NB * 3),     // unit rest direction in animation (canonical) space = corr * dir
    corr: new Float32Array(NB * 4),     // rest correction (identity unless restCorrection() was applied)
    hasCorr: false,
    hinge: new Float32Array(NB * 3),    // rest hinge axes used by ikLimb
  };
  for (let i = 0; i < NB; i++) {
    const i3 = i * 3, p = PARENT[i];
    for (let k = 0; k < 3; k++) rig.off[i3 + k] = p < 0 ? rest[i3 + k] : rest[i3 + k] - rest[p * 3 + k];
    let tx, ty, tz;
    if (TAIL[i] >= 0) {
      tx = rest[TAIL[i] * 3] - rest[i3]; ty = rest[TAIL[i] * 3 + 1] - rest[i3 + 1]; tz = rest[TAIL[i] * 3 + 2] - rest[i3 + 2];
    } else if (opts.jawTip) {
      tx = opts.jawTip[0] - rest[i3]; ty = opts.jawTip[1] - rest[i3 + 1]; tz = opts.jawTip[2] - rest[i3 + 2];
    } else { tx = 0; ty = -0.06 * scale; tz = 0.075 * scale; }
    const l = Math.sqrt(tx * tx + ty * ty + tz * tz);
    rig.tailOff[i3] = tx; rig.tailOff[i3 + 1] = ty; rig.tailOff[i3 + 2] = tz;
    rig.len[i] = l;
    if (l > 1e-9) { rig.dir[i3] = tx / l; rig.dir[i3 + 1] = ty / l; rig.dir[i3 + 2] = tz / l; } else rig.dir[i3 + 1] = 1;
    rig.corr[i * 4 + 3] = 1;
  }
  rig.cdir.set(rig.dir);
  computeHinges(rig);
  return rig;
}

let _canon = null;
/** The shared canonical 1.78 m rig (created on first use). */
export function canonicalRig() { return _canon || (_canon = createRig()); }

/** Rest correction: make `rig` (e.g. a GLB bound in T- or A-pose) accept animation authored for `ref`'s rest pose.
 *  For each listed bone, corr = shortest rotation taking the rig's rest bone direction to ref's. After this the same
 *  pose.q drives both rigs to the same limb directions. Default bones: arms and legs. Call once at load. */
export function restCorrection(rig, ref = canonicalRig(), bones = LIMB_BONES) {
  for (let k = 0; k < bones.length; k++) {
    const i = bones[k], i3 = i * 3, i4 = i * 4;
    V[0] = rig.dir[i3]; V[1] = rig.dir[i3 + 1]; V[2] = rig.dir[i3 + 2]; V[3] = ref.dir[i3]; V[4] = ref.dir[i3 + 1]; V[5] = ref.dir[i3 + 2];
    qfromToT();
    rig.corr[i4] = T[0]; rig.corr[i4 + 1] = T[1]; rig.corr[i4 + 2] = T[2]; rig.corr[i4 + 3] = T[3];
    rig.cdir[i3] = ref.dir[i3]; rig.cdir[i3 + 1] = ref.dir[i3 + 1]; rig.cdir[i3 + 2] = ref.dir[i3 + 2];
  }
  rig.hasCorr = true;
  computeHinges(rig);
  return rig;
}

// ------------------------------------------------------------------------------------------------------ pose
export function createPose() {
  const pose = {
    pos: new Float32Array(3),       // root position (world), the point between the feet
    yaw: 0, pitch: 0, roll: 0,      // root rotation
    hip: new Float32Array(3),       // model-space translation of the hips joint away from rest
    q: new Float32Array(NB * 4),    // local delta rotations (INPUT)
    s: new Float32Array(NB),        // per-bone scale (INPUT); 0 collapses the bone and its descendants onto its joint
    wq: new Float32Array(NB * 4),   // world delta rotations in animation space (fk output)
    sq: new Float32Array(NB * 4),   // world skinning rotations = wq * rig.corr (fk output)
    wp: new Float32Array(NP * 3),   // world positions of the 23 points (fk output)
    ws: new Float32Array(NB),       // cumulative scale (fk output)
    pwp: new Float32Array(NP * 3),  // caller-maintained copy of last frame's wp (for ragdoll hand-over velocities)
  };
  resetPose(pose);
  return pose;
}

export function resetPose(pose) {
  pose.pos[0] = pose.pos[1] = pose.pos[2] = 0;
  pose.hip[0] = pose.hip[1] = pose.hip[2] = 0;
  pose.yaw = 0; pose.pitch = 0; pose.roll = 0;
  for (let i = 0; i < NB; i++) {
    pose.q[i * 4] = pose.q[i * 4 + 1] = pose.q[i * 4 + 2] = 0; pose.q[i * 4 + 3] = 1;
    pose.s[i] = 1;
  }
}

/** Local delta of a bone from Euler angles about the (parent-rotated) model axes: R = Ry(yaw) * Rx(pitch) * Rz(roll).
 *  Positive pitch tips +Z towards -Y (nod down / swing a hanging limb backwards), positive yaw turns +Z towards +X. */
export function setBoneEuler(pose, bone, pitch, yaw, roll) {
  V[0] = pitch; V[1] = yaw; V[2] = roll; qeulerT();
  const o = bone * 4;
  pose.q[o] = T[0]; pose.q[o + 1] = T[1]; pose.q[o + 2] = T[2]; pose.q[o + 3] = T[3];
}

/** Set a bone's local delta so that its world delta rotation becomes (x, y, z, w). Needs the parent's wq from fk(). */
export function setBoneWorld(pose, bone, x, y, z, w) {
  const p = PARENT[bone], o = bone * 4;
  if (p < 0) { V[0] = pose.pitch; V[1] = pose.yaw; V[2] = pose.roll; qeulerT(); } else { T[0] = pose.wq[p * 4]; T[1] = pose.wq[p * 4 + 1]; T[2] = pose.wq[p * 4 + 2]; T[3] = pose.wq[p * 4 + 3]; }
  qmulT(-T[0], -T[1], -T[2], T[3], x, y, z, w);
  pose.q[o] = T[0]; pose.q[o + 1] = T[1]; pose.q[o + 2] = T[2]; pose.q[o + 3] = T[3];
}

function fkRange(rig, pose, i0, i1) {
  const q = pose.q, wq = pose.wq, sq = pose.sq, wp = pose.wp, ws = pose.ws, s = pose.s;
  const off = rig.off, corr = rig.corr, hasCorr = rig.hasCorr, tailOff = rig.tailOff;
  for (let i = i0; i <= i1; i++) {
    const p = PARENT[i], i4 = i * 4, p4 = p * 4, i3 = i * 3, p3 = p * 3;
    qmulT(wq[p4], wq[p4 + 1], wq[p4 + 2], wq[p4 + 3], q[i4], q[i4 + 1], q[i4 + 2], q[i4 + 3]);
    const n = 1 / Math.sqrt(T[0] * T[0] + T[1] * T[1] + T[2] * T[2] + T[3] * T[3]);
    const wx = T[0] * n, wy = T[1] * n, wz = T[2] * n, ww = T[3] * n;
    wq[i4] = wx; wq[i4 + 1] = wy; wq[i4 + 2] = wz; wq[i4 + 3] = ww;
    const psc = ws[p], sc = psc * s[i];
    ws[i] = sc;
    qrotT(sq[p4], sq[p4 + 1], sq[p4 + 2], sq[p4 + 3], off[i3] * psc, off[i3 + 1] * psc, off[i3 + 2] * psc);
    wp[i3] = wp[p3] + T[0]; wp[i3 + 1] = wp[p3 + 1] + T[1]; wp[i3 + 2] = wp[p3 + 2] + T[2];
    if (hasCorr) {
      qmulT(wx, wy, wz, ww, corr[i4], corr[i4 + 1], corr[i4 + 2], corr[i4 + 3]);
      sq[i4] = T[0]; sq[i4 + 1] = T[1]; sq[i4 + 2] = T[2]; sq[i4 + 3] = T[3];
    } else { sq[i4] = wx; sq[i4 + 1] = wy; sq[i4 + 2] = wz; sq[i4 + 3] = ww; }
    const t = TIP[i];
    if (t >= 0) {
      qrotT(sq[i4], sq[i4 + 1], sq[i4 + 2], sq[i4 + 3], tailOff[i3] * sc, tailOff[i3 + 1] * sc, tailOff[i3 + 2] * sc);
      wp[t * 3] = wp[i3] + T[0]; wp[t * 3 + 1] = wp[i3 + 1] + T[1]; wp[t * 3 + 2] = wp[i3 + 2] + T[2];
    }
  }
}

/** Forward kinematics: fills pose.wq, pose.sq, pose.wp (18 joints + 5 tips) and pose.ws. */
export function fk(rig, pose) {
  const q = pose.q, wq = pose.wq, sq = pose.sq, wp = pose.wp, rest = rig.rest;
  V[0] = pose.pitch; V[1] = pose.yaw; V[2] = pose.roll; qeulerT();
  const rx = T[0], ry = T[1], rz = T[2], rw = T[3];
  qrotT(rx, ry, rz, rw, rest[0] + pose.hip[0], rest[1] + pose.hip[1], rest[2] + pose.hip[2]);
  wp[0] = pose.pos[0] + T[0]; wp[1] = pose.pos[1] + T[1]; wp[2] = pose.pos[2] + T[2];
  qmulT(rx, ry, rz, rw, q[0], q[1], q[2], q[3]);
  const n = 1 / Math.sqrt(T[0] * T[0] + T[1] * T[1] + T[2] * T[2] + T[3] * T[3]);
  const wx = T[0] * n, wy = T[1] * n, wz = T[2] * n, ww = T[3] * n;
  wq[0] = wx; wq[1] = wy; wq[2] = wz; wq[3] = ww;
  pose.ws[0] = pose.s[0];
  if (rig.hasCorr) {
    qmulT(wx, wy, wz, ww, rig.corr[0], rig.corr[1], rig.corr[2], rig.corr[3]);
    sq[0] = T[0]; sq[1] = T[1]; sq[2] = T[2]; sq[3] = T[3];
  } else { sq[0] = wx; sq[1] = wy; sq[2] = wz; sq[3] = ww; }
  fkRange(rig, pose, 1, NB - 1);
}

/** Write the 18 skinning matrices (animatedWorld * inverseBind, column-major) from the last fk() into out[offset..+288). */
export function skin(rig, pose, out, offset = 0) {
  const sq = pose.sq, wp = pose.wp, ws = pose.ws, rest = rig.rest;
  for (let i = 0, o = offset; i < NB; i++, o += 16) {
    const i4 = i * 4, i3 = i * 3, sc = ws[i];
    const x = sq[i4], y = sq[i4 + 1], z = sq[i4 + 2], w = sq[i4 + 3];
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    const m00 = (1 - 2 * (yy + zz)) * sc, m01 = 2 * (xy - wz) * sc, m02 = 2 * (xz + wy) * sc;
    const m10 = 2 * (xy + wz) * sc, m11 = (1 - 2 * (xx + zz)) * sc, m12 = 2 * (yz - wx) * sc;
    const m20 = 2 * (xz - wy) * sc, m21 = 2 * (yz + wx) * sc, m22 = (1 - 2 * (xx + yy)) * sc;
    const bx = rest[i3], by = rest[i3 + 1], bz = rest[i3 + 2];
    out[o] = m00; out[o + 1] = m10; out[o + 2] = m20; out[o + 3] = 0;
    out[o + 4] = m01; out[o + 5] = m11; out[o + 6] = m21; out[o + 7] = 0;
    out[o + 8] = m02; out[o + 9] = m12; out[o + 10] = m22; out[o + 11] = 0;
    out[o + 12] = wp[i3] - (m00 * bx + m01 * by + m02 * bz);
    out[o + 13] = wp[i3 + 1] - (m10 * bx + m11 * by + m12 * bz);
    out[o + 14] = wp[i3 + 2] - (m20 * bx + m21 * by + m22 * bz);
    out[o + 15] = 1;
  }
}

/** fk + skin. */
export function solvePose(rig, pose, out, offset = 0) { fk(rig, pose); skin(rig, pose, out, offset); }

// -------------------------------------------------------------------------------------------------------- IK
const IK = new Float64Array(12); // out: mid(3) end(3) n(3) b(3)
const IKI = new Float64Array(15); // in: root(3) target(3) pole(3) l1 l2 soft fallbackPole(3)

function ik2() {
  const ax = IKI[0], ay = IKI[1], az = IKI[2], tx = IKI[3], ty = IKI[4], tz = IKI[5], px = IKI[6], py = IKI[7], pz = IKI[8];
  const l1 = IKI[9], l2 = IKI[10], soft = IKI[11], fx = IKI[12], fy = IKI[13], fz = IKI[14];
  let nx = tx - ax, ny = ty - ay, nz = tz - az;
  const d = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (d > 1e-9) { nx /= d; ny /= d; nz /= d; } else { nx = 0; ny = -1; nz = 0; }
  const L = l1 + l2, lo = Math.abs(l1 - l2);
  let dc = d, reached = true;
  if (soft > 0) { // ease into full extension instead of snapping straight (the end lags the target a little)
    const ds = L * soft, da = L - ds;
    if (d > da) { dc = da + ds * (1 - Math.exp(-(d - da) / ds)); reached = false; }
  }
  if (dc > L * (1 - 1e-9)) { dc = L * (1 - 1e-9); if (d > L + 1e-6) reached = false; }
  if (dc < lo + 1e-7) { dc = lo + 1e-7; if (d < lo - 1e-6) reached = false; }
  let ca = (l1 * l1 + dc * dc - l2 * l2) / (2 * l1 * dc);
  if (ca > 1) ca = 1; else if (ca < -1) ca = -1;
  const sa = Math.sqrt(1 - ca * ca);
  // bend direction: the pole made perpendicular to the root->target axis
  let k = px * nx + py * ny + pz * nz;
  let bx = px - nx * k, by = py - ny * k, bz = pz - nz * k, bl = bx * bx + by * by + bz * bz;
  if (bl < 1e-10) {
    k = fx * nx + fy * ny + fz * nz;
    bx = fx - nx * k; by = fy - ny * k; bz = fz - nz * k; bl = bx * bx + by * by + bz * bz;
    if (bl < 1e-10) {
      if (Math.abs(nx) < 0.9) { bx = 0; by = -nz; bz = ny; } else { bx = nz; by = 0; bz = -nx; }
      bl = bx * bx + by * by + bz * bz;
    }
  }
  bl = 1 / Math.sqrt(bl); bx *= bl; by *= bl; bz *= bl;
  IK[0] = ax + (nx * ca + bx * sa) * l1; IK[1] = ay + (ny * ca + by * sa) * l1; IK[2] = az + (nz * ca + bz * sa) * l1;
  IK[3] = ax + nx * dc; IK[4] = ay + ny * dc; IK[5] = az + nz * dc;
  IK[6] = nx; IK[7] = ny; IK[8] = nz; IK[9] = bx; IK[10] = by; IK[11] = bz;
  return reached;
}

/** Raw analytic two-bone IK on positions. Root joint a, target t, pole = DIRECTION the middle joint should bend towards.
 *  Writes the middle joint into out[0..2] and the (clamped) end into out[3..5]. Returns true when the target is reached.
 *  soft (0..0.2): fraction of the limb length over which the limb eases into full extension. */
export function ikTwoBone(out, ax, ay, az, tx, ty, tz, px, py, pz, l1, l2, soft = 0) {
  IKI[0] = ax; IKI[1] = ay; IKI[2] = az; IKI[3] = tx; IKI[4] = ty; IKI[5] = tz; IKI[6] = px; IKI[7] = py; IKI[8] = pz;
  IKI[9] = l1; IKI[10] = l2; IKI[11] = soft; IKI[12] = 0; IKI[13] = 0; IKI[14] = 1;
  const r = ik2();
  out[0] = IK[0]; out[1] = IK[1]; out[2] = IK[2]; out[3] = IK[3]; out[4] = IK[4]; out[5] = IK[5];
  return r;
}

/** Two-bone IK on a limb of the pose. upper = 6 / 9 (shoulder-elbow-wrist) or 12 / 15 (hip-knee-ankle).
 *  target and pole are WORLD space (pole is a direction: where the knee/elbow should point). Requires fk() to have run
 *  for the limb's parent; writes pose.q for the two bones and refreshes wq/sq/wp of the limb (no second fk needed).
 *  The end bone (hand/foot) keeps its local delta; use setBoneWorld() afterwards to plant it. Returns reached. */
export function ikLimb(rig, pose, upper, tx, ty, tz, px, py, pz, soft = 0) {
  A[0] = tx; A[1] = ty; A[2] = tz; A[3] = px; A[4] = py; A[5] = pz;
  return ikLimbV(rig, pose, upper, A, 0, soft);
}

/** ikLimb with target = v[o..o+2] and pole direction = v[o+3..o+5] (any typed array). Prefer this form in hot loops:
 *  no number crosses the call, so nothing can be boxed (see GARBAGE in the header). */
export function ikLimbV(rig, pose, upper, v, o, soft = 0) {
  const tx = v[o], ty = v[o + 1], tz = v[o + 2], px = v[o + 3], py = v[o + 4], pz = v[o + 5];
  const lower = upper + 1, par = PARENT[upper], wq = pose.wq, wp = pose.wp, q = pose.q;
  const u3 = upper * 3, l3 = lower * 3, p4 = par * 4;
  const l1 = rig.len[upper] * pose.ws[upper], l2 = rig.len[lower] * pose.ws[lower];
  if (!(l1 > 1e-6 && l2 > 1e-6)) return false;
  const ax = wp[u3], ay = wp[u3 + 1], az = wp[u3 + 2];
  const qx = wq[p4], qy = wq[p4 + 1], qz = wq[p4 + 2], qw = wq[p4 + 3];
  qrotT(qx, qy, qz, qw, 0, 0, upper >= 12 ? 1 : -1); // fallback pole: the limb's rest pole carried by its parent
  IKI[0] = ax; IKI[1] = ay; IKI[2] = az; IKI[3] = tx; IKI[4] = ty; IKI[5] = tz; IKI[6] = px; IKI[7] = py; IKI[8] = pz;
  IKI[9] = l1; IKI[10] = l2; IKI[11] = soft; IKI[12] = T[0]; IKI[13] = T[1]; IKI[14] = T[2];
  const reached = ik2();
  const nx = IK[6], ny = IK[7], nz = IK[8], bx = IK[9], by = IK[10], bz = IK[11];
  const hx = ny * bz - nz * by, hy = nz * bx - nx * bz, hz = nx * by - ny * bx; // hinge axis = n x b
  const ux = (IK[0] - ax) / l1, uy = (IK[1] - ay) / l1, uz = (IK[2] - az) / l1;
  const vx = (IK[3] - IK[0]) / l2, vy = (IK[4] - IK[1]) / l2, vz = (IK[5] - IK[2]) / l2;
  const c = rig.cdir, h = rig.hinge;
  V[0] = ux; V[1] = uy; V[2] = uz; V[3] = hx; V[4] = hy; V[5] = hz;
  qframesT(c, h, u3);
  const w1x = T[0], w1y = T[1], w1z = T[2], w1w = T[3];
  V[0] = vx; V[1] = vy; V[2] = vz; V[3] = hx; V[4] = hy; V[5] = hz;
  qframesT(c, h, l3);
  const w2x = T[0], w2y = T[1], w2z = T[2], w2w = T[3];
  qmulT(-qx, -qy, -qz, qw, w1x, w1y, w1z, w1w);
  q[upper * 4] = T[0]; q[upper * 4 + 1] = T[1]; q[upper * 4 + 2] = T[2]; q[upper * 4 + 3] = T[3];
  qmulT(-w1x, -w1y, -w1z, w1w, w2x, w2y, w2z, w2w);
  q[lower * 4] = T[0]; q[lower * 4 + 1] = T[1]; q[lower * 4 + 2] = T[2]; q[lower * 4 + 3] = T[3];
  fkRange(rig, pose, upper, upper + 2);
  return reached;
}

/** Aim the head at a world target. Splits a clamped yaw/pitch (relative to the chest) between neck and head.
 *  weight 0..1 blends from the current neck/head deltas. Requires fk(); refreshes the neck/head/jaw part of the pose.
 *  Returns true when the target was inside the limits (false: clamped, e.g. target behind the zombie). */
export function lookAt(rig, pose, tx, ty, tz, weight = 1, neckShare = 0.4, maxYaw = 1.2, maxPitch = 0.75) {
  A[0] = tx; A[1] = ty; A[2] = tz;
  return lookAtV(rig, pose, A, 0, weight, neckShare, maxYaw, maxPitch);
}

/** lookAt with target = v[o..o+2] (any typed array): the form for hot loops. */
export function lookAtV(rig, pose, v, o, weight = 1, neckShare = 0.4, maxYaw = 1.2, maxPitch = 0.75) {
  const tx = v[o], ty = v[o + 1], tz = v[o + 2];
  const wq = pose.wq, wp = pose.wp, q = pose.q, L = LK;
  // everything in chest space, relative to the neck joint: the target (L[16..18]), and where the head joint sits before
  // the neck turns (L[8..10])
  L[20] = -wq[8]; L[21] = -wq[9]; L[22] = -wq[10]; L[23] = wq[11];
  L[12] = tx - wp[9]; L[13] = ty - wp[10]; L[14] = tz - wp[11];
  qrotA(L, 20, L, 12, L, 16);
  const sn = pose.ws[3];
  L[8] = rig.off[12] * sn; L[9] = rig.off[13] * sn; L[10] = rig.off[14] * sn;
  if (rig.hasCorr) qrotA(rig.corr, 12, L, 8, L, 8);
  L[0] = 0; L[1] = 0; L[2] = 0; L[3] = 1; // neck delta
  L[4] = 0; L[5] = 0; L[6] = 0; L[7] = 1; // neck * head (the whole turn)
  // (unboxed copies: assigning a parameter straight to a float local would make the JIT box that local on every pass)
  const my = +maxYaw, mp = +maxPitch;
  let inside = true;
  // the neck's share moves the head joint, which changes the aim: a few fixed-point passes (converges ~10x per pass)
  for (let pass = 0; pass < 4; pass++) {
    qrotA(L, 0, L, 8, L, 12);
    const lx = L[16] - L[12], ly = L[17] - L[13], lz = L[18] - L[14], hyp = Math.sqrt(lx * lx + lz * lz);
    if (hyp + Math.abs(ly) < 1e-9) { if (pass === 0) return false; break; }
    let yaw = Math.atan2(lx, lz), pitch = Math.atan2(-ly, hyp);
    inside = true;
    if (yaw > my) { yaw = my; inside = false; } else if (yaw < -my) { yaw = -my; inside = false; }
    if (pitch > mp) { pitch = mp; inside = false; } else if (pitch < -mp) { pitch = -mp; inside = false; }
    V[0] = pitch; V[1] = yaw; V[2] = 0; qeulerT();
    const ax = T[0], ay = T[1], az = T[2], aw = T[3];
    L[4] = ax; L[5] = ay; L[6] = az; L[7] = aw;
    // neck = total ^ neckShare, head = neck^-1 * total (so neck * head is exactly the total)
    const sh = Math.sqrt(ax * ax + ay * ay + az * az);
    if (sh > 1e-9) {
      const half = Math.atan2(sh, aw) * neckShare, k = Math.sin(half) / sh;
      L[0] = ax * k; L[1] = ay * k; L[2] = az * k; L[3] = Math.cos(half);
    } else { L[0] = 0; L[1] = 0; L[2] = 0; L[3] = 1; }
  }
  qmulCA(L, 0, L, 4, L, 20); // head delta
  if (weight < 1) { // blend from the current neck / head deltas (nlerp, shortest way)
    for (let b = 0; b < 2; b++) {
      const o = b * 20, qo = 12 + b * 4, wa = (q[qo] * L[o] + q[qo + 1] * L[o + 1] + q[qo + 2] * L[o + 2] + q[qo + 3] * L[o + 3]) < 0 ? weight - 1 : 1 - weight;
      const x = q[qo] * wa + L[o] * weight, y = q[qo + 1] * wa + L[o + 1] * weight, z = q[qo + 2] * wa + L[o + 2] * weight, w = q[qo + 3] * wa + L[o + 3] * weight;
      const n = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
      L[o] = x * n; L[o + 1] = y * n; L[o + 2] = z * n; L[o + 3] = w * n;
    }
  }
  q[12] = L[0]; q[13] = L[1]; q[14] = L[2]; q[15] = L[3];
  q[16] = L[20]; q[17] = L[21]; q[18] = L[22]; q[19] = L[23];
  fkRange(rig, pose, 3, 5);
  return inside;
}
const LK = new Float64Array(24);

// --------------------------------------------------------------------------------------------------- ragdoll
// Particles: the 23 pose points + 23 chest front + 24 pelvis front. The pelvis (spine joint, hip joints, pelvis front) and
// the rib cage (spine joint, neck, shoulders, chest front) are rigid tetrahedral blocks hinged at the spine joint, so the
// torso keeps its volume and has a full orientation. Particles 0 (hips joint) and 2 (chest joint) are not simulated:
// they ride on their block and are refreshed after every step. Particle 5 (jaw joint) is unused.
export const NR = 25;
const R_CHEST_FRONT = 23, R_PELVIS_FRONT = 24;
const R_MASS = [0, 10, 0, 3, 3, 0, 5, 1.5, 0.8, 5, 1.5, 0.8, 7, 3.5, 1.5, 7, 3.5, 1.5, 0.4, 0.4, 0.6, 0.6, 2.5, 8, 6];
const R_RAD = [0, 0.10, 0, 0.06, 0.08, 0, 0.065, 0.045, 0.035, 0.065, 0.045, 0.035, 0.085, 0.055, 0.04, 0.085, 0.055, 0.04,
  0.025, 0.025, 0.02, 0.02, 0.09, 0.05, 0.05];
// Distance constraints [i, j, kind, a, b]:
//  0 rigid: length frozen at hand-over (bones, and the links that make the pelvis / rib cage rigid)
//  1 range: [a, b] x the REST distance              2 bend limit about joint a: at most b degrees (a minimum distance)
//  3 range: [a, b] metres at 1.78 m (b = 0: no upper bound)
// Every limit is widened at hand-over to include the current distance, so starting a ragdoll never pops.
// Order matters: blocks first, limits next, limb bones last (parent to child) so bone lengths win over softer limits.
export const RAG_CONSTRAINTS = [
  // pelvis block
  [1, 12, 0], [1, 15, 0], [12, 15, 0], [1, 24, 0], [12, 24, 0], [15, 24, 0],
  // rib-cage block
  [1, 3, 0], [1, 6, 0], [1, 9, 0], [3, 6, 0], [3, 9, 0], [6, 9, 0], [1, 23, 0], [3, 23, 0], [6, 23, 0], [9, 23, 0],
  // waist (the two blocks share the spine joint): bend and twist limits
  [12, 6, 1, 0.86, 1.04], [15, 9, 1, 0.86, 1.04], [12, 9, 1, 0.88, 1.05], [15, 6, 1, 0.88, 1.05], [24, 23, 1, 0.6, 1.2],
  [12, 3, 1, 0.9, 1.02], [15, 3, 1, 0.9, 1.02],
  // neck and head cones
  [1, 4, 2, 3, 40], [3, 22, 2, 4, 45],
  // elbows and knees cannot fold through, wrists
  [6, 8, 2, 7, 150], [9, 11, 2, 10, 150], [12, 14, 2, 13, 150], [15, 17, 2, 16, 150], [7, 18, 2, 8, 70], [10, 19, 2, 11, 70],
  // ankles (knee-toe distance): toes cannot fold up against the shin; pointing straight is allowed (lying prone)
  [13, 20, 1, 0.85, 1.17], [16, 21, 1, 0.85, 1.17],
  // keep limbs out of the torso and out of each other
  [7, 1, 3, 0.17, 0], [10, 1, 3, 0.17, 0], [8, 1, 3, 0.15, 0], [11, 1, 3, 0.15, 0], [8, 24, 3, 0.12, 0], [11, 24, 3, 0.12, 0],
  [8, 23, 3, 0.12, 0], [11, 23, 3, 0.12, 0], [7, 9, 3, 0.24, 0], [10, 6, 3, 0.24, 0],
  [13, 16, 3, 0.13, 0.80], [14, 17, 3, 0.10, 0],
  // hips: thigh stays inside a ~100 degree cone (knee-spine), cannot swing far back or out (knee-pelvis front),
  // and the knee cannot reach the shoulders
  [13, 1, 3, 0.42, 0], [16, 1, 3, 0.42, 0], [13, 24, 1, 0, 1.07], [16, 24, 1, 0, 1.07],
  [13, 6, 1, 0.5, 9], [16, 9, 1, 0.5, 9],
  // neck, head, arms, legs
  [3, 4, 0], [4, 22, 0],
  [6, 7, 0], [7, 8, 0], [8, 18, 0], [9, 10, 0], [10, 11, 0], [11, 19, 0],
  [12, 13, 0], [13, 14, 0], [14, 20, 0], [15, 16, 0], [16, 17, 0], [17, 21, 0],
];
const R_BLOCK = 16; // the first 16 constraints are the two rigid blocks
const R_PELVIS = [1, 12, 15, 24], R_CHEST = [1, 3, 6, 9, 23];
const NC = RAG_CONSTRAINTS.length;
const R_CHAIN = 14; // the last 14 constraints are the neck/head/arm/leg bones
const R_CONE_NECK = RAG_CONSTRAINTS.findIndex((c) => c[0] === 1 && c[1] === 4 && c[2] === 2);
const R_CONE_HEAD = RAG_CONSTRAINTS.findIndex((c) => c[0] === 3 && c[1] === 22 && c[2] === 2);
const R_CI = new Uint8Array(NC * 2);
for (let k = 0; k < NC; k++) { R_CI[k * 2] = RAG_CONSTRAINTS[k][0]; R_CI[k * 2 + 1] = RAG_CONSTRAINTS[k][1]; }
// Hinge limits (knees must not hyper-extend, elbows must not bend backwards). Limb k: 0 legL, 1 legR, 2 armL, 3 armR with
// particles a (hip / shoulder), b (knee / elbow), c (ankle / wrist). The upper bone carries a frame that is the pelvis
// (legs) or rib-cage (arms) block frame swung by the shortest rotation from the bone's reference direction (legs:
// block-down, arms: straight out sideways) to its current direction - the same "swing, twist from the parent" rule
// ragdollToPose uses. In that frame the lower bone may only bend one way: with x its component along f (swung
// block-backward for the legs, swung block-forward for the arms) and y its component along the hinge axis, the bend
// s = x - cot(alpha) * |y| must stay >= hmin. That is a wedge of half-angle alpha about the anatomical bend direction:
// no hyper-extension, and no sideways knee (which a particle model would otherwise allow as "free thigh twist").
// The swing is singular only when the upper bone points exactly opposite to its reference (thigh up through the
// belly, upper arm through the chest), which the other limits keep it away from; the limit fades out there.
const NH = 4;
const HINGE_COT = [0.7, 0.7, 0.18, 0.18]; // cot(alpha): legs 55 degrees, arms 80 degrees
const HINGE_MIN = 0.004; // metres at 1.78 m: joints never go perfectly straight
// bones recovered as "swing from the parent": [bone, tail particle]
const R_SWING = new Uint8Array([3, 4, 4, 22, 6, 7, 7, 8, 8, 18, 9, 10, 10, 11, 11, 19, 12, 13, 13, 14, 14, 20, 15, 16, 16, 17, 17, 21]);
const RP = new Float64Array(NR * 3); // interpolated particle positions (scratch)
const RW = new Float64Array(24); // ragdollToPose scratch
const RREST = new Float64Array(NR * 3); // rest positions of the particles (scratch)

/** A poolable ragdoll. opts: hz (120), iterations (5), maxSubSteps (8), gravity, drag, friction, contactDrag,
 *  wallFriction, sleepSpeed, sleepTime, maxTime, maxSpeed, hingeStep, strict, polish, buckle. All of them end up as
 *  plain fields (see below for the names) and may be changed later. rd.w[i] = 0 pins particle i (inverse mass).
 *  Read-only state of interest: rd.p (25 particles * 3), rd.asleep, rd.time (simulated seconds), rd.speed (m/s). */
export function createRagdoll(opts = {}) {
  return {
    h: 1 / (opts.hz || 120),            // fixed sub-step (s)
    iters: opts.iterations || 5,        // constraint iterations per sub-step
    maxSub: opts.maxSubSteps || 8,      // sub-steps per ragdollStep at most (longer frames lose time instead of exploding)
    gravity: opts.gravity ?? 9.81,
    drag: opts.drag ?? 0.6,             // air drag (1/s)
    friction: opts.friction ?? 0.9,     // floor Coulomb coefficient
    contactDrag: opts.contactDrag ?? 12, // extra velocity loss (1/s) for particles touching the floor
    wallFriction: opts.wallFriction ?? 0.5,
    sleepSpeed: opts.sleepSpeed ?? 0.12, // m/s: fastest particle must stay below this...
    sleepTime: opts.sleepTime ?? 0.35,  // ...for this long to fall asleep
    maxTime: opts.maxTime ?? 8,         // forced sleep after this many simulated seconds
    maxSpeed: opts.maxSpeed ?? 14,      // particle speed clamp (m/s)
    hingeStep: opts.hingeStep ?? 0.006, // knee / elbow stop: largest push back per iteration (m at 1.78 m)
    strict: opts.strict ?? true,        // re-impose exact limb bone lengths at the end of every sub-step
    buckle: opts.buckle ?? 0.5,         // forward knee velocity given at hand-over so a standing corpse crumples
    p: new Float64Array(NR * 3), pp: new Float64Array(NR * 3),
    w: new Float64Array(NR), rad: new Float64Array(NR), radEff: new Float64Array(NR), nrm: new Float64Array(NR),
    lo: new Float64Array(NC), hi: new Float64Array(NC), hmin: new Float64Array(NH),
    K: new Float64Array(12),            // hips / spine / chest rotation relative to their block frames at hand-over
    B: new Float64Array(NB * 4),        // local deltas at hand-over (swing reference, keeps the twist)
    ride: new Float64Array(6),          // hips / chest joint relative to the spine joint, in their block frames
    polish: opts.polish ?? 6,           // extra passes over the two rigid blocks at the end of every sub-step
    acc: 0.5, alpha: 1.5, calm: 0.5, calm2: 0.5, time: 0.5, speed: 0.5, rms: 0.5, scale: 1.5,
    asleep: true,
  };
}

// In: HG[5] = hmin. Out: HG[4] = the bend s (NaN when undefined); returns true when s < hmin, and then HG[0..2] = unit
// direction in which the end joint has to move relative to the middle one and HG[3] = how far (metres, already faded).
const HG = new Float64Array(6);
function hingeOffset(P, k) {
  const hmin = HG[5];
  const leg = k < 2, a = (leg ? 12 + k * 3 : k * 3) * 3, b = a + 3, c = a + 6;
  let lx, ly, lz, ux, uy, uz;
  if (leg) {
    lx = P[36] - P[45]; ly = P[37] - P[46]; lz = P[38] - P[47];
    ux = P[3] - (P[36] + P[45]) / 2; uy = P[4] - (P[37] + P[46]) / 2; uz = P[5] - (P[38] + P[47]) / 2;
  } else {
    lx = P[18] - P[27]; ly = P[19] - P[28]; lz = P[20] - P[29];
    ux = P[9] - P[3]; uy = P[10] - P[4]; uz = P[11] - P[5];
  }
  let n = 1 / (Math.sqrt(lx * lx + ly * ly + lz * lz) || 1);
  lx *= n; ly *= n; lz *= n;
  n = ux * lx + uy * ly + uz * lz; ux -= lx * n; uy -= ly * n; uz -= lz * n;
  n = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1);
  ux *= n; uy *= n; uz *= n;
  // block forward F = L x U; reference direction r of the upper bone and the allowed bend direction e, both in the block
  let ex = ly * uz - lz * uy, ey = lz * ux - lx * uz, ez = lx * uy - ly * ux, rx, ry, rz;
  if (leg) { rx = -ux; ry = -uy; rz = -uz; ex = -ex; ey = -ey; ez = -ez; } else if (k === 2) { rx = lx; ry = ly; rz = lz; } else { rx = -lx; ry = -ly; rz = -lz; }
  let tx = P[b] - P[a], ty = P[b + 1] - P[a + 1], tz = P[b + 2] - P[a + 2];
  const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
  const sx = P[c] - P[b], sy = P[c + 1] - P[b + 1], sz = P[c + 2] - P[b + 2];
  if (tl < 1e-6 || sx * sx + sy * sy + sz * sz < 1e-12) { HG[4] = NaN; return false; } // collapsed (dismembered) limb: no limit
  tx /= tl; ty /= tl; tz /= tl;
  const d = rx * tx + ry * ty + rz * tz;
  if (d < -0.94) { HG[4] = NaN; return false; } // upper bone opposite to its reference: the swing is undefined
  // f = e + w x e + w x (w x e) / (1 + d), w = r x t   (e rotated by the shortest arc r -> t)
  const wx = ry * tz - rz * ty, wy = rz * tx - rx * tz, wz = rx * ty - ry * tx;
  const ax = wy * ez - wz * ey, ay = wz * ex - wx * ez, az = wx * ey - wy * ex, k1 = 1 / (1 + d);
  const fx = ex + ax + (wy * az - wz * ay) * k1, fy = ey + ay + (wz * ax - wx * az) * k1, fz = ez + az + (wx * ay - wy * ax) * k1;
  const hx = ty * fz - tz * fy, hy = tz * fx - tx * fz, hz = tx * fy - ty * fx; // hinge axis t x f
  const x = sx * fx + sy * fy + sz * fz, y = sx * hx + sy * hy + sz * hz, cot = HINGE_COT[k], ya = y < 0 ? -y : y;
  const s = x - cot * ya;
  HG[4] = s;
  if (!(s < hmin)) return false;
  {
    const sa = 1 / Math.sqrt(1 + cot * cot), rho2 = x * x + y * y;
    let gx, gy, gl;
    if (rho2 > 0.12 * (sx * sx + sy * sy + sz * sz)) {
      // clearly bent (> 20 degrees) the wrong way: turn the lower bone about the upper one into the wedge. (Shrinking
      // the bend instead would fold a deeply bent joint through itself.)
      const ir = 1 / Math.sqrt(rho2);
      if (y >= 0) { gx = y * ir; gy = -x * ir; } else { gx = -y * ir; gy = x * ir; }
      gl = (hmin - s) * sa;
    } else { // nearly straight: nearest point of the wedge whose apex is at x = hmin
      const xs = x - hmin, m = xs * cot * sa + ya * sa;
      gx = -xs; gy = -y;
      if (m > 0) { gx += m * cot * sa; gy += (y < 0 ? -m : m) * sa; }
      gl = Math.sqrt(gx * gx + gy * gy);
      if (gl < 1e-12) { HG[0] = fx; HG[1] = fy; HG[2] = fz; HG[3] = 0; return true; }
      gx /= gl; gy /= gl;
    }
    HG[0] = fx * gx + hx * gy; HG[1] = fy * gx + hy * gy; HG[2] = fz * gx + hz * gy;
    HG[3] = gl * (d > -0.7 ? 1 : (d + 0.94) / 0.24); // fade the limit out towards the undefined direction
  }
  return true;
}

/** Debug / tests: signed bend (metres) of limb k (0 legL, 1 legR, 2 armL, 3 armR); negative = bent the wrong way, NaN = undefined. */
export function ragdollHinge(rd, k) { HG[5] = 0; hingeOffset(rd.p, k); return HG[4]; }

function dist(P, i, j) {
  const dx = P[i * 3] - P[j * 3], dy = P[i * 3 + 1] - P[j * 3 + 1], dz = P[i * 3 + 2] - P[j * 3 + 2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// block orientations from particles: X along the lateral pair, Y towards "up" within the block
function pelvisFrameT(P) {
  V[0] = P[36] - P[45]; V[1] = P[37] - P[46]; V[2] = P[38] - P[47];
  V[3] = P[3] - (P[36] + P[45]) / 2; V[4] = P[4] - (P[37] + P[46]) / 2; V[5] = P[5] - (P[38] + P[47]) / 2;
  qframeT();
}
function chestFrameT(P) {
  V[0] = P[18] - P[27]; V[1] = P[19] - P[28]; V[2] = P[20] - P[29]; V[3] = P[9] - P[3]; V[4] = P[10] - P[4]; V[5] = P[11] - P[5];
  qframeT();
}
// hips joint (0) and chest joint (2) ride rigidly on their blocks
function updateRiders(rd) {
  const p = rd.p, pp = rd.pp, ride = rd.ride;
  pelvisFrameT(p);
  qrotA(T, 0, ride, 0, V, 0);
  p[0] = pp[0] = p[3] + V[0]; p[1] = pp[1] = p[4] + V[1]; p[2] = pp[2] = p[5] + V[2];
  chestFrameT(p);
  qrotA(T, 0, ride, 3, V, 0);
  p[6] = pp[6] = p[3] + V[0]; p[7] = pp[7] = p[4] + V[1]; p[8] = pp[8] = p[5] + V[2];
}

/** Hand a posed skeleton over to the ragdoll. Call right after fk(rig, pose) of the last animated frame.
 *  prevWp: the 23 world points of the PREVIOUS frame (pose.pwp, copied by the caller before posing) and dt the time
 *  between the two, so every particle inherits its current velocity; pass null/0 for none. (vx, vy, vz) is added to all. */
export function ragdollStart(rd, rig, pose, prevWp = null, dt = 0, vx = 0, vy = 0, vz = 0) {
  const p = rd.p, pp = rd.pp, h = rd.h, wp = pose.wp, sq = pose.sq, sc = rig.scale;
  rd.scale = sc;
  for (let i = 0; i < NP * 3; i++) p[i] = wp[i];
  qrotT(sq[8], sq[9], sq[10], sq[11], 0, 0.05 * sc * pose.ws[2], 0.11 * sc * pose.ws[2]);
  p[69] = wp[6] + T[0]; p[70] = wp[7] + T[1]; p[71] = wp[8] + T[2];
  qrotT(sq[0], sq[1], sq[2], sq[3], 0, 0, 0.10 * sc * pose.ws[0]);
  p[72] = wp[0] + T[0]; p[73] = wp[1] + T[1]; p[74] = wp[2] + T[2];
  // velocities -> previous positions
  const useP = prevWp && dt > 1e-5, vmax = rd.maxSpeed;
  for (let i = 0; i < NR; i++) {
    const i3 = i * 3, s3 = (i === R_CHEST_FRONT ? 2 : i === R_PELVIS_FRONT ? 0 : i) * 3;
    let ux = vx, uy = vy, uz = vz;
    if (useP) { ux += (wp[s3] - prevWp[s3]) / dt; uy += (wp[s3 + 1] - prevWp[s3 + 1]) / dt; uz += (wp[s3 + 2] - prevWp[s3 + 2]) / dt; }
    const v2 = ux * ux + uy * uy + uz * uz;
    if (v2 > vmax * vmax) { const k = vmax / Math.sqrt(v2); ux *= k; uy *= k; uz *= k; }
    pp[i3] = p[i3] - ux * h; pp[i3 + 1] = p[i3 + 1] - uy * h; pp[i3 + 2] = p[i3 + 2] - uz * h;
    rd.w[i] = R_MASS[i] > 0 ? 1 / R_MASS[i] : 0;
    rd.rad[i] = R_RAD[i] * sc;
    rd.radEff[i] = Math.min(rd.rad[i], Math.max(0, p[i3 + 1])); // grows back to rad: nothing is popped out of the floor
  }
  if (rd.buckle > 0) {
    qrotT(sq[0], sq[1], sq[2], sq[3], 0, 0, 1);
    const bx = T[0] * rd.buckle * h, bz = T[2] * rd.buckle * h;
    pp[39] -= bx; pp[41] -= bz; pp[48] -= bx; pp[50] -= bz;
  }
  // constraint limits from the hand-over shape
  const rest = rig.rest;
  for (let i = 0; i < NP * 3; i++) RREST[i] = rest[i];
  RREST[69] = rest[6]; RREST[70] = rest[7] + 0.05 * sc; RREST[71] = rest[8] + 0.11 * sc;
  RREST[72] = rest[0]; RREST[73] = rest[1]; RREST[74] = rest[2] + 0.10 * sc;
  for (let k = 0; k < NC; k++) {
    const c = RAG_CONSTRAINTS[k], i = c[0], j = c[1], kind = c[2], cur = dist(p, i, j);
    let lo, hi;
    if (kind === 0) { lo = hi = cur; } else if (kind === 1) {
      const rd0 = dist(RREST, i, j);
      lo = c[3] * rd0; hi = c[4] * rd0;
    } else if (kind === 2) {
      const l1 = dist(p, i, c[3]), l2 = dist(p, c[3], j);
      lo = Math.sqrt(Math.max(0, l1 * l1 + l2 * l2 + 2 * l1 * l2 * Math.cos(c[4] * Math.PI / 180))); hi = 1e9;
    } else { lo = c[3] * sc; hi = c[4] > 0 ? c[4] * sc : 1e9; }
    rd.lo[k] = Math.min(lo, cur); rd.hi[k] = Math.max(hi, cur);
  }
  for (let k = 0; k < NH; k++) {
    HG[5] = 0; hingeOffset(p, k);
    const s = HG[4];
    rd.hmin[k] = s === s ? Math.min(HINGE_MIN * sc, s) : HINGE_MIN * sc;
  }
  // orientation bookkeeping: block frames and local deltas at hand-over, and where the two riders sit in their blocks
  const wq = pose.wq, K = rd.K, ride = rd.ride;
  pelvisFrameT(p);
  let fx = -T[0], fy = -T[1], fz = -T[2], fw = T[3];
  qmulT(fx, fy, fz, fw, wq[0], wq[1], wq[2], wq[3]);
  K[0] = T[0]; K[1] = T[1]; K[2] = T[2]; K[3] = T[3];
  qrotT(fx, fy, fz, fw, p[0] - p[3], p[1] - p[4], p[2] - p[5]);
  ride[0] = T[0]; ride[1] = T[1]; ride[2] = T[2];
  chestFrameT(p);
  fx = -T[0]; fy = -T[1]; fz = -T[2]; fw = T[3];
  qmulT(fx, fy, fz, fw, wq[4], wq[5], wq[6], wq[7]);
  K[4] = T[0]; K[5] = T[1]; K[6] = T[2]; K[7] = T[3];
  qmulT(fx, fy, fz, fw, wq[8], wq[9], wq[10], wq[11]);
  K[8] = T[0]; K[9] = T[1]; K[10] = T[2]; K[11] = T[3];
  qrotT(fx, fy, fz, fw, p[6] - p[3], p[7] - p[4], p[8] - p[5]);
  ride[3] = T[0]; ride[4] = T[1]; ride[5] = T[2];
  for (let i = 0; i < NB * 4; i++) rd.B[i] = pose.q[i];
  rd.acc = h; // one sub-step in hand, so the interpolated render state is exactly "now" (no lag at hand-over)
  rd.alpha = 1; rd.calm = 0; rd.calm2 = 0; rd.time = 0; rd.speed = 0; rd.rms = 0; rd.asleep = false;
}

function subStep(rd, walls, nWalls) {
  const p = rd.p, pp = rd.pp, w = rd.w, rad = rd.rad, radEff = rd.radEff, nrm = rd.nrm, lo = rd.lo, hi = rd.hi, hmin = rd.hmin;
  const h = rd.h, damp = Math.exp(-rd.drag * h), gh = rd.gravity * h * h, vmax = rd.maxSpeed * h, vmax2 = vmax * vmax;
  // integrate
  for (let i = 0; i < NR; i++) {
    if (w[i] === 0) continue;
    const i3 = i * 3;
    let vx = (p[i3] - pp[i3]) * damp, vy = (p[i3 + 1] - pp[i3 + 1]) * damp, vz = (p[i3 + 2] - pp[i3 + 2]) * damp;
    const v2 = vx * vx + vy * vy + vz * vz;
    if (v2 > vmax2) { const k = vmax / Math.sqrt(v2); vx *= k; vy *= k; vz *= k; }
    pp[i3] = p[i3]; pp[i3 + 1] = p[i3 + 1]; pp[i3 + 2] = p[i3 + 2];
    p[i3] += vx; p[i3 + 1] += vy - gh; p[i3 + 2] += vz;
    nrm[i] = 0;
    if (radEff[i] < rad[i]) radEff[i] = Math.min(rad[i], radEff[i] + 0.3 * h);
  }
  const hingeMin = HINGE_MIN * rd.scale, hingeStep = rd.hingeStep * rd.scale, hingeBand = 0.001 * rd.scale;
  for (let k = 0; k < NH; k++) if (hmin[k] < hingeMin) hmin[k] = Math.min(hingeMin, hmin[k] + 0.5 * h);
  const wallBand = 0.3;
  for (let it = rd.iters; it > 0; it--) {
    // distances
    for (let k = 0; k < NC; k++) {
      const i = R_CI[k * 2], j = R_CI[k * 2 + 1], i3 = i * 3, j3 = j * 3;
      let dx = p[j3] - p[i3], dy = p[j3 + 1] - p[i3 + 1], dz = p[j3 + 2] - p[i3 + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      let target;
      if (d2 > hi[k] * hi[k]) target = hi[k]; else if (d2 < lo[k] * lo[k]) target = lo[k]; else continue;
      const ws = w[i] + w[j];
      if (ws === 0) continue;
      let d = Math.sqrt(d2);
      if (d < 1e-9) { if (target < 1e-9) continue; dx = 0; dy = 1e-9; dz = 0; d = 1e-9; }
      const f = (d - target) / (d * ws), fi = f * w[i], fj = f * w[j];
      p[i3] += dx * fi; p[i3 + 1] += dy * fi; p[i3 + 2] += dz * fi;
      p[j3] -= dx * fj; p[j3 + 1] -= dy * fj; p[j3 + 2] -= dz * fj;
      if (it === 1 && k >= R_BLOCK && k < NC - R_CHAIN) {
        // a joint limit is being hit: make it inelastic (cancel the closing speed along it) so limbs do not bounce off
        // their limits and a body resting against a limit can fall asleep
        const nx = dx / d, ny = dy / d, nz = dz / d;
        const vr = (p[j3] - pp[j3] - p[i3] + pp[i3]) * nx + (p[j3 + 1] - pp[j3 + 1] - p[i3 + 1] + pp[i3 + 1]) * ny + (p[j3 + 2] - pp[j3 + 2] - p[i3 + 2] + pp[i3 + 2]) * nz;
        if ((target === lo[k] && vr < 0) || (target === hi[k] && vr > 0)) {
          const ki = vr * w[i] / ws, kj = vr * w[j] / ws;
          pp[i3] -= nx * ki; pp[i3 + 1] -= ny * ki; pp[i3 + 2] -= nz * ki;
          pp[j3] += nx * kj; pp[j3 + 1] += ny * kj; pp[j3 + 2] += nz * kj;
        }
      }
    }
    // hinges: bend the limb back (mid joint one way, its two neighbours the other way)
    for (let k = 0; k < NH; k++) {
      // on the last pass the stop is also "touched" within a small band above the limit, so that a joint resting on
      // its stop has its closing speed cancelled every sub-step (otherwise it would twitch for ever)
      HG[5] = it === 1 ? hmin[k] + hingeBand : hmin[k];
      if (!hingeOffset(p, k)) continue;
      const a = k < 2 ? 12 + k * 3 : k * 3, a3 = a * 3, b3 = a3 + 3, c3 = a3 + 6, wb = w[a + 1], fx = HG[0], fy = HG[1], fz = HG[2];
      let wa = w[a], wc = w[a + 2];
      // a neighbour that would be pushed into the floor it is lying on cannot give way: the middle joint takes its share
      if (fy < 0) { if (p[a3 + 1] <= radEff[a] + 1e-4) wa = 0; if (p[c3 + 1] <= radEff[a + 2] + 1e-4) wc = 0; }
      const wsum = 2 * wb + (wa + wc) * 0.5;
      if (wsum === 0) continue;
      if (HG[4] < hmin[k]) {
        let del = HG[3];
        // The push back is capped (a force limit of a few g): a deep violation is worked off over several sub-steps
        // instead of snapping, and a limb that is jammed the wrong way under the body comes to rest instead of fighting.
        if (del > hingeStep) del = hingeStep;
        const lam = del / wsum, kb = lam * wb, ka = lam * wa * 0.5, kc = lam * wc * 0.5;
        p[b3] -= fx * kb; p[b3 + 1] -= fy * kb; p[b3 + 2] -= fz * kb;
        p[a3] += fx * ka; p[a3 + 1] += fy * ka; p[a3 + 2] += fz * ka;
        p[c3] += fx * kc; p[c3 + 1] += fy * kc; p[c3 + 2] += fz * kc;
      }
      if (it === 1) {
        const vr = (p[a3] - pp[a3] + p[c3] - pp[c3] - 2 * (p[b3] - pp[b3])) * fx + (p[a3 + 1] - pp[a3 + 1] + p[c3 + 1] - pp[c3 + 1] - 2 * (p[b3 + 1] - pp[b3 + 1])) * fy
          + (p[a3 + 2] - pp[a3 + 2] + p[c3 + 2] - pp[c3 + 2] - 2 * (p[b3 + 2] - pp[b3 + 2])) * fz;
        if (vr < 0) {
          const g = -vr / wsum, gb = g * wb, ga = g * wa * 0.5, gc = g * wc * 0.5;
          pp[b3] += fx * gb; pp[b3 + 1] += fy * gb; pp[b3 + 2] += fz * gb;
          pp[a3] -= fx * ga; pp[a3 + 1] -= fy * ga; pp[a3 + 2] -= fz * ga;
          pp[c3] -= fx * gc; pp[c3 + 1] -= fy * gc; pp[c3 + 2] -= fz * gc;
        }
      }
    }
    // collisions
    for (let i = 0; i < NR; i++) {
      if (w[i] === 0) continue;
      const i3 = i * 3, r = radEff[i];
      if (p[i3 + 1] < r) { nrm[i] += r - p[i3 + 1]; p[i3 + 1] = r; }
      for (let k = 0, o = 0; k < nWalls; k++, o += 6) {
        const nx = walls[o + 2], nz = walls[o + 3];
        const ex = p[i3] - walls[o], ez = p[i3 + 2] - walls[o + 1];
        const d = ex * nx + ez * nz;
        if (d >= rad[i] || d < -wallBand || p[i3 + 1] > walls[o + 5] + rad[i]) continue;
        const u = ex * nz - ez * nx;
        if (u > walls[o + 4] + rad[i] || u < -walls[o + 4] - rad[i]) continue;
        const push = rad[i] - d;
        p[i3] += nx * push; p[i3 + 2] += nz * push;
        // inelastic + friction against the wall
        const vn = (p[i3] - pp[i3]) * nx + (p[i3 + 2] - pp[i3 + 2]) * nz;
        if (vn < 0 || push > 0) {
          const tx = p[i3] - pp[i3] - nx * vn, tz = p[i3 + 2] - pp[i3 + 2] - nz * vn, ty = p[i3 + 1] - pp[i3 + 1];
          const keep = 1 - rd.wallFriction * (it === 1 ? 1 : 0);
          const vnKeep = vn > 0 ? Math.min(vn, 0) : 0;
          pp[i3] = p[i3] - tx * keep - nx * vnKeep; pp[i3 + 2] = p[i3 + 2] - tz * keep - nz * vnKeep;
          if (it === 1) pp[i3 + 1] = p[i3 + 1] - ty * keep;
        }
      }
    }
  }
  // polish: the two rigid blocks are small stiff systems, a few extra passes over just them converge quickly
  for (let it = rd.polish; it > 0; it--) {
    for (let k = 0; k < R_BLOCK; k++) {
      const i = R_CI[k * 2], j = R_CI[k * 2 + 1], i3 = i * 3, j3 = j * 3, ws = w[i] + w[j];
      const dx = p[j3] - p[i3], dy = p[j3 + 1] - p[i3 + 1], dz = p[j3 + 2] - p[i3 + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-9 || ws === 0) continue;
      const f = (d - lo[k]) / (d * ws), fi = f * w[i], fj = f * w[j];
      p[i3] += dx * fi; p[i3 + 1] += dy * fi; p[i3 + 2] += dz * fi;
      p[j3] -= dx * fj; p[j3 + 1] -= dy * fj; p[j3 + 2] -= dz * fj;
    }
  }
  // exact bone lengths for the limb chains, parent to child (the child follows), and the neck / head cones exactly;
  // particle centres never go below y = 0
  if (rd.strict) {
    for (let k = NC - R_CHAIN; k < NC; k++) {
      const i3 = R_CI[k * 2] * 3, j = R_CI[k * 2 + 1], j3 = j * 3, L = lo[k];
      if (w[j] === 0) continue;
      const dx = p[j3] - p[i3], dy = p[j3 + 1] - p[i3 + 1], dz = p[j3 + 2] - p[i3 + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-9) continue;
      const f = L / d - 1, sx = dx * f, sy = dy * f, sz = dz * f; // shift, applied to the previous position too (no kick)
      p[j3] += sx; p[j3 + 1] += sy; p[j3 + 2] += sz; pp[j3] += sx; pp[j3 + 1] += sy; pp[j3 + 2] += sz;
      if (k < NC - R_CHAIN + 2 && L > 1e-6) { // neck (1-3-4) and head (3-4-22): swing the child back onto its cone
        const kc = k === NC - R_CHAIN ? R_CONE_NECK : R_CONE_HEAD, a3 = (k === NC - R_CHAIN ? 1 : 3) * 3, m = lo[kc];
        const ex = p[j3] - p[a3], ey = p[j3 + 1] - p[a3 + 1], ez = p[j3 + 2] - p[a3 + 2];
        if (ex * ex + ey * ey + ez * ez < m * m) {
          let ux = p[i3] - p[a3], uy = p[i3 + 1] - p[a3 + 1], uz = p[i3 + 2] - p[a3 + 2];
          const l1 = Math.sqrt(ux * ux + uy * uy + uz * uz);
          if (l1 > 1e-6) {
            ux /= l1; uy /= l1; uz /= l1;
            let vx = p[j3] - p[i3], vy = p[j3 + 1] - p[i3 + 1], vz = p[j3 + 2] - p[i3 + 2];
            const along = vx * ux + vy * uy + vz * uz;
            vx -= ux * along; vy -= uy * along; vz -= uz * along;
            const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
            let ct = (m * m - l1 * l1 - L * L) / (2 * l1 * L);
            if (ct > 1) ct = 1; else if (ct < -1) ct = -1;
            if (vl > 1e-9) {
              const st = Math.sqrt(1 - ct * ct) * L / vl, cl = ct * L;
              const nx = p[i3] + ux * cl + vx * st, ny = p[i3 + 1] + uy * cl + vy * st, nz = p[i3 + 2] + uz * cl + vz * st;
              // reposition without a kick, then cancel the speed at which it is still pressing into the cone
              let cx = nx - p[j3], cy = ny - p[j3 + 1], cz = nz - p[j3 + 2];
              pp[j3] += cx; pp[j3 + 1] += cy; pp[j3 + 2] += cz;
              p[j3] = nx; p[j3 + 1] = ny; p[j3 + 2] = nz;
              const cn = Math.sqrt(cx * cx + cy * cy + cz * cz);
              if (cn > 1e-12) {
                cx /= cn; cy /= cn; cz /= cn;
                const vn = (nx - pp[j3]) * cx + (ny - pp[j3 + 1]) * cy + (nz - pp[j3 + 2]) * cz;
                if (vn < 0) { pp[j3] += cx * vn; pp[j3 + 1] += cy * vn; pp[j3 + 2] += cz * vn; }
              }
            }
          }
        }
      }
    }
  }
  for (let i = 0; i < NR; i++) {
    if (w[i] === 0) continue;
    const i3 = i * 3;
    if (p[i3 + 1] < 0) { nrm[i] -= p[i3 + 1]; p[i3 + 1] = 0; }
    // walls have the last word over the passes above (out without a kick; no speed into the wall)
    for (let k = 0, o = 0; k < nWalls; k++, o += 6) {
      const nx = walls[o + 2], nz = walls[o + 3], ex = p[i3] - walls[o], ez = p[i3 + 2] - walls[o + 1], d = ex * nx + ez * nz;
      if (d >= rad[i] || d < -wallBand || p[i3 + 1] > walls[o + 5] + rad[i]) continue;
      const u = ex * nz - ez * nx;
      if (u > walls[o + 4] + rad[i] || u < -walls[o + 4] - rad[i]) continue;
      const push = rad[i] - d;
      p[i3] += nx * push; p[i3 + 2] += nz * push; pp[i3] += nx * push; pp[i3 + 2] += nz * push;
      const vn = (p[i3] - pp[i3]) * nx + (p[i3 + 2] - pp[i3 + 2]) * nz;
      if (vn < 0) { pp[i3] += nx * vn; pp[i3 + 2] += nz * vn; }
    }
  }
  // floor friction (Coulomb, from the accumulated normal correction) and inelastic landing; speed for sleeping
  const mu = rd.friction, cd = 1 - Math.exp(-rd.contactDrag * h);
  let max2 = 0, sum2 = 0, msum = 0;
  for (let i = 0; i < NR; i++) {
    if (w[i] === 0) continue;
    const i3 = i * 3;
    if (nrm[i] > 0) {
      const tx = p[i3] - pp[i3], tz = p[i3 + 2] - pp[i3 + 2], vt = Math.sqrt(tx * tx + tz * tz), lim = mu * nrm[i];
      if (vt <= lim) { pp[i3] = p[i3]; pp[i3 + 2] = p[i3 + 2]; } else { const k = lim / vt; pp[i3] += tx * k; pp[i3 + 2] += tz * k; }
      if (p[i3 + 1] - pp[i3 + 1] < 0 || pp[i3 + 1] < radEff[i]) pp[i3 + 1] = p[i3 + 1];
      // a body touching the floor is soft and lossy: bleed off what is left of the velocity
      pp[i3] += (p[i3] - pp[i3]) * cd; pp[i3 + 1] += (p[i3 + 1] - pp[i3 + 1]) * cd; pp[i3 + 2] += (p[i3 + 2] - pp[i3 + 2]) * cd;
    }
    const vx = p[i3] - pp[i3], vy = p[i3 + 1] - pp[i3 + 1], vz = p[i3 + 2] - pp[i3 + 2], v2 = vx * vx + vy * vy + vz * vz;
    if (v2 > max2) max2 = v2;
    sum2 += v2 / w[i]; msum += 1 / w[i];
  }
  rd.speed = Math.sqrt(max2) / h;
  rd.rms = Math.sqrt(sum2 / (msum || 1)) / h;
  rd.time += h;
  // asleep when nothing moves, or when the body as a whole is still and only a light extremity keeps twitching
  if (rd.speed < rd.sleepSpeed) rd.calm += h; else rd.calm = 0;
  if (rd.rms < rd.sleepSpeed * 0.3) rd.calm2 += h; else rd.calm2 = 0;
}

/** Advance by dt seconds (any frame time; fixed sub-steps internally, at most rd.maxSub per call).
 *  walls: optional Float32Array of vertical wall panels, 6 floats each [cx, cz, nx, nz, halfWidth, height] (centre on the
 *  floor, unit normal pointing into the room — the same numbers as room.js walls). Returns true once asleep (settled);
 *  a sleeping ragdoll costs nothing and stays asleep until an impulse wakes it. */
export function ragdollStep(rd, dt, walls = null, nWalls = walls ? (walls.length / 6) | 0 : 0) {
  if (rd.asleep) return true;
  const h = rd.h;
  rd.acc += dt > 0 ? dt : 0;
  let n = Math.floor(rd.acc / h);
  if (n > rd.maxSub) { n = rd.maxSub; rd.acc = n * h; }
  rd.acc -= n * h;
  for (let k = 0; k < n; k++) {
    subStep(rd, walls, nWalls);
    if (rd.calm >= rd.sleepTime || rd.calm2 >= rd.sleepTime * 3 || rd.time >= rd.maxTime) {
      for (let i = 0; i < NR * 3; i++) rd.pp[i] = rd.p[i];
      updateRiders(rd);
      rd.asleep = true; rd.acc = 0; rd.alpha = 1; rd.speed = 0;
      return true;
    }
  }
  if (n > 0) updateRiders(rd);
  rd.alpha = rd.acc / h;
  return false;
}

/** Add a velocity change (m/s) to one particle (a bone index = that bone's joint, or a POINT index). Wakes the ragdoll. */
export function ragdollImpulse(rd, point, vx, vy, vz) {
  const h = rd.h, pp = rd.pp;
  if (point === 0 || point === 2) { // hips / chest joint: push the whole block they ride on
    const blk = point === 0 ? R_PELVIS : R_CHEST;
    for (let k = 0; k < blk.length; k++) { const j3 = blk[k] * 3; pp[j3] -= vx * h; pp[j3 + 1] -= vy * h; pp[j3 + 2] -= vz * h; }
  } else {
    if (rd.w[point] === 0) return;
    pp[point * 3] -= vx * h; pp[point * 3 + 1] -= vy * h; pp[point * 3 + 2] -= vz * h;
  }
  if (rd.asleep) { rd.asleep = false; rd.acc = 0; rd.time = 0; }
  rd.calm = 0; rd.calm2 = 0;
}

/** Add a velocity change (m/s) at a world point: full on the nearest particle, falling off to zero at `radius` from it
 *  for the others (a bullet: small radius; a blast: 1 m+). Returns the nearest particle index. */
export function ragdollImpulseAt(rd, x, y, z, vx, vy, vz, radius = 0.35) {
  const p = rd.p, pp = rd.pp, w = rd.w, h = rd.h;
  let best = -1, bd = Infinity;
  for (let i = 0; i < NR; i++) {
    if (w[i] === 0) continue;
    const dx = p[i * 3] - x, dy = p[i * 3 + 1] - y, dz = p[i * 3 + 2] - z, d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = i; }
  }
  if (best < 0) return -1;
  bd = Math.sqrt(bd);
  for (let i = 0; i < NR; i++) {
    if (w[i] === 0) continue;
    const dx = p[i * 3] - x, dy = p[i * 3 + 1] - y, dz = p[i * 3 + 2] - z;
    let f = 1 - (Math.sqrt(dx * dx + dy * dy + dz * dz) - bd) / radius;
    if (i === best) f = 1; else if (f <= 0) continue; else f *= f;
    pp[i * 3] -= vx * h * f; pp[i * 3 + 1] -= vy * h * f; pp[i * 3 + 2] -= vz * h * f;
  }
  if (rd.asleep) { rd.asleep = false; rd.acc = 0; rd.time = 0; }
  rd.calm = 0; rd.calm2 = 0;
  return best;
}

/** Kinetic + gravitational potential energy in joules (particle masses sum to ~70 kg). */
export function ragdollEnergy(rd) {
  const p = rd.p, pp = rd.pp, h = rd.h;
  let e = 0;
  for (let i = 0; i < NR; i++) {
    if (rd.w[i] === 0) continue;
    const i3 = i * 3, m = 1 / rd.w[i];
    const vx = (p[i3] - pp[i3]) / h, vy = (p[i3 + 1] - pp[i3 + 1]) / h, vz = (p[i3 + 2] - pp[i3 + 2]) / h;
    e += 0.5 * m * (vx * vx + vy * vy + vz * vz) + m * rd.gravity * p[i3 + 1];
  }
  return e;
}

/** Convert the ragdoll's particles back into `pose` (root at the origin, hips placed through pose.hip, per-bone local
 *  deltas), so solvePose()/skin() and rayZones() work unchanged. Pelvis and rib cage get their full orientation from
 *  their particle blocks; every other bone is a swing from its hand-over direction with the twist it had then, carried
 *  by its parent. pose.s is left alone (dismemberment survives); the jaw keeps whatever pose.q[5] holds. */
export function ragdollToPose(rd, rig, pose) {
  const P = RP, p = rd.p, pp = rd.pp, a = rd.alpha < 1 ? rd.alpha : 1, wq = pose.wq, q = pose.q, K = rd.K, B = rd.B, c = rig.cdir, W = RW;
  for (let i = 0; i < NR * 3; i++) P[i] = pp[i] + (p[i] - pp[i]) * a;
  // pelvis block -> hips (W[0..3])
  pelvisFrameT(P);
  qmulA(T, 0, K, 0, W, 0);
  wq[0] = q[0] = W[0]; wq[1] = q[1] = W[1]; wq[2] = q[2] = W[2]; wq[3] = q[3] = W[3];
  // rib-cage block (W[4..7]) -> spine (W[8..11]) and chest (W[12..15])
  chestFrameT(P);
  W[4] = T[0]; W[5] = T[1]; W[6] = T[2]; W[7] = T[3];
  qmulA(W, 4, K, 4, W, 8);
  wq[4] = W[8]; wq[5] = W[9]; wq[6] = W[10]; wq[7] = W[11];
  qmulCA(W, 0, W, 8, q, 4);
  qmulA(W, 4, K, 8, W, 12);
  wq[8] = W[12]; wq[9] = W[13]; wq[10] = W[14]; wq[11] = W[15];
  qmulCA(W, 8, W, 12, q, 8);
  // root: hips joint placed so that FK lands the spine joint exactly on its particle
  pose.pos[0] = pose.pos[1] = pose.pos[2] = 0;
  pose.yaw = 0; pose.pitch = 0; pose.roll = 0;
  if (rig.hasCorr) qmulA(W, 0, rig.corr, 0, W, 16); else { W[16] = W[0]; W[17] = W[1]; W[18] = W[2]; W[19] = W[3]; }
  qrotA(W, 16, rig.off, 3, W, 20);
  const s0 = pose.s[0];
  pose.hip[0] = P[3] - W[20] * s0 - rig.rest[0]; pose.hip[1] = P[4] - W[21] * s0 - rig.rest[1]; pose.hip[2] = P[5] - W[22] * s0 - rig.rest[2];
  // everything else: swing
  for (let k = 0; k < R_SWING.length; k += 2) {
    const i = R_SWING[k], t = R_SWING[k + 1] * 3, i3 = i * 3, i4 = i * 4, p4 = PARENT[i] * 4;
    qmulA(wq, p4, B, i4, W, 16); // reference orientation: the parent's, with the bone's own delta from the hand-over
    let dx = P[t] - P[i3], dy = P[t + 1] - P[i3 + 1], dz = P[t + 2] - P[i3 + 2];
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dl > 1e-7) {
      qrotA(W, 16, c, i3, V, 0);
      V[3] = dx / dl; V[4] = dy / dl; V[5] = dz / dl;
      qfromToT();
      qmulA(T, 0, W, 16, W, 16);
      const n = 1 / Math.sqrt(W[16] * W[16] + W[17] * W[17] + W[18] * W[18] + W[19] * W[19]);
      W[16] *= n; W[17] *= n; W[18] *= n; W[19] *= n;
    }
    qmulCA(wq, p4, W, 16, q, i4); // (uses the parent's wq before the bone's own is written: they never alias)
    wq[i4] = W[16]; wq[i4 + 1] = W[17]; wq[i4 + 2] = W[18]; wq[i4 + 3] = W[19];
  }
}

// ------------------------------------------------------------------------------------------------- hit zones
export const ZONE = { HEAD: 0, TORSO: 1, ARM_L: 2, ARM_R: 3, LEG_L: 4, LEG_R: 5 };
// [pointA, pointB, radius at 1.78 m, zone, bone]; the first entry is a sphere centred between its two points
export const HIT_ZONES = [
  [4, 22, 0.115, 0, 4],
  [3, 4, 0.06, 1, 3], [2, 3, 0.16, 1, 2], [0, 2, 0.145, 1, 1],
  [6, 7, 0.055, 2, 6], [7, 8, 0.048, 2, 7], [8, 18, 0.04, 2, 8],
  [9, 10, 0.055, 3, 9], [10, 11, 0.048, 3, 10], [11, 19, 0.04, 3, 11],
  [12, 13, 0.085, 4, 12], [13, 14, 0.06, 4, 13], [14, 20, 0.045, 4, 14],
  [15, 16, 0.085, 5, 15], [16, 17, 0.06, 5, 16], [17, 21, 0.045, 5, 17],
];
const NZ = HIT_ZONES.length;
const HZ = new Float32Array(NZ * 5);
for (let k = 0; k < NZ; k++) for (let m = 0; m < 5; m++) HZ[k * 5 + m] = HIT_ZONES[k][m];

/** Reusable ray result: zone (ZONE.*), bone, index (row of HIT_ZONES), t (distance along the ray), point (world). */
export function createHit() { return { zone: -1, bone: -1, index: -1, t: 0, point: new Float32Array(3) }; }

/** Ray vs the skeleton's hit capsules, from the last fk() (animated or ragdoll). (dx, dy, dz) need not be normalised;
 *  t is a distance in metres. Zones of bones scaled to 0 (dismembered) are skipped. Returns true and fills `hit` with
 *  the nearest hit within maxT; a ray starting inside a zone hits at t = 0. No allocation. */
export function rayZones(rig, pose, ox, oy, oz, dx, dy, dz, maxT, hit) {
  A[0] = ox; A[1] = oy; A[2] = oz; A[3] = dx; A[4] = dy; A[5] = dz;
  return rayZonesV(rig, pose, A, 0, maxT, hit);
}

/** rayZones with origin = ray[o..o+2] and direction = ray[o+3..o+5] (any typed array): the form for hot loops. */
export function rayZonesV(rig, pose, ray, o, maxT, hit) {
  const wp = pose.wp, ws = pose.ws, sc = rig.scale, ox = ray[o], oy = ray[o + 1], oz = ray[o + 2];
  let dx = ray[o + 3], dy = ray[o + 4], dz = ray[o + 5];
  const dn = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
  dx *= dn; dy *= dn; dz *= dn;
  maxT = +maxT;
  { // broad phase: everything lies within ~1.3 m (scaled) of the spine joint
    const ex = wp[3] - ox, ey = wp[4] - oy, ez = wp[5] - oz, R = 1.35 * sc;
    const along = ex * dx + ey * dy + ez * dz, perp2 = ex * ex + ey * ey + ez * ez - along * along;
    if (perp2 > R * R || along < -R || along > maxT + R) return false;
  }
  let bestT = maxT, best = -1;
  for (let k = 0; k < NZ; k++) {
    const o = k * 5, bone = HZ[o + 4], bs = ws[bone];
    if (bs === 0) continue;
    const a = HZ[o] * 3, b = HZ[o + 1] * 3, r = HZ[o + 2] * sc * bs;
    let ax = wp[a], ay = wp[a + 1], az = wp[a + 2], bx = wp[b], by = wp[b + 1], bz = wp[b + 2];
    if (k === 0) { ax = bx = (ax + bx) / 2; ay = by = (ay + by) / 2; az = bz = (az + bz) / 2; }
    const bax = bx - ax, bay = by - ay, baz = bz - az, oax = ox - ax, oay = oy - ay, oaz = oz - az;
    const baba = bax * bax + bay * bay + baz * baz, bard = bax * dx + bay * dy + baz * dz, baoa = bax * oax + bay * oay + baz * oaz;
    const rdoa = dx * oax + dy * oay + dz * oaz, oaoa = oax * oax + oay * oay + oaz * oaz;
    // origin inside the capsule?
    let s = baba > 1e-12 ? baoa / baba : 0;
    if (s < 0) s = 0; else if (s > 1) s = 1;
    if (oaoa - 2 * s * baoa + s * s * baba <= r * r) { bestT = 0; best = k; break; }
    let t = -1;
    const A = baba - bard * bard;
    if (A > 1e-9 * baba && baba > 1e-12) {
      const Bq = baba * rdoa - baoa * bard, C = baba * oaoa - baoa * baoa - r * r * baba, hq = Bq * Bq - A * C;
      if (hq < 0) continue;
      const tc = (-Bq - Math.sqrt(hq)) / A, y = baoa + tc * bard;
      if (y > 0 && y < baba) t = tc;
      else { // end caps
        const cx = y <= 0 ? oax : ox - bx, cy = y <= 0 ? oay : oy - by, cz = y <= 0 ? oaz : oz - bz;
        const b2 = dx * cx + dy * cy + dz * cz, h2 = b2 * b2 - (cx * cx + cy * cy + cz * cz - r * r);
        if (h2 < 0) continue;
        t = -b2 - Math.sqrt(h2);
      }
    } else { // sphere, or ray parallel to the axis: nearest of the two end spheres
      const h1 = rdoa * rdoa - (oaoa - r * r);
      if (h1 >= 0) t = -rdoa - Math.sqrt(h1);
      const cx = ox - bx, cy = oy - by, cz = oz - bz, b2 = dx * cx + dy * cy + dz * cz, h2 = b2 * b2 - (cx * cx + cy * cy + cz * cz - r * r);
      if (h2 >= 0) { const t2 = -b2 - Math.sqrt(h2); if (t2 >= 0 && (t < 0 || t2 < t)) t = t2; }
    }
    if (t >= 0 && t < bestT) { bestT = t; best = k; }
  }
  if (best < 0) return false;
  hit.index = best; hit.zone = HZ[best * 5 + 3]; hit.bone = HZ[best * 5 + 4]; hit.t = bestT;
  hit.point[0] = ox + dx * bestT; hit.point[1] = oy + dy * bestT; hit.point[2] = oz + dz * bestT;
  return true;
}
