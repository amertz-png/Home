// Verifies zombies/game/debug.js (in-headset debug / test gallery page) through test/pages/debug.html in headless Chromium.
//   node test/debug.verify.mjs [shotsDir]        URL=http://localhost:8767 by default
// The harness mounts the page on the real UIPanel (lib/xrkit.js) with stub actions; every click is a ray cast at the
// panel + UIPanel.click(), like the controller laser. Checks: no console errors / warnings / page errors; draw never
// throws; every tab is laid out inside the 1300 x 860 canvas with no overlapping buttons, labels that fit and buttons
// tall enough to point at; every button on every tab is clicked and every action is called with the expected arguments
// (all 5 variants and 5 types, frozen and walking, line-up, kill all, ragdoll toggle, random limb + head, round
// stepping/clamping/set, all 21 weapons at tiers 0/1/2 into either hand across 3 pages, infinite ammo, god mode,
// points, the 8 world toggles, back); the state snapshot from actions.state() is shown on open; missing or throwing
// actions never throw out of a click; ?debug=1 parsing. Writes a screenshot of each tab for a human to LOOK at.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
const url = process.env.URL || 'http://localhost:8767', out = process.argv[2] || process.env.SHOTS || '/tmp/claude-0/-home-user-home/55ba5883-5144-5c0f-8444-8d9f722390f2/scratchpad/shots/debug';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const IGNORE = /GPU stall due to ReadPixels/;
const pg = await b.newPage({ viewport: { width: 1320, height: 880 } }), errs = [];
pg.on('pageerror', (e) => errs.push('pageerror: ' + (e.stack || e)));
pg.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.test(m.text())) errs.push(`${m.type()}: ${m.text().slice(0, 800)}`); });
await pg.goto(`${url}/test/pages/debug.html`); await pg.waitForFunction(() => window.__d && window.__d.ready, null, { timeout: 60000 });

const ev = (fn, arg) => pg.evaluate(fn, arg);
const click = (label) => ev((l) => window.__d.clickLabel(l), label);
const one = async (label, name, args) => { const c = await click(label); assert.equal(c.length, 1, `"${label}" makes exactly one call, got ${JSON.stringify(c)}`); assert.deepEqual(c[0], { name, args }, `"${label}"`); };
const none = async (label) => { const c = await click(label); assert.deepEqual(c, [], `"${label}" calls no action`); };
const K = await ev(() => window.__d.consts);
const clicked = new Set(); // "tab|label-at-click" of every button pressed
const tabButtons = {}; // all button labels seen per tab (weapon tab: across its pages)
async function seen(tab) { for (const x of await ev(() => window.__d.list())) { (tabButtons[tab] ||= new Set()).add(x.label); } }
const press = async (tab, label, name, args) => { clicked.add(`${tab}|${label}`); if (name) await one(label, name, args); else await none(label); };
const shot = async (name) => { await ev(() => window.__d.redraw()); await (await pg.$('canvas')).screenshot({ path: `${out}/${name}.png` }); };

// ---- data consistency: the gallery's ids are real data keys
assert.deepEqual(K.DEBUG_VARIANTS.map((v) => v.id).filter((id) => !K.variantKeys.includes(id)), [], 'every variant id is a data/variants.js key');
assert.deepEqual(K.DEBUG_TYPES.filter((t) => !K.typeKeys.includes(t)), [], 'every type is a ZTYPES key');
assert.equal(K.weapons.length, 21, '21 weapons');
assert.deepEqual(K.DEBUG_VARIANTS.map((v) => v.label), ['Civilian', 'Worker', 'Soldier', 'Heavy', 'Bloated']);

// ---- ?debug=1
const dr = await ev(() => ['?debug=1', '?debug', '?bot&debug=1', '', '?debug=0', '?x=1'].map((s) => window.__d.debugRequested(s)));
assert.deepEqual(dr, [true, true, true, false, false, false], '?debug parsing');

// ---- layout of every tab
for (const t of K.TABS) {
  await ev((x) => window.__d.setTab(x), t);
  const bad = await ev(() => window.__d.layout()); assert.deepEqual(bad, [], `layout of tab ${t}`);
  const ink = await ev(() => window.__d.inked()); assert.ok(ink > 0.1, `tab ${t} draws (${ink.toFixed(2)} of pixels inked)`);
}
await ev(() => window.__d.setTab('zombies'));
const st0 = await ev(() => window.__d.pageState);
assert.equal(st0.round, 7, 'state() round read on show'); assert.equal(st0.pendingRound, 7, 'pending round starts at the current round'); assert.equal(st0.shadows, false, 'state() toggles read on show');
await shot('1-zombies');

