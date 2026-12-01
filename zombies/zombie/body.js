// body.js — procedural smooth-skinned zombie body, gear and gibs for the GPU horde renderer (zombie/horde.js).
//
// Everything is generated at load time (a few tens of ms) from signed-distance anatomy: each body part is a closed
// "lathe" of rings whose vertices are found by casting rays from the part's axis onto an SDF made of smooth-blended
// ellipsoids / round cones / round boxes. The torso, crotch, legs, neck and head are one welded surface (the legs hang
// off a split torso ring, the head is zipped onto the neck); arms+hands are one welded tube each whose shoulder end
// is buried in the torso's shoulder mass, and the thumbs, shoes, eyes and teeth are small closed parts.
// Nothing here runs per frame except shapeSkinMatrices() (allocation-free).
//
// API
//   buildBody({ lod = 0, height = 1.78 } = {}) -> THREE.BufferGeometry (cached per lod/height; do not mutate)
//       attributes: position, normal, uv, skinIndex (Uint16 x4), skinWeight (x4, sums to 1), region (float), index Uint16
//       userData: { lod, triangles, vertices, landmarks: { mouth, eyeL, eyeR, chest, ... } (bind space) }
//       region (see HORDE_REGION): integer part = 0 skin, 1 shirt, 2 trousers, 3 shoes, 4 plain, 5 eyes;
//         fractional part (0..0.95) is a per-vertex parameter the skin shader reads: skin -> hair coverage potential,
//         shirt/trousers -> tear priority (higher tears first), shoes -> sole/wear, plain -> palette position
//         (0 teeth/bone .. 0.35 raw meat .. 0.6 gums .. 0.95 dark cavity). Tint borders are split vertices.
//       normal LENGTH carries baked ambient occlusion (0.2..1): horde.js reads length(normal) before normalising.
//       Do not call computeVertexNormals() on these geometries.
//       UVs are in "detail tiles" (1 unit = BODY_BUILD.tile metres), seamless around each part (integer repeats).
//   GEAR_NAMES = ['hardHat', 'helmet', 'hiVis', 'plateCarrier', 'backpack', 'toolBelt']
//   buildGear(name, { height }) -> BufferGeometry with the same attributes (normal length 1). Hats/helmet/backpack are
//       rigid on one bone (head / chest); vest, carrier and belt carry torso-blended weights so they bend with the spine.
//       Regions: 1 = main colour (layer clothA), 2 = secondary colour (layer clothB), 4 = plain (buckles, straps).
//       userData: { name, bone (main bone), cloth (true: woven material, false: hard shell), doubleSided }
//   GIB = { FOREARM_L: 0, FOREARM_R: 1, LOWER_LEG_L: 2, LOWER_LEG_R: 3, SKULL_A: 4, SKULL_B: 5, SKULL_C: 6, MEAT: 7 }
//       (bone index in the gib geometry; limb gibs exist per side because mirroring a transform would flip the winding)
//   GIB_INFO[type] = { name, sourceBone, center: [x,y,z], radius }   bind-space centroid / bounding radius
//   buildGibs({ height }) -> BufferGeometry: every gib type in one geometry, each rigidly weighted to its own bone
//       (8 bones, userData.types = 8). Authored in the BODY's bind space, so the initial transform of a gib is simply the zombie's skin
//       matrix of GIB_INFO[type].sourceBone at the moment it is severed (see HordeGibs in horde.js).
//       Cut ends are capped with raw meat (plain 0.35) around a bone stub (plain 0.05).
//   rollAppearance(variantName, rand, out?) -> { variant, skin[3], clothA[3], clothB[3], decay, blood, eyeGlow, eye,
//       height, shape, gear: { name: [r,g,b] tint }, missing: [bone indices to scale to 0] }   rand() -> [0,1)
//   makeShape(shapeDesc, height?) -> Float32Array(18*16) bind-space per-bone girth matrices (spawn time)
//   shapeSkinMatrices(mats, offset, shapeMats)   post-multiplies 18 skin matrices in place (per frame, no allocation):
//       call after skeleton.skin()/solvePose() and before horde.setBoneMatrices(). Girth scales act about each
//       bone's joint in its own frame (x/z across the bone, y along it) and blend smoothly across joints.
//
// Tunables: zombies/data/variants.js (BODY_BUILD resolutions / cloth offsets / sleeve length; VARIANTS for looks).
import * as THREE from 'three';
import { createRig, NB } from './skeleton.js?v=3';
import { BODY_BUILD, VARIANTS, SKIN_TONES } from '../data/variants.js?v=3';

export const REGION = { SKIN: 0, SHIRT: 1, TROUSERS: 2, SHOES: 3, PLAIN: 4, EYES: 5 };
const B = { HIPS: 0, SPINE: 1, CHEST: 2, NECK: 3, HEAD: 4, JAW: 5, UA_L: 6, FA_L: 7, HAND_L: 8, UA_R: 9, FA_R: 10, HAND_R: 11, TH_L: 12, SH_L: 13, FOOT_L: 14, TH_R: 15, SH_R: 16, FOOT_R: 17 };
const D2R = Math.PI / 180;

// ---------------------------------------------------------------------------------------------------- small maths
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const v3 = (x, y, z) => [x, y, z];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.sqrt(dot(a, a));
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
// deterministic value noise (load time only)
function hash3(x, y, z) { let h = (x * 374761393 + y * 668265263 + z * 1274126177) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z); let fx = x - xi, fy = y - yi, fz = z - zi;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const c = (i, j, k) => hash3(xi + i, yi + j, zi + k);
  return lerp(lerp(lerp(c(0, 0, 0), c(1, 0, 0), fx), lerp(c(0, 1, 0), c(1, 1, 0), fx), fy), lerp(lerp(c(0, 0, 1), c(1, 0, 1), fx), lerp(c(0, 1, 1), c(1, 1, 1), fx), fy), fz);
}

