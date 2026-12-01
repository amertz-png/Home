// damage.js — zombie damage model on top of skeleton.js: hit zones, wounds, blood, dismemberment, gib requests, and a
// pooled ragdoll / corpse manager. Pure logic: no three.js, no DOM, no allocation per hit or per frame.
// Tunables: zombies/data/zombieAnim.js (ZONE_MULT, SEV, DISMEMBER, WOUNDS, GIBS, CORPSE).
//
// API — per zombie
//   createDamageState() -> ds           { zoneDmg[6], wounds (Float32Array 16: 4 x [bx, by, bz, radius] in BIND space,
//                                         radius 0 = empty slot), woundSig[4], blood 0..1, severed (SEV bits), crawler,
//                                         headless, gibs[GIBS.max] {kind, bone, x,y,z, vx,vy,vz}, nGibs }
//   resetDamage(ds)                     clear for a re-used pool slot
//   zoneMultiplier(zone, kind)          ZONE_MULT[kind][zone]; kind 'bullet' | 'melee' | 'explosive'
//   registerHit(ds, rig, pose, bone, zone, px,py,pz, dx,dy,dz, damage, power, lethal, kind = 'bullet') -> HIT bits
//       Call AFTER the multiplied damage is known (from SK.rayZones: zone, bone, point; shot direction; weapon power;
//       lethal = this hit kills). Adds / merges a wound (re-projected into bind space through the hit bone's current
//       transform), raises blood, accumulates zone damage, applies dismemberment rules and queues gib requests
//       (ds.gibs[0 .. ds.nGibs-1], valid until the next registerHit/registerBlast on this ds; consume them right away).
//   registerBlast(ds, rig, pose, cx,cy,cz, radius, damage, power) -> HIT bits    explosion: every limb in range
//   woundToBind(rig, pose, bone, px,py,pz, out, o)    world point -> bind-space point of `bone` (inverse skin transform)
//   bindToWorld(rig, pose, bone, bx,by,bz, out, o)    the forward transform (for tests / decals)
//   scaleMask(severed, s)               write per-bone scales (1, or 0 for severed bones) into s[18] (anim.js does this
//                                         itself from input.severed; use it for corpses / LOD bodies)
//   HIT = { WOUND, SEVER, CRAWL, HEAD_POP, CRATER }
//   Renderer hookup: horde.setWound(i, k, ds.wounds[k*4], [k*4+1], [k*4+2], [k*4+3]) for k = 0..3; blood -> params.
//
// API — corpses / ragdolls (one manager for the whole game)
//   createCorpses({ ragdolls, corpses, keep, sink, ... }) -> cm      caps default from CORPSE (pass the quality tier's)
//   corpseStart(cm, rig, pose, dt, px,py,pz, dx,dy,dz, power, tag, blast = false) -> slot index
//       Hand a dying zombie over: copies its live pose (call right after animate() of the killing frame so pose.pwp is
//       the previous frame: velocities carry over, no pop), starts a pooled ragdoll and applies the bullet impulse at
//       the hit point. With all ragdolls busy the corpse gets a cheap procedural fall instead. If every corpse slot is
//       taken the oldest is recycled (cm.recycledTag = its tag, else null). `tag` is yours (e.g. visual variant).
//   corpseUpdate(cm, dt, walls = null, nWalls) -> number of slots released this call (indices in cm.released)
//       walls: Float32Array [cx, cz, nx, nz, halfWidth, height] per wall (skeleton.js ragdollStep format).
//   corpseRelease(cm, i)
//   cm.slots[i] = { active, phase (CPHASE), tag, rig, pose, t, fade 0..1, dirty } — when dirty, re-skin:
//       SK.skin(slot.rig, slot.pose, mats, row * 288) and clear slot.dirty. fade/sink: 0..1 as it sinks away
//       (pose.pos[1] already includes the sink).
//   cm.activeRagdolls   ragdolls currently simulating
//   Lifecycle: RAGDOLL (or FALL) -> REST (settled, frozen pose, `keep` s) -> SINK (`sink` s) -> released.

import * as SK from './skeleton.js?v=3';
import { ZONE_MULT, SEV, DISMEMBER, WOUNDS, GIBS, CORPSE } from '../data/zombieAnim.js?v=3';

