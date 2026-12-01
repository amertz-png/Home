// Zombie combat in the desktop preview: hit zones and their damage multipliers on every visual variant, dismemberment,
// the switch to a crawler, attacks that only hurt in their strike window, headshot points, a ragdoll death that ends on
// the floor without NaN, corpse clean-up, and zombies (bodies, heads and hands) staying outside the wall plane while
// boards remain.
// usage: node test/zombies.combat.mjs [screenshot-dir]      (URL=http://host:port to test another server)
import { createRequire } from 'node:module'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const out = process.argv[2], url = process.env.URL || 'http://localhost:8767';
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 480, height: 270 } }); // SwiftShader is a CPU rasteriser: keep it small so game time keeps up
const errs = []; pg.on('pageerror', (e) => errs.push(String(e.stack || e))); pg.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && /shader|program|WebGL: /i.test(m.text()) && !/ReadPixels/.test(m.text()))) errs.push(m.type() + ': ' + m.text()); });
await pg.goto(url + '/zombies/?bot=1');
await pg.waitForFunction(() => window.__z && window.__z.G.state === 'intermission', null, { timeout: 60000 });
const ev = (f, a) => pg.evaluate(f, a);
const until = (f, a, timeout = 60000) => pg.waitForFunction(f, a, { timeout, polling: 50 });
const gameWait = (sec) => ev((sec) => new Promise((res) => { const z = window.__z, t0 = z.ctx.time.game, w0 = performance.now(); const id = setInterval(() => { if (z.ctx.time.game - t0 >= sec || performance.now() - w0 > sec * 15000) { clearInterval(id); res(); } }, 30); }), sec);
// hold the wave back, no bot, the player cannot die; helpers in the page
await ev(() => {
  const z = window.__z, T = z.THREE; z.opt.bot = false; z.G.timer = 1e6; z.G.hp = z.G.maxHp = 1e7; z.G.insta = 0; z.G.double = 0;
  window.__mid = (q, a, b2) => { const wp = q.pose.wp; return new T.Vector3((wp[a * 3] + wp[b2 * 3]) / 2, (wp[a * 3 + 1] + wp[b2 * 3 + 1]) / 2, (wp[a * 3 + 2] + wp[b2 * 3 + 2]) / 2); };
  // fire one bullet from `from` at world point p; returns the hit record for zombie q (zone/bone/point) and applies `dmg`
  window.__shoot = (q, from, p, dmg, power, extra) => { const d = p.clone().sub(from).normalize(), hits = z.zs.ray(from, d, 20, 0), h = hits.find((x) => x.z === q); if (!h) return null;
    const r = { zone: h.zone, bone: h.bone, head: h.head, hp0: q.hp }; z.ctx.fn.hurtZombie(q, dmg, Object.assign({ head: h.head, zone: h.zone, bone: h.bone, point: new T.Vector3(h.px, h.py, h.pz), dir: d, power, noPoints: true }, extra || {})); r.hp1 = q.hp; r.taken = +(r.hp0 - r.hp1).toFixed(3); return r; };
  window.__finite = () => { const d = z.zs.horde.boneData; for (let i = 0; i < d.length; i++) if (!Number.isFinite(d[i])) return false; for (const q of z.zombies) for (let i = 0; i < q.pose.wp.length; i++) if (!Number.isFinite(q.pose.wp[i])) return false; return true; };
});

