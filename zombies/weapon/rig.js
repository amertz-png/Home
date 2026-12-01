// Weapon rig for Breach Night (realism overhaul, systems 3 + 4): ties the gun models (weapon/models.js), the handling
// solver (weapon/handling.js), the reload state machines (weapon/reload.js) and the player's hands and arms
// (player/hands.js) to the two controllers. main.js keeps the game rules (firing, damage, buying); this module owns where
// each gun is, what its moving parts do, how the hands hold and work it, and the haptics / foley of handling it.
//
// Frame order (main.js):  readInput() -> rig.pre(dt, playing, cam) -> updateHand(h) per hand -> rig.post(dt, t, playing)
//   pre:  controller poses -> two-hand grabs -> handling step (lag, recoil, two-hand aim, shoulder) -> wall push-out ->
//         muzzle (h.mz / h.md / h.mu / h.mr, world) -> manual reload gestures
//   post: reload timers + part easing -> part state on the models -> barrel heat smoke -> hands and arms
// RECOIL MOVES THE GUN, NEVER THE CAMERA: the muzzle is read from the recoiled gun, so the next shot goes where it points.
//
// API (h = a hand record of main.js; fields this module adds are listed in initHand)
//   createWeaponRig(scene) -> rig
//   rig.initHand(h) / rig.disposeHand(h)        per hand record (makeHand / clearHands)
//   rig.equip(h, force = true)                  after main.js changed h.slot: builds or shows the model for G.inv[h.slot]
//                                               (none for an empty slot), re-attaches the reload machine (force false:
//                                               keep the state when the hand still holds the same gun)
//   rig.release(h)                              before a weapon leaves the hand: aborts its reload, lets go of grabs
//                                               (a slide this hand held back on the other gun goes forward)
//   rig.resetReload(h, fillFn)                  refill the held item in place (Max Ammo): abort, fillFn(it), re-attach
//   rig.pre(dt, playing, cam) / rig.post(dt, t, playing)
//   rig.fired(h, w)                             once per shot: recoil impulse, haptics (both hands when two-handed), heat
//   rig.reloadButton(h)                         A / X (R on the desktop): manual step, or the assisted reload
//   rig.assisted() -> bool                      assisted reloads (settings.reload, always on the desktop preview)
//   rig.meleeHit(h, w, speed)                   haptics of a blade hit scaled by the swing speed
//   rig.bladeSeg(h, base, tip) -> bool          world blade line of the blade in that hand
//   rig.hint(h) -> step index or -1;  rig.hintLabels(h) -> string[]   manual-reload hint for the HUD
//   rig.displayGun(wi) -> Group                 wall-rack / crate model (one draw call, shared geometry + material)
//   rig.hands                                   the player/hands.js instance; rig.planes (push-out planes, debug)
import * as THREE from 'three';
import { ctx } from '../core/ctx.js?v=3';
import { WEAPONS, RELOAD_AUDIO, shotFxOf } from '../data/weapons.js?v=3';
import { RELOAD_GLOBAL } from '../data/handling.js?v=3';
import { GUN_HOLD, REACH, PUSH } from '../data/hands.js?v=3';
import { buildGun, buildDisplayGun, buildSpareMag, applyPartState, disposeGun } from './models.js?v=3';
import * as H from './handling.js?v=3';
import * as RL from './reload.js?v=3';
import { createHands } from '../player/hands.js?v=3';
import { IMPACT_TUNING } from '../fx/impacts.js?v=3';

const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const TAU = Math.PI * 2;
const SAMPLE_KEYS = ['muzzle', 'gripMain', 'magwell', 'stockEnd', 'lightMount', 'gripSupport']; // gun push-out points
const BLADE_KEYS = ['bladeTip', 'bladeBase', 'gripMain'];
const HINTS = {
  mag: ['eject', 'belt', 'insert', 'rack'], cell: ['eject', 'belt', 'insert', 'charge'], box: ['open', 'belt', 'insert', 'close', 'rack'],
  revolver: ['open', 'eject', 'belt', 'load', 'close'], break: ['open', 'belt', 'load', 'close'], pump: ['belt', 'load', 'pump'], bolt: ['belt', 'load', 'cock'], none: [],
};

