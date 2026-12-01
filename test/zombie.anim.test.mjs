// node --test test/zombie.anim.test.mjs
// Text visualiser: ZVIZ=<gait> node test/zombie.anim.test.mjs   (gaits: shamble limp jog sprint crawl, or swipe / climb)
// prints root, foot, hand and head positions + contact states over ~1.5 cycles, then runs the tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as SK from '../zombies/zombie/skeleton.js?v=3';
import * as A from '../zombies/zombie/anim.js?v=3';
import { ATTACKS, GAITS, SEV } from '../zombies/data/zombieAnim.js?v=3';

const { BONE: B } = SK;
const rig = SK.canonicalRig();

function setup(seed = 3) {
  return { st: A.createAnimState(seed), pose: SK.createPose(), inp: A.createAnimInput() };
}
const P = new Float64Array(3);
const v3 = (a, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function qangle(a, b, i) { // angle between two unit quats of bone i
  const d = Math.abs(a[i * 4] * b[i * 4] + a[i * 4 + 1] * b[i * 4 + 1] + a[i * 4 + 2] * b[i * 4 + 2] + a[i * 4 + 3] * b[i * 4 + 3]);
  return 2 * Math.acos(Math.min(1, d));
}
function finite(pose) { for (const v of pose.wp) if (!Number.isFinite(v)) return false; for (const v of pose.q) if (!Number.isFinite(v)) return false; return true; }

// ------------------------------------------------------------------------------------------------ visualiser
function visualise(kind) {
  const { st, pose, inp } = setup(5);
  const dt = 1 / 72, crawl = kind === 'crawl';
  inp.gait = crawl ? 'crawl' : (kind === 'swipe' || kind === 'climb') ? 'shamble' : kind;
  const v = { shamble: 0.7, limp: 0.5, jog: 1.9, sprint: 3.4, crawl: 0.45 }[kind] || 0;
  if (crawl) inp.severed = SEV.SHIN_L | SEV.SHIN_R;
  if (kind === 'climb') Object.assign(inp, { sillX: 0, sillZ: 0.42, sillNX: 0, sillNZ: 1, sillY: 0.85, sillDepth: 0.25, sillHalfWidth: 0.5 });
  const f = (a) => a.map((x) => x.toFixed(2).padStart(5)).join(' ');
  console.log(`# ${kind}: t | root z | footL xyz c | footR xyz c | handL xyz | handR xyz | head xyz | events`);
  for (let i = 0; i < 300; i++) {
    const t = i * dt;
    inp.z = v * t; inp.lookZ = inp.z + 3; inp.mode = v ? 'walk' : 'idle';
    if (kind === 'swipe') { inp.mode = t > 0.2 ? 'attack' : 'idle'; inp.lookZ = 1; }
    if (kind === 'climb') { inp.mode = 'climb'; inp.climb = Math.min(1, t / 3.5); }
    A.animate(st, rig, pose, inp, dt);
    if (i < 200 && i % 6 === 0 || i >= 200 && i % 20 === 0) {
      console.log(`${t.toFixed(2)} | ${st.rootZ.toFixed(2)} | ${f(v3(pose.wp, B.FOOT_L))} ${st.contact[0]} | ${f(v3(pose.wp, B.FOOT_R))} ${st.contact[1]} | ${f(v3(pose.wp, B.HAND_L))} | ${f(v3(pose.wp, B.HAND_R))} | ${f(v3(pose.wp, B.HEAD))} | ${st.events}`);
    }
  }
}
if (process.env.ZVIZ) visualise(process.env.ZVIZ);

// the world-fixed point of a planted effector for its contact state: heel pivot, flat ankle, ball pivot, (hand) wrist
function contactPoint(st, pose, f, out) {
  if (f >= 2) { const b3 = (f === 2 ? B.HAND_L : B.HAND_R) * 3; out[0] = pose.wp[b3]; out[1] = pose.wp[b3 + 1]; out[2] = pose.wp[b3 + 2]; return; }
  const c = st.contact[f];
  A.footPoint(rig, pose, f, c === 1 ? 1 : c === 3 ? 2 : 0, out, 0);
}

// walk at constant speed; returns { maxDrift, rootDist, footDist[2], plants }
function walkRun(gait, speed, dt, secs, seed = 3) {
  const { st, pose, inp } = setup(seed);
  inp.gait = gait;
  const crawl = gait === 'crawl';
  if (crawl) inp.severed = SEV.SHIN_L | SEV.SHIN_R;
  const eff = crawl ? [2, 3] : [0, 1];
  const seg = eff.map(() => ({ key: '', p: null }));
  const lastPlant = eff.map(() => null), footDist = [0, 0], rootAt = [[0, 0], [0, 0]];
  let maxDrift = 0, rootDist = 0, plants = 0, startZ = null, maxDriftAt = '';
  const n = Math.round(secs / dt);
  for (let i = 0; i <= n; i++) {
    inp.z = speed * i * dt; inp.lookZ = inp.z + 3;
    A.animate(st, rig, pose, inp, dt);
    assert.ok(finite(pose), 'finite pose');
    if (i * dt < 1.5) continue; // skip the start-up (accelerating from rest)
    if (startZ === null) startZ = st.rootZ;
    rootDist = st.rootZ - startZ;
    eff.forEach((f, k) => {
      // footfalls: distance between consecutive landings of this effector vs root travel between them
      if (st.events & [A.EV.FOOT_L, A.EV.FOOT_R, A.EV.HAND_L, A.EV.HAND_R][f]) {
        const pl = [st.plant[f * 3], st.plant[f * 3 + 2]];
        if (lastPlant[k]) footDist[k] += Math.hypot(pl[0] - lastPlant[k].x, pl[1] - lastPlant[k].z);
        else rootAt[k][0] = st.rootZ;
        rootAt[k][1] = st.rootZ;
        lastPlant[k] = { x: pl[0], z: pl[1] }; plants++;
      }
      if (!st.planted[f] || st.contact[f] === 0) { seg[k].key = ''; return; }
      contactPoint(st, pose, f, P);
      const key = st.plantId[f] + ':' + st.contact[f];
      if (seg[k].key !== key) {
        seg[k].key = key; seg[k].p = [P[0], P[1], P[2]];
      } else {
        const d = dist(seg[k].p, P);
        if (d > maxDrift) { maxDrift = d; maxDriftAt = `t=${(i * dt).toFixed(2)} f=${f} c=${st.contact[f]}`; }
      }
    });
  }
  return { maxDrift, rootDist, footDist, plants, maxDriftAt, rootAt };
}

// ------------------------------------------------------------------------------------------------ locomotion
const CASES = [['shamble', 0.4], ['shamble', 0.72], ['shamble', 1.0], ['limp', 0.5], ['jog', 1.9], ['jog', 2.4],
  ['sprint', 3.4], ['crawl', 0.3], ['crawl', 0.5]];

test('planted feet (and crawling hands) stay within 1.5 cm in world space, every gait and speed, 72 and 90 Hz', () => {
  for (const [g, v] of CASES) {
    for (const hz of [72, 90]) {
      const r = walkRun(g, v, 1 / hz, 8);
      assert.ok(r.plants >= 6, `${g} ${v} plants ${r.plants}`);
      assert.ok(r.maxDrift < 0.015, `${g} ${v} m/s @${hz}Hz: planted point moved ${(r.maxDrift * 100).toFixed(2)} cm (${r.maxDriftAt})`);
    }
  }
});

test('no skating: foot travel between footfalls matches root travel', () => {
  for (const [g, v] of CASES) {
    const r = walkRun(g, v, 1 / 72, 12);
    for (let k = 0; k < 2; k++) {
      // root travel between this foot's first and last measured footfall vs the distance between its footfalls
      const rd = r.rootAt[k][1] - r.rootAt[k][0], ratio = r.footDist[k] / rd;
      assert.ok(Math.abs(ratio - 1) < 0.04, `${g} ${v}: foot ${k} travelled ${r.footDist[k].toFixed(3)} m vs root ${rd.toFixed(3)} m`);
    }
  }
});

test('turning in place steps the feet (no foot slides while planted)', () => {
  const { st, pose, inp } = setup(4);
  inp.mode = 'idle';
  const ids0 = [st.plantId[0], st.plantId[1]];
  let maxDrift = 0; const seg = [{ key: '' }, { key: '' }];
  for (let i = 0; i < 72 * 4; i++) {
    inp.facing = Math.min(i / 72, 2) * 1.4; // turn 2.8 rad over 2 s, then stand
    A.animate(st, rig, pose, inp, 1 / 72);
    for (let f = 0; f < 2; f++) {
      if (!st.planted[f]) { seg[f].key = ''; continue; }
      contactPoint(st, pose, f, P);
      const key = st.plantId[f] + ':' + st.contact[f];
      if (seg[f].key !== key) { seg[f].key = key; seg[f].p = [P[0], P[1], P[2]]; } else maxDrift = Math.max(maxDrift, dist(seg[f].p, P));
    }
  }
  assert.ok(st.plantId[0] - ids0[0] >= 2 && st.plantId[1] - ids0[1] >= 2, `steps taken ${st.plantId[0] - ids0[0]}, ${st.plantId[1] - ids0[1]}`);
  assert.ok(maxDrift < 0.015, `drift ${maxDrift}`);
  // feet end up under the body, turned with it
  const yaw = st.yaw;
  for (let f = 0; f < 2; f++) assert.ok(Math.abs(Math.atan2(Math.sin(st.plantYaw[f] - yaw), Math.cos(st.plantYaw[f] - yaw))) < 0.5);
});

test('footfall events fire, the drag foot of a limp barely lifts, pelvis bobs with the legs', () => {
  const { st, pose, inp } = setup(9);
  inp.gait = 'limp';
  let evL = 0, evR = 0, maxY = [0, 0], minHip = 9, maxHip = 0;
  for (let i = 0; i < 72 * 8; i++) {
    inp.z = 0.5 * i / 72; inp.lookZ = inp.z + 3;
    A.animate(st, rig, pose, inp, 1 / 72);
    if (st.events & A.EV.FOOT_L) evL++; if (st.events & A.EV.FOOT_R) evR++;
    if (i > 144) {
      for (let f = 0; f < 2; f++) if (!st.planted[f]) maxY[f] = Math.max(maxY[f], pose.wp[(f ? SK.POINT.TOE_R : SK.POINT.TOE_L) * 3 + 1]);
      minHip = Math.min(minHip, pose.wp[1]); maxHip = Math.max(maxHip, pose.wp[1]);
    }
  }
  assert.ok(evL >= 6 && evR >= 6, `events ${evL} ${evR}`);
  const drag = st.limpLeft ? 0 : 1;
  assert.ok(maxY[drag] < 0.04 && maxY[drag] < maxY[1 - drag] - 0.04, `drag toe lift ${maxY[drag].toFixed(3)} vs good ${maxY[1 - drag].toFixed(3)}`);
  assert.ok(maxHip - minHip > 0.015 && maxHip - minHip < 0.2, `bob ${maxHip - minHip}`);
});

test('pose is continuous across mode changes (no joint jumps)', () => {
  const { st, pose, inp } = setup(11);
  const prev = new Float32Array(18 * 4);
  inp.planks = 2;
  const script = [[0, 'idle'], [1, 'walk'], [3, 'attack'], [4.2, 'walk'], [5, 'bash'], [7.5, 'stagger'], [8, 'idle'], [9, 'attack'],
    [9.3, 'walk'], [10, 'crawl'], [12, 'walk']];
  let worst = 0, worstAt = '', z = 0, k = 0;
  const dt = 1 / 72;
  for (let i = 0; i < 72 * 13; i++) {
    const t = i * dt;
    while (k + 1 < script.length && t >= script[k + 1][0]) k++;
    inp.mode = script[k][1];
    inp.attack = t < 6 ? 'swipe' : 'lunge';
    inp.crawl = t >= 10;
    if (inp.mode === 'walk' || inp.mode === 'crawl') z += (inp.crawl ? 0.4 : 0.8) * dt;
    inp.plankL.set([0.22, 1.0, z + 0.55]); inp.plankR.set([-0.22, 1.1, z + 0.55]);
    inp.z = z; inp.lookZ = z + 1.2; inp.lookY = 1.6; inp.facing = t > 8 && t < 9 ? 1 : 0;
    if (i === 72 * 6) A.hitReact(st, 1, 0, 0, -1, 1.2, 0.1, 1.3, z);
    A.animate(st, rig, pose, inp, dt);
    if (i > 0) {
      for (let b = 0; b < 18; b++) {
        if (pose.ws[b] === 0) continue;
        const a = qangle(prev, pose.wq, b);
        if (a > worst) { worst = a; worstAt = `t=${t.toFixed(2)} bone ${b} mode ${inp.mode}`; }
      }
    }
    prev.set(pose.wq);
  }
  // fastest legitimate motion: the swipe strike (~3 rad of forearm sweep in 0.16 s, sine ease-out: ~0.45 rad per frame
  // at 72 Hz at its start). A real discontinuity (IK flip, look-at flip, mode snap) is 1-3 rad.
  assert.ok(worst < 0.55, `largest per-frame bone rotation ${worst.toFixed(3)} rad at ${worstAt}`);
});

// ------------------------------------------------------------------------------------------------ attacks
function runAttack(kind, dt, opts = {}) {
  const { st, pose, inp } = setup(2);
  inp.attack = kind; inp.lookZ = 1; inp.lookY = 1.6;
  const log = [];
  let t = 0, strikeFrames = 0, strikeOutside = 0, inStrike = false;
  const order = [A.EV.WINDUP, A.EV.INTERRUPT, A.EV.STRIKE, A.EV.RECOVER, A.EV.ATTACK_END];
  for (let i = 0; t < (opts.secs || 2.5); i++) {
    inp.mode = t >= 0.1 && t < (opts.until ?? 9) ? 'attack' : 'idle';
    inp.attackHold = opts.hold ? t < opts.hold : false;
    if (opts.hitAt !== undefined && Math.abs(t - opts.hitAt) < dt / 2) A.hitReact(st, 1, 0, 0, -1, opts.hitPower || 1, 0, 1.3, 0);
    A.animate(st, rig, pose, inp, dt);
    t += dt;
    for (const e of order) if (st.events & e) { log.push([e, t]); if (e === A.EV.STRIKE) inStrike = true; if (e === A.EV.RECOVER) inStrike = false; }
    if (st.strikeActive) { strikeFrames++; if (!inStrike) strikeOutside++; }
    if (log.some((l) => l[0] === A.EV.ATTACK_END) && !opts.repeat) break;
  }
  return { log, strikeFrames, strikeOutside };
}

test('attack phases fire in order with the specified timings; the strike window is exclusive', () => {
  for (const kind of ['swipe', 'lunge', 'grab']) {
    for (const dt of [1 / 72, 1 / 90]) {
      const a = ATTACKS[kind];
      const { log, strikeFrames, strikeOutside } = runAttack(kind, dt);
      const names = log.map((l) => l[0]);
      assert.deepEqual(names, [A.EV.WINDUP, A.EV.STRIKE, A.EV.RECOVER, A.EV.ATTACK_END], `${kind} order`);
      const tw = log[0][1], ts = log[1][1], tr = log[2][1], te = log[3][1];
      assert.ok(Math.abs(ts - tw - a.windup) <= dt * 1.01, `${kind} windup ${ts - tw}`);
      assert.ok(Math.abs(tr - ts - a.strike) <= dt * 1.01, `${kind} strike ${tr - ts}`);
      assert.ok(Math.abs(te - tr - a.recover) <= dt * 1.01, `${kind} recover ${te - tr}`);
      assert.equal(strikeOutside, 0, 'strikeActive only between STRIKE and RECOVER');
      assert.ok(Math.abs(strikeFrames * dt - a.strike) <= dt * 1.5, `${kind} strike frames ${strikeFrames}`);
    }
  }
});

test('grab holds while attackHold, then recovers; long LOD frames still fire every event once, in order', () => {
  const g = runAttack('grab', 1 / 72, { hold: 1.2 });
  const ts = g.log.find((l) => l[0] === A.EV.STRIKE)[1], tr = g.log.find((l) => l[0] === A.EV.RECOVER)[1];
  assert.ok(Math.abs(tr - 1.2) < 0.03, `hold released at ${tr} (strike ${ts})`);
  for (const dt of [0.1, 0.25, 0.5]) {
    const r = runAttack('swipe', dt, { secs: 4 });
    assert.deepEqual(r.log.map((l) => l[0]), [A.EV.WINDUP, A.EV.STRIKE, A.EV.RECOVER, A.EV.ATTACK_END], `dt ${dt}`);
  }
});

test('a hit during the wind-up interrupts the attack (no strike); repeated attacks while in attack mode', () => {
  const r = runAttack('lunge', 1 / 72, { hitAt: 0.35, hitPower: 1 });
  const names = r.log.map((l) => l[0]);
  assert.ok(names.includes(A.EV.INTERRUPT), 'interrupted');
  assert.ok(!names.includes(A.EV.STRIKE), 'no strike after interrupt');
  assert.equal(r.strikeFrames, 0);
  const weak = runAttack('lunge', 1 / 72, { hitAt: 0.35, hitPower: 0.1 });
  assert.ok(weak.log.some((l) => l[0] === A.EV.STRIKE), 'a weak hit does not interrupt');
  const rep = runAttack('swipe', 1 / 72, { repeat: true, secs: 4 });
  assert.ok(rep.log.filter((l) => l[0] === A.EV.STRIKE).length >= 2, 'repeats');
});

test('swipe wind-up is readable: the striking hand rises above the head, then sweeps forward and down', () => {
  const { st, pose, inp } = setup(2);
  st.leftHanded = false;
  inp.attack = 'swipe'; inp.lookZ = 1; inp.mode = 'attack';
  let peak = -1, atStrike = null, headY = 0;
  for (let i = 0; i < 72 * 1.2; i++) {
    A.animate(st, rig, pose, inp, 1 / 72);
    const h = st.attackMir ? B.HAND_L : B.HAND_R;
    if (st.attackPhase === 1) { peak = Math.max(peak, pose.wp[h * 3 + 1]); headY = pose.wp[B.HEAD * 3 + 1]; }
    if (st.events & A.EV.RECOVER && !atStrike) atStrike = v3(pose.wp, h);
  }
  assert.ok(peak > headY, `hand peak ${peak.toFixed(2)} vs head ${headY.toFixed(2)}`);
  assert.ok(atStrike[2] > 0.2 && atStrike[1] < peak - 0.3, `strike end ${atStrike}`);
});

// ------------------------------------------------------------------------------------------------ reactions
test('hit reaction decays to rest and is stable at 72 Hz, 90 Hz and 50 ms frames', () => {
  const peaks = [];
  for (const dt of [1 / 72, 1 / 90, 0.05]) {
    const { st, pose, inp } = setup(6);
    inp.mode = 'idle';
    for (let t = 0; t < 0.5; t += dt) A.animate(st, rig, pose, inp, dt);
    A.hitReact(st, 1, 0, 0, -1, 1.5, 0.1, 1.3, 0.1);
    let peak = 0, tail = 0;
    for (let t = 0; t < 4; t += dt) {
      A.animate(st, rig, pose, inp, dt);
      assert.ok(finite(pose));
      peak = Math.max(peak, Math.abs(st.rx[0]));
      if (t > 3) for (let i = 0; i < 12; i++) tail = Math.max(tail, Math.abs(st.rx[i]));
    }
    assert.ok(peak > 0.05, `reaction visible (${peak})`);
    assert.ok(tail < 0.005, `settled (${tail}) at dt ${dt}`);
    assert.ok(Math.hypot(st.rx[12], st.rx[13]) < 0.01, 'stagger offset recovered');
    peaks.push(peak);
  }
  assert.ok(Math.max(...peaks) / Math.min(...peaks) < 1.35, `peak similar across rates ${peaks}`);
});

test('reactions scale with power: leg hit buckles, big hit staggers with recovery steps, small hit does not', () => {
  const { st, pose, inp } = setup(6);
  inp.mode = 'idle';
  for (let i = 0; i < 36; i++) A.animate(st, rig, pose, inp, 1 / 72);
  const hip0 = pose.wp[1];
  A.hitReact(st, 4, 0, 0, -1, 1, 0.1, 0.5, 0);
  let minHip = 9;
  for (let i = 0; i < 36; i++) { A.animate(st, rig, pose, inp, 1 / 72); minHip = Math.min(minHip, pose.wp[1]); }
  assert.ok(hip0 - minHip > 0.04, `knee buckle drop ${hip0 - minHip}`);
  for (let i = 0; i < 200; i++) A.animate(st, rig, pose, inp, 1 / 72);
  const ids = st.plantId[0] + st.plantId[1];
  A.hitReact(st, 1, 0, 0, 1, 0.2, 0, 1.3, 0);
  for (let i = 0; i < 100; i++) A.animate(st, rig, pose, inp, 1 / 72);
  assert.equal(st.plantId[0] + st.plantId[1], ids, 'pistol tap: no steps');
  A.hitReact(st, 1, 0, 0, -1, 2.2, 0, 1.3, 0); // shotgun blast from the front
  let maxOff = 0;
  for (let i = 0; i < 72 * 3; i++) { A.animate(st, rig, pose, inp, 1 / 72); maxOff = Math.max(maxOff, -st.rx[13]); }
  assert.ok(maxOff > 0.2, `pushed back ${maxOff}`);
  assert.ok(st.plantId[0] + st.plantId[1] - ids >= 2, 'recovery steps');
});

// ------------------------------------------------------------------------------------------------ barricade / climb
test('barricade: hands reach the plank points, then wrench back; GRIP and WRENCH events each cycle', () => {
  const { st, pose, inp } = setup(8);
  inp.mode = 'bash'; inp.planks = 2; inp.plankL.set([0.2, 1.0, 0.5]); inp.plankR.set([-0.25, 1.15, 0.5]);
  let grips = 0, wrenches = 0, minErr = 9, maxPull = 0;
  for (let i = 0; i < 72 * 6; i++) {
    A.animate(st, rig, pose, inp, 1 / 72);
    if (st.events & A.EV.GRIP) { grips++; if (i > 72) minErr = Math.min(minErr, dist(v3(pose.wp, B.HAND_L), [0.2, 1.0, 0.5])); }
    if (st.events & A.EV.WRENCH) { wrenches++; maxPull = Math.max(maxPull, 0.5 - pose.wp[B.HAND_L * 3 + 2]); }
  }
  assert.ok(grips >= 3 && wrenches >= 3, `${grips} ${wrenches}`);
  assert.ok(minErr < 0.03, `hand at plank at grip: ${minErr}`);
  assert.ok(maxPull > 0.15, `wrenched back ${maxPull}`);
});

test('window climb: hands and feet are on the sill at the right phases and the body lands inside', () => {
  const { st, pose, inp } = setup(12);
  const sill = { sillX: 0, sillZ: 0.42, sillNX: 0, sillNZ: 1, sillY: 0.85, sillDepth: 0.25, sillHalfWidth: 0.5 };
  Object.assign(inp, sill);
  inp.mode = 'idle';
  for (let i = 0; i < 30; i++) A.animate(st, rig, pose, inp, 1 / 72);
  inp.mode = 'climb';
  const onSill = (x, z) => Math.abs(z - 0.42) <= 0.125 + 1e-3 && Math.abs(x) < 0.5;
  for (let i = 0; i <= 252; i++) {
    const p = i / 252; inp.climb = p;
    A.animate(st, rig, pose, inp, 1 / 72);
    if (p >= 0.2 && p <= 0.45) for (const h of [B.HAND_L, B.HAND_R]) {
      const w = v3(pose.wp, h);
      assert.ok(Math.abs(w[1] - (0.85 + GAITS.crawl.wristHeight)) < 0.03 && onSill(w[0], w[2]), `hand ${h} at p=${p.toFixed(2)}: ${w.map((x) => x.toFixed(3))}`);
    }
    for (const [f, a, b] of [[0, 0.46, 0.69], [1, 0.61, 0.77]]) {
      if (p < a || p > b) continue;
      const w = v3(pose.wp, f ? B.FOOT_R : B.FOOT_L);
      assert.ok(Math.abs(w[1] - (0.85 + 0.085)) < 0.02 && onSill(w[0], w[2]), `foot ${f} at p=${p.toFixed(2)}: ${w.map((x) => x.toFixed(3))}`);
    }
  }
  for (const f of [B.FOOT_L, B.FOOT_R]) assert.ok(pose.wp[f * 3 + 2] > 0.6 && pose.wp[f * 3 + 1] < 0.1, 'landed inside on the floor');
  // hand back to walking: continues without a jump
  inp.mode = 'walk'; inp.z = st.rootZ;
  const before = v3(pose.wp, B.HIPS);
  A.animate(st, rig, pose, inp, 1 / 72);
  assert.ok(dist(before, v3(pose.wp, B.HIPS)) < 0.03);
});

// ------------------------------------------------------------------------------------------------ limbs, LOD, variation
test('missing limbs: severed shin switches to crawl; armless zombies bite; bones are scaled away', () => {
  const { st, pose, inp } = setup(13);
  for (let i = 0; i < 72; i++) { inp.z = i / 72 * 0.7; A.animate(st, rig, pose, inp, 1 / 72); }
  assert.equal(st.crawling, false);
  inp.severed = SEV.SHIN_R;
  let maxStep = 0; const prev = new Float32Array(72);
  prev.set(pose.wq);
  for (let i = 0; i < 72 * 3; i++) {
    inp.z += 0.3 / 72; A.animate(st, rig, pose, inp, 1 / 72);
    for (let b = 0; b < 12; b++) maxStep = Math.max(maxStep, qangle(prev, pose.wq, b));
    prev.set(pose.wq);
  }
  assert.equal(st.crawling, true);
  assert.equal(pose.s[B.SHIN_R], 0);
  assert.ok(pose.wp[B.CHEST * 3 + 1] < 0.6, `chest down ${pose.wp[B.CHEST * 3 + 1]}`);
  assert.ok(maxStep < 0.4, `fall to crawl is continuous (${maxStep})`);
  const b = setup(14);
  b.inp.severed = SEV.ARM_L | SEV.FOREARM_R; b.inp.mode = 'attack'; b.inp.attack = 'swipe';
  A.animate(b.st, rig, b.pose, b.inp, 1 / 72);
  assert.equal(b.st.attackKind, 3, 'bite');
  assert.equal(b.pose.s[B.UPPER_ARM_L], 0); assert.equal(b.pose.s[B.FORE_ARM_R], 0);
});

test('LOD: large dt integrates sensibly (no NaN, root followed, feet keep stepping)', () => {
  for (const dt of [0.05, 0.1, 0.25, 0.5]) {
    const { st, pose, inp } = setup(15);
    let steps = 0;
    inp.lod = 2;
    for (let t = 0; t < 10; t += dt) {
      inp.z = t * 0.8; inp.lookZ = inp.z + 2;
      A.animate(st, rig, pose, inp, dt);
      assert.ok(finite(pose));
      if (st.events & (A.EV.FOOT_L | A.EV.FOOT_R)) steps++;
    }
    assert.ok(Math.abs(st.rootZ - inp.z) < 1e-6);
    const fz = (pose.wp[B.FOOT_L * 3 + 2] + pose.wp[B.FOOT_R * 3 + 2]) / 2;
    assert.ok(Math.abs(fz - inp.z) < 0.7, `feet with the body at dt ${dt}: ${fz} vs ${inp.z}`);
    assert.ok(steps >= 4, `steps at dt ${dt}: ${steps}`);
  }
});

test('seeded variation: hordes do not sync', () => {
  const a = setup(1), b = setup(2);
  for (const s of [a, b]) for (let i = 0; i < 200; i++) { s.inp.z = i / 72 * 0.7; A.animate(s.st, rig, s.pose, s.inp, 1 / 72); }
  assert.notEqual(a.st.phi.toFixed(3), b.st.phi.toFixed(3));
  assert.ok(dist(v3(a.pose.wp, B.HAND_L), v3(b.pose.wp, B.HAND_L)) > 0.02);
  const c = setup(1); // same seed, same input: deterministic
  for (let i = 0; i < 200; i++) { c.inp.z = i / 72 * 0.7; A.animate(c.st, rig, c.pose, c.inp, 1 / 72); }
  assert.ok(dist(v3(a.pose.wp, B.HEAD), v3(c.pose.wp, B.HEAD)) < 1e-6);
});

test('frozen mode leaves the pose untouched; ragdoll hand-over has the previous frame in pose.pwp', () => {
  const { st, pose, inp } = setup(16);
  for (let i = 0; i < 40; i++) { inp.z = i / 72; A.animate(st, rig, pose, inp, 1 / 72); }
  const before = Float32Array.from(pose.wp);
  inp.mode = 'frozen'; inp.z += 1;
  A.animate(st, rig, pose, inp, 1 / 72);
  assert.deepEqual(Array.from(pose.wp), Array.from(before));
  inp.mode = 'walk';
  A.animate(st, rig, pose, inp, 1 / 72);
  assert.deepEqual(Array.from(pose.pwp), Array.from(before));
});
