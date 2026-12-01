// ai.js — the zombie system: pool, spawning, AI state machine, crowd, animation LOD, rendering (horde.js), hit queries
// (skeleton.js hit zones), damage (damage.js), deaths (ragdoll corpses), gibs and creature audio.
//
//   const zs = createZombies({ scene, maxZombies, fogColor })   once at boot (after ctx.quality / ctx.audio exist)
//   zs.spawn(typeName, op, hpMul, variant?) -> z | null         a dead slot comes alive outside opening `op`
//   zs.update(dt)                                                AI, animation, corpses, gibs (game time; not while paused)
//   zs.render(renderer)                                          every frame before renderer.render: uploads dirty rows
//   zs.ray(origin, dir, range, fat) -> hits                      reused array of reused { z, t, head, zone, bone, px, py, pz }
//   zs.hurt(z, amount, opts) / zs.kill(z, opts)                  ctx.fn.hurtZombie / killZombie (see ARCHITECTURE.md 6)
//   zs.bladeHit(z, ax,ay,az, bx,by,bz) -> zone | -1             melee: blade segment vs the hit zones (fills zs.bladeInfo)
//   zs.poseNow(z)  zs.clear()  zs.alive  zs.dismember(z, bone)  zs.stats()  zs.horde  zs.gibs
//
// Game functions used through ctx.fn: award, explode, hurtPlayer, maybeDrop, hitPlank, wallHit. Tunables: data/zombies.js
// (ZTYPES, HIT_ZONES, LOCOMOTION, ZOMBIE_ATTACKS, ZOMBIE_AI, ZOMBIE_VOICE, GIB_PHYS), data/zombieAnim.js, data/variants.js.
// Nothing in update / ray / hurt allocates (spawn and death set-up copy into preallocated slots).
import * as THREE from 'three';
import { ctx } from '../core/ctx.js?v=3';
import * as SK from './skeleton.js?v=3';
import { createAnimState, createAnimInput, animate, hitReact, resetAnim, footPoint, EV } from './anim.js?v=3';
import { createDamageState, resetDamage, registerHit, registerBlast, createCorpses, corpseStart, corpseUpdate, corpseRelease, scaleMask, HIT, CPHASE } from './damage.js?v=3';
import { HordeSkinned, HordeGibs } from './horde.js?v=3';
import { buildBody, buildGear, buildGibs, GEAR_NAMES, GIB, GIB_INFO, rollAppearance, makeShape, shapeSkinMatrices } from './body.js?v=3';
import { VARIANTS, TYPE_VARIANTS } from '../data/variants.js?v=3';
import { ZTYPES, HIT_ZONES, LOCOMOTION, ZOMBIE_ATTACKS, ZOMBIE_AI as AI, ZOMBIE_VOICE as VOX, GIB_PHYS } from '../data/zombies.js?v=3';
import { ATTACKS, ANIM_LOD, BASH, CLIMB, SEV, REACT } from '../data/zombieAnim.js?v=3';
import { POINTS, DIFFICULTY } from '../data/economy.js?v=3';
import { FX_GAME, AUDIO_GAME } from '../data/tuning.js?v=3';
import { TRAIL, AMBIENCE } from '../data/environment.js?v=3';
import { yardFogAmount } from '../room/yard.js?v=3';

const B = SK.BONE;
const ZONE_NAME = ['head', 'torso', 'arms', 'arms', 'legs', 'legs'];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);
const alive = (z) => z.state !== 'dead' && z.state !== 'dying';
// yard fog over a body: the yard's own curve (room/yard.js), so a walker fades in exactly like the ground it stands on
const fogAt = (depth) => (depth <= 0 ? 0 : Math.min(AI.fogMax, yardFogAmount(depth, AI.fogHeight)));
const MAX_CORPSE_ROWS = 14, GIB_ROWS = 48, MAX_RAGDOLLS = 8; // the largest quality tier's corpses / gibs / ragdolls

function pickWeighted(table) {
  let total = 0; for (const k in table) if (typeof table[k] === 'number') total += table[k];
  let r = Math.random() * total;
  for (const k in table) { if (typeof table[k] !== 'number') continue; r -= table[k]; if (r <= 0) return k; }
  for (const k in table) if (typeof table[k] === 'number') return k;
  return null;
}
const SEV_OF_BONE = { 7: SEV.FOREARM_L, 8: SEV.FOREARM_L, 10: SEV.FOREARM_R, 11: SEV.FOREARM_R, 6: SEV.ARM_L, 9: SEV.ARM_R, 13: SEV.SHIN_L, 14: SEV.SHIN_L, 16: SEV.SHIN_R, 17: SEV.SHIN_R };
const ZONE_OF_BONE = [1, 1, 1, 1, 0, 0, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];

// ---------------------------------------------------------------------------------------------- scratch
const _w = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3(), _dir = new THREE.Vector3();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q2 = new THREE.Quaternion();
const RAY = new Float32Array(6), SKHIT = SK.createHit(), FP = new Float32Array(3);
const VO = { gain: 1, occlusion: 0, pitch: 1, send: undefined }, SO = { gain: 0.5, occlusion: 0, send: undefined };
const KO = { head: false, melee: false, noPoints: false, nuke: false, hand: null, point: null, dir: null, power: 0, blast: null, radius: 0 };
const KPOINT = new THREE.Vector3(), KDIR = new THREE.Vector3(), KBLAST = new THREE.Vector3();

