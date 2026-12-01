// Weapon handling for Breach Night — per-hand weapon pose solver: 6-DOF recoil springs, weight/lag, two-hand aim,
// shoulder detection and haptic patterns. PURE: no three.js, no DOM, no allocation per frame (module scratch only),
// unit-tested in Node (test/handling.test.mjs). Tunables live in data/handling.js.
//
// Conventions: world space is the XR reference space; quaternions are [x, y, z, w]; gun-local space is the controller
// TARGET-RAY space (+X right, +Y up, +Z back, barrel along -Z), so the integrator can keep guns parented to the ray.
// RECOIL MOVES THE GUN, NEVER THE CAMERA: everything here offsets the gun and the muzzle derived from it.
//
// API
//   paramsFor(idOrWeapon) -> resolved params (cached; angles in radians). rebuildParams() after editing the data.
//   setGeometry(params, support, stock) aligns the fore-end / butt points with a built model's anchors (gun-local).
//   createHandling() -> state      one per hand. Fields the caller reads after step():
//     state.pos[3], state.quat[4]               gun world transform (recoil and lag included)
//     state.localPos[3], state.localQuat[4]     the same relative to the main controller ray pose (for a gun mesh
//                                               parented to the ray space: gun.position/quaternion.fromArray(...))
//     state.muzzlePos[3], muzzleDir[3], muzzleUp[3]   world muzzle (shots and effects come from here)
//     state.anchor[3]                           world point of the fore-end grab anchor (test the support hand on it)
//     state.anchorDist                          metres from input.supportPos to the anchor
//     state.canGrab                             anchorDist < params.handling.supportRadius (weapon has a fore-end)
//     state.stockEnd[3], state.shoulder[3]      world butt point and estimated shoulder pocket
//     state.shouldered, state.twoHanded (bools), state.two, state.sh (0..1 smoothed blends)
//     state.rec (Float64Array 6: kick, lift, side, pitch, yaw, roll), state.climb, state.drift (radians) — read only
//   createInput() -> input  reusable input record; fill it every frame:
//     input.params           paramsFor(weapon)
//     input.mainPos[3], input.mainQuat[4]   main controller target-ray pose (world)
//     input.supportPos[3]    support hand grip position (world); input.supportGrip = true while it holds the anchor
//                            (the caller decides: e.g. squeeze held and state.canGrab when the squeeze started)
//     input.headPos[3], input.headQuat[4]   viewer pose; input.left = main hand is the left hand
//     input.weight           'weighted' | 'direct' (settings.weight: direct = rigid 1:1, recoil only)
//   setMuzzle(state, u, v)   muzzle at u metres forward, v up in gun-local space (gfx gun.userData.muzzle)
//   reset(state)             snap to the hand on the next step and clear recoil (call on equip / weapon switch)
//   step(state, input, dt)   advance one frame (any dt; stable at 72/90/120 Hz and 50 ms frames)
//   fire(state, params, rng) add one shot's recoil impulse (rng: () => [0,1), default Math.random); call per shot
//   hapticFor(weapon, event, amount = 1, twoHanded = false) -> REUSED { main: {strength, ms}, support: {strength, ms} }
//     events: 'fire', 'fire_auto' (one pulse of the rolling buzz: re-issue per shot or every
//     HANDLING_GLOBAL.hapticAutoEvery s), 'dry_fire', 'melee' (amount = swing speed m/s), and every reload event
//     name from weapon/reload.js (soft ticks; parts locking home pulse harder). Copy the numbers out before the next
//     call. A zero strength means "no pulse".
import { HANDLING, HANDLING_CLASSES, HANDLING_GLOBAL as HG } from '../data/handling.js?v=3';

const DEG = Math.PI / 180, TAU = Math.PI * 2;

