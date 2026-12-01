// Player hands + arms for Breach Night (realism overhaul): gloved skinned hands with a pose library, anchor fitting, two-bone
// arm IK from a body estimated off the head pose, body zones for reloads / holsters and a wall push-out helper.
//
// API
//   createHands(scene, { materials, quality } = {}) -> hands
//       scene      Object3D to add the meshes to. Must have an identity world transform (the scene root): bones are written
//                  in world space.
//       materials  the material factory from render/materials.js (default: the shared one). Uses glove() and cloth().
//       quality    tier object from data/quality.js (default medium). 'low' = 1 triplanar sample (a material choice: fixed
//                  for the life of the instance). quality.handDetail ('high' | 'low' | 'min') picks the mesh detail.
//                  Geometry is built once per detail level and shared by every createHands() instance.
//   hands.setDetail('high' | 'low' | 'min')   swaps the glove + sleeve geometry only (same materials, same bones: no shader
//                  compile), so a governor step can lower it mid-wave. Builds that level's geometry on first use.
//   hands.prepare(levels)            builds those levels' geometry now (call at a quiet moment, e.g. session start).
//   hands.update(dt, input)          once per frame, after the controllers and any held gun have their final world pose.
//       input = { head: { position, quaternion },                       world-space head (camera) pose
//                 left / right: { grip: { position, quaternion } }      controller GRIP-space pose (world), or
//                               { ray:  { position, quaternion } }      target-ray pose: grip is derived with HANDS in data/tuning.js
//                               { wrist: { position, quaternion } }     the wrist itself (hand space, see getWrist): hand tracking, tools
//                               (null / missing / { connected: false } hides that hand and arm),
//                 planes: [...] optional room planes: FREE hands (not attached) are pushed out of them (see pushOut) }
//       Any object with .position / .quaternion works (a THREE.Object3D whose parent is the scene root, plain records).
//   hands.setPose(side, name, weight = 1)   side 'left' | 'right' (or 0 | 1). name from POSE_NAMES (data/hands.js):
//       relaxed point fist pistol pistolSupport foreEnd vertGrip magPinch slidePinch pump blade. The finger target is
//       lerp(relaxed, pose, weight); fingers blend to it exponentially (BLEND.pose, frame-rate independent). Feeding the
//       analog grip value as the weight of 'fist' gives a squeeze-driven hand.
//   hands.attach(side, anchor | null)       anchor = Object3D on a gun (userData.anchors.gripMain / gripSupport / magwell /
//       slideGrab ..., or a spare magazine). The wrist is placed by the CURRENT pose's fit relative to the anchor's world
//       transform (scale ignored), so set the matching pose too. null = follow the controller again. Switching eases over
//       BLEND.attach. Anchor frame = gun space: +X right, +Y up the handle, -Z toward the muzzle.
//   hands.setTrigger(side, v)        0..1 analog trigger: drives the index finger of poses that have a trigger (pistol).
//                                    Below BLEND.triggerTouch the finger rests straight along the frame.
//   hands.setMode('hands' | 'arms')  'hands' = gloves + cuffs only (1 draw call); 'arms' = + sleeves to the shoulder (2).
//   hands.zoneAt(worldPos) -> 'beltL' | 'beltR' | 'chest' | 'shoulderL' | 'shoulderR' | null   (nearest zone containing it)
//   hands.zones = { names: ZONE_NAMES, centres: Vector3[5], radii: number[5] }   refreshed by update(), for debug drawing
//   hands.pushOut(points, planes, out, count = points.length) -> out
//       points  Vector3[] world sample points (muzzle, hands, magazine ...)
//       planes  [{ centre: Vector3, normal: Vector3 (toward the room), halfW, halfH, axis?: Vector3 (in-plane direction
//               of halfW; default: horizontal for walls, world X for floors) }]
//       out     Vector3 that holds the PREVIOUS correction for this set of points on entry (keep one per gun, start at 0)
//               and receives the new one: the smallest offset that puts every point at least PUSH.margin in front of
//               every plane whose rectangle it is over (points more than PUSH.depth behind a plane are on its far side and
//               ignored). Pushing is immediate (never a frame behind a wall); releasing eases back at PUSH.relax using
//               the dt of the last update(). Offset the gun (and its attached hands) by out.
//       ref     optional Vector3 (the holding hand / grip): when given, EVERY point over a plane's rectangle counts,
//               however deep (a long barrel never "pops" through a wall once its muzzle passes PUSH.depth, the
//               per-point rule), unless ref itself is more than PUSH.refDepth behind the plane and off its rectangle
//               (the hand reaching through an opening next to it).
//   hands.pushSolve(points, planes, out, count, ref) -> out   the correction needed now (no easing, no state)
//   hands.holdPose(side, poseName, src, outPos, outQuat) -> bool   world pose of an anchor held in that pose with the hand left
//                                    exactly at its controller (src as in update): place a blade or a carried magazine there
//   hands.gripPose(side, src, outPos, outQuat) -> bool   controller grip-space pose (the palm) from a ray / grip source
//   hands.getWrist(side, outPos, outQuat)   world wrist pose (hand space: fingers -Z, back of hand +Y; the left hand's
//                                           pinky side is -X, the right hand's +X)
//   hands.group                      root Object3D; hands.meshes = { hands, arms }
//   hands.debug                      read-only solver state: shoulder / elbow / wrist [Vector3 x2], reachErr [x2],
//                                    upperVis [x2], bend [Vector3 x2] (elbow bend direction), neck, torsoYaw
//   hands.dispose()                  removes the meshes and frees the materials (shared geometry stays cached)
//
// Rules kept: no per-frame allocation in update / setPose / attach / setTrigger / zoneAt / pushOut; no lights; opaque
// materials (alpha 1); no THREE.AdditiveBlending; the camera is never touched; tunables in data/hands.js.
// Draw calls: both hands are ONE skinned mesh (glove material); both arms are ONE more (cloth material).
import * as THREE from 'three';
import { materials as sharedMaterials, triplanar } from '../render/materials.js?v=3';
import { ikTwoBone } from '../zombie/skeleton.js?v=3';
import { HANDS as GRIP } from '../data/tuning.js?v=3';
import { HAND_SHAPE, HAND_LOOK, ARMS, CONTROLLER, BLEND, POSES, POSE_NAMES, ZONES, ZONE_NAMES, PUSH } from '../data/hands.js?v=3';

const DEG = Math.PI / 180;
const NP = 22;                 // pose parameters: 4 fingers x [c1 c2 c3 splay], thumb [flex spread roll c1 c2], cup
const NHB = 18;                // hand-skeleton bones per side: 0 root, 1 cup, 2-4 thumb, 5-16 fingers, 17 twist (cuff)
const NAB = 3;                 // arm-skeleton bones per side: 0 upper, 1 fore, 2 twist (sleeve hem)
const B_ROOT = 0, B_CUP = 1, B_THUMB = 2, B_FING = 5, B_TWIST = 17;
const SPLAY_SIGN = [1, 1, -1, -1];

// ------------------------------------------------------------------------------------------------ data -> typed tables
const SC = HAND_SHAPE.scale;
const sv = (a) => new THREE.Vector3(a[0] * SC, a[1] * SC, a[2] * SC);
const FING = HAND_SHAPE.fingers.map((f) => ({ mcp: sv(f.mcp), len: f.len.map((l) => l * SC), w0: f.w0 * SC, w1: f.w1 * SC, yaw: f.yaw * DEG }));
const CUP_PIVOT = sv(HAND_SHAPE.cupPivot);
const TH = HAND_SHAPE.thumb, TH_CMC = sv(TH.cmc), TH_LEN = TH.len.map((l) => l * SC);
const TH_Q = (() => { // bind orientation of the thumb: -Z along dir, +Y toward the nail
  const z = new THREE.Vector3(...TH.dir).normalize().negate(), y0 = new THREE.Vector3(...TH.nail);
  const y = y0.sub(z.clone().multiplyScalar(z.dot(y0))).normalize(), x = new THREE.Vector3().crossVectors(y, z);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
})();

