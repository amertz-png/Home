// core/audio.js — Breach Night audio engine (Web Audio, no dependencies besides the weapon table).
//
// One instance lives at ctx.audio. Game code names EVENTS ('gun.pistol', 'foley.magInsert', 'zom.walker.growl', ...)
// and never builds node graphs itself. See ARCHITECTURE.md section 8 for the contract.
//
//   const audio = new AudioEngine();                 // nothing happens until the first user gesture
//   audio.resume();                                  // from a gesture: creates the AudioContext, then lazily loads
//                                                    // assets/audio/manifest.json + samples and bakes synthesis
//   audio.setQuality(ctx.quality);                   // voices, hrtfVoices, reverb
//   audio.setListener(camera);                       // every frame
//   audio.update();                                  // every frame: frees finished voices, re-ranks HRTF voices
//   audio.play('imp.flesh', x, y, z, { gain, pitch, occlusion, variant, priority });   // x omitted = head-locked
//   audio.gunshot(weapon, x, y, z, { tier, indoor });                                // x omitted = the player's own
//   const h = audio.loop('loop.flame', { gain }); h.set(x, y, z, occlusion, gain); h.stop();
//   audio.setReverb('indoor' | 'outdoor', amount); audio.setVolume(0..1);
//   const sfx = createCompatSfx(audio);              // drop-in for xrkit's Sfx: tone(), burst(), resume(), setListener()
//
// HOW IT WORKS
//   Each event has a synthesis recipe (pure function building a graph on any BaseAudioContext) and optionally
//   recorded samples. After the first gesture the recipes are baked through OfflineAudioContext into a few
//   normalised mono buffers, so a playing voice is BufferSource -> voice gain -> pooled slot. Recorded samples
//   (assets/audio/manifest.json) replace the baked buffers of their event. Until an event is baked the recipe is
//   built live for that voice (10-25 nodes instead of 2). Missing or undecodable files are skipped silently.
//
//   Mixer: voice -> slot [occlusion gain -> low-pass -> PannerNode] -> bus (weapons|creatures|impacts|ambience|ui)
//   -> master -> low cut -> compressor -> soft clipper (bound AUDIO_MIX.clip) -> destination. creatures/impacts/
//   ambience pass a duck gain that each first-person shot dips briefly. Every slot has a send into ONE shared
//   ConvolverNode whose impulse response is generated (indoor: from room size; outdoor: yard with slap-back).
//
//   Voice pool: quality.voices slots in total (head-locked + positional), priority stealing (lowest priority, then
//   the voice closest to finishing; never a higher priority), per-event instance caps (oldest is choked), and a
//   hard cap including voices still fading out. All positional slots have a PannerNode; update() keeps only the
//   quality.hrtfVoices nearest ones on HRTF and the rest on equal-power.
//
//   Gunshots are layered in ONE voice: body (recorded sample or synthesis) + synthesised trigger click and action
//   cycling + sub thump scaled per class + optional Overclock tier layer, with a reverb send per environment and
//   per-shot pitch/level jitter. Layer settings: GUN_LAYERS (per class) overridden by weapon.audio (data/weapons.js).
//
// Allocation: setup (init, setQuality, loading, baking) allocates freely. Per frame, update() and setListener()
// allocate nothing; starting a voice creates its Web Audio nodes and one small handle object.

import { WEAPONS } from '../data/weapons.js?v=3';

// Global mix constants (kept here because the engine must run without the rest of the game; pass overrides to the
// constructor, e.g. new AudioEngine({ masterGain: 0.7 }), if the tuning page wants to own them).
export const AUDIO_MIX = {
  masterGain: 0.8,        // master level before the limiter, multiplied by setVolume()
  lowCut: 40,             // Hz, master high-pass (headset speakers cannot reproduce below this)
  compThreshold: -10, compKnee: 6, compRatio: 12, compAttack: 0.002, compRelease: 0.12,
  clip: 0.97,             // soft-clipper hard bound
  reverbAmount: 0.5,      // default wet return level
  room: { width: 4, depth: 3.6, height: 2.5, absorption: 0.2 }, // default indoor IR room (metres)
  duckDepth: 0.6,         // world level during the player's own shot
  duckRelease: 0.12,      // s, time constant of the duck recovery
  refDistance: 1.2, rolloff: 1.1, maxDistance: 40,             // PannerNode distance model (inverse)
  occlusionMinHz: 380,    // low-pass corner at occlusion 1
  occlusionGainCut: 0.7,  // gain removed at occlusion 1 (0.7 = -10.5 dB)
  maxDying: 12,           // extra voices allowed while fading out after a steal or choke
  hrtfMinPrio: 2,         // positional voices below this priority never take HRTF
  flatShare: 0.3, flatMin: 4, flatMax: 10,                     // head-locked share of quality.voices
  rankInterval: 0.1,      // s between HRTF re-rankings in update()
  maxOpenings: 4,         // ambience emitters at doors/windows
  manifest: 'assets/audio/manifest.json',                      // relative to zombies/
};

// ---------------------------------------------------------------------------------------------
// Synthesis (recipes validated in the Phase 0 audio spike).
// ---------------------------------------------------------------------------------------------
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const dbToLin = (d) => Math.pow(10, d / 20);
function rng32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function pw(pts, u) { // piecewise-linear lookup; pts = [[u,v],...] or [v0,v1,...] (equally spaced)
  if (typeof pts[0] === 'number') { const x = clamp(u, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(x)); return lerp(pts[i], pts[i + 1], x - i); }
  for (let i = 1; i < pts.length; i++) if (u <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; return lerp(a[1], b[1], (u - a[0]) / Math.max(1e-6, b[0] - a[0])); }
  return pts[pts.length - 1][1];
}
function randCurve(r, n, lo, hi, smooth = 0.6) { const c = new Float32Array(n); let v = r(); for (let i = 0; i < n; i++) { v = v * smooth + r() * (1 - smooth); c[i] = lo + (hi - lo) * clamp((v - 0.5) * 1.8 + 0.5, 0, 1); } return c; }

// ---------------------------------------------------------------------------------------------
// Synthesis primitives.  S = { ac, out, noise, rng, srcs:[], c:{n} }  (c.n counts created nodes)
// ---------------------------------------------------------------------------------------------
const mk = (S, n) => { S.c.n++; return n; };
const sub = (S, out) => ({ ac: S.ac, out, noise: S.noise, rng: S.rng, srcs: S.srcs, c: S.c });
function gainN(S, v) { const g = mk(S, S.ac.createGain()); g.gain.value = v; return g; }
function biq(S, type, f, q = 0.7) { const b = mk(S, S.ac.createBiquadFilter()); b.type = type; b.frequency.value = Math.min(f, S.ac.sampleRate * 0.45); b.Q.value = q; return b; }
function noiseSrc(S, t, dur, rate = 1) { const s = mk(S, S.ac.createBufferSource()); s.buffer = S.noise; s.loop = true; s.playbackRate.value = rate; s.start(t, S.rng() * 1.7); s.stop(t + dur); S.srcs.push(s); return s; }
function oscN(S, type, f, t, dur) { const o = mk(S, S.ac.createOscillator()); o.type = type; o.frequency.value = f; o.start(t); o.stop(t + dur); S.srcs.push(o); return o; }
// attack / hold / exponential decay to -60 dB over `dur`, then to true zero. Returns the end time.
function ahd(p, t, gain, atk, hold, dur) { p.setValueAtTime(0, t); p.linearRampToValueAtTime(gain, t + atk); if (hold > 0) p.setValueAtTime(gain, t + atk + hold); p.exponentialRampToValueAtTime(gain * 0.001, t + atk + hold + dur); p.linearRampToValueAtTime(0, t + atk + hold + dur + 0.004); return t + atk + hold + dur + 0.006; }
const fq = (S, f) => Math.min(f, S.ac.sampleRate * 0.45);
/** Filtered noise burst. */
function nz(S, t, o) {
  const { dur, f = 2000, fEnd = 0, q = 0.7, type = 'bandpass', gain = 1, atk = 0.001, hold = 0, hp = 0, rate = 1 } = o;
  if (gain <= 0) return;
  const end = t + atk + hold + dur + 0.006, src = noiseSrc(S, t, end - t + 0.01, rate), flt = biq(S, type, f, q), g = gainN(S, 0);
  flt.frequency.setValueAtTime(fq(S, f), t); if (fEnd) flt.frequency.exponentialRampToValueAtTime(fq(S, fEnd), t + atk + hold + dur);
  ahd(g.gain, t, gain, atk, hold, dur); src.connect(flt);
  if (hp) { const h = biq(S, 'highpass', hp, 0.7); flt.connect(h); h.connect(g); } else flt.connect(g);
  g.connect(o.out || S.out);
}
/** Decaying oscillator with optional pitch sweep. */
function tn(S, t, o) {
  const { f, fEnd = 0, dur, gain = 1, type = 'sine', atk = 0.001, hold = 0, sweep = 0 } = o;
  if (gain <= 0 || f >= S.ac.sampleRate * 0.49) return;
  const end = t + atk + hold + dur + 0.006, osc = oscN(S, type, f, t, end - t + 0.01), g = gainN(S, 0);
  osc.frequency.setValueAtTime(f, t); if (fEnd) osc.frequency.exponentialRampToValueAtTime(fEnd, t + (sweep || dur));
  ahd(g.gain, t, gain, atk, hold, dur); osc.connect(g); g.connect(o.out || S.out);
}
/** Sum of decaying partials (metal / brass ring). */
function modal(S, t, o) { const { freqs, dur, gain = 1, out } = o; freqs.forEach((f, i) => tn(S, t, { f, dur: dur / (1 + i * 0.35), gain: gain / Math.pow(i + 1, 0.6), atk: 0.0004, out })); }
const _curves = new Map();
function drive(S, k) { // soft saturation: out = tanh(k * in) for |in| <= 2.5
  let c = _curves.get(k); if (!c) { c = new Float32Array(1025); for (let i = 0; i < 1025; i++) c[i] = Math.tanh(k * 2.5 * (i / 512 - 1)); _curves.set(k, c); }
  const pre = gainN(S, 0.4), ws = mk(S, S.ac.createWaveShaper()); ws.curve = c; pre.connect(ws); return { in: pre, out: ws };
}
/** FM voice: carrier f0->f1, modulator at ratio, deviation index0->index1 (Hz). */
function fm(S, t, e, out) {
  const { f0, f1, dur, ratio = 2, index0 = 500, index1 = 50, gain = 0.6, atk = 0.002, type = 'sine', hold = 0 } = e;
  const D = atk + hold + dur + 0.02, car = oscN(S, type, f0, t, D), mod = oscN(S, 'sine', f0 * ratio, t, D), mg = gainN(S, index0), g = gainN(S, 0);
  car.frequency.setValueAtTime(f0, t); car.frequency.exponentialRampToValueAtTime(f1, t + atk + hold + dur);
  mod.frequency.setValueAtTime(f0 * ratio, t); mod.frequency.exponentialRampToValueAtTime(f1 * ratio, t + atk + hold + dur);
  mg.gain.setValueAtTime(index0, t); mg.gain.exponentialRampToValueAtTime(Math.max(1, index1), t + atk + hold + dur);
  mod.connect(mg); mg.connect(car.frequency); ahd(g.gain, t, gain, atk, hold, dur); car.connect(g); g.connect(out || S.out);
}
/** Random gated noise (electric crackle, debris, splinters). */
function crackle(S, t, e, out) {
  const { dur, hp = 1800, rate = 90, dens = 0.45, gain = 0.8, type = 'highpass', q = 0.7 } = e, r = S.rng;
  const n = Math.max(4, Math.round(dur * rate)), c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = r() < dens ? Math.sqrt(r()) : 0; c[n - 1] = 0;
  const src = noiseSrc(S, t, dur + 0.03), f = biq(S, type, hp, q), gate = gainN(S, 0), g = gainN(S, 0);
  gate.gain.setValueCurveAtTime(c, t, dur); ahd(g.gain, t, gain, 0.001, 0, dur);
  src.connect(f); f.connect(gate); gate.connect(g); g.connect(out || S.out);
}
function amLfo(S, node, rate, depth, t, dur, type = 'sawtooth') { node.gain.value = 1 - depth / 2; const l = oscN(S, type, rate, t, dur), lg = gainN(S, depth / 2); l.connect(lg); lg.connect(node.gain); return l; }

