// Reload state machines for Breach Night — PURE (no three.js, no DOM), allocation-free per frame, unit-tested in Node
// (test/reload.test.mjs). One machine per hand; the rounds themselves live on the inventory item
// { wi, tier, ammo, reserve, chambered } (ammo = rounds in the magazine/tube/cylinder, reserve in rounds or Infinity,
// chambered = one more round in the chamber of a closed-bolt gun). Timings live in data/handling.js.
//
// Reload types (data/handling.js reload.type): 'mag' (detachable magazine; optional chamber + slide lock-back),
// 'cell' (energy cell + charge time), 'box' (LMG: lid open, box out, box in, lid shut), 'revolver' (cylinder open,
// eject, speedloader or single rounds, flick shut), 'shell' with action 'pump' (shells one at a time into the tube,
// pump to chamber) or 'break' (break open: spent shells eject, two shells, snap shut), 'bolt' (crossbow: bolts one at
// a time, cock to seat one), 'none' (melee).
//
// API (r = machine from createReload, it = inventory item)
//   createReload(onEvent?) -> r     onEvent(name, r) is called synchronously for every audio/haptic cue (see EVENTS)
//   attach(r, it)                   (re)bind to the item in the hand: call on equip / weapon switch (after abort)
//   abort(r, it)                    interrupt (weapon switch, death): leaves the item consistent, nothing gained or lost
//   step(r, it, dt)                 per frame: assisted timers, cell charge, pump auto-cycle, moving-part easing
//   canFire(r, it) -> bool          a round can leave the barrel right now
//   onTrigger(r, it) -> bool        trigger PRESS edge: true = fire; false = dry-fire click emitted (or silently blocked)
//                                   a trigger press interrupts an assisted shell-by-shell reload when a round is chambered
//   consumeRound(r, it)             call once per shot fired (cycles the action, locks back on empty)
//   consumeAmount(r, it, amount)    continuous weapons (flame/cryo/beam drain per second x dt)
//   MANUAL events (from the player's hands; each returns true when it did something):
//     pressMagRelease(r, it)        mag/cell/box drop out (box: lid opens too); revolver cylinder swings open;
//                                   double barrel breaks open (spent shells eject)
//     grabFreshMag(r, it)           off hand takes a fresh magazine/cell/box/speedloader at the belt (false + 'deny' if no reserve)
//     insertMag(r, it, oneHanded)   fresh mag reaches the magwell (oneHanded = magwell dipped onto the belt pouch, no
//                                   grab needed); revolver: speedloader into an empty open cylinder
//     insertRound(r, it)            one shell/round/bolt into the tube, open cylinder or open barrels
//     eject(r, it)                  revolver ejector rod (all cases out; live rounds back to the reserve)
//     pullSlide(r, it)              slide/charging handle/pump/crossbow string back (ejects a chambered round)
//     releaseSlide(r, it)           slide forward (from the hand or the slide-release button) / pump forward: chambers
//     closeAction(r, it)            flick the cylinder shut / snap the barrels closed / shut the box lid
//   ASSISTED: startAssisted(r, it, speedMul = 1) plays the same steps on timers (speedMul = RELOAD_GLOBAL.quickHands
//     with the Quick Hands perk). r.assist, r.stepCode ('open','out','in','close','rack','release','eject','loader',
//     'round','wait'), r.stepT / r.stepLen expose progress for hand animation.
//   Queries: needsReload(r, it), busy(r), magOf(it), reserveMax(it), capacity(it), loaded(it), hasChamber(wi),
//     reloadFor(wi) (resolved reload params), fill(it) (full mag + chambered + full reserve; use for buys / Max Ammo),
//     normalize(it) (give legacy items a `chambered` flag).
//   r.parts (read every frame by the gun animator; numbers ease at RELOAD_GLOBAL.partSpeed):
//     slide 0..1 (back), slideLocked bool, mag 0..1 (0 seated, 1 dropped clear), magVisible bool, holding bool (off hand
//     carries a fresh mag/round), hammer 0..1, cylinderOpen 0..1, cylinder (shots fired: rotate drum by
//     cylinder * 2PI / capacity), pump 0..1 (back), breakOpen 0..1, bolt 0..1 (string/bolt back), cell 0..1 (out),
//     cellVisible bool, lid 0..1 (open), charge 0..1 (energy ready level).
//   EVENTS (names passed to onEvent): mag_out mag_grab mag_in slide_back slide_forward slide_release slide_lock
//     cell_out cell_grab cell_in charge charged lid_open box_out box_grab box_in lid_close cylinder_open eject shell_in
//     speedloader cylinder_close hammer pump_back pump_forward break_open break_close bolt_in cock bolt_seat dry_fire
//     deny reload_done
import { WEAPONS } from '../data/weapons.js?v=3';
import { HANDLING, HANDLING_CLASSES, RELOAD_GLOBAL as RG } from '../data/handling.js?v=3';

