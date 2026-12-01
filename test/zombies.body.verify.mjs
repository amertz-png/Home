// Verifies zombies/zombie/body.js + horde.js (+ data/variants.js) through test/pages/zombies.html in headless Chromium.
//   node test/zombies.body.verify.mjs [shotsDir]          URL=http://localhost:8767 by default
// Checks: no console errors / warnings (incl. shader warnings), every program links, attribute (<= 16) and varying
// (<= 15 vec4 slots) budgets of the horde programs, skin weights (4 influences, normalised, valid bones) of the bodies,
// gear and gibs, triangle budgets, draw calls (one per body layer, +1 per gear layer, + the shadow pass), no NaN/Inf
// in a float render of every view, LOD1 silhouette close to LOD0, quality 'low' compiles and renders. Writes
// screenshots of every view (line-up, front/side/back, faces, poses, gore, gibs, LOD, clay) for a human to LOOK at.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || process.env.SHOTS || '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad/shots/zombies';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const IGNORE = /GPU stall due to ReadPixels/;
const hook = () => { // keep the translated vertex shader source of every compiled shader (three deletes shaders after linking)
  const P = WebGL2RenderingContext.prototype, comp = P.compileShader, att = P.attachShader; window.__shaderSrc = new Map(); window.__progShaders = new Map();
  P.compileShader = function (sh) { comp.call(this, sh); const d = this.getExtension('WEBGL_debug_shaders'); if (d && this.getShaderParameter(sh, this.SHADER_TYPE) === this.VERTEX_SHADER) window.__shaderSrc.set(sh, { type: 'v', text: d.getTranslatedShaderSource(sh) }); };
  P.attachShader = function (p, s) { att.call(this, p, s); const l = window.__progShaders.get(p) || []; l.push(s); window.__progShaders.set(p, l); };
};
async function open(query, w = 960, h = 540) {
  const pg = await b.newPage({ viewport: { width: w, height: h } }), errs = [];
  pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e))); pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 1500)}`); });
  await pg.addInitScript(hook);
  await pg.goto(`${url}/test/pages/zombies.html?hud=0&${query}`); await pg.waitForFunction(() => window.__z && window.__z.ready, null, { timeout: 240000 });
  return { pg, errs };
}
let pass = 0; const ok = (cond, msg) => { assert.ok(cond, msg); pass++; console.log('  ok  ' + msg); };
const { pg, errs } = await open('view=lineup');
const ev = (f, a) => pg.evaluate(f, a), clean = (what) => assert.deepEqual(errs, [], `console errors / warnings after ${what}`);
clean('first render'); pass++;

// ---- geometry
const geo = await ev(() => window.__z.geoInfo());
console.log(`LOD0 ${geo.lod0.triangles} tris / ${geo.lod0.vertices} verts, LOD1 ${geo.lod1.triangles} / ${geo.lod1.vertices}, gibs ${geo.gibs.triangles}; gear ${Object.entries(geo.gear).map(([n, g]) => `${n} ${g.triangles}`).join(', ')}`);
for (const [n, g] of [['LOD0', geo.lod0], ['LOD1', geo.lod1], ['gibs', geo.gibs], ...Object.entries(geo.gear)]) ok(g.bad === 0 && g.badIdx === 0 && g.maxDev < 1e-5, `${n}: skin weights normalised (max |sum-1| ${g.maxDev.toExponential(1)}), bones valid`);
ok(geo.lod0.triangles >= 3500 && geo.lod0.triangles <= 5500, `LOD0 triangle budget (${geo.lod0.triangles})`);
ok(geo.lod1.triangles >= 900 && geo.lod1.triangles <= 1500, `LOD1 triangle budget (${geo.lod1.triangles})`);
ok(geo.attributes.length === 15, `body layer attributes: ${geo.attributes.length} (${geo.attributes.join(' ')})`);

// ---- programs: link, attribute and varying budgets
const views = await ev(() => window.__z.VIEWS);
for (const v of views) await ev((v) => window.__z.setView(v), v); // compile every variant the gallery uses
clean('every view'); pass++;
const progs = (await ev(() => window.__z.info())).programs;
let horde = 0;
for (const p of progs) {
  const isHorde = /horde3:/.test(p.key), label = isHorde ? 'horde ' + p.key.slice(p.key.indexOf('horde3:')) : p.name;
  ok(p.linked && !/warning|error/i.test(p.log || ''), `program ${label} links cleanly`);
  if (!isHorde) continue;
  horde++; if (!p.vsrc) { console.log('     (no translated source for', label, ')'); ok(p.attrs <= 16, `${label}: attribute budget ${p.attrs} <= 16`); continue; }
  // ANGLE's translated source starts with an 'Outputs:' summary line (SwiftShader / Vulkan path); every output here is <= vec4 = 1 slot
  const m = p.vsrc.match(/^Outputs:(.*)$/m), outNames = m ? m[1].trim().split(/\s+/).filter((n) => n && !/^gl_/.test(n)) : [];
  const locs = outNames, slots = outNames.length, outs = outNames.join(' ');
  console.log(`     ${label}: ${p.attrs} attributes, ${locs.length ? slots + ' varying slots: ' + outs : '(varyings not visible in translated source)'}`);
  ok(p.attrs <= 16, `${label}: attribute budget ${p.attrs} <= 16`); if (locs.length) ok(slots <= 15, `${label}: varying slots ${slots} <= 15`);
}
ok(horde >= 3, `horde programs compiled (${horde})`);

// ---- draw calls
await ev(() => window.__z.setView('lineup'));
const dc = await ev(() => ({ bodies: window.__z.drawCalls({}), bodiesShadow: window.__z.drawCalls({ shadow: true }), withGear: window.__z.drawCalls({ gear: true }), gearShadow: window.__z.drawCalls({ gear: true, shadow: true }), gearLayers: window.__z.horde.gear.filter((l) => l.count > 0).length, stats: window.__z.horde.stats() }));
console.log('draw calls (12 zombies):', JSON.stringify(dc));
ok(dc.bodies.calls === 1, `12 bodies in ONE draw call (${dc.bodies.triangles} triangles)`);
ok(dc.bodiesShadow.calls === 2, 'bodies + shadow pass = 2 draw calls');
ok(dc.withGear.calls === 1 + dc.gearLayers, `bodies + ${dc.gearLayers} gear layers = ${dc.withGear.calls} draw calls`);
ok(dc.gearShadow.calls === 2 * (1 + dc.gearLayers), `bodies + gear with shadows = ${dc.gearShadow.calls}`);
await ev(() => window.__z.setView('lod'));
const dl = await ev(() => window.__z.drawCalls({}));
ok(dl.calls === 2, `LOD0 + LOD1 bodies = 2 draw calls (${dl.triangles} triangles)`);
await ev(() => window.__z.setView('gibs'));
const dg = await ev(() => window.__z.drawCalls({ gibs: true }));
ok(dg.calls === 1, `all eight gib types in one draw call (${dg.triangles} triangles)`);

// ---- NaN / Inf in a float render of every view
for (const v of views) { const r = await ev((v) => { window.__z.setView(v); return window.__z.floatCheck(); }, v); ok(r.nan === 0 && r.inf === 0, `view ${v}: no NaN/Inf in float render (negative: ${r.neg})`); }

// ---- LOD silhouette
for (const p of ['idle', 'reach', 'stride']) { const r = await ev((p) => window.__z.lodIoU(p), p); ok(r.iou >= 0.88, `LOD1 vs LOD0 silhouette IoU (${p}) = ${r.iou.toFixed(3)} (areas ${r.area0} / ${r.area1})`); }

// ---- live quality switch
await ev(() => { window.__z.horde.setQuality('low'); window.__z.setView('faces'); window.__z.horde.setQuality('medium'); window.__z.setView('faces'); });
clean('quality low -> medium at runtime'); pass++;
const tm = await ev(() => { const i = window.__z.info(); return { tBody: i.tBody, tBuild: i.tBuild }; });
console.log(`geometry build on page load: bodies ${tm.tBody.toFixed(0)} ms, bodies + gear + gibs + horde ${tm.tBuild.toFixed(0)} ms (SwiftShader page, cold JIT)`);

// ---- screenshots
for (const v of views) { await ev((v) => window.__z.setView(v), v); await pg.screenshot({ path: `${out}/${v}.png` }); }
clean('screenshots'); pass++;
await pg.close();
{ const p2 = await open('view=faces&quality=low', 960, 540); await p2.pg.screenshot({ path: `${out}/faces-low.png` }); await p2.pg.close(); assert.deepEqual(p2.errs, [], 'quality=low page: no console errors'); pass++; console.log('  ok  fresh page with quality=low renders cleanly'); }
{ const p3 = await open('view=lineup', 1920, 1080); await p3.pg.screenshot({ path: `${out}/lineup-hd.png` }); await p3.pg.close(); assert.deepEqual(p3.errs, []); pass++; }
await b.close();
console.log(`\n${pass} checks passed; screenshots in ${out}`);
