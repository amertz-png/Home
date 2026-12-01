// Breach Night — environment glue (System 5): owns the night yard, the opening dressing and the reactive props for the
// current room, and drives the ambience beds and reverb from the game phase and the state of the boards.
//
//   const env = createEnvironment({ scene, materials, fx, audio, mood, settings })
//   env.build(R)                      after every room build (main.js buildRoom): disposes the previous room's modules
//                                     (they add themselves to `scene`, so disposeTree(room) never frees them) and builds new
//   env.update(dt, t)                 every frame: yard / dressing / props, ambience phase + board state (no allocation)
//   env.setQuality(q)                 ctx.quality changed (tier object)
//   env.clear()                       new game / clearField: props back home, rubble gone, plank wear reset
//   env.rayProps(o, d, maxT) -> t     ctx.fn.rayProps (weapon/fire.js): distance to the first prop or Infinity;
//                                     env.rayProps.hit = { p, n, surface, pen, prop } (reused)
//   env.hitProp(prop, point, dir, power)   ctx.fn.hitProp
//   env.boardHit(op, plank, amount)   a board took a hit (main.js hitPlank): the work light near it swings, board wear
//   env.plankBroken(op, plank, pos)   a board was torn off: rubble + loose boards (dressing), the opening opens up
//   env.repaired(plank)               a board went back up (wear partly kept)
//   env.startAmbience()               once a session starts (after an AudioContext exists); retried on phase changes
//   env.yard / env.dressing / env.props   the live modules (tests, debug); env.phase (current ambience phase name)
//
// Ambience (core/audio.js): one indoor room-tone bed plus a wind + distant-horde pair per opening, placed
// AMBIENCE.outdoorSourceBack metres outside it and muffled by the boards still up. Levels per phase from
// data/environment.js AMBIENCE (menu / intermission / wave / waveLate / over), the horde rising with the round.
// Reverb zones: the room's indoor reverb thins out as the openings are torn open (AMBIENCE.reverbOpenCut); sources out
// in the yard (zombies outside) use a small send (AMBIENCE.yardSend, read by zombie/ai.js) instead of the room's.
import * as THREE from 'three';
import { AMBIENCE, ENV_GAME } from '../data/environment.js?v=3';
import { AUDIO_GAME } from '../data/tuning.js?v=3';
import { MATERIAL_PEN } from '../data/weapons.js?v=3';
import { FOG } from '../gfx.js?v=3';
import { createYard } from './yard.js?v=3';
import { createDressing } from './dressing.js?v=3';
import { createProps } from './props.js?v=3';

const MAX_AMB = 8;

