// Verifies zombies/weapon/models.js (+ data/gunModels.js) through test/pages/guns.html in headless Chromium.
//   node test/guns.verify.mjs [shotsDir]        URL=http://localhost:8767 by default, GLB=<path to a local test .glb> optional
// Checks: one recipe per weapon id in data/weapons.js; triangle and draw-call budgets (held <= 6 calls, display = 1 call);
// all anchor keys present (muzzle + gripMain on guns, bladeBase/bladeTip on blades); every named part moves under
// applyPartState; anchors that ride parts move with them; magVisible hides the magazine; spare magazines build; every
// shader program links; no console errors or warnings. Optionally maps a local glTF (default: the CC0 Steel Tide M4A1 in
// the scratchpad, served through request interception so nothing is copied into the repo) onto the same API.
// Writes screenshots for a human to LOOK at: views-<id> (side | three-quarter | first person), parts-<id> (all parts
// driven), tiers-<id>, gallery, display, spare, glb.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
import { WEAPONS } from '../zombies/data/weapons.js';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const SCRATCH = '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad';
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || process.env.SHOTS || `${SCRATCH}/shots/guns`;
const glbPath = process.env.GLB || `${SCRATCH}/spikes/assets/steeltide-m4a1-cc0/steel_tide_m4a1.glb`;
const TRI_TARGET = 4000, TRI_MAX = 4500, CALLS_MAX = 6;   // brief: each gun <= ~4,000 triangles, a held gun <= ~6 draw calls
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const pg = await b.newPage({ viewport: { width: 1400, height: 1000 } });
const IGNORE = /GPU stall due to ReadPixels/;   // Chromium's own message when the canvas is read back for screenshots
const errs = []; pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e))); pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 1500)}`); });
const ev = (f, a) => pg.evaluate(f, a), clean = (what) => assert.deepEqual(errs, [], `console errors / warnings after ${what}`);
const shot = (name) => pg.screenshot({ path: `${out}/${name}.png` });
if (fs.existsSync(glbPath)) await pg.route('**/__local__/test-gun.glb', (r) => r.fulfill({ path: glbPath, contentType: 'model/gltf-binary' }));

await pg.goto(`${url}/test/pages/guns.html?mode=none`); await pg.waitForFunction(() => window.__g && window.__g.ready, null, { timeout: 180000 });
clean('page load');

// ---- every weapon id has a model
const ids = await ev(() => window.__g.ids);
assert.deepEqual([...ids].sort(), WEAPONS.map((w) => w.id).sort(), 'one gun recipe per weapon id in data/weapons.js');
console.log(`${ids.length} weapon ids, all with recipes`);

// ---- budgets, anchors, parts
const KEYS = ['muzzle', 'eject', 'gripMain', 'gripSupport', 'magwell', 'slideGrab', 'boltGrab', 'stockEnd', 'sightRear', 'sightFront', 'lightMount', 'bladeBase', 'bladeTip'];
const rows = [], over = [];
for (const id of ids) {
  const r = await ev((id) => window.__g.check(id), id); clean(`check ${id}`);
  const melee = WEAPONS.find((w) => w.id === id).kind === 'melee', models = await ev(() => window.__g.models);
  assert.deepEqual(Object.keys(r.anchors).sort(), [...KEYS].sort(), `${id}: every anchor key present (null when absent)`);
  if (melee) { assert.ok(r.anchors.bladeBase && r.anchors.bladeTip, `${id}: blade anchors`); assert.ok(r.anchors.gripMain, `${id}: gripMain`); }
  else for (const k of ['muzzle', 'gripMain', 'gripSupport', 'magwell', 'sightRear', 'sightFront']) assert.ok(r.anchors[k], `${id}: anchor ${k}`);
  assert.ok(r.tris <= TRI_MAX, `${id}: ${r.tris} triangles <= ${TRI_MAX}`); if (r.tris > TRI_TARGET) over.push(`${id} ${r.tris}`);
  assert.ok(r.calls <= CALLS_MAX, `${id}: ${r.calls} draw calls <= ${CALLS_MAX}`);
  assert.equal(r.display.calls, 1, `${id}: display gun is one draw call`); assert.equal(r.display.mats, 1);
  for (const [p, d] of Object.entries(r.moved)) assert.ok(d > 1e-4, `${id}: part "${p}" moves under applyPartState (${d})`);
  for (const k of ['slideGrab', 'boltGrab']) { const spec = models[id].anchors[k]; if (spec && spec.part && r.moved[spec.part] > 1e-3) assert.ok(r.ride[k] > 1e-4, `${id}: ${k} rides its part ${spec.part}`); }
  if (r.magHidden !== null) assert.equal(r.magHidden, true, `${id}: magVisible false hides the magazine`);
  if (models[id].spare) assert.ok(r.spare && r.spare.tris > 0, `${id}: spare magazine builds`);
  rows.push(r);
}
console.log('id        tris  calls  materials                         parts                                      spare  display  apply(us)');
for (const r of rows) console.log(`${r.id.padEnd(9)} ${String(r.tris).padStart(5)}  ${r.calls}      ${r.mats.join(',').padEnd(33)} ${Object.keys(r.moved).join(',').padEnd(42)} ${String(r.spare ? r.spare.tris : '-').padStart(5)}  ${String(r.display.tris).padStart(6)}  ${r.applyUs}`);
console.log(`triangles: max ${Math.max(...rows.map((r) => r.tris))}, mean ${Math.round(rows.reduce((s, r) => s + r.tris, 0) / rows.length)}; over the ${TRI_TARGET} target: ${over.join(', ') || 'none'}`);
console.log('anchors (gun space, rest pose):'); for (const r of rows) console.log(`  ${r.id}: ${Object.entries(r.anchors).filter(([, v]) => v).map(([k, v]) => `${k}[${v.join(',')}]`).join(' ')}`);

// ---- screenshots + program link check
const linked = async (what) => { const i = await ev(() => window.__g.info()); clean(what); assert.equal(i.linked, i.programs, `${what}: every program links`); return i; };
for (const id of ids) { await ev((id) => window.__g.views(id), id); await linked(`views ${id}`); await shot(`views-${id}`); }
for (const id of ids) { await ev((id) => window.__g.parts(id), id); await linked(`parts ${id}`); await shot(`parts-${id}`); }
for (const id of ['pistol', 'ar', 'revolver', 'plasma', 'rail']) { await ev((id) => window.__g.tiers(id), id); await linked(`tiers ${id}`); await shot(`tiers-${id}`); }
await pg.setViewportSize({ width: 1600, height: 1000 }); await ev(() => window.__g.resize());
const gal = await ev(() => window.__g.gallery()); await linked('gallery'); await shot('gallery');
const dsp = await ev(() => window.__g.display()); await linked('display'); await shot('display');
assert.ok(dsp.calls <= ids.length * 2 + 2, `display rack: one call per gun (+ shadow pass), got ${dsp.calls}`);
const spr = await ev(() => window.__g.spare()); await linked('spare'); await shot('spare');
const info = await linked('all views');
console.log(`gallery of ${ids.length} held guns: ${gal.calls} draw calls (main + shadow), ${gal.tris} triangles drawn; display rack ${dsp.calls} calls; ${spr.count} spare magazines; ${info.programs} programs, all linked: ${info.keys.join(' | ')}`);

// ---- optional glTF override
if (fs.existsSync(glbPath)) {
  await pg.setViewportSize({ width: 1400, height: 1000 }); await ev(() => window.__g.resize());
  const g = await ev(() => window.__g.glb('/__local__/test-gun.glb', 'ar')); clean('glb'); await shot('glb');
  for (const p of ['mag', 'trigger']) assert.ok(g.parts.includes(p), `glb: part ${p} mapped`);
  for (const a of ['muzzle', 'gripMain', 'gripSupport']) assert.ok(g.anchors[a], `glb: anchor ${a}`);
  assert.ok(g.moved.mag > 0.05, 'glb: magazine drops'); assert.ok(g.moved['trigger.rot'] > 0.1, 'glb: trigger rotates');
  console.log(`glTF override (${glbPath.split('/').pop()}): parts ${g.parts.join(',')}; ${g.tris} triangles, ${g.calls} draw calls; moved ${JSON.stringify(g.moved)}`);
} else console.log(`glTF override not tested (no file at ${glbPath})`);

clean('end');
console.log(`OK - screenshots in ${out}`);
await b.close();
