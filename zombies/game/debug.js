// In-headset debug / test gallery page for Breach Night.
//
// A page for the in-headset menu (a UIPanel from lib/xrkit.js, 1300 x 860 canvas px). It owns no game state and imports
// nothing from main.js: every button calls one of the injected ACTIONS, which the integrator implements on top of
// window.__z / ctx. Reached from Settings -> "Debug / test gallery" and, when the page URL carries ?debug=1
// (see debugRequested), straight from boot.
//
// Integration (main.js menu):
//   import { createDebugPage, debugRequested } from './game/debug.js?v=3';
//   const debug = createDebugPage({ ui, theme: ui.theme, actions });
//   ui.draw:   if (page === 'debug') return debug.draw(c);
//   build():   if (page === 'debug') { ui.buttons = debug.buttons(); ui.redraw(); return; }
//   go(p):     call debug.onShow() when entering 'debug' and debug.onHide() when leaving it (or when the menu hides).
// The page has three tabs; switching tab (or weapon page) replaces ui.buttons itself while it is shown, so the
// integrator never has to rebuild. Button objects are created once; buttons() returns cached arrays and labels are
// functions, so nothing here allocates per frame (only on clicks).
//
// ACTIONS — an object of functions. All are optional: a missing one shows "not wired: <name>" in the status line
// instead of throwing. A string return value replaces the status line text; for the set*/cycle* actions a boolean /
// string / number return value is taken as the new state (so the game can refuse or clamp a change).
//
//   back()                              leave the page (integrator: go('settings') or close the menu)
//   state() -> object                   optional snapshot read in onShow, keys (all optional):
//                                       { round, ragdollOnKill, infiniteAmmo, god, blackout, flashlight, shadows,
//                                         perfHud, quality, hitZones, roomDebug, timeScale }
//   spawnVariant(variant, opts)         one zombie of a visual variant: variant in civilian|worker|soldier|brute|bloated
//                                       (data/variants.js keys; the "heavy" button sends 'brute')
//   spawnType(typeName, opts)           one zombie of a gameplay type: walker|runner|crawler|brute|bloater (ZTYPES keys)
//   spawnLineup(opts)                   one of each visual variant in a row; opts also carries variants: [ids]
//                                       opts = { frozen: bool, distance: 2.5 } for the three spawns above; distance is
//                                       metres in front of the player's head (horizontal), the zombie faces the player
//   killAll()                           kill every live zombie (no points)
//   setRagdollOnKill(on)                the next kill goes to ragdoll (one shot) when on
//   dismemberNearest(bone)              sever `bone` on the nearest live zombie (skeleton bone index; the page picks a
//                                       random limb bone from LIMB_BONES, or 4 for the head button)
//   setRound(n)                         jump to round n (1..999)
//   giveWeapon(wi, tier, hand)          WEAPONS index 0..20, tier 0|1|2, hand 'left'|'right'
//   setInfiniteAmmo(on)  setGodMode(on)  addPoints(10000)
//   setBlackout(on)  setFlashlight(on)  setShadows(on)  setPerfHud(on)
//   cycleQuality() -> tierName          next quality tier (auto -> low -> medium -> high -> ultra ...)
//   setHitZones(on)                     debug-draw the hit-zone capsules of every zombie
//   setRoomDebug(on)                    show the scanned room planes and openings
//   setTimeScale(s)                     game time scale, 1 or 0.25
//
// Options: createDebugPage({ ui, theme, actions, weapons, rng })
//   ui       the UIPanel the page is drawn on (optional; needed for tab switches to refresh the panel)
//   theme    text colours merged over DEFAULT_THEME (only its keys are read; passing ui.theme is fine)
//   weapons  weapon list (defaults to data/weapons.js WEAPONS; 21 entries, shown 7 per page)
//   rng      () => [0, 1) used to pick the random limb (defaults to Math.random; tests pass a fixed one)
import { WEAPONS } from '../data/weapons.js?v=3';

