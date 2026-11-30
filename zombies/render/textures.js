// Procedural PBR texture sets for Breach Night. No image assets: everything is generated at load time from seeded
// noise in typed arrays (no canvas, no Math.random), lazily on first request, and cached.
//
// API
//   QUALITY_SIZE                       { low: 256, medium: 512, high: 1024 }  base edge length in texels
//   SET_NAMES                          ['timber', 'frameWood', 'crateWood', 'gunmetal', 'slideSteel', 'brass', 'polymer',
//                                       'stationMetal', 'glove', 'cloth', 'skin', 'glass', 'ground']
//   SET_INFO[name]                     { scale, tileable, tintable, alpha, about }   static description (see table below)
//   generateSetData(name, baseSize)    pure generator (no three.js objects): { size, map, normal, orm, mask, tintGain }
//                                      Uint8Array RGBA buffers (null where the set has no such layer), row 0 = v 0
//   createTextures({ quality, anisotropy }) -> library
//     library.get(name)                -> set (generated + cached on first call)
//         set.map         sRGB albedo (null for 'skin')
//         set.normalMap   tangent-space normal, OpenGL convention (+Y up), built from the height field with a Sobel filter
//         set.orm         packed: R = ambient occlusion, G = roughness, B = metalness (feeds aoMap/roughnessMap/metalnessMap)
//         set.alphaMap    'glass' only: the orm texture again (three reads alphaMap.g; dirt = opacity = roughness)
//         set.maskMap     'skin' only: R = vein/rot, G = blotch/bruise, B = wetness, A = cavity (1 flat, 0 pore/wrinkle)
//         set.params      { map, normalMap, roughnessMap, metalnessMap, aoMap } ready to spread into MeshStandardMaterial
//         set.size, set.ms (generation time), set.tintable, set.tintGain (multiply a tint by this to land on the tint)
//     library.has(name) / library.generateAll() -> { name: ms, total }
//     library.generateAllAsync(names?, onProgress?)  same, yielding between sets (use this behind the loading screen:
//                                                  a set costs tens of ms, so never let the first get() happen mid-wave)
//     library.configure({ quality, anisotropy })   quality change regenerates the already-built sets IN PLACE (the same
//                                                  THREE.Texture objects, so materials keep working); load/settings time only
//     library.memoryBytes()            GPU estimate of what has been generated: sum of w*h*4*1.33
//     library.timings                  { name: ms } for the sets generated so far
//     library.dispose()                frees every GPU texture and drops the cache
//   textures                           the shared default library (medium, anisotropy 4) used by render/materials.js
//
// Sets (scale = fraction of the base size; all are RepeatWrapping except glass):
//   timber        1    4 barricade planks stacked in V (band k is v in [k/4, (k+1)/4]); U runs along the plank and tiles.
//                      Grain, knots, splits, nail heads near both ends, old blood, weathered edges.
//   frameWood     1    dark varnished door/window frame wood, tiles both ways
//   crateWood     1    pale pine boards (4 across V, seams between them), deliberately low contrast: stencil-ready
//   gunmetal      1    parkerised steel, fine scratches + wear.            map.a = wear break-up noise
//   slideSteel    1    brushed, blued steel (brushing runs along U).       map.a = wear break-up noise
//   brass         1/2  brushed brass with tarnish.                         map.a = wear break-up noise
//   polymer       1/2  stippled polymer, GREYSCALE (tintable).             map.a = wear break-up noise
//   stationMetal  1    painted, chipped, rusty sheet metal. Paint is light grey; map.a = paint mask (1 paint, 0 rust/steel)
//                      so materials.stationMetal(tint) can tint the paint only. Rust runs towards -V (down).
//   glove         1/2  leather grain, GREYSCALE (tintable)
//   cloth         1/2  plain weave + folds + stains, GREYSCALE (tintable)
//   skin          1/2  normalMap (pores, wrinkles) + maskMap, no albedo
//   glass         1/2  dirty pane, NOT tileable (grime gathers at the edges, runs towards -V), no normal map
//   ground        1    yard concrete with cracks, pits and dirt patches
//
// Tunables live in the RECIPES table below. Nothing here runs per frame.
import * as THREE from 'three';

export const QUALITY_SIZE = { low: 256, medium: 512, high: 1024 };

export const SET_INFO = {
  timber: { scale: 1, tileable: true, tintable: false, alpha: null, about: '4 plank bands in V, U along the plank' },
  frameWood: { scale: 1, tileable: true, tintable: false, alpha: null, about: 'dark varnished frame wood' },
  crateWood: { scale: 1, tileable: true, tintable: false, alpha: null, about: 'pale pine boards, stencil-ready' },
  gunmetal: { scale: 1, tileable: true, tintable: false, alpha: 'wear', about: 'parkerised steel' },
  slideSteel: { scale: 1, tileable: true, tintable: false, alpha: 'wear', about: 'brushed blued steel' },
  brass: { scale: 0.5, tileable: true, tintable: false, alpha: 'wear', about: 'brushed brass with tarnish' },
  polymer: { scale: 0.5, tileable: true, tintable: true, alpha: 'wear', about: 'stippled polymer (greyscale)' },
  stationMetal: { scale: 1, tileable: true, tintable: true, alpha: 'paint', about: 'chipped painted sheet metal (paint is tintable)' },
  glove: { scale: 0.5, tileable: true, tintable: true, alpha: null, about: 'leather grain (greyscale)' },
  cloth: { scale: 0.5, tileable: true, tintable: true, alpha: null, about: 'plain weave + stains (greyscale)' },
  skin: { scale: 0.5, tileable: true, tintable: false, alpha: null, about: 'normal + mask (R vein/rot, G blotch, B wet, A cavity)' },
  glass: { scale: 0.5, tileable: false, tintable: false, alpha: null, about: 'dirty pane; orm.g = opacity = roughness' },
  ground: { scale: 1, tileable: true, tintable: false, alpha: null, about: 'yard concrete + dirt' },
};
export const SET_NAMES = Object.keys(SET_INFO);

