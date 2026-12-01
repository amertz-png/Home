// Breach Night — the night yard seen through every boarded opening: a small real 3D scene placed behind each wall.
//
//   const yard = createYard(scene, openings, { quality, materials, walls, ceilY, fogColor });
//   yard.update(dt, time)        every frame (lamp flicker, fog drift, horde sway): no allocation
//   yard.setQuality(q)           tier object from data/quality.js or a tier name; only changes draw ranges / counts
//   yard.dispose()               removes and frees everything it created (shared textures are left alone)
//   yard.group                   THREE.Group holding every yard mesh (already added to scene)
//   yard.lamps                   [{ pos: Vector3, level }] street-lamp heads (level 0..1 is live: e.g. a buzz sound)
//   yard.stats()                 { drawCalls, vertices, instances } for tests / perf HUD (allocates: not per frame)
//
// openings: [{ pos (Vector3 on the floor at the wall plane), n (unit, INTO the room), right (unit), w, h, y0, kind }]
//   (main.js R.openings entries work as they are). walls (optional): R.walls entries ({ c, n, right, w, h }) or room.js
//   walls ({ cx, cz, nx, nz, w, h }); with walls the ground never reaches into a non-convex room and a depth-only cap is
//   added at the ceiling so tall yard things (trees, the lamp) cannot be seen over the walls through the real ceiling.
// materials: render/materials.js factory (uses materials.ground()); omitted = flat fallback colours.
//
// How it is seen: the wall occluders (depth only, renderOrder -10) hide everything outside except through the openings;
// the portal plane (renderOrder -20, no depth write, alpha 1) still draws the sky / far tree line behind this geometry.
// Draw calls for ALL openings together: ground 1, props 1 (merged: fence, car, dumpster, lamp posts, trash), trees 1
// (instanced), ground decals 1 (blood trails, drag marks, litter, contact shadows), atmosphere 1 (fog cards + far horde
// card), lamp glow 1 (halo, light cone, lens: zero-alpha additive), ceiling cap 1 (only with walls) = 6-7.
// No lights are added: each street lamp is an emissive card plus a fake point light evaluated inside the yard shaders.
// Fog matches the zombie bodies (zombie/ai.js) so a walker fades in exactly like the ground it stands on.
// Tunables: data/environment.js YARD.
import * as THREE from 'three';
import { YARD } from '../data/environment.js?v=3';
import { gradeShader, gradeUniform, additiveOverPassthrough } from '../render/mood.js?v=3';

const MAX_OP = YARD.maxOpenings, MAX_LAMP = YARD.maxOpenings;
const TIERS = ['low', 'medium', 'high', 'ultra'];
export const tierIndex = (q) => { const n = typeof q === 'string' ? q : q && q.name; const i = TIERS.indexOf(n); return i < 0 ? 1 : i; };
/** How many of the per-tier counts {low, medium, high, ultra} are live at tier index t, and the tier an item k belongs to. */
export const tierCount = (counts, t) => counts[TIERS[t]] ?? counts.medium ?? 0;
export function tierOfItem(counts, k) { for (let t = 0; t < 4; t++) if (k < tierCount(counts, t)) return t; return 4; }

/** JS mirror of the yard shader fog: d = horizontal metres to the nearest opening, y = height. Use it to fog zombie
 *  bodies outside so they match the ground they walk on (zombie/ai.js sets z.fog). */
export function yardFogAmount(d, y = 1) {
  let f = 1 - Math.exp(-Math.max(d - YARD.fogStart, 0) * YARD.fogDensity);
  const k = Math.min(1, Math.max(0, (d - YARD.fogBack) / (YARD.fogFull - YARD.fogBack))); f += (1 - f) * k * k * (3 - 2 * k);
  const h = Math.min(1, Math.max(0, (y - YARD.fogHeight[0]) / (YARD.fogHeight[1] - YARD.fogHeight[0]))); return f * (1 + (YARD.fogHeightKeep - 1) * h * h * (3 - 2 * h));
}

// ---------------------------------------------------------------------------------------------------- shared helpers
/** Deterministic PRNG (mulberry32). Returns () => [0, 1). */
export function makeRng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const hashSeed = (...v) => { let h = 2166136261 >>> 0; for (const x of v) { h ^= Math.round(x * 1000) | 0; h = Math.imul(h, 16777619) >>> 0; } return h; };
const rr = (rng, a, b) => a + (b - a) * rng();
const ri = (rng, a, b) => Math.floor(a + (b - a + 1) * rng());
const append = (dst, src) => { for (let i = 0; i < src.length; i++) dst.push(src[i]); };
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const vhash = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };

/** Accumulates transformed geometries into one non-indexed BufferGeometry with position / normal / color (+uv). */
export class GeoBuilder {
  constructor({ uv = false } = {}) { this.p = []; this.n = []; this.c = []; this.uv = uv ? [] : null; this.marks = []; }
  get count() { return this.p.length / 3; }
  /** geo: three geometry (consumed: do not reuse), m: Matrix4 or null, col: [r,g,b] | (x,y,z,nx,ny,nz,i)=>[r,g,b] (world). */
  add(geo, m, col, uvFn = null) {
    const g = geo.index ? geo.toNonIndexed() : geo; if (m) g.applyMatrix4(m);
    const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    for (let i = 0; i < P.count; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i), nx = N.getX(i), ny = N.getY(i), nz = N.getZ(i);
      this.p.push(x, y, z); this.n.push(nx, ny, nz);
      const c = typeof col === 'function' ? col(x, y, z, nx, ny, nz, i) : col; this.c.push(c[0], c[1], c[2]);
      if (this.uv) { if (uvFn) { const u = uvFn(x, y, z, U ? U.getX(i) : 0, U ? U.getY(i) : 0); this.uv.push(u[0], u[1]); } else this.uv.push(U ? U.getX(i) : 0, U ? U.getY(i) : 0); }
    }
    g.dispose(); if (g !== geo) geo.dispose();
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere(); g.computeBoundingBox(); return g;
  }
}
/** Normalises a wall record (main.js R.walls or room.js walls) to { cx, cz, nx, nz, w, h }. */
export function plainWall(w) {
  return w.c ? { cx: w.c.x, cz: w.c.z, nx: w.n.x, nz: w.n.z, w: w.w, h: w.h || 2.5 } : { cx: w.cx, cz: w.cz, nx: w.nx, nz: w.nz, w: w.w, h: w.h || 2.5 };
}
/** Point-in-room test from (possibly unordered, slightly overlapping) wall segments: majority vote of 4 axis rays. */
export function makeInsideTest(walls) {
  const segs = walls.map(plainWall).map((w) => [w.cx + w.nz * w.w / 2, w.cz - w.nx * w.w / 2, w.cx - w.nz * w.w / 2, w.cz + w.nx * w.w / 2]);
  if (segs.length < 3) return () => false;
  const cross = (x, z, dx, dz) => { let n = 0; for (const [ax, az, bx, bz] of segs) { const ex = bx - ax, ez = bz - az, den = dx * ez - dz * ex; if (Math.abs(den) < 1e-9) continue; const t = ((ax - x) * ez - (az - z) * ex) / den, s = ((ax - x) * dz - (az - z) * dx) / den; if (t > 0 && s >= 0 && s <= 1) n++; } return n & 1; };
  return (x, z) => cross(x, z, 1, 0.0007) + cross(x, z, -1, 0.0011) + cross(x, z, 0.0013, 1) + cross(x, z, 0.0009, -1) >= 3;
}

