// Desktop tuning inspector for weapon handling (zombies/tune.html). Plain DOM, no dependencies.
// Edits the live data objects from data/handling.js (per-weapon overrides only), re-resolves weapon/handling.js and
// weapon/reload.js after every change, plots the simulated recoil response and exports the edited data file text.
import { WEAPONS, WI } from './data/weapons.js?v=3';
import { HANDLING, HANDLING_CLASSES, HANDLING_GLOBAL as HG } from './data/handling.js?v=3';
import * as H from './weapon/handling.js?v=3';
import * as RL from './weapon/reload.js?v=3';

// ------------------------------------------------------------------------------------------------- field table
// [group, key, min, max, step, tooltip]
const NUM = [
  ['recoil', 'kick', 0, 0.06, 0.001, 'm the gun kicks back along the barrel (one-handed peak)'],
  ['recoil', 'lift', 0, 0.015, 0.0005, 'm the gun lifts per shot'],
  ['recoil', 'side', 0, 0.01, 0.0005, 'm lateral shove per shot'],
  ['recoil', 'rise', 0, 25, 0.1, 'deg muzzle rise per shot (one-handed peak)'],
  ['recoil', 'yaw', 0, 8, 0.05, 'deg muzzle yaw per shot'],
  ['recoil', 'roll', 0, 10, 0.1, 'deg roll per shot'],
  ['recoil', 'transHz', 2, 25, 0.1, 'Hz natural frequency of the translation springs'],
  ['recoil', 'transZeta', 0.2, 1.5, 0.01, 'damping ratio of the translation springs'],
  ['recoil', 'rotHz', 1.5, 20, 0.1, 'Hz natural frequency of the rotation springs'],
  ['recoil', 'rotZeta', 0.2, 1.5, 0.01, 'damping ratio of the rotation springs'],
  ['recoil', 'yawBias', -1, 1, 0.01, 'mean yaw direction as a share of yaw (+ = right)'],
  ['recoil', 'spread', 0, 1, 0.01, 'random share of yaw/roll per shot'],
  ['recoil', 'riseSpread', 0, 1, 0.01, 'random share of rise per shot'],
  ['recoil', 'wave', 0, 1, 0.01, 'side-to-side sweep over a burst (share of yaw)'],
  ['recoil', 'waveRate', 0, 2, 0.01, 'radians per shot of the sweep'],
  ['recoil', 'climb', 0, 3, 0.01, 'deg of rise kept per shot (slow channel)'],
  ['recoil', 'drift', 0, 1, 0.01, 'deg of yaw kept per shot (slow channel)'],
  ['recoil', 'climbMax', 0, 20, 0.1, 'deg cap of the slow channel'],
  ['recoil', 'buildup', 0, 0.2, 0.005, 'extra share of rise per consecutive shot'],
  ['recoil', 'buildupMax', 1, 30, 1, 'shots after which build-up stops growing'],
  ['recoil', 'recoveryDelay', 0, 0.5, 0.01, 's after the last shot before recovery starts'],
  ['recoil', 'recovery', 0.03, 1.5, 0.01, 's time constant of the slow-channel recovery'],
  ['handling', 'mass', 0.3, 15, 0.05, 'kg: follow stiffness falls with 1/sqrt(mass)'],
  ['handling', 'lagPos', 0.3, 2.5, 0.01, 'position follow multiplier (< 1 = heavier)'],
  ['handling', 'lagRot', 0.3, 2.5, 0.01, 'rotation follow multiplier (< 1 = heavier)'],
  ['handling', 'twoHandBonus', 0.2, 1, 0.01, 'rise/yaw/roll multiplier when two-handed'],
  ['handling', 'shoulderBonus', 0.2, 1, 0.01, 'rise/yaw/roll multiplier when shouldered (1 = cannot)'],
  ['handling', 'stockLength', 0, 0.5, 0.005, 'm from the ray origin to the butt (0 = no stock)'],
  ['handling', 'twoHandAim', 0, 1, 0.01, 'how much the support hand steers the barrel'],
  ['handling', 'supportRadius', 0, 0.2, 0.005, 'm the support hand must come within to grab'],
];
const VEC = [['handling', 'grip'], ['handling', 'support'], ['handling', 'stock']];
const HAP = ['fire', 'auto', 'dry', 'step', 'seat', 'melee'];
const RELOAD_BOOL = ['chamber', 'lockBack', 'loader', 'autoCycle'];
const RELOAD_NUM = [['charge', 0, 3, 0.05], ['cycleTime', 0.1, 1.5, 0.01]];
const RELOAD_TYPES = ['mag', 'revolver', 'shell', 'box', 'cell', 'bolt', 'none'];

