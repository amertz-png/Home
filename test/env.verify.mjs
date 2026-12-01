// Verifies zombies/room/yard.js, dressing.js and props.js through test/pages/env.html in headless Chromium (SwiftShader).
//   node test/env.verify.mjs [shotsDir]          URL=http://localhost:8767 by default
// Checks: no console errors / shader warnings on every quality tier; draw calls (yard <= 10 for all openings together,
// props <= 6, dressing <= 6); props raycast + react (bottle shatters into glass debris with a sound, can and box are
// knocked and come to rest on the floor inside the room, lantern topples, the work light swings, flickers through
// onFlicker and settles); boardHit swings the work light; dressing.onPlankBroken drops rubble and swings the loose
// boards; quality tiers change counts; per-frame updates do not grow the heap. Writes screenshots for a human to LOOK at.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || process.env.SHOTS || '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad/shots/env';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc', '--enable-precise-memory-info'] });
const IGNORE = /GPU stall due to ReadPixels/;
async function open(query = '', viewport = { width: 1280, height: 720 }) {
  const pg = await b.newPage({ viewport }), errs = [];
  pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e))); pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 1500)}`); });
  await pg.goto(`${url}/test/pages/env.html${query}`); await pg.waitForFunction(() => window.__env && window.__env.ready, null, { timeout: 120000 });
  return { pg, errs, ev: (f, a) => pg.evaluate(f, a), clean: (what) => assert.deepEqual(errs, [], `console errors / warnings after ${what}`) };
}
const ok = (msg) => console.log('  ok  ' + msg);

// ---------------------------------------------------------------- 1. looks (1280x720)
{
  const { pg, ev, clean } = await open();
  const shot = async (name, view, steps = 2) => { await ev(([v, s]) => { const e = window.__env; e.setView(v); e.step(s); e.render(); }, [view, steps]); await pg.screenshot({ path: `${out}/${name}.png` }); };
  await shot('01-door-boarded', 'door', 30); await shot('02-window-boarded', 'window');
  await shot('03-room-overview', 'room'); await shot('04-floor-at-door', 'floorDoor'); await shot('05-window-close', 'windowClose');
  await ev(() => window.__env.boards(false));
  await shot('06-door-open', 'door'); await shot('07-door-oblique', 'doorSide'); await shot('08-door-oblique-other-side', 'doorSide2'); await shot('09-door-close-low', 'doorLow');
  await shot('10-window-open', 'window'); await shot('11-window-oblique', 'windowSide'); await shot('12-window-close-open', 'windowClose');
  await shot('13-ceiling-leak-check', 'ceilingLeak');
  // props close-ups (views computed from the live props)
  const views = await ev(() => { const e = window.__env, P = e.props.list, bx = P.find((p) => p.kind === 'box'), la = P.find((p) => p.kind === 'lantern'), w = e.props.workLight, v = (p, d) => [[p.x + d[0], p.y + d[1], p.z + d[2]], [p.x, p.y, p.z]];
    const toC = (p) => { const dx = -p.x, dz = -p.z, l = Math.hypot(dx, dz) || 1; return [dx / l * 0.9, 0.55, dz / l * 0.9]; };
    return { box: bx && v(bx.pos, toC(bx.pos)), lantern: la && v(la.pos, toC(la.pos).map((x) => x * 0.7)), work: w && [[w.pos.x - 0.9, w.pos.y - 0.25, w.pos.z + 0.9], [w.pos.x, w.pos.y - 0.05, w.pos.z]] }; });
  if (views.box) await shot('14-props-box-cluster', views.box); if (views.lantern) await shot('15-props-lantern', views.lantern); if (views.work) await shot('16-work-light', views.work);
  // shoot: the bottles near the box, a can, the box, the work light (swing + flicker)
  const sh = await ev(() => { const e = window.__env, P = e.props.list, r = {};
    const bottle = P.find((p) => p.kind === 'bottle' && p.enabled), can = P.find((p) => p.kind === 'can' && p.enabled), box = P.find((p) => p.kind === 'box' && p.enabled);
    e.setView([[bottle.pos.x * 0.4, 1.5, bottle.pos.z * 0.4], [bottle.pos.x, bottle.pos.y, bottle.pos.z]]);
    r.bottle = e.shoot([bottle.pos.x, bottle.pos.y, bottle.pos.z], 1); e.step(3);
    if (can) { e.setView([[can.pos.x * 0.4, 1.5, can.pos.z * 0.4], [can.pos.x, can.pos.y, can.pos.z]]); r.can = e.shoot([can.pos.x, can.pos.y, can.pos.z], 1); }
    if (box) { e.setView([[box.pos.x * 0.3, 1.4, box.pos.z * 0.3], [box.pos.x, box.pos.y + box.half.y * 0.6, box.pos.z]]); r.box = e.shoot([box.pos.x, box.pos.y + box.half.y * 0.6, box.pos.z], 2); }
    return r; });
  await shot('17-after-shots-t0.05', views.box || 'room', 3);
  await shot('18-after-shots-t1', views.box || 'room', 57);
  await ev(() => { const e = window.__env, w = e.props.workLight; e.setView([[w.pos.x - 1.2, 1.5, w.pos.z + 1.4], [w.pos.x, w.pos.y, w.pos.z]]); e.shoot([w.pos.x, w.pos.y, w.pos.z], 1.5); });
  await shot('19-work-light-swinging', 'room', 20);
  console.log('  shots:', JSON.stringify(sh));
  clean('screenshots'); ok('screenshots written to ' + out);
  await pg.close();
}
// low-tier looks
{
  const { pg, ev, clean } = await open('?quality=low&boards=0');
  for (const [n, v] of [['20-low-door', 'doorLow'], ['21-low-window', 'windowClose']]) { await ev((v) => { const e = window.__env; e.setView(v); e.step(2); e.render(); }, v); await pg.screenshot({ path: `${out}/${n}.png` }); }
  clean('low tier screenshots'); ok('low tier screenshots');
  await pg.close();
}

// ---------------------------------------------------------------- 2. behaviour (480x270)
for (const q of ['low', 'medium', 'high', 'ultra']) {
  const { ev, clean, pg } = await open(`?quality=${q}`, { width: 480, height: 270 });
  const r = await ev(() => { const e = window.__env; e.setView('door'); e.step(2); e.render();
    return { yard: e.drawCallsOf([e.yard.group]), props: e.drawCallsOf([e.props.group]), dressing: e.drawCallsOf([e.dressing.group]), stats: e.yard.stats(), n: e.props.list.filter((p) => p.enabled).length, programs: e.programs(), tYard: e.tYard }; });
  // drawCallsOf counts from one view; count every yard mesh that has something to draw as the upper bound too
  assert.ok(r.stats.drawCalls <= 10, `yard draw calls ${r.stats.drawCalls} > 10 (${q})`);
  assert.ok(r.yard <= 10 && r.props <= 6 && r.dressing <= 6, `draw calls yard ${r.yard} props ${r.props} dressing ${r.dressing} (${q})`);
  ok(`${q}: draw calls yard ${r.yard} (meshes ${r.stats.drawCalls}), props ${r.props}, dressing ${r.dressing}; yard vertices ${r.stats.vertices}, trees ${r.stats.trees}, lamps ${r.stats.lamps}; enabled props ${r.n}; programs ${r.programs}; yard build ${r.tYard.toFixed(0)} ms`);
  clean(`quality ${q}`);
  if (q !== 'medium') { await pg.close(); continue; }

  // ---- props raycast + reactions
  const t = await ev(() => {
    const e = window.__env, P = e.props.list, out = {}, THREE = e.THREE, wallsIn = (p) => e.walls.every((w) => (p.x - w.cx) * w.nx + (p.z - w.cz) * w.nz > -0.01);
    const aim = (p, dy = 0) => { const l = Math.hypot(p.x, p.z) || 1; e.setView([[p.x - p.x / l * 0.6, 1.4, p.z - p.z / l * 0.6], [p.x, p.y + dy, p.z]]); }; // from above, on the room side
    // bottle
    const bottle = P.find((p) => p.kind === 'bottle' && p.enabled); aim(bottle.pos); const nDeb0 = e.fx.debris.live || 0; e.sounds.length = 0;
    const o = e.camera.position.clone(), d = bottle.pos.clone().sub(o).normalize(); const h = e.props.raycast(o, d, 30);
    out.bottleRay = h && { kind: h.prop.kind, surface: h.surface, t: h.t, nDotD: h.normal.dot(d) };
    e.props.hit(h, d, 1); e.step(2); out.bottleAlive = bottle.alive; out.bottleSounds = e.sounds.map((s) => s.join(':'));
    out.debris = e.fx.stats().debris; out.again = (() => { const h2 = e.props.raycast(o, d, 30); return h2 ? h2.prop === bottle : false; })();
    // miss
    out.miss = e.props.raycast(new THREE.Vector3(0, 1.6, 0), new THREE.Vector3(0, 1, 0), 30);
    // can
    const can = P.find((p) => p.kind === 'can' && p.enabled); aim(can.pos); const c0 = can.pos.clone(); e.sounds.length = 0;
    out.can = e.shoot([can.pos.x, can.pos.y, can.pos.z], 1); out.canSounds = e.sounds.map((s) => s.join(':'));
    let tc = 0; while (can.awake && tc < 600) { e.step(1); tc++; } out.canMoved = can.pos.distanceTo(c0); out.canRestT = tc / 60; out.canY = can.pos.y; out.canInside = wallsIn(can.pos);
    // box (power 2)
    const box = P.find((p) => p.kind === 'box' && p.enabled); aim(box.pos, box.half.y * 0.6); const b0 = box.pos.clone(), q0 = box.quat.clone();
    out.box = e.shoot([box.pos.x, box.pos.y + box.half.y * 0.6, box.pos.z], 2.5); let tb = 0; while (box.awake && tb < 900) { e.step(1); tb++; }
    out.boxMoved = box.pos.distanceTo(b0); out.boxTurned = 2 * Math.acos(Math.min(1, Math.abs(box.quat.dot(q0)))); out.boxRestT = tb / 60; out.boxInside = wallsIn(box.pos);
    { const m = new THREE.Matrix4().makeRotationFromQuaternion(box.quat).elements; out.boxFloorGap = box.pos.y - (Math.abs(m[1]) * box.half.x + Math.abs(m[5]) * box.half.y + Math.abs(m[9]) * box.half.z); }
    // lantern
    e.props.clear(); // the knocked box may have slid in front of the lantern
    const la = P.find((p) => p.kind === 'lantern' && p.enabled); if (la) { aim(la.pos); const l0 = la.pos.clone(); out.lantern = e.shoot([la.pos.x, la.pos.y, la.pos.z], 1.5); let tl = 0; while (la.awake && tl < 900) { e.step(1); tl++; } out.lanternMoved = la.pos.distanceTo(l0); out.lanternRestT = tl / 60; }
    // work light: shoot -> swing + flicker -> settles
    const w = e.props.workLight; e.flickers.length = 0; e.setView([[w.pos.x - 1.2, 1.5, w.pos.z + 1.4], [w.pos.x, w.pos.y, w.pos.z]]);
    out.work = e.shoot([w.pos.x, w.pos.y, w.pos.z], 1); let peak = 0; for (let i = 0; i < 60; i++) { e.step(1); peak = Math.max(peak, e.props.swing().angle); }
    out.workPeak = peak; out.flickers = e.flickers.length; out.flickerMin = Math.min(...e.flickers, 1);
    e.step(60 * 25); out.workAfter25s = e.props.swing().angle; out.flickerLast = e.flickers[e.flickers.length - 1]; out.levelAfter = e.props.workLight.level;
    // zombie hits the boards
    e.props.boardHit(e.R.openings[0], 1); let pk = 0; for (let i = 0; i < 40; i++) { e.step(1); pk = Math.max(pk, e.props.swing().angle); } out.boardPeak = pk;
    // dressing: a plank breaks
    const before = e.dressing.stats().rubble, lb = e.dressing.loose.find((x) => x.oi === 0), a0 = lb ? lb.ang : 0;
    e.dressing.onPlankBroken(e.R.openings[0], 2, e.R.openings[0].planks[2].mesh.getWorldPosition(new THREE.Vector3())); let mx = 0; for (let i = 0; i < 30; i++) { e.step(1); if (lb) mx = Math.max(mx, Math.abs(lb.ang - a0)); }
    out.rubble = [before, e.dressing.stats().rubble]; out.looseSwing = mx; e.step(600); out.looseAfter = lb ? Math.abs(lb.ang - lb.base) : 0;
    out.rubbleRest = (() => { const m = e.dressing.meshes.rubble, mat = new THREE.Matrix4(), p = new THREE.Vector3(); let maxY = 0; for (let i = 0; i < m.count; i++) { m.getMatrixAt(i, mat); p.setFromMatrixPosition(mat); maxY = Math.max(maxY, p.y); } return maxY; })();
    // clear restores
    e.props.clear(); out.cleared = P.every((p) => p.kind === 'work' || (p.alive && p.pos.distanceTo(p.homePos) < 1e-6));
    return out;
  });
  console.log('  props:', JSON.stringify(t));
  assert.ok(t.bottleRay && t.bottleRay.kind === 'bottle' && t.bottleRay.surface === 'glass' && t.bottleRay.nDotD < 0, 'bottle raycast');
  assert.equal(t.bottleAlive, false, 'bottle shattered'); assert.equal(t.again, false, 'a shattered bottle is not hit again');
  assert.ok(t.bottleSounds.some((s) => s.startsWith('imp.metal')), 'glass shatter sound'); assert.ok(t.debris > 0, 'glass debris spawned');
  assert.equal(t.miss, null, 'a ray at the ceiling hits nothing');
  assert.ok(t.can && t.can.surface === 'metal' && t.canMoved > 0.05 && t.canRestT < 10 && t.canY > 0 && t.canInside, 'can tumbles, rests on the floor inside the room');
  assert.ok(t.box && t.box.surface === 'cardboard' && (t.boxMoved > 0.03 || t.boxTurned > 0.2) && t.boxRestT < 15 && t.boxInside && Math.abs(t.boxFloorGap) < 0.01, 'box knocked and resting on a face');
  if (t.lantern) assert.ok(t.lanternMoved > 0.02, 'lantern knocked');
  assert.ok(t.work && t.work.surface === 'metal' && t.workPeak > 0.05, 'work light swings when shot');
  assert.ok(t.flickers > 2 && t.flickerMin < 0.5 && t.flickerLast === 1 && t.levelAfter === 1, 'work light flickers through onFlicker and ends steady');
  assert.ok(t.workAfter25s < 0.01, `work light settles (${t.workAfter25s})`);
  assert.ok(t.boardPeak > 0.01, 'boardHit swings the work light');
  assert.ok(t.rubble[1] > t.rubble[0] && t.looseSwing > 0.01 && t.looseAfter < 0.01 && t.rubbleRest < 0.06, 'plank break: rubble lands, loose boards swing and settle');
  assert.ok(t.cleared, 'clear() restores every prop');
  ok('props raycast + react, swing settles, dressing reacts');

  // ---- quality switch at runtime + allocation / time per frame
  const perf = await ev(() => {
    const e = window.__env, r = {}; e.setQuality('low'); e.render(); r.lowYard = e.yard.stats(); r.lowProps = e.props.list.filter((p) => p.enabled).length; r.lowCalls = e.drawCallsOf([e.yard.group]);
    e.setQuality('ultra'); e.render(); r.ultraYard = e.yard.stats(); r.ultraProps = e.props.list.filter((p) => p.enabled).length; e.setQuality('medium');
    const w = e.props.workLight, run = (n) => { for (let i = 0; i < n; i++) { if (i % 90 === 0) e.props.boardHit(e.R.openings[0], 1); e.yard.update(1 / 60, i / 60); e.props.update(1 / 60); e.dressing.update(1 / 60); } };
    run(300); if (window.gc) window.gc(); const h0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
    const t0 = performance.now(); run(3000); r.msPerFrame = (performance.now() - t0) / 3000;
    if (window.gc) window.gc(); r.heapGrowth = performance.memory ? performance.memory.usedJSHeapSize - h0 : 0; void w; return r; });
  console.log('  perf:', JSON.stringify(perf));
  assert.ok(perf.lowYard.trees < perf.ultraYard.trees && perf.lowYard.vertices < perf.ultraYard.vertices && perf.lowProps < perf.ultraProps, 'tiers change counts');
  assert.ok(perf.heapGrowth < 300000, `heap grew ${perf.heapGrowth} bytes over 3000 update frames`);
  ok(`quality switch; update() ${perf.msPerFrame.toFixed(3)} ms per frame (yard + props + dressing), heap growth ${perf.heapGrowth} B`);
  clean('behaviour');
  await pg.close();
}
// ---------------------------------------------------------------- 3. wired into the game (System 5 integration, 480x270)
{
  const pg = await b.newPage({ viewport: { width: 480, height: 270 } }), errs = [];
  pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e))); pg.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && /shader|program|WebGL: /i.test(m.text()) && !IGNORE.test(m.text()))) errs.push(`${m.type()}: ${m.text().slice(0, 600)}`); });
  await pg.goto(`${url}/zombies/`); await pg.waitForFunction(() => window.__z && document.getElementById('enter-desktop')); await pg.click('#enter-desktop');
  const ev = (f, a) => pg.evaluate(f, a);
  await ev(() => { const z = window.__z; z.newGame(); z.G.timer = 0.2; window.__hp = setInterval(() => { z.G.hp = z.G.maxHp; }, 50); });
  await pg.waitForFunction(() => window.__z.G.state === 'wave', null, { timeout: 60000 });
  const g = await ev(async () => {
    const z = window.__z, e = z.env, THREE = z.THREE, out = {}, frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    z.G.toSpawn = 0; for (const q of z.zombies) if (q.state !== 'dead' && q.state !== 'dying') z.ctx.fn.killZombie(q, { noPoints: true });
    out.built = !!(e.yard && e.dressing && e.props) && [e.yard.group, e.dressing.group, e.props.group].every((gr) => gr.parent === z.scene);
    out.phase = e.phase;
    // a pistol round at a bottle goes through weapon/fire.js -> ctx.fn.rayProps / hitProp
    const bottle = e.props.list.find((p) => p.kind === 'bottle' && p.enabled && p.alive), from = new THREE.Vector3(bottle.pos.x * 0.3, 1.2, bottle.pos.z * 0.3), dir = bottle.pos.clone().sub(from).normalize();
    const it = z.G.inv[0], w = z.WEAPONS[it.wi]; z.ballistics.hitscan(from, dir, w, it, z.hands[0], w.dmg, 1, 1); out.bottleAlive = bottle.alive;
    // a zombie hitting the boards wears them; a break drops rubble inside
    const op = z.R.openings[0], pl = op.planks.find((p) => p.hp > 0), rub0 = e.dressing.stats().rubble;
    z.ctx.fn.hitPlank(op, pl, 1); out.wear1 = pl.wear; const c = pl.mesh.geometry.attributes.color; out.colorMin = Math.min(...c.array);
    z.ctx.fn.hitPlank(op, pl, 5); out.rubble = [rub0, e.dressing.stats().rubble];
    for (let i = 0; i < 4; i++) await frame();
    // ambience: beds running, one wind + horde pair per opening; an opening with every board gone is fully open
    for (let i = 0; i < 200 && !z.audio.ambienceOn; i++) await frame();
    for (const p of op.planks) if (p.hp > 0) z.ctx.fn.hitPlank(op, p, 5); await frame(); await frame();
    const A = z.audio._amb; out.amb = A && { on: z.audio.ambienceOn, n: A.open.length, open0: A.open[0].open, open1: A.open[1].open, horde: A.lv.horde, wet: z.audio.revAmount };
    // fog over a body outside matches the yard's own curve; a crawler inside leaves blood smears
    const walker = z.spawnZombie('walker', z.R.openings[1], 1); for (let i = 0; i < 3; i++) await frame(); out.fogNow = [walker.depth, walker.fog];
    // rebuild the room: the old yard / dressing / props leave the scene
    const before = z.scene.children.length, oldYard = e.yard.group; z.applyScan([]); out.sceneDelta = z.scene.children.length - before; out.oldYardGone = oldYard.parent === null; out.rebuilt = !!e.yard && e.yard.group !== oldYard;
    // new game: wear and props reset
    z.newGame(); out.wearAfterNew = Math.max(...z.R.openings.flatMap((o) => o.planks.map((p) => p.wear))); out.propsHome = e.props.list.every((p) => p.kind === 'work' || p.alive);
    // the yard draw is scissored to the openings on screen: looking up at the ceiling from the middle of the room draws none of it
    let cx = 0, cz = 0; for (const w2 of z.R.walls) { cx += w2.c.x / z.R.walls.length; cz += w2.c.z / z.R.walls.length; } z.camera.position.set(cx, 1.5, cz); z.look.yaw = 0; z.look.pitch = 1.4;
    await frame(); await frame(); await frame(); out.culledUp = !e.yard.group.visible;
    // looking at one opening from the middle of the room: the yard draws, scissored to a part of the screen
    const o0 = z.R.openings[0]; z.look.yaw = Math.atan2(-(o0.pos.x - cx), -(o0.pos.z - cz)); z.look.pitch = -0.1;
    await frame(); await frame(); const gl = z.renderer.getContext(), ground = e.yard.meshes.ground; let box = null; const f0 = ground.onBeforeRender; ground.onBeforeRender = (r, sc, cam) => { f0(r, sc, cam); box = Array.from(gl.getParameter(gl.SCISSOR_BOX)); };
    await frame(); ground.onBeforeRender = f0; out.openingScissor = box; out.full = [gl.drawingBufferWidth, gl.drawingBufferHeight]; out.scissorOff = !gl.isEnabled(gl.SCISSOR_TEST);
    return out; });
  const fogWant = await ev(async (d) => (await import('/zombies/room/yard.js?v=3')).yardFogAmount(d, 1), g.fogNow[0]);
  console.log('  game:', JSON.stringify(g), 'fog want', fogWant.toFixed(3));
  assert.ok(g.built, 'yard, dressing and props built into the scene'); assert.ok(g.phase === 'wave' || g.phase === 'waveLate', 'ambience phase follows the game');
  assert.ok(g.amb && g.amb.on && g.amb.n === 4 && g.amb.open0 === 1 && g.amb.open1 < 1 && g.amb.horde > 0, `ambience beds per opening, muffled by boards (${JSON.stringify(g.amb)})`);
  assert.equal(g.bottleAlive, false, 'a hitscan round shatters a bottle (fire.js -> rayProps / hitProp)');
  assert.ok(g.wear1 > 0 && g.colorMin < 1, 'a board hit wears the board'); assert.ok(g.rubble[1] > g.rubble[0], 'a broken board drops rubble inside');
  assert.ok(Math.abs(g.fogNow[1] - Math.min(0.95, fogWant)) < 0.03, `zombie fog follows the yard curve (${g.fogNow[1]} vs ${fogWant})`);
  assert.ok(g.oldYardGone && g.rebuilt && g.sceneDelta === 0, 'a rebuild disposes the old yard / dressing / props');
  assert.ok(g.wearAfterNew === 0 && g.propsHome, 'new game resets board wear and props');
  assert.ok(g.culledUp, 'no opening near the view (looking at the ceiling): the yard is not drawn');
  assert.ok(g.openingScissor && g.openingScissor[2] * g.openingScissor[3] > 0 && g.openingScissor[2] * g.openingScissor[3] < 0.8 * g.full[0] * g.full[1] && g.scissorOff, `one opening in view: the yard is scissored to part of the screen (${g.openingScissor} of ${g.full}), scissor test restored`);
  assert.deepEqual(errs, [], 'no page errors in the game');
  ok('game integration: props hook, board wear + dressing, ambience per opening, zombie fog, rebuild / new game, yard cull + scissor');
  await pg.close();
}
await b.close();
console.log('env.verify: all checks passed');
