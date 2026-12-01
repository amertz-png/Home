// Drives Breach Night through a real WebXR session using Meta's IWER emulator (Quest 3 profile),
// with a synthetic room scan: four walls, one door, one window, a couch and a floor.
// usage: node test/xr.emulated.mjs <dir>      <dir> holds node_modules/iwer (or set IWER=path) and receives the screenshots.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const S = process.argv[2] || '.', iwer = fs.readFileSync((process.env.IWER || S + '/node_modules/iwer') + '/build/iwer.min.js', 'utf8'), url = process.env.URL || 'http://localhost:8767';
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 480, height: 270 } }); // SwiftShader is a CPU rasteriser: keep it small so game time keeps up
const errs = []; pg.on('pageerror', (e) => errs.push(String(e.stack || e))); pg.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await pg.addInitScript(iwer + `;(() => {
  const d = new IWER.XRDevice(IWER.metaQuest3); d.installRuntime({ forceInstall: true }); window.__xr = d; d.position.set(0.3, 1.6, 0.2);
  const quat = (xa, ya, za) => { // rotation matrix columns -> quaternion
    const m00 = xa[0], m10 = xa[1], m20 = xa[2], m01 = ya[0], m11 = ya[1], m21 = ya[2], m02 = za[0], m12 = za[1], m22 = za[2], tr = m00 + m11 + m22; let x, y, z, w;
    if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s; }
    else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s; }
    else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s; }
    else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s; }
    return { x, y, z, w };
  };
  const vert = (label, cx, cy, cz, yaw, w, h) => { const t = [Math.cos(yaw), 0, -Math.sin(yaw)], n = [Math.sin(yaw), 0, Math.cos(yaw)], dn = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]].map((v) => -v);
    const z = [t[1] * n[2] - t[2] * n[1], t[2] * n[0] - t[0] * n[2], t[0] * n[1] - t[1] * n[0]]; // x cross y, keeps it right-handed
    return new IWER.NativePlane(new IWER.XRRigidTransform({ x: cx, y: cy, z: cz, w: 1 }, quat(t, n, z)), [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2]].map(([x, zz]) => ({ x, y: 0, z: zz, w: 1 })), label); };
  const planes = [vert('wall', 0, 1.25, -2.5, 0, 4, 2.5), vert('wall', 0, 1.25, 2.5, Math.PI, 4, 2.5), vert('wall', -2, 1.25, 0, Math.PI / 2, 5, 2.5), vert('wall', 2, 1.25, 0, -Math.PI / 2, 5, 2.5),
    vert('door', 1, 1.0, -2.49, 0, 0.9, 2.0), vert('window', -1.99, 1.5, 0.8, Math.PI / 2, 1.4, 1.0), vert('couch', 0, 0.4, 1.5, 0, 2, 0.8),
    new IWER.NativePlane(new IWER.XRRigidTransform({ x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: 0, w: 1 }), [[-2, -2.5], [2, -2.5], [2, 2.5], [-2, 2.5]].map(([x, z]) => ({ x, y: 0, z, w: 1 })), 'floor')];
  const base = { trackedPlanes: new Set(planes), trackedMeshes: new Set(), environmentCanvas: document.createElement('canvas') };
  d[IWER.P_DEVICE].sem = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => undefined) }); // the emulator only needs the planes; stub the rest
})();`);
await pg.goto(url + '/zombies/');
const ev = (f, a) => pg.evaluate(f, a);
const until = (f, a, timeout = 30000) => pg.waitForFunction(f, a, { timeout, polling: 50 });
// Waits on the game, never on the wall clock: n rendered frames, or s seconds of game time.
const frames = (n) => ev((n) => new Promise((res) => { const r = window.__z.renderer, f0 = r.info.render.frame; const id = setInterval(() => { if (r.info.render.frame - f0 >= n) { clearInterval(id); res(); } }, 10); }), n);
const gameWait = (sec) => ev((sec) => new Promise((res) => { const z = window.__z, t0 = z.ctx.time.game, w0 = performance.now(); const id = setInterval(() => { if (z.ctx.time.game - t0 >= sec || performance.now() - w0 > sec * 8000) { clearInterval(id); res(); } }, 30); }), sec);
const button = async (name, v) => { await ev(([name, v]) => window.__xr.controllers.right.updateButtonValue(name, v), [name, v]); await frames(3); };
await until(() => window.__z && !document.getElementById('enter-ar').disabled);
await ev(() => { const z = window.__z; window.__ev = []; for (const n of ['sessionStart', 'sessionEnd', 'roomBuilt', 'roundStart', 'shot', 'playerHurt', 'qualityChanged']) z.ctx.on(n, (a) => window.__ev.push(n + (typeof a === 'string' || typeof a === 'number' ? ':' + a : ''))); });
await pg.click('#enter-ar'); await until(() => window.__z.G.state === 'menu' && window.__z.menu.visible);
const scan = await ev(() => { const z = window.__z, s = z.renderer.xr.getSession(); return { state: z.G.state, info: z.R.info, real: z.R.real, found: z.R.found, walls: z.R.walls.length, openings: z.R.openings.map((o) => ({ kind: o.kind, x: +o.pos.x.toFixed(2), z: +o.pos.z.toFixed(2), w: +o.w.toFixed(2), h: +o.h.toFixed(2), y0: +o.y0.toFixed(2), n: [+o.n.x.toFixed(1), +o.n.z.toFixed(1)], planks: o.planks.length })), stations: z.R.stations.length, menu: z.menu.visible && z.menu.page, tier: z.ctx.quality.name, rate: s.frameRate, budget: +z.perf.budget.toFixed(2), ev: window.__ev.slice() }; });
console.log('scan:', JSON.stringify(scan));
assert.equal(scan.state, 'menu'); assert.equal(scan.menu, 'main'); assert.ok(scan.real, 'uses the real door and window'); assert.equal(scan.walls, 4); assert.equal(scan.openings.length, 2);
assert.equal(scan.stations, 19, 'every wall station fits the 4 x 5 m room'); assert.ok(scan.ev.includes('sessionStart:immersive-ar') && scan.ev.includes('roomBuilt'), 'session and room events fire');
assert.equal(scan.rate, 72, 'the session is asked for 72 Hz'); assert.ok(Math.abs(scan.budget - 1000 / 72) < 0.01);
const door = scan.openings.find((o) => o.kind === 'door'), win = scan.openings.find((o) => o.kind === 'window');
assert.ok(Math.abs(door.x - 1) < 0.05 && Math.abs(door.z + 2.5) < 0.05 && door.n[1] === 1, 'door sits on the real door, facing in');
assert.ok(Math.abs(win.x + 2) < 0.05 && Math.abs(win.z - 0.8) < 0.05 && win.n[0] === 1 && Math.abs(win.y0 - 1) < 0.03, 'window sits on the real window');
await pg.screenshot({ path: S + '/xr-menu.png' });
// --- wallHit: openings, solid wall, floor, ceiling, and a scan that lists the door wall twice
const rays = await ev(() => {
  const z = window.__z, T = z.THREE, R = z.R, o = new T.Vector3(0.2, 1.4, 0), fn = z.ctx.fn.wallHit;
  const ray = (x, y, zz) => { const d = new T.Vector3(x, y, zz).sub(o).normalize(), t = fn(o, d); return t === Infinity ? 'out' : `${R.hit.surface}@${t.toFixed(2)}|${R.hit.p.y.toFixed(2)}`; };
  const all = () => ({ door: ray(1, 1.0, -2.5), window: ray(-2, 1.5, 0.8), wall: ray(-1, 1.4, -2.5), side: ray(2, 1.4, -1), floor: ray(0.9, 0, -0.5), ceiling: ray(0.2, 9, -0.4), sill: ray(-2, 0.5, 0.8), short: fn(o, new T.Vector3(0, 0, -1), 1) });
  const r = { ceil: R.ceil, plain: all() }, dw = R.openings.find((q) => q.kind === 'door').wall;
  const dup = { c: dw.c.clone().addScaledVector(dw.n, -0.03), n: dw.n, right: dw.right, w: dw.w, h: dw.h, open: [] };
  R.walls.push(dup); r.dupLast = all(); R.walls.pop(); R.walls.unshift(dup); r.dupFirst = all(); R.walls.shift(); R.walls.reverse(); r.reversed = all(); R.walls.reverse();
  return r;
});
console.log('rays:', JSON.stringify(rays.plain));
assert.equal(rays.plain.door, 'out', 'a ray through the doorway leaves the room'); assert.equal(rays.plain.window, 'out'); assert.equal(rays.plain.short, Infinity, 'nothing within 1 m');
assert.ok(rays.plain.wall.startsWith('wall@2.7') && rays.plain.side.startsWith('wall@2.0'), 'solid wall distances'); assert.ok(rays.plain.sill.startsWith('wall@'), 'below the window is solid');
assert.ok(rays.plain.floor.startsWith('floor@') && rays.plain.floor.endsWith('|0.00'), 'bullets can mark the floor'); assert.ok(rays.plain.ceiling.startsWith('ceiling@') && rays.plain.ceiling.endsWith('|' + rays.ceil.toFixed(2)), 'and the ceiling');
assert.deepEqual(rays.dupLast, rays.plain, 'a duplicated wall plane behind the door changes nothing'); assert.deepEqual(rays.dupFirst, rays.plain, 'whatever its place in the list'); assert.deepEqual(rays.reversed, rays.plain, 'wall order does not matter');
// point the right controller at a menu button and pull the trigger
// The emulator's target-ray pose is offset from the pose we command, so aim in two steps: command, measure, correct.
const press = async (px, py) => {
  const aimAt = (corr) => ev(([px, py, corr]) => { const z = window.__z, T = z.THREE, c = window.__xr.controllers.right, ui = z.menu.ui, h = z.hands.find((x) => x.ctrl.handedness === 'right');
    const target = ui.mesh.localToWorld(new T.Vector3((px / 1300 - 0.5) * 1.3, (0.5 - py / 860) * 0.86, 0)), eye = new T.Vector3(0.5, 1.35, 0.1);
    c.position.set(eye.x, eye.y, eye.z); window.__xr.controllers.left.position.set(0.0, 1.0, 0.3); window.__xr.controllers.left.quaternion.set(0.7071, 0, 0, 0.7071);
    const from = corr ? h.aim.getWorldPosition(new T.Vector3()) : eye, want = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(from, target, new T.Vector3(0, 1, 0)));
    if (corr) { const cmd = new T.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w), act = h.aim.getWorldQuaternion(new T.Quaternion()), off = cmd.clone().invert().multiply(act); want.multiply(off.invert()); }
    c.quaternion.set(want.x, want.y, want.z, want.w); }, [px, py, corr]);
  await aimAt(false); await frames(4); await aimAt(true); await frames(4); await aimAt(true); await frames(4);
  await button('trigger', 1); await button('trigger', 0); };