export const HIT = { WOUND: 1, SEVER: 2, CRAWL: 4, HEAD_POP: 8, CRATER: 16 };
export const CPHASE = { FREE: 0, RAGDOLL: 1, FALL: 2, REST: 3, SINK: 4 };

const B = SK.BONE;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------------------------------ per-zombie state
export function createDamageState() {
  const gibs = [];
  for (let i = 0; i < GIBS.max; i++) gibs.push({ kind: 'chunk', bone: 0, x: 0.5, y: 0.5, z: 0.5, vx: 0.5, vy: 0.5, vz: 0.5 });
  const ds = {
    zoneDmg: new Float32Array(6), wounds: new Float32Array(16), woundSig: new Float32Array(4),
    blood: 0.5, severed: 0, crawler: false, headless: false, gibs, nGibs: 0,
  };
  resetDamage(ds);
  return ds;
}

export function resetDamage(ds) {
  ds.zoneDmg.fill(0); ds.wounds.fill(0); ds.woundSig.fill(0);
  ds.blood = 0; ds.severed = 0; ds.crawler = false; ds.headless = false; ds.nGibs = 0;
}

export function zoneMultiplier(zone, kind = 'bullet') {
  const t = kind === 'melee' ? ZONE_MULT.melee : kind === 'explosive' ? ZONE_MULT.explosive : ZONE_MULT.bullet;
  return t[zone] ?? 1;
}

export function scaleMask(severed, s) {
  for (let i = 0; i < 18; i++) s[i] = 1;
  if (severed & SEV.FOREARM_L) s[B.FORE_ARM_L] = 0;
  if (severed & SEV.ARM_L) s[B.UPPER_ARM_L] = 0;
  if (severed & SEV.FOREARM_R) s[B.FORE_ARM_R] = 0;
  if (severed & SEV.ARM_R) s[B.UPPER_ARM_R] = 0;
  if (severed & SEV.SHIN_L) s[B.SHIN_L] = 0;
  if (severed & SEV.SHIN_R) s[B.SHIN_R] = 0;
  if (severed & SEV.HEAD) s[B.HEAD] = 0;
}

// ------------------------------------------------------------------------------------------ bind space
// skin matrix of bone i:  world = wp[i] + R(sq[i]) * ws[i] * (bind - rest[i])
/** World point -> bind-space point of `bone` (inverse of its current skinning transform, from the last fk()). */
export function woundToBind(rig, pose, bone, px, py, pz, out, o = 0) {
  const i3 = bone * 3, i4 = bone * 4, sq = pose.sq, s = pose.ws[bone] > 1e-6 ? 1 / pose.ws[bone] : 0;
  const vx = (px - pose.wp[i3]) * s, vy = (py - pose.wp[i3 + 1]) * s, vz = (pz - pose.wp[i3 + 2]) * s;
  const qx = -sq[i4], qy = -sq[i4 + 1], qz = -sq[i4 + 2], qw = sq[i4 + 3]; // conjugate = inverse rotation
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  out[o] = rig.rest[i3] + vx + qw * tx + (qy * tz - qz * ty);
  out[o + 1] = rig.rest[i3 + 1] + vy + qw * ty + (qz * tx - qx * tz);
  out[o + 2] = rig.rest[i3 + 2] + vz + qw * tz + (qx * ty - qy * tx);
}

/** Bind-space point of `bone` -> world (the skinning transform). */
export function bindToWorld(rig, pose, bone, bx, by, bz, out, o = 0) {
  const i3 = bone * 3, i4 = bone * 4, sq = pose.sq, s = pose.ws[bone];
  const vx = (bx - rig.rest[i3]) * s, vy = (by - rig.rest[i3 + 1]) * s, vz = (bz - rig.rest[i3 + 2]) * s;
  const qx = sq[i4], qy = sq[i4 + 1], qz = sq[i4 + 2], qw = sq[i4 + 3];
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  out[o] = pose.wp[i3] + vx + qw * tx + (qy * tz - qz * ty);
  out[o + 1] = pose.wp[i3 + 1] + vy + qw * ty + (qz * tx - qx * tz);
  out[o + 2] = pose.wp[i3 + 2] + vz + qw * tz + (qx * ty - qy * tx);
}

