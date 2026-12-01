// Verifies zombies/fx/* through test/pages/fx.html in headless Chromium (SwiftShader).
//   node test/fx.verify.mjs [shotsDir]          URL=http://localhost:8767 by default
// Checks: no console errors / shader warnings (plain ACES and with the game's CustomToneMapping grade installed), the
// mixed-reality alpha contract read back from an alpha canvas over half-transparent black (glow particles, segments and
// dust leave alpha untouched; solid particles and decals only ever raise it and stay valid premultiplied colour), draw
// calls do not grow with load, pools never exceed their caps in a stress run, quality changes resize the pools, update()
// does not allocate, and JS time per fx.update() under load. Writes screenshots for a human to LOOK at.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || process.env.SHOTS || '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad/shots/fx';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc', '--enable-precise-memory-info'] });
const IGNORE = /GPU stall due to ReadPixels/;
async function open(query = '', viewport = { width: 1280, height: 720 }) {
  const pg = await b.newPage({ viewport }), errs = [];
  pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e))); pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 1500)}`); });
  await pg.goto(`${url}/test/pages/fx.html${query}`); await pg.waitForFunction(() => window.__fx && window.__fx.ready, null, { timeout: 120000 });
  return { pg, errs, ev: (f, a) => pg.evaluate(f, a), clean: (what) => assert.deepEqual(errs, [], `console errors / warnings after ${what}`) };
}
const ok = (msg) => console.log('  ok  ' + msg);

// ---------------------------------------------------------------- 1. looks (1280x720 screenshots)
{
  const { pg, ev, clean } = await open();
  const shot = async (name, view) => { await ev((v) => { window.__fx.setView(v); window.__fx.render(); }, view); await pg.screenshot({ path: `${out}/${name}.png` }); };
  await ev(() => { const f = window.__fx; f.holes(); f.blood(); f.brass(); f.step(20, false); });
  await shot('01-overview', 'overview'); await shot('02-plaster-holes', 'holes'); await shot('03-wood', 'wood'); await shot('04-metal', 'metal'); await shot('05-glass', 'glass'); await shot('06-blood-wall', 'blood');
  await ev(() => window.__fx.step(240, false)); // 4 s later: runs have crept down, dust settled, brass asleep, drops landed
  await shot('07-blood-4s', 'blood'); await shot('08-floor-4s', 'floor');
  await ev(() => { const f = window.__fx; f.fx.clear(); f.boom(); f.step(2, false); }); await shot('09-explosion-t0.03', 'boom');
  await ev(() => window.__fx.step(10, false)); await shot('10-explosion-t0.2', 'boom');
  await ev(() => window.__fx.step(48, false)); await shot('11-explosion-t1.0', 'boom');
  await ev(() => { const f = window.__fx; f.fx.clear(); f.muzzles(0); f.step(1, false); }); await shot('12-muzzle-cold', 'muzzle');
  await ev(() => { const f = window.__fx; f.fx.clear(); for (let i = 0; i < 30; i++) { f.muzzles(i / 30); f.step(6, false); } f.step(30, false); }); await shot('13-muzzle-smoke-after-hot-burst', 'muzzle');
  await ev(() => { const f = window.__fx; f.fx.clear(); f.beams(); f.step(2, false); }); await shot('14-beams', 'overview');
  await ev(() => { const f = window.__fx; f.fx.clear(); f.fx.setAmbient(0.05, 0.05, 0.07); f.shafts(); f.fx.dust.setCenter(0, 1.4, 0.3); f.step(1, false); }); await shot('15-dust-in-flashlight-and-shaft', 'dust'); await ev(() => { window.__fx.shafts(false); window.__fx.fx.setAmbient(0.22, 0.24, 0.3); });
  const atl = await ev(() => window.__fx.atlases());
  for (const k in atl) fs.writeFileSync(`${out}/atlas-${k}.png`, Buffer.from(atl[k].split(',')[1], 'base64'));
  clean('screenshots'); ok('screenshots written to ' + out);
  await pg.close();
}

// ---------------------------------------------------------------- 2. behaviour (480x270)
for (const grade of ['0', '1']) {
  const { ev, clean, pg } = await open(`?grade=${grade}`, { width: 480, height: 270 });
  console.log(`tone mapping: ${grade === '1' ? 'CustomToneMapping + grade (installGrade patch)' : 'ACES (no grade installed)'}`);
  // ---- alpha contract
  const probe = await ev(() => {
    const f = window.__fx, r = {}; f.fx.clear(); f.setView('overview');
    f.fx.impacts.explosion(0, 1.2, -0.4, 1, 0xff8a3a, 0, 1, 0); f.muzzles(0.5); f.beams(); f.fx.impacts.impact('metal', 1.2, 1.2, -0.98, 0, 0, 1, 0, 0, -1, 2);
    f.blood(); f.holes(); f.fx.setAmbient(0.3, 0.3, 0.3); f.step(4, false);
    for (const k of ['glow', 'segs', 'dust', 'solid', 'decals']) r[k] = f.alphaProbe(k);
    return r;
  });
  for (const k of ['glow', 'segs', 'dust']) { const p = probe[k]; assert.ok(p.lit > 50, `${k}: draws something (${p.lit} lit px)`); assert.equal(p.alphaChanged, 0, `${k}: framebuffer alpha untouched (${p.alphaChanged} px changed, range ${p.minA}..${p.maxA})`); ok(`${k}: ${p.lit} lit px, alpha stays 128 everywhere`); }
  for (const k of ['solid', 'decals']) { const p = probe[k]; assert.ok(p.alphaUp > 50, `${k}: covers something`); assert.equal(p.alphaDown, 0, `${k}: never lowers alpha`); assert.equal(p.overPremul, 0, `${k}: valid premultiplied output (rgb <= a)`); ok(`${k}: ${p.alphaUp} px raise alpha (max ${p.maxA}), none lower it, all rgb <= a`); }
  // ---- draw calls: constant under load, pools capped
  const dc = await ev(() => {
    const f = window.__fx, fx = f.fx; fx.clear(); f.setView('overview');
    const full = () => { f.holes(); f.blood(); f.brass(); f.beams(); f.muzzles(1); fx.impacts.explosion(0.5, 0.2, -0.2, 1, 0xff8a3a, 0, 1, 0); fx.debris.spawn('plank', 0, 1, 0, 0, 1, 0); fx.debris.spawn('energyCell', 0, 1, 0, 0, 1, 0); };
    full(); f.step(1, false); const light = f.render().calls;
    let maxCalls = 0, over = [], ms = [], counts, tot = 0;
    for (let k = 0; k < 120; k++) {
      for (let j = 0; j < 6; j++) full();
      const t0 = performance.now(); fx.update(1 / 60); ms.push(performance.now() - t0); tot += performance.now() - t0;
      if (k % 10 === 0) { maxCalls = Math.max(maxCalls, f.render().calls); }
      const c = f.counts();
      if (c.solid > c.solidCap || c.glow > c.glowCap) over.push(['particles', k, c.solid, c.glow]);
      c.decalLive.forEach((n, i) => { if (n > c.decalCaps[i]) over.push(['decals', i, n, c.decalCaps[i]]); });
      for (const s in c.debris) if (c.debris[s] > c.debrisCaps[s]) over.push(['debris', s, c.debris[s], c.debrisCaps[s]]);
      counts = c;
    }
    ms.sort((a, b) => a - b);
    const sceneOnly = (() => { fx.clear(); fx.dust.points.visible = false; fx.solid.points.visible = fx.glow.points.visible = false; fx.decals.mesh.visible = false; const c = f.render().calls; fx.dust.points.visible = fx.solid.points.visible = fx.glow.points.visible = fx.decals.mesh.visible = true; return c; })();
    return { light, maxCalls, over, counts, sceneOnly, avg: tot / ms.length, p95: ms[Math.floor(ms.length * 0.95)], max: ms[ms.length - 1] };
  });
  const fxCalls = dc.maxCalls - dc.sceneOnly;
  assert.ok(dc.maxCalls <= dc.light, `draw calls do not grow with load (${dc.light} light vs ${dc.maxCalls} stressed)`);
  assert.ok(fxCalls <= 11, `fx draw calls bounded (${fxCalls})`);
  assert.deepEqual(dc.over, [], 'no pool ever exceeded its cap');
  ok(`draw calls: ${dc.light} with a little of everything, ${dc.maxCalls} under 6x load (scene alone ${dc.sceneOnly}, fx ${fxCalls})`);
  ok(`stress (6 full volleys per frame x 120 frames): pools at ${JSON.stringify(dc.counts)}`);
  ok(`fx.update() JS under load (pools full): mean ${dc.avg.toFixed(3)} ms, p95 ${dc.p95.toFixed(3)} ms, max ${dc.max.toFixed(3)} ms`);
  // ---- typical frame cost: a rifle shot on plaster every frame (performance.now() is 0.1 ms coarse here: means are what count)
  const typ = await ev(() => {
    const f = window.__fx, fx = f.fx; fx.clear(); const ms = [], sp = [];
    for (let k = 0; k < 300; k++) {
      const t1 = performance.now(); fx.impacts.muzzle(-1, 1, 0.4, 1, 0, 0, 'rifle', 0.5); fx.impacts.impact('plaster', Math.random() - 0.5, 1 + Math.random(), -1, 0, 0, 1, 0, 0, -1, 1); fx.impacts.eject('rifleBrass', -1, 1, 0.4, 0, 0, 1, 0, 1, 0); sp.push(performance.now() - t1);
      const t0 = performance.now(); fx.update(1 / 60); ms.push(performance.now() - t0);
    }
    const sum = (a) => a.reduce((x, y) => x + y, 0); ms.sort((a, b) => a - b); return { avg: sum(ms) / ms.length, p95: ms[285], spawn: sum(sp) / sp.length, counts: f.counts() };
  });
  ok(`typical (a rifle shot + plaster impact + brass every frame): update ${typ.avg.toFixed(3)} ms mean / ${typ.p95.toFixed(3)} p95, spawning ${typ.spawn.toFixed(3)} ms mean; ${typ.counts.solid} solid, ${typ.counts.glow} glow live`);
  // ---- no allocation in update() / impacts (heap after GC, 3000 iterations)
  if (grade === '0') {
    const heap = await ev(() => {
      if (!window.gc || !performance.memory) return null;
      const f = window.__fx, fx = f.fx, run = (n) => { for (let k = 0; k < n; k++) { fx.impacts.impact(['plaster', 'wood', 'metal', 'glass', 'flesh', 'dirt'][k % 6], 0, 1, -1, 0, 0, 1, 0, 0, -1, 1); fx.impacts.muzzle(0, 1, 0, 1, 0, 0, 'shotgun', 0.7); if (k % 50 === 0) fx.impacts.explosion(0, 0.2, 0, 1, 0xff8a3a, 0, 1, 0); fx.segs.bolt(f.V0, f.V1, 0x66ccff, 0.02, 0.2); fx.update(1 / 60); } };
      f.V0 = new f.THREE.Vector3(0, 1, 0); f.V1 = new f.THREE.Vector3(1, 1, -1);
      run(500); window.gc(); const h0 = performance.memory.usedJSHeapSize; run(3000); window.gc(); const h1 = performance.memory.usedJSHeapSize; return { h0, h1 };
    });
    if (heap) { const d = (heap.h1 - heap.h0) / 1024; assert.ok(d < 64, `heap grew ${d.toFixed(1)} KB over 3000 frames`); ok(`no allocation: heap ${d >= 0 ? '+' : ''}${d.toFixed(1)} KB after 3000 frames of impacts + update (GC'd)`); }
    else console.log('  (heap check skipped: gc / performance.memory unavailable)');
  }
  // ---- quality changes resize pools without errors
  // (a new particle pool size waits for the ring to empty, at most PARTICLE_TUNING.capWait seconds: a governor step mid-wave
  // must not wipe the particles in flight)
  const keep = await ev(() => { const f = window.__fx, fx = f.fx; fx.setQuality(f.QUALITY.high); fx.clear(); f.holes(); f.blood(); f.step(2, false); const before = fx.solid.live; fx.setQuality(f.QUALITY.low); f.step(1, false); return { before, after: fx.solid.live, cap: fx.solid.cap }; });
  assert.ok(keep.before > 0 && keep.after > 0 && keep.cap === 1100, `a tier change keeps the live particles: ${JSON.stringify(keep)}`);
  ok(`tier change mid-burst keeps live particles (${keep.before} -> ${keep.after}), new pool size waits for the ring to empty`);
  const qc = await ev(() => { const f = window.__fx, fx = f.fx, r = {}, wait = Math.ceil((f.PARTICLE_TUNING.capWait + 0.1) * 60); for (const t of ['low', 'medium', 'high', 'ultra']) { fx.setQuality(f.QUALITY[t]); f.step(wait, false); f.holes(); f.blood(); f.brass(); f.step(2); const c = f.counts(); r[t] = { solidCap: c.solidCap, decals: c.decalCaps.reduce((a, b) => a + b, 0), casings: c.debrisCaps.casing, dust: fx.dust.count }; } fx.setQuality(f.QUALITY.high); return r; });
  ok(`quality tiers: ${Object.entries(qc).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ')}`);
  assert.ok(qc.low.solidCap < qc.high.solidCap && qc.low.decals < qc.ultra.decals);
  // ---- sounds routed
  const snd = await ev(() => ({ ...window.__fx.sounds }));
  assert.ok(snd.plaster && snd.metal && snd.explosion, 'impact sounds reported'); assert.ok(snd.pistolBrass || snd.rifleBrass, 'brass bounce sounds reported');
  ok(`onSound kinds: ${Object.keys(snd).join(', ')}`);
  clean(`behaviour run (grade=${grade})`); ok('no console errors or shader warnings');
  await pg.close();
}
await b.close();
console.log('fx.verify: all checks passed');