// ---- ZOMBIES tab
const T = 'zombies'; await seen(T);
for (const t of K.TABS) await press(T, t.toUpperCase(), null), await ev(() => window.__d.setTab('zombies'));
await press(T, 'WALKING'); await press(T, 'FROZEN');
for (const v of K.DEBUG_VARIANTS) await press(T, v.label, 'spawnVariant', [v.id, { frozen: true, distance: 2.5 }]);
for (const ty of K.DEBUG_TYPES) await press(T, ty[0].toUpperCase() + ty.slice(1), 'spawnType', [ty, { frozen: true, distance: 2.5 }]);
await press(T, 'WALKING');
for (const v of K.DEBUG_VARIANTS) await press(T, v.label, 'spawnVariant', [v.id, { frozen: false, distance: 2.5 }]);
for (const ty of K.DEBUG_TYPES) await press(T, ty[0].toUpperCase() + ty.slice(1), 'spawnType', [ty, { frozen: false, distance: 2.5 }]);
const allIds = K.DEBUG_VARIANTS.map((v) => v.id);
await press(T, 'LINE-UP', 'spawnLineup', [{ frozen: false, distance: 2.5, variants: allIds }]);
await press(T, 'FROZEN'); await press(T, 'LINE-UP', 'spawnLineup', [{ frozen: true, distance: 2.5, variants: allIds }]);
await press(T, 'KILL ALL', 'killAll', []);
await press(T, 'Ragdoll next: off', 'setRagdollOnKill', [true]); await press(T, 'Ragdoll next: on', 'setRagdollOnKill', [false]);
for (const r of K.RNG_SEQ) await press(T, 'CUT A LIMB', 'dismemberNearest', [K.LIMB_BONES[Math.min(K.LIMB_BONES.length - 1, Math.floor(r * K.LIMB_BONES.length))]]);
await press(T, 'BEHEAD', 'dismemberNearest', [K.HEAD_BONE]);
await press(T, '+5'); await press(T, '−1'); await press(T, 'SET ROUND 11', 'setRound', [11]);
await press(T, '+1'); await press(T, 'SET ROUND 12', 'setRound', [12]);
for (let i = 0; i < 4; i++) await press(T, '−5');
await press(T, 'SET ROUND 1', 'setRound', [1]);
await press(T, 'Time: 1×', 'setTimeScale', [0.25]); await press(T, 'Time: 0.25×', 'setTimeScale', [1]);
await seen(T);
assert.match(await ev(() => window.__d.status), /Time scale 1×/);

// ---- WEAPONS tab
await ev(() => window.__d.setTab('weapons')); await shot('2-weapons-p1');
const W = 'weapons'; const given = [];
for (const [tier, hand] of [[0, 'right'], [1, 'left'], [2, 'right']]) {
  await press(W, `TIER ${tier}`); await press(W, hand === 'left' ? 'LEFT HAND' : 'RIGHT HAND');
  for (let p = 0; p < 3; p++) {
    await seen(W);
    const labels = (await ev(() => window.__d.list())).map((x) => x.label).filter((l) => /^\d+\. /.test(l));
    assert.equal(labels.length, 7, `7 weapons on page ${p + 1}`);
    for (const l of labels) {
      const wi = +l.split('.')[0] - 1; assert.equal(l, `${wi + 1}. ${K.weapons[wi]}`);
      await press(W, l, 'giveWeapon', [wi, tier, hand]); given.push(`${wi}:${tier}:${hand}`);
    }
    if (tier === 1 && p === 1) await shot('3-weapons-p2');
    await press(W, 'NEXT ▶');
  }
}
assert.equal(new Set(given).size, 63, 'all 21 weapons given at all 3 tiers');
await press(W, '◀ PREV'); assert.equal((await ev(() => window.__d.pageState)).wpage, 2, 'PREV wraps to the last page'); await press(W, 'NEXT ▶');
await press(W, 'Infinite ammo: off', 'setInfiniteAmmo', [true]); await press(W, 'God mode: off', 'setGodMode', [true]);
await press(W, '+10,000 POINTS', 'addPoints', [10000]);
await press(W, 'Infinite ammo: on', 'setInfiniteAmmo', [false]); await press(W, 'God mode: on', 'setGodMode', [false]);
for (const t of K.TABS) { await press(W, t.toUpperCase(), null); await ev(() => window.__d.setTab('weapons')); }
await seen(W);