// ------------------------------------------------------------------------------------------------- state
const ORIGINAL = JSON.parse(JSON.stringify(HANDLING)); // for "Revert" and the modified markers
let cur = 'pistol', seed = 1;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const classOf = (id) => HANDLING_CLASSES[HANDLING[id].class];

function getRaw(id) { return H.resolveRaw(id); }
function setOverride(id, group, key, value, sub) { // sub: index into an array value or a step key
  const entry = HANDLING[id], base = classOf(id)[group] || {};
  const g = entry[group] || (entry[group] = {});
  if (group === 'reload' && sub) { const bs = (base.steps || {}); const st = g.steps || (g.steps = {}); if (value === bs[sub]) delete st[sub]; else st[sub] = value; if (!Object.keys(st).length) delete g.steps; }
  else if (same(value, base[key])) delete g[key]; else g[key] = value;
  if (!Object.keys(g).length) delete entry[group];
  changed();
}
function changed() { H.rebuildParams(); RL.rebuildReload(); markList(); renderEditor(true); draw(); }

// ------------------------------------------------------------------------------------------------- list
function buildList() {
  const nav = $('list'); nav.textContent = '';
  const byClass = {}; for (const w of WEAPONS) (byClass[HANDLING[w.id].class] || (byClass[HANDLING[w.id].class] = [])).push(w);
  for (const c of Object.keys(HANDLING_CLASSES)) {
    if (!byClass[c]) continue; nav.append(el('div', 'cls', c));
    for (const w of byClass[c]) { const a = el('a'); a.dataset.id = w.id; a.append(el('span', null, w.name), el('span', 'dot')); a.onclick = () => select(w.id); nav.append(a); }
  }
  markList();
}
function markList() { for (const a of $('list').querySelectorAll('a')) { a.classList.toggle('on', a.dataset.id === cur); a.classList.toggle('mod', !same(HANDLING[a.dataset.id], ORIGINAL[a.dataset.id])); } }
function select(id) { cur = id; markList(); renderEditor(false); draw(); }

