// Breach Night effects: instanced surface decals (bullet holes, scorch, blood) in ONE draw call.
//
// Every decal is one instance of a unit quad (InstancedBufferGeometry, 7 vertex attributes in total: position, uv and five
// per-instance vec4s in one interleaved buffer). Everything a decal does after it is placed (grow-in, a blood run creeping
// down a wall, drying, fade-out) is animated in the vertex shader from uTime, so update() costs nothing but the upload of
// the slots written this frame. Each category is a ring inside its own segment of the buffer: when a category is full its
// oldest decal is recycled. Caps come from quality.decals. Lit like the other fx (FX_LIGHT: ambient + the flashlight cone)
// with a wet highlight for blood. Normal alpha blending, depthWrite false, polygonOffset; renderOrder 2..4 (contract).
import * as THREE from 'three';
import { FX_LIGHT, FX_LIGHT_GLSL, canvasAtlas, seeded, gradeHook , addRange } from './particles.js?v=3';

export const DECAL_TUNING = {
  atlasCell: 128,          // px per atlas cell (atlas is 4 x 4 cells)
  maxTotal: 128,           // instances allocated (quality.decals is clamped to this)
  // share of quality.decals per category (each category recycles its own oldest decal)
  share: { holes: 0.38, blood: 0.27, spray: 0.13, drips: 0.16, scorch: 0.06 },
  minPerCategory: 2,
  lift: 0.0025,            // metres the quad sits off the surface (plus polygonOffset)
  renderOrder: 3,
  dryTime: 25,             // seconds for blood to darken to its dry colour
  dryDarken: 0.5,          // dry blood brightness multiplier
  wetSpec: 0.55,           // highlight strength of fresh blood under the flashlight
};

/** Atlas cells, 4 x 4, row 0 at the top. */
export const DECAL_CELL = {
  HOLE_PLASTER: 0, HOLE_PLASTER_B: 1, HOLE_WOOD: 2, HOLE_WOOD_B: 3, HOLE_METAL: 4, HOLE_METAL_B: 5, HOLE_GLASS: 6, HOLE_GLASS_B: 7,
  SCORCH: 8, BLOOD: 9, BLOOD_B: 10, BLOOD_POOL: 11, SPRAY: 12, SPRAY_B: 13, RUN: 14, DROPS: 15,
};
const CAT = { holes: 0, blood: 1, spray: 2, drips: 3, scorch: 4 }, CAT_NAMES = ['holes', 'blood', 'spray', 'drips', 'scorch'];

// Blood is drawn as luminance in the atlas and tinted per instance; everything else carries its own colour (tint 1).
const BLOOD_RGB = [0.16, 0.008, 0.008];
/** Decal kinds. cells: atlas cells picked at random; life seconds; fade = seconds of fade-out; grow = seconds to full size;
 *  aspect = length / width; run: reveal from the top over `grow` seconds instead of scaling; dry/wet: blood behaviour. */
export const DECAL_KINDS = {
  plaster: { cat: CAT.holes, cells: [0, 1], life: 60, fade: 3, grow: 0, aspect: 1, rgb: [1, 1, 1], alpha: 1 },
  wood:    { cat: CAT.holes, cells: [2, 3], life: 60, fade: 3, grow: 0, aspect: 1, rgb: [1, 1, 1], alpha: 1 },
  metal:   { cat: CAT.holes, cells: [4, 5], life: 60, fade: 3, grow: 0, aspect: 1, rgb: [1, 1, 1], alpha: 1 },
  glass:   { cat: CAT.holes, cells: [6, 7], life: 60, fade: 3, grow: 0, aspect: 1, rgb: [1, 1, 1], alpha: 1 },
  dirt:    { cat: CAT.holes, cells: [8], life: 30, fade: 4, grow: 0.05, aspect: 1, rgb: [0.55, 0.45, 0.35], alpha: 0.7 },
  scorch:  { cat: CAT.scorch, cells: [8], life: 50, fade: 5, grow: 0.12, aspect: 1, rgb: [1, 1, 1], alpha: 0.95 },
  blood:   { cat: CAT.blood, cells: [9, 10, 11], life: 45, fade: 5, grow: 0.25, aspect: 1, rgb: BLOOD_RGB, alpha: 0.96, dry: 1, wet: 1 },
  pool:    { cat: CAT.blood, cells: [11], life: 50, fade: 5, grow: 2.5, aspect: 1, rgb: BLOOD_RGB, alpha: 0.97, dry: 1, wet: 1 },
  splash:  { cat: CAT.spray, cells: [9, 10], life: 45, fade: 5, grow: 0.06, aspect: 1, rgb: BLOOD_RGB, alpha: 0.95, dry: 1, wet: 0.6 },
  spray:   { cat: CAT.spray, cells: [12, 13], life: 45, fade: 5, grow: 0.06, aspect: 1.5, rgb: BLOOD_RGB, alpha: 0.95, dry: 1, wet: 0.6 },
  run:     { cat: CAT.drips, cells: [14], life: 45, fade: 5, grow: 3.0, aspect: 3.2, rgb: BLOOD_RGB, alpha: 0.95, dry: 1, wet: 0.8, run: 1 },
  smear:   { cat: CAT.drips, cells: [11, 10], life: 70, fade: 6, grow: 0.3, aspect: 2.2, rgb: BLOOD_RGB, alpha: 0.8, dry: 1, wet: 0.5 }, // drag trail on the floor (zombie/ai.js crawlers): pool / splat cells stretched along the drag
  drip:    { cat: CAT.drips, cells: [15], life: 35, fade: 4, grow: 0.1, aspect: 1, rgb: BLOOD_RGB, alpha: 0.95, dry: 1, wet: 0.7 },
};

