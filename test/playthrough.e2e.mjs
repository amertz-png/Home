// End-to-end play-through (System 7), once in the desktop preview and once in an emulated Quest 3 immersive-ar session
// (Meta's IWER, synthetic room scan with a door and a window). Each run: START from the menu, rounds 1-3 played with
// scripted input (desktop: the ?bot aim-and-fire input; XR: the right controller aimed at the nearest zombie and the
// trigger pulled every few frames), buy a wall gun, Overclock it, buy a perk (all three by pointing at the station and
// squeezing GRIP / pressing F), reload (XR: the manual magazine-and-slide reload with the left controller; desktop: the
// assisted reload on R), hold the gun two-handed (XR), pause (stick click / Escape), every Settings button, the debug
// gallery (XR: a weapon into the LEFT hand), game over, PLAY AGAIN; best-round save key written and kept. Zero page
// errors, console errors or warnings.
// God mode (debug gallery flag) keeps the player alive through the scripted rounds; it is switched off for game over.
// Pace: SwiftShader runs game time several times slower than real time, so during the scripted rounds intermissions are
// cut to 1 s, spawns come 0.3 s apart and the shooting hand holds the Warden AR (given through the debug gallery).
// usage: node test/playthrough.e2e.mjs <dir with node_modules/iwer> [shotsDir] [desktop|xr]      URL=http://localhost:8767
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const QUICK = !!process.env.E2E_QUICK; // development only: jump to round 3 with the gallery instead of playing rounds 1-2
const S = process.argv[2] || '.', OUT = process.argv[3] || S, ONLY = process.argv[4] || '', url = process.env.URL || 'http://localhost:8767';
fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const IGNORE = /GPU stall due to ReadPixels/;
const step = (s) => console.log('·', s);