// ---------------------------------------------------------------------------------------------------- yard shader patch
const YARD_GLSL = /* glsl */`
#define YARD_MAX_OP ${MAX_OP}
#define YARD_MAX_LAMP ${MAX_LAMP}
uniform vec4 uYOp[ YARD_MAX_OP ]; uniform vec4 uYOpW[ YARD_MAX_OP ]; uniform int uYOpN;
uniform vec4 uYLamp[ YARD_MAX_LAMP ]; uniform int uYLampN; uniform vec3 uYLampCol; uniform float uYLampRange;
uniform vec3 uYFogCol; uniform vec4 uYFog; uniform vec4 uYFogH; uniform float uYFogLift; uniform float uYTime;
varying vec3 vYW;
float yardHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float yardNoise( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( yardHash( i ), yardHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( yardHash( i + vec2( 0.0, 1.0 ) ), yardHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y ); }
float yardFbm( vec2 p ) { return 0.55 * yardNoise( p ) + 0.3 * yardNoise( p * 2.07 + 5.3 ) + 0.15 * yardNoise( p * 4.13 + 1.7 ); }
// distance to the nearest opening (metres, horizontal) -> fog 0..1 (same curve as the zombie bodies, then on to 1)
float yardFog( vec3 p ) {
	float d = 1e4;
	for ( int i = 0; i < YARD_MAX_OP; i ++ ) { if ( i >= uYOpN ) break; d = min( d, length( p.xz - uYOp[ i ].xy ) ); }
	float f = 1.0 - exp( - max( d - uYFog.x, 0.0 ) * uYFog.y );
	f = mix( f, 1.0, smoothstep( uYFog.z, uYFog.w, d ) );
	return f * mix( 1.0, uYFogH.z, smoothstep( uYFogH.x, uYFogH.y, p.y ) );
}
// fog colour, lifted by the street lamps it sits in
vec3 yardFogColor( vec3 p ) {
	vec3 c = uYFogCol * mix( 1.0, uYFogH.w, smoothstep( uYFogH.x, uYFogH.y, p.y ) );
	for ( int i = 0; i < YARD_MAX_LAMP; i ++ ) { if ( i >= uYLampN ) break; float d = length( p - uYLamp[ i ].xyz ); c += uYLampCol * uYLamp[ i ].w * uYFogLift * 0.02 * exp( - d * 0.42 ); }
	return c;
}
// fake street-lamp light (no real light: the lamps are just uniforms)
vec3 yardLampLight( vec3 p, vec3 nW, vec3 albedo, float rough ) {
	vec3 acc = vec3( 0.0 ); vec3 V = normalize( cameraPosition - p );
	for ( int i = 0; i < YARD_MAX_LAMP; i ++ ) { if ( i >= uYLampN ) break;
		vec3 L = uYLamp[ i ].xyz - p; float d = max( length( L ), 1e-3 ); L /= d;
		float fall = clamp( 1.0 - d / uYLampRange, 0.0, 1.0 ); float att = uYLamp[ i ].w * fall * fall / ( 1.0 + 0.35 * d * d );
		float ndl = max( dot( nW, L ), 0.0 ); vec3 H = normalize( L + V );
		float sp = pow( max( dot( nW, H ), 0.0 ), mix( 6.0, 140.0, 1.0 - rough ) ) * ( 1.0 - rough ) * 3.0;
		acc += uYLampCol * att * ndl * ( albedo + sp );
	}
	return acc;
}
`;
const YARD_VERT_PARS = 'varying vec3 vYW;\n';
const YARD_VERT = /* glsl */`
	{ vec4 yw = vec4( transformed, 1.0 );
	#ifdef USE_INSTANCING
		yw = instanceMatrix * yw;
	#endif
	vYW = ( modelMatrix * yw ).xyz; }
`;
const GROUND_COLOR = /* glsl */`
	float yPath = 0.0;
	for ( int i = 0; i < YARD_MAX_OP; i ++ ) { if ( i >= uYOpN ) break;
		vec2 q = vYW.xz - uYOp[ i ].xy; float dep = - dot( q, uYOp[ i ].zw ), lat = dot( q, vec2( uYOp[ i ].w, - uYOp[ i ].z ) );
		float hw = uYOpW[ i ].x + uYPath.x + 0.35 * ( yardNoise( vYW.xz * 1.7 ) - 0.5 );
		yPath = max( yPath, smoothstep( hw + 0.18, hw - 0.05, abs( lat ) ) * step( - 0.1, dep ) * smoothstep( uYPath.y, uYPath.y - 3.0, dep ) );
	}
	float yN = yardFbm( vYW.xz * 0.45 );
	float yDirt = clamp( 1.0 - yPath + ( yN - 0.55 ) * 0.9 * yPath, 0.0, 1.0 );
	diffuseColor.rgb *= mix( vec3( 1.0 ), uYDirt.rgb * ( 0.75 + 0.5 * yN ), yDirt );
	float yPuddle = smoothstep( 1.0 - uYPath.z, 1.0 - uYPath.z + 0.14, yardFbm( vYW.xz * 0.38 + 7.3 ) );
	diffuseColor.rgb *= 1.0 - uYPuddleDark * yPuddle;
`;
const GROUND_ROUGH = /* glsl */`
	roughnessFactor = mix( roughnessFactor, uYDirt.a, yDirt * 0.85 );
	roughnessFactor = mix( roughnessFactor, uYPath.w, yPuddle );
`;
const GROUND_NORMAL = /* glsl */`
	normal = normalize( mix( normal, nonPerturbedNormal, yPuddle * 0.85 ) );
`;
const YARD_OUT = /* glsl */`
	{ vec3 yNW = inverseTransformDirection( normal, viewMatrix );
	outgoingLight += yardLampLight( vYW, yNW, diffuseColor.rgb, roughnessFactor );
	outgoingLight = mix( outgoingLight, yardFogColor( vYW ), yardFog( vYW ) ); }
`;

function makeUniforms(fogColor) {
  const v4 = (n) => Array.from({ length: n }, () => new THREE.Vector4());
  return {
    uYOp: { value: v4(MAX_OP) }, uYOpW: { value: v4(MAX_OP) }, uYOpN: { value: 0 },
    uYLamp: { value: v4(MAX_LAMP) }, uYLampN: { value: 0 }, uYLampCol: { value: new THREE.Vector3().fromArray(YARD.lampColor) }, uYLampRange: { value: YARD.lampRange },
    uYFogCol: { value: new THREE.Vector3(fogColor.r, fogColor.g, fogColor.b) }, uYFog: { value: new THREE.Vector4(YARD.fogStart, YARD.fogDensity, YARD.fogBack, YARD.fogFull) }, uYFogH: { value: new THREE.Vector4(YARD.fogHeight[0], YARD.fogHeight[1], YARD.fogHeightKeep, YARD.fogSkyDark) }, uYFogLift: { value: YARD.fogLampLift },
    uYTime: { value: 0 },
    uYPath: { value: new THREE.Vector4(YARD.pathHalfExtra, YARD.pathDepth, YARD.puddleAmount, YARD.puddleRoughness) },
    uYDirt: { value: new THREE.Vector4(YARD.dirtTint[0], YARD.dirtTint[1], YARD.dirtTint[2], YARD.dirtRoughness) }, uYPuddleDark: { value: YARD.puddleDarken },
  };
}
/** Patches a MeshStandardMaterial with the yard fog + fake lamp light (+ the ground's path / dirt / puddles). */
function patchYard(mat, U, kind) {
  const ground = kind === 'ground';
  mat.onBeforeCompile = (sh) => {
    gradeShader(sh); Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + YARD_VERT_PARS).replace('#include <project_vertex>', '#include <project_vertex>\n' + YARD_VERT);
    let f = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + YARD_GLSL + (ground ? 'uniform vec4 uYPath; uniform vec4 uYDirt; uniform float uYPuddleDark;\n' : ''));
    if (ground) f = f.replace('#include <color_fragment>', '#include <color_fragment>\n' + GROUND_COLOR).replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + GROUND_ROUGH).replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + GROUND_NORMAL);
    sh.fragmentShader = f.replace('#include <opaque_fragment>', YARD_OUT + '#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => 'bn-yard:' + kind;
  return mat;
}

// ---------------------------------------------------------------------------------------------------- textures
function canvas(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); return c; }
// Ground decal atlas: 4 x 2 cells. 0 blood trail, 1 drag marks, 2 blood splat, 3 oil stain, 4 litter, 5 contact shadow, 6 mud / tyre tracks, 7 leaves
export const DECAL_CELLS = { trail: 0, drag: 1, splat: 2, oil: 3, litter: 4, shadow: 5, mud: 6, leaves: 7 };
function decalAtlas(seed = 3) {
  const rng = makeRng(seed);
  const c = canvas(1024, 512, (g) => {
    const cell = (i, f) => { g.save(); g.translate((i % 4) * 256, Math.floor(i / 4) * 256); g.beginPath(); g.rect(0, 0, 256, 256); g.clip(); f(); g.restore(); };
    const fadeEnds = () => { g.globalCompositeOperation = 'destination-in'; const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.18, 'rgba(0,0,0,1)'); gr.addColorStop(0.85, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 256, 256); g.globalCompositeOperation = 'source-over'; };
    const blob = (x, y, r, a, col) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(1, `rgba(${col},0)`); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
    const BLOOD = '58,4,3', DRY = '38,6,4';
    cell(0, () => { // trail: a long smear running along v (bottom = toward the opening), drops either side
      for (let y = 0; y < 256; y += 2) { const w = 26 + 22 * Math.sin(y * 0.05) + rng() * 10, x = 128 + 18 * Math.sin(y * 0.021 + 1); blob(x, y, w, 0.10 + 0.06 * rng(), y > 128 ? BLOOD : DRY); }
      for (let i = 0; i < 60; i++) blob(128 + (rng() - 0.5) * 150, rng() * 256, 2 + rng() * 6, 0.7, BLOOD);
      g.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 40; i++) blob(128 + (rng() - 0.5) * 60, rng() * 256, 3 + rng() * 8, 0.5, '0,0,0'); fadeEnds();
    });
    cell(1, () => { // drag marks: two streaks + hand prints
      for (const ox of [92, 164]) for (let y = 0; y < 256; y += 2) blob(ox + 6 * Math.sin(y * 0.04 + ox), y, 9 + rng() * 6, 0.16, y % 40 < 30 ? BLOOD : DRY);
      for (let i = 0; i < 4; i++) { const x = 70 + rng() * 116, y = 30 + i * 60; blob(x, y, 14, 0.5, BLOOD); for (let k = 0; k < 4; k++) blob(x - 12 + k * 8, y - 18, 5, 0.55, BLOOD); } fadeEnds();
    });
    cell(2, () => { blob(128, 128, 90, 0.85, BLOOD); for (let i = 0; i < 26; i++) { const a = rng() * 6.28, r = 60 + rng() * 60; blob(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 5 + rng() * 16, 0.8, BLOOD); } blob(128, 128, 50, 0.4, DRY); });
    cell(3, () => { for (let i = 0; i < 14; i++) blob(128 + (rng() - 0.5) * 90, 128 + (rng() - 0.5) * 90, 30 + rng() * 50, 0.35, '6,6,8'); blob(128, 128, 60, 0.5, '2,2,3'); });
    cell(4, () => { // paper / plastic litter: small pale quads
      for (let i = 0; i < 16; i++) { g.save(); g.translate(20 + rng() * 216, 20 + rng() * 216); g.rotate(rng() * 6.28); const v = 120 + rng() * 90 | 0; g.fillStyle = `rgba(${v},${v - 6},${v - 18},0.95)`; g.fillRect(-10 - rng() * 14, -7 - rng() * 10, 20 + rng() * 22, 14 + rng() * 14); g.restore(); }
    });
    cell(5, () => { blob(128, 128, 126, 0.92, '0,0,0'); blob(128, 128, 70, 0.6, '0,0,0'); });
    cell(6, () => { for (let i = 0; i < 70; i++) blob(rng() * 256, rng() * 256, 12 + rng() * 30, 0.22, '22,17,11'); for (let y = 0; y < 256; y += 9) { g.fillStyle = 'rgba(10,8,6,0.35)'; g.fillRect(70, y, 26, 5); g.fillRect(160, y + 4, 26, 5); } });
    cell(7, () => { for (let i = 0; i < 60; i++) { g.save(); g.translate(rng() * 256, rng() * 256); g.rotate(rng() * 6.28); const r = 70 + rng() * 50 | 0; g.fillStyle = `rgba(${r},${r * 0.62 | 0},${r * 0.3 | 0},0.9)`; g.beginPath(); g.ellipse(0, 0, 9 + rng() * 6, 4 + rng() * 3, 0, 0, 7); g.fill(); g.restore(); } });
  });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