// ---------------------------------------------------------------------------------------------------------- atlas
// sRGB colour + coverage. Each cell is drawn as seen on the surface with the decal's +Y (its "dir") toward the cell top.
function blob(g, R, x, y, r, n, jag) { // irregular closed shape
  g.beginPath();
  for (let k = 0; k <= n; k++) { const a = (k / n) * 6.2832, rr = r * (1 - jag + R() * jag * 2); if (k === 0) g.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); else g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
  g.closePath();
}
function radial(g, x, y, r, stops) { const gr = g.createRadialGradient(x, y, 0, x, y, r); for (const [o, c] of stops) gr.addColorStop(o, c); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
function cracks(g, R, c, n, r0, r1, col, w) {
  g.strokeStyle = col; g.lineCap = 'round';
  for (let k = 0; k < n; k++) {
    let a = R() * 6.2832, r = r0, x = c + Math.cos(a) * r, y = c + Math.sin(a) * r; const end = r0 + (r1 - r0) * (0.4 + R() * 0.6);
    g.lineWidth = w * (0.6 + R() * 0.8); g.beginPath(); g.moveTo(x, y);
    while (r < end) { r += (r1 - r0) * 0.12; a += (R() - 0.5) * 0.5; x = c + Math.cos(a) * r; y = c + Math.sin(a) * r; g.lineTo(x, y); }
    g.stroke();
  }
}
function bloodBlob(g, R, s, x, y, r, spikes) { // luminance blood: thick dark centre, glossy lighter edge, satellites and spines
  g.fillStyle = 'rgba(255,255,255,0.97)';
  for (let k = 0; k < 9; k++) { const a = R() * 6.2832, d = R() * r * 0.55; blob(g, R, x + Math.cos(a) * d, y + Math.sin(a) * d, r * (0.35 + R() * 0.45), 18, 0.18); g.fill(); }
  for (let k = 0; k < spikes; k++) { // spines: tapered strokes ending in a droplet
    const a = R() * 6.2832, l = r * (1.0 + R() * 0.9), w = s * (0.012 + R() * 0.02), ex = x + Math.cos(a) * l, ey = y + Math.sin(a) * l, nx = -Math.sin(a), ny = Math.cos(a);
    g.beginPath(); g.moveTo(x + nx * w * 2, y + ny * w * 2); g.lineTo(ex, ey); g.lineTo(x - nx * w * 2, y - ny * w * 2); g.closePath(); g.fill();
    g.beginPath(); g.arc(ex, ey, w * (1 + R()), 0, 7); g.fill();
  }
  for (let k = 0; k < 16; k++) { const a = R() * 6.2832, d = r * (1.05 + R() * 0.9), rr = s * (0.006 + R() * R() * 0.03); if (d + rr > s * 0.48) continue; g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, rr, 0, 7); g.fill(); }
  g.globalCompositeOperation = 'source-atop'; // thicker = darker in the middle, dried rim slightly darker too
  radial(g, x, y, r * 0.9, [[0, 'rgba(70,70,70,0.6)'], [0.6, 'rgba(110,110,110,0.35)'], [1, 'rgba(255,255,255,0)']]);
  g.globalCompositeOperation = 'source-over';
}
function drawDecal(g, i, s) {
  const R = seeded(7000 + i * 131), c = s / 2, C = DECAL_CELL;
  if (i === C.HOLE_PLASTER || i === C.HOLE_PLASTER_B) {
    const r = s * (i === C.HOLE_PLASTER ? 0.3 : 0.34);
    g.fillStyle = 'rgba(232,228,218,0.55)'; blob(g, R, c, c, r, 22, 0.28); g.fill();                         // spalled fresh plaster
    radial(g, c, c, r * 1.15, [[0, 'rgba(40,36,32,0.5)'], [0.55, 'rgba(60,56,50,0.25)'], [1, 'rgba(60,56,50,0)']]); // shadowed crater
    g.fillStyle = 'rgba(150,144,134,0.75)'; blob(g, R, c, c, r * 0.48, 14, 0.3); g.fill();
    radial(g, c, c, r * 0.44, [[0, 'rgba(4,3,3,1)'], [0.55, 'rgba(10,9,8,1)'], [0.8, 'rgba(30,27,24,0.9)'], [1, 'rgba(40,36,32,0)']]);
    cracks(g, R, c, 6, r * 0.5, s * 0.47, 'rgba(45,40,36,0.7)', s * 0.008);
    g.fillStyle = 'rgba(30,26,22,0.6)'; for (let k = 0; k < 24; k++) { const a = R() * 6.28, d = r * (0.8 + R() * 0.7); if (d > s * 0.46) continue; g.beginPath(); g.arc(c + Math.cos(a) * d, c + Math.sin(a) * d, s * (0.003 + R() * 0.006), 0, 7); g.fill(); }
  } else if (i === C.HOLE_WOOD || i === C.HOLE_WOOD_B) {
    const r = s * (i === C.HOLE_WOOD ? 0.15 : 0.13);
    radial(g, c, c, r * 2.6, [[0, 'rgba(30,18,8,0.45)'], [0.6, 'rgba(30,18,8,0.15)'], [1, 'rgba(30,18,8,0)']]);      // bruised, compressed grain
    g.fillStyle = 'rgba(205,160,104,0.75)'; blob(g, R, c + r * 0.15, c, r * 1.35, 18, 0.45); g.fill();       // fresh wood torn up around the hole
    for (let k = 0; k < 9; k++) { // a few raised fibres, longer along the grain (x), on uneven sides
      const sg = R() < 0.65 ? 1 : -1, l = r * (1.2 + R() * 1.8), y0 = c + (R() - 0.5) * r * 1.4, w = s * (0.006 + R() * 0.01);
      g.fillStyle = `rgba(${190 + (R() * 40) | 0},${145 + (R() * 30) | 0},${90 + (R() * 30) | 0},${0.55 + R() * 0.35})`;
      g.beginPath(); g.moveTo(c + sg * r * 0.5, y0 - w); g.lineTo(c + sg * l, y0 + (R() - 0.5) * w * 3); g.lineTo(c + sg * r * 0.5, y0 + w); g.closePath(); g.fill();
    }
    g.save(); g.translate(c, c); g.scale(1.2, 0.95); radial(g, 0, 0, r, [[0, 'rgba(6,4,2,1)'], [0.6, 'rgba(14,9,4,1)'], [0.85, 'rgba(45,28,12,0.85)'], [1, 'rgba(60,36,16,0)']]); g.restore();
    g.strokeStyle = 'rgba(40,24,10,0.6)'; g.lineWidth = s * 0.005; for (let k = 0; k < 3; k++) { const y0 = c + (R() - 0.5) * r * 1.2, sg = R() < 0.5 ? 1 : -1; g.beginPath(); g.moveTo(c + sg * r, y0); g.lineTo(c + sg * r * (2.5 + R() * 2), y0 + (R() - 0.5) * 3); g.stroke(); } // splits along the grain
  } else if (i === C.HOLE_METAL || i === C.HOLE_METAL_B) {
    const r = s * (i === C.HOLE_METAL ? 0.22 : 0.18);
    radial(g, c, c, r * 2, [[0, 'rgba(20,18,16,0.7)'], [0.5, 'rgba(30,26,22,0.35)'], [1, 'rgba(30,26,22,0)']]);  // powder burn / soot
    g.lineWidth = s * 0.05; g.strokeStyle = 'rgba(225,226,230,0.95)'; blob(g, R, c, c, r * 0.72, 20, 0.06); g.stroke(); // bright bare steel lip
    g.lineWidth = s * 0.02; g.strokeStyle = 'rgba(120,122,128,0.9)'; blob(g, R, c, c, r * 0.95, 20, 0.05); g.stroke();
    if (i === C.HOLE_METAL) { g.fillStyle = 'rgba(5,5,6,1)'; blob(g, R, c, c, r * 0.5, 12, 0.15); g.fill(); }  // pierced
    else { radial(g, c, c, r * 0.6, [[0, 'rgba(90,92,98,1)'], [0.5, 'rgba(160,162,168,1)'], [1, 'rgba(200,200,205,0)']]); } // dent
    g.strokeStyle = 'rgba(210,212,218,0.6)'; g.lineWidth = s * 0.006; for (let k = 0; k < 6; k++) { const a = R() * 6.28; g.beginPath(); g.moveTo(c + Math.cos(a) * r * 0.8, c + Math.sin(a) * r * 0.8); g.lineTo(c + Math.cos(a) * r * 1.4, c + Math.sin(a) * r * 1.4); g.stroke(); }
  } else if (i === C.HOLE_GLASS || i === C.HOLE_GLASS_B) {
    const r = s * 0.06;
    cracks(g, R, c, i === C.HOLE_GLASS ? 11 : 8, r, s * 0.48, 'rgba(235,242,250,0.85)', s * 0.006);
    g.strokeStyle = 'rgba(235,242,250,0.55)'; g.lineWidth = s * 0.004;
    for (let ring = 1; ring <= 3; ring++) for (let k = 0; k < 7; k++) { const a = R() * 6.28, rr = r * (1.5 + ring * 1.6 + R()); g.beginPath(); g.arc(c, c, rr, a, a + 0.3 + R() * 0.6); g.stroke(); }
    radial(g, c, c, r * 2.4, [[0, 'rgba(250,252,255,0.95)'], [0.45, 'rgba(225,235,245,0.75)'], [1, 'rgba(220,230,240,0)']]); // crushed ring
    g.fillStyle = 'rgba(12,14,16,0.95)'; blob(g, R, c, c, r * 0.7, 10, 0.3); g.fill();
  } else if (i === C.SCORCH) {
    for (let k = 0; k < 14; k++) { const a = R() * 6.28, d = R() * s * 0.16; radial(g, c + Math.cos(a) * d, c + Math.sin(a) * d, s * (0.18 + R() * 0.15), [[0, 'rgba(8,7,6,0.55)'], [0.6, 'rgba(12,10,8,0.25)'], [1, 'rgba(12,10,8,0)']]); }
    g.strokeStyle = 'rgba(10,9,8,0.35)'; g.lineCap = 'round';
    for (let k = 0; k < 26; k++) { const a = R() * 6.28, l = s * (0.25 + R() * 0.22); g.lineWidth = s * (0.006 + R() * 0.02); g.beginPath(); g.moveTo(c + Math.cos(a) * s * 0.1, c + Math.sin(a) * s * 0.1); g.lineTo(c + Math.cos(a) * l, c + Math.sin(a) * l); g.stroke(); }
    radial(g, c, c, s * 0.14, [[0, 'rgba(4,3,3,0.9)'], [1, 'rgba(4,3,3,0)']]);
  } else if (i === C.BLOOD) bloodBlob(g, R, s, c, c, s * 0.17, 7);
  else if (i === C.BLOOD_B) { bloodBlob(g, R, s, c - s * 0.05, c + s * 0.03, s * 0.13, 5); bloodBlob(g, R, s, c + s * 0.12, c - s * 0.1, s * 0.07, 3); }
  else if (i === C.BLOOD_POOL) { // a pool: smooth rounded lobes, few spines
    g.fillStyle = 'rgba(255,255,255,0.98)'; for (let k = 0; k < 7; k++) { const a = R() * 6.28, d = R() * s * 0.12; g.beginPath(); g.arc(c + Math.cos(a) * d, c + Math.sin(a) * d, s * (0.14 + R() * 0.12), 0, 7); g.fill(); }
    g.globalCompositeOperation = 'source-atop'; radial(g, c, c, s * 0.4, [[0, 'rgba(60,60,60,0.7)'], [0.7, 'rgba(90,90,90,0.4)'], [0.95, 'rgba(200,200,200,0)']]); g.globalCompositeOperation = 'source-over';
  } else if (i === C.SPRAY || i === C.SPRAY_B) { // travel toward the top of the cell: dense at the bottom, streaked droplets flying up
    const ox = c, oy = s * 0.78;
    g.fillStyle = 'rgba(255,255,255,0.95)'; blob(g, R, ox, oy, s * 0.04, 14, 0.2); g.fill();
    const n = i === C.SPRAY ? 90 : 70;
    for (let k = 0; k < n; k++) {
      const a = -Math.PI / 2 + (R() + R() - 1) * (i === C.SPRAY ? 0.8 : 1.1), d = s * (0.03 + Math.pow(R(), 0.7) * 0.64), big = R() < 0.15;
      const r = s * (0.003 + (1 - d / (s * 0.75)) * R() * (big ? 0.03 : 0.012));
      const x = ox + Math.cos(a) * d, y = oy + Math.sin(a) * d; if (y < s * 0.04 || x < s * 0.04 || x > s * 0.96) continue;
      g.save(); g.translate(x, y); g.rotate(a); g.beginPath(); g.ellipse(0, 0, r * (1.1 + R() * d / s * 2.5), r, 0, 0, 7); g.fill();
      if (R() < 0.35) { g.beginPath(); g.moveTo(-r * 0.6, -r * 0.3); g.lineTo(-r * (2 + R() * 3), 0); g.lineTo(-r * 0.6, r * 0.3); g.fill(); } // short tail back toward the source
      g.restore();
    }
    g.fillStyle = 'rgba(255,255,255,0.35)'; for (let k = 0; k < 160; k++) { const a = -Math.PI / 2 + (R() + R() - 1) * 1.3, d = s * (0.05 + R() * 0.55); g.beginPath(); g.arc(ox + Math.cos(a) * d, oy + Math.sin(a) * d, s * (0.002 + R() * 0.003), 0, 7); g.fill(); } // fine mist
  } else if (i === C.RUN) { // starts at the top, runs down, ends in a bead
    g.fillStyle = 'rgba(255,255,255,0.97)';
    for (let t = 0; t < 2; t++) {
      let x = c + (t ? s * 0.1 : -s * 0.03), w = s * (t ? 0.06 : 0.1); const y1 = s * (t ? 0.62 : 0.9);
      g.beginPath(); g.moveTo(x - w, s * 0.03);
      const pts = []; for (let y = s * 0.03; y <= y1; y += s * 0.05) { x += (R() - 0.5) * s * 0.012; pts.push(x); g.lineTo(x - w * (0.5 + 0.5 * (1 - y / y1)), y); }
      for (let k = pts.length - 1, y = s * 0.03 + k * s * 0.05; k >= 0; k--, y -= s * 0.05) g.lineTo(pts[k] + w * (0.5 + 0.5 * (1 - y / y1)), y);
      g.closePath(); g.fill(); g.beginPath(); g.ellipse(pts[pts.length - 1], y1, w * 0.75, w * 1.1, 0, 0, 7); g.fill();
    }
    g.globalCompositeOperation = 'source-atop'; const lg = g.createLinearGradient(0, 0, 0, s); lg.addColorStop(0, 'rgba(80,80,80,0.6)'); lg.addColorStop(1, 'rgba(160,160,160,0.2)'); g.fillStyle = lg; g.fillRect(0, 0, s, s); g.globalCompositeOperation = 'source-over';
  } else if (i === C.DROPS) { // a few round drops with crowns, as left by a dripping wound
    g.fillStyle = 'rgba(255,255,255,0.97)';
    for (let k = 0; k < 4; k++) {
      const x = c + (R() - 0.5) * s * 0.45, y = c + (R() - 0.5) * s * 0.45, r = s * (0.04 + R() * 0.05);
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      for (let q = 0; q < 9; q++) { const a = R() * 6.28, d = r * (1.1 + R() * 0.6); g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (0.08 + R() * 0.15), 0, 7); g.fill(); }
    }
  }
}
let _atlas = null, _users = 0;
export function decalAtlas() {
  if (!_atlas) {
    const fill = []; for (let i = 0; i < 16; i++) fill.push(i >= DECAL_CELL.BLOOD && i !== DECAL_CELL.SCORCH ? [255, 255, 255] : i === DECAL_CELL.SCORCH ? [10, 9, 8] : [60, 56, 50]);
    _atlas = canvasAtlas(4, 4, DECAL_TUNING.atlasCell, drawDecal, { srgb: true, fill, anisotropy: 4 });
  }
  return _atlas;
}

