// Mixed-reality compositing checks for the lighting / mood stack, read back from the framebuffer of an emulated
// immersive-ar session (Meta's IWER, Quest 3 profile, alpha-blend). The framebuffer is composited over passthrough
// with premultiplied alpha, so alpha is "how much of the real room is hidden".
//   1. unlit real-room pixels read alpha = blackout with rgb ~ 0
//   2. a virtual object (a zombie) reads alpha 255
//   3. a muzzle flash lowers alpha around the player for a moment, then it returns
//   4. glow particles / beams / dust (additive) never raise alpha over passthrough; no AdditiveBlending in the scene
// usage: node test/mood.xr.mjs <dir with node_modules/iwer> [screenshot dir]      URL=http://localhost:8767 by default
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const S = process.argv[2] || '.', OUT = process.argv[3] || S, url = process.env.URL || 'http://localhost:8767';
const iwer = fs.readFileSync((process.env.IWER || S + '/node_modules/iwer') + '/build/iwer.min.js', 'utf8');
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 480, height: 270 } });
const errs = []; pg.on('pageerror', (e) => errs.push(String(e.stack || e))); pg.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await pg.addInitScript(iwer + `;(() => {
  const d = new IWER.XRDevice(IWER.metaQuest3); d.installRuntime({ forceInstall: true }); window.__xr = d; d.position.set(0.3, 1.6, 0.2);
  const vert = (label, cx, cy, cz, yaw, w, h) => { // plane: x along the wall, y = normal (into the room), polygon in x/z
    const c = Math.cos(yaw), s = Math.sin(yaw), t = [c, 0, -s], n = [s, 0, c], z = [t[1] * n[2] - t[2] * n[1], t[2] * n[0] - t[0] * n[2], t[0] * n[1] - t[1] * n[0]];
    const m00 = t[0], m10 = t[1], m20 = t[2], m01 = n[0], m11 = n[1], m21 = n[2], m02 = z[0], m12 = z[1], m22 = z[2], tr = m00 + m11 + m22; let x, y, zz, ww;
    if (tr > 0) { const k = 0.5 / Math.sqrt(tr + 1); ww = 0.25 / k; x = (m21 - m12) * k; y = (m02 - m20) * k; zz = (m10 - m01) * k; }
    else if (m00 > m11 && m00 > m22) { const k = 2 * Math.sqrt(1 + m00 - m11 - m22); ww = (m21 - m12) / k; x = 0.25 * k; y = (m01 + m10) / k; zz = (m02 + m20) / k; }
    else if (m11 > m22) { const k = 2 * Math.sqrt(1 + m11 - m00 - m22); ww = (m02 - m20) / k; x = (m01 + m10) / k; y = 0.25 * k; zz = (m12 + m21) / k; }
    else { const k = 2 * Math.sqrt(1 + m22 - m00 - m11); ww = (m10 - m01) / k; x = (m02 + m20) / k; y = (m12 + m21) / k; zz = 0.25 * k; }
    return new IWER.NativePlane(new IWER.XRRigidTransform({ x: cx, y: cy, z: cz, w: 1 }, { x, y, z: zz, w: ww }), [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2]].map(([a, b]) => ({ x: a, y: 0, z: b, w: 1 })), label); };
  const planes = [vert('wall', 0, 1.25, -2.5, 0, 4, 2.5), vert('wall', 0, 1.25, 2.5, Math.PI, 4, 2.5), vert('wall', -2, 1.25, 0, Math.PI / 2, 5, 2.5), vert('wall', 2, 1.25, 0, -Math.PI / 2, 5, 2.5),
    vert('door', 1, 1.0, -2.49, 0, 0.9, 2.0), vert('window', -1.99, 1.5, 0.8, Math.PI / 2, 1.4, 1.0),
    new IWER.NativePlane(new IWER.XRRigidTransform({ x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: 0, w: 1 }), [[-2, -2.5], [2, -2.5], [2, 2.5], [-2, 2.5]].map(([x, z]) => ({ x, y: 0, z, w: 1 })), 'floor')];
  const base = { trackedPlanes: new Set(planes), trackedMeshes: new Set(), environmentCanvas: document.createElement('canvas') };
  d[IWER.P_DEVICE].sem = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => undefined) });
})();`);
await pg.goto(url + '/zombies/');
const ev = (f, a) => pg.evaluate(f, a);
const until = (f, a, timeout = 60000) => pg.waitForFunction(f, a, { timeout, polling: 50 });
const frames = (n) => ev((n) => new Promise((res) => { const r = window.__z.renderer, f0 = r.info.render.frame; const id = setInterval(() => { if (r.info.render.frame - f0 >= n) { clearInterval(id); res(); } }, 10); }), n);
await until(() => window.__z && !document.getElementById('enter-ar').disabled);
await pg.click('#enter-ar'); await until(() => window.__z.G.state === 'menu' && window.__z.menu.visible);
// Framebuffer readback right after the scene is drawn inside the XR frame. Returns alpha statistics of every pixel that
// is not a virtual object (a < 255), the pixel under a world point in the left eye, and a coarse alpha histogram.
await ev(() => {
  window.__grab = (probe, afterShot) => new Promise((res) => { // afterShot: the first frame drawn after a 'shot' event
    const z = window.__z, gl = z.renderer.getContext(), sc = z.scene, orig = sc.onAfterRender;
    sc.onAfterRender = () => {
      if (afterShot && !window.__shotSeen) return;
      sc.onAfterRender = orig; const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, d = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, d);
      const A = Math.round(z.mood.blackout * 255); let n = 0, sumA = 0, atA = 0, dark = 0, opaque = 0, raised = 0, raisedBright = 0, bright = 0;
      for (let i = 0; i < d.length; i += 4) { const a = d[i + 3]; if (a === 255) { opaque++; continue; } n++; sumA += a; if (Math.abs(a - A) <= 2) { atA++; if (d[i] <= 4 && d[i + 1] <= 4 && d[i + 2] <= 6) dark++; } if (a > A + 2) { raised++; if (Math.max(d[i], d[i + 1], d[i + 2]) > a + 8) raisedBright++; } if (Math.max(d[i], d[i + 1], d[i + 2]) > A + 20) bright++; }
      let up = 0; const prev = window.__prevA, M = window.__unstable; if (prev && prev.length === d.length / 4) for (let i = 0; i < prev.length; i++) { const da = d[i * 4 + 3] - prev[i];
        if (window.__learn) { if (Math.abs(da) > 2) M[i] = 1; } else if (da > 2 && !(M && M[i])) up++; }
      const pa = window.__prevA = new Uint8Array(d.length / 4); for (let i = 0; i < pa.length; i++) pa[i] = d[i * 4 + 3];
      let px = null;
      if (probe) { const cam = z.renderer.xr.getCamera().cameras[0], v = new z.THREE.Vector3(probe[0], probe[1], probe[2]).project(cam), vp = cam.viewport; const x = Math.round(vp.x + (v.x * 0.5 + 0.5) * vp.z), y = Math.round(vp.y + (v.y * 0.5 + 0.5) * vp.w); const o = (y * W + x) * 4; px = [d[o], d[o + 1], d[o + 2], d[o + 3]]; }
      res({ W, H, A, n, up, opaque, meanA: n ? sumA / n : 0, fracAtA: n ? atA / n : 0, fracDarkAtA: n ? dark / n : 0, raised, raisedBright, bright, px });
    };
  });
});
const grab = (probe, afterShot) => ev(([p, s]) => window.__grab(p, s), [probe || null, !!afterShot]);
// --- 1. blackout over the real room: flashlight off, no shafts or pools, nothing firing
// (System 5's dressing puts dust / blood / scuff decals on the real floor and frames, plain alpha blending that darkens the
// real room on purpose, and the work light and lantern throw warm pools on it: both are hidden for this measurement of the
// bare, unlit blackout)
await ev(() => { const z = window.__z; z.settings.set('flashlight', false); z.settings.set('flash', 1); z.mood.setBlackout(0.45, 0); z.mood.setShafts({ intensity: 0, pool: 0 }); z.menu.hide(); if (z.env && z.env.dressing) { z.env.dressing.group.visible = false; z.env.props.group.visible = false; } });
await frames(4); const c1 = await grab(); console.log('1 blackout:', JSON.stringify(c1));
await ev(() => { const z = window.__z; if (z.env && z.env.dressing) { z.env.dressing.group.visible = true; z.env.props.group.visible = true; } });
assert.equal(c1.A, 115); assert.ok(c1.fracAtA > 0.97, `real-room pixels sit at the blackout alpha (${(c1.fracAtA * 100).toFixed(1)} %)`); assert.ok(c1.fracDarkAtA > 0.97, 'with rgb ~ 0');
await pg.screenshot({ path: OUT + '/mood-xr-1-blackout.png' });
// --- 2. a virtual object writes alpha 255
const head = await ev(() => { const z = window.__z, op = z.R.openings[0], q = z.spawnZombie('walker', op, 1); q.state = 'hunt'; q.pos.set(0.3, 0, -1.3); q.yaw = 0; q.fog = 0; z.horde.pose(q); z.horde.commit(); return [q.chestB.x, q.chestB.y, q.chestB.z]; });
await frames(3); const c2 = await grab(head); console.log('2 zombie pixel:', JSON.stringify(c2.px), 'opaque px', c2.opaque, 'vs', c1.opaque);
assert.equal(c2.px[3], 255, 'zombie body pixel is opaque'); assert.ok(c2.opaque > c1.opaque, 'more opaque pixels with a zombie in view');
await pg.screenshot({ path: OUT + '/mood-xr-2-zombie.png' });
// --- 3. a muzzle flash lifts the darkness around the player for a moment
await ev(() => { const z = window.__z; z.newGame(); z.G.timer = 1e6; z.menu.hide(); const d = window.__xr; d.controllers.right.position.set(0.5, 1.35, 0.0); d.controllers.right.quaternion.set(0, 0, 0, 1); });
await frames(6); const before = await grab();
await ev(() => { window.__shotSeen = false; window.__z.ctx.on('shot', () => { window.__shotSeen = true; }); });
const pDuring = grab(null, true); await ev(() => window.__xr.controllers.right.updateButtonValue('trigger', 1)); const during = await pDuring; await ev(() => window.__xr.controllers.right.updateButtonValue('trigger', 0));
await frames(20); const after = await grab();
console.log('3 flash: mean alpha before', before.meanA.toFixed(1), 'flash frame', during.meanA.toFixed(1), 'after', after.meanA.toFixed(1));
assert.ok(during.meanA < before.meanA - 5, 'the muzzle flash lowers alpha around the player'); assert.ok(Math.abs(after.meanA - before.meanA) < 4, 'and it goes away');
// --- 4. additive effects leave alpha alone (compared with the same view without them: UI text may sit over the darkness)
// (the controllers go down behind the player first: the held guns and gloved hands keep easing by sub-pixel amounts, which
// would flip anti-aliased edge pixels between the two grabs)
await ev(() => { const z = window.__z, d = window.__xr; z.fx.clear(); for (const st of z.R.stations) { st.panel.mesh.visible = false; if (st.show) st.show.visible = false; } // rack guns sway on wall time z.hands.forEach((h) => { h.hud.mesh.visible = false; });
  for (const c of [d.controllers.left, d.controllers.right]) c.position.set(0, 0.2, 1.5); });