function fitOf(f) { // { p, x, y } -> { pos, quat } (right hand) + mirrored copies for the left hand
  const X = new THREE.Vector3(...f.x).normalize(), y0 = new THREE.Vector3(...f.y);
  const Y = y0.sub(X.clone().multiplyScalar(X.dot(y0))).normalize(), Z = new THREE.Vector3().crossVectors(X, Y);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
  const pos = new THREE.Vector3(...f.p);
  return [{ pos, quat: q }, { pos: new THREE.Vector3(-pos.x, pos.y, pos.z), quat: new THREE.Quaternion(q.x, -q.y, -q.z, q.w) }]; // [right, left]
}
const vecR = (a) => { const o = new Float32Array(4); for (let i = 0; i < 4; i++) o[i] = a[i] * DEG; return o; };
const POSE = POSE_NAMES.map((name) => {
  const d = POSES[name], p = new Float32Array(NP);
  for (let f = 0; f < 4; f++) for (let k = 0; k < 4; k++) p[f * 4 + k] = d.f[f][k] * DEG;
  for (let k = 0; k < 5; k++) p[16 + k] = d.t[k] * DEG;
  p[21] = (d.cup || 0) * DEG;
  return { name, p, fit: d.fit ? fitOf(d.fit) : null, trigger: d.trigger ? { on: vecR(d.trigger.on), pull: vecR(d.trigger.pull) } : null };
});
const POSE_INDEX = {}; POSE.forEach((p, i) => { POSE_INDEX[p.name] = i; });
const RELAXED = POSE[POSE_INDEX.relaxed];
const CTRL_FIT = fitOf(CONTROLLER.fit);
const ZONE_LIST = ZONE_NAMES.map((n) => ({ name: n, at: ZONES[n].at, r: ZONES[n].r }));

// ------------------------------------------------------------------------------------------------ canonical hand chain
// Writes the 17 hand bones (root at identity, canonical right hand) for pose parameters P into out[0..16].
const _cq = new THREE.Quaternion(), _cq2 = new THREE.Quaternion(), _cm = new THREE.Matrix4();
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);
function handChain(P, out) {
  out[B_ROOT].identity();
  const cup = P[21];
  _cq.setFromAxisAngle(AZ, -cup); _cq2.setFromAxisAngle(AX, -cup * 0.3); _cq.multiply(_cq2);
  out[B_CUP].makeRotationFromQuaternion(_cq).setPosition(CUP_PIVOT);
  // thumb: bind orientation, then flex across the palm, spread, roll; then two hinge joints
  _cq.copy(TH_Q); _cq2.setFromAxisAngle(AX, -P[16]); _cq.multiply(_cq2); _cq2.setFromAxisAngle(AY, P[17]); _cq.multiply(_cq2); _cq2.setFromAxisAngle(AZ, P[18]); _cq.multiply(_cq2);
  out[B_THUMB].makeRotationFromQuaternion(_cq).setPosition(TH_CMC);
  _cm.makeRotationX(-P[19]).setPosition(0, 0, -TH_LEN[0]); out[B_THUMB + 1].multiplyMatrices(out[B_THUMB], _cm);
  _cm.makeRotationX(-P[20]).setPosition(0, 0, -TH_LEN[1]); out[B_THUMB + 2].multiplyMatrices(out[B_THUMB + 1], _cm);
  for (let f = 0; f < 4; f++) {
    const F = FING[f], o = f * 4, b = B_FING + f * 3, onCup = f >= 2, par = onCup ? out[B_CUP] : out[B_ROOT];
    _cq.setFromAxisAngle(AY, F.yaw + SPLAY_SIGN[f] * P[o + 3]); _cq2.setFromAxisAngle(AX, -P[o]); _cq.multiply(_cq2);
    _cm.makeRotationFromQuaternion(_cq);
    if (onCup) _cm.setPosition(F.mcp.x - CUP_PIVOT.x, F.mcp.y - CUP_PIVOT.y, F.mcp.z - CUP_PIVOT.z); else _cm.setPosition(F.mcp);
    out[b].multiplyMatrices(par, _cm);
    _cm.makeRotationX(-P[o + 1]).setPosition(0, 0, -F.len[0]); out[b + 1].multiplyMatrices(out[b], _cm);
    _cm.makeRotationX(-P[o + 2]).setPosition(0, 0, -F.len[1]); out[b + 2].multiplyMatrices(out[b + 1], _cm);
  }
}

// ------------------------------------------------------------------------------------------------ geometry (build time)
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

class Builder {
  constructor() { this.pos = []; this.col = []; this.wear = []; this.si = []; this.sw = []; this.idx = []; }
  get count() { return this.pos.length / 3; }
  vert(p, c, w, b0, w0, b1 = 0, w1 = 0) {
    this.pos.push(p.x, p.y, p.z); this.col.push(c[0], c[1], c[2]); this.wear.push(w);
    if (b0 === b1) { w0 += w1; w1 = 0; }
    this.si.push(b0, b1, 0, 0); this.sw.push(w0, w1, 0, 0);
  }
  // A tube through `rings` (each { o, ex, ey, shape(k, th) -> [x, y], attr(k, th, x, y) -> { c, w, b0, w0, b1, w1 } }).
  // capStart / capEnd close the ends with a fan. Winding is chosen so faces point away from the tube axis.
  tube(n, rings, { capStart = false, capEnd = false } = {}) {
    const start = this.count, _p = new THREE.Vector3();
    for (const r of rings) {
      for (let k = 0; k < n; k++) {
        const th = (k / n) * Math.PI * 2, xy = r.shape(k, th), a = r.attr(k, th, xy[0], xy[1]);
        _p.copy(r.o).addScaledVector(r.ex, xy[0]).addScaledVector(r.ey, xy[1]);
        this.vert(_p, a.c, a.w, a.b0, a.w0, a.b1, a.w1);
      }
    }
    const first = rings[0], last = rings[rings.length - 1], d = last.o.clone().sub(first.o), flip = d.dot(new THREE.Vector3().crossVectors(first.ex, first.ey)) < 0;
    for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < n; k++) {
      const a = start + i * n + k, b = start + i * n + ((k + 1) % n), c = a + n, e = b + n;
      if (!flip) this.idx.push(a, b, e, a, e, c); else this.idx.push(a, e, b, a, c, e);
    }
    const cap = (ri, atEnd) => {
      const r = rings[ri], base = start + ri * n, a = r.attr(0, 0, 0, 0), ci = this.count;
      this.vert(r.o, a.c, a.w, a.b0, a.w0, a.b1, a.w1);
      for (let k = 0; k < n; k++) { const p = base + k, q = base + ((k + 1) % n); if (atEnd !== flip) this.idx.push(ci, p, q); else this.idx.push(ci, q, p); }
    };
    if (capStart) cap(0, false);
    if (capEnd) cap(rings.length - 1, true);
  }
}

// superellipse section with separate top (back of hand) and bottom (palm side) half-heights
function section(th, w, hd, hp, e = 2.5) {
  const c = Math.cos(th), s = Math.sin(th), pw = 2 / e;
  return [w * Math.sign(c) * Math.pow(Math.abs(c), pw), (s >= 0 ? hd : hp) * Math.sign(s) * Math.pow(Math.abs(s), pw)];
}
function gloveColor(s, k, n, seamOn, L, extra) { // s = sin(theta): +1 back of the hand, -1 palm side
  let c = mix3(L.palm, L.back, smooth(-0.35, 0.25, s));
  if (extra) c = mix3(c, extra[0], extra[1]);
  if (seamOn && (k === 0 || k === n / 2)) c = [c[0] * L.seamDark, c[1] * L.seamDark, c[2] * L.seamDark];
  return c;
}