// ------------------------------------------------------------------------------------------------- editor
const openState = { recoil: true, handling: true, haptic: false, reload: false };
function section(title, key) { const d = el('details'); d.open = openState[key]; d.ontoggle = () => { openState[key] = d.open; }; d.append(el('summary', null, title)); const rows = el('div', 'rows'); d.append(rows); return [d, rows]; }
function numRow(rows, label, tip, val, min, max, stepv, over, onset, onreset) {
  const r = el('div', 'row' + (over ? ' ov' : '')), lab = el('label', null, label); lab.title = tip || '';
  const rng = el('input'); rng.type = 'range'; rng.min = min; rng.max = Math.max(max, val); rng.step = stepv; rng.value = val;
  const num = el('input'); num.type = 'number'; num.step = stepv; num.value = +(+val).toFixed(5);
  const rst = el('span', 'rst', '↺'); rst.title = 'back to the class default'; rst.onclick = onreset;
  rng.oninput = () => { num.value = rng.value; onset(+rng.value); };
  num.onchange = () => { if (num.value !== '' && Number.isFinite(+num.value)) onset(+num.value); };
  r.append(lab, rng, num, rst); rows.append(r);
}
function renderEditor(keepScroll) {
  const ed = $('editor'), st = ed.scrollTop, w = WEAPONS[WI[cur]], raw = getRaw(cur), cls = classOf(cur), ov = HANDLING[cur], p = H.paramsFor(cur);
  if (document.activeElement && ed.contains(document.activeElement) && document.activeElement.type === 'range' && keepScroll) { updateOverrideMarks(); return; }
  ed.textContent = '';
  ed.append(el('h2', null, `${w.name}`));
  ed.append(el('div', 'meta', `${w.id} · class ${ov.class} · ${w.kind}${w.auto ? ' · auto ' + w.rpm + ' rpm' : ' · ' + w.rpm + ' rpm'} · mag ${w.mag} · legacy reload ${w.reload} s · follow ${p.posHz.toFixed(1)} Hz pos / ${p.rotHz.toFixed(1)} Hz rot`));
  // recoil + handling numbers
  for (const group of ['recoil', 'handling']) {
    const [d, rows] = section(group === 'recoil' ? 'Recoil' : 'Handling (weight, two-hand, shoulder)', group); ed.append(d);
    for (const [g, key, min, max, stepv, tip] of NUM) {
      if (g !== group) continue;
      numRow(rows, key, tip, raw[g][key], min, max, stepv, ov[g] && key in ov[g], (v) => setOverride(cur, g, key, v), () => setOverride(cur, g, key, cls[g][key]));
    }
    if (group === 'handling') for (const [g, key] of VEC) {
      const r = el('div', 'row vec' + (ov[g] && key in ov[g] ? ' ov' : '')), lab = el('label', null, key); lab.title = 'gun-local point (x right, y up, z back), metres';
      const box = el('div', 'v3'); const vals = raw[g][key].slice();
      for (let i = 0; i < 3; i++) { const n = el('input'); n.type = 'number'; n.step = 0.005; n.value = vals[i]; n.onchange = () => { vals[i] = +n.value; setOverride(cur, g, key, vals.slice()); }; box.append(n); }
      const rst = el('span', 'rst', '↺'); rst.onclick = () => setOverride(cur, g, key, cls[g][key].slice());
      r.append(lab, box, rst); rows.append(r);
    }
  }
  // haptics
  { const [d, rows] = section('Haptics  [strength 0..1, ms]', 'haptic'); ed.append(d);
    for (const key of HAP) {
      const r = el('div', 'row vec' + (ov.haptic && key in ov.haptic ? ' ov' : '')), lab = el('label', null, key);
      const box = el('div', 'v2'), vals = raw.haptic[key].slice();
      for (let i = 0; i < 2; i++) { const n = el('input'); n.type = 'number'; n.step = i ? 1 : 0.05; n.min = 0; n.max = i ? 300 : 1; n.value = vals[i]; n.onchange = () => { vals[i] = +n.value; setOverride(cur, 'haptic', key, vals.slice()); }; box.append(n); }
      const rst = el('span', 'rst', '↺'); rst.onclick = () => setOverride(cur, 'haptic', key, cls.haptic[key].slice());
      r.append(lab, box, rst); rows.append(r);
    }
    numRow(rows, 'support share', 'share of a shot the support hand feels', raw.haptic.support, 0, 1, 0.01, ov.haptic && 'support' in ov.haptic, (v) => setOverride(cur, 'haptic', 'support', v), () => setOverride(cur, 'haptic', 'support', cls.haptic.support));
  }
  // reload
  { const [d, rows] = section('Reload', 'reload'); ed.append(d); const rl = raw.reload;
    const mkSel = (key, opts) => { const r = el('div', 'row' + (ov.reload && key in ov.reload ? ' ov' : '')), sel = el('select'); for (const o of opts) { const op = el('option', null, o); op.value = o; sel.append(op); } sel.value = rl[key] || opts[0];
      sel.onchange = () => setOverride(cur, 'reload', key, sel.value); const rst = el('span', 'rst', '↺'); rst.onclick = () => setOverride(cur, 'reload', key, cls.reload[key]); r.append(el('label', null, key), sel, el('span'), rst); rows.append(r); };
    mkSel('type', RELOAD_TYPES); if (rl.type === 'shell') mkSel('action', ['pump', 'break']);
    for (const key of RELOAD_BOOL) {
      const r = el('div', 'row' + (ov.reload && key in ov.reload ? ' ov' : '')), c = el('input'); c.type = 'checkbox'; c.checked = !!rl[key];
      c.onchange = () => setOverride(cur, 'reload', key, c.checked); const rst = el('span', 'rst', '↺'); rst.onclick = () => setOverride(cur, 'reload', key, cls.reload[key]);
      const wrap = el('div'); wrap.append(c); r.append(el('label', null, key), wrap, el('span'), rst); rows.append(r);
    }
    for (const [key, min, max, stepv] of RELOAD_NUM) numRow(rows, key, 's', rl[key] || 0, min, max, stepv, ov.reload && key in ov.reload, (v) => setOverride(cur, 'reload', key, v), () => setOverride(cur, 'reload', key, cls.reload[key]));
    for (const sk of Object.keys(rl.steps || {})) numRow(rows, 'step ' + sk, 's (assisted timing)', rl.steps[sk], 0.05, 2, 0.01, ov.reload && ov.reload.steps && sk in ov.reload.steps, (v) => setOverride(cur, 'reload', null, v, sk), () => setOverride(cur, 'reload', null, (cls.reload.steps || {})[sk], sk));
  }
  if (keepScroll) ed.scrollTop = st;
}
function updateOverrideMarks() { /* while dragging a slider the row stays as is; the list dot updates */ markList(); }