// ---------------------------------------------------------------------------------------------
// Gunshots.  Durations are T60 of each layer (time to -60 dB), so audible length is ~1/3 of them.
//   click  mechanical transient      crack  bright high-passed noise snap
//   body   low-pass-swept noise      thump  pitched low drop       sub  optional sub sine
//   tail   the gun's own roar tail (dry+send)   mech  action cycling after the shot
//   send   reverb send per environment          drive saturation   extra  FM/zap/ring/crackle layers
// ---------------------------------------------------------------------------------------------
export const GUN_PRESETS = {
  pistol:   { gain: 0.72, drive: 2.0, click: { f: 4200, dur: 0.012, gain: 0.6 }, crack: { f: 2800, dur: 0.07, gain: 0.9 }, body: { lp0: 7000, lp1: 1200, hp: 180, dur: 0.2, gain: 1.0 }, thump: { f0: 190, f1: 70, dur: 0.16, gain: 0.7 }, tail: { lp: 2600, dur: 0.34, gain: 0.2 }, mech: { delay: 0.055, f: 3200, gain: 0.1 }, send: { indoor: 0.55, outdoor: 0.4 } },
  revolver: { gain: 0.9, drive: 3.0, click: { f: 3000, dur: 0.015, gain: 0.5 }, crack: { f: 2000, dur: 0.09, gain: 0.9 }, body: { lp0: 5000, lp1: 600, hp: 90, dur: 0.36, gain: 1.1 }, thump: { f0: 140, f1: 45, dur: 0.34, gain: 1.0 }, sub: { f: 52, dur: 0.42, gain: 0.5 }, tail: { lp: 1600, dur: 0.65, gain: 0.28 }, send: { indoor: 0.7, outdoor: 0.55 } },
  magnum:   { gain: 0.95, drive: 3.4, click: { f: 2800, dur: 0.015, gain: 0.5 }, crack: { f: 1800, dur: 0.1, gain: 1.0 }, body: { lp0: 4500, lp1: 480, hp: 70, dur: 0.44, gain: 1.2 }, thump: { f0: 125, f1: 38, dur: 0.4, gain: 1.1 }, sub: { f: 46, dur: 0.5, gain: 0.65 }, tail: { lp: 1400, dur: 0.8, gain: 0.3 }, send: { indoor: 0.78, outdoor: 0.62 } },
  smg:      { gain: 0.6, drive: 2.0, pitchVar: 0.05, click: { f: 4800, dur: 0.008, gain: 0.5 }, crack: { f: 3200, dur: 0.045, gain: 0.8 }, body: { lp0: 6500, lp1: 1600, hp: 260, dur: 0.12, gain: 0.9 }, thump: { f0: 210, f1: 95, dur: 0.09, gain: 0.5 }, tail: { lp: 3000, dur: 0.2, gain: 0.15 }, mech: { delay: 0.03, f: 2600, gain: 0.2, ring: 1900 }, send: { indoor: 0.4, outdoor: 0.3 } },
  rifle:    { gain: 0.8, drive: 2.5, click: { f: 5200, dur: 0.008, gain: 0.5 }, crack: { f: 3800, dur: 0.06, gain: 1.1 }, body: { lp0: 9000, lp1: 1400, hp: 200, dur: 0.18, gain: 1.0 }, thump: { f0: 170, f1: 60, dur: 0.17, gain: 0.75 }, sub: { f: 55, dur: 0.24, gain: 0.3 }, tail: { lp: 2400, dur: 0.45, gain: 0.24 }, mech: { delay: 0.04, f: 2400, gain: 0.13 }, send: { indoor: 0.6, outdoor: 0.5 } },
  dmr:      { gain: 0.92, drive: 2.8, click: { f: 4400, dur: 0.01, gain: 0.5 }, crack: { f: 3000, dur: 0.08, gain: 1.2 }, body: { lp0: 8000, lp1: 900, hp: 120, dur: 0.28, gain: 1.05 }, thump: { f0: 150, f1: 48, dur: 0.28, gain: 0.95 }, sub: { f: 50, dur: 0.36, gain: 0.45 }, tail: { lp: 1900, dur: 0.75, gain: 0.3 }, mech: { delay: 0.06, f: 2200, gain: 0.1 }, send: { indoor: 0.75, outdoor: 0.65 } },
  shotgun:  { gain: 1.0, drive: 3.5, click: { f: 2400, dur: 0.015, gain: 0.4 }, crack: { f: 1500, dur: 0.09, gain: 0.7 }, body: { lp0: 3200, lp1: 450, hp: 70, dur: 0.42, gain: 1.2 }, thump: { f0: 120, f1: 40, dur: 0.4, gain: 1.1 }, sub: { f: 46, dur: 0.5, gain: 0.65 }, tail: { lp: 1200, dur: 0.8, gain: 0.32 }, send: { indoor: 0.75, outdoor: 0.6 } },
  sawed:    { gain: 1.0, drive: 4.0, flam: 0.009, click: { f: 2200, dur: 0.015, gain: 0.4 }, crack: { f: 1300, dur: 0.1, gain: 0.7 }, body: { lp0: 2800, lp1: 380, hp: 60, dur: 0.48, gain: 1.2 }, thump: { f0: 110, f1: 36, dur: 0.45, gain: 1.2 }, sub: { f: 42, dur: 0.6, gain: 0.8 }, tail: { lp: 1000, dur: 0.9, gain: 0.34 }, send: { indoor: 0.8, outdoor: 0.65 } },
  lmg:      { gain: 0.72, drive: 2.6, pitchVar: 0.05, click: { f: 4000, dur: 0.008, gain: 0.5 }, crack: { f: 3000, dur: 0.05, gain: 0.9 }, body: { lp0: 6000, lp1: 1100, hp: 150, dur: 0.15, gain: 1.0 }, thump: { f0: 150, f1: 70, dur: 0.12, gain: 0.8 }, sub: { f: 60, dur: 0.14, gain: 0.3 }, tail: { lp: 2000, dur: 0.26, gain: 0.2 }, mech: { delay: 0.02, f: 2200, gain: 0.22, ring: 1500 }, send: { indoor: 0.5, outdoor: 0.4 } },
  nailer:   { gain: 0.5, drive: 1.5, pitchVar: 0.05, click: { f: 2600, dur: 0.02, gain: 0.9, tone: 1400 }, body: { lp0: 5000, lp1: 2500, hp: 800, dur: 0.09, gain: 0.6 }, thump: { f0: 260, f1: 140, dur: 0.07, gain: 0.4 }, extra: [{ k: 'nz', type: 'highpass', f: 5000, dur: 0.16, gain: 0.35, atk: 0.004 }], send: { indoor: 0.25, outdoor: 0.15 } },
  gl:       { gain: 0.8, drive: 2.0, click: { f: 1800, dur: 0.015, gain: 0.4 }, body: { lp0: 1400, lp1: 400, hp: 80, dur: 0.22, gain: 0.7 }, thump: { f0: 230, f1: 95, dur: 0.24, gain: 1.1, type: 'triangle' }, extra: [{ k: 'tn', f: 330, fEnd: 300, dur: 0.2, gain: 0.3 }], tail: { lp: 900, dur: 0.4, gain: 0.15 }, send: { indoor: 0.5, outdoor: 0.35 } },
  xbow:     { gain: 0.5, click: { f: 1200, dur: 0.02, gain: 0.6 }, thump: { f0: 230, f1: 120, dur: 0.35, gain: 0.8, type: 'triangle' }, extra: [{ k: 'nz', type: 'highpass', f: 2500, dur: 0.14, gain: 0.45, atk: 0.003 }, { k: 'tn', f: 610, fEnd: 580, dur: 0.12, gain: 0.2 }], send: { indoor: 0.2, outdoor: 0.12 } },
  plasma:   { gain: 0.7, pitchVar: 0.06, thump: { f0: 120, f1: 50, dur: 0.2, gain: 0.6 }, extra: [{ k: 'fm', f0: 1400, f1: 180, dur: 0.26, ratio: 2.01, index0: 900, index1: 60, gain: 0.8 }, { k: 'nz', type: 'bandpass', f: 3000, fEnd: 500, q: 6, dur: 0.2, gain: 0.5 }], tail: { lp: 2200, dur: 0.3, gain: 0.1 }, send: { indoor: 0.45, outdoor: 0.35 } },
  rail:     { gain: 1.0, drive: 3.0, click: { f: 5000, dur: 0.008, gain: 0.5 }, crack: { f: 4500, dur: 0.06, gain: 1.2 }, body: { lp0: 9000, lp1: 500, hp: 60, dur: 0.5, gain: 1.0 }, thump: { f0: 110, f1: 32, dur: 0.6, gain: 1.1 }, sub: { f: 40, dur: 0.7, gain: 0.7 }, extra: [{ k: 'fm', f0: 5200, f1: 220, dur: 0.7, ratio: 1.5, index0: 2400, index1: 20, gain: 0.45 }, { k: 'modal', freqs: [1870, 2930, 4410, 6120], dur: 1.1, gain: 0.16 }], tail: { lp: 1500, dur: 1.1, gain: 0.3 }, send: { indoor: 0.85, outdoor: 0.8 } },
  arc:      { gain: 0.75, thump: { f0: 160, f1: 60, dur: 0.18, gain: 0.6 }, extra: [{ k: 'crackle', dur: 0.32, hp: 1800, rate: 110, dens: 0.5, gain: 0.9 }, { k: 'fm', f0: 110, f1: 90, dur: 0.4, ratio: 7.03, index0: 800, index1: 300, gain: 0.35, type: 'sawtooth' }, { k: 'nz', type: 'bandpass', f: 5200, q: 4, dur: 0.05, gain: 0.6, atk: 0.0004 }], send: { indoor: 0.5, outdoor: 0.4 } },
  disc:     { gain: 0.65, thump: { f0: 180, f1: 80, dur: 0.14, gain: 0.5 }, extra: [{ k: 'modal', freqs: [820, 1370, 2210, 3530, 5170], dur: 0.7, gain: 0.35 }, { k: 'fm', f0: 900, f1: 600, dur: 0.45, ratio: 3.51, index0: 600, index1: 100, gain: 0.4 }, { k: 'nz', type: 'bandpass', f: 1800, fEnd: 3200, q: 1.2, dur: 0.3, gain: 0.3, atk: 0.01 }], send: { indoor: 0.45, outdoor: 0.35 } },
  orb:      { gain: 0.9, sub: { f: 38, dur: 1.2, gain: 0.9, atk: 0.08 }, extra: [{ k: 'fm', f0: 90, f1: 260, dur: 0.8, ratio: 0.5, index0: 40, index1: 400, gain: 0.9, atk: 0.05 }, { k: 'fm', f0: 180, f1: 520, dur: 0.7, ratio: 1.5, index0: 60, index1: 500, gain: 0.35, atk: 0.08 }, { k: 'nz', type: 'lowpass', f: 400, fEnd: 2500, q: 2, dur: 0.6, gain: 1.2, atk: 0.2 }, { k: 'tn', f: 60, fEnd: 30, dur: 0.9, gain: 0.25, atk: 0.02 }], tail: { lp: 800, dur: 1.2, gain: 0.25 }, send: { indoor: 0.8, outdoor: 0.7 } },
  explosion: { gain: 1.0, drive: 4.0, bus: 'impacts', click: { f: 2000, dur: 0.02, gain: 0.5 }, crack: { f: 1200, dur: 0.12, gain: 0.8 }, body: { lp0: 3000, lp1: 200, hp: 30, dur: 1.1, gain: 1.3 }, thump: { f0: 90, f1: 28, dur: 0.9, gain: 1.2 }, sub: { f: 36, dur: 1.3, gain: 0.9 }, extra: [{ k: 'crackle', dur: 0.9, hp: 700, rate: 60, dens: 0.35, gain: 0.35, type: 'bandpass' }], tail: { lp: 900, dur: 1.8, gain: 0.4 }, send: { indoor: 0.9, outdoor: 0.85 } },
};

// ---------------------------------------------------------------------------------------------
// Gunshot layering per class.  body: event that carries the shot (recorded samples override its synthesis);
// rate: body playback rate (a lower rate = bigger gun); mech: procedural click + action-cycling layer
// (click | slide | bolt | hammer | break | energy); sub: sub-thump level relative to the body (0 = none);
// subRate: sub pitch/length (lower = deeper and longer); synthSub: sub multiplier when the body is synthesised
// (synthesised bodies carry their own thump; recorded FFSL bodies have almost nothing below 300 Hz);
// tierGain: level of the Overclock layer. Sub levels were set so recorded shots keep 12-35 % of their energy below
// 150 Hz (more would only feed the limiter on headset speakers).
// weapon.audio in data/weapons.js overrides any of these ({ preset, sample, rate, sub, ... }).
// ---------------------------------------------------------------------------------------------
export const GUN_LAYERS = {
  pistol:   { body: 'gun.pistol',   mech: 'slide',  mechGain: 0.32, sub: 0.1,  subRate: 1.15 },
  revolver: { body: 'gun.revolver', mech: 'hammer', mechGain: 0.3,  sub: 0.08, subRate: 0.9 },
  magnum:   { body: 'gun.revolver', rate: 0.9, mech: 'hammer', mechGain: 0.3, sub: 0.1, subRate: 0.78 },
  smg:      { body: 'gun.smg',      mech: 'bolt',   mechGain: 0.28, sub: 0.055, subRate: 1.3 },
  rifle:    { body: 'gun.rifle',    mech: 'bolt',   mechGain: 0.26, sub: 0.095, subRate: 1.0 },
  dmr:      { body: 'gun.dmr',      mech: 'bolt',   mechGain: 0.24, sub: 0.1,  subRate: 0.85 },
  lmg:      { body: 'gun.lmg',      mech: 'bolt',   mechGain: 0.3,  sub: 0.06, subRate: 1.1 },
  shotgun:  { body: 'gun.shotgun',  mech: 'click',  mechGain: 0.3,  sub: 0.105, subRate: 0.75 },
  sawed:    { body: 'gun.shotgun',  rate: 0.93, mech: 'break', mechGain: 0.3, sub: 0.125, subRate: 0.68 },
  nailer:   { body: 'gun.nailer',   mech: 'click',  mechGain: 0.4,  sub: 0.04,  subRate: 1.4 },
  gl:       { body: 'gun.gl',       mech: 'break',  mechGain: 0.35, sub: 0.26,  subRate: 0.9 },
  xbow:     { body: 'gun.xbow',     mech: 'click',  mechGain: 0.45, sub: 0 },
  plasma:   { body: 'gun.plasma',   mech: 'energy', mechGain: 0.35, sub: 0.23, subRate: 0.95 },
  rail:     { body: 'gun.rail',     mech: 'energy', mechGain: 0.4,  sub: 0.55,  subRate: 0.7 },
  arc:      { body: 'gun.arc',      mech: 'energy', mechGain: 0.35, sub: 0.18,  subRate: 1.0 },
  disc:     { body: 'gun.disc',     mech: 'energy', mechGain: 0.3,  sub: 0.3,  subRate: 1.1 },
  orb:      { body: 'gun.orb',      mech: 'energy', mechGain: 0.3,  sub: 0,  subRate: 1.0 },
};
const LAYER_DEFAULT = { body: null, sample: null, rate: 1, gain: 1, mech: 'click', mechGain: 0.3, mechRate: 1, sub: 0.1, subRate: 1, synthSub: 1, tierGain: 0.4, send: null };
const SEND_DEFAULT = { indoor: 0.55, outdoor: 0.4 };