// ---------------------------------------------------------------------------------------------------------- recipes
const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const RECIPES = {
  // depth = bump height of the full 0..1 height range, in UV units (resolution independent)
  timber: { seed: 0x71b3e5, depth: 0.016, strips: 4, aspect: 7, rings: 5, warp: 3.2, knots: 2, splits: 4, nails: true, blood: 0.6, edge: 0.13,
    early: hex(0x8a6f4f), late: hex(0x4a3220), grey: hex(0x8b867a), knotCol: hex(0x2c1a0e), contrast: 0.85, weather: 0.72, ridge: 0.22, rough: 0.86, grime: 0.3, gloss: 0 },
  frameWood: { seed: 0x2f9a41, depth: 0.008, strips: 1, aspect: 1, rings: 26, warp: 2.4, knots: 2, splits: 3, nails: false, blood: 0, edge: 0,
    early: hex(0x553620), late: hex(0x2c1a0e), grey: hex(0x6e6257), knotCol: hex(0x150b05), contrast: 0.55, weather: 0.3, ridge: 0.12, rough: 0.56, grime: 0.2, gloss: 0.12 },
  crateWood: { seed: 0x5c11d7, depth: 0.007, strips: 4, aspect: 4, rings: 4, warp: 2.4, knots: 1, splits: 1, nails: false, blood: 0, edge: 0.05,
    early: hex(0xb89a6a), late: hex(0x8c6d42), grey: hex(0xa39a86), knotCol: hex(0x5a3d22), contrast: 0.45, weather: 0.25, ridge: 0.1, rough: 0.8, grime: 0.15, gloss: 0 },
  gunmetal: { seed: 0x13c0de, depth: 0.0035, brush: false, scratches: 70, dings: 10, base: hex(0x3d4043), wearCol: hex(0x8f9296), scratchCol: hex(0xb4b7ba), tarnish: false,
    grainC: 0.3, grainH: 0.55, brushC: 0, brushH: 0, rough: 0.64, roughVar: 0.16, wearRough: 0.4, metal: 0.7, wearLo: 0.55, wearHi: 0.95, wearAmt: 0.3 },
  slideSteel: { seed: 0x51de57, depth: 0.003, brush: true, scratches: 50, dings: 5, base: hex(0x464d59), wearCol: hex(0x9299a3), scratchCol: hex(0xc3c8ce), tarnish: false,
    grainC: 0.08, grainH: 0.1, brushC: 0.32, brushH: 0.8, rough: 0.36, roughVar: 0.06, wearRough: 0.26, metal: 1, wearLo: 0.55, wearHi: 0.95, wearAmt: 0.3 },
  brass: { seed: 0xb7a55, depth: 0.003, brush: true, scratches: 40, dings: 4, base: hex(0xd0aa58), wearCol: hex(0xecd28a), scratchCol: hex(0xf6e6ae), tarnish: true, tarnishCol: hex(0x7a5a2a),
    grainC: 0.06, grainH: 0.1, brushC: 0.16, brushH: 0.6, rough: 0.3, roughVar: 0.06, wearRough: 0.2, metal: 1, wearLo: 0.7, wearHi: 0.9, wearAmt: 0.5 },
  polymer: { seed: 0x901f3e, depth: 0.006, cells: 40 },
  stationMetal: { seed: 0x57a710, depth: 0.007 },
  glove: { seed: 0x610fe5, depth: 0.004, cells: 46 },
  cloth: { seed: 0xc1074, depth: 0.006, threads: 48 },
  skin: { seed: 0x5c1a2b, depth: 0.007, cells: 44 },
  glass: { seed: 0x61a55, depth: 0 },
  ground: { seed: 0x6a04d, depth: 0.012 },
};