// ------------------------------------------------------------------------------------------------- params
function merge(dst, src) { // deep merge of plain objects; arrays and scalars replace
  for (const k in src) {
    const v = src[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) { if (!dst[k] || typeof dst[k] !== 'object' || Array.isArray(dst[k])) dst[k] = {}; merge(dst[k], v); }
    else dst[k] = Array.isArray(v) ? v.slice() : v;
  }
  return dst;
}
// Peak displacement of a damped spring hit by a unit velocity impulse (simulated once with the exact step).
function peakOfUnitImpulse(hz, zeta) {
  const w = TAU * hz, dt = 0.0005; coeffs(w, zeta, dt, _c4); let x = 0, v = 1, peak = 0;
  for (let i = 0; i < 4000; i++) { const nx = _c4[0] * x + _c4[1] * v, nv = _c4[2] * x + _c4[3] * v; x = nx; v = nv; if (x > peak) peak = x; else if (i > 10 && x < peak * 0.5) break; }
  return peak;
}
const _c4 = new Float64Array(4);
export function resolveRaw(id) { // merged plain data (degrees) for weapon id: class defaults + overrides
  const entry = HANDLING[id] || { class: 'pistol' }, cls = HANDLING_CLASSES[entry.class] || HANDLING_CLASSES.pistol;
  const out = merge({}, cls); for (const k in entry) if (k !== 'class') { const v = entry[k]; if (v && typeof v === 'object' && !Array.isArray(v)) merge(out[k] || (out[k] = {}), v); else out[k] = v; }
  out.class = entry.class; out.id = id; return out;
}
function resolve(id) {
  const raw = resolveRaw(id), r = raw.recoil, h = raw.handling;
  const p = {
    id, class: raw.class,
    recoil: {
      kick: r.kick, lift: r.lift, side: r.side, rise: r.rise * DEG, yaw: r.yaw * DEG, roll: r.roll * DEG,
      transHz: r.transHz, transZeta: r.transZeta, rotHz: r.rotHz, rotZeta: r.rotZeta,
      yawBias: r.yawBias, spread: r.spread, riseSpread: r.riseSpread, wave: r.wave, waveRate: r.waveRate,
      climb: r.climb * DEG, drift: r.drift * DEG, climbMax: r.climbMax * DEG, buildup: r.buildup, buildupMax: r.buildupMax,
      recoveryDelay: r.recoveryDelay, recovery: Math.max(0.01, r.recovery),
      kTrans: 1 / peakOfUnitImpulse(r.transHz, r.transZeta), kRot: 1 / peakOfUnitImpulse(r.rotHz, r.rotZeta),
    },
    handling: Object.assign({}, h, { grip: new Float64Array(h.grip), support: new Float64Array(h.support), stock: new Float64Array(h.stock) }),
    haptic: raw.haptic, reload: raw.reload,
    posHz: Math.max(HG.minHz, HG.posHzAt1kg / Math.sqrt(Math.max(0.1, h.mass))) * h.lagPos,
    rotHz: Math.max(HG.minHz, HG.rotHzAt1kg / Math.sqrt(Math.max(0.1, h.mass))) * h.lagRot,
    hasStock: h.stockLength > 0, supportDir: new Float64Array(3),
  };
  const sd = p.supportDir; sd[0] = h.support[0] - h.grip[0]; sd[1] = h.support[1] - h.grip[1]; sd[2] = h.support[2] - h.grip[2];
  const l = Math.hypot(sd[0], sd[1], sd[2]); if (l > 1e-6) { sd[0] /= l; sd[1] /= l; sd[2] /= l; } else { sd[0] = 0; sd[1] = 0; sd[2] = -1; }
  return p;
}
const CACHE = new Map();
export function rebuildParams() { CACHE.clear(); for (const id in HANDLING) CACHE.set(id, resolve(id)); }
export function paramsFor(w) {
  const id = typeof w === 'string' ? w : w && w.id; let p = CACHE.get(id);
  if (!p) { p = resolve(id); CACHE.set(id, p); }
  return p;
}
rebuildParams();
// Align the solver with a built model: support (fore-end anchor) and stock (butt) as gun-local [x, y, z] from the model's
// anchors (null keeps the data value). The integrator calls this once per weapon after building its model so the hand
// that grabs the model's fore-end is exactly the point the two-hand aim steers toward. Returns p.
export function setGeometry(p, support, stock) {
  const h = p.handling;
  if (support) { h.support[0] = support[0]; h.support[1] = support[1]; h.support[2] = support[2]; }
  if (stock && h.stockLength > 0) { h.stock[0] = stock[0]; h.stock[1] = stock[1]; h.stock[2] = stock[2]; }
  const sd = p.supportDir; sd[0] = h.support[0] - h.grip[0]; sd[1] = h.support[1] - h.grip[1]; sd[2] = h.support[2] - h.grip[2];
  const l = Math.hypot(sd[0], sd[1], sd[2]); if (l > 1e-6) { sd[0] /= l; sd[1] /= l; sd[2] /= l; } else { sd[0] = 0; sd[1] = 0; sd[2] = -1; }
  return p;
}