// ---------------------------------------------------------------------------------------------
// Procedural layer buffers, computed directly in JS at init (no OfflineAudioContext needed, so the layered
// gunshot is complete from the very first shot).
// ---------------------------------------------------------------------------------------------
function bandNoise(d, sr, r, t, f, q, dur, gain) { // RBJ band-pass noise burst, exponential decay to -60 dB at dur
  const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, al = Math.sin(w) / (2 * q), a0 = 1 + al;
  const b0 = al / a0, b2 = -al / a0, a1 = -2 * Math.cos(w) / a0, a2 = (1 - al) / a0, i0 = Math.round(t * sr), n = Math.round(dur * sr), k = Math.log(1000) / n;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n && i0 + i < d.length; i++) { const x = r() * 2 - 1, y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; d[i0 + i] += y * gain * 3 * Math.exp(-k * i) * Math.min(1, i / (sr * 0.0003)); }
}
function ring(d, sr, t, freqs, dur, gain) { const i0 = Math.round(t * sr); for (let p = 0; p < freqs.length; p++) { const n = Math.round(dur / (1 + p * 0.35) * sr), k = Math.log(1000) / n, w = 2 * Math.PI * freqs[p] / sr, g = gain / Math.pow(p + 1, 0.6); for (let i = 0; i < n && i0 + i < d.length; i++) d[i0 + i] += Math.sin(w * i) * g * Math.exp(-k * i) * Math.min(1, i / (sr * 0.0004)); } }
function sweep(d, sr, t, f0, f1, sweepT, dur, gain, atk = 0.002, harm = 0) { // sine (plus optional 2nd/3rd harmonics) with exponential pitch drop
  const i0 = Math.round(t * sr), n = Math.round(dur * sr), k = Math.log(1000) / n, ns = Math.max(1, sweepT * sr), na = Math.max(1, atk * sr); let ph = 0;
  for (let i = 0; i < n && i0 + i < d.length; i++) { const f = f0 * Math.pow(f1 / f0, Math.min(1, i / ns)); ph += 2 * Math.PI * f / sr; let s = Math.sin(ph); if (harm) s += harm * Math.sin(2 * ph) + harm * 0.5 * Math.sin(3 * ph); d[i0 + i] += s * gain * Math.exp(-k * i) * Math.min(1, i / na); }
}
function fmZap(d, sr, t, f0, f1, ratio, i0x, i1x, dur, gain) {
  const i0 = Math.round(t * sr), n = Math.round(dur * sr), k = Math.log(1000) / n; let pc = 0, pm = 0;
  for (let i = 0; i < n && i0 + i < d.length; i++) { const u = i / n, f = f0 * Math.pow(f1 / f0, u), ix = i0x * Math.pow(i1x / i0x, u); pm += 2 * Math.PI * f * ratio / sr; pc += 2 * Math.PI * (f + ix * Math.sin(pm)) / sr; d[i0 + i] += Math.sin(pc) * gain * Math.exp(-k * i) * Math.min(1, i / (sr * 0.001)); }
}
function crackleJS(d, sr, r, t, dur, f, n, gain) { for (let c = 0; c < n; c++) bandNoise(d, sr, r, t + r() * dur, f * (0.7 + r() * 0.6), 3, 0.006 + r() * 0.01, gain * (0.4 + r() * 0.6)); }
function mkBuf(ac, seconds, fill) {
  const sr = ac.sampleRate, b = ac.createBuffer(1, Math.ceil(seconds * sr), sr), d = b.getChannelData(0); fill(d, sr);
  let pk = 0; for (let i = 0; i < d.length; i++) { const m = Math.abs(d[i]); if (m > pk) pk = m; }
  const fo = Math.round(0.006 * sr), sc = pk > 1e-9 ? 1 / pk : 1; for (let i = 0; i < d.length; i++) d[i] *= sc * Math.min(1, (d.length - 1 - i) / fo); return b;
}
function makeLayers(ac, seed) {
  const r = rng32(seed ^ 0x51ed), click = (d, sr, f = 4500, g = 0.7) => { bandNoise(d, sr, r, 0, f, 3, 0.012, g); ring(d, sr, 0, [6200], 0.02, g * 0.12); };
  const mech = {
    click: mkBuf(ac, 0.08, (d, sr) => click(d, sr)),
    slide: mkBuf(ac, 0.22, (d, sr) => { click(d, sr, 4500, 0.5); bandNoise(d, sr, r, 0.05, 2600, 2, 0.03, 0.8); ring(d, sr, 0.05, [3100, 4700], 0.07, 0.22); sweep(d, sr, 0.05, 420, 300, 0.03, 0.05, 0.2); bandNoise(d, sr, r, 0.086, 3200, 2.5, 0.025, 1.0); ring(d, sr, 0.086, [2900, 4400, 6900], 0.08, 0.28); }),
    bolt: mkBuf(ac, 0.14, (d, sr) => { click(d, sr, 4200, 0.5); bandNoise(d, sr, r, 0.028, 2200, 2.5, 0.022, 0.9); ring(d, sr, 0.028, [1900, 3300], 0.05, 0.25); }),
    hammer: mkBuf(ac, 0.16, (d, sr) => { bandNoise(d, sr, r, 0, 3400, 4, 0.014, 1.0); ring(d, sr, 0, [2600, 4100], 0.03, 0.2); bandNoise(d, sr, r, 0.095, 4200, 5, 0.01, 0.35); }),
    break: mkBuf(ac, 0.14, (d, sr) => { click(d, sr, 3600, 0.6); sweep(d, sr, 0.008, 300, 200, 0.03, 0.06, 0.45); bandNoise(d, sr, r, 0.008, 1800, 2, 0.03, 0.6); }),
    energy: mkBuf(ac, 0.24, (d, sr) => { bandNoise(d, sr, r, 0, 5200, 4, 0.008, 0.6); sweep(d, sr, 0, 1500, 3800, 0.12, 0.16, 0.18, 0.004); crackleJS(d, sr, r, 0.01, 0.12, 4200, 7, 0.35); ring(d, sr, 0.0, [7040], 0.06, 0.08); }),
  };
  // Sub thump: 105 -> 36 Hz drop with a little 2nd/3rd harmonic so small speakers still convey it.
  const sub = mkBuf(ac, 0.5, (d, sr) => sweep(d, sr, 0, 105, 36, 0.1, 0.46, 1, 0.003, 0.22));
  // Overclock tiers: tier 1 = bright FM zap + glassy shimmer; tier 2 adds a growling low sweep and a longer ring.
  const tier = [
    mkBuf(ac, 0.5, (d, sr) => { fmZap(d, sr, 0, 3600, 700, 1.5, 1800, 50, 0.22, 0.8); ring(d, sr, 0.005, [2093, 3136, 4186], 0.45, 0.25); crackleJS(d, sr, r, 0.01, 0.15, 5000, 6, 0.3); }),
    mkBuf(ac, 0.8, (d, sr) => { fmZap(d, sr, 0, 4200, 520, 1.5, 2600, 40, 0.3, 0.8); sweep(d, sr, 0, 160, 55, 0.25, 0.45, 0.45, 0.004, 0.6); ring(d, sr, 0.005, [1760, 2637, 3520, 5274], 0.75, 0.3); crackleJS(d, sr, r, 0.01, 0.3, 4500, 12, 0.4); }),
  ];
  return { mech, sub, tier };
}

const EXTRA = { fm, crackle, nz: (S, t, e, out) => nz(S, t, { ...e, out }), tn: (S, t, e, out) => tn(S, t, { ...e, out }), modal: (S, t, e, out) => modal(S, t, { ...e, out }) };
// Layer balance trims (set from the measured spectra: without them the sine layers carry ~85% of the energy below
// 150 Hz, which small headset speakers cannot reproduce and which only eats limiter headroom).
const LOW_K = 0.4, BODY_K = 1.6, CRACK_K = 1.3;
function synthGun(S, t, p) {
  const r = S.rng, v = (x, a = 0.07) => x * (1 + (r() * 2 - 1) * a);
  let out = S.out; if (p.drive) { const d = drive(S, p.drive); d.out.connect(S.out); out = d.in; }
  const shot = (tt, k) => {
    const c = p.click, cr = p.crack, b = p.body;
    if (c) { nz(S, tt, { out, dur: c.dur, f: v(c.f), q: c.q || 1.5, gain: c.gain * k, atk: 0.0002 }); if (c.tone) tn(S, tt, { out, f: v(c.tone), fEnd: c.tone * 0.5, dur: c.dur * 1.5, gain: c.gain * 0.5 * k, type: 'square' }); }
    if (cr) nz(S, tt, { out, dur: v(cr.dur), f: v(cr.f), type: 'highpass', gain: cr.gain * k * CRACK_K, atk: 0.0003 });
    if (b) nz(S, tt, { out, dur: v(b.dur), f: v(b.lp0), fEnd: v(b.lp1), type: 'lowpass', q: b.q || 0.9, hp: b.hp, gain: b.gain * k * BODY_K, atk: b.atk || 0.0008 });
  };
  shot(t, 1); if (p.flam) shot(t + v(p.flam, 0.3), 0.85);
  const th = p.thump, sb = p.sub, tl = p.tail, m = p.mech;
  if (th) tn(S, t, { out, f: v(th.f0, 0.05), fEnd: v(th.f1, 0.05), dur: v(th.dur), sweep: th.dur * 0.4, gain: th.gain * LOW_K, type: th.type || 'sine', atk: 0.002 });
  if (sb) tn(S, t, { f: v(sb.f, 0.03), fEnd: sb.f * 0.8, dur: sb.dur, gain: sb.gain * LOW_K, atk: sb.atk || 0.006 });
  if (tl) nz(S, t + 0.004, { dur: v(tl.dur, 0.12), f: v(tl.lp), fEnd: tl.lp * 0.45, type: 'lowpass', hp: tl.hp || 120, gain: tl.gain, atk: 0.012 });
  if (m) { const tm = t + v(m.delay, 0.1); nz(S, tm, { dur: 0.02, f: v(m.f), q: 2.5, gain: m.gain, atk: 0.0003 }); if (m.ring) tn(S, tm, { f: v(m.ring), dur: 0.05, gain: m.gain * 0.4, type: 'triangle' }); }
  for (const e of p.extra || []) EXTRA[e.k](S, t, e, e.k === 'nz' || e.k === 'tn' ? S.out : out);
}

// ---------------------------------------------------------------------------------------------
// Foley recipes: (S, t) => void
// ---------------------------------------------------------------------------------------------
const clack = (S, t, f, g, lowF = 0, ring = null) => { nz(S, t, { f, q: 1.5, dur: 0.035, gain: g, atk: 0.0003 }); if (lowF) tn(S, t, { f: lowF, fEnd: lowF * 0.6, dur: 0.05, gain: g * 0.5, type: 'square' }); if (ring) modal(S, t, { freqs: ring, dur: 0.07, gain: g * 0.15 }); };
const FOLEY = {
  dryFire: (S, t) => { nz(S, t, { f: 3800, q: 3, dur: 0.02, gain: 0.7, atk: 0.0002 }); tn(S, t, { f: 1900, fEnd: 1200, dur: 0.02, gain: 0.25, type: 'square' }); tn(S, t, { f: 5200, dur: 0.05, gain: 0.08 }); },
  magEject: (S, t) => { nz(S, t, { f: 1500, q: 2, dur: 0.05, gain: 0.6, atk: 0.0004 }); nz(S, t + 0.035, { f: 2600, fEnd: 900, dur: 0.16, gain: 0.3, atk: 0.01 }); tn(S, t + 0.03, { f: 420, fEnd: 300, dur: 0.07, gain: 0.3, type: 'triangle' }); },
  magInsert: (S, t) => { nz(S, t, { f: 1200, fEnd: 2400, dur: 0.12, gain: 0.25, atk: 0.02 }); clack(S, t + 0.08, 1800, 0.9, 320, [2400, 3900]); },
  slideRack: (S, t) => { nz(S, t, { f: 2800, fEnd: 1700, q: 1.2, dur: 0.12, gain: 0.6, atk: 0.003 }); clack(S, t + 0.075, 2100, 0.7); nz(S, t + 0.16, { f: 2000, fEnd: 3600, dur: 0.07, gain: 0.6, atk: 0.003 }); clack(S, t + 0.2, 3000, 1.0, 900, [3100, 4700, 6900]); },
  slideRelease: (S, t) => { nz(S, t, { f: 4200, q: 3, dur: 0.012, gain: 0.4, atk: 0.0003 }); nz(S, t + 0.01, { f: 2000, fEnd: 3600, dur: 0.07, gain: 0.6, atk: 0.003 }); clack(S, t + 0.045, 3000, 1.0, 900, [3100, 4700, 6900]); },
  boltRack: (S, t) => { nz(S, t, { f: 1900, fEnd: 1100, q: 1.1, dur: 0.18, gain: 0.6, atk: 0.004 }); clack(S, t + 0.11, 1600, 0.75, 420); nz(S, t + 0.22, { f: 1300, fEnd: 2600, dur: 0.1, gain: 0.6, atk: 0.003 }); clack(S, t + 0.28, 2300, 1.0, 600, [1700, 2800, 4300]); tn(S, t + 0.28, { f: 720, fEnd: 500, dur: 0.14, gain: 0.08 }); },
  hammerCock: (S, t) => { nz(S, t, { f: 4200, q: 4, dur: 0.014, gain: 0.5, atk: 0.0002 }); tn(S, t, { f: 2600, dur: 0.02, gain: 0.15 }); nz(S, t + 0.06, { f: 3400, q: 4, dur: 0.018, gain: 0.8, atk: 0.0002 }); tn(S, t + 0.06, { f: 1700, fEnd: 1300, dur: 0.022, gain: 0.2, type: 'square' }); },
  cylOpen: (S, t) => { nz(S, t, { f: 2600, q: 2.5, dur: 0.02, gain: 0.7, atk: 0.0003 }); nz(S, t + 0.03, { f: 900, fEnd: 1500, dur: 0.14, gain: 0.25, atk: 0.02 }); tn(S, t + 0.11, { f: 300, fEnd: 200, dur: 0.07, gain: 0.4, type: 'triangle' }); nz(S, t + 0.11, { f: 1400, dur: 0.03, gain: 0.4, atk: 0.0005 }); },
  cylClose: (S, t) => { nz(S, t, { f: 1500, fEnd: 900, dur: 0.08, gain: 0.2, atk: 0.015 }); clack(S, t + 0.05, 2200, 0.9, 500, [2900, 4400]); },
  cylSpin: (S, t) => { let tt = t, gap = 0.022, g = 0.4; for (let i = 0; i < 16; i++) { nz(S, tt, { f: 4800 * (1 + (S.rng() - 0.5) * 0.1), q: 5, dur: 0.008, gain: g, atk: 0.0002 }); tt += gap; gap *= 1.09; g *= 0.94; } nz(S, t, { f: 6000, q: 1, dur: tt - t, gain: 0.04, atk: 0.01 }); },
  shellInsert: (S, t) => { nz(S, t, { f: 1400, fEnd: 2600, dur: 0.1, gain: 0.3, atk: 0.015 }); nz(S, t + 0.07, { f: 2500, q: 2, dur: 0.028, gain: 0.7, atk: 0.0003 }); tn(S, t + 0.07, { f: 380, fEnd: 250, dur: 0.05, gain: 0.35, type: 'triangle' }); tn(S, t + 0.07, { f: 3300, dur: 0.05, gain: 0.05 }); },
  pumpBack: (S, t) => { nz(S, t, { f: 1500, fEnd: 900, q: 1, dur: 0.14, gain: 0.7, atk: 0.004 }); nz(S, t, { type: 'highpass', f: 3500, dur: 0.1, gain: 0.15, atk: 0.004 }); clack(S, t + 0.085, 1700, 0.9, 260); },
  pumpForward: (S, t) => { nz(S, t, { f: 1000, fEnd: 1700, q: 1, dur: 0.12, gain: 0.7, atk: 0.004 }); clack(S, t + 0.075, 2300, 1.0, 420, [2600, 3900]); },
  cellEject: (S, t) => { nz(S, t, { type: 'highpass', f: 5000, dur: 0.22, gain: 0.3, atk: 0.005 }); tn(S, t, { f: 900, fEnd: 300, dur: 0.26, gain: 0.25 }); tn(S, t + 0.02, { f: 240, fEnd: 160, dur: 0.08, gain: 0.4, type: 'triangle' }); nz(S, t + 0.02, { f: 1500, dur: 0.03, gain: 0.5, atk: 0.0004 }); },
  cellInsert: (S, t) => { nz(S, t, { f: 1300, dur: 0.05, gain: 0.8, atk: 0.0004 }); tn(S, t, { f: 200, fEnd: 140, dur: 0.08, gain: 0.5, type: 'triangle' }); nz(S, t + 0.04, { f: 3600, q: 3, dur: 0.015, gain: 0.5, atk: 0.0003 }); fm(S, t + 0.06, { f0: 300, f1: 1200, dur: 0.3, ratio: 2, index0: 30, index1: 200, gain: 0.2, atk: 0.02 }); },
  cellCharge: (S, t) => { fm(S, t, { f0: 220, f1: 1760, dur: 0.25, hold: 0.45, ratio: 3.01, index0: 40, index1: 500, gain: 0.3, atk: 0.3 }); nz(S, t, { type: 'highpass', f: 6000, dur: 0.3, hold: 0.3, gain: 0.06, atk: 0.3 }); tn(S, t + 0.72, { f: 2100, dur: 0.1, gain: 0.25 }); tn(S, t + 0.72, { f: 3150, dur: 0.08, gain: 0.12 }); },
  holster: (S, t) => { nz(S, t, { f: 700, fEnd: 1200, q: 0.8, dur: 0.28, gain: 0.35, atk: 0.04 }); tn(S, t + 0.12, { f: 180, fEnd: 120, dur: 0.09, gain: 0.5, type: 'triangle' }); nz(S, t + 0.13, { f: 2800, q: 3, dur: 0.015, gain: 0.3, atk: 0.0003 }); },
  handling: (S, t) => { const r = S.rng, n = 3 + Math.floor(r() * 3); for (let i = 0; i < n; i++) nz(S, t + r() * 0.15, { f: 2500 + r() * 2000, q: 3, dur: 0.014, gain: 0.15 + r() * 0.2, atk: 0.0003 }); nz(S, t, { f: 900, dur: 0.2, gain: 0.08, atk: 0.03 }); modal(S, t + r() * 0.1, { freqs: [3900, 5600], dur: 0.04, gain: 0.06 }); },
};
function bounce(S, t, n, gap, decay, fn) { const r = S.rng; let tt = t, g = 1; for (let i = 0; i < n; i++) { fn(tt, g, i); tt += gap * (0.85 + r() * 0.3); gap *= 0.62; g *= decay; } }
const CASING = {
  hard: (S, t) => { const r = S.rng, d = 1 + (r() - 0.5) * 0.12; bounce(S, t, 4, 0.11, 0.55, (tt, g) => { modal(S, tt, { freqs: [4300 * d, 6900 * d, 9800 * d], dur: 0.16, gain: 0.5 * g }); nz(S, tt, { type: 'highpass', f: 6000, dur: 0.01, gain: 0.3 * g, atk: 0.0002 }); }); },
  carpet: (S, t) => bounce(S, t, 2, 0.09, 0.4, (tt, g) => { nz(S, tt, { type: 'lowpass', f: 700, dur: 0.05, gain: 0.5 * g, atk: 0.001 }); tn(S, tt, { f: 180, fEnd: 120, dur: 0.05, gain: 0.25 * g }); }),
  wood: (S, t) => { const d = 1 + (S.rng() - 0.5) * 0.12; bounce(S, t, 3, 0.1, 0.5, (tt, g) => { modal(S, tt, { freqs: [3800 * d, 6100 * d], dur: 0.06, gain: 0.3 * g }); tn(S, tt, { f: 520, fEnd: 380, dur: 0.05, gain: 0.35 * g, type: 'triangle' }); nz(S, tt, { f: 1400, dur: 0.02, gain: 0.3 * g, atk: 0.0003 }); }); },
  shell: (S, t) => { const d = 1 + (S.rng() - 0.5) * 0.12; bounce(S, t, 3, 0.13, 0.5, (tt, g) => { modal(S, tt, { freqs: [1900 * d, 3100 * d], dur: 0.05, gain: 0.3 * g }); tn(S, tt, { f: 640, fEnd: 480, dur: 0.045, gain: 0.4 * g, type: 'triangle' }); nz(S, tt, { f: 2200, dur: 0.02, gain: 0.35 * g, atk: 0.0003 }); }); },
};
const MELEE = {
  swing: (S, t) => { nz(S, t, { f: 700, fEnd: 2600, q: 1.5, dur: 0.14, gain: 0.5, atk: 0.07 }); nz(S, t + 0.06, { type: 'highpass', f: 3000, dur: 0.1, gain: 0.15, atk: 0.03 }); },
  hit: (S, t) => { nz(S, t, { type: 'lowpass', f: 2200, fEnd: 400, dur: 0.12, gain: 1.3, atk: 0.0006 }); tn(S, t, { f: 180, fEnd: 65, dur: 0.12, gain: 0.3 }); nz(S, t + 0.01, { f: 900, fEnd: 300, q: 4, dur: 0.12, gain: 0.5, atk: 0.004 }); modal(S, t, { freqs: [2700, 4100], dur: 0.08, gain: 0.1 }); },
  energySwing: (S, t) => { fm(S, t, { f0: 140, f1: 210, dur: 0.2, ratio: 2.5, index0: 200, index1: 500, gain: 0.5, atk: 0.06, type: 'sawtooth' }); nz(S, t, { f: 1800, fEnd: 4200, q: 2, dur: 0.16, gain: 0.3, atk: 0.07 }); },
};