// ------------------------------------------------------------------------------------------------- simulation
const MODES = ['one', 'two', 'shoulder'], COL = { one: '--one', two: '--two', shoulder: '--sh' };
const DT = 1 / 90, LEN = 1.5, N = Math.round(LEN / DT);
const curves = {}; for (const m of MODES) for (const k of ['single', 'burst']) curves[m + k] = { pitch: new Float32Array(N), yaw: new Float32Array(N), kick: new Float32Array(N), ok: true };
function mulberry(a) { return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const S = H.createHandling(), IN = H.createInput();
function qdir(q) { const x = 0, y = 0, z = -1, qx = q[0], qy = q[1], qz = q[2], qw = q[3], tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x); return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx]; }
function simulate(id, mode, shots, out) {
  const p = H.paramsFor(id), h = p.handling, w = WEAPONS[WI[id]];
  H.reset(S); IN.params = p; IN.weight = 'weighted'; IN.left = false; IN.mainPos.set([0.2, 1.4, -0.3]); IN.mainQuat.set([0, 0, 0, 1]); IN.headQuat.set([0, 0, 0, 1]);
  IN.supportGrip = mode !== 'one' && h.supportRadius > 0; IN.supportPos.set([0.2 + h.support[0], 1.4 + h.support[1], -0.3 + h.support[2]]);
  if (mode === 'shoulder' && p.hasStock) IN.headPos.set([0.2 + h.stock[0] - HG.shoulderSide, 1.4 + h.stock[1] + HG.shoulderDrop, -0.3 + h.stock[2] + HG.shoulderFwd]);
  else IN.headPos.set([0, 1.6, 0.5]);
  out.ok = !(mode === 'shoulder' && !p.hasStock) && !(mode !== 'one' && h.supportRadius <= 0);
  for (let i = 0; i < 60; i++) H.step(S, IN, DT);
  const d0 = qdir(S.localQuat), p0 = Math.asin(d0[1]), rng = mulberry(seed * 7919 + shots);
  const gap = 60 / Math.max(1, w.rpm || 60); let cool = 0, fired = 0;
  for (let i = 0; i < N; i++) {
    cool -= DT; while (fired < shots && cool <= 0) { H.fire(S, p, rng); fired++; cool += gap; }
    H.step(S, IN, DT);
    const d = qdir(S.localQuat); out.pitch[i] = (Math.asin(Math.max(-1, Math.min(1, d[1]))) - p0) * 180 / Math.PI; out.yaw[i] = Math.atan2(d[0], -d[2]) * 180 / Math.PI; out.kick[i] = S.localPos[2] * 1000;
  }
}
function stats(c) { let pk = 0, ti = 0; for (let i = 0; i < N; i++) if (c.pitch[i] > pk) { pk = c.pitch[i]; ti = i; } let rec = -1; for (let i = ti; i < N; i++) if (c.pitch[i] < pk * 0.1) { rec = i; break; } return { peak: pk, tPeak: (ti + 1) * DT, rec: rec < 0 ? NaN : (rec + 1) * DT }; }

