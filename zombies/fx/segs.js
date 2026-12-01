// Breach Night effects: glowing segments (energy beams, lightning, rail trails) in one draw call.
//
// Each segment is one instance of a camera-facing ribbon from a to b, built in the vertex shader (the side vector is
// computed per eye from cameraPosition, so it is correct in both XR views). Soft core + halo across the width, rounded
// fade at the ends, width and brightness fall off over the segment's life. Zero-alpha additive blending (ARCHITECTURE.md
// section 2): adds light, never touches framebuffer alpha, so passthrough behind a beam is not dimmed.
// Same call shape as the old GlowSegs: seg(a, b, color, width, life), bolt(a, b, color, width, life, jag).
import * as THREE from 'three';
import { zeroAlphaAdditive, gradeHook , addRange } from './particles.js?v=3';

export const SEG_TUNING = {
  cap: 160,               // ribbons in the pool (a bolt uses 3..9)
  core: 0.22,             // fraction of the width that is the hot core
  coreGain: 2.2,          // core brightness (on top of the colour)
  haloGain: 0.9,          // halo brightness
  whiteCore: 0.55,        // how far the core is pushed toward white
  renderOrder: 6,
  boltSegLen: 0.45,       // metres per bolt segment
  boltMin: 3, boltMax: 9,
};

