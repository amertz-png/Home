// Breach Night performance harness: repeatable per-frame cost of fixed workloads in headless Chromium (SwiftShader).
// What the numbers mean for a Quest 3 (and what they do not): test/perf/README.md.
//
//   node test/perf.measure.mjs --url http://localhost:8766 --label baseline --out <dir>/baseline.json
//   node test/perf.measure.mjs --url http://localhost:8767 --label current  --out <dir>/current.json --compare <dir>/baseline.json
//   node test/perf.measure.mjs --diff <dir>/baseline.json <dir>/current.json          (comparison only, no browser)
//
// Options: --frames 200 (measured frames per scenario) --warm 120 (unrecorded frames first) --hz 72 (virtual step)
//   --seed 12345 --viewport 320x180 --repeats 1 (>1: per-frame minimum of identical repeats) --only A_menu,C_heavy
//   --tiers low,medium,high,ultra | none (extra C runs; only when the hook has setTier) --no-xr --xr-tier medium
//   --heavy 24 / --heavy-xr 20 (C zombie count when the build has no quality tiers) --alloc (sampling heap profiler pass)
//   XR_G_govstep (current build only): XR C on quality 'auto' with a Quest user agent (auto = medium), one governor step
//                mid-window; reports the step frame and any program linked from then on
//   --desktop-tier medium (run A-E at that tier too: their names get '@tier')  --shots (PNG per scenario next to --out) --no-isolate (skip the COOP/COEP headers added for a 5 us timer)
//   --no-drain (do not gl.finish() between frames; then SwiftShader back-pressure leaks into the JS timings)
//   IWER=<dir with build/iwer.min.js> or --iwer <dir>; NODE_GLOBAL=<global node_modules holding playwright>
//
// Layout (top to bottom):
//   1. ADAPTER   page side. The ONLY code that touches the game's test hook (window.__z). It feature-detects what the
//                hook offers (baseline: spawnZombie G R zombies hands giveWeapon newGame renderer scene; current adds
//                ctx settings setTier zs spawnVariant ...) and exposes one stable surface to the scenarios.
//   2. SCENARIOS page side. Fixed workloads written only against the adapter.
//   3. PROBE     page side, hook-agnostic. Seeded Math.random, gated fixed-step requestAnimationFrame, timers around
//                the animation-loop callback and renderer.render, renderer.info read right after each render, raw GL
//                draw/upload counters, heap samples.
//   4. DRIVER    Node: Playwright, statistics, JSON + Markdown, baseline-vs-current comparison.
// Sections 1-3 are serialised into the page with addInitScript, so they must not reference Node-side variables.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// =====================================================================================================================
// 1. ADAPTER
// =====================================================================================================================
function installAdapter() {
  const Z = () => window.__z;
  const st = { fire: null, xr: false, shots: 0, lastAmmo: -1, lastWi: -1, v: null };
  const isAlive = (q) => q.state !== 'dead' && q.state !== 'dying';
  // the hand that fires: hands[0] on the desktop preview (the bot drives it), the right controller in XR
  const hand = () => { const hs = Z().hands; if (!st.xr) return hs[0]; return hs.find((h) => h.ctrl && h.ctrl.handedness === 'right') || hs[hs.length - 1]; };
  const A = window.__A = {
    /** hook is up: enough of it to measure anything */
    ready() { const z = Z(); return !!(z && z.renderer && z.scene && z.G && z.R && typeof z.spawnZombie === 'function'); },
    /** what this build's hook offers (recorded in the output so a run says which paths it used) */
    caps() {
      const z = Z(), c = z.ctx;
      return { ctx: !!c, settings: !!z.settings, setTier: typeof z.setTier === 'function', spawnVariant: typeof z.spawnVariant === 'function', zs: !!z.zs,
        poseNow: !!(z.zs && z.zs.poseNow), explode: !!(c && c.fn && typeof c.fn.explode === 'function'), quality: !!(c && c.quality), perf: !!z.perf };
    },
    renderer() { return Z().renderer; },
    scene() { return Z().scene; },
    /** head position [x, y, z] in world space */
    head() { const z = Z(), c = z.renderer.xr.isPresenting ? z.renderer.xr.getCamera() : z.camera; c.updateMatrixWorld(); const e = c.matrixWorld.elements; return [e[12], e[13], e[14]]; },
    /** desktop preview: leaves the start page and shows the in-world main menu (no game running). No-op in XR. */
    enterDesktop() { if (!st.xr) document.getElementById('enter-desktop').click(); },
    canEnterXR() { const b = document.getElementById('enter-ar'); return !!(b && !b.disabled); },
    enterXR() { st.xr = true; document.getElementById('enter-ar').click(); },
    xrPresenting() { return !!Z().renderer.xr.isPresenting; },
    /** room scan finished and the game sits in its menu */
    inMenu() { const z = Z(); return z.G.state === 'menu' && z.R.walls.length > 0 && z.R.openings.length > 0; },
    /** start a run and hand spawning to the harness: the game's own spawner and round progression are parked */
    startGame() {
      const z = Z(), G = z.G; z.newGame(); G.state = 'wave'; G.timer = 0; G.toSpawn = 1e9; if (G.spec) G.spec.maxAlive = 0;
      A.freezeHealth();
    },
    /** the player cannot die and never drops into the low-health state */
    freezeHealth() { const G = Z().G; G.maxHp = 1e6; G.hp = 1e6; },
    // ---- quality tiers (current build only)
    tier() { const z = Z(); return z.ctx && z.ctx.quality ? z.ctx.quality.name : null; },
    setTier(name) { const z = Z(); if (typeof z.setTier !== 'function') return false; z.setTier(name); return A.tier() === name; },
    /** what the automatic governor does when frames run late: one tier down, flagged 'governor' (mid-round rules apply) */
    governorStep() {
      const z = Z(), order = ['low', 'medium', 'high', 'ultra'], i = order.indexOf(A.tier()); if (typeof z.setTier !== 'function' || i <= 0) return null;
      z.setTier(order[i - 1], 'governor'); return A.tier();
    },
    /** quality.maxZombies of the active tier, or `fallback` for a build without tiers; never more than the pool */
    maxZombies(fallback) { const z = Z(), q = z.ctx && z.ctx.quality; return Math.min(z.zombies.length, q && q.maxZombies ? q.maxZombies : fallback); },
    poolSize() { return Z().zombies.length; },
    openings() { return Z().R.openings.length; },
    /**
     * spawn(type, where) -> pool slot index, or -1 when the pool is full.
     *   type : walker | runner | crawler | brute | bloater
     *   where: { zone: 'yard', opening: i, depth: metres outside the opening (omit = far end of the lane) }
     *          { zone: 'room', angle: radians around the player, radius: metres }   (already inside, hunting)
     *          hpMul: health multiplier (1e6 = effectively unkillable, 0.01 = dies to any hit)
     */
    spawn(type, where = {}) {
      const z = Z(), ops = z.R.openings; if (!ops.length) return -1;
      const op = ops[(where.opening || 0) % ops.length], q = z.spawnZombie(type, op, where.hpMul == null ? 1 : where.hpMul); if (!q) return -1;
      if (where.zone === 'room') {
        const h = A.head(), a = where.angle || 0, r = where.radius || 1.4;
        q.state = 'hunt'; q.depth = -1; q.climb = 0; q.fog = 0; if ('inside' in q) q.inside = true;
        q.pos.set(h[0] + Math.sin(a) * r, 0, h[2] + Math.cos(a) * r); q.yaw = a + Math.PI;
      } else if (where.depth != null) {
        q.depth = where.depth; if (q.op) q.pos.set(q.op.pos.x + q.op.right.x * q.lat - q.op.n.x * q.depth, 0, q.op.pos.z + q.op.right.z * q.lat - q.op.n.z * q.depth);
      }
      if (z.zs && z.zs.poseNow) z.zs.poseNow(q); else if (z.horde && z.horde.pose) z.horde.pose(q);
      return q.i;
    },
    /** { alive, dying, total, hunting, outside } */
    counts() {
      let alive = 0, dying = 0, hunting = 0, outside = 0;
      for (const q of Z().zombies) { if (q.state === 'dead') continue; if (q.state === 'dying') { dying++; continue; } alive++; if (q.state === 'hunt') hunting++; else outside++; }
      return { alive, dying, total: alive + dying, hunting, outside };
    },
    weaponIds() { return Z().WEAPONS.map((w) => w.id); },
    /** put weapon `id` (data id, e.g. 'lmg', 'gl') in the firing hand */
    giveWeapon(id) { const z = Z(); if (!(id in z.WI)) throw new Error('unknown weapon ' + id); z.giveWeapon(z.WI[id], hand()); st.lastAmmo = -1; },
    /**
     * Hold the trigger on `weaponId` from now on, aimed at the nearest live zombie; call A.sustain() every frame.
     * Desktop: the game's own ?bot input path aims and pulls the trigger. XR: the emulated right controller is posed
     * at the target and its trigger held.
     */
    fireContinuously(weaponId) { const z = Z(); if (weaponId) A.giveWeapon(weaponId); st.fire = weaponId || true; if (!st.xr) z.opt.bot = true; },
    stopFiring() { st.fire = null; Z().opt.bot = false; if (st.xr && window.__xr) window.__xr.controllers.right.updateButtonValue('trigger', 0); },
    /** rounds fired since setup (counted from magazine decrements; cone/beam weapons drain fractional ammo) */
    shots() { return Math.round(st.shots); },
    /** per-frame upkeep: frozen health, bottomless ammo (the magazine still counts down so the HUD redraws as in play) */
    sustain() {
      const z = Z(), G = z.G; G.hp = G.maxHp;
      if (!st.fire) return;
      const h = hand(), it = h && G.inv[h.slot];
      if (it) {
        const w = z.WEAPONS[it.wi];
        if (st.lastWi === it.wi && st.lastAmmo > it.ammo) st.shots += st.lastAmmo - it.ammo;
        if (w.kind !== 'melee') { if (it.ammo <= 2) { it.ammo = Math.round(w.mag * (it.tier ? 1.5 : 1)); if ('chambered' in it) it.chambered = true; } if (it.reserve !== Infinity) it.reserve = 999; }
        st.lastWi = it.wi; st.lastAmmo = it.ammo;
      }
      if (st.xr && window.__xr) { // aim the emulated right controller at the nearest live zombie and hold the trigger
        const T = z.THREE, hp = A.head(), c = window.__xr.controllers.right; let best = null, bd = 1e9;
        for (const q of z.zombies) { if (!isAlive(q)) continue; const d = Math.hypot(q.pos.x - hp[0], q.pos.z - hp[2]); if (d < bd) { bd = d; best = q; } }
        const v = st.v || (st.v = { from: new T.Vector3(), to: new T.Vector3(), m: new T.Matrix4(), q: new T.Quaternion(), up: new T.Vector3(0, 1, 0) });
        v.from.set(hp[0] + 0.15, hp[1] - 0.25, hp[2]); if (best) v.to.copy(best.chestB); else v.to.set(hp[0], hp[1] - 0.3, hp[2] - 3);
        v.q.setFromRotationMatrix(v.m.lookAt(v.from, v.to, v.up)); c.position.set(v.from.x, v.from.y, v.from.z); c.quaternion.set(v.q.x, v.q.y, v.q.z, v.q.w);
        c.updateButtonValue('trigger', 1);
      }
    },
    /** put every board back so zombies outside stay outside */
    repairBarricades() {
      for (const op of Z().R.openings) for (const p of op.planks) {
        if (p.hp < 3 || !p.mesh.visible) { p.hp = 3; if ('pull' in p) p.pull = 0; if ('jolt' in p) p.jolt = 0; p.mesh.visible = true; p.mesh.position.copy(p.mesh.userData.home); p.mesh.rotation.z = p.mesh.userData.rz; }
      }
    },
    /** pools against their quality caps (current build; null on a build without them): checked after every stress scenario */
    pools() {
      const z = Z(), c = z.ctx, q = c && c.quality; if (!q || !z.fx || !z.fx.stats || !z.zs || !z.zs.stats) return null;
      const f = z.fx.stats(), zs = z.zs.stats(), a = z.audio && z.audio.stats, sum = (o) => (o ? Object.values(o).reduce((x, y) => x + (+y || 0), 0) : 0);
      return { tier: q.name, corpses: zs.corpses, corpseCap: q.corpses, ragdolls: zs.ragdolls, ragdollCap: q.ragdolls, gibs: zs.gibs, gibCap: q.gibs,
        decals: z.fx.decals && z.fx.decals.liveCount ? [0, 1, 2, 3, 4].reduce((x, k) => x + z.fx.decals.liveCount(k), 0) : null, decalCap: sum(f.decals), decalTier: q.decals, particles: f.solid + f.glow, particleCap: f.solidCap + f.glowCap, voices: a ? a.voices : null, peakVoices: a ? a.peakVoices : null, voiceCap: q.voices,
        voiceHardCap: z.audio && z.audio._hardCap != null ? z.audio._hardCap : null, lod0: zs.horde ? zs.horde.lod0 : null, lod0Cap: q.lod0Max };
    },
    /** small state summary (end state + determinism fingerprint) */
    state() { const z = Z(), G = z.G, c = A.counts(); return { state: G.state, round: G.round, kills: G.kills, heads: G.heads, points: G.points, shots: Math.round(st.shots), alive: c.alive, dying: c.dying, openings: z.R.openings.length, stations: z.R.stations.length, tier: A.tier() }; },
  };
}