await press(650, 430); const tut = await ev(() => window.__z.menu.page); assert.equal(tut, 'controls', 'tutorial opens from the menu');
await pg.screenshot({ path: S + '/xr-tutorial.png' });
await press(190, 797); assert.equal(await ev(() => window.__z.menu.page), 'main');
await press(650, 337); const started = await ev(() => { const z = window.__z; return { state: z.G.state, menu: z.menu.visible, hands: z.hands.map((h) => h.ctrl.handedness + ':' + z.WEAPONS[z.G.inv[h.slot].wi].id), ev: window.__ev.slice() }; });
console.log('started:', JSON.stringify(started)); assert.equal(started.state, 'intermission'); assert.ok(started.hands.includes('right:pistol') && started.hands.includes('left:machete')); assert.ok(started.ev.includes('roundStart:1'));
await ev(() => { const z = window.__z; z.G.timer = 1e6; z.G.hp = z.G.maxHp = 1e7; }); // hold the first wave back while the handling checks run
// fire three rounds (a fresh pistol holds 12 in the magazine + 1 in the chamber), then an ASSISTED reload on A
const rh = () => ev(() => { const z = window.__z, h = z.hands.find((x) => x.ctrl.handedness === 'right'), it = z.G.inv[h.slot]; return { ammo: it.ammo, chambered: it.chambered, reloading: h.rl.assist, weapon: z.WEAPONS[it.wi].id, game: z.ctx.time.game }; });
for (let i = 0; i < 3; i++) { await button('trigger', 1); await button('trigger', 0); await gameWait(0.2); }
const fired = await rh(); assert.equal(fired.ammo, 9, 'three shots fired'); assert.ok(fired.chambered, 'the next round is chambered'); assert.equal(await ev(() => window.__ev.filter((e) => e === 'shot').length), 3, 'one shot event per round');
await ev(() => window.__z.settings.set('reload', 'assisted'));
await ev(() => window.__xr.controllers.right.updateButtonValue('a-button', 1)); await until(() => window.__z.hands.some((h) => h.rl.assist)); await ev(() => window.__xr.controllers.right.updateButtonValue('a-button', 0));
await pg.screenshot({ path: S + '/xr-reload.png' }); await until(() => { const z = window.__z, h = z.hands.find((x) => x.ctrl.handedness === 'right'); return !h.rl.assist && z.G.inv[h.slot].ammo === 12; }); // reload refills the magazine
// --- MANUAL reload with the controllers: A drops the mag, the free left hand takes one at the belt, seats it, racks the slide
const L = (b, v) => ev(([b, v]) => window.__xr.controllers.left.updateButtonValue(b, v), [b, v]);
const leftTo = async (kind, off = [0, 0, 0]) => { // move the left controller until its palm (or the carried mag) is on the target
  for (let i = 0; i < 4; i++) {
    await ev(([kind, off]) => { const z = window.__z, T = z.THREE, R = z.hands.find((h) => h.ctrl.handedness === 'right'), Lh = z.hands.find((h) => h !== R), c = window.__xr.controllers.left;
      const tgt = kind === 'belt' ? z.rig.hands.zones.centres[0].clone() : R.gun.userData.anchors[kind].getWorldPosition(new T.Vector3());
      const cur = kind === 'magwell' && Lh.spare ? Lh.spare.getWorldPosition(new T.Vector3()) : Lh.palm.clone(), d = tgt.add(new T.Vector3(...off)).sub(cur);
      c.position.set(c.position.x + d.x, c.position.y + d.y, c.position.z + d.z); }, [kind, off]);
    await frames(3);
  }
};
const man = () => ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), Lh = z.hands.find((h) => h !== R), it = z.G.inv[R.slot], r = R.rl;
  return { ammo: it.ammo, chambered: it.chambered, reserve: it.reserve, magIn: r.magIn, locked: r.slideLocked, back: r.slideBack, holding: Lh.holding === R, racking: Lh.racking === R, events: window.__rel.slice() }; });
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), Lh = z.hands.find((h) => h !== R);
  z.settings.set('reload', 'manual'); z.equip(Lh, -1); z.G.inv[R.slot].ammo = 0; window.__rel = []; z.ctx.on('reload', (h, n) => { if (h === R) window.__rel.push(n); }); });
