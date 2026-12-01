// anim.js — procedural zombie animation on top of skeleton.js. Pure logic: no three.js, no DOM, no per-frame allocation.
// One call per zombie per (LOD) frame writes a full skeleton pose: root, model-space bone deltas, foot/hand IK, look-at.
// Tunables: zombies/data/zombieAnim.js (GAITS, MOTION, LOOK, ATTACKS, ATTACK_KEYS, BASH, CLIMB, REACT, SEV).
//
// API
//   createAnimState(seed) -> st           per-zombie state (seeded variation: stride, phase, posture, arm carriage, limp side)
//   createAnimInput() -> inp              one reusable input object (fill its fields every call; defaults below)
//   animate(st, rig, pose, inp, dt)       advance by dt seconds (any dt up to MOTION.maxDt; LOD callers pass the
//                                         accumulated time) and write `pose`. On return fk() has run: pose.wp/wq/sq/ws are
//                                         valid, so call SK.skin(rig, pose, mats, slot * 288) and rayZones as usual.
//                                         pose.pwp holds the previous frame's points (for SK.ragdollStart hand-over).
//   hitReact(st, zone, dx,dy,dz, power, px,py,pz)   additive physical flinch from a hit: zone = SK.ZONE.*, (dx,dy,dz)
//                                         bullet direction (world, any length), power = weapon power (rifle ~1), hit point
//                                         (world; used for twist). Big hits stagger (root pushed, recovery steps), leg hits
//                                         buckle the knee, a hit in the wind-up interrupts the attack.
//   resetAnim(st)                         forget feet / attack state (call when a pool slot is re-used; first animate re-plants)
//   footPoint(rig, pose, foot, kind, out, o)   world point of foot 0 (L) / 1 (R): kind 0 ankle, 1 heel, 2 ball (sole)
//   EV, MODE, GAIT                        constants (below)
//
// INPUT (createAnimInput):
//   mode   'idle'|'walk'|'bash'|'climb'|'attack'|'stagger'|'crawl'|'frozen'   ('frozen': pose untouched, e.g. ice)
//   gait   'shamble'|'limp'|'jog'|'sprint'|'crawl'      locomotion set (crawl is forced by a severed shin or inp.crawl)
//   x, y, z        desired root position (world, feet level; y is the floor under the zombie)
//   facing         desired yaw (rad; 0 faces +Z, positive turns towards +X). Turn rate limited, feet step to follow.
//   lookX/Y/Z, look   gaze target (player head) and attention weight 0..1 (0: no look-at)
//   attack ('swipe'|'lunge'|'grab'|'bite'), attackHold (grab keeps holding while true)
//   plankL, plankR (Float32Array 3), planks (0..2)      barricade grip points for mode 'bash' (0: pound the opening)
//   sillX, sillZ (window centre on the wall plane), sillNX, sillNZ (unit normal INTO the room), sillY (sill top height),
//   sillDepth (wall thickness), sillHalfWidth, climb (0..1 progress for mode 'climb')
//   floorY         floor height (ground function = floorY, or sillY on the sill box when a sill is set: sillDepth > 0)
//   crawl          force crawling (downed)
//   severed        SEV bitmask (data/zombieAnim.js): sets pose.s, armless poses, shin -> crawl
//   lod            0 full, 1 no twitches / idle arm IK, 2 also no foot roll
//
// OUTPUT (fields of st, valid after animate):
//   events         EV bitmask of what happened during this call (several phases can pass in one long LOD dt; act on
//                  EV.STRIKE once to apply attack damage, EV.WRENCH to damage a plank, EV.FOOT_* for footstep audio)
//   strikeActive   true while the attack's damage window is open (grab: also while holding)
//   attackPhase    0 none, 1 windup, 2 strike, 3 hold, 4 recover;  attackT seconds into the phase
//   crawling       true when the crawl posture is active (or becoming active)
//   stagger        0..1 how far the root is currently displaced by a stagger (AI may pause while > 0.3)
//   rootX, rootZ   visual root (input position + stagger / lunge offsets, or the climb path)
//   speedMul       per-instance speed variation the AI may multiply its speed by (0.9..1.1)
//   contact[4]     per effector (footL, footR, handL, handR): 0 air, 1 heel pivot, 2 flat, 3 toe pivot
//
// CLIMB key table (progress p): hands reach the sill 0.02-0.18 and hold until 0.5; lead (left) foot steps onto the sill
// 0.28-0.45 and off to the inside floor 0.7-0.85; trail foot onto the sill 0.45-0.6, inside 0.78-0.95; root goes from
// CLIMB.standOff outside to CLIMB.landIn inside. When p reaches 1 the AI should put its position at (st.rootX, st.rootZ).
//
// MODEL Gait phase advances with the distance the root actually moved (phase += distance / stride), so stance feet stay
// planted where they landed (world-fixed) and two-bone IK solves the legs each frame; the swing foot arcs to a footfall
// predicted from the smoothed velocity. The pelvis is lowered just enough that planted feet stay reachable (that drop
// plus a small explicit bob is the walking bob). Standing still, a foot that drifts too far from its home under the hip
// (turning in place, stagger) takes a balance step. Heel strike pivots on the heel, toe-off pivots on the ball.
// Everything else (posture, arm carriage, attack envelopes, reactions) is smoothed or spring-driven, so mode changes are
// continuous. Springs are integrated implicitly in sub-steps: stable at any dt.

import * as SK from './skeleton.js?v=3';
import { GAITS, MOTION, LOOK, ATTACKS, ATTACK_KEYS, BASH, CLIMB, REACT, SEV } from '../data/zombieAnim.js?v=3';

const B = SK.BONE;
const TAU = Math.PI * 2;

export const MODE = { IDLE: 0, WALK: 1, BASH: 2, CLIMB: 3, ATTACK: 4, STAGGER: 5, CRAWL: 6, FROZEN: 7 };
export const GAIT = { SHAMBLE: 0, LIMP: 1, JOG: 2, SPRINT: 3, CRAWL: 4 };
export const EV = {
  FOOT_L: 1, FOOT_R: 2, HAND_L: 4, HAND_R: 8,
  WINDUP: 16, STRIKE: 32, RECOVER: 64, ATTACK_END: 128, INTERRUPT: 256,
  WRENCH: 512, GRIP: 1024, STAGGER: 2048,
};
const ATK = { NONE: 0, WINDUP: 1, STRIKE: 2, HOLD: 3, RECOVER: 4 };
const AKIND = { swipe: 0, lunge: 1, grab: 2, bite: 3 };

function modeIndex(m) {
  if (m === 'walk') return 1; if (m === 'idle') return 0; if (m === 'attack') return 4; if (m === 'bash') return 2;
  if (m === 'climb') return 3; if (m === 'stagger') return 5; if (m === 'crawl') return 6; if (m === 'frozen') return 7;
  return 1;
}
function gaitIndex(g) {
  if (g === 'shamble') return 0; if (g === 'jog') return 2; if (g === 'limp') return 1; if (g === 'sprint') return 3;
  if (g === 'crawl') return 4; return 0;
}
function attackIndex(a) { if (a === 'lunge') return 1; if (a === 'grab') return 2; if (a === 'bite') return 3; return 0; }

const GLIST = [GAITS.shamble, GAITS.limp, GAITS.jog, GAITS.sprint, GAITS.crawl];
const ALIST = [ATTACKS.swipe, ATTACKS.lunge, ATTACKS.grab, ATTACKS.bite];

// ---------------------------------------------------------------------------------- attack key channels
// 0 spinePitch 1 spineYaw 2 chestPitch 3 chestYaw 4 jaw 5 lungeFwd 6 crouch 7 headPitch
// 8 armWL 9 armPitchL 10 armYawL 11 armRollL 12 elbowL 13 armWR 14 armPitchR 15 armYawR 16 armRollR 17 elbowR 18 grabW
const NAO = 19;
const AO_NAMES = ['spinePitch', 'spineYaw', 'chestPitch', 'chestYaw', 'jaw', 'lungeFwd', 'crouch', 'headPitch',
  'armWL', 'armPitchL', 'armYawL', 'armRollL', 'elbowL', 'armWR', 'armPitchR', 'armYawR', 'armRollR', 'elbowR', 'grabW'];
// keys[kind][0 = windup, 1 = strike][mirrored 0/1] -> Float64Array(NAO), built once at load
const KEYS = [];
{
  const MIRROR_NEG = [1, 3, 10, 11, 15, 16]; // yaw / roll channels change sign when mirrored
  const names = ['swipe', 'lunge', 'grab', 'bite'];
  for (let k = 0; k < 4; k++) {
    const per = [];
    for (let ph = 0; ph < 2; ph++) {
      const src = ATTACK_KEYS[names[k]][ph ? 'strike' : 'windup'];
      const a = new Float64Array(NAO);
      for (let c = 0; c < NAO; c++) a[c] = src[AO_NAMES[c]] || 0;
      const m = new Float64Array(NAO);
      m.set(a);
      for (let c = 8; c < 13; c++) { m[c] = a[c + 5]; m[c + 5] = a[c]; }
      for (let i = 0; i < MIRROR_NEG.length; i++) m[MIRROR_NEG[i]] = -m[MIRROR_NEG[i]];
      per.push([a, m]);
    }
    KEYS.push(per);
  }
}

// ---------------------------------------------------------------------------------- posture channels (smoothed)
// 0 crouch 1 lean 2 chestLean 3 neck 4 armSwing 5 armOut 6 sway 7 pelvisRoll 8 pelvisYaw 9 bob 10 width 11 toeOut
// 12 heelStrike 13 toeOff 14 armRaiseL 15 armRaiseR 16 elbowL 17 elbowR 18 crawlW 19 legW 20 bashW 21 climbW
// 22 lookW 23 handFwd 24 stepScale
const NCH = 25;
const C_CRAWL = 18, C_LEG = 19, C_BASH = 20, C_CLIMB = 21, C_LOOK = 22;

