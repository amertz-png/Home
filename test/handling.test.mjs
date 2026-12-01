// node --test test/handling.test.mjs — weapon/handling.js: recoil springs, weight/lag, two-hand aim, shoulder, haptics.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../zombies/weapon/handling.js';
import { WEAPONS } from '../zombies/data/weapons.js';
import { HANDLING, HANDLING_GLOBAL as HG } from '../zombies/data/handling.js';

const DEG = 180 / Math.PI;
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const qrot = (q, v) => { const [x, y, z] = v, [qx, qy, qz, qw] = q, tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x); return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx]; };
const qaxis = (x, y, z, a) => { const l = Math.hypot(x, y, z), s = Math.sin(a / 2) / l; return [x * s, y * s, z * s, Math.cos(a / 2)]; };
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qangle = (q) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
// muzzle pitch / yaw relative to the hand (degrees), from the gun's transform in ray space
const localPitch = (s) => Math.asin(Math.max(-1, Math.min(1, qrot(s.localQuat, [0, 0, -1])[1]))) * DEG;
const localYaw = (s) => { const d = qrot(s.localQuat, [0, 0, -1]); return Math.atan2(d[0], -d[2]) * DEG; }; // + = right
const finite = (a) => { for (const x of a) if (!Number.isFinite(x)) return false; return true; };

function rig(id, opts = {}) {
  const p = H.paramsFor(id), s = H.createHandling(), inp = H.createInput();
  inp.params = p; inp.mainPos.set([0.2, 1.4, -0.3]); inp.headPos.set([0, 1.6, 0.5]); inp.weight = opts.weight || 'weighted';
  return { p, s, inp };
}
const CLASS_IDS = ['pistol', 'revolver', 'sawed', 'smg', 'pump', 'dmr', 'ar', 'lmg', 'gl', 'plasma', 'flame', 'rail', 'orb', 'xbow'];

test('data covers all 21 weapons and resolves', () => {
  assert.equal(WEAPONS.length, 21);
  for (const w of WEAPONS) {
    assert.ok(HANDLING[w.id], `missing handling for ${w.id}`);
    const p = H.paramsFor(w);
    assert.ok(p.recoil.kTrans > 0 && p.recoil.kRot > 0 && p.posHz > 0 && p.rotHz > 0, w.id);
    assert.ok(p.reload && p.haptic, w.id);
  }
});

test('recoil springs settle and never explode at 72/90/120 Hz and 50 ms frames', () => {
  for (const id of CLASS_IDS) for (const hz of [72, 90, 120, 20]) {
    const { p, s, inp } = rig(id), dt = 1 / hz, R = rng(7); H.step(s, inp, dt);
    const gap = 60 / WEAPONS.find((w) => w.id === id).rpm; let cool = 0, fired = 0, maxAbs = 0;
    const tEnd = 15 * gap + 3;
    for (let t = 0; t < tEnd; t += dt) {
      if (fired < 15) { cool -= dt; while (cool <= 0 && fired < 15) { H.fire(s, p, R); fired++; cool += gap; } }
      H.step(s, inp, dt);
      assert.ok(finite(s.pos) && finite(s.quat) && finite(s.rec), `${id} @${hz}Hz non-finite`);
      maxAbs = Math.max(maxAbs, Math.abs(localPitch(s)));
    }
    assert.ok(maxAbs < HG.maxRise + 1, `${id} @${hz}Hz pitch ${maxAbs}`);
    assert.ok(Math.abs(localPitch(s)) < 0.3 && Math.abs(localYaw(s)) < 0.3, `${id} @${hz}Hz did not settle: ${localPitch(s)} ${localYaw(s)}`);
    assert.ok(Math.hypot(s.localPos[0], s.localPos[1], s.localPos[2]) < 0.002, `${id} @${hz}Hz offset`);
  }
});

test('single shot response is frame-rate independent', () => {
  const sample = (hz) => { const { p, s, inp } = rig('pistol'), dt = 1 / hz; H.step(s, inp, dt); H.fire(s, p, () => 0.5); const out = []; let t = 0, next = 0.05; while (t < 0.6) { H.step(s, inp, dt); t += dt; if (t >= next - 1e-9) { out.push(localPitch(s)); next += 0.05; } } return out; };
  const a = sample(120), b = sample(72), c = sample(20);
  // sample times differ by up to one frame, so compare against the 120 Hz curve loosely
  for (let i = 1; i < a.length; i++) { assert.ok(Math.abs(a[i] - b[i]) < 1.6, `72Hz t=${(i + 1) * 0.05}: ${a[i]} vs ${b[i]}`); assert.ok(Math.abs(a[i] - c[i]) < 2.2, `20Hz t=${(i + 1) * 0.05}: ${a[i]} vs ${c[i]}`); }
});