// ------------------------------------------------------------------------------------------------- type table
// Structural description of each reload type (what it is, not how it feels: timings are in data/handling.js).
const EV_MAG = { out: 'mag_out', grab: 'mag_grab', in: 'mag_in', back: 'slide_back', fwd: 'slide_forward', rel: 'slide_release', lock: 'slide_lock' };
const EV_CELL = { out: 'cell_out', grab: 'cell_grab', in: 'cell_in', charge: 'charge', charged: 'charged' };
const EV_BOX = { open: 'lid_open', out: 'box_out', grab: 'box_grab', in: 'box_in', close: 'lid_close', back: 'slide_back', fwd: 'slide_forward', rel: 'slide_release', lock: 'slide_lock' };
const EV_REV = { open: 'cylinder_open', eject: 'eject', grab: 'mag_grab', in: 'shell_in', loader: 'speedloader', close: 'cylinder_close', hammer: 'hammer' };
const EV_PUMP = { grab: 'mag_grab', in: 'shell_in', back: 'pump_back', fwd: 'pump_forward' };
const EV_BREAK = { open: 'break_open', eject: 'eject', grab: 'mag_grab', in: 'shell_in', close: 'break_close' };
const EV_BOLT = { grab: 'mag_grab', in: 'bolt_in', back: 'cock', fwd: 'bolt_seat' };
const TYPES = {
  mag: { feed: 'detach', open: null, action: 'slide', ev: EV_MAG },
  cell: { feed: 'detach', open: null, action: null, ev: EV_CELL },
  box: { feed: 'detach', open: 'lid', action: 'slide', ev: EV_BOX },
  revolver: { feed: 'single', open: 'cylinder', action: null, ev: EV_REV },
  pump: { feed: 'single', open: null, action: 'pump', ev: EV_PUMP },
  break: { feed: 'single', open: 'break', action: null, ev: EV_BREAK },
  bolt: { feed: 'single', open: null, action: 'pump', ev: EV_BOLT },
  none: { feed: null, open: null, action: null, ev: {} },
};

// resolved reload params per weapon index: { type, kind (TYPES entry), chamber, lockBack, loader, charge, autoCycle,
// cycleTime, steps }
const RCACHE = [];
export function reloadFor(wi) {
  let p = RCACHE[wi]; if (p) return p;
  const w = WEAPONS[wi], entry = HANDLING[w.id] || { class: 'pistol' }, cls = HANDLING_CLASSES[entry.class] || HANDLING_CLASSES.pistol;
  const src = Object.assign({}, cls.reload, entry.reload || {}); src.steps = Object.assign({}, cls.reload.steps, (entry.reload && entry.reload.steps) || {});
  const type = w.kind === 'melee' ? 'none' : src.type || 'mag';
  const kindName = type === 'shell' ? (src.action === 'break' ? 'break' : 'pump') : type;
  p = {
    type, kindName, kind: TYPES[kindName] || TYPES.mag,
    chamber: !!src.chamber && (kindName === 'mag' || kindName === 'pump' || kindName === 'bolt' || kindName === 'box'),
    lockBack: !!src.lockBack, loader: !!src.loader, charge: src.charge || 0,
    autoCycle: !!src.autoCycle, cycleTime: src.cycleTime || 0.4, steps: src.steps,
  };
  RCACHE[wi] = p; return p;
}
export function rebuildReload() { RCACHE.length = 0; }