// --- 1. every variant: zones from the skeleton hit capsules, and their damage multipliers (head 2.5, torso 1, arm / leg 0.75)
const zones = await ev(() => {
  const z = window.__z, T = z.THREE, out = {};
  for (const [variant, type] of [['civilian', 'walker'], ['worker', 'walker'], ['soldier', 'runner'], ['brute', 'brute'], ['bloated', 'bloater']]) {
    z.zs.clear(); const q = z.spawnVariant(variant, type, new T.Vector3(0, 0, -1.6)); q.speed = 0; q.hp = 1e6; z.zs.poseNow(q);
    const r = {}; // head, torso and leg from behind (reaching arms cover the front), the arm from the zombie's left side
    r.head = window.__shoot(q, new T.Vector3(0, 1.75, -4), window.__mid(q, 4, 22), 40, 0.3);
    r.torso = window.__shoot(q, new T.Vector3(0, 1.2, -4), window.__mid(q, 1, 2), 40, 0.3);
    r.leg = window.__shoot(q, new T.Vector3(0.1, 0.4, -4), window.__mid(q, 13, 14), 40, 0.3);
    const arm = window.__mid(q, 6, 7); r.arm = window.__shoot(q, new T.Vector3(arm.x + 1.5, arm.y, arm.z), arm, 40, 0.3); // from the zombie's left side
    r.variant = q.variant; r.scale = +q.scale.toFixed(2); out[variant] = r;
  }
  return out;
});
for (const [v, r] of Object.entries(zones)) {
  console.log(v, JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, x]) => [k, x && typeof x === 'object' ? `${x.zone}/${x.bone} -${x.taken}` : x]))));
  assert.equal(r.variant, v, `${v}: the requested visual variant spawns`);
  for (const k of ['head', 'torso', 'arm', 'leg']) assert.ok(r[k], `${v}: the ${k} shot hits`);
  assert.equal(r.head.zone, 0); assert.equal(r.head.taken, 100, `${v}: headshot x2.5`);
  assert.equal(r.torso.zone, 1); assert.equal(r.torso.taken, 40, `${v}: torso x1`);
  assert.equal(r.arm.zone, 2); assert.equal(r.arm.taken, 30, `${v}: arm x0.75`);
  assert.ok(r.leg.zone === 4 || r.leg.zone === 5); assert.equal(r.leg.taken, 30, `${v}: leg x0.75`);
}

// --- 2. dismemberment: a heavy round through the forearm takes it off (gib + stump); 3. a shin shot makes a crawler
const dis = await ev(async () => {
  const z = window.__z, T = z.THREE; z.zs.clear(); const q = z.spawnVariant('civilian', 'walker', new T.Vector3(0.2, 0, -1.8)); q.hp = 1e6; q.speed = 0.4; z.zs.poseNow(q);
  const r = { gib0: z.zs.stats().gibs };
  const fa = window.__mid(q, 7, 8); r.arm = window.__shoot(q, new T.Vector3(fa.x + 1.2, fa.y + 0.1, fa.z + 0.3), fa, 80, 1.5);
  r.severedArm = q.severed; r.gibs = z.zs.stats().gibs; r.forearmScale = q.pose.s[7];
  await new Promise((res) => setTimeout(res, 400)); r.forearmScaleLater = q.pose.s[7];
  const sh = window.__mid(q, 13, 14); r.shin = window.__shoot(q, new T.Vector3(sh.x + 0.1, 0.5, sh.z + 1.2), sh, 100, 1.2); // 75 after the leg multiplier: past the shin threshold (DISMEMBER.shin.dmg 70)
  r.crawling = q.crawling; r.severed = q.severed; r.wounds = Array.from(z.zs.horde.rowWounds.subarray(q.i * 16, q.i * 16 + 16)).filter((v, i) => i % 4 === 3 && v > 0).length;
  return r;
});
await gameWait(2.5);
const crawl = await ev(() => { const z = window.__z, q = z.zombies.find((x) => x.state !== 'dead'); return { state: q.state, crawlingAnim: q.anim.crawling, hips: +q.pose.wp[1].toFixed(2), head: +q.pose.wp[13].toFixed(2), finite: window.__finite() }; });
console.log('dismember:', JSON.stringify(dis), 'crawler:', JSON.stringify(crawl));
assert.equal(dis.arm.zone, 2); assert.ok(dis.severedArm & 1, 'the left forearm is severed'); assert.ok(dis.gibs > dis.gib0, 'a gib flies off'); assert.equal(dis.forearmScaleLater, 0, 'the forearm bone collapses');
assert.ok(dis.shin.zone === 4 || dis.shin.zone === 5); assert.ok(dis.crawling, 'a severed shin makes it a crawler'); assert.ok(dis.wounds >= 2, 'wounds and stumps are painted');
assert.ok(crawl.crawlingAnim && crawl.hips < 0.45 && crawl.head < 0.9, 'the crawler is down on the floor'); assert.ok(crawl.finite);