await button('trigger', 1); await button('trigger', 0); await gameWait(0.2);                 // the last round: the slide locks back
let m = await man(); assert.ok(m.locked && !m.chambered && m.ammo === 0, 'the slide locks back on the last round: ' + JSON.stringify(m)); assert.ok(m.events.includes('slide_lock'));
await button('trigger', 1); await button('trigger', 0); m = await man(); assert.ok(m.events.includes('dry_fire'), 'an empty gun clicks (no automatic reload in manual mode)'); assert.equal(m.ammo, 0);
await button('a-button', 1); await button('a-button', 0); m = await man(); assert.ok(!m.magIn && m.events.includes('mag_out'), 'A drops the magazine');
await leftTo('belt'); assert.equal(await ev(() => { const z = window.__z, Lh = z.hands.find((h) => h.ctrl.handedness === 'left'); return z.rig.hands.zoneAt(Lh.palm); }), 'beltL', 'the left hand is at the belt');
await L('squeeze', 1); await frames(3); m = await man(); assert.ok(m.holding && m.events.includes('mag_grab'), 'GRIP at the belt takes a fresh magazine: ' + JSON.stringify(m));
await leftTo('slideGrab', [0, -0.25, 0]); await leftTo('magwell'); await frames(3);
m = await man(); assert.ok(m.magIn && m.events.includes('mag_in') && m.ammo === 12 && !m.chambered && m.locked, 'the magazine goes into the magwell, slide still locked: ' + JSON.stringify(m));
await pg.screenshot({ path: S + '/xr-manual-mag.png' });
await L('squeeze', 0); await frames(2);
await leftTo('slideGrab'); await L('squeeze', 1); await frames(3); m = await man(); assert.ok(m.racking, 'GRIP on the slide takes hold of it');
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), c = window.__xr.controllers.left; c.position.set(c.position.x - R.md.x * 0.06, c.position.y - R.md.y * 0.06, c.position.z - R.md.z * 0.06); }); await frames(4);
m = await man(); assert.ok(m.back && m.events.includes('slide_back'), 'pulling it back works the slide: ' + JSON.stringify(m));
await L('squeeze', 0); await frames(3); m = await man();
assert.ok(m.chambered && m.ammo === 11 && !m.locked && !m.back && m.events.includes('slide_forward'), 'letting go chambers a round: 11 + 1: ' + JSON.stringify(m));
await button('trigger', 1); await button('trigger', 0); m = await man(); assert.ok(m.ammo === 10 && m.chambered, 'and it fires again');
console.log('manual reload:', m.events.join(' '));
// --- two hands: the free left hand squeezing GRIP on the fore-end holds the gun, and the same shot climbs less
const rise = async () => { // peak muzzle rise (degrees) of one DMR shot
  // sampled after every handling step (a setInterval sampler misses frames when the emulator runs several back to back)
  await gameWait(1.2); await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), pre = z.rig.pre; window.__peak = 0; window.__pre = pre;
    z.rig.pre = function (...a) { const r = pre.apply(this, a); window.__peak = Math.max(window.__peak, R.hs.rec[3] + R.hs.climb); return r; }; });
  await button('trigger', 1); await button('trigger', 0); await gameWait(0.4); return ev(() => { window.__z.rig.pre = window.__pre; return window.__peak * 180 / Math.PI; }); };
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'); z.giveWeapon(z.WI.dmr, R); z.G.inv[R.slot].reserve = 99; });
await frames(4); const one = await rise();
await leftTo('gripSupport'); await L('squeeze', 1); await frames(4);
const held = await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'); return { two: R.twoHand, blend: R.hs.two }; });
assert.ok(held.two, 'GRIP on the fore-end with the empty hand holds the gun two-handed'); await pg.screenshot({ path: S + '/xr-two-hand.png' });
const two = await rise(); await L('squeeze', 0); await frames(3);
console.log(`DMR rise one-handed ${one.toFixed(2)} deg, two-handed ${two.toFixed(2)} deg`); assert.ok(one > 0.5 && two < one * 0.85, 'two hands reduce the recoil rise');
assert.equal(await ev(() => window.__z.hands.find((h) => h.ctrl.handedness === 'right').twoHand), false, 'letting go returns to one hand');
// --- reload state stays consistent (review fixes): Max Ammo with the magazine out, the racking hand drawing a weapon,
// one-handed A on an unchambered gun, a new game started while the old pistol's magazine was out
const st = () => ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), it = z.G.inv[R.slot], r = R.rl; return { ammo: it.ammo, ch: it.chambered, magIn: r.magIn, locked: r.slideLocked, back: r.slideBack, open: r.isOpen }; });
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), Lh = z.hands.find((h) => h !== R);
  const it = z.giveWeapon(z.WI.pistol, R); it.ammo = 3; it.reserve = 24; z.equip(R, z.G.inv.indexOf(it), true); z.equip(Lh, -1); });