// Canonical RIGHT glove (bone indices 0..17 of one side) built in bind pose, in hand space.
function buildGloveSide(b, detail) {
  const n = HAND_SHAPE.segments[detail], step = HAND_SHAPE.step[detail] * SC, L = HAND_LOOK, seam = HAND_SHAPE.seam * SC;
  const sx = (k) => (k === 0 || k === n / 2 ? 1 : 0); // seam vertices sit exactly on the sides (theta 0 and pi)

  // ---- fingers: tube from inside the palm to a rounded tip; joint blends, palm-side creases, knuckle bulges, finger guards
  for (let f = 0; f < 4; f++) {
    const F = FING[f], j1 = F.len[0], j2 = j1 + F.len[1], tipS = j2 + F.len[2], base = B_FING + f * 3, par = f >= 2 ? B_CUP : B_ROOT;
    const rq = new THREE.Quaternion().setFromAxisAngle(AY, F.yaw), ex = AX.clone().applyQuaternion(rq), ey = AY.clone(), ez = AZ.clone().applyQuaternion(rq);
    const rings = [], s0 = -0.012 * SC, rTip = F.w1 * 1.02, sCapStart = tipS - rTip;
    const stations = [];
    for (let s = s0; s < sCapStart; s += step) stations.push(s);
    for (let i = 0; i <= 5; i++) stations.push(sCapStart + rTip * Math.sin((i / 6) * Math.PI / 2) * 1.0); // rounded tip
    stations.push(sCapStart + rTip * 0.985);
    stations.forEach((s, si) => {
      const t = Math.min(1, Math.max(0, s / tipS));
      let w = F.w0 + (F.w1 - F.w0) * t, hd = w * HAND_SHAPE.thick, hp = w * HAND_SHAPE.thick * 1.05;
      for (const [jz, bump] of [[0, 0.07], [j1, 0.06], [j2, 0.045]]) { const g = Math.exp(-(((s - jz) / (0.0045 * SC)) ** 2)); w *= 1 + bump * 0.6 * g; hd *= 1 + bump * g; hp *= 1 - HAND_SHAPE.crease * g; }
      for (const [a, z] of [[0, j1], [j1, j2], [j2, tipS]]) { const m = (a + z) / 2, g = Math.exp(-(((s - m) / ((z - a) * 0.32)) ** 2)); hp *= 1 + 0.08 * g; w *= 1 - 0.025 * g; }
      let scale = 1;
      if (s > sCapStart) { const u = (s - sCapStart) / rTip; scale = Math.sqrt(Math.max(0.0004, 1 - u * u)); }
      const guard = s > 0.006 * SC && s < j1 - 0.007 * SC ? smooth(0.006 * SC, 0.011 * SC, s) * smooth(j1 - 0.006 * SC, j1 - 0.011 * SC, s) : 0;
      // bone weights along the finger
      let b0, b1, wt;
      if (s < j1 * 0.5) { b0 = par; b1 = base; wt = smooth(-0.006 * SC, 0.006 * SC, s); }
      else if (s < (j1 + j2) / 2) { b0 = base; b1 = base + 1; wt = smooth(j1 - 0.0045 * SC, j1 + 0.0045 * SC, s); }
      else { b0 = base + 1; b1 = base + 2; wt = smooth(j2 - 0.004 * SC, j2 + 0.004 * SC, s); }
      const knuckle = Math.max(Math.exp(-(((s - j1) / (0.006 * SC)) ** 2)), Math.exp(-(((s - j2) / (0.005 * SC)) ** 2)) * 0.8, Math.exp(-(((s) / (0.007 * SC)) ** 2)));
      const tipWear = smooth(tipS - 0.012 * SC, tipS - 0.004 * SC, s);
      rings.push({
        o: F.mcp.clone().addScaledVector(ez, -s), ex, ey,
        shape: (k, th) => {
          const xy = section(th, w * scale, hd * scale, hp * scale, 2.4), sn = Math.sin(th);
          if (guard > 0 && sn > 0.3) xy[1] += HAND_SHAPE.fingerGuard * SC * guard * smooth(0.3, 0.7, sn) * scale;
          if (sx(k) && scale > 0.6) { xy[0] -= Math.sign(xy[0]) * seam; }
          return xy;
        },
        attr: (k, th) => {
          const sn = Math.sin(th);
          const g = guard * smooth(0.25, 0.55, sn);
          return { c: gloveColor(sn, k, n, scale > 0.6, L, g > 0 ? [L.guard, g] : null), w: Math.min(1, 0.25 + 0.55 * knuckle * smooth(0, 0.6, sn) + 0.6 * tipWear + (sx(k) ? 0.15 : 0)), b0, w0: 1 - wt, b1, w1: wt };
        },
      });
    });
    b.tube(n, rings, { capStart: true, capEnd: true });
  }

  // ---- thumb: fat thenar base blending into the palm, two phalanges, rounded tip
  {
    const ez = AZ.clone().applyQuaternion(TH_Q), ex = AX.clone().applyQuaternion(TH_Q), ey = AY.clone().applyQuaternion(TH_Q);
    const j1 = TH_LEN[0], j2 = j1 + TH_LEN[1], tipS = j2 + TH_LEN[2], rTip = TH.w1 * SC * 1.02, sCapStart = tipS - rTip, s0 = -0.016 * SC;
    const stations = [];
    for (let s = s0; s < sCapStart; s += step) stations.push(s);
    for (let i = 0; i <= 5; i++) stations.push(sCapStart + rTip * Math.sin((i / 6) * Math.PI / 2));
    stations.push(sCapStart + rTip * 0.985);
    const rings = stations.map((s) => {
      const t = Math.min(1, Math.max(0, s / tipS));
      let w = TH.w0 * SC + (TH.w1 - TH.w0) * SC * t, hd = w * 0.84, hp = w * 0.95;
      const thenar = 1 - smooth(0.002 * SC, j1 * 1.0, s); w *= 1 + TH.thenar[0] * thenar; hp *= 1 + TH.thenar[1] * thenar; hd *= 1 + 0.1 * thenar;
      for (const [jz, bump] of [[j1, 0.06], [j2, 0.05]]) { const g = Math.exp(-(((s - jz) / (0.005 * SC)) ** 2)); w *= 1 + bump * 0.6 * g; hd *= 1 + bump * g; hp *= 1 - HAND_SHAPE.crease * g; }
      let scale = 1; if (s > sCapStart) { const u = (s - sCapStart) / rTip; scale = Math.sqrt(Math.max(0.0004, 1 - u * u)); }
      let b0, b1, wt;
      if (s < j1 * 0.55) { b0 = B_ROOT; b1 = B_THUMB; wt = smooth(-0.004 * SC, j1 * 0.5, s); }
      else if (s < (j1 + j2) / 2) { b0 = B_THUMB; b1 = B_THUMB + 1; wt = smooth(j1 - 0.005 * SC, j1 + 0.005 * SC, s); }
      else { b0 = B_THUMB + 1; b1 = B_THUMB + 2; wt = smooth(j2 - 0.0045 * SC, j2 + 0.0045 * SC, s); }
      const knuckle = Math.max(Math.exp(-(((s - j1) / (0.006 * SC)) ** 2)), Math.exp(-(((s - j2) / (0.005 * SC)) ** 2)));
      const tipWear = smooth(tipS - 0.012 * SC, tipS - 0.004 * SC, s);
      return {
        o: TH_CMC.clone().addScaledVector(ez, -s), ex, ey,
        shape: (k, th) => { const xy = section(th, w * scale, hd * scale, hp * scale, 2.3); if (sx(k) && scale > 0.6 && s > 0.01 * SC) xy[0] -= Math.sign(xy[0]) * seam; return xy; },
        attr: (k, th) => ({ c: gloveColor(Math.sin(th), k, n, scale > 0.6 && s > 0.01 * SC, L, null), w: Math.min(1, 0.25 + 0.5 * knuckle * smooth(0, 0.6, Math.sin(th)) + 0.6 * tipWear), b0, w0: 1 - wt, b1, w1: wt }),
      };
    });
    b.tube(n, rings, { capStart: true, capEnd: true });
  }

  // ---- palm loft: wrist -> knuckles, rounded front; ring + pinky side rides the cup bone
  {
    const P = HAND_SHAPE.palm.map((r) => r.map((v) => v * SC)), m = n + 4 - (n % 4), rings = [];
    const lerpRow = (z) => { // interpolate the palm table at z
      for (let i = 0; i < P.length - 1; i++) { const a = P[i], c = P[i + 1]; if (z <= a[0] && z >= c[0]) { const t = (a[0] - z) / (a[0] - c[0]); return a.map((v, k) => v + (c[k] - v) * t); } }
      return z > P[0][0] ? P[0] : P[P.length - 1];
    };
    const zs = []; for (let z = P[0][0]; z > P[P.length - 1][0]; z -= step) zs.push(z); zs.push(P[P.length - 1][0]);
    const zf = P[P.length - 1][0], rf = 0.009 * SC;
    for (let i = 1; i <= 5; i++) zs.push(zf - rf * Math.sin((i / 6) * Math.PI / 2));
    zs.forEach((z) => {
      const row = lerpRow(Math.max(z, zf)), scale = z < zf ? Math.sqrt(Math.max(0.05, 1 - ((zf - z) / rf) ** 2)) : 1;
      const cx = row[1], w = row[2], hd = row[3], hp = row[4];
      rings.push({
        o: new THREE.Vector3(cx, 0, z), ex: AX, ey: AY,
        shape: (k, th) => {
          let [x, y] = section(th, w, hd * (0.65 + 0.35 * scale), hp * (0.65 + 0.35 * scale), 2.7);
          // hypothenar pad on the pinky side of the palm, a slight dome on the back
          if (y < 0) y *= 1 + 0.18 * smooth(0, 0.9, x / w) * smooth(-0.005 * SC, -0.06 * SC, z);
          if (y > 0) y *= 1 + 0.06 * (1 - Math.abs(x / w));
          if (k === 0 || k === m / 2) x -= Math.sign(x) * seam;
          return [x * (0.82 + 0.18 * scale), y];
        },
        attr: (k, th, x) => {
          const cw = smooth(0.0, 0.034 * SC, x) * smooth(-0.025 * SC, -0.065 * SC, z);
          const edge = Math.abs(Math.cos(th)) > 0.92 ? 0.3 : 0;
          return { c: gloveColor(Math.sin(th), k, m, true, L, null), w: 0.25 + edge + 0.35 * smooth(zf + 0.012 * SC, zf, z) * smooth(0.2, 0.8, Math.sin(th)), b0: B_ROOT, w0: 1 - cw, b1: B_CUP, w1: cw };
        },
      });
    });
    b.tube(m, rings, { capStart: true, capEnd: true });
  }

  // ---- knuckle guard: moulded rubber bar over the four knuckles, one bump per knuckle
  {
    const G = HAND_SHAPE.knuckleGuard, xs = [], x0 = FING[0].mcp.x - 0.010 * SC, x1 = FING[3].mcp.x + 0.008 * SC, rings = [];
    for (let i = 0; i <= 22; i++) xs.push(x0 + (x1 - x0) * (i / 22));
    const along = (x, key) => { // interpolate a knuckle property across the hand
      for (let f = 0; f < 3; f++) { const a = FING[f].mcp, c = FING[f + 1].mcp; if (x <= c.x) { const t = Math.max(0, (x - a.x) / (c.x - a.x)); return a[key] + (c[key] - a[key]) * t; } }
      return FING[3].mcp[key];
    };
    const ex = AZ, ey = AY;
    xs.forEach((x, i) => {
      const endT = Math.min(i, 22 - i) / 3, endScale = Math.sqrt(Math.max(0.0, Math.min(1, endT)) * (2 - Math.min(1, endT))) * 0.9 + 0.1;
      let bump = 0; for (const F of FING) bump += Math.exp(-(((x - F.mcp.x) / (0.0065 * SC)) ** 2));
      const h = (G.height * SC + G.bump * SC * bump) * endScale, dz = G.depth * SC * (0.75 + 0.25 * endScale);
      const o = new THREE.Vector3(x, along(x, 'y') + G.y * SC - 0.004 * SC, along(x, 'z') + 0.009 * SC);
      const cw = smooth(-0.002 * SC, 0.016 * SC, x);
      rings.push({
        o, ex, ey,
        shape: (k, th) => { const [u, v] = section(th, dz, h, h * 0.6, 3); return [u, v]; },
        attr: (k, th) => ({ c: L.guard, w: 0.2 + 0.55 * smooth(0.3, 0.9, Math.sin(th)) * Math.min(1, bump), b0: B_ROOT, w0: 1 - cw, b1: B_CUP, w1: cw }),
      });
    });
    b.tube(12, rings, { capStart: true, capEnd: true });
  }

  // ---- cuff: wrist toward the elbow (+Z), strap with raised edges, rolled rim, dark inside
  {
    const C = HAND_SHAPE.cuff, len = C.len * SC, rings = [], zs = [];
    for (let z = -0.006 * SC; z < len; z += step * 1.3) zs.push(z);
    zs.push(len);
    const strap = (z) => smooth(C.strapZ[0] * SC - 0.002 * SC, C.strapZ[0] * SC, z) * smooth(C.strapZ[1] * SC + 0.002 * SC, C.strapZ[1] * SC, z);
    zs.forEach((z) => {
      const t = z / len, fl = 1 + (C.flare - 1) * smooth(0.55, 1, t), st = strap(z);
      const w = C.w * SC * fl * (1 + 0.04 * smooth(0.2, -0.1, t)), h = C.h * SC * fl;
      const tw = smooth(0.010 * SC, 0.042 * SC, z);
      rings.push({
        o: new THREE.Vector3(0, -0.001 * SC, z), ex: AX, ey: AY,
        shape: (k, th) => { const [x, y] = section(th, w + st * C.strapLift * SC, h + st * C.strapLift * SC, h * 1.02 + st * C.strapLift * SC, 2.2); return [x, y]; },
        attr: (k, th) => ({ c: st > 0.5 ? [L.cuff[0] * 0.7, L.cuff[1] * 0.7, L.cuff[2] * 0.7] : L.cuff, w: 0.2 + 0.35 * (st > 0.05 && st < 0.95 ? 1 : 0), b0: B_ROOT, w0: 1 - tw, b1: B_TWIST, w1: tw }),
      });
    });
    // rolled rim and the inside of the cuff
    const last = rings[rings.length - 1], rimW = C.w * SC * C.flare, rimH = C.h * SC * C.flare;
    for (const [dz, k] of [[0.002, 0.985], [0.0035, 0.93], [0.001, 0.86], [-0.006, 0.84]]) {
      rings.push({ o: new THREE.Vector3(0, -0.001 * SC, len + dz * SC), ex: AX, ey: AY,
        shape: (kk, th) => section(th, rimW * k, rimH * k, rimH * k * 1.02, 2.2),
        attr: () => ({ c: k < 0.9 ? [0.05, 0.05, 0.05] : L.cuff, w: k < 0.9 ? 0 : 0.6, b0: B_TWIST, w0: 1, b1: B_TWIST, w1: 0 }) });
    }
    void last;
    b.tube(n, rings, { capStart: false, capEnd: true });
  }
}