// reaction spring channels: 0 spinePitch 1 spineRoll 2 spineYaw 3 chestPitch 4 chestRoll 5 headPitch 6 headRoll
// 7 headYaw 8 shoulderL 9 shoulderR 10 buckle (m) 11 buckleRoll 12 offX 13 offZ (m, world)
const NR = 14;
const RK = new Float64Array(NR), RC = new Float64Array(NR);
{
  const set = (i, p) => { RK[i] = p.k; RC[i] = p.c; };
  set(0, REACT.spine); set(1, REACT.spine); set(2, REACT.spine); set(3, REACT.chest); set(4, REACT.chest);
  set(5, REACT.head); set(6, REACT.head); set(7, REACT.head); set(8, REACT.shoulder); set(9, REACT.shoulder);
  set(10, REACT.buckle); set(11, REACT.buckle);
  RK[12] = RK[13] = REACT.staggerK; RC[12] = RC[13] = REACT.staggerC;
}

// ---------------------------------------------------------------------------------- state
export function createAnimState(seed = 1) {
  const st = {
    seed: seed >>> 0, rng: (seed * 2654435761) >>> 0 || 1,
    init: false,
    time: 0.5, phi: 0.5, yaw: 0.5, rootX: 0.5, rootZ: 0.5, rootY: 0.5, prevX: 0.5, prevZ: 0.5,
    velX: 0.5, stride: 0.5, velZ: 0.5, speed: 0.5,
    // variation
    speedMul: 1.5, strideMul: 1.5, leanOff: 0.5, headTilt: 0.5, armT: new Float64Array(2), elbowT: new Float64Array(2),
    limpLeft: false, leftHanded: false, breathMul: 1.5, ph: new Float64Array(8),
    // posture
    ch: new Float64Array(NCH), tgt: new Float64Array(NCH),
    // reactions
    rx: new Float64Array(NR), rv: new Float64Array(NR),
    // effectors 0 footL 1 footR 2 handL 3 handR
    planted: new Uint8Array(4), timed: new Uint8Array(4), contact: new Uint8Array(4), plantId: new Uint32Array(4),
    plant: new Float64Array(12), plantYaw: new Float64Array(4),
    from: new Float64Array(12), fromYaw: new Float64Array(4), fromPitch: new Float64Array(4),
    to: new Float64Array(12), toOk: new Uint8Array(4), u: new Float64Array(4), sp: new Float64Array(4), landPitch: new Float64Array(4),
    out: new Float64Array(12), outYaw: new Float64Array(4), outPitch: new Float64Array(4),
    needDrop: new Float64Array(2), legQ: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1]), handsLive: false, feetStale: false,
    // look
    look: new Float64Array(3), twT: 0.5, twY: 0.5, twP: 0.5,
    // attack
    attackPhase: 0, attackKind: 0, attackT: 0.5, attackGap: 0.5, attackMir: false,
    ao: new Float64Array(NAO), aoSnap: new Float64Array(NAO), strikeActive: false,
    // bash / climb
    bashT: 0.5, climbing: false, climbEntry: new Float64Array(12), climbP: 0.5,
    // outputs
    fMode: 0, fGi: 0, fLod: 0, fDrag: -1, fCrawl: false, fClimb: false, fArmless: false, fArmL: true, fArmR: true,
    attackU: 0.5,
    events: 0, pend: 0, ht: new Float64Array(4), crawling: false, stagger: 0.5, mode: 0,
  };
  resetAnim(st);
  return st;
}