// ---------------------------------------------------------------------------------------------
// Creature voice.  A voice set = pitch range, roughness (vocal fry depth + sub-octave), breathiness,
// fry rate (Hz) and three formants [freq, Q, gain]; `size` scales formants (bigger body = lower).
// ---------------------------------------------------------------------------------------------
export const VOICE_SETS = {
  walker:  { f0: [68, 92], rough: 0.6, breath: 0.4, size: 1.0, fry: 38, formants: [[620, 5, 1], [1150, 7, 0.6], [2500, 8, 0.3]] },
  runner:  { f0: [105, 140], rough: 0.45, breath: 0.55, size: 1.12, fry: 52, formants: [[760, 5, 1], [1450, 7, 0.7], [2900, 8, 0.35]] },
  crawler: { f0: [85, 120], rough: 0.9, breath: 0.85, size: 1.2, fry: 62, formants: [[880, 6, 0.8], [1900, 8, 0.8], [3400, 8, 0.5]] },
  brute:   { f0: [42, 58], rough: 0.85, breath: 0.3, size: 0.78, fry: 24, formants: [[430, 4, 1], [820, 6, 0.6], [2100, 7, 0.2]] },
  bloater: { f0: [55, 75], rough: 0.75, breath: 0.5, size: 0.9, fry: 17, formants: [[380, 6, 1], [980, 8, 0.5], [2300, 8, 0.2]] },
};
const VOCAL = {
  growl:  { dur: [1.0, 2.0], f: [1, 1.08, 0.86], amp: [[0, 0], [0.12, 0.7], [0.4, 1], [0.72, 0.8], [1, 0]], fry: [1, 0.8], depth: 0.7, noise: 0.25, open: [0.9, 1.1, 0.95], jit: 0.012 },
  moan:   { dur: [1.4, 2.6], f: [0.95, 1.06, 0.8], amp: [[0, 0], [0.2, 0.8], [0.5, 1], [0.8, 0.6], [1, 0]], fry: [0.8, 0.6], depth: 0.35, noise: 0.15, open: [0.85, 1.05, 0.9], jit: 0.008 },
  attack: { dur: [0.45, 0.7], f: [0.9, 1.45, 1.9], amp: [[0, 0], [0.15, 0.3], [0.6, 0.6], [0.85, 1], [0.94, 0.9], [1, 0]], fry: [1.2, 1.8], depth: 0.8, noise: 0.5, open: [0.9, 1.3, 1.5], jit: 0.02 },
  pain:   { dur: [0.16, 0.3], f: [1.7, 1.3, 0.9], amp: [[0, 0], [0.08, 1], [0.5, 0.6], [1, 0]], fry: [1.5, 1.2], depth: 0.5, noise: 0.4, open: [1.3, 1.1, 1], jit: 0.02 },
  death:  { dur: [1.4, 2.2], f: [1.2, 0.8, 0.5], amp: [[0, 0], [0.05, 1], [0.3, 0.6], [0.7, 0.35], [1, 0]], fry: [1, 0.25], depth: 0.95, noise: 0.5, open: [1.2, 1, 0.85], jit: 0.015 },
  scream: { dur: [0.7, 1.1], f: [1.6, 2.4, 2.0], amp: [[0, 0], [0.08, 0.9], [0.5, 1], [0.85, 0.7], [1, 0]], fry: [1.6, 1.4], depth: 0.4, noise: 0.6, open: [1.2, 1.5, 1.3], jit: 0.025 },
};
function synthVocal(S, t, vs, kind, gainMul = 1) {
  const r = S.rng, K = VOCAL[kind], D = lerp(K.dur[0], K.dur[1], r()), base = lerp(vs.f0[0], vs.f0[1], r()), n = 40, T = D + 0.03;
  const pc = new Float32Array(n), pc2 = new Float32Array(n), fc = new Float32Array(n), ac = new Float32Array(n), oc = new Float32Array(n);
  let w = 0, w2 = 0;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1); w = w * 0.8 + (r() * 2 - 1) * K.jit; w2 = w2 * 0.7 + (r() * 2 - 1) * 0.06;
    pc[i] = base * pw(K.f, u) * (1 + w + vs.rough * 0.03 * (r() * 2 - 1)); pc2[i] = pc[i] * 0.502;
    fc[i] = Math.max(3, vs.fry * pw(K.fry, u) * (1 + (r() * 2 - 1) * 0.18));
    ac[i] = Math.max(0, pw(K.amp, u) * (1 + w2)) * gainMul; oc[i] = pw(K.open, u) * (1 + w2 * 0.5);
  }
  ac[0] = 0; ac[n - 1] = 0;
  const o1 = oscN(S, 'sawtooth', base, t, T), o2 = oscN(S, 'square', base / 2, t, T), src = gainN(S, 1);
  o1.frequency.setValueCurveAtTime(pc, t, D); o2.frequency.setValueCurveAtTime(pc2, t, D);
  const g1 = gainN(S, 0.55), g2 = gainN(S, 0.2 + 0.45 * vs.rough); o1.connect(g1); g1.connect(src); o2.connect(g2); g2.connect(src);
  const ns = noiseSrc(S, t, T), nf = biq(S, 'bandpass', 2200 * vs.size, 0.5), ng = gainN(S, K.noise * (0.4 + vs.breath)); ns.connect(nf); nf.connect(ng); ng.connect(src);
  const lfo = amLfo(S, src, vs.fry, clamp(K.depth * (0.5 + vs.rough * 0.6), 0, 1), t, T); lfo.frequency.setValueCurveAtTime(fc, t, D);
  const amp = gainN(S, 0); amp.gain.setValueCurveAtTime(ac, t, D);
  vs.formants.forEach(([f, q, g], i) => { const b = biq(S, 'bandpass', f * vs.size, q * 0.6), fg = gainN(S, g * 3); if (i < 2) b.frequency.setValueCurveAtTime(oc.map((x) => fq(S, f * vs.size * x)), t, D); src.connect(b); b.connect(fg); fg.connect(amp); });
  const ch = biq(S, 'lowpass', 260 * vs.size, 0.7), cg = gainN(S, 0.07); src.connect(ch); ch.connect(cg); cg.connect(amp);
  amp.connect(S.out); return D;
}
function synthBreath(S, t, vs) {
  const r = S.rng, z = vs.size, am = gainN(S, 1); am.connect(S.out); amLfo(S, am, vs.fry * 0.7, 0.5 * vs.rough, t, 1.7);
  nz(S, t, { out: am, f: 1500 * z, fEnd: 2300 * z, q: 1.4, dur: 0.3, hold: 0.1, gain: 0.5, atk: 0.22 });
  nz(S, t + 0.72 + r() * 0.1, { out: am, f: 1150 * z, fEnd: 600 * z, q: 1.6, dur: 0.55, hold: 0.08, gain: 0.9, atk: 0.12 });
  nz(S, t + 0.74, { out: am, type: 'lowpass', f: 320 * z, dur: 0.5, gain: 0.5, atk: 0.12 });
}
const STEP = {
  hard: (S, t) => { nz(S, t, { type: 'highpass', f: 2200, dur: 0.02, gain: 0.5, atk: 0.0004 }); tn(S, t, { f: 150, fEnd: 70, dur: 0.09, gain: 0.35 }); nz(S, t, { type: 'lowpass', f: 1400, fEnd: 350, dur: 0.09, gain: 1, atk: 0.001 }); nz(S, t + 0.03, { f: 1800, q: 0.8, dur: 0.12, gain: 0.25, atk: 0.02 }); },
  carpet: (S, t) => { tn(S, t, { f: 120, fEnd: 60, dur: 0.09, gain: 0.3 }); nz(S, t, { type: 'lowpass', f: 480, dur: 0.1, gain: 1, atk: 0.003 }); nz(S, t + 0.01, { f: 900, q: 0.6, dur: 0.09, gain: 0.2, atk: 0.02 }); },
  wood: (S, t) => { tn(S, t, { f: 160, fEnd: 90, dur: 0.14, gain: 0.4 }); tn(S, t, { f: 235, fEnd: 200, dur: 0.09, gain: 0.3, type: 'triangle' }); nz(S, t, { type: 'lowpass', f: 1600, fEnd: 400, dur: 0.09, gain: 1, atk: 0.0008 }); if (S.rng() < 0.5) fm(S, t + 0.03, { f0: 420, f1: 520, dur: 0.12, ratio: 1.01, index0: 60, index1: 20, gain: 0.05, atk: 0.03 }); },
  drag: (S, t) => { nz(S, t, { f: 1100, fEnd: 700, q: 0.6, dur: 0.3, hold: 0.1, gain: 0.4, atk: 0.08 }); nz(S, t, { type: 'lowpass', f: 260, dur: 0.35, gain: 0.5, atk: 0.06 }); },
};
const BARRICADE = {
  thump: (S, t) => { tn(S, t, { f: 130, fEnd: 55, dur: 0.26, gain: 0.45 }); nz(S, t, { type: 'lowpass', f: 1800, fEnd: 300, dur: 0.18, gain: 1.2, atk: 0.001 }); modal(S, t, { freqs: [182, 311, 524, 790], dur: 0.25, gain: 0.35 }); crackle(S, t + 0.01, { dur: 0.16, hp: 900, rate: 70, dens: 0.4, gain: 0.25, type: 'bandpass', q: 1 }); },
  crack: (S, t) => { nz(S, t, { type: 'highpass', f: 2500, dur: 0.04, gain: 0.9, atk: 0.0003 }); crackle(S, t, { dur: 0.3, hp: 1700, rate: 90, dens: 0.4, gain: 0.8, type: 'bandpass', q: 1.2 }); tn(S, t, { f: 210, fEnd: 120, dur: 0.14, gain: 0.7, type: 'triangle' }); modal(S, t, { freqs: [640, 1010, 1730], dur: 0.09, gain: 0.3 }); },
  break: (S, t) => { BARRICADE.crack(S, t); tn(S, t, { f: 120, fEnd: 45, dur: 0.35, gain: 0.4 }); nz(S, t, { type: 'lowpass', f: 1500, fEnd: 250, dur: 0.25, gain: 0.9, atk: 0.001 }); crackle(S, t + 0.05, { dur: 0.6, hp: 1100, rate: 50, dens: 0.3, gain: 0.5, type: 'bandpass', q: 1 }); STEP.wood(S, t + 0.32); STEP.wood(S, t + 0.47); },
  repair: (S, t) => { for (const dt of [0, 0.16]) { nz(S, t + dt, { f: 2400, q: 1.5, dur: 0.03, gain: 0.8, atk: 0.0003 }); tn(S, t + dt, { f: 250, fEnd: 170, dur: 0.1, gain: 0.8, type: 'triangle' }); modal(S, t + dt, { freqs: [3100, 4800], dur: 0.05, gain: 0.12 }); } },
};
const splat = (S, t, g) => { const r = S.rng; for (let i = 0; i < 3; i++) nz(S, t + i * 0.018 + r() * 0.01, { f: 1600 + r() * 900, fEnd: 260 + r() * 150, q: 5, dur: 0.12 + r() * 0.08, gain: g * (0.8 - i * 0.2), atk: 0.004 }); nz(S, t, { type: 'lowpass', f: 900, fEnd: 250, dur: 0.14, gain: g * 0.6, atk: 0.002 }); };
const IMPACT = {
  flesh: (S, t) => { nz(S, t, { f: 650, q: 1.2, dur: 0.08, gain: 1.4, atk: 0.0005 }); tn(S, t, { f: 170, fEnd: 70, dur: 0.09, gain: 0.3 }); splat(S, t + 0.004, 0.5); },
  gore: (S, t) => { splat(S, t, 1.3); tn(S, t, { f: 140, fEnd: 55, dur: 0.14, gain: 0.25 }); crackle(S, t + 0.03, { dur: 0.25, hp: 500, rate: 45, dens: 0.4, gain: 0.3, type: 'bandpass', q: 3 }); },
  bone: (S, t) => { nz(S, t, { type: 'highpass', f: 2800, dur: 0.03, gain: 0.9, atk: 0.0002 }); nz(S, t, { f: 1300, q: 3, dur: 0.05, gain: 0.8, atk: 0.0004 }); tn(S, t, { f: 340, fEnd: 210, dur: 0.06, gain: 0.5, type: 'triangle' }); crackle(S, t + 0.01, { dur: 0.08, hp: 2200, rate: 120, dens: 0.4, gain: 0.4 }); },
  headshot: (S, t) => { IMPACT.bone(S, t); splat(S, t + 0.01, 1.1); tn(S, t, { f: 190, fEnd: 60, dur: 0.14, gain: 0.35 }); },
  plaster: (S, t) => { nz(S, t, { type: 'lowpass', f: 3500, fEnd: 700, dur: 0.1, gain: 1, atk: 0.0004 }); tn(S, t, { f: 170, fEnd: 90, dur: 0.07, gain: 0.5 }); crackle(S, t + 0.02, { dur: 0.2, hp: 2500, rate: 80, dens: 0.3, gain: 0.25 }); },
  wood: (S, t) => { nz(S, t, { f: 1500, q: 1.2, dur: 0.06, gain: 1, atk: 0.0004 }); tn(S, t, { f: 260, fEnd: 150, dur: 0.09, gain: 0.7, type: 'triangle' }); crackle(S, t + 0.01, { dur: 0.12, hp: 1600, rate: 90, dens: 0.4, gain: 0.4, type: 'bandpass', q: 1.2 }); },
  metal: (S, t) => { const d = 1 + (S.rng() - 0.5) * 0.2; nz(S, t, { type: 'highpass', f: 3000, dur: 0.03, gain: 0.9, atk: 0.0002 }); modal(S, t, { freqs: [1240 * d, 2710 * d, 4180 * d, 6350 * d], dur: 0.5, gain: 0.5 }); fm(S, t, { f0: 2400 * d, f1: 900 * d, dur: 0.18, ratio: 1.41, index0: 900, index1: 100, gain: 0.25 }); },
};
const UI = {
  buy: (S, t) => { modal(S, t, { freqs: [1320, 2640, 3960], dur: 0.25, gain: 0.5 }); modal(S, t + 0.09, { freqs: [1760, 3520, 5280], dur: 0.45, gain: 0.5 }); nz(S, t, { f: 5000, q: 2, dur: 0.02, gain: 0.2 }); },
  deny: (S, t) => { tn(S, t, { f: 160, dur: 0.12, hold: 0.06, gain: 0.5, type: 'square' }); tn(S, t, { f: 113, dur: 0.12, hold: 0.06, gain: 0.4, type: 'square' }); },
  round: (S, t) => { modal(S, t, { freqs: [110, 220.7, 331, 447, 556], dur: 3.2, gain: 0.7 }); tn(S, t, { f: 55, dur: 2.5, gain: 0.5, atk: 0.01 }); nz(S, t, { type: 'lowpass', f: 900, dur: 0.2, gain: 0.3 }); },
  pickup: (S, t) => { tn(S, t, { f: 660, dur: 0.18, gain: 0.4 }); tn(S, t + 0.1, { f: 990, dur: 0.3, gain: 0.4 }); tn(S, t + 0.1, { f: 1980, dur: 0.2, gain: 0.1 }); },
  hit: (S, t) => { nz(S, t, { f: 3800, q: 4, dur: 0.02, gain: 0.7, atk: 0.0002 }); tn(S, t, { f: 2400, dur: 0.03, gain: 0.25 }); },
  perk: (S, t) => { [523, 659, 784, 1047].forEach((f, i) => { tn(S, t + i * 0.09, { f, dur: 0.4, gain: 0.35 }); tn(S, t + i * 0.09, { f: f * 2, dur: 0.25, gain: 0.1 }); }); },
};
// ---- loops: (S, t, i, D) with D = loop length + crossfade ----
const noiseBed = (S, t, D, type, f, q, gain, fc, gc, out) => { const s = noiseSrc(S, t, D + 0.02), b = biq(S, type, f, q), g = gainN(S, gain); if (fc) b.frequency.setValueCurveAtTime(fc, t, D); if (gc) g.gain.setValueCurveAtTime(gc, t, D); s.connect(b); b.connect(g); g.connect(out || S.out); };
const hum = (S, t, D, f, g, type = 'sine', out) => { const o = oscN(S, type, f, t, D + 0.02), gg = gainN(S, g); o.connect(gg); gg.connect(out || S.out); return o; };
const LOOPS = {
  'amb.roomtone': (S, t, i, D) => { const r = S.rng; noiseBed(S, t, D, 'lowpass', 95, 0.5, 1.0, null, randCurve(r, 16, 0.8, 1.1)); noiseBed(S, t, D, 'bandpass', 420, 0.6, 0.05, randCurve(r, 12, 350, 520), null); noiseBed(S, t, D, 'highpass', 6000, 0.7, 0.008); hum(S, t, D, 60, 0.05); hum(S, t, D, 120, 0.022); hum(S, t, D, 180, 0.008); },
  'amb.wind': (S, t, i, D) => { const r = S.rng; noiseBed(S, t, D, 'bandpass', 520, 0.8, 1, randCurve(r, 28, 360, 950), randCurve(r, 28, 0.3, 1.0)); noiseBed(S, t, D, 'lowpass', 140, 0.6, 1, null, randCurve(r, 20, 0.4, 0.9)); noiseBed(S, t, D, 'bandpass', 2300, 12, 1, randCurve(r, 28, 1800, 2900), randCurve(r, 28, 0, 0.1, 0.75)); noiseBed(S, t, D, 'highpass', 4500, 0.7, 1, null, randCurve(r, 20, 0.01, 0.05)); },
  'amb.horde': (S, t, i, D) => { const r = S.rng, lp = biq(S, 'lowpass', 1300, 0.7), hp = biq(S, 'highpass', 150, 0.7); lp.connect(hp); hp.connect(S.out); const H = sub(S, lp), sets = ['walker', 'walker', 'runner', 'brute', 'crawler', 'bloater'], kinds = ['growl', 'moan', 'moan', 'growl', 'scream']; for (let k = 0; k < 16; k++) synthVocal(H, t + r() * (D - 2.7), VOICE_SETS[sets[Math.floor(r() * sets.length)]], kinds[Math.floor(r() * kinds.length)], 0.4 + r() * 0.6); noiseBed(H, t, D, 'bandpass', 300, 1, 0.5, randCurve(r, 16, 220, 420), randCurve(r, 16, 0.2, 0.6)); },
  'loop.flame': (S, t, i, D) => { const r = S.rng; noiseBed(S, t, D, 'lowpass', 900, 0.7, 1, randCurve(r, 30, 700, 1400, 0.3), randCurve(r, 30, 0.7, 1, 0.3)); noiseBed(S, t, D, 'lowpass', 120, 0.7, 0.9, null, randCurve(r, 20, 0.6, 1, 0.3)); noiseBed(S, t, D, 'bandpass', 2600, 0.7, 1, null, randCurve(r, 60, 0.05, 0.3, 0.1)); },
  'loop.cryo': (S, t, i, D) => { const r = S.rng; noiseBed(S, t, D, 'highpass', 3800, 0.7, 0.7, null, randCurve(r, 30, 0.75, 1, 0.3)); noiseBed(S, t, D, 'bandpass', 1500, 3, 0.25, randCurve(r, 20, 1200, 1900), null); const o = hum(S, t, D, 2400, 0.03); o.frequency.setValueCurveAtTime(randCurve(r, 30, 2300, 2500, 0.2), t, D); },
  'loop.beam': (S, t, i, D) => { const am = gainN(S, 1), lp = biq(S, 'lowpass', 2200, 1); lp.connect(am); am.connect(S.out); amLfo(S, am, 37, 0.45, t, D + 0.02, 'sine'); hum(S, t, D, 98, 0.5, 'sawtooth', lp); hum(S, t, D, 196.7, 0.3, 'sawtooth', lp); fm(S, t, { f0: 1480, f1: 1480, dur: 0.05, hold: D, ratio: 2.5, index0: 300, index1: 300, gain: 0.12, atk: 0.001 }); noiseBed(S, t, D, 'highpass', 5000, 0.7, 0.07); },
};
const XF = 0.5; // loop crossfade seconds