// One arm (upper + fore + twist of the arm skeleton) in bone-local space: upper along -Z from the shoulder, fore along -Z
// from the elbow (twist bind sits at the wrist: z = -foreLen).
function buildArmSide(b, detail, off) {
  const n = ARMS.segments[detail], A = ARMS, U = A.upper, Fo = A.fore, l1 = A.upperLen, l2 = A.foreLen, white = [1, 1, 1];
  const fold = (s, th, amp, phase) => amp * (0.55 * Math.sin(s * 48 + 2 * th + phase) + 0.45 * Math.sin(s * 83 - 3 * th + 1.7 + phase) * Math.sin(s * 17 + phase));
  // upper sleeve
  {
    const rings = [], r0 = U.r0, r1 = U.r1, cap0 = r0 * 0.8, cap1 = r1 * 0.85, zs = [];
    for (let i = 0; i <= 4; i++) zs.push(-cap0 + cap0 * (1 - Math.cos((i / 4) * Math.PI / 2)));
    for (let s = 0.012; s < l1; s += 0.014) zs.push(s);
    for (let i = 0; i <= 5; i++) zs.push(l1 + cap1 * Math.sin((i / 5) * Math.PI / 2) * 0.98);
    zs.forEach((s) => {
      const t = Math.min(1, Math.max(0, s / l1));
      let r = r0 + (r1 - r0) * t;
      if (s < 0) r *= Math.sqrt(Math.max(0.02, 1 - (s / cap0) ** 2));
      if (s > l1) r *= Math.sqrt(Math.max(0.02, 1 - ((s - l1) / cap1) ** 2));
      const inBody = s > 0.02 && s < l1 - 0.01 ? 1 : 0, bunch = smooth(l1 - 0.10, l1 - 0.02, s);
      rings.push({
        o: new THREE.Vector3(0, 0, -s), ex: AX, ey: AY,
        shape: (k, th) => {
          const sn = Math.sin(th), f = inBody * (fold(s, th, U.folds, 0) + bunch * U.folds * 1.6 * smooth(-0.2, -0.9, sn) * Math.sin(s * 140 + th * 2));
          const rr = r * (1 + f);
          return [rr * Math.cos(th), rr * 0.93 * sn];
        },
        attr: (k, th) => { const sn = Math.sin(th), f = inBody * fold(s, th, 1, 0), ao = 1 - 0.28 * smooth(0.2, -0.9, f) - 0.2 * bunch * smooth(-0.2, -0.9, sn);
          return { c: [ao, ao, ao * 0.98], w: 0, b0: off, w0: 1, b1: off, w1: 0 }; },
      });
    });
    b.tube(n, rings, { capStart: true, capEnd: true });
  }
  // forearm sleeve: elbow cap -> hem a little before the wrist; the hem end blends onto the twist bone
  {
    const rings = [], r0 = Fo.r0, r1 = Fo.r1, cap = r0 * 0.9, end = l2 - Fo.hem, zs = [];
    for (let i = 0; i <= 5; i++) zs.push(-cap + cap * (1 - Math.cos((i / 5) * Math.PI / 2)));
    for (let s = 0.012; s < end; s += 0.013) zs.push(s);
    zs.push(end);
    zs.forEach((s) => {
      const t = Math.min(1, Math.max(0, s / end));
      let r = r0 + (r1 - r0) * t; if (s < 0) r *= Math.sqrt(Math.max(0.02, 1 - (s / cap) ** 2));
      const inBody = s > 0.02 && s < end - 0.015 ? 1 : 0, tw = smooth(0.35 * l2, 0.85 * l2, s);
      rings.push({
        o: new THREE.Vector3(0, 0, -s), ex: AX, ey: AY,
        shape: (k, th) => { const rr = r * (1 + inBody * fold(s, th, Fo.folds, 2.1)) * (1 + 0.05 * smooth(end - 0.02, end, s)); return [rr * Math.cos(th), rr * 0.92 * Math.sin(th)]; },
        attr: (k, th) => { const ao = 1 - 0.28 * smooth(0.2, -0.9, inBody * fold(s, th, 1, 2.1)); return { c: [ao, ao, ao * 0.98], w: 0, b0: off + 1, w0: 1 - tw, b1: off + 2, w1: tw }; },
      });
    });
    // hem: rolled edge then the dark inside
    for (const [ds, k, dark] of [[0.002, 1.04, 0], [0.003, 0.97, 0], [0.0015, 0.9, 1], [-0.01, 0.86, 1]]) {
      rings.push({ o: new THREE.Vector3(0, 0, -(end + ds)), ex: AX, ey: AY,
        shape: (kk, th) => [r1 * 1.05 * k * Math.cos(th), r1 * 1.05 * k * 0.92 * Math.sin(th)],
        attr: () => ({ c: dark ? [0.12, 0.12, 0.12] : [0.85, 0.85, 0.84], w: 0, b0: off + 2, w0: 1, b1: off + 2, w1: 0 }) });
    }
    b.tube(n, rings, { capStart: true, capEnd: true });
  }
}