// =====================================================================================================================
// 2. SCENARIOS: setup(A, cfg) once, tick(A, f) before every frame (f = 1, 2, ...). Only the adapter is used.
// =====================================================================================================================
function installScenarios() {
  const MIX = ['walker', 'walker', 'runner', 'walker', 'crawler', 'walker', 'runner', 'brute', 'walker', 'bloater', 'walker', 'runner', 'crawler', 'walker'];
  const ring = (i, n) => (i / n) * Math.PI * 2 + 0.3;
  const heavy = {
    title: 'C · heavy horde',
    note: 'quality.maxZombies of the active tier (fixed count on a build without tiers), all unkillable: half inside hunting the player, half held outside at the boards (repaired every frame); LMG on full auto.',
    setup(A, cfg) {
      A.enterDesktop(); A.startGame(); A.fireContinuously('lmg');
      const n = A.maxZombies(cfg.heavy), inside = n >> 1;
      for (let i = 0; i < inside; i++) A.spawn(MIX[i % MIX.length], { zone: 'room', angle: ring(i, inside), radius: 1.1 + (i % 3) * 0.25, hpMul: 1e6 });
      for (let i = 0; i < n - inside; i++) A.spawn(MIX[(i + 5) % MIX.length], { zone: 'yard', opening: i, depth: 0.9 + (i >> 2) * 0.8, hpMul: 1e6 });
      return { zombies: n };
    },
    tick(A) { A.sustain(); A.repairBarricades(); },
  };
  window.__S = {
    A_menu: {
      title: 'A · menu idle', note: 'Desktop preview on the in-world main menu; no zombies, no effects.',
      setup(A) { A.enterDesktop(); return {}; }, tick() {},
    },
    B_light: {
      title: 'B · round 1 light', note: '6 walkers (normal health) approaching the boards from 3.5-5 m outside, refilled to 6 as they die; the pistol fires at anything within 5 m of the wall.',
      setup(A) { A.enterDesktop(); A.startGame(); A.fireContinuously('pistol'); for (let i = 0; i < 6; i++) A.spawn('walker', { zone: 'yard', opening: i, depth: 3.5 + (i % 4) * 0.5 }); return { zombies: 6 }; },
      tick(A, f) { A.sustain(); if (f % 6 === 0 && A.counts().alive < 6) A.spawn('walker', { zone: 'yard', opening: f / 6, depth: 4.5 }); },
    },
    C_heavy: heavy,
    D_effects: {
      title: 'D · effects stress', note: '12 unkillable targets (8 inside, 4 at the boards) plus a one-hit bloater (explodes on death) dropped inside every 20 frames; the firing hand cycles plasma, grenade launcher, SMG, sawed-off and flamethrower every 40 frames (explosions, impacts, decals, debris, particles).',
      guns: ['plasma', 'gl', 'smg', 'sawed', 'flame'],
      setup(A) {
        A.enterDesktop(); A.startGame();
        for (let i = 0; i < 8; i++) A.spawn(MIX[i], { zone: 'room', angle: ring(i, 8), radius: 1.5, hpMul: 1e6 });
        for (let i = 0; i < 4; i++) A.spawn('walker', { zone: 'yard', opening: i, depth: 0.9, hpMul: 1e6 });
        A.fireContinuously(this.guns[0]); return { zombies: 12 };
      },
      tick(A, f) {
        A.sustain(); A.repairBarricades();
        if (f % 40 === 0) A.fireContinuously(this.guns[(f / 40) % this.guns.length]);
        if (f % 20 === 0) A.spawn('bloater', { zone: 'room', angle: f * 0.37, radius: 1.8, hpMul: 0.01 });
      },
    },
    E_corpses: {
      title: 'E · corpses', note: 'Every free pool slot is refilled each frame with a one-hit zombie (alternately inside and at the boards) and the AR kills them as fast as it cycles, so the pool sits full of dying and lying bodies, kill pop-ups, blood and decals.',
      setup(A) { A.enterDesktop(); A.startGame(); A.fireContinuously('ar'); return { zombies: A.poolSize() }; },
      tick(A, f) {
        A.sustain();
        const c = A.counts(); if (c.alive >= 12 || c.total >= A.poolSize()) return;
        const k = f % 2 ? { zone: 'room', angle: f * 0.61, radius: 1.3 + (f % 4) * 0.15, hpMul: 0.01 } : { zone: 'yard', opening: f >> 1, depth: 0.9 + (f % 5) * 0.4, hpMul: 0.01 };
        A.spawn(['walker', 'runner', 'walker', 'crawler', 'brute'][f % 5], k);
      },
    },
    XR_C_heavy: { ...heavy, title: 'XR C · heavy horde (stereo)', xr: true },
    XR_G_govstep: { ...heavy, title: 'XR G · governor step mid-wave', xr: true,
      note: 'C in the emulated Quest 3 session on quality "auto" (a Quest user agent, so auto resolves to medium); 60 frames into the measured window the governor steps one tier down (medium -> low), as it does when frames run late. "recompile? no" means the step linked no shader program.',
      setup(A, cfg) { const r = heavy.setup(A, cfg); this.stepAt = cfg.warm + 60; this.stepped = null; return r; },
      tick(A, f) { heavy.tick(A, f); if (f === this.stepAt) this.stepped = A.governorStep(); } },
  };
}