// ---------------------------------------------------------------------------------------------
// Event registry.  bus, len (max seconds to render), gain (linear playback gain of the normalised
// buffer), prio (0..5), vars (baked variations), pitchVar (+-fraction), levelVar (+-dB), send (reverb
// send, number or {indoor,outdoor}), maxInst (instance cap, oldest is choked), rate (bake sample-rate
// factor), flat (never spatialised), loop.
// ---------------------------------------------------------------------------------------------
function buildEvents() {
  const E = {}, def = (name, bus, len, synth, o = {}) => { E[name] = { name, bus, len, synth, gain: 1, prio: 2, vars: 3, pitchVar: 0.03, levelVar: 1, send: 0.2, maxInst: 0, choke: 0.04, rate: 1, flat: false, loop: false, ...o }; };
  for (const [k, p] of Object.entries(GUN_PRESETS)) { const len = 0.05 + Math.max(p.tail ? p.tail.dur : 0, p.sub ? p.sub.dur + (p.sub.atk || 0) : 0, p.body ? p.body.dur : 0, p.thump ? p.thump.dur : 0, ...(p.extra || []).map((e) => (e.dur || 0) + (e.hold || 0) + (e.atk || 0))) + 0.05; def('gun.' + k, p.bus || 'weapons', len, (S, t) => synthGun(S, t, p), { gain: p.gain, prio: 5, vars: 4, pitchVar: p.pitchVar || 0.035, levelVar: 1.2, send: p.send, maxInst: 3, choke: 0.05 }); }
  const fl = { dryFire: 0.12, magEject: 0.3, magInsert: 0.3, slideRack: 0.4, slideRelease: 0.25, boltRack: 0.55, hammerCock: 0.2, cylOpen: 0.3, cylClose: 0.25, cylSpin: 0.9, shellInsert: 0.25, pumpBack: 0.3, pumpForward: 0.3, cellEject: 0.4, cellInsert: 0.5, cellCharge: 1.0, holster: 0.45, handling: 0.35 };
  const fg = { dryFire: 0.3, cylSpin: 0.25, handling: 0.2, holster: 0.25, cellCharge: 0.3 };
  for (const k in FOLEY) def('foley.' + k, 'impacts', fl[k], FOLEY[k], { gain: fg[k] || 0.4, prio: 3, send: 0.12, maxInst: 2 });
  for (const k of ['hard', 'carpet', 'wood']) def('casing.' + k, 'impacts', 0.6, CASING[k], { gain: k === 'carpet' ? 0.1 : 0.16, prio: 0, vars: 4, pitchVar: 0.08, levelVar: 2, send: 0.15, maxInst: 4 });
  def('shell.hard', 'impacts', 0.6, CASING.shell, { gain: 0.18, prio: 0, vars: 4, pitchVar: 0.08, levelVar: 2, send: 0.15, maxInst: 3 });
  def('melee.swing', 'weapons', 0.3, MELEE.swing, { gain: 0.3, prio: 3, send: 0.1 }); def('melee.hit', 'impacts', 0.3, MELEE.hit, { gain: 1.0, prio: 4, send: 0.3 }); def('melee.energySwing', 'weapons', 0.35, MELEE.energySwing, { gain: 0.4, prio: 3, send: 0.2 });
  const vg = { growl: 0.8, moan: 0.65, attack: 1.0, pain: 0.9, death: 0.9, scream: 0.9 }, vp = { growl: 2, moan: 1, attack: 4, pain: 3, death: 3, scream: 4 };
  for (const [sn, vs] of Object.entries(VOICE_SETS)) {
    for (const k in VOCAL) def(`zom.${sn}.${k}`, 'creatures', VOCAL[k].dur[1] + 0.06, (S, t) => synthVocal(S, t, vs, k), { gain: vg[k], prio: vp[k], vars: k === 'growl' || k === 'attack' || k === 'pain' ? 3 : 2, pitchVar: 0.06, levelVar: 1.5, send: 0.3, rate: 0.5, maxInst: k === 'growl' || k === 'moan' ? 5 : 4 });
    def(`zom.${sn}.breath`, 'creatures', 1.8, (S, t) => synthBreath(S, t, vs), { gain: 0.22, prio: 1, vars: 2, pitchVar: 0.06, send: 0.15, rate: 0.5, maxInst: 3 });
  }
  for (const k in STEP) def('step.' + k, 'creatures', k === 'drag' ? 0.5 : 0.25, STEP[k], { gain: k === 'carpet' ? 0.45 : 0.7, prio: 1, vars: 4, pitchVar: 0.08, levelVar: 2.5, send: 0.2, maxInst: 4 });
  def('barricade.thump', 'impacts', 0.4, BARRICADE.thump, { gain: 0.8, prio: 4, send: 0.4, maxInst: 3 }); def('barricade.crack', 'impacts', 0.4, BARRICADE.crack, { gain: 0.75, prio: 4, send: 0.35, maxInst: 3 });
  def('barricade.break', 'impacts', 0.8, BARRICADE.break, { gain: 0.9, prio: 4, send: 0.4, maxInst: 2 }); def('barricade.repair', 'impacts', 0.35, BARRICADE.repair, { gain: 0.5, prio: 3, send: 0.25, maxInst: 2 });
  const ig = { flesh: 0.7, gore: 0.7, bone: 0.7, headshot: 0.9, plaster: 0.5, wood: 0.5, metal: 0.4 };
  for (const k in IMPACT) def('imp.' + k, 'impacts', k === 'metal' ? 0.6 : 0.35, IMPACT[k], { gain: ig[k], prio: k === 'headshot' ? 3 : 2, vars: 4, pitchVar: 0.08, levelVar: 2, send: 0.25, maxInst: 4 });
  for (const k in UI) def('ui.' + k, 'ui', k === 'round' ? 3.4 : 0.7, UI[k], { gain: 0.35, prio: 5, vars: 1, pitchVar: 0, levelVar: 0, send: 0, flat: true });
  const ll = { 'amb.roomtone': 6, 'amb.wind': 9, 'amb.horde': 8, 'loop.flame': 2.5, 'loop.cryo': 2.5, 'loop.beam': 1.5 }, lg = { 'amb.roomtone': 0.05, 'amb.wind': 0.2, 'amb.horde': 0.3, 'loop.flame': 0.5, 'loop.cryo': 0.35, 'loop.beam': 0.35 };
  for (const k in LOOPS) { const amb = k.startsWith('amb.'); def(k, amb ? 'ambience' : 'weapons', ll[k], LOOPS[k], { gain: lg[k], prio: amb ? 1 : 5, vars: 1, pitchVar: 0, levelVar: 0, send: amb ? 0 : 0.3, loop: true, rate: amb ? 0.5 : 1 }); }
  return E;
}

// ---------------------------------------------------------------------------------------------
// Procedural impulse responses
// ---------------------------------------------------------------------------------------------
/** o: { len, rt60, early:[[ms,gain]...], damp0, damp1 (Hz), predelay (s), onset (s), echoes:[[ms,gain]...], tailGain, energy, seed }
 *  The result is scaled so each channel's sum of squares == energy (use with ConvolverNode.normalize = false: wet energy =
 *  dry energy * send^2 * energy for broadband input, so reverb levels are predictable and independent of IR length). */