// ------------------------------------------------------------------------------------------------- maths
// Exact one-step transition of x'' = -w^2 x - 2 zeta w x' over dt (unconditionally stable for any dt):
// x' = c[0] x + c[1] v;  v' = c[2] x + c[3] v.
function coeffs(w, z, dt, c) {
  if (w <= 0) { c[0] = 1; c[1] = dt; c[2] = 0; c[3] = 1; return c; }
  if (Math.abs(z - 1) < 1e-4) {
    const e = Math.exp(-w * dt); c[0] = e * (1 + w * dt); c[1] = e * dt; c[2] = -e * w * w * dt; c[3] = e * (1 - w * dt);
  } else if (z < 1) {
    const wd = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * dt), cs = Math.cos(wd * dt), sn = Math.sin(wd * dt);
    c[0] = e * (cs + (z * w / wd) * sn); c[1] = e * sn / wd; c[2] = -e * (w * w / wd) * sn; c[3] = e * (cs - (z * w / wd) * sn);
  } else {
    const s = Math.sqrt(z * z - 1), r1 = -w * (z - s), r2 = -w * (z + s), e1 = Math.exp(r1 * dt), e2 = Math.exp(r2 * dt), d = r1 - r2;
    c[0] = (-r2 * e1 + r1 * e2) / d; c[1] = (e1 - e2) / d; c[2] = r1 * r2 * (e2 - e1) / d; c[3] = (r1 * e1 - r2 * e2) / d;
  }
  return c;
}
function qmul(o, a, b) { // o = a * b (o may alias a or b)
  const ax = a[0], ay = a[1], az = a[2], aw = a[3], bx = b[0], by = b[1], bz = b[2], bw = b[3];
  o[0] = aw * bx + ax * bw + ay * bz - az * by; o[1] = aw * by - ax * bz + ay * bw + az * bx;
  o[2] = aw * bz + ax * by - ay * bx + az * bw; o[3] = aw * bw - ax * bx - ay * by - az * bz; return o;
}
function qconjInto(o, q) { o[0] = -q[0]; o[1] = -q[1]; o[2] = -q[2]; o[3] = q[3]; return o; }
function qrot(o, q, v) { // o = q * v (o may alias v)
  const x = v[0], y = v[1], z = v[2], qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  o[0] = x + qw * tx + qy * tz - qz * ty; o[1] = y + qw * ty + qz * tx - qx * tz; o[2] = z + qw * tz + qx * ty - qy * tx; return o;
}
function qnorm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l; return q; }
function qlog(o, q) { // rotation vector (axis * angle) of q, shortest way round
  let x = q[0], y = q[1], z = q[2], w = q[3]; if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z); if (s < 1e-9) { o[0] = 2 * x; o[1] = 2 * y; o[2] = 2 * z; return o; }
  const k = 2 * Math.atan2(s, w) / s; o[0] = x * k; o[1] = y * k; o[2] = z * k; return o;
}
function qexp(o, v) {
  const a = Math.hypot(v[0], v[1], v[2]); if (a < 1e-9) { o[0] = v[0] * 0.5; o[1] = v[1] * 0.5; o[2] = v[2] * 0.5; o[3] = 1; return qnorm(o); }
  const s = Math.sin(a / 2) / a; o[0] = v[0] * s; o[1] = v[1] * s; o[2] = v[2] * s; o[3] = Math.cos(a / 2); return o;
}
function qnlerp(o, a, b, t) { // o may alias a
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3], s = d < 0 ? -t : t, u = 1 - t;
  o[0] = a[0] * u + b[0] * s; o[1] = a[1] * u + b[1] * s; o[2] = a[2] * u + b[2] * s; o[3] = a[3] * u + b[3] * s; return qnorm(o);
}
function qfromTo(o, a, b) { // shortest arc taking unit a onto unit b
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (d < -0.999999) { // opposite: any perpendicular axis
    let x = 0, y = -a[2], z = a[1]; if (Math.abs(a[0]) > 0.9) { x = a[2]; y = 0; z = -a[0]; }
    o[0] = x; o[1] = y; o[2] = z; o[3] = 0; return qnorm(o);
  }
  o[0] = a[1] * b[2] - a[2] * b[1]; o[1] = a[2] * b[0] - a[0] * b[2]; o[2] = a[0] * b[1] - a[1] * b[0]; o[3] = 1 + d; return qnorm(o);
}
function set3(o, x, y, z) { o[0] = x; o[1] = y; o[2] = z; return o; }
function copy3(o, a) { o[0] = a[0]; o[1] = a[1]; o[2] = a[2]; return o; }
function copy4(o, a) { o[0] = a[0]; o[1] = a[1]; o[2] = a[2]; o[3] = a[3]; return o; }
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// module scratch (never shared with other modules)
const F = () => new Float64Array(3), Q = () => new Float64Array([0, 0, 0, 1]);
const _gm = F(), _t = F(), _u = F(), _x = F(), _v = F(), _vt = F(), _dl = F(), _dw = F(), _rp = F(), _tr = F(), _p0 = F();
const _qd = Q(), _qt = Q(), _qa = Q(), _qb = Q(), _qr = Q(), _qi = Q();
const _ct = new Float64Array(4), _cr = new Float64Array(4), _cp = new Float64Array(4), _cq = new Float64Array(4);
const FWD = new Float64Array([0, 0, -1]), UP = new Float64Array([0, 1, 0]);