// ------------------------------------------------------------------------------------------------- plot
function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
function draw() {
  for (const m of MODES) { simulate(cur, m, 1, curves[m + 'single']); simulate(cur, m, 10, curves[m + 'burst']); }
  const cv = $('plot'), dpr = Math.min(2, window.devicePixelRatio || 1), W = cv.clientWidth, Ht = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(Ht * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(Ht * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, Ht);
  const showP = $('cPitch').checked, showY = $('cYaw').checked, showK = $('cKick').checked;
  const panels = [['single', 'Single shot'], ['burst', '10-round burst']], gapX = 18, padL = 40, padR = showK ? 40 : 10, padT = 26, padB = 26;
  const stack = W < 640, pw = stack ? W - padL - padR : (W - padL * 2 - padR * 2 - gapX) / 2, cellH = stack ? Ht / 2 : Ht;
  // shared y range across both panels so they compare
  let ymax = 2, ymin = -1, kmax = 5;
  for (const k in curves) { const c = curves[k]; if (!c.ok) continue; for (let i = 0; i < N; i++) { if (showP) { ymax = Math.max(ymax, c.pitch[i]); ymin = Math.min(ymin, c.pitch[i]); } if (showY) { ymax = Math.max(ymax, c.yaw[i]); ymin = Math.min(ymin, c.yaw[i]); } kmax = Math.max(kmax, Math.abs(c.kick[i])); } }
  ymax = Math.ceil(ymax * 1.08); ymin = Math.floor(ymin * 1.08); kmax = Math.ceil(kmax * 1.1);
  const line = css('--line'), dim = css('--dim'), text = css('--text');
  g.font = '12px system-ui, sans-serif';
  panels.forEach(([key, title], pi) => {
    const x0 = stack ? padL : padL + pi * (pw + gapX + padL + padR), y0 = padT + (stack ? pi * cellH : 0), ph = cellH - padT - padB;
    const X = (i) => x0 + (i / (N - 1)) * pw, Y = (v) => y0 + (1 - (v - ymin) / (ymax - ymin)) * ph, K = (v) => y0 + (1 - v / kmax) * ph;
    g.fillStyle = text; g.textAlign = 'left'; g.fillText(title, x0, y0 - 10);
    // grid
    g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = dim; g.textAlign = 'right';
    const stepY = niceStep((ymax - ymin) / 6);
    for (let v = Math.ceil(ymin / stepY) * stepY; v <= ymax + 1e-9; v += stepY) { g.beginPath(); g.moveTo(x0, Y(v) + 0.5); g.lineTo(x0 + pw, Y(v) + 0.5); g.globalAlpha = v === 0 ? 1 : 0.5; g.stroke(); g.globalAlpha = 1; g.fillText(fmt(v) + '°', x0 - 5, Y(v) + 4); }
    g.textAlign = 'center';
    for (let t = 0; t <= LEN + 1e-9; t += pw < 330 ? 0.5 : 0.25) { const x = x0 + (t / LEN) * pw; g.beginPath(); g.moveTo(x + 0.5, y0); g.lineTo(x + 0.5, y0 + ph); g.globalAlpha = 0.35; g.stroke(); g.globalAlpha = 1; g.fillText(t.toFixed(2) + ' s', x, y0 + ph + 16); }
    if (showK) { g.textAlign = 'left'; for (let v = 0; v <= kmax; v += niceStep(kmax / 4)) g.fillText(fmt(v) + ' mm', x0 + pw + 5, K(v) + 4); }
    // curves
    for (const m of MODES) {
      const c = curves[m + key]; if (!c.ok) continue; g.strokeStyle = css(COL[m]);
      const path = (arr, map, dash, width) => { g.setLineDash(dash); g.lineWidth = width; g.beginPath(); for (let i = 0; i < N; i++) { const x = X(i), y = map(arr[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); };
      if (showP) path(c.pitch, Y, [], 2);
      if (showY) path(c.yaw, Y, [5, 4], 1.4);
      if (showK) { g.globalAlpha = 0.8; path(c.kick, K, [1.5, 3], 1.4); g.globalAlpha = 1; }
    }
    g.setLineDash([]);
  });
  // stats table
  const rows = [['', 'peak rise (single)', 't peak', '90% back', 'peak rise (burst)', 'end of burst']];
  for (const m of MODES) {
    const a = curves[m + 'single'], b = curves[m + 'burst']; if (!a.ok) { rows.push([label(m), 'n/a', '', '', '', '']); continue; }
    const s1 = stats(a), s2 = stats(b); const shots = 10, w = WEAPONS[WI[cur]], end = Math.min(N - 1, Math.round(((shots - 1) * 60 / Math.max(1, w.rpm)) / DT));
    rows.push([label(m), s1.peak.toFixed(2) + '°', (s1.tPeak * 1000).toFixed(0) + ' ms', isNaN(s1.rec) ? '>1.5 s' : (s1.rec * 1000).toFixed(0) + ' ms', s2.peak.toFixed(2) + '°', b.pitch[end].toFixed(2) + '°']);
  }
  const tb = $('stats'); tb.textContent = '';
  rows.forEach((r, i) => { const tr = el('tr'); r.forEach((c) => tr.append(el(i ? 'td' : 'th', null, c))); tb.append(tr); });
  // reload timing via the real state machine
  $('reloadInfo').textContent = reloadTimes(cur);
}
const label = (m) => (m === 'one' ? 'one hand' : m === 'two' ? 'two hands' : 'shouldered');
function niceStep(x) { const e = Math.pow(10, Math.floor(Math.log10(x || 1))), f = x / e; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e; }
const fmt = (v) => (Math.abs(v) < 1e-9 ? '0' : Math.abs(v) < 1 ? v.toFixed(1) : String(Math.round(v * 10) / 10));
function reloadTimes(id) {
  const wi = WI[id], w = WEAPONS[wi]; if (w.kind === 'melee') return 'Melee: no reload.';
  const run = (speed, tactical) => {
    const r = RL.createReload(null), it = RL.fill({ wi, tier: 0, ammo: 0, reserve: 0 }); RL.attach(r, it);
    if (tactical) { it.ammo = Math.max(0, Math.floor(it.ammo / 2)); } else { it.ammo = 0; it.chambered = false; RL.attach(r, it); }
    if (!RL.startAssisted(r, it, speed)) return NaN; let t = 0; while (r.assist && t < 20) { RL.step(r, it, 1 / 90); t += 1 / 90; } return t;
  };
  const p = RL.reloadFor(wi), e = run(1, false), tac = run(1, true), q = run(0.5, false);
  return `Assisted reload (${p.kindName}${p.chamber ? ', +1 chamber' : ''}${p.lockBack ? ', locks back' : ''}): empty ${e.toFixed(2)} s · half mag ${tac.toFixed(2)} s · Quick Hands ${q.toFixed(2)} s · legacy ${w.reload} s`;
}

// ------------------------------------------------------------------------------------------------- export
function lit(v, ind) {
  if (Array.isArray(v)) return '[' + v.map((x) => lit(x)).join(', ') + ']';
  if (v && typeof v === 'object') { const ks = Object.keys(v); if (!ks.length) return '{}'; return '{ ' + ks.map((k) => `${/^[a-z_$][\w$]*$/i.test(k) ? k : JSON.stringify(k)}: ${lit(v[k], ind)}`).join(', ') + ' }'; }
  if (typeof v === 'string') return `'${v}'`;
  if (typeof v === 'number') return String(Math.round(v * 1e5) / 1e5);
  return String(v);
}
function exportBlock() {
  const lines = ['export const HANDLING = {'];
  for (const w of WEAPONS) { const e = HANDLING[w.id], { class: c, ...rest } = e; const body = Object.keys(rest).map((k) => `${k}: ${lit(rest[k])}`); lines.push(`  ${w.id}: { class: '${c}'${body.length ? ', ' + body.join(', ') : ''} },`); }
  lines.push('};'); return lines.join('\n');
}
async function doExport() {
  let src = '';
  try { src = await (await fetch('./data/handling.js?v=' + Date.now())).text(); } catch { src = ''; }
  const a = src.indexOf('\n// <weapons>\n'), b = src.indexOf('\n// </weapons>');
  const text = a >= 0 && b > a ? src.slice(0, a) + '\n// <weapons>\n' + exportBlock() + src.slice(b) : '// <weapons>\n' + exportBlock() + '\n// </weapons>\n';
  $('exportText').value = text; $('export').style.display = 'block'; $('exportText').scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------------------------------------- boot
buildList(); select(cur);
$('exportBtn').onclick = doExport;
$('copyBtn').onclick = () => { $('exportText').select(); try { navigator.clipboard.writeText($('exportText').value); } catch { document.execCommand('copy'); } };
$('revert').onclick = () => { for (const k of Object.keys(HANDLING[cur])) delete HANDLING[cur][k]; Object.assign(HANDLING[cur], JSON.parse(JSON.stringify(ORIGINAL[cur]))); changed(); };
$('reseed').onclick = () => { seed++; draw(); };
for (const id of ['cPitch', 'cYaw', 'cKick']) $(id).onchange = draw;
let rz = 0; window.addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(draw); });
window.__tune = { select, exportBlock, doExport, HANDLING, curves };