const BV = new Float32Array(3);

// keep the 4 most significant wounds; a wound near an existing one grows it instead
function addWound(ds, bx, by, bz, r, sig) {
  const w = ds.wounds, S = ds.woundSig;
  for (let k = 0; k < 4; k++) {
    const rk = w[k * 4 + 3];
    if (rk <= 0) continue;
    const dx = w[k * 4] - bx, dy = w[k * 4 + 1] - by, dz = w[k * 4 + 2] - bz;
    if (dx * dx + dy * dy + dz * dz < (WOUNDS.merge * Math.max(rk, r)) ** 2) {
      w[k * 4 + 3] = Math.min(WOUNDS.rMax * 1.6, Math.max(rk, r) * 1.15);
      S[k] += sig;
      return true;
    }
  }
  let slot = -1, low = Infinity;
  for (let k = 0; k < 4; k++) {
    if (w[k * 4 + 3] <= 0) { slot = k; break; }
    if (S[k] < low) { low = S[k]; slot = k; }
  }
  if (w[slot * 4 + 3] > 0 && S[slot] >= sig) return false; // less significant than all four
  w[slot * 4] = bx; w[slot * 4 + 1] = by; w[slot * 4 + 2] = bz; w[slot * 4 + 3] = r; S[slot] = sig;
  return true;
}

function gib(ds, kind, bone, x, y, z, vx, vy, vz) {
  if (ds.nGibs >= ds.gibs.length) return;
  const g = ds.gibs[ds.nGibs++];
  g.kind = kind; g.bone = bone; g.x = x; g.y = y; g.z = z; g.vx = vx; g.vy = vy; g.vz = vz;
}

// sever `bone` (and everything below it): stump wound at its joint, a gib request for the lost part
function sever(ds, rig, pose, bit, bone, kind, dx, dy, dz, power) {
  if (ds.severed & bit) return 0;
  ds.severed |= bit;
  const i3 = bone * 3, t = SK.TAIL[bone] * 3, wp = pose.wp;
  // stump: at the joint, in bind space of the parent (the bone itself collapses there)
  addWound(ds, rig.rest[i3], rig.rest[i3 + 1], rig.rest[i3 + 2], DISMEMBER.stumpRadius * rig.scale, 1e6);
  const sp = GIBS.speed * power;
  const mx = t >= 0 ? (wp[i3] + wp[t]) * 0.5 : wp[i3], my = t >= 0 ? (wp[i3 + 1] + wp[t + 1]) * 0.5 : wp[i3 + 1], mz = t >= 0 ? (wp[i3 + 2] + wp[t + 2]) * 0.5 : wp[i3 + 2];
  gib(ds, kind, bone, mx, my, mz, dx * sp, dy * sp + GIBS.up, dz * sp);
  ds.blood = Math.min(1, ds.blood + 0.25);
  return HIT.SEVER;
}