await button('a-button', 1); await button('a-button', 0); let s = await st(); assert.ok(!s.magIn, 'A drops the magazine: ' + JSON.stringify(s));
await ev(() => window.__z.collectDrop({ life: 1, kind: 'ammo', p: { mesh: { visible: true } } })); await frames(2); s = await st();
assert.deepEqual(s, { ammo: 12, ch: true, magIn: true, locked: false, back: false, open: false }, 'Max Ammo with the magazine out: a full gun, magazine in, slide forward');
await leftTo('slideGrab'); await L('squeeze', 1); await frames(3);
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), c = window.__xr.controllers.left; c.position.set(c.position.x - R.md.x * 0.06, c.position.y - R.md.y * 0.06, c.position.z - R.md.z * 0.06); }); await frames(4);
s = await st(); assert.ok(s.back, 'the left hand holds the slide back: ' + JSON.stringify(s));
await ev(() => { const z = window.__z, Lh = z.hands.find((h) => h.ctrl.handedness === 'left'); z.equip(Lh, z.G.inv.findIndex((q) => z.WEAPONS[q.wi].kind === 'melee')); }); await frames(2);
s = await st(); assert.ok(!s.back && s.ch, 'drawing a weapon in the racking hand lets the slide go forward: ' + JSON.stringify(s)); await L('squeeze', 0); await frames(2);
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), it = z.G.inv[R.slot]; it.chambered = false; it.ammo = 5; R.rl.slideLocked = false; });
await button('a-button', 1); await button('a-button', 0); s = await st();
assert.ok(s.magIn && s.ch && s.ammo === 4, 'one-handed A racks an unchambered gun instead of dropping its magazine: ' + JSON.stringify(s));
await ev(() => { const z = window.__z; z.G.inv[z.hands.find((h) => h.ctrl.handedness === 'right').slot].ammo = 3; }); await button('a-button', 1); await button('a-button', 0);
s = await st(); assert.ok(!s.magIn, 'magazine out again');
const fresh = await ev(() => { const z = window.__z; z.ctx.fn.gameOver(); z.newGame(); z.G.timer = 1e6; z.G.hp = z.G.maxHp = 1e7; const R = z.hands.find((h) => h.ctrl.handedness === 'right'), it = z.G.inv[R.slot];
  return { w: z.WEAPONS[it.wi].id, ammo: it.ammo, ch: it.chambered, magIn: R.rl.magIn, locked: R.rl.slideLocked }; });