function rnd(st) { // mulberry32 on an integer field: no allocation
  let t = (st.rng = (st.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function resetAnim(st) {
  st.rng = (st.seed * 2654435761) >>> 0 || 1;
  st.init = false;
  st.time = rnd(st) * 100; st.phi = rnd(st);
  st.speedMul = 0.9 + 0.2 * rnd(st); st.strideMul = 0.9 + 0.2 * rnd(st);
  st.leanOff = (rnd(st) - 0.5) * 0.16; st.headTilt = (rnd(st) - 0.5) * 0.3;
  st.armT[0] = rnd(st); st.armT[1] = rnd(st); st.elbowT[0] = rnd(st); st.elbowT[1] = rnd(st);
  st.limpLeft = rnd(st) < 0.5; st.leftHanded = rnd(st) < 0.3; st.breathMul = 0.8 + 0.4 * rnd(st);
  for (let i = 0; i < 8; i++) st.ph[i] = rnd(st) * TAU;
  st.velX = 0; st.velZ = 0; st.speed = 0;
  st.rx.fill(0); st.rv.fill(0); st.ch.fill(0);
  st.planted.fill(1); st.timed.fill(0); st.contact.fill(2); st.u.fill(0); st.sp.fill(1);
  st.needDrop[0] = st.needDrop[1] = 0; st.handsLive = false; st.feetStale = false;
  st.twT = 1 + rnd(st); st.twY = 0; st.twP = 0;
  st.attackPhase = 0; st.attackT = 0; st.attackGap = 0; st.ao.fill(0); st.strikeActive = false;
  st.bashT = rnd(st) * BASH.cycle; st.climbing = false; st.climbP = 0;
  st.events = 0; st.pend = 0; st.crawling = false; st.stagger = 0; st.mode = 0;
}

export function createAnimInput() {
  return {
    mode: 'walk', gait: 'shamble', x: 0, y: 0, z: 0, facing: 0,
    lookX: 0, lookY: 1.6, lookZ: 3, look: 1,
    attack: 'swipe', attackHold: false,
    plankL: new Float32Array(3), plankR: new Float32Array(3), planks: 0,
    sillX: 0, sillZ: 0, sillNX: 0, sillNZ: 1, sillY: 0.9, sillDepth: 0, sillHalfWidth: 0.5, climb: 0,
    floorY: 0, crawl: false, severed: 0, lod: 0,
  };
}

// ---------------------------------------------------------------------------------- small maths (typed scratch)
// Numbers travel to helpers through typed scratch (EA angles, NA other arguments, R results): a computed double passed
// to or returned from a function the JIT does not inline is boxed on the heap (see skeleton.js GARBAGE).
const EA = new Float64Array(3);
const NA = new Float64Array(8);
const R = new Float64Array(2);
const Q = new Float64Array(16); // quaternion scratch
// per-frame scalars shared by the animate() stages (one zombie at a time)
const F = new Float64Array(32);
const DT = 0, SC = 1, TT = 2, CRAWLW = 3, LEGW = 4, BASHW = 5, CLIMBW = 6, CLIMBLIFT = 7, MOVEF = 8, DPHI = 9,
  SWL = 10, SWR = 11, STL = 12, STR = 13, OFFR = 14, CR = 15, CYC = 16, SY = 17, CY = 18, PULL = 19, GRIP = 20;
const W = new Float64Array(16); // misc scratch
const IKV = new Float64Array(6);
const SAVE = new Float64Array(12);
const LOOKV = new Float64Array(3);

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
function wrapPi(a) { a %= TAU; if (a > Math.PI) a -= TAU; else if (a < -Math.PI) a += TAU; return a; }

// Q[o..o+3] = Ry(yaw) * Rx(pitch) * Rz(roll)
function eulerQ(o) {
  const pitch = EA[0], yaw = EA[1], roll = EA[2];
  const c1 = Math.cos(pitch / 2), c2 = Math.cos(yaw / 2), c3 = Math.cos(roll / 2);
  const s1 = Math.sin(pitch / 2), s2 = Math.sin(yaw / 2), s3 = Math.sin(roll / 2);
  Q[o] = s1 * c2 * c3 + c1 * s2 * s3; Q[o + 1] = c1 * s2 * c3 - s1 * c2 * s3;
  Q[o + 2] = c1 * c2 * s3 - s1 * s2 * c3; Q[o + 3] = c1 * c2 * c3 + s1 * s2 * s3;
}
// A[a] = conj?(A[a]) * B[b] -> O[o]
function qmul(A, a, B, b, O, o, conjA) {
  const s = conjA ? -1 : 1;
  const ax = A[a] * s, ay = A[a + 1] * s, az = A[a + 2] * s, aw = A[a + 3], bx = B[b], by = B[b + 1], bz = B[b + 2], bw = B[b + 3];
  O[o] = aw * bx + ax * bw + ay * bz - az * by;
  O[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  O[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  O[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
// q (pose array) at bone i := nlerp(S[s], q_i, w)   (w = weight of the current q_i)
function blendQ(q, i, S, s) {
  const o = i * 4, w = NA[7];
  const d = S[s] * q[o] + S[s + 1] * q[o + 1] + S[s + 2] * q[o + 2] + S[s + 3] * q[o + 3];
  const k = d < 0 ? -(1 - w) : 1 - w;
  const x = S[s] * k + q[o] * w, y = S[s + 1] * k + q[o + 1] * w, z = S[s + 2] * k + q[o + 2] * w, ww = S[s + 3] * k + q[o + 3] * w;
  const n = 1 / Math.sqrt(x * x + y * y + z * z + ww * ww);
  q[o] = x * n; q[o + 1] = y * n; q[o + 2] = z * n; q[o + 3] = ww * n;
}
function setE(pose, bone) {
  eulerQ(0);
  const o = bone * 4, q = pose.q;
  q[o] = Q[0]; q[o + 1] = Q[1]; q[o + 2] = Q[2]; q[o + 3] = Q[3];
}
// post-multiply bone's local delta by an Euler rotation
function addE(pose, bone) {
  eulerQ(0);
  qmul(pose.q, bone * 4, Q, 0, pose.q, bone * 4, false);
}

// ---------------------------------------------------------------------------------- ground
// ground height at (NA[5], NA[6]) -> R[0]
function groundY(inp) {
  const x = NA[5], z = NA[6];
  R[0] = inp.floorY;
  if (inp.sillDepth > 0) {
    const dx = x - inp.sillX, dz = z - inp.sillZ;
    const d = dx * inp.sillNX + dz * inp.sillNZ, lat = dx * inp.sillNZ - dz * inp.sillNX;
    if (d > -inp.sillDepth * 0.5 && d < inp.sillDepth * 0.5 && lat > -inp.sillHalfWidth && lat < inp.sillHalfWidth) R[0] = inp.sillY;
  }
}

// ---------------------------------------------------------------------------------- foot geometry
// Ankle position for a foot whose flat (pitch 0) ankle is plant P (W[0..2]) with yaw y and roll pitch a (toe up > 0):
// heel pivot when a > 0, ball pivot when a < 0. Result in W[3..5].
function rolledAnkle() {
  const sc = F[SC], yaw = NA[0], a = NA[1];
  const fx = Math.sin(yaw), fz = Math.cos(yaw), ah = MOTION.ankleHeight * sc;
  let pf, pu; // pivot relative to the flat ankle, along forward / up
  if (a > 0) { pf = -MOTION.heelBack * sc; pu = -ah; } else { pf = 0.13 * sc; pu = -ah; }
  const vf = -pf, vu = -pu; // ankle relative to the pivot
  const ca = Math.cos(a), sa = Math.sin(a);
  const rf = vf * ca - vu * sa, ru = vf * sa + vu * ca;
  W[3] = W[0] + fx * (pf + rf); W[4] = W[1] + pu + ru; W[5] = W[2] + fz * (pf + rf);
}
// how far the ankle must stay above the ground at foot pitch a (toe tip and heel both above the floor)
// -> R[1], for foot pitch NA[1]
function clearance() {
  const a = NA[1], ca = Math.cos(a), sa = Math.sin(a);
  const toe = -(0.165 * sa - 0.065 * ca), heel = -(-MOTION.heelBack * sa - MOTION.ankleHeight * ca);
  R[1] = Math.max(toe, heel, 0.03) * F[SC];
}

/** World point of a foot from the last fk(): foot 0 = left, 1 = right; kind 0 ankle, 1 heel, 2 ball. Writes out[o..o+2]. */
export function footPoint(rig, pose, foot, kind, out, o = 0) {
  const b = foot ? B.FOOT_R : B.FOOT_L, b3 = b * 3, b4 = b * 4, sq = pose.sq, s = pose.ws[b] * rig.scale;
  let lx = 0, ly = 0, lz = 0;
  if (kind === 1) { ly = -MOTION.ankleHeight * s; lz = -MOTION.heelBack * s; } else if (kind === 2) { ly = -MOTION.ankleHeight * s; lz = 0.13 * s; }
  const qx = sq[b4], qy = sq[b4 + 1], qz = sq[b4 + 2], qw = sq[b4 + 3];
  const tx = 2 * (qy * lz - qz * ly), ty = 2 * (qz * lx - qx * lz), tz = 2 * (qx * ly - qy * lx);
  out[o] = pose.wp[b3] + lx + qw * tx + (qy * tz - qz * ty);
  out[o + 1] = pose.wp[b3 + 1] + ly + qw * ty + (qz * tx - qx * tz);
  out[o + 2] = pose.wp[b3 + 2] + lz + qw * tz + (qx * ty - qy * tx);
}

// ---------------------------------------------------------------------------------- reactions
/** Physical flinch from a hit (see header). Safe to call any time, any number of times per frame. */
export function hitReact(st, zone, dx, dy, dz, power, px = NaN, py = 0, pz = 0) {
  if (!(power > 0)) return;
  const n = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= n; dy /= n; dz /= n;
  const sy = Math.sin(st.yaw), cy = Math.cos(st.yaw);
  const fz = dx * sy + dz * cy;     // along facing (+ pushes forward)
  const fx = dx * cy - dz * sy;     // towards the zombie's left
  let lat = 0;                      // hit point left (+) / right (-) of the body centre line, -1..1
  if (px === px) lat = clamp(((px - st.rootX) * cy - (pz - st.rootZ) * sy) / 0.2, -1, 1);
  const v = st.rv, p = power;
  const gS = REACT.spine.gain * p, gC = REACT.chest.gain * p, gH = REACT.head.gain * p, gA = REACT.shoulder.gain * p;
  if (zone === 0) { // head: snaps away, spine follows a little
    v[5] += gH * fz; v[6] -= gH * fx * 0.6; v[7] += gH * 0.5 * -fz * lat;
    v[0] += gS * 0.4 * fz; v[3] += gC * 0.3 * fz;
  } else if (zone === 1) { // torso: fold around the hit, twist by the side it landed on
    v[0] += gS * fz; v[1] -= gS * fx * 0.8; v[2] += gS * 1.4 * -fz * lat;
    v[3] += gC * fz * 0.8; v[4] -= gC * fx * 0.6;
    v[5] -= gH * 0.12 * fz; // head whips the other way (lags)
  } else if (zone === 2 || zone === 3) { // arm: shoulder yanked back, torso twists that side
    const s = zone === 2 ? 1 : -1;
    v[zone === 2 ? 8 : 9] += gA * -fz;
    v[2] += gS * 1.2 * -fz * s; v[4] -= gC * 0.3 * fx;
  } else { // leg: knee buckles, hips drop that side
    const s = zone === 4 ? 1 : -1;
    v[10] += REACT.buckle.gain * p;
    v[11] -= REACT.buckle.gain * 0.8 * p * s;
    v[0] += gS * 0.35; // folds forward over the leg
  }
  if (p >= REACT.staggerPower) {
    const hl = Math.sqrt(dx * dx + dz * dz) || 1, k = REACT.staggerGain * (p - REACT.staggerPower + 0.25);
    v[12] += dx / hl * k; v[13] += dz / hl * k;
    v[0] += gS * 0.5 * fz;
    st.pend |= EV.STAGGER;
  }
  // interrupt an attack in its wind-up
  if (st.attackPhase === ATK.WINDUP && p >= ALIST[st.attackKind].interruptPower) {
    st.aoSnap.set(st.ao);
    st.attackPhase = ATK.RECOVER; st.attackT = 0; st.strikeActive = false;
    st.pend |= EV.INTERRUPT | EV.RECOVER;
    st.attackGap = ALIST[st.attackKind].repeat + 0.4;
  }
}

function stepReactions(st) {
  const dt = F[DT], x = st.rx, v = st.rv, h = REACT.substep, maxA = REACT.maxAngle;
  let left = dt;
  while (left > 1e-9) {
    const s = left > h ? h : left;
    left -= s;
    for (let i = 0; i < NR; i++) { // implicit Euler: unconditionally stable
      const k = RK[i], c = RC[i];
      const nv = (v[i] - s * k * x[i]) / (1 + s * c + s * s * k);
      v[i] = nv; x[i] += s * nv;
    }
  }
  for (let i = 0; i < 12; i++) if (x[i] > maxA) { x[i] = maxA; if (v[i] > 0) v[i] = 0; } else if (x[i] < -maxA) { x[i] = -maxA; if (v[i] < 0) v[i] = 0; }
  if (x[10] < -0.05) { x[10] = -0.05; if (v[10] < 0) v[10] = 0; }
  const d = Math.sqrt(x[12] * x[12] + x[13] * x[13]), mx = REACT.staggerMax;
  if (d > mx) { x[12] *= mx / d; x[13] *= mx / d; }
  st.stagger = clamp(d / (mx * 0.5), 0, 1);
}

// ---------------------------------------------------------------------------------- attack timeline
function attackDur(a, phase) {
  if (phase === ATK.WINDUP) return a.windup; if (phase === ATK.STRIKE) return a.strike;
  if (phase === ATK.HOLD) return a.hold || 0; return a.recover;
}

function stepAttack(st, inp) {
  const mode = st.fMode, dt = F[DT], armless = st.fArmless;
  let left = dt;
  if (st.attackPhase === ATK.NONE) {
    st.attackGap -= dt;
    if (mode !== MODE.ATTACK || st.attackGap > 0) { st.strikeActive = false; return; }
    let k = attackIndex(inp.attack);
    if (armless) k = 3;
    st.attackKind = k;
    const sev = inp.severed | 0;
    // swing with the hand that is still there
    const rGone = (sev & (SEV.ARM_R | SEV.FOREARM_R)) !== 0, lGone = (sev & (SEV.ARM_L | SEV.FOREARM_L)) !== 0;
    st.attackMir = rGone ? true : lGone ? false : st.leftHanded;
    st.attackPhase = ATK.WINDUP; st.attackT = 0;
    st.events |= EV.WINDUP;
    left = dt;
  }
  const a = ALIST[st.attackKind];
  // leaving attack mode during the wind-up cancels the attack (no strike)
  if (mode !== MODE.ATTACK && st.attackPhase === ATK.WINDUP) {
    st.aoSnap.set(st.ao); st.attackPhase = ATK.RECOVER; st.attackT = 0; st.events |= EV.INTERRUPT | EV.RECOVER;
  }
  while (left > 0 && st.attackPhase !== ATK.NONE) {
    if (st.attackPhase === ATK.HOLD && !(inp.attackHold && mode === MODE.ATTACK)) {
      st.attackU = 1; attackPose(st, ATK.STRIKE); st.aoSnap.set(st.ao); st.attackPhase = ATK.RECOVER; st.attackT = 0; st.events |= EV.RECOVER;
    }
    const dur = attackDur(a, st.attackPhase);
    const rem = dur - st.attackT;
    if (left < rem) { st.attackT += left; left = 0; break; }
    left -= rem > 0 ? rem : 0;
    // phase end
    if (st.attackPhase === ATK.WINDUP) {
      st.attackPhase = ATK.STRIKE; st.events |= EV.STRIKE;
    } else if (st.attackPhase === ATK.STRIKE) {
      if (st.attackKind === 2 && inp.attackHold && mode === MODE.ATTACK) st.attackPhase = ATK.HOLD;
      else { st.attackU = 1; attackPose(st, ATK.STRIKE); st.aoSnap.set(st.ao); st.attackPhase = ATK.RECOVER; st.events |= EV.RECOVER; }
    } else if (st.attackPhase === ATK.HOLD) {
      st.attackU = 1; attackPose(st, ATK.STRIKE); st.aoSnap.set(st.ao); st.attackPhase = ATK.RECOVER; st.events |= EV.RECOVER;
    } else {
      st.attackPhase = ATK.NONE; st.events |= EV.ATTACK_END; st.attackGap = a.repeat;
      st.ao.fill(0);
      break;
    }
    st.attackT = 0;
  }
  if (st.attackPhase === ATK.HOLD && !(inp.attackHold && mode === MODE.ATTACK)) {
    st.attackU = 1; attackPose(st, ATK.STRIKE); st.aoSnap.set(st.ao); st.attackPhase = ATK.RECOVER; st.attackT = 0; st.events |= EV.RECOVER;
  }
  st.strikeActive = st.attackPhase === ATK.STRIKE || st.attackPhase === ATK.HOLD;
}

// write the attack offsets for (phase, normalised time u) into st.ao
function attackPose(st, phase) {
  const u = st.attackU, ao = st.ao, m = st.attackMir ? 1 : 0, K = KEYS[st.attackKind], w = K[0][m], s = K[1][m];
  if (phase === ATK.WINDUP) {
    const e = sstep(0, 1, u);
    for (let c = 0; c < NAO; c++) ao[c] = w[c] * e;
    // arm angles themselves are absolute (blended by their weight): hold the key values, ramp the weights
    for (let c = 9; c < 13; c++) { ao[c] = w[c]; ao[c + 5] = w[c + 5]; }
  } else if (phase === ATK.STRIKE || phase === ATK.HOLD) {
    const t = phase === ATK.HOLD ? 1 : u, e = Math.sin(t * Math.PI / 2); // snap out of the wind-up, ease into the end
    for (let c = 0; c < NAO; c++) ao[c] = w[c] + (s[c] - w[c]) * e;
  } else if (phase === ATK.RECOVER) {
    const e = 1 - sstep(0, 1, u), sn = st.aoSnap;
    for (let c = 0; c < NAO; c++) ao[c] = sn[c] * e;
    for (let c = 9; c < 13; c++) { ao[c] = sn[c]; ao[c + 5] = sn[c + 5]; }
  } else ao.fill(0);
}

// ---------------------------------------------------------------------------------- effectors
function liftEffector(st, f, timed) {
  const f3 = f * 3;
  st.planted[f] = 0; st.timed[f] = timed ? 1 : 0; st.u[f] = 0;
  st.from[f3] = st.out[f3]; st.from[f3 + 1] = st.out[f3 + 1]; st.from[f3 + 2] = st.out[f3 + 2];
  st.fromYaw[f] = st.outYaw[f]; st.fromPitch[f] = st.outPitch[f];
  st.contact[f] = 0; st.toOk[f] = 0;
}
// plant effector f at (NA[2], NA[3], NA[4]) with yaw NA[0]
function plantAt(st, f) {
  const f3 = f * 3, x = NA[2], y = NA[3], z = NA[4], yaw = NA[0];
  st.plant[f3] = x; st.plant[f3 + 1] = y; st.plant[f3 + 2] = z; st.plantYaw[f] = yaw;
  st.out[f3] = x; st.out[f3 + 1] = y; st.out[f3 + 2] = z; st.outYaw[f] = yaw; st.outPitch[f] = 0;
  st.planted[f] = 1; st.timed[f] = 0; st.u[f] = 0; st.sp[f] = 0.3; st.landPitch[f] = 0; st.contact[f] = 2;
  st.plantId[f]++;
}

// home of effector f (feet under the hips, hands ahead of the shoulders when crawling) -> W[8..10]
function homeOf(st, f, inp) {
  const sc = F[SC], sy = Math.sin(st.yaw), cy = Math.cos(st.yaw), ch = st.ch;
  const side = (f & 1) ? -1 : 1, hand = f >= 2;
  const half = (hand ? GAITS.crawl.width : ch[10]) * 0.5 * sc * side;
  const fwd = hand ? ch[23] * sc : 0;
  W[8] = st.rootX + sy * fwd + cy * half; W[10] = st.rootZ + cy * fwd - sy * half;
  NA[5] = W[8]; NA[6] = W[10]; groundY(inp);
  W[9] = R[0] + (hand ? GAITS.crawl.wristHeight : MOTION.ankleHeight) * sc;
}

function gaitStep(st, inp, a0, dragF) {
  const sc = F[SC], dt = F[DT], dphi = F[DPHI], swingL = F[SWL], swingR = F[SWR], stepL = F[STL], stepR = F[STR];
  const offR = F[OFFR], moveF = F[MOVEF], lod = st.fLod, g = GLIST[st.fGi];
  const ch = st.ch, idle = st.speed < MOTION.idleSpeed;
  const hands = a0 === 2;
  // lifts: phase crossings while moving, balance steps while standing, emergency steps when out of reach
  for (let k = 0; k < 2; k++) {
    const f = a0 + k, o = k ? offR : 0, other = a0 + 1 - k;
    if (!st.planted[f]) continue;
    let lp = st.phi - dphi - o; lp -= Math.floor(lp);
    const crossing = !idle && lp + dphi >= 1;
    let must = false;
    if (!hands && st.needDrop[k] > MOTION.maxDrop * 0.85 * sc) must = true;
    homeOf(st, f, inp);
    const f3 = f * 3, ddx = st.plant[f3] - W[8], ddz = st.plant[f3 + 2] - W[10];
    const dev = Math.sqrt(ddx * ddx + ddz * ddz), dyaw = Math.abs(wrapPi(st.plantYaw[f] - st.yaw - (hands ? 0 : (k ? -1 : 1) * ch[11])));
    const unbalanced = idle && (dev > g.turnSteps * sc || dyaw > 0.45);
    // moving: a foot left further behind than its stance should take it (start-up, sudden speed change) steps now
    if (!idle && st.speed > 1e-6) {
      const behind = -(ddx * st.velX + ddz * st.velZ) / st.speed, sw = k ? swingR : swingL;
      if (behind > st.stride * (1 - sw) * 0.62) must = true;
    }
    if (crossing || ((unbalanced || must) && st.planted[other])) liftEffector(st, f, idle); // balance steps are timed, steps while moving follow the phase
  }
  for (let k = 0; k < 2; k++) effectorStep(st, inp, a0, k, dragF);
}

// stance roll or swing arc of effector a0 + k (split from gaitStep so the small helpers stay inlined)
function effectorStep(st, inp, a0, k, dragF) {
  const sc = F[SC], dt = F[DT], dphi = F[DPHI], swingL = F[SWL], swingR = F[SWR], stepL = F[STL], stepR = F[STR];
  const offR = F[OFFR], moveF = F[MOVEF], lod = st.fLod, ch = st.ch, idle = st.speed < MOTION.idleSpeed, hands = a0 === 2;
  {
    const f = a0 + k, f3 = f * 3;
    const sw = k ? swingR : swingL, lift = (k ? stepR : stepL) * sc * ch[24];
    if (st.planted[f]) {
      // stance: roll (heel strike decays, toe-off builds) - pivot positions stay world-fixed
      st.sp[f] += dphi / (1 - sw); st.ht[f] += dt;
      const sp = st.sp[f];
      let a = 0;
      if (!hands && lod < 2) {
        a = st.landPitch[f] * (1 - sstep(0, 0.22, Math.max(sp, st.ht[f] / 0.4)));
        a -= ch[13] * moveF * sstep(0.55, 1, sp);
      }
      W[0] = st.plant[f3]; W[1] = st.plant[f3 + 1]; W[2] = st.plant[f3 + 2];
      if (a !== 0) { NA[0] = st.plantYaw[f]; NA[1] = a; rolledAnkle(); } else { W[3] = W[0]; W[4] = W[1]; W[5] = W[2]; }
      st.out[f3] = W[3]; st.out[f3 + 1] = W[4]; st.out[f3 + 2] = W[5];
      st.outYaw[f] = st.plantYaw[f]; st.outPitch[f] = a;
      st.contact[f] = a > 1e-4 ? 1 : a < -1e-4 ? 3 : 2;
      return;
    }
    // advance the swing
    // phase-locked while walking: the swing aims to land at its scheduled phase (off + swing), so a foot that lifted
    // off-schedule (start-up, balance step) re-syncs within one step; a time floor only near standstill
    // phase left (before this frame's advance) until the scheduled landing; landing already passed: quick catch-up
    let remB = (k ? offR : 0) + sw - (st.phi - dphi); remB -= Math.floor(remB);
    if (remB > sw + 0.25) remB = 0.35 * sw; // (between sw and sw + 0.25: lifted a little early, take a longer swing)
    const u0 = st.u[f];
    let du = st.timed[f] ? dt / MOTION.idleStepTime : (1 - u0) * (dphi >= remB ? 1 : dphi / remB);
    const remP = remB > dphi ? remB - dphi : 0;
    const floor = dt / MOTION.maxSwingTime * (st.timed[f] ? 0 : 1 - moveF);
    if (du < floor) du = floor;
    st.u[f] = u0 + du;
    const u = st.u[f] < 1 ? st.u[f] : 1;
    // predicted footfall: home + velocity lead (where the root will be at mid-stance)
    homeOf(st, f, inp);
    let tx = W[8], tz = W[10];
    const lead = sstep(MOTION.idleSpeed, MOTION.idleSpeed * 3, st.speed);
    if (lead > 0 && !st.timed[f]) {
      const sp = st.speed > 1e-6 ? 1 / st.speed : 0, stride = st.stride;
      const rem = (remP + (1 - sw) * 0.5) * stride * lead;
      tx += st.velX * sp * rem; tz += st.velZ * sp * rem;
    }
    // the landing point moves at most this fast (a lunge or a sudden stop swings the velocity lead around: no foot pops)
    if (st.toOk[f]) {
      const ddx = tx - st.to[f3], ddz = tz - st.to[f3 + 2], dd = Math.sqrt(ddx * ddx + ddz * ddz), mx = (MOTION.retarget + 1.5 * st.speed) * sc * dt;
      if (dd > mx) { const kk = mx / dd; tx = st.to[f3] + ddx * kk; tz = st.to[f3 + 2] + ddz * kk; }
    }
    st.to[f3] = tx; st.to[f3 + 2] = tz; st.toOk[f] = 1;
    NA[5] = tx; NA[6] = tz; groundY(inp);
    const ty = R[0] + (hands ? GAITS.crawl.wristHeight : MOTION.ankleHeight) * sc;
    const side = k ? -1 : 1;
    const tyaw = st.yaw + (hands ? -side * 0.35 : side * ch[11]);
    const endPitch = hands || lod >= 2 ? 0 : (k === dragF ? 0 : ch[12] * moveF);
    if (u >= 1) {
      NA[0] = tyaw; NA[2] = tx; NA[3] = ty; NA[4] = tz; plantAt(st, f);
      st.landPitch[f] = endPitch; st.sp[f] = 0; st.ht[f] = 0;
      if (endPitch !== 0) { W[0] = tx; W[1] = ty; W[2] = tz; NA[0] = tyaw; NA[1] = endPitch; rolledAnkle(); st.out[f3] = W[3]; st.out[f3 + 1] = W[4]; st.out[f3 + 2] = W[5]; }
      st.outPitch[f] = endPitch; st.contact[f] = endPitch > 1e-4 ? 1 : 2;
      st.events |= f === 0 ? EV.FOOT_L : f === 1 ? EV.FOOT_R : f === 2 ? EV.HAND_L : EV.HAND_R;
      return;
    }
    // arc from the lift-off point to the (heel-strike) landing point
    W[0] = tx; W[1] = ty; W[2] = tz;
    if (endPitch !== 0) { NA[0] = tyaw; NA[1] = endPitch; rolledAnkle(); } else { W[3] = tx; W[4] = ty; W[5] = tz; }
    const e = sstep(0, 1, u), ep = sstep(0.2, 1, u);
    let pitch = st.fromPitch[f] + (endPitch - st.fromPitch[f]) * ep;
    if (k === dragF) pitch -= (GAITS.limp.dragToe || 0) * Math.sin(Math.PI * u);
    const fx = st.from[f3], fy = st.from[f3 + 1], fz = st.from[f3 + 2];
    let y = fy + (W[4] - fy) * e + lift * Math.sin(Math.PI * u);
    NA[5] = fx + (W[3] - fx) * e; NA[6] = fz + (W[5] - fz) * e; groundY(inp);
    NA[1] = pitch; clearance();
    const gy = R[0], cl = hands ? GAITS.crawl.wristHeight * sc : R[1];
    if (y < gy + cl) y = gy + cl;
    st.out[f3] = fx + (W[3] - fx) * e; st.out[f3 + 1] = y; st.out[f3 + 2] = fz + (W[5] - fz) * e;
    st.outYaw[f] = st.fromYaw[f] + wrapPi(tyaw - st.fromYaw[f]) * e;
    st.outPitch[f] = pitch;
  }
}


// ---------------------------------------------------------------------------------- climb script
// writes the scripted effector targets for progress p (see the key table in the header)
function climbScript(st, inp) {
  const sc = F[SC], p = st.climbP;
  // left of a body facing n: (cos yaw, -sin yaw) with yaw = atan2(nx, nz) => (nz, -nx)
  const nx = inp.sillNX, nz = inp.sillNZ, lx = nz, lz = -nx;
  const cx = inp.sillX, cz = inp.sillZ, sy = inp.sillY, d = inp.sillDepth, fl = inp.floorY;
  const ah = MOTION.ankleHeight * sc, wh = GAITS.crawl.wristHeight * sc;
  const E = st.climbEntry, out = st.out, yaw = Math.atan2(nx, nz);
  // hands (2, 3): grip on the outer half of the sill
  for (let k = 0; k < 2; k++) {
    const f = 2 + k, f3 = f * 3, side = k ? -1 : 1;
    const gx = cx - nx * (d * 0.25) + lx * CLIMB.gripSpread * side * sc, gz = cz - nz * (d * 0.25) + lz * CLIMB.gripSpread * side * sc;
    const u = sstep(0.02, 0.18, p);
    const e = u;
    out[f3] = lerp(E[f3], gx, e); out[f3 + 2] = lerp(E[f3 + 2], gz, e);
    out[f3 + 1] = lerp(E[f3 + 1], sy + wh, e) + 0.12 * sc * Math.sin(Math.PI * u);
    if (out[f3 + 1] < sy + wh && e > 0.5) out[f3 + 1] = sy + wh;
    st.outYaw[f] = yaw; st.outPitch[f] = 0; st.contact[f] = p >= 0.18 && p <= 0.5 ? 2 : 0;
  }
  // feet (0 lead, 1 trail)
  for (let k = 0; k < 2; k++) {
    const f = k, f3 = f * 3, side = k ? -1 : 1;
    const t0 = k ? 0.45 : 0.28, t1 = k ? 0.6 : 0.45, t2 = k ? 0.78 : 0.7, t3 = k ? 0.95 : 0.85;
    const sx = cx + lx * CLIMB.footSpread * side * sc + nx * (k ? 0.04 : -0.02) * d, sz = cz + lz * CLIMB.footSpread * side * sc + nz * (k ? 0.04 : -0.02) * d;
    const ix = cx + nx * CLIMB.landIn * sc + lx * 0.12 * side * sc, iz = cz + nz * CLIMB.landIn * sc + lz * 0.12 * side * sc;
    let x, y, z, c = 2;
    if (p < t0) { x = E[f3]; y = E[f3 + 1]; z = E[f3 + 2]; } else if (p < t1) {
      const u = (p - t0) / (t1 - t0), e = sstep(0, 1, u);
      x = lerp(E[f3], sx, e); z = lerp(E[f3 + 2], sz, e);
      y = lerp(E[f3 + 1], sy + ah, sstep(0, 0.55, u)) + 0.14 * sc * Math.sin(Math.PI * u); c = 0;
    } else if (p < t2) { x = sx; y = sy + ah; z = sz; } else if (p < t3) {
      const u = (p - t2) / (t3 - t2), e = sstep(0, 1, u);
      x = lerp(sx, ix, e); z = lerp(sz, iz, e);
      y = lerp(sy + ah, fl + ah, sstep(0.45, 1, u)) + 0.1 * sc * Math.sin(Math.PI * u); c = 0;
    } else { x = ix; y = fl + ah; z = iz; }
    out[f3] = x; out[f3 + 1] = y; out[f3 + 2] = z; st.outYaw[f] = yaw + side * 0.1; st.outPitch[f] = 0; st.contact[f] = c;
  }
}

// root of the climb path at progress p -> W[12..14] (x, hip lift (m), z)
function climbRoot(st, inp) {
  const sc = F[SC], p = st.climbP;
  const nx = inp.sillNX, nz = inp.sillNZ;
  let dd;
  if (p < 0.25) dd = lerp(-CLIMB.standOff, -CLIMB.standOff + 0.06, sstep(0, 0.25, p));
  else if (p < 0.8) dd = lerp(-CLIMB.standOff + 0.06, 0.12, sstep(0.25, 0.8, p));
  else dd = lerp(0.12, CLIMB.landIn, sstep(0.8, 1, p));
  W[12] = inp.sillX + nx * dd * sc; W[14] = inp.sillZ + nz * dd * sc;
  // hip lift relative to standing on the floor: crouch, rise onto the sill, drop in
  const onSill = inp.sillY - inp.floorY;
  let lift = -0.1 * sc * sstep(0, 0.2, p);
  lift += (onSill - 0.36 * sc) * sstep(0.3, 0.62, p) * (1 - sstep(0.72, 0.95, p)); // crouched on the sill
  lift += 0.1 * sc * sstep(0.85, 1, p);
  W[13] = lift;
}

// ---------------------------------------------------------------------------------- main
const SEV_BONES = [[SEV.FOREARM_L, B.FORE_ARM_L], [SEV.ARM_L, B.UPPER_ARM_L], [SEV.FOREARM_R, B.FORE_ARM_R], [SEV.ARM_R, B.UPPER_ARM_R],
  [SEV.SHIN_L, B.SHIN_L], [SEV.SHIN_R, B.SHIN_R], [SEV.HEAD, B.HEAD]];

export function animate(st, rig, pose, inp, dt) {
  if (!(dt >= 0)) dt = 0;
  if (dt > MOTION.maxDt) dt = MOTION.maxDt;
  st.events = st.pend; st.pend = 0;
  const mode = modeIndex(inp.mode);
  st.mode = mode;
  if (st.init) pose.pwp.set(pose.wp);
  if (mode === MODE.FROZEN && st.init) { st.strikeActive = false; return; }
  F[DT] = dt; F[SC] = rig.scale;
  st.time += dt; F[TT] = st.time;
  // (stages exchange numbers through F and st fields only: see the GARBAGE note at Q / F)
  stagePrep(st, pose, inp, mode);
  stepReactions(st);
  stepAttack(st, inp);
  stepBash(st);
  if (st.attackPhase !== ATK.NONE) {
    const a = ALIST[st.attackKind], dur = attackDur(a, st.attackPhase);
    st.attackU = dur > 0 ? st.attackT / dur : 1;
    attackPose(st, st.attackPhase);
  }
  bashShape(st);
  stagePosture(st, inp);
  stageRoot(st, inp);
  stageEffectors(st, pose, inp);
  stageFK(st, rig, pose, inp);
  SK.fk(rig, pose);
  stageLegs(st, rig, pose);
  stageArms(st, rig, pose, inp);
  SK.fk(rig, pose);
  stageOrient(st, pose);
  stageLook(st, rig, pose, inp);
  SK.fk(rig, pose);
  if (!st.init) { pose.pwp.set(pose.wp); st.init = true; }
}

// severed limbs, gait and mode decisions -> st.f* fields
function stagePrep(st, pose, inp, mode) {
  st.fMode = mode; st.fLod = inp.lod | 0;
  const sev = inp.severed | 0;
  for (let i = 0; i < 18; i++) pose.s[i] = 1;
  for (let i = 0; i < SEV_BONES.length; i++) if (sev & SEV_BONES[i][0]) pose.s[SEV_BONES[i][1]] = 0;
  const legless = (sev & (SEV.SHIN_L | SEV.SHIN_R)) !== 0;
  st.fArmL = !(sev & SEV.ARM_L); st.fArmR = !(sev & SEV.ARM_R);
  const handL = st.fArmL && !(sev & SEV.FOREARM_L), handR = st.fArmR && !(sev & SEV.FOREARM_R);
  st.fArmless = !handL && !handR;
  let gi = gaitIndex(inp.gait);
  const crawl = legless || inp.crawl || gi === GAIT.CRAWL || mode === MODE.CRAWL;
  if (crawl) gi = GAIT.CRAWL; else if (gi === GAIT.CRAWL) gi = GAIT.SHAMBLE;
  st.fGi = gi; st.fCrawl = crawl;
  st.fClimb = mode === MODE.CLIMB && !crawl && inp.sillDepth > 0;
}

// facing, posture channel targets and smoothing
function stagePosture(st, inp) {
  const dt = F[DT], ch = st.ch, tg = st.tgt, mode = st.fMode, crawl = st.fCrawl, climbing = st.fClimb, gi = st.fGi;
  if (!st.init) {
    st.yaw = inp.facing; st.rootX = inp.x; st.rootZ = inp.z; st.rootY = inp.y;
    st.look[0] = inp.lookX; st.look[1] = inp.lookY; st.look[2] = inp.lookZ;
  }
  let fyaw = inp.facing;
  if (climbing) fyaw = Math.atan2(inp.sillNX, inp.sillNZ);
  let d = (fyaw - st.yaw) % TAU; if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  let step = d * (1 - Math.exp(-dt / MOTION.turnSmooth));
  const mx = MOTION.turnRate * dt;
  if (step > mx) step = mx; else if (step < -mx) step = -mx;
  let y = (st.yaw + (st.init ? step : d)) % TAU; if (y > Math.PI) y -= TAU; else if (y < -Math.PI) y += TAU;
  st.yaw = y;
  F[SY] = Math.sin(y); F[CY] = Math.cos(y);
  const gl = GLIST[gi === GAIT.CRAWL ? 0 : gi];
  tg[0] = gl.crouch; tg[1] = gl.lean + st.leanOff; tg[2] = gl.chestLean; tg[3] = gl.neck; tg[4] = gl.armSwing; tg[5] = gl.armOut;
  tg[6] = gl.sway; tg[7] = gl.pelvisRoll; tg[8] = gl.pelvisYaw; tg[9] = gl.bob; tg[10] = gl.width; tg[11] = gl.toeOut;
  tg[12] = gl.heelStrike; tg[13] = gl.toeOff;
  tg[14] = gl.armRaise[0] + (gl.armRaise[1] - gl.armRaise[0]) * st.armT[0]; tg[15] = gl.armRaise[0] + (gl.armRaise[1] - gl.armRaise[0]) * st.armT[1];
  tg[16] = gl.elbow[0] + (gl.elbow[1] - gl.elbow[0]) * st.elbowT[0]; tg[17] = gl.elbow[0] + (gl.elbow[1] - gl.elbow[0]) * st.elbowT[1];
  tg[18] = crawl ? 1 : 0; tg[19] = crawl ? 0 : 1;
  tg[20] = mode === MODE.BASH && !crawl ? 1 : 0; tg[21] = climbing ? 1 : 0;
  let lw = LOOK.weight.walk;
  if (mode === MODE.IDLE) lw = LOOK.weight.idle; else if (mode === MODE.ATTACK) lw = LOOK.weight.attack;
  else if (mode === MODE.BASH) lw = LOOK.weight.bash; else if (mode === MODE.CLIMB) lw = LOOK.weight.climb;
  else if (mode === MODE.STAGGER) lw = LOOK.weight.stagger;
  if (crawl) lw = LOOK.weight.crawl;
  const la = inp.look;
  tg[22] = lw * (la < 0 ? 0 : la > 1 ? 1 : la);
  tg[23] = GAITS.crawl.handFwd; tg[24] = mode === MODE.STAGGER ? 1.3 : 1;
  if (mode === MODE.IDLE || mode === MODE.BASH) { tg[4] = 0; tg[8] *= 0.3; }
  if (mode === MODE.BASH || climbing) { tg[14] += (-0.4 - tg[14]) * 0.6; tg[15] += (-0.4 - tg[15]) * 0.6; }
  if (!st.init) ch.set(tg);
  else {
    const kp = 1 - Math.exp(-dt / MOTION.postureSmooth), kc = 1 - Math.exp(-dt / 0.38), ki = 1 - Math.exp(-dt / MOTION.ikBlend);
    for (let i = 0; i < NCH; i++) ch[i] += (tg[i] - ch[i]) * (i === C_CRAWL ? kc : i >= C_LEG && i <= C_CLIMB ? ki : kp);
  }
  F[CRAWLW] = ch[C_CRAWL]; F[LEGW] = ch[C_LEG] * (1 - ch[C_CRAWL]); F[BASHW] = ch[C_BASH]; F[CLIMBW] = ch[C_CLIMB];
  st.crawling = ch[C_CRAWL] > 0.02 || crawl;
}

// root position (input + stagger + lunge, or the climb path), velocity, gait phase
function stageRoot(st, inp) {
  const dt = F[DT], sc = F[SC], rx = st.rx, ao = st.ao, climbW = F[CLIMBW], ch = st.ch;
  let wx = inp.x + rx[12], wz = inp.z + rx[13];
  const lunge = ao[5] * sc;
  wx += F[SY] * lunge; wz += F[CY] * lunge;
  F[CLIMBLIFT] = 0;
  if (st.fClimb || climbW > 0.001) {
    if (st.fClimb) { const c = inp.climb; st.climbP = c < 0 ? 0 : c > 1 ? 1 : c; }
    climbRoot(st, inp);
    wx += (W[12] - wx) * climbW; wz += (W[14] - wz) * climbW; F[CLIMBLIFT] = W[13] * climbW;
  }
  st.prevX = st.rootX; st.prevZ = st.rootZ;
  st.rootX = wx; st.rootZ = wz; st.rootY = inp.floorY;
  let mdx = st.rootX - st.prevX, mdz = st.rootZ - st.prevZ, dist = Math.sqrt(mdx * mdx + mdz * mdz);
  if (!st.init || dist > MOTION.teleport) { // (re)plant everything under the body
    dist = 0; mdx = 0; mdz = 0; st.velX = st.velZ = st.speed = 0;
    for (let f = 0; f < 4; f++) {
      homeOf(st, f, inp);
      NA[0] = st.yaw + (f >= 2 ? 0 : (f ? -1 : 1) * ch[11]); NA[2] = W[8]; NA[3] = W[9]; NA[4] = W[10]; plantAt(st, f);
    }
    st.handsLive = st.fCrawl;
  }
  if (dt > 0) {
    const kv = 1 - Math.exp(-dt / MOTION.velSmooth);
    st.velX += (mdx / dt - st.velX) * kv; st.velZ += (mdz / dt - st.velZ) * kv;
    st.speed = Math.sqrt(st.velX * st.velX + st.velZ * st.velZ);
  }
  F[MOVEF] = sstep(MOTION.idleSpeed, MOTION.idleSpeed * 4, st.speed);
  // stride from the gait table, shortened so a swing never takes longer than maxSwingTime (slow = short quick steps)
  const g = GLIST[st.fGi];
  let stride = g.strideRef * Math.pow(Math.max(st.speed, 1e-3) / g.speedRef, 0.6);
  stride = (stride < g.strideMin ? g.strideMin : stride > g.strideMax ? g.strideMax : stride) * st.strideMul * sc;
  const smax = st.speed * MOTION.maxSwingTime / Math.max(g.swing[0], g.swing[1]);
  if (stride > smax) stride = Math.max(smax, 0.2 * sc);
  st.stride = stride;
  F[DPHI] = dist / stride;
  st.phi += F[DPHI]; st.phi -= Math.floor(st.phi);
  F[SWL] = g.swing[0]; F[SWR] = g.swing[1]; F[STL] = g.stepHeight[0]; F[STR] = g.stepHeight[1]; st.fDrag = -1;
  if (st.fGi === GAIT.LIMP) {
    if (st.limpLeft) { F[SWL] = g.swing[1]; F[SWR] = g.swing[0]; F[STL] = g.stepHeight[1]; F[STR] = g.stepHeight[0]; st.fDrag = 0; } else st.fDrag = 1;
  }
  F[OFFR] = 0.5 + (F[SWL] - F[SWR]) * 0.5;
  F[CR] = F[OFFR] + F[SWR] * 0.5; // phase at the middle of the right swing (left stance)
  F[CYC] = Math.cos(TAU * (st.phi - F[CR])) * F[MOVEF]; // +1: left stance / right swing, -1: the reverse
}

// feet / hands: gait, crawl or climb script
function stageEffectors(st, pose, inp) {
  const sc = F[SC];
  if (st.fClimb) {
    if (!st.climbing) { // entry: remember where hands and feet are
      for (let f = 0; f < 2; f++) { st.climbEntry[f * 3] = st.out[f * 3]; st.climbEntry[f * 3 + 1] = st.out[f * 3 + 1]; st.climbEntry[f * 3 + 2] = st.out[f * 3 + 2]; }
      for (let k = 0; k < 2; k++) { const b3 = (k ? B.HAND_R : B.HAND_L) * 3, o = (2 + k) * 3; st.climbEntry[o] = pose.wp[b3]; st.climbEntry[o + 1] = pose.wp[b3 + 1]; st.climbEntry[o + 2] = pose.wp[b3 + 2]; }
      st.climbing = true;
    }
    climbScript(st, inp);
    for (let f = 0; f < 2; f++) { // keep the gait state coherent for when the climb ends
      const f3 = f * 3, c = st.contact[f];
      if (c !== 0 && (!st.planted[f] || Math.abs(st.plant[f3] - st.out[f3]) + Math.abs(st.plant[f3 + 2] - st.out[f3 + 2]) + Math.abs(st.plant[f3 + 1] - st.out[f3 + 1]) > 1e-6)) {
        NA[0] = st.outYaw[f]; NA[2] = st.out[f3]; NA[3] = st.out[f3 + 1]; NA[4] = st.out[f3 + 2]; plantAt(st, f);
        st.contact[f] = 2; st.events |= f ? EV.FOOT_R : EV.FOOT_L;
      } else if (c === 0) st.planted[f] = 0;
    }
    return;
  }
  if (st.climbing) {
    st.climbing = false;
    for (let f = 0; f < 2; f++) if (!st.planted[f]) {
      const f3 = f * 3;
      NA[5] = st.out[f3]; NA[6] = st.out[f3 + 2]; groundY(inp);
      NA[0] = st.outYaw[f]; NA[2] = st.out[f3]; NA[3] = R[0] + MOTION.ankleHeight * sc; NA[4] = st.out[f3 + 2]; plantAt(st, f);
    }
  }
  if (st.fCrawl) {
    if (!st.handsLive) { // hands reach for the floor from wherever they are
      for (let k = 0; k < 2; k++) {
        const f = 2 + k, f3 = f * 3, b3 = (k ? B.HAND_R : B.HAND_L) * 3;
        st.out[f3] = pose.wp[b3]; st.out[f3 + 1] = pose.wp[b3 + 1]; st.out[f3 + 2] = pose.wp[b3 + 2];
        st.outYaw[f] = st.yaw; st.outPitch[f] = 0; liftEffector(st, f, true);
      }
      st.handsLive = true;
    }
    gaitStep(st, inp, 2, -1);
    st.feetStale = true;
  } else {
    st.handsLive = false;
    if (st.feetStale && F[CRAWLW] < 0.5) { // standing up again: plant the feet where the ankles are
      for (let f = 0; f < 2; f++) {
        const b3 = (f ? B.FOOT_R : B.FOOT_L) * 3;
        NA[5] = pose.wp[b3]; NA[6] = pose.wp[b3 + 2]; groundY(inp);
        NA[0] = st.yaw; NA[2] = pose.wp[b3]; NA[3] = R[0] + MOTION.ankleHeight * sc; NA[4] = pose.wp[b3 + 2]; plantAt(st, f);
      }
      st.feetStale = false;
    }
    gaitStep(st, inp, 0, st.fDrag);
  }
}

// base pose: root, pelvis, spine, arms, FK legs, jaw
function stageFK(st, rig, pose, inp) {
  const sc = F[SC], t = F[TT], ch = st.ch, ao = st.ao, rx = st.rx, crawlW = F[CRAWLW], bashW = F[BASHW], climbW = F[CLIMBW];
  const moveF = F[MOVEF], cyc = F[CYC], phi = st.phi, cR = F[CR];
  pose.pos[0] = st.rootX; pose.pos[1] = inp.floorY; pose.pos[2] = st.rootZ;
  pose.yaw = st.yaw; pose.roll = 0;
  const bodyPitch = crawlW * GAITS.crawl.bodyPitch;
  pose.pitch = bodyPitch;
  const breath = Math.sin(t * TAU * MOTION.breathRate * st.breathMul + st.ph[0]);
  const n1 = Math.sin(t * 0.37 + st.ph[1]) * 0.6 + Math.sin(t * 0.91 + st.ph[2]) * 0.4;
  const n2 = Math.sin(t * 0.53 + st.ph[3]) * 0.6 + Math.sin(t * 1.31 + st.ph[4]) * 0.4;
  const idleW = 1 - moveF;
  // pelvis: crouch + bob + attack crouch + buckle; crawl puts the hips near the floor
  const bob = ch[9] * moveF * Math.cos(TAU * 2 * (phi - cR)) * sc;
  const standH = rig.rest[1] - (ch[0] + ao[6] + bashW * 0.05) * sc - Math.max(0, rx[10]) * sc + bob + F[CLIMBLIFT];
  const hipH = standH + (GAITS.crawl.hipHeight * sc - standH) * crawlW;
  // the hips joint is placed in pre-rotation model space so that it lands at hipH above the root after the root pitch
  pose.hip[0] = 0.035 * sc * cyc * (1 - crawlW); pose.hip[1] = hipH * Math.cos(bodyPitch) - rig.rest[1]; pose.hip[2] = -hipH * Math.sin(bodyPitch);
  const pelvisYaw = ch[8] * Math.sin(TAU * (phi - cR)) * moveF;
  EA[0] = 0.06 * ch[1]; EA[1] = pelvisYaw + n1 * MOTION.idleSway * idleW; EA[2] = ch[7] * cyc + rx[11] + n2 * MOTION.idleSway * 0.5 * idleW; setE(pose, B.HIPS);
  // spine / chest
  const bashLean = bashW * F[PULL] * BASH.wrenchLean;
  const climbLean = climbW * CLIMB.lean * sstep(0.05, 0.3, st.climbP) * (1 - sstep(0.75, 1, st.climbP));
  const crawlLift = crawlW * GAITS.crawl.chestLift;
  const sway = -ch[6] * cyc + (st.fGi === GAIT.LIMP ? (st.fDrag === 1 ? 1 : -1) * 0.06 * moveF : 0);
  EA[0] = ch[1] * 0.6 * (1 - crawlW) + ao[0] + rx[0] + bashLean + climbLean * 0.6 + crawlLift * 0.5 + breath * 0.01;
  EA[1] = -pelvisYaw * 0.7 + ao[1] + rx[2] + n1 * 0.04; EA[2] = sway * 0.6 + rx[1] + crawlW * GAITS.crawl.shoulderRoll * cyc * 0.5; setE(pose, B.SPINE);
  EA[0] = ch[2] * (1 - crawlW) + ao[2] + rx[3] + breath * MOTION.breathAmp + climbLean * 0.4 + crawlLift * 0.5 + bashLean * 0.4;
  EA[1] = -pelvisYaw * 0.4 + ao[3] + n2 * 0.05; EA[2] = sway * 0.4 + rx[4] + crawlW * GAITS.crawl.shoulderRoll * cyc; setE(pose, B.CHEST);
  EA[0] = ch[3] + (GAITS.crawl.neck - ch[3]) * crawlW; EA[1] = 0; EA[2] = st.headTilt * 0.5; setE(pose, B.NECK);
  EA[0] = ao[7] + 0.1 * Math.sin(t * 0.7 + st.ph[5]) * idleW; EA[1] = 0; EA[2] = st.headTilt * 0.5; setE(pose, B.HEAD);
  // arms: carriage + swing (counter to the legs) + shoulder flinch, attack override, pounding
  const swingA = ch[4] * moveF;
  for (let k = 0; k < 2; k++) {
    const m = k ? -1 : 1, up = k ? B.UPPER_ARM_R : B.UPPER_ARM_L;
    let pitch = ch[14 + k] - m * swingA * cyc + rx[8 + k] + breath * 0.02;
    let yaw = 0.15 * m * (ch[14 + k] < -0.6 ? 1 : 0.3), roll = m * (ch[5] + 0.05 * n2), elbow = ch[16 + k] + 0.08 * n1;
    if (crawlW > 0) { // crawling: arms point at the floor ahead (IK does the rest)
      pitch += (-1.1 - pitch) * crawlW; roll += (m * 0.35 - roll) * crawlW; elbow += (-0.4 - elbow) * crawlW;
    }
    if (bashW > 0 && inp.planks === 0) { // pound the opening with fists
      const ph = (st.bashT / BASH.cycle + k * 0.5) % 1, sw = Math.sin(TAU * ph);
      pitch += (-1.9 + BASH.poundSwing * 0.5 * sw - pitch) * bashW; elbow += (-0.7 - 0.4 * sw - elbow) * bashW;
    }
    const aw = ao[8 + k * 5];
    if (aw > 0) {
      pitch += (ao[9 + k * 5] - pitch) * aw; yaw += (ao[10 + k * 5] - yaw) * aw;
      roll += (ao[11 + k * 5] - roll) * aw; elbow += (ao[12 + k * 5] - elbow) * aw;
    }
    EA[0] = pitch; EA[1] = yaw; EA[2] = roll; setE(pose, up);
    EA[0] = elbow; EA[1] = 0; EA[2] = 0; setE(pose, up + 1);
    EA[0] = 0.25 + 0.15 * n2 * m; EA[1] = 0.1 * n1; EA[2] = m * 0.1; setE(pose, up + 2);
  }
  // legs (FK base: used when crawling / legless; IK replaces it when standing)
  for (let k = 0; k < 2; k++) {
    const m = k ? -1 : 1, th = k ? B.THIGH_R : B.THIGH_L;
    const kick = GAITS.crawl.legKick * Math.sin(TAU * (phi + k * 0.5)) * moveF;
    EA[0] = crawlW * (Math.PI / 2 - 0.12 - GAITS.crawl.bodyPitch) + kick * crawlW; EA[1] = 0; EA[2] = m * GAITS.crawl.legSpread * crawlW; setE(pose, th);
    EA[0] = (0.15 + 0.6 * Math.max(0, kick)) * crawlW + 0.1 * (1 - crawlW); EA[1] = 0; EA[2] = 0; setE(pose, th + 1);
    EA[0] = 0.55 * crawlW; EA[1] = 0; EA[2] = 0; setE(pose, th + 2);
  }
  const jaw = MOTION.jawIdle + MOTION.jawChatter * (0.5 + 0.5 * Math.sin(t * 9.3 + st.ph[6]) * Math.sin(t * 2.1 + st.ph[7])) + ao[4] + 0.05 * breath;
  EA[0] = jaw < 0 ? 0 : jaw > 0.9 ? 0.9 : jaw; EA[1] = 0; EA[2] = 0; setE(pose, B.JAW);
}

// legs: lower the pelvis just enough for both feet, then IK
function stageLegs(st, rig, pose) {
  const legW = F[LEGW], q = pose.q;
  if (!(legW > 0.001)) return;
  let drop = 0;
  for (let k = 0; k < 2; k++) {
    const th = k ? B.THIGH_R : B.THIGH_L, f3 = k * 3;
    const L = (rig.len[th] * pose.ws[th] + rig.len[th + 1] * pose.ws[th + 1]) * MOTION.reachFrac;
    const hx = pose.wp[th * 3] - st.out[f3], hy = pose.wp[th * 3 + 1] - st.out[f3 + 1], hz = pose.wp[th * 3 + 2] - st.out[f3 + 2];
    const need = hy - Math.sqrt(Math.max(0, L * L - hx * hx - hz * hz));
    st.needDrop[k] = need > 0 ? need : 0;
    if (pose.ws[th + 1] > 0 && need > drop) drop = need;
  }
  const mxd = MOTION.maxDrop * F[SC];
  if (drop > mxd) drop = mxd;
  if (drop > 0) { pose.hip[1] -= drop * legW; SK.fk(rig, pose); }
  for (let k = 0; k < 2; k++) {
    const th = k ? B.THIGH_R : B.THIGH_L, f3 = k * 3;
    if (pose.ws[th + 1] === 0) { // severed shin: the stump eases from its last IK pose to the FK pose
      const o = k * 4;
      for (let i = 0; i < 4; i++) SAVE[i] = st.legQ[o + i];
      NA[7] = 1 - Math.exp(-F[DT] / 0.3); blendQ(q, th, SAVE, 0);
      for (let i = 0; i < 4; i++) st.legQ[o + i] = q[th * 4 + i];
      continue;
    }
    let dy = (st.outYaw[k] - st.yaw) % TAU; if (dy > Math.PI) dy -= TAU; else if (dy < -Math.PI) dy += TAU;
    const kyaw = st.yaw + dy * 0.5, m = k ? -1 : 1;
    IKV[0] = st.out[f3]; IKV[1] = st.out[f3 + 1]; IKV[2] = st.out[f3 + 2];
    IKV[3] = Math.sin(kyaw) + F[CY] * 0.15 * m; IKV[4] = 0.1; IKV[5] = Math.cos(kyaw) - F[SY] * 0.15 * m;
    for (let i = 0; i < 8; i++) SAVE[i] = q[th * 4 + i];
    SK.ikLimbV(rig, pose, th, IKV, 0, 0);
    if (legW < 0.999) { NA[7] = legW; blendQ(q, th, SAVE, 0); NA[7] = legW; blendQ(q, th + 1, SAVE, 4); }
    for (let i = 0; i < 4; i++) st.legQ[k * 4 + i] = q[th * 4 + i];
  }
}

// arms: IK to plank grips (bash), sill (climb), floor (crawl), the player (grab); targets blend by weight
function stageArms(st, rig, pose, inp) {
  const sc = F[SC], ao = st.ao, crawlW = F[CRAWLW], climbW = F[CLIMBW], bashW = F[BASHW], sy = F[SY], cy = F[CY], q = pose.q;
  for (let k = 0; k < 2; k++) {
    const up = k ? B.UPPER_ARM_R : B.UPPER_ARM_L, f = 2 + k, f3 = f * 3, m = k ? -1 : 1;
    if (!(k ? st.fArmR : st.fArmL)) continue;
    let w = 0, tx = 0, ty = 0, tz = 0;
    const freeArm = 1 - ao[8 + k * 5];
    if (crawlW > 0.001) { w = crawlW * freeArm; tx = st.out[f3]; ty = st.out[f3 + 1]; tz = st.out[f3 + 2]; }
    if (climbW > 0.001) {
      const p = st.climbP, cw = climbW * sstep(0.0, 0.06, p) * (1 - sstep(0.5, 0.62, p)), tw = cw / Math.max(cw + w, 1e-6);
      tx += (st.out[f3] - tx) * tw; ty += (st.out[f3 + 1] - ty) * tw; tz += (st.out[f3 + 2] - tz) * tw;
      if (cw > w) w = cw;
    }
    if (bashW > 0.001 && inp.planks > 0) {
      const P = k && inp.planks > 1 ? inp.plankR : inp.plankL;
      let px = P[0], py = P[1], pz = P[2];
      if (inp.planks === 1) { px += cy * 0.14 * m * sc; pz -= sy * 0.14 * m * sc; }
      px -= sy * F[PULL] * BASH.wrenchDist * sc; pz -= cy * F[PULL] * BASH.wrenchDist * sc;
      const bw = bashW * F[GRIP] * freeArm, tw = bw / Math.max(bw + w, 1e-6);
      tx += (px - tx) * tw; ty += (py - ty) * tw; tz += (pz - tz) * tw;
      if (bw > w) w = bw;
    }
    if (ao[18] > 0.001) { // grab: both hands go for the target (clamped to a little past arm's reach)
      const gw = ao[18];
      const sx = pose.wp[up * 3], sY = pose.wp[up * 3 + 1], sz = pose.wp[up * 3 + 2];
      let dx = st.look[0] + cy * 0.12 * m * sc - sx, dy = st.look[1] - 0.22 * sc - sY, dz = st.look[2] - sy * 0.12 * m * sc - sz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz), mr = (rig.len[up] + rig.len[up + 1]) * 1.15;
      if (d > mr) { dx *= mr / d; dy *= mr / d; dz *= mr / d; }
      const tw = gw / Math.max(gw + w, 1e-6);
      tx += (sx + dx - tx) * tw; ty += (sY + dy - ty) * tw; tz += (sz + dz - tz) * tw;
      if (gw > w) w = gw;
    }
    if (st.fLod >= 1 && w < 0.02) continue;
    if (w <= 0.001) continue;
    if (pose.ws[up + 1] === 0) continue; // no forearm: nothing to reach with
    IKV[0] = tx; IKV[1] = ty; IKV[2] = tz;
    IKV[3] = -sy * 0.3 + cy * 0.8 * m; IKV[4] = -0.35 + 0.6 * crawlW; IKV[5] = -cy * 0.3 - sy * 0.8 * m;
    for (let i = 0; i < 8; i++) SAVE[i] = q[up * 4 + i];
    SK.ikLimbV(rig, pose, up, IKV, 0, 0.04);
    if (w < 0.999) { NA[7] = w; blendQ(q, up, SAVE, 0); NA[7] = w; blendQ(q, up + 1, SAVE, 4); }
  }
}

// foot / hand orientation (world): planted feet flat with heel / toe roll, crawling / climbing hands palm down
function stageOrient(st, pose) {
  const legW = F[LEGW], q = pose.q, ao = st.ao;
  if (legW > 0.001) {
    for (let k = 0; k < 2; k++) {
      const b = k ? B.FOOT_R : B.FOOT_L, p4 = (b - 1) * 4;
      if (pose.ws[b - 1] === 0) continue;
      EA[0] = -st.outPitch[k]; EA[1] = st.outYaw[k]; EA[2] = 0; eulerQ(4);
      for (let i = 0; i < 4; i++) SAVE[i] = q[b * 4 + i];
      qmul(pose.wq, p4, Q, 4, q, b * 4, true);
      if (legW < 0.999) { NA[7] = legW; blendQ(q, b, SAVE, 0); }
    }
  }
  const cl = F[CLIMBW] * (1 - sstep(0.5, 0.62, st.climbP)), handW = F[CRAWLW] > cl ? F[CRAWLW] : cl;
  if (handW > 0.01 && st.fLod < 2) {
    for (let k = 0; k < 2; k++) {
      const b = k ? B.HAND_R : B.HAND_L, p4 = (b - 1) * 4;
      if (pose.ws[b] === 0) continue;
      EA[0] = -Math.PI / 2 + 0.15; EA[1] = st.yaw + (k ? 0.35 : -0.35); EA[2] = 0; eulerQ(4);
      for (let i = 0; i < 4; i++) SAVE[i] = q[b * 4 + i];
      qmul(pose.wq, p4, Q, 4, q, b * 4, true);
      NA[7] = handW * (1 - ao[8 + k * 5]); blendQ(q, b, SAVE, 0);
    }
  }
}

// look-at: lazy gaze point + twitches, additive head reaction
function stageLook(st, rig, pose, inp) {
  const dt = F[DT], rx = st.rx;
  const kl = st.init ? 1 - Math.exp(-dt / LOOK.follow) : 1;
  st.look[0] += (inp.lookX - st.look[0]) * kl; st.look[1] += (inp.lookY - st.look[1]) * kl; st.look[2] += (inp.lookZ - st.look[2]) * kl;
  if (st.fLod < 1) {
    st.twT -= dt;
    if (st.twT <= 0) {
      st.twT = LOOK.twitchEvery[0] + (LOOK.twitchEvery[1] - LOOK.twitchEvery[0]) * rnd(st);
      st.twY += (rnd(st) - 0.5) * 2 * LOOK.twitchAmp; st.twP += (rnd(st) - 0.5) * LOOK.twitchAmp;
    }
  }
  const kd = Math.exp(-dt * LOOK.twitchDecay);
  st.twY *= kd; st.twP *= kd;
  let lw = st.ch[C_LOOK];
  if (lw > 0.001) {
    // fade the look out near its singular directions (target straight over the head, or behind the chest), where
    // the clamped yaw would flip sides; the weight is a continuous function of the target direction
    const wq = pose.wq, cx = wq[8], cyq = wq[9], cz = wq[10], cw = wq[11];
    const ux = 2 * (cx * cyq - cw * cz), uy = 1 - 2 * (cx * cx + cz * cz), uz = 2 * (cyq * cz + cw * cx); // chest up
    const fx = 2 * (cx * cz + cw * cyq), fy = 2 * (cyq * cz - cw * cx), fz = 1 - 2 * (cx * cx + cyq * cyq); // chest fwd
    let dx = st.look[0] - pose.wp[9], dy = st.look[1] - pose.wp[10], dz = st.look[2] - pose.wp[11];
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1; dx /= dl; dy /= dl; dz /= dl;
    lw *= sstep(-0.55, -0.15, dx * fx + dy * fy + dz * fz) * (1 - sstep(0.82, 0.96, dx * ux + dy * uy + dz * uz));
  }
  if (lw > 0.001 && pose.ws[B.HEAD] > 0) {
    LOOKV[0] = st.look[0]; LOOKV[1] = st.look[1]; LOOKV[2] = st.look[2];
    SK.lookAtV(rig, pose, LOOKV, 0, lw, LOOK.neckShare, LOOK.maxYaw, LOOK.maxPitch);
  }
  EA[0] = rx[5] + st.twP; EA[1] = rx[7] + st.twY; EA[2] = rx[6]; addE(pose, B.HEAD);
}

// bash cycle shape at the current cycle time: F[PULL] wrench amount 0..1, F[GRIP] hands-on-plank weight 0..1
function bashShape(st) {
  const u = st.bashT / BASH.cycle;
  F[PULL] = sstep(BASH.grab, BASH.wrench, u) * (1 - sstep(BASH.wrench, BASH.release + 0.05, u));
  F[GRIP] = sstep(0, BASH.reach, u) * (1 - sstep(BASH.release - 0.05, 1, u));
}

// advance the barricade cycle; fires EV.GRIP and EV.WRENCH
function stepBash(st) {
  if (!(st.fMode === MODE.BASH && !st.fCrawl)) return;
  let left = F[DT];
  const C = BASH.cycle, tg = BASH.grab * C, tw = BASH.wrench * C;
  while (left > 0) {
    const tt = st.bashT;
    const next = tt < tg ? tg : tt < tw ? tw : C;
    const step = next - tt;
    if (left < step) { st.bashT += left; break; }
    left -= step; st.bashT = next;
    if (next === tg) st.events |= EV.GRIP; else if (next === tw) st.events |= EV.WRENCH; else st.bashT = 0;
  }
}