export function makeImpulse(sampleRate, o) {
  const { len, rt60, early = [], damp0 = 9000, damp1 = 1500, predelay = 0, onset = 0, echoes = [], tailGain = 1, energy = 1, seed = 7 } = o;
  const n = Math.ceil(len * sampleRate), buf = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate }), k = Math.log(1000) / (rt60 * sampleRate), pd = Math.round(predelay * sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch), r = rng32(seed * 131 + ch * 977); let y = 0;
    for (let i = pd; i < n; i++) { const j = i - pd, u = j / n, a = 1 - Math.exp(-6.2832 * damp0 * Math.pow(damp1 / damp0, u) / sampleRate); y += a * ((r() * 2 - 1) * Math.exp(-k * j) * (onset ? Math.min(1, j / (onset * sampleRate)) : 1) - y); d[i] = y * tailGain; }
    for (const [ms, g] of early) { const i = Math.round(ms * 0.001 * sampleRate * (ch ? 1.06 : 0.97)) + pd; if (i < n) d[i] += g * (r() < 0.5 ? -1 : 1); }
    for (const [ms, g] of echoes) { const i0 = Math.round(ms * 0.001 * sampleRate * (ch ? 1.04 : 0.98)); let z = 0; for (let j = 0; j < sampleRate * 0.012 && i0 + j < n; j++) { z += 0.25 * ((r() * 2 - 1) - z); d[i0 + j] += z * g * Math.exp(-j / (sampleRate * 0.004)) * 3; } }
    const fo = Math.min(n, Math.round(0.02 * sampleRate)); for (let i = 0; i < fo; i++) d[n - 1 - i] *= i / fo;
    let e = 0; for (let i = 0; i < n; i++) e += d[i] * d[i]; const sc = Math.sqrt(energy / Math.max(1e-12, e)); for (let i = 0; i < n; i++) d[i] *= sc;
  }
  return buf;
}
/** Indoor IR from real room dimensions (metres). absorption ~0.15 (bare) .. 0.4 (soft furnished). */
export function roomImpulse(sampleRate, { width = 4, depth = 3.6, height = 2.5, absorption = 0.2, seed = 7 } = {}) {
  const V = width * depth * height, A = 2 * (width * depth + width * height + depth * height) * absorption, rt60 = clamp(0.161 * V / A, 0.2, 1.2);
  const early = [width, depth, 3.2, 2 * (height - 1.6), Math.hypot(width, depth), width * 1.5, depth * 1.5, Math.hypot(width, 3.2)].map((dist) => [dist / 0.343, 0.75 * (1 - absorption) / (1 + dist * 0.5)]);
  return makeImpulse(sampleRate, { len: Math.min(1.4, rt60 * 1.15 + 0.05), rt60, early, damp0: 9000, damp1: 2200 - 2000 * absorption, seed });
}
export function yardImpulse(sampleRate, seed = 11) { return makeImpulse(sampleRate, { len: 1.8, rt60: 1.5, predelay: 0.022, onset: 0.06, damp0: 4200, damp1: 600, tailGain: 0.55, energy: 0.15, echoes: [[68, 0.5], [117, 0.38], [171, 0.3], [262, 0.2], [395, 0.12]], seed }); }

// ---------------------------------------------------------------------------------------------
// Voice handle (also the loop handle: set(x, y, z, occlusion, gain), stop()).  A handle is valid until it is
// stopped or ends; after that its methods do nothing.
// ---------------------------------------------------------------------------------------------
class Voice {
  constructor(eng, ev, slot, prio, t0) {
    this.eng = eng; this.ev = ev; this.slot = slot; this.prio = prio; this.t0 = t0; this.endT = t0; this.vg = null;
    this.srcs = [null, null, null, null, null, null]; this.nSrc = 0; this.live = null; this.alive = true; this.nodes = 0; this.g0 = 1; this.gain = 1; this.occ = 0; this.loop = false;
  }
  get active() { return this.alive && this.endT > this.eng.ctx.currentTime; }
  _mine() { return this.alive && this.slot.voice === this; }
  setPosition(x, y, z) { const s = this.slot, p = s.pan; if (!p || !this._mine()) return; p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; s.px = x; s.py = y; s.pz = z; }
  setOcclusion(o, tc = 0.08) { if (this._mine() && Math.abs(o - this.occ) > 0.01) { this.occ = o; this.eng._occ(this.slot, o, this.eng.ctx.currentTime, tc); } }
  setGain(g, tc = 0.05) { if (this.alive && Math.abs(g - this.gain) > 0.005) { this.gain = g; this.vg.gain.setTargetAtTime(this.g0 * g, this.eng.ctx.currentTime, tc); } }
  /** Loop-handle contract: position (x undefined/null = leave), occlusion 0..1, gain multiplier. */
  set(x, y, z, occlusion, gain) { if (x !== undefined && x !== null) this.setPosition(x, y, z); if (occlusion !== undefined) this.setOcclusion(occlusion); if (gain !== undefined) this.setGain(gain); }
  stop(fade = 0.06) { this.eng._kill(this, this.eng.ctx.currentTime, fade); }
}
/** Returned by loop() when nothing can play (no context yet, loop not baked, no free voice). */
export const NULL_HANDLE = Object.freeze({ active: false, nodes: 0, set() {}, setPosition() {}, setOcclusion() {}, setGain() {}, stop() {} });
const NO_OPTS = Object.freeze({});
// pseudo-events for the Sfx compatibility layer
const CT_HEAD = { name: '', bus: 'ui', prio: 2, maxInst: 0, send: 0, flat: false };
const CT_BURST = { name: '', bus: 'weapons', prio: 3, maxInst: 0, send: 0.12, flat: false };
const CT_POS = { name: '', bus: 'impacts', prio: 2, maxInst: 0, send: 0.2, flat: false };
const BAKE_STAGES = [['gun.', 'foley.', 'ui.', 'casing.', 'shell.', 'imp.', 'melee.', 'step.', 'barricade.', 'loop.'], ['zom.', 'amb.']];

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------
export class AudioEngine {
  /**
   * o: AUDIO_MIX overrides plus { context (inject any BaseAudioContext, e.g. OfflineAudioContext for tests),
   * quality ({ voices, hrtfVoices, reverb }), synth: 'baked'|'live', seed, variations, bank (share buffers),
   * autoLoad (default true: resume() loads the manifest and bakes), manifestUrl, OfflineAudioContext }.
   */
  constructor(o = {}) {
    this.opts = { synth: 'baked', seed: 1337, variations: 0, autoLoad: true, ...AUDIO_MIX, ...o };
    if (!this.opts.manifestUrl) { try { this.opts.manifestUrl = new URL('../' + this.opts.manifest, import.meta.url).href; } catch (e) { this.opts.manifestUrl = ''; } }
    this.ctx = null; this.events = buildEvents(); this.names = eventNames(this.events);
    this.bank = o.bank || { baked: new Map(), samples: new Map(), normK: new Map() };
    this.quality = o.quality || { voices: 24, hrtfVoices: 6, reverb: 1 }; this.volume = 1;
    this.revKind = 'indoor'; this.revAmount = this.opts.reverbAmount; this._revOn = false;
    this._baking = new Map(); this._rng = rng32(this.opts.seed); this._live = []; this._lp = [0, 1.6, 0]; this._amb = null; this._specs = new Map();
    this._pickGain = 1; this._lastRank = 0; this._warmed = false; this.loading = null;
    this.stats = { nodesCreated: 0, nodesPersistent: 0, nodesVoice: 0, peakNodesVoice: 0, voices: 0, peakVoices: 0, started: 0, stolen: 0, choked: 0, dropped: 0, sampleHits: 0, liveSynth: 0, bakedSeconds: 0, bakedBytes: 0, bakeMs: 0 };
    if (o.context) this.init(o.context);
  }
  get t() { return this.ctx ? this.ctx.currentTime : 0; }
  /** Call from a user gesture. Creates the AudioContext on first call and starts lazy loading (never blocks). */
  resume() {
    if (!this.ctx) { const AC = globalThis.AudioContext || globalThis.webkitAudioContext; if (!AC) return; this.init(new AC({ latencyHint: 'interactive' }), true); setTimeout(() => this._finishInit(), 0); }
    if (this.ctx.state === 'suspended' && this.ctx.resume) this.ctx.resume();
    if (this.opts.autoLoad && !this._warmed) { this._warmed = true; setTimeout(() => { this.loading = this.warm(); }, 0); }
  }
  /** Load the sample manifest, then bake synthesis in two stages (weapons/foley/impacts first, creatures/ambience after). */
  async warm() {
    this._warmed = true;
    try { await this.loadManifest(); } catch (e) { /* no manifest: synthesis only */ }
    for (const st of BAKE_STAGES) { try { await this.prebake(st); } catch (e) { /* live synthesis stays as fallback */ } }
  }
  async loadManifest(url = this.opts.manifestUrl, fetchImpl = globalThis.fetch && globalThis.fetch.bind(globalThis)) {
    if (!url || !fetchImpl || !this.ctx) return null;
    const res = await fetchImpl(url); if (!res.ok) return null;
    return this.loadSamples(await res.json(), { baseUrl: new URL('.', url).href, fetchImpl });
  }
  _n(node) { this.stats.nodesCreated++; return node; }

  /** Build the graph on `ac`. deferred: leave the generated buffers (noise, gun layers, IRs; ~50 ms of maths) to
   *  _finishInit() on a later task so the gesture that creates the context never hitches. */
  init(ac, deferred = false) {
    const o = this.opts; this.ctx = ac; this.layers = null; this.noise = null; this.irIndoor = this.irOutdoor = null;
    // master chain
    this.master = this._n(ac.createGain()); this.master.gain.value = o.masterGain * this.volume;
    const comp = this.comp = this._n(ac.createDynamicsCompressor()); comp.threshold.value = o.compThreshold; comp.knee.value = o.compKnee; comp.ratio.value = o.compRatio; comp.attack.value = o.compAttack; comp.release.value = o.compRelease;
    const clip = this.clip = this._n(ac.createWaveShaper()), cc = new Float32Array(2049); for (let i = 0; i < 2049; i++) cc[i] = o.clip * Math.tanh(1.6 * (i / 1024 - 1)) / Math.tanh(1.6); clip.curve = cc;
    const lc = this._n(ac.createBiquadFilter()); lc.type = 'highpass'; lc.frequency.value = o.lowCut; lc.Q.value = 0.7; this.master.connect(lc); lc.connect(comp); comp.connect(clip); clip.connect(ac.destination);
    this.duck = this._n(ac.createGain()); this.duck.connect(this.master);
    this.buses = {}; for (const b of ['weapons', 'creatures', 'impacts', 'ambience', 'ui']) { const g = this.buses[b] = this._n(ac.createGain()); g.connect(b === 'weapons' || b === 'ui' ? this.master : this.duck); }
    // reverb: one shared convolver; the two generated IRs are swapped by setReverb()
    this.revIn = this._n(ac.createGain()); this.revHp = this._n(ac.createBiquadFilter()); this.revHp.type = 'highpass'; this.revHp.frequency.value = 110; this.revIn.connect(this.revHp);
    this.conv = this._n(ac.createConvolver()); this.conv.normalize = false;
    this.revOut = this._n(ac.createGain()); this.revOut.gain.value = 0; this.conv.connect(this.revOut); this.revOut.connect(this.master);
    this.pos = []; this.flat = []; this._d2 = new Float64Array(64);
    this.setQuality(this.quality);
    this.stats.nodesPersistent = this.stats.nodesCreated;
    if (!deferred) this._finishInit();
  }
  _finishInit() {
    if (this.noise) return; const ac = this.ctx, o = this.opts, sr = ac.sampleRate;
    const nz = ac.createBuffer(1, sr * 2, sr), nd = nz.getChannelData(0), nr = rng32(o.seed ^ 0x9e3779b9); for (let i = 0; i < nd.length; i++) nd[i] = nr() * 2 - 1;
    this.layers = makeLayers(ac, o.seed); this.irIndoor = roomImpulse(sr, o.room); this.irOutdoor = yardImpulse(sr);
    this.conv.buffer = this.revKind === 'outdoor' ? this.irOutdoor : this.irIndoor; this.noise = nz;
  }
  _mkSlot(positional) {
    const ac = this.ctx, o = this.opts, s = { voice: null, bus: null, in: this._n(ac.createGain()), send: this._n(ac.createGain()), occ: null, pan: null, out: null, model: '', px: 0, py: 0, pz: 0, sendLevel: 0 };
    if (!positional) { s.in.connect(s.send); s.out = s.in; } else {
      s.occ = this._n(ac.createBiquadFilter()); s.occ.type = 'lowpass'; s.occ.frequency.value = 20000; s.occ.Q.value = 0.5;
      const p = s.pan = this._n(ac.createPanner()); p.panningModel = s.model = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = o.refDistance; p.rolloffFactor = o.rolloff; p.maxDistance = o.maxDistance;
      s.in.connect(s.occ); s.occ.connect(p); s.occ.connect(s.send); s.out = p;
    }
    s.send.gain.value = 0; s.send.connect(this.revIn); return s;
  }