// ------------------------------------------------------------------------------------------------- state
export function createHandling() {
  return {
    pos: F(), quat: Q(), localPos: F(), localQuat: Q(), muzzlePos: F(), muzzleDir: new Float64Array([0, 0, -1]), muzzleUp: new Float64Array([0, 1, 0]),
    anchor: F(), anchorDist: Infinity, canGrab: false, stockEnd: F(), shoulder: F(),
    shouldered: false, twoHanded: false, two: 0, sh: 0, left: false,
    rec: new Float64Array(6), recV: new Float64Array(6), climb: 0, drift: 0, sinceShot: 1e9, burst: 0, shots: 0,
    muzzleLocal: new Float64Array([0, 0.03, -0.2]),
    // carried (lagging) pose: grip point world position + orientation, their velocities, previous target
    gripC: F(), velC: F(), quatC: Q(), angC: F(), prevGrip: F(), prevQuat: Q(), quatF: Q(), init: false,
  };
}
export function createInput() {
  return { params: null, mainPos: F(), mainQuat: Q(), supportPos: F(), supportGrip: false, headPos: new Float64Array([0, 1.6, 0]), headQuat: Q(), left: false, weight: 'weighted' };
}
export function setMuzzle(s, u, v) { set3(s.muzzleLocal, 0, v, -u); }
export function reset(s) {
  s.init = false; s.rec.fill(0); s.recV.fill(0); s.climb = 0; s.drift = 0; s.sinceShot = 1e9; s.burst = 0;
  s.two = 0; s.sh = 0; s.shouldered = false; s.twoHanded = false; s.velC.fill(0); s.angC.fill(0);
}