// Far horde: a strip of shambling silhouettes (alpha). Figures are spaced on a regular grid of N columns so the shader
// can sway each one on its own.
function hordeTexture(n, seed = 5) {
  const rng = makeRng(seed), W = 2048, H = 256, colW = W / n, [s0, s1] = YARD.hordeScale;
  const c = canvas(W, H, (g) => {
    g.clearRect(0, 0, W, H); g.filter = 'blur(1.5px)';
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) { // back row (smaller, fainter) then front row
      if (rng() < (pass ? 0.3 : 0.45)) continue;
      const s = (s0 + rng() * (s1 - s0)) * (pass ? 1 : 0.8), cx = (i + 0.5 + (pass ? 0 : 0.5)) * colW + (rng() - 0.5) * colW * 0.4, foot = H - 2 - (pass ? 0 : 6), hgt = 240 * s, a = (pass ? 0.75 : 0.45) * (0.6 + rng() * 0.4);
      const hunch = 0.15 + rng() * 0.35, tilt = (rng() - 0.5) * 0.25, hip = foot - hgt * 0.47, sh = foot - hgt * 0.8, hx = cx + (hunch + tilt) * hgt * 0.12, hy = foot - hgt * 0.92;
      g.fillStyle = `rgba(0,0,0,${a})`; g.strokeStyle = g.fillStyle; g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath(); g.ellipse(hx, hy, hgt * 0.055, hgt * 0.068, tilt, 0, 7); g.fill();                         // head, pushed forward
      g.beginPath(); g.moveTo(cx - hgt * 0.1 + hunch * hgt * 0.05, sh); g.quadraticCurveTo(cx + hunch * hgt * 0.12, sh - hgt * 0.06, cx + hgt * 0.1 + hunch * hgt * 0.06, sh);
      g.lineTo(cx + hgt * 0.07, hip); g.lineTo(cx - hgt * 0.07, hip); g.closePath(); g.fill();                     // hunched torso
      g.lineWidth = hgt * 0.045;
      for (const sd of [-1, 1]) { const reach = rng() < 0.4, ax = cx + sd * hgt * 0.08 + hunch * hgt * 0.05; g.beginPath(); g.moveTo(ax, sh + hgt * 0.03);
        if (reach) g.lineTo(ax + hgt * (0.12 + rng() * 0.08), sh + hgt * (0.06 + rng() * 0.08)); else g.quadraticCurveTo(ax + sd * hgt * 0.04, sh + hgt * 0.2, ax + sd * hgt * 0.02 + rng() * hgt * 0.05, sh + hgt * (0.34 + rng() * 0.08)); g.stroke(); }
      g.lineWidth = hgt * 0.06; const stride = (rng() - 0.5) * hgt * 0.22;
      g.beginPath(); g.moveTo(cx - hgt * 0.035, hip); g.lineTo(cx - hgt * 0.03 + stride, foot); g.stroke();
      g.beginPath(); g.moveTo(cx + hgt * 0.035, hip); g.lineTo(cx + hgt * 0.03 - stride * 0.6, foot); g.stroke();
    }
  });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 4; return t;
}