async function page(init) {
  const pg = await b.newPage({ viewport: { width: 480, height: 270 } }), errs = [];
  pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e)));
  pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 400)}`); });
  if (init) await pg.addInitScript(init);
  const ev = (f, a) => pg.evaluate(f, a);
  const T = {
    pg, errs, ev,
    until: (f, a, timeout = 60000) => pg.waitForFunction(f, a, { timeout, polling: 100 }),
    frames: (n) => ev((n) => new Promise((res) => { const r = window.__z.renderer, f0 = r.info.render.frame; const id = setInterval(() => { if (r.info.render.frame - f0 >= n) { clearInterval(id); res(); } }, 10); }), n),
    gameWait: (sec) => ev((sec) => new Promise((res) => { const z = window.__z, t0 = z.ctx.time.game, w0 = performance.now(); const id = setInterval(() => { if (z.ctx.time.game - t0 >= sec || performance.now() - w0 > sec * 20000) { clearInterval(id); res(); } }, 30); }), sec),
  };
  // waits for round n, logging progress every 30 s of wall time
  T.toRound = async (n, timeout) => {
    const t0 = Date.now();
    while (true) {
      const st = await ev(() => { const z = window.__z; return { round: z.G.round, state: z.G.state, kills: z.G.kills, alive: z.alive, toSpawn: z.G.toSpawn, game: +z.ctx.time.game.toFixed(1), fps: z.perf && z.perf.mean ? +(1000 / z.perf.mean).toFixed(1) : 0 }; });
      if (st.round >= n) return st;
      if (Date.now() - t0 > timeout) throw new Error('round ' + n + ' not reached: ' + JSON.stringify(st));
      console.log('   ', JSON.stringify(st)); await pg.waitForTimeout(30000);
    }
  };
  return T;
}
// shared in-page helpers: button lookup by label, settings snapshot
const HELPERS = () => {
  const z = window.__z, label = (x) => (typeof x.label === 'function' ? x.label() : x.label);
  window.__h = {
    label, labels: () => z.menu.ui.buttons.map(label),
    centre(l) { const btn = z.menu.ui.buttons.find((x) => label(x) === l); if (!btn) throw new Error(`no button "${l}" on ${z.menu.page}: ${z.menu.ui.buttons.map(label).join(' | ')}`); return [btn.x + btn.w / 2, btn.y + btn.h / 2]; },
    station: (kind, id) => z.R.stations.find((s) => s.kind === kind && (kind === 'w' ? z.WEAPONS[s.wi].id === id : kind === 'perk' ? s.id === id : true)),
  };
};
// the 13 settings buttons: label prefix -> settings key, how many values the button cycles through
const SETTINGS_BUTTONS = [['Quality', 'quality', 5], ['Blackout', 'blackout', 3], ['Flashlight', 'flashlight', 2], ['Flash intensity', 'flash', 3], ['Aim dot', 'aimDot', 2], ['Performance HUD', 'perfHud', 2],
  ['Volume', 'volume', 0], ['Difficulty', 'difficulty', 3], ['Reload', 'reload', 2], ['Weapon weight', 'weight', 2], ['Body', 'arms', 2], ['Floor', 'floor', 3], ['Refresh rate', 'refresh', 2]];
// press every settings button once: the value changes, is saved, and the page select follows where one exists
async function settingsPass(T, press) {
  const res = [];
  for (const [prefix, key] of SETTINGS_BUTTONS) {
    const l = (await T.ev(() => window.__h.labels())).find((x) => x.startsWith(prefix + ':')); assert.ok(l, `settings has ${prefix}`);
    const before = await T.ev((k) => window.__z.settings[k], key); await press(l);
    const after = await T.ev((k) => ({ v: window.__z.settings[k], saved: JSON.parse(localStorage.getItem('breach-night-settings'))[k], tier: window.__z.ctx.quality.name, hud: window.__z.camera.children.some((m) => m.renderOrder === 65 && m.visible) }), key);
    assert.notDeepEqual(after.v, before, `${prefix} changes ${key}`); assert.deepEqual(after.saved, after.v, `${prefix} is saved`);
    if (key === 'quality') assert.equal(after.tier, after.v === 'auto' ? after.tier : after.v, 'quality tier applied');
    res.push(`${key}:${before}->${after.v}`);
  }
  return res;
}

// =====================================================================================================================
// Desktop preview
// =====================================================================================================================
async function desktop() {
  const T = await page(), { pg, ev, until, frames, gameWait } = T;
  await pg.goto(url + '/zombies/'); await until(() => window.__z && document.getElementById('enter-desktop'));
  await ev(() => { localStorage.removeItem('breach-night-best-round'); localStorage.removeItem('breach-night-settings'); });
  await pg.reload(); await until(() => window.__z && document.getElementById('enter-desktop'));
  await ev(() => document.getElementById('enter-desktop').click()); await until(() => window.__z.menu.visible && window.__z.menu.page === 'main'); await ev(HELPERS);
  // menu presses through the real panel (UIPanel.pointAt + click, as the desktop camera ray does)
  const press = (l) => ev((l) => { const z = window.__z, ui = z.menu.ui, Tt = z.THREE, [px, py] = window.__h.centre(l), p = ui.p, lx = (px / p.w - 0.5) * p.wm, ly = (0.5 - py / p.h) * p.hm;
    ui.mesh.updateWorldMatrix(true, false); const o = new Tt.Vector3(lx, ly, 0.6).applyMatrix4(ui.mesh.matrixWorld), d = new Tt.Vector3(lx, ly, 0).applyMatrix4(ui.mesh.matrixWorld).sub(o).normalize();
    if (!(ui.pointAt(o, d) > 0)) throw new Error('missed ' + l); if (!ui.click()) throw new Error('click did nothing: ' + l); }, l);
  const lookAt = (p) => ev((p) => { const z = window.__z, hp = z.ctx.headPos, dx = p.x - hp.x, dy = p.y - hp.y, dz = p.z - hp.z, l = Math.hypot(dx, dy, dz); z.look.yaw = Math.atan2(-dx / l, -dz / l); z.look.pitch = Math.asin(dy / l); }, p);
  const key = async (code) => { await pg.keyboard.down(code); await frames(3); await pg.keyboard.up(code); await frames(2); };

  step('desktop: START, rounds 1-3 with the bot input');
  await press('START'); assert.deepEqual(await ev(() => [window.__z.G.state, window.__z.G.round, window.__z.menu.visible]), ['intermission', 1, false]);
  // pace (SwiftShader runs game time several times slower than real time): intermissions cut to 1 s and spawns 0.3 s
  // apart; the bot's hand gets the Warden AR from the gallery (it still aims, fires and reloads through the normal input)
  await ev(() => { const z = window.__z; z.debug.flags.god = true; z.debug.tools.actions.giveWeapon(z.WI.ar, 0, 'right'); z.opt.bot = true;
    window.__fast = setInterval(() => { if (z.G.state === 'intermission' && z.G.timer > 1) z.G.timer = 1; if (z.G.state === 'wave' && z.G.spawnT > 0.3) z.G.spawnT = 0.3; }, 100); });
  if (QUICK) await ev(() => window.__z.debug.tools.actions.setRound(3)); await T.toRound(3, 2400000);
  const r3 = await ev(() => { const z = window.__z; clearInterval(window.__fast); z.opt.bot = false; z.G.timer = 1e6; return { round: z.G.round, kills: z.G.kills, earned: z.G.earned, points: z.G.points }; });
  console.log('  round 3 reached:', JSON.stringify(r3)); if (!QUICK) assert.ok(r3.kills >= 4 && r3.earned > 0, 'the bot killed zombies for points');
  await ev(() => { const z = window.__z; for (const q of z.zombies) if (q.state !== 'dead' && q.state !== 'dying') z.ctx.fn.killZombie(q, { noPoints: true }); z.G.state = 'intermission'; z.G.timer = 1e6; });
  await pg.screenshot({ path: `${OUT}/e2e-desktop-round3.png` });

  step('desktop: buy, overclock, perk by pointing and F');
  const need = 1600 + 5000 + 3000, top = await ev((n) => { const z = window.__z; if (z.G.points >= n) return 0; z.debug.tools.actions.addPoints(n - z.G.points); return n; }, need);
  if (top) console.log(`  points topped up to ${top} with the debug gallery (+points) for the three purchases`);
  const buy = async (kind, id) => { const p = await ev(([k, i]) => { const s = window.__h.station(k, i); return { x: s.pos.x, y: s.pos.y, z: s.pos.z }; }, [kind, id]); await lookAt(p); await frames(4); const p0 = await ev(() => window.__z.G.points); await key('KeyF'); return p0 - await ev(() => window.__z.G.points); };
  assert.equal(await buy('w', 'dmr'), 1600, 'bought the Longshot DMR'); assert.deepEqual(await ev(() => { const z = window.__z, it = z.G.inv[z.hands[0].slot]; return [z.WEAPONS[it.wi].id, it.tier]; }), ['dmr', 0]);
  assert.equal(await buy('bench'), 5000, 'overclocked'); assert.equal(await ev(() => window.__z.G.inv[window.__z.hands[0].slot].tier), 1, 'tier 1');
  assert.equal(await buy('perk', 'hands'), 3000, 'Quick Hands'); assert.ok(await ev(() => window.__z.G.perks.hands));

  step('desktop: fire, assisted reload on R');
  await lookAt({ x: 0, y: 1.2, z: -2 });
  const before = await ev(() => window.__z.G.inv[window.__z.hands[0].slot].ammo);
  for (let i = 0; i < 3; i++) { await pg.mouse.down(); await frames(2); await pg.mouse.up(); await frames(8); }
  const shot = await ev(() => window.__z.G.inv[window.__z.hands[0].slot].ammo); assert.ok(shot < before, `fired (${before} -> ${shot})`);
  await key('KeyR'); await until(() => window.__z.hands[0].rl.assist);
  await until((before) => { const z = window.__z, h = z.hands[0], it = z.G.inv[h.slot]; return !h.rl.assist && it.ammo >= before; }, before, 120000);

  step('desktop: pause (Escape), every settings button, resume');
  await key('Escape');
  assert.deepEqual(await ev(() => [window.__z.G.paused, window.__z.menu.page]), [true, 'pause']);
  await press('SETTINGS'); const sp = await settingsPass(T, press); console.log('  settings:', sp.join(' '));
  await press('← BACK'); await press('RESUME'); assert.deepEqual(await ev(() => [window.__z.G.paused, window.__z.menu.visible]), [false, false]);

  step('desktop: game over, best round saved, PLAY AGAIN');
  await ev(() => { const z = window.__z; z.debug.flags.god = false; z.ctx.fn.hurtPlayer(z.G.hp + 1, null); }); await frames(3);
  const over = await ev(() => ({ state: window.__z.G.state, page: window.__z.menu.page, best: localStorage.getItem('breach-night-best-round') }));
  assert.deepEqual(over, { state: 'over', page: 'over', best: '3' }); await pg.screenshot({ path: `${OUT}/e2e-desktop-over.png` });
  await press('PLAY AGAIN');
  const again = await ev(() => { const z = window.__z; return { state: z.G.state, round: z.G.round, points: z.G.points, inv: z.G.inv.map((q) => z.WEAPONS[q.wi].id), perks: Object.keys(z.G.perks), menu: z.menu.visible }; });
  assert.deepEqual(again, { state: 'intermission', round: 1, points: 500, inv: ['pistol', 'machete'], perks: [], menu: false });
  await ev(() => { const z = window.__z; z.ctx.fn.hurtPlayer(z.G.hp + 1, null); }); await frames(2);
  assert.equal(await ev(() => localStorage.getItem('breach-night-best-round')), '3', 'a worse game keeps the best round');
  assert.deepEqual(T.errs, [], 'desktop: no page errors, console errors or warnings');
  await pg.close();
}

// =====================================================================================================================
// Emulated Quest 3, immersive-ar
// =====================================================================================================================
const IWER_INIT = () => {
  const iwer = fs.readFileSync((process.env.IWER || S + '/node_modules/iwer') + '/build/iwer.min.js', 'utf8');
  return iwer + `;(() => {
  const d = new IWER.XRDevice(IWER.metaQuest3); d.installRuntime({ forceInstall: true }); window.__xr = d; d.position.set(0.3, 1.6, 0.2);
  const quat = (xa, ya, za) => { const m00 = xa[0], m10 = xa[1], m20 = xa[2], m01 = ya[0], m11 = ya[1], m21 = ya[2], m02 = za[0], m12 = za[1], m22 = za[2], tr = m00 + m11 + m22; let x, y, z, w;
    if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s; }
    else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s; }
    else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s; }
    else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s; }
    return { x, y, z, w }; };
  const vert = (label, cx, cy, cz, yaw, w, h) => { const t = [Math.cos(yaw), 0, -Math.sin(yaw)], n = [Math.sin(yaw), 0, Math.cos(yaw)];
    const z = [t[1] * n[2] - t[2] * n[1], t[2] * n[0] - t[0] * n[2], t[0] * n[1] - t[1] * n[0]];
    return new IWER.NativePlane(new IWER.XRRigidTransform({ x: cx, y: cy, z: cz, w: 1 }, quat(t, n, z)), [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2]].map(([x, zz]) => ({ x, y: 0, z: zz, w: 1 })), label); };
  const planes = [vert('wall', 0, 1.25, -2.5, 0, 4, 2.5), vert('wall', 0, 1.25, 2.5, Math.PI, 4, 2.5), vert('wall', -2, 1.25, 0, Math.PI / 2, 5, 2.5), vert('wall', 2, 1.25, 0, -Math.PI / 2, 5, 2.5),
    vert('door', 1, 1.0, -2.49, 0, 0.9, 2.0), vert('window', -1.99, 1.5, 0.8, Math.PI / 2, 1.4, 1.0), vert('couch', 0, 0.4, 1.5, 0, 2, 0.8),
    new IWER.NativePlane(new IWER.XRRigidTransform({ x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: 0, w: 1 }), [[-2, -2.5], [2, -2.5], [2, 2.5], [-2, 2.5]].map(([x, z]) => ({ x, y: 0, z, w: 1 })), 'floor')];
  const base = { trackedPlanes: new Set(planes), trackedMeshes: new Set(), environmentCanvas: document.createElement('canvas') };
  d[IWER.P_DEVICE].sem = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => undefined) });
})();`;
};

async function xr() {
  const T = await page(IWER_INIT()), { pg, ev, until, frames, gameWait } = T;
  await pg.goto(url + '/zombies/'); await until(() => window.__z && !document.getElementById('enter-ar').disabled);
  await ev(() => { localStorage.removeItem('breach-night-best-round'); localStorage.removeItem('breach-night-settings'); });
  await pg.click('#enter-ar'); await until(() => window.__z.G.state === 'menu' && window.__z.menu.visible); await ev(HELPERS);
  // In-page controller aiming. The emulator's target-ray pose is offset from the pose we command (constant in the
  // controller's frame): measure it once on the first aim (act = cmd * off), then cmd = want * off^-1.
  await ev(() => {
    const z = window.__z, Tt = z.THREE, up = new Tt.Vector3(0, 1, 0), m = new Tt.Matrix4(), want = new Tt.Quaternion(), from = new Tt.Vector3();
    const R = () => z.hands.find((h) => h.ctrl.handedness === 'right'), Lh = () => z.hands.find((h) => h.ctrl.handedness === 'left');
    window.__x = { R, Lh, off: null,
      aim(target, pos) { // point the right controller's ray at a world point (pos: where to hold the controller)
        const c = window.__xr.controllers.right; if (pos) c.position.set(pos.x, pos.y, pos.z);
        const h = R(); if (this.off) h.aim.getWorldPosition(from); else from.set(c.position.x, c.position.y, c.position.z);
        want.setFromRotationMatrix(m.lookAt(from, target, up)); if (this.off) want.multiply(this.offInv);
        c.quaternion.set(want.x, want.y, want.z, want.w);
      },
      calibrate() { const c = window.__xr.controllers.right, cmd = new Tt.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w), act = R().aim.getWorldQuaternion(new Tt.Quaternion()); this.off = cmd.invert().multiply(act); this.offInv = this.off.clone().invert(); },
      panelPoint(px, py) { const ui = z.menu.ui; return ui.mesh.localToWorld(new Tt.Vector3((px / ui.p.w - 0.5) * ui.p.wm, (0.5 - py / ui.p.h) * ui.p.hm, 0)); },
    };
  });
  const button = async (name, v, hand = 'right') => { await ev(([n, v, hand]) => window.__xr.controllers[hand].updateButtonValue(n, v), [name, v, hand]); await frames(3); };
  const click = async (name, hand = 'right') => { await button(name, 1, hand); await button(name, 0, hand); };
  const EYE = { x: 0.5, y: 1.35, z: 0.1 };
  const aimAt = async (p) => { await ev(([p, e]) => { const T3 = window.__z.THREE; window.__x.aim(new T3.Vector3(p.x, p.y, p.z), e); }, [p, EYE]); await frames(4); };
  // the left controller points at the floor, out of the menu's way (the first hand whose ray is on the panel owns it)
  const leftAway = () => ev(() => { const c = window.__xr.controllers.left; c.position.set(0.0, 1.0, 0.3); c.quaternion.set(0.7071, 0, 0, 0.7071); });
  await leftAway();
  await ev(([e]) => { const T3 = window.__z.THREE; window.__x.aim(window.__x.panelPoint(650, 337), e); }, [EYE]); await frames(4); await ev(() => window.__x.calibrate());
  const press = async (l) => { await leftAway(); const p = await ev((l) => { const [px, py] = window.__h.centre(l), q = window.__x.panelPoint(px, py); return { x: q.x, y: q.y, z: q.z }; }, l); await aimAt(p); await aimAt(p); await click('trigger'); };
  const pressCheck = async (l, check) => { await press(l); if (check) await until(check, null, 20000); };

  step('xr: START with the controller laser');
  await pressCheck('START', () => window.__z.G.state === 'intermission');
  assert.deepEqual(await ev(() => window.__z.hands.map((h) => h.ctrl.handedness + ':' + window.__z.WEAPONS[window.__z.G.inv[h.slot].wi].id).sort()), ['left:machete', 'right:pistol']);

  step('xr: rounds 1-3, the right controller aimed at the nearest zombie, trigger pulled');
  await ev(() => { const z = window.__z; z.debug.flags.god = true; z.settings.set('reload', 'assisted'); z.debug.tools.actions.giveWeapon(z.WI.ar, 0, 'right'); });
  await ev(() => {
    const z = window.__z, T3 = z.THREE, tgt = new T3.Vector3(); let k = 0;
    window.__auto = setInterval(() => {
      if (z.G.state === 'intermission' && z.G.timer > 1) z.G.timer = 1; if (z.G.state === 'wave' && z.G.spawnT > 0.3) z.G.spawnT = 0.3;
      let best = null, bd = Infinity; for (const q of z.zombies) { if (q.state === 'dead' || q.state === 'dying' || q.depth > 5) continue; const d = q.chestB.distanceTo(z.ctx.headPos); if (d < bd) { bd = d; best = q; } }
      const c = window.__xr.controllers.right;
      if (!best) { c.updateButtonValue('trigger', 0); return; }
      tgt.copy(best.chestB).lerp(best.head, 0.3); window.__x.aim(tgt, { x: 0.3, y: 1.35, z: 0.0 });
      c.updateButtonValue('trigger', (k++ >> 1) & 1); // pressed two ticks, released two
    }, 30);
  });
  if (QUICK) await ev(() => window.__z.debug.tools.actions.setRound(3)); await T.toRound(3, 3000000);
  const r3 = await ev(() => { const z = window.__z; clearInterval(window.__auto); window.__xr.controllers.right.updateButtonValue('trigger', 0); z.G.timer = 1e6;
    for (const q of z.zombies) if (q.state !== 'dead' && q.state !== 'dying') z.ctx.fn.killZombie(q, { noPoints: true }); z.G.state = 'intermission'; return { round: z.G.round, kills: z.G.kills, heads: z.G.heads, earned: z.G.earned, tier: z.ctx.quality.name }; });
  console.log('  round 3 reached:', JSON.stringify(r3)); if (!QUICK) assert.ok(r3.kills >= 4 && r3.earned > 0, 'the scripted controller killed zombies for points');
  await pg.screenshot({ path: `${OUT}/e2e-xr-round3.png` });

  step('xr: buy, overclock, perk by pointing and squeezing GRIP');
  const need = 1600 + 5000 + 2500, top = await ev((n) => { const z = window.__z; if (z.G.points >= n) return 0; z.debug.tools.actions.addPoints(n - z.G.points); return n; }, need);
  if (top) console.log(`  points topped up to ${top} with the debug gallery (+points) for the three purchases`);
  const buy = async (kind, id) => { const p = await ev(([k, i]) => { const s = window.__h.station(k, i); return { x: s.pos.x, y: s.pos.y, z: s.pos.z }; }, [kind, id]); await aimAt(p); await aimAt(p); const p0 = await ev(() => window.__z.G.points); await click('squeeze'); await frames(2); return p0 - await ev(() => window.__z.G.points); };
  assert.equal(await buy('w', 'dmr'), 1600, 'bought the Longshot DMR'); assert.deepEqual(await ev(() => { const z = window.__z, it = z.G.inv[window.__x.R().slot]; return [z.WEAPONS[it.wi].id, it.tier]; }), ['dmr', 0], 'into the right hand');
  assert.equal(await buy('bench'), 5000, 'overclocked'); assert.equal(await ev(() => window.__z.G.inv[window.__x.R().slot].tier), 1, 'tier 1');
  assert.equal(await buy('perk', 'iron'), 2500, 'Iron Skin'); assert.deepEqual(await ev(() => [window.__z.G.perks.iron, window.__z.G.maxHp]), [true, 220]);

  // left controller helpers (as test/xr.emulated.mjs): move the palm (or the carried magazine) onto a gun anchor / the belt
  const L = (bn, v) => button(bn, v, 'left');
  const leftTo = async (kind, off = [0, 0, 0]) => {
    for (let i = 0; i < 4; i++) {
      await ev(([kind, off]) => { const z = window.__z, T3 = z.THREE, R = window.__x.R(), Lh = window.__x.Lh(), c = window.__xr.controllers.left;
        const tgt = kind === 'belt' ? z.rig.hands.zones.centres[0].clone() : R.gun.userData.anchors[kind].getWorldPosition(new T3.Vector3());
        const cur = kind === 'magwell' && Lh.spare ? Lh.spare.getWorldPosition(new T3.Vector3()) : Lh.palm.clone(), d = tgt.add(new T3.Vector3(...off)).sub(cur);
        c.position.set(c.position.x + d.x, c.position.y + d.y, c.position.z + d.z); }, [kind, off]);
      await frames(3);
    }
  };

  step('xr: two-hand grip on the DMR');
  await ev(() => { const z = window.__z; window.__xr.controllers.left.position.set(0.0, 1.0, 0.3); window.__xr.controllers.left.quaternion.set(0.7071, 0, 0, 0.7071); z.equip(window.__x.Lh(), -1); });
  await aimAt({ x: 0.3, y: 1.3, z: -2.4 }); await frames(4);
  await leftTo('gripSupport'); await L('squeeze', 1); await frames(4);
  assert.equal(await ev(() => window.__x.R().twoHand), true, 'the free left hand on the fore-end holds the DMR two-handed');
  await click('trigger'); await frames(4); await pg.screenshot({ path: `${OUT}/e2e-xr-two-hand.png` });
  await L('squeeze', 0); await frames(3); assert.equal(await ev(() => window.__x.R().twoHand), false);

  step('xr: manual reload of the pistol');
  await ev(() => { const z = window.__z, R = window.__x.R(); z.settings.set('reload', 'manual'); z.equip(R, z.G.inv.findIndex((q) => z.WEAPONS[q.wi].id === 'pistol')); window.__rel = []; z.ctx.on('reload', (h, n) => { if (h === R) window.__rel.push(n); }); });
  await frames(4); const mag = await ev(() => window.__z.G.inv[window.__x.R().slot].ammo);
  for (let i = 0; i < mag + 1; i++) { await click('trigger'); await gameWait(0.15); }
  assert.ok(await ev(() => { const R = window.__x.R(), it = window.__z.G.inv[R.slot]; return it.ammo === 0 && !it.chambered && R.rl.slideLocked; }), 'pistol emptied, slide locked back');
  await click('a-button'); assert.equal(await ev(() => window.__x.R().rl.magIn), false, 'A drops the magazine');
  await leftTo('belt'); await L('squeeze', 1); await frames(3); assert.ok(await ev(() => window.__x.Lh().holding === window.__x.R()), 'GRIP at the belt takes a magazine');
  await leftTo('slideGrab', [0, -0.25, 0]); await leftTo('magwell'); await frames(3);
  assert.ok(await ev(() => window.__x.R().rl.magIn && window.__z.G.inv[window.__x.R().slot].ammo === 12), 'magazine seated');
  await L('squeeze', 0); await frames(2); await leftTo('slideGrab'); await L('squeeze', 1); await frames(3);
  await ev(() => { const R = window.__x.R(), c = window.__xr.controllers.left; c.position.set(c.position.x - R.md.x * 0.06, c.position.y - R.md.y * 0.06, c.position.z - R.md.z * 0.06); }); await frames(4);
  await L('squeeze', 0); await frames(3);
  const rel = await ev(() => { const R = window.__x.R(), it = window.__z.G.inv[R.slot]; return { ammo: it.ammo, ch: it.chambered, ev: window.__rel.join(' ') }; });
  assert.ok(rel.ch && rel.ammo === 11, 'racked: 11 + 1 ' + JSON.stringify(rel)); console.log('  reload events:', rel.ev);

  step('xr: pause on the stick, every settings button by laser, the debug gallery (weapon to the LEFT hand), resume');
  await click('thumbstick');
  assert.deepEqual(await ev(() => [window.__z.G.paused, window.__z.menu.page]), [true, 'pause']);
  const g0 = await ev(() => window.__z.ctx.time.game); await frames(6); assert.equal(await ev(() => window.__z.ctx.time.game), g0, 'game time stands still while paused');
  await pressCheck('SETTINGS', () => window.__z.menu.page === 'settings');
  const sp = await settingsPass(T, press); console.log('  settings:', sp.join(' '));
  await pressCheck('Debug / test gallery', () => window.__z.menu.page === 'debug');
  await pressCheck('WEAPONS', () => window.__z.debug.page.tab === 'weapons'); await press('LEFT HAND'); await press('TIER 2');
  await pressCheck('5. Viper SMG', () => { const z = window.__z, it = z.G.inv[window.__x.Lh().slot]; return it && z.WEAPONS[it.wi].id === 'smg' && it.tier === 2; });
  assert.equal(await ev(() => window.__z.WEAPONS[window.__z.G.inv[window.__x.R().slot].wi].id), 'pistol', 'the right hand keeps its gun');
  await pg.screenshot({ path: `${OUT}/e2e-xr-gallery.png` });
  await pressCheck('← BACK', () => window.__z.menu.page === 'settings'); await pressCheck('← BACK', () => window.__z.menu.page === 'pause');
  await pressCheck('RESUME', () => !window.__z.G.paused && !window.__z.menu.visible);

  step('xr: game over, best round saved, PLAY AGAIN by laser');
  await ev(() => { const z = window.__z; z.debug.flags.god = false; z.ctx.fn.hurtPlayer(z.G.hp + 1, null); }); await frames(3);
  assert.deepEqual(await ev(() => ({ state: window.__z.G.state, page: window.__z.menu.page, best: localStorage.getItem('breach-night-best-round') })), { state: 'over', page: 'over', best: '3' });
  await pg.screenshot({ path: `${OUT}/e2e-xr-over.png` });
  await pressCheck('PLAY AGAIN', () => window.__z.G.state === 'intermission');
  const again = await ev(() => { const z = window.__z; return { round: z.G.round, points: z.G.points, maxHp: z.G.maxHp, perks: Object.keys(z.G.perks), hands: z.hands.map((h) => h.ctrl.handedness + ':' + z.WEAPONS[z.G.inv[h.slot].wi].id).sort() }; });
  assert.deepEqual(again, { round: 1, points: 500, maxHp: 100, perks: [], hands: ['left:machete', 'right:pistol'] });
  await ev(() => window.__z.renderer.xr.getSession().end()); await until(() => !window.__z.renderer.xr.isPresenting);
  assert.equal(await ev(() => localStorage.getItem('breach-night-best-round')), '3');
  assert.deepEqual(T.errs, [], 'xr: no page errors, console errors or warnings');
  await pg.close();
}

if (ONLY !== 'xr') await desktop();
if (ONLY !== 'desktop') await xr();
await b.close();
console.log('play-through OK');
