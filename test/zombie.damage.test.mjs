// node --test test/zombie.damage.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as SK from '../zombies/zombie/skeleton.js?v=3';
import * as A from '../zombies/zombie/anim.js?v=3';
import * as D from '../zombies/zombie/damage.js?v=3';
import { DISMEMBER, SEV, CORPSE, ZONE_MULT } from '../zombies/data/zombieAnim.js?v=3';

const { BONE: B, ZONE } = SK;
const rig = SK.canonicalRig();
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// an animated zombie (walking, mid-stride) so wound re-projection is tested on non-rest poses
function liveZombie(seed = 1, frames = 150, mode = 'walk') {
  const st = A.createAnimState(seed), pose = SK.createPose(), inp = A.createAnimInput();
  inp.mode = mode; inp.attack = 'swipe';
  for (let i = 0; i < frames; i++) { inp.z = i / 72 * 0.8; inp.lookZ = inp.z + 2; A.animate(st, rig, pose, inp, 1 / 72); }
  return { st, pose, inp };
}
const hit = SK.createHit();
// shoot at a bone of the pose from a random direction; returns true when it hit
function shoot(pose, bone, r) {
  const b3 = bone * 3, t = SK.TAIL[bone] >= 0 ? SK.TAIL[bone] * 3 : b3;
  const tx = (pose.wp[b3] + pose.wp[t]) / 2, ty = (pose.wp[b3 + 1] + pose.wp[t + 1]) / 2, tz = (pose.wp[b3 + 2] + pose.wp[t + 2]) / 2;
  const a = r() * Math.PI * 2, e = (r() - 0.5) * 0.8;
  const ox = tx + Math.cos(a) * Math.cos(e) * 3, oy = ty + Math.sin(e) * 3, oz = tz + Math.sin(a) * Math.cos(e) * 3;
  return SK.rayZones(rig, pose, ox, oy, oz, tx - ox, ty - oy, tz - oz, 10, hit) ? [tx - ox, ty - oy, tz - oz] : null;
}

test('zone multipliers come from data', () => {
  assert.equal(D.zoneMultiplier(ZONE.HEAD), ZONE_MULT.bullet[0]);
  assert.equal(D.zoneMultiplier(ZONE.ARM_L, 'melee'), ZONE_MULT.melee[2]);
  assert.equal(D.zoneMultiplier(ZONE.LEG_R, 'explosive'), 1);
});

test('wounds land within 2 cm of the hit point when re-projected through the bone, in animated poses', () => {
  const r = rng(7);
  let worst = 0, n = 0;
  for (let k = 0; k < 6; k++) {
    const { pose } = liveZombie(k + 1, 60 + k * 37, k % 2 ? 'walk' : 'attack');
    for (let j = 0; j < 40; j++) {
      const bone = [B.HEAD, B.CHEST, B.SPINE, B.UPPER_ARM_L, B.FORE_ARM_R, B.THIGH_L, B.SHIN_R, B.HIPS][j % 8];
      if (!shoot(pose, bone, r)) continue;
      const ds = D.createDamageState();
      const res = D.registerHit(ds, rig, pose, hit.bone, hit.zone, hit.point[0], hit.point[1], hit.point[2], 0, 0, -1, 10, 0.5, false);
      assert.ok(res & D.HIT.WOUND);
      const w = ds.wounds;
      const out = new Float32Array(3);
      D.bindToWorld(rig, pose, hit.bone, w[0], w[1], w[2], out, 0);
      worst = Math.max(worst, dist(out, hit.point)); n++;
      assert.ok(w[3] > 0.01 && w[3] < 0.08);
    }
  }
  assert.ok(n > 150, `hits ${n}`);
  assert.ok(worst < 0.02, `worst re-projection error ${worst}`);
  // and the wound is glued to the body: after the pose moves on it follows the bone
  const z = liveZombie(3, 100);
  assert.ok(shoot(z.pose, B.CHEST, r));
  const ds = D.createDamageState();
  D.registerHit(ds, rig, z.pose, hit.bone, hit.zone, hit.point[0], hit.point[1], hit.point[2], 0, 0, -1, 10, 0.5, false);
  const before = new Float32Array(3), after = new Float32Array(3);
  D.bindToWorld(rig, z.pose, hit.bone, ds.wounds[0], ds.wounds[1], ds.wounds[2], before, 0);
  for (let i = 0; i < 30; i++) { z.inp.z += 0.8 / 72; A.animate(z.st, rig, z.pose, z.inp, 1 / 72); }
  D.bindToWorld(rig, z.pose, hit.bone, ds.wounds[0], ds.wounds[1], ds.wounds[2], after, 0);
  const moved = dist(before, after), chestMoved = Math.hypot(z.pose.wp[6] - z.pose.pwp[6], 0, 0) ;
  assert.ok(moved > 0.2 && Number.isFinite(chestMoved), `wound travelled with the body ${moved}`);
});

