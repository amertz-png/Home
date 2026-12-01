// Breach Night effects: pooled point-sprite particles, ambient dust motes and embers.
//
// One THREE.Points + one ShaderMaterial per blend mode:
//   solid  normal alpha blending (blood, dust, smoke, flecks), lit by FX_LIGHT (ambient + one spot cone)
//   glow   zero-alpha additive (sparks, fire, plasma, embers): adds rgb, leaves framebuffer alpha alone so the
//          passthrough behind a sprite is never dimmed (ARCHITECTURE.md section 2)
// Each particle has its own size, size-over-life, colour, alpha-over-life, rotation, sprite (cell of a small procedural
// atlas), gravity, drag, turbulence and floor behaviour. Positions are simulated on the CPU in a ring buffer; everything
// else is written once at spawn and animated in the vertex shader from uTime. Only the live range is uploaded and drawn.
// Nothing here allocates after construction.
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------------------- tunables
export const PARTICLE_TUNING = {
  solidCap: 1100,          // solid pool size at quality.particles = 1
  glowCap: 1100,           // glow pool size at quality.particles = 1
  maxMult: 1.25,           // buffers are allocated for cap * maxMult (the ultra tier)
  capWait: 2,              // s: a new pool size waits for the ring to empty (no particles vanish mid-wave), at most this long
  atlasCell: 128,          // px per atlas cell (atlas is 4 x 2 cells)
  floorY: 0,               // floor plane particles collide with
  floorPad: 0.012,         // resting height above the floor, metres
  nearFade: [0.10, 0.32],  // particles fade out between these distances from the eye (never a sprite in your face)
  coolTint: [1.0, 0.28, 0.06], // glow colour multiplier a fully "cooled" particle ends at
  renderOrder: { solid: 5, glow: 6, dust: 7 },
  dust: {
    count: 1400,           // motes at quality.particles = 1 (~19 per cubic metre; only the lit ones rasterise)
    box: [5, 3, 5],        // wrap volume that follows the player, metres
    size: 0.008,           // mote diameter, metres (scaled 0.5..1.5 per mote)
    drift: [0.018, -0.006, 0.011], // slow air current, m/s
    wobble: 0.06,          // metres of lazy sideways wander
    gain: 1.4,             // brightness multiplier
    minPx: 2.0,            // motes never draw smaller than this many pixels (their alpha drops instead)
  },
  bloomMax: 32,            // absolute ceiling for concurrent fake-bloom sprites (quality.glowSprites caps below it)
};

/** Atlas cells, 4 columns x 2 rows, row 0 at the top. */
export const SPRITE = { PUFF: 0, SMOKE: 1, STREAK: 2, CHUNK: 3, DROP: 4, EMBER: 5, MOTE: 6, FLASH: 7 };
/** What a particle does when it reaches the floor. */
export const FLOOR = { NONE: 0, STICK: 1, DIE: 2, BOUNCE: 3 };

const STYLE_DEFAULTS = {
  sprite: 0,      // SPRITE.*
  size: 0.05,     // start diameter, metres
  grow: 1,        // end diameter = size * grow (eased: fast at first)
  sizeVar: 0.25,  // +- fraction
  life: 0.6,      // seconds
  lifeVar: 0.3,   // +- fraction
  alpha: 1,       // peak opacity (glow: intensity)
  fadeIn: 0,      // fraction of life spent fading in
  fadeOut: 0.6,   // fraction of life at which the fade-out starts
  rot: 1,         // random start rotation, fraction of a full turn
  spin: 0,        // +- radians per second
  stretch: 0,     // seconds of motion blur along the velocity (spark streaks, flying droplets)
  elong: 0,       // fixed length:width ratio along the sprite's own rotation (splinters); ignored when stretch > 0
  gravity: 0,     // m/s^2 downward (negative rises)
  drag: 0,        // 1/s
  turb: 0,        // m/s^2 of lazy swirl (smoke)
  floor: 0,       // FLOOR.*
  bounce: 0.3,    // restitution for FLOOR.BOUNCE
  cool: 0,        // 0..1 colour shift toward PARTICLE_TUNING.coolTint over life (glow) / darkening (solid)
  flicker: 0,     // 0..1 brightness flicker depth
  tag: 0,         // passed to system.onFloor when a FLOOR.DIE particle lands
};
/** Fill in the defaults so every style object has the same shape. Call at module level, never per frame. */
export function style(o) { return Object.assign({}, STYLE_DEFAULTS, o); }

