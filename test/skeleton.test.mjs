// node --test skeleton.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../zombies/zombie/skeleton.js';

const { NB, NP, NR, PARENT, TAIL, BONE: B, POINT: P, ZONE } = S;

// ---------------------------------------------------------------- independent reference maths (deliberately naive)
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qaxis = (x, y, z, ang) => { const l = Math.hypot(x, y, z), s = Math.sin(ang / 2) / l; return [x * s, y * s, z * s, Math.cos(ang / 2)]; };
const qrot = (q, v) => { const r = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]); return [r[0], r[1], r[2]]; };
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => mul(a, 1 / len(a));
const v3 = (arr, i) => [arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]];
const q4 = (arr, i) => [arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3]];
const mapply = (m, o, v) => [
  m[o] * v[0] + m[o + 4] * v[1] + m[o + 8] * v[2] + m[o + 12],
  m[o + 1] * v[0] + m[o + 5] * v[1] + m[o + 9] * v[2] + m[o + 13],
  m[o + 2] * v[0] + m[o + 6] * v[1] + m[o + 10] * v[2] + m[o + 14]];
const near = (a, b, tol, msg) => { for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) <= tol, `${msg || ''} [${i}] ${a[i]} vs ${b[i]} (tol ${tol})`); };
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const finite = (arr, msg) => { for (let i = 0; i < arr.length; i++) assert.ok(Number.isFinite(arr[i]), `${msg}: non-finite at ${i}`); };

function randomPose(pose, r, amount = 1) {
  S.resetPose(pose);
  pose.pos[0] = (r() - 0.5) * 4; pose.pos[2] = (r() - 0.5) * 4;
  pose.yaw = (r() - 0.5) * 6; pose.pitch = (r() - 0.5) * 0.4 * amount; pose.roll = (r() - 0.5) * 0.4 * amount;
  pose.hip[1] = -r() * 0.1;
  for (let i = 0; i < NB; i++) {
    const q = qaxis(r() - 0.5, r() - 0.5, r() - 0.5, (r() - 0.5) * 1.6 * amount);
    pose.q.set(q, i * 4);
  }
}
// a believable mid-stride zombie (no joint beyond its ragdoll limits)
function walkPose(pose, yaw = 0) {
  S.resetPose(pose);
  pose.yaw = yaw; pose.hip[1] = -0.03;
  S.setBoneEuler(pose, B.SPINE, 0.2, 0, 0); S.setBoneEuler(pose, B.CHEST, 0.1, 0.1, 0); S.setBoneEuler(pose, B.HEAD, -0.1, 0.2, 0.1);
  S.setBoneEuler(pose, B.THIGH_L, -0.5, 0, 0); S.setBoneEuler(pose, B.SHIN_L, 0.4, 0, 0);
  S.setBoneEuler(pose, B.THIGH_R, 0.35, 0, 0); S.setBoneEuler(pose, B.SHIN_R, 0.5, 0, 0);
  S.setBoneEuler(pose, B.UPPER_ARM_L, -1.2, 0, 0); S.setBoneEuler(pose, B.FORE_ARM_L, -0.3, 0, 0);
  S.setBoneEuler(pose, B.UPPER_ARM_R, -1.0, 0, 0.2); S.setBoneEuler(pose, B.FORE_ARM_R, -0.5, 0, 0);
}
function tPoseRig() {
  const c = S.canonicalRig(), j = Float64Array.from(c.rest.subarray(0, NB * 3)), tips = new Float64Array(15).fill(NaN);
  for (let side = 0; side < 2; side++) {
    const m = side ? -1 : 1, b = 6 + side * 3;
    let x = j[b * 3];
    for (let k = 1; k <= 2; k++) { x += m * c.len[b + k - 1]; j[(b + k) * 3] = x; j[(b + k) * 3 + 1] = j[b * 3 + 1]; j[(b + k) * 3 + 2] = 0; }
    tips[side * 3] = x + m * c.len[b + 2]; tips[side * 3 + 1] = j[b * 3 + 1]; tips[side * 3 + 2] = 0;
    tips.set(v3(c.rest, P.TOE_L + side), (2 + side) * 3);
  }
  tips.set(v3(c.rest, P.HEAD_TOP), 12);
  return S.createRig({ joints: j, tips });
}

const rig = S.canonicalRig();

// =========================================================================================== rest pose and skinning
test('canonical rest pose: 1.78 m, symmetric, arms hang slightly out, topology', () => {
  assert.equal(NB, 18); assert.equal(NP, 23);
  assert.deepEqual(Array.from(PARENT), [-1, 0, 1, 2, 3, 4, 2, 6, 7, 2, 9, 10, 0, 12, 13, 0, 15, 16]);
  near([rig.rest[P.HEAD_TOP * 3 + 1]], [1.78], 1e-6, 'height');
  for (const [l, r] of [[6, 9], [7, 10], [8, 11], [12, 15], [13, 16], [14, 17], [18, 19], [20, 21]]) {
    near([rig.rest[l * 3], rig.rest[l * 3 + 1], rig.rest[l * 3 + 2]], [-rig.rest[r * 3], rig.rest[r * 3 + 1], rig.rest[r * 3 + 2]], 1e-6, 'mirror');
  }
  assert.ok(rig.rest[6 * 3] > 0, "character's left is +X");
  assert.ok(rig.rest[P.TOE_L * 3 + 2] > rig.rest[14 * 3 + 2] + 0.1, 'faces +Z (toes forward)');
  const armDir = v3(rig.dir, 6);
  assert.ok(armDir[1] < -0.95 && armDir[0] > 0.1 && armDir[0] < 0.3, 'left arm hangs down, slightly out');
  for (let i = 0; i < NB; i++) { assert.ok(rig.len[i] > 0.05 && rig.len[i] < 0.5, `bone ${i} length ${rig.len[i]}`); near([len(v3(rig.dir, i))], [1], 1e-6); }
  // legs ~ 0.93 m of a 1.78 m body, arm span sensible
  near([rig.len[12] + rig.len[13]], [0.845], 0.01); near([rig.len[6] + rig.len[7] + rig.len[8]], [0.74], 0.01);
  const feetY = Math.min(rig.rest[P.TOE_L * 3 + 1], rig.rest[14 * 3 + 1]);
  assert.ok(feetY >= 0 && feetY < 0.05);
});

test('skinning matrices are identity at rest, joints are at their rest positions', () => {
  const pose = S.createPose(), m = new Float32Array(16 + NB * 16).fill(7);
  S.solvePose(rig, pose, m, 16);
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let i = 0; i < NB; i++) near(Array.from(m.subarray(16 + i * 16, 32 + i * 16)), I, 1e-6, `bone ${i}`);
  near(Array.from(pose.wp), Array.from(rig.rest), 1e-6, 'wp');
  assert.ok(m.subarray(0, 16).every((v) => v === 7), 'writes only at the offset');
  // scaled rig too
  const big = S.createRig({ height: 2.1 }), p2 = S.createPose();
  S.solvePose(big, p2, m, 0);
  for (let i = 0; i < NB; i++) near(Array.from(m.subarray(i * 16, 16 + i * 16)), I, 1e-6);
  near([big.rest[P.HEAD_TOP * 3 + 1], big.scale], [2.1, 2.1 / 1.78], 1e-5);
});

test('rigid motion: root transform with identity deltas moves every bone by the same rigid matrix', () => {
  const pose = S.createPose(), m = new Float32Array(NB * 16);
  pose.pos.set([1.5, 0.2, -2]); pose.yaw = 0.7; pose.pitch = 0.25; pose.roll = -0.3;
  S.solvePose(rig, pose, m);
  const R = qmul(qmul(qaxis(0, 1, 0, 0.7), qaxis(1, 0, 0, 0.25)), qaxis(0, 0, 1, -0.3)); // Ry * Rx * Rz
  for (let i = 0; i < NB; i++) {
    near(Array.from(m.subarray(i * 16, i * 16 + 16)), Array.from(m.subarray(0, 16)), 2e-6, `bone ${i} == bone 0`);
    for (const pt of [[0, 0, 0], [0.3, 1.2, -0.4], v3(rig.rest, i)]) near(mapply(m, i * 16, pt), add([1.5, 0.2, -2], qrot(R, pt)), 3e-6, 'matches Ry*Rx*Rz');
  }
  for (let i = 0; i < NP; i++) near(v3(pose.wp, i), add([1.5, 0.2, -2], qrot(R, v3(rig.rest, i))), 3e-6, `point ${i}`);
  // orthonormal, det +1, bottom row 0 0 0 1
  const c0 = [m[0], m[1], m[2]], c1 = [m[4], m[5], m[6]], c2 = [m[8], m[9], m[10]];
  near([len(c0), len(c1), len(c2), dot(c0, c1), dot(c0, c2), dot(c1, c2), dot(cross(c0, c1), c2)], [1, 1, 1, 0, 0, 0, 1], 1e-6);
  near([m[3], m[7], m[11], m[15]], [0, 0, 0, 1], 0);
  // yaw convention: +yaw turns the facing direction (+Z) towards +X, like three.js rotation.y
  S.resetPose(pose); pose.yaw = Math.PI / 2; S.fk(rig, pose);
  const toe = sub(v3(pose.wp, P.TOE_L), v3(pose.wp, 14));
  assert.ok(toe[0] > 0.1 && Math.abs(toe[2]) < 1e-6);
});