export function createEnvironment({ scene, materials, fx, audio, mood, settings, ctx, aliveCount = () => 0 }) {
  let yard = null, dressing = null, props = null, R = null;
  const fogColor = new THREE.Color().copy(FOG).multiplyScalar(ENV_GAME.yardFogGain);
  const PEN = { glass: MATERIAL_PEN.glass ?? 0.1, metal: MATERIAL_PEN.prop ?? 0.5, wood: MATERIAL_PEN.prop ?? 0.5, cardboard: ENV_GAME.cardboardPen };
  const rayHit = { p: new THREE.Vector3(), n: new THREE.Vector3(), surface: '', pen: 0, prop: null, rec: null };
  const ambList = Array.from({ length: MAX_AMB }, () => ({ x: 0, y: 0, z: 0, open: 1 }));
  const ambView = []; // the first n entries of ambList (reused)
  const amb = { phase: '', key: -1, started: false, pending: false, boards: -1, retryAt: 0 };

  function disposeModules() {
    if (yard) { yard.dispose(); yard = null; }
    if (dressing) { dressing.dispose(); dressing = null; }
    if (props) { props.dispose(); props = null; }
  }
  function build(room) {
    disposeModules(); R = room;
    if (!R.openings.length) return;
    const q = ctx.quality;
    yard = createYard(scene, R.openings, { quality: q, materials, walls: R.walls, ceilY: R.ceil, fogColor });
    dressing = createDressing(scene, R.openings, { materials, fx });
    props = createProps(scene, R.walls, R.openings, { materials, fx, audio, quality: q, stations: R.stations, ceilY: R.ceil, onFlicker });
    amb.boards = -1; // re-place the per-opening beds on the next update
    for (const op of R.openings) for (const p of op.planks) wear(p, 0);
  }

  // ---- the swinging work light flickers: the room's darkness lifts with each bright stutter (settings.flash scales it)
  function onFlicker(level) {
    const F = ENV_GAME.flicker, s = settings.flash;
    if (level >= 1 || s <= 0 || level < F.minLevel) return;
    const amt = F.flash * level * s; if (mood.uniforms.uFlash.value < amt) mood.flash(amt, F.life);
  }

  // ---- props as a bullet target (weapon/fire.js hook)
  function rayProps(o, d, maxT) {
    if (!props) return Infinity;
    const r = props.raycast(o, d, maxT); if (!r) return Infinity;
    rayHit.p.copy(r.point); rayHit.n.copy(r.normal); rayHit.surface = r.surface; rayHit.prop = r.prop; rayHit.rec = r; rayHit.pen = PEN[r.surface] ?? MATERIAL_PEN.prop;
    return r.t;
  }
  rayProps.hit = rayHit;
  function hitProp(prop, point, dir, power) {
    if (!props) return; const r = rayHit.rec; if (!r || r.prop !== prop) return; // the record is the one rayProps just filled
    r.point.copy(point); props.hit(r, dir, power);
  }

  // ---- boards: wear, the work light, dressing
  const W = ENV_GAME.wear, _col = new THREE.Color();
  function wear(p, w) { // darkens + reddens a board as it is beaten (vertex colours, per-vertex variation fixed at build)
    p.wear = w; const c = p.mesh.geometry.attributes.color; if (!c) return; const n = p.mesh.userData.wearNoise;
    for (let i = 0; i < c.count; i++) {
      const k = w * (W.dark[0] + (W.dark[1] - W.dark[0]) * (n ? n[i] : 0.5));
      _col.setRGB(1 - k, 1 - k * (1 + W.blood), 1 - k * (1 + W.blood * 1.2)); c.setXYZ(i, _col.r, Math.max(0, _col.g), Math.max(0, _col.b));
    }
    c.needsUpdate = true;
  }
  function boardHit(op, p, amount) {
    if (props) props.boardHit(op, Math.min(1, ENV_GAME.boardKick * amount));
    wear(p, Math.min(1, (p.wear || 0) + amount * W.perHit));
  }
  function plankBroken(op, p, pos) {
    if (props) props.boardHit(op, 1);
    if (dressing) dressing.onPlankBroken(op, op.planks.indexOf(p), pos);
  }
  function repaired(p) { wear(p, (p.wear || 0) * W.repairKeep); }
  function clear() {
    if (props) props.clear(); if (dressing) dressing.clear();
    if (R) for (const op of R.openings) for (const p of op.planks) wear(p, 0);
  }
  function setQuality(q) { if (yard) yard.setQuality(q); if (props) props.setQuality(q); }

  // ---- ambience
  function startAmbience() {
    if (amb.started || amb.pending || !audio.ctx) return;
    amb.pending = true; amb.retryAt = ctx.time.t + ENV_GAME.ambienceRetry;
    audio.startAmbience(AMBIENCE[amb.phase || 'menu']).then(() => {
      amb.pending = false; amb.started = audio.ambienceOn; if (amb.started) { amb.boards = -1; amb.key = -1; }
    }, () => { amb.pending = false; });
  }
  function phaseOf(G) {
    if (G.paused || G.state === 'menu' || G.state === 'scan') return 'menu';
    if (G.state === 'over') return 'over';
    if (G.state === 'intermission') return 'intermission';
    const s = G.spec; return s && (G.toSpawn <= s.count * AMBIENCE.lateShare || aliveCount() >= AMBIENCE.lateAlive) ? 'waveLate' : 'wave';
  }
  const levels = { room: 0, wind: 0, horde: 0 };
  function applyPhase(G) {
    const L = AMBIENCE[amb.phase], H = AMBIENCE.hordeRound, k = G.state === 'menu' || G.state === 'scan' ? 1 : Math.min(H.max, H.base + H.perRound * Math.max(0, G.round - 1));
    levels.room = L.room; levels.wind = L.wind; levels.horde = L.horde * k; audio.setAmbience(levels);
  }
  function updateAmbience(G) {
    const ph = phaseOf(G), key = (G.round << 4) | 0;
    if (ph !== amb.phase || (amb.started && key !== amb.key)) {
      const changed = ph !== amb.phase; amb.phase = ph; amb.key = key;
      if (amb.started) applyPhase(G); else if (changed) startAmbience();
    }
    if (!amb.started && !amb.pending && audio.ctx && ctx.time.t > amb.retryAt) startAmbience(); // no AudioContext yet, or the beds were not baked
    // boards left per opening -> how open each outdoor bed is, and how much of the room's reverb is left
    if (!R) return; let sig = 0; for (let i = 0; i < R.openings.length; i++) { const op = R.openings[i]; for (const p of op.planks) if (p.hp > 0) sig += 1 + i * 7; }
    if (sig === amb.boards) return; amb.boards = sig;
    const n = Math.min(MAX_AMB, R.openings.length); let openSum = 0; ambView.length = 0;
    for (let i = 0; i < n; i++) {
      const op = R.openings[i], a = ambList[i]; let left = 0; for (const p of op.planks) if (p.hp > 0) left++;
      const frac = op.planks.length ? left / op.planks.length : 0; a.open = 1 - frac * AMBIENCE.boardDamp; openSum += 1 - frac;
      a.x = op.pos.x - op.n.x * AMBIENCE.outdoorSourceBack; a.y = AMBIENCE.openingY; a.z = op.pos.z - op.n.z * AMBIENCE.outdoorSourceBack; ambView.push(a);
    }
    if (amb.started) audio.setOpenings(ambView);
    audio.setReverb('indoor', AUDIO_GAME.reverbIndoor * (1 - AMBIENCE.reverbOpenCut * (n ? openSum / n : 0)));
  }

  function update(dt, t) {
    if (yard) yard.update(dt, t);
    if (dressing) dressing.update(dt);
    if (props) props.update(dt);
    updateAmbience(ctx.G);
  }

  return {
    build, update, setQuality, clear, rayProps, hitProp, boardHit, plankBroken, repaired, startAmbience, dispose: disposeModules,
    get yard() { return yard; }, get dressing() { return dressing; }, get props() { return props; }, get phase() { return amb.phase; }, get ambience() { return amb; },
  };
}
