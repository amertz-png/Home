// Exercises points, wall buys, the crate, overclocking, perks, every weapon, power-ups, settings and game over.
// usage: node test/zombies.economy.mjs [screenshot-dir]      (URL=http://host:port to test another server)
import { createRequire } from 'node:module'; const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
import assert from 'node:assert/strict';
const out = process.argv[2] || '/tmp', url = process.env.URL || 'http://localhost:8767';
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 480, height: 270 } }); // SwiftShader is a CPU rasteriser: keep it small so game time keeps up
const errs = []; pg.on('pageerror', (e) => errs.push(String(e.stack || e))); pg.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await pg.goto(url + '/zombies/?bot=1');
const ev = (f, a) => pg.evaluate(f, a);
const until = (f, a, timeout = 30000) => pg.waitForFunction(f, a, { timeout, polling: 50 });
// Waits on the game, never on the wall clock: n rendered frames, or s seconds of game time.
const frames = (n) => ev((n) => new Promise((res) => { const r = window.__z.renderer, f0 = r.info.render.frame; const id = setInterval(() => { if (r.info.render.frame - f0 >= n) { clearInterval(id); res(); } }, 10); }), n);
const gameWait = (sec) => ev((sec) => new Promise((res) => { const z = window.__z, t0 = z.ctx.time.game, w0 = performance.now(); const id = setInterval(() => { if (z.ctx.time.game - t0 >= sec || performance.now() - w0 > sec * 8000) { clearInterval(id); res(); } }, 30); }), sec);
await until(() => window.__z && window.__z.G.state === 'intermission');
// Hold the first wave back and stop the bot shooting while the quiet checks run.
await ev(() => { const z = window.__z; z.G.timer = 1e6; z.opt.bot = false; }); await frames(3);

// --- context, settings and quality
const core = await ev(() => {
  const z = window.__z, s = z.settings, r = {}, seen = []; const cb = z.ctx.on('settingsChanged', (k) => seen.push(k));
  r.ctx = ['THREE', 'renderer', 'scene', 'camera', 'controllers', 'G', 'R', 'opt', 'headPos', 'headDir', 'settings', 'quality'].filter((k) => !z.ctx[k]); r.same = z.ctx.G === z.G && z.ctx.R === z.R && z.ctx.zombies === z.zombies && z.ctx.hands === z.hands && z.ctx.settings === s;
  r.fn = ['hurtZombie', 'killZombie', 'explode', 'hurtPlayer', 'award', 'wallHit', 'rayZombies', 'say', 'giveWeapon', 'equip', 'interact', 'repairPlank', 'repairAll', 'newGame', 'gameOver', 'clearField'].filter((k) => typeof z.ctx.fn[k] !== 'function');
  r.defaults = { quality: s.quality, difficulty: s.difficulty, aimDot: s.aimDot, blackout: s.blackout };
  localStorage.setItem('breach-night-best-round', '7');
  r.bad = [s.set('difficulty', 'nightmare'), s.set('nope', 1), s.set('difficulty', 'normal')]; r.set = s.set('difficulty', 'easy'); r.clamp = (s.set('blackout', 3), s.blackout); s.set('blackout', 0.45);
  r.stored = JSON.parse(localStorage.getItem('breach-night-settings')).difficulty; r.select = document.getElementById('opt-diff').value; r.opt = z.opt.difficulty; r.best = localStorage.getItem('breach-night-best-round');
  s.cycle('aimDot'); r.dot = [s.aimDot, z.opt.dot, document.getElementById('opt-dot').value]; s.set('aimDot', false); s.set('difficulty', 'normal');
  r.auto = z.ctx.quality.name; const q = z.ctx.quality; s.set('quality', 'low'); r.low = { name: q.name, max: q.maxZombies, scale: q.renderScale, shadows: q.shadows }; s.set('quality', 'ultra'); r.ultra = { name: q.name, max: q.maxZombies, scale: q.renderScale }; s.set('quality', 'auto'); r.back = q.name; r.sameObj = q === z.ctx.quality;
  z.ctx.off('settingsChanged', cb); r.seen = seen; localStorage.removeItem('breach-night-best-round');
  return r;
});
console.log('core:', JSON.stringify(core));
assert.deepEqual(core.ctx, []); assert.deepEqual(core.fn, []); assert.ok(core.same, 'ctx shares the live game objects');
assert.deepEqual(core.defaults, { quality: 'auto', difficulty: 'normal', aimDot: false, blackout: 0.45 }); assert.deepEqual(core.bad, [false, false, false]); assert.ok(core.set);
assert.equal(core.clamp, 0.85); assert.equal(core.stored, 'easy'); assert.equal(core.select, 'easy'); assert.equal(core.opt, 'easy'); assert.equal(core.best, '7', 'best-round save is untouched');
assert.deepEqual(core.dot, [true, true, 'on']); assert.equal(core.auto, 'high', 'auto is high on a desktop browser'); assert.deepEqual(core.low, { name: 'low', max: 16, scale: 0.8, shadows: 0 }); assert.deepEqual(core.ultra, { name: 'ultra', max: 28, scale: 1.2 });
assert.equal(core.back, 'high'); assert.ok(core.sameObj); assert.ok(core.seen.includes('difficulty') && core.seen.includes('quality') && core.seen.includes('aimDot'));