// ---------------------------------------------------------------------------------------------------- SDF primitives
// All return (x, y, z) => signed distance (approximate for ellipsoids; ray casting is robust to that).
function E(c, r) { // axis-aligned ellipsoid
  const [cx, cy, cz] = c, [rx, ry, rz] = r;
  return (x, y, z) => { const a = (x - cx) / rx, b = (y - cy) / ry, d = (z - cz) / rz, k0 = Math.sqrt(a * a + b * b + d * d), k1 = Math.sqrt(a * a / (rx * rx) + b * b / (ry * ry) + d * d / (rz * rz)); return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1; };
}
function OE(c, u, v, w, r) { // oriented ellipsoid (u, v, w orthonormal)
  const [cx, cy, cz] = c, [rx, ry, rz] = r;
  return (x, y, z) => { const px = x - cx, py = y - cy, pz = z - cz; const a = (px * u[0] + py * u[1] + pz * u[2]) / rx, b = (px * v[0] + py * v[1] + pz * v[2]) / ry, d = (px * w[0] + py * w[1] + pz * w[2]) / rz; const k0 = Math.sqrt(a * a + b * b + d * d), k1 = Math.sqrt(a * a / (rx * rx) + b * b / (ry * ry) + d * d / (rz * rz)); return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1; };
}
function RC(a, b, r1, r2) { // round cone (iq)
  const ba = sub(b, a), l2 = dot(ba, ba), rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2;
  return (x, y, z) => {
    const pa0 = x - a[0], pa1 = y - a[1], pa2 = z - a[2], yy = pa0 * ba[0] + pa1 * ba[1] + pa2 * ba[2], zz = yy - l2;
    const q0 = pa0 * l2 - ba[0] * yy, q1 = pa1 * l2 - ba[1] * yy, q2 = pa2 * l2 - ba[2] * yy, x2 = q0 * q0 + q1 * q1 + q2 * q2, y2 = yy * yy * l2, z2 = zz * zz * l2, k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1;
  };
}
function RB(c, u, v, w, h, r) { // round box in frame (u, v, w), half extents h, rounding r
  return (x, y, z) => {
    const px = x - c[0], py = y - c[1], pz = z - c[2];
    const qx = Math.abs(px * u[0] + py * u[1] + pz * u[2]) - h[0] + r, qy = Math.abs(px * v[0] + py * v[1] + pz * v[2]) - h[1] + r, qz = Math.abs(px * w[0] + py * w[1] + pz * w[2]) - h[2] + r;
    const ox = Math.max(qx, 0), oy = Math.max(qy, 0), oz = Math.max(qz, 0);
    return Math.sqrt(ox * ox + oy * oy + oz * oz) + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
}
const smin = (a, b, k) => { if (k <= 0) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const smax = (a, b, k) => -smin(-a, -b, k);
// sdf list: [[fn, k, 'sub'?], ...]; the first entry is the base
function SDF(list) {
  const n = list.length;
  return (x, y, z) => {
    let d = list[0][0](x, y, z);
    for (let i = 1; i < n; i++) { const e = list[i], v = e[0](x, y, z); d = e[2] ? smax(d, -v, e[1]) : smin(d, v, e[1]); }
    return d;
  };
}
const UNION = (fs) => (x, y, z) => { let d = Infinity; for (const f of fs) { const v = f(x, y, z); if (v < d) d = v; } return d; };

// Outermost surface crossing on the ray o + d t, t in (0, tMax]: march in from tMax (outside) towards o.
function hit(f, o, d, tMax) {
  let t = tMax, v = f(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t), g = 0;
  while (v < 0 && g++ < 6) { t *= 1.6; v = f(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t); }
  let tp = t;
  for (let i = 0; i < 400 && t > 0; i++) {
    if (v < 0) {
      let lo = t, hi = tp;
      for (let k = 0; k < 18; k++) { const m = (lo + hi) * 0.5; if (f(o[0] + d[0] * m, o[1] + d[1] * m, o[2] + d[2] * m) < 0) lo = m; else hi = m; }
      const r = (lo + hi) * 0.5; return [o[0] + d[0] * r, o[1] + d[1] * r, o[2] + d[2] * r];
    }
    tp = t; t -= Math.max(v * 0.6, 0.0006); v = f(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t);
  }
  return [o[0] + d[0] * 0.002, o[1] + d[1] * 0.002, o[2] + d[2] * 0.002]; // pinched: collapse onto the axis
}
function grad(f, p, h = 0.0012) {
  const gx = f(p[0] + h, p[1], p[2]) - f(p[0] - h, p[1], p[2]), gy = f(p[0], p[1] + h, p[2]) - f(p[0], p[1] - h, p[2]), gz = f(p[0], p[1], p[2] + h) - f(p[0], p[1], p[2] - h);
  return norm([gx, gy, gz]);
}

// ---------------------------------------------------------------------------------------------------- mesh builder
class Mesh {
  constructor() { this.P = []; this.UV = []; this.weld = []; this.info = []; this.F = []; this.FR = []; }
  get nv() { return this.P.length / 3; }
  v(p, u, v, info, weldOf) { const i = this.nv; this.P.push(p[0], p[1], p[2]); this.UV.push(u, v); this.weld.push(weldOf === undefined ? i : this.weld[weldOf]); this.info.push(info); return i; }
  dup(i, u, v, info) { return this.v(this.p(i), u, v, info || this.info[i], i); }
  p(i) { return [this.P[i * 3], this.P[i * 3 + 1], this.P[i * 3 + 2]]; }
  // triangle oriented so that its normal points away from ref (or towards it with inward = true)
  tri(a, b, c, reg, ref, inward) {
    if (a === b || b === c || a === c) return;
    const pa = this.p(a), pb = this.p(b), pc = this.p(c), n = cross(sub(pb, pa), sub(pc, pa));
    if (ref) { const cen = mul(add(add(pa, pb), pc), 1 / 3), s = dot(n, sub(cen, ref)); if ((s < 0) !== !!inward) { const t = b; b = c; c = t; } }
    this.F.push(a, b, c); this.FR.push(reg);
  }
  quad(a, b, c, d, reg, ref, inward) { this.tri(a, b, c, reg, ref, inward); this.tri(a, c, d, reg, ref, inward); }
}
// connect two rings (index arrays incl. the seam duplicate at the end) of possibly different lengths by advancing on u
function zip(M, A, Bv, reg, refA, refB, inward) {
  const na = A.length - 1, nb = Bv.length - 1; let i = 0, j = 0;
  const ref = refB ? mul(add(refA, refB), 0.5) : refA;
  while (i < na || j < nb) {
    const ua = (i + 1) / na, ub = (j + 1) / nb;
    if (j >= nb || (i < na && ua <= ub)) { M.tri(A[i], A[i + 1], Bv[j], reg(A[i], A[i + 1], Bv[j]), ref, inward); i++; } else { M.tri(A[i], Bv[j + 1], Bv[j], reg(A[i], Bv[j + 1], Bv[j]), ref, inward); j++; }
  }
}

// ---------------------------------------------------------------------------------------------------- anatomy
// Canonical 1.78 m rig, model space: Y up, faces +Z, character's left = +X. Joints from skeleton.js createRig().
function anatomy(rig) {
  const J = (b) => [rig.rest[b * 3], rig.rest[b * 3 + 1], rig.rest[b * 3 + 2]];
  const tip = (k) => [rig.rest[(NB + k) * 3], rig.rest[(NB + k) * 3 + 1], rig.rest[(NB + k) * 3 + 2]];
  const A = { J, C: [0, 1.655, 0.012], mouth: [0, 1.604, 0.1] };
  // ---------- torso + neck (both sides)
  const T = [[E([0, 0.945, -0.005], [0.15, 0.105, 0.1]), 0]];
  for (const s of [1, -1]) {
    T.push([E([s * 0.062, 0.895, -0.052], [0.074, 0.085, 0.068]), 0.03]);
    T.push([RC([s * 0.092, 0.93, 0], [s * 0.097, 0.72, 0.01], 0.082, 0.07), 0.035]);
  }
  T.push([E([0, 1.08, 0.014], [0.128, 0.12, 0.098]), 0.07]);
  T.push([E([0, 1.272, -0.006], [0.146, 0.165, 0.1]), 0.07]);
  for (const s of [1, -1]) {
    T.push([E([s * 0.066, 1.318, 0.052], [0.068, 0.05, 0.04]), 0.03]);
    T.push([E([s * 0.104, 1.25, -0.03], [0.055, 0.12, 0.06]), 0.04]);
    T.push([E([s * 0.084, 1.352, -0.07], [0.055, 0.07, 0.03]), 0.03]);
    T.push([E([s * 0.165, 1.432, -0.008], [0.058, 0.05, 0.056]), 0.045]);
    T.push([RC([0, 1.495, -0.025], [s * 0.158, 1.446, -0.018], 0.044, 0.033), 0.03]);
    T.push([RC([s * 0.024, 1.447, 0.05], [s * 0.152, 1.466, 0.012], 0.011, 0.011), 0.014]);
  }
  const NECK = [RC([0, 1.38, -0.006], [0, 1.64, -0.02], 0.054, 0.049), 0.03];
  T.push(NECK);
  T.push([RC([0, 0.99, -0.104], [0, 1.4, -0.098], 0.012, 0.012), 0.02, 'sub']); // spine groove
  T.push([RC([0, 1.06, 0.115], [0, 1.2, 0.103], 0.006, 0.006), 0.02, 'sub']); // linea alba
  A.torso = SDF(T);
  // ---------- head
  const H = [[E([0, 1.7, -0.016], [0.071, 0.084, 0.096]), 0]]; // cranium
  H.push([E([0, 1.712, -0.045], [0.074, 0.07, 0.068]), 0.03]); // parietal / occiput fullness
  H.push([E([0, 1.7, 0.034], [0.06, 0.066, 0.056]), 0.03]); // forehead
  H.push([E([0, 1.645, 0.03], [0.057, 0.055, 0.06]), 0.03]); // mid-face mass
  H.push([RC([-0.044, 1.693, 0.083], [0.044, 1.693, 0.083], 0.012, 0.012), 0.016]); // brow ridge
  for (const s of [1, -1]) H.push([RC([s * 0.047, 1.656, 0.07], [s * 0.07, 1.66, 0.02], 0.012, 0.01), 0.014]); // cheekbones
  H.push([E([0, 1.622, 0.058], [0.036, 0.028, 0.042]), 0.02]); // maxilla
  H.push([E([0, 1.611, 0.094], [0.025, 0.01, 0.012]), 0.01]); // upper lip
  H.push([RC([0, 1.69, 0.09], [0, 1.652, 0.116], 0.0065, 0.0085), 0.006]); // nose bridge
  H.push([E([0, 1.648, 0.113], [0.0095, 0.009, 0.0095]), 0.005]); // nose tip
  for (const s of [1, -1]) H.push([E([s * 0.0125, 1.645, 0.101], [0.0095, 0.008, 0.009]), 0.005]); // alae
  H.push([E([0, 1.57, 0.083], [0.022, 0.018, 0.018]), 0.014]); // chin
  for (const s of [1, -1]) {
    H.push([RC([s * 0.016, 1.574, 0.08], [s * 0.058, 1.588, 0.004], 0.013, 0.014), 0.016]); // jaw body
    H.push([RC([s * 0.058, 1.588, 0.004], [s * 0.06, 1.635, -0.002], 0.012, 0.011), 0.016]); // ramus
    H.push([E([s * 0.075, 1.655, -0.006], [0.01, 0.028, 0.017]), 0.005]); // ear
  }
  H.push([E([0, 1.596, 0.088], [0.026, 0.011, 0.016]), 0.01]); // lower lip
  H.push(NECK);
  for (const s of [1, -1]) {
    H.push([E([s * 0.032, 1.67, 0.097], [0.022, 0.016, 0.01]), 0.01, 'sub']); // orbit hollow
    H.push([E([s * 0.031, 1.668, 0.088], [0.017, 0.011, 0.016]), 0.006, 'sub']); // eye opening
    H.push([E([s * 0.047, 1.62, 0.07], [0.017, 0.02, 0.016]), 0.012, 'sub']); // sunken cheek
    H.push([E([s * 0.068, 1.69, 0.05], [0.01, 0.02, 0.02]), 0.01, 'sub']); // temple
    H.push([E([s * 0.012, 1.642, 0.108], [0.0038, 0.003, 0.0035]), 0.002, 'sub']); // nostril
  }
  H.push([E([0, 1.6035, 0.104], [0.025, 0.0026, 0.016]), 0.004, 'sub']); // lip crease
  A.head = SDF(H);
  A.eye = (s) => [s * 0.031, 1.667, 0.073];
  // ---------- legs, shoes (side s)
  A.leg = (s) => {
    const Hj = J(s > 0 ? B.TH_L : B.TH_R), K = J(s > 0 ? B.SH_L : B.SH_R), An = J(s > 0 ? B.FOOT_L : B.FOOT_R), at = (t) => mix3(Hj, K, t), bt = (t) => mix3(K, An, t);
    return SDF([
      [RC(add(Hj, [0, 0.02, 0]), add(K, [0, 0.03, 0.005]), 0.084, 0.05), 0],
      [E(add(at(0.55), [s * 0.006, 0, 0.03]), [0.054, 0.16, 0.05]), 0.03],
      [E(add(at(0.45), [0, 0, -0.03]), [0.054, 0.15, 0.05]), 0.03],
      [E(add(Hj, [-s * 0.03, -0.14, 0]), [0.05, 0.12, 0.058]), 0.03],
      [E(add(K, [0, 0, 0.006]), [0.047, 0.05, 0.05]), 0.03],
      [E(add(K, [0, 0.005, 0.04]), [0.024, 0.028, 0.015]), 0.015],
      [E(add(bt(0.3), [s * 0.003, 0, -0.024]), [0.046, 0.1, 0.049]), 0.04],
      [E(add(bt(0.34), [-s * 0.014, 0, -0.018]), [0.036, 0.085, 0.04]), 0.03], // medial calf
      [RC(K, add(An, [0, 0.02, 0]), 0.045, 0.028), 0.03],
      [E(An, [0.03, 0.035, 0.031]), 0.02],
    ]);
  };
  A.shoe = (s) => {
    const x = s * 0.095, w = 0.84;
    const body = RC([0, 0.046, -0.036], [0, 0.034, 0.142], 0.047, 0.036), collar = RC([0, 0.05, -0.012], [0, 0.128, -0.006], 0.047, 0.043);
    return (px, py, pz) => { const lx = (px - x) / w; const d = smin(body(lx, py, pz) * w, collar(lx * w / 0.92, py, pz) * 0.92, 0.03); return smax(d, -py, 0.004); };
  };
  // ---------- arm + hand (side s)
  A.arm = (s) => {
    const S = J(s > 0 ? B.UA_L : B.UA_R), El = J(s > 0 ? B.FA_L : B.FA_R), W = J(s > 0 ? B.HAND_L : B.HAND_R), at = (t) => mix3(S, El, t), bt = (t) => mix3(El, W, t);
    return SDF([
      [RC(add(S, [0, -0.01, 0]), El, 0.042, 0.033), 0],
      [E(add(S, [s * 0.014, -0.048, 0.002]), [0.043, 0.072, 0.05]), 0.03], // deltoid
      [E(add(at(0.55), [0, 0, 0.017]), [0.03, 0.075, 0.03]), 0.03], // biceps
      [E(add(at(0.42), [0, 0, -0.016]), [0.032, 0.085, 0.031]), 0.03], // triceps
      [E(add(El, [0, 0, -0.01]), [0.031, 0.032, 0.033]), 0.025],
      [RC(El, W, 0.036, 0.023), 0.03],
      [E(add(bt(0.27), [s * 0.006, 0, 0.006]), [0.037, 0.085, 0.034]), 0.035],
    ]);
  };
  A.handFrame = (s) => {
    const W = J(s > 0 ? B.HAND_L : B.HAND_R), d = norm(sub(tip(s > 0 ? 0 : 1), W)), w = [0, 0, 1], dorsal = norm(mul(cross(w, d), s));
    return { W, d, w: norm(cross(dorsal, d)), dorsal };
  };
  A.hand = (s) => {
    const { W, d, w, dorsal } = A.handFrame(s), palmN = mul(dorsal, -1);
    const L = [[OE(add(W, mul(d, -0.01)), dorsal, d, w, [0.018, 0.03, 0.027]), 0]];
    L.push([RB(add(add(W, mul(d, 0.052)), mul(dorsal, 0.001)), dorsal, d, w, [0.0115, 0.045, 0.04], 0.011), 0.012]);
    L.push([E(add(add(add(W, mul(d, 0.04)), mul(w, 0.02)), mul(palmN, 0.006)), [0.016, 0.022, 0.016]), 0.01]); // thenar
    const zk = [0.027, 0.009, -0.009, -0.026], l1 = [0.042, 0.046, 0.043, 0.034], l2 = [0.034, 0.037, 0.034, 0.027], rr = [0.0092, 0.0097, 0.0091, 0.008];
    const fingers = [];
    for (let k = 0; k < 4; k++) {
      const base = add(add(add(W, mul(d, 0.092)), mul(w, zk[k])), mul(dorsal, 0.002));
      const d1 = norm(add(mul(d, Math.cos(32 * D2R)), mul(palmN, Math.sin(32 * D2R)))), d2 = norm(add(mul(d, Math.cos(78 * D2R)), mul(palmN, Math.sin(78 * D2R))));
      const j1 = add(base, mul(d1, l1[k])), tp = add(j1, mul(d2, l2[k]));
      fingers.push((x, y, z) => smin(RC(base, j1, rr[k], rr[k] * 0.95)(x, y, z), RC(j1, tp, rr[k] * 0.95, rr[k] * 0.8)(x, y, z), 0.004));
      L.push([E(add(base, mul(dorsal, 0.006)), [0.01, 0.01, 0.01]), 0.008]); // knuckle
    }
    const grouped = (x, y, z) => { let f = fingers[0](x, y, z); for (let k = 1; k < 4; k++) f = smin(f, fingers[k](x, y, z), 0.0055); return f; };
    L.push([grouped, 0.012]);
    return SDF(L);
  };
  A.thumbPath = (s) => {
    const { W, d, w, dorsal } = A.handFrame(s), palmN = mul(dorsal, -1);
    const p0 = add(add(add(W, mul(d, 0.022)), mul(w, 0.024)), mul(palmN, 0.004));
    const d1 = norm(add(add(mul(d, 0.55), mul(w, 0.62)), mul(palmN, 0.42))), d2 = norm(add(add(mul(d, 0.72), mul(w, 0.22)), mul(palmN, 0.62)));
    const p1 = add(p0, mul(d1, 0.038)), p2 = add(p1, mul(d2, 0.031));
    return { path: [p0, p1, p2], sdf: SDF([[RC(p0, p1, 0.0128, 0.0108), 0], [RC(p1, p2, 0.0108, 0.0088), 0.004]]) };
  };
  A.armPath = (s) => {
    const S = J(s > 0 ? B.UA_L : B.UA_R), El = J(s > 0 ? B.FA_L : B.FA_R), W = J(s > 0 ? B.HAND_L : B.HAND_R), { d, dorsal } = A.handFrame(s), palmN = mul(dorsal, -1);
    const M1 = add(W, mul(d, 0.095)), f1 = add(M1, mul(norm(add(mul(d, Math.cos(32 * D2R)), mul(palmN, Math.sin(32 * D2R)))), 0.043));
    const f2 = add(f1, mul(norm(add(mul(d, Math.cos(78 * D2R)), mul(palmN, Math.sin(78 * D2R)))), 0.03));
    return { S, El, W, path: [add(S, [-s * 0.028, 0.004, 0]), S, El, W, M1, f1, f2] };
  };
  A.legPath = (s) => [J(s > 0 ? B.TH_L : B.TH_R), J(s > 0 ? B.SH_L : B.SH_R), J(s > 0 ? B.FOOT_L : B.FOOT_R)];
  return A;
}

// ---------------------------------------------------------------------------------------------------- lathe
// A closed (or open-ended) tube along a polyline, vertices cast onto an SDF. Returns { rings, origins }.
//   spec: { path, s: [arc positions of the rings] (metres along path), n, seam (radians), u0 (initial frame vector),
//           startCap, endCap (number of tilted rings; -1 = leave open), tMax, info(sRing) -> vertex info, tile,
//           first: optional ring of existing vertices used as ring 0, angles(r, i) optional override }
function polyline(path) {
  const seg = [], acc = [0];
  for (let i = 1; i < path.length; i++) { const l = len(sub(path[i], path[i - 1])); seg.push(l); acc.push(acc[i - 1] + l); }
  const total = acc[acc.length - 1];
  const at = (s) => {
    s = clamp(s, 0, total); let i = 1; while (i < acc.length - 1 && acc[i] < s) i++;
    const t = (s - acc[i - 1]) / (seg[i - 1] || 1); return mix3(path[i - 1], path[i], t);
  };
  const tan = (s) => { const h = 0.012; return norm(sub(at(Math.min(total, s + h)), at(Math.max(0, s - h)))); };
  return { at, tan, total, acc };
}
function lathe(M, sdf, spec) {
  const { n, tMax = 0.2, tile = BODY_BUILD.tile } = spec, pl = polyline(spec.path), S = spec.s;
  // parallel-transported frames
  const frames = []; let U = spec.u0 || [0, 0, 1];
  for (let r = 0; r < S.length; r++) {
    const T = pl.tan(S[r]); U = norm(sub(U, mul(T, dot(U, T)))); frames.push({ o: pl.at(S[r]), T, U, V: cross(T, U) });
  }
  const seam = spec.seam || 0, ringPts = [];
  const dirOf = (f, th, tilt) => { const c = Math.cos(tilt), sn = Math.sin(tilt); return norm(add(mul(add(mul(f.U, Math.cos(th)), mul(f.V, Math.sin(th))), c), mul(f.T, sn))); };
  const rings = [], origins = [];
  const caps = (count, f, sign) => { const out = []; for (let k = 1; k <= count; k++) out.push({ f, tilt: sign * (k / (count + 1)) * Math.PI * 0.5 }); return out; };
  const plan = [];
  if (spec.startCap > 0) plan.push(...caps(spec.startCap, frames[0], -1).reverse());
  for (let r = 0; r < S.length; r++) plan.push({ f: frames[r], tilt: 0, r });
  if (spec.endCap > 0) plan.push(...caps(spec.endCap, frames[S.length - 1], 1));
  // vertices
  let vAcc = 0, prev = null;
  const circ = [];
  for (let k = 0; k < plan.length; k++) {
    const { f, tilt, r } = plan[k], pts = [];
    for (let i = 0; i < n; i++) {
      const th = spec.angles && r !== undefined ? spec.angles(r, i) : seam + (i / n) * Math.PI * 2;
      pts.push(hit(sdf, f.o, dirOf(f, th, tilt), tMax));
    }
    let c = 0; for (let i = 0; i < n; i++) c += len(sub(pts[(i + 1) % n], pts[i])); circ.push(c);
    ringPts.push(pts);
  }
  const meanC = circ.reduce((a, b) => a + b, 0) / circ.length, K = Math.max(1, Math.round(meanC / tile));
  for (let k = 0; k < plan.length; k++) {
    const pts = ringPts[k], { f, r } = plan[k];
    if (prev) { let s = 0; for (let i = 0; i < n; i++) s += len(sub(pts[i], prev[i])); vAcc += s / n / tile; }
    prev = pts;
    const info = spec.info(r === undefined ? (k < (spec.startCap || 0) ? S[0] : S[S.length - 1]) : S[r], k);
    const ring = [];
    if (k === 0 && spec.first) { for (let i = 0; i < spec.first.length - 1; i++) ring.push(M.dup(spec.first[i], (i / n) * K, vAcc, info)); ring.push(M.dup(spec.first[0], K, vAcc, info)); }
    else { for (let i = 0; i < n; i++) ring.push(M.v(pts[i], (i / n) * K, vAcc, info)); ring.push(M.v(pts[0], K, vAcc, info, ring[0])); }
    rings.push(ring); origins.push(f.o);
  }
  // poles
  const pole = (ring, o, f, sign, info) => {
    const p = hit(sdf, o, mul(f.T, sign), tMax); let vv = vAcc + len(sub(p, M.p(ring[0]))) / tile; const c0 = M.v(p, 0, vv, info);
    return { c0, p };
  };
  for (let k = 0; k + 1 < rings.length; k++) {
    const A = rings[k], Bv = rings[k + 1], ref = mul(add(origins[k], origins[k + 1]), 0.5);
    for (let i = 0; i < n; i++) M.quad(A[i], A[i + 1], Bv[i + 1], Bv[i], spec.region || 0, ref);
  }
  const res = { rings, origins, K, frames };
  if (spec.startCap > 0) {
    const f = frames[0], ring = rings[0], { c0 } = pole(ring, f.o, f, -1, M.info[ring[0]]);
    for (let i = 0; i < n; i++) { const c = i === 0 ? c0 : M.dup(c0, ((i + 0.5) / n) * K, M.UV[c0 * 2 + 1]); M.tri(ring[i], ring[i + 1], c, spec.region || 0, f.o); }
    res.startPole = c0;
  }
  if (spec.endCap > 0) {
    const f = frames[S.length - 1], ring = rings[rings.length - 1], { c0 } = pole(ring, f.o, f, 1, M.info[ring[0]]);
    for (let i = 0; i < n; i++) { const c = i === 0 ? c0 : M.dup(c0, ((i + 0.5) / n) * K, M.UV[c0 * 2 + 1]); M.tri(ring[i], ring[i + 1], c, spec.region || 0, f.o); }
    res.endPole = c0;
  }
  return res;
}
function spread(a, b, count, bias = 1) { const out = []; for (let i = 0; i < count; i++) out.push(lerp(a, b, Math.pow(i / (count - 1), bias))); return out; }

// ---------------------------------------------------------------------------------------------------- body
const cache = new Map();
const LIP_OPEN = [0.0032, 0.0042]; // rest-pose lip retraction: upper up, lower down (m)

function bodyParts(lod, height) {
  const R = BODY_BUILD.lod[lod], rig = createRig({ height: 1.78 }), A = anatomy(rig), M = new Mesh(), tile = BODY_BUILD.tile;
  const marks = {};
  // ---------------- torso + neck rings (full circle; angle phi: dir = (sin phi, 0, cos phi), seam at the back)
  const Nt = R.torsoN, torsoRings = [], torsoOrig = [];
  const torsoRing = (o, tilt, info) => {
    const pts = [];
    for (let i = 0; i < Nt; i++) { const ph = -Math.PI + (i / Nt) * Math.PI * 2, c = Math.cos(tilt); pts.push(hit(A.torso, o, norm([Math.sin(ph) * c, Math.sin(tilt), Math.cos(ph) * c]), 0.4)); }
    return pts;
  };
  const tSpecs = [];
  for (const y of R.torsoY) tSpecs.push({ o: [0, y, -0.006], tilt: 0 });
  const fanO = [0, R.torsoY[R.torsoY.length - 1], -0.012];
  for (const t of R.fan) tSpecs.push({ o: fanO, tilt: t * D2R });
  for (const y of R.neckY) tSpecs.push({ o: [0, y, -0.014], tilt: 0 });
  const tPts = tSpecs.map((sp) => torsoRing(sp.o, sp.tilt));
  let meanC = 0; for (const pts of tPts) { for (let i = 0; i < Nt; i++) meanC += len(sub(pts[(i + 1) % Nt], pts[i])); } meanC /= tPts.length;
  const Kt = Math.max(1, Math.round(meanC / tile));
  let vacc = 0;
  for (let r = 0; r < tPts.length; r++) {
    const pts = tPts[r]; if (r) { let s = 0; for (let i = 0; i < Nt; i++) s += len(sub(pts[i], tPts[r - 1][i])); vacc += s / Nt / tile; }
    const ring = []; for (let i = 0; i < Nt; i++) ring.push(M.v(pts[i], (i / Nt) * Kt, vacc, { part: 'torso' }));
    ring.push(M.v(pts[0], Kt, vacc, { part: 'torso' }, ring[0])); torsoRings.push(ring); torsoOrig.push(tSpecs[r].o);
  }
  for (let r = 0; r + 1 < torsoRings.length; r++) { const ref = mul(add(torsoOrig[r], torsoOrig[r + 1]), 0.5); for (let i = 0; i < Nt; i++) M.quad(torsoRings[r][i], torsoRings[r][i + 1], torsoRings[r + 1][i + 1], torsoRings[r + 1][i], 0, ref); }
  // ---------------- crotch bridge + legs
  const bottom = torsoRings[0], bridge = [];
  for (const z of R.bridgeZ) bridge.push(M.v(hit(A.torso, [0, 0.95, z], [0, -1, 0], 0.4), 0, 0, { part: 'torso', crotch: true }));
  const legs = {};
  for (const s of [1, -1]) {
    const [Hj, K, An] = A.legPath(s), axis = [Hj[0], 0, 0.0], loop = [];
    // left half: phi in [0, pi] = ring indices Nt/2 .. Nt ; right half: [-pi, 0] = 0 .. Nt/2
    if (s > 0) for (let i = Nt / 2; i <= Nt; i++) loop.push(bottom[i]); else for (let i = 0; i <= Nt / 2; i++) loop.push(bottom[i]);
    for (const b of bridge) loop.push(b);
    const ang = (i) => { const p = M.p(i); return Math.atan2(p[0] - axis[0], p[2] - axis[2]); };
    const inner = s > 0 ? -Math.PI / 2 : Math.PI / 2;
    const wrapRel = (a) => { let x = a - inner; while (x < 0) x += Math.PI * 2; while (x >= Math.PI * 2) x -= Math.PI * 2; return x; };
    const uniq = [...new Set(loop)].sort((a, b) => wrapRel(ang(a)) - wrapRel(ang(b)));
    const n = uniq.length, loopAng = uniq.map((i) => inner + wrapRel(ang(i)));
    const first = [...uniq, uniq[0]];
    const sList = [Hj[1] - R.torsoY[0], ...R.legY.map((y) => Hj[1] - y)]; // arc length = drop in y (the leg is vertical)
    // lathe frame for a downward path with u0 = +Z: dir(theta) = (-sin theta, 0, cos theta), i.e. theta = -psi
    legs[s] = lathe(M, A.leg(s), {
      path: [Hj, K, An], s: sList, n, tMax: 0.2, u0: [0, 0, 1], startCap: 0, endCap: R.legCap, first,
      angles: (r, i) => { const uni = inner + (i / n) * Math.PI * 2, t = sstep(0, R.legRelax, r); return -lerp(loopAng[i], uni, t); },
      info: () => ({ part: 'leg', side: s }),
    });
  }
  // ---------------- shoes
  for (const s of [1, -1]) {
    const x = s * 0.095;
    lathe(M, A.shoe(s), { path: [[x, 0.05, -0.05], [x, 0.04, 0.15]], s: spread(0, 0.2, R.shoeRings), n: R.shoeN, tMax: 0.16, u0: [0, 1, 0], seam: Math.PI, startCap: R.shoeCap, endCap: R.shoeCap, info: () => ({ part: 'shoe', side: s }), region: 3 });
  }
  // ---------------- arms + hands (one tube) and thumbs
  for (const s of [1, -1]) {
    const ap = A.armPath(s), pl = polyline(ap.path), sE = pl.acc[2], sW = pl.acc[3], sEnd = pl.total, armSdf = UNION([A.arm(s), A.hand(s)]);
    const sl = [...spread(0, sE, R.armUpper, 1), ...spread(sE, sW, R.armFore + 1, 1).slice(1)];
    const sh = spread(sW + 0.014, sEnd - 0.004, R.handRings + 1, 0.9).slice(1);
    const armInfo = (sv) => ({ part: 'arm', side: s, s: sv - pl.acc[1] });
    const seam = s > 0 ? Math.PI / 2 : -Math.PI / 2;
    const up = lathe(M, armSdf, { path: ap.path, s: sl, n: R.armN, tMax: 0.13, u0: [0, 0, 1], seam, startCap: 2, endCap: -1, info: armInfo });
    const hand = lathe(M, armSdf, { path: ap.path, s: [sW + 0.014, ...sh], n: R.handN, tMax: 0.1, u0: up.frames[up.frames.length - 1].U, seam, startCap: -1, endCap: R.handCap, info: (sv) => ({ part: 'hand', side: s, s: sv - pl.acc[1] }) });
    const ar = up.rings[up.rings.length - 1], hr = hand.rings[0];
    zip(M, ar, hr, () => 0, up.origins[up.origins.length - 1], hand.origins[0]);
    if (R.thumb) {
      const th = A.thumbPath(s), tl = polyline(th.path);
      lathe(M, th.sdf, { path: th.path, s: spread(0, tl.total, R.thumbRings, 1), n: R.thumbN, tMax: 0.05, u0: A.handFrame(s).dorsal, startCap: 1, endCap: 2, info: () => ({ part: 'thumb', side: s }) });
    }
  }
  // ---------------- head (spherical rows from C, columns front-dense; bottom row = neck at y headSeamY)
  const C = A.C, nc = R.headCols, cols = [];
  for (let j = 0; j <= nc; j++) { const u = -1 + (2 * j) / nc; cols.push(Math.PI * Math.sign(u) * (R.headFront * Math.abs(u) + (1 - R.headFront) * u * u)); }
  const front = nc / 2, mouthHalf = R.mouthCols; // interior mouth columns: front-mouthHalf+1 .. front+mouthHalf-1, corners at +-mouthHalf
  const rowsA = R.headRows.map((a) => a * D2R); // fixed alphas (from +Y), bottom (largest) first
  const headRows = [];
  const seamRow = [];
  for (let j = 0; j < nc; j++) { const ph = cols[j]; seamRow.push(hit(A.head, [0, R.headSeamY, -0.014], [Math.sin(ph), 0, Math.cos(ph)], 0.2)); }
  const headPts = [seamRow];
  for (const a of rowsA) {
    const pts = []; for (let j = 0; j < nc; j++) { const ph = cols[j]; pts.push(hit(A.head, C, [Math.sin(a) * Math.sin(ph), Math.cos(a), Math.sin(a) * Math.cos(ph)], 0.2)); }
    headPts.push(pts);
  }
  const topP = hit(A.head, C, [0, 1, 0], 0.2);
  let hc = 0; for (const pts of headPts) for (let j = 0; j < nc; j++) hc += len(sub(pts[(j + 1) % nc], pts[j])); hc /= headPts.length;
  const Kh = Math.max(1, Math.round(hc / tile));
  const mouthRow = R.headRows.indexOf(R.mouthAlpha) + 1; // index in headPts
  let hv = 0; const lipLower = {}, lipUpper = {};
  for (let r = 0; r < headPts.length; r++) {
    const pts = headPts[r]; if (r) { let s = 0; for (let j = 0; j < nc; j++) s += len(sub(pts[j], headPts[r - 1][j])); hv += s / nc / tile; }
    const row = [];
    for (let j = 0; j < nc; j++) row.push(M.v(pts[j], (j / nc) * Kh, hv, { part: r === 0 ? 'neckTop' : 'head' }));
    row.push(M.v(pts[0], Kh, hv, { part: r === 0 ? 'neckTop' : 'head' }, row[0]));
    headRows.push(row);
    if (r === mouthRow && R.mouth) {
      for (let j = front - mouthHalf + 1; j <= front + mouthHalf - 1; j++) {
        const p = M.p(row[j]), q = M.p(row[j]);
        const e = 1 - Math.pow(Math.abs(j - front) / mouthHalf, 2) * 0.6;
        p[1] += LIP_OPEN[0] * e; p[2] -= 0.0012 * e; q[1] -= LIP_OPEN[1] * e; q[2] -= 0.0008;
        lipUpper[j] = M.v(p, M.UV[row[j] * 2], hv, { part: 'head', lip: 'U' });
        lipLower[j] = M.v(q, M.UV[row[j] * 2], hv, { part: 'head', lip: 'L' });
      }
    }
  }
  // neck top ring (last torso ring) -> head seam row
  zip(M, torsoRings[torsoRings.length - 1], headRows[0], () => 0, [0, R.neckY[R.neckY.length - 1], -0.014], [0, R.headSeamY, -0.014]);
  for (let r = 0; r + 1 < headRows.length; r++) {
    const A0 = headRows[r], A1 = headRows[r + 1];
    for (let j = 0; j < nc; j++) {
      let a = A0[j], b = A0[j + 1], c = A1[j + 1], d = A1[j];
      if (R.mouth && r + 1 === mouthRow) { if (lipLower[j + 1] !== undefined) c = lipLower[j + 1]; if (lipLower[j] !== undefined) d = lipLower[j]; }
      if (R.mouth && r === mouthRow) { if (lipUpper[j + 1] !== undefined) b = lipUpper[j + 1]; if (lipUpper[j] !== undefined) a = lipUpper[j]; }
      M.quad(a, b, c, d, 0, C);
    }
  }
  { const last = headRows[headRows.length - 1]; let p0 = -1;
    for (let j = 0; j < nc; j++) { const pole = M.v(topP, ((j + 0.5) / nc) * Kh, hv + 0.2, { part: 'head' }, p0 < 0 ? undefined : p0); if (p0 < 0) p0 = pole; M.tri(last[j], last[j + 1], pole, 0, C); } }
  // ---------------- mouth bag + teeth
  if (R.mouth) {
    const row = headRows[mouthRow], cl = row[front - mouthHalf], cr = row[front + mouthHalf];
    const loop = [cl]; for (let j = front - mouthHalf + 1; j <= front + mouthHalf - 1; j++) loop.push(lipUpper[j]); loop.push(cr); for (let j = front + mouthHalf - 1; j >= front - mouthHalf + 1; j--) loop.push(lipLower[j]);
    const center = [0, A.mouth[1], 0.03];
    let prevRing = loop.map((i) => M.dup(i, M.UV[i * 2], M.UV[i * 2 + 1], { part: 'bag', lip: M.info[i].lip, fr: 0.6 }));
    prevRing.push(prevRing[0]);
    const lipC = mul(loop.reduce((acc, i) => add(acc, M.p(i)), [0, 0, 0]), 1 / loop.length);
    for (let k = 1; k <= R.bagRings; k++) {
      const t = k / R.bagRings, ring = [];
      for (let q = 0; q < loop.length; q++) {
        const p = M.p(loop[q]), lipTag = M.info[loop[q]].lip, dy = p[1] - lipC[1];
        const np = [p[0] * (1 - 0.32 * t), lipC[1] + dy * (1 + 2.2 * t) + (lipTag === 'L' ? -0.004 * t : lipTag === 'U' ? 0.006 * t : 0), lerp(p[2], 0.035, t)];
        ring.push(M.v(np, 0, 0, { part: 'bag', lip: lipTag, fr: 0.62 + 0.3 * t }));
      }
      ring.push(ring[0]);
      const axis = [0, lipC[1], lerp(lipC[2], 0.035, t - 0.5 / R.bagRings)];
      for (let q = 0; q < loop.length; q++) M.quad(prevRing[q], prevRing[q + 1], ring[q + 1], ring[q], 4, axis, true);
      prevRing = ring;
    }
    const cap = M.v([0, lipC[1], 0.03], 0, 0, { part: 'bag', fr: 0.95 });
    for (let q = 0; q < loop.length; q++) M.tri(prevRing[q], prevRing[q + 1], cap, 4, [0, lipC[1], 0.08], true);
    // teeth: two arcs of small boxes
    const teeth = (upper) => {
      const cnt = R.teeth, y0 = A.mouth[1] + (upper ? 0.0012 : -0.0016), h = upper ? 0.0095 : 0.0085, ccz = 0.062, rad = 0.0355;
      for (let k = 0; k < cnt; k++) {
        if ((upper && (k === 2 || k === cnt - 2)) || (!upper && k === 4)) continue; // missing teeth
        const a = (-0.9 + 1.8 * (k + 0.5) / cnt), wv = 0.0058 * (k === 0 || k === cnt - 1 ? 1.15 : 1), hh = h * (0.8 + 0.4 * hash3(k, upper ? 1 : 2, 7)), dpt = 0.0055;
        const c = [Math.sin(a) * rad, y0, ccz + Math.cos(a) * rad], t = [Math.cos(a), 0, -Math.sin(a)], rd = [Math.sin(a), 0, Math.cos(a)], yv = upper ? 1 : -1;
        const tilt = (hash3(k, 3, upper ? 5 : 9) - 0.5) * 0.25;
        const corner = (i, j, l) => add(add(add(c, mul(t, (i - 0.5) * wv * (l ? 0.85 : 1))), mul(rd, (j - 0.5) * dpt + tilt * l * hh)), [0, yv * l * hh, 0]);
        const fr = upper ? 0.04 : 0.07, info = { part: 'teeth', lip: upper ? 'U' : 'L', fr };
        const V = []; for (let l = 0; l < 2; l++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) V.push(M.v(corner(i, j, l), i * 0.1, l * 0.1, info));
        const id = (i, j, l) => V[l * 4 + j * 2 + i], ctr = add(c, [0, yv * hh * 0.5, 0]);
        M.quad(id(0, 1, 0), id(1, 1, 0), id(1, 1, 1), id(0, 1, 1), 4, ctr); // front
        M.quad(id(0, 0, 0), id(1, 0, 0), id(1, 0, 1), id(0, 0, 1), 4, ctr); // back
        M.quad(id(0, 0, 0), id(0, 1, 0), id(0, 1, 1), id(0, 0, 1), 4, ctr);
        M.quad(id(1, 0, 0), id(1, 1, 0), id(1, 1, 1), id(1, 0, 1), 4, ctr);
        M.quad(id(0, 0, 0), id(1, 0, 0), id(1, 1, 0), id(0, 1, 0), 4, ctr); // biting edge
      }
    };
    teeth(true); teeth(false);
  }
  // ---------------- eyes
  for (const s of [1, -1]) {
    const c = A.eye(s), r = 0.0118, n = R.eyeN, m = Math.max(3, Math.round(n * 0.7)), rows = [];
    for (let k = 0; k <= m; k++) {
      const th = (k / m) * Math.PI, row = [];
      for (let i = 0; i <= n; i++) { const ph = (i / n) * Math.PI * 2; const d = [Math.sin(th) * Math.sin(ph), Math.cos(th), Math.sin(th) * Math.cos(ph)]; row.push(M.v(add(c, mul(d, r)), i / n, k / m, { part: 'eye', side: s, fr: 0 }, i === n ? undefined : undefined)); }
      rows.push(row);
    }
    for (let k = 0; k < m; k++) for (let i = 0; i < n; i++) M.quad(rows[k][i], rows[k][i + 1], rows[k + 1][i + 1], rows[k + 1][i], 5, c);
    for (const row of rows) M.weld[row[n]] = M.weld[row[0]];
    for (let i = 1; i <= n; i++) { M.weld[rows[0][i]] = M.weld[rows[0][0]]; M.weld[rows[m][i]] = M.weld[rows[m][0]]; }
  }
  marks.mouth = A.mouth; marks.eyeL = A.eye(1); marks.eyeR = A.eye(-1); marks.chest = [0, 1.3, 0.1]; marks.belly = [0, 1.08, 0.11]; marks.neck = [0, 1.5, 0.05];
  return { M, A, rig, marks };
}

// ---------------------------------------------------------------------------------------------------- weights
function chain(y, cuts, bones, widths, out) {
  // linear chain by height: bones[k] owns cuts[k]..cuts[k+1]; blends of half-width widths[k] around cuts[k+1]
  let k = 0; while (k < bones.length - 1 && y > cuts[k + 1]) k++;
  out.length = 0;
  const lo = k > 0 ? cuts[k] : -Infinity, hi = k < bones.length - 1 ? cuts[k + 1] : Infinity;
  if (k < bones.length - 1 && y > hi - widths[k]) { const t = sstep(hi - widths[k], hi + widths[k], y); out.push([bones[k], 1 - t], [bones[k + 1], t]); return out; }
  if (k > 0 && y < lo + widths[k - 1]) { const t = sstep(lo - widths[k - 1], lo + widths[k - 1], y); out.push([bones[k - 1], 1 - t], [bones[k], t]); return out; }
  out.push([bones[k], 1]); return out;
}
function addW(w, bone, amt) { if (amt <= 0) return; for (const e of w) { e[1] *= 1 - amt; } w.push([bone, amt]); }
function jawShare(p) {
  const zc = clamp(p[2], 0, 0.095), yb = 1.637 - (zc / 0.095) * 0.033;
  let j = sstep(yb + 0.006, yb - 0.011, p[1]) * sstep(-0.028, 0.006, p[2]);
  const lower = 1.552 + (0.09 - clamp(p[2], 0, 0.09)) * 0.36;
  return j * sstep(lower - 0.024, lower + 0.002, p[1]);
}
function weightsFor(info, p, A) {
  const w = [], x = p[0], y = p[1], s = info.side || (x >= 0 ? 1 : -1), side = (l, r) => (s > 0 ? l : r);
  switch (info.part) {
    case 'torso': case 'neckTop': {
      chain(y, [0, 1.08, 1.25, 1.49, 1.6], [B.HIPS, B.SPINE, B.CHEST, B.NECK, B.HEAD], [0.05, 0.07, 0.035, 0.03], w);
      const ws = w.map((e) => [e[0], e[1]]);
      if (info.crotch) { for (const e of ws) e[1] *= 0.56; ws.push([B.TH_L, 0.22], [B.TH_R, 0.22]); return ws; }
      if (y < 0.98) addW(ws, x >= 0 ? B.TH_L : B.TH_R, 0.78 * sstep(0.975, 0.86, y) * sstep(0.0, 0.07, Math.abs(x)));
      const S = A.J(x >= 0 ? B.UA_L : B.UA_R), dS = len(sub(p, S));
      addW(ws, x >= 0 ? B.UA_L : B.UA_R, 0.6 * (1 - sstep(0.035, 0.12, dS)) * sstep(0.07, 0.15, Math.abs(x)));
      return ws;
    }
    case 'head': {
      if (info.lip === 'U') return [[B.HEAD, 1]];
      if (info.lip === 'L') return [[B.JAW, 1]];
      const j = jawShare(p), hd = sstep(1.545, 1.6, y + Math.max(0, p[2]) * 0.4);
      const out = []; if (j > 0) out.push([B.JAW, j]); const r = 1 - j; if (r > 0) { if (hd > 0) out.push([B.HEAD, r * hd]); if (hd < 1) out.push([B.NECK, r * (1 - hd)]); }
      return out;
    }
    case 'bag': case 'teeth': return info.lip === 'L' ? [[B.JAW, 1]] : info.lip === 'U' ? [[B.HEAD, 1]] : [[B.HEAD, 0.5], [B.JAW, 0.5]];
    case 'eye': return [[B.HEAD, 1]];
    case 'leg': {
      const [Hj, K, An] = A.legPath(s);
      const out = []; const th = side(B.TH_L, B.TH_R), sh = side(B.SH_L, B.SH_R), ft = side(B.FOOT_L, B.FOOT_R);
      if (y > K[1] + 0.05) { const h = 0.78 + 0.22 * sstep(0.8, 0.68, y); out.push([th, h]); if (h < 1) out.push([B.HIPS, 1 - h]); return out; }
      if (y > An[1] + 0.035) { const t = sstep(K[1] + 0.05, K[1] - 0.045, y); out.push([th, 1 - t], [sh, t]); return out; }
      const t = sstep(An[1] + 0.035, An[1] - 0.015, y); out.push([sh, 1 - t], [ft, t]); return out;
    }
    case 'shoe': { const sh = side(B.SH_L, B.SH_R), ft = side(B.FOOT_L, B.FOOT_R), t = 0.55 * sstep(0.075, 0.13, y); return [[ft, 1 - t], [sh, t]]; }
    case 'arm': case 'hand': {
      const sv = info.s, ua = side(B.UA_L, B.UA_R), fa = side(B.FA_L, B.FA_R), hd = side(B.HAND_L, B.HAND_R);
      const ap = A.armPath(s), pl = polyline(ap.path), sE = pl.acc[2] - pl.acc[1], sW = pl.acc[3] - pl.acc[1];
      // project the actual vertex onto the arm polyline for an accurate blend coordinate
      let best = 1e9, sp = sv; for (let k = 0; k + 1 < ap.path.length; k++) { const a = ap.path[k], b = ap.path[k + 1], ab = sub(b, a), t = clamp(dot(sub(p, a), ab) / dot(ab, ab), 0, 1), d = len(sub(p, add(a, mul(ab, t)))); if (d < best) { best = d; sp = pl.acc[k] + t * len(ab) - pl.acc[1]; } }
      const out = [];
      if (sp < sE - 0.045) { out.push([ua, 1]); const c = 0.3 * (1 - sstep(-0.035, 0.03, sp)); if (c > 0) addW(out, B.CHEST, c); return out; }
      if (sp < sW - 0.03) { const t = sstep(sE - 0.045, sE + 0.04, sp); out.push([ua, 1 - t], [fa, t]); return out; }
      const t = sstep(sW - 0.03, sW + 0.022, sp); out.push([fa, 1 - t], [hd, t]); return out;
    }
    case 'thumb': return [[side(B.HAND_L, B.HAND_R), 1]];
    default: return [[B.CHEST, 1]];
  }
}

// ---------------------------------------------------------------------------------------------------- regions
function regionOf(info, p) { // face region from the centroid + part
  switch (info.part) {
    case 'torso': {
      const ph = Math.atan2(p[0], p[2]), cf = Math.max(0, Math.cos(ph));
      if (p[1] < BODY_BUILD.waistY - 0.01 * cf + 0.008 * (1 - cf)) return 2;
      if (p[1] > BODY_BUILD.collarY - 0.05 * cf * cf) return 0;
      return 1;
    }
    case 'arm': return info.s < BODY_BUILD.sleeve ? 1 : 0;
    case 'leg': return p[1] > BODY_BUILD.trouserHem ? 2 : 0;
    case 'shoe': return 3;
    case 'bag': case 'teeth': return 4;
    case 'eye': return 5;
    default: return 0;
  }
}
const gauss = (p, c, r) => Math.exp(-((p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2) / (r * r));
function frOf(region, info, p) {
  const n = noise3(p[0] * 9 + 3, p[1] * 9, p[2] * 9) - 0.5;
  if (region === 1) {
    let t = 0.22 + n * 0.3 + 0.35 * sstep(1.06, 0.99, p[1]);
    if (info.part === 'arm') t += 0.42 * sstep(BODY_BUILD.sleeve - 0.12, BODY_BUILD.sleeve, info.s);
    t += 0.45 * gauss(p, [0.07, 1.1, 0.12], 0.06) + 0.4 * gauss(p, [-0.11, 1.33, -0.1], 0.07) + 0.3 * gauss(p, [-0.09, 1.2, 0.13], 0.05) + 0.25 * gauss(p, [0, 1.44, 0.07], 0.05);
    return clamp(t, 0, 0.95);
  }
  if (region === 2) {
    let t = 0.2 + n * 0.3 + 0.42 * sstep(0.32, 0.14, p[1]);
    t += 0.4 * gauss(p, [Math.sign(p[0]) * 0.095, 0.51, 0.06], 0.07) + 0.35 * gauss(p, [-0.15, 0.75, 0.02], 0.07) + 0.3 * gauss(p, [0.12, 0.35, -0.05], 0.06);
    return clamp(t, 0, 0.95);
  }
  if (region === 3) return p[1] < 0.017 ? 0.9 : clamp(0.25 + n * 0.5, 0, 0.6);
  if (region === 4) return clamp(info.fr !== undefined ? info.fr : 0.6, 0, 0.95);
  if (region === 0 && (info.part === 'head' || info.part === 'neckTop')) {
    // hair potential: scalp above a receding hairline, back of the head down to the nape
    const ph = Math.atan2(p[0], p[2] - 0.0), front = Math.max(0, Math.cos(ph)), hl = 1.718 + 0.018 * front + 0.022 * Math.pow(Math.abs(Math.sin(ph)) * front, 0.7) - 0.09 * Math.max(0, -Math.cos(ph)) - 0.035 * Math.abs(Math.sin(ph)) * (1 - front);
    const earGap = Math.abs(p[0]) > 0.062 && p[1] < 1.69 && p[2] > -0.03 ? 0 : 1;
    return clamp(0.95 * sstep(hl - 0.004, hl + 0.03, p[1]) * earGap + n * 0.08, 0, 0.95);
  }
  return 0;
}
function offsetOf(region, info, p) {
  const O = BODY_BUILD.offset;
  if (region === 1) { let o = info.part === 'arm' ? O.sleeve : O.shirt; o += O.hemFlare * sstep(1.05, 0.985, p[1]) * (info.part === 'torso' ? 1 : 0); if (info.part === 'arm') o += O.cuff * sstep(BODY_BUILD.sleeve - 0.05, BODY_BUILD.sleeve, info.s); return o; }
  if (region === 2) return O.trousers + O.cuff * sstep(0.2, BODY_BUILD.trouserHem, p[1]);
  return 0;
}

// ---------------------------------------------------------------------------------------------------- finalize
// Welded normals (+ SDF normals), AO, weights, region split with hem walls, typed arrays -> BufferGeometry.
function finalize(M, opts) {
  const { A, aoSdf, sdfOf, weights = (info, p) => weightsFor(info, p, A), regions = true, ao = true, scale = 1 } = opts;
  const nv = M.nv, nf = M.F.length / 3;
  // area-weighted welded normals
  const NW = new Float64Array(nv * 3);
  for (let f = 0; f < nf; f++) {
    const a = M.F[f * 3], b = M.F[f * 3 + 1], c = M.F[f * 3 + 2], pa = M.p(a), n = cross(sub(M.p(b), pa), sub(M.p(c), pa));
    for (const v of [a, b, c]) { const w = M.weld[v]; NW[w * 3] += n[0]; NW[w * 3 + 1] += n[1]; NW[w * 3 + 2] += n[2]; }
  }
  const N = new Float64Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    const w = M.weld[v]; let n = norm([NW[w * 3], NW[w * 3 + 1], NW[w * 3 + 2]]);
    const f = sdfOf && sdfOf(M.info[v]);
    if (f) { const g = grad(f, M.p(v)); if (dot(g, n) > 0.2) n = norm(add(mul(n, 0.4), mul(g, 0.6))); }
    N[v * 3] = n[0]; N[v * 3 + 1] = n[1]; N[v * 3 + 2] = n[2];
  }
  // ambient occlusion from the global SDF
  const AO = new Float32Array(nv).fill(1);
  if (ao && aoSdf) {
    const done = new Map();
    for (let v = 0; v < nv; v++) {
      const w = M.weld[v]; if (done.has(w)) { AO[v] = done.get(w); continue; }
      const p = M.p(v), n = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], part = M.info[v].part;
      let occ = 0, wsum = 0;
      for (const [h, wt] of [[0.008, 1], [0.018, 0.8], [0.035, 0.55], [0.06, 0.35], [0.1, 0.2]]) { const d = aoSdf(p[0] + n[0] * h, p[1] + n[1] * h, p[2] + n[2] * h); occ += wt * clamp((h - d) / h, 0, 1.5); wsum += wt; }
      let a = clamp(1 - 0.9 * occ / wsum, 0.22, 1);
      if (part === 'bag') a = 0.35; else if (part === 'teeth') a = 0.6; else if (part === 'eye') a = 0.75;
      AO[v] = a; done.set(w, a);
    }
  }
  // face regions
  const FR = M.FR.slice();
  if (regions) for (let f = 0; f < nf; f++) {
    const a = M.F[f * 3], b = M.F[f * 3 + 1], c = M.F[f * 3 + 2], info = M.info[a];
    if (FR[f] !== 0 && FR[f] !== undefined && !['torso', 'arm', 'leg'].includes(info.part)) continue;
    const cen = mul(add(add(M.p(a), M.p(b)), M.p(c)), 1 / 3);
    const inf2 = info.part === 'arm' || info.part === 'hand' ? { ...info, s: (M.info[a].s + M.info[b].s + M.info[c].s) / 3 } : info;
    FR[f] = M.info[a].part === 'hand' ? 0 : regionOf(inf2, cen);
  }
  // skin weights are computed once per welded position (from the weld root's part) so copies never crack apart
  const wCache = new Map(), weldW = (v) => { const r = M.weld[v]; let w = wCache.get(r); if (!w) { w = weights(M.info[r], M.p(r)); wCache.set(r, w); } return w; };
  // split vertices per (vertex, region)
  const keyMap = new Map(), outP = [], outN = [], outUV = [], outR = [], outW = [], outWeld = [], src = [];
  const vert = (v, reg) => {
    const k = v * 8 + reg; let i = keyMap.get(k); if (i !== undefined) return i;
    i = outP.length / 3; keyMap.set(k, i);
    const p = M.p(v), info = M.info[v], n = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], off = regions ? offsetOf(reg, info, p) : 0;
    outP.push((p[0] + n[0] * off) * scale, (p[1] + n[1] * off) * scale, (p[2] + n[2] * off) * scale);
    outN.push(n[0] * AO[v], n[1] * AO[v], n[2] * AO[v]); outUV.push(M.UV[v * 2], M.UV[v * 2 + 1]);
    outR.push(reg + frOf(reg, info, p)); outW.push(weldW(v)); outWeld.push(M.weld[v]); src.push(v);
    return i;
  };
  const idx = [];
  for (let f = 0; f < nf; f++) { const r = FR[f]; idx.push(vert(M.F[f * 3], r), vert(M.F[f * 3 + 1], r), vert(M.F[f * 3 + 2], r)); }
  // hem walls where two regions with different offsets meet
  if (regions) {
    const edges = new Map();
    for (let f = 0; f < nf; f++) for (let e = 0; e < 3; e++) {
      const a = M.F[f * 3 + e], b = M.F[f * 3 + (e + 1) % 3], wa = M.weld[a], wb = M.weld[b], k = wa < wb ? wa + ':' + wb : wb + ':' + wa;
      let l = edges.get(k); if (!l) edges.set(k, (l = [])); l.push([f, a, b]);
    }
    for (const l of edges.values()) {
      if (l.length !== 2) continue;
      const [[f1, a1, b1], [f2]] = l, r1 = FR[f1], r2 = FR[f2]; if (r1 === r2) continue;
      const pa = M.p(a1), pb = M.p(b1), ia = M.info[a1], ib = M.info[b1];
      const o1 = (offsetOf(r1, ia, pa) + offsetOf(r1, ib, pb)) / 2, o2 = (offsetOf(r2, ia, pa) + offsetOf(r2, ib, pb)) / 2;
      if (Math.abs(o1 - o2) < 1e-4) continue;
      const hiR = o1 > o2 ? r1 : r2, loR = o1 > o2 ? r2 : r1, loF = o1 > o2 ? f2 : f1;
      // wall vertices: copies with a sideways normal (towards the low-offset face)
      const cLo = mul(add(add(M.p(M.F[loF * 3]), M.p(M.F[loF * 3 + 1])), M.p(M.F[loF * 3 + 2])), 1 / 3), mid = mul(add(pa, pb), 0.5);
      const na = [N[a1 * 3], N[a1 * 3 + 1], N[a1 * 3 + 2]];
      let side = sub(cLo, mid); side = norm(sub(side, mul(na, dot(side, na))));
      const wall = (v, reg) => { const i0 = vert(v, reg), i = outP.length / 3; outP.push(outP[i0 * 3], outP[i0 * 3 + 1], outP[i0 * 3 + 2]); outN.push(side[0] * 0.8, side[1] * 0.8, side[2] * 0.8); outUV.push(outUV[i0 * 2], outUV[i0 * 2 + 1] + (reg === hiR ? 0 : 0.01)); outR.push(hiR + frOf(hiR, M.info[v], M.p(v))); outW.push(outW[i0]); outWeld.push(-1); src.push(v); return i; };
      const A0 = wall(a1, hiR), B0 = wall(b1, hiR), A1 = wall(a1, loR), B1 = wall(b1, loR);
      // orient: normal should point along `side`
      const P = (i) => [outP[i * 3], outP[i * 3 + 1], outP[i * 3 + 2]], nn = cross(sub(P(B0), P(A0)), sub(P(A1), P(A0)));
      if (dot(nn, side) >= 0) idx.push(A0, B0, A1, B0, B1, A1); else idx.push(A0, A1, B0, B0, A1, B1);
    }
  }
  // weights -> 4 influences, normalised
  const nOut = outP.length / 3, SI = new Uint16Array(nOut * 4), SW = new Float32Array(nOut * 4);
  for (let i = 0; i < nOut; i++) {
    const m = new Map(); for (const [b, w] of outW[i]) if (w > 1e-4) m.set(b, (m.get(b) || 0) + w);
    const arr = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4); let s = 0; for (const e of arr) s += e[1];
    if (!arr.length) { arr.push([B.CHEST, 1]); s = 1; }
    for (let k = 0; k < arr.length; k++) { SI[i * 4 + k] = arr[k][0]; SW[i * 4 + k] = arr[k][1] / s; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(outP, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(outN, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(outUV, 2));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
  g.setAttribute('region', new THREE.Float32BufferAttribute(outR, 1));
  g.setIndex(nOut > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  g.computeBoundingSphere(); g.computeBoundingBox();
  g.userData.triangles = idx.length / 3; g.userData.vertices = nOut;
  return g;
}

function sdfForInfo(A) {
  const map = { torso: A.torso, neckTop: A.head, head: A.head };
  const legs = { 1: A.leg(1), '-1': A.leg(-1) }, shoes = { 1: A.shoe(1), '-1': A.shoe(-1) }, arms = { 1: UNION([A.arm(1), A.hand(1)]), '-1': UNION([A.arm(-1), A.hand(-1)]) };
  return (info) => {
    if (map[info.part]) return map[info.part];
    if (info.part === 'leg') return legs[info.side]; if (info.part === 'shoe') return shoes[info.side];
    if (info.part === 'arm' || info.part === 'hand') return arms[info.side];
    return null;
  };
}
function globalSdf(A) { return UNION([A.torso, A.head, A.leg(1), A.leg(-1), A.shoe(1), A.shoe(-1), A.arm(1), A.arm(-1), A.hand(1), A.hand(-1), A.thumbPath(1).sdf, A.thumbPath(-1).sdf]); }

/** Procedural zombie body. lod 0 (~4,500 triangles) or 1 (~1,200). Cached. */
export function buildBody({ lod = 0, height = 1.78 } = {}) {
  const key = 'body:' + lod + ':' + height; if (cache.has(key)) return cache.get(key);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { M, A, marks } = bodyParts(lod, height);
  const g = finalize(M, { A, aoSdf: globalSdf(A), sdfOf: sdfForInfo(A), scale: height / 1.78 });
  g.userData.lod = lod; g.userData.landmarks = marks; g.userData.ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  cache.set(key, g); return g;
}

// ---------------------------------------------------------------------------------------------------- gear
export const GEAR_NAMES = ['hardHat', 'helmet', 'hiVis', 'plateCarrier', 'backpack', 'toolBelt'];
function shellDome(M, A, { outer, rows, cols, alphaMax, region = 1, info, thick = 0.004, rim = true }) {
  // spherical rows from the head centre onto `outer` sdf, alpha 0 (top) .. alphaMax(phi); plus an inner copy + rim
  const C = A.C, Rr = [], tile = BODY_BUILD.tile;
  for (let r = 0; r <= rows; r++) {
    const row = [];
    for (let j = 0; j <= cols; j++) {
      const ph = -Math.PI + (j / cols) * Math.PI * 2, a = Math.max(0.0001, (r / rows) * alphaMax(ph));
      const p = hit(outer, C, [Math.sin(a) * Math.sin(ph), Math.cos(a), Math.sin(a) * Math.cos(ph)], 0.25);
      row.push(M.v(p, (j / cols) * 3, r / rows * 1.2, info, j === cols ? undefined : undefined));
    }
    M.weld[row[cols]] = M.weld[row[0]]; Rr.push(row);
  }
  for (let j = 0; j <= cols; j++) M.weld[Rr[0][j]] = M.weld[Rr[0][0]];
  for (let r = 0; r < rows; r++) for (let j = 0; j < cols; j++) M.quad(Rr[r][j], Rr[r][j + 1], Rr[r + 1][j + 1], Rr[r + 1][j], region, C);
  if (rim) { // turn the edge under: a short inner lip
    const last = Rr[rows], lip = last.map((i) => { const p = M.p(i), d = norm(sub(p, C)); return M.v(sub(p, mul(d, thick * 3)), 0, 0, info); });
    M.weld[lip[cols]] = M.weld[lip[0]];
    for (let j = 0; j < cols; j++) M.quad(last[j], last[j + 1], lip[j + 1], lip[j], region, mul(add(C, [0, -0.06, 0]), 1), false);
  }
  return Rr;
}
function rigidW(bone) { return () => [[bone, 1]]; }

/** Gear geometry for an extra horde layer (see header). Cached. */
export function buildGear(name, { height = 1.78 } = {}) {
  const key = 'gear:' + name + ':' + height; if (cache.has(key)) return cache.get(key);
  const rig = createRig({ height: 1.78 }), A = anatomy(rig), M = new Mesh();
  let weights = rigidW(B.HEAD), bone = B.HEAD, cloth = false, doubleSided = false;
  const torsoW = (info, p) => weightsFor({ part: 'torso' }, p, A);
  const piece = (sdf, path, n, rings, region, info, caps = 2) => {
    // pull both path ends inside the shape (the cap rays must start inside it)
    const mid = mul(add(path[0], path[path.length - 1]), 0.5), inside = (p) => sdf(p[0], p[1], p[2]) < -0.0015;
    path = path.map((p, i) => { if (i && i < path.length - 1) return p; let t = 0, q = p; while (!inside(q) && t < 1) { t += 0.04; q = mix3(p, mid, t); } return q; });
    const pl = polyline(path); lathe(M, sdf, { path, s: spread(0, pl.total, rings), n, tMax: 0.35, u0: [0, 1, 0], startCap: caps, endCap: caps, info: () => info, region }); };
  if (name === 'hardHat') {
    const dome = SDF([[E([0, 1.712, -0.006], [0.094, 0.082, 0.108]), 0], [RC([0, 1.778, 0.055], [0, 1.786, -0.075], 0.011, 0.011), 0.014]]);
    shellDome(M, A, { outer: dome, rows: 7, cols: 20, alphaMax: (ph) => (82 - 6 * Math.cos(ph)) * D2R, info: { part: 'gear' } });
    // brim: flat ring flaring out from the dome edge, wider at the front (visor)
    const C = A.C, cols = 20, inner = [], outer2 = [], under = [];
    for (let j = 0; j <= cols; j++) {
      const ph = -Math.PI + (j / cols) * Math.PI * 2, a = (82 - 6 * Math.cos(ph)) * D2R;
      const p = hit(dome, C, [Math.sin(a) * Math.sin(ph), Math.cos(a), Math.sin(a) * Math.cos(ph)], 0.25), out = [Math.sin(ph), 0, Math.cos(ph)], w = 0.018 + 0.032 * Math.max(0, Math.cos(ph)) ** 2;
      inner.push(M.v(p, j / cols * 3, 0, { part: 'gear' })); outer2.push(M.v(add(add(p, mul(out, w)), [0, -0.012 - 0.004 * Math.cos(ph), 0]), j / cols * 3, 0.1, { part: 'gear' })); under.push(M.v(add(p, [0, -0.006, 0]), j / cols * 3, 0.2, { part: 'gear' }));
    }
    for (let j = 0; j < cols; j++) { M.quad(inner[j], inner[j + 1], outer2[j + 1], outer2[j], 1, [0, 1.5, 0]); M.quad(outer2[j], outer2[j + 1], under[j + 1], under[j], 1, [0, 1.9, 0]); }
  } else if (name === 'helmet') {
    const dome = SDF([[E([0, 1.708, -0.016], [0.11, 0.096, 0.118]), 0]]);
    shellDome(M, A, { outer: dome, rows: 8, cols: 24, thick: 0.006, alphaMax: (ph) => (80 + 18 * Math.max(0, -Math.cos(ph)) + 10 * Math.abs(Math.sin(ph)) - 12 * Math.max(0, Math.cos(ph))) * D2R, info: { part: 'gear' } });
    cloth = true;
    for (const s of [1, -1]) piece(RB([s * 0.07, 1.6, 0.02], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.004, 0.05, 0.006], 0.002), [[s * 0.07, 1.55, 0.02], [s * 0.07, 1.65, 0.02]], 6, 4, 4, { part: 'gear', fr: 0.85 }, 1); // straps
  } else if (name === 'hiVis' || name === 'plateCarrier' || name === 'toolBelt') {
    weights = torsoW; bone = name === 'toolBelt' ? B.HIPS : B.CHEST; cloth = true; doubleSided = name === 'hiVis';
    if (name === 'hiVis') {
      const off = 0.016, sdf = (x, y, z) => A.torso(x, y, z) - off, Nt = 28, ys = spread(0.97, 1.42, 14);
      const rows = [];
      for (const y of ys) { const row = []; for (let i = 0; i <= Nt; i++) { const ph = -Math.PI + (i / Nt) * Math.PI * 2; row.push(M.v(hit(sdf, [0, y, -0.006], [Math.sin(ph), 0, Math.cos(ph)], 0.4), (i / Nt) * 4, (y - 0.97) * 4, { part: 'gear' })); } M.weld[row[Nt]] = M.weld[row[0]]; rows.push(row); }
      for (let r = 0; r + 1 < rows.length; r++) for (let i = 0; i < Nt; i++) {
        const ph = -Math.PI + ((i + 0.5) / Nt) * Math.PI * 2, y = (ys[r] + ys[r + 1]) / 2, side = Math.abs(Math.sin(ph));
        if (y > 1.25 && side > 0.8) continue; // arm holes
        if (y > 1.36 && side > 0.3 && side < 0.8 && Math.cos(ph) > 0) continue; // neck opening front
        if (Math.abs(ph) < 0.07) continue; // open front
        const strip = (y > 1.075 && y < 1.11) || (y > 1.2 && y < 1.235);
        M.quad(rows[r][i], rows[r][i + 1], rows[r + 1][i + 1], rows[r + 1][i], strip ? 2 : 1, [0, y, 0]);
      }
    } else if (name === 'plateCarrier') {
      piece(RB([0, 1.27, 0.125], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.13, 0.15, 0.022], 0.014), [[0, 1.27, 0.07], [0, 1.27, 0.16]], 16, 5, 1, { part: 'gear' }, 2);
      piece(RB([0, 1.29, -0.12], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.13, 0.16, 0.02], 0.014), [[0, 1.29, -0.07], [0, 1.29, -0.16]], 16, 5, 1, { part: 'gear' }, 2);
      for (let k = -1; k <= 1; k++) piece(RB([k * 0.075, 1.19, 0.162], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.033, 0.055, 0.018], 0.008), [[k * 0.075, 1.19, 0.145], [k * 0.075, 1.19, 0.185]], 10, 3, 2, { part: 'gear' }, 1);
      for (const s of [1, -1]) piece(RB([s * 0.105, 1.45, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.03, 0.02, 0.12], 0.008), [[s * 0.105, 1.45, -0.12], [s * 0.105, 1.45, 0.12]], 8, 6, 1, { part: 'gear' }, 1);
      // cummerbund band
      const sdf = (x, y, z) => smax(A.torso(x, y, z) - 0.02, Math.abs(y - 1.15) - 0.05, 0.01);
      const Nt = 24, ys = spread(1.1, 1.2, 3), rows = [];
      for (const y of ys) { const row = []; for (let i = 0; i <= Nt; i++) { const ph = -Math.PI + (i / Nt) * Math.PI * 2; row.push(M.v(hit((x, yy, z) => A.torso(x, yy, z) - 0.02, [0, y, -0.006], [Math.sin(ph), 0, Math.cos(ph)], 0.4), i / Nt * 4, y * 4, { part: 'gear' })); } M.weld[row[Nt]] = M.weld[row[0]]; rows.push(row); }
      for (let r = 0; r + 1 < rows.length; r++) for (let i = 0; i < Nt; i++) M.quad(rows[r][i], rows[r][i + 1], rows[r + 1][i + 1], rows[r + 1][i], 2, [0, 1.15, 0]);
      void sdf; doubleSided = true;
    } else {
      const Nt = 26, ys = [0.955, 0.98, 1.005], rows = [];
      for (const y of ys) { const row = []; for (let i = 0; i <= Nt; i++) { const ph = -Math.PI + (i / Nt) * Math.PI * 2; row.push(M.v(hit((x, yy, z) => A.torso(x, yy, z) - 0.013, [0, y, -0.006], [Math.sin(ph), 0, Math.cos(ph)], 0.4), i / Nt * 5, y * 5, { part: 'gear' })); } M.weld[row[Nt]] = M.weld[row[0]]; rows.push(row); }
      for (let r = 0; r + 1 < rows.length; r++) for (let i = 0; i < Nt; i++) M.quad(rows[r][i], rows[r][i + 1], rows[r + 1][i + 1], rows[r + 1][i], 1, [0, 0.98, 0]);
      piece(RB([0.02, 0.98, 0.118], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.022, 0.018, 0.006], 0.003), [[0.02, 0.98, 0.11], [0.02, 0.98, 0.126]], 8, 2, 4, { part: 'gear', fr: 0.05 }, 1); // buckle
      for (const s of [1, -1]) piece(RB([s * 0.15, 0.93, 0.02], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.025, 0.06, 0.05], 0.012), [[s * 0.13, 0.93, 0.02], [s * 0.18, 0.93, 0.02]], 10, 4, 1, { part: 'gear' }, 2);
      piece(RC([0.165, 0.92, -0.06], [0.17, 0.74, -0.07], 0.012, 0.011), [[0.165, 0.92, -0.06], [0.17, 0.74, -0.07]], 8, 5, 4, { part: 'gear', fr: 0.15 }, 2); // hammer handle
      piece(RB([0.17, 0.925, -0.06], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.012, 0.014, 0.05], 0.004), [[0.17, 0.925, -0.11], [0.17, 0.925, -0.01]], 8, 4, 4, { part: 'gear', fr: 0.02 }, 1); // hammer head
      doubleSided = true;
    }
  } else if (name === 'backpack') {
    weights = rigidW(B.CHEST); bone = B.CHEST; cloth = true;
    piece(RB([0, 1.24, -0.2], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.135, 0.19, 0.075], 0.04), [[0, 1.24, -0.13], [0, 1.24, -0.28]], 18, 6, 1, { part: 'gear' }, 3);
    piece(RB([0, 1.13, -0.285], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.1, 0.06, 0.02], 0.015), [[0, 1.13, -0.27], [0, 1.13, -0.31]], 12, 3, 2, { part: 'gear' }, 2);
    for (const s of [1, -1]) {
      const path = [[s * 0.1, 1.37, -0.14], [s * 0.115, 1.47, -0.02], [s * 0.12, 1.4, 0.1], [s * 0.13, 1.2, 0.12], [s * 0.13, 1.12, 0.08]];
      lathe(M, (x, y, z) => { let d = Infinity; for (let k = 0; k + 1 < path.length; k++) d = Math.min(d, RC(path[k], path[k + 1], 0.011, 0.011)(x, y, z)); return d; }, { path, s: spread(0, polyline(path).total, 10), n: 6, tMax: 0.05, u0: [1, 0, 0], startCap: 1, endCap: 1, info: () => ({ part: 'gear', fr: 0.8 }), region: 4 });
    }
  }
  const g = finalize(M, { A, weights, regions: false, ao: false });
  g.userData.name = name; g.userData.bone = bone; g.userData.cloth = cloth; g.userData.doubleSided = doubleSided;
  if (height !== 1.78) g.scale(height / 1.78, height / 1.78, height / 1.78);
  cache.set(key, g); return g;
}