// ------------------------------------------------------------------------------------------------- step
export function step(s, inp, dt) {
  const p = inp.params; if (!p || !(dt > 0)) return s;
  const h = p.handling, rc = p.recoil, direct = inp.weight === 'direct';
  const snap = !s.init || dt > HG.maxStepDt; if (dt > HG.maxStepDt) dt = HG.maxStepDt;
  const Pm = inp.mainPos, Qm = inp.mainQuat; s.left = !!inp.left;

  // main grip in world, fore-end anchor (with the hand's orientation), support distance
  qrot(_gm, Qm, h.grip); _gm[0] += Pm[0]; _gm[1] += Pm[1]; _gm[2] += Pm[2];
  qrot(s.anchor, Qm, h.support); s.anchor[0] += Pm[0]; s.anchor[1] += Pm[1]; s.anchor[2] += Pm[2];
  s.anchorDist = Math.hypot(inp.supportPos[0] - s.anchor[0], inp.supportPos[1] - s.anchor[1], inp.supportPos[2] - s.anchor[2]);
  s.canGrab = h.supportRadius > 0 && s.anchorDist < h.supportRadius;
  s.twoHanded = !!inp.supportGrip && h.supportRadius > 0;

  // smoothed hold blends
  const kb = snap ? 1 : 1 - Math.exp(-dt / HG.blendTau);
  s.two += ((s.twoHanded ? 1 : 0) - s.two) * kb;

  // target orientation: the hand, steered toward main grip -> support grip when two-handed
  copy4(_qt, Qm);
  if (s.twoHanded && h.twoHandAim > 0) {
    set3(_dw, inp.supportPos[0] - _gm[0], inp.supportPos[1] - _gm[1], inp.supportPos[2] - _gm[2]);
    const l = Math.hypot(_dw[0], _dw[1], _dw[2]);
    if (l > 0.08) {
      _dw[0] /= l; _dw[1] /= l; _dw[2] /= l; qrot(_dl, Qm, p.supportDir);
      qfromTo(_qd, _dl, _dw); qmul(_qa, _qd, Qm); qnlerp(_qt, Qm, _qa, clamp(h.twoHandAim * s.two, 0, 1));
    }
  }
  // two-hand stabiliser: low-pass on the target rotation (weighted mode only)
  const tau = direct ? 0 : HG.twoHandSmooth * s.two;
  if (snap || tau <= 1e-4) copy4(s.quatF, _qt); else qnlerp(s.quatF, s.quatF, _qt, 1 - Math.exp(-dt / tau));
  const Qt = s.quatF;

  // shoulder: butt point of the target pose against a pocket estimated from the head (yaw only)
  if (p.hasStock) {
    set3(_t, h.stock[0] - h.grip[0], h.stock[1] - h.grip[1], h.stock[2] - h.grip[2]); qrot(_t, Qt, _t);
    set3(s.stockEnd, _gm[0] + _t[0], _gm[1] + _t[1], _gm[2] + _t[2]);
    qrot(_u, inp.headQuat, FWD); let fx = _u[0], fz = _u[2]; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const side = inp.left ? -1 : 1, rx = -fz, rz = fx; // right of the flattened gaze
    const H = inp.headPos;
    set3(s.shoulder, H[0] + rx * side * HG.shoulderSide + fx * HG.shoulderFwd, H[1] - HG.shoulderDrop, H[2] + rz * side * HG.shoulderSide + fz * HG.shoulderFwd);
    const d = Math.hypot(s.stockEnd[0] - s.shoulder[0], s.stockEnd[1] - s.shoulder[1], s.stockEnd[2] - s.shoulder[2]);
    s.shouldered = s.shouldered ? d < HG.shoulderExit : d < HG.shoulderEnter;
  } else { s.shouldered = false; copy3(s.stockEnd, _gm); s.shoulder.fill(0); }
  s.sh += ((s.shouldered ? 1 : 0) - s.sh) * kb;

  // weight: the carried grip point and orientation chase the target with critically damped springs (exact step)
  if (snap || direct) {
    copy3(s.gripC, _gm); s.velC.fill(0); copy4(s.quatC, Qt); s.angC.fill(0);
  } else {
    const stiff = lerp(1, HG.twoHandStiff, s.two) * lerp(1, HG.shoulderStiff, s.sh);
    // position
    set3(_vt, (_gm[0] - s.prevGrip[0]) / dt, (_gm[1] - s.prevGrip[1]) / dt, (_gm[2] - s.prevGrip[2]) / dt);
    coeffs(TAU * p.posHz * stiff, HG.lagZeta, dt, _cp);
    for (let i = 0; i < 3; i++) { const x = s.gripC[i] - _gm[i], v = s.velC[i] - _vt[i]; _x[i] = _cp[0] * x + _cp[1] * v; _v[i] = _cp[2] * x + _cp[3] * v; }
    limit(_x, _v, HG.maxLagPos);
    for (let i = 0; i < 3; i++) { s.gripC[i] = _gm[i] + _x[i]; s.velC[i] = _v[i] + _vt[i]; }
    // rotation (rotation vectors in world space; the carried pose rotates about the grip point)
    qconjInto(_qi, s.prevQuat); qmul(_qb, Qt, _qi); qlog(_vt, _qb); _vt[0] /= dt; _vt[1] /= dt; _vt[2] /= dt;
    qconjInto(_qi, Qt); qmul(_qb, s.quatC, _qi); qlog(_t, _qb);
    coeffs(TAU * p.rotHz * stiff, HG.lagZeta, dt, _cq);
    for (let i = 0; i < 3; i++) { const x = _t[i], v = s.angC[i] - _vt[i]; _x[i] = _cq[0] * x + _cq[1] * v; _v[i] = _cq[2] * x + _cq[3] * v; }
    limit(_x, _v, HG.maxLagRot * DEG);
    qexp(_qb, _x); qmul(s.quatC, _qb, Qt); qnorm(s.quatC);
    for (let i = 0; i < 3; i++) s.angC[i] = _v[i] + _vt[i];
  }
  copy3(s.prevGrip, _gm); copy4(s.prevQuat, Qt); s.init = true;

  // recoil springs (6 channels) + slow climb/drift channel
  coeffs(TAU * rc.transHz, rc.transZeta, dt, _ct); coeffs(TAU * rc.rotHz, rc.rotZeta, dt, _cr);
  const R = s.rec, V = s.recV;
  for (let i = 0; i < 6; i++) { const c = i < 3 ? _ct : _cr, x = R[i], v = V[i]; R[i] = c[0] * x + c[1] * v; V[i] = c[2] * x + c[3] * v; }
  s.sinceShot += dt;
  if (s.sinceShot > rc.recoveryDelay) { const k = Math.exp(-dt / rc.recovery); s.climb *= k; s.drift *= k; }
  if (s.sinceShot > rc.recoveryDelay + rc.recovery) s.burst = 0;
  R[0] = clamp(R[0], -HG.maxKick, HG.maxKick); R[1] = clamp(R[1], -HG.maxKick, HG.maxKick); R[2] = clamp(R[2], -HG.maxKick, HG.maxKick);
  R[5] = clamp(R[5], -HG.maxRoll * DEG, HG.maxRoll * DEG);
  const pitch = clamp(R[3] + s.climb, -HG.maxRise * DEG, HG.maxRise * DEG), yaw = clamp(R[4] + s.drift, -HG.maxYaw * DEG, HG.maxYaw * DEG);

  // compose: carried pose, then recoil about the grip (or the butt when shouldered)
  const mir = s.left ? -1 : 1;
  eulerYXZ(_qr, pitch, -yaw * mir, -R[5] * mir);
  const sw = p.hasStock ? s.sh : 0;
  set3(_rp, lerp(h.grip[0], h.stock[0], sw), lerp(h.grip[1], h.stock[1], sw), lerp(h.grip[2], h.stock[2], sw));
  set3(_tr, R[2] * mir, R[1], R[0]);
  qrot(_t, _qr, _rp); set3(_t, _rp[0] - _t[0] + _tr[0], _rp[1] - _t[1] + _tr[1], _rp[2] - _t[2] + _tr[2]); qrot(_t, s.quatC, _t);
  qrot(_p0, s.quatC, h.grip); // ray origin of the carried pose = grip - quatC * grip
  set3(s.pos, s.gripC[0] - _p0[0] + _t[0], s.gripC[1] - _p0[1] + _t[1], s.gripC[2] - _p0[2] + _t[2]);
  qmul(s.quat, s.quatC, _qr); qnorm(s.quat);

  // muzzle and the transform relative to the main ray pose
  qrot(s.muzzlePos, s.quat, s.muzzleLocal); s.muzzlePos[0] += s.pos[0]; s.muzzlePos[1] += s.pos[1]; s.muzzlePos[2] += s.pos[2];
  qrot(s.muzzleDir, s.quat, FWD); qrot(s.muzzleUp, s.quat, UP);
  qconjInto(_qi, Qm); set3(_t, s.pos[0] - Pm[0], s.pos[1] - Pm[1], s.pos[2] - Pm[2]); qrot(s.localPos, _qi, _t); qmul(s.localQuat, _qi, s.quat); qnorm(s.localQuat);
  return s;
}
function limit(x, v, max) { // clamp |x| to max and remove the outward part of v when clamped
  const l = Math.hypot(x[0], x[1], x[2]); if (l <= max) return;
  const k = max / l; x[0] *= k; x[1] *= k; x[2] *= k;
  const nx = x[0] / max, ny = x[1] / max, nz = x[2] / max, out = v[0] * nx + v[1] * ny + v[2] * nz;
  if (out > 0) { v[0] -= out * nx; v[1] -= out * ny; v[2] -= out * nz; }
}
function eulerYXZ(o, pitch, yaw, roll) { // o = Ry(yaw) * Rx(pitch) * Rz(roll)
  const cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cz = Math.cos(roll / 2), sz = Math.sin(roll / 2);
  o[0] = sx * cy * cz + cx * sy * sz; o[1] = cx * sy * cz - sx * cy * sz; o[2] = cx * cy * sz - sx * sy * cz; o[3] = cx * cy * cz + sx * sy * sz; return o;
}