const VERT = /* glsl */`
attribute vec4 aA, aB, aCol;   // a.xyz width | b.xyz birth | rgb life
uniform float uTime;
varying vec3 vCol; varying vec2 vQ; varying float vK, vLen;
void main() {
	float age = uTime - aB.w;
	if ( aCol.w <= 0.0 || age < 0.0 || age >= aCol.w ) { gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 ); vCol = vec3( 0.0 ); vQ = vec2( 0.0 ); vK = 0.0; vLen = 1.0; return; }
	float k = 1.0 - age / aCol.w;                           // 1 -> 0 over life
	vec3 a = aA.xyz, b = aB.xyz, ab = b - a; float len = max( length( ab ), 1e-4 ); vec3 dir = ab / len;
	vec3 mid = mix( a, b, position.y + 0.5 );                   // position.y: -0.5 (a) .. 0.5 (b)
	vec3 toCam = normalize( cameraPosition - mid );
	vec3 side = cross( dir, toCam ); float sl = length( side );
	side = sl > 1e-4 ? side / sl : normalize( cross( dir, vec3( 0.0, 1.0, 0.0 ) + vec3( 1e-3 ) ) );
	float w = aA.w * mix( 0.35, 1.0, k );
	vec3 p = mid + side * position.x * w * 2.0 + dir * ( position.y * 2.0 ) * w;   // overhang one width past each end (round caps)
	vQ = vec2( position.x * 2.0, ( position.y + 0.5 ) * ( len + 2.0 * w ) - w );     // across in -1..1 of width, along in metres from a
	vLen = len; vK = w;
	vCol = aCol.rgb * k * k;
	gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
}`;
const FRAG = /* glsl */`
uniform float uCore, uCoreGain, uHaloGain, uWhite;
varying vec3 vCol; varying vec2 vQ; varying float vK, vLen;
void main() {
	float along = vQ.y < 0.0 ? -vQ.y / vK : ( vQ.y > vLen ? ( vQ.y - vLen ) / vK : 0.0 );   // 0 inside, 0..1 in the end caps
	float r = length( vec2( vQ.x, along ) );
	if ( r >= 1.0 ) discard;
	float halo = ( 1.0 - r ) * ( 1.0 - r );
	float core = 1.0 - smoothstep( uCore * 0.5, uCore, r );
	vec3 c = vCol * halo * uHaloGain + mix( vCol, vec3( max( vCol.r, max( vCol.g, vCol.b ) ) ), uWhite ) * core * uCoreGain;
	gl_FragColor = vec4( c, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

const STRIDE = 12, _c = new THREE.Color();
export class SegPool {
  constructor(scene, cap = SEG_TUNING.cap) {
    const T = SEG_TUNING; this.cap = cap; this.head = 0; this.time = 0; this.dMin = 1e9; this.dMax = -1; this.maxDie = 0;
    this.data = new Float32Array(cap * STRIDE);
    const base = new THREE.PlaneGeometry(1, 1), geo = this.geometry = new THREE.InstancedBufferGeometry();
    geo.index = base.index; geo.setAttribute('position', base.attributes.position);
    const buf = this.buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aA', new THREE.InterleavedBufferAttribute(buf, 4, 0)); geo.setAttribute('aB', new THREE.InterleavedBufferAttribute(buf, 4, 4)); geo.setAttribute('aCol', new THREE.InterleavedBufferAttribute(buf, 4, 8));
    geo.instanceCount = cap;
    this.uniforms = { uTime: { value: 0 }, uCore: { value: T.core }, uCoreGain: { value: T.coreGain }, uHaloGain: { value: T.haloGain }, uWhite: { value: T.whiteCore } };
    const mat = this.material = zeroAlphaAdditive(new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, depthTest: true, side: THREE.DoubleSide }));
    mat.onBeforeCompile = gradeHook;
    const mesh = this.mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'fx-segs'; mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.renderOrder = T.renderOrder; mesh.visible = false;
    scene.add(mesh);
  }
  /** One ribbon. color: hex number or THREE.Color (linear values may exceed 1 via `gain`). */
  segXYZ(ax, ay, az, bx, by, bz, color, width, life, gain = 1) {
    if (life <= 0) return -1;
    const i = this.head; this.head = i + 1 === this.cap ? 0 : i + 1;
    if (color !== undefined && color !== null) { if (typeof color === 'number') _c.setHex(color); else _c.copy(color); } else _c.setRGB(1, 1, 1);
    const d = this.data, o = i * STRIDE;
    d[o] = ax; d[o + 1] = ay; d[o + 2] = az; d[o + 3] = width; d[o + 4] = bx; d[o + 5] = by; d[o + 6] = bz; d[o + 7] = this.time;
    d[o + 8] = _c.r * gain; d[o + 9] = _c.g * gain; d[o + 10] = _c.b * gain; d[o + 11] = life;
    if (i < this.dMin) this.dMin = i; if (i > this.dMax) this.dMax = i;
    if (this.time + life > this.maxDie) this.maxDie = this.time + life;
    this.mesh.visible = true;
    return i;
  }
  seg(a, b, color, width, life, gain = 1) { return this.segXYZ(a.x, a.y, a.z, b.x, b.y, b.z, color, width, life, gain); }
  /** Jagged lightning from a to b (jag = metres of random offset per joint). */
  bolt(a, b, color, width, life, jag = 0.18, gain = 1) {
    const T = SEG_TUNING, dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const n = Math.max(T.boltMin, Math.min(T.boltMax, Math.round(Math.sqrt(dx * dx + dy * dy + dz * dz) / T.boltSegLen)));
    let px = a.x, py = a.y, pz = a.z;
    for (let i = 1; i <= n; i++) {
      const u = i / n, j = i === n ? 0 : jag * Math.sin(u * Math.PI) * 1.4;
      const x = a.x + dx * u + (Math.random() - 0.5) * j, y = a.y + dy * u + (Math.random() - 0.5) * j, z = a.z + dz * u + (Math.random() - 0.5) * j;
      this.segXYZ(px, py, pz, x, y, z, color, width, life, gain); px = x; py = y; pz = z;
    }
  }
  update(dt) {
    this.time += dt; this.uniforms.uTime.value = this.time;
    if (this.dMax >= 0) { const b = this.buffer; addRange(b, this.dMin * STRIDE, (this.dMax - this.dMin + 1) * STRIDE, this.cap * STRIDE); b.needsUpdate = true; this.dMin = 1e9; this.dMax = -1; }
    if (this.time > this.maxDie) this.mesh.visible = false;   // nothing alive: skip the draw call
  }
  get live() { let n = 0; const d = this.data; for (let i = 0; i < this.cap; i++) { const o = i * STRIDE; if (d[o + 11] > 0 && this.time - d[o + 7] < d[o + 11]) n++; } return n; }
  clear() { const d = this.data; for (let i = 0; i < this.cap; i++) d[i * STRIDE + 11] = 0; this.dMin = 0; this.dMax = this.cap - 1; this.head = 0; this.maxDie = 0; this.mesh.visible = false; }
  setQuality() { /* fixed pool: beams are gameplay feedback, not decoration */ }
  dispose() { if (this.mesh.parent) this.mesh.parent.remove(this.mesh); this.geometry.dispose(); this.material.dispose(); }
}