// --- 4. attacks: damage only lands in the strike window of a wind-up, and only within reach
const atk = await ev(async () => {
  const z = window.__z, T = z.THREE, G = z.G; z.zs.clear(); z.camera.position.set(0, 1.6, 0); z.G.hp = z.G.maxHp = 1e7;
  const q = z.spawnVariant('worker', 'walker', new T.Vector3(0, 0, -1.6)); q.hp = 1e6; q.attack = 'swipe';
  const phases = [], winds = []; let n = 0; const onHurt = () => { n++; phases.push(q.anim.attackPhase); }; z.ctx.on('playerHurt', onHurt);
  const t0 = z.ctx.time.game; await new Promise((res) => { const id = setInterval(() => { if (q.anim.attackPhase) winds.push(q.anim.attackPhase); if (n >= 2 || z.ctx.time.game - t0 > 12) { clearInterval(id); res(); } }, 20); });
  const r = { hits: n, phases, sawWindup: winds.includes(1), firstHit: +(z.ctx.time.game - t0).toFixed(2) };
  // step back out of reach as soon as the next wind-up starts: that swing must miss
  await new Promise((res) => { const id = setInterval(() => { if (q.anim.attackPhase === 1) { clearInterval(id); res(); } }, 10); });
  const n0 = n; z.camera.position.set(0, 1.6, 2.2); z.camera.updateMatrixWorld(); r.dodgeFrom = q.pos.distanceTo(new T.Vector3(0, 0, 2.2)).toFixed(2);
  await new Promise((res) => { const id = setInterval(() => { if (q.anim.attackPhase === 0 || q.anim.attackPhase === 4) { clearInterval(id); res(); } }, 10); });
  r.dodged = n === n0; z.ctx.off('playerHurt', onHurt); z.camera.position.set(0, 1.6, 0); return r;
});
console.log('attacks:', JSON.stringify(atk));
assert.ok(atk.hits >= 2 && atk.sawWindup, 'the zombie winds up and hits'); assert.ok(atk.phases.every((p) => p === 2 || p === 3), 'damage only in the strike window'); assert.ok(atk.dodged, 'stepping out of reach during the wind-up dodges the swing');

// --- 5. headshot kill pays POINTS.head, a body kill POINTS.kill, a hit POINTS.hit; 6. ragdoll death ends on the floor
const kills = await ev(() => {
  const z = window.__z, T = z.THREE, G = z.G; z.zs.clear(); G.double = 0; G.insta = 0; const r = {};
  const a = z.spawnVariant('soldier', 'walker', new T.Vector3(-0.5, 0, -1.7)), c = z.spawnVariant('civilian', 'walker', new T.Vector3(0.6, 0, -1.7)); a.speed = c.speed = 0; z.zs.poseNow(a); z.zs.poseNow(c);
  let p0 = G.points, k0 = G.kills; window.__shoot(a, new T.Vector3(0, 1.5, 0), window.__mid(a, 1, 2), 10, 0.3, { noPoints: false }); r.hit = G.points - p0;
  p0 = G.points; a.hp = 5; const hk = window.__shoot(a, new T.Vector3(0, 1.55, 0), window.__mid(a, 4, 22), 30, 2.4, { noPoints: false }); r.head = G.points - p0; r.headless = a.headless; r.headZone = hk.zone;
  p0 = G.points; c.hp = 5; window.__shoot(c, new T.Vector3(0, 1.3, 0), window.__mid(c, 1, 2), 30, 1.2, { noPoints: false }); r.body = G.points - p0;
  r.kills = G.kills - k0; r.states = [a.state, c.state]; r.stats = z.zs.stats(); window.__corpseOf = [a.cm, a.corpse, c.cm, c.corpse]; return r;
});
console.log('kills:', JSON.stringify(kills));
assert.equal(kills.hit, 10); assert.equal(kills.head, 100, 'a head kill pays POINTS.head'); assert.equal(kills.body, 60, 'a body kill pays POINTS.kill'); assert.equal(kills.kills, 2);
assert.ok(kills.headless, 'a lethal high-power headshot pops the head'); assert.deepEqual(kills.states, ['dying', 'dying']); assert.equal(kills.stats.corpses, 2);
assert.ok(kills.stats.ragdolls >= 1, 'deaths hand over to ragdolls');
await gameWait(3.5);
const rest = await ev(() => { const z = window.__z, [cmA, ia, cmC, ic] = window.__corpseOf, r = [];
  for (const [cm, i] of [[cmA, ia], [cmC, ic]]) { const s = cm.slots[i], wp = s.pose.wp; let hi = -9, lo = 9, bad = false; for (let k = 0; k < 23; k++) { const y = wp[k * 3 + 1]; if (s.pose.s[Math.min(k, 17)] === 0 && k < 18) continue; if (!Number.isFinite(y)) bad = true; hi = Math.max(hi, y); lo = Math.min(lo, y); } r.push({ phase: s.phase, hi: +hi.toFixed(2), lo: +lo.toFixed(3), nan: bad, headScale: s.pose.s[4] }); }
  return { r, finite: window.__finite(), states: z.zombies.filter((q) => q.state !== 'dead').length }; });