// ------------------------------------------------------------------------------------------------- fire
// Hold multiplier on rise/yaw/roll/climb: the data numbers are one-handed; two hands and the shoulder reduce them.
export function holdMultiplier(s, p) { return lerp(1, p.handling.twoHandBonus, s.two) * lerp(1, p.handling.shoulderBonus, s.sh); }
export function fire(s, p, rng = Math.random) {
  const rc = p.recoil, m = holdMultiplier(s, p);
  const km = Math.sqrt(lerp(1, p.handling.twoHandBonus, s.two)) * Math.pow(lerp(1, p.handling.shoulderBonus, s.sh), HG.kickShoulderPow);
  const n = s.burst; s.burst++; s.shots++;
  const b = 1 + rc.buildup * Math.min(n, rc.buildupMax);
  const r1 = rng() * 2 - 1, r2 = rng() * 2 - 1, r3 = rng() * 2 - 1, r4 = rng() * 2 - 1;
  const yawShare = rc.yawBias + rc.spread * r2 + rc.wave * Math.sin(n * rc.waveRate);
  const V = s.recV, kt = rc.kTrans, kr = rc.kRot;
  V[0] += rc.kick * (1 + 0.12 * r4) * km * kt;
  V[1] += rc.lift * Math.sqrt(m) * kt;
  V[2] += rc.side * (rc.yawBias + rc.spread * r3) * m * kt;
  V[3] += rc.rise * (1 + rc.riseSpread * r1) * b * m * kr;
  V[4] += rc.yaw * yawShare * b * m * kr;
  V[5] += rc.roll * ((rc.yawBias >= 0 ? 0.6 : -0.6) + rc.spread * r3) * m * kr;
  s.climb = Math.min(rc.climbMax, s.climb + rc.climb * b * m);
  s.drift = clamp(s.drift + rc.drift * (rc.yawBias >= 0 ? 1 : -1) * (1 + 0.25 * r2) * m, -rc.climbMax, rc.climbMax);
  s.sinceShot = 0;
  return s;
}