  // ---- quality / mixer ----
  /** q: the live quality tier ({ voices, hrtfVoices, reverb }). Safe to call before the context exists. */
  setQuality(q) {
    if (q) this.quality = q; if (!this.ctx) return;
    const o = this.opts, total = Math.max(6, (this.quality.voices | 0) || 24), nFlat = clamp(Math.round(total * o.flatShare), o.flatMin, o.flatMax);
    this.nFlat = nFlat; this.nPos = Math.max(2, total - nFlat); this.nHrtf = Math.max(0, this.quality.hrtfVoices ?? 6); this._hardCap = this.nPos + this.nFlat + o.maxDying;
    while (this.pos.length < this.nPos) this.pos.push(this._mkSlot(true));
    while (this.flat.length < this.nFlat) this.flat.push(this._mkSlot(false));
    const now = this.ctx.currentTime;
    for (let i = this.nPos; i < this.pos.length; i++) { const v = this.pos[i].voice; if (v) this._kill(v, now, 0.05); }
    for (let i = this.nFlat; i < this.flat.length; i++) { const v = this.flat[i].voice; if (v) this._kill(v, now, 0.05); }
    if (this._d2.length < this.pos.length) this._d2 = new Float64Array(this.pos.length * 2);
    this._applyReverb(0.05); this._rank(now);
  }
  setVolume(v) { this.volume = clamp(v, 0, 1); if (this.ctx) this.master.gain.setTargetAtTime(this.opts.masterGain * this.volume, this.ctx.currentTime, 0.05); }
  setMasterGain(g, tc = 0.05) { this.opts.masterGain = g; this.setVolume(this.volume); }
  setBusGain(bus, g, tc = 0.05) { this.buses[bus].gain.setTargetAtTime(g, this.t, tc); }
  /** mode: 'indoor' | 'outdoor' (swaps the shared convolver's IR); amount: wet return level 0..1.5. */
  setReverb(mode, amount, tc = 0.08) {
    if (amount !== undefined) this.revAmount = amount;
    if ((mode === 'indoor' || mode === 'outdoor') && mode !== this.revKind) { this.revKind = mode; if (this.ctx && this.irIndoor) this.conv.buffer = mode === 'outdoor' ? this.irOutdoor : this.irIndoor; }
    if (this.ctx) this._applyReverb(tc);
  }
  _applyReverb(tc) {
    const on = !!this.quality.reverb, t = this.ctx.currentTime;
    if (on !== this._revOn) { if (on) this.revHp.connect(this.conv); else this.revHp.disconnect(); this._revOn = on; }
    const g = on ? this.revAmount : 0; if (tc > 0) this.revOut.gain.setTargetAtTime(g, t, tc); else { this.revOut.gain.cancelScheduledValues(0); this.revOut.gain.value = g; }
  }
  /** Rebuild the indoor IR from the scanned room (metres). Setup time only: swapping a live IR can click. */
  setRoom(dims) { this.opts.room = dims; if (!this.ctx || !this.irIndoor) return; this.irIndoor = roomImpulse(this.ctx.sampleRate, dims); if (this.revKind === 'indoor') this.conv.buffer = this.irIndoor; }
  setListener(camera) { if (!this.ctx) return; const e = camera.matrixWorld.elements; this.setListenerPose(e[12], e[13], e[14], -e[8], -e[9], -e[10], e[4], e[5], e[6]); }
  setListenerPose(px, py, pz, fx, fy, fz, ux, uy, uz) {
    if (!this.ctx) return; const l = this.ctx.listener; this._lp[0] = px; this._lp[1] = py; this._lp[2] = pz;
    if (l.positionX) { l.positionX.value = px; l.positionY.value = py; l.positionZ.value = pz; l.forwardX.value = fx; l.forwardY.value = fy; l.forwardZ.value = fz; l.upX.value = ux; l.upY.value = uy; l.upZ.value = uz; } else { l.setPosition(px, py, pz); l.setOrientation(fx, fy, fz, ux, uy, uz); }
  }
  _occ(slot, o, t, tc) { // occlusion 0..1 -> low-pass 20 kHz..occlusionMinHz (12 dB/oct) and up to occlusionGainCut of gain
    if (!slot.occ) return; o = clamp(o, 0, 1); const f = 20000 * Math.pow(this.opts.occlusionMinHz / 20000, o), g = 1 - this.opts.occlusionGainCut * o;
    if (tc > 0) { slot.occ.frequency.setTargetAtTime(f, t, tc); slot.in.gain.setTargetAtTime(g, t, tc); } else { slot.occ.frequency.cancelScheduledValues(0); slot.occ.frequency.setValueAtTime(f, t); slot.in.gain.cancelScheduledValues(0); slot.in.gain.setValueAtTime(g, t); }
  }

  // ---- voice pool ----
  _alloc(positional, prio, tRef) {
    const pool = positional ? this.pos : this.flat, n = positional ? this.nPos : this.nFlat;
    for (let i = 0; i < n; i++) { const s = pool[i]; if (!s.voice || s.voice.endT <= tRef) return s; }
    let best = null, bs = Infinity;
    for (let i = 0; i < n; i++) { const v = pool[i].voice, sc = v.prio * 1000 + Math.min(v.endT - tRef, 10); if (sc < bs) { bs = sc; best = pool[i]; } }
    if (!best || best.voice.prio > prio) return null;
    this._kill(best.voice, tRef, 0.012); this.stats.stolen++; return best;
  }
  _kill(v, t, fade) {
    if (!v.alive) return; v.alive = false; const g = v.vg.gain; g.cancelScheduledValues(t); g.setTargetAtTime(0, t, Math.max(0.001, fade / 4));
    for (let i = 0; i < v.nSrc; i++) { try { v.srcs[i].stop(t + fade); } catch (e) { /* already stopped */ } }
    if (v.live) for (let i = 0; i < v.live.length; i++) { try { v.live[i].stop(t + fade); } catch (e) { /* already stopped */ } }
    v.endT = Math.min(v.endT, t + fade);
  }
  _sweep(now) {
    const L = this._live; let w = 0;
    for (let i = 0; i < L.length; i++) { const v = L[i]; if (v.endT + 0.05 < now) { v.vg.disconnect(); v.alive = false; this.stats.nodesVoice -= v.nodes; if (v.slot.voice === v) v.slot.voice = null; } else L[w++] = v; }
    L.length = w; this.stats.voices = w;
  }
  /** Keep HRTF on the quality.hrtfVoices nearest positional voices (priority >= hrtfMinPrio); the rest use equal-power. */
  _rank(now) {
    const P = this.pos, n = this.nPos, d = this._d2, k = this.nHrtf, lx = this._lp[0], ly = this._lp[1], lz = this._lp[2], mp = this.opts.hrtfMinPrio;
    for (let i = 0; i < n; i++) { const s = P[i], v = s.voice; d[i] = v && v.alive && v.endT > now && v.prio >= mp ? (s.px - lx) ** 2 + (s.py - ly) ** 2 + (s.pz - lz) ** 2 : Infinity; }
    for (let i = 0; i < n; i++) {
      let want = 'equalpower';
      if (d[i] !== Infinity) { let c = 0; for (let j = 0; j < n; j++) if (d[j] < d[i] || (d[j] === d[i] && j < i)) c++; if (c < k) want = 'HRTF'; }
      const s = P[i]; if (s.model !== want) { s.pan.panningModel = want; s.model = want; }
    }
    this._lastRank = now;
  }
  /** Call once per frame: frees finished voices and re-ranks HRTF voices every AUDIO_MIX.rankInterval seconds. */
  update() { if (!this.ctx) return; const now = this.ctx.currentTime; this._sweep(now); if (now - this._lastRank >= this.opts.rankInterval) this._rank(now); }
  get hrtfCount() { let c = 0; for (let i = 0; i < this.nPos; i++) if (this.pos[i].model === 'HRTF') c++; return c; }

  _choose(ev, variant) { // returns an AudioBuffer (and sets _pickGain) or null
    const sm = this.bank.samples.get(ev.name), list = sm ? sm.buffers : this.bank.baked.get(ev.name); if (!list || !list.length) return null;
    let i = 0;
    if (variant !== undefined && variant !== null) i = (variant | 0) % list.length;
    else if (list.length > 1) { i = ((ev._last ?? -1) + 1 + Math.floor(this._rng() * (list.length - 1))) % list.length; ev._last = i; }
    this._pickGain = sm ? sm.gain : 1; if (sm) this.stats.sampleHits++; return list[i];
  }
  _send(ev, indoor) { const s = ev.send; return typeof s === 'number' ? s : s ? (indoor ? s.indoor : s.outdoor) ?? 0.3 : 0; }
  /** Claim a slot and a voice gain for `ev`. Returns the Voice (not yet committed) or null if dropped. */
  _begin(ev, positional, x, y, z, prio, t0, send) {
    const ac = this.ctx, now = ac.currentTime, st = this.stats, L = this._live; this._sweep(now);
    if (L.length >= this._hardCap) { st.dropped++; return null; }
    if (ev.maxInst) {
      let n = 0, old = null; for (let i = 0; i < L.length; i++) { const v = L[i]; if (v.ev === ev && v.alive && v.endT > t0) { n++; if (!old || v.t0 < old.t0) old = v; } }
      if (n >= ev.maxInst && old) { if (old.prio > prio) { st.dropped++; return null; } this._kill(old, t0, ev.choke || 0.04); st.choked++; }
    }
    const slot = this._alloc(positional, prio, t0); if (!slot) { st.dropped++; return null; }
    const v = new Voice(this, ev, slot, prio, t0); v.vg = this._n(ac.createGain()); v.nodes = 1; v.vg.gain.value = 0;
    const bus = this.buses[ev.bus] || this.buses.impacts; if (slot.bus !== bus) { if (slot.bus) slot.out.disconnect(slot.bus); slot.out.connect(bus); slot.bus = bus; }
    if (positional) {
      const p = slot.pan; p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; slot.px = x; slot.py = y; slot.pz = z;
      const d = Math.hypot(x - this._lp[0], y - this._lp[1], z - this._lp[2]); send *= Math.sqrt(Math.min(1, 1.2 / Math.max(0.3, d)));
    }
    slot.sendLevel = send; slot.send.gain.cancelScheduledValues(0); slot.send.gain.setValueAtTime(send, now);
    v.vg.connect(slot.in); slot.voice = v; return v;
  }
  _commit(v, g, occ, fadeIn) {
    const st = this.stats, t0 = v.t0; v.g0 = g; v.occ = occ || 0;
    const sl = v.slot; if (sl.occ) { const now = this.ctx.currentTime; this._occ(sl, v.occ, now, 0); if (v.occ) { sl.send.gain.cancelScheduledValues(0); sl.send.gain.setValueAtTime(sl.sendLevel * (1 - 0.3 * v.occ), now); } }
    if (fadeIn) { v.vg.gain.setValueAtTime(0, t0); v.vg.gain.linearRampToValueAtTime(g, t0 + fadeIn); } else v.vg.gain.value = g;
    this._live.push(v); st.started++; st.voices = this._live.length; st.nodesVoice += v.nodes;
    if (st.voices > st.peakVoices) st.peakVoices = st.voices; if (st.nodesVoice > st.peakNodesVoice) st.peakNodesVoice = st.nodesVoice;
    if (v.slot.pan) this._rank(this.ctx.currentTime);
    return v;
  }
  _addBuf(v, buf, t, rate, gain, loop) {
    const ac = this.ctx, src = this._n(ac.createBufferSource()); src.buffer = buf; src.playbackRate.value = rate; v.nodes++;
    if (gain !== 1) { const g = this._n(ac.createGain()); g.gain.value = gain; src.connect(g); g.connect(v.vg); v.nodes++; } else src.connect(v.vg);
    if (loop) { src.loop = true; src.start(t, this._rng() * buf.duration); v.endT = Infinity; } else { src.start(t); const e = t + buf.duration / rate + 0.005; if (e > v.endT) v.endT = e; }
    if (v.nSrc < v.srcs.length) v.srcs[v.nSrc++] = src;
  }
  _addLive(v, ev, t) { // build the recipe graph for this voice only (fallback until the event is baked)
    if (!this.noise) this._finishInit();
    const S = { ac: this.ctx, out: v.vg, noise: this.noise, rng: this._rng, srcs: [], c: { n: 0 } }; ev.synth(S, t, 0, ev.len + (ev.loop ? XF : 0));
    v.live = S.srcs; v.nodes += S.c.n; this.stats.nodesCreated += S.c.n; this.stats.liveSynth++; const e = t + ev.len; if (e > v.endT) v.endT = e;
    return this.bank.normK.get(ev.name) || 1;
  }

  // ---- public playback ----
  /** One-shot. x/y/z omitted (or null) = head-locked. o: { gain, pitch, occlusion, variant, priority, when, send, fadeIn }. */
  play(name, x, y, z, o) { if (x !== null && typeof x === 'object') { o = x; x = undefined; } return this._play(name, x, y, z, o || NO_OPTS, false); }
  /** Looping voice. o: { x, y, z (omit = head-locked), gain, occlusion, priority, fadeIn }. Always returns a handle. */
  loop(name, o) { o = o || NO_OPTS; return this._play(name, o.x, o.y, o.z, o, true) || NULL_HANDLE; }
  _play(name, x, y, z, o, loop) {
    const ev = typeof name === 'string' ? this.events[name] : name; if (!this.ctx || !ev) return null;
    loop = loop || (o.loop ?? ev.loop);
    const positional = x !== undefined && x !== null && !ev.flat, prio = o.priority ?? ev.prio, t0 = this.ctx.currentTime + (o.when || 0);
    const buf = ev.synth && this.opts.synth === 'live' && !loop && !this.bank.samples.has(ev.name) ? null : this._choose(ev, o.variant);
    if (!buf && (loop || !ev.synth)) { this.stats.dropped++; return null; } // loops only exist as buffers (baked in warm())
    const v = this._begin(ev, positional, x, y, z, prio, t0, o.send ?? this._send(ev, this.revKind === 'indoor')); if (!v) return null;
    const r = this._rng, rate = (o.pitch || 1) * (1 + (r() * 2 - 1) * ev.pitchVar); let g = ev.gain * (o.gain ?? 1) * dbToLin((r() * 2 - 1) * ev.levelVar);
    if (buf) { g *= this._pickGain; this._addBuf(v, buf, t0, rate, 1, loop); } else g *= this._addLive(v, ev, t0);
    v.loop = loop; return this._commit(v, g, o.occlusion, o.fadeIn ?? (loop ? 0.05 : 0));
  }
  /**
   * One layered gunshot. weapon: a WEAPONS entry, a weapon id or a GUN_LAYERS preset name. x/y/z omitted = the
   * player's own shot (head-locked, ducks the world). o: { tier 0..2 (Overclock), indoor (default: current
   * reverb mode), gain, pitch, variant, priority, occlusion, when }. Returns the voice or null (beam/cone weapons
   * use loop()).
   */
  gunshot(weapon, x, y, z, o) {
    if (x !== null && typeof x === 'object') { o = x; x = undefined; } o = o || NO_OPTS;
    const s = this._gunSpec(weapon); if (!s || !this.ctx) return null; if (!this.noise) this._finishInit();
    const ev = s.ev, positional = x !== undefined && x !== null, tier = Math.min(2, o.tier | 0), indoor = o.indoor ?? this.revKind === 'indoor';
    const buf = this.opts.synth === 'live' && !this.bank.samples.has(ev.name) ? null : this._choose(ev, o.variant);
    if (!buf && !ev.synth) return null;
    const t0 = this.ctx.currentTime + (o.when || 0), send = (indoor ? s.send.indoor : s.send.outdoor) * (1 + 0.1 * tier);
    const v = this._begin(ev, positional, x, y, z, o.priority ?? (positional ? 4 : 5), t0, send); if (!v) return null;
    const r = this._rng, j = 1 + (r() * 2 - 1) * ev.pitchVar, rate = s.rate * j * (o.pitch || 1) * (1 - 0.025 * tier);
    let g = ev.gain * s.gain * (o.gain ?? 1) * dbToLin((r() * 2 - 1) * ev.levelVar + 0.8 * tier);
    const sampled = !!buf && this.bank.samples.has(ev.name);
    if (buf) { g *= this._pickGain; this._addBuf(v, buf, t0, rate, 1, false); } else g *= this._addLive(v, ev, t0);
    const L = this.layers, mb = L && s.mech ? L.mech[s.mech] : null;
    if (mb && s.mechGain > 0) this._addBuf(v, mb, t0, s.mechRate * (1 + (r() * 2 - 1) * 0.04), s.mechGain, false);
    if (L && s.sub > 0) this._addBuf(v, L.sub, t0, s.subRate * (1 + (r() * 2 - 1) * 0.03), s.sub * (sampled ? 1 : s.synthSub) * (1 + 0.3 * tier), false);
    if (L && tier > 0) this._addBuf(v, L.tier[tier - 1], t0, 1 + (r() * 2 - 1) * 0.02, s.tierGain, false);
    this._commit(v, g, o.occlusion, 0);
    if (!positional) { const dg = this.duck.gain; dg.cancelScheduledValues(t0); dg.setTargetAtTime(this.opts.duckDepth, t0, 0.004); dg.setTargetAtTime(1, t0 + 0.07, this.opts.duckRelease); }
    return v;
  }
  /** Resolved layer settings for a weapon (cached; null for loop/melee weapons). */
  _gunSpec(w) {
    let s = this._specs.get(w); if (s !== undefined) return s;
    let a = null, id = null;
    if (typeof w === 'string') { const wd = WEAPONS.find((x) => x.id === w); if (wd) { a = wd.audio || null; id = w; } else a = { preset: w }; }
    else if (w && typeof w === 'object') { a = w.audio || null; id = w.id || null; }
    const preset = (a && a.preset) || id, base = GUN_LAYERS[preset];
    s = null;
    if (base && !(a && a.loop)) {
      s = { ...LAYER_DEFAULT, ...base, ...(a || {}) }; s.ev = this.events[s.sample || s.body];
      if (!s.ev) s = null; else { const gp = GUN_PRESETS[s.ev.name.slice(4)]; s.send = s.send || (gp && gp.send) || SEND_DEFAULT; }
    }
    this._specs.set(w, s); return s;
  }
  // named helpers (precomputed names: no string building per call)
  foley(name, x, y, z, o) { return this.play(this.names.foley[name], x, y, z, o); }
  vocal(set, kind, x, y, z, o) { const t = this.names.zom[set]; return t ? this.play(t[kind], x, y, z, o) : null; }
  step(surface, x, y, z, o) { return this.play(this.names.step[surface], x, y, z, o); }
  casing(surface, x, y, z, o) { return this.play(this.names.casing[surface], x, y, z, o); }
  impact(kind, x, y, z, o) { return this.play(this.names.imp[kind], x, y, z, o); }