// =====================================================================================================================
// 3. PROBE: installed before any page script runs.
//    * Math.random -> seeded mulberry32.
//    * window.requestAnimationFrame is gated: the page advances only when the driver asks for n frames, and every frame
//      gets the next fixed virtual timestamp (stepMs), so the simulation does not depend on how slowly SwiftShader draws.
//      In XR the XRSession frame callback is wrapped the same way (time measured, virtual timestamp passed).
//    * frame  = wall time inside the animation-loop callbacks of the frame (three.js loop -> the game's frame function).
//    * render = wall time inside renderer.render() (wrapped on the instance; summed over passes).  update = frame - render.
//    * renderer.info.render calls / triangles are read inside the wrapper right after each render() returns.
//    * raw GL draws / triangles / buffer + texture uploads / program links are counted on the WebGL2 prototype.
// =====================================================================================================================
function installProbe(cfg) {
  let s = cfg.seed >>> 0;
  Math.random = function () { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  if (cfg.tier) { try { localStorage.setItem('breach-night-settings', JSON.stringify({ quality: cfg.tier })); } catch { /* storage blocked */ } }
  const realRAF = window.requestAnimationFrame.bind(window);
  const now = () => performance.now();
  const F = { render: 0, renders: 0, calls: 0, tris: 0, xr: 0, xrN: 0, draws: 0, gtris: 0, inst: 0, bufN: 0, bufBytes: 0, texN: 0, links: 0, vis: 0, visTransp: 0 };
  const GLp = window.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
  if (GLp) {
    const triCount = (mode, n) => (mode === 4 ? n / 3 : mode === 5 || mode === 6 ? Math.max(0, n - 2) : 0);
    const wrap = (name, fn) => { const orig = GLp[name]; if (orig) GLp[name] = fn(orig); };
    wrap('drawElements', (o) => function (m, n, t, off) { F.draws++; F.gtris += triCount(m, n); return o.call(this, m, n, t, off); });
    wrap('drawArrays', (o) => function (m, first, n) { F.draws++; F.gtris += triCount(m, n); return o.call(this, m, first, n); });
    wrap('drawElementsInstanced', (o) => function (m, n, t, off, k) { F.draws++; F.inst += k; F.gtris += triCount(m, n) * k; return o.call(this, m, n, t, off, k); });
    wrap('drawArraysInstanced', (o) => function (m, first, n, k) { F.draws++; F.inst += k; F.gtris += triCount(m, n) * k; return o.call(this, m, first, n, k); });
    wrap('drawRangeElements', (o) => function (m, a, b, n, t, off) { F.draws++; F.gtris += triCount(m, n); return o.call(this, m, a, b, n, t, off); });
    const bytes = (d) => (d == null ? 0 : typeof d === 'number' ? d : d.byteLength || 0);
    wrap('bufferData', (o) => function (...a) { F.bufN++; F.bufBytes += bytes(a[1]); return o.apply(this, a); });
    wrap('bufferSubData', (o) => function (...a) { F.bufN++; F.bufBytes += a.length >= 5 && a[4] ? a[4] * (a[2].BYTES_PER_ELEMENT || 1) : bytes(a[2]); return o.apply(this, a); });
    for (const n of ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D']) wrap(n, (o) => function (...a) { F.texN++; return o.apply(this, a); });
    wrap('linkProgram', (o) => function (p) { F.links++; return o.call(this, p); });
  }
  const P = window.__perf = {
    stepMs: cfg.stepMs, drain: cfg.drain !== false, gl: null, vt: 0, budget: 0, pending: [], nextId: 1, scheduled: false, xr: false, tick: null, frame: 0, rec: null, ri: 0, resolve: null, renderer: null, scene: null, tickErr: null,
    timerResolutionMs: (() => { let a = now(), b = a, best = 1e9, n = 0; while (n < 20) { b = now(); if (b !== a) { best = Math.min(best, b - a); a = b; n++; } } return +best.toFixed(4); })(),
    isolated: !!window.crossOriginIsolated, hasMemory: !!performance.memory,
  };
  const schedule = () => { if (!P.scheduled) { P.scheduled = true; realRAF(onReal); } };
  window.requestAnimationFrame = (cb) => { const id = P.nextId++; P.pending.push({ id, cb }); if (P.budget > 0) schedule(); return id; };
  window.cancelAnimationFrame = (id) => { const i = P.pending.findIndex((p) => p.id === id); if (i >= 0) P.pending.splice(i, 1); };
  function sampleScene() { // visible renderables (the object and every ancestor visible)
    let vis = 0, transp = 0;
    const walk = (o) => { if (!o.visible) return; if (o.isMesh || o.isPoints || o.isLine || o.isSprite) { vis++; const m = o.material; if (m && (Array.isArray(m) ? m.some((x) => x.transparent) : m.transparent)) transp++; } const c = o.children; for (let i = 0; i < c.length; i++) walk(c[i]); };
    if (P.scene) walk(P.scene); F.vis = vis; F.visTransp = transp;
  }
  function onReal(ts) {
    P.scheduled = false;
    if (!(P.budget > 0)) return;
    const cbs = P.pending; if (!cbs.length) return; P.pending = [];
    P.vt += P.stepMs; P.frame++;
    if (P.tick) { try { P.tick(P.frame); } catch (e) { P.tickErr = String((e && e.stack) || e); P.tick = null; } }
    const R = P.rec; if (R && P.ri % 10 === 0) sampleScene();
    F.render = 0; F.renders = 0; F.calls = 0; F.tris = 0; F.xr = 0; F.xrN = 0; F.draws = 0; F.gtris = 0; F.inst = 0; F.bufN = 0; F.bufBytes = 0; F.texN = 0; F.links = 0;
    if (P.gl && P.drain) P.gl.finish(); // let SwiftShader finish the previous frame so its back-pressure is not timed as JS
    const mem = performance.memory, h0 = mem ? mem.usedJSHeapSize : 0, t0 = now();
    for (let i = 0; i < cbs.length; i++) cbs[i].cb(P.xr ? ts : P.vt);
    const t1 = now(), h1 = mem ? performance.memory.usedJSHeapSize : 0;
    if (R && P.ri < R.n) {
      const i = P.ri++, total = F.xrN ? F.xr : t1 - t0;
      R.total[i] = total; R.render[i] = F.render; R.update[i] = Math.max(0, total - F.render); R.renders[i] = F.renders; R.calls[i] = F.calls; R.tris[i] = F.tris;
      R.glDraws[i] = F.draws; R.glTris[i] = F.gtris; R.glInst[i] = F.inst; R.bufN[i] = F.bufN; R.bufBytes[i] = F.bufBytes; R.texN[i] = F.texN; R.links[i] = F.links;
      R.heap0[i] = h0; R.heap1[i] = h1; R.vis[i] = F.vis; R.visTransp[i] = F.visTransp; R.wall[i] = ts;
      R.programs[i] = P.renderer && P.renderer.info.programs ? P.renderer.info.programs.length : 0;
    }
    if (P.budget > 0 && --P.budget === 0 && P.resolve) { const r = P.resolve; P.resolve = null; r(P.frame); }
    if (P.pending.length && P.budget > 0) schedule();
  }
  /** advance exactly n frames, then freeze the page again */
  P.run = (n) => new Promise((res) => { P.budget = n; P.resolve = res; if (P.pending.length) schedule(); });
  P.fields = ['total', 'render', 'update', 'renders', 'calls', 'tris', 'glDraws', 'glTris', 'glInst', 'bufN', 'bufBytes', 'texN', 'links', 'heap0', 'heap1', 'vis', 'visTransp', 'programs', 'wall'];
  P.record = (n) => { const R = { n }; for (const k of P.fields) R[k] = new Float64Array(n); P.rec = R; P.ri = 0; };
  P.collect = () => { const R = P.rec, out = { n: P.ri }; for (const k of P.fields) out[k] = Array.from(R[k].subarray(0, P.ri)); P.rec = null; return out; };
  /** wrap renderer.render on the instance: time it and read renderer.info right after each pass */
  P.attach = (renderer, scene) => {
    P.renderer = renderer; P.scene = scene; P.gl = renderer.getContext(); const orig = renderer.render; let base = 0, baseT = 0, baseFrame = -1;
    renderer.render = function (sc, cam) {
      const info = this.info, ri = info.render;
      if (!info.autoReset && baseFrame !== P.frame) { baseFrame = P.frame; base = ri.calls; baseT = ri.triangles; }
      const t0 = now(), r = orig.call(this, sc, cam); F.render += now() - t0; F.renders++;
      if (info.autoReset) { F.calls += ri.calls; F.tris += ri.triangles; } else { F.calls = ri.calls - base; F.tris = ri.triangles - baseT; }
      return r;
    };
  };
  /** XR: time spent inside XRSession frame callbacks (three's XR loop + the game's frame), fed the virtual timestamp */
  P.patchXR = () => {
    const proto = window.XRSession && window.XRSession.prototype; if (!proto || proto.__perfPatched) return; proto.__perfPatched = true; const orig = proto.requestAnimationFrame;
    proto.requestAnimationFrame = function (cb) { return orig.call(this, (t, frame) => { const t0 = now(); try { cb(P.vt, frame); } finally { F.xr += now() - t0; F.xrN++; } }); };
  };
  P.memory = () => {
    const r = P.renderer, seen = new Set(), geos = new Set(); let texBytes = 0, texN = 0;
    const tex = (t) => { if (!t || !t.isTexture || seen.has(t.uuid)) return; seen.add(t.uuid); const im = t.image; if (!im) return; const w = im.width || 0, h = im.height || 0, d = im.depth || 1; texN++; texBytes += w * h * d * 4 * (t.generateMipmaps ? 4 / 3 : 1); };
    if (P.scene) P.scene.traverse((o) => { const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : []; for (const m of ms) for (const k in m) { const v = m[k]; if (v && v.isTexture) tex(v); else if (m.uniforms && k === 'uniforms') for (const u in v) { const uv = v[u] && v[u].value; if (uv && uv.isTexture) tex(uv); } } if (o.geometry) geos.add(o.geometry.uuid); });
    return { geometries: r.info.memory.geometries, textures: r.info.memory.textures, programs: r.info.programs ? r.info.programs.length : 0, sceneTextures: texN, sceneTextureMB: +(texBytes / 1048576).toFixed(2), sceneGeometries: geos.size,
      drawingBuffer: [r.domElement.width, r.domElement.height], heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(2) : null };
  };
  P.heap = () => (performance.memory ? performance.memory.usedJSHeapSize : 0);
  /** fixed JS workload for comparing CPUs (paste into the headset browser console to get the same number there) */
  P.calib = () => {
    const one = () => { const a = new Float64Array(16), b = new Float64Array(16), c = new Float64Array(16); for (let i = 0; i < 16; i++) { a[i] = i * 0.37 + 1; b[i] = 1 / (i + 1); } let acc = 0; const t0 = performance.now();
      for (let n = 0; n < 400000; n++) { for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) c[r * 4 + k] = a[r * 4] * b[k] + a[r * 4 + 1] * b[4 + k] + a[r * 4 + 2] * b[8 + k] + a[r * 4 + 3] * b[12 + k]; acc += Math.sin(c[5]) + Math.sqrt(Math.abs(c[10])); a[n & 15] = (c[(n + 3) & 15] % 3) + 0.5; }
      return [performance.now() - t0, acc]; };
    const runs = []; for (let i = 0; i < 7; i++) runs.push(one()[0]); runs.sort((x, y) => x - y); return { medianMs: +runs[3].toFixed(2), minMs: +runs[0].toFixed(2) };
  };
}

// Synthetic room scan for the emulated Quest 3: four walls, a door, a window, a couch and a floor (as test/xr.emulated.mjs).
const IWER_SETUP = `;(() => {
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
  window.__perf.patchXR();
})();`;

// =====================================================================================================================
// 4. DRIVER
// =====================================================================================================================
const args = process.argv.slice(2), flag = (n) => args.includes('--' + n), val = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const SCRATCH = '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad';
const CFG = {
  url: (val('url', process.env.URL || 'http://localhost:8767')).replace(/\/$/, ''), page: val('page', '/zombies/'), label: val('label', 'run'),
  out: path.resolve(val('out', path.join(os.tmpdir(), 'breach-night-perf.json'))), compare: val('compare', null),
  frames: +val('frames', 200), warm: +val('warm', 120), seed: +val('seed', 12345), hz: +val('hz', 72), viewport: val('viewport', '320x180').split('x').map(Number), repeats: Math.max(1, +val('repeats', 1)),
  only: val('only', null), tiers: val('tiers', 'low,medium,high,ultra'), xr: !flag('no-xr'), xrTier: val('xr-tier', 'medium'), heavy: +val('heavy', 24), heavyXR: +val('heavy-xr', 20),
  desktopTier: val('desktop-tier', null), drain: !flag('no-drain'), alloc: flag('alloc'), allocFrames: +val('alloc-frames', 100), shots: flag('shots'), isolate: !flag('no-isolate'),
  iwer: val('iwer', process.env.IWER || SCRATCH + '/node_modules/iwer'), nodeGlobal: process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/',
};
CFG.stepMs = 1000 / CFG.hz;
const BUDGET = { hz72: 1000 / 72, hz90: 1000 / 90, stereoCalls: 150, trisPerEye: 300000 };
// Quest Browser user agent (makes quality "auto" resolve to the headset tier, as on the device)
const QUEST_UA = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/37.0 Chrome/132.0.0.0 VR Safari/537.36';

const sortedOf = (a) => Float64Array.from(a).sort();
const quant = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : 0);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const r2 = (v) => Math.round(v * 100) / 100, r3 = (v) => Math.round(v * 1000) / 1000;
const dist = (a) => { const s = sortedOf(a); return { mean: r3(mean(a)), p50: r3(quant(s, 0.5)), p95: r3(quant(s, 0.95)), max: r3(s[s.length - 1] || 0) }; };
const mm = (a) => ({ mean: r2(mean(a)), min: a.length ? Math.min(...a) : 0, max: a.length ? Math.max(...a) : 0 });
function fnv(parts) { let h = 0x811c9dc5; const s = JSON.stringify(parts); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); }