// ------------------------------------------------------------------------------------------------- haptics
const HAP = { main: { strength: 0, ms: 0 }, support: { strength: 0, ms: 0 } };
const SEAT = new Set(['mag_in', 'cell_in', 'box_in', 'cylinder_close', 'break_close', 'slide_release', 'slide_forward', 'pump_forward', 'bolt_seat', 'bolt_forward', 'lid_close', 'speedloader', 'charged']);
const SUPPORT_STEP = new Set(['mag_in', 'mag_grab', 'cell_in', 'box_in', 'box_out', 'shell_in', 'bolt_in', 'speedloader', 'pump_back', 'pump_forward', 'slide_back', 'cock', 'bolt_back', 'eject', 'cylinder_close', 'break_close', 'lid_open', 'lid_close']);
export function hapticFor(w, event, amount = 1, twoHanded = false) {
  const hp = paramsFor(w).haptic, M = HAP.main, S = HAP.support; M.strength = 0; M.ms = 0; S.strength = 0; S.ms = 0;
  let a = null, sup = 0;
  if (event === 'fire') { a = hp.fire; sup = twoHanded ? hp.support : 0; }
  else if (event === 'fire_auto') { a = hp.auto; sup = twoHanded ? hp.support : 0; }
  else if (event === 'dry_fire') a = hp.dry;
  else if (event === 'melee') {
    a = hp.melee; if (!a || !a[0]) return HAP;
    M.strength = clamp(a[0] * clamp(amount / 3, 0.35, 1.4), 0, 1); M.ms = Math.round(a[1] * clamp(0.6 + amount / 7.5, 0.6, 1.3)); return HAP;
  } else { a = SEAT.has(event) ? hp.seat : hp.step; sup = SUPPORT_STEP.has(event) ? 0.8 : 0; }
  if (!a) return HAP;
  M.strength = clamp(a[0] * amount, 0, 1); M.ms = a[1];
  if (sup > 0) { S.strength = clamp(a[0] * amount * sup, 0, 1); S.ms = a[1]; }
  return HAP;
}