assert.deepEqual(fresh, { w: 'pistol', ammo: 12, ch: true, magIn: true, locked: false }, 'a new game starts with a full pistol whatever the old one was doing');
await ev(() => { const z = window.__z, R = z.hands.find((h) => h.ctrl.handedness === 'right'), Lh = z.hands.find((h) => h !== R);
  z.G.inv = [{ wi: z.WI.pistol, tier: 0, ammo: 12, reserve: Infinity }, { wi: z.WI.machete, tier: 0, ammo: 0, reserve: 0 }]; z.equip(R, 0, true); z.equip(Lh, 1, true); });
await button('b-button', 1); await button('b-button', 0); assert.equal((await rh()).weapon, 'machete', 'B swaps weapons');
await button('thumbstick', 1); await button('thumbstick', 0);
assert.deepEqual(await ev(() => [window.__z.G.paused, window.__z.menu.page]), [true, 'pause'], 'stick click pauses');
const g0 = (await rh()).game; await frames(6); assert.equal((await rh()).game, g0, 'game time stands still while paused');
await button('thumbstick', 1); await button('thumbstick', 0); assert.equal(await ev(() => window.__z.G.paused), false, 'stick click resumes');
// --- buying a blade with the gun hand: the hands never end up on the same item
const blade = await ev(() => { const z = window.__z, G = z.G, name = (h) => z.WEAPONS[G.inv[h.slot].wi].id, right = z.hands.find((h) => h.ctrl.handedness === 'right'), left = z.hands.find((h) => h !== right), r = {};
  z.equip(right, 0); z.equip(left, 1); r.before = [name(right), name(left)]; z.giveWeapon(z.WI.katana, right); r.after = [name(right), name(left)]; r.slots = [right.slot, left.slot]; r.inv = G.inv.map((i) => z.WEAPONS[i.wi].id);
  z.giveWeapon(z.WI.pistol, right); r.refill = [name(right), name(left)]; z.giveWeapon(z.WI.smg, left); r.gun = [name(right), name(left)]; return r; });