// --- the stand-in room: every station, the same layout every time, and rescans do not leak GPU resources
const layout = () => ev(() => { const z = window.__z; return { st: z.R.stations.map((s) => `${s.kind}:${s.id}@${s.pos.x.toFixed(2)},${s.pos.y.toFixed(2)},${s.pos.z.toFixed(2)}`), mem: { g: z.renderer.info.memory.geometries, t: z.renderer.info.memory.textures } }; });
await frames(4); const room0 = await layout();
for (let i = 0; i < 3; i++) { await ev(() => window.__z.applyScan([])); await frames(4); }
const room3 = await layout();
console.log('rescans:', JSON.stringify(room0.mem), '->', JSON.stringify(room3.mem), 'stations', room0.st.length);
const want = ['w:smg', 'crate:', 'w:pump', 'perk:iron', 'w:ar', 'bench:', 'perk:hands', 'w:revolver', 'perk:wind', 'w:dmr', 'perk:overdrive', 'w:sawed', 'w:flame', 'perk:pockets', 'w:nailer', 'w:plasma', 'w:katana', 'w:gl', 'w:lmg'];
assert.deepEqual(room0.st.map((s) => s.split('@')[0]), want, 'all 19 wall stations exist in the stand-in room'); assert.deepEqual(room3.st, room0.st, 'the layout is the same after every rescan');
assert.ok(room3.mem.g <= room0.mem.g && room3.mem.t <= room0.mem.t, 'no geometry or texture growth across 3 rescans');