function summarise(raw, heapGc) {
  const n = raw.n, secs = (n * CFG.stepMs) / 1000;
  // allocation: bytes that appeared while the frame callback ran; a frame whose heap shrank (a GC ran inside it) is skipped
  let alloc = 0, allocN = 0, gcs = 0;
  for (let i = 0; i < n; i++) { const d = raw.heap1[i] - raw.heap0[i]; if (d >= 0) { alloc += d; allocN++; } else gcs++; if (i > 0 && raw.heap0[i] < raw.heap1[i - 1] - 65536) gcs++; }
  const perFrame = allocN ? alloc / allocN : 0;
  const wall = []; for (let i = 1; i < n; i++) wall.push(raw.wall[i] - raw.wall[i - 1]);
  return {
    frames: n, virtualSeconds: r2(secs),
    ms: { frame: dist(raw.total), update: dist(raw.update), render: dist(raw.render) },
    wallMsPerFrame: wall.length ? dist(wall) : null, // SwiftShader rasterisation included; NOT a GPU predictor
    renderPassesPerFrame: mm(raw.renders),
    info: { calls: mm(raw.calls), triangles: mm(raw.tris) }, // renderer.info, read right after render()
    gl: { drawCalls: mm(raw.glDraws), triangles: mm(raw.glTris), instances: mm(raw.glInst), bufferUploads: mm(raw.bufN), bufferUploadKB: mm(raw.bufBytes.map((b) => r2(b / 1024))), textureUploads: mm(raw.texN), programLinks: raw.links.reduce((a, b) => a + b, 0) },
    scene: { visibleRenderables: mm(raw.vis.filter((v, i) => i % 10 === 0)), visibleTransparent: mm(raw.visTransp.filter((v, i) => i % 10 === 0)) },
    programs: { start: raw.programs[0], end: raw.programs[n - 1], changed: raw.programs[0] !== raw.programs[n - 1] || raw.links.some((l) => l > 0) },
    heap: {
      allocKBPerFrame: r2(perFrame / 1024), allocMBPerSec: r2((perFrame * CFG.hz) / 1048576), gcEventsSeen: gcs,
      // retained growth: heap after a forced full GC at the end minus after one at the start, per virtual second
      retainedKBPerSec: heapGc ? r2((heapGc.end - heapGc.start) / 1024 / secs) : null, startMB: heapGc ? r2(heapGc.start / 1048576) : null, endMB: heapGc ? r2(heapGc.end / 1048576) : null,
    },
    fingerprint: fnv([raw.calls, raw.tris, raw.glDraws, raw.texN]),
  };
}