// ---------------------------------------------------------------------------------------------------- procedural parts
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const mat4 = (px, py, pz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
// grime: darker toward the ground, speckled; c = base [r,g,b]
const grime = (c, k = 0.35, ao = 0.5) => (x, y, z) => { const n = vhash(Math.round(x * 9), Math.round(y * 9), Math.round(z * 9)), a = 1 - ao + ao * Math.min(1, y / 0.6), s = (1 - k / 2 + k * n) * a; return [c[0] * s, c[1] * s, c[2] * s]; };

/** One dead tree (merged tapered tubes), base at the origin, ~1 m tall: scale per instance. */
function deadTreeGeometry(seed) {
  const rng = makeRng(seed), b = new GeoBuilder(), col = YARD.treeColor, segs = YARD.treeSegments;
  const limb = (p, dir, len, r0, depth) => {
    const r1 = r0 * 0.62, g = new THREE.CylinderGeometry(r1, r0, len, segs, 1, depth > 1).translate(0, len / 2, 0);
    _q.setFromUnitVectors(_up, dir); _m.compose(p, _q, _s.set(1, 1, 1)); b.add(g, _m, grime(col, 0.4, 0));
    const end = p.clone().addScaledVector(dir, len * 0.98);
    if (depth >= 4 || len < 0.06) return;
    const kids = depth === 0 ? 3 : 2 + (rng() < 0.4 ? 1 : 0);
    for (let k = 0; k < kids; k++) {
      const d = dir.clone(), a = (k / kids) * 6.28 + rng() * 1.5, spread = 0.35 + rng() * 0.45 + depth * 0.08;
      d.x += Math.cos(a) * spread; d.z += Math.sin(a) * spread; d.y += depth > 1 ? -0.08 + rng() * 0.2 : 0.05; d.normalize();
      limb(end, d, len * (0.55 + rng() * 0.25), r1, depth + 1);
    }
    if (depth === 0 && rng() < 0.8) limb(end, dir.clone().add(new THREE.Vector3(rng() - 0.5, 0.6, rng() - 0.5)).normalize(), len * 0.5, r1 * 0.9, depth + 2);
  };
  // trunk in two bent pieces
  const t0 = new THREE.Vector3(0, -0.02, 0), d0 = new THREE.Vector3(0.05, 1, 0.02).normalize();
  const g0 = new THREE.CylinderGeometry(0.03, 0.05, 0.42, segs + 1, 1, false).translate(0, 0.21, 0); _q.setFromUnitVectors(_up, d0); _m.compose(t0, _q, _s.set(1, 1, 1)); b.add(g0, _m, grime(col, 0.4, 0.3));
  limb(t0.clone().addScaledVector(d0, 0.41), new THREE.Vector3(-0.1, 1, 0.06).normalize(), 0.3, 0.03, 0);
  return b.build();
}
/** Burnt-out car in local space: x along the car, z across, y up, wheels on y = 0. */
function addCar(b, M, rng) {
  const C = YARD.carColor, R = YARD.carRust, paint = (x, y, z) => { const n = vhash(Math.round(x * 5), Math.round(y * 7), Math.round(z * 5)), r = n > 0.62 ? (n - 0.62) / 0.38 : 0, s = 0.75 + 0.5 * vhash(Math.round(x * 13), Math.round(y * 13), Math.round(z * 13)); return [(C[0] + (R[0] - C[0]) * r) * s, (C[1] + (R[1] - C[1]) * r) * s, (C[2] + (R[2] - C[2]) * r) * s]; };
  const flat = rng() < 0.6 ? 1 : 0, tilt = flat ? 0.05 : 0, L = _m2.copy(M).multiply(mat4(0, 0, 0, 0, 0, tilt));
  const P = (g, m, c) => b.add(g, new THREE.Matrix4().multiplyMatrices(L, m), c || paint);
  P(box(4.1, 0.55, 1.72), mat4(0, 0.58, 0));                                  // lower body
  P(box(1.15, 0.1, 1.64), mat4(1.45, 0.88, 0, 0, 0, -0.1));                   // hood (sprung, slightly open)
  P(box(0.95, 0.08, 1.62), mat4(-1.62, 0.9, 0, 0, 0, 0.06));                  // boot lid
  P(box(1.9, 0.06, 1.42), mat4(-0.25, 1.37, 0, 0, 0, 0.02));                  // roof
  for (const [x, lean] of [[0.72, -0.55], [-1.2, 0.45], [-0.25, 0]]) for (const s of [-1, 1]) P(box(0.07, 0.56, 0.07), mat4(x, 1.12, s * 0.68, 0, 0, lean));  // pillars (no glass left)
  P(box(0.9, 0.38, 1.3), mat4(-0.5, 1.0, 0, 0, 0, 0), [0.02, 0.018, 0.016]); // charred seats
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const low = flat && sx > 0 && sz > 0, r = 0.31, g = new THREE.CylinderGeometry(r, r, 0.22, 10).rotateX(Math.PI / 2);
    b.add(g, new THREE.Matrix4().multiplyMatrices(L, mat4(sx * 1.34, low ? r * 0.72 : r, sz * 0.78, 0, 0, 0, 1, low ? 0.72 : 1, 1)), [0.022, 0.021, 0.02]);
  }
}
function addDumpster(b, M, rng) {
  const C = YARD.dumpsterColor, P = (g, m, c) => b.add(g, new THREE.Matrix4().multiplyMatrices(M, m), c || grime(C, 0.5, 0.35));
  P(box(1.85, 1.08, 1.05), mat4(0, 0.66, 0));
  for (let i = -2; i <= 2; i++) P(box(0.06, 1.0, 1.1), mat4(i * 0.42, 0.66, 0));     // ribs
  const open = 0.25 + rng() * 0.6; P(box(1.92, 0.05, 1.1), new THREE.Matrix4().multiplyMatrices(mat4(0, 1.2, -0.52, open), mat4(0, 0, 0.55)));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 8).rotateX(Math.PI / 2), mat4(sx * 0.8, 0.06, sz * 0.42), [0.02, 0.02, 0.02]);
  P(box(0.12, 0.25, 0.9), mat4(0.98, 0.9, 0, 0, 0, 0), grime([0.05, 0.05, 0.05]));   // side bar
}
function addLampPost(b, M) {
  const P = (g, m, c) => b.add(g, new THREE.Matrix4().multiplyMatrices(M, m), c || grime([0.07, 0.072, 0.075], 0.3, 0.2));
  const H = YARD.lampHeight, A = YARD.lampArm;
  P(new THREE.CylinderGeometry(0.05, 0.08, H, 7).translate(0, H / 2, 0), mat4(0, 0, 0));
  P(new THREE.CylinderGeometry(0.11, 0.13, 0.5, 7).translate(0, 0.25, 0), mat4(0, 0, 0));       // base
  P(box(A, 0.06, 0.06), mat4(A / 2, H + 0.02, 0, 0, 0, 0.12));                                   // arm toward +x (the lane)
  P(box(0.5, 0.11, 0.24), mat4(A + 0.08, H + 0.1, 0, 0, 0, 0.06), grime([0.05, 0.05, 0.05], 0.2, 0));  // head housing
  P(box(0.3, 0.3, 0.02), mat4(0, 2.0, 0.07), [0.35, 0.32, 0.25]);                                 // a torn poster on the pole
}
const TRASH = ['bag', 'bag', 'bag', 'tyre', 'block', 'barrel', 'pallet', 'plank', 'cone', 'can'];
function addTrash(b, M, kind, rng) {
  const P = (g, m, c) => b.add(g, new THREE.Matrix4().multiplyMatrices(M, m), c);
  switch (kind) {
    case 'bag': { const g = new THREE.IcosahedronGeometry(0.28, 1), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const k = 0.82 + 0.3 * vhash(Math.round(p.getX(i) * 40), Math.round(p.getY(i) * 40), Math.round(p.getZ(i) * 40)); p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k); } g.computeVertexNormals(); const s = 0.8 + rng() * 0.5; P(g, mat4(0, 0.16 * s, 0, 0, rng() * 6, 0, s, s * 0.62, s * 0.85), rng() < 0.6 ? [0.018, 0.018, 0.02] : [0.02, 0.035, 0.022]); break; }
    case 'tyre': { const up = rng() < 0.5; P(new THREE.TorusGeometry(0.29, 0.11, 6, 12), up ? mat4(0, 0.4, 0, 0, rng() * 6, 0.25) : mat4(0, 0.11, 0, Math.PI / 2, 0, 0), [0.018, 0.018, 0.018]); break; }
    case 'block': for (let i = 0; i < 1 + (rng() * 3 | 0); i++) P(box(0.39, 0.19, 0.19), mat4((rng() - 0.5) * 0.5, 0.095 + (i > 1 ? 0.19 : 0), (rng() - 0.5) * 0.5, 0, rng() * 3, 0), grime([0.2, 0.2, 0.19], 0.4, 0.2)); break;
    case 'barrel': { const down = rng() < 0.4, g = new THREE.CylinderGeometry(0.29, 0.29, 0.88, 12); P(g, down ? mat4(0, 0.29, 0, 0, rng() * 6, Math.PI / 2) : mat4(0, 0.44, 0), grime(pick(rng, [[0.16, 0.06, 0.03], [0.05, 0.08, 0.12], [0.12, 0.1, 0.03]]), 0.6, 0.2)); break; }
    case 'pallet': { const lean = rng() < 0.3; const pm = lean ? mat4(0, 0.5, 0, 0, 0, 1.2) : mat4(0, 0.07, 0); for (let i = 0; i < 5; i++) P(box(1.2, 0.022, 0.1), new THREE.Matrix4().multiplyMatrices(pm, mat4(0, 0.06, -0.4 + i * 0.2)), grime([0.13, 0.1, 0.07], 0.5, 0)); for (let i = 0; i < 3; i++) P(box(0.09, 0.1, 1.0), new THREE.Matrix4().multiplyMatrices(pm, mat4(-0.55 + i * 0.55, 0, 0)), grime([0.11, 0.085, 0.06], 0.5, 0)); break; }
    case 'plank': P(box(1.5 + rng(), 0.03, 0.14), mat4(0, 0.03, 0, 0, rng() * 6, (rng() - 0.5) * 0.05), grime([0.12, 0.09, 0.065], 0.5, 0)); break;
    case 'cone': { const g = new THREE.ConeGeometry(0.15, 0.55, 8).translate(0, 0.275, 0); const fall = rng() < 0.5; P(g, fall ? mat4(0, 0.15, 0, 0, rng() * 6, 1.4) : mat4(0, 0, 0), (x, y, z) => { const h = fall ? 0.3 : y; return h > 0.25 && h < 0.33 ? [0.5, 0.5, 0.48] : [0.55, 0.12, 0.02]; }); P(box(0.34, 0.03, 0.34), mat4(0, 0.015, 0), [0.03, 0.03, 0.03]); break; }
    case 'can': for (let i = 0; i < 3; i++) P(new THREE.CylinderGeometry(0.035, 0.035, 0.12, 7), mat4((rng() - 0.5) * 0.6, 0.035, (rng() - 0.5) * 0.6, 0, rng() * 6, Math.PI / 2), pick(rng, [[0.4, 0.05, 0.04], [0.3, 0.32, 0.34], [0.05, 0.12, 0.3]])); break;
    default: break;
  }
}
const TRASH_RADIUS = { bag: 0.35, tyre: 0.42, block: 0.45, barrel: 0.5, pallet: 0.75, plank: 1.1, cone: 0.25, can: 0.35 };