test('a pistol shot rises visibly and recovers in a plausible time', () => {
  const { p, s, inp } = rig('pistol'), dt = 1 / 90; H.step(s, inp, dt); H.fire(s, p, () => 0.5);
  let peak = 0, tPeak = 0, t = 0, kickPeak = 0;
  for (; t < 1; t += dt) { H.step(s, inp, dt); const pt = localPitch(s); if (pt > peak) { peak = pt; tPeak = t; } kickPeak = Math.max(kickPeak, s.localPos[2]); if (t > 0.35 && t < 0.36) assert.ok(pt < peak * 0.15, `still ${pt} of ${peak} at 0.35 s`); }
  assert.ok(peak > 4 && peak < 14, `peak ${peak}`); assert.ok(tPeak > 0.02 && tPeak < 0.12, `peak at ${tPeak}`);
  assert.ok(kickPeak > 0.008, `kick ${kickPeak}`);
  assert.ok(Math.abs(localPitch(s)) < 0.2, 'recovered');
});

test('sustained automatic fire climbs, then recovers after the pause', () => {
  const { p, s, inp } = rig('ar'), dt = 1 / 90, R = rng(3); H.step(s, inp, dt);
  const gap = 60 / 600; let cool = 0, fired = 0, early = 0, late = 0, maxClimb = 0;
  for (let t = 0; t < 5; t += dt) {
    if (fired < 30) { cool -= dt; while (cool <= 0 && fired < 30) { H.fire(s, p, R); fired++; cool += gap; } }
    H.step(s, inp, dt); maxClimb = Math.max(maxClimb, s.climb * DEG);
    if (fired >= 2 && fired <= 4) early = Math.max(early, localPitch(s));
    if (fired >= 25 && fired < 30) late = Math.max(late, localPitch(s));
  }
  assert.ok(late > early * 1.6, `climb: early ${early} late ${late}`);
  assert.ok(maxClimb > 2, `climb channel ${maxClimb}`);
  assert.ok(Math.abs(localPitch(s)) < 0.5, `recovered ${localPitch(s)}`);
});

// geometry for the hold tests: rifle in the right hand pointing -Z
function hold(id, mode) {
  const r = rig(id), { p, inp } = r, h = p.handling;
  if (mode !== 'one') { inp.supportGrip = true; inp.supportPos.set([0.2 + h.support[0], 1.4 + h.support[1], -0.3 + h.support[2]]); }
  if (mode === 'shoulder') { // put the head so the estimated pocket sits on the butt
    const st = [0.2 + h.stock[0], 1.4 + h.stock[1], -0.3 + h.stock[2]];
    inp.headPos.set([st[0] - HG.shoulderSide, st[1] + HG.shoulderDrop, st[2] + HG.shoulderFwd]);
  }
  return r;
}
function peakRise(id, mode, shots = 1) {
  const { p, s, inp } = hold(id, mode), dt = 1 / 90;
  for (let i = 0; i < 60; i++) H.step(s, inp, dt); // settle the hold blends
  if (mode === 'shoulder') assert.ok(s.shouldered, `${id} should be shouldered`);
  if (mode !== 'one') assert.ok(s.twoHanded, `${id} should be two-handed`);
  let peak = 0, peakYaw = 0, base = localPitch(s); const R = rng(11);
  for (let i = 0; i < 90; i++) { if (i % 9 === 0 && i / 9 < shots) H.fire(s, p, R); H.step(s, inp, dt); peak = Math.max(peak, localPitch(s) - base); peakYaw = Math.max(peakYaw, Math.abs(localYaw(s))); }
  return { peak, peakYaw };
}
test('one-handed rise > two-handed > shouldered', () => {
  for (const id of ['ar', 'pump', 'dmr', 'smg']) {
    const one = peakRise(id, 'one', 5), two = peakRise(id, 'two', 5), sh = peakRise(id, 'shoulder', 5);
    assert.ok(one.peak > two.peak * 1.3 && two.peak > sh.peak * 1.2, `${id}: ${one.peak} ${two.peak} ${sh.peak}`);
    assert.ok(one.peakYaw > sh.peakYaw, `${id} yaw ${one.peakYaw} ${sh.peakYaw}`);
  }
  const pOne = peakRise('pistol', 'one'), pTwo = peakRise('pistol', 'two'); // cup grip steadies a pistol
  assert.ok(pOne.peak > pTwo.peak * 1.2, `pistol ${pOne.peak} ${pTwo.peak}`);
});