// ---------------------------------------------------------------------------------------------------------- shared
/** Lighting for the unlit-looking parts of the fx (solid particles, decals, dust). One object, shared by reference. */
export const FX_LIGHT = {
  uAmbient: { value: new THREE.Color(1, 1, 1) },                 // light on everything
  uSpotPos: { value: new THREE.Vector4(0, -1000, 0, 1) },        // xyz, range
  uSpotDir: { value: new THREE.Vector4(0, 0, -1, 2) },           // xyz, cos(outer half angle); 2 = off
  uSpotCol: { value: new THREE.Vector4(0, 0, 0, 3) },            // rgb * strength, cos(inner half angle)
};
export function setFxAmbient(r, g, b) { FX_LIGHT.uAmbient.value.setRGB(r, g, b); }
/** Flashlight cone for solid particles, decals and dust. angle = half angle in radians; strength 0 turns it off. */
export function setFxSpot(px, py, pz, dx, dy, dz, angle, penumbra, r, g, b, strength, range) {
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1, on = strength > 0;
  FX_LIGHT.uSpotPos.value.set(px, py, pz, Math.max(0.01, range));
  FX_LIGHT.uSpotDir.value.set(dx / l, dy / l, dz / l, on ? Math.cos(angle) : 2);
  FX_LIGHT.uSpotCol.value.set(r * strength, g * strength, b * strength, on ? Math.cos(angle * (1 - penumbra)) + 1e-4 : 3);
}
const _lp = new THREE.Vector3(), _lt = new THREE.Vector3();
/** Same, read from a THREE.SpotLight (world matrices must be current). gain maps light intensity to "fully lit" = 1. */
export function setFxSpotFrom(spot, gain = 1, range = 0) {
  _lp.setFromMatrixPosition(spot.matrixWorld); _lt.setFromMatrixPosition(spot.target.matrixWorld).sub(_lp);
  const s = spot.visible ? spot.intensity * gain : 0;
  setFxSpot(_lp.x, _lp.y, _lp.z, _lt.x, _lt.y, _lt.z, spot.angle, spot.penumbra, spot.color.r, spot.color.g, spot.color.b, s, range || spot.distance || 12);
}
export const FX_LIGHT_GLSL = /* glsl */`
uniform vec3 uAmbient; uniform vec4 uSpotPos, uSpotDir, uSpotCol;
vec3 fxSpot( vec3 p ) {
	vec3 d = p - uSpotPos.xyz; float l = length( d ) + 1e-5;
	float cone = smoothstep( uSpotDir.w, uSpotCol.w, dot( d / l, uSpotDir.xyz ) ), att = clamp( 1.0 - l / uSpotPos.w, 0.0, 1.0 );
	return uSpotCol.rgb * cone * att * att;
}`;

/** Additive glow that leaves framebuffer alpha untouched (same factors as render/mood.js additiveOverPassthrough). */
export function zeroAlphaAdditive(material) {
  material.transparent = true; material.blending = THREE.CustomBlending; material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.SrcAlphaFactor; material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.ZeroFactor; material.blendDstAlpha = THREE.OneFactor;
  material.depthWrite = false; material.forceSinglePass = true; material.needsUpdate = true; return material; // see mood.js additiveOverPassthrough
}
/** onBeforeCompile for our ShaderMaterials: hook up the game's tone-map grade uniform when installGrade() is active.
 *  Without it the uniform (if the patched chunk declares it at all) stays zero, which is plain ACES. */
export function gradeHook(shader) {
  const g = THREE.ShaderLib.basic.uniforms.uMoodGrade;
  if (g) shader.uniforms.uMoodGrade = g;
}

/** Deterministic PRNG for the procedural atlases (the effects themselves use Math.random). */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Draw a cols x rows atlas with canvas 2D and return it as a straight-alpha DataTexture (row 0 of cells at v = 0).
 *  Canvas storage is premultiplied, so fully transparent texels come back black and bilinear filtering would pull a dark
 *  fringe into every edge: they are refilled with the cell's `fill` colour (alpha stays 0). */