test('keeps the 4 most significant wounds; nearby hits merge', () => {
  const { pose } = liveZombie(2, 90);
  const ds = D.createDamageState();
  const pts = [[B.CHEST, 10], [B.THIGH_L, 5], [B.UPPER_ARM_R, 30], [B.SHIN_L, 8], [B.HEAD, 50], [B.FORE_ARM_L, 2]];
  for (const [b, dmg] of pts) {
    const b3 = b * 3;
    D.registerHit(ds, rig, pose, b, 1, pose.wp[b3], pose.wp[b3 + 1], pose.wp[b3 + 2], 0, 0, -1, dmg, 0.4, false);
  }
  const sig = Array.from(ds.woundSig).sort((a, b) => b - a);
  // significance = damage * (0.5 + power): kept 50, 30, 10, 8 -> the 5 and 2 dropped
  assert.deepEqual(sig.map((s) => Math.round(s / 0.9)), [50, 30, 10, 8]);
  const before = Array.from(ds.wounds);
  const b3 = B.HEAD * 3;
  D.registerHit(ds, rig, pose, B.HEAD, 0, pose.wp[b3] + 0.005, pose.wp[b3 + 1], pose.wp[b3 + 2], 0, 0, -1, 5, 0.4, false);
  const k = ds.woundSig.indexOf(Math.max(...ds.woundSig));
  assert.ok(ds.wounds[k * 4 + 3] > before[k * 4 + 3], 'merged wound grew');
  assert.ok(ds.blood > 0.2 && ds.blood <= 1);
});

test('dismemberment thresholds: forearm, whole arm, shin (-> crawler); stumps and gib requests', () => {
  const { pose } = liveZombie(4, 80);
  const at = (b) => [pose.wp[b * 3], pose.wp[b * 3 + 1], pose.wp[b * 3 + 2]];
  // forearm: below the damage threshold nothing happens; enough damage but weak weapon: nothing; both: severed
  let ds = D.createDamageState();
  let p = at(B.FORE_ARM_L);
  let r = D.registerHit(ds, rig, pose, B.FORE_ARM_L, ZONE.ARM_L, ...p, 0, 0, -1, DISMEMBER.forearm.dmg - 1, 2, false);
  assert.equal(r & D.HIT.SEVER, 0);
  r = D.registerHit(ds, rig, pose, B.FORE_ARM_L, ZONE.ARM_L, ...p, 0, 0, -1, 5, DISMEMBER.forearm.power - 0.1, false);
  assert.equal(r & D.HIT.SEVER, 0, 'weak weapon does not sever');
  r = D.registerHit(ds, rig, pose, B.HAND_L, ZONE.ARM_L, ...at(B.HAND_L), 0, 0, -1, 5, DISMEMBER.forearm.power, false);
  assert.ok(r & D.HIT.SEVER);
  assert.equal(ds.severed, SEV.FOREARM_L);
  assert.equal(ds.nGibs, 1); assert.equal(ds.gibs[0].kind, 'forearm');
  assert.ok(ds.gibs[0].vy > 0 && ds.gibs[0].vz < 0, 'gib flies along the shot, upwards');
  assert.ok(ds.woundSig.some((s) => s >= 1e6), 'stump wound');
  // arm at the shoulder
  ds = D.createDamageState();
  r = D.registerHit(ds, rig, pose, B.UPPER_ARM_R, ZONE.ARM_R, ...at(B.UPPER_ARM_R), 0, 0, -1, DISMEMBER.arm.dmg, DISMEMBER.arm.power, false);
  assert.ok(r & D.HIT.SEVER); assert.equal(ds.severed, SEV.ARM_R);
  // shin -> crawler, once
  ds = D.createDamageState();
  r = D.registerHit(ds, rig, pose, B.SHIN_R, ZONE.LEG_R, ...at(B.SHIN_R), 0, 0, -1, DISMEMBER.shin.dmg, DISMEMBER.shin.power, false);
  assert.ok(r & D.HIT.CRAWL); assert.equal(ds.crawler, true); assert.equal(ds.severed, SEV.SHIN_R);
  r = D.registerHit(ds, rig, pose, B.FOOT_L, ZONE.LEG_L, ...at(B.FOOT_L), 0, 0, -1, DISMEMBER.shin.dmg, 2, false);
  assert.ok(r & D.HIT.SEVER); assert.equal(r & D.HIT.CRAWL, 0, 'already crawling');
  // thighs never sever
  ds = D.createDamageState();
  r = D.registerHit(ds, rig, pose, B.THIGH_L, ZONE.LEG_L, ...at(B.THIGH_L), 0, 0, -1, 500, 5, false);
  assert.equal(ds.severed, 0);
  // scale mask
  const s = new Float32Array(18);
  D.scaleMask(SEV.FOREARM_L | SEV.SHIN_R | SEV.HEAD, s);
  assert.equal(s[B.FORE_ARM_L], 0); assert.equal(s[B.SHIN_R], 0); assert.equal(s[B.HEAD], 0); assert.equal(s[B.CHEST], 1);
});