test("'direct' mode has zero lag (recoil only)", () => {
  const { s, inp } = rig('lmg', { weight: 'direct' }), dt = 1 / 72;
  for (let i = 0; i < 300; i++) {
    const t = i * dt; inp.mainPos.set([Math.sin(t * 9) * 0.4, 1.3 + Math.cos(t * 7) * 0.3, -0.3]);
    inp.mainQuat.set(qmul(qaxis(0, 1, 0, Math.sin(t * 6) * 1.2), qaxis(1, 0, 0, Math.cos(t * 5) * 0.6)));
    H.step(s, inp, dt);
    assert.ok(Math.hypot(...s.localPos) < 1e-9 && qangle(s.localQuat) < 1e-6, `lag at step ${i}`);
    assert.ok(Math.abs(s.pos[0] - inp.mainPos[0]) < 1e-9);
  }
});

test('weighted lag stays inside hard limits under violent hand motion (any frame rate)', () => {
  for (const id of ['pistol', 'lmg', 'orb', 'flame']) for (const dtBase of [1 / 120, 1 / 72, 0.05]) {
    const { p, s, inp } = rig(id), R = rng(5); let maxPos = 0, maxRot = 0, moved = 0;
    for (let i = 0; i < 400; i++) {
      const dt = dtBase * (0.6 + 0.8 * R()), t = i * dtBase;
      inp.mainPos.set([Math.sin(t * 25) * 0.5 + (R() - 0.5) * 0.05, 1.3 + Math.sin(t * 31) * 0.4, -0.3 + Math.cos(t * 17) * 0.3]);
      inp.mainQuat.set(qmul(qaxis(0, 1, 0, Math.sin(t * 22) * 2), qaxis(1, 0.3, 0, Math.cos(t * 19) * 1.5)));
      H.step(s, inp, dt);
      const g = qrot(inp.mainQuat, p.handling.grip), gt = [inp.mainPos[0] + g[0], inp.mainPos[1] + g[1], inp.mainPos[2] + g[2]];
      maxPos = Math.max(maxPos, Math.hypot(s.gripC[0] - gt[0], s.gripC[1] - gt[1], s.gripC[2] - gt[2]));
      maxRot = Math.max(maxRot, qangle(s.localQuat) * DEG);
      moved = Math.max(moved, maxPos);
      assert.ok(finite(s.pos) && finite(s.quat));
    }
    assert.ok(maxPos <= HG.maxLagPos + 1e-9, `${id} dt ${dtBase}: pos lag ${maxPos}`);
    assert.ok(maxRot <= HG.maxLagRot + 1e-6, `${id} dt ${dtBase}: rot lag ${maxRot}`);
    assert.ok(moved > 0.003, `${id}: weight should be felt (${moved})`);
  }
});

test('heavier guns lag more; lag recovers after the hand stops', () => {
  const lagOf = (id) => { const { s, inp } = rig(id), dt = 1 / 90; H.step(s, inp, dt); let m = 0;
    for (let i = 0; i < 30; i++) { inp.mainPos[0] += 1.5 * dt; H.step(s, inp, dt); } // 1.5 m/s sweep, then stop
    for (let i = 0; i < 6; i++) { H.step(s, inp, dt); m = Math.max(m, Math.hypot(...s.localPos)); }
    for (let i = 0; i < 120; i++) H.step(s, inp, dt);
    assert.ok(Math.hypot(...s.localPos) < 1e-4, `${id} settles`); return m; };
  assert.ok(lagOf('lmg') > lagOf('pistol') * 1.5);
});

test('two-handed aim follows main grip -> support grip', () => {
  for (const weight of ['direct', 'weighted']) {
    const { p, s, inp } = rig('ar', { weight }), dt = 1 / 90, h = p.handling;
    inp.supportGrip = true;
    const g = [0.2 + h.grip[0], 1.4 + h.grip[1], -0.3 + h.grip[2]];
    // support hand 35 cm away, swung 20 deg right and 10 deg up from the controller's own pointing
    const dir = [Math.sin(20 / DEG) * Math.cos(10 / DEG), Math.sin(10 / DEG), -Math.cos(20 / DEG) * Math.cos(10 / DEG)];
    inp.supportPos.set([g[0] + dir[0] * 0.35, g[1] + dir[1] * 0.35, g[2] + dir[2] * 0.35]);
    for (let i = 0; i < 120; i++) H.step(s, inp, dt);
    const sd = qrot(s.quat, p.supportDir);
    const err = Math.acos(Math.min(1, sd[0] * dir[0] + sd[1] * dir[1] + sd[2] * dir[2])) * DEG;
    assert.ok(err < 0.5, `${weight}: two-hand aim error ${err} deg`);
    assert.ok(s.muzzleDir[0] > 0.25, `${weight}: muzzle turned right ${[...s.muzzleDir]}`);
    // let go: back to the controller's own aim
    inp.supportGrip = false; for (let i = 0; i < 120; i++) H.step(s, inp, dt);
    assert.ok(Math.abs(s.muzzleDir[2] + 1) < 1e-3, `${weight}: one-handed again`);
  }
  // cup grip on a pistol does not steer
  const { s, inp } = rig('pistol', { weight: 'direct' }); inp.supportGrip = true; inp.supportPos.set([0.5, 1.6, -0.6]);
  for (let i = 0; i < 30; i++) H.step(s, inp, 1 / 90); assert.ok(Math.abs(s.muzzleDir[2] + 1) < 1e-6);
});