// ------------------------------------------------------------------------------------------------- item helpers
export const magOf = (it) => Math.round(WEAPONS[it.wi].mag * (it.tier ? 1.5 : 1));
export const reserveMax = (it) => (WEAPONS[it.wi].reserve === Infinity ? Infinity : magOf(it) * WEAPONS[it.wi].reserve);
export const hasChamber = (wi) => reloadFor(wi).chamber;
export const capacity = (it) => magOf(it) + (hasChamber(it.wi) ? 1 : 0);
export const loaded = (it) => it.ammo + (it.chambered ? 1 : 0);
export function normalize(it) { if (typeof it.chambered !== 'boolean') it.chambered = hasChamber(it.wi) && it.ammo > 0; return it; }
export function fill(it) { it.ammo = magOf(it); it.reserve = reserveMax(it); it.chambered = hasChamber(it.wi); return it; }

// ------------------------------------------------------------------------------------------------- machine
export function createReload(onEvent = null) {
  return {
    onEvent, wi: -1, p: null, k: TYPES.none, autoCycle: true, speedMul: 1,
    magIn: true, holding: false, slideBack: false, slideLocked: false, isOpen: false, empty: 0, outRounds: 0, outValid: false,
    chargeT: 0, cycleT: 0, cycleBack: false, kick: 0, shotsFired: 0,
    assist: false, stepCode: '', stepT: 0, stepLen: 0, didInsert: false, didEject: false,
    parts: { slide: 0, slideLocked: false, mag: 0, magVisible: true, holding: false, hammer: 0, cylinderOpen: 0, cylinder: 0, pump: 0, breakOpen: 0, bolt: 0, cell: 0, cellVisible: true, lid: 0, charge: 1 },
  };
}
const emit = (r, name) => { if (name && r.onEvent) r.onEvent(name, r); };

export function attach(r, it) {
  normalize(it);
  r.wi = it.wi; r.p = reloadFor(it.wi); r.k = r.p.kind;
  r.magIn = true; r.holding = false; r.slideBack = false; r.isOpen = false; r.empty = 0; r.outRounds = 0; r.outValid = false;
  r.chargeT = 0; r.cycleT = 0; r.cycleBack = false; r.kick = 0; r.assist = false; r.stepCode = ''; r.stepT = 0; r.stepLen = 0;
  r.slideLocked = r.p.chamber && r.p.lockBack && !it.chambered && it.ammo <= 0;
  if (!r.p.chamber) it.chambered = false;
  snapParts(r, it); return r;
}

// ---- primitives (no checks beyond what keeps counts sane; the public events check the preconditions)
function take(it, n) { const t = Math.min(n, it.reserve); it.reserve -= t; return t; }
function giveBack(it, n) { if (n > 0) it.reserve += n; }
function chamberFromMag(r, it) { // action closes: strip a round from the mag/tube if there is one
  if ((r.k.feed !== 'detach' || r.magIn) && it.ammo >= 1) { it.ammo -= 1; it.chambered = true; return true; }
  return false;
}

// ------------------------------------------------------------------------------------------------- firing
export function canFire(r, it) {
  const p = r.p; if (!p || p.type === 'none' || r.assist || r.isOpen || r.chargeT > 0 || r.cycleT > 0) return false;
  if (p.chamber) return !!it.chambered && !r.slideBack;
  if (r.k.feed === 'detach' && !r.magIn) return false;
  return it.ammo > 0;
}
export function onTrigger(r, it) {
  const p = r.p; if (!p || p.type === 'none') return false;
  if (r.assist) { // shell-by-shell reloads can be cut short by the trigger when a round is chambered
    if (r.k.feed === 'single' && r.k.action === 'pump' && it.chambered && !r.slideBack) { r.assist = false; r.stepCode = ''; r.holding = false; }
    else return false;
  }
  if (canFire(r, it)) return true;
  if (r.isOpen || r.cycleT > 0 || r.slideBack) return false; // nothing to click against
  emit(r, 'dry_fire'); if (p.kindName === 'revolver') { r.kick = 1; emit(r, r.k.ev.hammer); }
  return false;
}
export function consumeRound(r, it) {
  const p = r.p; if (!p) return;
  r.kick = 1; r.shotsFired++;
  if (p.chamber) {
    it.chambered = false;
    if (r.k.action === 'slide') { // self-loading: the slide cycles and strips the next round, or locks back on empty
      if (!chamberFromMag(r, it) && p.lockBack) { r.slideLocked = true; emit(r, r.k.ev.lock); }
    } else if (p.autoCycle && r.autoCycle) { r.cycleT = p.cycleTime; r.cycleBack = false; }
  } else it.ammo = Math.max(0, it.ammo - 1);
}
export function consumeAmount(r, it, amount) { it.ammo = Math.max(0, it.ammo - amount); if (r) r.kick = 1; }