function toGeometry(b, mirrorTo, boneOffset, wantWear) {
  // b holds the canonical RIGHT side (side 1: bones + boneOffset); the second copy is side 0 (left), mirrored x -> -x
  // with flipped winding when mirrorTo (the hands), an exact copy otherwise (the arms)
  const offA = boneOffset, offB = 0;
  const nv = b.count, pos = new Float32Array(nv * 6), col = new Float32Array(nv * 6), wear = new Float32Array(nv * 2), si = new Uint16Array(nv * 8), sw = new Float32Array(nv * 8);
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) { pos[i * 3 + k] = b.pos[i * 3 + k]; col[i * 3 + k] = b.col[i * 3 + k]; col[(nv + i) * 3 + k] = b.col[i * 3 + k]; }
    pos[(nv + i) * 3] = mirrorTo ? -b.pos[i * 3] : b.pos[i * 3]; pos[(nv + i) * 3 + 1] = b.pos[i * 3 + 1]; pos[(nv + i) * 3 + 2] = b.pos[i * 3 + 2];
    wear[i] = wear[nv + i] = b.wear[i];
    for (let k = 0; k < 4; k++) { si[i * 4 + k] = b.si[i * 4 + k] + offA; sw[i * 4 + k] = b.sw[i * 4 + k]; si[(nv + i) * 4 + k] = b.si[i * 4 + k] + offB; sw[(nv + i) * 4 + k] = b.sw[i * 4 + k]; }
  }
  const ni = b.idx.length, idx = new Uint32Array(ni * 2);
  for (let i = 0; i < ni; i += 3) {
    idx[i] = b.idx[i]; idx[i + 1] = b.idx[i + 1]; idx[i + 2] = b.idx[i + 2];
    if (mirrorTo) { idx[ni + i] = b.idx[i] + nv; idx[ni + i + 1] = b.idx[i + 2] + nv; idx[ni + i + 2] = b.idx[i + 1] + nv; }
    else { idx[ni + i] = b.idx[i] + nv; idx[ni + i + 1] = b.idx[i + 1] + nv; idx[ni + i + 2] = b.idx[i + 2] + nv; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (wantWear) g.setAttribute('wear', new THREE.BufferAttribute(wear, 1));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  g.setIndex(new THREE.BufferAttribute(nv * 2 > 65535 ? idx : new Uint16Array(idx), 1));
  g.computeVertexNormals();
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4); // bones are world space; the meshes are never culled anyway
  return g;
}

const GEO = {}; // detail -> { hands, arms } shared by every instance
function geometries(detail) {
  if (GEO[detail]) return GEO[detail];
  const hb = new Builder(); buildGloveSide(hb, detail);
  const ab = new Builder(); buildArmSide(ab, detail, 0);
  GEO[detail] = { hands: toGeometry(hb, true, NHB, true), arms: toGeometry(ab, false, NAB, false) };
  return GEO[detail];
}

// ------------------------------------------------------------------------------------------------ per-frame scratch
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _one = new THREE.Vector3(1, 1, 1), _zero = new THREE.Vector3(0, 0, 0);
const MIRROR = new THREE.Matrix4().makeScale(-1, 1, 1);
const IKO = new Float64Array(6);
const GRIP_FROM_RAY = [0, 1].map((side) => { // ray space -> grip space (data/tuning.js HANDS), [left, right]
  const sgn = side === 1 ? 1 : -1, q = new THREE.Quaternion().setFromEuler(new THREE.Euler(GRIP.gripPitch * DEG, -sgn * GRIP.gripYaw * DEG, 0, 'XYZ'));
  return { pos: new THREE.Vector3(sgn * GRIP.gripX, GRIP.gripY, GRIP.gripZ), quat: q };
});
const CTRL_ROT = new THREE.Quaternion().setFromAxisAngle(AX, -Math.PI / 2); // grip space -> controller pseudo-anchor
const wrapAngle = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const sideIndex = (s) => (s === 'left' || s === 0 ? 0 : 1);

function makeSide(i) {
  return {
    i, live: false, wasLive: false,
    pose: POSE_INDEX.relaxed, weight: 1,
    cur: new Float32Array(RELAXED.p), tgt: new Float32Array(NP),
    trigger: 0, trigSm: 0,
    anchor: null, anchorChanged: false,
    rootPos: new THREE.Vector3(), rootQuat: new THREE.Quaternion(), tgtPos: new THREE.Vector3(), tgtQuat: new THREE.Quaternion(),
    offPos: new THREE.Vector3(), offQuat: new THREE.Quaternion(),
    push: new THREE.Vector3(),
    chain: Array.from({ length: NHB }, () => new THREE.Matrix4()),
    shoulder: new THREE.Vector3(), elbow: new THREE.Vector3(), wrist: new THREE.Vector3(), bend: new THREE.Vector3(0, -1, 0),
    upperVis: 1, reachErr: 0, hidden: 0, bendInit: false,
  };
}