export function createWeaponRig(scene) {
  // The glove material (1 or 3 triplanar samples) follows the quality tier chosen in the menu / at session start (a rebuild
  // compiles the glove material again). The mesh detail (quality.handDetail) is a geometry swap, so a governor step mid-wave
  // lowers it too; the levels below the current one are built ahead (session start) so that step never builds geometry.
  let hands3d = null, handsLow = null;
  const DETAILS = ['high', 'low', 'min'];
  function makeHands() {
    const low = ctx.quality.name === 'low';
    if (!hands3d || low !== handsLow) { if (hands3d) hands3d.dispose(); handsLow = low; hands3d = createHands(scene, { quality: ctx.quality }); hands3d.setMode(ctx.settings.arms); }
    hands3d.setDetail(ctx.quality.handDetail); hands3d.prepare(DETAILS.slice(Math.max(0, DETAILS.indexOf(ctx.quality.handDetail))));
  }
  makeHands();
  ctx.on('settingsChanged', (k) => { if (k === 'arms') hands3d.setMode(ctx.settings.arms); if (k === 'quality') makeHands(); });
  ctx.on('qualityChanged', (name, source) => { if (source === 'governor') hands3d.setDetail(ctx.quality.handDetail); });
  ctx.on('sessionStart', makeHands);

  const handInput = { head: { position: V(), quaternion: Q() }, left: null, right: null, planes: null };
  const planes = [];            // push-out planes: room panels + floor (from ctx.R.pushPlanes) + live planks (rebuilt per frame)
  const plankPlanes = [];       // pooled plank plane records
  const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q = Q(), _q2 = Q(), _v = V(), _v2 = V(), _v3 = V(), _s = V(), _one = new THREE.Vector3(1, 1, 1);
  const pts = Array.from({ length: 6 }, V);
  const geomSynced = new Set();
  const displayCache = new Map();

  // ------------------------------------------------------------------------------------------------ hands
  function initHand(h) {
    Object.assign(h, {
      hs: H.createHandling(), hin: H.createInput(), rl: null, ps: makeParts(), push: V(), pitch: 0, heat: 0, wispT: 0, spinA: 0, portOpen: 0,
      mz: V(), md: V().set(0, 0, -1), mu: V().set(0, 1, 0), mr: V().set(1, 0, 0), mo: V(), lastDir: V().set(0, 0, -1), turnRate: 0,
      src: { ray: { position: V(), quaternion: Q() } }, palm: V(), palmQ: Q(), trigV: 0, gripV: 0,
      twoHand: false, supporting: null, holding: null, racking: null, rackStart: V(), pumpZ0: 0, pumpDisp: 0, rackPull: 0,
      gripUsed: false, dipT: 0, hudFade: 1, spares: new Map(), spare: null, model: null, wi: -1, side: 'right', bladeHidden: false,
    });
    h.rl = RL.createReload((name) => onReloadEvent(h, name));
  }
  function disposeHand(h) {
    if (h.hud) h.root.add(h.hud.mesh); // back under the hand root, which main.js disposes
    h.models.forEach((m) => { m.removeFromParent(); disposeGun(m); }); h.models.clear();
    h.spares.forEach((s) => s.removeFromParent()); h.spares.clear(); h.spare = null; h.gun = null; h.model = null;
  }
  const sideOf = (h) => (h.ctrl ? (h.ctrl.handedness === 'left' ? 'left' : 'right') : 'right');
  const live = (h) => !!h && (ctx.G.desktop ? !h.ctrl : !!(h.ctrl && h.ctrl.connected));
  function other(h) { const L = ctx.hands; for (let i = 0; i < L.length; i++) if (L[i] !== h) return L[i]; return null; }
  const itemOf = (h) => (h && h.slot >= 0 ? ctx.G.inv[h.slot] || null : null);
  const isGun = (it) => !!it && WEAPONS[it.wi].kind !== 'melee';
  const isEmpty = (h) => !itemOf(h);
  const canWork = (h) => live(h) && !h.supporting && (!itemOf(h) || WEAPONS[itemOf(h).wi].kind === 'melee'); // free or blade hand
  function rumble(h, s, ms) { if (h && h.ctrl && s > 0 && ms > 0) ctx.controllers.pulse(h.ctrl, s, ms); }
  function haptic(h, w, event, amount = 1) {
    const hp = H.hapticFor(w, event, amount, h.twoHand);
    const ms = hp.main.strength, mm = hp.main.ms, ss = hp.support.strength, sm = hp.support.ms; // copy out (shared object)
    rumble(h, ms, mm);
    const o = other(h); if (o && (h.twoHand || o.holding === h || o.racking === h)) rumble(o, ss || ms * 0.5, sm || mm);
  }

  // ------------------------------------------------------------------------------------------------ models
  function modelFor(h, it) {
    const w = WEAPONS[it.wi], key = it.wi * 4 + it.tier; let m = h.models.get(key);
    if (!m) {
      m = buildGun(w.id, it.tier); m.userData.rigInfo = rigInfo(m, w); h.models.set(key, m);
      if (ctx.fn.prewarm) ctx.fn.prewarm(m); // its programs for the tiers a governor step can reach (main.js)
      for (let t = 0; t < it.tier; t++) { const lo = h.models.get(it.wi * 4 + t); if (lo) { lo.removeFromParent(); disposeGun(lo); h.models.delete(it.wi * 4 + t); } } // tiers never go down
    }
    if (m.parent !== h.root) h.root.add(m);
    return m;
  }
  function rigInfo(m, w) { // static facts read every frame, from the rest pose
    m.updateMatrixWorld(true); const A = m.userData.anchors, inv = _m.copy(m.matrixWorld).invert();
    const local = (o) => (o ? o.getWorldPosition(V()).applyMatrix4(inv) : null);
    const keys = w.kind === 'melee' ? BLADE_KEYS : SAMPLE_KEYS, samples = [];
    for (const k of keys) { const p = local(A[k]); if (p) samples.push(p); }
    const info = { samples, grip: local(A.gripMain) || new THREE.Vector3(), muzzle: local(A.muzzle), support: local(A.gripSupport), stock: local(A.stockEnd), gripInv: null };
    if (A.gripMain) { A.gripMain.updateWorldMatrix(true, false); info.gripInv = new THREE.Matrix4().multiplyMatrices(inv, A.gripMain.matrixWorld).invert(); }
    if (w.kind !== 'melee') { info.hud = hudSpot(m); info.sight = local(A.sightRear); }
    if (w.kind !== 'melee' && !geomSynced.has(w.id)) { // the hand grabs the model's fore-end: steer two-hand aim toward exactly that point
      geomSynced.add(w.id); H.setGeometry(H.paramsFor(w), info.support ? info.support.toArray() : null, info.stock ? info.stock.toArray() : null);
    }
    return info;
  }
  // The ammo / health panel rides on the gun above the wrist (gun space; the old fixed spot HUD_AT), lifted clear of
  // whatever the model has there (carry handles, scopes), so it never cuts through the gun.
  const HUD_AT = [0, 0.105, 0.04], HUD_HALF = [0.07, 0.035], HUD_CLEAR = 0.045; // centre; footprint half x / z; centre above the top
  function hudSpot(m) {
    let top = -Infinity; const p = new THREE.Vector3();
    m.traverse((o) => {
      if (!o.isMesh || !o.geometry) return; const pos = o.geometry.attributes.position; // skinned at rest with an identity bind: gun space
      for (let i = 0; i < pos.count; i++) { p.fromBufferAttribute(pos, i); if (Math.abs(p.x - HUD_AT[0]) < HUD_HALF[0] && Math.abs(p.z - HUD_AT[2]) < HUD_HALF[1] && p.y > top) top = p.y; }
    });
    return new THREE.Vector3(HUD_AT[0], Math.max(HUD_AT[1], top + HUD_CLEAR), HUD_AT[2]);
  }
  function mountHud(h) {
    if (!h.hud) return; const mesh = h.hud.mesh, info = h.gun && h.gun.userData.rigInfo;
    if (info && info.hud) { if (mesh.parent !== h.gun) h.gun.add(mesh); mesh.position.copy(info.hud); }
    else { if (mesh.parent !== h.root) h.root.add(mesh); mesh.position.fromArray(HUD_AT); }
    h.hudFade = 1; mesh.material.opacity = 1;
  }
  // while the eye is on the sight line (aiming down the sights) the panel fades out of the way
  const HUD_ADS = { depth: 0.42, radius: 0.035, spread: 0.2, faded: 0.1, rate: 10 };
  function fadeHud(h, dt) {
    const info = h.gun && h.gun.userData.rigInfo; if (!h.hud || !info || !info.sight) return;
    _v3.copy(_head); h.gun.worldToLocal(_v3);
    const dz = _v3.z - info.sight.z, lat = Math.hypot(_v3.x - info.sight.x, _v3.y - info.sight.y);
    const ads = dz > -0.02 && dz < HUD_ADS.depth && lat < HUD_ADS.radius + dz * HUD_ADS.spread;
    h.hudFade += ((ads ? HUD_ADS.faded : 1) - h.hudFade) * (1 - Math.exp(-HUD_ADS.rate * dt));
    h.hud.mesh.material.opacity = h.hudFade; // visibility stays with main.js / tests
  }
  function equip(h, force = true) {
    const it = itemOf(h);
    if (!force && it && h.model && h.rl.wi === it.wi && h.model === h.models.get(it.wi * 4 + it.tier)) { h.side = sideOf(h); return; } // same gun: keep its state
    h.models.forEach((g) => { g.visible = false; if (g.parent) g.removeFromParent(); }); // cached but out of the scene graph (no matrix updates)
    h.gun = null; h.model = null; h.wi = -1; h.twoHand = false; h.push.set(0, 0, 0); h.pitch = 0; h.heat = 0; h.portOpen = 0; h.spinA = 0;
    if (!it) { h.side = sideOf(h); mountHud(h); return; }
    RL.normalize(it);
    const m = modelFor(h, it), w = WEAPONS[it.wi]; m.visible = true; h.gun = m; h.model = m; h.wi = it.wi; h.side = sideOf(h);
    RL.attach(h.rl, it); h.rl.autoCycle = assisted();
    H.reset(h.hs); const mz = m.userData.rigInfo.muzzle; if (mz) H.setMuzzle(h.hs, -mz.z, mz.y);
    if (w.kind === 'melee') h.hs.init = false;
    mountHud(h);
  }
  function release(h) {
    const it = itemOf(h); if (it && h.rl.p) RL.abort(h.rl, it);
    for (const x of ctx.hands) { if (x.supporting === h) letGo(x); if (x.holding === h) { x.holding = null; h.rl.holding = false; } if (x.racking === h) { x.racking = null; x.rackPull = 0; } }
    letOffHand(h); if (h.supporting) letGo(h);
  }
  // this hand stops working the other gun: a slide it was holding back goes forward, a magazine it carried is gone
  function letOffHand(h) {
    const g = h.racking; if (g) { const gi = itemOf(g); if (gi && g.rl.p && g.rl.slideBack) RL.releaseSlide(g.rl, gi); h.racking = null; h.rackPull = 0; }
    if (h.holding) { h.holding.rl.holding = false; h.holding = null; }
  }
  // Max Ammo and similar: the item in this hand was just refilled by the caller's fill(): any reload in progress is
  // undone first (abort), then the machine re-reads the full gun, keeping the model, handling and a two-hand grip.
  function resetReload(h, refillFn) {
    const it = itemOf(h); if (!it) return;
    if (h.rl.p) RL.abort(h.rl, it);
    for (const x of ctx.hands) { if (x.holding === h) { x.holding = null; h.rl.holding = false; } if (x.racking === h) { x.racking = null; x.rackPull = 0; } }
    refillFn(it);
    if (isGun(it) && h.rl.p) { RL.attach(h.rl, it); h.rl.autoCycle = assisted(); }
  }
  function letGo(o) { const g = o.supporting; if (g) g.twoHand = false; o.supporting = null; }
  function displayGun(wi) {
    let g = displayCache.get(wi); if (g) return g;
    const mesh = buildDisplayGun(WEAPONS[wi].id), geo = mesh.geometry;
    mesh.castShadow = false; // ~3.6k triangles each at full detail: kept out of the flashlight shadow pass (see plan section 10)
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox, len = bb.max.z - bb.min.z, s = Math.min(1.15, 0.58 / len);
    mesh.scale.setScalar(s); mesh.position.set(-(bb.min.x + bb.max.x) / 2 * s, -(bb.min.y + bb.max.y) / 2 * s, -(bb.min.z + bb.max.z) / 2 * s);
    const lay = new THREE.Group(); lay.rotation.y = -Math.PI / 2; lay.add(mesh); // lies flat along the wall, muzzle to the right
    g = new THREE.Group(); g.add(lay);                                              // the station sways g itself
    g.userData.shared = [geo, mesh.material]; displayCache.set(wi, g); return g;
  }

  // ------------------------------------------------------------------------------------------------ settings
  const assisted = () => ctx.G.desktop || ctx.settings.reload === 'assisted';
  const speedMul = () => (ctx.G.perks && ctx.G.perks.hands ? RELOAD_GLOBAL.quickHands : 1);

  // ------------------------------------------------------------------------------------------------ push-out planes
  function rebuildPlanes() {
    const R = ctx.R; planes.length = 0;
    if (R.pushPlanes) for (let i = 0; i < R.pushPlanes.length; i++) planes.push(R.pushPlanes[i]);
    let k = 0;
    for (const op of R.openings) for (const p of op.planks) {
      if (p.hp <= 0 || !p.mesh.visible) continue;
      let pl = plankPlanes[k]; if (!pl) pl = plankPlanes[k] = { centre: V(), normal: V(), halfW: 0, halfH: 0.08, axis: V() };
      k++; pl.centre.copy(p.mesh.position).applyMatrix4(op.group.matrix); pl.normal.copy(op.n); pl.axis.copy(op.right); pl.halfW = op.w / 2 + 0.15; planes.push(pl);
    }
  }
  // Keeps every sample point of a held gun / blade out of the walls, floor and boards. The gun slides at most
  // PUSH.maxShift off the controller (h.push, world); past that it pitches about the grip (high or low ready). The pitch is
  // applied to wPos / wQuat in place (rotation _pr about the world pivot _pp); returns it (radians, 0 = none).
  const _pr = Q(), _pp = V(), _pax = V(), _pt = V();
  function placePts(wPos, wQuat, samples, n, a) {
    if (a) _pr.setFromAxisAngle(_pax, a);
    for (let i = 0; i < n; i++) { pts[i].copy(samples[i]).applyQuaternion(wQuat).add(wPos); if (a) pts[i].sub(_pp).applyQuaternion(_pr).add(_pp); }
  }
  function pushGun(h, wPos, wQuat, info, dt) {
    const samples = info.samples, n = Math.min(samples.length, pts.length);
    if (!planes.length) { h.push.set(0, 0, 0); h.pitch = 0; return 0; }
    _pp.copy(info.grip).applyQuaternion(wQuat).add(wPos); _pax.set(1, 0, 0).applyQuaternion(wQuat); // pivot: the grip; axis: the gun's right
    const max = PUSH.maxShift;
    placePts(wPos, wQuat, samples, n, 0);
    let target = 0, best = hands3d.pushSolve(pts, planes, _pt, n, _pp).length();
    for (let a = PUSH.pitchStep; best > max && a <= PUSH.pitchMax + 1e-6; a += PUSH.pitchStep) {
      for (let k = 0; k < 2 && best > max; k++) { // muzzle up first, then down
        const sa = k ? -a : a; placePts(wPos, wQuat, samples, n, sa);
        const l = hands3d.pushSolve(pts, planes, _pt, n, _pp).length(); if (l < best - 1e-4) { best = l; target = sa; }
      }
    }
    // raising is immediate (never inside a wall), lowering relaxes; a flip of side jumps
    const cur = h.pitch; let a = target;
    if (cur !== 0 && (target === 0 || (Math.sign(target) === Math.sign(cur) && Math.abs(target) < Math.abs(cur)))) { a = cur + (target - cur) * (1 - Math.exp(-PUSH.relax * dt)); if (Math.abs(a) < 2e-3 && target === 0) a = 0; }
    h.pitch = a;
    placePts(wPos, wQuat, samples, n, a);
    hands3d.pushOut(pts, planes, h.push, n, _pp);
    if (h.push.lengthSq() > max * max) h.push.setLength(max); // the last resort: a little clipping beats leaving the hand
    if (a) { _pr.setFromAxisAngle(_pax, a); wPos.sub(_pp).applyQuaternion(_pr).add(_pp); wQuat.premultiply(_pr); }
    return a;
  }

  // ------------------------------------------------------------------------------------------------ pre
  const _head = V(), _headQ = Q(), _ws = V();
  function pre(dt, playing, cam) {
    const G = ctx.G, hands = ctx.hands;
    cam.matrixWorld.decompose(_head, _headQ, _ws); handInput.head.position.copy(_head); handInput.head.quaternion.copy(_headQ);
    rebuildPlanes();
    for (const h of hands) {
      h.aim.updateWorldMatrix(true, false); h.aim.matrixWorld.decompose(h.src.ray.position, h.src.ray.quaternion, _ws);
      hands3d.gripPose(h.side, h.src, h.palm, h.palmQ);
      const gp = h.ctrl && h.ctrl.gamepad;
      h.trigV = gp && gp.buttons[0] ? gp.buttons[0].value : h.trig ? 1 : 0; h.gripV = gp && gp.buttons[1] ? gp.buttons[1].value : h.squeeze ? 1 : 0;
      h.gripUsed = false;
    }
    // two-hand grabs: an EMPTY hand squeezing GRIP at the other gun's fore-end takes it (priority over buying / repair)
    for (const o of hands) {
      const g = other(o);
      if (o.supporting) {
        if (!o.squeeze || !live(o) || !g || !g.gun || o.supporting !== g || !isEmpty(o)) letGo(o); else o.gripUsed = true;
      } else if (o.squeezeDown && live(o) && isEmpty(o) && g && g.gun && isGun(itemOf(g)) && g.gun.userData.anchors.gripSupport) {
        g.gun.userData.anchors.gripSupport.getWorldPosition(_v);
        const ra = g.rl.p ? rackAnchor(g) : null, dRack = ra ? ra.getWorldPosition(_v2).distanceTo(o.palm) : Infinity, dSup = _v.distanceTo(o.palm);
        if (dSup < REACH.grab && !(dRack < REACH.slide && dRack < dSup)) { // the slide wins when the palm is nearer to it
          o.supporting = g; g.twoHand = true; o.gripUsed = true; o.squeezeDown = false;
          g.gun.updateMatrixWorld(true); o.pumpZ0 = gunLocalZ(g, o.palm); o.pumpDisp = 0; rumble(o, 0.35, 20);
        }
      }
    }
    // desktop: a fake support hand on every gun that has a fore-end
    if (G.desktop) for (const h of hands) { const it = itemOf(h); h.twoHand = !!(it && isGun(it) && H.paramsFor(WEAPONS[it.wi]).handling.supportRadius > 0); }
    // handling: where every gun is this frame
    for (const h of hands) {
      const it = itemOf(h); if (!it || !h.gun) continue;
      const w = WEAPONS[it.wi];
      if (w.kind === 'melee') { poseBlade(h, dt); continue; }
      const p = H.paramsFor(w), inp = h.hin, hs = h.hs;
      inp.params = p; h.src.ray.position.toArray(inp.mainPos); h.src.ray.quaternion.toArray(inp.mainQuat);
      _head.toArray(inp.headPos); _headQ.toArray(inp.headQuat); inp.left = h.side === 'left'; inp.weight = ctx.settings.weight;
      const o = other(h);
      if (G.desktop) qrotArr(inp.supportPos, inp.mainQuat, p.handling.support, inp.mainPos); // the fake support hand sits on the fore-end
      else if (o) o.palm.toArray(inp.supportPos);
      inp.supportGrip = h.twoHand;
      H.step(hs, inp, dt);
      _v.fromArray(hs.pos); _q.fromArray(hs.quat);
      const pitch = pushGun(h, _v, _q, h.gun.userData.rigInfo, dt);
      h.mz.fromArray(hs.muzzlePos); h.md.fromArray(hs.muzzleDir); h.mu.fromArray(hs.muzzleUp);
      if (pitch) { // pitched about the grip by the wall: the gun and its muzzle in world, then back to aim space
        h.mz.sub(_pp).applyQuaternion(_pr).add(_pp); h.md.applyQuaternion(_pr); h.mu.applyQuaternion(_pr);
        _m.compose(_v2.copy(_v).add(h.push), _q, _one); _m2.copy(h.aim.matrixWorld).invert().multiply(_m); _m2.decompose(h.gun.position, h.gun.quaternion, _ws);
      } else {
        h.gun.position.fromArray(hs.localPos); h.gun.quaternion.fromArray(hs.localQuat);
        if (h.push.lengthSq() > 0) { _q2.copy(h.src.ray.quaternion).invert(); h.gun.position.add(_v2.copy(h.push).applyQuaternion(_q2)); }
      }
      h.mo.copy(_v).add(h.push);
      h.mz.add(h.push); h.mr.crossVectors(h.md, h.mu).normalize();
      h.turnRate = Math.acos(Math.min(1, Math.max(-1, h.md.dot(h.lastDir)))) / Math.max(dt, 1e-3); h.lastDir.copy(h.md);
    }
    if (!playing) return;
    for (const h of hands) { const it = itemOf(h); if (it && h.gun && isGun(it)) gestures(h, it, dt); }
  }
  function qrotArr(out, q, v, add) { _v3.set(v[0], v[1], v[2]).applyQuaternion(_q2.fromArray(q)); out[0] = _v3.x + add[0]; out[1] = _v3.y + add[1]; out[2] = _v3.z + add[2]; }
  function gunLocalZ(g, worldP) { _m2.copy(g.gun.matrixWorld).invert(); return _v3.copy(worldP).applyMatrix4(_m2).z; }

  // blade in the hand at the controller grip (grip space), kept out of the walls
  const _bp = V(), _bq = Q();
  function poseBlade(h, dt) {
    const m = h.gun, info = m.userData.rigInfo;
    if (!info.gripInv || !hands3d.holdPose(h.side, GUN_HOLD.blade, h.src, _bp, _bq)) return;
    _m.compose(_bp, _bq, _one).multiply(info.gripInv);                  // blade root world
    _m.decompose(_v, _q, _ws); pushGun(h, _v, _q, info, dt); _v.add(h.push);
    _m.compose(_v, _q, _one); _m2.copy(h.aim.matrixWorld).invert().multiply(_m); _m2.decompose(m.position, m.quaternion, _ws);
    h.mo.copy(_v); h.md.set(0, 0, -1).applyQuaternion(_q); h.mu.set(0, 1, 0).applyQuaternion(_q); h.mr.crossVectors(h.md, h.mu);
    m.visible = !h.bladeHidden;
  }
  function bladeSeg(h, base, tip) {
    const m = h.gun; if (!m) return false; const A = m.userData.anchors; if (!A.bladeTip || !A.bladeBase) return false;
    m.updateMatrixWorld(true); A.bladeBase.getWorldPosition(base); A.bladeTip.getWorldPosition(tip); return true;
  }

  // ------------------------------------------------------------------------------------------------ manual reload
  function needsFeed(g, it) {
    const r = g.rl, k = r.k, p = r.p; if (!p || p.type === 'none') return false;
    if (k.feed === 'detach') return !r.magIn && (k.open !== 'lid' || r.isOpen);
    if (k.open) return r.isOpen && (r.empty > 0 || (p.loader && it.ammo === 0));
    return it.ammo < RL.magOf(it) && r.cycleT <= 0;
  }
  function rackAnchor(g) { const A = g.gun.userData.anchors, r = g.rl; if (!r.p || !r.p.chamber || !r.k.action) return null; return A.slideGrab || A.boltGrab; }
  function inBelt(p) { const z = hands3d.zoneAt(p); return z === 'beltL' || z === 'beltR'; }
  function gestures(g, it, dt) {
    const r = g.rl, o = other(g), manual = !assisted();
    r.speedMul = speedMul(); r.autoCycle = !manual;
    if (r.k === undefined || !r.p || r.p.type === 'none') return;
    const A = g.gun.userData.anchors; g.gun.updateMatrixWorld(true);
    // pump worked by the support hand: slide it back, then forward
    if (o && o.supporting === g && r.p.kindName === 'pump') {
      const disp = gunLocalZ(g, o.palm) - o.pumpZ0; o.pumpDisp = Math.max(0, Math.min(1, disp / 0.085));
      if (!r.slideBack && disp > REACH.pumpTravel) RL.pullSlide(g.rl, it);
      else if (r.slideBack && disp < REACH.pumpReturn) RL.releaseSlide(g.rl, it);
    } else if (o) o.pumpDisp = 0;
    if (!manual) return;
    // the off hand: carrying a fresh magazine / round, racking, or reaching for the belt
    if (o && o.holding === g) {
      if (!o.squeeze || !r.holding) { o.holding = null; r.holding = false; }
      else if (A.magwell && o.spare) {
        A.magwell.getWorldPosition(_v);
        if (o.spare.getWorldPosition(_v2).distanceTo(_v) < REACH.magwell || o.palm.distanceTo(_v) < REACH.magwell * 0.8) { if (RL.insertMag(r, it, false)) { o.holding = null; } }
      }
    } else if (o && o.racking === g) {
      const pull = gunLocalZ(g, o.palm) - o.pumpZ0; o.rackPull = Math.max(0, Math.min(1, pull / REACH.rackTravel));
      if (!r.slideBack && pull > REACH.rackTravel) RL.pullSlide(r, it);
      if (!o.squeeze) { if (r.slideBack) RL.releaseSlide(r, it); o.racking = null; o.rackPull = 0; } else o.gripUsed = true;
    } else if (o && o.squeezeDown && !o.gripUsed && canWork(o)) {
      if (needsFeed(g, it) && inBelt(o.palm)) { if (RL.grabFreshMag(r, it)) { o.holding = g; o.gripUsed = true; } else o.gripUsed = true; }
      else {
        const ra = rackAnchor(g);
        if (ra && ra.getWorldPosition(_v).distanceTo(o.palm) < REACH.slide && !r.slideBack) { o.racking = g; o.pumpZ0 = gunLocalZ(g, o.palm); o.rackPull = 0; o.gripUsed = true; }
      }
    }
    if (o && (o.holding === g || o.racking === g)) o.gripUsed = true;
    // one-handed fallback: dip the gun's magwell into a belt pouch
    if (A.magwell && needsFeed(g, it) && !(o && o.holding === g)) {
      A.magwell.getWorldPosition(_v);
      if (inBelt(_v)) {
        if ((g.dipT -= dt) <= 0) g.dipT = RL.insertMag(r, it, true) ? REACH.dipEvery : Infinity; // a failed dip (no reserve): one deny per dip
      } else g.dipT = 0;
    }
    // revolver / break action: muzzle up dumps the empties; a flick of the wrist snaps it shut
    if (r.isOpen && r.k.feed === 'single') {
      const spent = RL.magOf(it) - it.ammo - r.empty;
      if (r.p.kindName === 'revolver' && g.md.y > REACH.ejectUp && spent > 0) RL.eject(r, it);
      else if (g.turnRate > REACH.flickRate && g.md.y < 0.3 && it.ammo > 0) RL.closeAction(r, it);
    }
  }
  function reloadButton(h) {
    const it = itemOf(h); if (!it || !isGun(it) || !h.rl.p) return;
    const r = h.rl, k = r.k;
    if (assisted()) { RL.startAssisted(r, it, speedMul()); return; }
    if (r.assist) return;
    if (k.feed === 'detach') {
      if (k.open === 'lid' && r.isOpen && r.magIn) RL.closeAction(r, it);
      else if (r.magIn && (r.slideLocked || r.slideBack) && it.ammo > 0) RL.releaseSlide(r, it);        // slide release
      else if (r.magIn && r.p.chamber && k.action && !it.chambered && it.ammo > 0) { if (RL.pullSlide(r, it)) RL.releaseSlide(r, it); } // one-handed rack
      else if (r.magIn || (k.open === 'lid' && !r.isOpen)) RL.pressMagRelease(r, it);
    } else if (k.open) { if (!r.isOpen) RL.pressMagRelease(r, it); else RL.closeAction(r, it); }
    else if (r.slideBack) RL.releaseSlide(r, it);
    else if (RL.pullSlide(r, it)) RL.releaseSlide(r, it);                                                // pump / string, one-handed
  }
  function hint(h) {
    const it = itemOf(h); if (!it || !isGun(it) || !h.rl.p || assisted()) return -1;
    const r = h.rl, kind = r.p.kindName, o = other(h), holding = !!(o && o.holding === h);
    const needRack = r.p.chamber && !it.chambered && it.ammo > 0;
    if (kind === 'mag' || kind === 'cell') {
      if (!r.magIn) return holding ? 2 : 1;
      if (kind === 'mag' && (needRack || r.slideBack)) return 3;
      if (kind === 'cell' && r.chargeT > 0) return 3;
      return RL.loaded(it) <= 0 ? 0 : -1;
    }
    if (kind === 'box') { if (!r.isOpen && r.magIn && RL.loaded(it) <= 0) return 0; if (!r.magIn) return holding ? 2 : 1; if (r.isOpen) return 3; return needRack || r.slideBack ? 4 : -1; }
    if (kind === 'revolver' || kind === 'break') {
      if (!r.isOpen) return it.ammo <= 0 ? 0 : -1;
      const spent = RL.magOf(it) - it.ammo - r.empty;
      if (kind === 'revolver') return spent > 0 ? 1 : r.empty > 0 ? (holding ? 3 : 2) : 4;
      return r.empty > 0 ? (holding ? 2 : 1) : 3;
    }
    if (kind === 'pump' || kind === 'bolt') { if (r.slideBack || needRack) return 2; if (it.ammo <= 0 && !it.chambered) return holding ? 1 : 0; return -1; }
    return -1;
  }
  const hintLabels = (h) => (h.rl.p ? HINTS[h.rl.p.kindName] || HINTS.none : HINTS.none);

  // reload events -> foley at the gun, haptics on both hands, dropped magazines and spent brass
  const SND = { gain: 1, pitch: 1 };
  function onReloadEvent(h, name) {
    const it = itemOf(h); if (!it) return; const w = WEAPONS[it.wi], A = h.gun ? h.gun.userData.anchors : null;
    const fx = ctx.fx, at = _bp; if (h.gun) { if (A && A.magwell) A.magwell.getWorldPosition(at); else h.gun.getWorldPosition(at); } else at.copy(h.mo);
    const snd = RELOAD_AUDIO[name];
    if (snd && snd[0]) { SND.pitch = snd[1] || 1; SND.gain = snd[2] || 1; ctx.audio.foley(snd[0], at.x, at.y, at.z, SND); }
    if (name === 'deny') ctx.audio.play('ui.deny');
    haptic(h, w, name);
    if (!fx.debris) return;
    if (name === 'mag_out' || name === 'box_out') fx.debris.spawn('magazine', at.x, at.y - 0.04, at.z, h.md.x * 0.2, -0.6, h.md.z * 0.2, name === 'box_out' ? 1.6 : 1);
    else if (name === 'cell_out') fx.debris.spawn('energyCell', at.x, at.y - 0.04, at.z, h.md.x * 0.2, -0.6, h.md.z * 0.2);
    else if (name === 'eject') { const kind = h.rl.p.kindName === 'break' ? 'shotgunHull' : 'pistolBrass', n = Math.min(6, RL.magOf(it)); for (let i = 0; i < n; i++) fx.debris.spawn(kind, at.x, at.y, at.z, (Math.random() - 0.5) * 0.6, -0.5 - Math.random(), (Math.random() - 0.5) * 0.6); }
    ctx.emit('reload', h, name);
  }

  // ------------------------------------------------------------------------------------------------ firing
  function fired(h, w) {
    const fxp = shotFxOf(w.id);
    H.fire(h.hs, H.paramsFor(w)); haptic(h, w, w.auto ? 'fire_auto' : 'fire');
    h.heat = Math.min(1, h.heat + fxp.heatPerShot); h.portOpen = 1;
  }
  function meleeHit(h, w, speed) { haptic(h, w, 'melee', speed); }

  // ------------------------------------------------------------------------------------------------ post
  function makeParts() { return { slide: 0, slideLocked: false, mag: 0, magVisible: true, trigger: 0, hammer: 0, selector: 1, portCover: 0, cylinderOpen: 0, cylinderSpin: 0, pump: 0, breakOpen: 0, bolt: 0, spin: 0, cell: 0, vent: 0, heat: 0, glow: 0, charge: 0, time: 0 }; }
  const WISP = IMPACT_TUNING.styles.wisp, SR = IMPACT_TUNING.smokeRGB || [0.5, 0.5, 0.5];
  function post(dt, t, playing) {
    const hands = ctx.hands, gdt = playing ? dt : 0;
    for (const h of hands) {
      const it = itemOf(h); if (!it || !h.gun) continue;
      const w = WEAPONS[it.wi]; if (w.kind === 'melee') continue;
      const r = h.rl; RL.step(r, it, gdt);
      const fxp = shotFxOf(w.id); h.heat = Math.max(0, h.heat - gdt * fxp.heatCool);
      // lingering barrel smoke while hot (quality-scaled)
      if (h.heat > fxp.smokeAt && playing) {
        h.wispT -= dt * fxp.wispRate * (h.heat - fxp.smokeAt) / (1 - fxp.smokeAt) * (ctx.quality.particles || 1);
        if (h.wispT <= 0) { h.wispT += 1; ctx.fx.solid.spawn(WISP, h.mz.x, h.mz.y, h.mz.z, (Math.random() - 0.5) * 0.04, 0.12 + Math.random() * 0.08, (Math.random() - 0.5) * 0.04, SR[0], SR[1], SR[2], 0.8 + h.heat * 0.6, 1); }
      }
      partState(h, it, w, t);
      applyPartState(h.gun, h.ps);
      fadeHud(h, dt);
    }
    poseHands(dt);
  }
  function partState(h, it, w, t) {
    const P = h.rl.parts, S = h.ps, kind = h.rl.p ? h.rl.p.kindName : 'none', o = other(h), fxp = shotFxOf(w.id);
    S.slide = P.slide; S.slideLocked = P.slideLocked; S.mag = P.mag; S.magVisible = P.magVisible;
    if (o && o.racking === h) S.slide = Math.max(S.slide, o.rackPull);
    S.trigger = h.trigV; S.selector = w.auto ? 2 : 1;
    S.hammer = kind === 'revolver' ? Math.max(P.hammer, h.trigV * 0.9) : it.chambered && !P.slideLocked ? 1 : 0;
    S.portCover = h.portOpen; S.cylinderOpen = P.cylinderOpen; S.cylinderSpin = P.cylinder * TAU / Math.max(1, RL.magOf(it));
    S.pump = Math.max(P.pump, o && o.supporting === h ? o.pumpDisp : 0); S.breakOpen = P.breakOpen; S.bolt = P.bolt; S.cell = P.cell;
    if (w.spin) h.spinA += (h.spin || 0) / w.spin * 40 * ctx.time.dt; else if (w.cls === 'energy') h.spinA += ctx.time.dt * (it.ammo > 0 ? 2 : 0.3);
    S.spin = h.spinA % TAU;
    const glowOk = (ctx.quality.name !== 'low') && h.heat > fxp.glowAt;
    S.heat = glowOk ? Math.min(1, (h.heat - fxp.glowAt) / (1 - fxp.glowAt) * fxp.glowGain) : 0;
    S.charge = P.charge; S.glow = w.cls === 'energy' || w.glow ? (it.ammo > 0 ? 0.55 + 0.45 * P.charge : 0.1) + (h.ramp || 0) * 0.4 : 0;
    S.vent = w.cls === 'energy' ? Math.max(1 - P.charge, h.heat) : 0; S.time = t;
  }

  // hands: the gun hand on the grip (trigger finger on the analog trigger), the support hand on the fore-end, the off hand
  // carrying a magazine or racking the slide, a blade in the fist, empty hands closing with the grip button
  const _hp = V(), _hq = Q();
  function poseHands(dt) {
    const G = ctx.G; handInput.left = null; handInput.right = null; handInput.planes = planes.length ? planes : null;
    for (const h of ctx.hands) {
      const side = h.side = sideOf(h), on = live(h) && h.root.visible !== false;
      const it = itemOf(h), w = it ? WEAPONS[it.wi] : null;
      if (!on) { hands3d.attach(side, null); continue; }
      handInput[side] = h.src;
      // spare magazine in this hand
      const carry = h.holding && h.holding.gun ? h.holding : null;
      if (h.spare && (!carry || h.spare.userData.wi !== carry.wi)) { h.spare.visible = false; h.spare = null; }
      h.bladeHidden = !!(carry || h.racking);
      if (h.gun && w && w.kind === 'melee') h.gun.visible = !h.bladeHidden;
      if (carry) {
        let sp = h.spares.get(carry.wi);
        if (sp === undefined) { sp = buildSpareMag(WEAPONS[carry.wi].id); if (sp) { sp.userData.wi = carry.wi; scene.add(sp); if (ctx.fn.prewarm) ctx.fn.prewarm(sp); } h.spares.set(carry.wi, sp); }
        if (sp && hands3d.holdPose(side, GUN_HOLD.mag, h.src, _hp, _hq)) { sp.position.copy(_hp); sp.quaternion.copy(_hq); sp.visible = true; sp.updateMatrixWorld(true); h.spare = sp; hands3d.setPose(side, GUN_HOLD.mag); hands3d.attach(side, sp); continue; }
      }
      if (h.racking && h.racking.gun) { const ra = rackAnchor(h.racking); if (ra) { hands3d.setPose(side, GUN_HOLD.rack); hands3d.attach(side, ra); continue; } }
      if (h.supporting && h.supporting.gun) {
        const g = h.supporting, gi = itemOf(g), pose = (gi && GUN_HOLD.support[WEAPONS[gi.wi].id]) || GUN_HOLD.supportDefault;
        hands3d.setPose(side, pose); hands3d.attach(side, g.gun.userData.anchors.gripSupport); continue;
      }
      if (h.gun && w) {
        if (w.kind === 'melee') { hands3d.setPose(side, GUN_HOLD.blade); hands3d.attach(side, h.gun.userData.anchors.gripMain); }
        else { hands3d.setPose(side, GUN_HOLD.main); hands3d.setTrigger(side, h.trigV); hands3d.attach(side, h.gun.userData.anchors.gripMain); }
        continue;
      }
      hands3d.attach(side, null); hands3d.setPose(side, GUN_HOLD.free, Math.min(1, h.gripV));
    }
    // desktop: the fake support hand rides the fore-end of a two-handed gun
    if (G.desktop) {
      const h = ctx.hands[0]; let used = false;
      if (h && h.gun && h.twoHand) { const it = itemOf(h), pose = (it && GUN_HOLD.support[WEAPONS[it.wi].id]) || GUN_HOLD.supportDefault; const a = h.gun.userData.anchors.gripSupport; if (a) { hands3d.setPose('left', pose); hands3d.attach('left', a); used = true; } }
      if (!used) hands3d.attach('left', null);
    }
    hands3d.update(dt, handInput);
  }

  return {
    get hands() { return hands3d; }, planes, initHand, disposeHand, equip, release, resetReload, pre, post, fired, reloadButton, assisted, meleeHit, bladeSeg, hint, hintLabels, displayGun,
    other, itemOf,
  };
}