test('shoulder detection with hysteresis', () => {
  const { s, inp, p } = hold('ar', 'shoulder'), dt = 1 / 90, h = p.handling;
  H.step(s, inp, dt); assert.ok(s.shouldered);
  const base = [...inp.headPos];
  inp.headPos.set([base[0], base[1], base[2] - (HG.shoulderEnter + HG.shoulderExit) / 2]); H.step(s, inp, dt); assert.ok(s.shouldered, 'inside exit band stays shouldered');
  inp.headPos.set([base[0], base[1], base[2] - HG.shoulderExit - 0.02]); H.step(s, inp, dt); assert.ok(!s.shouldered, 'leaves');
  inp.headPos.set([base[0], base[1], base[2] - (HG.shoulderEnter + HG.shoulderExit) / 2]); H.step(s, inp, dt); assert.ok(!s.shouldered, 'must come inside enter to re-shoulder');
  const q = rig('pistol'); q.inp.headPos.set(base); H.step(q.s, q.inp, dt); assert.ok(!q.s.shouldered, 'no stock, no shoulder');
  assert.ok(h.stockLength > 0);
});

test('muzzle includes recoil, so the next shot goes where the gun points', () => {
  const { p, s, inp } = rig('revolver'), dt = 1 / 90; H.setMuzzle(s, 0.212, 0.04); H.step(s, inp, dt);
  const before = [...s.muzzleDir]; H.fire(s, p, () => 0.5); for (let i = 0; i < 4; i++) H.step(s, inp, dt);
  assert.ok(s.muzzleDir[1] > before[1] + 0.1, 'muzzle direction rose');
  const m = qrot(s.quat, [0, 0.04, -0.212]); assert.ok(Math.hypot(s.muzzlePos[0] - s.pos[0] - m[0], s.muzzlePos[1] - s.pos[1] - m[1], s.muzzlePos[2] - s.pos[2] - m[2]) < 1e-9);
});

test('left hand mirrors yaw', () => {
  const run = (left) => { const { p, s, inp } = rig('ar'); inp.left = left; H.step(s, inp, 1 / 90); for (let k = 0; k < 6; k++) { H.fire(s, p, () => 0.5); for (let i = 0; i < 9; i++) H.step(s, inp, 1 / 90); } return localYaw(s); };
  const r = run(false), l = run(true); assert.ok(Math.abs(r + l) < 1e-6 && Math.abs(r) > 0.05, `${r} ${l}`);
});

test('haptic patterns per class', () => {
  const pistol = { ...H.hapticFor('pistol', 'fire').main }, shotgun = { ...H.hapticFor('pump', 'fire').main };
  assert.ok(pistol.ms < 25 && pistol.strength > 0.6, 'sharp pistol snap');
  assert.ok(shotgun.ms >= 60 && shotgun.strength >= 0.95, 'heavy shotgun thump');
  assert.equal(H.hapticFor('pump', 'fire').support.strength, 0);
  assert.ok(H.hapticFor('pump', 'fire', 1, true).support.strength > 0.5, 'support hand feels it');
  const auto = { ...H.hapticFor('smg', 'fire_auto').main }; assert.ok(auto.strength > 0.2 && auto.ms < 40);
  const dry = { ...H.hapticFor('pistol', 'dry_fire').main }; assert.ok(dry.strength < 0.4 && dry.ms <= 10);
  const tick = { ...H.hapticFor('ar', 'mag_out').main }, seat = { ...H.hapticFor('ar', 'mag_in').main };
  assert.ok(tick.strength < seat.strength, 'soft tick vs seat'); assert.ok(H.hapticFor('ar', 'mag_in').support.strength > 0);
  const slow = { ...H.hapticFor('machete', 'melee', 1.5).main }, fast = { ...H.hapticFor('machete', 'melee', 6).main };
  assert.ok(fast.strength > slow.strength && fast.ms >= slow.ms, 'melee scales with speed');
  assert.equal(H.hapticFor('machete', 'fire').main.strength, 0);
});

test('step does not allocate per frame (smoke: 200k steps run quickly)', () => {
  const { p, s, inp } = rig('ar'); inp.supportGrip = true; inp.supportPos.set([0.2, 1.43, -0.61]); const t0 = performance.now();
  for (let i = 0; i < 200000; i++) { if (i % 9 === 0) H.fire(s, p); H.step(s, inp, 1 / 90); }
  assert.ok(performance.now() - t0 < 4000);
});