/** See header. Returns HIT bits. */
export function registerHit(ds, rig, pose, bone, zone, px, py, pz, dx, dy, dz, damage, power, lethal, kind = 'bullet') {
  ds.nGibs = 0;
  let res = 0;
  const n = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= n; dy /= n; dz /= n;
  if (zone >= 0 && zone < 6) ds.zoneDmg[zone] += damage;
  ds.blood = Math.min(1, ds.blood + damage * WOUNDS.bloodPerDmg + WOUNDS.bloodPerWound);
  // wound (not on bones that are already gone)
  if (bone >= 0 && pose.ws[bone] > 0) {
    woundToBind(rig, pose, bone, px, py, pz, BV, 0);
    const r = clamp(WOUNDS.rMin + power * WOUNDS.rPerPower, WOUNDS.rMin, WOUNDS.rMax) * rig.scale;
    if (addWound(ds, BV[0], BV[1], BV[2], r, damage * (0.5 + power))) res |= HIT.WOUND;
  }
  // dismemberment
  const zd = zone >= 0 && zone < 6 ? ds.zoneDmg[zone] : 0;
  if (bone === B.FORE_ARM_L || bone === B.HAND_L || bone === B.FORE_ARM_R || bone === B.HAND_R) {
    const L = bone <= B.HAND_L;
    if (zd >= DISMEMBER.forearm.dmg && power >= DISMEMBER.forearm.power && !(ds.severed & (L ? SEV.ARM_L : SEV.ARM_R)))
      res |= sever(ds, rig, pose, L ? SEV.FOREARM_L : SEV.FOREARM_R, L ? B.FORE_ARM_L : B.FORE_ARM_R, 'forearm', dx, dy, dz, power);
  } else if (bone === B.UPPER_ARM_L || bone === B.UPPER_ARM_R) {
    const L = bone === B.UPPER_ARM_L;
    if (zd >= DISMEMBER.arm.dmg && power >= DISMEMBER.arm.power)
      res |= sever(ds, rig, pose, L ? SEV.ARM_L : SEV.ARM_R, bone, 'arm', dx, dy, dz, power);
  } else if (bone === B.SHIN_L || bone === B.FOOT_L || bone === B.SHIN_R || bone === B.FOOT_R) {
    const L = bone <= B.FOOT_L;
    if (zd >= DISMEMBER.shin.dmg && power >= DISMEMBER.shin.power) {
      const r = sever(ds, rig, pose, L ? SEV.SHIN_L : SEV.SHIN_R, L ? B.SHIN_L : B.SHIN_R, 'shin', dx, dy, dz, power);
      if (r) { res |= r; if (!ds.crawler) { ds.crawler = true; res |= HIT.CRAWL; } }
    }
  }
  // lethal headshot: pop or crater by power
  if (lethal && zone === SK.ZONE.HEAD && !ds.headless) {
    if (power >= DISMEMBER.headPopPower) {
      ds.headless = true; ds.severed |= SEV.HEAD; res |= HIT.HEAD_POP;
      addWound(ds, rig.rest[B.HEAD * 3], rig.rest[B.HEAD * 3 + 1], rig.rest[B.HEAD * 3 + 2], DISMEMBER.stumpRadius * rig.scale, 1e6);
      const hx = pose.wp[B.HEAD * 3], hy = pose.wp[B.HEAD * 3 + 1] + 0.1 * rig.scale, hz = pose.wp[B.HEAD * 3 + 2];
      gib(ds, 'mist', B.HEAD, hx, hy, hz, dx * 1.5, 0.6, dz * 1.5);
      for (let k = 0; k < GIBS.headChunks; k++) {
        const a = k * 2.399963, sp = GIBS.speed * power * (0.5 + 0.12 * k); // golden-angle spread, deterministic
        gib(ds, 'head', B.HEAD, hx, hy, hz, dx * sp + Math.cos(a) * 1.2, dy * sp + GIBS.up + 0.3 * (k & 1), dz * sp + Math.sin(a) * 1.2);
      }
      ds.blood = 1;
    } else {
      woundToBind(rig, pose, B.HEAD, px, py, pz, BV, 0);
      addWound(ds, BV[0], BV[1], BV[2], DISMEMBER.craterRadius * rig.scale, 1e5);
      res |= HIT.CRATER;
    }
  }
  return res;
}

const BLAST_LIMBS = [B.FORE_ARM_L, B.UPPER_ARM_L, B.FORE_ARM_R, B.UPPER_ARM_R, B.SHIN_L, B.SHIN_R];
const BLAST_ZONE = [2, 2, 3, 3, 4, 5];
/** Explosion at (cx, cy, cz): damage falls off linearly to 0 at radius; limbs in range accumulate zone damage and are
 *  severed at DISMEMBER thresholds x blastFactor. Returns HIT bits (gib requests as for registerHit). */