test('lethal headshots: head pop at high power (gibs, mist), crater below', () => {
  const { pose } = liveZombie(5, 70);
  const h = [pose.wp[B.HEAD * 3], pose.wp[B.HEAD * 3 + 1] + 0.05, pose.wp[B.HEAD * 3 + 2]];
  let ds = D.createDamageState();
  let r = D.registerHit(ds, rig, pose, B.HEAD, ZONE.HEAD, ...h, 0, 0, -1, 250, DISMEMBER.headPopPower, true);
  assert.ok(r & D.HIT.HEAD_POP); assert.ok(ds.headless); assert.ok(ds.severed & SEV.HEAD);
  assert.ok(ds.nGibs >= 4 && ds.gibs.slice(0, ds.nGibs).some((g) => g.kind === 'mist'));
  assert.equal(ds.blood, 1);
  ds = D.createDamageState();
  r = D.registerHit(ds, rig, pose, B.HEAD, ZONE.HEAD, ...h, 0, 0, -1, 250, DISMEMBER.headPopPower - 0.5, true);
  assert.ok(r & D.HIT.CRATER); assert.ok(!ds.headless);
  assert.ok(Math.max(...[3, 7, 11, 15].map((i) => ds.wounds[i])) >= DISMEMBER.craterRadius * 0.99);
  ds = D.createDamageState();
  r = D.registerHit(ds, rig, pose, B.HEAD, ZONE.HEAD, ...h, 0, 0, -1, 50, 3, false);
  assert.equal(r & (D.HIT.HEAD_POP | D.HIT.CRATER), 0, 'non-lethal headshot: just a wound');
});

test('blast severs limbs in range only', () => {
  const { pose } = liveZombie(6, 70);
  const ds = D.createDamageState();
  const f = B.SHIN_L * 3;
  const r = D.registerBlast(ds, rig, pose, pose.wp[f], pose.wp[f + 1], pose.wp[f + 2], 0.6, 300, 2.5);
  assert.ok(r & D.HIT.SEVER);
  assert.ok(ds.severed & SEV.SHIN_L);
  assert.equal(ds.severed & (SEV.ARM_L | SEV.ARM_R | SEV.FOREARM_L | SEV.FOREARM_R), 0, 'arms out of range');
});

// ------------------------------------------------------------------------------------------------ corpses
function kill(cm, seed, x = 0, tag = seed, power = 1) {
  const z = liveZombie(seed, 60);
  // move it so corpses do not overlap (not required, just tidy)
  const c = SK.BONE.CHEST * 3;
  return { idx: D.corpseStart(cm, rig, z.pose, 1 / 72, z.pose.wp[c] + x * 0, z.pose.wp[c + 1], z.pose.wp[c + 2], 0, 0, -1, power, tag), z };
}

test('ragdoll hand-over starts from the live pose (no pop) and inherits its velocity', () => {
  const cm = D.createCorpses({ ragdolls: 2, corpses: 4 });
  const { idx, z } = kill(cm, 1);
  const s = cm.slots[idx];
  assert.equal(s.phase, D.CPHASE.RAGDOLL);
  const live = Float32Array.from(z.pose.wp);
  D.corpseUpdate(cm, 1 / 72);
  let worst = 0;
  for (let i = 0; i < 23; i++) worst = Math.max(worst, dist([live[i * 3], live[i * 3 + 1], live[i * 3 + 2]], [s.pose.wp[i * 3], s.pose.wp[i * 3 + 1], s.pose.wp[i * 3 + 2]]));
  // one frame of motion: walking ~0.8 m/s, plus the shot impulse near the chest (2.6 m/s / 72 Hz = 3.6 cm)
  assert.ok(worst < 0.06, `first ragdoll frame moved a point by ${worst} m`);
  // the shot pushes the chest back (-z)
  for (let i = 0; i < 20; i++) D.corpseUpdate(cm, 1 / 72);
  assert.ok(s.pose.wp[SK.BONE.CHEST * 3 + 2] < live[SK.BONE.CHEST * 3 + 2]);
});