test('hierarchy: child joint = parent joint + parentRotation * (childRest - parentRest); matrices carry rest points there', () => {
  const pose = S.createPose(), m = new Float32Array(NB * 16), r = rng(11);
  for (let trial = 0; trial < 50; trial++) {
    randomPose(pose, r);
    S.solvePose(rig, pose, m);
    const R = qmul(qmul(qaxis(0, 1, 0, pose.yaw), qaxis(1, 0, 0, pose.pitch)), qaxis(0, 0, 1, pose.roll));
    const wq = [], wp = [];
    for (let i = 0; i < NB; i++) {
      const p = PARENT[i];
      if (p < 0) { wq[i] = qmul(R, q4(pose.q, 0)); wp[i] = add(v3(pose.pos, 0), qrot(R, add(v3(rig.rest, 0), v3(pose.hip, 0)))); } else {
        wq[i] = qmul(wq[p], q4(pose.q, i));
        wp[i] = add(wp[p], qrot(wq[p], sub(v3(rig.rest, i), v3(rig.rest, p))));
      }
      near(v3(pose.wp, i), wp[i], 5e-6, `joint ${i}`);
      near(mapply(m, i * 16, v3(rig.rest, i)), wp[i], 5e-6, `matrix ${i} moves its joint`);
    }
    for (let i = 0; i < NB; i++) {
      if (TAIL[i] < 0) continue;
      const t = TAIL[i];
      near(mapply(m, i * 16, v3(rig.rest, t)), v3(pose.wp, t), 5e-6, `matrix ${i} moves its tail`);
      near([len(sub(v3(pose.wp, t), v3(pose.wp, i)))], [rig.len[i]], 5e-6, `bone ${i} length`);
    }
  }
});

test('setBoneEuler / setBoneWorld conventions', () => {
  const pose = S.createPose();
  S.setBoneEuler(pose, B.THIGH_L, 0.5, 0, 0); S.fk(rig, pose);
  assert.ok(pose.wp[13 * 3 + 2] < rig.rest[13 * 3 + 2] - 0.15, 'positive pitch swings a hanging limb backwards (-Z)');
  S.resetPose(pose); S.setBoneEuler(pose, B.HEAD, 0, 0.5, 0); S.fk(rig, pose);
  const fwd = qrot(q4(pose.wq, B.HEAD), [0, 0, 1]);
  assert.ok(fwd[0] > 0.4, 'positive yaw turns the head towards +X (its left)');
  S.resetPose(pose); S.setBoneEuler(pose, B.UPPER_ARM_L, 0, 0, 1.0); S.fk(rig, pose);
  assert.ok(pose.wp[7 * 3 + 1] > rig.rest[7 * 3 + 1] + 0.1 && pose.wp[7 * 3] > rig.rest[7 * 3], 'positive roll raises the left arm sideways');
  // setBoneWorld: plant a foot flat regardless of the leg above it
  const r = rng(5); randomPose(pose, r); S.fk(rig, pose);
  const flat = qaxis(0, 1, 0, pose.yaw);
  S.setBoneWorld(pose, B.FOOT_R, flat[0], flat[1], flat[2], flat[3]); S.fk(rig, pose);
  const got = q4(pose.wq, B.FOOT_R), s = dot(got, flat) + got[3] * flat[3] - dot(got, flat) + 0; // sign check below
  near(got.map((v) => v * Math.sign(got[3] * flat[3] + dot(got, flat) || 1)), flat, 1e-5, 'foot world rotation');
  assert.ok(Number.isFinite(s));
});

test('bone scale 0 collapses the bone and all of its descendants onto the joint', () => {
  const pose = S.createPose(), m = new Float32Array(NB * 16), ref = new Float32Array(NB * 16), r = rng(3);
  randomPose(pose, r);
  S.solvePose(rig, pose, ref);
  const refWp = Float32Array.from(pose.wp);
  pose.s[B.UPPER_ARM_L] = 0;
  S.solvePose(rig, pose, m);
  const joint = v3(pose.wp, B.UPPER_ARM_L);
  near(joint, v3(refWp, B.UPPER_ARM_L), 1e-6, 'the joint itself stays put');
  for (const b of [6, 7, 8]) {
    near(v3(pose.wp, b), joint, 1e-6, `joint ${b} collapsed`);
    for (const pt of [[0.3, 1.2, 0.1], [0, 0, 0], [-1, 2, 3]]) near(mapply(m, b * 16, pt), joint, 1e-5, `matrix ${b} collapses every vertex`);
  }
  near(v3(pose.wp, P.HAND_TIP_L), joint, 1e-6, 'tip collapsed');
  for (let b = 0; b < NB; b++) if (b < 6 || b > 8) near(Array.from(m.subarray(b * 16, b * 16 + 16)), Array.from(ref.subarray(b * 16, b * 16 + 16)), 0, `bone ${b} untouched`);
  // a leg below the knee, and a partial (stump) scale
  S.resetPose(pose); pose.s[B.SHIN_R] = 0; S.solvePose(rig, pose, m);
  near(v3(pose.wp, 17), v3(rig.rest, 16), 1e-6); near(v3(pose.wp, P.TOE_R), v3(rig.rest, 16), 1e-6);
  near(mapply(m, 15 * 16, v3(rig.rest, 16)), v3(rig.rest, 16), 1e-6, 'thigh unaffected');
  S.resetPose(pose); pose.s[B.FORE_ARM_L] = 0.5; S.fk(rig, pose);
  near([len(sub(v3(pose.wp, 8), v3(pose.wp, 7)))], [rig.len[7] * 0.5], 1e-6, 'scale 0.5 halves the bone');
});