export function registerBlast(ds, rig, pose, cx, cy, cz, radius, damage, power) {
  ds.nGibs = 0;
  let res = 0;
  ds.blood = Math.min(1, ds.blood + damage * WOUNDS.bloodPerDmg);
  for (let k = 0; k < BLAST_LIMBS.length; k++) {
    const b = BLAST_LIMBS[k], i3 = b * 3;
    if (pose.ws[b] === 0) continue;
    const dx = pose.wp[i3] - cx, dy = pose.wp[i3 + 1] - cy, dz = pose.wp[i3 + 2] - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const f = 1 - d / radius;
    if (f <= 0) continue;
    const z = BLAST_ZONE[k], dmg = damage * f;
    ds.zoneDmg[z] += dmg * 0.5; // the torso takes the rest; limbs share it
    const rule = b === B.SHIN_L || b === B.SHIN_R ? DISMEMBER.shin : b === B.UPPER_ARM_L || b === B.UPPER_ARM_R ? DISMEMBER.arm : DISMEMBER.forearm;
    if (ds.zoneDmg[z] >= rule.dmg * DISMEMBER.blastFactor && power * f >= rule.power) {
      const bit = b === B.FORE_ARM_L ? SEV.FOREARM_L : b === B.UPPER_ARM_L ? SEV.ARM_L : b === B.FORE_ARM_R ? SEV.FOREARM_R : b === B.UPPER_ARM_R ? SEV.ARM_R : b === B.SHIN_L ? SEV.SHIN_L : SEV.SHIN_R;
      const n = d || 1;
      res |= sever(ds, rig, pose, bit, b, b === B.SHIN_L || b === B.SHIN_R ? 'shin' : b === B.UPPER_ARM_L || b === B.UPPER_ARM_R ? 'arm' : 'forearm', dx / n, dy / n + 0.5, dz / n, power * f);
      if ((bit & (SEV.SHIN_L | SEV.SHIN_R)) && !ds.crawler) { ds.crawler = true; res |= HIT.CRAWL; }
    }
  }
  return res;
}

// ------------------------------------------------------------------------------------------ corpses / ragdolls
function copyPose(src, dst) {
  dst.pos.set(src.pos); dst.yaw = src.yaw; dst.pitch = src.pitch; dst.roll = src.roll; dst.hip.set(src.hip);
  dst.q.set(src.q); dst.s.set(src.s); dst.wq.set(src.wq); dst.sq.set(src.sq); dst.wp.set(src.wp); dst.ws.set(src.ws);
  dst.pwp.set(src.pwp);
}

export function createCorpses(opts = {}) {
  const o = {};
  for (const k in CORPSE) o[k] = opts[k] ?? CORPSE[k];
  const cm = { opts: o, slots: [], ragdolls: [], rdUsed: new Uint8Array(o.ragdolls), activeRagdolls: 0,
    released: new Int32Array(o.corpses), recycledTag: null, clock: 0 };
  for (let i = 0; i < o.ragdolls; i++) cm.ragdolls.push(SK.createRagdoll());
  for (let i = 0; i < o.corpses; i++) {
    cm.slots.push({ active: false, phase: 0, tag: null, rig: null, pose: SK.createPose(), t: 0.5, fade: 0.5, dirty: false,
      rd: -1, born: 0.5, baseY: 0.5, fallY: 0.5, fx: 0.5, fz: 0.5, q0: new Float32Array(72), hip0: new Float32Array(3) });
  }
  for (const s of cm.slots) { s.t = 0; s.fade = 0; s.born = 0; s.baseY = 0; s.fallY = 0; s.fx = 0; s.fz = 0; }
  return cm;
}

export function corpseRelease(cm, i) {
  const s = cm.slots[i];
  if (!s.active) return;
  if (s.rd >= 0) { cm.rdUsed[s.rd] = 0; cm.activeRagdolls--; s.rd = -1; }
  s.active = false; s.phase = CPHASE.FREE; s.dirty = false;
}