// ------------------------------------------------------------------------------------------------ factory
export function createHands(scene, { materials = sharedMaterials, quality = null } = {}) {
  const low = !!(quality && quality.name === 'low'), samples = low ? 1 : 3;
  let detail = (quality && quality.handDetail) || (low ? 'low' : 'high'); if (!HAND_SHAPE.segments[detail]) detail = 'high';
  const geo = geometries(detail);

  // materials: glove leather with vertex-colour panels + scuff wear; cloth sleeves with fold shading
  const gloveSrc = materials.glove(HAND_LOOK.gloveTint).clone();
  gloveSrc.vertexColors = true; gloveSrc.userData.wear = { color: null, roughness: HAND_LOOK.wear.roughness, metalness: 0, strength: HAND_LOOK.wear.strength, breakup: HAND_LOOK.wear.breakup };
  const gloveMat = triplanar(gloveSrc, HAND_LOOK.triScale, { samples, wear: true });
  const clothSrc = materials.cloth(HAND_LOOK.sleeveTint).clone(); clothSrc.vertexColors = true;
  const clothMat = triplanar(clothSrc, HAND_LOOK.sleeveTriScale, { samples, wear: false });

  // skeletons: bones are never in the scene graph; their matrixWorld is written directly every frame
  const handBones = Array.from({ length: NHB * 2 }, () => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; b.matrixWorldAutoUpdate = false; return b; });
  const armBones = Array.from({ length: NAB * 2 }, () => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; b.matrixWorldAutoUpdate = false; return b; });
  const bindC = Array.from({ length: NHB }, () => new THREE.Matrix4());
  const zeroP = new Float32Array(NP); handChain(zeroP, bindC); bindC[B_TWIST].identity();
  const handInv = [];
  for (let s = 0; s < 2; s++) for (let k = 0; k < NHB; k++) {
    const m = bindC[k].clone(); if (s === 0) m.premultiply(MIRROR).multiply(MIRROR);
    handInv.push(m.invert());
  }
  const armInv = [];
  for (let s = 0; s < 2; s++) { armInv.push(new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4().makeTranslation(0, 0, ARMS.foreLen)); }
  const handSkel = new THREE.Skeleton(handBones, handInv), armSkel = new THREE.Skeleton(armBones, armInv);

  const group = new THREE.Group(); group.name = 'playerHands';
  const handMesh = new THREE.SkinnedMesh(geo.hands, gloveMat), armMesh = new THREE.SkinnedMesh(geo.arms, clothMat);
  for (const [m, sk, name] of [[handMesh, handSkel, 'gloves'], [armMesh, armSkel, 'sleeves']]) {
    m.name = name; m.bind(sk, new THREE.Matrix4()); m.frustumCulled = false; m.castShadow = false; m.receiveShadow = true; group.add(m); // behind the muzzle flashlight: no shadow pass
  }
  group.visible = false; // until the first update() has written the bones
  scene.add(group);

  const sides = [makeSide(0), makeSide(1)];
  const torso = { yaw: 0, init: false, F: new THREE.Vector3(0, 0, -1), R: new THREE.Vector3(1, 0, 0), neck: new THREE.Vector3() };
  const zones = { names: ZONE_NAMES, centres: ZONE_NAMES.map(() => new THREE.Vector3()), radii: ZONE_LIST.map((z) => z.r) };
  const debug = {
    shoulder: [sides[0].shoulder, sides[1].shoulder], elbow: [sides[0].elbow, sides[1].elbow], wrist: [sides[0].wrist, sides[1].wrist],
    bend: [sides[0].bend, sides[1].bend], reachErr: [0, 0], upperVis: [1, 1], reached: [true, true], neck: torso.neck, torsoYaw: 0,
  };
  let mode = 'arms', lastDt = 1 / 72;
  armMesh.visible = true;

  // ---------------------------------------------------------------------------- body estimate from the head
  function updateTorso(dt, head) {
    const hq = head.quaternion, hp = head.position;
    _v1.set(0, 0, -1).applyQuaternion(hq); _v2.set(0, 1, 0).applyQuaternion(hq);
    let fx = _v1.x + _v2.x * Math.max(0, -_v1.y), fz = _v1.z + _v2.z * Math.max(0, -_v1.y); // looking down: the head's up points forward
    const fl = Math.hypot(fx, fz);
    // neck base: pivot behind/below the eyes in head space, then straight down
    torso.neck.set(ARMS.headPivot[0], ARMS.headPivot[1], ARMS.headPivot[2]).applyQuaternion(hq).add(hp); torso.neck.y -= ARMS.neckLen;
    if (fl > 0.1) {
      const headYaw = Math.atan2(-fx / fl, -fz / fl);
      if (!torso.init) { torso.yaw = headYaw; torso.init = true; }
      const lim = ARMS.torsoTwist * DEG; let d = wrapAngle(headYaw - torso.yaw), target = torso.yaw;
      if (d > lim) target = headYaw - lim; else if (d < -lim) target = headYaw + lim;
      // the hands pull the torso toward where they are (when they are out in front of the head)
      let hx = 0, hz = 0, nh = 0;
      for (const s of sides) if (s.live) { hx += s.rootPos.x - torso.neck.x; hz += s.rootPos.z - torso.neck.z; nh++; }
      const hl = Math.hypot(hx, hz);
      if (nh && hl > 0.12 && (hx * fx + hz * fz) / (hl * fl) > 0.25) target += wrapAngle(Math.atan2(-hx / hl, -hz / hl) - target) * ARMS.handsYaw;
      torso.yaw = wrapAngle(torso.yaw + wrapAngle(target - torso.yaw) * (1 - Math.exp(-ARMS.torsoRate * dt)));
    }
    const sy = Math.sin(torso.yaw), cy = Math.cos(torso.yaw);
    torso.F.set(-sy, 0, -cy); torso.R.set(cy, 0, -sy);
    debug.torsoYaw = torso.yaw;
    // zones
    for (let z = 0; z < ZONE_LIST.length; z++) {
      const at = ZONE_LIST[z].at;
      zones.centres[z].copy(torso.neck).addScaledVector(torso.R, at[0]).addScaledVector(torso.F, -at[2]); zones.centres[z].y += at[1];
    }
  }

  // ---------------------------------------------------------------------------- one hand
  function controllerPose(src, i, outPos, outQuat) {
    if (!src || src.connected === false) return false;
    if (src.grip && src.grip.position) { outPos.copy(src.grip.position); outQuat.copy(src.grip.quaternion); return true; }
    if (src.ray && src.ray.position) {
      const g = GRIP_FROM_RAY[i];
      outQuat.copy(src.ray.quaternion); outPos.copy(g.pos).applyQuaternion(outQuat).add(src.ray.position); outQuat.multiply(g.quat); return true;
    }
    if (src.position && src.quaternion) { outPos.copy(src.position); outQuat.copy(src.quaternion); return true; } // a bare grip pose
    return false;
  }

  function solveHandTarget(s, src) {
    // anchor frame + fit -> wrist target
    let fit;
    if (src && src.wrist && src.wrist.position) { s.tgtPos.copy(src.wrist.position); s.tgtQuat.copy(src.wrist.quaternion); return true; } // direct wrist pose
    if (s.anchor) {
      s.anchor.updateWorldMatrix(true, false);
      s.anchor.matrixWorld.decompose(_v1, _q1, _v2);
      const P = POSE[s.pose]; fit = (P.fit || CTRL_FIT)[s.i === 1 ? 0 : 1];
    } else {
      if (!controllerPose(src, s.i, _v1, _q1)) return false;
      _q1.multiply(CTRL_ROT); fit = CTRL_FIT[s.i === 1 ? 0 : 1];
    }
    s.tgtQuat.copy(_q1).multiply(fit.quat);
    s.tgtPos.copy(fit.pos).applyQuaternion(_q1).add(_v1);
    return true;
  }

  function blendPose(s, dt) {
    const P = POSE[s.pose].p, R = RELAXED.p, w = s.weight, k = 1 - Math.exp(-BLEND.pose * dt), kt = 1 - Math.exp(-BLEND.trigger * dt);
    for (let j = 0; j < NP; j++) s.tgt[j] = R[j] + (P[j] - R[j]) * w;
    const T = POSE[s.pose].trigger;
    s.trigSm += (s.trigger - s.trigSm) * kt;
    if (T && w > 0) {
      const v = s.trigSm, on = v > BLEND.triggerTouch ? 1 : 0, u = on ? Math.min(1, (v - BLEND.triggerTouch) / (1 - BLEND.triggerTouch)) : 0;
      for (let j = 0; j < 4; j++) { const fin = on ? T.on[j] + (T.pull[j] - T.on[j]) * u : P[j]; s.tgt[j] = R[j] + (fin - R[j]) * w; }
    }
    for (let j = 0; j < NP; j++) s.cur[j] += (s.tgt[j] - s.cur[j]) * (j < 4 && T ? kt : k);
  }

  const handSamples = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const SAMPLE_LOCAL = [[0, 0, 0.01], [0, -0.012, -0.09], [0, -0.03, -0.15]];
  function pushHand(s, planes) {
    for (let k = 0; k < 3; k++) { const L = SAMPLE_LOCAL[k]; handSamples[k].set(L[0] * SC, L[1] * SC, L[2] * SC).applyQuaternion(s.rootQuat).add(s.rootPos); }
    api.pushOut(handSamples, planes, s.push, 3);
    s.rootPos.add(s.push);
  }

  function writeHandBones(s) {
    const scale = s.hidden ? 0 : 1;
    _m1.compose(s.rootPos, s.rootQuat, scale ? _one : _zero);
    handChain(s.cur, s.chain);
    const off = s.i * NHB;
    if (s.i === 0) _m1.multiply(MIRROR); // left: H * S * chain * S
    for (let k = 0; k < B_TWIST; k++) {
      const bw = handBones[off + k].matrixWorld;
      bw.multiplyMatrices(_m1, s.chain[k]);
      if (s.i === 0) bw.multiply(MIRROR);
    }
  }

  // ---------------------------------------------------------------------------- one arm
  function solveArm(s, dt, head) {
    const A = ARMS, side = s.i === 1 ? 1 : -1, l1 = A.upperLen, l2 = A.foreLen, L = l1 + l2;
    s.wrist.copy(s.rootPos);
    const W = s.wrist, S = s.shoulder;
    S.copy(torso.neck).addScaledVector(torso.R, side * A.shoulderHalf).addScaledVector(torso.F, -A.shoulderBack); S.y -= A.shoulderDrop;
    S.y += Math.min(0.04, Math.max(0, (W.y - S.y) * A.shrug));
    // plausibility -> upper-arm visibility
    _v1.subVectors(W, S); const d = _v1.length();
    const behind = -_v1.dot(torso.F);
    let vis = 1 - smooth(A.overReach[0], A.overReach[1], d / L);
    vis = Math.min(vis, 1 - smooth(A.behind[0], A.behind[1], behind));
    if (d > L * 0.999) S.copy(W).addScaledVector(_v1, -(L * 0.999) / d); // over-reach: the shoulder slides toward the hand
    // pole: down / out / back, more out as the hand rises above the shoulder
    const P = A.pole, raise = Math.min(1, Math.max(0, (W.y - S.y) / 0.3)), low = Math.min(1, Math.max(0, (S.y - W.y) / 0.4));
    _v2.set(0, -P.down, 0).addScaledVector(torso.R, side * (P.out + P.raiseOut * raise)).addScaledVector(torso.F, -(P.back + P.lowBack * low));
    _v3.set(side, 0, 0).applyQuaternion(s.rootQuat); _v2.addScaledVector(_v3, P.ulnar); // pinky side of this hand
    // near the singular line (pole along shoulder->hand) the bend would spin: hold the previous bend direction there
    _v1.subVectors(W, S).normalize();
    const pl = _v2.length(), pk = _v2.dot(_v1); _v3.copy(_v2).addScaledVector(_v1, -pk);
    const hold = 1 - smooth(P.hold[0], P.hold[1], _v3.length() / Math.max(pl, 1e-6));
    if (hold > 0 && s.bendInit) { _v4.copy(s.bend).addScaledVector(_v1, -s.bend.dot(_v1)); if (_v4.lengthSq() > 1e-8) _v2.copy(_v3).lerp(_v4.normalize().multiplyScalar(pl), hold); }
    const reached = ikTwoBone(IKO, S.x, S.y, S.z, W.x, W.y, W.z, _v2.x, _v2.y, _v2.z, l1, l2, A.soft);
    s.elbow.set(IKO[0], IKO[1], IKO[2]);
    s.reachErr = Math.hypot(IKO[3] - W.x, IKO[4] - W.y, IKO[5] - W.z);
    debug.reached[s.i] = reached;
    // the upper arm must not pass close to the eyes
    _v3.subVectors(s.elbow, S); const el2 = _v3.lengthSq();
    _v4.subVectors(head.position, S); const t = el2 > 1e-8 ? Math.min(1, Math.max(0, _v4.dot(_v3) / el2)) : 0;
    _v4.copy(S).addScaledVector(_v3, t); const eye = _v4.distanceTo(head.position);
    vis = Math.min(vis, smooth(A.nearEye[0], A.nearEye[1], eye));
    s.upperVis += (vis - s.upperVis) * (1 - Math.exp(-A.fadeRate * dt));
    // bend direction (where the elbow points), perpendicular to shoulder->wrist
    _v1.subVectors(W, S).normalize();
    s.bend.subVectors(s.elbow, S).addScaledVector(_v1, -_v3.dot(_v1));
    if (s.bend.lengthSq() < 1e-8) s.bend.copy(_v2).addScaledVector(_v1, -_v2.dot(_v1));
    s.bend.normalize(); s.bendInit = true;
  }

  function frame(out, origin, zAxis, yHint, sx, sy, sz) { // out = basis with Z = zAxis, Y = yHint made perpendicular
    _v4.copy(yHint).addScaledVector(zAxis, -yHint.dot(zAxis));
    if (_v4.lengthSq() < 1e-10) { _v4.set(0, 1, 0).addScaledVector(zAxis, -zAxis.y); if (_v4.lengthSq() < 1e-10) _v4.set(1, 0, 0); }
    _v4.normalize(); _v5.crossVectors(_v4, zAxis);
    const e = out.elements;
    e[0] = _v5.x * sx; e[1] = _v5.y * sx; e[2] = _v5.z * sx; e[3] = 0;
    e[4] = _v4.x * sy; e[5] = _v4.y * sy; e[6] = _v4.z * sy; e[7] = 0;
    e[8] = zAxis.x * sz; e[9] = zAxis.y * sz; e[10] = zAxis.z * sz; e[11] = 0;
    e[12] = origin.x; e[13] = origin.y; e[14] = origin.z; e[15] = 1;
  }

  function writeArmBones(s) {
    const ho = s.i * NHB, ao = s.i * NAB, hide = s.hidden ? 0 : 1;
    // dorsal direction of the hand = root Y axis
    _v3.set(0, 1, 0).applyQuaternion(s.rootQuat);
    // forearm: Z points elbow <- wrist; roll halfway between the elbow's bend and the back of the hand
    _v1.subVectors(s.elbow, s.wrist); const fl = _v1.length(); _v1.multiplyScalar(1 / Math.max(fl, 1e-6));
    _v2.copy(s.bend).addScaledVector(_v1, -s.bend.dot(_v1)).normalize();
    const dorsalSign = _v2.dot(_v3) < -0.2 ? -1 : 1;
    _v5.copy(_v3).addScaledVector(_v1, -_v3.dot(_v1)).normalize();
    _v2.multiplyScalar(dorsalSign).add(_v5);
    frame(armBones[ao + 1].matrixWorld, s.elbow, _v1, _v2, hide, hide, hide);
    // twist bone (shared by the glove cuff and the sleeve hem): at the wrist, rolled with the back of the hand, its axis
    // halfway between the forearm and the hand so a hard wrist bend is split between the cuff and the sleeve
    _v2.set(0, 0, 1).applyQuaternion(s.rootQuat);
    if (_v2.dot(_v1) > -0.8) _v2.add(_v1).normalize();
    frame(handBones[ho + B_TWIST].matrixWorld, s.wrist, _v2, _v3, hide, hide, hide);
    armBones[ao + 2].matrixWorld.copy(handBones[ho + B_TWIST].matrixWorld);
    // upper arm: Z points elbow -> shoulder, Y toward the elbow point; fades by collapsing into the elbow
    _v1.subVectors(s.shoulder, s.elbow).normalize();
    const v = s.upperVis, show = v > 0.03 && hide ? 1 : 0, r = show * (0.7 + 0.3 * v);
    _v2.copy(s.elbow).lerp(s.shoulder, v);
    frame(armBones[ao].matrixWorld, _v2, _v1, s.bend, r, r, show * v);
    debug.upperVis[s.i] = v; debug.reachErr[s.i] = s.reachErr;
  }

  // ---------------------------------------------------------------------------- API
  const api = {
    group, meshes: { hands: handMesh, arms: armMesh }, zones, debug, POSE_NAMES,

    update(dt, input) {
      dt = Math.min(0.1, Math.max(0, dt || 0)); lastDt = dt > 0 ? dt : lastDt;
      const head = input && input.head;
      if (!head) return;
      group.visible = true;
      for (const s of sides) {
        const src = input[s.i === 0 ? 'left' : 'right'];
        const ok = solveHandTarget(s, src);
        s.hidden = ok ? 0 : 1;
        if (!ok) { s.live = false; continue; }
        if (!s.wasLive) { s.rootPos.copy(s.tgtPos); s.rootQuat.copy(s.tgtQuat); s.offPos.set(0, 0, 0); s.offQuat.identity(); s.anchorChanged = false; }
        if (s.anchorChanged) { // ease from where the hand is now to the new target
          s.offPos.subVectors(s.rootPos, s.tgtPos); _q2.copy(s.tgtQuat).invert(); s.offQuat.copy(s.rootQuat).multiply(_q2); s.anchorChanged = false;
        }
        const k = 1 - Math.exp(-BLEND.attach * dt);
        s.offPos.multiplyScalar(1 - k); s.offQuat.slerp(_q2.identity(), k);
        s.rootPos.copy(s.tgtPos).add(s.offPos); s.rootQuat.copy(s.offQuat).multiply(s.tgtQuat);
        s.live = true;
      }
      for (const s of sides) s.wasLive = s.live;
      updateTorso(dt, head);
      for (const s of sides) {
        if (s.live && !s.anchor && input.planes && input.planes.length) pushHand(s, input.planes); else s.push.set(0, 0, 0);
        blendPose(s, dt);
        writeHandBones(s);
        if (s.live) solveArm(s, dt, head); else s.wrist.copy(s.rootPos);
        writeArmBones(s);
      }
    },

    setPose(side, name, weight = 1) {
      const i = POSE_INDEX[name]; if (i === undefined) return;
      const s = sides[sideIndex(side)];
      if (s.pose !== i && s.anchor) s.anchorChanged = true; // a different pose fits the anchor differently
      s.pose = i; s.weight = Math.min(1, Math.max(0, weight));
    },
    attach(side, anchor) { const s = sides[sideIndex(side)]; if (s.anchor !== anchor) { s.anchor = anchor || null; s.anchorChanged = true; } },
    setTrigger(side, v) { sides[sideIndex(side)].trigger = Math.min(1, Math.max(0, +v || 0)); },
    setMode(m) { mode = m === 'hands' ? 'hands' : 'arms'; armMesh.visible = mode === 'arms'; },
    get mode() { return mode; },

    zoneAt(p) {
      let best = null, bn = 1;
      for (let z = 0; z < ZONE_LIST.length; z++) { const d = zones.centres[z].distanceTo(p) / ZONE_LIST[z].r; if (d < bn) { bn = d; best = ZONE_LIST[z].name; } }
      return best;
    },

    pushOut(points, planes, out, count = points.length, ref = null) {
      _prev.copy(out);                                   // the previous correction
      out.set(0, 0, 0); solvePush(points, count, planes, out, ref);   // what is needed now
      // ease the previous correction toward it, then re-impose the constraints (pushing is never smoothed)
      out.copy(_prev.lerp(out, 1 - Math.exp(-PUSH.relax * lastDt)));
      solvePush(points, count, planes, out, ref);
      return out;
    },
    pushSolve(points, planes, out, count = points.length, ref = null) { out.set(0, 0, 0); return solvePush(points, count, planes, out, ref); },

    // Where an object held in pose `name` by this hand must be so the hand stays exactly at its controller (the inverse
    // of the pose's fit applied to the free-hand wrist): blades, carried magazines. src as in update(). false = no pose.
    holdPose(side, name, src, outPos, outQuat) {
      const i = sideIndex(side), P = POSE[POSE_INDEX[name]]; if (!P || !controllerPose(src, i, _v1, _q1)) return false;
      _q1.multiply(CTRL_ROT); const cf = CTRL_FIT[i === 1 ? 0 : 1], f = (P.fit || CTRL_FIT)[i === 1 ? 0 : 1];
      _q2.copy(_q1).multiply(cf.quat); _v2.copy(cf.pos).applyQuaternion(_q1).add(_v1);          // free wrist
      outQuat.copy(f.quat).invert(); outQuat.premultiply(_q2);                                   // anchor = wrist * fit^-1
      outPos.copy(f.pos).applyQuaternion(outQuat).negate().add(_v2); return true;
    },
    // Controller grip-space pose (the palm) from src (ray poses are converted with HANDS in data/tuning.js).
    gripPose(side, src, outPos, outQuat) { return controllerPose(src, sideIndex(side), outPos, outQuat || _q2); },

    getWrist(side, outPos, outQuat) { const s = sides[sideIndex(side)]; if (outPos) outPos.copy(s.rootPos); if (outQuat) outQuat.copy(s.rootQuat); return s.live; },

    get detail() { return detail; },
    setDetail(d) {
      if (!HAND_SHAPE.segments[d] || d === detail) return;
      const g = geometries(d); detail = d; handMesh.geometry = g.hands; armMesh.geometry = g.arms; // same attributes: no recompile
    },
    prepare(levels) { for (const d of levels) if (HAND_SHAPE.segments[d]) geometries(d); },
    dispose() {
      scene.remove(group); handSkel.dispose(); armSkel.dispose();
      gloveSrc.dispose(); clothSrc.dispose(); // triplanar clones are disposed with their source
    },
  };
  return api;
}