export function canvasAtlas(cols, rows, cell, draw, { srgb = false, fill = null, anisotropy = 1 } = {}) {
  const c = document.createElement('canvas'); c.width = cols * cell; c.height = rows * cell;
  const g = c.getContext('2d', { willReadFrequently: true });
  for (let i = 0; i < cols * rows; i++) {
    g.save(); g.translate((i % cols) * cell, Math.floor(i / cols) * cell); g.beginPath(); g.rect(0, 0, cell, cell); g.clip();
    draw(g, i, cell); g.restore();
  }
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data, W = c.width;
  for (let i = 0; i < cols * rows; i++) {
    const f = (fill && fill[i]) || [255, 255, 255], x0 = (i % cols) * cell, y0 = Math.floor(i / cols) * cell;
    for (let y = y0; y < y0 + cell; y++) for (let x = x0; x < x0 + cell; x++) { const o = (y * W + x) * 4; if (d[o + 3] === 0) { d[o] = f[0]; d[o + 1] = f[1]; d[o + 2] = f[2]; } }
  }
  const tex = new THREE.DataTexture(new Uint8Array(d.buffer), c.width, c.height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = anisotropy; tex.needsUpdate = true;
  tex.userData.canvas = c; // kept for debugging / the test page
  return tex;
}

// ---------------------------------------------------------------------------------------------------------- atlas
// rgb = luminance multiplier, a = coverage. Every sprite fades to nothing before the cell border (mip bleed).
function drawSprite(g, i, s) {
  const R = seeded(1000 + i * 77), c = s / 2;
  const radial = (x, y, r, stops, lum = 255) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); for (const [o, a] of stops) gr.addColorStop(o, `rgba(${lum},${lum},${lum},${a})`); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
  if (i === SPRITE.PUFF) radial(c, c, s * 0.48, [[0, 1], [0.22, 0.82], [0.5, 0.36], [0.8, 0.07], [1, 0]]);
  else if (i === SPRITE.SMOKE) {
    for (let k = 0; k < 54; k++) { const a = R() * 6.283, d = Math.pow(R(), 0.7) * s * 0.26, l = Math.round(165 + R() * 90); radial(c + Math.cos(a) * d, c + Math.sin(a) * d, s * (0.09 + R() * 0.13), [[0, 0.2], [0.6, 0.09], [1, 0]], l); }
    g.globalCompositeOperation = 'destination-in'; radial(c, c, s * 0.49, [[0, 1], [0.55, 1], [0.85, 0.3], [1, 0]]); g.globalCompositeOperation = 'source-over';
  } else if (i === SPRITE.STREAK) { // head on the right; the shader squeezes the cell along its travel direction
    g.globalCompositeOperation = 'lighter';
    for (let k = 0; k <= 16; k++) { const u = k / 16; radial(c + s * (-0.32 + 0.56 * u), c, s * (0.07 + 0.16 * u * u), [[0, 0.07 + 0.5 * u * u], [0.5, 0.05 + 0.16 * u], [1, 0]]); }
    radial(c + s * 0.22, c, s * 0.11, [[0, 1], [0.5, 0.6], [1, 0]]); g.globalCompositeOperation = 'source-over';
  } else if (i === SPRITE.CHUNK) {
    const n = 7, pts = []; for (let k = 0; k < n; k++) { const a = (k / n) * 6.283 + R() * 0.5, r = s * (0.2 + R() * 0.2); pts.push([c + Math.cos(a) * r, c + Math.sin(a) * r * 0.82]); }
    g.beginPath(); pts.forEach((p, k) => (k ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.save(); g.clip();
    const lg = g.createLinearGradient(c - s * 0.3, c - s * 0.3, c + s * 0.3, c + s * 0.3); lg.addColorStop(0, 'rgb(255,255,255)'); lg.addColorStop(0.55, 'rgb(205,205,205)'); lg.addColorStop(1, 'rgb(120,120,120)'); g.fillStyle = lg; g.fillRect(0, 0, s, s);
    g.strokeStyle = 'rgba(70,70,70,0.6)'; g.lineWidth = s * 0.03; g.beginPath(); g.moveTo(pts[1][0], pts[1][1]); g.lineTo(c + s * 0.03, c - s * 0.02); g.lineTo(pts[4][0], pts[4][1]); g.stroke(); g.restore();
  } else if (i === SPRITE.DROP) {
    const r = s * 0.36, gr = g.createRadialGradient(c - r * 0.3, c - r * 0.35, r * 0.05, c, c, r);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(215,215,215,1)'); gr.addColorStop(0.8, 'rgba(160,160,160,1)'); gr.addColorStop(0.93, 'rgba(120,120,120,0.9)'); gr.addColorStop(1, 'rgba(110,110,110,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(c, c, r, 0, 7); g.fill();
  } else if (i === SPRITE.EMBER) radial(c, c, s * 0.46, [[0, 1], [0.1, 0.95], [0.26, 0.3], [0.6, 0.06], [1, 0]]);
  else if (i === SPRITE.MOTE) radial(c, c, s * 0.4, [[0, 1], [0.18, 0.6], [0.5, 0.1], [1, 0]]);
  else if (i === SPRITE.FLASH) {
    g.globalCompositeOperation = 'lighter';
    for (let pass = 0; pass < 2; pass++) {
      const n = pass ? 6 : 9, a0 = R() * 6.283, gr = g.createRadialGradient(c, c, 0, c, c, s * 0.47);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, `rgba(255,255,255,${pass ? 0.5 : 0.8})`); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.beginPath();
      for (let k = 0; k < n * 2; k++) { const a = a0 + (k / (n * 2)) * 6.283, r = s * (k % 2 ? 0.07 + R() * 0.06 : 0.27 + R() * 0.2); g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r); }
      g.closePath(); g.fill();
    }
    radial(c, c, s * 0.2, [[0, 1], [0.5, 0.7], [1, 0]]); g.globalCompositeOperation = 'source-over';
  }
}
let _atlas = null, _atlasUsers = 0;
/** The shared 4 x 2 particle atlas (512 x 256 at the default cell size). */
export function particleAtlas() { if (!_atlas) _atlas = canvasAtlas(4, 2, PARTICLE_TUNING.atlasCell, drawSprite); return _atlas; }

// ---------------------------------------------------------------------------------------------------------- shaders
const VERT = /* glsl */`
attribute vec3 aVel;
attribute vec4 aColor, aSize, aLife, aCurve;   // rgba | size0 size1 rot spin | spawn life sprite stretch | fadeIn fadeOut cool flicker
uniform float uTime, uMaxPoint; uniform vec2 uView, uNear; uniform vec3 uCool;
varying vec4 vColor; varying vec3 vRot; varying vec2 vCell;
#ifdef FX_LIT
${FX_LIGHT_GLSL}
#endif
void main() {
	float age = uTime - aLife.x, t = age / max( aLife.y, 1e-4 );
	if ( aLife.y <= 0.0 || t < 0.0 || t >= 1.0 ) { gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 ); gl_PointSize = 0.0; vColor = vec4( 0.0 ); vRot = vec3( 1.0, 0.0, 1.0 ); vCell = vec2( 0.0 ); return; }
	vec4 mv = modelViewMatrix * vec4( position, 1.0 );
	vec4 clip = projectionMatrix * mv;
	float k = projectionMatrix[ 1 ][ 1 ] * uView.y * 0.5;                    // pixels per metre at 1 m, from the real projection
	float e = 1.0 - ( 1.0 - t ) * ( 1.0 - t );
	float px = mix( aSize.x, aSize.y, e ) * k / max( -mv.z, 1e-3 );
	float ang = aSize.z + aSize.w * age, squeeze = 1.0;
	if ( aLife.w > 0.0 ) {                                                    // motion blur: stretch along the screen-space velocity
		vec4 mv1 = mv - vec4( ( modelViewMatrix * vec4( aVel, 0.0 ) ).xyz * aLife.w, 0.0 );
		vec4 clip1 = projectionMatrix * mv1;
		if ( clip.w > 0.01 && clip1.w > 0.01 ) {
			vec2 d = ( clip.xy / clip.w - clip1.xy / clip1.w ) * 0.5 * uView;
			float len = length( d );
			if ( len > 0.5 ) { ang = atan( d.y, d.x ); squeeze = ( px + len ) / px; px += len; clip = mix( clip, clip1, 0.5 ); }
		}
	} else if ( aLife.w < 0.0 ) { squeeze = - aLife.w; px *= squeeze; }
	float a = aColor.a * clamp( t / max( aCurve.x, 1e-4 ), 0.0, 1.0 ) * ( 1.0 - smoothstep( aCurve.y, 1.0, t ) );
	a *= smoothstep( uNear.x, uNear.y, -mv.z );
	if ( px > uMaxPoint ) { a *= uMaxPoint / px; px = uMaxPoint; }            // the GL point-size limit: fade instead of popping
	if ( px < 1.0 ) { a *= px; px = 1.0; }
	vec3 col = aColor.rgb;
	#ifdef FX_LIT
	col *= uAmbient + fxSpot( position );
	col *= 1.0 - 0.6 * aCurve.z * t;
	#else
	col *= mix( vec3( 1.0 ), uCool, aCurve.z * t );
	#endif
	a *= 1.0 - aCurve.w * ( 0.5 + 0.5 * sin( uTime * 31.0 + aLife.x * 97.0 + position.x * 23.0 ) );
	vColor = vec4( col, a );
	vRot = vec3( cos( ang ), sin( ang ), squeeze );
	float sp = floor( aLife.z + 0.5 ), row = floor( sp * 0.25 + 0.01 );
	vCell = vec2( sp - 4.0 * row, row );
	gl_Position = a > 0.002 ? clip : vec4( 0.0, 0.0, 2.0, 1.0 );
	gl_PointSize = px;
}`;
const FRAG = /* glsl */`
uniform sampler2D uAtlas;
varying vec4 vColor; varying vec3 vRot; varying vec2 vCell;
void main() {
	vec2 p = vec2( gl_PointCoord.x - 0.5, 0.5 - gl_PointCoord.y );             // window space, y up
	vec2 q = vec2( vRot.x * p.x + vRot.y * p.y, ( vRot.x * p.y - vRot.y * p.x ) * vRot.z );
	float inside = step( abs( q.x ), 0.5 ) * step( abs( q.y ), 0.5 );
	q = clamp( q, -0.5, 0.5 );
	vec4 t = texture2D( uAtlas, ( vCell + vec2( q.x + 0.5, 0.5 - q.y ) ) * vec2( 0.25, 0.5 ) );
	gl_FragColor = vec4( vColor.rgb * t.rgb, vColor.a * t.a * inside );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

const DYN = 6, STAT = 16, _vp = new THREE.Vector4();
let _maxPoint = 0;
function maxPointSize(renderer) { // GL_ALIASED_POINT_SIZE_RANGE, queried once
  if (!_maxPoint) { const r = renderer.getContext().getParameter(renderer.getContext().ALIASED_POINT_SIZE_RANGE); _maxPoint = Math.max(16, Math.min(2048, r ? r[1] : 64)); }
  return _maxPoint;
}
// Point the buffer's upload at [first, first + count) of a ring of `cap` items (count >= cap or `full` = everything).
function flagRange(buf, ra, rb, first, count, cap, stride, full) {
  const ur = buf.updateRanges; ur.length = 0;
  if (count <= 0 && !full) return;
  if (!full && count < cap) {
    if (first + count <= cap) { ra.start = first * stride; ra.count = count * stride; ur.push(ra); }
    else { ra.start = first * stride; ra.count = (cap - first) * stride; rb.start = 0; rb.count = (first + count - cap) * stride; ur.push(ra, rb); }
  }
  buf.needsUpdate = true;
}

/** Queue an upload of [start, start + count) of a buffer attribute. Ranges accumulate until three uploads them (it clears
 *  them after the upload), so a frame in which the object was not drawn loses nothing; too many pending ranges collapse
 *  into one full upload of `total` items. */
export function addRange(attr, start, count, total) {
  const ur = attr.updateRanges;
  if (ur.length >= 24) { ur.length = 0; attr.addUpdateRange(0, total); } else if (ur.length === 0 || ur[0].count < total) attr.addUpdateRange(start, count);
  attr.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------------------- system
export class ParticleSystem {
  /** opts: { glow: bool, cap: pool size at multiplier 1, name } */
  constructor(scene, opts = {}) {
    const T = PARTICLE_TUNING, glow = !!opts.glow;
    this.glow = glow; this.baseCap = opts.cap || (glow ? T.glowCap : T.solidCap); this.maxCap = Math.ceil(this.baseCap * T.maxMult);
    this.cap = this.baseCap; this.mult = 1;            // mult scales cone()/burst() counts with the quality tier
    this._capWant = 0; this._capAt = 0;                // pool size waiting for the ring to empty (setQuality)
    this.head = 0; this.tail = 0; this.count = 0;      // ring: slots [tail, tail + count) may be alive
    this.live = 0; this.time = 0; this.floorY = T.floorY;
    /** Called as onFloor(x, z, tag, size) when a FLOOR.DIE particle with tag > 0 lands. */
    this.onFloor = null;
    const n = this.maxCap;
    this.dyn = new Float32Array(n * DYN); this.stat = new Float32Array(n * STAT);
    this.die = new Float64Array(n); this.grav = new Float32Array(n); this.drag = new Float32Array(n); this.turb = new Float32Array(n);
    this.rest = new Float32Array(n); this.mode = new Uint8Array(n); this.tag = new Uint8Array(n);
    this._sFirst = -1; this._sCount = 0; this._full = true; this._drawn = true;
    this._ra = { start: 0, count: 0 }; this._rb = { start: 0, count: 0 }; this._rc = { start: 0, count: 0 }; this._rd = { start: 0, count: 0 };

    const geo = new THREE.BufferGeometry();
    this.dynBuf = new THREE.InterleavedBuffer(this.dyn, DYN).setUsage(THREE.DynamicDrawUsage);
    this.statBuf = new THREE.InterleavedBuffer(this.stat, STAT).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', new THREE.InterleavedBufferAttribute(this.dynBuf, 3, 0));
    geo.setAttribute('aVel', new THREE.InterleavedBufferAttribute(this.dynBuf, 3, 3));
    geo.setAttribute('aColor', new THREE.InterleavedBufferAttribute(this.statBuf, 4, 0));
    geo.setAttribute('aSize', new THREE.InterleavedBufferAttribute(this.statBuf, 4, 4));
    geo.setAttribute('aLife', new THREE.InterleavedBufferAttribute(this.statBuf, 4, 8));
    geo.setAttribute('aCurve', new THREE.InterleavedBufferAttribute(this.statBuf, 4, 12));
    geo.setDrawRange(0, 0);
    this.uniforms = {
      uAtlas: { value: particleAtlas() }, uTime: { value: 0 }, uMaxPoint: { value: 64 }, uView: { value: new THREE.Vector2(1024, 1024) },
      uNear: { value: new THREE.Vector2(T.nearFade[0], T.nearFade[1]) }, uCool: { value: new THREE.Vector3(T.coolTint[0], T.coolTint[1], T.coolTint[2]) },
      uAmbient: FX_LIGHT.uAmbient, uSpotPos: FX_LIGHT.uSpotPos, uSpotDir: FX_LIGHT.uSpotDir, uSpotCol: FX_LIGHT.uSpotCol,
    };
    const mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true });
    if (glow) zeroAlphaAdditive(mat); else { mat.defines = { FX_LIT: 1 }; mat.blending = THREE.NormalBlending; }
    mat.onBeforeCompile = gradeHook;
    this.material = mat; _atlasUsers++;
    const pts = this.points = new THREE.Points(geo, mat);
    pts.name = opts.name || (glow ? 'fx-particles-glow' : 'fx-particles-solid'); pts.frustumCulled = false; pts.matrixAutoUpdate = false;
    pts.renderOrder = glow ? T.renderOrder.glow : T.renderOrder.solid;
    const U = this.uniforms, self = this;
    pts.onBeforeRender = function (renderer) { renderer.getCurrentViewport(_vp); U.uView.value.set(_vp.z, _vp.w); U.uMaxPoint.value = maxPointSize(renderer); };
    pts.onAfterRender = function () { self._drawn = true; };
    scene.add(pts);

    // old Particles.emit / burst look
    this.legacy = style(glow ? { sprite: SPRITE.PUFF, size: 0.07, grow: 0.5, sizeVar: 0.2, lifeVar: 0, fadeOut: 0.4, cool: 0.5 }
      : { sprite: SPRITE.PUFF, size: 0.06, grow: 1.3, sizeVar: 0.2, lifeVar: 0, alpha: 0.85, fadeOut: 0.6, floor: FLOOR.STICK });
    // fake bloom: big soft sprites, capped separately (quality.glowSprites)
    this.bloomStyle = style({ sprite: SPRITE.PUFF, size: 1, grow: 1.25, sizeVar: 0, life: 1, lifeVar: 0, alpha: 1, fadeOut: 0.15, rot: 0 });
    this.bloomCap = 16; this.bloomDie = new Float64Array(T.bloomMax);
  }

  /** One particle. r,g,b are linear (glow: may exceed 1). Returns the slot index. */
  spawn(S, x, y, z, vx, vy, vz, r, g, b, sizeMul = 1, lifeMul = 1) {
    const cap = this.cap, i = this.head; this.head = i + 1 === cap ? 0 : i + 1;
    if (this.count === cap) this.tail = this.head; else this.count++;
    if (this._sFirst < 0) this._sFirst = i; if (this._sCount < cap) this._sCount++;
    const life = Math.max(0.01, S.life * (1 + (Math.random() * 2 - 1) * S.lifeVar) * lifeMul), size = S.size * (1 + (Math.random() * 2 - 1) * S.sizeVar) * sizeMul;
    const d = this.dyn, s = this.stat, j = i * DYN, k = i * STAT;
    d[j] = x; d[j + 1] = y; d[j + 2] = z; d[j + 3] = vx; d[j + 4] = vy; d[j + 5] = vz;
    s[k] = r; s[k + 1] = g; s[k + 2] = b; s[k + 3] = S.alpha;
    s[k + 4] = size; s[k + 5] = size * S.grow; s[k + 6] = Math.random() * 6.2832 * S.rot; s[k + 7] = (Math.random() * 2 - 1) * S.spin;
    s[k + 8] = this.time; s[k + 9] = life; s[k + 10] = S.sprite; s[k + 11] = S.stretch > 0 ? S.stretch : -S.elong;
    s[k + 12] = S.fadeIn; s[k + 13] = S.fadeOut; s[k + 14] = S.cool; s[k + 15] = S.flicker;
    this.die[i] = this.time + life; this.grav[i] = S.gravity; this.drag[i] = S.drag; this.turb[i] = S.turb; this.rest[i] = S.bounce; this.mode[i] = S.floor; this.tag[i] = S.tag;
    return i;
  }
  /** Scale a count by the quality multiplier (stochastic rounding, so 0.5 x 1 still fires half the time). */
  scaled(n) { const f = n * this.mult, c = f | 0; return Math.random() < f - c ? c + 1 : c; }
  /** n particles thrown along (dx,dy,dz) (unit) with a random spread (0 = a line, 1 = about a hemisphere, 8 = a sphere). */
  cone(S, n, x, y, z, dx, dy, dz, spread, s0, s1, r, g, b, cvar = 0, sizeMul = 1, lifeMul = 1) {
    n = this.scaled(n);
    for (let q = 0; q < n; q++) {
      const u = Math.random() * 2 - 1, a = Math.random() * 6.2832, h = Math.sqrt(1 - u * u);
      const vx = dx + Math.cos(a) * h * spread, vy = dy + u * spread, vz = dz + Math.sin(a) * h * spread;
      const sp = (s0 + Math.random() * (s1 - s0)) / (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1), c = 1 - Math.random() * cvar;
      this.spawn(S, x, y, z, vx * sp, vy * sp, vz * sp, r * c, g * c, b * c, sizeMul, lifeMul);
    }
  }
  /** Old call shape: Particles.emit(x,y,z, vx,vy,vz, r,g,b, life, grav). */
  emit(x, y, z, vx, vy, vz, r, g, b, life, grav = 9.8) {
    const L = this.legacy; L.life = life; L.gravity = grav; L.floor = !this.glow && grav > 0 ? FLOOR.STICK : FLOOR.NONE;
    return this.spawn(L, x, y, z, vx, vy, vz, r, g, b);
  }
  /** Old call shape: Particles.burst(pos, n, speed, r,g,b, life, grav, up). */
  burst(p, n, speed, r, g, b, life, grav = 9.8, up = 1) {
    n = this.scaled(n);
    for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, e = Math.random() * 2 - 1, h = Math.sqrt(1 - e * e), s = speed * (0.3 + Math.random() * 0.7); this.emit(p.x, p.y, p.z, Math.cos(a) * h * s, e * s + up, Math.sin(a) * h * s, r * (0.7 + Math.random() * 0.3), g, b, life * (0.6 + Math.random() * 0.6), grav); }
  }
  /** Fake bloom: one big soft sprite. Returns false (and draws nothing) when quality.glowSprites are all in use. */
  bloom(x, y, z, size, r, g, b, life, alpha = 0.35) {
    const bd = this.bloomDie, n = this.bloomCap; let slot = -1;
    for (let i = 0; i < n; i++) if (bd[i] <= this.time) { slot = i; break; }
    if (slot < 0) return false;
    bd[slot] = this.time + life; const B = this.bloomStyle; B.size = size; B.life = life; B.alpha = alpha;
    this.spawn(B, x, y, z, 0, 0, 0, r, g, b); return true;
  }

  update(dt) {
    const time = (this.time += dt), dyn = this.dyn, die = this.die, grav = this.grav, drag = this.drag, turb = this.turb, mode = this.mode, cap = this.cap;
    const fy = this.floorY + PARTICLE_TUNING.floorPad, first = this.tail, n = this.count;
    this.uniforms.uTime.value = time;
    let live = 0;
    for (let q = 0, i = first; q < n; q++, i = i + 1 === cap ? 0 : i + 1) {
      if (die[i] <= time) continue;
      live++;
      const m = mode[i]; if (m === 9) continue;                       // stuck to the floor
      const j = i * DYN; let vx = dyn[j + 3], vy = dyn[j + 4] - grav[i] * dt, vz = dyn[j + 5];
      const dr = drag[i]; if (dr > 0) { const f = Math.max(0, 1 - dr * dt); vx *= f; vy *= f; vz *= f; }
      const tb = turb[i]; if (tb > 0) { const ph = time * 1.7 + i * 2.399; vx += Math.sin(ph) * tb * dt; vz += Math.cos(ph * 1.31) * tb * dt; vy += Math.sin(ph * 0.73 + 1.3) * tb * 0.4 * dt; }
      dyn[j] += vx * dt; let y = dyn[j + 1] + vy * dt; dyn[j + 2] += vz * dt;
      if (m !== 0 && y < fy && vy < 0) {
        y = fy;
        if (m === FLOOR.DIE) {
          die[i] = 0; y = -1e5; live--;
          if (this.onFloor !== null && this.tag[i] > 0) this.onFloor(dyn[j], dyn[j + 2], this.tag[i], this.stat[i * STAT + 4]);
        } else if (m === FLOOR.BOUNCE && vy < -0.5) { vy = -vy * this.rest[i]; vx *= 0.6; vz *= 0.6; }
        else { vx = vy = vz = 0; mode[i] = 9; }
      }
      dyn[j + 1] = y; dyn[j + 3] = vx; dyn[j + 4] = vy; dyn[j + 5] = vz;
    }
    this.live = live;
    while (this.count > 0 && die[this.tail] <= time) { this.tail = this.tail + 1 === cap ? 0 : this.tail + 1; this.count--; }
    if (this._capWant && (this.count === 0 || time - this._capAt > PARTICLE_TUNING.capWait)) { this.clear(); this.cap = this._capWant; this._capWant = 0; return; }
    // upload what changed (a frame that was never drawn may still hold un-uploaded ranges: send everything then)
    const full = this._full || !this._drawn;
    flagRange(this.dynBuf, this._ra, this._rb, first, n, cap, DYN, full);
    if (this._sCount > 0 || full) flagRange(this.statBuf, this._rc, this._rd, this._sFirst, this._sCount, cap, STAT, full);
    this._sFirst = -1; this._sCount = 0; this._full = false; this._drawn = false;
    const geo = this.points.geometry;
    if (this.count === 0) geo.setDrawRange(0, 0);
    else if (this.tail + this.count <= cap) geo.setDrawRange(this.tail, this.count);
    else geo.setDrawRange(0, cap);
  }
  clear() {
    this.head = this.tail = this.count = this.live = 0; this._sFirst = -1; this._sCount = 0; this._full = true;
    this.die.fill(0); this.stat.fill(0); this.bloomDie.fill(0); this.points.geometry.setDrawRange(0, 0);
  }
  /** q = ctx.quality: particles (multiplier), glowSprites. A new pool size applies once the ring is empty (<= capWait s). */
  setQuality(q) {
    const m = Math.max(0.1, Math.min(PARTICLE_TUNING.maxMult, q && q.particles !== undefined ? q.particles : 1)), cap = Math.max(16, Math.min(this.maxCap, Math.round(this.baseCap * m)));
    this.mult = m; this.bloomCap = Math.max(0, Math.min(PARTICLE_TUNING.bloomMax, q && q.glowSprites !== undefined ? q.glowSprites : 16));
    // the ring cannot change size under live particles: the new size waits until it is empty (or capWait), so a governor
    // step mid-wave does not wipe every spark, ember and blood drop in flight (the burst sizes follow mult at once)
    if (cap === this.cap) this._capWant = 0; else if (this.count === 0) { this.clear(); this.cap = cap; this._capWant = 0; } else { this._capWant = cap; this._capAt = this.time; }
  }
  dispose() {
    if (this.points.parent) this.points.parent.remove(this.points);
    this.points.geometry.dispose(); this.material.dispose();
    if (--_atlasUsers <= 0 && _atlas) { _atlas.dispose(); _atlas = null; _atlasUsers = 0; }
  }
}

// ---------------------------------------------------------------------------------------------------------- embers
export const EMBER_STYLE = style({ sprite: SPRITE.EMBER, size: 0.014, grow: 0.5, sizeVar: 0.5, life: 1.7, lifeVar: 0.5, alpha: 1, fadeIn: 0.05, fadeOut: 0.55, gravity: -0.55, drag: 0.9, turb: 1.6, cool: 0.75, flicker: 0.7 });
/** Rising, flickering embers from a disc of the given radius. Call once for a puff or every frame (n < 1 works) for a fire. */
export function emitEmbers(glow, x, y, z, radius, n, r = 3.2, g = 1.25, b = 0.25, speed = 0.9) {
  n = glow.scaled(n);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.2832, d = Math.sqrt(Math.random()) * radius;
    glow.spawn(EMBER_STYLE, x + Math.cos(a) * d, y + Math.random() * 0.1, z + Math.sin(a) * d, (Math.random() - 0.5) * 0.5, speed * (0.4 + Math.random()), (Math.random() - 0.5) * 0.5, r, g * (0.7 + Math.random() * 0.5), b);
  }
}

// ---------------------------------------------------------------------------------------------------------- dust
// Motes hang in a box that follows the player (wrapped in world space, so they stay put when you move) and only show
// where light reaches them: inside the flashlight cone (FX_LIGHT) or inside one of up to four light-shaft boxes.
// Entirely in the vertex shader: zero CPU per frame.
const DUST_VERT = /* glsl */`
attribute vec4 aSeed;
uniform float uTime, uSize, uWobble, uGain, uMinPx, uMaxPoint; uniform vec2 uView; uniform vec3 uBox, uCenter, uDrift;
uniform mat4 uShaft[ 4 ]; uniform vec4 uShaftCol[ 4 ];
varying vec4 vColor;
${FX_LIGHT_GLSL}
void main() {
	vec3 ph = aSeed.xyz * 6.2832 + aSeed.w * 40.0;
	vec3 w = aSeed.xyz * uBox + uDrift * uTime * ( 0.6 + aSeed.w ) + uWobble * sin( uTime * vec3( 0.23, 0.17, 0.29 ) * ( 0.5 + aSeed.w ) + ph );
	vec3 rel = mod( w - uCenter + 0.5 * uBox, uBox ) - 0.5 * uBox;
	vec3 P = uCenter + rel;
	vec3 edge = abs( rel ) / ( 0.5 * uBox );
	float fade = 1.0 - smoothstep( 0.7, 1.0, max( edge.x, max( edge.y, edge.z ) ) );
	vec3 light = fxSpot( P );
	for ( int i = 0; i < 4; i ++ ) {
		vec3 l = abs( ( uShaft[ i ] * vec4( P, 1.0 ) ).xyz );
		float inside = ( 1.0 - smoothstep( 0.35, 0.5, l.x ) ) * ( 1.0 - smoothstep( 0.35, 0.5, l.y ) ) * ( 1.0 - smoothstep( 0.4, 0.5, l.z ) );
		light += uShaftCol[ i ].rgb * inside * uShaftCol[ i ].w;
	}
	float twinkle = 0.55 + 0.45 * sin( uTime * ( 0.9 + aSeed.w * 2.6 ) + aSeed.w * 51.0 );
	vec4 mv = viewMatrix * vec4( P, 1.0 );
	float px = uSize * ( 0.5 + aSeed.w ) * projectionMatrix[ 1 ][ 1 ] * uView.y * 0.5 / max( -mv.z, 1e-3 );
	float a = fade * twinkle * uGain * smoothstep( 0.12, 0.4, -mv.z );
	if ( px < uMinPx ) { a *= max( px / uMinPx, 0.25 ); px = uMinPx; }
	px = min( px, uMaxPoint );
	vColor = vec4( light, a );
	float lum = max( light.r, max( light.g, light.b ) ) * a;
	gl_Position = lum > 0.004 ? projectionMatrix * mv : vec4( 0.0, 0.0, 2.0, 1.0 );
	gl_PointSize = px;
}`;
const DUST_FRAG = /* glsl */`
varying vec4 vColor;
void main() {
	float r = length( gl_PointCoord - 0.5 ) * 2.0;
	gl_FragColor = vec4( vColor.rgb, vColor.a * ( 1.0 - smoothstep( 0.2, 1.0, r ) ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;
const _m4 = new THREE.Matrix4(), _dc = new THREE.Vector3();
export class DustMotes {
  constructor(scene) {
    const D = PARTICLE_TUNING.dust, max = Math.ceil(D.count * PARTICLE_TUNING.maxMult), seed = new Float32Array(max * 4), R = seeded(4242);
    for (let i = 0; i < seed.length; i++) seed[i] = R();
    this.max = max; this.count = D.count; this.time = 0; this._auto = true; this._frame = -1;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4)); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3)); geo.setDrawRange(0, this.count);
    const U = this.uniforms = {
      uTime: { value: 0 }, uSize: { value: D.size }, uWobble: { value: D.wobble }, uGain: { value: D.gain }, uMinPx: { value: D.minPx }, uMaxPoint: { value: 64 }, uView: { value: new THREE.Vector2(1024, 1024) },
      uBox: { value: new THREE.Vector3(D.box[0], D.box[1], D.box[2]) }, uCenter: { value: new THREE.Vector3(0, 1.4, 0) }, uDrift: { value: new THREE.Vector3(D.drift[0], D.drift[1], D.drift[2]) },
      uShaft: { value: [new THREE.Matrix4().makeScale(0, 0, 0), new THREE.Matrix4().makeScale(0, 0, 0), new THREE.Matrix4().makeScale(0, 0, 0), new THREE.Matrix4().makeScale(0, 0, 0)] },
      uShaftCol: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
      uAmbient: FX_LIGHT.uAmbient, uSpotPos: FX_LIGHT.uSpotPos, uSpotDir: FX_LIGHT.uSpotDir, uSpotCol: FX_LIGHT.uSpotCol,
    };
    for (const m of U.uShaft.value) m.elements[15] = 0; // w = 0: every point maps far outside the unit box = shaft off
    const mat = this.material = zeroAlphaAdditive(new THREE.ShaderMaterial({ uniforms: U, vertexShader: DUST_VERT, fragmentShader: DUST_FRAG, depthTest: true }));
    mat.onBeforeCompile = gradeHook;
    const pts = this.points = new THREE.Points(geo, mat), self = this;
    pts.name = 'fx-dust'; pts.frustumCulled = false; pts.matrixAutoUpdate = false; pts.renderOrder = PARTICLE_TUNING.renderOrder.dust;
    pts.onBeforeRender = function (renderer, s, camera) {
      renderer.getCurrentViewport(_vp); U.uView.value.set(_vp.z, _vp.w); U.uMaxPoint.value = maxPointSize(renderer);
      if (self._auto && renderer.info.render.frame !== self._frame) { self._frame = renderer.info.render.frame; U.uCenter.value.setFromMatrixPosition(camera.matrixWorld); } // once per frame: both eyes share one centre
    };
    scene.add(pts);
  }
  /** Centre the mote volume on the player (ctx.headPos). Without this call the first camera of each frame is used. */
  setCenter(x, y, z) { this._auto = false; this.uniforms.uCenter.value.set(x, y, z); }
  /** Light-shaft box i (0..3): `matrixWorld` of a unit cube (x,y = cross-section, z = along the beam), colour, strength. */
  setShaft(i, matrixWorld, r, g, b, strength = 1) { this.uniforms.uShaft.value[i].copy(matrixWorld).invert(); this.uniforms.uShaftCol.value[i].set(r, g, b, strength); }
  /** Same from centre, size and a yaw/pitch-free quaternion (pass any Quaternion-like). */
  setShaftBox(i, cx, cy, cz, sx, sy, sz, quat, r, g, b, strength = 1) { _m4.compose(_dc.set(cx, cy, cz), quat, _dc2.set(sx, sy, sz)); this.setShaft(i, _m4, r, g, b, strength); }
  clearShaft(i) { this.uniforms.uShaft.value[i].makeScale(0, 0, 0).elements[15] = 0; this.uniforms.uShaftCol.value[i].set(0, 0, 0, 0); }
  update(dt) { this.time += dt; this.uniforms.uTime.value = this.time; }
  setQuality(q) {
    const m = Math.max(0, Math.min(PARTICLE_TUNING.maxMult, q && q.particles !== undefined ? q.particles : 1));
    this.count = Math.min(this.max, Math.round(PARTICLE_TUNING.dust.count * m)); this.points.geometry.setDrawRange(0, this.count);
  }
  dispose() { if (this.points.parent) this.points.parent.remove(this.points); this.points.geometry.dispose(); this.material.dispose(); }
}
const _dc2 = new THREE.Vector3();