// --- a power-up in reach of the head and the hand at once is collected once; game timers stop while paused
const drop = async (kind) => { await ev((kind) => { const z = window.__z, d = z.drops[0], p = z.hands[0].aim.getWorldPosition(new z.THREE.Vector3()); d.kind = kind; d.life = 22; d.pos.copy(p); d.p.mesh.position.copy(p); d.p.mesh.visible = true; }, kind); await until(() => window.__z.drops[0].life <= 0); };
const p0 = await ev(() => window.__z.G.points); await drop('boards'); const carp = await ev(() => window.__z.G.points) - p0;
await drop('insta');
const paused = await ev(async () => { const z = window.__z, G = z.G, t = z.ctx.time, left = () => G.insta - t.game, r = { left0: left() }; G.paused = true; await new Promise((res) => setTimeout(res, 100)); const g0 = t.game, l0 = left(); await new Promise((res) => setTimeout(res, 700)); r.frozen = t.game === g0 && left() === l0; G.paused = false; return r; });
console.log('carpenter paid', carp, 'insta-kill left', paused.left0.toFixed(1), 'frozen while paused:', paused.frozen);
assert.equal(carp, 200, 'a Carpenter drop pays once'); assert.ok(paused.left0 > 24 && paused.left0 <= 25); assert.ok(paused.frozen, 'Insta-Kill does not run down while paused');
// --- nuke: bloaters do not chain-explode for points, and a zombie spawned this frame already has its own hit zones
const nuke = await ev(async () => {
  const z = window.__z, G = z.G, op = z.R.openings[0], r = {}; G.insta = 0;
  const made = []; for (let i = 0; i < 4; i++) { const q = z.spawnZombie('bloater', op, 1); q.depth = 8; q.lat = 0; made.push(q); }
  const q = made[0], want = { x: op.pos.x - op.n.x * 8, z: op.pos.z - op.n.z * 8 }; r.poseOnSpawn = made.every((m) => Math.hypot(m.head.x - m.pos.x, m.head.z - m.pos.z) < 1.5 && m.head.y > 1 && Math.hypot(m.pos.x - op.pos.x, m.pos.z - op.pos.z) > 6);
  await new Promise((res) => setTimeout(res, 300)); r.near = Math.hypot(q.pos.x - want.x, q.pos.z - want.z) < 0.5;
  const p0 = G.points, k0 = G.kills, d0 = G.drops, hp0 = G.hp, d = z.drops[0], p = z.hands[0].aim.getWorldPosition(new z.THREE.Vector3()); d.kind = 'nuke'; d.life = 22; d.pos.copy(p); d.p.mesh.position.copy(p); d.p.mesh.visible = true;
  await new Promise((res) => { const id = setInterval(() => { if (d.life <= 0) { clearInterval(id); res(); } }, 20); });
  r.points = G.points - p0; r.kills = G.kills - k0; r.drops = G.drops - d0; r.alive = z.alive; r.hurt = hp0 - G.hp; return r;
});
console.log('nuke:', JSON.stringify(nuke));
assert.ok(nuke.poseOnSpawn, 'spawned zombies are posed at their own position straight away'); assert.ok(nuke.near);
assert.equal(nuke.points, 400, 'a nuke pays 400 and nothing else'); assert.equal(nuke.kills, 4); assert.equal(nuke.drops, 0); assert.equal(nuke.alive, 0);
await ev(() => { const z = window.__z; z.opt.bot = true; z.G.kills = 0; z.G.points = 500; });