// Pushes `c` (a correction added to every point) until each point is >= margin in front of every plane it is over.
const _prev = new THREE.Vector3(), _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _pr = new THREE.Vector3(), _pu = new THREE.Vector3(0, 1, 0);
function solvePush(points, count, planes, c, ref = null) {
  const M = PUSH.margin, E = PUSH.edge, D = ref ? Infinity : PUSH.depth;
  for (let it = 0; it < PUSH.iterations; it++) {
    let moved = false;
    for (let j = 0; j < planes.length; j++) {
      const pl = planes[j], n = pl.normal, ctr = pl.centre;
      if (pl.axis) _pa.copy(pl.axis); else if (Math.abs(n.y) > 0.9) _pa.set(1, 0, 0); else _pa.crossVectors(_pu, n);
      _pa.addScaledVector(n, -_pa.dot(n)).normalize(); _pb.crossVectors(n, _pa);
      const hw = pl.halfW + E, hh = pl.halfH + E, cn = c.dot(n);
      if (ref) { // the hand reaching past this plane's edge (through an opening) is not stopped by it
        _pr.subVectors(ref, ctr); if (_pr.dot(n) < -PUSH.refDepth && (Math.abs(_pr.dot(_pa)) > pl.halfW || Math.abs(_pr.dot(_pb)) > pl.halfH)) continue;
      }
      let minD = Infinity;
      for (let i = 0; i < count; i++) {
        const p = points[i];
        _pr.subVectors(p, ctr);
        const d0 = _pr.dot(n); if (d0 < -D) continue;     // far side of the plane
        _pr.add(c);
        if (Math.abs(_pr.dot(_pa)) > hw || Math.abs(_pr.dot(_pb)) > hh) continue;
        const d = d0 + cn; if (d < minD) minD = d;
      }
      if (minD < M) { c.addScaledVector(n, M - minD + 1e-6); moved = true; }
    }
    if (!moved) break;
  }
  return c;
}

export { POSE_NAMES, ZONE_NAMES };