// ------------------------------------------------------------------------------------------------- manual events
export function pressMagRelease(r, it) {
  const k = r.k, p = r.p; if (!p || p.type === 'none') return false;
  if (k.feed === 'detach') {
    if (k.open === 'lid' && !r.isOpen) { r.isOpen = true; emit(r, k.ev.open); }
    if (!r.magIn) return k.open === 'lid';
    r.outRounds = it.ammo; r.outValid = true; if (RG.keepPartialMags) giveBack(it, it.ammo); it.ammo = 0; r.magIn = false; r.didInsert = false;
    emit(r, k.ev.out); return true;
  }
  if (k.open && !r.isOpen) {
    r.isOpen = true; emit(r, k.ev.open);
    if (k.open === 'break') { const spent = magOf(it) - it.ammo - r.empty; if (spent > 0) { r.empty += spent; emit(r, k.ev.eject); } }
    return true;
  }
  return false;
}
export function eject(r, it) {
  const k = r.k; if (!k.open || k.feed !== 'single' || !r.isOpen) return false;
  if (RG.keepEjectedRounds) giveBack(it, it.ammo); it.ammo = 0; r.empty = magOf(it); r.didEject = true; emit(r, k.ev.eject); return true;
}
export function grabFreshMag(r, it) {
  const p = r.p; if (!p || p.type === 'none') return false;
  if (r.holding) return true;
  if (!(it.reserve > 0)) { emit(r, 'deny'); return false; }
  r.holding = true; emit(r, r.k.ev.grab); return true;
}
export function insertMag(r, it, oneHanded = false) {
  const k = r.k, p = r.p; if (!p || p.type === 'none') return false;
  if (k.feed === 'single') {
    if (p.loader && r.isOpen && r.empty >= magOf(it) && it.ammo === 0) {
      if (!(it.reserve > 0)) { emit(r, 'deny'); return false; }
      it.ammo = take(it, magOf(it)); r.empty = magOf(it) - it.ammo; r.holding = false; r.didInsert = true; emit(r, k.ev.loader); return true;
    }
    return insertRound(r, it);
  }
  if (r.magIn || (k.open === 'lid' && !r.isOpen) || !(r.holding || oneHanded)) return false;
  if (!(it.reserve > 0)) { r.holding = false; emit(r, 'deny'); return false; }
  it.ammo = take(it, magOf(it)); r.magIn = true; r.holding = false; r.didInsert = true; r.outValid = false; emit(r, k.ev.in);
  if (p.type === 'cell' && p.charge > 0) { r.chargeT = p.charge * r.speedMul; emit(r, k.ev.charge); }
  return true;
}
export function insertRound(r, it) {
  const k = r.k, p = r.p; if (!p || k.feed !== 'single' || !(it.reserve >= 1)) return false;
  if (k.open) { if (!r.isOpen || r.empty <= 0) return false; r.empty--; }
  else if (it.ammo >= magOf(it) || r.cycleT > 0) return false;
  it.reserve -= 1; it.ammo += 1; r.holding = false; r.didInsert = true; emit(r, k.ev.in); return true;
}
export function pullSlide(r, it) {
  const k = r.k, p = r.p; if (!p || !k.action || !p.chamber || r.slideBack || r.cycleT > 0) return false;
  r.slideBack = true;
  if (r.slideLocked) r.slideLocked = false; // the hand now holds what the lock was holding
  else if (it.chambered) { it.chambered = false; if (RG.keepEjectedRounds) giveBack(it, 1); }
  emit(r, k.ev.back); return true;
}
export function releaseSlide(r, it) {
  const k = r.k, p = r.p; if (!p || !k.action || !p.chamber) return false;
  if (!r.slideBack && !r.slideLocked) return false;
  const fromLock = r.slideLocked && !r.slideBack; r.slideBack = false; r.slideLocked = false;
  if (chamberFromMag(r, it)) emit(r, fromLock ? k.ev.rel || k.ev.fwd : k.ev.fwd);
  else if (k.action === 'slide' && p.lockBack && r.magIn && it.ammo <= 0) { r.slideLocked = true; emit(r, k.ev.lock); } // the follower catches it
  else emit(r, k.ev.fwd);
  return true;
}
export function closeAction(r, it) {
  const k = r.k; if (!k.open || !r.isOpen) return false;
  if (k.open === 'lid' && !r.magIn) return false; // the lid needs a box under it
  r.isOpen = false; emit(r, k.ev.close); return true;
}