export const SPAWN_DISTANCE = 2.5;
// visual variants (data/variants.js keys) with the label shown in the gallery
export const DEBUG_VARIANTS = [
  { id: 'civilian', label: 'Civilian' }, { id: 'worker', label: 'Worker' }, { id: 'soldier', label: 'Soldier' },
  { id: 'brute', label: 'Heavy' }, { id: 'bloated', label: 'Bloated' },
];
// gameplay types (data/zombies.js ZTYPES keys)
export const DEBUG_TYPES = ['walker', 'runner', 'crawler', 'brute', 'bloater'];
// limb bones that can be severed (6/7/8 left arm, 9/10/11 right arm, 13/14 left shin/foot, 16/17 right shin/foot)
export const LIMB_BONES = [6, 7, 8, 9, 10, 11, 13, 14, 16, 17];
export const HEAD_BONE = 4;
export const WEAPONS_PER_PAGE = 7;
export const TABS = ['zombies', 'weapons', 'world'];
const BONE_NAMES = { 4: 'head', 6: 'left upper arm', 7: 'left forearm', 8: 'left hand', 9: 'right upper arm', 10: 'right forearm', 11: 'right hand', 13: 'left shin', 14: 'left foot', 16: 'right shin', 17: 'right foot' };

// Text colours only (UIPanel's own theme paints the background and buttons). Keys are deliberately not UIPanel's
// text/dim, so passing ui.theme keeps the menu's palette instead of picking up xrkit's green defaults.
export const DEFAULT_THEME = { accent: '#ff5a4a', bright: '#eef2f5', muted: '#8d949c', body: '#c9d0d8', heading: '#ffcf4a', ok: '#8fd6a0', warn: '#ffd166', rule: 'rgba(255,255,255,0.12)' };

// true when the page URL asks for the gallery at boot (?debug=1 / ?debug)
export function debugRequested(search = (typeof location !== 'undefined' ? location.search : '')) {
  const v = new URLSearchParams(search).get('debug');
  return v !== null && v !== '0' && v !== 'false';
}

