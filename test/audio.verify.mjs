// node test/audio.verify.mjs [--wav DIR]
// Renders the audio engine (zombies/core/audio.js) in headless Chromium on OfflineAudioContext: every weapon's
// gunshot preset (recorded + synthesised fallback + Overclock tiers), full-auto bursts, reload foley, creature
// events, the Sfx compatibility layer, loops, missing-sample fallback and a 5 s stress run per quality tier.
// Needs the static server on http://localhost:8767 (repo root). Exits 1 on any failed check.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium } = createRequire('/opt/node22/lib/node_modules/')('playwright');
const BASE = process.env.BASE || 'http://localhost:8767';
const wavDir = process.argv.includes('--wav') ? process.argv[process.argv.indexOf('--wav') + 1] : null;
if (wavDir) fs.mkdirSync(wavDir, { recursive: true });

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage(); const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`)); page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
await page.goto(`${BASE}/test/pages/audio.html`); await page.waitForFunction('window.READY === true', null, { timeout: 30000 });
const call = (fn, ...args) => page.evaluate(([f, a]) => window.T[f](...a), [fn, args]);
const fails = [], rows = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); return ok; };
function saveWav(name, b64) {
  if (!wavDir || !b64) return; const pcm = Buffer.from(b64, 'base64'), h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(`${wavDir}/${name.replace(/[^\w.-]+/g, '_')}.wav`, Buffer.concat([h, pcm]));
}
function row(label, r, lim = {}) {
  if (!r || r.error) { fails.push(`${label}: ${r ? r.error : 'no result'}`); return null; }
  const a = r.a; rows.push({ label, ...a, nodes: r.voiceNodes ?? '', src: r.source ?? '' });
  if (!check(a.finite, `${label}: non-finite samples`)) return a;
  check(!a.silent, `${label}: silent`); check(a.peak < 1, `${label}: peak ${a.peak} >= 1 after the limiter`);
  check(a.rmsDb > (lim.minRms ?? -55) && a.rmsDb < -3, `${label}: rms ${a.rmsDb} dB out of range`);
  check(a.dur60 >= (lim.minDur ?? 0.02) && a.dur60 <= (lim.maxDur ?? 3), `${label}: dur60 ${a.dur60} s outside [${lim.minDur ?? 0.02}, ${lim.maxDur ?? 3}]`);
  saveWav(label, r.wav); return a;
}
const t0 = Date.now();

// 1. manifest + decode
const L = await call('load');
const want = { 'gun.pistol': 4, 'gun.revolver': 3, 'gun.smg': 4, 'gun.shotgun': 4, 'gun.rifle': 4, 'gun.dmr': 3, 'gun.lmg': 4 };
for (const [k, n] of Object.entries(want)) check(L.loaded && L.loaded[k] === n, `manifest: ${k} loaded ${L.loaded && L.loaded[k]} of ${n}`);
check(L.missing && L.missing.length === 0, 'manifest: missing files ' + JSON.stringify(L.missing));
for (const [k, list] of Object.entries(L.decoded)) for (const b of list) { check(b.ch === 1, `${k}: decoded ${b.ch} channels (expected mono)`); check(b.s > 0.2 && b.s <= (k === 'gun.smg' || k === 'gun.rifle' || k === 'gun.lmg' ? 0.92 : 1.62), `${k}: decoded length ${b.s} s`); }
console.log(`samples decoded in ${L.loadMs} ms; bake ${L.bakeMs} ms for ${L.bakedSeconds} s of synthesis; ${L.events.length} events`);

// 2. every weapon's gunshot preset, recorded and synthesised fallback, indoor/outdoor, Overclock tiers
const { WEAPONS } = await import('../zombies/data/weapons.js');
const G = {};
for (const w of WEAPONS) {
  if (w.kind === 'melee' || (w.audio && w.audio.loop)) continue;
  const r = await call('gun', w.id, { wav: true }); G[w.id] = row(`gun ${w.id} (${w.audio.preset})`, r, { minDur: 0.15, maxDur: 2.2 });
  if (r.source === 'sample') { G[w.id + ':synth'] = row(`gun ${w.id} synth fallback`, await call('gun', w.id, { synthOnly: true }), { minDur: 0.1, maxDur: 2.2 }); check(r.voiceNodes <= 12, `${w.id}: ${r.voiceNodes} nodes per baked/sampled shot`); }
}
for (const id of ['pistol', 'ar', 'plasma', 'rail']) for (const tier of [1, 2]) G[`${id}:t${tier}`] = row(`gun ${id} tier ${tier}`, await call('gun', id, { tier, wav: true }), { minDur: 0.15, maxDur: 2.4 });
for (const id of ['pistol', 'pump']) G[id + ':out'] = row(`gun ${id} outdoor`, await call('gun', id, { indoor: false }), { minDur: 0.15, maxDur: 2.6 });
G['pump:pos'] = row('gun pump @3m', await call('gun', 'pump', { pos: { x: 2, y: 1.5, z: -2.2 } }), { minDur: 0.1, maxDur: 2.4 });
const g = (k) => G[k] || {};
check(g('pump').centroid < g('pistol').centroid, 'shotgun not darker than pistol');
check(g('sawed').lowFrac >= g('pistol').lowFrac, 'twin barrel not heavier than pistol');
check(g('revolver').lowFrac > g('pistol').lowFrac, 'revolver has no more low end than the pistol');
check(g('smg').dur60 < g('pump').dur60, 'smg tail not shorter than the shotgun');
for (const id of ['pistol', 'ar', 'plasma', 'rail']) check(Math.abs(g(id + ':t2').centroid - g(id).centroid) > 150 || g(id + ':t2').rmsDb > g(id).rmsDb + 0.5, `${id}: Overclock tier 2 not distinct`);
check(g('pump:out').dur60 > g('pump').dur60, 'outdoor shotgun tail not longer than indoor');
for (const id of ['pistol', 'smg', 'pump', 'ar', 'lmg']) check(Math.abs(g(id).rmsDb - g(id + ':synth').rmsDb) < 9, `${id}: sample vs synth level differ by ${(g(id).rmsDb - g(id + ':synth').rmsDb).toFixed(1)} dB`);

// 3. full-auto bursts (1 s)
for (const id of ['smg', 'ar', 'lmg', 'nailer']) { const r = await call('burst', id, 1); row(`burst ${id} 1s`, r, { minDur: 0.9, maxDur: 3 }); check(r.shots >= 7, `${id} burst: only ${r.shots} shots started`); check(r.stats.peakVoices <= 16, `${id} burst: ${r.stats.peakVoices} voices`); }

// 4. reload foley and creature events
const reloads = { mag: [['foley.magEject', 0], ['foley.magInsert', 0.55], ['foley.slideRelease', 0.4]], pump: [['foley.shellInsert', 0], ['foley.shellInsert', 0.35], ['foley.pumpBack', 0.4], ['foley.pumpForward', 0.14]], revolver: [['foley.cylOpen', 0], ['foley.cylClose', 0.8], ['foley.hammerCock', 0.3]], cell: [['foley.cellEject', 0], ['foley.cellInsert', 0.6], ['foley.cellCharge', 0.3]] };
for (const [k, seq] of Object.entries(reloads)) row(`reload ${k}`, await call('reload', seq), { minDur: 0.5, maxDur: 2.8, minRms: -60 });
for (const n of ['foley.dryFire', 'foley.slideRack', 'foley.boltRack', 'melee.swing', 'melee.hit', 'melee.energySwing']) row(n, await call('event', n), { minRms: -60, maxDur: 1.5 });
const P = { x: 1.5, y: 1.5, z: -2 };
for (const set of ['walker', 'runner', 'crawler', 'brute', 'bloater']) for (const k of ['growl', 'attack', 'pain', 'death']) row(`zom.${set}.${k} @2.5m`, await call('event', `zom.${set}.${k}`, { pos: P }), { minRms: -60, maxDur: 3 });
for (const n of ['zom.walker.breath', 'step.hard', 'step.wood', 'barricade.thump', 'barricade.break', 'imp.flesh', 'imp.headshot', 'casing.hard', 'shell.hard']) row(`${n} @2.5m`, await call('event', n, { pos: P }), { minRms: -66, maxDur: 3 });
const occ = []; for (const o of [0, 1]) occ.push(row(`zom.brute.growl occlusion ${o}`, await call('event', 'zom.brute.growl', { pos: P, occlusion: o }), { minRms: -70, maxDur: 3 }));
check(occ[1].rmsDb < occ[0].rmsDb - 5 && occ[1].centroid < occ[0].centroid, 'occlusion does not darken/attenuate');

// 5. compat layer, loops, missing samples, quality
const C = await call('compat'); row('compat Sfx calls', C, { minDur: 0.5, maxDur: 2.5, minRms: -60 });
check(C.shape.ctx && C.shape.t === 'number' && C.shape.tone === 'function' && C.shape.burst === 'function' && C.shape.resume === 'function' && C.shape.setListener === 'function', 'compat surface ' + JSON.stringify(C.shape));
check(C.started === 10, `compat: ${C.started} of 10 calls started a voice`);
const LO = await call('loops'); rows.push({ label: 'loops (flame + positional beam)', ...LO.a }); check(LO.a.finite && !LO.a.silent && LO.a.peak < 1, 'loops render'); check(LO.handle && LO.nullForUnknown && LO.nullWhenUnbaked, 'loop handles ' + JSON.stringify(LO));
const M = await call('missing'); rows.push({ label: 'missing samples -> synthesis', ...M.a });
check(!M.threw && M.noManifest === 'ok', 'missing samples threw ' + M.threw + ' / ' + M.noManifest); check(M.missing === 3 && Object.keys(M.loaded).length === 0, 'missing report ' + JSON.stringify(M)); check(M.played && M.liveSynth >= 2 && M.a.finite && !M.a.silent && M.a.peak < 1, 'fallback synthesis did not play ' + JSON.stringify(M));
const Q = await call('quality'); check(Q.low.reverbOn === false && Q.high.reverbOn === true && Q.low.nPos + Q.low.nFlat === 16 && Q.high.nPos + Q.high.nFlat === 32 && Q.low.dur60 < Q.high.dur60, 'setQuality ' + JSON.stringify(Q));

// 6. 5 s stress per tier
const S = {};
for (const q of [{ name: 'low', voices: 16, hrtfVoices: 4, reverb: 0 }, { name: 'medium', voices: 24, hrtfVoices: 6, reverb: 1 }]) {
  const r = await call('stress', q, 5); row(`stress ${q.name} 5s`, r, { minDur: 4.5, maxDur: 6.1 }); S[q.name] = r;
  check(r.maxSlots <= r.cap, `stress ${q.name}: ${r.maxSlots} active voices > ${r.cap}`); check(r.maxLive <= r.hardCap, `stress ${q.name}: ${r.maxLive} live > hard cap ${r.hardCap}`);
  check(r.maxHrtf <= q.hrtfVoices, `stress ${q.name}: ${r.maxHrtf} HRTF panners > ${q.hrtfVoices}`); check(r.maxHrtf > 0, `stress ${q.name}: HRTF never used`);
  check(r.createdIndependent === r.createdEngine, `stress ${q.name}: node accounting ${r.createdEngine} != ${r.createdIndependent}`);
  check(r.maxNodes <= 14 * r.hardCap, `stress ${q.name}: ${r.maxNodes} voice nodes`);
  const early = r.timeline.filter((x) => x.t >= 1 && x.t < 3).reduce((m, x) => Math.max(m, x.nodes), 0), late = r.timeline.filter((x) => x.t >= 3).reduce((m, x) => Math.max(m, x.nodes), 0);
  check(late <= early * 1.3 + 8, `stress ${q.name}: voice nodes grow (${early} -> ${late})`); check(r.flameAlive, `stress ${q.name}: flame loop was stolen`);
}
// 7. real AudioContext: lazy loading after the gesture, nothing blocks
const RT = await call('realtime'); console.log('realtime', JSON.stringify(RT));
check(RT.state === 'running' && RT.resumeMs < 100 && RT.preloadedBefore === 0 && RT.shotBeforeLoad, 'resume() did not return at once with synthesis available ' + JSON.stringify(RT));
check(RT.samples.length === 7 && RT.unbaked.length === 0 && RT.shotAfter > 0 && RT.shotAfter <= 12 && RT.loopAfter, 'lazy load incomplete ' + JSON.stringify(RT));
await browser.close();

const pad = (s, n) => String(s).padEnd(n);
let txt = ['event', 'src', 'peak', 'rmsDb', 'centroidHz', 'low<150', 'dur-60', 'nodes'].map((h, i) => pad(h, i ? (i === 1 ? 7 : 11) : 38)).join('') + '\n';
for (const r of rows) txt += [pad(r.label, 38), pad(r.src ?? '', 7), ...[r.peak, r.rmsDb, r.centroid, r.lowFrac, r.dur60, r.nodes ?? ''].map((v) => pad(v ?? '', 11))].join('') + '\n';
console.log(txt);
for (const [k, r] of Object.entries(S)) console.log(`stress ${k}: cap ${r.cap} (pos ${r.nPos} + flat ${r.nFlat}), hard cap ${r.hardCap}; max active ${r.maxSlots}, max live ${r.maxLive}, max HRTF ${r.maxHrtf}, max voice nodes ${r.maxNodes}, persistent ${r.persistent}; requested ${r.requested}, started ${r.stats.started}, stolen ${r.stats.stolen}, choked ${r.stats.choked}, dropped ${r.stats.dropped}; render ${r.renderMs} ms`);
console.log('quality', JSON.stringify(Q)); console.log('missing', JSON.stringify({ loaded: M.loaded, missing: M.missing, sources: M.sources, liveSynth: M.liveSynth }));
const errs = logs.filter((l) => l.startsWith('[pageerror]') || (l.startsWith('[error]') && !/404|Failed to load resource/.test(l)));
check(errs.length === 0, 'page errors: ' + errs.join(' | '));
console.log('page logs:', logs.length ? logs.slice(0, 12) : 'none'); console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(fails.length ? 'FAILED CHECKS:\n - ' + fails.join('\n - ') : `ALL CHECKS PASSED (${rows.length} renders)`); process.exit(fails.length ? 1 : 0);