export function createZombies({ scene, maxZombies = 32, fogColor = null } = {}) {
  const MAXZ = maxZombies, ROWS = MAXZ + MAX_CORPSE_ROWS;
  const q0 = ctx.quality;
  // ---- renderer: LOD0 + LOD1 bodies and the gear layers share one bone texture; gibs are one more draw call
  const horde = new HordeSkinned(buildBody({ lod: 0 }), { maxInstances: ROWS, lodGeometry: buildBody({ lod: 1 }), quality: q0.name, castShadow: !!q0.shadows, receiveShadow: true });
  const gearIdx = {};
  for (const n of GEAR_NAMES) gearIdx[n] = horde.addGear(buildGear(n), { castShadow: !!q0.shadows });
  const gibs = new HordeGibs(buildGibs(), { maxInstances: GIB_ROWS, quality: q0.name, castShadow: !!q0.shadows });
  if (fogColor) horde.uniforms.hordeFogColor.value.copy(fogColor);
  gibs.uniforms.hordeFogColor.value.copy(horde.uniforms.hordeFogColor.value);
  scene.add(horde.group); scene.add(gibs.group);

  // ---- per-variant girth shapes (and their inverses, for wounds placed on a shaped body)
  const shapes = {}, shapeInv = {}, girth = {};
  for (const v in VARIANTS) {
    const s = shapes[v] = makeShape(VARIANTS[v].shape), inv = shapeInv[v] = new Float32Array(18 * 16);
    for (let b = 0; b < 18; b++) { _m.fromArray(s, b * 16).invert().toArray(inv, b * 16); }
    const sh = VARIANTS[v].shape || {}, g = (k) => (sh[k] ? Math.max(sh[k][0], sh[k][2]) : 1);
    girth[v] = Math.max(1, g('spine'), g('chest'), g('hips'));
  }
  const rigs = new Map();
  const rigFor = (scale) => { const k = Math.round(scale * 100); let r = rigs.get(k); if (!r) { r = SK.createRig({ height: 1.78 * k / 100 }); rigs.set(k, r); } return r; };

  // ---- pool
  const zombies = ctx.zombies;
  const inp = createAnimInput();
  for (let i = 0; i < MAXZ; i++) {
    zombies.push({
      i, state: 'dead', typeName: 'walker', type: ZTYPES.walker, variant: 'civilian', op: null, pos: new THREE.Vector3(), yaw: 0, depth: 0, lat: 0,
      hp: 0, speed: 0, scale: 1, pose: SK.createPose(), rig: SK.canonicalRig(), anim: createAnimState(i * 7919 + 13), ds: createDamageState(), look: {},
      head: new THREE.Vector3(), chestA: new THREE.Vector3(), chestB: new THREE.Vector3(), frozen: 0, chill: 0, burn: 0, slow: 0, fuse: 0, fuseDmg: 0,
      lastHand: null, severed: 0, crawling: false, headless: false, fog: 0, flash: 0, meleeCd: 0, trailOk: false, trX: 0, trZ: 0,
      // internals
      gait: 'shamble', cur: 0, stopDepth: 0.8, climb: 0, climbing: false, climbDur: 2.5, attack: 'swipe', struck: false, stagT: 0, animAcc: 0, animDt: 1 / 72,
      dist: 0, lod: 0, voiceT: 0, painT: 0, clawT: 0, dieT: 0, corpse: -1, cm: null, plank: null, girth: 1, shape: null, shapeInv: null, baseSpeed: 0,
      tintB: -1, tintF: -1, reactF: -1, inside: false, attacking: false, splat: false, floorY: 0, skX: 0, skZ: 0,
      hold: false, // debug gallery: stands still where it was placed (no walking, turning or attacks) until it dies
    });
  }
  let aliveCount = 0, forceRagdoll = false;

  // ---- corpses: one manager for bodies inside the room (walls keep them in), one for bodies outside (kept out)
  const cmIn = createCorpses({ ragdolls: MAX_RAGDOLLS, corpses: MAX_CORPSE_ROWS });
  const cmOut = createCorpses({ ragdolls: MAX_RAGDOLLS, corpses: MAX_CORPSE_ROWS });
  const CMS = [cmIn, cmOut];
  const rowIn = new Int16Array(MAX_CORPSE_ROWS).fill(-1), rowOut = new Int16Array(MAX_CORPSE_ROWS).fill(-1);
  const rowFree = new Uint8Array(MAX_CORPSE_ROWS).fill(1), rowScale = new Float32Array(MAX_CORPSE_ROWS), rowShape = new Array(MAX_CORPSE_ROWS).fill(null);
  const rowOwner = new Array(MAX_CORPSE_ROWS).fill(null);
  let wallsIn = new Float32Array(0), nIn = 0, wallsOut = new Float32Array(0), nOut = 0;

  // ---- gibs
  const gibPool = [];
  for (let k = 0; k < GIB_ROWS; k++) gibPool.push({ active: false, type: 0, M0: new Float32Array(16), c0: new THREE.Vector3(), c: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), age: 0, life: 0, r: 0.1, inside: false, asleep: false, bleed: 0 });
  let gibHead = 0;

  // ================================================================================================ rendering helpers
  function skinRow(row, rig, pose, s, shape) {
    const off = horde.boneOffset(row), d = horde.boneData;
    SK.skin(rig, pose, d, off);
    if (s !== 1) for (let b = 0; b < 18; b++) { const o = off + b * 16; for (let k = 0; k < 12; k++) d[o + k] *= s; }
    if (shape) shapeSkinMatrices(d, off, shape);
    horde.markBonesDirty(row, row);
  }
  // Body LOD. Live zombies and corpses: the lod0Max nearest inside quality.bodyLod (+- AI.lodBand of hysteresis) get the full body, the
  // rest LOD1, so a crowd never costs more than lod0Max full bodies however tightly it packs in. A zombie already on the
  // full body ranks AI.lodKeep metres nearer than it is (no trading places every frame between two at the same distance).
  // Picked once per frame after the AI and the corpses moved (a partial selection over <= 46 rows, no allocation).
  const lodKey = new Float32Array(ROWS), lodRow = new Int16Array(ROWS), lodD = new Float32Array(ROWS);
  let lodN = 0;
  function lodAdd(row, d) { lodRow[lodN] = row; lodD[lodN] = d; lodKey[lodN++] = d - (horde.rowLod[row] ? 0 : AI.lodKeep); }
  function pickLods(n) {
    const q = ctx.quality, k = Math.min(n, Math.max(0, q.lod0Max | 0));
    for (let a = 0; a < k; a++) { // the k smallest keys to the front
      let m = a; for (let b = a + 1; b < n; b++) if (lodKey[b] < lodKey[m]) m = b;
      if (m !== a) { let t = lodKey[a]; lodKey[a] = lodKey[m]; lodKey[m] = t; t = lodD[a]; lodD[a] = lodD[m]; lodD[m] = t; const r = lodRow[a]; lodRow[a] = lodRow[m]; lodRow[m] = r; }
    }
    for (let a = 0; a < n; a++) {
      const row = lodRow[a], edge = horde.rowLod[row] ? q.bodyLod - AI.lodBand : q.bodyLod + AI.lodBand;
      horde.setLod(row, a < k && lodD[a] <= edge ? 0 : 1);
    }
  }
  // between animation-LOD updates the last pose rides along with the root (no 10 cm steps at 20 Hz): the skin
  // matrices' translations and the hit-zone points move by the root's travel since the pose was skinned
  function carryPose(z) {
    const dx = z.pos.x - z.skX, dz = z.pos.z - z.skZ;
    if (dx * dx + dz * dz < 1e-10) return;
    z.skX = z.pos.x; z.skZ = z.pos.z;
    const off = horde.boneOffset(z.i), d = horde.boneData;
    for (let b = 0; b < 18; b++) { const o = off + b * 16; d[o + 12] += dx; d[o + 14] += dz; }
    horde.markBonesDirty(z.i, z.i);
    const wp = z.pose.wp; for (let p = 0; p < 69; p += 3) { wp[p] += dx; wp[p + 2] += dz; }
    z.pose.pos[0] += dx; z.pose.pos[2] += dz;
    updatePoints(z);
  }
  function setLook(row, z) {
    const L = z.look;
    horde.setSkinTint(row, L.skin[0], L.skin[1], L.skin[2]); horde.setClothA(row, L.clothA[0], L.clothA[1], L.clothA[2]); horde.setClothB(row, L.clothB[0], L.clothB[1], L.clothB[2]);
    horde.setParams(row, L.decay, L.blood, 0, z.fog); horde.setEye(row, L.eyeGlow, L.eye); horde.setSeed(row, Math.random());
    horde.clearWounds(row);
    for (const n of GEAR_NAMES) { const t = L.gear[n]; if (t) horde.setGear(row, gearIdx[n], true, t[0], t[1], t[2]); else horde.setGear(row, gearIdx[n], false); }
  }
  function copyRow(dst, src) { // corpse row <- zombie row (look, wounds, gear)
    const H = horde;
    for (let c = 0; c < 3; c++) { H.rowSkin[dst * 3 + c] = H.rowSkin[src * 3 + c]; H.rowClothA[dst * 3 + c] = H.rowClothA[src * 3 + c]; H.rowClothB[dst * 3 + c] = H.rowClothB[src * 3 + c]; }
    for (let c = 0; c < 4; c++) H.rowParams[dst * 4 + c] = H.rowParams[src * 4 + c];
    for (let c = 0; c < 16; c++) H.rowWounds[dst * 16 + c] = H.rowWounds[src * 16 + c];
    H.rowSeed[dst] = H.rowSeed[src];
    for (let g = 0; g < H.gear.length; g++) { const on = (H.rowGear[src] >> g) & 1, A = H.gearTintA[g], Bt = H.gearTintB[g]; H.setGear(dst, g, !!on, A[src * 3], A[src * 3 + 1], A[src * 3 + 2], Bt[src * 3], Bt[src * 3 + 1], Bt[src * 3 + 2]); }
    H.touchRow(dst);
  }
  function applyWounds(z) {
    const ds = z.ds, inv = z.shapeInv, s = z.scale;
    for (let k = 0; k < 4; k++) {
      const r = ds.wounds[k * 4 + 3];
      if (r <= 0) { horde.setWound(z.i, k, 0, 0, 0, 0); continue; }
      let x = ds.wounds[k * 4] / s, y = ds.wounds[k * 4 + 1] / s, zz = ds.wounds[k * 4 + 2] / s;
      if (inv) { // undo the girth shape of the nearest bone so the crater sits on the shaped surface
        let best = 0, bd = Infinity; const rest = SK.canonicalRig().rest;
        for (let b = 0; b < 18; b++) { const dx = rest[b * 3] - x, dy = rest[b * 3 + 1] - y, dz = rest[b * 3 + 2] - zz, d = dx * dx + dy * dy + dz * dz; if (d < bd) { bd = d; best = b; } }
        const o = best * 16, X = inv[o] * x + inv[o + 4] * y + inv[o + 8] * zz + inv[o + 12], Y = inv[o + 1] * x + inv[o + 5] * y + inv[o + 9] * zz + inv[o + 13], Z = inv[o + 2] * x + inv[o + 6] * y + inv[o + 10] * zz + inv[o + 14];
        x = X; y = Y; zz = Z;
      }
      horde.setWound(z.i, k, x, y, zz, r / s);
    }
    horde.setParam(z.i, 1, Math.min(1, z.look.blood + ds.blood * AI.bloodGain));
  }
  function updatePoints(z) {
    const wp = z.pose.wp;
    if (z.headless) z.head.set(wp[9], wp[10], wp[11]);
    else z.head.set((wp[12] + wp[66]) * 0.5, (wp[13] + wp[67]) * 0.5, (wp[14] + wp[68]) * 0.5);
    z.chestA.set(wp[3], wp[4], wp[5]);
    z.chestB.set((wp[6] + wp[9]) * 0.5, (wp[7] + wp[10]) * 0.5, (wp[8] + wp[11]) * 0.5);
  }
  const ICE = [0.42, 0.66, 0.86], CHAR = [0.045, 0.032, 0.026];
  function applyTint(z) {
    const f = z.frozen > 0 ? 0.78 : z.chill * 0.5, b = z.burn > 0 ? 0.6 : 0;
    if (Math.abs(f - z.tintF) < 0.02 && Math.abs(b - z.tintB) < 0.02) return;
    z.tintF = f; z.tintB = b; const L = z.look;
    const mix = (c, k) => { let x = c[0], y = c[1], w = c[2]; x += (CHAR[0] - x) * b; y += (CHAR[1] - y) * b; w += (CHAR[2] - w) * b; x += (ICE[0] - x) * f; y += (ICE[1] - y) * f; w += (ICE[2] - w) * f; if (k === 0) horde.setSkinTint(z.i, x, y, w); else if (k === 1) horde.setClothA(z.i, x, y, w); else horde.setClothB(z.i, x, y, w); };
    mix(L.skin, 0); mix(L.clothA, 1); mix(L.clothB, 2);
  }

  // ================================================================================================ room
  function buildWalls() {
    const R = ctx.R, n = R.walls.length;
    wallsIn = new Float32Array(n * 6); nIn = n; wallsOut = new Float32Array(R.openings.length * 6); nOut = 0;
    R.walls.forEach((w, k) => { wallsIn.set([w.c.x, w.c.z, w.n.x, w.n.z, w.w / 2, w.h], k * 6); });
    const seen = new Set();
    for (const op of R.openings) { const w = op.wall; if (seen.has(w)) continue; seen.add(w); wallsOut.set([w.c.x, w.c.z, -w.n.x, -w.n.z, w.w / 2, w.h], nOut * 6); nOut++; }
    for (const op of R.openings) { op.climber = null; op.repairPending = false; for (const p of op.planks) { p.pull = 0; p.jolt = p.jolt || 0; } }
  }
  ctx.on('roomBuilt', buildWalls);

  // ================================================================================================ quality
  // The skin shader's detail level (HORDE_DETAIL) recompiles the horde's largest programs: a governor step-down happens
  // mid-round when frames are already late, so it keeps the shader it has and changes only counts / distances / shadows.
  // A tier chosen in the settings (or at load) applies it.
  function setQuality(q, governor = false) {
    if (!governor) { horde.setQuality(q.name); gibs.setQuality(q.name); }
    // the full-detail bodies always cast the flashlight shadow (when the tier has one); LOD1 bodies, gear and gibs only
    // where quality.lod1Shadow allows (castShadow is per object: no shader change)
    for (const l of horde.layers) l.mesh.castShadow = !!q.shadows && (l === horde.body || !!q.lod1Shadow);
    for (const l of gibs.layers) l.mesh.castShadow = !!q.shadows && !!q.lod1Shadow;
  }
  ctx.on('qualityChanged', (name, source) => setQuality(ctx.quality, source === 'governor'));
  ctx.on('settingsChanged', (key) => { if (key === 'quality') setQuality(ctx.quality); }); // same tier re-chosen after a step-down
  setQuality(q0, true); // shadow casters per quality.lod1Shadow (the shaders were set up by the constructors)

  // ================================================================================================ spawning
  function variantFor(typeName) { const t = TYPE_VARIANTS[typeName] || TYPE_VARIANTS.walker; return pickWeighted(t) || 'civilian'; }
  function spawn(typeName, op, hpMul = 1, variant = null) {
    let z = null; for (let i = 0; i < MAXZ; i++) if (zombies[i].state === 'dead') { z = zombies[i]; break; }
    if (!z || !op) return null;
    const T = ZTYPES[typeName] || ZTYPES.walker, D = DIFFICULTY[ctx.settings.difficulty] || DIFFICULTY.normal, LM = LOCOMOTION[typeName] || LOCOMOTION.walker, G = ctx.G;
    const v = variant && VARIANTS[variant] ? variant : variantFor(typeName);
    rollAppearance(v, Math.random, z.look);
    z.typeName = typeName; z.type = T; z.variant = v; z.op = op; z.hp = T.hp * hpMul;
    z.scale = T.scale * z.look.height; z.rig = rigFor(z.scale); z.shape = shapes[v]; z.shapeInv = shapeInv[v]; z.girth = girth[v];
    let speed = T.speed * D.speed * (0.88 + Math.random() * 0.24), gait = LM.gait;
    if (LM.limp && Math.random() < LM.limp) gait = 'limp';
    if (LM.sprint && G && G.round >= LM.sprint.from && Math.random() < Math.min(LM.sprint.max, LM.sprint.chance + LM.sprint.perRound * (G.round - LM.sprint.from))) { gait = 'sprint'; speed *= LM.sprint.speed; }
    if (gait === 'limp') speed *= 0.85;
    const st = z.anim; st.seed = (Math.random() * 4294967295) >>> 0; resetAnim(st);
    speed *= st.speedMul;
    z.speed = z.baseSpeed = speed; z.gait = gait; z.cur = speed * 0.5;
    // damage state + limbs missing on arrival
    const ds = z.ds; resetDamage(ds);
    let sev = 0; for (const b of z.look.missing) sev |= SEV_OF_BONE[b] || 0;
    if (LM.crawl) sev |= SEV.SHIN_L | SEV.SHIN_R;
    ds.severed = sev; ds.crawler = !!LM.crawl; ds.blood = 0;
    z.severed = sev; z.crawling = !!LM.crawl; z.headless = false; z.trailOk = false;
    z.lat = (Math.random() - 0.5) * Math.max(0.1, op.w - 0.5); z.depth = AI.lane - Math.random() * AI.laneJitter; z.yaw = Math.atan2(op.n.x, op.n.z);
    z.stopDepth = (z.crawling ? AI.crawlDepth : AI.bashDepth) * z.scale;
    z.climb = 0; z.climbing = false; z.attack = pickWeighted(ZOMBIE_ATTACKS[typeName] || ZOMBIE_ATTACKS.walker) || 'swipe'; z.struck = false;
    z.frozen = 0; z.chill = 0; z.burn = 0; z.slow = 0; z.fuse = 0; z.fuseDmg = 0; z.lastHand = null; z.flash = 0; z.meleeCd = 0; z.stagT = 0; z.hold = false;
    z.voiceT = rnd(0.5, VOX.every[1]); z.painT = 0; z.clawT = AI.crawlerClaw * Math.random(); z.dieT = 0; z.corpse = -1; z.cm = null; z.plank = null;
    z.tintB = -1; z.tintF = -1; z.reactF = -1; z.animAcc = Math.random() * 0.03; z.inside = false; z.floorY = 0;
    z.fog = fogAt(z.depth);
    z.pos.set(op.pos.x + op.right.x * z.lat - op.n.x * z.depth, 0, op.pos.z + op.right.z * z.lat - op.n.z * z.depth);
    z.state = 'approach';
    const row = z.i; setLook(row, z); horde.setVisible(row, true); horde.setLod(row, 1);
    // posed straight away: hittable this very frame with its own hit zones
    poseNow(z);
    aliveCount++;
    return z;
  }

  // ================================================================================================ animation
  function fillInput(z) {
    const op = z.op, hp = ctx.headPos;
    inp.x = z.pos.x; inp.y = z.floorY; inp.z = z.pos.z; inp.floorY = z.floorY; inp.facing = z.yaw;
    inp.lookX = hp.x; inp.lookY = hp.y; inp.lookZ = hp.z; inp.look = z.state === 'hunt' ? 1 : 0.55;
    inp.crawl = z.crawling; inp.gait = z.crawling ? 'crawl' : z.gait; inp.severed = z.ds.severed; inp.attackHold = false; inp.attack = z.attack;
    inp.sillDepth = 0; inp.planks = 0; inp.climb = 0; inp.lod = z.lod;
    if (z.frozen > 0) { inp.mode = 'frozen'; return; }
    if (z.hold) { inp.mode = z.stagT > 0 ? 'stagger' : 'idle'; return; }
    inp.mode = 'walk';
    if (z.state === 'bash' && op) {
      if (z.crawling) inp.mode = 'idle';
      else if (z.plank && z.plank.hp > 0) {
        inp.mode = 'bash'; inp.planks = 1;
        const m = z.plank.mesh, y = m.userData.home.y + (z.lat - m.userData.home.x) * Math.sin(m.userData.rz), back = AI.gripBack * z.scale;
        inp.plankL[0] = op.pos.x + op.right.x * z.lat - op.n.x * back; inp.plankL[1] = clamp(y, 0.3, 1.9 * z.scale); inp.plankL[2] = op.pos.z + op.right.z * z.lat - op.n.z * back;
      } else inp.mode = 'bash';
    } else if (z.state === 'enter' && z.climbing && op) {
      inp.mode = 'climb'; inp.sillX = op.pos.x - op.n.x * AI.sillBack; inp.sillZ = op.pos.z - op.n.z * AI.sillBack; inp.sillNX = op.n.x; inp.sillNZ = op.n.z;
      inp.sillY = op.y0; inp.sillDepth = AI.sillDepth; inp.sillHalfWidth = op.w / 2; inp.climb = z.climb;
    } else if (z.state === 'hunt' && z.attacking) inp.mode = 'attack';
    else if (z.stagT > 0) inp.mode = 'stagger';
    else if (z.cur < 0.03 && z.state !== 'hunt') inp.mode = 'idle';
  }
  function poseNow(z) { // immediate pose at the current state (spawn, tests)
    fillInput(z); animate(z.anim, z.rig, z.pose, inp, 0); z.anim.events = 0;
    skinRow(z.i, z.rig, z.pose, z.scale, z.shape); updatePoints(z); horde.setParam(z.i, 3, fogQ(z.fog)); z.skX = z.pos.x; z.skZ = z.pos.z;
  }

  // signed distance (into the room) of the zombie's most forward point from its opening's wall plane
  function wallExcess(z) {
    const op = z.op, wp = z.pose.wp, nx = op.n.x, nz = op.n.z, ox = op.pos.x, oz = op.pos.z;
    let mx = -Infinity;
    for (let p = 0; p < 23; p++) { const d = (wp[p * 3] - ox) * nx + (wp[p * 3 + 2] - oz) * nz; if (d > mx) mx = d; }
    return mx + AI.wallMargin;
  }

  // an entering zombie that is already part-way through its opening (climbing, on the sill, or past the wall plane)
  function entering(z) { return z.state === 'enter' && (z.climbing || z.floorY > 0.001 || wallExcess(z) > 0); }
  /** True while a zombie is part-way through `op`: boards must not be put back (they would close around its body). */
  function opBusy(op) {
    for (let i = 0; i < MAXZ; i++) { const z = zombies[i]; if (z.op === op && entering(z)) return true; }
    return false;
  }

  // ================================================================================================ audio
  function occlusionOf(z) {
    if (!z.op || z.state === 'hunt' || z.inside) return 0;
    if (z.depth < 0.05) return 0;
    let left = 0; for (const p of z.op.planks) if (p.hp > 0) left++;
    return left ? VOX.occlusionBoarded : VOX.occlusionOpen;
  }
  function vocal(z, kind) {
    const a = ctx.audio; if (!a || z.dist > VOX.range) return;
    VO.gain = VOX.gain[kind] || 1; VO.occlusion = occlusionOf(z); VO.pitch = 1; VO.send = z.inside || z.state === 'hunt' ? undefined : AMBIENCE.yardSend;
    a.vocal(z.typeName, kind, z.head.x, z.head.y, z.head.z, VO);
  }
  function step(z, foot, hand) {
    const a = ctx.audio; if (!a || z.dist > VOX.stepRange) return;
    if (hand) { const b = (foot ? B.HAND_R : B.HAND_L) * 3; FP[0] = z.pose.wp[b]; FP[1] = 0; FP[2] = z.pose.wp[b + 2]; } else footPoint(z.rig, z.pose, foot, 2, FP, 0);
    const surf = z.crawling ? VOX.crawlStep : z.inside || z.state === 'hunt' ? ctx.settings.floor : VOX.outsideStep;
    SO.gain = VOX.gain.step * (z.type.scale > 1.1 ? 1.4 : 1); SO.occlusion = occlusionOf(z); SO.send = z.inside || z.state === 'hunt' ? undefined : AMBIENCE.yardSend;
    a.step(surf, FP[0], FP[1], FP[2], SO);
  }

  // ================================================================================================ update
  function update(dt) {
    const G = ctx.G, R = ctx.R, hp = ctx.headPos, q = ctx.quality, imp = ctx.fx.impacts, D = DIFFICULTY[ctx.settings.difficulty] || DIFFICULTY.normal;
    for (const op of R.openings) for (const p of op.planks) p.pull = 0;
    lodN = 0;
    for (let i = 0; i < MAXZ; i++) {
      const z = zombies[i];
      if (z.state === 'dead') continue;
      if (z.state === 'dying') { updateDying(z, dt); continue; }
      const T = z.type;
      z.flash = Math.max(0, z.flash - dt * 6); z.slow = Math.max(0, z.slow - dt); z.meleeCd = Math.max(0, z.meleeCd - dt); z.stagT = Math.max(0, z.stagT - dt); z.painT -= dt;
      if (z.burn > 0) {
        z.burn -= dt; hurt(z, 26 * dt, BURN_OPTS);
        if (Math.random() < dt * 16) ctx.fx.glow.emit(z.chestB.x + (Math.random() - 0.5) * 0.3, z.chestB.y - 0.5 + Math.random() * 0.8, z.chestB.z + (Math.random() - 0.5) * 0.3, 0, 1, 0, 2.2, 0.9, 0.2, 0.4, -0.5);
        if (Math.random() < dt * 3) ctx.fx.embers(z.chestB.x, z.chestB.y - 0.3, z.chestB.z, 0.25, 2);
        if (!alive(z)) continue;
      }
      if (z.frozen > 0) z.frozen -= dt; else z.chill = Math.max(0, z.chill - dt * 0.25);
      if (z.fuse > 0) {
        const before = z.fuse; z.fuse -= dt;
        if (Math.floor(before * 5) !== Math.floor(z.fuse * 5) && ctx.fn.fuseTick) ctx.fn.fuseTick(z.chestB);
        if (z.fuse <= 0) { ctx.fn.explode(z.chestB, 2.0, z.fuseDmg, 0xffa040, z.lastHand); if (!alive(z)) continue; }
      }
      const stopped = z.frozen > 0 || z.hold, spd = stopped ? 0 : z.speed * (z.slow > 0 ? 0.3 : 1) * (1 - z.chill * 0.6) * (z.stagT > 0 ? 0 : 1);
      const op = z.op;
      { const ex = hp.x - z.pos.x, ez = hp.z - z.pos.z; z.dist = Math.sqrt(ex * ex + ez * ez); }
      if (z.state === 'approach' || z.state === 'bash' || z.state === 'enter') aiOutside(z, op, spd, dt, stopped);
      else aiHunt(z, spd, dt, stopped);
      if (z.crawling) bloodTrail(z);
      // ---- animation (distance LOD) + events
      z.animAcc += dt;
      const near = z.dist < q.animLodNear;
      z.lod = near ? 0 : z.dist > ANIM_LOD.lod2Dist ? 2 : 1;
      lodAdd(i, z.dist);
      const nearWall = z.state === 'approach' && z.depth < z.stopDepth + AI.wallAnimBand; // the wall clamp needs every frame
      if (near || z.animAcc >= 1 / q.animLodFarHz || z.state === 'enter' || nearWall) {
        const adt = Math.min(z.animAcc, 0.25); z.animAcc = 0; z.animDt = adt;
        fillInput(z); animate(z.anim, z.rig, z.pose, inp, adt);
        if (z.climbing) { z.pos.x = z.anim.rootX; z.pos.z = z.anim.rootZ; z.depth = -((z.pos.x - op.pos.x) * op.n.x + (z.pos.z - op.pos.z) * op.n.z); }
        // nothing of a zombie crosses the wall plane while boards remain (or before it is through the opening)
        if (op && (z.state === 'approach' || z.state === 'bash')) {
          const ex = wallExcess(z);
          if (ex > 0) { z.pose.pos[0] -= op.n.x * ex; z.pose.pos[2] -= op.n.z * ex; SK.fk(z.rig, z.pose); z.depth += ex; z.stopDepth = Math.max(z.stopDepth, z.depth); z.pos.x -= op.n.x * ex; z.pos.z -= op.n.z * ex; }
        }
        skinRow(i, z.rig, z.pose, z.scale, z.shape); updatePoints(z); z.skX = z.pos.x; z.skZ = z.pos.z;
        const ev = z.anim.events;
        if (ev) handleEvents(z, ev, T, D);
        if (z.anim.strikeActive && !z.struck) tryStrike(z, T, D);
        if (!alive(z)) continue;
      } else carryPose(z);
      if (z.state === 'bash' && z.plank && !z.crawling && z.frozen <= 0) { // the gripped board bends out with the wrench
        const u = z.anim.bashT / BASH.cycle, pull = sstep(BASH.grab, BASH.wrench, u) * (1 - sstep(BASH.wrench, BASH.release + 0.05, u));
        if (pull * BASH.wrenchDist * 0.55 > z.plank.pull) z.plank.pull = pull * BASH.wrenchDist * 0.55;
      }
      // ---- look: yard fog, burning / frozen tint, idle vocals
      horde.setParam(i, 3, fogQ(z.fog)); // quantized: a re-upload only every 2 % of fog, not every frame of a walk
      applyTint(z);
      if ((z.voiceT -= dt) <= 0) {
        z.voiceT = rnd(VOX.every[0], VOX.every[1]);
        if (!z.headless && z.frozen <= 0) vocal(z, z.state === 'hunt' ? (z.dist < VOX.breathNear ? 'breath' : 'growl') : Math.random() < 0.55 ? 'moan' : 'growl');
      }
    }
    separate(dt); // after the hunters moved (and lunged): pushes apart what this frame brought together
    // a Carpenter that could not board an opening while a zombie was in it finishes the job once it is through
    for (const op of R.openings) if (op.repairPending && !opBusy(op)) { op.repairPending = false; for (const p of op.planks) ctx.fn.repairPlank(p); }
    // boards follow the hands that pull them
    for (const op of R.openings) for (const p of op.planks) { if (p.hp <= 0) continue; const m = p.mesh, h = m.userData.home; m.position.z = h.z - (p.jolt || 0) - p.pull; if (p.jolt) p.jolt = Math.max(0, p.jolt - dt * 0.15); }
    updateCorpses(dt);
    pickLods(lodN);
    updateGibs(dt);
  }
  const BURN_OPTS = { silent: true };
  // crawlers smear blood along the real floor under their hips as they drag themselves in (fx decal 'smear', data TRAIL)
  function bloodTrail(z) {
    if (z.depth > TRAIL.maxDepth || z.fog > TRAIL.maxFog || z.climbing || z.floorY > 0.01) { z.trailOk = false; return; } // not over a window sill
    const wp = z.pose.wp, x = wp[0], zz = wp[2];
    if (!z.trailOk) { z.trailOk = true; z.trX = x; z.trZ = zz; return; }
    const dx = x - z.trX, dz = zz - z.trZ, d2 = dx * dx + dz * dz; if (d2 < TRAIL.step * TRAIL.step) return;
    const d = Math.sqrt(d2), ux = dx / d, uz = dz / d, j = (Math.random() - 0.5) * 2 * TRAIL.lateral;
    ctx.fx.decals.add('smear', (x + z.trX) * 0.5 - uz * j, 0, (zz + z.trZ) * 0.5 + ux * j, 0, 1, 0, rnd(TRAIL.size[0], TRAIL.size[1]) * z.scale, -ux, 0, -uz, rnd(TRAIL.alpha[0], TRAIL.alpha[1]));
    z.trX = x; z.trZ = zz;
  }

  function blocked(z, op, gapMul) {
    for (let k = 0; k < MAXZ; k++) {
      const o = zombies[k];
      if (o === z || o.op !== op || !alive(o) || (o.state !== 'approach' && o.state !== 'bash' && o.state !== 'enter')) continue;
      if (o.depth < z.depth && z.depth - o.depth < AI.queueGap * gapMul * Math.max(z.scale, o.scale) * (o.crawling ? 1.6 : 1) && Math.abs(o.lat - z.lat) < AI.queueLat * Math.max(z.scale, o.scale)) return o;
    }
    return null;
  }
  function aiOutside(z, op, spd, dt, stopped) {
    let planks = 0; for (const p of op.planks) if (p.hp > 0) planks++;
    let target = spd;
    if (z.state === 'approach') {
      const b = blocked(z, op, 1);
      if (b) { // wait, and shuffle sideways looking for room at the opening
        target = 0; const room = Math.max(0, op.w / 2 - 0.25);
        if (!stopped && room > 0.05) { const dir = z.lat >= b.lat ? 1 : -1; z.lat = clamp(z.lat + dir * AI.sidestep * dt, -room, room); }
      }
      z.cur += (target - z.cur) * Math.min(1, dt * AI.speedRamp);
      z.depth -= z.cur * dt;
      if (z.depth <= z.stopDepth) { z.depth = z.stopDepth; z.cur = 0; z.state = planks ? 'bash' : 'enter'; }
    } else if (z.state === 'bash') {
      z.cur = 0;
      if (!planks) z.state = 'enter';
      else if (z.crawling) { // crawlers claw at the boards on a timer
        if (!stopped && (z.clawT -= dt) <= 0) { z.clawT = AI.crawlerClaw * (0.85 + Math.random() * 0.3); let low = null; for (const p of op.planks) if (p.hp > 0 && (!low || p.mesh.position.y < low.mesh.position.y)) low = p; if (low) ctx.fn.hitPlank(op, low, z.type.plank); }
      } else if (!z.plank || z.plank.hp <= 0) z.plank = pickPlank(z, op);
    } else { // enter
      if (planks && !entering(z)) { // boards went back up before any of it crossed the wall plane: tear them down again
        z.state = 'bash'; z.cur = 0; z.stopDepth = Math.max(z.stopDepth, z.depth); z.plank = null;
        if (op.climber === z) op.climber = null;
        z.pos.set(op.pos.x + op.right.x * z.lat - op.n.x * z.depth, 0, op.pos.z + op.right.z * z.lat - op.n.z * z.depth);
        z.yaw = Math.atan2(op.n.x, op.n.z); return;
      }
      const sill = op.y0 > 0.3 && !z.crawling;
      if (!sill) {
        z.lat *= 1 - Math.min(1, dt * 3);
        if (op.y0 > 0.05) { // a crawler hauls itself over the window sill: its ground rises to the sill while it passes the wall
          const want = z.depth < AI.sillPassOut * z.scale && z.depth > -AI.sillPassIn * z.scale ? op.y0 : 0;
          z.floorY += clamp(want - z.floorY, -AI.sillClimbRate * dt, AI.sillClimbRate * dt);
        }
        const b = blocked(z, op, 0.9);
        target = b || stopped ? 0 : Math.max(AI.enterSpeedMin, spd);
        z.cur += (target - z.cur) * Math.min(1, dt * AI.speedRamp);
        z.depth -= z.cur * dt;
        if (z.depth <= AI.enterTo * z.scale && z.floorY <= 0.001) { z.state = 'hunt'; z.inside = true; z.floorY = 0; }
      } else if (!z.climbing) {
        const start = AI.sillBack + CLIMB.standOff * z.scale;
        const busy = op.climber && op.climber !== z && op.climber.state === 'enter' && op.climber.climbing;
        z.lat *= 1 - Math.min(1, dt * 2.5);
        target = busy || stopped ? 0 : Math.max(0.35, spd * 0.6);
        z.cur += (target - z.cur) * Math.min(1, dt * AI.speedRamp);
        if (z.depth > start + 0.02) z.depth = Math.max(start, z.depth - z.cur * dt);
        else if (!busy && !stopped && Math.abs(z.lat) < 0.08) {
          z.climbing = true; z.climb = 0; op.climber = z; z.cur = 0;
          z.climbDur = (AI.climbTime + AI.climbPerMetre * op.y0) / clamp(z.speed / 0.72, 0.75, 1.6);
          if (Math.random() < 0.6) vocal(z, 'attack');
        }
      } else {
        if (!stopped) z.climb = Math.min(1, z.climb + dt / z.climbDur);
        if (z.climb >= 1 && z.anim.climbP >= 1) {
          z.climbing = false; op.climber = null; z.state = 'hunt'; z.inside = true;
          z.pos.x = z.anim.rootX; z.pos.z = z.anim.rootZ; z.depth = -1; z.cur = 0;
        }
      }
    }
    if (!z.climbing) z.pos.set(op.pos.x + op.right.x * z.lat - op.n.x * z.depth, 0, op.pos.z + op.right.z * z.lat - op.n.z * z.depth);
    z.yaw = Math.atan2(op.n.x, op.n.z);
    z.fog = fogAt(z.depth);
    if (z.depth < 0) z.inside = true;
  }
  function pickPlank(z, op) { // the remaining board nearest chest height (a crawler takes the lowest)
    let best = null, bd = Infinity; const want = 1.1 * z.scale;
    for (const p of op.planks) { if (p.hp <= 0) continue; const d = Math.abs(p.mesh.userData.home.y - want); if (d < bd) { bd = d; best = p; } }
    return best;
  }
  function aiHunt(z, spd, dt, stopped) {
    const hp = ctx.headPos, dx = hp.x - z.pos.x, dz = hp.z - z.pos.z, dist = Math.sqrt(dx * dx + dz * dz) || 1e-3;
    const A = ATTACKS[z.anim.attackPhase ? attackName(z) : z.attack] || ATTACKS.swipe, engage = A.reach * z.scale * AI.reachPad + AI.playerRadius + (z.crawling ? 0.35 * z.scale : 0);
    if (!stopped) z.yaw = Math.atan2(dx, dz);
    const busy = z.anim.attackPhase !== 0;
    if (z.attacking) { if (dist > engage * 1.3 && !busy) z.attacking = false; }
    else if (dist <= engage && !stopped && z.stagT <= 0) z.attacking = true;
    let target = 0;
    if (!z.attacking) target = dist > engage * 0.9 ? spd : 0;
    if (!z.attacking && target > 0 && !stopped) { // the ring at the player is full in front of it: wait, edging round
      const side = huntBlocked(z, dx / dist, dz / dist, dist);
      if (side) { target = 0; z.pos.x += (dz / dist) * side * AI.sidestep * dt; z.pos.z -= (dx / dist) * side * AI.sidestep * dt; }
    }
    else if (z.anim.attackPhase === 1 && dist > engage * 0.7) target = spd * AI.attackChase;
    z.cur += (target - z.cur) * Math.min(1, dt * AI.speedRamp);
    const step = Math.min(z.cur * dt, Math.max(0, dist - engage * 0.6));
    z.pos.x += (dx / dist) * step; z.pos.z += (dz / dist) * step;
    keepInRoom(z.pos, AI.roomMargin * z.scale);
    z.fog = 0; z.depth = -1;
  }
  function attackName(z) { const k = z.anim.attackKind; return k === 1 ? 'lunge' : k === 2 ? 'grab' : k === 3 ? 'bite' : 'swipe'; }
  function keepInRoom(p, margin) {
    const walls = ctx.R.walls;
    for (let k = 0; k < walls.length; k++) {
      const w = walls[k], d = (p.x - w.c.x) * w.n.x + (p.z - w.c.z) * w.n.z;
      if (d < margin && d > -0.5) { const u = (p.x - w.c.x) * w.right.x + (p.z - w.c.z) * w.right.z; if (Math.abs(u) < w.w / 2 + 0.3) { p.x += w.n.x * (margin - d); p.z += w.n.z * (margin - d); } }
    }
  }
  // another hunter ahead (nearer the player, within body spacing, in the way): 0, else the side to edge round to (+-1)
  function huntBlocked(z, ux, uz, dist) {
    const wa = z.pose.wp, ax = (wa[0] + wa[6]) * 0.5, az = (wa[2] + wa[8]) * 0.5;
    for (let k = 0; k < MAXZ; k++) {
      const o = zombies[k]; if (o === z || o.state !== 'hunt' || o.dist >= dist) continue;
      const wb = o.pose.wp, ox = (wb[0] + wb[6]) * 0.5 - ax, oz = (wb[2] + wb[8]) * 0.5 - az;
      const min = (z.crawling || o.crawling ? AI.crawlSeparation : AI.separation) * 0.5 * (z.scale + o.scale);
      const along = ox * ux + oz * uz, perp = ox * uz - oz * ux;
      if (along > 0 && along < min * 1.15 && Math.abs(perp) < min * 0.8) return perp > 0 ? -1 : 1;
    }
    return 0;
  }
  // crowd: hunters keep their body centres (pelvis..chest, with any lunge) apart; crawlers are long. Lanes queue.
  function separate(dt) {
    for (let i = 0; i < MAXZ; i++) {
      const a = zombies[i]; if (a.state !== 'hunt') continue;
      const wa = a.pose.wp, ax = (wa[0] + wa[6]) * 0.5, az = (wa[2] + wa[8]) * 0.5;
      for (let j = i + 1; j < MAXZ; j++) {
        const b = zombies[j]; if (b.state !== 'hunt') continue;
        const wb = b.pose.wp, bx = (wb[0] + wb[6]) * 0.5, bz = (wb[2] + wb[8]) * 0.5;
        const dx = bx - ax, dz = bz - az, d2 = dx * dx + dz * dz, min = (a.crawling || b.crawling ? AI.crawlSeparation : AI.separation) * 0.5 * (a.scale + b.scale);
        if (d2 < min * min) {
          const d = Math.sqrt(d2) || 1e-3, push = Math.min((min - d) * 0.5, dt * AI.separationSpeed), ux = d2 > 1e-8 ? dx / d : 1, uz = d2 > 1e-8 ? dz / d : 0;
          a.pos.x -= ux * push; a.pos.z -= uz * push; b.pos.x += ux * push; b.pos.z += uz * push;
        }
      }
    }
    for (let i = 0; i < MAXZ; i++) { const a = zombies[i]; if (a.state === 'hunt') keepInRoom(a.pos, AI.roomMargin * a.scale); }
  }
  function handleEvents(z, ev, T) {
    if (ev & EV.WINDUP) { z.struck = false; if (Math.random() < 0.85) vocal(z, 'attack'); }
    if (ev & EV.ATTACK_END) z.attack = z.ds.severed & (SEV.ARM_L | SEV.FOREARM_L) && z.ds.severed & (SEV.ARM_R | SEV.FOREARM_R) ? 'bite' : pickWeighted(ZOMBIE_ATTACKS[z.typeName] || ZOMBIE_ATTACKS.walker) || 'swipe';
    if ((ev & EV.WRENCH) && z.state === 'bash' && z.plank && z.plank.hp > 0) {
      ctx.fn.hitPlank(z.op, z.plank, T.plank); if (Math.random() < 0.3) vocal(z, 'growl');
      if (z.plank.hp <= 0) z.plank = null;
    }
    if (z.dist < VOX.stepRange) {
      if (z.crawling) { if (ev & EV.HAND_L) step(z, 0, true); if (ev & EV.HAND_R) step(z, 1, true); }
      else { if (ev & EV.FOOT_L) step(z, 0, false); if (ev & EV.FOOT_R) step(z, 1, false); }
    }
  }
  // the strike lands only if the striking hand (or the head, biting) actually reaches the player's body
  function tryStrike(z, T, D) {
    if (z.state !== 'hunt') return;
    const hp = ctx.headPos, wp = z.pose.wp, top = hp.y, bot = Math.min(top, 0.15);
    let best = Infinity;
    for (const p of STRIKE_POINTS) {
      if (z.pose.ws[p === 18 ? 8 : p === 19 ? 11 : 4] === 0) continue;
      const x = wp[p * 3], y = wp[p * 3 + 1], zz = wp[p * 3 + 2], cy = clamp(y, bot, top), ex = x - hp.x, ey = y - cy, ez = zz - hp.z, d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (d < best) best = d;
    }
    if (best <= AI.playerRadius + AI.strikeRadius) {
      z.struck = true;
      ctx.fn.hurtPlayer(T.dmg * D.dmg, z.chestB);
    }
  }
  const STRIKE_POINTS = [18, 19, 22];

  // ================================================================================================ hits
  const hitRecs = []; for (let k = 0; k < MAXZ; k++) hitRecs.push({ z: null, t: 0, head: false, zone: -1, bone: -1, px: 0, py: 0, pz: 0 });
  const hits = [];
  function ray(o, d, range, fat = 0) {
    hits.length = 0;
    RAY[0] = o.x; RAY[1] = o.y; RAY[2] = o.z; RAY[3] = d.x; RAY[4] = d.y; RAY[5] = d.z;
    for (let i = 0; i < MAXZ; i++) {
      const z = zombies[i]; if (!alive(z)) continue;
      const wp = z.pose.wp, s = z.scale, Rb = (z.crawling ? 1.6 : 1.35) * s + fat;
      const ex = wp[3] - o.x, ey = wp[4] - o.y, ez = wp[5] - o.z, along = ex * d.x + ey * d.y + ez * d.z;
      if (along < -Rb || along > range + Rb || ex * ex + ey * ey + ez * ez - along * along > Rb * Rb) continue;
      let t = -1, zone = -1, bone = -1;
      if (SK.rayZonesV(z.rig, z.pose, RAY, 0, range, SKHIT)) { t = SKHIT.t; zone = SKHIT.zone; bone = SKHIT.bone; }
      if (t < 0 && (fat > 0 || z.girth > 1.1)) { // near misses: projectiles / chain lightning are fat; fat variants have a thicker belly
        const r = 0.16 * s * z.girth + fat, tt = segRay(o, d, wp[0], wp[1], wp[2], wp[6], wp[7], wp[8], r);
        if (tt >= 0 && tt < range) { t = tt; zone = 1; bone = 1; }
        if (!z.headless && fat > 0) { const hr = 0.115 * s + fat, th = segRay(o, d, wp[12], wp[13], wp[14], wp[66], wp[67], wp[68], hr); if (th >= 0 && th < range && (t < 0 || th < t)) { t = th; zone = 0; bone = 4; } }
      }
      if (t < 0) continue;
      const h = hitRecs[hits.length]; h.z = z; h.t = t; h.zone = zone; h.bone = bone; h.head = zone === 0;
      h.px = o.x + d.x * t; h.py = o.y + d.y * t; h.pz = o.z + d.z * t;
      let k = hits.length; hits.push(h);
      while (k > 0 && hits[k - 1].t > h.t) { hits[k] = hits[k - 1]; k--; } hits[k] = h;
    }
    return hits;
  }
  // ray vs capsule (a..b, radius r): entry distance or -1 (0 when the origin is inside)
  function segRay(o, d, ax, ay, az, bx, by, bz, r) {
    const vx = bx - ax, vy = by - ay, vz = bz - az, wx = o.x - ax, wy = o.y - ay, wz = o.z - az;
    const Bq = d.x * vx + d.y * vy + d.z * vz, C = vx * vx + vy * vy + vz * vz, Dd = d.x * wx + d.y * wy + d.z * wz, E = vx * wx + vy * wy + vz * wz, den = C - Bq * Bq;
    let t = den < 1e-8 ? 0 : clamp((E - Bq * Dd) / den, 0, 1), s = Bq * t - Dd;
    if (s < 0) { s = 0; t = clamp(E / C, 0, 1); }
    const px = wx + d.x * s - vx * t, py = wy + d.y * s - vy * t, pz = wz + d.z * s - vz * t, d2 = px * px + py * py + pz * pz;
    if (d2 > r * r) return -1;
    return Math.max(0, s - Math.sqrt(r * r - d2));
  }
  // melee: blade segment vs hit zones -> zone (-1 none); point / bone in bladeInfo
  const bladeInfo = { zone: -1, bone: -1, px: 0, py: 0, pz: 0 };
  function bladeHit(z, a, b) {
    _dir.copy(b).sub(a); const len = _dir.length(); if (len < 1e-4) return -1; _dir.multiplyScalar(1 / len);
    RAY[0] = a.x; RAY[1] = a.y; RAY[2] = a.z; RAY[3] = _dir.x; RAY[4] = _dir.y; RAY[5] = _dir.z;
    if (!SK.rayZonesV(z.rig, z.pose, RAY, 0, len, SKHIT)) return -1;
    bladeInfo.zone = SKHIT.zone; bladeInfo.bone = SKHIT.bone; bladeInfo.px = SKHIT.point[0]; bladeInfo.py = SKHIT.point[1]; bladeInfo.pz = SKHIT.point[2];
    return SKHIT.zone;
  }

  // ================================================================================================ damage
  // opts: { head, zone, bone, point, dir, power, kind ('bullet'|'melee'|'explosive'), scaled (multiplier already applied),
  //         blast (centre, with radius), hand, melee, silent, noPoints, nuke }
  let reactFrame = -1;
  function hurt(z, amount, o) {
    if (!alive(z)) return;
    const G = ctx.G, time = ctx.time;
    const zone = typeof o.zone === 'number' ? o.zone : o.head ? 0 : -1, kind = o.kind || (o.melee ? 'melee' : o.blast ? 'explosive' : 'bullet');
    if (zone >= 0 && !o.scaled && kind === 'bullet') amount *= HIT_ZONES[ZONE_NAME[zone]];
    if (z.frozen > 0) amount *= 4;
    if (G.insta > time.game && !o.silent) amount = 1e6;
    z.hp -= amount; if (o.hand) z.lastHand = o.hand;
    const lethal = z.hp <= 0, head = zone === 0 || !!o.head;
    if (!o.silent) {
      z.flash = 1; z.slow = Math.max(z.slow, 0.2);
      const p = o.point || o.blast;
      if (p) {
        if (o.dir) _dir.copy(o.dir).normalize(); else if (o.blast) _dir.copy(z.chestB).sub(o.blast).normalize(); else _dir.copy(p).sub(ctx.headPos).normalize();
        const power = o.power || clamp(amount / AI.hitPowerDiv, 0.15, 3);
        let res = 0;
        if (o.blast) res = registerBlast(z.ds, z.rig, z.pose, o.blast.x, o.blast.y, o.blast.z, o.radius || 2, amount, power);
        else {
          let bone = typeof o.bone === 'number' && o.bone >= 0 ? o.bone : head ? B.HEAD : B.CHEST;
          if (z.pose.ws[bone] === 0) bone = B.CHEST;
          res = registerHit(z.ds, z.rig, z.pose, bone, zone >= 0 ? zone : 1, p.x, p.y, p.z, _dir.x, _dir.y, _dir.z, amount, power, lethal, kind);
        }
        applyHitResult(z, res);
        const frame = ctx.renderer ? ctx.renderer.info.render.frame : 0;
        const react = z.reactF === frame ? AI.reactRepeat : 1; z.reactF = frame;
        if (!lethal) {
          hitReact(z.anim, zone >= 0 ? zone : 1, _dir.x, _dir.y, _dir.z, power * react, p.x, p.y, p.z);
          if (power * react >= REACT.staggerPower && z.state === 'hunt') z.stagT = AI.staggerPause;
        }
        if (o.point) fleshHit(o.point, _dir, amount, head, z);
      }
      if (!lethal && z.painT <= 0 && Math.random() < VOX.painChance && !z.headless) { z.painT = VOX.painGap; vocal(z, 'pain'); }
      if (!lethal && !o.noPoints) ctx.fn.award(POINTS.hit);
    }
    if (lethal) kill(z, o, head); // the caller's options object is never written (it may be reused)
  }
  function applyHitResult(z, res) {
    const ds = z.ds;
    if (res & (HIT.WOUND | HIT.SEVER | HIT.HEAD_POP | HIT.CRATER)) applyWounds(z);
    else horde.setParam(z.i, 1, Math.min(1, z.look.blood + ds.blood * AI.bloodGain));
    if (ds.nGibs) spawnGibs(z);
    z.severed = ds.severed;
    if (res & HIT.HEAD_POP) z.headless = true;
    if (res & HIT.CRAWL) {
      z.crawling = true; z.speed = Math.min(z.speed, LOCOMOTION.legless.speed); z.stopDepth = Math.max(z.stopDepth, AI.crawlDepth * z.scale);
      if (z.climbing) { z.climbing = false; if (z.op && z.op.climber === z) z.op.climber = null; }
      z.attacking = false;
    }
  }
  const _fd = new THREE.Vector3(), _fp = new THREE.Vector3();
  function fleshHit(p, dir, amount, head, z) {
    const imp = ctx.fx.impacts, R = ctx.R;
    _fd.copy(dir);
    const power = clamp(amount / FX_GAME.fleshPowerDiv, 0.4, 3) * (head ? 1.4 : 1);
    imp.impact('flesh', p.x, p.y, p.z, -_fd.x, -_fd.y, -_fd.z, _fd.x, _fd.y, _fd.z, power);
    if (ctx.audio) ctx.audio.impact(head ? 'headshot' : 'flesh', p.x, p.y, p.z, IMP_OPTS);
    if (z && z.fog < 0.2 && Math.random() < FX_GAME.wallSprayChance) {
      _fp.copy(p); const t = ctx.fn.wallHit(_fp, _fd, FX_GAME.wallSprayReach);
      if (t < Infinity) imp.wallSpray(R.hit.p.x, R.hit.p.y, R.hit.p.z, R.hit.n.x, R.hit.n.y, R.hit.n.z, _fd.x, _fd.y, _fd.z, 0);
    }
  }
  const IMP_OPTS = { gain: AUDIO_GAME.impactGain };

  function kill(z, o, headHit = false) {
    const G = ctx.G, fx = ctx.fx, frozen = z.frozen > 0;
    z.state = 'dying'; z.dieT = 0; z.splat = false; aliveCount--; G.kills++;
    const head = headHit || !!o.head; if (head) G.heads++;
    if (!o.noPoints) ctx.fn.award(o.melee ? POINTS.melee : head ? POINTS.head : POINTS.kill, z.head);
    if (!z.headless && !frozen) vocal(z, 'death');
    if (head && !z.headless) fx.impacts.bloodSpray(z.head.x, z.head.y + 0.05, z.head.z, 0, 1, 0, 1.6);
    if (head && ctx.audio) ctx.audio.impact('gore', z.head.x, z.head.y, z.head.z);
    if (z.op && z.op.climber === z) z.op.climber = null;
    z.climbing = false; z.attacking = false;
    // kill options copied out (the caller's object may be reused)
    KO.head = head; KO.melee = !!o.melee; KO.noPoints = !!o.noPoints; KO.nuke = !!o.nuke; KO.hand = o.hand || null;
    KO.point = o.point ? KPOINT.copy(o.point) : null; KO.dir = o.dir ? KDIR.copy(o.dir) : null; KO.power = o.power || 0; KO.blast = o.blast ? KBLAST.copy(o.blast) : null; KO.radius = o.radius || 0;
    if (frozen) { // shatters: ice shards and a few chunks, no body
      fx.glow.burst(z.chestB, 30, 3.5, 0.6, 0.9, 1, 0.7, 6, 1);
      for (let k = 0; k < 4; k++) fx.debris.spawn('glass', z.chestB.x, z.chestB.y, z.chestB.z, (Math.random() - 0.5) * 3, Math.random() * 2, (Math.random() - 0.5) * 3, 2.5);
      for (let k = 0; k < 3; k++) { const t = GIB.SKULL_A + k; addGib(z, k === 2 ? GIB.MEAT : t, z.chestB.x, z.chestB.y, z.chestB.z, (Math.random() - 0.5) * 3, 1 + Math.random() * 2, (Math.random() - 0.5) * 3); }
      if (ctx.audio) ctx.audio.impact('metal', z.chestB.x, z.chestB.y, z.chestB.z, SHATTER_OPTS);
      horde.setVisible(z.i, false); z.dieT = AI.dyingTime - 0.2;
    } else startCorpse(z, KO);
    if (!o.nuke) {
      if (z.type.boom) { const p = ctx.fn.explode(z.chestB, 1.9, 280, 0xb6ff3a, null); if (p.distanceTo(ctx.headPos) < 1.9) ctx.fn.hurtPlayer(16 * DIFFICULTY[ctx.settings.difficulty].dmg, p); }
      ctx.fn.maybeDrop(z);
    }
    ctx.emit('zombieKilled', z, KO);
  }
  const SHATTER_OPTS = { pitch: 1.7, gain: 0.6 };

  // ================================================================================================ corpses
  function ragdollCap(cm, other) { // share quality.ragdolls between the two managers: mark the excess free ragdolls busy
    const allow = Math.max(0, ctx.quality.ragdolls - other.activeRagdolls - cm.activeRagdolls);
    let free = 0;
    for (let k = 0; k < cm.rdUsed.length; k++) if (!cm.rdUsed[k]) { if (free >= allow) cm.rdUsed[k] = 2; else free++; }
  }
  function ragdollUncap(cm) { for (let k = 0; k < cm.rdUsed.length; k++) if (cm.rdUsed[k] === 2) cm.rdUsed[k] = 0; }
  function corpseCount() { let n = 0; for (let k = 0; k < MAX_CORPSE_ROWS; k++) if (!rowFree[k]) n++; return n; }
  function startCorpse(z, o) {
    // outside or inside the room? (the chest's side of its opening's wall plane)
    let inside = z.state === 'hunt' || z.inside;
    if (z.op) inside = (z.chestB.x - z.op.pos.x) * z.op.n.x + (z.chestB.z - z.op.pos.z) * z.op.n.z > 0;
    const cm = inside ? cmIn : cmOut, other = inside ? cmOut : cmIn, rows = inside ? rowIn : rowOut;
    // keep the corpse count within the quality tier: the oldest settled body starts sinking early; past the cap it goes
    if (corpseCount() >= ctx.quality.corpses - 1) sinkOldest();
    while (corpseCount() >= ctx.quality.corpses) { if (!retireOldest()) break; }
    const p = o.point || o.blast || z.chestB;
    if (o.dir) _dir.copy(o.dir); else if (o.blast) _dir.copy(z.chestB).sub(o.blast); else _dir.set(z.chestB.x - ctx.headPos.x, 0.1, z.chestB.z - ctx.headPos.z);
    _dir.normalize();
    const power = o.power || 0.45;
    scaleMask(z.ds.severed, z.pose.s); SK.fk(z.rig, z.pose); // a lethal hit's severed parts go with the body
    if (forceRagdoll) forceRagdoll = false; else ragdollCap(cm, other); // debug: this one death gets a ragdoll whatever the tier's cap
    const c = corpseStart(cm, z.rig, z.pose, Math.max(1 / 90, z.animDt), p.x, p.y, p.z, _dir.x, _dir.y, _dir.z, power, z, !!o.blast);
    ragdollUncap(cm);
    if (rows[c] >= 0) { freeRow(rows[c]); rows[c] = -1; } // recycled slot
    let r = -1; for (let k = 0; k < MAX_CORPSE_ROWS; k++) if (rowFree[k]) { r = k; break; }
    if (r < 0) { corpseRelease(cm, c); horde.setVisible(z.i, false); return; }
    rowFree[r] = 0; rows[c] = r; rowScale[r] = z.scale; rowShape[r] = z.shape; rowOwner[r] = z;
    const row = MAXZ + r;
    copyRow(row, z.i); horde.setEye(row, 0, z.look.eye); horde.setParam(row, 3, z.fog);
    horde.setLod(row, horde.rowLod[z.i]); horde.setVisible(row, true); // the body it died with
    skinRow(row, z.rig, cm.slots[c].pose, z.scale, z.shape); cm.slots[c].dirty = false;
    horde.setVisible(z.i, false);
    z.cm = cm; z.corpse = c;
  }
  function sinkOldest() {
    let bs = null, bb = Infinity;
    for (const cm of CMS) for (const s of cm.slots) if (s.active && s.phase === CPHASE.REST && s.born < bb) { bb = s.born; bs = s; }
    if (bs) { bs.phase = CPHASE.SINK; bs.t = 0; }
  }
  function freeRow(r) { horde.setVisible(MAXZ + r, false); rowFree[r] = 1; rowOwner[r] = null; }
  function retireOldest() {
    let best = -1, bc = null, bb = Infinity;
    for (const cm of CMS) for (let c = 0; c < cm.slots.length; c++) { const s = cm.slots[c]; if (!s.active) continue; const score = s.born - (s.phase === CPHASE.SINK ? 1e6 : s.phase === CPHASE.REST ? 1e3 : 0); if (score < bb) { bb = score; best = c; bc = cm; } }
    if (!bc) return false;
    const rows = bc === cmIn ? rowIn : rowOut;
    corpseRelease(bc, best); if (rows[best] >= 0) { freeRow(rows[best]); rows[best] = -1; }
    return true;
  }
  function updateCorpses(dt) {
    for (const cm of CMS) {
      const rows = cm === cmIn ? rowIn : rowOut, walls = cm === cmIn ? wallsIn : wallsOut, nw = cm === cmIn ? nIn : nOut;
      const nr = corpseUpdate(cm, dt, AI.corpseWalls ? walls : null, AI.corpseWalls ? nw : 0);
      for (let k = 0; k < nr; k++) { const c = cm.released[k]; if (rows[c] >= 0) { freeRow(rows[c]); rows[c] = -1; } }
      const hp = ctx.headPos;
      for (let c = 0; c < cm.slots.length; c++) {
        const s = cm.slots[c]; if (!s.active || rows[c] < 0) continue;
        const r = rows[c], wp = s.pose.wp, dx = wp[0] - hp.x, dz = wp[2] - hp.z;
        lodAdd(MAXZ + r, Math.sqrt(dx * dx + dz * dz)); // the player walks up to a body killed far away
        if (!s.dirty) continue;
        skinRow(MAXZ + r, s.rig, s.pose, rowScale[r], rowShape[r]); s.dirty = false;
      }
    }
  }
  function updateDying(z, dt) {
    z.dieT += dt;
    const cm = z.cm, s = cm && z.corpse >= 0 ? cm.slots[z.corpse] : null, imp = ctx.fx.impacts;
    if (s && s.active && s.tag === z) {
      const wp = s.pose.wp;
      if (z.headless && z.dieT < 1.6) imp.bleed(wp[9], wp[10], wp[11], 3, dt);
      if (!z.splat && z.fog < 0.2 && (s.phase === CPHASE.REST || z.dieT > 1.4)) { z.splat = true; imp.pool((wp[0] + wp[6]) * 0.5, 0, (wp[2] + wp[8]) * 0.5, 0.5 + Math.random() * 0.35); }
    }
    if (z.dieT > AI.dyingTime) { z.state = 'dead'; z.cm = null; z.corpse = -1; horde.setVisible(z.i, false); }
  }

  // ================================================================================================ gibs
  function spawnGibs(z) {
    const ds = z.ds, imp = ctx.fx.impacts;
    let skull = 0;
    for (let k = 0; k < ds.nGibs; k++) {
      const g = ds.gibs[k];
      if (g.kind === 'mist') { imp.bloodSpray(g.x, g.y, g.z, g.vx, g.vy + 0.5, g.vz, 3); if (ctx.audio) ctx.audio.impact('gore', g.x, g.y, g.z); continue; }
      let type;
      if (g.kind === 'head') type = skull < 3 ? GIB.SKULL_A + skull++ : GIB.MEAT;
      else if (g.kind === 'shin') type = g.bone === B.SHIN_L ? GIB.LOWER_LEG_L : GIB.LOWER_LEG_R;
      else type = g.bone === B.FORE_ARM_L || g.bone === B.UPPER_ARM_L ? GIB.FOREARM_L : GIB.FOREARM_R;
      addGib(z, type, g.x, g.y, g.z, g.vx, g.vy, g.vz);
      if (g.kind !== 'head') { imp.bloodSpray(g.x, g.y, g.z, g.vx * 0.3, 0.6, g.vz * 0.3, 1.8); if (ctx.audio) ctx.audio.impact('gore', g.x, g.y, g.z); }
    }
  }
  function addGib(z, type, x, y, zz, vx, vy, vz) {
    const cap = Math.max(1, Math.min(GIB_ROWS, ctx.quality.gibs));
    const k = gibHead % cap; gibHead = (gibHead + 1) % cap; const g = gibPool[k];
    // start transform: the zombie's current skin matrix of the gib's source bone (the gib is authored in bind space)
    const info = GIB_INFO[type], off = horde.boneOffset(z.i, info.sourceBone);
    for (let c = 0; c < 16; c++) g.M0[c] = horde.boneData[off + c];
    _m.fromArray(g.M0); g.c0.fromArray(info.center).applyMatrix4(_m);
    if (!isFinite(g.c0.x)) g.c0.set(x, y, zz);
    g.c.copy(g.c0); g.v.set(vx, vy, vz); g.q.identity(); g.w.set(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)).multiplyScalar(GIB_PHYS.spin);
    g.type = type; g.age = 0; g.life = GIB_PHYS.life * (0.8 + Math.random() * 0.4); g.r = Math.max(0.03, info.radius * z.scale * 0.45); g.active = true; g.asleep = false; g.bleed = 1.2;
    g.inside = !z.op || (g.c.x - z.op.pos.x) * z.op.n.x + (g.c.z - z.op.pos.z) * z.op.n.z > 0;
    gibs.copyLook(k, horde, z.i); gibs.setParam(k, 3, g.inside ? 0 : z.fog); gibs.setVisible(k, true);
    gibMatrix(g, k, 1);
  }
  function gibMatrix(g, k, scale) {
    // M = T(c) * R(q) * S(scale) * T(-c0) * M0
    _m.makeTranslation(-g.c0.x, -g.c0.y, -g.c0.z).multiply(_m2.fromArray(g.M0));
    _m2.compose(g.c, g.q, _u.set(scale, scale, scale));
    _m.premultiply(_m2);
    gibs.setGib(k, g.type, _m.elements, 0);
  }
  function updateGibs(dt) {
    const P = GIB_PHYS, walls = ctx.R.walls, imp = ctx.fx.impacts;
    for (let k = 0; k < GIB_ROWS; k++) {
      const g = gibPool[k]; if (!g.active) continue;
      g.age += dt;
      if (g.age > g.life + P.fade) { g.active = false; gibs.setVisible(k, false); continue; }
      const fade = g.age > g.life ? 1 - (g.age - g.life) / P.fade : 1;
      if (!g.asleep) {
        g.v.y -= P.gravity * dt; g.c.addScaledVector(g.v, dt);
        _q2.setFromAxisAngle(_w.copy(g.w).normalize(), g.w.length() * dt); if (g.w.lengthSq() > 1e-8) g.q.premultiply(_q2);
        if (g.c.y < g.r) {
          g.c.y = g.r; if (g.v.y < 0) g.v.y = -g.v.y * P.restitution; g.v.x *= P.friction; g.v.z *= P.friction; g.w.multiplyScalar(P.friction);
          if (g.v.lengthSq() < P.sleep * P.sleep && g.w.lengthSq() < 1) g.asleep = true;
        }
        if (g.inside) for (let i = 0; i < walls.length; i++) { const w = walls[i], d = (g.c.x - w.c.x) * w.n.x + (g.c.z - w.c.z) * w.n.z; if (d < g.r && d > -0.3) { g.c.x += w.n.x * (g.r - d); g.c.z += w.n.z * (g.r - d); const vn = g.v.x * w.n.x + g.v.z * w.n.z; if (vn < 0) { g.v.x -= w.n.x * vn * (1 + P.restitution); g.v.z -= w.n.z * vn * (1 + P.restitution); } } }
        if (g.bleed > 0) { g.bleed -= dt; imp.bleed(g.c.x, g.c.y, g.c.z, 2, dt); }
        gibMatrix(g, k, fade);
      } else if (fade < 1) gibMatrix(g, k, fade);
    }
  }

  // ================================================================================================ misc
  function clear() {
    for (let i = 0; i < MAXZ; i++) { const z = zombies[i]; z.state = 'dead'; z.cm = null; z.corpse = -1; z.climbing = false; z.attacking = false; horde.setVisible(i, false); }
    for (const cm of CMS) for (let c = 0; c < cm.slots.length; c++) corpseRelease(cm, c);
    rowIn.fill(-1); rowOut.fill(-1); for (let r = 0; r < MAX_CORPSE_ROWS; r++) freeRow(r);
    for (let k = 0; k < GIB_ROWS; k++) { gibPool[k].active = false; gibs.setVisible(k, false); }
    if (ctx.R) for (const op of ctx.R.openings) { op.climber = null; for (const p of op.planks) { p.pull = 0; p.jolt = 0; } }
    aliveCount = 0;
  }
  function render(renderer) { horde.update(renderer); gibs.update(renderer); }
  /** Debug: sever `bone` of zombie z (6/7/8 arm L, 9/10/11 arm R, 13/14 shin L, 16/17 shin R, 4 head). */
  function dismember(z, bone) {
    if (!z || !alive(z)) return 0;
    const wp = z.pose.wp, b3 = bone * 3; _p.set(wp[b3], wp[b3 + 1], wp[b3 + 2]);
    if (bone === B.HEAD) { hurt(z, 1e6, { zone: 0, bone: B.HEAD, point: _p, dir: _dir.set(z.pos.x - ctx.headPos.x, 0, z.pos.z - ctx.headPos.z).normalize(), power: 3, scaled: true, noPoints: true }); return z.ds.severed; }
    const zone = ZONE_OF_BONE[bone];
    const res = registerHit(z.ds, z.rig, z.pose, bone, zone, _p.x, _p.y, _p.z, z.pos.x - ctx.headPos.x, 0, z.pos.z - ctx.headPos.z, 1000, 3, false, 'bullet');
    applyHitResult(z, res);
    return z.ds.severed;
  }
  // JIT warm-up behind the loading screen (skeleton.js GARBAGE note): every animation mode, gait and attack (looking at
  // the player), a hit reaction, skinning into a real row, a horde upload, a ragdoll and a procedural fall, a wound
  function warmUp() {
    const rig = SK.canonicalRig(), pose = SK.createPose(), st = createAnimState(5), i2 = createAnimInput(), mats = new Float32Array(288);
    i2.facing = 0; i2.look = 1; i2.lookX = 0; i2.lookY = 1.6; i2.lookZ = 2;
    const run = (mode, n, set) => { i2.mode = mode; for (let f = 0; f < n; f++) { if (set) set(f); animate(st, rig, pose, i2, 1 / 72); SK.skin(rig, pose, mats, 0); } };
    for (const g of ['shamble', 'limp', 'jog', 'sprint']) { i2.gait = g; run('walk', 60, (f) => { i2.z += 0.012; }); }
    run('idle', 30);
    for (const a of ['swipe', 'lunge', 'grab', 'bite']) { i2.attack = a; run('attack', 90); }
    hitReact(st, 1, 0, 0, -1, 1.2, 0, 1.3, i2.z); run('stagger', 30);
    i2.planks = 1; i2.plankL[0] = 0; i2.plankL[1] = 1.1; i2.plankL[2] = i2.z + 0.6; run('bash', 120);
    i2.sillX = 0; i2.sillZ = i2.z + 0.6; i2.sillNX = 0; i2.sillNZ = 1; i2.sillY = 0.9; i2.sillDepth = AI.sillDepth; i2.sillHalfWidth = 0.4;
    run('climb', 120, (f) => { i2.climb = f / 119; });
    i2.climb = 0; i2.crawl = true; i2.gait = 'crawl'; run('walk', 90, () => { i2.z += 0.006; }); i2.crawl = false; i2.gait = 'shamble';
    run('frozen', 10);
    // skin into (dead) pool row 0 and push one attribute + bone upload through the renderer path
    skinRow(0, rig, pose, 1.02, shapes.bloated || null); horde.setParam(0, 3, 0.5); horde.update(null);
    const ds = createDamageState(); resetDamage(ds);
    registerHit(ds, rig, pose, B.CHEST, 1, pose.wp[6], pose.wp[7], pose.wp[8], 0, 0, -1, 30, 1, false, 'bullet');
    registerHit(ds, rig, pose, B.SHIN_L, 4, pose.wp[39], pose.wp[40], pose.wp[41], 0, 0, -1, 300, 3, false, 'bullet');
    const cm = createCorpses({ ragdolls: 1, corpses: 2 });
    corpseStart(cm, rig, pose, 1 / 72, 0, 1.2, 0.2, 0, 0, -1, 1, null, false);
    corpseStart(cm, rig, pose, 1 / 72, 0, 1.2, 0.2, 0, 0, -1, 1, null, false); // no ragdoll left: procedural fall
    for (let f = 0; f < 144; f++) corpseUpdate(cm, 1 / 72, null, 0);
  }
  warmUp();
  setQuality(q0);

  return {
    horde, gibs, zombies, spawn, update, render, ray, hurt, kill, bladeHit, bladeInfo, poseNow, clear, dismember, opBusy,
    get alive() { return aliveCount; },
    get forceRagdoll() { return forceRagdoll; }, set forceRagdoll(v) { forceRagdoll = !!v; }, // debug: the next body becomes a ragdoll
    corpses: { in: cmIn, out: cmOut },
    stats() { let gb = 0; for (const g of gibPool) if (g.active) gb++; return { alive: aliveCount, corpses: corpseCount(), ragdolls: cmIn.activeRagdolls + cmOut.activeRagdolls, gibs: gb, horde: horde.stats() }; },
  };
}
const fogQ = (f) => Math.round(f * 50) / 50;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