// ---------------------------------------------------------------------------------------------------------- maths
const TAU = Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
function mulberry32(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** One octave of tileable gradient noise (fx by fy lattice cells across the tile) accumulated into out with weight w. */
function octave(out, N, fx, fy, seed, w) {
  const n = fx * fy, gx = new Float32Array(n), gy = new Float32Array(n), r = mulberry32(Math.imul(seed | 0, 0x9E3779B1) ^ Math.imul(fx, 73856093) ^ Math.imul(fy, 19349663));
  for (let i = 0; i < n; i++) { const a = r() * TAU; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
  const X0 = new Int32Array(N), X1 = new Int32Array(N), FX = new Float32Array(N), U = new Float32Array(N);
  for (let x = 0; x < N; x++) { const g = x * fx / N, i0 = Math.floor(g), f = g - i0; X0[x] = i0 % fx; X1[x] = (i0 + 1) % fx; FX[x] = f; U[x] = f * f * f * (f * (f * 6 - 15) + 10); }
  for (let y = 0, k = 0; y < N; y++) {
    const g = y * fy / N, i0 = Math.floor(g), f = g - i0, f1 = f - 1, v = f * f * f * (f * (f * 6 - 15) + 10), r0 = (i0 % fy) * fx, r1 = ((i0 + 1) % fy) * fx;
    for (let x = 0; x < N; x++, k++) {
      const a0 = r0 + X0[x], a1 = r0 + X1[x], b0 = r1 + X0[x], b1 = r1 + X1[x], fxx = FX[x], fx1 = fxx - 1, u = U[x];
      const p = gx[a0] * fxx + gy[a0] * f, q = gx[a1] * fx1 + gy[a1] * f, s = gx[b0] * fxx + gy[b0] * f1, t = gx[b1] * fx1 + gy[b1] * f1;
      const top = p + (q - p) * u, bot = s + (t - s) * u;
      out[k] += (top + (bot - top) * v) * w;
    }
  }
}
/** Tileable fractal noise normalised to exactly 0..1. fx/fy = lattice cells across the tile for the first octave (anisotropic when they differ). */
function fbm(N, fx, fy, oct, seed, gain = 0.5) {
  const out = new Float32Array(N * N), half = N >> 1, M = N >> 2; let w = 1, low = null;
  for (let o = 0; o < oct; o++) {
    const ax = Math.min(fx << o, half), ay = Math.min(fy << o, half);
    if (M >= 32 && ax * 8 <= M && ay * 8 <= M) { if (!low) low = new Float32Array(M * M); octave(low, M, ax, ay, seed + o * 131, w); } // broad octaves: quarter resolution (>= 8 samples per cell), upsampled once
    else octave(out, N, ax, ay, seed + o * 131, w);
    w *= gain; if (ax === half && ay === half) break;
  }
  if (low) { // bilinear, wrapping; low-res sample j sits exactly on full-res texel 4j
    const J0 = new Int32Array(N), J1 = new Int32Array(N), T = new Float32Array(N);
    for (let x = 0; x < N; x++) { J0[x] = x >> 2; J1[x] = ((x >> 2) + 1) % M; T[x] = (x & 3) * 0.25; }
    for (let y = 0, k = 0; y < N; y++) { const r0 = J0[y] * M, r1 = J1[y] * M, ty = T[y];
      for (let x = 0; x < N; x++, k++) { const a = low[r0 + J0[x]], b = low[r0 + J1[x]], c = low[r1 + J0[x]], d = low[r1 + J1[x]], tx = T[x], top = a + (b - a) * tx; out[k] += top + (c + (d - c) * tx - top) * ty; } }
  }
  let lo = Infinity, hi = -Infinity; for (let i = 0; i < out.length; i++) { const v = out[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const k = 1 / (hi - lo || 1); for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) * k;
  return out;
}
/** Tileable cellular noise: distances (in cell units) to the nearest and second nearest feature point. */
function worley(N, cells, seed, jitter = 1) {
  const r = mulberry32(seed), n = cells * cells, px = new Float32Array(n), py = new Float32Array(n), f1 = new Float32Array(N * N), f2 = new Float32Array(N * N);
  for (let i = 0; i < n; i++) { px[i] = 0.5 + (r() - 0.5) * jitter; py[i] = 0.5 + (r() - 0.5) * jitter; }
  for (let y = 0, k = 0; y < N; y++) {
    const gy = y * cells / N, cy = Math.floor(gy);
    for (let x = 0; x < N; x++, k++) {
      const gx = x * cells / N, cx = Math.floor(gx); let d1 = 9, d2 = 9;
      for (let oy = -1; oy <= 1; oy++) { const yy = cy + oy, row = ((yy + cells) % cells) * cells;
        for (let ox = -1; ox <= 1; ox++) { const xx = cx + ox, c = row + (xx + cells) % cells, dx = xx + px[c] - gx, dy = yy + py[c] - gy, d = dx * dx + dy * dy; if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d; } }
      f1[k] = Math.sqrt(d1); f2[k] = Math.sqrt(d2);
    }
  }
  return { f1, f2 };
}
/** Smooth elliptical bump, max-blended, wrapping. Centre and radii in UV. */
function stamp(f, N, cx, cy, rx, ry, amp) {
  const x0 = Math.floor((cx - rx) * N), x1 = Math.ceil((cx + rx) * N), y0 = Math.floor((cy - ry) * N), y1 = Math.ceil((cy + ry) * N);
  for (let y = y0; y <= y1; y++) { const dy = (y / N - cy) / ry, row = (((y % N) + N) % N) * N;
    for (let x = x0; x <= x1; x++) { const dx = (x / N - cx) / rx, d = dx * dx + dy * dy; if (d >= 1) continue; const v = amp * (1 - d) * (1 - d), i = row + ((x % N) + N) % N; if (v > f[i]) f[i] = v; } }
}
/** Anti-aliased line, max-blended, wrapping. Ends and width in UV (width 0 = hairline). taper thins and fades both ends. */
function stroke(f, N, x0, y0, x1, y1, w, amp, taper) {
  const len = Math.hypot(x1 - x0, y1 - y0) * N, hw0 = Math.max(0.55, w * N * 0.5), steps = Math.max(1, Math.ceil(len / Math.max(0.5, hw0 * 0.5))), R = Math.ceil(hw0 + 1);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps, cx = (x0 + (x1 - x0) * t) * N, cy = (y0 + (y1 - y0) * t) * N, e = taper ? Math.sqrt(Math.sin(Math.PI * t)) : 1, hw = taper ? Math.max(0.55, hw0 * (0.25 + 0.75 * e)) : hw0, a = amp * (taper ? 0.3 + 0.7 * e : 1);
    const ix = Math.round(cx), iy = Math.round(cy);
    for (let dy = -R; dy <= R; dy++) { const row = ((((iy + dy) % N) + N) % N) * N;
      for (let dx = -R; dx <= R; dx++) { const d = Math.hypot(ix + dx - cx, iy + dy - cy), v = a * clamp01(hw + 0.5 - d); if (v <= 0) continue; const i = row + (((ix + dx) % N) + N) % N; if (v > f[i]) f[i] = v; } }
  }
}
/** Drags a mask towards -V (down) with exponential decay: rust runs and dirt drips. */
function smearDown(src, N, decay, wrap) {
  const out = new Float32Array(N * N);
  for (let x = 0; x < N; x++) { let c = 0; for (let pass = wrap ? 0 : 1; pass < 2; pass++) for (let y = N - 1; y >= 0; y--) { const i = y * N + x, s = src[i]; c = s > c ? s : c * decay; out[i] = c; } }
  return out;
}
/** Runs px(i, x, y, o) for every texel. o = [r, g, b, mapAlpha, height, ao, roughness, metalness], colours in sRGB 0..1. */
function bake(N, px) {
  const map = new Uint8ClampedArray(N * N * 4), orm = new Uint8ClampedArray(N * N * 4), h = new Float32Array(N * N), o = new Float32Array(8);
  for (let y = 0, i = 0, k = 0; y < N; y++) for (let x = 0; x < N; x++, i++, k += 4) {
    o[3] = 1; px(i, x, y, o);
    map[k] = o[0] * 255; map[k + 1] = o[1] * 255; map[k + 2] = o[2] * 255; map[k + 3] = o[3] * 255;
    orm[k] = o[5] * 255; orm[k + 1] = o[6] * 255; orm[k + 2] = o[7] * 255; orm[k + 3] = 255; h[i] = o[4];
  }
  return { map: new Uint8Array(map.buffer), orm: new Uint8Array(orm.buffer), h };
}
/** Sobel normal map from a wrapping height field. depth = height of the 0..1 range in UV units. Row 0 = v 0, +Y up (OpenGL). */
function normalFromHeight(h, N, depth) {
  const out = new Uint8Array(N * N * 4), s = depth * N / 8;
  for (let y = 0, k = 0; y < N; y++) {
    const ym = ((y + N - 1) % N) * N, y0 = y * N, yp = ((y + 1) % N) * N;
    for (let x = 0; x < N; x++, k += 4) {
      const xm = (x + N - 1) % N, xp = (x + 1) % N;
      const a = h[ym + xm], b = h[ym + x], c = h[ym + xp], d = h[y0 + xm], e = h[y0 + xp], f = h[yp + xm], g = h[yp + x], i = h[yp + xp];
      const nx = -((c + 2 * e + i) - (a + 2 * d + f)) * s, ny = -((f + 2 * g + i) - (a + 2 * b + c)) * s, l = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      out[k] = 127.5 + nx * l; out[k + 1] = 127.5 + ny * l; out[k + 2] = 127.5 + l; out[k + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------- generators
function genWood(N, P) {
  const seed = P.seed, rnd = mulberry32(seed), S = P.strips, av = P.aspect / S;
  const warp = fbm(N, 2, 2 * S, 2, seed + 11), fib = fbm(N, 8, 128, 3, seed + 12, 0.6), tone = fbm(N, 3, 4, 3, seed + 13), grime = fbm(N, 6, 6, 3, seed + 14);
  const knot = new Float32Array(N * N), split = new Float32Array(N * N), nail = new Float32Array(N * N), gore = new Float32Array(N * N);
  const shX = [], shY = [], stripTone = [], stripHue = [];
  for (let s = 0; s < S; s++) {
    shX.push((rnd() * N) | 0); shY.push((rnd() * N) | 0); stripTone.push(S > 1 ? 0.86 + rnd() * 0.28 : 1); stripHue.push(S > 1 ? rnd() - 0.5 : 0);
    const v0 = s / S, vh = 1 / S;
    for (let k = 0; k < P.knots; k++) if (rnd() < 0.75) { const r = 0.014 + rnd() * 0.02; stamp(knot, N, rnd(), v0 + (0.3 + rnd() * 0.4) * vh, r * 1.6, Math.min(r * av, vh * 0.28), 1); }
    for (let k = 0; k < P.splits; k++) { const u = rnd(), v = v0 + (0.14 + rnd() * 0.72) * vh, len = 0.06 + rnd() * rnd() * 0.4; stroke(split, N, u, v, u + len, v + (rnd() - 0.5) * 0.05 * vh, 0.0015 + rnd() * 0.004, 0.6 + rnd() * 0.4, true); }
    if (P.nails) for (let e = 0; e < 2; e++) for (let k = 0; k < 2; k++) { const u = (e ? 0.945 : 0.055) + (rnd() - 0.5) * 0.014, v = v0 + ((k ? 0.72 : 0.28) + (rnd() - 0.5) * 0.1) * vh;
      stamp(nail, N, u, v - 0.012 * av, 0.03, 0.045 * av, 0.42); stamp(nail, N, u, v, 0.02, 0.02 * av, 1); } // rust halo dragged down the board, then the head
    if (rnd() < P.blood) { const u = rnd(), v = v0 + (0.3 + rnd() * 0.4) * vh; stamp(gore, N, u, v, 0.09, 0.06 * av, 1); for (let k = 0; k < 14; k++) { const r = 0.004 + rnd() * rnd() * 0.03; stamp(gore, N, u + (rnd() - 0.5) * 0.3, v + (rnd() - 0.5) * 0.7 * vh, r * 1.5, r * av, 0.5 + rnd() * 0.5); } }
  }
  const E = P.early, L = P.late, G = P.grey, K = P.knotCol;
  const out = bake(N, (i, x, y, o) => {
    const sy = y * S / N, st = sy | 0, vl = sy - st, j = ((y + shY[st]) % N) * N + (x + shX[st]) % N;
    const f = fib[j], t = tone[j], g = grime[j], kn = knot[i], sp = split[i], nv = nail[i];
    const ring = vl * P.rings + (warp[j] - 0.5) * P.warp + kn * 3.2 + f * 0.12, saw = ring - Math.floor(ring);
    const late = sstep(0.35, 0.8, saw) * (1 - sstep(0.88, 1, saw)), core = sstep(0.5, 0.8, kn);
    const e = P.edge > 0 ? 1 - sstep(0, P.edge, Math.min(vl, 1 - vl) + (f - 0.5) * P.edge * 0.7) : 0;
    const head = sstep(0.5, 0.62, nv), halo = sstep(0.03, 0.4, nv) * (1 - head) * (0.5 + g);
    const bl = sstep(0.4, 0.5, gore[i] * (0.25 + 1.3 * g) + (f - 0.5) * 0.08);
    const k = late * P.contrast, v = (0.8 + 0.4 * f) * (0.86 + 0.28 * t) * stripTone[st], hue = stripHue[st] * 0.08;
    let r = (E[0] + (L[0] - E[0]) * k) * v * (1 + hue), gg = (E[1] + (L[1] - E[1]) * k) * v, b = (E[2] + (L[2] - E[2]) * k) * v * (1 - hue);
    const w = P.weather * sstep(0.3, 0.8, t * 0.7 + f * 0.5 - late * 0.25), gv = 0.75 + 0.5 * f;                      // silvery weathering on the proud fibres
    r += (G[0] * gv - r) * w; gg += (G[1] * gv - gg) * w; b += (G[2] * gv - b) * w;
    r += (K[0] - r) * core * 0.85; gg += (K[1] - gg) * core * 0.85; b += (K[2] - b) * core * 0.85;
    const dirt = 1 - P.grime * sstep(0.5, 0.9, g * (0.5 + f)) - 0.5 * e; r *= dirt; gg *= dirt; b *= dirt;
    r += (0.34 - r) * halo * 0.7; gg += (0.15 - gg) * halo * 0.7; b += (0.06 - b) * halo * 0.7;                        // rust stain
    r += (0.17 - r) * bl * 0.88; gg += (0.028 - gg) * bl * 0.88; b += (0.022 - b) * bl * 0.88;                         // dried blood
    const dark = 1 - 0.9 * sp; r *= dark; gg *= dark; b *= dark;
    const steel = 0.27 + 0.16 * g; r += (steel * 1.06 - r) * head; gg += (steel - gg) * head; b += (steel * 0.93 - b) * head;
    o[0] = r; o[1] = gg; o[2] = b;
    o[4] = 0.5 + (f - 0.5) * 0.4 + late * P.ridge - sp * 0.5 - e * 0.4 - core * 0.05 + head * 0.22 - bl * 0.03;
    o[5] = 1 - 0.8 * sp - 0.55 * e * e - 0.25 * halo - 0.15 * core;
    o[6] = (P.rough + (f - 0.5) * 0.16 - late * P.gloss + w * 0.08) * (1 - 0.42 * bl) * (1 - 0.4 * head);
    o[7] = head * 0.85;
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

function genMetal(N, P) {
  const seed = P.seed, rnd = mulberry32(seed);
  const micro = fbm(N, 80, 80, 2, seed + 1), brush = P.brush ? fbm(N, 3, 180, 2, seed + 2, 0.7) : null, wearF = fbm(N, 3, 3, 4, seed + 3), blot = P.tarnish ? fbm(N, 3, 3, 4, seed + 4) : null;
  const scr = new Float32Array(N * N), ding = new Float32Array(N * N);
  for (let k = 0; k < P.scratches; k++) { const u = rnd(), v = rnd(), a = P.brush ? (rnd() - 0.5) * 0.5 : rnd() * Math.PI, len = 0.02 + rnd() * rnd() * 0.3; stroke(scr, N, u, v, u + Math.cos(a) * len, v + Math.sin(a) * len, rnd() < 0.12 ? 0.003 : 0, 0.15 + rnd() * 0.5, true); }
  for (let k = 0; k < P.dings; k++) { const r = 0.006 + rnd() * 0.014; stamp(ding, N, rnd(), rnd(), r, r, 0.5 + rnd() * 0.5); }
  const B = P.base, W = P.wearCol, SC = P.scratchCol, T = P.tarnishCol;
  const out = bake(N, (i, x, y, o) => {
    const m = micro[i], br = brush ? brush[i] : 0.5, s = scr[i], d = ding[i], wf = wearF[i];
    const w = sstep(P.wearLo, P.wearHi, wf + (m - 0.5) * 0.3 + s * 0.2 + d * 0.3) * P.wearAmt, tar = blot ? sstep(0.4, 0.9, blot[i] + (m - 0.5) * 0.15) * 0.65 * (1 - w) : 0;
    const v = 1 + (m - 0.5) * P.grainC + (br - 0.5) * P.brushC;
    let r = B[0] * v, g = B[1] * v, b = B[2] * v;
    if (T) { r += (T[0] - r) * tar * 0.8; g += (T[1] - g) * tar * 0.8; b += (T[2] - b) * tar * 0.8; }
    r += (W[0] * v - r) * w; g += (W[1] * v - g) * w; b += (W[2] * v - b) * w;
    const sk = s * 0.85; r += (SC[0] - r) * sk; g += (SC[1] - g) * sk; b += (SC[2] - b) * sk;
    o[0] = r; o[1] = g; o[2] = b; o[3] = clamp01(0.5 + (wf - 0.5) * 1.5 + (m - 0.5) * 0.5 + s * 0.4);
    o[4] = 0.5 + (m - 0.5) * P.grainH + (br - 0.5) * P.brushH - s * 0.4 - d * 0.45 - tar * 0.04;
    o[5] = 1 - 0.3 * s - 0.35 * d;
    const rough = P.rough + (m - 0.5) * P.roughVar + (br - 0.5) * 0.1 + tar * 0.25;
    o[6] = rough + (P.wearRough - rough) * Math.max(w, sk);
    o[7] = (P.metal + (1 - P.metal) * Math.max(w, sk)) * (1 - 0.12 * tar);
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

function genPolymer(N, P) {
  const seed = P.seed, W = worley(N, P.cells, seed + 1, 0.6), micro = fbm(N, 64, 64, 2, seed + 2), wearF = fbm(N, 3, 3, 3, seed + 3);
  const out = bake(N, (i, x, y, o) => {
    const m = micro[i], wf = wearF[i], bump = 1 - sstep(0.16, 0.48, W.f1[i]), w = sstep(0.55, 0.8, wf), top = bump * (1 - 0.65 * w);
    const grey = 0.72 + (m - 0.5) * 0.12 + bump * 0.1 * (0.4 + w) - (1 - bump) * 0.07;
    o[0] = o[1] = o[2] = grey; o[3] = clamp01(0.5 + (wf - 0.5) * 1.5 + bump * 0.2 + (m - 0.5) * 0.4);
    o[4] = 0.25 + top * 0.6 + (m - 0.5) * 0.14;
    o[5] = 0.72 + 0.28 * bump;
    o[6] = 0.84 - bump * 0.1 - w * bump * 0.32 + (m - 0.5) * 0.1;
    o[7] = 0;
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

function genGlove(N, P) {
  const seed = P.seed, W = worley(N, P.cells, seed + 1, 0.95), micro = fbm(N, 64, 64, 2, seed + 2), wearF = fbm(N, 3, 3, 3, seed + 3), crease = fbm(N, 3, 14, 3, seed + 4);
  const out = bake(N, (i, x, y, o) => {
    const m = micro[i], cell = sstep(0.0, 0.22, W.f2[i] - W.f1[i]), w = sstep(0.52, 0.8, wearF[i]), cr = Math.abs(crease[i] * 2 - 1), fold = (1 - sstep(0.0, 0.05, cr)) * 0.6;
    const grey = (0.66 + cell * 0.08 + (m - 0.5) * 0.1 + w * 0.1) * (1 - 0.3 * fold);
    o[0] = o[1] = o[2] = grey;
    o[4] = 0.4 + cell * 0.3 * (1 - 0.5 * w) + (m - 0.5) * 0.14 - fold * 0.3;
    o[5] = (0.82 + 0.18 * cell) * (1 - 0.3 * fold);
    o[6] = 0.78 - cell * 0.16 - w * 0.2 + (m - 0.5) * 0.1 + fold * 0.1;
    o[7] = 0;
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

function genCloth(N, P) {
  const seed = P.seed, rnd = mulberry32(seed), T = P.threads, fold = fbm(N, 3, 3, 3, seed + 1), fuzz = fbm(N, 96, 96, 1, seed + 2), stainF = fbm(N, 4, 4, 4, seed + 3), dirt = fbm(N, 9, 9, 3, seed + 4);
  const tw = new Float32Array(T), th = new Float32Array(T), spat = new Float32Array(N * N);
  for (let i = 0; i < T; i++) { tw[i] = 0.78 + rnd() * 0.44; th[i] = 0.78 + rnd() * 0.44; }
  for (let k = 0; k < 3; k++) { const u = rnd(), v = rnd(); for (let j = 0; j < 12; j++) { const r = 0.006 + rnd() * rnd() * 0.05; stamp(spat, N, u + (rnd() - 0.5) * 0.25, v + (rnd() - 0.5) * 0.25, r, r, 0.5 + rnd() * 0.5); } }
  const out = bake(N, (i, x, y, o) => {
    const gu = x * T / N, gv = y * T / N, iu = gu | 0, iv = gv | 0, a = Math.sin(Math.PI * (gu - iu)), b = Math.sin(Math.PI * (gv - iv)), over = (iu + iv) & 1;
    const hh = Math.sqrt(over ? a * (0.45 + 0.55 * b) : b * (0.45 + 0.55 * a)) * (over ? tw[iu] : th[iv]), fz = fuzz[i];
    const st = Math.max(sstep(0.58, 0.92, stainF[i] + (dirt[i] - 0.5) * 0.25), sstep(0.2, 0.6, spat[i] * (0.5 + dirt[i])));
    const grey = (0.6 + 0.3 * hh + (fz - 0.5) * 0.12) * (0.9 + 0.2 * dirt[i]) * (1 - 0.45 * st);
    o[0] = o[1] = o[2] = grey;
    o[4] = 0.15 + 0.5 * hh + (fold[i] - 0.5) * 0.6 + (fz - 0.5) * 0.08;
    o[5] = 0.55 + 0.45 * hh;
    o[6] = 0.94 - st * 0.32 + (fz - 0.5) * 0.08;
    o[7] = 0;
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

function genSkin(N, P) {
  const seed = P.seed, W = worley(N, P.cells, seed + 1, 0.9), wr = fbm(N, 3, 11, 3, seed + 2), lump = fbm(N, 5, 5, 3, seed + 3), v1 = fbm(N, 4, 4, 3, seed + 4, 0.45), v2 = fbm(N, 9, 9, 3, seed + 5, 0.45);
  const blotch = fbm(N, 3, 3, 3, seed + 6), wet = fbm(N, 8, 8, 4, seed + 7), rot = fbm(N, 6, 6, 4, seed + 8);
  const h = new Float32Array(N * N), mask = new Uint8ClampedArray(N * N * 4);
  for (let i = 0, k = 0; i < h.length; i++, k += 4) {
    const f1 = W.f1[i], edge = W.f2[i] - f1, pore = 1 - sstep(0.0, 0.24, f1), line = 1 - sstep(0.0, 0.1, edge), w1 = 1 - Math.abs(wr[i] * 2 - 1), w2 = w1 * w1, w8 = w2 * w2 * w2 * w2, wrinkle = w8 * w2;
    const rt = sstep(0.62, 0.8, rot[i]);                                                                         // rot: pitted, raised rim
    h[i] = 0.6 - pore * 0.45 - line * 0.22 - wrinkle * 0.4 + (lump[i] - 0.5) * 0.35 - rt * 0.25 * (0.5 + lump[i]);
    const a1 = 1 - Math.abs(v1[i] * 2 - 1), a2 = a1 * a1, a4 = a2 * a2, b1 = 1 - Math.abs(v2[i] * 2 - 1), b2 = b1 * b1, b4 = b2 * b2;
    const vein = Math.max(a4 * a4 * a4 * a2, b4 * b4 * b4 * 0.55 * sstep(0.35, 0.6, v1[i]));                                  // ridged noise ^14 / ^12: thin branching lines
    mask[k] = Math.max(vein, rt * 0.75) * 255; mask[k + 1] = sstep(0.42, 0.75, blotch[i]) * 255; mask[k + 2] = (wet[i] * 0.75 + rt * 0.25) * 255;
    mask[k + 3] = (1 - Math.max(pore * 0.6, line * 0.5, wrinkle, rt * 0.6)) * 255;
  }
  return { map: null, orm: null, normal: normalFromHeight(h, N, P.depth), mask: new Uint8Array(mask.buffer) };
}

function genStation(N, P) {
  const seed = P.seed, rnd = mulberry32(seed), chipF = fbm(N, 6, 6, 5, seed + 1, 0.55), rustF = fbm(N, 5, 5, 3, seed + 2), fine = fbm(N, 56, 56, 2, seed + 3), run = fbm(N, 56, 3, 2, seed + 4), dent = fbm(N, 2, 2, 2, seed + 5), dirtF = fbm(N, 4, 7, 3, seed + 6);
  const scr = new Float32Array(N * N), chip = new Float32Array(N * N);
  for (let k = 0; k < 26; k++) { const u = rnd(), v = rnd(), a = rnd() * Math.PI, len = 0.03 + rnd() * rnd() * 0.3; stroke(scr, N, u, v, u + Math.cos(a) * len, v + Math.sin(a) * len, rnd() < 0.3 ? 0.004 : 0.0012, 0.5 + rnd() * 0.5, true); }
  for (let i = 0; i < chip.length; i++) chip[i] = Math.max(sstep(0.655, 0.675, chipF[i] + (fine[i] - 0.5) * 0.05), sstep(0.35, 0.6, scr[i]));
  const drip = smearDown(chip, N, Math.pow(0.5, 1 / (0.045 * N)), true);                                            // half-life 4.5% of the tile
  const out = bake(N, (i, x, y, o) => {
    const c = chip[i], fn = fine[i], rf = rustF[i], rust = c * sstep(0.3, 0.55, rf + (fn - 0.5) * 0.3), bare = c - rust;
    const stain = (1 - c) * Math.max(sstep(0.61, 0.665, chipF[i]) * 0.7, drip[i] * sstep(0.45, 0.8, run[i]) * 0.6), dirt = sstep(0.5, 0.85, dirtF[i]) * 0.3;
    let r = 0.8 + (fn - 0.5) * 0.05 - dirt * 0.25, g = r, b = r;                                                    // paint: light grey so the tint decides the colour
    r += (0.3 - r) * stain; g += (0.14 - g) * stain; b += (0.06 - b) * stain;
    const rv = 0.7 + 0.6 * fn; r += (0.36 * rv - r) * rust; g += (0.17 * rv - g) * rust; b += (0.07 * rv - b) * rust;
    const sv = 0.42 + 0.14 * fn; r += (sv - r) * bare; g += (sv - g) * bare; b += (sv * 1.03 - b) * bare;
    o[0] = r; o[1] = g; o[2] = b; o[3] = (1 - c) * (1 - 0.3 * stain);
    o[4] = 0.5 + (dent[i] - 0.5) * 0.5 + (1 - c) * 0.16 + rust * (fn - 0.3) * 0.3 + (fn - 0.5) * 0.03;
    o[5] = 1 - 0.3 * c - 0.2 * stain;
    o[6] = 0.4 + dirt * 0.5 + stain * 0.35 + (fn - 0.5) * 0.08 + rust * 0.5 + bare * 0.02;
    o[7] = bare * 0.95;
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

function genGlass(N, P) {
  const seed = P.seed, rnd = mulberry32(seed), film = fbm(N, 4, 4, 4, seed + 1), run = fbm(N, 72, 2, 2, seed + 2), dust = fbm(N, 100, 100, 1, seed + 3), edgeN = fbm(N, 9, 9, 3, seed + 4);
  const smudge = new Float32Array(N * N), grime = new Float32Array(N * N);
  for (let k = 0; k < 5; k++) { let u = 0.15 + rnd() * 0.7, v = 0.15 + rnd() * 0.7, a = rnd() * TAU; const w = 0.035 + rnd() * 0.04;      // wipe arcs and palm smears
    for (let s = 0; s < 6; s++) { const u2 = u + Math.cos(a) * 0.06, v2 = v + Math.sin(a) * 0.06; stroke(smudge, N, clamp01(u), clamp01(v), clamp01(u2), clamp01(v2), w, 0.35 + rnd() * 0.25, false); u = u2; v = v2; a += 0.35; } }
  for (let y = 0, i = 0; y < N; y++) for (let x = 0; x < N; x++, i++) { const u = (x + 0.5) / N, v = (y + 0.5) / N, e = Math.min(u, 1 - u, v, 1 - v) + (edgeN[i] - 0.5) * 0.12, low = 1 - sstep(0.0, 0.3, v + (edgeN[i] - 0.5) * 0.2);
    grime[i] = clamp01((1 - sstep(0.0, 0.17, e)) + low * 0.45); }
  const drip = smearDown(grime, N, Math.pow(0.5, 1 / (0.1 * N)), false);
  const out = bake(N, (i, x, y, o) => {
    const fl = film[i], st = sstep(0.62, 0.85, run[i]), spk = sstep(0.8, 0.95, dust[i]);
    const d = clamp01(grime[i] * 0.72 + drip[i] * st * 0.35 + sstep(0.5, 0.9, fl) * 0.2 + st * 0.04 * (0.3 + fl) + spk * 0.2 + smudge[i] * 0.22 * (0.5 + fl));
    o[0] = 0.66 + (0.47 - 0.66) * d; o[1] = 0.76 + (0.44 - 0.76) * d; o[2] = 0.77 + (0.37 - 0.77) * d;
    o[4] = 0.5; o[5] = 1; o[6] = 0.06 + 0.68 * d; o[7] = 0;                                                       // G: opacity and roughness in one channel
  });
  return { map: out.map, orm: out.orm, normal: null };
}

function genGround(N, P) {
  const seed = P.seed, rnd = mulberry32(seed), base = fbm(N, 4, 4, 4, seed + 1), fine = fbm(N, 72, 72, 2, seed + 2), crackF = fbm(N, 3, 3, 4, seed + 3, 0.36), dirtF = fbm(N, 3, 3, 3, seed + 4), peb = fbm(N, 28, 28, 2, seed + 5), stainF = fbm(N, 6, 6, 3, seed + 6);
  const pit = new Float32Array(N * N), crk = new Float32Array(N * N);
  for (let y = 0, i = 0; y < N; y++) for (let x = 0; x < N; x++, i++) { // level-set cracks: distance to the 0.5 contour = |c - 0.5| / |grad c|, so the line keeps its width
    const c = crackF[i], gx = (crackF[y * N + (x + 1) % N] - crackF[y * N + (x + N - 1) % N]) * N * 0.5, gy = (crackF[((y + 1) % N) * N + x] - crackF[((y + N - 1) % N) * N + x]) * N * 0.5;
    const d = Math.abs(c - 0.5) / (Math.hypot(gx, gy) + 0.3), w = 0.0008 + 0.0035 * stainF[i] * stainF[i];
    crk[i] = (1 - sstep(w * 0.4, w, d)) * sstep(0.38, 0.55, dirtF[(i + (N >> 1) * N + (N >> 2)) % (N * N)]);                                    // and they come and go
  }
  for (let k = 0; k < 220; k++) { const r = 0.002 + rnd() * rnd() * 0.009; stamp(pit, N, rnd(), rnd(), r, r, 0.4 + rnd() * 0.6); }
  const out = bake(N, (i, x, y, o) => {
    const bs = base[i], fn = fine[i], cv = 1 - Math.abs(crackF[i] * 2 - 1), crack = crk[i], near = sstep(0.9, 0.99, cv);
    const dirt = sstep(0.5, 0.78, dirtF[i] + near * 0.1 + (fn - 0.5) * 0.16), p = pit[i] * (1 - dirt), pb = sstep(0.6, 0.8, peb[i]) * dirt, stain = sstep(0.55, 0.8, stainF[i]) * (1 - dirt);
    const v = 0.8 + bs * 0.36 + (fn - 0.5) * 0.22;
    let r = 0.41 * v, g = 0.4 * v, b = 0.38 * v;
    r *= 1 - 0.3 * stain; g *= 1 - 0.3 * stain; b *= 1 - 0.27 * stain;
    const dv = 0.75 + 0.5 * fn + pb * 0.35; r += (0.25 * dv - r) * dirt; g += (0.205 * dv - g) * dirt; b += (0.155 * dv - b) * dirt;
    const dark = (1 - 0.85 * crack) * (1 - 0.45 * p); r *= dark; g *= dark; b *= dark;
    o[0] = r; o[1] = g; o[2] = b;
    o[4] = 0.5 + (bs - 0.5) * 0.3 + (fn - 0.5) * 0.12 - crack * 0.5 - p * 0.3 + dirt * (0.06 + pb * 0.2 + (fn - 0.5) * 0.15);
    o[5] = 1 - 0.75 * crack - 0.4 * p;
    o[6] = 0.88 + (fn - 0.5) * 0.14 + dirt * 0.08 - stain * 0.12;
    o[7] = 0;
  });
  return { map: out.map, orm: out.orm, normal: normalFromHeight(out.h, N, P.depth) };
}

const GENERATORS = { timber: genWood, frameWood: genWood, crateWood: genWood, gunmetal: genMetal, slideSteel: genMetal, brass: genMetal, polymer: genPolymer, stationMetal: genStation, glove: genGlove, cloth: genCloth, skin: genSkin, glass: genGlass, ground: genGround };

/** Pure generator: typed arrays only. baseSize is the quality edge length (256/512/1024); the set's own scale is applied to it. */
export function generateSetData(name, baseSize = QUALITY_SIZE.medium) {
  const info = SET_INFO[name]; if (!info) throw new Error(`textures: unknown set "${name}"`);
  const size = Math.max(32, Math.round(baseSize * info.scale)), d = GENERATORS[name](size, RECIPES[name]);
  let tintGain = 1;
  if (info.tintable && d.map) { // mean linear luminance of the (paint part of the) albedo, so tint * gain lands on the tint
    let sum = 0, wsum = 0; for (let k = 0; k < d.map.length; k += 64) { const a = info.alpha === 'paint' ? d.map[k + 3] / 255 : 1, c = d.map[k + 1] / 255; sum += (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * a; wsum += a; }
    tintGain = wsum / (sum || 1);
  }
  return { size, map: d.map, normal: d.normal, orm: d.orm, mask: d.mask || null, tintGain };
}

// ---------------------------------------------------------------------------------------------------------- library
function makeTexture(data, size, srgb, repeat, anisotropy, name) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.name = name; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = anisotropy; t.needsUpdate = true;
  return t;
}
const LAYERS = [['map', 'map', true], ['normalMap', 'normal', false], ['orm', 'orm', false], ['maskMap', 'mask', false]]; // set key, data key, sRGB

export function createTextures({ quality = 'medium', anisotropy = 4 } = {}) {
  const sets = new Map(), timings = {};
  let base = typeof quality === 'number' ? quality : QUALITY_SIZE[quality] || QUALITY_SIZE.medium, aniso = anisotropy;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  function build(name, existing) {
    const t0 = now(), info = SET_INFO[name], d = generateSetData(name, base), set = existing || { name, tintable: info.tintable };
    for (const [key, dkey, srgb] of LAYERS) {
      if (!d[dkey]) { if (!existing) set[key] = null; continue; }
      if (existing && set[key]) { const t = set[key]; t.dispose(); t.image = { data: d[dkey], width: d.size, height: d.size }; t.anisotropy = aniso; t.needsUpdate = true; } // same Texture object, new storage
      else set[key] = makeTexture(d[dkey], d.size, srgb, info.tileable, aniso, `${name}.${key}`);
    }
    set.alphaMap = name === 'glass' ? set.orm : null; set.size = d.size; set.tintGain = d.tintGain;
    set.params = { map: set.map, normalMap: set.normalMap, roughnessMap: set.orm, metalnessMap: set.orm, aoMap: set.orm };
    set.ms = timings[name] = now() - t0;
    return set;
  }
  const each = (fn) => { for (const s of sets.values()) for (const [key] of LAYERS) if (s[key]) fn(s[key]); };
  const lib = {
    timings,
    get quality() { return base; },
    get anisotropy() { return aniso; },
    has: (name) => sets.has(name),
    get(name) { let s = sets.get(name); if (!s) { s = build(name, null); sets.set(name, s); } return s; },
    generateAll() { const t0 = now(), out = {}; for (const n of SET_NAMES) out[n] = lib.get(n).ms; out.total = now() - t0; return out; },
    /** Same, but yields to the event loop between sets so a loading screen can repaint. names defaults to every set. */
    async generateAllAsync(names = SET_NAMES, onProgress) { for (let i = 0; i < names.length; i++) { lib.get(names[i]); if (onProgress) onProgress(names[i], (i + 1) / names.length); await new Promise((r) => setTimeout(r, 0)); } return lib; },
    configure({ quality: q, anisotropy: a } = {}) {
      if (a !== undefined && a !== aniso) { aniso = a; each((t) => { t.anisotropy = a; t.needsUpdate = true; }); }
      const nb = q === undefined ? base : typeof q === 'number' ? q : QUALITY_SIZE[q] || base;
      if (nb !== base) { base = nb; for (const [name, s] of sets) build(name, s); }
      return lib;
    },
    memoryBytes() { let b = 0; each((t) => { b += t.image.width * t.image.height * 4 * 1.33; }); return Math.round(b); },
    dispose() { each((t) => t.dispose()); sets.clear(); for (const k in timings) delete timings[k]; },
  };
  return lib;
}

/** Shared default library. Nothing is generated until a set is requested. */
export const textures = createTextures();