// ---------------------------------------------------------------------------------------------------- gibs
export const GIB = { FOREARM_L: 0, FOREARM_R: 1, LOWER_LEG_L: 2, LOWER_LEG_R: 3, SKULL_A: 4, SKULL_B: 5, SKULL_C: 6, MEAT: 7 };
export const GIB_INFO = [
  { name: 'forearmL', sourceBone: B.FA_L, center: [0, 0, 0], radius: 0 },
  { name: 'forearmR', sourceBone: B.FA_R, center: [0, 0, 0], radius: 0 },
  { name: 'lowerLegL', sourceBone: B.SH_L, center: [0, 0, 0], radius: 0 },
  { name: 'lowerLegR', sourceBone: B.SH_R, center: [0, 0, 0], radius: 0 },
  { name: 'skullA', sourceBone: B.HEAD, center: [0, 0, 0], radius: 0 },
  { name: 'skullB', sourceBone: B.HEAD, center: [0, 0, 0], radius: 0 },
  { name: 'skullC', sourceBone: B.HEAD, center: [0, 0, 0], radius: 0 },
  { name: 'meat', sourceBone: B.CHEST, center: [0, 0, 0], radius: 0 },
];
function capDisc(M, ring, center, normal, info, rad) {
  // raw meat disc around a raised bone stub: ring (closed, seam dup at the end) -> meat ring -> bone ring -> centre
  const n = ring.length - 1, ref = sub(center, mul(normal, 0.05));
  const rr = ring.map((i) => M.dup(i, M.UV[i * 2], M.UV[i * 2 + 1], { ...M.info[i], part: 'cap', fr: 0.42 }));
  const meat = [], bone = [];
  for (let i = 0; i < n; i++) {
    const p = M.p(ring[i]), d = norm(sub(p, center)), q = add(mix3(p, center, 0.5), mul(normal, 0.004 * (hash3(i, 3, 1) - 0.3)));
    meat.push(M.v(q, 0, 0, { part: 'cap', fr: 0.34 })); bone.push(M.v(add(add(center, mul(d, rad)), mul(normal, 0.006)), 0, 0, { part: 'cap', fr: 0.06 }));
  }
  meat.push(meat[0]); bone.push(bone[0]);
  const tipC = M.v(add(center, mul(normal, 0.008)), 0, 0, { part: 'cap', fr: 0.03 });
  for (let i = 0; i < n; i++) { M.quad(rr[i], rr[i + 1], meat[i + 1], meat[i], 4, ref); M.quad(meat[i], meat[i + 1], bone[i + 1], bone[i], 4, ref); M.tri(bone[i], bone[i + 1], tipC, 4, ref); }
}
/** All gib types in one geometry; vertices of type t are weighted 100% to bone t. Cached. */
export function buildGibs({ height = 1.78 } = {}) {
  const key = 'gibs:' + height; if (cache.has(key)) return cache.get(key);
  const rig = createRig({ height: 1.78 }), A = anatomy(rig), R = BODY_BUILD.lod[0], M = new Mesh(), typeOf = [];
  const mark = (from, t) => { for (let i = from; i < M.nv; i++) { typeOf[i] = t; M.info[i] = { ...M.info[i], gib: t }; } };
  // forearm + hand, cut just below the elbow (left, right)
  let v0 = M.nv;
  for (const s of [1, -1]) {
    const ap = A.armPath(s), pl = polyline(ap.path), sE = pl.acc[2] + 0.02, sW = pl.acc[3], armSdf = UNION([A.arm(s), A.hand(s)]), seam = s > 0 ? Math.PI / 2 : -Math.PI / 2;
    const up = lathe(M, armSdf, { path: ap.path, s: spread(sE, sW, R.armFore + 1), n: R.armN, tMax: 0.13, u0: [0, 0, 1], seam, startCap: -1, endCap: -1, info: (sv) => ({ part: 'arm', side: s, s: sv - pl.acc[1] }) });
    const hand = lathe(M, armSdf, { path: ap.path, s: [sW + 0.014, ...spread(sW + 0.014, pl.total - 0.004, R.handRings + 1, 0.9).slice(1)], n: R.handN, tMax: 0.1, u0: up.frames[up.frames.length - 1].U, seam, startCap: -1, endCap: R.handCap, info: (sv) => ({ part: 'hand', side: s, s: sv - pl.acc[1] }) });
    zip(M, up.rings[up.rings.length - 1], hand.rings[0], () => 0, up.origins[up.origins.length - 1], hand.origins[0]);
    const th = A.thumbPath(s), tl = polyline(th.path); lathe(M, th.sdf, { path: th.path, s: spread(0, tl.total, R.thumbRings), n: R.thumbN, tMax: 0.05, u0: A.handFrame(s).dorsal, startCap: 1, endCap: 2, info: () => ({ part: 'thumb', side: s }) });
    capDisc(M, up.rings[0], up.origins[0], mul(up.frames[0].T, -1), { part: 'cap' }, 0.011);
    mark(v0, s > 0 ? 0 : 1); v0 = M.nv;
  }
  // lower leg + shoe, cut below the knee (left, right)
  for (const s of [1, -1]) {
    const [Hj, K, An] = A.legPath(s), ys = R.legY.filter((y) => y < K[1] - 0.02), sl = [Hj[1] - (K[1] - 0.02), ...ys.map((y) => Hj[1] - y)];
    const res = lathe(M, A.leg(s), { path: [Hj, K, An], s: sl, n: 14, tMax: 0.2, u0: [0, 0, 1], seam: s > 0 ? Math.PI / 2 : -Math.PI / 2, startCap: -1, endCap: 2, info: () => ({ part: 'leg', side: s }) });
    lathe(M, A.shoe(s), { path: [[s * 0.095, 0.05, -0.05], [s * 0.095, 0.04, 0.15]], s: spread(0, 0.2, R.shoeRings), n: R.shoeN, tMax: 0.16, u0: [0, 1, 0], seam: Math.PI, startCap: R.shoeCap, endCap: R.shoeCap, info: () => ({ part: 'shoe', side: s }), region: 3 });
    capDisc(M, res.rings[0], res.origins[0], [0, 1, 0], { part: 'cap' }, 0.014);
    mark(v0, s > 0 ? 2 : 3); v0 = M.nv;
  }
  // skull fragments: patches of the scalp with thickness
  const frag = (ph0, ph1, a0, a1, t) => {
    const C = A.C, nr = 4, nc = 5, outer = [], inner = [];
    for (let r = 0; r <= nr; r++) { const ro = [], ri = []; for (let j = 0; j <= nc; j++) {
      const ph = lerp(ph0, ph1, j / nc) + (hash3(r, j, t) - 0.5) * 0.12 * (r % nr && j % nc ? 0 : 1), a = lerp(a0, a1, r / nr) + (hash3(j, r, t + 5) - 0.5) * 0.1 * (r % nr && j % nc ? 0 : 1);
      const d = [Math.sin(a) * Math.sin(ph), Math.cos(a), Math.sin(a) * Math.cos(ph)], p = hit(A.head, C, d, 0.2);
      ro.push(M.v(p, j * 0.15, r * 0.15, { part: 'head' })); ri.push(M.v(sub(p, mul(d, 0.009)), j * 0.15, r * 0.15, { part: 'cap', fr: 0.07 + 0.25 * hash3(r, j, t) }));
    } outer.push(ro); inner.push(ri); }
    for (let r = 0; r < nr; r++) for (let j = 0; j < nc; j++) { M.quad(outer[r][j], outer[r][j + 1], outer[r + 1][j + 1], outer[r + 1][j], 0, C); M.quad(inner[r][j], inner[r][j + 1], inner[r + 1][j + 1], inner[r + 1][j], 4, C, true); }
    const edge = []; for (let j = 0; j <= nc; j++) edge.push([0, j]); for (let r = 1; r <= nr; r++) edge.push([r, nc]); for (let j = nc - 1; j >= 0; j--) edge.push([nr, j]); for (let r = nr - 1; r >= 1; r--) edge.push([r, 0]);
    const mid = mul(add(M.p(outer[nr >> 1][nc >> 1]), M.p(inner[nr >> 1][nc >> 1])), 0.5);
    for (let k = 0; k < edge.length; k++) { const [r0, j0] = edge[k], [r1, j1] = edge[(k + 1) % edge.length]; const a = M.dup(outer[r0][j0], 0, 0, { part: 'cap', fr: 0.1 }), b = M.dup(outer[r1][j1], 0, 0, { part: 'cap', fr: 0.1 }), c = M.dup(inner[r1][j1], 0, 0, { part: 'cap', fr: 0.38 }), d = M.dup(inner[r0][j0], 0, 0, { part: 'cap', fr: 0.38 }); M.quad(a, b, c, d, 4, mid); }
  };
  frag(-2.6, -1.6, 0.35, 1.05, 11); mark(v0, 4); v0 = M.nv;
  frag(1.7, 2.7, 0.3, 1.0, 23); mark(v0, 5); v0 = M.nv;
  frag(-0.5, 0.45, 0.15, 0.75, 37); mark(v0, 6); v0 = M.nv;
  // meat chunk: noisy blob with a patch of skin
  { const c = [0.02, 1.25, 0.11], n = 10, m = 7, rows = [];
    for (let r = 0; r <= m; r++) { const row = []; for (let i = 0; i <= n; i++) {
      const th = (r / m) * Math.PI, ph = (i / n) * Math.PI * 2, d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      const rad = 0.034 * (0.75 + 0.5 * noise3(d[0] * 2.5 + 7, d[1] * 2.5, d[2] * 2.5)) * (1 + 0.35 * d[1] * d[1]);
      const skinSide = d[2] > 0.35;
      row.push(M.v(add(c, [d[0] * rad * 1.2, d[1] * rad, d[2] * rad]), i / n, r / m, skinSide ? { part: 'meatSkin' } : { part: 'cap', fr: 0.33 + 0.12 * noise3(d[0] * 6, d[1] * 6, d[2] * 6) }));
    } M.weld[row[n]] = M.weld[row[0]]; rows.push(row); }
    for (let r = 0; r < m; r++) for (let i = 0; i < n; i++) { const sk = M.info[rows[r][i]].part === 'meatSkin' && M.info[rows[r + 1][i + 1]].part === 'meatSkin'; M.quad(rows[r][i], rows[r][i + 1], rows[r + 1][i + 1], rows[r + 1][i], sk ? 0 : 4, c); }
  }
  mark(v0, 7);
  const g = finalize(M, { A, aoSdf: null, ao: false, weights: (info) => [[info.gib, 1]], sdfOf: sdfForInfo(A) });
  const pos = g.attributes.position, si = g.attributes.skinIndex, sums = GIB_INFO.map(() => [0, 0, 0, 0]);
  for (let i = 0; i < pos.count; i++) { const t = si.getX(i), s = sums[t]; s[0] += pos.getX(i); s[1] += pos.getY(i); s[2] += pos.getZ(i); s[3]++; }
  for (let t = 0; t < GIB_INFO.length; t++) { const s = sums[t]; GIB_INFO[t].center = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; }
  for (let i = 0; i < pos.count; i++) { const t = si.getX(i), c = GIB_INFO[t].center, d = Math.hypot(pos.getX(i) - c[0], pos.getY(i) - c[1], pos.getZ(i) - c[2]); if (d > GIB_INFO[t].radius) GIB_INFO[t].radius = d; }
  g.userData.types = GIB_INFO.length;
  if (height !== 1.78) g.scale(height / 1.78, height / 1.78, height / 1.78);
  cache.set(key, g); return g;
}