console.log('blade:', JSON.stringify(blade));
assert.deepEqual(blade.before, ['pistol', 'machete']); assert.deepEqual(blade.after, ['katana', 'pistol'], 'the buying hand gets the blade, the other hand takes over its gun'); assert.notEqual(blade.slots[0], blade.slots[1]);
assert.deepEqual(blade.inv, ['pistol', 'katana']); assert.deepEqual(blade.refill, ['katana', 'pistol'], 'a refill for the other hand leaves both hands alone'); assert.deepEqual(blade.gun, ['katana', 'smg']);
// --- fire rate: rounds per minute of game time match the data, whatever the frame rate
for (const id of ['smg', 'lmg']) {
  await ev((id) => { const z = window.__z, right = z.hands.find((h) => h.ctrl.handedness === 'right'), left = z.hands.find((h) => h !== right);
    z.G.inv = [{ wi: z.WI.pistol, tier: 0, ammo: 12, reserve: Infinity }, { wi: z.WI[id], tier: 0, ammo: 1e6, reserve: 0 }]; z.equip(left, 0); z.equip(right, 1); window.__shots = 0; window.__c = z.ctx.on('shot', () => { window.__shots++; }); }, id);
  await ev(() => window.__xr.controllers.right.updateButtonValue('trigger', 1)); await until(() => window.__shots > 3);
  const a = await ev(() => ({ n: window.__shots, g: window.__z.ctx.time.game, f: window.__z.renderer.info.render.frame })); await gameWait(5);
  const c = await ev(() => { const z = window.__z; z.ctx.off('shot', window.__c); return { n: window.__shots, g: z.ctx.time.game, f: z.renderer.info.render.frame }; }); await button('trigger', 0);
  const rpm = (c.n - a.n) / (c.g - a.g) * 60, nominal = { smg: 850, lmg: 1400 }[id];
  console.log(`${id}: ${rpm.toFixed(0)} rpm of ${nominal} (${c.n - a.n} rounds in ${(c.g - a.g).toFixed(2)} game seconds, ${((c.g - a.g) / (c.f - a.f) * 1000).toFixed(0)} ms frames)`);
  assert.ok(Math.abs(rpm / nominal - 1) < 0.05, `${id} fires at its rpm: ${rpm.toFixed(0)}`);
}
// --- taking the headset off (session no longer visible) pauses the game
const vis = await ev(async () => { const z = window.__z, d = window.__xr; if (typeof d.updateVisibilityState !== 'function') return null;
  d.updateVisibilityState('visible-blurred'); await new Promise((res) => setTimeout(res, 300)); const r = [z.G.paused, z.menu.page]; d.updateVisibilityState('visible'); await new Promise((res) => setTimeout(res, 200)); z.G.paused = false; z.menu.hide(); return r; });