/** See header. */
export function corpseStart(cm, rig, pose, dt, px, py, pz, dx, dy, dz, power, tag, blast = false) {
  const o = cm.opts;
  cm.recycledTag = null;
  let idx = -1, oldest = -1, ob = Infinity;
  for (let i = 0; i < cm.slots.length; i++) {
    const s = cm.slots[i];
    if (!s.active) { idx = i; break; }
    // prefer recycling a corpse that is already sinking or resting, then the oldest
    const score = s.born - (s.phase === CPHASE.SINK ? 1e6 : s.phase === CPHASE.REST ? 1e3 : 0);
    if (score < ob) { ob = score; oldest = i; }
  }
  if (idx < 0) { idx = oldest; cm.recycledTag = cm.slots[idx].tag; corpseRelease(cm, idx); }
  const s = cm.slots[idx];
  s.active = true; s.tag = tag; s.rig = rig; s.t = 0; s.fade = 0; s.dirty = true; s.born = cm.clock; s.rd = -1;
  copyPose(pose, s.pose);
  const n = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= n; dy /= n; dz /= n;
  let r = -1;
  for (let k = 0; k < cm.ragdolls.length; k++) if (!cm.rdUsed[k]) { r = k; break; }
  if (r >= 0) {
    cm.rdUsed[r] = 1; cm.activeRagdolls++; s.rd = r; s.phase = CPHASE.RAGDOLL;
    const rd = cm.ragdolls[r];
    SK.ragdollStart(rd, rig, s.pose, s.pose.pwp, dt);
    const k = o.impulse * power;
    SK.ragdollImpulseAt(rd, px, py, pz, dx * k, dy * k, dz * k, blast ? o.blastRadius : o.impulseRadius);
  } else {
    // procedural fall: keep the death pose, topple along the shot (horizontal), crumple at the knees
    s.phase = CPHASE.FALL;
    s.q0.set(s.pose.q); s.hip0.set(s.pose.hip);
    const hl = Math.sqrt(dx * dx + dz * dz);
    const sy = Math.sin(s.pose.yaw), cy = Math.cos(s.pose.yaw);
    let fx = 0, fz = -1; // default: backwards
    if (hl > 0.1) { fz = (dx * sy + dz * cy) / hl; fx = (dx * cy - dz * sy) / hl; }
    // it falls to the ground (y 0) even when it died above it (a crawler on a window sill)
    s.fx = fx; s.fz = fz; s.fallY = Math.max(0, s.pose.pos[1]); s.baseY = 0;
    s.pose.pitch = 0; s.pose.roll = 0;
  }
  return idx;
}