  // ---- Sfx compatibility (see createCompatSfx) ----
  _compatBegin(ev, pos, when) {
    if (!this.ctx) return null; const t0 = this.ctx.currentTime + when;
    return pos ? this._begin(ev, true, pos.x, pos.y, pos.z, ev.prio, t0, ev.send) : this._begin(ev, false, 0, 0, 0, ev.prio, t0, ev.send);
  }
  _compatTone(freq, dur, type, gain, when, slideTo, pos) {
    const v = this._compatBegin(pos ? CT_POS : CT_HEAD, pos, when); if (!v) return null;
    const ac = this.ctx, t0 = v.t0, osc = this._n(ac.createOscillator()), g = this._n(ac.createGain());
    osc.type = type; osc.frequency.setValueAtTime(freq, t0); if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.009, dur));
    osc.connect(g); g.connect(v.vg); osc.start(t0); osc.stop(t0 + dur + 0.02); v.srcs[v.nSrc++] = osc; v.nodes += 2; v.endT = t0 + dur + 0.025;
    return this._commit(v, 1, 0, 0);
  }
  _compatBurst(dur, gain, freq, q, type, slideTo, when, pos) {
    if (this.ctx && !this.noise) this._finishInit();
    const v = this._compatBegin(pos ? CT_POS : CT_BURST, pos, when); if (!v) return null;
    const ac = this.ctx, t0 = v.t0, s = this._n(ac.createBufferSource()), f = this._n(ac.createBiquadFilter()), g = this._n(ac.createGain());
    s.buffer = this.noise; s.loop = true; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(freq, t0); if (slideTo) f.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(gain, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f); f.connect(g); g.connect(v.vg); s.start(t0, this._rng() * 1.5); s.stop(t0 + dur + 0.02); v.srcs[v.nSrc++] = s; v.nodes += 3; v.endT = t0 + dur + 0.025;
    return this._commit(v, 1, 0, 0);
  }

  // ---- baking ----
  /** Bake synthesised events into buffers. filter: names / prefixes (omit for everything). Resolves when done. */
  async prebake(filter, onProgress) {
    const OC = this.opts.OfflineAudioContext || globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext; if (!OC || !this.ctx) return; if (!this.noise) this._finishInit();
    const want = (n) => !filter || filter.some((f) => n === f || n.startsWith(f)), wait = [], jobs = new Map(), t0 = performance.now();
    for (const ev of Object.values(this.events)) {
      if (!ev.synth || !want(ev.name) || this.bank.baked.has(ev.name) || this.bank.samples.has(ev.name)) continue;
      if (this._baking.has(ev.name)) { wait.push(this._baking.get(ev.name)); continue; }
      const sr = Math.round(this.ctx.sampleRate * ev.rate), vars = this.opts.variations || ev.vars; if (!jobs.has(sr)) jobs.set(sr, []);
      for (let i = 0; i < vars; i++) jobs.get(sr).push({ ev, i, total: ev.len + (ev.loop ? XF : 0) });
    }
    let done = 0, total = 0; for (const l of jobs.values()) total += l.length;
    for (const [sr, list] of jobs) {
      for (let a = 0; a < list.length;) { // batches of <= 30 s of audio per OfflineAudioContext
        let b = a, T = 0; while (b < list.length && (b === a || T + list[b].total < 30)) { list[b].at = T; T += list[b].total + 0.03; b++; }
        const batch = list.slice(a, b), p = this._bakeBatch(OC, sr, batch, T).then(() => { done += batch.length; if (onProgress) onProgress(done, total); });
        for (const j of batch) this._baking.set(j.ev.name, p); wait.push(p); a = b;
      }
    }
    await Promise.all(wait); this.stats.bakeMs += performance.now() - t0;
  }
  async _bakeBatch(OC, sr, batch, T) {
    const oc = new OC(1, Math.ceil(T * sr), sr), c = { n: 0 }, noise = oc.createBuffer(1, sr * 2, sr); noise.copyToChannel(this.noise.getChannelData(0).subarray(0, sr * 2), 0);
    for (const j of batch) {
      const gate = oc.createGain(), end = j.at + j.total; gate.connect(oc.destination); gate.gain.setValueAtTime(1, 0); gate.gain.setValueAtTime(1, end - 0.004); gate.gain.linearRampToValueAtTime(0, end);
      j.ev.synth({ ac: oc, out: gate, noise, rng: rng32(hashStr(j.ev.name) + j.i * 7919 + this.opts.seed), srcs: [], c }, j.at, j.i, j.total);
    }
    const data = (await oc.startRendering()).getChannelData(0), out = new Map();
    for (const j of batch) {
      const ev = j.ev, a = Math.round(j.at * sr); let x = data.subarray(a, a + Math.round(j.total * sr)), peak = 0;
      for (let i = 0; i < x.length; i++) { const m = Math.abs(x[i]); if (m > peak) peak = m; }
      let n = x.length;
      if (ev.loop) { n = Math.round(ev.len * sr); const xf = x.length - n, y = new Float32Array(n); y.set(x.subarray(0, n)); for (let i = 0; i < xf; i++) { const u = i / xf; y[i] = x[i] * Math.sin(u * Math.PI / 2) + x[n + i] * Math.cos(u * Math.PI / 2); } x = y; }
      else { const th = peak * 0.001; while (n > 1 && Math.abs(x[n - 1]) < th) n--; n = Math.min(x.length, n + Math.round(0.012 * sr)); x = x.slice(0, n); const fo = Math.min(n, Math.round(0.008 * sr)); for (let i = 0; i < fo; i++) x[n - 1 - i] *= i / fo; }
      const k = peak > 1e-6 ? 1 / peak : 1; for (let i = 0; i < n; i++) x[i] *= k;
      const buf = this.ctx.createBuffer(1, n, sr); buf.copyToChannel(x, 0);
      if (!out.has(ev.name)) out.set(ev.name, { bufs: [], k: 0 }); const e = out.get(ev.name); e.bufs[j.i] = buf; e.k += k;
      this.stats.bakedSeconds += n / sr; this.stats.bakedBytes += n * 4;
    }
    for (const [name, e] of out) { const prev = this.bank.baked.get(name) || []; this.bank.baked.set(name, prev.concat(e.bufs.filter(Boolean))); this.bank.normK.set(name, e.k / e.bufs.length); this._baking.delete(name); }
  }

  // ---- sample slots ----
  /**
   * manifest: { event: url | [urls] | { urls, gain, bus, positional, loop, prio, send, maxInst } }. Returns
   * { loaded: { event: count }, missing: [urls] }. Failures are silent (synthesis stays in place); unknown event
   * names become sample-only events.
   */
  async loadSamples(manifest, { baseUrl = '', fetchImpl = globalThis.fetch.bind(globalThis) } = {}) {
    const rep = { loaded: {}, missing: [] }, jobs = []; if (!this.ctx) return rep;
    for (const [name, spec] of Object.entries(manifest)) {
      if (name.startsWith('_')) continue; // comments / metadata
      const s = typeof spec === 'string' ? { urls: [spec] } : Array.isArray(spec) ? { urls: spec } : spec; if (!s || !Array.isArray(s.urls)) continue;
      jobs.push(Promise.all(s.urls.map(async (u) => { try { const res = await fetchImpl(new URL(u, baseUrl || globalThis.location?.href).href); if (!res.ok) throw 0; return await this.ctx.decodeAudioData(await res.arrayBuffer()); } catch (e) { rep.missing.push(u); return null; } })).then((bufs) => {
        bufs = bufs.filter(Boolean); if (!bufs.length) return;
        if (!this.events[name]) this.events[name] = { name, bus: s.bus || 'impacts', len: 0, synth: null, gain: 1, prio: s.prio ?? 2, vars: 0, pitchVar: 0.03, levelVar: 1, send: s.send ?? 0.2, maxInst: s.maxInst || 0, choke: 0.04, rate: 1, flat: s.positional === false, loop: !!s.loop };
        this.bank.samples.set(name, { buffers: bufs, gain: s.gain ?? 1 }); rep.loaded[name] = bufs.length;
      }));
    }
    await Promise.all(jobs); return rep;
  }
  /** Event list for documentation / manifest authoring. */
  describeEvents() { return Object.values(this.events).map((e) => ({ name: e.name, bus: e.bus, maxSeconds: +(e.len).toFixed(2), loop: e.loop, priority: e.prio, variations: e.vars, source: this.bank.samples.has(e.name) ? 'sample' : this.bank.baked.has(e.name) ? 'baked' : 'synth' })); }

  // ---- ambience beds ----
  /** levels: { room, wind, horde } 0..1. Waits for the beds to be baked (or sampled), then starts them. */
  async startAmbience(levels = {}) {
    if (this._amb) { this.setAmbience(levels); return; }
    await this.prebake(['amb.']); if (this._amb) return;
    for (const n of ['amb.roomtone', 'amb.wind', 'amb.horde']) if (!this.bank.baked.has(n) && !this.bank.samples.has(n)) return;
    const A = this._amb = { lv: { room: 0.6, wind: 0.5, horde: 0, ...levels }, open: [] };
    A.room = this._ambSrc('amb.roomtone', this.buses.ambience, 1); A.wind = this._ambSrc('amb.wind', this.buses.ambience, 1); A.horde = this._ambSrc('amb.horde', this.buses.ambience, 1);
    this._ambApply(0.5);
  }
  _ambSrc(name, dest, rate) { const ac = this.ctx, ev = this.events[name], b = this._choose(ev), src = this._n(ac.createBufferSource()), g = this._n(ac.createGain()); src.buffer = b; src.loop = true; src.playbackRate.value = rate; g.gain.value = 0; src.connect(g); g.connect(dest); src.start(0, this._rng() * b.duration); return { src, g, k: ev.gain * this._pickGain }; }
  /** Door/window positions (max AUDIO_MIX.maxOpenings): [{ x, y, z, open 0..1 }]. Setup / rare-change call. */
  setOpenings(list) {
    const A = this._amb; if (!A) return; const ac = this.ctx, n = Math.min(list.length, this.opts.maxOpenings);
    while (A.open.length > n) { const o = A.open.pop(); o.wind.src.stop(); o.horde.src.stop(); o.pan.disconnect(); }
    while (A.open.length < n) {
      const pan = this._n(ac.createPanner()), lp = this._n(ac.createBiquadFilter()), i = A.open.length; pan.panningModel = 'equalpower'; pan.distanceModel = 'inverse'; pan.refDistance = 1.5; pan.rolloffFactor = 0.8; lp.type = 'lowpass'; lp.Q.value = 0.5; lp.connect(pan); pan.connect(this.buses.ambience);
      A.open.push({ pan, lp, wind: this._ambSrc('amb.wind', lp, 0.94 + 0.04 * i), horde: this._ambSrc('amb.horde', lp, 0.96 + 0.03 * i), open: 1 });
    }
    for (let i = 0; i < n; i++) { const o = A.open[i], p = list[i]; o.pan.positionX.value = p.x; o.pan.positionY.value = p.y; o.pan.positionZ.value = p.z; o.open = p.open ?? 1; }
    this._ambApply(0.3);
  }
  /** True once startAmbience() has the beds running. */
  get ambienceOn() { return !!this._amb; }
  setAmbience(levels) { if (this._amb) { Object.assign(this._amb.lv, levels); this._ambApply(0.4); } }
  _ambApply(tc) {
    const A = this._amb, t = this.ctx.currentTime, n = A.open.length, k = n ? 1 / Math.sqrt(n) : 0, set = (h, v) => h.g.gain.setTargetAtTime(v * h.k, t, tc);
    set(A.room, A.lv.room); set(A.wind, n ? A.lv.wind * 0.15 : A.lv.wind * 0.6); set(A.horde, n ? 0 : A.lv.horde * 0.6);
    for (const o of A.open) { set(o.wind, A.lv.wind * k * 2.2 * (0.35 + 0.65 * o.open)); set(o.horde, A.lv.horde * k * 2.2 * (0.35 + 0.65 * o.open)); o.lp.frequency.setTargetAtTime(700 * Math.pow(16000 / 700, o.open), t, tc); }
  }
  stopAmbience() { const A = this._amb; if (!A) return; for (const h of [A.room, A.wind, A.horde, ...A.open.flatMap((o) => [o.wind, o.horde])]) { h.src.stop(); h.g.disconnect(); } for (const o of A.open) o.pan.disconnect(); this._amb = null; }
}

function eventNames(E) { // { foley: { magInsert: 'foley.magInsert' }, zom: { walker: { growl: 'zom.walker.growl' } }, ... }
  const N = { foley: {}, step: {}, casing: {}, imp: {}, ui: {}, melee: {}, barricade: {}, zom: {} };
  for (const n of Object.keys(E)) { const p = n.split('.'); if (p[0] === 'zom') (N.zom[p[1]] || (N.zom[p[1]] = {}))[p[2]] = n; else if (N[p[0]]) N[p[0]][p[1]] = n; }
  N.casing.shell = 'shell.hard'; return N;
}

/**
 * Drop-in replacement for lib/xrkit.js `Sfx` (same surface: ctx, t, resume(), setListener(camera), tone(), burst())
 * running on the engine's buses and voice pool, so `const sfx = createCompatSfx(ctx.audio)` swaps it in with one
 * line while call sites migrate to named events.
 */
export function createCompatSfx(engine) {
  return {
    engine,
    get ctx() { return engine.ctx; },
    get t() { return engine.t; },
    get master() { return engine.master; },
    resume() { engine.resume(); },
    setListener(camera) { engine.setListener(camera); },
    tone(freq, dur = 0.12, { type = 'sine', gain = 0.3, when = 0, slideTo = 0, pos = null } = NO_OPTS) { engine._compatTone(freq, dur, type, gain, when, slideTo, pos); },
    burst(dur = 0.15, { gain = 0.5, freq = 1800, q = 0.7, type = 'lowpass', slideTo = 0, when = 0, pos = null } = NO_OPTS) { engine._compatBurst(dur, gain, freq, q, type, slideTo, when, pos); },
  };
}