test('ragdoll limit: extra deaths fall procedurally; every corpse ends lying on the floor', () => {
  const cm = D.createCorpses({ ragdolls: 2, corpses: 6 });
  const idx = [];
  for (let k = 0; k < 4; k++) idx.push(kill(cm, k + 1).idx);
  assert.equal(cm.activeRagdolls, 2);
  assert.deepEqual(idx.map((i) => cm.slots[i].phase), [D.CPHASE.RAGDOLL, D.CPHASE.RAGDOLL, D.CPHASE.FALL, D.CPHASE.FALL]);
  for (let t = 0; t < 9 && idx.some((i) => cm.slots[i].phase < D.CPHASE.REST); t += 1 / 72) D.corpseUpdate(cm, 1 / 72);
  for (const i of idx) {
    const s = cm.slots[i];
    assert.equal(s.phase, D.CPHASE.REST);
    const head = s.pose.wp[SK.BONE.HEAD * 3 + 1], chest = s.pose.wp[SK.BONE.CHEST * 3 + 1];
    assert.ok(head < 0.45 && chest < 0.45, `slot ${i} lying: head ${head.toFixed(2)} chest ${chest.toFixed(2)}`);
    for (let p = 0; p < 23; p++) assert.ok(s.pose.wp[p * 3 + 1] > -0.05, `slot ${i} point ${p} below floor ${s.pose.wp[p * 3 + 1]}`);
  }
  assert.equal(cm.activeRagdolls, 0, 'ragdolls returned to the pool once settled');
});

test('corpse lifecycle: settle -> rest (keep) -> sink/fade -> released; oldest recycled when full', () => {
  const keep = 2, sink = 1;
  const cm = D.createCorpses({ ragdolls: 1, corpses: 2, keep, sink });
  const { idx } = kill(cm, 3, 0, 'a');
  const s = cm.slots[idx];
  let t = 0, restAt = -1, sinkAt = -1, relAt = -1;
  for (; t < 20 && relAt < 0; t += 1 / 72) {
    const n = D.corpseUpdate(cm, 1 / 72);
    if (restAt < 0 && s.phase === D.CPHASE.REST) restAt = t;
    if (sinkAt < 0 && s.phase === D.CPHASE.SINK) sinkAt = t;
    if (n) { assert.equal(cm.released[0], idx); relAt = t; }
  }
  assert.ok(restAt > 0 && Math.abs(sinkAt - restAt - keep) < 0.03, `rest ${restAt} sink ${sinkAt}`);
  assert.ok(Math.abs(relAt - sinkAt - sink) < 0.03, `released ${relAt}`);
  assert.equal(s.active, false); assert.equal(s.fade, 1);
  // recycling
  kill(cm, 1, 0, 'x'); kill(cm, 2, 0, 'y');
  const r = kill(cm, 3, 0, 'z');
  assert.equal(cm.recycledTag, 'x');
  assert.equal(cm.slots[r.idx].tag, 'z');
  assert.ok(cm.activeRagdolls <= 1);
});

test('ragdolls respect wall planes', () => {
  const cm = D.createCorpses({ ragdolls: 1, corpses: 1 });
  const z = liveZombie(8, 60);
  // wall 0.25 m behind the chest (facing +z: shot pushes it back towards -z), normal pointing at the zombie
  const c = SK.BONE.CHEST * 3, wz = z.pose.wp[c + 2] - 0.25;
  const walls = new Float32Array([0, wz, 0, 1, 3, 2.5]);
  D.corpseStart(cm, rig, z.pose, 1 / 72, z.pose.wp[c], z.pose.wp[c + 1], z.pose.wp[c + 2], 0, 0, -1, 2.5, 'w');
  let minZ = 9;
  for (let t = 0; t < 4; t += 1 / 72) {
    D.corpseUpdate(cm, 1 / 72, walls);
    for (let p = 0; p < 23; p++) minZ = Math.min(minZ, cm.slots[0].pose.wp[p * 3 + 2]);
  }
  assert.ok(minZ > wz - 0.01, `stays in front of the wall: ${minZ.toFixed(3)} vs ${wz.toFixed(3)}`);
  assert.equal(CORPSE.ragdolls > 0, true);
});

test('procedural fall to the side also ends lying on the floor', () => {
  const cm = D.createCorpses({ ragdolls: 0, corpses: 2 });
  for (const [dx, dz] of [[1, 0.2], [-1, 0.1]]) {
    const z = liveZombie(3, 60);
    const i = D.corpseStart(cm, rig, z.pose, 1 / 72, 0, 1.2, 0, dx, 0, dz, 1.2, 'side');
    assert.equal(cm.slots[i].phase, D.CPHASE.FALL);
    for (let k = 0; k < 100; k++) D.corpseUpdate(cm, 1 / 72);
    const wp = cm.slots[i].pose.wp;
    assert.ok(wp[B.CHEST * 3 + 1] < 0.45 && wp[B.HEAD * 3 + 1] < 0.45, `chest ${wp[B.CHEST * 3 + 1]} head ${wp[B.HEAD * 3 + 1]}`);
    for (let p = 0; p < 23; p++) assert.ok(wp[p * 3 + 1] > -0.01);
  }
});