console.log('corpses:', JSON.stringify(rest));
for (const c of rest.r) { assert.ok(!c.nan); assert.ok(c.hi < 0.75 && c.lo > -0.05, `the body lies on the floor (${c.lo}..${c.hi} m)`); }
assert.equal(rest.r[0].headScale, 0, 'the popped head stays gone on the corpse'); assert.ok(rest.finite, 'no NaN in any bone matrix'); assert.equal(rest.states, 0, 'the dying slots are freed for new zombies');
if (out) await pg.screenshot({ path: out + '/combat-corpses.png' });
// --- 7. corpses sink away and free their rows
await until(() => window.__z.zs.stats().corpses === 0, null, 120000);
const gone = await ev(() => { const s = window.__z.zs.stats(); return { corpses: s.corpses, rows: s.horde.rows, ragdolls: s.ragdolls }; });
console.log('cleanup:', JSON.stringify(gone)); assert.deepEqual(gone, { corpses: 0, rows: 0, ragdolls: 0 });

// --- 8. nobody (feet, body, head or hands) crosses the wall plane while boards remain: walkers, runners, brutes and crawlers
await ev(() => { const z = window.__z; z.zs.clear(); window.__worst = -9; window.__worstWho = ''; window.__samples = 0; window.__bashing = 0;
  const types = ['crawler', 'walker', 'brute', 'runner', 'crawler', 'walker', 'bloater'];
  z.R.openings.forEach((op, k) => { for (let i = 0; i < 4; i++) { const q = z.spawnZombie(types[(k + i) % types.length], op, 40); if (q) { q.depth = 1.6 + i * 0.9; q.speed *= 1.6; } } });
  window.__wallId = setInterval(() => { for (const q of z.zombies) { if (q.state !== 'approach' && q.state !== 'bash') continue; const op = q.op, wp = q.pose.wp; if (q.state === 'bash') window.__bashing++;
    for (let p = 0; p < 23; p++) { const d = (wp[p * 3] - op.pos.x) * op.n.x + (wp[p * 3 + 2] - op.pos.z) * op.n.z; window.__samples++; if (d > window.__worst) { window.__worst = d; window.__worstWho = `${q.typeName} ${q.state} point ${p}`; } } } }, 50); });
await gameWait(14);
const wall = await ev(() => { clearInterval(window.__wallId); const z = window.__z; return { worst: +window.__worst.toFixed(3), who: window.__worstWho, samples: window.__samples, bashing: window.__bashing, planks: z.R.openings.map((o) => o.planks.filter((p) => p.hp > 0).length), states: z.zombies.filter((q) => q.state !== 'dead').map((q) => q.state[0] + q.typeName[0]).join(' '), finite: window.__finite() }; });
console.log('wall plane:', JSON.stringify(wall));
assert.ok(wall.samples > 1000 && wall.bashing > 20, 'zombies reached the boards and tore at them'); assert.ok(wall.worst < 0, `every joint, head and hand stays outside the wall plane (closest ${wall.worst} m: ${wall.who})`); assert.ok(wall.finite);
if (out) await pg.screenshot({ path: out + '/combat-boards.png' });
console.log('errors:', errs.slice(0, 6)); assert.equal(errs.length, 0, 'no page errors or shader warnings');
await b.close(); console.log('combat OK');
