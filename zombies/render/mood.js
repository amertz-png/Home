// render/mood.js — mixed-reality lighting / mood stack for three.js r187 (WebGLRenderer, immersive-ar, premultiplied alpha).
//
// What it owns
//   * "Blackout": darkness drawn over camera passthrough. Framebuffer gets rgb~0, a = A*(1-light) so the compositor
//     shows passthrough * (1 - a). Two layers, both in the OPAQUE render list so they are drawn before everything:
//       - fallback : one full-view triangle (covers every pixel; lights evaluated at a nominal distance along the view ray)
//       - room     : the scanned wall/floor/ceiling rectangles (lights + shadows evaluated at the true world position)
//   * A shadow-casting SpotLight (the flashlight) and an optional shadow-casting DirectionalLight. Their shadows on the
//     REAL room are computed inside the room darkness shader (not with separate ShadowMaterial planes).
//   * One PointLight that follows the strongest flash so virtual objects are lit by muzzle flashes / explosions.
//   * ACES + grade through THREE.CustomToneMapping (no post pass), runtime-tunable through one shared uniform.
//   * A procedural night-interior PMREM environment.
//   * Fake light shafts (additive cards) + the matching light pool on the real floor/walls.
//
// Render order contract (the opaque list is always drawn before the transparent list; each is sorted by renderOrder):
//   opaque      -1000 darkness room       NoBlending, depth test+write with depth "squashed" to the far end of the range
//   opaque       -990 darkness fallback   NoBlending, drawn at the far plane, depth test on -> only fills what the planes left open
//                     (with quality.sortPlanes=false neither uses depth and the order is fallback -1000, room -990)
//   opaque       -980 shaft erase         alpha-only multiply (optional)
//   opaque        -20 portal planes       (game)   must write a = 1
//   opaque        -10 wall occluders      (game)   colorWrite false
//   opaque          0 zombies, guns, props (game)  write a = 1
//   transparent     4 shaft cards         additive rgb, alpha untouched
//   transparent  5..  particles, UI       (game)   additive ones must leave alpha untouched, see additiveOverPassthrough()
import * as THREE from 'three';

export const RENDER_ORDER = { DARK_FIRST: -1000, DARK_SECOND: -990, SHAFT_ERASE: -980, PORTAL: -20, OCCLUDER: -10, SHAFT: 4, PREVIEW_BACKDROP: -2000 };
export const MAX_BLACKOUT = 0.85;
export const MAX_POINTS = 4, MAX_OPENINGS = 4;

// =====================================================================================================================
// 1. Tone mapping + grade (no post pass)
// =====================================================================================================================
// One shared uniform object. value is a Float32Array ON PURPOSE: UniformsUtils.clone() deep-copies Vector4/Color but
// passes typed arrays by reference, so every built-in material ends up pointing at this very array.
//   [0] desaturate 0..1   [1] contrast delta (0 = none, 0.2 = +20 %)   [2] split-tone amount 0..1   [3] amount 0..1
// All zeros = plain ACES, so a program that never receives the uniform still looks sane.
export const gradeUniform = { value: new Float32Array([0.3, 0.12, 0.6, 1.0]) };
const GRADE_NEEDLE = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
const GRADE_GLSL = /* glsl */`
uniform vec4 uMoodGrade;
vec3 CustomToneMapping( vec3 color ) {
	vec3 aces = ACESFilmicToneMapping( color );                       // uses toneMappingExposure (renderer.toneMappingExposure)
	float l = dot( aces, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec3 g = mix( aces, vec3( l ), uMoodGrade.x );                    // desaturate
	g = 0.18 * pow( max( g, vec3( 1e-5 ) ) / 0.18, vec3( 1.0 + uMoodGrade.y ) ); // contrast around mid grey
	float t = smoothstep( 0.0, 0.55, l );
	g *= 1.0 + uMoodGrade.z * mix( vec3( -0.10, 0.00, 0.14 ), vec3( 0.07, 0.02, -0.08 ), t ); // cool shadows / warm highlights
	return saturate( mix( aces, g, uMoodGrade.w ) );
}`;
let gradeInstalled = false;