export function createDebugPage({ ui = null, theme = null, actions = {}, weapons = WEAPONS, rng = Math.random } = {}) {
  const T = Object.assign({}, DEFAULT_THEME), W = 1300, H = 860;
  if (theme) for (const k in DEFAULT_THEME) if (typeof theme[k] === 'string') T[k] = theme[k];
  const S = { tab: 'zombies', frozen: true, wpage: 0, tier: 0, hand: 'right', pendingRound: 1,
    round: 0, ragdollOnKill: false, infiniteAmmo: false, god: false, blackout: true, flashlight: true, shadows: true,
    perfHud: false, quality: 'auto', hitZones: false, roomDebug: false, timeScale: 1 };
  let shown = false, status = 'Ready. Spawns appear 2.5 m in front of you.', statusOk = true;
  const pages = Math.max(1, Math.ceil(weapons.length / WEAPONS_PER_PAGE));

  // ---- action plumbing
  function call(name, args, done) {
    const fn = actions[name];
    if (typeof fn !== 'function') { status = `not wired: ${name}`; statusOk = false; return undefined; }
    let r;
    try { r = fn(...args); } catch (e) { status = `${name} failed: ${e && e.message ? e.message : e}`; statusOk = false; return undefined; }
    statusOk = r !== false && r !== null;
    status = typeof r === 'string' ? r : statusOk ? done : `${done} — refused`;
    return r;
  }
  const toggle = (key, name, label) => () => {
    const want = !S[key], r = call(name, [want], `${label}: ${want ? 'on' : 'off'}`);
    if (typeof r === 'boolean') S[key] = r; else if (statusOk) S[key] = want;
  };
  const onOff = (v) => (v ? 'on' : 'off');
  const opts = () => ({ frozen: S.frozen, distance: SPAWN_DISTANCE });
  const mode = () => (S.frozen ? 'frozen' : 'walking');
  function refresh() { if (!ui || !shown) return; ui.hover = null; ui.buttons = buttons(); ui.redraw(); }
  function setTab(t) { S.tab = t; refresh(); }

  // ---- layout (canvas px). Shared rows: tabs at the top, BACK at the bottom like every other menu page.
  const b = (x, y, w, h, label, onClick, on, font = 26) => ({ x, y, w, h, label, onClick, on, font });
  const COL5 = (i) => 60 + i * 238, W5 = 226;
  const tabRow = TABS.map((t, i) => b(60 + i * 250, 92, 238, 62, t.toUpperCase(), () => setTab(t), () => S.tab === t, 26));
  const backBtn = b(60, H - 100, 260, 74, '← BACK', () => { call('back', [], 'Back'); }, null, 26);

  const zombieRow = [
    b(860, 166, 180, 52, 'FROZEN', () => { S.frozen = true; status = 'Spawns stand still'; statusOk = true; }, () => S.frozen, 24),
    b(1052, 166, 188, 52, 'WALKING', () => { S.frozen = false; status = 'Spawns walk at you'; statusOk = true; }, () => !S.frozen, 24),
    ...DEBUG_VARIANTS.map((v, i) => b(COL5(i), 226, W5, 70, v.label, () => { call('spawnVariant', [v.id, opts()], `Spawned ${v.label.toLowerCase()} (${mode()}) ${SPAWN_DISTANCE} m ahead`); }, null, 28)),
    ...DEBUG_TYPES.map((t, i) => b(COL5(i), 350, W5, 70, t[0].toUpperCase() + t.slice(1), () => { call('spawnType', [t, opts()], `Spawned ${t} (${mode()}) ${SPAWN_DISTANCE} m ahead`); }, null, 28)),
    b(COL5(0), 474, W5, 70, 'LINE-UP', () => { call('spawnLineup', [Object.assign(opts(), { variants: DEBUG_VARIANTS.map((v) => v.id) })], `Line-up of ${DEBUG_VARIANTS.length} variants (${mode()})`); }, null, 26),
    b(COL5(1), 474, W5, 70, 'KILL ALL', () => { call('killAll', [], 'Killed every zombie'); }, null, 26),
    b(COL5(2), 474, W5, 70, () => `Ragdoll next: ${onOff(S.ragdollOnKill)}`, toggle('ragdollOnKill', 'setRagdollOnKill', 'Ragdoll on next kill'), () => S.ragdollOnKill, 22),
    b(COL5(3), 474, W5, 70, 'CUT A LIMB', () => { const bone = LIMB_BONES[Math.min(LIMB_BONES.length - 1, Math.floor(rng() * LIMB_BONES.length))]; call('dismemberNearest', [bone], `Severed the ${BONE_NAMES[bone]} of the nearest zombie`); }, null, 24),
    b(COL5(4), 474, W5, 70, 'BEHEAD', () => { call('dismemberNearest', [HEAD_BONE], 'Took the head of the nearest zombie'); }, null, 24),
    b(60, 598, 120, 70, '−5', () => { S.pendingRound = Math.max(1, S.pendingRound - 5); }, null, 30),
    b(192, 598, 120, 70, '−1', () => { S.pendingRound = Math.max(1, S.pendingRound - 1); }, null, 30),
    b(324, 598, 360, 70, () => `SET ROUND ${S.pendingRound}`, () => { const r = call('setRound', [S.pendingRound], `Round set to ${S.pendingRound}`); if (statusOk) S.round = typeof r === 'number' ? r : S.pendingRound; }, null, 28),
    b(696, 598, 120, 70, '+1', () => { S.pendingRound = Math.min(999, S.pendingRound + 1); }, null, 30),
    b(828, 598, 120, 70, '+5', () => { S.pendingRound = Math.min(999, S.pendingRound + 5); }, null, 30),
    b(980, 598, 260, 70, () => `Time: ${S.timeScale === 1 ? '1×' : '0.25×'}`, () => { const want = S.timeScale === 1 ? 0.25 : 1, r = call('setTimeScale', [want], `Time scale ${want}×`); if (typeof r === 'number') S.timeScale = r; else if (statusOk) S.timeScale = want; }, () => S.timeScale !== 1, 26),
  ];

  // weapons: 7 slots whose index follows the current page
  const slot = (k) => S.wpage * WEAPONS_PER_PAGE + k;
  const weaponRow = [
    ...[0, 1, 2].map((t) => b(60 + t * 162, 166, 150, 56, `TIER ${t}`, () => { S.tier = t; status = `Tier ${t}${t ? ' (overclocked)' : ''}`; statusOk = true; }, () => S.tier === t, 24)),
    b(860, 166, 184, 56, 'LEFT HAND', () => { S.hand = 'left'; status = 'Weapons go to the left hand'; statusOk = true; }, () => S.hand === 'left', 22),
    b(1056, 166, 184, 56, 'RIGHT HAND', () => { S.hand = 'right'; status = 'Weapons go to the right hand'; statusOk = true; }, () => S.hand === 'right', 22),
  ];
  for (let k = 0; k < WEAPONS_PER_PAGE; k++) {
    const btn = b(60, 244 + k * 66, 760, 58, () => { const w = weapons[slot(k)]; return w ? `${slot(k) + 1}. ${w.name}` : ''; }, () => {
      const wi = slot(k), w = weapons[wi]; if (!w) return;
      call('giveWeapon', [wi, S.tier, S.hand], `Gave ${w.name}${S.tier ? ' ' + '★'.repeat(S.tier) : ''} to the ${S.hand} hand`);
    }, null, 26);
    weaponRow.push(btn);
  }
  weaponRow.push(
    b(860, 244, 184, 58, '◀ PREV', () => { S.wpage = (S.wpage + pages - 1) % pages; trimWeapons(); }, null, 24),
    b(1056, 244, 184, 58, 'NEXT ▶', () => { S.wpage = (S.wpage + 1) % pages; trimWeapons(); }, null, 24),
    b(860, 376, 380, 70, () => `Infinite ammo: ${onOff(S.infiniteAmmo)}`, toggle('infiniteAmmo', 'setInfiniteAmmo', 'Infinite ammo'), () => S.infiniteAmmo, 26),
    b(860, 462, 380, 70, () => `God mode: ${onOff(S.god)}`, toggle('god', 'setGodMode', 'God mode'), () => S.god, 26),
    b(860, 548, 380, 70, '+10,000 POINTS', () => { call('addPoints', [10000], '+10,000 points'); }, null, 26),
  );
  // the last weapon page may hold fewer than 7: hide the empty slots
  const weaponFull = weaponRow.slice(), weaponBtns = weaponRow;
  function trimWeapons() {
    weaponBtns.length = 0;
    for (const x of weaponFull) if (!(typeof x.label === 'function' && x.label() === '')) weaponBtns.push(x);
    refresh();
  }

  const L = 90, R = 670, BW = 540, wy = (i) => 190 + i * 92;
  const worldRow = [
    b(L, wy(0), BW, 74, () => `Blackout: ${onOff(S.blackout)}`, toggle('blackout', 'setBlackout', 'Blackout'), () => S.blackout, 28),
    b(R, wy(0), BW, 74, () => `Flashlight: ${onOff(S.flashlight)}`, toggle('flashlight', 'setFlashlight', 'Flashlight'), () => S.flashlight, 28),
    b(L, wy(1), BW, 74, () => `Shadows: ${onOff(S.shadows)}`, toggle('shadows', 'setShadows', 'Shadows'), () => S.shadows, 28),
    b(R, wy(1), BW, 74, () => `Performance HUD: ${onOff(S.perfHud)}`, toggle('perfHud', 'setPerfHud', 'Performance HUD'), () => S.perfHud, 28),
    b(L, wy(2), BW, 74, () => `Quality: ${S.quality}`, () => { const r = call('cycleQuality', [], 'Quality tier changed'); if (typeof r === 'string' && r) { S.quality = r; status = `Quality tier: ${r}`; } }, null, 28),
    b(R, wy(2), BW, 74, () => `Hit-zone capsules: ${onOff(S.hitZones)}`, toggle('hitZones', 'setHitZones', 'Hit-zone capsules'), () => S.hitZones, 28),
    b(L, wy(3), BW, 74, () => `Room planes: ${onOff(S.roomDebug)}`, toggle('roomDebug', 'setRoomDebug', 'Room planes and openings'), () => S.roomDebug, 28),
    b(R, wy(3), BW, 74, () => `Time scale: ${S.timeScale === 1 ? '1×' : '0.25×'}`, () => { const want = S.timeScale === 1 ? 0.25 : 1, r = call('setTimeScale', [want], `Time scale ${want}×`); if (typeof r === 'number') S.timeScale = r; else if (statusOk) S.timeScale = want; }, () => S.timeScale !== 1, 28),
  ];

  const lists = { zombies: [...tabRow, ...zombieRow, backBtn], weapons: null, world: [...tabRow, ...worldRow, backBtn] };
  const weaponList = [];
  function buttons() {
    if (S.tab !== 'weapons') return lists[S.tab];
    weaponList.length = 0; for (const x of tabRow) weaponList.push(x); for (const x of weaponBtns) weaponList.push(x); weaponList.push(backBtn);
    return weaponList;
  }
  trimWeapons();

  // ---- drawing (static text only; UIPanel paints the buttons on top)
  function txt(c, s, x, y, font, color, align = 'left', maxW) { c.font = font; c.fillStyle = color; c.textAlign = align; c.textBaseline = 'middle'; if (maxW) c.fillText(s, x, y, maxW); else c.fillText(s, x, y); }
  function head(c, s, y, right) { txt(c, s, 60, y, '800 24px system-ui,sans-serif', T.heading); if (right) txt(c, right, 1240, y, '500 22px system-ui,sans-serif', T.muted, 'right'); }
  function draw(c) {
    txt(c, 'DEBUG / TEST GALLERY', 60, 50, '900 46px system-ui,sans-serif', T.accent);
    txt(c, S.round ? `round ${S.round} · quality ${S.quality}` : `quality ${S.quality}`, 1240, 50, '500 24px system-ui,sans-serif', T.muted, 'right');
    c.fillStyle = T.rule; c.fillRect(60, 160, 1180, 2);
    if (S.tab === 'zombies') {
      txt(c, 'Spawn mode', 840, 192, '600 22px system-ui,sans-serif', T.muted, 'right');
      head(c, `VISUAL VARIANT · ${SPAWN_DISTANCE} m IN FRONT`, 192);
      head(c, 'GAMEPLAY TYPE', 328); head(c, 'HORDE', 452, 'cut / behead act on the nearest zombie');
      head(c, 'ROUND & TIME', 576, `current round ${S.round || '—'}`);
    } else if (S.tab === 'weapons') {
      txt(c, `Page ${S.wpage + 1} / ${pages}`, 1050, 336, '700 28px system-ui,sans-serif', T.bright, 'center');
      txt(c, `${weapons.length} weapons · ${WEAPONS_PER_PAGE} per page`, 1050, 650, '500 22px system-ui,sans-serif', T.muted, 'center');
      txt(c, 'A 4th gun replaces the one in that hand.', 1050, 682, '500 20px system-ui,sans-serif', T.muted, 'center');
    } else {
      txt(c, 'Blackout, shadows and time are session overrides; flashlight, perf HUD and quality are saved settings.', W / 2, 590, '500 24px system-ui,sans-serif', T.body, 'center', W - 120);
      txt(c, 'Hit zones and room planes are debug draws. Render scale applies on the next session.', W / 2, 628, '500 22px system-ui,sans-serif', T.muted, 'center', W - 120);
    }
    c.fillStyle = statusOk ? T.ok : T.warn; c.beginPath(); c.arc(356, H - 63, 7, 0, 7); c.fill();
    txt(c, status, 374, H - 62, '500 24px system-ui,sans-serif', statusOk ? T.body : T.warn, 'left', W - 434);
  }

  function onShow() {
    shown = true;
    if (typeof actions.state === 'function') {
      let s = null; try { s = actions.state(); } catch (e) { status = `state failed: ${e && e.message ? e.message : e}`; statusOk = false; }
      if (s) for (const k of ['round', 'ragdollOnKill', 'infiniteAmmo', 'god', 'blackout', 'flashlight', 'shadows', 'perfHud', 'quality', 'hitZones', 'roomDebug', 'timeScale']) if (s[k] !== undefined) S[k] = s[k];
    }
    S.pendingRound = Math.max(1, S.round | 0);
    refresh();
  }
  function onHide() { shown = false; }

  return { draw, buttons, onShow, onHide, setTab, get tab() { return S.tab; }, get state() { return S; }, get status() { return status; } };
}