await frames(12); await ev(() => window.__z.fx.clear()); await frames(3);
// pixels that change by themselves between quiet frames (the animated yard behind the openings) are left out of the check
await grab(); await ev(() => { window.__learn = true; window.__unstable = new Uint8Array(window.__prevA.length); });
for (let k = 0; k < 4; k++) { await frames(1); await grab(); }
await ev(() => { window.__learn = false; }); const c0 = await grab(); const unstable = await ev(() => window.__unstable.reduce((a, v) => a + v, 0));
await ev(() => { const z = window.__z, T = z.THREE;
  const p = new T.Vector3(0.3, 1.5, -1.6); for (let i = 0; i < 6; i++) z.fx.glow.burst(p, 40, 1.2, 2.5, 1.4, 0.5, 2.5, 0, 0);
  z.fx.segs.seg(new T.Vector3(-0.6, 1.2, -1.5), new T.Vector3(1.2, 1.8, -1.8), 0x66e0ff, 0.05, 3); z.fx.segs.bolt(new T.Vector3(-0.8, 1.7, -1.6), new T.Vector3(1.0, 1.1, -1.4), 0x7fd4ff, 0.03, 3, 0.2);
  window.__bad = []; z.scene.traverse((o) => { const m = o.material; if (m && (Array.isArray(m) ? m : [m]).some((q) => q.blending === T.AdditiveBlending)) window.__bad.push(o.name || o.type); }); });
await frames(2); const c4 = await grab(); const bad = await ev(() => window.__bad);
console.log('4 additive:', JSON.stringify({ unstable, without: { bright: c0.bright, raisedBright: c0.raisedBright }, alphaRaisedPx: c4.up, bright: c4.bright, raised: c4.raised, raisedBright: c4.raisedBright, additiveMaterials: bad }));
await pg.screenshot({ path: OUT + '/mood-xr-4-glow.png' });
assert.ok(c4.bright > c0.bright + 100, 'the glow effects are on screen'); assert.equal(c4.up, 0, 'no pixel gains alpha when the glow effects are added'); assert.deepEqual(bad, [], 'no AdditiveBlending material in the scene');
console.log('errors:', errs.slice(0, 5)); assert.equal(errs.length, 0);
await ev(() => window.__z.renderer.xr.getSession().end()); await b.close(); console.log('mood XR checks OK');