/** Call ONCE, before the first frame is rendered (programs compiled earlier keep the old chunk). */
export function installGrade(renderer) {
  if (!gradeInstalled) {
    const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
    if (!chunk.includes(GRADE_NEEDLE)) throw new Error('mood: tonemapping_pars_fragment changed, CustomToneMapping stub not found');
    THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(GRADE_NEEDLE, GRADE_GLSL);
    // (a) every built-in material: its uniforms are cloned from ShaderLib at compile time
    for (const k in THREE.ShaderLib) THREE.ShaderLib[k].uniforms.uMoodGrade = gradeUniform;
    // (b) ShaderMaterials (and anything else) that do not define their own onBeforeCompile
    THREE.Material.prototype.onBeforeCompile = function (shader) { shader.uniforms.uMoodGrade = gradeUniform; };
    gradeInstalled = true;
  }
  renderer.toneMapping = THREE.CustomToneMapping;
}
/** (c) for ShaderMaterials that DO have their own onBeforeCompile: call this from it (or put gradeUniform in .uniforms). */
export function gradeShader(shader) { shader.uniforms.uMoodGrade = gradeUniform; return shader; }
/** Runtime: no recompile. */
export function setGrade({ desaturate, contrast, split, amount } = {}) {
  const v = gradeUniform.value;
  if (desaturate !== undefined) v[0] = desaturate; if (contrast !== undefined) v[1] = contrast;
  if (split !== undefined) v[2] = split; if (amount !== undefined) v[3] = amount;
}
/** JS mirror of the GLSL above, linear in -> linear out (used by the tests and by a tuning UI). */
export function gradeReference(rgb, exposure = 1, g = gradeUniform.value) {
  const mul = (m, v) => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
  const IN = [0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777], OUT = [1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602];
  const sat = (x) => Math.min(1, Math.max(0, x)), ss = (a, b, x) => { const t = sat((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  let c = mul(IN, rgb.map((x) => x * exposure / 0.6)).map((v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081));
  const aces = mul(OUT, c).map(sat), l = 0.2126 * aces[0] + 0.7152 * aces[1] + 0.0722 * aces[2];
  let o = aces.map((x) => x + (l - x) * g[0]).map((x) => 0.18 * Math.pow(Math.max(x, 1e-5) / 0.18, 1 + g[1]));
  const t = ss(0, 0.55, l), cool = [-0.10, 0, 0.14], warm = [0.07, 0.02, -0.08];
  o = o.map((x, i) => x * (1 + g[2] * (cool[i] + (warm[i] - cool[i]) * t)));
  return o.map((x, i) => sat(aces[i] + (x - aces[i]) * g[3]));
}

// =====================================================================================================================
// 2. Blending helpers for the game's own materials
// =====================================================================================================================
/** three's AdditiveBlending does dst.a += src.a, which DIMS passthrough behind every glow sprite. This keeps alpha as is. */
export function additiveOverPassthrough(material) {
  material.transparent = true; material.blending = THREE.CustomBlending; material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.SrcAlphaFactor; material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.ZeroFactor; material.blendDstAlpha = THREE.OneFactor;
  material.depthWrite = false; material.forceSinglePass = true; material.needsUpdate = true; return material; // single pass: three draws a
  // transparent double-sided material twice (back faces, then front) and re-evaluates its program parameters for each
}

// =====================================================================================================================
// 3. Environment
// =====================================================================================================================
/** Small procedural night interior -> PMREM. Returns { texture, target, ms }. Call outside an XR session. */
export function makeNightEnvironment(renderer, { size = 256, sigma = 0.035, ambient = 1, practical = 1, moon = 1 } = {}) {
  const t0 = performance.now(), s = new THREE.Scene(), mats = [], geos = [];
  const add = (geo, r, g, b, side = THREE.FrontSide) => { const m = new THREE.MeshBasicMaterial({ side }); m.color.setRGB(r, g, b); mats.push(m); geos.push(geo); const o = new THREE.Mesh(geo, m); s.add(o); return o; };
  add(new THREE.BoxGeometry(7, 3, 7), 0.020 * ambient, 0.026 * ambient, 0.042 * ambient, THREE.BackSide);                       // dim cool walls
  add(new THREE.PlaneGeometry(7, 7), 0.008 * ambient, 0.008 * ambient, 0.010 * ambient).rotateX(-Math.PI / 2).position.y = -1.49; // darker floor
  add(new THREE.PlaneGeometry(1.3, 1.5), 2.2 * moon, 3.4 * moon, 5.6 * moon).rotateY(Math.PI / 2).position.set(-3.49, 0.3, -0.6); // moonlit window (-x wall)
  add(new THREE.PlaneGeometry(1.6, 2.2), 0.10 * moon, 0.15 * moon, 0.26 * moon).rotateX(-Math.PI / 2).position.set(-2.0, -1.48, -0.6); // its pool on the floor
  add(new THREE.SphereGeometry(0.16, 12, 8), 46 * practical, 24 * practical, 8 * practical).position.set(2.4, 0.5, -2.6);         // warm practical lamp
  add(new THREE.PlaneGeometry(2.4, 2.0), 0.55 * practical, 0.26 * practical, 0.08 * practical).position.set(2.4, 0.4, -3.49);     // its glow on the wall behind
  const xr = renderer.xr.enabled; renderer.xr.enabled = false; // PMREM's own passes call renderer.render(): while presenting that would use the XR camera
  const pmrem = new THREE.PMREMGenerator(renderer), target = pmrem.fromScene(s, sigma, 0.1, 20, { size });
  renderer.xr.enabled = xr; pmrem.dispose(); mats.forEach((m) => m.dispose()); geos.forEach((g) => g.dispose());
  return { texture: target.texture, target, ms: performance.now() - t0 };
}

/** Same mood painted analytically into a tiny float equirect and filtered with fromEquirectangular(): no scene render, no blur pass.
 *  Returns { texture, target, ms }. Directions: +x right, +y up; lamp on the far right, moon window on the left. */
export function makeNightEnvironmentEquirect(renderer, { width = 128, ambient = 1, practical = 1, moon = 1, unguarded = false } = {}) {
  const t0 = performance.now(), W = width, H = width / 2, data = new Uint16Array(W * H * 4), hf = THREE.DataUtils.toHalfFloat; // half float: linear filtering is core WebGL2 (float needs OES_texture_float_linear)
  const lobe = (dx, dy, dz, lx, ly, lz, sharp) => Math.exp(sharp * (dx * lx + dy * ly + dz * lz - 1));
  const nrm = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; }, LAMP = nrm(2.4, 0.5, -2.6), GLOW = nrm(2.4, 0.4, -3.5), MOON = nrm(-3.5, 0.3, -0.6), POOL = nrm(-2.0, -1.5, -0.6);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const u = (i + 0.5) / W, v = (j + 0.5) / H, phi = (u - 0.5) * Math.PI * 2, th = (v - 0.5) * Math.PI; // DataTexture row 0 = bottom (v=0 -> down)
    const dy = Math.sin(th), c = Math.cos(th), dx = c * Math.cos(phi), dz = c * Math.sin(phi); // three's equirect convention: u = atan2(z, x) / 2PI + 0.5
    const floor = dy < -0.45 ? 0.35 : 1; let r = 0.020 * ambient * floor, g = 0.026 * ambient * floor, b = 0.042 * ambient * floor;
    const l1 = lobe(dx, dy, dz, ...LAMP, 900) * 46 * practical + lobe(dx, dy, dz, ...GLOW, 14) * 0.55 * practical; r += l1; g += l1 * 0.5; b += l1 * 0.16;
    const l2 = lobe(dx, dy, dz, ...MOON, 60) * 2.2 * moon + lobe(dx, dy, dz, ...POOL, 16) * 0.10 * moon; r += l2; g += l2 * 1.55; b += l2 * 2.55;
    const o = (j * W + i) * 4; data[o] = hf(r); data[o + 1] = hf(g); data[o + 2] = hf(b); data[o + 3] = hf(1);
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType); tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.wrapS = THREE.RepeatWrapping; tex.needsUpdate = true;
  const xr = renderer.xr.enabled; if (!unguarded) renderer.xr.enabled = false;
  const pmrem = new THREE.PMREMGenerator(renderer), target = pmrem.fromEquirectangular(tex); renderer.xr.enabled = xr; pmrem.dispose(); tex.dispose();
  return { texture: target.texture, target, ms: performance.now() - t0 };
}

// =====================================================================================================================
// 4. Darkness shaders
// =====================================================================================================================
const DARK_PARS = /* glsl */`
uniform float uDark, uFlash, uLightTint, uFallbackDist;
uniform vec3 uDarkTint, uSpotPos, uSpotDir, uSpotCol;
uniform vec2 uSpotCone, uShadowK;          // cone: (cos outer, cos inner)   shadowK: (flashlight shadow floor, directional strength)
uniform vec4 uSpot;                        // intensity, range, quadratic falloff, n.l weight
uniform vec4 uPtPos[ MOOD_POINTS ];        // xyz, radius
uniform vec4 uPtCol[ MOOD_POINTS ];        // rgb, intensity (already faded)
// opening light pools: a world point is projected back along the shaft direction onto the opening plane with three plane equations
uniform vec4 uOpX[ MOOD_OPENINGS ];        // dot(vec4(P,1), .) = lateral position on the opening
uniform vec4 uOpY[ MOOD_OPENINGS ];        // ... vertical position
uniform vec4 uOpT[ MOOD_OPENINGS ];        // ... distance travelled along the shaft
uniform vec4 uOpP[ MOOD_OPENINGS ];        // half width, half height, intensity
uniform vec3 uOpD[ MOOD_OPENINGS ];        // direction the light travels (into the room)
uniform vec3 uOpCol;
float moodIGN( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
// P world position, N surface normal facing the viewer, sSh/dSh shadow factors (1 = lit)
vec4 moodDarkness( vec3 P, vec3 N, float sSh, float dSh ) {
	vec3 tint = vec3( 0.0 );
	float sp = 0.0, L = uFlash;
	if ( uSpot.x > 0.0 ) {                                                // uniform-coherent branches: free on a GPU, skip the maths when a light is off
		vec3 d = P - uSpotPos; float dist = length( d ); vec3 l = d / max( dist, 1e-4 );
		float cone = smoothstep( uSpotCone.x, uSpotCone.y, dot( l, uSpotDir ) );
		float att = uSpot.x * smoothstep( uSpot.y, uSpot.y * 0.5, dist ) / ( 1.0 + uSpot.z * dist * dist );
		sp = cone * att * mix( 1.0, clamp( dot( N, -l ), 0.0, 1.0 ), uSpot.w );
		L += sp * sSh; tint += uSpotCol * min( sp * sSh, 1.0 );
	}
	#if MOOD_NPOINTS > 0
	for ( int i = 0; i < MOOD_NPOINTS; i ++ ) {
		if ( uPtCol[ i ].a > 0.0 ) {
			vec3 q = uPtPos[ i ].xyz - P; float r2 = dot( q, q ), R = uPtPos[ i ].w;
			float f = clamp( 1.0 - r2 / ( R * R ), 0.0, 1.0 ); f *= f;
			float a = uPtCol[ i ].a * f * mix( 1.0, clamp( dot( N, q * inversesqrt( max( r2, 1e-6 ) ) ), 0.0, 1.0 ), 0.5 );
			L += a; tint += uPtCol[ i ].rgb * min( a, 1.5 );
		}
	}
	#endif
	#if defined( MOOD_ROOM ) && MOOD_NOPENINGS > 0
	vec4 P4 = vec4( P, 1.0 );
	for ( int i = 0; i < MOOD_NOPENINGS; i ++ ) {                        // light pool on real surfaces in front of an opening
		float t = dot( P4, uOpT[ i ] ), soft = 0.03 + 0.06 * t;
		float m = ( 1.0 - smoothstep( -soft, soft, abs( dot( P4, uOpX[ i ] ) ) - uOpP[ i ].x ) ) * ( 1.0 - smoothstep( -soft, soft, abs( dot( P4, uOpY[ i ] ) ) - uOpP[ i ].y ) );
		m *= step( 0.03, t ) * clamp( dot( N, -uOpD[ i ] ), 0.0, 1.0 ) * uOpP[ i ].z;
		L += m * dSh; tint += uOpCol * ( m * dSh );
	}
	#endif
	float a = uDark * ( 1.0 - clamp( L, 0.0, 1.0 ) );                       // a shadowed light simply does not lift the blackout ...
	a = max( a, uShadowK.x * clamp( sp, 0.0, 1.0 ) * ( 1.0 - sSh ) );       // ... and with a weak blackout the flashlight shadow still reads (never darker than max(A, k))
	a = 1.0 - ( 1.0 - a ) * ( 1.0 - uShadowK.y * ( 1.0 - dSh ) );           // directional (grounding) shadow: constant relative darkening of what is left
	a = clamp( a + step( 0.003, a ) * ( moodIGN( gl_FragCoord.xy ) - 0.5 ) / 255.0, 0.0, 1.0 ); // dither the 8-bit alpha ramp
	return vec4( uDarkTint * a + min( tint * uLightTint, vec3( 1.0 ) ), a );   // premultiplied, display-referred, never tone mapped
}`;

const FALLBACK_VERT = /* glsl */`
varying vec3 vDir;
void main() {
	gl_Position = vec4( position.xy, 1.0 - 2e-7, 1.0 );                       // full-view triangle at the far plane, per eye in XR
	vec4 v = inverse( projectionMatrix ) * vec4( position.xy, 1.0, 1.0 );
	vDir = transpose( mat3( viewMatrix ) ) * ( v.xyz / v.w );
}`;
const FALLBACK_FRAG = /* glsl */`
varying vec3 vDir;
${DARK_PARS}
void main() {
	vec3 V = normalize( vDir );
	gl_FragColor = moodDarkness( cameraPosition + V * uFallbackDist, -V, 1.0, 1.0 );
}`;
const ROOM_VERT = /* glsl */`
#include <common>
#include <shadowmap_pars_vertex>
uniform float uSquash;
varying vec3 vW; varying vec3 vN;
void main() {
	#include <beginnormal_vertex>
	#include <defaultnormal_vertex>
	#include <begin_vertex>
	#include <project_vertex>
	#include <worldpos_vertex>
	#include <shadowmap_vertex>
	vW = ( modelMatrix * vec4( position, 1.0 ) ).xyz; vN = normalize( mat3( modelMatrix ) * normal );
	// Keep the planes depth-sorted among themselves but behind every virtual object: z_ndc' = 1 - s * (1 - z_ndc)
	gl_Position.z = mix( gl_Position.w, gl_Position.z, uSquash );
}`;
const ROOM_FRAG = /* glsl */`
#define MOOD_ROOM
varying vec3 vW; varying vec3 vN;
#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
${DARK_PARS}
void main() {
	vec3 V = normalize( vW - cameraPosition ); vec3 N = normalize( vN ); N = faceforward( N, V, N );
	float sSh = 1.0, dSh = 1.0;
	#if defined( USE_SHADOWMAP ) && ! defined( MOOD_NO_SHADOW )
		#if NUM_SPOT_LIGHT_SHADOWS > 0
			sSh = getShadow( spotShadowMap[ 0 ], spotLightShadows[ 0 ].shadowMapSize, spotLightShadows[ 0 ].shadowIntensity, spotLightShadows[ 0 ].shadowBias, spotLightShadows[ 0 ].shadowRadius, vSpotLightCoord[ 0 ] );
		#endif
		#if NUM_DIR_LIGHT_SHADOWS > 0
			dSh = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowIntensity, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );
		#endif
	#endif
	gl_FragColor = moodDarkness( vW, N, sSh, dSh );
}`;

const SHAFT_VERT = /* glsl */`
attribute vec3 aCardN; attribute float aSeed;
varying vec2 vUv; varying vec3 vW; varying vec3 vCN; varying float vSeed;
void main() {
	vUv = uv; vSeed = aSeed; vCN = aCardN;
	vec4 w = modelMatrix * vec4( position, 1.0 ); vW = w.xyz;
	gl_Position = projectionMatrix * viewMatrix * w;
}`;
const SHAFT_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uIntensity, uTime, uErase;
varying vec2 vUv; varying vec3 vW; varying vec3 vCN; varying float vSeed;
void main() {
	float edge = smoothstep( 0.0, 0.3, vUv.x ) * smoothstep( 1.0, 0.7, vUv.x );            // soft sides
	float along = smoothstep( 0.0, 0.05, vUv.y ) * pow( 1.0 - vUv.y, 1.6 );                  // fades into the room
	float streak = 0.62 + 0.38 * sin( vUv.x * 21.0 + vSeed * 6.283 + 1.7 * sin( vUv.x * 6.0 + uTime * 0.25 + vSeed * 9.0 ) );
	vec3 toCam = cameraPosition - vW; float dc = length( toCam );
	float view = smoothstep( 0.08, 0.5, abs( dot( toCam / dc, normalize( vCN ) ) ) );        // edge-on cards vanish
	float a = edge * along * streak * view * smoothstep( 0.15, 0.7, dc ) * uIntensity;      // and so do cards in your face
	#ifdef MOOD_ERASE
		gl_FragColor = vec4( 0.0, 0.0, 0.0, clamp( a * uErase, 0.0, 1.0 ) );                   // dst.a *= 1 - this
	#else
		gl_FragColor = vec4( uColor * a, 0.0 );                                               // rgb is added, alpha untouched
	#endif
}`;

const v3 = (a) => (a && a.isVector3 ? a : Array.isArray(a) ? new THREE.Vector3(a[0], a[1], a[2]) : new THREE.Vector3(a.x, a.y, a.z));

/** room.js walls ({cx, cz, nx, nz, w, h}) -> rectangles for setRoom(): walls + bounding floor + bounding ceiling. */
export function planesFromWalls(walls, { floorY = 0, ceilY = null, pad = 0.5, floor = true, ceiling = true } = {}) {
  const out = []; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, H = 0;
  for (const w of walls) {
    const h = Math.max(w.h, 2.4); H = Math.max(H, h);
    out.push({ center: [w.cx, floorY + h / 2, w.cz], right: [w.nz, 0, -w.nx], up: [0, 1, 0], width: w.w, height: h });
    for (const s of [-1, 1]) { const x = w.cx + w.nz * s * w.w / 2, z = w.cz - w.nx * s * w.w / 2; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  }
  if (!walls.length) return out;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, W = x1 - x0 + pad * 2, D = z1 - z0 + pad * 2;
  if (floor) out.push({ center: [cx, floorY, cz], right: [1, 0, 0], up: [0, 0, -1], width: W, height: D });
  if (ceiling) out.push({ center: [cx, ceilY ?? floorY + H, cz], right: [1, 0, 0], up: [0, 0, 1], width: W, height: D });
  return out;
}

// =====================================================================================================================
// 5. Mood
// =====================================================================================================================
export class Mood {
  constructor(renderer, scene, camera, opts = {}) {
    this.renderer = renderer; this.scene = scene; this.camera = camera;
    this.blackout = 0; this._blackTarget = 0; this._blackRate = 0;
    this.flashlightOn = false; this.flashlightIntensity = opts.flashlightIntensity ?? 22; this.flashlightReach = opts.flashlightReach ?? 2.0;
    this.q = { shadows: 1024, shadowType: THREE.PCFShadowMap, shadowEvery: 1, dirShadow: 0, roomShadows: true, shaftCards: 2, sortPlanes: true, points: MAX_POINTS, fallback: true };
    this._frame = 0; this._flash = 0; this._flashLife = 1; this._flashAmt = 0;
    this.flashes = Array.from({ length: MAX_POINTS }, () => ({ t: 0, life: 1, intensity: 0, cur: 0, color: new THREE.Color() }));
    const arr4 = (n) => Array.from({ length: n }, () => new THREE.Vector4()), arr3 = (n) => Array.from({ length: n }, () => new THREE.Vector3(0, 0, 1));
    const U = this.uniforms = {
      uDark: { value: 0 }, uDarkTint: { value: new THREE.Vector3(0.006, 0.010, 0.020) }, uFlash: { value: 0 }, uLightTint: { value: 0.07 }, uFallbackDist: { value: 3 },
      uSpotPos: { value: new THREE.Vector3() }, uSpotDir: { value: new THREE.Vector3(0, 0, -1) }, uSpotCol: { value: new THREE.Vector3(1, 0.93, 0.78) },
      uSpotCone: { value: new THREE.Vector2() }, uSpot: { value: new THREE.Vector4(0, 14, 0.035, 0.6) }, uShadowK: { value: new THREE.Vector2(0.45, 0.4) },
      uPtPos: { value: arr4(MAX_POINTS) }, uPtCol: { value: arr4(MAX_POINTS) },
      uOpX: { value: arr4(MAX_OPENINGS) }, uOpY: { value: arr4(MAX_OPENINGS) }, uOpT: { value: arr4(MAX_OPENINGS) }, uOpP: { value: arr4(MAX_OPENINGS) }, uOpD: { value: arr3(MAX_OPENINGS) },
      uOpCol: { value: new THREE.Vector3(0.55, 0.72, 1.0) }, uSquash: { value: 0.004 },
    };
    const defines = this.defines = { MOOD_POINTS: MAX_POINTS, MOOD_OPENINGS: MAX_OPENINGS, MOOD_NPOINTS: MAX_POINTS, MOOD_NOPENINGS: 0 }; // array sizes are fixed, loop counts are what is live
    // --- full-view fallback layer ---
    const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.fallbackMat = new THREE.ShaderMaterial({ name: 'MoodDarkFallback', uniforms: U, defines, vertexShader: FALLBACK_VERT, fragmentShader: FALLBACK_FRAG,
      transparent: false, blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
    this.fallback = new THREE.Mesh(tri, this.fallbackMat); this.fallback.frustumCulled = false; this.fallback.visible = false; scene.add(this.fallback);
    // --- room planes ---
    this.roomMat = new THREE.ShaderMaterial({ name: 'MoodDarkRoom', uniforms: Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.lights), U), defines, vertexShader: ROOM_VERT, fragmentShader: ROOM_FRAG,
      lights: true, transparent: false, blending: THREE.NoBlending, depthTest: true, depthWrite: true, side: THREE.DoubleSide, toneMapped: false, fog: false });
    this.room = new THREE.Mesh(new THREE.BufferGeometry(), this.roomMat); this.room.frustumCulled = false; this.room.visible = false; scene.add(this.room);
    this._hasRoom = false; this.bounds = new THREE.Sphere(new THREE.Vector3(0, 1.2, 0), 5);
    // --- lights for the virtual objects (never toggle .visible / .castShadow per frame: that recompiles every lit material) ---
    this.spot = new THREE.SpotLight(0xffeecd, 0, 0, opts.flashlightAngle ?? 0.42, opts.flashlightPenumbra ?? 0.45, 2);
    this.spot.shadow.camera.near = 0.12; this.spot.shadow.camera.far = 14; this.spot.shadow.bias = -0.0008; this.spot.shadow.normalBias = 0.02; this.spot.shadow.radius = 2.5;
    scene.add(this.spot, this.spot.target);
    this.point = new THREE.PointLight(0xffb060, 0, 6, 2); scene.add(this.point);
    this.sun = null;
    // --- shafts ---
    const sU = this.shaftUniforms = { uColor: { value: new THREE.Vector3(0.36, 0.50, 0.78) }, uIntensity: { value: 0.22 }, uTime: { value: 0 }, uErase: { value: 0 } };
    this.shaftMat = new THREE.ShaderMaterial({ name: 'MoodShaft', uniforms: sU, vertexShader: SHAFT_VERT, fragmentShader: SHAFT_FRAG, side: THREE.DoubleSide, toneMapped: false, fog: false,
      transparent: true, forceSinglePass: true, depthWrite: false, depthTest: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    this.shaftEraseMat = new THREE.ShaderMaterial({ name: 'MoodShaftErase', uniforms: sU, defines: { MOOD_ERASE: 1 }, vertexShader: SHAFT_VERT, fragmentShader: SHAFT_FRAG, side: THREE.DoubleSide, toneMapped: false, fog: false,
      transparent: false, depthWrite: false, depthTest: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
    this.shafts = new THREE.Mesh(new THREE.BufferGeometry(), this.shaftMat); this.shafts.frustumCulled = false; this.shafts.renderOrder = RENDER_ORDER.SHAFT; this.shafts.visible = false; scene.add(this.shafts);
    this.shaftErase = new THREE.Mesh(this.shafts.geometry, this.shaftEraseMat); this.shaftErase.frustumCulled = false; this.shaftErase.renderOrder = RENDER_ORDER.SHAFT_ERASE; this.shaftErase.visible = false; scene.add(this.shaftErase);
    this._openings = []; this._shaftOpts = {};
    this._syncSpot(); this.setQuality(opts.quality || {});
  }

  // ---- blackout ----------------------------------------------------------------------------------------------------
  /** level 0..0.85 (clamped). fade = seconds to get there (0 = now). */
  setBlackout(level, fade = 0) {
    this._blackTarget = Math.min(MAX_BLACKOUT, Math.max(0, level));
    if (fade <= 0) { this.blackout = this._blackTarget; this._blackRate = 0; } else this._blackRate = Math.abs(this._blackTarget - this.blackout) / fade;
    this._apply();
  }
  /** Rectangles of the real room: [{ center, right, up, width, height }] (Vector3 or [x,y,z]); normal = right x up must face into the room. null clears. */
  setRoom(planes) {
    const g = new THREE.BufferGeometry(); this.room.geometry.dispose(); this.room.geometry = g; this._hasRoom = !!(planes && planes.length);
    if (this._hasRoom) {
      const pos = [], nor = [], idx = [], box = new THREE.Box3();
      planes.forEach((p, i) => {
        const c = v3(p.center), r = v3(p.right).clone().normalize(), u = v3(p.up).clone().normalize(), n = new THREE.Vector3().crossVectors(r, u).normalize();
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const q = c.clone().addScaledVector(r, sx * p.width / 2).addScaledVector(u, sy * p.height / 2); pos.push(q.x, q.y, q.z); nor.push(n.x, n.y, n.z); box.expandByPoint(q); }
        idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
      });
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
      box.getBoundingSphere(this.bounds);
    }
    this._fitSun(); this._apply();
  }
  /** World-space origin + direction of the weapon light, every frame. */
  setFlashlight(origin, dir, on = true) {
    const U = this.uniforms; U.uSpotPos.value.copy(origin); U.uSpotDir.value.copy(dir).normalize();
    this.spot.position.copy(origin); this.spot.target.position.copy(origin).add(U.uSpotDir.value); this.spot.target.updateMatrixWorld();
    if (on !== this.flashlightOn) { this.flashlightOn = on; this._syncSpot(); this._apply(); }
  }
  /** Short-lived point light (muzzle flash, explosion). At most 4 live at once; the weakest is replaced. */
  addFlash(pos, color = 0xffb060, intensity = 1, life = 0.08, radius = 4) {
    let best = 0, bv = Infinity; const N = Math.max(1, Math.min(MAX_POINTS, this.q.points | 0)); for (let i = 0; i < N; i++) { const f = this.flashes[i], v = f.t > 0 ? f.cur : -1; if (v < bv) { bv = v; best = i; } }
    const f = this.flashes[best]; f.t = f.life = Math.max(1e-3, life); f.intensity = f.cur = intensity; f.color.set(color);
    const c = f.color; this.uniforms.uPtPos.value[best].set(pos.x, pos.y, pos.z, radius); this.uniforms.uPtCol.value[best].set(c.r, c.g, c.b, intensity);
    this._apply(); return best;
  }
  /** Global flash: lifts the whole blackout for a moment (lightning, nuke pick-up). amount 0..1. */
  flash(amount = 1, life = 0.25) { this._flashAmt = amount; this._flash = this._flashLife = Math.max(1e-3, life); this.uniforms.uFlash.value = amount; this._apply(); }

  // ---- openings: shafts + pools -----------------------------------------------------------------------------------
  /** openings: [{ center, right, up, normal (into the room), width, height, intensity? }]. */
  setOpenings(openings = [], opts = {}) {
    const o = this._shaftOpts = Object.assign({ tilt: 0.75, skew: 0.15, length: 2.6, spread: 0.25, pool: 0.55 }, this._shaftOpts, opts), U = this.uniforms;
    this._openings = openings.slice(0, MAX_OPENINGS);
    const pos = [], uv = [], cn = [], seed = [], idx = [], K = Math.max(0, this.q.shaftCards | 0); let card = 0;
    for (let i = 0; i < MAX_OPENINGS; i++) {
      const op = this._openings[i]; if (!op) { U.uOpP.value[i].set(0, 0, 0, 0); continue; }
      const c = v3(op.center), r = v3(op.right).clone().normalize(), u = v3(op.up).clone().normalize(), n = v3(op.normal).clone().normalize();
      const D = n.clone().addScaledVector(u, -o.tilt).addScaledVector(r, o.skew).normalize();
      const dn = Math.max(D.dot(n), 1e-3), ex = r.clone().addScaledVector(n, -D.dot(r) / dn), ey = u.clone().addScaledVector(n, -D.dot(u) / dn), et = n.clone().divideScalar(dn);
      U.uOpX.value[i].set(ex.x, ex.y, ex.z, -ex.dot(c)); U.uOpY.value[i].set(ey.x, ey.y, ey.z, -ey.dot(c)); U.uOpT.value[i].set(et.x, et.y, et.z, -et.dot(c)); U.uOpP.value[i].set(op.width / 2, op.height / 2, o.pool * (op.intensity ?? 1), 0); U.uOpD.value[i].copy(D);
      const quad = (a, b, half, nrm) => { // a = point on the opening, b = across axis (unit), half = half extent across
        const base = pos.length / 3, sd = (card++ * 0.618034) % 1;
        for (const [su, sv] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { const q = a.clone().addScaledVector(b, su * half * (1 + sv * o.spread)).addScaledVector(D, sv * o.length); pos.push(q.x, q.y, q.z); uv.push(su * 0.5 + 0.5, sv); cn.push(nrm.x, nrm.y, nrm.z); seed.push(sd); }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      };
      const nV = new THREE.Vector3().crossVectors(u, D).normalize(), nH = new THREE.Vector3().crossVectors(r, D).normalize();
      for (let k = 0; k < K; k++) { const f = (k + 0.5) / K - 0.5; quad(c.clone().addScaledVector(r, f * op.width), u, op.height / 2, nV); quad(c.clone().addScaledVector(u, f * op.height), r, op.width / 2, nH); }
    }
    const g = new THREE.BufferGeometry();
    if (pos.length) { g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('aCardN', new THREE.Float32BufferAttribute(cn, 3)); g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1)); g.setIndex(idx); }
    this.shafts.geometry.dispose(); this.shafts.geometry = this.shaftErase.geometry = g; this._cards = card; this._setDefine('MOOD_NOPENINGS', o.pool > 0 ? this._openings.length : 0); this._apply();
  }
  /** intensity of the additive cards, erase 0..1 = how much the shaft volume also lifts the blackout behind it, color = display-referred rgb. */
  setShafts({ intensity, erase, color, pool } = {}) {
    const s = this.shaftUniforms; if (intensity !== undefined) s.uIntensity.value = intensity; if (erase !== undefined) s.uErase.value = erase; if (color) s.uColor.value.copy(v3(color));
    if (pool !== undefined) { this._shaftOpts.pool = pool; this._openings.forEach((op, i) => { this.uniforms.uOpP.value[i].z = pool * (op.intensity ?? 1); }); this._setDefine('MOOD_NOPENINGS', pool > 0 ? this._openings.length : 0); }
    this._apply();
  }

  /** true (default): immersive-ar, darkness is WRITTEN (rgb~0, a) for the compositor. false: desktop preview / immersive-vr, where the
   *  frame must stay opaque: darkness is blended "over" whatever backdrop was drawn before it (backdrop meshes: renderOrder
   *  RENDER_ORDER.PREVIEW_BACKDROP, depthWrite false) and alpha is left alone. */
  setPassthrough(on) {
    for (const m of [this.fallbackMat, this.roomMat]) {
      m.blending = on ? THREE.NoBlending : THREE.CustomBlending; m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor;
    }
    this.passthrough = on;
  }

  // ---- environment -------------------------------------------------------------------------------------------------
  setEnvironment(texture, intensity = 1) { this.scene.environment = texture; this.scene.environmentIntensity = intensity; }

  // ---- quality -----------------------------------------------------------------------------------------------------
  /** shadows: flashlight shadow-map size (0 = off) · shadowType · shadowEvery: re-render the shadow maps every n-th frame ·
   *  dirShadow: directional shadow-map size (0 = no directional light at all) · shaftCards: cards per axis per opening (0 = none) ·
   *  points: how many of the 4 flash slots the darkness shader evaluates (the weakest slots are dropped first) ·
   *  roomShadows: false = virtual objects still get shadows but the real room does not (saves the lookups in the darkness shader) ·
   *  sortPlanes: depth-sort the room planes among themselves (needed for non-convex rooms) ·
   *  fallback: false = skip the full-view layer while room planes are set (only for a scan known to enclose the player: any gap shows undimmed passthrough).
   *  Changing shadows/dirShadow recompiles lit materials. */
  setQuality(q = {}) {
    Object.assign(this.q, q); const r = this.renderer, Q = this.q;
    r.shadowMap.enabled = Q.shadows > 0 || Q.dirShadow > 0; r.shadowMap.type = Q.shadowType;
    this.spot.castShadow = Q.shadows > 0;
    if (Q.shadows > 0 && this.spot.shadow.mapSize.x !== Q.shadows) { this.spot.shadow.mapSize.set(Q.shadows, Q.shadows); if (this.spot.shadow.map) { this.spot.shadow.map.dispose(); this.spot.shadow.map = null; } }
    if (Q.dirShadow > 0 && !this.sun) {
      this.sun = new THREE.DirectionalLight(0x9fb8ff, 0.25); this.sun.castShadow = true; this.sun.shadow.bias = -0.0008; this.sun.shadow.normalBias = 0.02; this.sun.shadow.radius = 3;
      this.scene.add(this.sun, this.sun.target);
    } else if (!(Q.dirShadow > 0) && this.sun) { this.scene.remove(this.sun, this.sun.target); this.sun.shadow.dispose(); this.sun.dispose(); this.sun = null; }
    if (this.sun && this.sun.shadow.mapSize.x !== Q.dirShadow) { this.sun.shadow.mapSize.set(Q.dirShadow, Q.dirShadow); if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; } }
    const sort = !!Q.sortPlanes; this.roomMat.depthTest = this.roomMat.depthWrite = this.fallbackMat.depthTest = sort; // sorted: planes first, fallback only where they left a hole (no double fill)
    this.room.renderOrder = sort ? RENDER_ORDER.DARK_FIRST : RENDER_ORDER.DARK_SECOND; this.fallback.renderOrder = sort ? RENDER_ORDER.DARK_SECOND : RENDER_ORDER.DARK_FIRST;
    const noSh = !Q.roomShadows; if (noSh !== ('MOOD_NO_SHADOW' in this.roomMat.defines)) { this.roomMat.defines = Object.assign({}, this.roomMat.defines); if (noSh) this.roomMat.defines.MOOD_NO_SHADOW = 1; else delete this.roomMat.defines.MOOD_NO_SHADOW; this.roomMat.needsUpdate = true; }
    this._setDefine('MOOD_NPOINTS', Math.max(0, Math.min(MAX_POINTS, Q.points | 0)));
    this._fitSun(); if ('shaftCards' in q) this.setOpenings(this._openings); this._apply();
  }

  // ---- per frame ---------------------------------------------------------------------------------------------------
  update(dt) {
    const U = this.uniforms; this._frame++; this.shaftUniforms.uTime.value += dt;
    if (this._blackRate > 0) { const d = this._blackTarget - this.blackout, s = this._blackRate * dt; this.blackout = Math.abs(d) <= s ? this._blackTarget : this.blackout + Math.sign(d) * s; if (this.blackout === this._blackTarget) this._blackRate = 0; }
    if (this._flash > 0) { this._flash = Math.max(0, this._flash - dt); const k = this._flash / this._flashLife; U.uFlash.value = this._flashAmt * k * k; }
    let best = -1, bv = 0;
    for (let i = 0; i < this.flashes.length; i++) { // no closures: this runs every frame
      const f = this.flashes[i];
      if (f.t > 0) { f.t = Math.max(0, f.t - dt); const k = f.t / f.life; f.cur = f.intensity * k * k; } else f.cur = 0;
      U.uPtCol.value[i].w = f.cur; if (f.cur > bv) { bv = f.cur; best = i; }
    }
    if (best >= 0) { const p = U.uPtPos.value[best]; this.point.position.set(p.x, p.y, p.z); this.point.color.copy(this.flashes[best].color); this.point.intensity = bv * 12; this.point.distance = p.w * 1.5; } else this.point.intensity = 0;
    // shadow-map throttling: the light matrix is only refreshed together with the map, so a skipped frame stays self-consistent
    const sm = this.renderer.shadowMap, needSpot = this.q.shadows > 0 && this.flashlightOn, needSun = !!this.sun;
    if (sm.enabled) { sm.autoUpdate = false; sm.needsUpdate = (needSpot || needSun) && this._frame % Math.max(1, this.q.shadowEvery) === 0; }
    this._apply();
  }

  // ---- internals ---------------------------------------------------------------------------------------------------
  _setDefine(name, value) { // loop counts are compile-time: changing one recompiles the two darkness programs only (room set-up / settings menu, never per frame)
    for (const m of [this.fallbackMat, this.roomMat]) if (m.defines[name] !== value) { m.defines = Object.assign({}, m.defines, { [name]: value }); m.needsUpdate = true; }
  }
  _syncSpot() {
    const s = this.spot, U = this.uniforms, on = this.flashlightOn;
    s.intensity = on ? this.flashlightIntensity : 0;
    U.uSpotCone.value.set(Math.cos(s.angle), Math.cos(s.angle * (1 - s.penumbra))); U.uSpot.value.x = on ? this.flashlightReach : 0;
  }
  _fitSun() {
    if (!this.sun) return; const b = this.bounds, c = this.sun.shadow.camera, R = b.radius;
    this.sun.target.position.copy(b.center); this.sun.position.copy(b.center).add(new THREE.Vector3(0.25, 1, 0.15).normalize().multiplyScalar(R + 1)); this.sun.target.updateMatrixWorld();
    c.left = c.bottom = -R; c.right = c.top = R; c.near = 0.1; c.far = 2 * R + 2; c.updateProjectionMatrix();
  }
  _apply() {
    const U = this.uniforms; U.uDark.value = this.blackout;
    let anyFlash = false; for (let i = 0; i < this.flashes.length; i++) if (this.flashes[i].cur > 0) anyFlash = true;
    const lights = U.uLightTint.value > 0 && (U.uSpot.value.x > 0 || anyFlash);
    const pools = this._openings.length > 0 && this._shaftOpts.pool > 0 && U.uLightTint.value > 0;
    const shadows = this.renderer.shadowMap.enabled && this.q.roomShadows && ((this.q.shadows > 0 && this.flashlightOn && U.uShadowK.value.x > 0) || (!!this.sun && U.uShadowK.value.y > 0));
    const dark = this.blackout > 0.001;
    this.fallback.visible = (dark || lights) && (this.q.fallback || !this._hasRoom); // nothing to draw -> no full-screen fill at all
    this.room.visible = this._hasRoom && (dark || lights || pools || shadows);
    const cards = this._cards > 0 && this.shaftUniforms.uIntensity.value > 0;
    this.shafts.visible = cards; this.shaftErase.visible = cards && dark && this.shaftUniforms.uErase.value > 0;
  }
  dispose() {
    for (const o of [this.fallback, this.room, this.shafts, this.shaftErase, this.spot, this.spot.target, this.point]) this.scene.remove(o);
    if (this.sun) this.scene.remove(this.sun, this.sun.target);
    this.fallback.geometry.dispose(); this.room.geometry.dispose(); this.shafts.geometry.dispose();
    for (const m of [this.fallbackMat, this.roomMat, this.shaftMat, this.shaftEraseMat]) m.dispose();
    this.spot.dispose(); this.point.dispose();
  }
}