test('createRig from arbitrary joint positions (imported proportions)', () => {
  const c = rig;
  const same = S.createRig({ joints: c.rest.subarray(0, 54), tips: c.rest.subarray(54), jawTip: add(v3(c.rest, 5), v3(c.tailOff, 5)) });
  near(Array.from(same.rest), Array.from(c.rest), 0); near(Array.from(same.len), Array.from(c.len), 1e-7); near(Array.from(same.dir), Array.from(c.dir), 1e-7);
  near([same.scale], [1], 1e-6);
  // derived tips are close to the canonical ones
  const derived = S.createRig({ joints: c.rest.subarray(0, 54) });
  for (let k = 18; k < 23; k++) near(v3(derived.rest, k), v3(c.rest, k), 0.012, `derived tip ${k}`);
  // a short, stocky rig: identity at rest, lengths follow the input
  const j = Float64Array.from(c.rest.subarray(0, 54)).map((v, i) => (i % 3 === 1 ? v * 0.8 : v * 1.1));
  const stocky = S.createRig({ joints: j }), pose = S.createPose(), m = new Float32Array(NB * 16);
  S.solvePose(stocky, pose, m);
  near(Array.from(m.subarray(0, 16)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1e-6);
  near([stocky.len[12]], [c.len[12] * 0.8], 1e-5); near([stocky.scale], [0.8], 1e-5);
});

test('rest correction: a T-pose rig hangs its arms like the canonical rig under the same animation', () => {
  const t = tPoseRig();
  assert.ok(Math.abs(t.dir[6 * 3] - 1) < 1e-6 && Math.abs(t.dir[9 * 3] + 1) < 1e-6, 'T-pose arms along +-X at rest');
  const pose = S.createPose(), poseC = S.createPose(), m = new Float32Array(NB * 16);
  // before correction: identity deltas leave the arms horizontal
  S.fk(t, pose);
  assert.ok(Math.abs(pose.wp[8 * 3 + 1] - pose.wp[6 * 3 + 1]) < 1e-6);
  S.restCorrection(t);
  // canonical idle (identity deltas): arms now hang down exactly where the canonical rig's do
  S.solvePose(t, pose, m); S.fk(rig, poseC);
  assert.ok(pose.wp[8 * 3 + 1] < pose.wp[6 * 3 + 1] - 0.5, 'wrist well below the shoulder');
  near(Array.from(pose.wp), Array.from(poseC.wp), 2e-6, 'same joints as the canonical rig');
  // the skin matrix carries the T-pose rest geometry onto the hanging arm
  near(mapply(m, 6 * 16, v3(t.rest, 7)), v3(poseC.wp, 7), 2e-6, 'T-pose elbow vertex lands on the hanging elbow');
  near(mapply(m, 7 * 16, v3(t.rest, 8)), v3(poseC.wp, 8), 2e-6);
  near(mapply(m, 8 * 16, v3(t.rest, P.HAND_TIP_L)), v3(poseC.wp, P.HAND_TIP_L), 2e-6);
  near(Array.from(m.subarray(0, 16)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1e-6, 'uncorrected bones still identity');
  // the same animation drives both
  const r = rng(21);
  for (let k = 0; k < 30; k++) {
    randomPose(pose, r); poseC.q.set(pose.q); poseC.pos.set(pose.pos); poseC.hip.set(pose.hip);
    poseC.yaw = pose.yaw; poseC.pitch = pose.pitch; poseC.roll = pose.roll;
    S.fk(t, pose); S.fk(rig, poseC);
    near(Array.from(pose.wp), Array.from(poseC.wp), 1e-5, 'animated T rig == canonical rig');
  }
  // IK on the corrected rig still reaches
  S.resetPose(pose); S.fk(t, pose);
  const tgt = [0.25, 1.3, 0.35];
  assert.ok(S.ikLimb(t, pose, B.UPPER_ARM_L, ...tgt, 0, -1, -1));
  near(v3(pose.wp, 8), tgt, 1e-3);
  // A-pose (arms 45 degrees down) corrects the same way
  const a = S.createRig({ joints: (() => { const j = Float64Array.from(rig.rest.subarray(0, 54)); for (let s = 0; s < 2; s++) { const m2 = s ? -1 : 1, b = 6 + s * 3; let x = j[b * 3], y = j[b * 3 + 1]; for (let k = 1; k <= 2; k++) { x += m2 * rig.len[b + k - 1] * Math.SQRT1_2; y -= rig.len[b + k - 1] * Math.SQRT1_2; j[(b + k) * 3] = x; j[(b + k) * 3 + 1] = y; } } return j; })() });
  S.restCorrection(a); S.resetPose(pose); S.fk(a, pose); S.resetPose(poseC); S.fk(rig, poseC);
  near(Array.from(pose.wp.subarray(0, 54)), Array.from(poseC.wp.subarray(0, 54)), 2e-6, 'A-pose joints');
});

// ================================================================================================================ IK
test('two-bone IK reaches reachable targets within 1 mm (legs and arms, any body pose) and bends towards the pole', () => {
  const pose = S.createPose(), r = rng(101);
  let worst = 0, n = 0;
  for (let trial = 0; trial < 2000; trial++) {
    randomPose(pose, r, 0.6); S.fk(rig, pose);
    const upper = [6, 9, 12, 15][trial % 4], a = v3(pose.wp, upper), l1 = rig.len[upper], l2 = rig.len[upper + 1];
    const d = Math.abs(l1 - l2) + 0.01 + r() * (l1 + l2 - Math.abs(l1 - l2) - 0.012);
    const tgt = add(a, mul(norm([r() - 0.5, r() - 0.5, r() - 0.5]), d));
    const pole = norm([r() - 0.5, r() - 0.5, r() - 0.5]);
    const ok = S.ikLimb(rig, pose, upper, ...tgt, ...pole);
    assert.equal(ok, true, 'reported reached');
    const e = len(sub(v3(pose.wp, upper + 2), tgt)); worst = Math.max(worst, e);
    assert.ok(e < 1e-3, `trial ${trial} limb ${upper}: error ${e}`);
    near([len(sub(v3(pose.wp, upper + 1), a)), len(sub(v3(pose.wp, upper + 2), v3(pose.wp, upper + 1)))], [l1, l2], 1e-5, 'bone lengths kept');
    // mid joint is on the pole side of the root->target line
    const axis = norm(sub(tgt, a)), mid = sub(v3(pose.wp, upper + 1), a), off = sub(mid, mul(axis, dot(mid, axis)));
    const pp = sub(pole, mul(axis, dot(pole, axis)));
    if (len(pp) > 0.2 && len(off) > 0.01) { assert.ok(dot(norm(off), norm(pp)) > 0.999, 'bends towards the pole'); n++; }
    // the pose is self-consistent: a full fk() gives the same answer as the limb refresh done by ikLimb
    const before = Float32Array.from(pose.wp); S.fk(rig, pose); near(Array.from(pose.wp), Array.from(before), 1e-6, 'fk consistent');
  }
  assert.ok(n > 1000);
  console.log(`    IK worst end-effector error over 2000 reachable targets: ${(worst * 1000).toFixed(4)} mm`);
});

test('IK is the identity for the rest target, and the joint bends the anatomical way', () => {
  const pose = S.createPose();
  S.fk(rig, pose);
  S.ikLimb(rig, pose, B.THIGH_L, ...v3(rig.rest, 14), 0, 0, 1);
  S.ikLimb(rig, pose, B.UPPER_ARM_R, ...v3(rig.rest, 11), 0, 0, -1);
  for (const b of [12, 13, 9, 10]) { const q = q4(pose.q, b); near([Math.abs(q[3])], [1], 1e-6, `bone ${b} stays at rest`); }
  near(Array.from(pose.wp), Array.from(rig.rest), 1e-4);
  // lift the foot: knee goes forward, thigh/shin rotate about the lateral axis only (no twist)
  S.ikLimb(rig, pose, B.THIGH_L, rig.rest[14 * 3], 0.35, 0.05, 0, 0, 1);
  assert.ok(pose.wp[13 * 3 + 2] > 0.15, 'knee forward');
  const qt = q4(pose.q, 12); near([qt[1], qt[2]], [0, 0], 1e-5, 'thigh rotates about X only');
  assert.ok(qt[0] * qt[3] < 0, 'thigh pitches forward');
  // hand to the mouth: elbow stays down/back
  S.ikLimb(rig, pose, B.UPPER_ARM_L, 0.05, 1.55, 0.15, 0, -1, -0.5);
  assert.ok(pose.wp[7 * 3 + 1] < pose.wp[6 * 3 + 1], 'elbow below the shoulder');
});

test('IK degrades gracefully: out of reach, too close, degenerate pole, zero-length limb', () => {
  const pose = S.createPose(), r = rng(7);
  for (let trial = 0; trial < 300; trial++) {
    randomPose(pose, r, 0.5); S.fk(rig, pose);
    const upper = [6, 9, 12, 15][trial % 4], a = v3(pose.wp, upper), L = rig.len[upper] + rig.len[upper + 1];
    const dir = norm([r() - 0.5, r() - 0.5, r() - 0.5]), tgt = add(a, mul(dir, L * (1.05 + r() * 5)));
    const ok = S.ikLimb(rig, pose, upper, ...tgt, r() - 0.5, r() - 0.5, r() - 0.5);
    assert.equal(ok, false);
    finite(pose.q, 'q'); finite(pose.wp, 'wp');
    const end = sub(v3(pose.wp, upper + 2), a);
    near([len(end)], [L], 1e-4, 'fully stretched');
    assert.ok(dot(norm(end), dir) > 0.999999, 'pointing straight at the target');
  }
  // target on the root joint, target == root with pole parallel, pole of zero length
  S.resetPose(pose); S.fk(rig, pose);
  const hip = v3(pose.wp, 12);
  for (const [t, p] of [[hip, [0, 0, 1]], [hip, [0, -1, 0]], [add(hip, [0, -0.5, 0]), [0, -1, 0]], [add(hip, [0, -0.5, 0]), [0, 0, 0]], [add(hip, [0, 0.3, 0]), [0, 1, 0]]]) {
    S.ikLimb(rig, pose, 12, ...t, ...p);
    finite(pose.q, 'q degenerate'); finite(pose.wp, 'wp degenerate');
    near([len(sub(v3(pose.wp, 13), hip)), len(sub(v3(pose.wp, 14), v3(pose.wp, 13)))], [rig.len[12], rig.len[13]], 1e-5);
  }
  // a pole parallel to the limb falls back to the anatomical direction (knee forward)
  S.resetPose(pose); S.fk(rig, pose);
  S.ikLimb(rig, pose, 12, hip[0], hip[1] - 0.6, hip[2], 0, -1, 0);
  assert.ok(pose.wp[13 * 3 + 2] > 0.2, 'knee forward by default');
  near(v3(pose.wp, 14), [hip[0], hip[1] - 0.6, hip[2]], 1e-4);
  // dismembered limb: no NaN, reports failure
  pose.s[B.SHIN_L] = 0; S.fk(rig, pose);
  assert.equal(S.ikLimb(rig, pose, 12, 0, 0.5, 0.3, 0, 0, 1), false); finite(pose.q, 'q scale0');
});

test('IK is stable near full extension (no jumps while the target crosses the reach limit)', () => {
  const pose = S.createPose();
  S.fk(rig, pose);
  const hip = v3(pose.wp, 12), L = rig.len[12] + rig.len[13], dir = norm([0.1, -1, 0.3]);
  for (const soft of [0, 0.05]) {
    let prevKnee = null, prevFoot = null, maxKnee = 0, maxFoot = 0, prevQ = null, maxQ = 0;
    for (let k = 0; k <= 4000; k++) {
      const d = L * (0.97 + 0.06 * k / 4000); // 0.015 mm steps of the target
      S.ikLimb(rig, pose, 12, ...add(hip, mul(dir, d)), 0, 0, 1, soft);
      finite(pose.q, 'q');
      const knee = v3(pose.wp, 13), foot = v3(pose.wp, 14), q = [...q4(pose.q, 12), ...q4(pose.q, 13)];
      if (prevKnee) {
        maxKnee = Math.max(maxKnee, len(sub(knee, prevKnee))); maxFoot = Math.max(maxFoot, len(sub(foot, prevFoot)));
        maxQ = Math.max(maxQ, Math.max(...q.map((v, i) => Math.abs(v - prevQ[i]))));
      }
      prevKnee = knee; prevFoot = foot; prevQ = q;
      assert.ok(len(sub(foot, hip)) <= L + 1e-5);
    }
    // the knee necessarily moves faster than the target close to the singularity, but in bounded, continuous steps
    assert.ok(maxFoot < 3e-5, `foot step ${maxFoot}`);
    assert.ok(maxKnee < (soft ? 2e-4 : 2.5e-3), `knee step ${maxKnee} (soft ${soft})`);
    assert.ok(maxQ < (soft ? 1e-3 : 6e-3), `quaternion step ${maxQ}`);
    console.log(`    full-extension sweep soft=${soft}: max knee step ${(maxKnee * 1000).toFixed(3)} mm, max foot step ${(maxFoot * 1000).toFixed(4)} mm per 0.013 mm of target travel`);
  }
});

test('ikTwoBone raw position solve', () => {
  const out = new Float64Array(6);
  assert.equal(S.ikTwoBone(out, 0, 1, 0, 0.3, 0.6, 0.2, 0, 0, 1, 0.42, 0.425), true);
  near([out[3], out[4], out[5]], [0.3, 0.6, 0.2], 1e-9);
  near([Math.hypot(out[0], out[1] - 1, out[2]), Math.hypot(out[0] - 0.3, out[1] - 0.6, out[2] - 0.2)], [0.42, 0.425], 1e-9);
  assert.equal(S.ikTwoBone(out, 0, 1, 0, 0, -2, 0, 0, 0, 1, 0.42, 0.425), false);
  near([out[3], out[4], out[5]], [0, 1 - 0.845, 0], 1e-6);
});

test('lookAt: head faces the target inside the limits, clamps outside, splits between neck and head', () => {
  const pose = S.createPose(), r = rng(31);
  const headFwd = () => qrot(q4(pose.wq, B.HEAD), [0, 0, 1]);
  for (let k = 0; k < 200; k++) {
    randomPose(pose, r, 0.4); S.fk(rig, pose);
    // a target inside the cone, built in chest space
    const yaw = (r() - 0.5) * 2.2, pitch = (r() - 0.5) * 1.3, dist = 0.5 + r() * 4;
    const local = [Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const tgt = add(v3(pose.wp, B.HEAD), mul(qrot(q4(pose.wq, B.CHEST), local), dist));
    assert.equal(S.lookAt(rig, pose, ...tgt), true);
    const want = norm(sub(tgt, v3(pose.wp, B.HEAD)));
    assert.ok(dot(headFwd(), want) > 0.99999, `head forward . target = ${dot(headFwd(), want)}`);
    const before = Float32Array.from(pose.wp); S.fk(rig, pose); near(Array.from(pose.wp), Array.from(before), 1e-6, 'fk consistent');
    // neck takes its share
    const qn = q4(pose.q, B.NECK), qh = q4(pose.q, B.HEAD);
    const an = 2 * Math.acos(Math.min(1, Math.abs(qn[3]))), ah = 2 * Math.acos(Math.min(1, Math.abs(qh[3])));
    if (an + ah > 0.1) near([an / (an + ah)], [0.4], 0.01, 'neck share');
  }
  // behind the zombie: clamped to the limits, still finite
  S.resetPose(pose); S.fk(rig, pose);
  assert.equal(S.lookAt(rig, pose, 1, 1.6, -3), false);
  let f = headFwd();
  near([Math.atan2(f[0], f[2])], [1.2], 1e-4, 'yaw clamped to +maxYaw (target is behind-left)');
  assert.equal(S.lookAt(rig, pose, 0, 10, 0.5), false);
  f = headFwd(); near([Math.asin(f[1])], [0.75], 1e-4, 'pitch clamped');
  // weight 0 leaves the pose alone, 0.5 goes part of the way
  S.resetPose(pose); S.fk(rig, pose);
  S.lookAt(rig, pose, 2, 1.6, 2, 0); near(headFwd(), [0, 0, 1], 1e-6);
  S.lookAt(rig, pose, 2, 1.6, 2, 0.5); const half = Math.atan2(headFwd()[0], headFwd()[2]);
  assert.ok(half > 0.3 && half < 0.5, `half-way yaw ${half}`);
  // target exactly on the head joint: no NaN
  S.lookAt(rig, pose, pose.wp[12], pose.wp[13], pose.wp[14]); finite(pose.q, 'q');
});

// =========================================================================================================== ragdoll
const BONE_PAIRS = []; for (let i = 0; i < NB; i++) if (TAIL[i] >= 0) BONE_PAIRS.push([i, TAIL[i]]);
const pdist = (p, i, j) => Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);
function maxStretch(rd, r = rig) { let m = 0; for (const [i, j] of BONE_PAIRS) m = Math.max(m, Math.abs(pdist(rd.p, i, j) / r.len[i] - 1)); return m; }
function simulate(rd, dt, maxT, each, walls) {
  let t = 0, asleep = false;
  while (t < maxT && !asleep) { asleep = S.ragdollStep(rd, typeof dt === 'function' ? dt() : dt, walls); t += typeof dt === 'function' ? 1 / 72 : dt; if (each) each(t); }
  return asleep;
}

test('ragdoll hand-over has no pop: pose -> particles -> pose round trip preserves joints and orientations', () => {
  const pose = S.createPose(), back = S.createPose(), rd = S.createRagdoll(), r = rng(77);
  for (let k = 0; k < 100; k++) {
    randomPose(pose, r, k % 2 ? 1 : 0.4); if (k % 5 === 0) pose.s[[6, 7, 13, 16][k % 4]] = 0;
    S.fk(rig, pose);
    S.ragdollStart(rd, rig, pose);
    near(Array.from(rd.p.subarray(0, 15)), Array.from(pose.wp.subarray(0, 15)), 0, 'particles sit on the joints');
    back.s.set(pose.s); back.q.set(pose.q.subarray(20, 24), 20); // scale and jaw belong to the caller
    S.ragdollToPose(rd, rig, back); S.fk(rig, back);
    near(Array.from(back.wp), Array.from(pose.wp), 2e-5, `trial ${k}: joint positions`);
    for (let i = 0; i < NB; i++) { // orientations too (so the skinned mesh does not twitch): same rotation up to sign
      if (pose.ws[i] === 0) continue;
      const a = q4(back.wq, i), b = q4(pose.wq, i);
      assert.ok(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) > 1 - 1e-6, `trial ${k}: bone ${i} orientation`);
    }
  }
  // also for a rest-corrected T-pose rig
  const t = S.restCorrection(tPoseRig());
  walkPose(pose, 0.8); S.fk(t, pose); S.ragdollStart(rd, t, pose); S.ragdollToPose(rd, t, back); S.fk(t, back);
  near(Array.from(back.wp), Array.from(pose.wp), 2e-5, 'T rig round trip');
});

test('ragdoll inherits the current velocities; first frame continues the motion', () => {
  const pose = S.createPose(), rd = S.createRagdoll({ buckle: 0 }), dt = 1 / 72, v = [0.4, 0, 1.3];
  walkPose(pose); S.fk(rig, pose); pose.pwp.set(pose.wp);
  pose.pos[0] += v[0] * dt; pose.pos[2] += v[2] * dt; S.fk(rig, pose);
  const start = Float64Array.from(pose.wp);
  S.ragdollStart(rd, rig, pose, pose.pwp, dt);
  for (let i = 0; i < NP; i++) if (i !== 5) near([(rd.p[i * 3] - rd.pp[i * 3]) / rd.h, (rd.p[i * 3 + 1] - rd.pp[i * 3 + 1]) / rd.h, (rd.p[i * 3 + 2] - rd.pp[i * 3 + 2]) / rd.h], v, 1e-3, `particle ${i} velocity`);
  S.ragdollStep(rd, dt);
  const back = S.createPose(); S.ragdollToPose(rd, rig, back); S.fk(rig, back);
  // after one frame every joint has moved by about v*dt (plus < 1 cm of gravity / foot contact)
  for (let i = 0; i < NP; i++) {
    const moved = sub(v3(back.wp, i), v3(start, i));
    assert.ok(len(sub(moved, mul(v, dt))) < 0.012, `joint ${i} moved ${moved} expected ${mul(v, dt)}`);
  }
  // rotation is inherited as well: spin the pose about Y between two frames
  walkPose(pose, 0); S.fk(rig, pose); pose.pwp.set(pose.wp); pose.yaw = 0.05; S.fk(rig, pose);
  S.ragdollStart(rd, rig, pose, pose.pwp, dt);
  const hand = P.HAND_TIP_L, vh = (rd.p[hand * 3] - rd.pp[hand * 3]) / rd.h;
  assert.ok(Math.abs(vh) > 0.5, `hand tip carries tangential speed ${vh}`);
});

test('ragdoll: standing pose + impulse settles and sleeps; lengths, floor, NaN, energy', () => {
  const pose = S.createPose(), rd = S.createRagdoll();
  for (const [name, at, imp, hz] of [['chest shot at 72 Hz', 2, [0, 0.5, -4], 72], ['head shot at 90 Hz', 4, [5, 1, -1], 90], ['shot in the back at 72 Hz', 2, [0, 0, 4], 72], ['leg shot at 120 Hz', 13, [1, 0, -5], 120], ['no impulse at 72 Hz', -1, null, 72]]) {
    S.resetPose(pose); S.fk(rig, pose);
    S.ragdollStart(rd, rig, pose);
    if (imp) { // returns the nearest SIMULATED particle: the joint itself, or (hips / chest joints ride on their block) a block corner
      const got = S.ragdollImpulseAt(rd, ...v3(pose.wp, at), ...imp, 0.4);
      if (at === 2) assert.ok([1, 3, 6, 9, 23].includes(got), `chest shot lands on the rib-cage block (got ${got})`); else assert.equal(got, at, 'nearest particle is the joint aimed at');
    }
    const e0 = S.ragdollEnergy(rd);
    let worst = 0, minClear = Infinity, eMax = 0, t1 = 0;
    const samples = [];
    const asleep = simulate(rd, 1 / hz, 8, (t) => {
      finite(rd.p, name);
      worst = Math.max(worst, maxStretch(rd));
      for (let i = 0; i < NR; i++) if (i !== 5) minClear = Math.min(minClear, rd.p[i * 3 + 1]);
      const e = S.ragdollEnergy(rd); eMax = Math.max(eMax, e); samples.push(e); t1 = t;
    });
    assert.ok(asleep, `${name}: asleep`);
    assert.ok(rd.time < 5, `${name}: settled after ${rd.time.toFixed(2)} s`);
    assert.ok(worst < 0.02, `${name}: bone stretch ${(worst * 100).toFixed(2)} % (must stay within 2 %)`);
    assert.ok(minClear >= 0, `${name}: lowest particle y ${minClear}`);
    // energy: never above the start (no energy pumped in), far below at the end, kinetic part gone
    const eEnd = S.ragdollEnergy(rd);
    assert.ok(eMax <= e0 * 1.001, `${name}: energy rose above its start (${eMax} > ${e0})`);
    assert.ok(eEnd < e0 * 0.2, `${name}: energy decayed ${e0.toFixed(0)} -> ${eEnd.toFixed(0)} J`);
    const third = Math.floor(samples.length / 3), avg = (a, b) => samples.slice(a, b).reduce((s, v) => s + v, 0) / (b - a);
    assert.ok(avg(0, third) > avg(third, 2 * third) && avg(third, 2 * third) >= avg(2 * third, samples.length) - 1, `${name}: energy decays over time`);
    for (let i = 0; i < NR * 3; i++) assert.equal(rd.p[i], rd.pp[i], 'asleep: zero velocity');
    assert.equal(S.ragdollStep(rd, 1 / 72), true, 'stays asleep');
    // the body ends up lying down, and the FK'd skeleton is on the floor, not in it
    assert.ok(rd.p[P.HEAD_TOP * 3 + 1] < 0.45 && rd.p[2 * 3 + 1] < 0.4, `${name}: lying down (head ${rd.p[P.HEAD_TOP * 3 + 1].toFixed(2)}, chest ${rd.p[7].toFixed(2)})`);
    S.ragdollToPose(rd, rig, pose); S.fk(rig, pose);
    for (let i = 0; i < NP; i++) if (i !== 5) {
      assert.ok(pose.wp[i * 3 + 1] > -0.01, `${name}: FK joint ${i} at y=${pose.wp[i * 3 + 1]}`);
      assert.ok(len(sub(v3(pose.wp, i), v3(rd.p, i))) < 0.03, `${name}: FK joint ${i} is ${len(sub(v3(pose.wp, i), v3(rd.p, i)))} from its particle`);
    }
    console.log(`    ${name}: asleep after ${rd.time.toFixed(2)} s sim (${t1.toFixed(2)} s frames), max bone stretch ${(worst * 100).toFixed(2)} %, energy ${e0.toFixed(0)} -> ${eEnd.toFixed(0)} J`);
  }
});

test('ragdoll is stable at 72 / 90 Hz, with 50 ms frames, with irregular frames and with huge hitches', () => {
  const pose = S.createPose(), rd = S.createRagdoll(), r = rng(9), out = {};
  for (const [name, dt] of [['72 Hz', 1 / 72], ['90 Hz', 1 / 90], ['20 Hz (50 ms frames)', 0.05], ['irregular 5..60 ms', () => 0.005 + r() * 0.055], ['hitches (1 s frames)', 1]]) {
    walkPose(pose, 0.4); S.fk(rig, pose);
    S.ragdollStart(rd, rig, pose, null, 0, 0, 0, 1.2);
    S.ragdollImpulseAt(rd, ...v3(pose.wp, 2), 0, 1, -6, 0.4);
    const startHips = v3(rd.p, 0);
    let worst = 0, frames = 0;
    const asleep = simulate(rd, dt, 60, () => {
      finite(rd.p, name); worst = Math.max(worst, maxStretch(rd)); frames++;
      for (let i = 0; i < NR; i++) if (i !== 5) { assert.ok(rd.p[i * 3 + 1] >= 0, `${name}: below the floor`); assert.ok(len(sub(v3(rd.p, i), startHips)) < 4, `${name}: exploded`); }
    });
    assert.ok(asleep, `${name}: asleep`); assert.ok(rd.time < 6, `${name}: ${rd.time}`);
    assert.ok(worst < 0.02, `${name}: bone stretch ${(worst * 100).toFixed(2)} %`);
    out[name] = `${rd.time.toFixed(2)} s sim / ${frames} frames, stretch ${(worst * 100).toFixed(2)} %`;
  }
  console.log('    ' + JSON.stringify(out));
  // a single 50 ms frame right at hand-over does not blow anything up either
  walkPose(pose); S.fk(rig, pose); S.ragdollStart(rd, rig, pose); S.ragdollImpulse(rd, B.HEAD, 0, 0, -10);
  S.ragdollStep(rd, 0.05); finite(rd.p, '50 ms');
  assert.ok(maxStretch(rd) < 0.02);
  assert.ok(rd.time > 5.5 / 120 && rd.time < 7.5 / 120, `50 ms = 6 or 7 sub-steps at 120 Hz (one is in hand at hand-over), got ${rd.time * 120}`);
  // dt = 0 / negative / NaN-free
  S.ragdollStep(rd, 0); S.ragdollStep(rd, -1); finite(rd.p, 'dt<=0');
});

test('ragdoll fuzz: random poses, impulses and frame rates never produce NaN, stretch, tunnelling or insomnia', () => {
  const pose = S.createPose(), rd = S.createRagdoll(), r = rng(2024);
  let worst = 0, longest = 0, worstCon = 0, forced = 0;
  for (let k = 0; k < 150; k++) {
    randomPose(pose, r, 0.5); pose.pitch = 0; pose.roll = 0; pose.hip[1] = 0.05; S.fk(rig, pose);
    S.ragdollStart(rd, rig, pose, null, 0, (r() - 0.5) * 3, 0, (r() - 0.5) * 3);
    const n = 1 + Math.floor(r() * 3);
    for (let s = 0; s < n; s++) S.ragdollImpulseAt(rd, ...v3(pose.wp, Math.floor(r() * 18)), (r() - 0.5) * 16, r() * 6, (r() - 0.5) * 16, 0.2 + r());
    const dt = [1 / 72, 1 / 90, 1 / 120, 1 / 45, 0.05][k % 5];
    const asleep = simulate(rd, dt, 12, () => { finite(rd.p, `fuzz ${k}`); for (let i = 0; i < NR; i++) if (i !== 5) assert.ok(rd.p[i * 3 + 1] >= 0); });
    assert.ok(asleep, `fuzz ${k}: asleep`);
    if (rd.time >= rd.maxTime - 1e-6) forced++;
    longest = Math.max(longest, rd.time);
    const st = maxStretch(rd); worst = Math.max(worst, st);
    assert.ok(st < 0.02, `fuzz ${k}: resting bone stretch ${(st * 100).toFixed(2)} %`);
    // every limit holds at rest (1.5 cm slack): torso not collapsed, joints not folded through, head inside its cone
    S.RAG_CONSTRAINTS.forEach((c, ci) => { const d = pdist(rd.p, c[0], c[1]), viol = Math.max(rd.lo[ci] - d, d - rd.hi[ci]); worstCon = Math.max(worstCon, viol); assert.ok(viol < 0.015, `fuzz ${k}: constraint ${c} violated by ${viol}`); });
    // nothing has flattened: shoulder width and hips-neck distance as at hand-over
    S.ragdollToPose(rd, rig, pose); S.fk(rig, pose); finite(pose.q, 'q'); finite(pose.wp, 'wp');
    assert.ok(pdist(rd.p, 0, 3) > 0.9 * 0.52 * 0.9, 'torso length');
  }
  assert.ok(forced <= 3, `${forced} of 150 runs needed the forced sleep`);
  console.log(`    fuzz x150: worst resting stretch ${(worst * 100).toFixed(2)} %, worst limit violation ${(worstCon * 1000).toFixed(1)} mm, longest settle ${longest.toFixed(2)} s, forced sleeps ${forced}`);
});

// Independent (naive) statement of the knee / elbow rule: the upper bone carries the pelvis (legs) or rib-cage (arms)
// frame, swung by the shortest rotation from its reference direction (legs: down, arms: straight out sideways) to where
// it points now. In that frame the lower bone must bend backwards (knee) / forwards (elbow): x = lower . f >= 0.
function limbBend(Pt, k) {
  const leg = k < 2, a = leg ? 12 + k * 3 : k * 3;
  const L = norm(leg ? sub(v3(Pt, 12), v3(Pt, 15)) : sub(v3(Pt, 6), v3(Pt, 9)));
  let U = leg ? sub(v3(Pt, 1), mul(add(v3(Pt, 12), v3(Pt, 15)), 0.5)) : sub(v3(Pt, 3), v3(Pt, 1));
  U = norm(sub(U, mul(L, dot(U, L))));
  const F = cross(L, U), r = leg ? mul(U, -1) : mul(L, k === 2 ? 1 : -1), e = leg ? mul(F, -1) : F;
  const tdir = norm(sub(v3(Pt, a + 1), v3(Pt, a))), d = dot(r, tdir);
  if (d < -0.94) return NaN; // upper bone opposite to its reference: undefined (and not limited)
  const w = cross(r, tdir);
  const f = len(w) > 1e-9 ? qrot(qaxis(...w, Math.atan2(len(w), d)), e) : e;
  return dot(sub(v3(Pt, a + 2), v3(Pt, a + 1)), f);
}

test('ragdoll joint limits: knees and elbows do not hyper-extend or fold through, head stays in its cone, torso keeps its shape', () => {
  const pose = S.createPose(), rd = S.createRagdoll(), r = rng(555);
  const angleAt = (a, b, c) => { const u = norm(sub(v3(rd.p, a), v3(rd.p, b))), v = norm(sub(v3(rd.p, c), v3(rd.p, b))); return Math.acos(Math.max(-1, Math.min(1, dot(u, v)))) * 180 / Math.PI; };
  let minKnee = 180, minElbow = 180, maxHead = 0, maxNeck = 0, minTorso = 9, frames = 0, worstRest = 0, longest = 0, worstBend = 0;
  const hyper = [0, 0, 0, 0], run = [0, 0, 0, 0];
  for (let k = 0; k < 40; k++) {
    walkPose(pose, r() * 6); S.fk(rig, pose);
    S.ragdollStart(rd, rig, pose, null, 0, (r() - 0.5) * 2, 0, (r() - 0.5) * 2);
    S.ragdollImpulseAt(rd, ...v3(pose.wp, Math.floor(r() * 18)), (r() - 0.5) * 14, r() * 5, (r() - 0.5) * 14, 0.5);
    run.fill(0);
    assert.ok(simulate(rd, 1 / 72, 8, () => {
      frames++;
      minKnee = Math.min(minKnee, angleAt(12, 13, 14), angleAt(15, 16, 17)); minElbow = Math.min(minElbow, angleAt(6, 7, 8), angleAt(9, 10, 11));
      maxHead = Math.max(maxHead, 180 - angleAt(3, 4, 22)); maxNeck = Math.max(maxNeck, 180 - angleAt(1, 3, 4));
      minTorso = Math.min(minTorso, pdist(rd.p, 0, 3) / 0.52, pdist(rd.p, 6, 9) / 0.38, pdist(rd.p, 24, 23) / 0.32);
      for (let l = 0; l < 4; l++) {
        const x = limbBend(rd.p, l);
        near([S.ragdollHinge(rd, l) <= x + 1e-6 || x !== x ? 1 : 0], [1], 0, 'solver bend (with its sideways wedge) never exceeds the plain bend');
        if (x < -0.03) { hyper[l]++; run[l]++; longest = Math.max(longest, run[l]); worstBend = Math.min(worstBend, x); } else run[l] = 0;
      }
    }), `fall ${k} asleep`);
    for (let l = 0; l < 4; l++) { const x = limbBend(rd.p, l); if (x < worstRest) worstRest = x; }
  }
  console.log(`    limits over 40 falls (${frames} frames at 72 Hz): min knee angle ${minKnee.toFixed(0)} deg, min elbow angle ${minElbow.toFixed(0)} deg, max head bend ${maxHead.toFixed(0)} deg, max neck bend ${maxNeck.toFixed(0)} deg, min torso ratio ${minTorso.toFixed(2)}`);
  console.log(`    hyper-extended by > 3 cm (~4 deg): frames per limb [legL, legR, armL, armR] = ${hyper}, longest spell ${(longest / 72).toFixed(2)} s, deepest ${(worstBend * 100).toFixed(0)} cm, worst at rest ${(worstRest * 100).toFixed(1)} cm`);
  assert.ok(minKnee > 22 && minElbow > 22, 'no fold-through (limit is 30 degrees between the bones)');
  assert.ok(maxHead < 47 && maxNeck < 45, 'head/neck stay inside their cones (45 / 40 degrees + slack)');
  assert.ok(minTorso > 0.55, 'torso never collapses');
  // The stops are force limited, so a hard impact can push a joint the wrong way for a moment; it must be rare, short, and gone at rest.
  for (let l = 0; l < 4; l++) assert.ok(hyper[l] / frames < 0.02, `limb ${l} hyper-extended in ${hyper[l]}/${frames} frames`);
  assert.ok(longest / 72 < 0.5, `longest hyper-extension spell ${(longest / 72).toFixed(2)} s`);
  assert.ok(worstRest > -0.03, `a body came to rest with a joint bent ${(-worstRest * 100).toFixed(1)} cm the wrong way`);
});

test('ragdoll collides with vertical wall panels and respects their extent', () => {
  const pose = S.createPose(), rd = S.createRagdoll();
  // wall plane z = -1, normal +Z (into the room), 2 m wide, 2.5 m high: room.js {cx:0, cz:-1, nx:0, nz:1, w:2, h:2.5}
  const walls = new Float32Array([0, -1, 0, 1, 1, 2.5]);
  S.resetPose(pose); S.fk(rig, pose);
  S.ragdollStart(rd, rig, pose, null, 0, 0, 1, -7); // thrown at the wall at 7 m/s
  let minZ = Infinity;
  const asleep = simulate(rd, 1 / 72, 8, () => { for (let i = 0; i < NR; i++) if (i !== 5) minZ = Math.min(minZ, rd.p[i * 3 + 2] - rd.rad[i]); finite(rd.p, 'wall'); }, walls);
  assert.ok(asleep);
  assert.ok(minZ > -1 - 0.01, `stayed in front of the wall (surface reached ${minZ})`);
  console.log(`    wall: deepest particle-surface penetration ${((-1 - minZ) * 1000).toFixed(1)} mm (particle radii are 20..100 mm, so centres stay well in front)`);
  assert.ok(rd.p[P.HEAD_TOP * 3 + 2] < -0.7 || rd.p[2] < -0.7, `it did travel to the wall and stayed there (head z ${rd.p[P.HEAD_TOP * 3 + 2]}, hips z ${rd.p[2]})`);
  assert.ok(maxStretch(rd) < 0.02);
  // same throw, but the panel is somewhere else along the wall line: the body flies past
  const far = new Float32Array([5, -1, 0, 1, 1, 2.5]);
  S.resetPose(pose); S.fk(rig, pose); S.ragdollStart(rd, rig, pose, null, 0, 0, 1, -7);
  simulate(rd, 1 / 72, 8, null, far);
  assert.ok(rd.p[2] < -1.2, `no panel there: passed the line (hips z ${rd.p[2]})`);
  // two walls forming a corner, body thrown diagonally
  const corner = new Float32Array([0, -1, 0, 1, 3, 2.5, -1, 0, 1, 0, 3, 2.5]);
  S.resetPose(pose); S.fk(rig, pose); S.ragdollStart(rd, rig, pose, null, 0, -5, 0, -5);
  let minX = Infinity; minZ = Infinity;
  assert.ok(simulate(rd, 1 / 90, 8, () => { for (let i = 0; i < NR; i++) if (i !== 5) { minZ = Math.min(minZ, rd.p[i * 3 + 2] - rd.rad[i]); minX = Math.min(minX, rd.p[i * 3] - rd.rad[i]); } }, corner));
  assert.ok(minZ > -1 - 0.01 && minX > -1 - 0.01, `corner held (${minX}, ${minZ})`);
});

test('ragdoll impulses: joint impulse, wake from sleep, pinned particles', () => {
  const pose = S.createPose(), rd = S.createRagdoll();
  S.resetPose(pose); S.fk(rig, pose); S.ragdollStart(rd, rig, pose);
  assert.ok(simulate(rd, 1 / 72, 8));
  const rest = Float64Array.from(rd.p);
  S.ragdollImpulse(rd, B.CHEST, 0, 5, 0);
  assert.equal(rd.asleep, false, 'impulse wakes it');
  for (const i of [1, 3, 6, 9, 23]) near([(rd.p[i * 3 + 1] - rd.pp[i * 3 + 1]) / rd.h], [5], 1e-9, 'velocity change applied to the whole rib-cage block');
  assert.equal(S.ragdollStep(rd, 1 / 72), false);
  assert.ok(simulate(rd, 1 / 72, 8), 'falls asleep again');
  assert.ok(Math.abs(rd.p[7] - rest[7]) < 0.1, 'and is back on the floor');
  // radius falloff: a blast moves everything, a bullet only its neighbourhood
  S.resetPose(pose); S.fk(rig, pose); S.ragdollStart(rd, rig, pose, null, 0);
  const before = Float64Array.from(rd.pp);
  S.ragdollImpulseAt(rd, ...v3(pose.wp, B.HEAD), 3, 0, 0, 0.15);
  assert.notEqual(rd.pp[4 * 3], before[4 * 3]); assert.equal(rd.pp[14 * 3], before[14 * 3], 'ankle untouched by a head shot');
  S.ragdollImpulseAt(rd, 0, 1, 0, 3, 0, 0, 5);
  assert.notEqual(rd.pp[14 * 3], before[14 * 3], 'blast reaches the ankle');
  // pinning: a hand held in place (inverse mass 0) keeps the body hanging from it
  S.resetPose(pose); S.setBoneEuler(pose, B.UPPER_ARM_L, 0, 0, 2.8); S.fk(rig, pose);
  S.ragdollStart(rd, rig, pose);
  rd.w[B.HAND_L] = 0; const pin = v3(rd.p, B.HAND_L);
  for (let i = 0; i < 400; i++) S.ragdollStep(rd, 1 / 72);
  near(v3(rd.p, B.HAND_L), pin, 0, 'pinned wrist did not move');
  assert.ok(rd.p[B.CHEST * 3 + 1] > 0.6, 'body hangs from the pinned hand'); finite(rd.p, 'pinned');
  assert.ok(maxStretch(rd) < 0.03);
});

test('ragdoll works for scaled and rest-corrected rigs and with dismembered limbs', () => {
  const pose = S.createPose(), rd = S.createRagdoll();
  for (const [name, r] of [['2.1 m brute', S.createRig({ height: 2.1 })], ['1.2 m child', S.createRig({ height: 1.2 })], ['T-pose GLB', S.restCorrection(tPoseRig())]]) {
    walkPose(pose, 1); if (name === '2.1 m brute') pose.s[B.FORE_ARM_L] = 0; S.fk(r, pose);
    S.ragdollStart(rd, r, pose, null, 0, 0, 0, 1);
    S.ragdollImpulseAt(rd, ...v3(pose.wp, 2), 3, 1, -4, 0.4);
    const asleep = simulate(rd, 1 / 72, 8, () => finite(rd.p, name));
    assert.ok(asleep, name);
    let m = 0; for (const [i, j] of BONE_PAIRS) if (pose.ws[i] > 0) m = Math.max(m, Math.abs(pdist(rd.p, i, j) / r.len[i] - 1));
    assert.ok(m < 0.02, `${name}: stretch ${m}`);
    S.ragdollToPose(rd, r, pose); S.fk(r, pose); finite(pose.wp, name);
    for (let i = 0; i < NP; i++) if (i !== 5) assert.ok(pose.wp[i * 3 + 1] > -0.02 * r.scale, `${name}: joint ${i} y ${pose.wp[i * 3 + 1]}`);
    if (name === '2.1 m brute') near(v3(pose.wp, B.HAND_L), v3(pose.wp, B.FORE_ARM_L), 1e-6, 'severed forearm stays collapsed through the ragdoll');
  }
});

// ========================================================================================================== hit zones
test('ray vs hit zones: head, torso, limbs, misses, nearest hit, dismemberment', () => {
  const pose = S.createPose(), hit = S.createHit();
  S.fk(rig, pose);
  const headC = mul(add(v3(pose.wp, B.HEAD), v3(pose.wp, P.HEAD_TOP)), 0.5);
  const shoot = (from, to, maxT = 100) => S.rayZones(rig, pose, ...from, ...sub(to, from), maxT, hit);
  // aimed at the head from the front, 5 m away
  assert.ok(shoot([0, 1.6, 5], headC));
  assert.equal(hit.zone, ZONE.HEAD); assert.equal(hit.bone, B.HEAD);
  near([hit.t], [len(sub(headC, [0, 1.6, 5])) - 0.115], 1e-4, 'distance to the head surface');
  near([len(sub(Array.from(hit.point), headC))], [0.115], 1e-4, 'hit point on the head sphere');
  // from the side, from above, from behind
  for (const from of [[4, 1.7, 0], [0, 6, 0.01], [0.3, 1.5, -6], [-3, 0.2, 3]]) { assert.ok(shoot(from, headC), `from ${from}`); assert.equal(hit.zone, ZONE.HEAD); }
  // unnormalised direction gives the same t (metres)
  S.rayZones(rig, pose, 0, 1.6, 5, 0, (headC[1] - 1.6) * 40, (headC[2] - 5) * 40, 100, hit); near([hit.t], [len(sub(headC, [0, 1.6, 5])) - 0.115], 1e-4);
  // other zones
  const cases = [[[0, 1.35, 0], ZONE.TORSO, B.CHEST], [[0, 1.1, 0], ZONE.TORSO, B.SPINE], [v3(pose.wp, 7), ZONE.ARM_L, null], [mul(add(v3(pose.wp, 10), v3(pose.wp, 11)), 0.5), ZONE.ARM_R, B.FORE_ARM_R],
    [mul(add(v3(pose.wp, 12), v3(pose.wp, 13)), 0.5), ZONE.LEG_L, B.THIGH_L], [mul(add(v3(pose.wp, 16), v3(pose.wp, 17)), 0.5), ZONE.LEG_R, B.SHIN_R], [mul(add(v3(pose.wp, 14), v3(pose.wp, P.TOE_L)), 0.5), ZONE.LEG_L, B.FOOT_L]];
  for (const [tgt, zone, bone] of cases) {
    assert.ok(shoot([tgt[0], tgt[1], 4], tgt), `aim at ${tgt}`);
    assert.equal(hit.zone, zone, `zone for ${tgt}`); if (bone !== null) assert.equal(hit.bone, bone, `bone for ${tgt}`);
    assert.ok(hit.t > 3.5 && hit.t < 4);
  }
  // misses: over the head, between the legs, beside the body, pointing away, out of range
  assert.equal(shoot([0, 1.6, 5], [0, 1.95, 0]), false);
  assert.equal(shoot([0, 0.4, 5], [0, 0.4, 0]), false, 'between the legs');
  assert.equal(shoot([0, 1.3, 5], [0.6, 1.3, 0]), false);
  assert.equal(S.rayZones(rig, pose, 0, 1.6, 5, 0, 0, 1, 100, hit), false, 'facing away');
  assert.equal(shoot([0, 1.6, 5], headC, 3), false, 'beyond maxT');
  // nearest zone wins: a shot from the left side at shoulder height passes the left arm before the torso
  assert.ok(shoot([4, 1.3, 0], [0, 1.3, 0])); assert.equal(hit.zone, ZONE.ARM_L);
  pose.s[B.UPPER_ARM_L] = 0; S.fk(rig, pose);
  assert.ok(shoot([4, 1.3, 0], [0, 1.3, 0])); assert.equal(hit.zone, ZONE.TORSO, 'severed arm no longer blocks the shot');
  // muzzle inside the zombie: hit at t = 0
  assert.ok(shoot([0, 1.3, 0.02], [0, 1.3, -1])); assert.equal(hit.t, 0); assert.equal(hit.zone, ZONE.TORSO);
  // ray parallel to a capsule axis (straight down through the head and torso)
  pose.s[B.UPPER_ARM_L] = 1; S.fk(rig, pose);
  assert.ok(shoot([0, 5, 0], [0, 0, 0])); assert.equal(hit.zone, ZONE.HEAD); near([hit.t], [5 - 1.78 - (0.115 - 0.09)], 1e-3);
  assert.ok(shoot([0.095, 5, 0], [0.095, 0, 0])); finite([hit.t], 't');
});

test('ray vs hit zones follows the animated / transformed / ragdolled / scaled skeleton', () => {
  const pose = S.createPose(), hit = S.createHit(), r = rng(404);
  let headHits = 0;
  for (let k = 0; k < 300; k++) {
    randomPose(pose, r, 0.7); S.fk(rig, pose);
    const headC = mul(add(v3(pose.wp, B.HEAD), v3(pose.wp, P.HEAD_TOP)), 0.5);
    // shoot at the head centre from a point straight out along the face direction: the head is the first thing hit
    const from = add(headC, mul(qrot(q4(pose.wq, B.HEAD), norm([0, 0.3, 1])), 3));
    assert.ok(S.rayZones(rig, pose, ...from, ...sub(headC, from), 50, hit), `trial ${k}`);
    if (hit.zone === ZONE.HEAD) { headHits++; near([hit.t], [3 - 0.115], 1e-3); }
    // a ray aimed at every joint from far away hits something no farther than that joint
    for (const j of [0, 2, 7, 10, 13, 16]) {
      const tgt = v3(pose.wp, j), o = add(tgt, [3, 2, 4]);
      assert.ok(S.rayZones(rig, pose, ...o, ...sub(tgt, o), 50, hit), `joint ${j}`);
      assert.ok(hit.t <= len(sub(tgt, o)) + 1e-6);
    }
  }
  assert.ok(headHits > 285, `head hit first in ${headHits}/300 poses (arms can get in the way)`);
  // ragdoll on the floor
  const rd = S.createRagdoll(); S.resetPose(pose); S.fk(rig, pose); S.ragdollStart(rd, rig, pose); S.ragdollImpulse(rd, 2, 0, 0, -3);
  simulate(rd, 1 / 72, 8); S.ragdollToPose(rd, rig, pose); S.fk(rig, pose);
  const hc = mul(add(v3(pose.wp, B.HEAD), v3(pose.wp, P.HEAD_TOP)), 0.5);
  assert.ok(S.rayZones(rig, pose, hc[0], 3, hc[2], 0, -1, 0, 10, hit)); assert.equal(hit.zone, ZONE.HEAD); assert.ok(hit.point[1] < 0.4);
  // scaled rig: radii scale with it
  const big = S.createRig({ height: 2.4 }), s = 2.4 / 1.78; S.resetPose(pose); S.fk(big, pose);
  assert.ok(S.rayZones(big, pose, 0, 1.69 * s, 5, 0, 0, -1, 50, hit)); assert.equal(hit.zone, ZONE.HEAD); near([hit.t], [5 - 0.115 * s], 1e-4);
});

test('typed-array argument forms (ikLimbV, lookAtV, rayZonesV) give exactly what the scalar forms give', () => {
  const a = S.createPose(), b = S.createPose(), r = rng(8), v = new Float32Array(16), ha = S.createHit(), hb = S.createHit();
  for (let k = 0; k < 50; k++) {
    randomPose(a, r, 0.5); b.q.set(a.q); b.pos.set(a.pos); b.hip.set(a.hip); b.yaw = a.yaw; b.pitch = a.pitch; b.roll = a.roll;
    S.fk(rig, a); S.fk(rig, b);
    for (let i = 0; i < 12; i++) v[2 + i] = Math.fround(a.pos[i % 3] + (r() - 0.5) * 2 + (i % 3 === 1 ? 1 : 0));
    const f = (i) => v[2 + i];
    assert.equal(S.ikLimb(rig, a, B.THIGH_L, f(0), f(1), f(2), f(3), f(4), f(5), 0.05), S.ikLimbV(rig, b, B.THIGH_L, v, 2, 0.05));
    assert.equal(S.ikLimb(rig, a, B.UPPER_ARM_R, f(6), f(7), f(8), f(9), f(10), f(11)), S.ikLimbV(rig, b, B.UPPER_ARM_R, v, 8));
    assert.equal(S.lookAt(rig, a, f(3), f(4), f(5), 0.7), S.lookAtV(rig, b, v, 5, 0.7));
    assert.deepEqual(Array.from(a.q), Array.from(b.q)); assert.deepEqual(Array.from(a.wp), Array.from(b.wp));
    const o = [a.pos[0] + 3, 1.4, a.pos[2] + 2]; v.set([...o, a.wp[6] - o[0], a.wp[7] - o[1], a.wp[8] - o[2]], 0);
    assert.equal(S.rayZones(rig, a, v[0], v[1], v[2], v[3], v[4], v[5], 20, ha), S.rayZonesV(rig, b, v, 0, 20, hb));
    assert.deepEqual([ha.zone, ha.bone, ha.index, ha.t, ...ha.point], [hb.zone, hb.bone, hb.index, hb.t, ...hb.point]);
    assert.ok(ha.zone >= 0, 'a ray at the chest joint hits something');
  }
});
