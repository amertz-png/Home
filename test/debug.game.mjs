// The debug / test gallery inside the real game (desktop preview): opened straight from boot with ?debug=1 and from
// Settings > "Debug / test gallery", every button pressed through the real menu panel (UIPanel.pointAt + click, the
// controller-laser path; one press goes through the desktop mouse path), and every action checked on the live game:
// spawns of each variant and type 2.5 m ahead frozen / walking, line-up, kill all, ragdoll on the next kill (past the
// tier's ragdoll cap), cut a limb, behead, set round, all 21 weapons at tiers 0/1/2, infinite ammo (shots fired),
// god mode (a walking zombie attacking), +10,000 points, blackout / flashlight / shadows / perf HUD, quality cycle,
// hit-zone capsules, room planes, time scale 1 / 0.25, BACK. Zero page errors and no console errors / warnings.
//   node test/debug.game.mjs [shotsDir]          URL=http://localhost:8767 by default
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || '/tmp/debug-game';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const IGNORE = /GPU stall due to ReadPixels/;
const pg = await b.newPage({ viewport: { width: 480, height: 270 } }), errs = [];
pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e)));
pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 600)}`); });
const ev = (f, a) => pg.evaluate(f, a);
const until = (f, a, timeout = 60000) => pg.waitForFunction(f, a, { timeout, polling: 50 });
const frames = (n) => ev((n) => new Promise((res) => { const r = window.__z.renderer, f0 = r.info.render.frame; const id = setInterval(() => { if (r.info.render.frame - f0 >= n) { clearInterval(id); res(); } }, 10); }), n);
const gameWait = (sec) => ev((sec) => new Promise((res) => { const z = window.__z, t0 = z.ctx.time.game, w0 = performance.now(); const id = setInterval(() => { if (z.ctx.time.game - t0 >= sec || performance.now() - w0 > sec * 20000) { clearInterval(id); res(z.ctx.time.game - t0); } }, 30); }), sec);
const step = (s) => console.log('·', s);

await pg.goto(url + '/zombies/?debug=1');
await until(() => window.__z && document.getElementById('enter-desktop'));
await ev(() => { window.__pressLog = []; localStorage.setItem('breach-night-best-round', '3'); document.getElementById('enter-desktop').click(); });
await until(() => window.__z.menu.visible); await frames(3);

// In-page helpers: press a menu button by its label with a ray at the panel (the laser path), list labels, find zombies.
await ev(() => {
  const z = window.__z, ui = z.menu.ui, T = z.THREE, o = new T.Vector3(), d = new T.Vector3();
  const label = (x) => (typeof x.label === 'function' ? x.label() : x.label);
  window.__t = {
    labels: () => ui.buttons.map(label),
    press(l) {
      const btn = ui.buttons.find((x) => label(x) === l); if (!btn) throw new Error(`no button "${l}" on ${z.menu.page}: ${ui.buttons.map(label).join(' | ')}`);
      const p = ui.p, lx = ((btn.x + btn.w / 2) / p.w - 0.5) * p.wm, ly = (0.5 - (btn.y + btn.h / 2) / p.h) * p.hm;
      ui.mesh.updateWorldMatrix(true, false); o.set(lx, ly, 0.6).applyMatrix4(ui.mesh.matrixWorld); d.set(lx, ly, 0).applyMatrix4(ui.mesh.matrixWorld).sub(o).normalize();
      if (!(ui.pointAt(o, d) > 0) || ui.hover !== btn) throw new Error(`ray missed "${l}"`);
      window.__pressLog.push(l); if (!ui.click()) throw new Error(`click on "${l}" did nothing`);
      return z.debug.page.status;
    },
    live: () => z.zombies.filter((q) => q.state !== 'dead' && q.state !== 'dying'),
    flat: (q) => Math.hypot(q.pos.x - z.ctx.headPos.x, q.pos.z - z.ctx.headPos.z),
    ahead: (q) => { const hx = q.pos.x - z.ctx.headPos.x, hz = q.pos.z - z.ctx.headPos.z, l = Math.hypot(hx, hz), f = z.ctx.headDir, fl = Math.hypot(f.x, f.z); return (hx * f.x + hz * f.z) / (l * fl); },
  };
});
const press = (l) => ev((l) => window.__t.press(l), l);

// face the longest open direction of the stand-in room (a spawn is pulled in front of a nearer wall, see debugTools.js)
const room = await ev(() => {
  const z = window.__z, T = z.THREE, o = new T.Vector3(0, 1, 0), d = new T.Vector3(); let best = -1, yaw = 0;
  for (let k = 0; k < 32; k++) {
    const a = k / 32 * Math.PI * 2; d.set(-Math.sin(a), 0, -Math.cos(a)); if (z.ctx.fn.wallHit(o, d, 20) < 2.95) continue;
    let m = Infinity; for (const w of z.R.walls) m = Math.min(m, (d.x * 2.5 - w.c.x) * w.n.x + (d.z * 2.5 - w.c.z) * w.n.z); // margin of the spawn point inside every wall
    if (m > best) { best = m; yaw = a; }
  }
  z.look.yaw = yaw; z.look.pitch = 0; return { best, yaw };
});
await frames(3); assert.ok(room.best > 0.45, `room to spawn 2.5 m ahead (margin ${room.best.toFixed(2)} m)`);
// ---- 1. ?debug=1 opens the gallery straight from boot (no game yet), state read on show
step('boot with ?debug=1');
let s = await ev(() => { const z = window.__z; return { page: z.menu.page, state: z.G.state, round: z.debug.page.state.round, quality: z.debug.page.state.quality, labels: window.__t.labels() }; });
assert.equal(s.page, 'debug', '?debug=1 opens the gallery'); assert.equal(s.state, 'menu'); assert.equal(s.round, 0); assert.equal(s.quality, 'auto');
for (const l of ['ZOMBIES', 'WEAPONS', 'WORLD', 'Civilian', 'Worker', 'Soldier', 'Heavy', 'Bloated', 'Walker', 'Runner', 'Crawler', 'Brute', 'Bloater', 'LINE-UP', 'KILL ALL', 'CUT A LIMB', 'BEHEAD', '← BACK']) assert.ok(s.labels.includes(l), `zombies tab has ${l}`);
await pg.screenshot({ path: `${out}/1-boot-gallery.png` });

// ---- 2. spawns: each visual variant, frozen, 2.5 m ahead; the first one starts a game that waits paused behind the page
step('frozen variant spawns');
const VARIANTS = [['Civilian', 'civilian'], ['Worker', 'worker'], ['Soldier', 'soldier'], ['Heavy', 'brute'], ['Bloated', 'bloated']];
for (const [lab, id] of VARIANTS) {
  const r = await ev(([lab, id]) => {
    const z = window.__z, T = window.__t, before = new Set(T.live()), st = T.press(lab), q = T.live().filter((x) => !before.has(x));
    if (z.G.state === 'intermission') z.G.timer = 1e6; // no round wave during the checks
    return { st, n: q.length, variant: q[0] && q[0].variant, hold: q[0] && q[0].hold, state: q[0] && q[0].state, d: q[0] && T.flat(q[0]), ahead: q[0] && T.ahead(q[0]), game: z.G.state, paused: z.G.paused, page: z.menu.page, vis: z.menu.visible };
  }, [lab, id]);
  assert.equal(r.n, 1, `${lab}: one zombie`); assert.equal(r.variant, id, `${lab} spawns variant ${id}`); assert.equal(r.hold, true, `${lab} frozen`); assert.equal(r.state, 'hunt');
  assert.ok(Math.abs(r.d - 2.5) < 0.05, `${lab} 2.5 m away (${r.d.toFixed(2)})`); assert.ok(r.ahead > 0.98, `${lab} in front (${r.ahead.toFixed(3)})`);
  assert.equal(r.game, 'intermission'); assert.equal(r.paused, true, 'game waits paused'); assert.equal(r.page, 'debug'); assert.ok(r.vis, 'gallery stays open');
  assert.match(r.st, new RegExp(`Spawned ${id} \\(frozen\\)`));
}
// frozen ones stand still while the world runs behind the page (after the crowd separation has pushed the five apart:
// they were all placed on the same spot)
await gameWait(1.5);
const pos0 = await ev(() => window.__t.live().map((q) => [q.pos.x, q.pos.z]));
const ran = await gameWait(2.5);
assert.ok(ran >= 2.4, `world runs behind the gallery (${ran.toFixed(2)} s of game time)`);
const moved = await ev((p0) => window.__t.live().map((q, i) => Math.hypot(q.pos.x - p0[i][0], q.pos.z - p0[i][1])), pos0);
assert.ok(Math.max(...moved) < 0.03, `frozen spawns stay put (${moved.map((m) => m.toFixed(3))})`);
await pg.screenshot({ path: `${out}/2-frozen-variants.png` });
assert.match(await press('KILL ALL'), /Killed 5 zombies/); assert.equal(await ev(() => window.__z.alive), 0, 'kill all');

step('gameplay types');
for (const t of ['walker', 'runner', 'crawler', 'brute', 'bloater']) {
  const r = await ev((t) => { const T = window.__t, before = new Set(T.live()); T.press(t[0].toUpperCase() + t.slice(1)); const q = T.live().filter((x) => !before.has(x))[0]; return q && { type: q.typeName, hold: q.hold, d: T.flat(q), crawl: q.crawling }; }, t);
  assert.ok(r, `${t} spawned`); assert.equal(r.type, t); assert.equal(r.hold, true); assert.ok(Math.abs(r.d - 2.5) < 0.05, `${t} at 2.5 m`); if (t === 'crawler') assert.ok(r.crawl, 'crawler crawls');
}
await press('KILL ALL'); await frames(2);

// ---- 3. ragdoll on the next kill, past the tier's cap: low allows 2 ragdolls; 3 bodies at once -> the 3rd falls
// procedurally; with "Ragdoll next" on, a 4th is a ragdoll anyway, and the switch is one-shot
step('ragdoll on next kill');
await ev(() => window.__z.settings.set('quality', 'low')); await frames(2);
await press('LINE-UP'); await press('Ragdoll next: off');
const rg = await ev(() => {
  const z = window.__z, L = window.__t.live(), kill = (q) => z.ctx.fn.killZombie(q, { noPoints: true }), rd = (q) => q.cm.slots[q.corpse].rd;
  const cap = z.ctx.quality.ragdolls, flag0 = z.zs.forceRagdoll;
  z.zs.forceRagdoll = false; kill(L[0]); kill(L[1]); kill(L[2]); const before = [rd(L[0]), rd(L[1]), rd(L[2])];
  z.zs.forceRagdoll = flag0; kill(L[3]); const forced = rd(L[3]); const after = z.zs.forceRagdoll; kill(L[4]); const fifth = rd(L[4]);
  return { cap, flag0, before, forced, after, fifth };
});
assert.equal(rg.cap, 2); assert.equal(rg.flag0, true, 'the button sets the one-shot flag');
assert.ok(rg.before[0] >= 0 && rg.before[1] >= 0 && rg.before[2] < 0, `cap: third body falls procedurally (${rg.before})`);
assert.ok(rg.forced >= 0, 'forced ragdoll past the cap'); assert.equal(rg.after, false, 'one shot'); assert.ok(rg.fifth < 0, 'next body is capped again');
await ev(() => { window.__z.debug.page.onShow(); }); assert.match((await ev(() => window.__t.labels())).join('|'), /Ragdoll next: off/, 'page shows the flag consumed');
await ev(() => window.__z.settings.set('quality', 'auto')); await gameWait(1.5);

// ---- 4. cut a limb / behead the nearest
step('dismember');
await press('Soldier');
const cut = await ev(async () => {
  const z = window.__z, T = window.__t, q = T.live()[0], seq = [0.05, 0.35, 0.95, 0.65], res = [];
  const real = Math.random; let k = 0; Math.random = () => seq[k++ % seq.length];
  try { for (let i = 0; i < 4; i++) { const s0 = q.ds.severed, st = T.press('CUT A LIMB'); res.push({ st, changed: q.ds.severed !== s0 }); } } finally { Math.random = real; }
  return { res, alive: q.state === 'hunt', sev: q.ds.severed, variant: q.variant };
});
assert.ok(cut.res.some((r) => r.changed), `a limb came off: ${JSON.stringify(cut.res)}`);
for (const r of cut.res) assert.match(r.st, r.changed ? /^Severed bone \d+ of the nearest soldier/ : /already gone/);
const hd = await ev(() => { const T = window.__t, q = T.live()[0], st = T.press('BEHEAD'); return { st, headless: q.headless, state: q.state }; });
assert.match(hd.st, /Beheaded the nearest soldier/); assert.ok(hd.headless, 'head off'); assert.equal(hd.state, 'dying');
assert.match(await press('CUT A LIMB'), /No live zombie/, 'nothing to cut: says so');
await gameWait(0.5); await pg.screenshot({ path: `${out}/3-dismembered.png` });

// ---- 5. walking spawn + god mode: it walks up and attacks; god mode keeps the health full, off it hurts
step('walking + god mode');
await press('WALKING'); await ev(() => { window.__z.debug.page.setTab('weapons'); }); await press('God mode: off'); await ev(() => window.__z.debug.page.setTab('zombies'));
const w0 = await ev(() => { const T = window.__t, before = new Set(T.live()), st = T.press('Walker'), q = T.live().filter((x) => !before.has(x))[0]; window.__walker = q; return { st, hold: q.hold, d: T.flat(q), hp: window.__z.G.hp }; });
assert.match(w0.st, /walking/); assert.equal(w0.hold, false);
await until(() => window.__walker.attacking, null, 120000);
const wd = await ev(() => window.__t.flat(window.__walker)); assert.ok(wd < w0.d - 1, `the walker walked up (${w0.d.toFixed(2)} -> ${wd.toFixed(2)})`);
await gameWait(4);
assert.equal(await ev(() => window.__z.G.hp), await ev(() => window.__z.G.maxHp), 'god mode: no damage while attacked');
await ev(() => window.__z.debug.page.setTab('weapons')); await press('God mode: on'); await ev(() => window.__z.debug.page.setTab('zombies'));
await until(() => window.__z.G.hp < window.__z.G.maxHp, null, 120000);
await press('KILL ALL'); await press('FROZEN'); await ev(() => { window.__z.G.hp = window.__z.G.maxHp; });

// ---- 6. line-up: one of each variant in a row, facing the player
step('line-up');
// face the -Z wall (2.6 m away): the row is pulled in to 0.45 m in front of it (2.15 m), 0.9 m apart across the view
await ev(() => { window.__z.look.yaw = 0; window.__z.look.pitch = 0; }); await frames(3);
const lu = await ev(() => { const T = window.__t, st = T.press('LINE-UP'), L = T.live(); return { st, v: L.map((q) => q.variant), hold: L.every((q) => q.hold), d: L.map(T.flat), gaps: L.slice(1).map((q, i) => Math.hypot(q.pos.x - L[i].pos.x, q.pos.z - L[i].pos.z)), z: L.map((q) => q.pos.z) }; });
assert.match(lu.st, /Line-up of 5 \(frozen\)/); assert.deepEqual(lu.v, ['civilian', 'worker', 'soldier', 'brute', 'bloated']); assert.ok(lu.hold);
for (const g of lu.gaps) assert.ok(Math.abs(g - 0.9) < 0.05, `0.9 m apart (${lu.gaps})`);
assert.ok(lu.z.every((v) => Math.abs(v + 2.15) < 0.03), `in front of the wall, not behind it (${lu.z})`);

// ---- 7. hit-zone capsules + room planes (world tab), screenshot with both on
step('debug draws');
await ev(() => window.__z.debug.page.setTab('world'));
assert.match(await press('Hit-zone capsules: off'), /Hit-zone capsules: on/); assert.match(await press('Room planes: off'), /Room planes and openings: on/);
await frames(2);
const dd = await ev(() => { const t = window.__z.debug.tools; return { hz: t.hitDraw.on, hzSeg: t.hitDraw.segments, vis: t.hitDraw.mesh.visible, room: t.roomDraw.on, roomSeg: t.roomDraw.segments, walls: window.__z.R.walls.length, ops: window.__z.R.openings.length }; });
assert.ok(dd.hz && dd.vis); assert.ok(dd.hzSeg >= 5 * 15 * 20, `capsules for 5 zombies (${dd.hzSeg} segments)`);
assert.ok(dd.room); assert.equal(dd.roomSeg, dd.walls * 5 + dd.ops * 6 + 2, 'walls, openings and the floor cross drawn');
// the capsules follow the bodies: a ragdoll's capsules leave with it (live zombies only), a rescan rebuilds the room draw
await ev(() => window.__z.menu.hide()); await ev(() => { const z = window.__z; z.camera.position.set(0, 1.6, 0); z.look.yaw = Math.atan2(-z.ctx.headDir.x, -z.ctx.headDir.z); z.look.pitch = -0.15; }); await frames(4);
await pg.screenshot({ path: `${out}/4-hitzones-room.png` });
await ev(() => window.__z.menu.show('debug')); await ev(() => window.__z.debug.page.setTab('world'));
await ev(() => window.__z.debug.page.setTab('zombies')); await press('KILL ALL'); await ev(() => window.__z.debug.page.setTab('world')); await frames(2);
assert.equal(await ev(() => window.__z.debug.tools.hitDraw.segments), 0, 'no live zombies: no capsules');
await press('Hit-zone capsules: on'); await press('Room planes: on');
assert.deepEqual(await ev(() => [window.__z.debug.tools.hitDraw.mesh.visible, window.__z.debug.tools.roomDraw.group.visible]), [false, false], 'both draws off');

// ---- 8. world toggles
step('world toggles');
assert.match(await press('Blackout: on'), /Blackout: off/); await gameWait(0.6); assert.equal(await ev(() => window.__z.mood.blackout), 0, 'blackout lifted');
await press('Blackout: off'); await gameWait(0.6); assert.ok(Math.abs(await ev(() => window.__z.mood.blackout - window.__z.settings.blackout)) < 1e-6, 'blackout back at the setting');
await press('Flashlight: on'); assert.equal(await ev(() => window.__z.settings.flashlight), false); await press('Flashlight: off'); assert.equal(await ev(() => window.__z.settings.flashlight), true);
await press('Shadows: on'); assert.deepEqual(await ev(() => [window.__z.mood.spot.castShadow, window.__z.renderer.shadowMap.enabled]), [false, false], 'shadows off');
await press('Shadows: off'); assert.deepEqual(await ev(() => [window.__z.mood.spot.castShadow, window.__z.ctx.quality.shadows > 0]), [true, true], 'shadows back (high tier)');
await press('Performance HUD: off'); await frames(2);
assert.deepEqual(await ev(() => [window.__z.settings.perfHud, window.__z.camera.children.some((m) => m.renderOrder === 65 && m.visible)]), [true, true], 'perf HUD on');
await press('Performance HUD: on'); await frames(2); assert.equal(await ev(() => window.__z.camera.children.some((m) => m.renderOrder === 65 && m.visible)), false);
const qs = [];
for (let i = 0; i < 5; i++) { const lab = (await ev(() => window.__t.labels())).find((l) => l.startsWith('Quality: ')); await press(lab); qs.push(await ev(() => [window.__z.settings.quality, window.__z.ctx.quality.name])); }
assert.deepEqual(qs.map((q) => q[0]), ['low', 'medium', 'high', 'ultra', 'auto'], 'quality cycles'); assert.deepEqual(qs.slice(0, 4).map((q) => q[1]), ['low', 'medium', 'high', 'ultra'], 'tier applied');

// time scale: game time runs at a quarter of the frame time
step('time scale');
const ratio = () => ev(() => new Promise((res) => { const z = window.__z; let sum = 0, n = 0; const g0 = z.ctx.time.game; const tick = () => { sum += z.ctx.time.dt; if (++n < 40) requestAnimationFrame(tick); else res((z.ctx.time.game - g0) / sum); }; requestAnimationFrame(tick); }));
const r1 = await ratio(); await press('Time scale: 1×'); assert.equal(await ev(() => window.__z.debug.flags.timeScale), 0.25);
const r4 = await ratio(); await ev(() => window.__z.debug.page.setTab('zombies')); assert.match((await ev(() => window.__t.labels())).join('|'), /Time: 0\.25×/, 'both time buttons share the state');
await press('Time: 0.25×'); assert.equal(await ev(() => window.__z.debug.flags.timeScale), 1);
assert.ok(Math.abs(r1 - 1) < 0.1 && Math.abs(r4 - 0.25) < 0.05, `time scale 1 / 0.25 (${r1.toFixed(3)} / ${r4.toFixed(3)})`);

// ---- 9. set round
step('set round');
await press('+5'); await press('+1'); await press('−1'); await press('+5');
assert.match(await press('SET ROUND 11'), /Round set to 11/);
assert.deepEqual(await ev(() => [window.__z.G.round, window.__z.G.state, window.__z.alive]), [11, 'intermission', 0]);
for (let i = 0; i < 3; i++) await press('−5'); assert.ok((await ev(() => window.__t.labels())).includes('SET ROUND 1'), 'round steps clamp at 1');
await ev(() => { window.__z.G.timer = 1e6; });

// ---- 10. weapons: all 21 at tiers 0 / 1 / 2 (the desktop has one hand: both hand buttons give to it), points
step('weapons');
await ev(() => window.__z.debug.page.setTab('weapons'));
const given = [];
for (const [tier, hand] of [[0, 'RIGHT HAND'], [1, 'LEFT HAND'], [2, 'RIGHT HAND']]) {
  await press(`TIER ${tier}`); await press(hand);
  for (let p = 0; p < 3; p++) {
    const labs = (await ev(() => window.__t.labels())).filter((l) => /^\d+\. /.test(l));
    for (const l of labs) {
      const r = await ev((l) => { const z = window.__z, st = window.__t.press(l), h = z.hands[0], it = h.slot >= 0 ? z.G.inv[h.slot] : null; return { st, wi: it && it.wi, tier: it && it.tier, model: !!h.gun, guns: z.G.inv.filter((q) => z.WEAPONS[q.wi].kind !== 'melee').length, blades: z.G.inv.length - z.G.inv.filter((q) => z.WEAPONS[q.wi].kind !== 'melee').length }; }, l);
      const wi = +l.split('.')[0] - 1;
      assert.equal(r.wi, wi, `${l} in the hand`); assert.equal(r.tier, tier, `${l} tier ${tier}`); assert.match(r.st, /^Gave /);
      assert.ok(r.guns <= 3 && r.blades <= 1, 'bag limits kept'); given.push(`${wi}:${tier}`);
    }
    await press('NEXT ▶');
  }
}
assert.equal(new Set(given).size, 63, 'all 21 weapons at all 3 tiers');
const p0 = await ev(() => window.__z.G.points); await press('+10,000 POINTS'); assert.equal(await ev(() => window.__z.G.points), p0 + 10000, '+10,000 points');

// ---- 11. infinite ammo: shots fired with the mouse leave the magazine full; off, it runs down
step('infinite ammo');
await ev(() => window.__z.debug.page.setTab('weapons')); while (!(await ev(() => window.__t.labels())).includes('1. P-9 Sidearm')) await press('NEXT ▶');
await press('TIER 0'); await press('1. P-9 Sidearm'); await press('Infinite ammo: off');
// leave the gallery the way a player does: BACK -> settings -> BACK -> pause -> RESUME
await press('← BACK'); assert.equal(await ev(() => window.__z.menu.page), 'settings'); await press('← BACK'); assert.equal(await ev(() => window.__z.menu.page), 'pause'); await press('RESUME');
assert.deepEqual(await ev(() => [window.__z.menu.visible, window.__z.G.paused]), [false, false]);
await ev(() => { const z = window.__z; z.look.yaw = 0; z.look.pitch = -0.3; });
const fire = async (n) => { for (let i = 0; i < n; i++) { await pg.mouse.down(); await frames(2); await pg.mouse.up(); await frames(6); } };
const mag = await ev(() => { const z = window.__z, it = z.G.inv[z.hands[0].slot]; return { ammo: it.ammo, wi: it.wi, shots: z.hands[0].rl.shotsFired }; });
await fire(4);
const inf = await ev(() => { const z = window.__z, it = z.G.inv[z.hands[0].slot]; return { ammo: it.ammo, shots: z.hands[0].rl.shotsFired }; });
assert.ok(inf.shots - mag.shots >= 3, `shots fired (${inf.shots - mag.shots})`); assert.equal(inf.ammo, mag.ammo, 'infinite ammo: magazine stays full');
await ev(() => { window.__z.debug.tools.actions.setInfiniteAmmo(false); });
await fire(3);
const fin = await ev(() => { const z = window.__z, it = z.G.inv[z.hands[0].slot]; return { ammo: it.ammo, shots: z.hands[0].rl.shotsFired }; });
assert.ok(fin.shots > inf.shots && fin.ammo < inf.ammo, `without it the magazine runs down (${inf.ammo} -> ${fin.ammo})`);

// ---- 12. Settings > "Debug / test gallery" through the desktop mouse (camera aimed at the button, a real click)
step('settings entry by mouse');
await ev(() => { const z = window.__z; z.G.paused = true; z.menu.show('settings'); }); await frames(2);
await ev(() => {
  const z = window.__z, ui = z.menu.ui, btn = ui.buttons.find((x) => x.label === 'Debug / test gallery'), p = ui.p, T = z.THREE;
  const w = new T.Vector3(((btn.x + btn.w / 2) / p.w - 0.5) * p.wm, (0.5 - (btn.y + btn.h / 2) / p.h) * p.hm, 0).applyMatrix4(ui.mesh.matrixWorld).sub(z.ctx.headPos).normalize();
  z.look.yaw = Math.atan2(-w.x, -w.z); z.look.pitch = Math.asin(w.y);
});
await frames(3); await pg.mouse.down(); await frames(3); await pg.mouse.up(); await frames(2);
s = await ev(() => ({ page: window.__z.menu.page, round: window.__z.debug.page.state.round, pending: window.__z.debug.page.state.pendingRound }));
assert.equal(s.page, 'debug', 'the settings button opens the gallery'); assert.equal(s.round, 11, 'state() read on show'); assert.equal(s.pending, 11);
await press('← BACK'); assert.equal(await ev(() => window.__z.menu.page), 'settings');

// ---- every gallery button was pressed at least once, the save key is untouched, no errors
const log = await ev(() => window.__pressLog);
const stem = (l) => l.replace(/: (on|off|\S+)$/, '').replace(/^SET ROUND \d+$/, 'SET ROUND').replace(/^\d+\. .*/, 'weapon');
const want = ['ZOMBIES', 'WEAPONS', 'WORLD', 'FROZEN', 'WALKING', 'Civilian', 'Worker', 'Soldier', 'Heavy', 'Bloated', 'Walker', 'Runner', 'Crawler', 'Brute', 'Bloater', 'LINE-UP', 'KILL ALL', 'Ragdoll next', 'CUT A LIMB', 'BEHEAD', '−5', '−1', '+1', '+5', 'SET ROUND', 'Time', 'TIER 0', 'TIER 1', 'TIER 2', 'LEFT HAND', 'RIGHT HAND', 'weapon', 'NEXT ▶', 'Infinite ammo', 'God mode', '+10,000 POINTS', 'Blackout', 'Flashlight', 'Shadows', 'Performance HUD', 'Quality', 'Hit-zone capsules', 'Room planes', 'Time scale', '← BACK'];
await ev(() => { window.__z.menu.go('debug'); window.__z.debug.page.setTab('weapons'); }); await press('◀ PREV'); await press('ZOMBIES'); await press('WEAPONS'); await press('WORLD');
want.push('◀ PREV');
const pressed2 = new Set((await ev(() => window.__pressLog)).map(stem));
assert.deepEqual(want.filter((w) => !pressed2.has(w)), [], 'every gallery button pressed');
assert.equal(await ev(() => localStorage.getItem('breach-night-best-round')), '3', 'best-round save key untouched');
assert.deepEqual(errs, [], 'no page errors, console errors or warnings');
console.log(`debug.game OK: ${pressed2.size} distinct buttons, ${log.length + 4} presses; screenshots in ${out}`);
await b.close();