// ---------------------------------------------------------------------------------------------------- glow + atmosphere
const GLOW_VERT = /* glsl */`
attribute vec4 aGlow;          // x kind (0 halo billboard, 1 cone, 2 lens), y lamp index, zw billboard corner
attribute vec3 aCenter;
uniform float uHalo;
varying float vKind; varying float vLamp; varying vec2 vCorner; varying vec3 vW; varying vec3 vN; varying float vH;
void main() {
	vKind = aGlow.x; vLamp = aGlow.y; vCorner = aGlow.zw; vH = uv.y; vN = normal;
	vec4 w;
	if ( aGlow.x < 0.5 ) { // billboard halo around the lamp head
		vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] ), up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
		w = vec4( aCenter + ( right * aGlow.z + up * aGlow.w ) * uHalo, 1.0 );
	} else w = modelMatrix * vec4( position, 1.0 );
	vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
}`;
const GLOW_FRAG = /* glsl */`
uniform float uHaloGain, uConeGain, uConeRim;
varying float vKind; varying float vLamp; varying vec2 vCorner; varying vec3 vW; varying vec3 vN; varying float vH;
void main() {
	int li = int( vLamp + 0.5 ); float lvl = 0.0;
	for ( int i = 0; i < YARD_MAX_LAMP; i ++ ) if ( i == li ) lvl = uYLamp[ i ].w / ${YARD.lampIntensity.toFixed(3)};
	float fogK = 1.0 - 0.55 * yardFog( vW );
	vec3 c;
	if ( vKind < 0.5 ) { float r = length( vCorner ); c = uYLampCol * uHaloGain * ( pow( max( 1.0 - r, 0.0 ), 2.2 ) * 0.9 + exp( - r * 14.0 ) * 2.5 ); }
	else if ( vKind < 1.5 ) { // light cone: bright core, soft rim, fades toward the ground and up into the head
		vec3 V = normalize( cameraPosition - vW ); float rim = abs( dot( normalize( vN ), V ) );
		c = uYLampCol * uConeGain * pow( rim, uConeRim ) * smoothstep( 0.0, 0.35, vH ) * smoothstep( 1.0, 0.82, vH ) * ( 0.75 + 0.25 * sin( vW.y * 9.0 + uYTime * 0.7 ) );
	} else c = uYLampCol * 3.0;
	gl_FragColor = vec4( c * lvl * fogK, 1.0 );   // zero-alpha additive (additiveOverPassthrough): alpha untouched
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;
const ATMOS_VERT = /* glsl */`
attribute vec4 aCard;          // x kind (0 fog, 1 horde), y seed, z width (m), w height (m)
attribute vec3 aCardN;
varying vec2 vUv; varying vec4 vCard; varying vec3 vW; varying vec3 vCN;
void main() { vUv = uv; vCard = aCard; vCN = aCardN; vec4 w = modelMatrix * vec4( position, 1.0 ); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const ATMOS_FRAG = /* glsl */`
uniform sampler2D uHorde; uniform vec3 uCardCol, uHordeCol; uniform float uHordeFog; uniform vec4 uFogCard; uniform vec4 uHordeP;
varying vec2 vUv; varying vec4 vCard; varying vec3 vW; varying vec3 vCN;
void main() {
	vec3 toC = cameraPosition - vW; float dc = length( toC );
	float view = smoothstep( 0.05, 0.35, abs( dot( toC / dc, normalize( vCN ) ) ) );
	vec3 col; float a;
	if ( vCard.x < 0.5 ) { // drifting fog card
		vec2 q = vUv * vCard.zw * 0.55 + vec2( uYTime * uFogCard.y * ( 0.6 + vCard.y ), uYTime * 0.03 ) + vCard.y * 17.0;
		float n = yardFbm( q ); n = smoothstep( 0.32, 0.85, n );
		float edge = smoothstep( 0.0, 0.3, vUv.x ) * smoothstep( 1.0, 0.7, vUv.x ) * smoothstep( 1.0, 0.35, vUv.y );
		float ground = smoothstep( 0.0, uFogCard.z, vW.y );                  // soft where it meets the ground
		float near = smoothstep( uFogCard.w, uFogCard.w * 3.6, dc );         // soft as you approach it
		a = uFogCard.x * n * edge * ground * near * view;
		col = mix( uCardCol, yardFogColor( vW ), 0.5 );
	} else { // far horde: each figure column sways on its own, the crowd shuffles sideways
		float N = uHordeP.x, colI = floor( vUv.x * N );
		float sway = sin( uYTime * ( 0.9 + fract( colI * 0.37 ) * 0.8 ) + colI * 1.7 ) * uHordeP.y / N;
		vec2 uv = vec2( vUv.x + sway + uYTime * uHordeP.z, vUv.y );
		a = texture2D( uHorde, uv ).a * uHordeP.w * view * smoothstep( 0.0, 0.08, vUv.x ) * smoothstep( 1.0, 0.92, vUv.x );
		col = mix( uHordeCol, yardFogColor( vW ), uHordeFog );
	}
	gl_FragColor = vec4( col, clamp( a, 0.0, 1.0 ) );   // normal blending: drawn only over the opaque portal (alpha stays 1)
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

// ---------------------------------------------------------------------------------------------------- createYard
export function createYard(scene, openings, { quality = 'medium', materials = null, walls = null, ceilY = null, fogColor = null } = {}) {
  const group = new THREE.Group(); group.name = 'yard'; scene.add(group);
  const fogC = fogColor ? fogColor.clone() : new THREE.Color(YARD.fogColor).multiplyScalar(YARD.fogGain);
  const U = makeUniforms(fogC);
  const ops = openings.slice(0, Math.max(openings.length, 0));
  const inside = walls && walls.length >= 3 ? makeInsideTest(walls) : () => false;
  U.uYOpN.value = Math.min(ops.length, MAX_OP);
  ops.forEach((o, i) => { if (i < MAX_OP) { U.uYOp.value[i].set(o.pos.x, o.pos.z, o.n.x, o.n.z); U.uYOpW.value[i].set(o.w / 2, o.y0 || 0, o.h || 2, 0); } });

  // world point from (opening, lat, depth)
  const at = (o, lat, depth, y = 0, out = new THREE.Vector3()) => out.set(o.pos.x + o.right.x * lat - o.n.x * depth, y, o.pos.z + o.right.z * lat - o.n.z * depth);
  const laneHalf = (o) => o.w / 2 + YARD.laneHalfExtra;
  // a disc (x, z, r) blocks a lane / sits inside the room / overlaps a placed prop?
  const placed = [];
  const inLane = (x, z, r) => { for (const o of ops) { const dx = x - o.pos.x, dz = z - o.pos.z, dep = -(dx * o.n.x + dz * o.n.z), lat = dx * o.right.x + dz * o.right.z; if (dep > -0.6 - r && dep < YARD.laneDepth + r && Math.abs(lat) < laneHalf(o) + r) return true; } return false; };
  const roomHit = (x, z, r) => inside(x, z) || inside(x + r, z) || inside(x - r, z) || inside(x, z + r) || inside(x, z - r);
  const free = (x, z, r) => {
    if (roomHit(x, z, r) || inLane(x, z, r)) return false;
    for (const p of placed) if (Math.hypot(p[0] - x, p[1] - z) < p[2] + r + YARD.propGap) return false;
    return true;
  };
  const inPlaced = (x, z, k = 0.8) => { for (const p of placed) if (Math.hypot(p[0] - x, p[1] - z) < p[2] * k) return true; return false; };
  // basis matrix for an item at (o, lat, depth) facing yaw (radians, 0 = local x along the wall)
  const frameAt = (o, lat, depth, yaw = 0, y = 0) => { at(o, lat, depth, y, _v); const ang = Math.atan2(-o.right.z, o.right.x) + yaw; return new THREE.Matrix4().makeRotationY(ang).setPosition(_v); };

  // ---------------------------------------------------------------- ground (one merged patch per opening, world UVs)
  const gb = new GeoBuilder({ uv: true }), D = YARD.groundDepth, HW = YARD.groundHalfWidth, CELL = 1.0;
  // Patches overlap (each reaches groundHalfWidth along its wall): a cell is left out when ONE other opening's patch
  // holds the whole cell and is nearer at all four corners by groundOwnMargin. Distances drop by the margin at every
  // hand-over, so every left-out spot is still covered by the patch of the nearest opening: no gaps, much less overdraw.
  const corner = [0, 0, 0, 0, 0, 0, 0, 0];
  function ownedElsewhere(o, lx, lz, x1, z1) {
    if (!(YARD.groundOwnMargin >= 0) || ops.length < 2) return false;
    for (let k = 0; k < 4; k++) { at(o, k & 1 ? x1 : lx, k & 2 ? z1 : lz, 0, _v); corner[k * 2] = _v.x; corner[k * 2 + 1] = _v.z; }
    for (const j of ops) {
      if (j === o) continue; let ok = true;
      for (let k = 0; k < 4 && ok; k++) {
        const x = corner[k * 2], z = corner[k * 2 + 1], dx = x - j.pos.x, dz = z - j.pos.z, dep = -(dx * j.n.x + dz * j.n.z), lat = dx * j.right.x + dz * j.right.z;
        if (dep < 0 || dep > D || Math.abs(lat) > HW) ok = false;
        else if (Math.hypot(dx, dz) + YARD.groundOwnMargin >= Math.hypot(x - o.pos.x, z - o.pos.z)) ok = false;
      }
      if (ok) return true;
    }
    return false;
  }
  for (const o of ops) {
    for (let lz = 0; lz < D; lz += CELL) for (let lx = -HW; lx < HW; lx += CELL) {
      const z1 = Math.min(D, lz + CELL), x1 = Math.min(HW, lx + CELL);
      let bad = false; for (const [cx, cz] of [[lx, lz + 0.05], [x1, lz + 0.05], [lx, z1], [x1, z1]]) { at(o, cx, cz, 0, _v); if (inside(_v.x, _v.z)) { bad = true; break; } }
      if (bad || ownedElsewhere(o, lx, lz, x1, z1)) continue;
      const g = new THREE.PlaneGeometry(x1 - lx, z1 - lz).rotateX(-Math.PI / 2);   // local: x = lat, z = depth toward +z
      const m = frameAt(o, (lx + x1) / 2, (lz + z1) / 2, 0, YARD.groundY);
      gb.add(g, m, [1, 1, 1], (x, y, z) => [x * YARD.groundUv, z * YARD.groundUv]);
    }
  }
  const groundGeo = gb.build();
  let groundMat;
  if (materials && materials.ground) { groundMat = materials.ground().clone(); groundMat.name = 'yardGround'; }
  else groundMat = new THREE.MeshStandardMaterial({ color: 0x3a3833, roughness: 0.9 });
  groundMat.envMapIntensity = YARD.groundEnv; patchYard(groundMat, U, 'ground');
  const ground = new THREE.Mesh(groundGeo, groundMat); ground.name = 'yardGround'; group.add(ground);

  // ---------------------------------------------------------------- props (merged, ordered by tier) + trees + decals
  const tierB = [new GeoBuilder(), new GeoBuilder(), new GeoBuilder(), new GeoBuilder()];
  const decalB = [new GeoBuilder({ uv: true }), new GeoBuilder({ uv: true }), new GeoBuilder({ uv: true }), new GeoBuilder({ uv: true })];
  const treeList = []; // { m: Matrix4, tier }
  const lamps = []; const glowB = { pos: [], nrm: [], uv: [], glow: [], center: [] };
  const atmos = { horde: [], fog: [[], [], [], []] }; // quad lists
  const decal = (tier, o, lat, depth, w, len, yaw, cell, alpha = 1) => { // flat quad on the ground, v along local yaw direction
    const g = new THREE.PlaneGeometry(w, len).rotateX(-Math.PI / 2), m = frameAt(o, lat, depth, yaw, YARD.groundY + 0.006 + 0.001 * (cell % 3));
    const cu = (cell % 4) * 0.25, cv = 1 - (Math.floor(cell / 4) + 1) * 0.5;
    decalB[tier].add(g, m, [alpha, alpha, alpha], (x, y, z, u, v) => [cu + 0.004 + u * 0.242, cv + 0.008 + v * 0.484]);
  };
  const decalW = (tier, x, z, w, len, ang, cell, alpha = 1) => { // world-placed decal
    const g = new THREE.PlaneGeometry(w, len).rotateX(-Math.PI / 2), m = new THREE.Matrix4().makeRotationY(ang).setPosition(x, YARD.groundY + 0.005 + 0.001 * (cell % 3), z);
    const cu = (cell % 4) * 0.25, cv = 1 - (Math.floor(cell / 4) + 1) * 0.5;
    decalB[tier].add(g, m, [alpha, alpha, alpha], (xx, y, zz, u, v) => [cu + 0.004 + u * 0.242, cv + 0.008 + v * 0.484]);
  };
  const tryPlace = (rng, o, depthR, sideR, r, tries = 14) => { // returns { lat, depth } or null; side = metres off the lane edge, either side
    for (let k = 0; k < tries; k++) {
      const side = rng() < 0.5 ? -1 : 1, lat = side * (laneHalf(o) + rr(rng, sideR[0], sideR[1]) + r), depth = rr(rng, depthR[0], depthR[1]);
      at(o, lat, depth, 0, _v); if (free(_v.x, _v.z, r)) { placed.push([_v.x, _v.z, r]); return { lat, depth, side }; }
    }
    return null;
  };

  ops.forEach((o, oi) => {
    const rng = makeRng(hashSeed(YARD.seed, o.pos.x, o.pos.z, o.n.x, o.n.z, oi));
        // street lamp (the arm reaches back over the lane)
    const lp = tryPlace(rng, o, YARD.lampDepth, YARD.lampSide, 0.3);
    if (lp) {
      const yaw = lp.side > 0 ? Math.PI : 0; // local +x of the post points toward the lane
      addLampPost(tierB[0], frameAt(o, lp.lat, lp.depth, yaw, 0));
      const headLat = lp.lat - lp.side * (YARD.lampArm + 0.08), pos = at(o, headLat, lp.depth, YARD.lampHeight + 0.03);
      const li = lamps.length; lamps.push({ pos, level: 1, drop: 0, dropLvl: 1, next: 0.5 + rng() * 3, burst: 0, dead: rng() < YARD.lampDeadChance });
      addGlow(glowB, li, pos);
    }
    // burnt-out car and dumpster
    const car = tryPlace(rng, o, YARD.carDepth, YARD.carSide, 2.2);
    if (car) { addCar(tierB[0], frameAt(o, car.lat, car.depth, (rng() - 0.5) * 0.9 + (rng() < 0.5 ? Math.PI / 2 : 0), 0), rng); decal(0, o, car.lat, car.depth, 2.6, 4.8, 0, DECAL_CELLS.shadow, 0.9); }
    const dump = tryPlace(rng, o, YARD.dumpsterDepth, YARD.dumpsterSide, 1.05);
    if (dump) { addDumpster(tierB[1], frameAt(o, dump.lat, dump.depth, (rng() - 0.5) * 0.6, 0), rng); decal(1, o, dump.lat, dump.depth, 2.6, 1.7, 0, DECAL_CELLS.shadow, 0.8); for (let i = 0; i < 3; i++) { const a = rr(rng, -1.6, 1.6); addTrash(tierB[1], frameAt(o, dump.lat + a, dump.depth - 0.8 - rng() * 0.4, rng() * 6), 'bag', rng); } }
    // dead trees
    const nT = Math.max(...TIERS.map((t) => YARD.trees[t]));
    for (let k = 0; k < nT; k++) {
      const p = tryPlace(rng, o, YARD.treeDepth, [0.5, HW - laneHalf(o) - 1], 0.4); if (!p) continue;
      const h = rr(rng, YARD.treeHeight[0], YARD.treeHeight[1]), m = frameAt(o, p.lat, p.depth, rng() * 6.28, 0).multiply(_m.makeScale(h * (0.8 + rng() * 0.4), h, h * (0.8 + rng() * 0.4)));
      const tier = tierOfItem(YARD.trees, k); treeList.push({ m, tier }); decal(Math.min(tier, 3), o, p.lat, p.depth, 1.2, 1.2, 0, DECAL_CELLS.shadow, 0.6);
    }
    { // one tree straight behind the end of the lane
      const depth = rr(rng, YARD.backTree[0], YARD.backTree[1]), lat = (rng() - 0.5) * 1.6; at(o, lat, depth, 0, _v);
      if (!roomHit(_v.x, _v.z, 0.5)) { const h = rr(rng, YARD.treeHeight[0] + 0.8, YARD.treeHeight[1] + 0.8); treeList.push({ m: frameAt(o, lat, depth, rng() * 6.28, 0).multiply(_m.makeScale(h, h, h)), tier: 0 }); placed.push([_v.x, _v.z, 0.4]); }
    }
    // trash clusters
    const nC = Math.max(...TIERS.map((t) => YARD.clusters[t]));
    for (let k = 0; k < nC; k++) {
      const p = tryPlace(rng, o, YARD.clusterDepth, k % 2 ? YARD.clusterSide : [YARD.clusterSide[1], 6], 0.6); if (!p) continue;
      const tier = Math.min(3, tierOfItem(YARD.clusters, k)), n = ri(rng, YARD.clusterItems[0], YARD.clusterItems[1]);
      for (let i = 0; i < n; i++) { const kind = pick(rng, TRASH), dl = (rng() - 0.5) * 1.2, dd = (rng() - 0.5) * 1.2; addTrash(tierB[tier], frameAt(o, p.lat + dl, p.depth + dd, rng() * 6.28, 0), kind, rng); }
      decal(tier, o, p.lat, p.depth, 2.2, 2.2, rng() * 6, pick(rng, [DECAL_CELLS.mud, DECAL_CELLS.leaves, DECAL_CELLS.oil]), 0.8);
    }
    // fence across the yard: runs of boards between the gap in front of this opening, other lanes, the room and big props
    { const fd = rr(rng, YARD.fenceDepth[0], YARD.fenceDepth[1]), fh = rr(rng, YARD.fenceHeight[0], YARD.fenceHeight[1]), F = tierB[0];
      const fenceCol = grime(YARD.fenceColor, 0.6, 0.45), bw = YARD.fenceBoardW + YARD.fenceBoardGap, gap = o.w / 2 + YARD.fenceGapExtra;
      const ok = (lat) => { if (Math.abs(lat) < gap) return false; at(o, lat, fd, 0, _v); if (roomHit(_v.x, _v.z, 0.05) || inPlaced(_v.x, _v.z)) return false;
        for (const q of ops) { if (q === o) continue; const dx = _v.x - q.pos.x, dz = _v.z - q.pos.z, dep = -(dx * q.n.x + dz * q.n.z), lt = dx * q.right.x + dz * q.right.z; if (dep > -0.6 && dep < YARD.laneDepth && Math.abs(lt) < laneHalf(q)) return false; } return true; };
      const runs = []; let cur = null;
      for (let lat = -YARD.fenceHalfLen; lat <= YARD.fenceHalfLen; lat += bw) { if (ok(lat)) { if (!cur) runs.push(cur = [lat, lat]); else cur[1] = lat; } else cur = null; }
      for (const [r0, r1] of runs) {
        if (r1 - r0 < 0.3) continue;
        const nPost = Math.max(1, Math.round((r1 - r0) / YARD.fencePostStep));
        for (let k = 0; k <= nPost; k++) F.add(box(0.1, fh + 0.15, 0.1), frameAt(o, r0 + (r1 - r0) * k / nPost, fd, (rng() - 0.5) * 0.1, (fh + 0.15) / 2), fenceCol);
        for (const ry of [0.35, fh - 0.25]) { const L = r1 - r0, sag = (rng() - 0.5) * 0.12; F.add(box(L, 0.08, 0.05), frameAt(o, (r0 + r1) / 2, fd + 0.06, 0, ry).multiply(_m.makeRotationZ(sag / Math.max(L, 0.5))), fenceCol); }
        for (let lat = r0; lat <= r1 + 1e-6; lat += bw) {
          if (rng() < YARD.fenceMissing) { if (rng() < 0.3) { at(o, lat, fd - 0.5, 0, _v); if (!inLane(_v.x, _v.z, 0.1)) F.add(box(YARD.fenceBoardW, 0.025, fh * 0.7), frameAt(o, lat, fd - 0.3 - rng() * 0.6, (rng() - 0.5) * 1.4, 0.0125), fenceCol); } continue; }
          const h = fh * (0.82 + rng() * 0.2) * (rng() < 0.08 ? 0.55 : 1), lean = (rng() - 0.5) * 2 * YARD.fenceLean * (rng() < 0.3 ? 1 : 0.2);
          F.add(box(YARD.fenceBoardW, h, 0.022), frameAt(o, lat, fd + 0.1, 0, 0).multiply(_m.makeRotationZ(lean)).multiply(_m2.makeTranslation(0, h / 2, 0)), fenceCol);
        }
      }
      // fence boards torn out of the gap, lying beside the lane
      for (let k = 0; k < 3; k++) { const sd = k % 2 ? 1 : -1, lat = sd * (gap + 0.1 + rng() * 0.5), dd = fd - 0.4 - rng() * 1.2; at(o, lat, dd, 0, _v); if (!inLane(_v.x, _v.z, 0.05) && !roomHit(_v.x, _v.z, 0.3)) F.add(box(YARD.fenceBoardW, 0.025, fh * (0.6 + rng() * 0.3)), frameAt(o, lat, dd, (rng() - 0.5) * 1.6, 0.0125), fenceCol); }
    }
    // junk against the outside wall either side of the opening
    const nW = Math.max(...TIERS.map((t) => YARD.wallJunk[t]));
    for (let k = 0; k < nW; k++) {
      const side = k % 2 ? 1 : -1, lat = side * (o.w / 2 + 0.6 + rng() * 2.2), depth = 0.35 + rng() * 0.3; at(o, lat, depth, 0, _v); if (!free(_v.x, _v.z, 0.3)) continue; placed.push([_v.x, _v.z, 0.3]);
      const tier = Math.min(3, tierOfItem(YARD.wallJunk, k)); addTrash(tierB[tier], frameAt(o, lat, depth, rng() * 6, 0), pick(rng, ['bag', 'block', 'can', 'bag']), rng);
    }
    // blood trails / drag marks leading to the opening, litter
    const nB = Math.max(...TIERS.map((t) => YARD.bloodTrails[t]));
    for (let k = 0; k < nB; k++) {
      const len = rr(rng, YARD.trailLength[0], YARD.trailLength[1]), w = rr(rng, YARD.trailWidth[0], YARD.trailWidth[1]), lat0 = (rng() - 0.5) * o.w * 0.6, yaw = (rng() - 0.5) * 0.25;
      decal(Math.min(3, tierOfItem(YARD.bloodTrails, k)), o, lat0 + Math.sin(yaw) * len / 2, len / 2 + 0.05, w, len, -yaw, k % 2 ? DECAL_CELLS.drag : DECAL_CELLS.trail, 0.95);
    }
    decal(0, o, (rng() - 0.5) * o.w * 0.5, 0.5, 0.9, 0.9, rng() * 6, DECAL_CELLS.splat, 0.9); // pooled at the threshold
    const nL = Math.max(...TIERS.map((t) => YARD.litter[t]));
    for (let k = 0; k < nL; k++) { const lat = (rng() - 0.5) * 2 * (HW - 3), depth = rr(rng, 0.5, 12); at(o, lat, depth, 0, _v); if (inside(_v.x, _v.z)) continue; decal(Math.min(3, tierOfItem(YARD.litter, k)), o, lat, depth, 0.8 + rng() * 1.2, 0.8 + rng() * 1.2, rng() * 6, pick(rng, [DECAL_CELLS.litter, DECAL_CELLS.leaves, DECAL_CELLS.oil, DECAL_CELLS.mud]), 0.85); }
    // atmosphere: far horde card (slight arc), fog cards
    { const segs = 8, R = YARD.hordeDepth, hw = YARD.hordeHalfWidth, H = YARD.hordeHeight, q = [];
      for (let i = 0; i < segs; i++) { const a0 = -hw + (2 * hw * i) / segs, a1 = -hw + (2 * hw * (i + 1)) / segs; q.push([a0, a1, i / segs, (i + 1) / segs]); }
      for (const [a0, a1, u0, u1] of q) { const d0 = R - 0.035 * a0 * a0, d1 = R - 0.035 * a1 * a1; const p0 = at(o, a0, d0, 0), p1 = at(o, a1, d1, 0); atmos.horde.push({ p0, p1, y0: 0, y1: H, u0, u1, kind: 1, seed: rng(), w: 2 * hw, h: H, n: o.n }); }
    }
    const nF = Math.max(...TIERS.map((t) => YARD.fogCards[t]));
    for (let k = 0; k < nF; k++) {
      const depth = rr(rng, YARD.fogCardDepth[0], YARD.fogCardDepth[1]), w = rr(rng, YARD.fogCardW[0], YARD.fogCardW[1]), h = rr(rng, YARD.fogCardH[0], YARD.fogCardH[1]), lat = (rng() - 0.5) * 6, yaw = (rng() - 0.5) * 0.7;
      const c = at(o, lat, depth, 0), dx = Math.cos(yaw), dz = Math.sin(yaw); // card axis in (right, -n) plane
      const ax = new THREE.Vector3().copy(o.right).multiplyScalar(dx).addScaledVector(o.n, dz).multiplyScalar(w / 2);
      const t = tierOfItem(YARD.fogCards, k); if (t > 3) continue;
      const nrm = new THREE.Vector3().crossVectors(ax, _up).normalize();
      atmos.fog[t].push({ p0: c.clone().sub(ax), p1: c.clone().add(ax), y0: 0, y1: h, u0: 0, u1: 1, kind: 0, seed: rng(), w, h, n: nrm, d: depth });
    }
  });

  // merged props mesh with tier draw ranges
  const all = new GeoBuilder(); const tierEnd = [];
  for (let t = 0; t < 4; t++) { const b = tierB[t]; append(all.p, b.p); append(all.n, b.n); append(all.c, b.c); tierEnd.push(all.count); }
  const propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.05, envMapIntensity: YARD.propsEnv, name: 'yardProps' }); patchYard(propMat, U, 'props');
  const props = new THREE.Mesh(all.count ? all.build() : new THREE.BufferGeometry(), propMat); props.name = 'yardProps'; group.add(props);

  // trees (one instanced mesh, instances ordered by tier)
  treeList.sort((a, b) => a.tier - b.tier);
  const treeGeo = deadTreeGeometry(YARD.seed + 11), treeTierEnd = [0, 1, 2, 3].map((t) => treeList.filter((x) => x.tier <= t).length);
  // own material instance: one material shared by a Mesh and an InstancedMesh makes three.js re-evaluate the program
  // parameters (instancing on / off) for every draw of either, every frame (garbage + CPU); a clone keeps one program each
  const treeMat = propMat.clone(); treeMat.onBeforeCompile = propMat.onBeforeCompile; treeMat.customProgramCacheKey = propMat.customProgramCacheKey; treeMat.name = 'yardTrees';
  const trees = new THREE.InstancedMesh(treeGeo, treeMat, Math.max(1, treeList.length)); trees.name = 'yardTrees';
  treeList.forEach((x, i) => trees.setMatrixAt(i, x.m)); trees.count = treeList.length; trees.instanceMatrix.needsUpdate = true; trees.computeBoundingSphere(); group.add(trees);

  // ground decals (tier ordered)
  const dAll = new GeoBuilder({ uv: true }), decalEnd = [];
  for (let t = 0; t < 4; t++) { const b = decalB[t]; append(dAll.p, b.p); append(dAll.n, b.n); append(dAll.c, b.c); append(dAll.uv, b.uv); decalEnd.push(dAll.count); }
  const decalTex = decalAtlas(YARD.seed + 3);
  const decalMat = new THREE.MeshStandardMaterial({ map: decalTex, transparent: true, depthWrite: false, roughness: 0.55, metalness: 0, vertexColors: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, name: 'yardDecals' });
  // per-vertex alpha lives in the colour attribute (r): multiply the map alpha by it
  decalMat.onBeforeCompile = null; patchYard(decalMat, U, 'decal');
  { const base = decalMat.onBeforeCompile; decalMat.onBeforeCompile = (sh) => { base(sh); sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 color; varying float vDA;').replace('#include <uv_vertex>', '#include <uv_vertex>\nvDA = color.r;'); sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vDA;').replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vDA;'); }; decalMat.customProgramCacheKey = () => 'bn-yard:decal'; }
  const decals = new THREE.Mesh(dAll.count ? dAll.build() : new THREE.BufferGeometry(), decalMat); decals.renderOrder = 2; decals.name = 'yardDecals'; group.add(decals);

  // lamp glow (zero-alpha additive)
  const glowGeo = new THREE.BufferGeometry();
  if (glowB.pos.length) { glowGeo.setAttribute('position', new THREE.Float32BufferAttribute(glowB.pos, 3)); glowGeo.setAttribute('normal', new THREE.Float32BufferAttribute(glowB.nrm, 3)); glowGeo.setAttribute('uv', new THREE.Float32BufferAttribute(glowB.uv, 2)); glowGeo.setAttribute('aGlow', new THREE.Float32BufferAttribute(glowB.glow, 4)); glowGeo.setAttribute('aCenter', new THREE.Float32BufferAttribute(glowB.center, 3)); glowGeo.computeBoundingSphere(); if (glowGeo.boundingSphere) glowGeo.boundingSphere.radius += YARD.lampHalo; }
  const glowMat = additiveOverPassthrough(new THREE.ShaderMaterial({
    name: 'yardGlow', uniforms: Object.assign({ uHalo: { value: YARD.lampHalo }, uHaloGain: { value: YARD.lampHaloGain }, uConeGain: { value: YARD.lampConeGain }, uConeRim: { value: YARD.lampConeRim }, uMoodGrade: gradeUniform }, U),
    vertexShader: GLOW_VERT, fragmentShader: '#include <common>\n' + YARD_GLSL.replace('varying vec3 vYW;', '') + GLOW_FRAG, side: THREE.DoubleSide,
  }));
  const glow = new THREE.Mesh(glowGeo, glowMat); glow.renderOrder = 4; glow.name = 'yardGlow'; group.add(glow);

  // atmosphere (horde first, then fog cards far -> near, tier ordered)
  const hTex = hordeTexture(YARD.hordeFigures, YARD.seed + 5);
  const aB = { pos: [], uv: [], card: [], cn: [] }, aEnd = [];
  const quad = (c) => {
    const P = [[c.p0, c.y0], [c.p1, c.y0], [c.p1, c.y1], [c.p0, c.y1]], UV = [[c.u0, 0], [c.u1, 0], [c.u1, 1], [c.u0, 1]];
    for (const k of [0, 1, 2, 0, 2, 3]) { aB.pos.push(P[k][0].x, P[k][1], P[k][0].z); aB.uv.push(UV[k][0], UV[k][1]); aB.card.push(c.kind, c.seed, c.w, c.h); aB.cn.push(c.n.x, c.n.y, c.n.z); }
  };
  atmos.horde.forEach(quad); const hordeEnd = aB.pos.length / 3;
  for (let t = 0; t < 4; t++) { atmos.fog[t].sort((a, b) => b.d - a.d); atmos.fog[t].forEach(quad); aEnd.push(aB.pos.length / 3); }
  const atmosGeo = new THREE.BufferGeometry();
  if (aB.pos.length) { atmosGeo.setAttribute('position', new THREE.Float32BufferAttribute(aB.pos, 3)); atmosGeo.setAttribute('uv', new THREE.Float32BufferAttribute(aB.uv, 2)); atmosGeo.setAttribute('aCard', new THREE.Float32BufferAttribute(aB.card, 4)); atmosGeo.setAttribute('aCardN', new THREE.Float32BufferAttribute(aB.cn, 3)); atmosGeo.computeBoundingSphere(); }
  const atmosMat = new THREE.ShaderMaterial({
    name: 'yardAtmos', transparent: true, forceSinglePass: true, depthWrite: false, side: THREE.DoubleSide, // flat cards: one pass
    uniforms: Object.assign({ uHorde: { value: hTex }, uCardCol: { value: new THREE.Vector3().fromArray(YARD.fogCardColor).multiplyScalar(YARD.fogGain) }, uHordeCol: { value: new THREE.Vector3().fromArray(YARD.hordeColor) }, uHordeFog: { value: YARD.hordeFog },
      uFogCard: { value: new THREE.Vector4(YARD.fogCardAlpha, YARD.fogDrift, YARD.fogGroundFade, YARD.fogNearFade[0]) }, uHordeP: { value: new THREE.Vector4(YARD.hordeFigures, YARD.hordeSway, YARD.hordeDrift / (2 * YARD.hordeHalfWidth), YARD.hordeAlpha) }, uMoodGrade: gradeUniform }, U),
    vertexShader: ATMOS_VERT, fragmentShader: '#include <common>\n' + YARD_GLSL.replace('varying vec3 vYW;', '') + ATMOS_FRAG,
  });
  const atmosMesh = new THREE.Mesh(atmosGeo, atmosMat); atmosMesh.renderOrder = 3; atmosMesh.name = 'yardAtmos'; group.add(atmosMesh);

  // depth-only cap at the ceiling (tall yard things must not show over the walls through the real ceiling)
  let cap = null, capMat = null;
  if (walls && walls.length) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, H = 0;
    for (const w0 of walls) { const w = plainWall(w0); H = Math.max(H, w.h); for (const s of [-1, 1]) { const x = w.cx + w.nz * s * w.w / 2, z = w.cz - w.nx * s * w.w / 2; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); } }
    capMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    cap = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0 + 0.2, z1 - z0 + 0.2).rotateX(-Math.PI / 2), capMat); cap.position.set((x0 + x1) / 2, ceilY ?? H, (z0 + z1) / 2); cap.renderOrder = -10; cap.frustumCulled = false; cap.name = 'yardCeilingCap'; group.add(cap);
  }

  U.uYLampN.value = Math.min(lamps.length, MAX_LAMP);
  lamps.forEach((l, i) => { if (i < MAX_LAMP) U.uYLamp.value[i].set(l.pos.x, l.pos.y - 0.05, l.pos.z, YARD.lampIntensity); });

  // ---------------------------------------------------------------- quality
  let tier = tierIndex(quality);
  function setQuality(q) {
    tier = tierIndex(q);
    props.geometry.setDrawRange(0, tierEnd[tier] ?? Infinity);
    decals.geometry.setDrawRange(0, decalEnd[tier] ?? Infinity);
    trees.count = treeTierEnd[tier] ?? treeList.length; trees.visible = trees.count > 0;
    const fogEnd = aEnd[tier] ?? hordeEnd; atmosMesh.geometry.setDrawRange(0, tier === 0 ? hordeEnd : fogEnd); atmosMesh.visible = atmosMesh.geometry.drawRange.count > 0;
  }
  setQuality(quality);

  // ---------------------------------------------------------------- per frame
  const rnd = makeRng(YARD.seed + 99);
  function update(dt, time) {
    U.uYTime.value = time;
    for (let i = 0; i < lamps.length && i < MAX_LAMP; i++) {
      const l = lamps[i]; let lv = 1;
      if (l.dead) lv = 0;
      else {
        l.next -= dt;
        if (l.next <= 0) {
          l.drop = YARD.flickerLen[0] + rnd() * (YARD.flickerLen[1] - YARD.flickerLen[0]); l.dropLvl = YARD.flickerDepth[0] + rnd() * (YARD.flickerDepth[1] - YARD.flickerDepth[0]);
          if (l.burst > 0) l.burst--; else l.burst = rnd() < 0.45 ? 1 + (rnd() * 3 | 0) : 0;
          l.next = l.drop + (l.burst > 0 ? 0.04 + rnd() * 0.1 : -Math.log(1 - rnd() * 0.999) / YARD.flickerRate);
        }
        if (l.drop > 0) { l.drop -= dt; lv = l.dropLvl; }
        lv *= 1 - YARD.flickerBuzz * (0.5 + 0.5 * Math.sin(time * 113 + i * 2.1)) * (0.4 + 0.6 * rnd());
      }
      l.level = lv; U.uYLamp.value[i].w = lv * YARD.lampIntensity;
    }
  }

  function stats() { return { drawCalls: [ground, props, trees, decals, glow, atmosMesh, cap].filter((m) => m && m.visible && (m.isInstancedMesh ? m.count > 0 : (m.geometry.attributes.position && Math.min(m.geometry.drawRange.count, m.geometry.attributes.position.count) > 0))).length, vertices: (props.geometry.attributes.position ? Math.min(props.geometry.drawRange.count, props.geometry.attributes.position.count) : 0) + (groundGeo.attributes.position ? groundGeo.attributes.position.count : 0), trees: trees.count, lamps: lamps.length, tier: TIERS[tier] }; }
  function dispose() {
    scene.remove(group);
    for (const m of [ground, props, trees, decals, glow, atmosMesh, cap]) if (m) m.geometry.dispose();
    for (const m of [groundMat, propMat, treeMat, decalMat, glowMat, atmosMat, capMat]) if (m) m.dispose();
    decalTex.dispose(); hTex.dispose(); trees.dispose();
  }
  return { group, update, setQuality, dispose, stats, lamps, uniforms: U, meshes: { ground, props, trees, decals, glow, atmos: atmosMesh, cap } };
}

// lamp glow pieces: halo billboard (kind 0), light cone (kind 1), lens (kind 2)
function addGlow(G, li, pos) {
  const push = (p, n, uv, kind, cx, cy, c) => { G.pos.push(p.x, p.y, p.z); G.nrm.push(n.x, n.y, n.z); G.uv.push(uv[0], uv[1]); G.glow.push(kind, li, cx, cy); G.center.push(c.x, c.y, c.z); };
  const Z = new THREE.Vector3(0, 1, 0);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  for (const [cx, cy] of corners) push(pos, Z, [0, 0], 0, cx, cy, pos);
  // cone: open frustum from the head (r 0.14) to the ground (r = lampConeRadius)
  const segs = 14, r0 = 0.14, r1 = YARD.lampConeRadius, top = pos.y - 0.02;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
    const v = (a, r, y) => new THREE.Vector3(pos.x + Math.cos(a) * r, y, pos.z + Math.sin(a) * r), n = (a) => new THREE.Vector3(Math.cos(a), 0.3, Math.sin(a)).normalize();
    const A = v(a0, r0, top), B = v(a1, r0, top), C = v(a1, r1, 0), Dd = v(a0, r1, 0);
    for (const [p, a, h] of [[Dd, a0, 0], [C, a1, 0], [B, a1, 1], [Dd, a0, 0], [B, a1, 1], [A, a0, 1]]) push(p, n(a), [0, h], 1, 0, 0, pos);
  }
  // lens: small flat disc under the head
  const L = 8, rl = 0.15, yl = pos.y + 0.012;
  for (let i = 0; i < L; i++) { const a0 = (i / L) * 6.283, a1 = ((i + 1) / L) * 6.283; for (const [x, z] of [[0, 0], [Math.cos(a0) * rl * 1.4, Math.sin(a0) * rl], [Math.cos(a1) * rl * 1.4, Math.sin(a1) * rl]]) push(new THREE.Vector3(pos.x + x, yl, pos.z + z), Z, [0, 1], 2, 0, 0, pos); }
}