const FQ = new Float64Array(8);
function eulerInto(o, pitch, yaw, roll) {
  const c1 = Math.cos(pitch / 2), c2 = Math.cos(yaw / 2), c3 = Math.cos(roll / 2);
  const s1 = Math.sin(pitch / 2), s2 = Math.sin(yaw / 2), s3 = Math.sin(roll / 2);
  FQ[o] = s1 * c2 * c3 + c1 * s2 * s3; FQ[o + 1] = c1 * s2 * c3 - s1 * c2 * s3;
  FQ[o + 2] = c1 * c2 * s3 - s1 * s2 * c3; FQ[o + 3] = c1 * c2 * c3 + s1 * s2 * s3;
}
// pose.q[bone] = pose.q[bone] * euler
function mulBone(s, bone, pitch, yaw, roll) {
  eulerInto(0, pitch, yaw, roll);
  const q = s.pose.q, o = bone * 4;
  const ax = q[o], ay = q[o + 1], az = q[o + 2], aw = q[o + 3], bx = FQ[0], by = FQ[1], bz = FQ[2], bw = FQ[3];
  q[o] = aw * bx + ax * bw + ay * bz - az * by;
  q[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  q[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  q[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

// Procedural fall, f = 0..1: the knees go first (crumple), then the body topples along the shot, accelerating like a
// falling plank, while the limbs relax towards a loose lying pose so it ends flat on the floor.
function fallPose(s, f) {
  const p = s.pose, sc = s.rig.scale, q = p.q, q0 = s.q0;
  const c = sstep(0, 0.4, f) * (1 - 0.85 * sstep(0.45, 1, f)); // crumple, then legs slide out straight
  const tip = f * f;
  const relax = sstep(0.2, 1, f);
  const back = s.fz < 0 ? 1 : 0;
  const a = (Math.PI / 2 - 0.04) * tip;
  p.pitch = a * s.fz; p.roll = -a * s.fx;
  p.hip[0] = s.hip0[0] * (1 - relax); p.hip[1] = s.hip0[1] * (1 - relax) - 0.3 * sc * c; p.hip[2] = s.hip0[2] * (1 - relax);
  p.pos[1] = Math.max(s.baseY, s.fallY - 4.9 * s.t * s.t); // free fall from a raised start (sill)
  for (let i = 0; i < 18; i++) { // nlerp(death pose, rest) by relax
    const o = i * 4, k = 1 - relax;
    const x = q0[o] * k, y = q0[o + 1] * k, z = q0[o + 2] * k, w = q0[o + 3] * k + (q0[o + 3] < 0 ? -relax : relax);
    const n = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
    q[o] = x * n; q[o + 1] = y * n; q[o + 2] = z * n; q[o + 3] = w * n;
  }
  mulBone(s, B.SPINE, (back ? -0.2 : 0.3) * c, 0, 0);
  mulBone(s, B.THIGH_L, -0.7 * c, 0, 0.12 * relax); mulBone(s, B.THIGH_R, -0.55 * c, 0, -0.12 * relax);
  mulBone(s, B.SHIN_L, 1.1 * c + 0.15 * relax, 0, 0); mulBone(s, B.SHIN_R, 0.9 * c + 0.3 * relax, 0, 0);
  const fb = Math.abs(s.fz); // arms splay out lying on the back / front, fold forward lying on the side
  const side = (1 - fb) * relax * (s.fx > 0 ? 1 : -1); // lying on a side: both arms fold towards the floor side
  mulBone(s, B.UPPER_ARM_L, 0.4 * c - (0.5 * fb * (back ? 1 : -1) + 0.9 * (1 - fb)) * relax, 0, 0.7 * relax * fb - 0.75 * side);
  mulBone(s, B.UPPER_ARM_R, 0.3 * c - (0.4 * fb * (back ? 1 : -1) + 0.7 * (1 - fb)) * relax, 0, -0.8 * relax * fb - 0.75 * side);
  mulBone(s, B.FORE_ARM_L, -0.4 * relax, 0, 0); mulBone(s, B.FORE_ARM_R, -0.25 * relax, 0, 0);
  mulBone(s, B.NECK, (back ? -0.25 : 0.25) * tip, 0.3 * relax, 0);
}

/** See header. */
export function corpseUpdate(cm, dt, walls = null, nWalls = walls ? (walls.length / 6) | 0 : 0) {
  const o = cm.opts;
  let nr = 0;
  cm.clock += dt;
  for (let i = 0; i < cm.slots.length; i++) {
    const s = cm.slots[i];
    if (!s.active) continue;
    s.t += dt;
    if (s.phase === CPHASE.RAGDOLL) {
      const rd = cm.ragdolls[s.rd], was = rd.asleep;
      const asleep = SK.ragdollStep(rd, dt, walls, nWalls);
      if (!was) { SK.ragdollToPose(rd, s.rig, s.pose); SK.fk(s.rig, s.pose); s.dirty = true; }
      if (asleep || s.t >= o.maxRagdollTime) {
        cm.rdUsed[s.rd] = 0; cm.activeRagdolls--; s.rd = -1;
        s.phase = CPHASE.REST; s.t = 0; s.baseY = s.pose.pos[1];
      }
    } else if (s.phase === CPHASE.FALL) {
      const f = Math.min(1, s.t / o.fallTime);
      fallPose(s, f); SK.fk(s.rig, s.pose);
      // nothing through the floor: lift the body by its lowest point (continuous in f)
      let lo = Infinity;
      for (let p = 1; p < 69; p += 3) if (s.pose.wp[p] < lo) lo = s.pose.wp[p];
      const floor = s.baseY + 0.03 * s.rig.scale;
      if (lo < floor) { s.pose.pos[1] += floor - lo; SK.fk(s.rig, s.pose); }
      s.dirty = true;
      if (f >= 1 && s.fallY - 4.9 * s.t * s.t <= s.baseY) { s.phase = CPHASE.REST; s.t = 0; s.baseY = s.pose.pos[1]; }
    } else if (s.phase === CPHASE.REST) {
      if (s.t >= o.keep) { s.phase = CPHASE.SINK; s.t = 0; }
    } else if (s.phase === CPHASE.SINK) {
      const f = Math.min(1, s.t / o.sink);
      s.fade = f;
      s.pose.pos[1] = s.baseY - o.sinkDepth * s.rig.scale * sstep(0, 1, f);
      SK.fk(s.rig, s.pose); s.dirty = true;
      if (f >= 1) { corpseRelease(cm, i); cm.released[nr++] = i; }
    }
  }
  return nr;
}