// ------------------------------------------------------------------------------------------------- queries
export function busy(r) { return r.assist || r.isOpen || r.slideBack || r.chargeT > 0 || (r.k.feed === 'detach' && !r.magIn); }
export function needsReload(r, it) {
  const p = r.p; if (!p || p.type === 'none') return false;
  if (r.isOpen || r.slideBack || (r.k.feed === 'detach' && !r.magIn)) return true;
  if (p.chamber && !it.chambered && it.ammo >= 1) return true; // just needs racking
  return it.ammo < magOf(it) && it.reserve >= (r.k.feed === 'detach' ? 1e-6 : 1);
}

// ------------------------------------------------------------------------------------------------- assisted
export function startAssisted(r, it, speedMul = 1) {
  if (!r.p || r.p.type === 'none' || r.assist) return false;
  if (!needsReload(r, it)) { if (it.ammo < magOf(it) && !(it.reserve > 0)) emit(r, 'deny'); return false; }
  r.assist = true; r.speedMul = speedMul; r.didInsert = false; r.didEject = false; r.stepCode = ''; r.stepT = 0; r.stepLen = 0;
  nextStep(r, it); return true;
}
function plan(r, it) { // the next assisted step for the current state ('' = done)
  const k = r.k, p = r.p, mag = magOf(it);
  if (k.feed === 'detach') {
    const refill = !r.didInsert && it.ammo < mag && it.reserve > 0;
    if (k.open === 'lid' && !r.isOpen && (refill || !r.magIn)) return 'open';
    if (r.magIn && refill) return 'out';
    if (!r.magIn) return it.reserve > 0 ? 'in' : '';
    if (r.isOpen) return 'close';
    if (p.chamber && !it.chambered && it.ammo >= 1) return r.slideLocked ? 'release' : 'rack';
    if (r.slideBack) return 'release';
    if (r.chargeT > 0) return 'wait';
    return '';
  }
  if (k.open) {
    const want = it.ammo < mag && it.reserve >= 1;
    if (!r.isOpen) return want && !r.didInsert ? 'open' : '';
    const spent = mag - it.ammo - r.empty;
    if (p.loader && !r.didEject && !r.didInsert && spent > 0 && k.open === 'cylinder') return 'eject';
    if (p.loader && r.empty >= mag && it.ammo === 0 && it.reserve > 0 && !r.didInsert) return 'loader';
    if (r.empty > 0 && it.reserve >= 1) return 'round';
    return 'close';
  }
  if (r.slideBack) return 'release';
  if (p.chamber && !it.chambered && it.ammo >= 1) return 'rack'; // chamber the first shell, then top the tube up
  if (it.ammo < mag && it.reserve >= 1) return 'round';
  return '';
}
const START_EFFECT = { open: true, out: true, eject: true, rack: true };
function nextStep(r, it) {
  const code = plan(r, it);
  if (!code) { r.assist = false; r.stepCode = ''; r.holding = false; emit(r, 'reload_done'); return; }
  const s = r.p.steps;
  r.stepCode = code; r.stepT = 0;
  r.stepLen = code === 'wait' ? r.chargeT : (s[code === 'round' ? 'insert' : code] || 0.25) * r.speedMul;
  if (code === 'in' || code === 'loader' || code === 'round') { if (!r.holding) { r.holding = true; emit(r, r.k.ev.grab); } }
  if (START_EFFECT[code]) applyStep(r, it, code, true);
}
function applyStep(r, it, code, atStart) {
  switch (code) {
    case 'open': if (r.k.feed === 'detach') { if (!r.isOpen) { r.isOpen = true; emit(r, r.k.ev.open); } } else pressMagRelease(r, it); break;
    case 'out': pressMagRelease(r, it); break;
    case 'eject': eject(r, it); break;
    case 'in': if (!insertMag(r, it, true)) r.didInsert = true; break;
    case 'loader': if (!insertMag(r, it, true)) r.didInsert = true; break;
    case 'round': if (!insertRound(r, it)) r.didInsert = true; break;
    case 'close': closeAction(r, it); break;
    case 'rack': if (atStart) pullSlide(r, it); else releaseSlide(r, it); break;
    case 'release': releaseSlide(r, it); break;
    default: break;
  }
}
function finishStep(r, it) {
  const code = r.stepCode;
  if (!START_EFFECT[code] || code === 'rack') applyStep(r, it, code, false);
  nextStep(r, it);
}