function topAllocators(profile, frames) {
  const by = new Map(); let total = 0;
  const walk = (node) => { const cf = node.callFrame, size = node.selfSize || 0; if (size) { const game = /\/zombies\/|\/lib\//.test(cf.url); const key = game ? `${cf.functionName || '(anonymous)'} ${cf.url.replace(/^.*\/(zombies|lib)\//, '$1/').replace(/\?.*$/, '')}:${cf.lineNumber + 1}` : `[engine] ${cf.functionName || '(anonymous)'}`; by.set(key, (by.get(key) || 0) + size); total += size; } for (const c of node.children || []) walk(c); };
  walk(profile.head);
  return { sampledKBPerFrame: r2(total / 1024 / frames), top: [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([where, bytes]) => ({ where, kbPerFrame: r2(bytes / 1024 / frames) })) };
}

async function runScenario(browser, job, iwerSrc, withAlloc) {
  const { name, base, tier } = job, isXR = !!job.xr, t0 = Date.now();
  const ctx = await browser.newContext({ viewport: { width: CFG.viewport[0], height: CFG.viewport[1] }, deviceScaleFactor: 1, ...(job.ua ? { userAgent: job.ua } : {}) });
  if (CFG.isolate) { // COOP/COEP make the page cross-origin isolated: performance.now() then resolves 5 us instead of 100 us
    await ctx.route('**/*', async (route) => {
      try { const resp = await route.fetch(); await route.fulfill({ response: resp, headers: { ...resp.headers(), 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin', 'cache-control': 'no-store' } }); }
      catch { await route.continue().catch(() => {}); }
    });
  }
  const pg = await ctx.newPage(); const errs = [];
  pg.on('pageerror', (e) => errs.push(String(e.message || e).slice(0, 300))); pg.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
  await pg.addInitScript(installProbe, { seed: CFG.seed, stepMs: CFG.stepMs, tier: tier || null, drain: CFG.drain });
  if (isXR) await pg.addInitScript(iwerSrc + IWER_SETUP);
  await pg.addInitScript(installAdapter); await pg.addInitScript(installScenarios);
  await pg.goto(CFG.url + CFG.page, { waitUntil: 'load' });
  await pg.waitForFunction(() => window.__A && window.__A.ready(), null, { timeout: 30000, polling: 100 }).catch(() => { throw new Error(`game hook never became ready at ${CFG.url + CFG.page}; page errors: ${errs.join(' | ') || 'none'}`); });
  const run = (n) => { let id; return Promise.race([pg.evaluate((k) => window.__perf.run(k), n), new Promise((_, no) => { id = setTimeout(() => no(new Error(`timed out advancing ${n} frames in ${name}`)), 60000 + n * 4000); })]).finally(() => clearTimeout(id)); };
  const meta = await pg.evaluate(([nm, tier]) => {
    const P = window.__perf, A = window.__A; P.attach(A.renderer(), A.scene());
    const applied = tier && tier !== 'auto' ? A.setTier(tier) : null;
    return { title: window.__S[nm].title, note: window.__S[nm].note, caps: A.caps(), tierApplied: applied, timerResolutionMs: P.timerResolutionMs, isolated: P.isolated, hasMemory: P.hasMemory };
  }, [base, tier]);
  if (isXR) { // enter the emulated session and let the room scan finish, stepping deterministically
    await pg.waitForFunction(() => window.__A.canEnterXR(), null, { timeout: 20000, polling: 100 }).catch(() => { throw new Error('enter-ar never enabled (IWER not installed?)'); });
    await pg.evaluate(() => { window.__perf.xr = true; window.__A.enterXR(); });
    let ok = false; for (let i = 0; i < 40 && !ok; i++) { await run(15); ok = await pg.evaluate(() => window.__A.xrPresenting() && window.__A.inMenu()); }
    if (!ok) throw new Error('emulated session / room scan never finished');
    if (tier && tier !== 'auto') meta.tierApplied = await pg.evaluate((t) => window.__A.setTier(t), tier);
  }
  const setup = await pg.evaluate(([nm, cfg]) => { const S = window.__S[nm], A = window.__A, P = window.__perf; const r = S.setup(A, cfg) || {}; const f0 = P.frame; P.tick = (f) => S.tick(A, f - f0); return r; }, [base, { heavy: isXR ? CFG.heavyXR : CFG.heavy, warm: CFG.warm }]);
  await run(CFG.warm);
  const calibMs = (await pg.evaluate(() => window.__perf.calib())).medianMs;
  const mem0 = await pg.evaluate(() => window.__perf.memory());
  const h0 = await pg.evaluate((n) => { if (window.gc) { window.gc(); window.gc(); } const h = window.__perf.heap(); window.__perf.record(n); return h; }, CFG.frames);
  await run(CFG.frames);
  const raw = await pg.evaluate(() => window.__perf.collect());
  const h1 = await pg.evaluate(() => { if (window.gc) { window.gc(); window.gc(); } return window.__perf.heap(); });
  const after = await pg.evaluate((nm) => ({ memory: window.__perf.memory(), pools: window.__A.pools(), state: window.__A.state(), counts: window.__A.counts(), tickErr: window.__perf.tickErr, stepped: window.__S[nm].stepped || null, stepAt: window.__S[nm].stepAt || null }), base);
  if (after.tickErr) throw new Error(`scenario ${name} tick failed: ${after.tickErr}`);
  const res = { name, base, tier: tier || null, xr: isXR, ...meta, setup, raw, heapGc: { start: h0, end: h1 }, memoryStart: mem0, memory: after.memory, pools: after.pools, endState: after.state, endCounts: after.counts, calibMs, pageErrors: errs.slice(0, 5) };
  if (after.stepAt) { // governor-step scenario: the step frame itself (tick f = warm + 1 is recorded frame 0) and what it did
    const k = after.stepAt - CFG.warm - 1; res.govStep = { to: after.stepped, frameMs: raw.total[k] ?? null, links: raw.links[k] ?? null, nextFrameMs: raw.total[k + 1] ?? null, linksAfter: raw.links.slice(k).reduce((a, b) => a + b, 0) };
  }
  res.fingerprint = fnv([raw.calls, raw.tris, raw.glDraws, after.state]);
  if (withAlloc && CFG.alloc) { // separate pass, kept out of the timed frames: sampling allocation profiler
    const cdp = await ctx.newCDPSession(pg); await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.startSampling', { samplingInterval: 2048, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await run(CFG.allocFrames); const { profile } = await cdp.send('HeapProfiler.stopSampling'); res.allocations = topAllocators(profile, CFG.allocFrames);
  }
  if (CFG.shots) await pg.screenshot({ path: CFG.out.replace(/\.json$/, '') + '.' + name + '.png' });
  await ctx.close(); res.wallSeconds = r2((Date.now() - t0) / 1000);
  return res;
}

// Deterministic scenarios repeat identical work, so per-frame minima across repeats strip host scheduling noise.
function combine(runs) {
  const a = runs[0].raw, same = (k) => runs.every((r) => r.raw.n === a.n && r.raw[k].every((v, i) => v === a[k][i]));
  const deterministic = runs.length > 1 ? same('calls') && same('tris') && runs.every((r) => r.fingerprint === runs[0].fingerprint) : null;
  const raw = { ...a };
  if (deterministic) for (const k of ['total', 'update', 'render']) raw[k] = a[k].map((_, i) => Math.min(...runs.map((r) => r.raw[k][i])));
  const { raw: _r, heapGc, ...rest } = runs[runs.length - 1];
  return { ...rest, ...summarise(raw, heapGc), repeats: runs.length, deterministic, fingerprint: runs[0].fingerprint, pageErrors: [...new Set(runs.flatMap((r) => r.pageErrors))].slice(0, 5) };
}

// ---- Markdown
const f2 = (v) => (v == null ? '-' : Number(v).toFixed(2)), f1 = (v) => (v == null ? '-' : Number(v).toFixed(1));
const kfmt = (v) => (v == null ? '-' : v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)));
const stereoCalls = (s) => (s.xr ? s.info.calls.max : 2 * s.info.calls.max); // desktop rows: x2 (no multiview), an upper bound (the shadow pass is shared)
const trisPerEye = (s) => (s.xr ? s.info.triangles.max / 2 : s.info.triangles.max); // XR: both eyes reported; desktop: mono ~ one eye (incl. shadow pass)
function markdown(R) {
  const L = [], S = R.scenarios;
  L.push(`# Breach Night perf: ${R.label}`, '');
  L.push(`- ${R.url}${R.page} on ${R.date.slice(0, 16).replace('T', ' ')} UTC. ${R.frames} measured frames per scenario after ${R.warm} warm-up frames; fixed virtual step ${f2(R.stepMs)} ms (${R.hz} Hz); Math.random seed ${R.seed}; viewport ${R.viewport.join('x')}; repeats ${R.repeats}; GPU drained before each frame: ${R.drain}.`);
  L.push(`- Host: ${R.host.cpu}, ${R.host.cores} cores; ${R.host.browser}; WebGL via SwiftShader (CPU rasteriser). Timer resolution ${R.timerResolutionMs} ms (cross-origin isolated: ${R.isolated}). CPU calibration ${f2(R.calib.medianMs)} ms.`);
  L.push(`- Hook capabilities: ${Object.entries(R.caps || {}).filter(([, v]) => v).map(([k]) => k).join(', ') || 'baseline set only'}.`, '');
  L.push('## Per scenario', '', '| Scenario | tier | zombies | draw calls mean / max | triangles mean / max | stereo calls / tris per eye (est.) | frame ms mean / p95 / max | update ms mean / p95 | render ms mean / p95 | programs (recompile?) | textures / geometries | alloc MB/s | retained KB/s | shots | errors |', '|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
  for (const s of S) {
    const m = s.ms, flagC = stereoCalls(s) > BUDGET.stereoCalls ? ' !' : '', flagT = trisPerEye(s) > BUDGET.trisPerEye ? ' !' : '';
    L.push(`| ${s.title}${s.tier && !s.xr ? ' @' + s.tier : ''} | ${s.endState.tier || '-'} | ${s.setup.zombies ?? 0} | ${f1(s.info.calls.mean)} / ${s.info.calls.max} | ${kfmt(s.info.triangles.mean)} / ${kfmt(s.info.triangles.max)} | ${stereoCalls(s)}${flagC} / ${kfmt(trisPerEye(s))}${flagT} | ${f2(m.frame.mean)} / ${f2(m.frame.p95)} / ${f2(m.frame.max)} | ${f2(m.update.mean)} / ${f2(m.update.p95)} | ${f2(m.render.mean)} / ${f2(m.render.p95)} | ${s.programs.start}→${s.programs.end}${s.programs.changed ? ` YES (${s.gl.programLinks} links)` : ' no'} | ${s.memory.textures} / ${s.memory.geometries} | ${f2(s.heap.allocMBPerSec)} | ${f1(s.heap.retainedKBPerSec)} | ${s.endState.shots} | ${s.pageErrors.length} |`);
  }
  L.push('', 'frame = JS wall time inside the animation-loop callback (in XR: the XRSession frame callback). render = time inside renderer.render() (traversal, sorting, state, uniform and buffer uploads, GL submission; not rasterisation). update = frame - render (game logic, including zs.render bone uploads). Draw calls / triangles = renderer.info right after render(); in XR both eyes. "stereo calls (est.)" doubles desktop rows (no multiview; an upper bound because the shadow pass is not doubled); "!" marks a value over the budget (150 calls in stereo, 300k triangles per eye; max frame used). alloc = heap bytes appearing inside frame callbacks; retained = heap growth between forced GCs before and after the measured frames, per virtual second.', '');
  L.push('### Raw GL and scene', '', '| Scenario | GL draws mean / max | GL triangles mean | instances | buffer uploads / frame (KB) | texture uploads / frame (max) | render passes | visible objects (transparent) | scene texture MB | heap MB | SwiftShader wall ms / frame |', '|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
  for (const s of S) L.push(`| ${s.title}${s.tier && !s.xr ? ' @' + s.tier : ''} | ${f1(s.gl.drawCalls.mean)} / ${s.gl.drawCalls.max} | ${kfmt(s.gl.triangles.mean)} | ${kfmt(s.gl.instances.mean)} | ${f1(s.gl.bufferUploads.mean)} (${f1(s.gl.bufferUploadKB.mean)}) | ${f2(s.gl.textureUploads.mean)} (${s.gl.textureUploads.max}) | ${f1(s.renderPassesPerFrame.mean)} | ${f1(s.scene.visibleRenderables.mean)} (${f1(s.scene.visibleTransparent.mean)}) | ${s.memory.sceneTextureMB} | ${s.memory.heapMB} | ${s.wallMsPerFrame ? f1(s.wallMsPerFrame.p50) : '-'} |`);
  if (S.some((s) => s.allocations)) {
    L.push('', '### Top allocators (sampling heap profiler, separate pass)', '');
    for (const s of S) if (s.allocations) { L.push(`- **${s.title}${s.tier && !s.xr ? ' @' + s.tier : ''}** ${f1(s.allocations.sampledKBPerFrame)} KB/frame: ` + s.allocations.top.slice(0, 5).map((t) => `${f1(t.kbPerFrame)} \`${t.where}\``).join('; ')); }
  }
  if (S.some((s) => s.pools)) {
    L.push('', '### Pools against their tier caps (end of the scenario)', '', '| Scenario | tier | full-detail bodies / lod0Max | corpses / cap | ragdolls / cap | gibs / cap | decals live / cap | particles live / pool | voices now, peak / cap (+ fading) |', '|---|---|--:|--:|--:|--:|--:|--:|--:|');
    for (const s of S) if (s.pools) { const p = s.pools; L.push(`| ${s.title}${s.tier && !s.xr ? ' @' + s.tier : ''} | ${p.tier} | ${p.lod0} / ${p.lod0Cap} | ${p.corpses} / ${p.corpseCap} | ${p.ragdolls} / ${p.ragdollCap} | ${p.gibs} / ${p.gibCap} | ${p.decals} / ${p.decalCap} (tier ${p.decalTier}) | ${p.particles} / ${p.particleCap} | ${p.voices}, ${p.peakVoices} / ${p.voiceCap}${p.voiceHardCap ? ` (+${p.voiceHardCap - p.voiceCap})` : ''} |`); }
  }
  for (const s of S) if (s.govStep) L.push('', `**Governor step** (${s.title}): stepped to ${s.govStep.to || 'nothing'}; step frame ${f2(s.govStep.frameMs)} ms (next ${f2(s.govStep.nextFrameMs)} ms, scenario mean ${f2(s.ms.frame.mean)}); programs linked in the step frame ${s.govStep.links}, from the step to the end ${s.govStep.linksAfter}.`);
  L.push('', '### Scenarios', ''); for (const s of S) if (!s.tier || s.xr) L.push(`- **${s.title}**: ${s.note}`);
  L.push('', `Budgets (Quest 3): frame ${f1(BUDGET.hz72)} ms at 72 Hz / ${f1(BUDGET.hz90)} ms at 90 Hz for everything, JS and GPU; <= ~${BUDGET.stereoCalls} draw calls per frame in stereo; <= ~${BUDGET.trisPerEye / 1000}k triangles per eye. See test/perf/README.md for how far these headless numbers carry.`);
  if (R.comparison) L.push('', R.comparison);
  return L.join('\n') + '\n';
}

function compareMd(B, C) {
  const key = (s) => s.name + (s.tier && !s.xr ? '@' + s.tier : '');
  const bm = new Map(B.scenarios.map((s) => [key(s), s])), L = [];
  const d = (b, c, dp = 1) => { if (b == null || c == null) return '-'; const pct = b ? ((c - b) / b) * 100 : 0; return `${Number(b).toFixed(dp)} → ${Number(c).toFixed(dp)} (${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%)`; };
  L.push(`## Comparison: ${B.label} → ${C.label}`, '', `${B.label}: ${B.url} (${B.date.slice(0, 16)}). ${C.label}: ${C.url} (${C.date.slice(0, 16)}). Same host class, viewport and seed required for the JS columns to mean anything (calibration ${f2(B.calib.medianMs)} vs ${f2(C.calib.medianMs)} ms).`, '');
  L.push('| Scenario | zombies | draw calls mean | draw calls max | triangles mean (k) | frame ms mean | frame ms p95 | update ms mean | render ms mean | programs end | alloc MB/s | textures |', '|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
  for (const c of C.scenarios) {
    const k = key(c); let b = bm.get(k), note = '';
    if (!b && c.tier && !c.xr) { b = bm.get(c.name); note = ' (vs baseline C)'; }
    if (!b) continue;
    L.push(`| ${c.title}${c.tier && !c.xr ? ' @' + c.tier : ''}${note} | ${b.setup.zombies ?? 0} → ${c.setup.zombies ?? 0} | ${d(b.info.calls.mean, c.info.calls.mean)} | ${b.info.calls.max} → ${c.info.calls.max} | ${d(b.info.triangles.mean / 1000, c.info.triangles.mean / 1000)} | ${d(b.ms.frame.mean, c.ms.frame.mean, 2)} | ${d(b.ms.frame.p95, c.ms.frame.p95, 2)} | ${d(b.ms.update.mean, c.ms.update.mean, 2)} | ${d(b.ms.render.mean, c.ms.render.mean, 2)} | ${b.programs.end} → ${c.programs.end} | ${d(b.heap.allocMBPerSec, c.heap.allocMBPerSec, 2)} | ${b.memory.textures} → ${c.memory.textures} |`);
  }
  return L.join('\n') + '\n';
}

async function main() {
  if (flag('diff')) { // comparison only
    const i = args.indexOf('--diff'), B = JSON.parse(fs.readFileSync(args[i + 1], 'utf8')), C = JSON.parse(fs.readFileSync(args[i + 2], 'utf8'));
    console.log(compareMd(B, C)); return;
  }
  const { chromium } = createRequire(CFG.nodeGlobal)('playwright');
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
  // probe the hook once: which capabilities does this build offer?
  const probe = await browser.newPage(); await probe.addInitScript(installProbe, { seed: CFG.seed, stepMs: CFG.stepMs }); await probe.addInitScript(installAdapter);
  await probe.goto(CFG.url + CFG.page, { waitUntil: 'load' }); await probe.waitForFunction(() => window.__A && window.__A.ready(), null, { timeout: 30000, polling: 100 });
  const caps = await probe.evaluate(() => window.__A.caps()); const calib = await probe.evaluate(() => window.__perf.calib()); await probe.close();
  const jobs = ['A_menu', 'B_light', 'C_heavy', 'D_effects', 'E_corpses'].map((n) => ({ name: n + (CFG.desktopTier ? '@' + CFG.desktopTier : ''), base: n, tier: CFG.desktopTier || null }));
  if (caps.setTier && CFG.tiers !== 'none') for (const t of CFG.tiers.split(',')) jobs.push({ name: 'C_heavy@' + t, base: 'C_heavy', tier: t });
  if (CFG.xr) jobs.push({ name: 'XR_C_heavy', base: 'XR_C_heavy', xr: true, tier: caps.setTier ? CFG.xrTier : null });
  if (CFG.xr && caps.setTier) jobs.push({ name: 'XR_G_govstep', base: 'XR_G_govstep', xr: true, tier: 'auto', ua: QUEST_UA }); // needs tiers + the governor
  const sel = CFG.only ? jobs.filter((j) => CFG.only.split(',').includes(j.name) || CFG.only.split(',').includes(j.base)) : jobs;
  const iwerSrc = sel.some((j) => j.xr) ? fs.readFileSync(path.join(CFG.iwer, 'build/iwer.min.js'), 'utf8') : '';
  const out = { label: CFG.label, date: new Date().toISOString(), url: CFG.url, page: CFG.page, frames: CFG.frames, warm: CFG.warm, stepMs: CFG.stepMs, hz: CFG.hz, seed: CFG.seed, viewport: CFG.viewport, repeats: CFG.repeats, drain: CFG.drain, caps, budget: BUDGET,
    host: { cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, node: process.version, browser: 'Chromium ' + browser.version() + ' headless' }, calib, scenarios: [], failures: [] };
  for (const j of sel) {
    const t0 = Date.now(); process.stderr.write(`${j.name} x${CFG.repeats} ... `);
    try {
      const runs = []; for (let k = 0; k < CFG.repeats; k++) runs.push(await runScenario(browser, j, iwerSrc, k === CFG.repeats - 1));
      const r = combine(runs); out.scenarios.push(r); out.timerResolutionMs = r.timerResolutionMs; out.isolated = r.isolated;
      process.stderr.write(`${((Date.now() - t0) / 1000).toFixed(0)} s  tier ${r.endState.tier || '-'}  calls ${r.info.calls.mean}/${r.info.calls.max}  tris ${Math.round(r.info.triangles.mean)}  frame ${r.ms.frame.mean} ms  update ${r.ms.update.mean}  render ${r.ms.render.mean}  programs ${r.programs.start}->${r.programs.end}  shots ${r.endState.shots}  alive ${r.endCounts.alive}  errors ${r.pageErrors.length}\n`);
    } catch (e) { out.failures.push({ name: j.name, error: String(e.message || e).slice(0, 500) }); process.stderr.write(`FAILED: ${String(e.message || e).slice(0, 300)}\n`); }
  }
  await browser.close();
  if (CFG.compare) { try { out.comparison = compareMd(JSON.parse(fs.readFileSync(CFG.compare, 'utf8')), out); } catch (e) { out.comparison = `(comparison with ${CFG.compare} failed: ${e.message})`; } }
  fs.mkdirSync(path.dirname(CFG.out), { recursive: true });
  const mdPath = CFG.out.replace(/\.json$/, '') + '.md';
  fs.writeFileSync(CFG.out, JSON.stringify(out, null, 1)); fs.writeFileSync(mdPath, markdown(out));
  console.log(markdown(out)); process.stderr.write(`wrote ${CFG.out} and ${mdPath}\n`);
  if (out.failures.length) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