// ---------------------------------------------------------------------------------------------------- appearance
const pickRange = (r, rand) => (Array.isArray(r) ? lerp(r[0], r[1], rand()) : r);
const pickOf = (list, rand) => list[Math.floor(rand() * list.length) % list.length];
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const hexLin = (h) => [srgbToLin(((h >> 16) & 255) / 255), srgbToLin(((h >> 8) & 255) / 255), srgbToLin((h & 255) / 255)];
function jitter(c, amt, rand) { const k = 1 + (rand() - 0.5) * 2 * amt; return [c[0] * k * (1 + (rand() - 0.5) * amt * 0.5), c[1] * k, c[2] * k * (1 + (rand() - 0.5) * amt * 0.5)]; }
/** Random per-instance look for a variant (see data/variants.js). rand() -> [0, 1). Spawn-time only (allocates). */
export function rollAppearance(name, rand = Math.random, out = {}) {
  const V = VARIANTS[name] || VARIANTS.civilian;
  const tone = hexLin(pickOf(V.skinTones ? V.skinTones.map((i) => SKIN_TONES[i]) : SKIN_TONES, rand));
  const pallor = pickRange(V.pallor, rand); // mix towards the dead grey-green
  const dead = hexLin(V.deadTint);
  out.variant = name;
  out.skin = mix3(tone, dead, pallor);
  out.clothA = jitter(hexLin(pickOf(V.shirt, rand)), 0.18, rand);
  out.clothB = jitter(hexLin(pickOf(V.trousers, rand)), 0.15, rand);
  out.decay = pickRange(V.decay, rand); out.blood = pickRange(V.blood, rand);
  out.eyeGlow = pickRange(V.eyeGlow, rand); out.eye = V.eye;
  out.height = pickRange(V.height, rand); out.shape = V.shape;
  out.gear = {};
  for (const g in V.gear) if (rand() < V.gear[g].chance) out.gear[g] = hexLin(pickOf(V.gear[g].tints, rand));
  out.missing = [];
  if (rand() < V.missingLimb) out.missing.push(pickOf(V.missingBones || [7, 10], rand));
  return out;
}
/** Bind-space per-bone girth matrices from { bone: [sx, sy, sz] } (bone names as in variants, or indices). */
export function makeShape(desc, height = 1.78) {
  const out = new Float32Array(NB * 16), rig = createRig({ height });
  const names = ['hips', 'spine', 'chest', 'neck', 'head', 'jaw', 'upperArmL', 'foreArmL', 'handL', 'upperArmR', 'foreArmR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
  for (let b = 0; b < NB; b++) {
    let s = desc && (desc[b] || desc[names[b]] || desc[names[b].replace(/[LR]$/, '')]);
    if (!s) s = [1, 1, 1];
    const j = [rig.rest[b * 3], rig.rest[b * 3 + 1], rig.rest[b * 3 + 2]];
    // bone frame: y along the rest direction (torso bones: world Y), x lateral, z forward
    const yv = b <= 5 ? [0, 1, 0] : norm([rig.dir[b * 3], rig.dir[b * 3 + 1], rig.dir[b * 3 + 2]]);
    let zv = norm(sub([0, 0, 1], mul(yv, yv[2]))); if (!isFinite(zv[0])) zv = [1, 0, 0]; const xv = cross(yv, zv);
    // M = T(j) R diag(s) R^T T(-j)
    const R = [xv, yv, zv], m = new Array(9).fill(0);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { let v = 0; for (let k = 0; k < 3; k++) v += R[k][r] * s[k] * R[k][c]; m[r * 3 + c] = v; }
    const o = b * 16;
    out[o] = m[0]; out[o + 1] = m[3]; out[o + 2] = m[6]; out[o + 3] = 0;
    out[o + 4] = m[1]; out[o + 5] = m[4]; out[o + 6] = m[7]; out[o + 7] = 0;
    out[o + 8] = m[2]; out[o + 9] = m[5]; out[o + 10] = m[8]; out[o + 11] = 0;
    out[o + 12] = j[0] - (m[0] * j[0] + m[1] * j[1] + m[2] * j[2]); out[o + 13] = j[1] - (m[3] * j[0] + m[4] * j[1] + m[5] * j[2]); out[o + 14] = j[2] - (m[6] * j[0] + m[7] * j[1] + m[8] * j[2]); out[o + 15] = 1;
  }
  return out;
}
const _m = new Float32Array(16);
/** mats[offset + b*16 ..] = mats[...] * shape[b] for the 18 bones (in place, no allocation). */
export function shapeSkinMatrices(mats, offset, shape) {
  for (let b = 0; b < NB; b++) {
    const o = offset + b * 16, s = b * 16;
    if (shape[s] === 1 && shape[s + 5] === 1 && shape[s + 10] === 1 && shape[s + 1] === 0 && shape[s + 2] === 0 && shape[s + 6] === 0) continue;
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) _m[c * 4 + r] = mats[o + r] * shape[s + c * 4] + mats[o + 4 + r] * shape[s + c * 4 + 1] + mats[o + 8 + r] * shape[s + c * 4 + 2] + mats[o + 12 + r] * shape[s + c * 4 + 3];
    for (let k = 0; k < 16; k++) mats[o + k] = _m[k];
  }
}
