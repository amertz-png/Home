// Verifies zombies/player/hands.js through test/pages/hands.html in headless Chromium (SwiftShader).
//   node test/hands.verify.mjs [shotsDir]        URL=http://localhost:8767 by default
// Checks: no console errors / warnings; both hands = 1 draw call, hands + arms = 2; the arm IK puts the forearm end on
// the wrist within 2 mm wherever the wrist is reachable; the elbow never inverts (never points up and in) and never
// flips or jumps along 1 cm sweeps of the hand; body zones classify points at / near their centres and nothing far
// away; the wall push-out never leaves a point behind a plane over 2400 random moving point clouds; the hot path
// (update + zoneAt + pushOut) allocates nothing (no heap growth); the low quality tier builds and renders too.
// Writes screenshots of every pose and every holding view for a human to LOOK at.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || process.env.SHOTS || '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad/shots/hands';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const IGNORE = /GPU stall due to ReadPixels/;
async function open(query, w, h) {
  const pg = await b.newPage({ viewport: { width: w, height: h } }), errs = [];
  pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e)));
  pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 800)}`); });
  await pg.goto(`${url}/test/pages/hands.html?${query}`); await pg.waitForFunction(() => window.__h && window.__h.ready, null, { timeout: 180000 });
  return { pg, errs };
}

// ---- numbers
const { pg: cp, errs: cerr } = await open('view=none', 480, 270);
const r = await cp.evaluate(() => window.__h.checks());
assert.deepEqual(cerr, [], 'no console errors during the checks');
console.log(`draw calls: hands + arms ${r.callsArms}, hands only ${r.callsHands}; triangles hands ${r.triangles.hands}, arms ${r.triangles.arms}; vertex attributes ${r.attributes}`);
assert.equal(r.callsArms, 2, 'both hands + both arms = 2 draw calls'); assert.equal(r.callsHands, 1, 'both hands = 1 draw call');
assert.ok(r.attributes <= 16, 'vertex attribute limit');
console.log(`IK: ${r.ik.samples} wrist positions, ${r.ik.reachable} reachable, max wrist error ${r.ik.maxErrMm.toExponential(2)} mm, inverted elbows ${r.ik.inverted}; ` +
  `${r.ik.lineSteps} 1 cm sweep steps: max elbow step ${r.ik.maxElbowStepCm.toFixed(2)} cm, bend flips ${r.ik.bendFlips}`);
assert.ok(r.ik.reachable > 1000 && r.ik.maxErrMm < 2, 'IK reaches the wrist within 2 mm'); assert.equal(r.ik.inverted, 0, 'elbow never inverts');
assert.equal(r.ik.bendFlips, 0, 'elbow bend never flips along a sweep'); assert.ok(r.ik.maxElbowStepCm < 6, 'elbow moves continuously');
console.log(`zones: ${r.zones.ok}/35 near-centre points classified, far points -> ${JSON.stringify(r.zones.far)}; centres ${JSON.stringify(r.zones.centres)}`);
assert.deepEqual(r.zones.bad, []); assert.equal(r.zones.ok, 35); assert.deepEqual(r.zones.far, [null, null, null]);
console.log(`push-out: ${r.push.calls} calls, points behind a plane ${r.push.pointsBehind}, worst clearance ${r.push.worstClearanceMm.toFixed(3)} mm (margin ${r.push.marginMm} mm)`);
assert.equal(r.push.pointsBehind, 0, 'push-out never leaves a point behind a plane');
// allocation: V8 sampling heap profiler (32-byte interval) over 3000 frames of the hot path; every sampled allocation
// whose stack passes through player/hands.js counts (the test-page driver's own allocations do not)
await cp.evaluate(() => { window.__h.hotSetup(); window.__h.hot(6000); });
const cdp = await cp.context().newCDPSession(cp);
await cdp.send('HeapProfiler.enable'); await cdp.send('HeapProfiler.collectGarbage');
await cdp.send('HeapProfiler.startSampling', { samplingInterval: 32 });
await cp.evaluate(() => window.__h.hot(3000));
const { profile } = await cdp.send('HeapProfiler.stopSampling');
let handsBytes = 0, totalBytes = 0; const where = new Map();
(function walk(node, inHands) {
  const here = inHands || /player\/hands\.js/.test(node.callFrame.url);
  totalBytes += node.selfSize; if (here && node.selfSize) { handsBytes += node.selfSize; const k = `${node.callFrame.functionName || '(anon)'}:${node.callFrame.lineNumber + 1}`; where.set(k, (where.get(k) || 0) + node.selfSize); }
  for (const c of node.children) walk(c, here);
})(profile.head, false);
console.log(`hot path: ${r.hot.msPerFrame} ms per update+zoneAt+pushOut; sampled allocations over 3000 frames: ${handsBytes} B inside hands.js (${totalBytes} B in total, page driver included)${where.size ? ' ' + JSON.stringify([...where]) : ''}`);
assert.equal(r.hot.vectorClones, 0);
// What remains after warm-up is V8 boxing doubles (HeapNumbers) inside three.js maths: well under a byte per frame and no
// object is created. Anything that creates objects (a Vector3 is 40+ B, an array or closure more) blows this budget at once.
assert.ok(handsBytes / 3000 < 4, `no per-frame object allocation inside hands.js (${(handsBytes / 3000).toFixed(2)} B/frame)`);
await cp.close();

// ---- low quality tier
{ const { pg, errs } = await open('view=fp-rifle&quality=low', 480, 270); await pg.screenshot({ path: `${out}/low-fp-rifle.png` }); assert.deepEqual(errs, [], 'low tier: no console errors'); await pg.close(); console.log('low quality tier: builds and renders, no errors'); }

// ---- screenshots
const { pg, errs } = await open('view=none', 960, 640);
const POSES = await pg.evaluate(() => window.__h.POSE_NAMES);
const views = ['bind', 'grid', ...POSES.map((p) => `close-${p}`), 'fp-pistol', 'tp-pistol', 'side-pistol', 'left-pistol', 'fp-rifle', 'tp-rifle', 'side-rifle', 'fp-vert', 'tp-vert',
  'fp-pump', 'tp-pump', 'fp-mag', 'tp-mag', 'fp-slide', 'tp-slide', 'fp-blade', 'tp-blade', 'tp-hands', 'tp-reach'];
for (const v of views) { await pg.evaluate((v) => window.__h.setView(v), v); await pg.screenshot({ path: `${out}/${v}.png` }); }
await pg.evaluate(() => window.__h.setView('side-pistol'));
for (const t of [0.3, 1]) { await pg.evaluate((t) => window.__h.trigger(t), t); await pg.screenshot({ path: `${out}/side-pistol-trigger-${t}.png` }); }
assert.deepEqual(errs, [], 'no console errors while rendering every view');
console.log(`${views.length + 3} screenshots in ${out}`);
await b.close();
console.log('hands.verify: OK');