// ------------------------------------------------------------------------------------------------- abort / step
export function abort(r, it) {
  if (!r.p) return;
  r.assist = false; r.stepCode = ''; r.holding = false;
  if (r.k.feed === 'detach' && !r.magIn) { // put the old magazine back as it was: nothing gained or lost
    if (r.outValid) { if (RG.keepPartialMags) it.ammo = take(it, r.outRounds); else it.ammo = r.outRounds; } else it.ammo = 0;
    r.magIn = true; r.outValid = false;
  }
  if (r.isOpen) r.isOpen = false;
  if (r.slideBack) { r.slideBack = false; chamberFromMag(r, it); }
  if (r.cycleT > 0) { r.cycleT = 0; if (!it.chambered) chamberFromMag(r, it); }
  r.chargeT = 0; r.empty = 0;
  if (r.p.chamber && !it.chambered && it.ammo <= 0 && r.p.lockBack) r.slideLocked = true;
}
export function step(r, it, dt) {
  const p = r.p; if (!p) return;
  if (r.chargeT > 0) { r.chargeT -= dt; if (r.chargeT <= 0) { r.chargeT = 0; emit(r, r.k.ev.charged); } }
  if (r.cycleT > 0) { // pump / crossbow working itself after a shot
    r.cycleT -= dt;
    if (!r.cycleBack && r.cycleT <= p.cycleTime * 0.5) { r.cycleBack = true; r.slideBack = true; emit(r, r.k.ev.back); }
    if (r.cycleT <= 0) { r.cycleT = 0; r.cycleBack = false; r.slideBack = false; chamberFromMag(r, it); emit(r, r.k.ev.fwd); }
  }
  if (r.assist) { r.stepT += dt; let n = 0; while (r.assist && r.stepT >= r.stepLen && n++ < 16) { const carry = r.stepT - r.stepLen; finishStep(r, it); r.stepT = carry; } }
  animateParts(r, it, dt);
}

// ------------------------------------------------------------------------------------------------- moving parts
function targets(r, it, P, snap, dt) {
  const p = r.p, kind = p.kindName, k = Math.min(1, dt * RG.partSpeed), e = (cur, to) => (snap ? to : cur + (to - cur) * k);
  r.kick = snap ? 0 : Math.max(0, r.kick - dt * RG.kickDecay);
  const back = r.slideBack || r.slideLocked ? 1 : 0;
  P.slideLocked = r.slideLocked;
  P.slide = kind === 'mag' || kind === 'box' ? Math.max(e(P.slide, back), p.chamber ? r.kick : 0) : 0;
  P.pump = kind === 'pump' ? e(P.pump, r.slideBack ? 1 : 0) : 0;
  P.bolt = kind === 'bolt' ? e(P.bolt, r.slideBack || !it.chambered ? 1 : 0) : kind === 'box' ? P.slide : 0;
  P.hammer = kind === 'revolver' ? r.kick : 0;
  P.cylinder = r.shotsFired;
  P.cylinderOpen = kind === 'revolver' ? e(P.cylinderOpen, r.isOpen ? 1 : 0) : 0;
  P.breakOpen = kind === 'break' ? e(P.breakOpen, r.isOpen ? 1 : 0) : 0;
  P.lid = kind === 'box' ? e(P.lid, r.isOpen ? 1 : 0) : 0;
  const out = r.magIn ? 0 : 1;
  if (kind === 'cell') { P.cell = e(P.cell, out); P.cellVisible = r.magIn; P.mag = 0; P.magVisible = true; }
  else { P.mag = r.k.feed === 'detach' ? e(P.mag, out) : 0; P.magVisible = r.k.feed !== 'detach' || r.magIn; P.cell = 0; P.cellVisible = true; }
  P.holding = r.holding;
  P.charge = p.type === 'cell' ? (!r.magIn ? 0 : r.chargeT > 0 ? 1 - r.chargeT / Math.max(1e-3, p.charge * r.speedMul) : it.ammo > 0 ? 1 : 0.15) : 1;
}
function snapParts(r, it) { targets(r, it, r.parts, true, 0); }
function animateParts(r, it, dt) { targets(r, it, r.parts, false, dt); }