// --- buying
const buy = await ev(() => {
  const z = window.__z, h = z.hands[0], G = z.G, st = (k, id) => z.R.stations.find((s) => s.kind === k && (!id || s.id === id)), r = {}, bought = []; const cb = z.ctx.on('purchase', (s) => bought.push(s.kind + ':' + s.id));
  r.start = { pts: G.points, inv: G.inv.map((i) => z.WEAPONS[i.wi].id) };
  G.points = 100; z.interact(st('w', 'smg'), h); r.poor = { pts: G.points, has: G.inv.some((i) => i.wi === z.WI.smg) };
  G.points = 20000; z.interact(st('w', 'smg'), h); r.smg = { pts: G.points, held: z.WEAPONS[G.inv[h.slot].wi].id, ammo: G.inv[h.slot].ammo };
  z.interact(st('w', 'pump'), h); z.interact(st('w', 'ar'), h); z.interact(st('w', 'revolver'), h); r.bag = G.inv.map((i) => z.WEAPONS[i.wi].id);
  const before = G.points; z.interact(st('bench'), h); z.interact(st('bench'), h); z.interact(st('bench'), h); r.bench = { spent: before - G.points, tier: G.inv[h.slot].tier, mag: G.inv[h.slot].ammo };
  G.points = 50000; for (const id of ['iron', 'hands', 'overdrive', 'wind', 'pockets']) z.interact(st('perk', id), h); r.perks = Object.keys(G.perks); r.hp = G.maxHp;
  // the roll is random: pin the result to a gun not in the bag (a Plasma Edge would replace the machete, not add a gun)
  G.points = 5000; z.interact(st('crate'), h); r.crateBusy = st('crate').busy > 0; st('crate').result = z.WI.dmr; z.ctx.off('purchase', cb); r.bought = bought;
  return r;
});
await until(() => window.__z.R.stations.find((s) => s.kind === 'crate').busy <= 0); // the crate takes 2.4 s of game time
const crate = await ev(() => { const z = window.__z; return { inv: z.G.inv.map((i) => z.WEAPONS[i.wi].id), pts: z.G.points }; });
console.log(JSON.stringify(buy)); console.log('after crate', JSON.stringify(crate));
assert.deepEqual(buy.start.inv, ['pistol', 'machete']); assert.equal(buy.poor.has, false); assert.equal(buy.poor.pts, 100);
assert.equal(buy.smg.held, 'smg'); assert.equal(buy.smg.pts, 19000); assert.equal(buy.bench.spent, 15000); assert.equal(buy.bench.tier, 2);
assert.ok(buy.bag.filter((x) => x !== 'machete').length === 3, 'three-gun bag'); assert.equal(buy.hp, 220); assert.ok(buy.crateBusy);
assert.deepEqual(buy.perks, ['iron', 'hands', 'overdrive', 'wind', 'pockets']); assert.equal(buy.bought.length, 12, 'one purchase event per successful buy: ' + buy.bought);
assert.equal(crate.pts, 5000 - 950); assert.ok(crate.inv.length >= 5, 'deep pockets allows a fourth gun');
// --- every weapon, on a busy round
await ev(() => { const z = window.__z; z.G.round = 6; z.G.hp = 1e7; z.G.maxHp = 1e7; z.G.timer = 0; });
const res = []; let total = 0;
for (const id of ['pistol', 'revolver', 'sawed', 'smg', 'nailer', 'pump', 'dmr', 'ar', 'flame', 'plasma', 'gl', 'lmg', 'xbow', 'disc', 'cryo', 'lance', 'arc', 'rail', 'orb']) {
  const k0 = await ev((id) => { const z = window.__z, h = z.hands[0]; z.G.inv = [{ wi: z.WI[id], tier: 0, ammo: 0, reserve: 0 }]; const it = z.giveWeapon(z.WI[id], h); it.reserve = 9999; return z.G.kills; }, id);
  await gameWait(6);
  if (['arc', 'orb', 'plasma', 'cryo', 'lance', 'flame'].includes(id)) await pg.screenshot({ path: `${out}/w-${id}.png` });
  const r = await ev(() => { const z = window.__z; return { kills: z.G.kills, pts: z.G.points, round: z.G.round, alive: z.alive }; });
  res.push(`${id}:+${r.kills - k0}`); total += r.kills - k0;
}
console.log(res.join(' ')); assert.ok(total > 20, 'the weapons kill zombies: ' + total);
// --- stop shooting: they must break in and end the run (Second Wind fires first)
await ev(() => { const z = window.__z; z.opt.bot = false; z.hands[0].trig = false; z.G.maxHp = 100; z.G.hp = 100; z.G.perks = { wind: true }; z.WEAPONS.forEach((w) => { w.dmg = 0; }); });
let last; const t0 = Date.now(), g0 = await ev(() => window.__z.ctx.time.game); let sawWind = false; // budget in game seconds (wall clock only as a safety cap)
while (Date.now() - t0 < 900000 && (last ? last.game : g0) - g0 < 240) { await gameWait(2); last = await ev(() => { const z = window.__z; return { state: z.G.state, hp: Math.round(z.G.hp), wind: !!z.G.perks.wind, menu: z.menu.visible && z.menu.page, game: z.ctx.time.game }; }); if (!last.wind) sawWind = true; if (last.state === 'over') break; }
await pg.screenshot({ path: `${out}/z-over.png` });
console.log('undefended ->', JSON.stringify(last), 'second wind used:', sawWind, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
assert.equal(last.state, 'over'); assert.equal(last.menu, 'over'); assert.ok(sawWind);
console.log('errors:', errs.slice(0, 8)); assert.equal(errs.length, 0); await b.close(); console.log('economy OK');