if (vis) assert.deepEqual(vis, [true, 'pause'], 'losing visibility pauses'); else console.log('visibility change: not supported by this emulator build, skipped');
// let a round run: zombies must only ever appear at the door or the window, and stay outside until the boards go
await ev(() => { window.__seen = new Set(); window.__bad = 0; const z = window.__z; z.G.timer = 0.5; setInterval(() => { for (const q of z.zombies) { if (q.state === 'dead') continue; window.__seen.add(q.op.kind); if ((q.state === 'approach' || q.state === 'bash') && (q.pos.x > -2 && q.pos.x < 2 && q.pos.z > -2.5 && q.pos.z < 2.5)) window.__bad++; } }, 100); });
await gameWait(18);
const run = await ev(() => { const z = window.__z; return { state: z.G.state, round: z.G.round, alive: z.alive, seen: [...window.__seen], bad: window.__bad, hp: Math.round(z.G.hp), tier: z.ctx.quality.name, stepped: z.perf.stepped, perf: (() => { const p = z.perf.refresh(); return { mean: +p.mean.toFixed(1), p95: +p.p95.toFixed(1), worst: +p.worst.toFixed(1), calls: p.calls, tris: p.tris, budget: +p.budget.toFixed(1) }; })(), states: z.zombies.filter((q) => q.state !== 'dead').map((q) => q.state[0] + ':' + q.op.kind[0]).join(' ') }; });
await pg.screenshot({ path: S + '/xr-run.png' });
console.log('run:', JSON.stringify(run)); assert.equal(run.bad, 0, 'nobody inside the room before breaking through'); assert.ok(run.seen.length >= 1);
// the software rasteriser cannot hold 72 Hz, so on 'auto' the governor must have stepped the quality down
assert.ok(run.perf.mean > run.perf.budget * 1.15 ? run.stepped >= 1 && run.tier !== 'high' : run.stepped === 0, `governor follows the frame time: ${run.tier}, ${run.stepped} steps`);
assert.ok(run.perf.worst >= run.perf.p95 && run.perf.p95 >= run.perf.mean * 0.5 && run.perf.calls > 20 && run.perf.tris > 1000, 'the monitor reports frame times, draw calls and triangles');
// --- ending the session clears the field and the pause
await ev(() => { const z = window.__z; z.G.paused = true; return z.renderer.xr.getSession().end(); }); await until(() => window.__z.G.state === 'menu' && !window.__z.renderer.xr.isPresenting);
const ended = await ev(() => { const z = window.__z; return { paused: z.G.paused, alive: z.alive, live: z.zombies.filter((q) => q.state !== 'dead').length, menu: z.menu.visible, overlay: document.getElementById('overlay').style.display, ev: window.__ev.filter((e) => e.startsWith('session')) }; });
console.log('ended:', JSON.stringify(ended)); assert.deepEqual(ended, { paused: false, alive: 0, live: 0, menu: false, overlay: '', ev: ['sessionStart:immersive-ar', 'sessionEnd'] });
// --- coming back in rebuilds the hands and the room without leaking GPU resources (compare two idle re-entries)
const reenter = async () => { await pg.click('#enter-ar'); await until(() => window.__z.G.state === 'menu' && window.__z.menu.visible); await frames(5);
  const m = await ev(() => { const z = window.__z; return { g: z.renderer.info.memory.geometries, t: z.renderer.info.memory.textures, hands: z.hands.length, st: z.R.stations.length }; });
  await ev(() => window.__z.renderer.xr.getSession().end()); await until(() => !window.__z.renderer.xr.isPresenting && window.__z.G.state === 'menu'); return m; };
const again = [await reenter(), await reenter()];
console.log('re-entry:', JSON.stringify(again)); assert.deepEqual(again[1], again[0], 'a second visit allocates nothing new'); assert.equal(again[0].hands, 2); assert.equal(again[0].st, 19);
console.log('errors:', errs.slice(0, 6)); assert.equal(errs.length, 0); await b.close(); console.log('XR emulated run OK');