// ---------------------------------------------------------------------------------------------------------- shader
const VERT = /* glsl */`
attribute vec4 aPos, aQuat, aParm, aTint, aAnim;  // xyz width | orientation | cell birth life alpha | rgb aspect | grow fade dry wet
uniform float uTime, uDryTime, uDryDarken;
varying vec2 vUv; varying vec4 vCol; varying vec3 vW, vN, vLight; varying float vReveal, vWet;
${FX_LIGHT_GLSL}
vec3 qrot( vec4 q, vec3 v ) { return v + 2.0 * cross( q.xyz, cross( q.xyz, v ) + q.w * v ); }
void main() {
	float age = uTime - aParm.y;
	if ( aParm.z <= 0.0 || age < 0.0 || age > aParm.z ) { gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 ); vUv = vec2( 0.0 ); vCol = vec4( 0.0 ); vW = vN = vLight = vec3( 0.0 ); vReveal = 0.0; vWet = 0.0; return; }
	bool run = aAnim.w < 0.0;
	float g = aAnim.x > 0.0 ? clamp( age / aAnim.x, 0.0, 1.0 ) : 1.0;
	g = 1.0 - ( 1.0 - g ) * ( 1.0 - g ) * ( 1.0 - g );
	vec2 p = position.xy;                                         // -0.5 .. 0.5
	float sc = run ? 1.0 : mix( 0.3, 1.0, g );
	if ( run ) p.y -= 0.5;                                        // anchored at its top edge, hangs down
	vec3 local = vec3( p.x * aPos.w * sc, p.y * aPos.w * aTint.w * sc, 0.0 );
	vec3 n = qrot( aQuat, vec3( 0.0, 0.0, 1.0 ) );
	vec3 wp = aPos.xyz + qrot( aQuat, local );
	vW = wp; vN = n;
	vReveal = run ? g : 2.0;
	float sp = floor( aParm.x + 0.5 ), row = floor( sp * 0.25 + 0.01 );
	vUv = ( vec2( sp - 4.0 * row, row ) + vec2( uv.x, 1.0 - uv.y ) ) * 0.25;
	float fade = 1.0 - smoothstep( aParm.z - aAnim.y, aParm.z, age );
	float dry = aAnim.z * smoothstep( 0.0, uDryTime, age );
	vec3 col = aTint.rgb * mix( 1.0, uDryDarken, dry );
	vec3 d = wp - uSpotPos.xyz; float facing = clamp( dot( n, -normalize( d ) ) * 1.2 + 0.15, 0.0, 1.0 );
	vLight = uAmbient + fxSpot( wp ) * facing;
	vCol = vec4( col, aParm.w * fade );
	vWet = abs( aAnim.w ) > 0.0 ? ( abs( aAnim.w ) - 0.0 ) * ( 1.0 - dry ) : 0.0;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
}`;
const FRAG = /* glsl */`
uniform sampler2D uAtlas; uniform float uWetSpec;
uniform vec3 uAmbient; uniform vec4 uSpotPos, uSpotDir, uSpotCol;
varying vec2 vUv; varying vec4 vCol; varying vec3 vW, vN, vLight; varying float vReveal, vWet;
void main() {
	vec4 t = texture2D( uAtlas, vUv );
	float a = vCol.a * t.a;
	if ( vReveal < 1.5 ) { float down = fract( vUv.y * 4.0 ); a *= 1.0 - smoothstep( vReveal - 0.06, vReveal, down ); }
	if ( a < 0.004 ) discard;
	vec3 c = vCol.rgb * t.rgb * vLight;
	if ( vWet > 0.0 && uSpotCol.w < 2.5 ) {                       // fresh blood glints in the flashlight
		vec3 L = normalize( uSpotPos.xyz - vW ), V = normalize( cameraPosition - vW ), H = normalize( L + V );
		float cone = smoothstep( uSpotDir.w, uSpotCol.w, dot( -L, uSpotDir.xyz ) );
		c += uSpotCol.rgb * cone * pow( max( dot( vN, H ), 0.0 ), 60.0 ) * uWetSpec * vWet * smoothstep( 0.35, 0.9, t.a ) * ( 1.2 - t.r );
	}
	gl_FragColor = vec4( c, a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

// ---------------------------------------------------------------------------------------------------------- pool
const STRIDE = 20; // aPos 4, aQuat 4, aParm 4, aTint 4, aAnim 4
const _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();

export class DecalPool {
  constructor(scene) {
    const T = DECAL_TUNING, max = this.max = T.maxTotal;
    // segment per category, sized for the largest tier; caps inside the segment follow quality.decals
    this.segStart = new Int32Array(5); this.segSize = new Int32Array(5); this.cap = new Int32Array(5); this.head = new Int32Array(5); this.used = new Int32Array(5);
    let o = 0; for (let k = 0; k < 5; k++) { const n = k === 4 ? max - o : Math.max(T.minPerCategory, Math.round(max * T.share[CAT_NAMES[k]])); this.segStart[k] = o; this.segSize[k] = n; this.cap[k] = n; o += n; }
    this.time = 0; this.dirtyMin = 1e9; this.dirtyMax = -1; this._range = { start: 0, count: 0 };
    this.data = new Float32Array(max * STRIDE);
    const base = new THREE.PlaneGeometry(1, 1), geo = this.geometry = new THREE.InstancedBufferGeometry();
    geo.index = base.index; geo.setAttribute('position', base.attributes.position); geo.setAttribute('uv', base.attributes.uv);
    const buf = this.buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPos', new THREE.InterleavedBufferAttribute(buf, 4, 0)); geo.setAttribute('aQuat', new THREE.InterleavedBufferAttribute(buf, 4, 4));
    geo.setAttribute('aParm', new THREE.InterleavedBufferAttribute(buf, 4, 8)); geo.setAttribute('aTint', new THREE.InterleavedBufferAttribute(buf, 4, 12));
    geo.setAttribute('aAnim', new THREE.InterleavedBufferAttribute(buf, 4, 16));
    geo.instanceCount = max;
    this.uniforms = {
      uAtlas: { value: decalAtlas() }, uTime: { value: 0 }, uDryTime: { value: T.dryTime }, uDryDarken: { value: T.dryDarken }, uWetSpec: { value: T.wetSpec },
      uAmbient: FX_LIGHT.uAmbient, uSpotPos: FX_LIGHT.uSpotPos, uSpotDir: FX_LIGHT.uSpotDir, uSpotCol: FX_LIGHT.uSpotCol,
    };
    _users++;
    const mat = this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    mat.onBeforeCompile = gradeHook;
    const mesh = this.mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'fx-decals'; mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.renderOrder = T.renderOrder;
    scene.add(mesh);
  }
  /** Place a decal. kind: key of DECAL_KINDS. (nx,ny,nz) = surface normal (unit). (dx,dy,dz) = direction on the surface the
   *  decal's top points to (spray travel, 'run' = up); all zero = random roll. Returns the slot, or -1. */
  add(kind, px, py, pz, nx, ny, nz, size, dx = 0, dy = 0, dz = 0, alphaMul = 1) {
    const K = DECAL_KINDS[kind]; if (!K) return -1;
    const c = K.cat, cap = this.cap[c]; if (cap <= 0) return -1;
    const slot = this.segStart[c] + this.head[c]; this.head[c] = (this.head[c] + 1) % cap; if (this.used[c] < cap) this.used[c]++;
    // orientation: +Z = normal, +Y = projected dir (or a random roll)
    _z.set(nx, ny, nz); const nl = _z.length() || 1; _z.multiplyScalar(1 / nl);
    const dn = dx * _z.x + dy * _z.y + dz * _z.z; _y.set(dx - _z.x * dn, dy - _z.y * dn, dz - _z.z * dn);
    if (_y.lengthSq() < 1e-8) { // any in-plane axis, then a random roll
      if (Math.abs(_z.y) < 0.9) _y.set(0, 1, 0); else _y.set(0, 0, 1);
      _y.addScaledVector(_z, -_y.dot(_z)).normalize();
      _x.crossVectors(_y, _z); const a = Math.random() * 6.2832, ca = Math.cos(a), sa = Math.sin(a);
      _y.multiplyScalar(ca).addScaledVector(_x, sa);
    } else _y.normalize();
    _x.crossVectors(_y, _z); _m.makeBasis(_x, _y, _z); _q.setFromRotationMatrix(_m);
    const L = DECAL_TUNING.lift, d = this.data, o = slot * STRIDE;
    d[o] = px + _z.x * L; d[o + 1] = py + _z.y * L; d[o + 2] = pz + _z.z * L; d[o + 3] = size;
    d[o + 4] = _q.x; d[o + 5] = _q.y; d[o + 6] = _q.z; d[o + 7] = _q.w;
    d[o + 8] = K.cells[(Math.random() * K.cells.length) | 0]; d[o + 9] = this.time; d[o + 10] = K.life * (0.85 + Math.random() * 0.3); d[o + 11] = K.alpha * alphaMul;
    const v = K.dry ? 0.85 + Math.random() * 0.3 : 1;
    d[o + 12] = K.rgb[0] * v; d[o + 13] = K.rgb[1] * v; d[o + 14] = K.rgb[2] * v; d[o + 15] = K.aspect;
    d[o + 16] = K.grow * (K.run ? 0.7 + Math.random() * 0.6 : 1); d[o + 17] = K.fade; d[o + 18] = K.dry ? 1 : 0; d[o + 19] = K.run ? -1 : (K.wet || 0);
    if (slot < this.dirtyMin) this.dirtyMin = slot; if (slot > this.dirtyMax) this.dirtyMax = slot;
    return slot;
  }
  /** Old Decals.add(pos, normal, size) shape: addV('plaster', pos, normal, size). */
  addV(kind, p, n, size, dir) { return dir ? this.add(kind, p.x, p.y, p.z, n.x, n.y, n.z, size, dir.x, dir.y, dir.z) : this.add(kind, p.x, p.y, p.z, n.x, n.y, n.z, size); }
  /** Live decals per category (counts decals whose life has not run out). */
  liveCount(cat) {
    const d = this.data, s0 = this.segStart[cat], n = this.cap[cat]; let live = 0;
    for (let i = s0; i < s0 + n; i++) { const o = i * STRIDE; if (d[o + 10] > 0 && this.time - d[o + 9] <= d[o + 10]) live++; }
    return live;
  }
  update(dt) {
    this.time += dt; this.uniforms.uTime.value = this.time;
    const b = this.buffer;
    if (this.dirtyMax >= 0) {
      addRange(b, this.dirtyMin * STRIDE, (this.dirtyMax - this.dirtyMin + 1) * STRIDE, this.max * STRIDE); b.needsUpdate = true;
      this.dirtyMin = 1e9; this.dirtyMax = -1;
    }
  }
  _kill(from, to) { const d = this.data; for (let i = from; i < to; i++) d[i * STRIDE + 10] = 0; if (from < to) { if (from < this.dirtyMin) this.dirtyMin = from; if (to - 1 > this.dirtyMax) this.dirtyMax = to - 1; } }
  clear() { this._kill(0, this.max); this.head.fill(0); this.used.fill(0); }
  /** q = ctx.quality (decals = total pool size). Shrinking only removes the decals that no longer fit. */
  setQuality(q) {
    const total = Math.max(5 * DECAL_TUNING.minPerCategory, Math.min(this.max, q && q.decals !== undefined ? q.decals : 96)), f = total / this.max;
    for (let k = 0; k < 5; k++) {
      const cap = Math.max(DECAL_TUNING.minPerCategory, Math.min(this.segSize[k], Math.round(this.segSize[k] * f)));
      if (cap < this.cap[k]) { this._kill(this.segStart[k] + cap, this.segStart[k] + this.cap[k]); if (this.head[k] >= cap) this.head[k] = 0; this.used[k] = Math.min(this.used[k], cap); }
      this.cap[k] = cap;
    }
  }
  get caps() { return { holes: this.cap[0], blood: this.cap[1], spray: this.cap[2], drips: this.cap[3], scorch: this.cap[4] }; }
  dispose() { if (this.mesh.parent) this.mesh.parent.remove(this.mesh); this.geometry.dispose(); this.material.dispose(); if (--_users <= 0 && _atlas) { _atlas.dispose(); _atlas = null; _users = 0; } }
}
export { CAT as DECAL_CAT };