// ---- WORLD tab
await ev(() => window.__d.setTab('world')); await shot('4-world');
const Wo = 'world'; await seen(Wo);
await press(Wo, 'Blackout: on', 'setBlackout', [false]); await press(Wo, 'Blackout: off', 'setBlackout', [true]);
await press(Wo, 'Flashlight: on', 'setFlashlight', [false]); await press(Wo, 'Shadows: off', 'setShadows', [true]);
await press(Wo, 'Performance HUD: off', 'setPerfHud', [true]);
await press(Wo, 'Quality: auto', 'cycleQuality', []); await press(Wo, 'Quality: low', 'cycleQuality', []);
assert.match(await ev(() => window.__d.status), /Quality tier: medium/);
await press(Wo, 'Hit-zone capsules: off', 'setHitZones', [true]); await press(Wo, 'Room planes: off', 'setRoomDebug', [true]);
await press(Wo, 'Time scale: 1×', 'setTimeScale', [0.25]);
await seen(Wo); await shot('5-world-toggled');
for (const t of K.TABS) { await press(Wo, t.toUpperCase(), null); await ev(() => window.__d.setTab('world')); }
await press(Wo, '← BACK', 'back', []);
for (const t of ['zombies', 'weapons']) { await ev((x) => window.__d.setTab(x), t); await press(t, '← BACK', 'back', []); }
await ev(() => window.__d.setTab('zombies')); await shot('6-zombies-after');

// ---- every button on every tab was pressed (labels that change with state count once pressed in any state)
const missed = [];
for (const [tab, labels] of Object.entries(tabButtons)) for (const l of labels) if (!clicked.has(`${tab}|${l}`)) missed.push(`${tab}|${l}`);
const stem = (l) => { const m = /^(Ragdoll next|Time|Infinite ammo|God mode|Blackout|Flashlight|Shadows|Performance HUD|Quality|Hit-zone capsules|Room planes|Time scale): |^(SET ROUND) \d+$/.exec(l); return m ? m[1] || m[2] : l; };
const pressedStems = new Set([...clicked].map((c) => { const [tab, l] = c.split('|'); return `${tab}|${stem(l)}`; }));
const reallyMissed = missed.filter((m) => { const [tab, l] = m.split('|'); return !pressedStems.has(`${tab}|${stem(l)}`); });
assert.deepEqual(reallyMissed, [], 'every button pressed');
const names = new Set((await ev(() => window.__d.calls)).map((c) => c.name));
const ACTIONS = ['back', 'spawnVariant', 'spawnType', 'spawnLineup', 'killAll', 'setRagdollOnKill', 'dismemberNearest', 'setRound', 'giveWeapon', 'setInfiniteAmmo', 'setGodMode', 'addPoints', 'setBlackout', 'setFlashlight', 'setShadows', 'setPerfHud', 'cycleQuality', 'setHitZones', 'setRoomDebug', 'setTimeScale'];
assert.deepEqual(ACTIONS.filter((a) => !names.has(a)), [], 'every action called'); assert.deepEqual([...names].filter((n) => !ACTIONS.includes(n)), [], 'no unexpected action');

// ---- missing / throwing actions
const rb = await ev(() => window.__d.robustness());
assert.deepEqual(rb.none.errors, [], 'no action wired: clicks never throw'); assert.match(rb.none.status, /^not wired: spawnVariant/);
assert.deepEqual(rb.throws.errors, [], 'throwing actions: clicks never throw'); assert.match(rb.throws.status, /spawnVariant failed: boom/);
assert.equal(rb.throws.god, false, 'a throwing toggle leaves its state unchanged');
assert.equal(await ev(() => window.__d.drawErrors), 0, 'draw never threw');
assert.deepEqual(errs, [], 'no console errors / warnings');
console.log(`debug gallery OK: ${clicked.size} distinct button presses, ${(await ev(() => window.__d.calls)).length} action calls, ${ACTIONS.length} actions; screenshots in ${out}`);
await b.close();
