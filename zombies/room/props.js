// Breach Night — reactive props on the real floor plus a hanging work light, all pooled and instanced.
//
//   const props = createProps(scene, walls, openings, { materials, fx, audio, quality, stations, ceilY, onFlicker });
//   props.raycast(origin, dir, maxT)   nearest prop hit or null: a REUSED record { prop, t, point, normal, surface }
//                                      (surface 'glass' | 'metal' | 'wood' | 'cardboard'); copy what you keep
//   props.hit(hitRecord, dir, power)   react to a shot (power 1 = a pistol round): bottles shatter (glass debris +
//                                      glints + sound), cans ping and tumble, boxes get shoved and topple, the lantern
//                                      is knocked over, the work light swings and flickers
//   props.boardHit(opening, strength)  a zombie hit that opening's boards: the work light near it swings (strength 0..1)
//   props.update(dt)                   every frame: rigid bodies, pendulum, flicker (no allocation)
//   props.clear()                      everything back where it was (new game); props.setQuality(q) tier counts
//   props.dispose()
//   props.workLight                    { pos (live Vector3 of the bulb), level (0..1) } or null
//   props.list                         the prop records ({ kind, surface, pos, quat, alive, enabled, ... })
//
// walls: main.js R.walls ({ c, n, right, w, h }) or room.js walls ({ cx, cz, nx, nz, w, h }); n points INTO the room.
// openings: main.js R.openings. stations (optional): R.stations ({ c | pos }) to keep clear of.
// audio (optional): core/audio.js engine; sounds are audio.play(event, x, y, z, { gain, pitch }) with the event names in
//   data/environment.js PROPS.sounds. fx (optional): fx/index.js facade (debris 'glass', solid/glow particles).
// onFlicker(level) (optional): called while the work light flickers (level 0..1 each change, then 1 once when it is
//   steady again) so the game can modulate mood.flash / the darkness. Nothing here adds a light.
// Draw calls: bottles 1, cans 1, boxes 1 (instanced), fixtures 1 (lantern + work light: one merged mesh, each part
// moved by a uniform matrix, bulbs glow through the emissive term), glow 1 (bulb halos + warm floor pools,
// zero-alpha additive over passthrough) = 5. Placement is deterministic per room (seeded by the walls).
// Tunables: data/environment.js PROPS.
import * as THREE from 'three';
import { PROPS } from '../data/environment.js?v=3';
import { makeRng, hashSeed, plainWall, tierIndex, tierCount } from './yard.js?v=3';
import { additiveOverPassthrough, gradeShader, gradeUniform } from '../render/mood.js?v=3';
import { IMPACT_TUNING } from '../fx/impacts.js?v=3';

const UP = new THREE.Vector3(0, 1, 0), ZERO_M = new THREE.Matrix4().makeScale(0, 0, 0);
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _o = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3(), _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _s = new THREE.Vector3(), _e = new THREE.Euler(), _c = new THREE.Color();
const KINDS = ['bottle', 'can', 'box', 'lantern'];
const SURFACE = { bottle: 'glass', can: 'metal', box: 'cardboard', lantern: 'metal', work: 'metal' };

// ---------------------------------------------------------------------------------------------------- geometry
function bottleGeometry(r, h) {
  const pts = [[0, 0], [r * 0.92, 0], [r, 0.02 * h], [r, 0.62 * h], [r * 0.9, 0.7 * h], [r * 0.42, 0.8 * h], [r * 0.34, 0.86 * h], [r * 0.34, 0.97 * h], [r * 0.4, 0.98 * h], [r * 0.38, h], [0, h]].map(([x, y]) => new THREE.Vector2(x, y - h / 2));
  return new THREE.LatheGeometry(pts, 10);
}
function canGeometry(r, h) {
  const pts = [[0, 0], [r * 0.82, 0], [r * 0.95, 0.03 * h], [r, 0.08 * h], [r, 0.9 * h], [r * 0.9, 0.97 * h], [r * 0.92, h], [r * 0.85, h], [0, h * 0.98]].map(([x, y]) => new THREE.Vector2(x, y - h / 2));
  const g = new THREE.LatheGeometry(pts, 12), p = g.attributes.position, col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const y = p.getY(i) / h + 0.5, label = y > 0.1 && y < 0.88 ? 1 : 0.55; col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = label; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
}
function cardboardTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); let s = 77; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  g.fillStyle = '#8f6a43'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1400; i++) { const v = r(); g.fillStyle = `rgba(${v < 0.5 ? '60,40,22' : '170,135,95'},${0.05 + r() * 0.08})`; g.fillRect(r() * 256, r() * 256, 1 + r() * 6, 1 + r() * 2); }
  for (let y = 0; y < 256; y += 4) { g.fillStyle = 'rgba(70,48,26,0.06)'; g.fillRect(0, y, 256, 1); }  // corrugation
  g.fillStyle = 'rgba(196,170,120,0.85)'; g.fillRect(0, 108, 256, 40);                                 // tape
  g.fillStyle = 'rgba(120,95,60,0.35)'; g.fillRect(0, 108, 256, 2); g.fillRect(0, 146, 256, 2);
  g.fillStyle = 'rgba(25,18,12,0.75)'; g.font = 'bold 22px sans-serif'; g.fillText('THIS SIDE UP', 40, 196); g.beginPath(); g.moveTo(200, 60); g.lineTo(216, 36); g.lineTo(232, 60); g.fill(); g.fillRect(212, 60, 8, 22);
  g.fillStyle = 'rgba(60,10,6,0.5)'; g.beginPath(); g.ellipse(70, 50, 22, 14, 0.4, 0, 7); g.fill();       // a dark stain
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
// lantern (part 0, origin at its centre) + work light (part 1, origin at the ceiling anchor, hanging along -y)
function fixturesGeometry(cord) {
  const P = [], N = [], C = [], A = [], G = [];
  const add = (geo, m, col, part, glow = 0) => { const g = (geo.index ? geo.toNonIndexed() : geo).applyMatrix4(m); const p = g.attributes.position, n = g.attributes.normal; for (let i = 0; i < p.count; i++) { P.push(p.getX(i), p.getY(i), p.getZ(i)); N.push(n.getX(i), n.getY(i), n.getZ(i)); C.push(col[0], col[1], col[2]); A.push(part); G.push(glow); } };
  const T = (x, y, z, rx = 0, rz = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)), new THREE.Vector3(1, 1, 1));
  const LT = PROPS.lantern, h = LT.h, r = LT.r, GREEN = [0.05, 0.09, 0.06], DARK = [0.03, 0.03, 0.03], WARM = LT.glow;
  add(new THREE.CylinderGeometry(r, r * 1.05, 0.045, 12), T(0, -h / 2 + 0.0225, 0), GREEN, 0);
  add(new THREE.CylinderGeometry(r * 0.72, r * 0.72, 0.13, 12, 1, true), T(0, -h / 2 + 0.11, 0), WARM, 0, 1);
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + 0.4; add(new THREE.BoxGeometry(0.008, 0.13, 0.008), T(Math.cos(a) * r * 0.78, -h / 2 + 0.11, Math.sin(a) * r * 0.78), GREEN, 0); }
  add(new THREE.ConeGeometry(r * 0.95, 0.06, 12), T(0, -h / 2 + 0.205, 0), GREEN, 0);
  add(new THREE.CylinderGeometry(0.012, 0.012, 0.03, 8), T(0, -h / 2 + 0.245, 0), DARK, 0);
  add(new THREE.TorusGeometry(r * 0.75, 0.005, 4, 12, Math.PI), T(0, -h / 2 + 0.235, 0), DARK, 0);
  // work light
  const W = PROPS.work, YEL = [0.36, 0.27, 0.04], ALU = [0.45, 0.45, 0.44], BLK = [0.015, 0.015, 0.015];
  add(new THREE.CylinderGeometry(0.004, 0.004, cord, 5), T(0, -cord / 2, 0), BLK, 1);
  add(new THREE.CylinderGeometry(0.012, 0.012, 0.012, 6), T(0, -0.004, 0), BLK, 1); // ceiling hook
  add(new THREE.CylinderGeometry(0.018, 0.022, 0.05, 10), T(0, -cord - 0.025, 0), BLK, 1); // socket / handle
  add(new THREE.CylinderGeometry(0.03, 0.085, 0.07, 14, 1, true), T(0, -cord - 0.07, 0), ALU, 1); // reflector
  add(new THREE.SphereGeometry(0.032, 10, 8), T(0, -cord - 0.105, 0), W.color, 1, 1); // bulb
  for (const y of [0.085, 0.14]) add(new THREE.TorusGeometry(y < 0.1 ? 0.072 : 0.05, 0.003, 4, 14), T(0, -cord - y, 0, Math.PI / 2), YEL, 1); // cage rings
  for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; add(new THREE.BoxGeometry(0.003, 0.08, 0.003), T(Math.cos(a) * 0.062, -cord - 0.115, Math.sin(a) * 0.062, 0, 0), YEL, 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(A, 1)); g.setAttribute('aGlowK', new THREE.Float32BufferAttribute(G, 1));
  return g;
}

const GLOW_VERT = /* glsl */`
attribute vec4 aG;   // x kind (0 halo billboard, 1 floor pool), y index (0 work light, 1 lantern), zw corner
uniform vec4 uBulb[ 2 ];  // xyz, level * gain
uniform vec4 uPoolP[ 2 ]; // x, z, radius, level * gain
uniform float uHalo;
varying vec2 vC; varying float vK; varying float vL;
void main() {
	int i = int( aG.y + 0.5 ); vec4 b = i == 0 ? uBulb[ 0 ] : uBulb[ 1 ]; vec4 pp = i == 0 ? uPoolP[ 0 ] : uPoolP[ 1 ];
	vC = aG.zw; vK = aG.x; vec3 w;
	if ( aG.x < 0.5 ) { vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] ), up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] ); w = b.xyz + ( right * aG.z + up * aG.w ) * uHalo * ( i == 0 ? 1.0 : 0.7 ); vL = b.w; }
	else { w = vec3( pp.x + aG.z * pp.z, 0.004, pp.y + aG.w * pp.z ); vL = pp.w; }
	gl_Position = projectionMatrix * viewMatrix * vec4( w, 1.0 );
}`;
const GLOW_FRAG = /* glsl */`
uniform vec3 uCol;
varying vec2 vC; varying float vK; varying float vL;
void main() {
	float r = length( vC );
	float a = vK < 0.5 ? pow( max( 1.0 - r, 0.0 ), 2.4 ) * 0.8 + exp( - r * 16.0 ) * 1.6 : pow( max( 1.0 - r, 0.0 ), 2.0 );
	gl_FragColor = vec4( uCol * a * vL, 1.0 );   // zero-alpha additive: lifts passthrough / the darkness, never dims it
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`;

// ---------------------------------------------------------------------------------------------------- createProps
export function createProps(scene, walls, openings, { materials = null, fx = null, audio = null, quality = 'medium', stations = [], ceilY = null, onFlicker = null } = {}) {
  const group = new THREE.Group(); group.name = 'props'; scene.add(group);
  const W = walls.map(plainWall), ops = openings || [];
  const H = ceilY ?? (W.length ? Math.max(...W.map((w) => w.h)) : 2.5);
  const rng = makeRng(hashSeed(PROPS.seed, ...W.flatMap((w) => [w.cx, w.cz, w.w])));
  const list = [];

  // ---------------------------------------------------------------- placement (deterministic per room)
  const free = W.map((w, wi) => {
    const rx = w.nz, rz = -w.nx; let f = [[-w.w / 2 + PROPS.cornerClear, w.w / 2 - PROPS.cornerClear]];
    const cut = (a, b) => { const out = []; for (const [s, e] of f) { if (b <= s || a >= e) out.push([s, e]); else { if (a > s) out.push([s, a]); if (b < e) out.push([b, e]); } } f = out; };
    for (const o of ops) { const dx = o.pos.x - w.cx, dz = o.pos.z - w.cz; if (Math.abs(dx * w.nx + dz * w.nz) > 0.15 || o.n.x * w.nx + o.n.z * w.nz < 0.9) continue; const u = dx * rx + dz * rz; cut(u - o.w / 2 - PROPS.openingClear, u + o.w / 2 + PROPS.openingClear); }
    for (const s of stations || []) { const p = s.c || s.pos; if (!p) continue; const dx = p.x - w.cx, dz = p.z - w.cz; if (Math.abs(dx * w.nx + dz * w.nz) > 0.3) continue; const u = dx * rx + dz * rz; cut(u - PROPS.stationClear, u + PROPS.stationClear); }
    return f.filter(([s, e]) => e - s > 0.3).map(([s, e]) => ({ wi, s, e }));
  }).flat();
  const spots = []; // placed discs (x, z, r)
  const insideAll = (x, z, r) => W.every((w) => (x - w.cx) * w.nx + (z - w.cz) * w.nz > r + 0.02 || Math.abs((x - w.cx) * w.nz - (z - w.cz) * w.nx) > w.w / 2 + 0.3);
  const fits = (x, z, r) => { if (!insideAll(x, z, r)) return false; for (const s of spots) if (Math.hypot(s[0] - x, s[1] - z) < s[2] + r + 0.03) return false; for (const o of ops) { const dx = x - o.pos.x, dz = z - o.pos.z, dep = dx * o.n.x + dz * o.n.z, lat = dx * o.right.x + dz * o.right.z; if (dep > -0.2 && dep < 1.1 && Math.abs(lat) < o.w / 2 + 0.45) return false; } return true; };
  const anchor = () => { // a point along a free wall stretch, a little into the room
    if (!free.length) return null; const seg = free[Math.floor(rng() * free.length) % free.length], w = W[seg.wi], u = seg.s + rng() * (seg.e - seg.s), off = PROPS.wallOffset[0] + rng() * (PROPS.wallOffset[1] - PROPS.wallOffset[0]);
    return { x: w.cx + w.nz * u + w.nx * off, z: w.cz - w.nx * u + w.nz * off, w };
  };
  const place = (kind, near, r) => { for (let k = 0; k < 32; k++) { let a; if (near && k < 20) { const ang = rng() * Math.PI * 2, d = (near.r || 0) + r + 0.04 + rng() * PROPS.clusterSpread; a = { x: near.x + Math.cos(ang) * d, z: near.z + Math.sin(ang) * d }; } else a = anchor(); if (!a) return null; if (fits(a.x, a.z, r)) { spots.push([a.x, a.z, r]); return a; } } return null; };
  const maxOf = (k) => Math.max(...['low', 'medium', 'high', 'ultra'].map((t) => PROPS[k][t]));
  const body = (kind, idx, a, half, shape, color, extra = {}) => {
    const rec = { kind, surface: SURFACE[kind], idx, shape, half: new THREE.Vector3().copy(half), pos: new THREE.Vector3(), quat: new THREE.Quaternion(), vel: new THREE.Vector3(), ang: new THREE.Vector3(),
      homePos: new THREE.Vector3(), homeQuat: new THREE.Quaternion(), alive: true, enabled: true, awake: false, still: 0, ground: false, color, lastClank: 0, ...extra };
    const yaw = rng() * Math.PI * 2; rec.homeQuat.setFromEuler(_e.set(0, yaw, 0)); rec.homePos.set(a.x, half.y, a.z);
    rec.pos.copy(rec.homePos); rec.quat.copy(rec.homeQuat); list.push(rec); return rec;
  };
  // clusters: a box with bottles and cans around it, the lantern by a box, loose bottles / cans elsewhere
  const B = PROPS.box, BT = PROPS.bottle, CN = PROPS.can;
  const nBox = maxOf('boxes'), nBot = maxOf('bottles'), nCan = maxOf('cans');
  const boxes = [], bottles = [], cans = [];
  for (let i = 0; i < nBox; i++) { const sz = B.size[i % B.size.length], r = Math.hypot(sz[0], sz[2]) / 2, a = place('box', null, r); if (!a) continue; const b = body('box', boxes.length, a, new THREE.Vector3(sz[0] / 2, sz[1] / 2, sz[2] / 2), 'box', B.colors[i % B.colors.length], { tierK: i }); boxes.push(b); }
  for (let i = 0; i < nBot; i++) { const nb = boxes.length && rng() < 0.7 ? boxes[i % boxes.length] : null, a = place('bottle', nb ? { x: nb.homePos.x, z: nb.homePos.z, r: Math.hypot(nb.half.x, nb.half.z) } : null, BT.r * 1.3); if (!a) continue; const b = body('bottle', bottles.length, a, new THREE.Vector3(BT.r, BT.h / 2, BT.r), 'cyl', BT.colors[i % BT.colors.length], { tierK: i }); if (rng() < 0.25) { b.homeQuat.setFromEuler(_e.set(Math.PI / 2, rng() * 6, 0, 'YXZ')); b.homePos.y = BT.r; b.pos.copy(b.homePos); b.quat.copy(b.homeQuat); } bottles.push(b); }
  for (let i = 0; i < nCan; i++) { const nb = boxes.length && rng() < 0.5 ? boxes[(i + 1) % boxes.length] : null, a = place('can', nb ? { x: nb.homePos.x, z: nb.homePos.z, r: Math.hypot(nb.half.x, nb.half.z) } : null, CN.r * 1.3); if (!a) continue; const b = body('can', cans.length, a, new THREE.Vector3(CN.r, CN.h / 2, CN.r), 'cyl', CN.colors[i % CN.colors.length], { tierK: i }); if (rng() < 0.3) { b.homeQuat.setFromEuler(_e.set(Math.PI / 2, rng() * 6, 0, 'YXZ')); b.homePos.y = CN.r; b.pos.copy(b.homePos); b.quat.copy(b.homeQuat); } cans.push(b); }
  let lantern = null;
  if (maxOf('lanterns') > 0) { const a = place('lantern', boxes.length ? { x: boxes[0].homePos.x, z: boxes[0].homePos.z, r: Math.hypot(boxes[0].half.x, boxes[0].half.z) } : null, PROPS.lantern.r * 1.2); if (a) lantern = body('lantern', 0, a, new THREE.Vector3(PROPS.lantern.r, PROPS.lantern.h / 2, PROPS.lantern.r), 'cyl', 0, { tierK: 0, glow: 1 }); }
  // hanging work light beside the first door (else the first opening)
  let work = null; const WK = PROPS.work;
  if (maxOf('workLight') > 0 && ops.length) {
    const o = ops.find((q) => q.kind === 'door') || ops[0], cord = Math.min(WK.cord[1], Math.max(WK.cord[0], H - WK.bulbY));
    let side = 1; const ax = (s) => o.pos.x + o.n.x * WK.clearIn + o.right.x * s * (o.w / 2 + WK.side), az = (s) => o.pos.z + o.n.z * WK.clearIn + o.right.z * s * (o.w / 2 + WK.side);
    if (!insideAll(ax(1), az(1), 0.1)) side = -1;
    work = { kind: 'work', surface: 'metal', op: o, anchor: new THREE.Vector3(ax(side), H, az(side)), cord, tx: 0, tz: 0, vx: 0, vz: 0, pos: new THREE.Vector3(), level: 1, flickT: 0, hold: 0, alive: true, enabled: true };
    work.pos.set(work.anchor.x, H - cord - 0.105, work.anchor.z); list.push(work);
  }

  // ---------------------------------------------------------------- meshes
  const glassMat = new THREE.MeshStandardMaterial({ roughness: 0.1, metalness: 0, envMapIntensity: 1.4, name: 'propBottle' });
  const canMat = new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.75, vertexColors: true, name: 'propCan' });
  const boxTex = cardboardTexture(), boxMat = new THREE.MeshStandardMaterial({ map: boxTex, roughness: 0.92, metalness: 0, name: 'propBox' });
  const mk = (geo, mat, n, name) => { const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n)); m.count = n; m.castShadow = true; m.receiveShadow = false; m.frustumCulled = false; m.name = name; group.add(m); return m; };
  const meshes = { bottle: mk(bottleGeometry(BT.r, BT.h), glassMat, bottles.length, 'propBottles'), can: mk(canGeometry(CN.r, CN.h), canMat, cans.length, 'propCans'), box: mk(new THREE.BoxGeometry(1, 1, 1), boxMat, boxes.length, 'propBoxes') };
  for (const b of list) if (meshes[b.kind]) meshes[b.kind].setColorAt(b.idx, _c.setHex(b.color));
  for (const k in meshes) if (meshes[k].instanceColor) meshes[k].instanceColor.needsUpdate = true;
  // fixtures: lantern (part 0) + work light (part 1), each moved by a uniform matrix; bulbs glow
  const fixU = { uPartM: { value: [new THREE.Matrix4(), new THREE.Matrix4()] }, uPartGlow: { value: [0, 0] } };
  const fixGeo = fixturesGeometry(work ? work.cord : 0.5);
  const fixMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.3, name: 'propFixtures' });
  fixMat.onBeforeCompile = (sh) => {
    gradeShader(sh); Object.assign(sh.uniforms, fixU);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aPart; attribute float aGlowK; uniform mat4 uPartM[ 2 ]; uniform float uPartGlow[ 2 ]; varying float vGlowK;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nmat4 pM = aPart < 0.5 ? uPartM[ 0 ] : uPartM[ 1 ]; objectNormal = mat3( pM ) * objectNormal; vGlowK = aGlowK * ( aPart < 0.5 ? uPartGlow[ 0 ] : uPartGlow[ 1 ] );')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = ( pM * vec4( transformed, 1.0 ) ).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlowK;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vGlowK;');
  };
  fixMat.customProgramCacheKey = () => 'bn-prop-fixtures';
  const fixtures = new THREE.Mesh(fixGeo, fixMat); fixtures.frustumCulled = false; fixtures.castShadow = true; fixtures.name = 'propFixtures'; fixtures.visible = !!(lantern || work); group.add(fixtures);
  // glow: halos (work bulb, lantern) + floor pools
  const gA = []; for (let i = 0; i < 2; i++) for (const kind of [0, 1]) for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) gA.push(kind, i, x, y);
  const glowGeo = new THREE.BufferGeometry(); glowGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(gA.length / 4 * 3), 3)); glowGeo.setAttribute('aG', new THREE.Float32BufferAttribute(gA, 4));
  const gU = { uBulb: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uPoolP: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uHalo: { value: WK.haloSize }, uCol: { value: new THREE.Vector3().fromArray(WK.color) }, uMoodGrade: gradeUniform };
  const glowMat = additiveOverPassthrough(new THREE.ShaderMaterial({ name: 'propGlow', uniforms: gU, vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, side: THREE.DoubleSide }));
  const glow = new THREE.Mesh(glowGeo, glowMat); glow.frustumCulled = false; glow.renderOrder = 5; glow.name = 'propGlow'; glow.visible = !!(lantern || work); group.add(glow);

  // ---------------------------------------------------------------- state -> GPU
  function writeBody(b) {
    const m = meshes[b.kind];
    if (b.kind === 'lantern') { fixU.uPartM.value[0].compose(b.pos, b.quat, _s.set(b.enabled ? 1 : 0, b.enabled ? 1 : 0, b.enabled ? 1 : 0)); return; }
    if (!b.alive || !b.enabled) m.setMatrixAt(b.idx, ZERO_M);
    else { _s.set(1, 1, 1); if (b.kind === 'box') _s.set(b.half.x * 2, b.half.y * 2, b.half.z * 2); _m.compose(b.pos, b.quat, _s); m.setMatrixAt(b.idx, _m); }
    m.instanceMatrix.needsUpdate = true;
  }
  function writeWork() {
    if (!work) { fixU.uPartM.value[1].copy(ZERO_M); return; }
    _q.setFromEuler(_e.set(work.tx, 0, work.tz, 'XYZ')); fixU.uPartM.value[1].compose(work.anchor, _q, _s.set(work.enabled ? 1 : 0, work.enabled ? 1 : 0, work.enabled ? 1 : 0));
    work.pos.set(0, -work.cord - 0.105, 0).applyQuaternion(_q).add(work.anchor);
    const lv = work.enabled ? work.level : 0; fixU.uPartGlow.value[1] = lv * WK.glowGain;
    gU.uBulb.value[0].set(work.pos.x, work.pos.y, work.pos.z, lv * WK.haloGain); gU.uPoolP.value[0].set(work.pos.x, work.pos.z, WK.poolSize, lv * WK.poolGain);
  }
  function writeLantern() {
    if (!lantern) { fixU.uPartM.value[0].copy(ZERO_M); gU.uBulb.value[1].w = 0; gU.uPoolP.value[1].w = 0; return; }
    writeBody(lantern); const lv = lantern.enabled ? lantern.glow : 0; fixU.uPartGlow.value[0] = lv * PROPS.lantern.glowGain;
    _v.set(0, -PROPS.lantern.h / 2 + 0.11, 0).applyQuaternion(lantern.quat).add(lantern.pos);
    gU.uBulb.value[1].set(_v.x, _v.y, _v.z, lv * WK.haloGain * 0.6); gU.uPoolP.value[1].set(_v.x, _v.z, WK.poolSize * 0.55, lv * WK.poolGain * 0.8);
  }

  // ---------------------------------------------------------------- quality
  function setQuality(q) {
    const t = tierIndex(q), lim = { bottle: tierCount(PROPS.bottles, t), can: tierCount(PROPS.cans, t), box: tierCount(PROPS.boxes, t), lantern: tierCount(PROPS.lanterns, t) };
    for (const b of list) { if (b.kind === 'work') { b.enabled = tierCount(PROPS.workLight, t) > 0; continue; } b.enabled = b.tierK < lim[b.kind]; writeBody(b); }
    writeWork(); writeLantern();
  }
  function clear() {
    for (const b of list) { if (b.kind === 'work') { b.tx = b.tz = b.vx = b.vz = 0; b.level = 1; b.flickT = 0; continue; } b.pos.copy(b.homePos); b.quat.copy(b.homeQuat); b.vel.set(0, 0, 0); b.ang.set(0, 0, 0); b.alive = true; b.awake = false; if (b.kind === 'lantern') b.glow = 1; writeBody(b); }
    writeWork(); writeLantern();
  }
  clear(); setQuality(quality);

  // ---------------------------------------------------------------- raycast
  const hitRec = { prop: null, t: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), surface: '' };
  function rayBody(b, o, d, maxT) { // local-space test; returns t or -1, local normal in _n
    _qi.copy(b.quat).invert(); _o.copy(o).sub(b.pos).applyQuaternion(_qi); _d.copy(d).applyQuaternion(_qi);
    const hx = b.half.x, hy = b.half.y, hz = b.half.z; let best = -1;
    if (b.shape === 'box') {
      let t0 = -Infinity, t1 = Infinity, ax = -1;
      for (let a = 0; a < 3; a++) { const oo = a === 0 ? _o.x : a === 1 ? _o.y : _o.z, dd = a === 0 ? _d.x : a === 1 ? _d.y : _d.z, h = a === 0 ? hx : a === 1 ? hy : hz;
        if (Math.abs(dd) < 1e-9) { if (oo < -h || oo > h) return -1; continue; } let ta = (-h - oo) / dd, tb = (h - oo) / dd; if (ta > tb) { const t = ta; ta = tb; tb = t; } if (ta > t0) { t0 = ta; ax = a; } if (tb < t1) t1 = tb; if (t0 > t1) return -1; }
      if (t0 < 0 || t0 > maxT || ax < 0) return -1; best = t0; _n.set(0, 0, 0); const s = (ax === 0 ? _d.x : ax === 1 ? _d.y : _d.z) > 0 ? -1 : 1; if (ax === 0) _n.x = s; else if (ax === 1) _n.y = s; else _n.z = s; return best;
    }
    const r = hx, a = _d.x * _d.x + _d.z * _d.z, bq = 2 * (_o.x * _d.x + _o.z * _d.z), c = _o.x * _o.x + _o.z * _o.z - r * r;
    if (a > 1e-12) { const disc = bq * bq - 4 * a * c; if (disc >= 0) { const t = (-bq - Math.sqrt(disc)) / (2 * a), y = _o.y + _d.y * t; if (t > 0 && t < maxT && Math.abs(y) <= hy) { best = t; _n.set(_o.x + _d.x * t, 0, _o.z + _d.z * t).normalize(); } } }
    if (Math.abs(_d.y) > 1e-9) for (let s = -1; s <= 1; s += 2) { const t = (s * hy - _o.y) / _d.y; if (t > 0 && t < maxT && (best < 0 || t < best)) { const x = _o.x + _d.x * t, z = _o.z + _d.z * t; if (x * x + z * z <= r * r) { best = t; _n.set(0, s, 0); } } }
    return best;
  }
  function raycast(origin, dir, maxT = 30) {
    let best = maxT, hit = null;
    for (let i = 0; i < list.length; i++) {
      const b = list[i]; if (!b.alive || !b.enabled) continue;
      if (b.kind === 'work') { _v.copy(b.pos).sub(origin); const tc = _v.dot(dir); if (tc <= 0 || tc > best) continue; const d2 = _v.lengthSq() - tc * tc, R = 0.09; if (d2 > R * R) continue; const t = tc - Math.sqrt(R * R - d2); if (t > 0 && t < best) { best = t; hit = b; hitRec.normal.copy(origin).addScaledVector(dir, t).sub(b.pos).normalize(); } continue; }
      // cheap sphere reject first
      _v.copy(b.pos).sub(origin); const tc = _v.dot(dir), R = b.half.length(); if (tc < -R || tc - R > best) continue; if (_v.lengthSq() - tc * tc > R * R) continue;
      const t = rayBody(b, origin, dir, best); if (t > 0 && t < best) { best = t; hit = b; hitRec.normal.copy(_n).applyQuaternion(b.quat); }
    }
    if (!hit) return null;
    hitRec.prop = hit; hitRec.t = best; hitRec.point.copy(origin).addScaledVector(dir, best); hitRec.surface = hit.surface; return hitRec;
  }

  // ---------------------------------------------------------------- reactions
  const SND = {}; for (const k in PROPS.sounds) { const [ev, gain, pitch] = PROPS.sounds[k]; SND[k] = { ev, o: { gain, pitch } }; }
  const sound = (k, p, gainMul = 1) => { if (!audio || !audio.play) return; const s = SND[k]; const g0 = s.o.gain; s.o.gain = g0 * gainMul; audio.play(s.ev, p.x, p.y, p.z, s.o); s.o.gain = g0; };
  const ST = IMPACT_TUNING.styles;
  function startFlicker(t) { if (!work) return; work.flickT = Math.max(work.flickT, t); }
  function hit(rec, dir, power = 1) {
    if (!rec || !rec.prop) return; const b = rec.prop, p = rec.point;
    if (b.kind === 'work') {
      const k = WK.shotKick * power; work.vz += dir.x * k; work.vx += -dir.z * k; startFlicker(WK.flickerTime[0] + Math.random() * (WK.flickerTime[1] - WK.flickerTime[0])); sound('workLight', p);
      if (fx && fx.glow && ST) fx.glow.cone(ST.spark, 5, p.x, p.y, p.z, -dir.x, -dir.y, -dir.z, 0.8, 1, 3, 4, 2.2, 0.8, 0.1);
      return;
    }
    if (b.kind === 'bottle') { // shatter
      b.alive = false; writeBody(b); sound('glassShatter', p, 0.7 + 0.5 * Math.min(power, 2));
      if (fx) {
        _c.setHex(b.color); const n = PROPS.shatterPieces[0] + Math.floor(Math.random() * (PROPS.shatterPieces[1] - PROPS.shatterPieces[0] + 1));
        if (fx.debris) for (let k = 0; k < n; k++) { const s = 1 + Math.random() * 2.2; fx.debris.spawn('glass', b.pos.x + (Math.random() - 0.5) * 0.04, b.pos.y + (Math.random() - 0.3) * b.half.y, b.pos.z + (Math.random() - 0.5) * 0.04, dir.x * s + (Math.random() - 0.5) * 1.6, 0.4 + Math.random() * 1.8, dir.z * s + (Math.random() - 0.5) * 1.6, 0.7 + Math.random() * 0.6, b.color); }
        if (fx.solid && ST) fx.solid.cone(ST.glint, PROPS.shatterGlints, p.x, p.y, p.z, dir.x, 0.4, dir.z, 1.1, 0.8, 2.6, 0.6 + _c.r, 0.6 + _c.g, 0.6 + _c.b, 0.2);
        if (fx.solid && ST) fx.solid.cone(ST.mist, 3, p.x, p.y, p.z, dir.x, 0.2, dir.z, 0.9, 0.3, 1.0, 0.5, 0.45, 0.32, 0.1); // whatever was in it
      }
      return;
    }
    // tumble: linear + angular impulse at the hit point
    const kind = b.kind === 'lantern' ? 'lantern' : b.surface, imp = (PROPS.impulse[kind] || 1) * power, sizeK = b.kind === 'box' ? 0.12 / Math.max(0.05, b.half.x * b.half.y * b.half.z * 8) : 1;
    const kv = imp * Math.min(1.6, sizeK);
    b.vel.x += dir.x * kv; b.vel.z += dir.z * kv; b.vel.y += Math.max(0, dir.y) * kv * 0.5 + (PROPS.hop[kind] || 0) * power * (0.6 + Math.random() * 0.6);
    _v.copy(p).sub(b.pos); _v2.copy(dir).multiplyScalar(kv); _v.cross(_v2); // r x J
    const spin = (PROPS.spin[kind] || 5) * power; b.ang.addScaledVector(_v, spin / Math.max(0.05, _v.length() || 1) * 0.25).add(_v2.set((Math.random() - 0.5) * spin * 0.3, (Math.random() - 0.5) * spin * 0.3, (Math.random() - 0.5) * spin * 0.3));
    b.awake = true; b.still = 0; b.ground = false;
    if (b.kind === 'can') { sound('canPing', p); if (fx && fx.glow && ST) fx.glow.cone(ST.spark, 4, p.x, p.y, p.z, -dir.x, 0.3, -dir.z, 0.9, 1, 3.5, 4, 2.4, 0.9, 0.1); }
    else if (b.kind === 'box') { sound('box', p); if (fx && fx.solid && ST) { fx.solid.cone(ST.dust, 3, p.x, p.y, p.z, -dir.x, 0.2, -dir.z, 0.8, 0.2, 0.7, 0.45, 0.36, 0.26, 0.1); fx.solid.cone(ST.fleck, 5, p.x, p.y, p.z, -dir.x, 0.3, -dir.z, 0.8, 0.8, 2.2, 0.5, 0.38, 0.24, 0.2); } }
    else if (b.kind === 'lantern') { sound('lantern', p); b.glow = 0.3; b.flick = 0.6; }
  }
  function boardHit(opening, strength = 1) {
    if (!work || !work.enabled) return; const o = typeof opening === 'number' ? ops[opening] : opening; if (o && o !== work.op && o.pos.distanceTo(work.anchor) > 3) return;
    const k = WK.boardKick * strength * (0.6 + Math.random() * 0.8), a = Math.random() * Math.PI * 2; work.vx += Math.cos(a) * k * 0.5 - (o ? o.n.z : 0) * k; work.vz += Math.sin(a) * k * 0.5 + (o ? o.n.x : 0) * k;
    if (strength > 0.5) startFlicker(WK.flickerTime[0] * strength);
  }

  // ---------------------------------------------------------------- per frame
  const G = PROPS.gravity;
  function extentY(b) { // half extent along world up
    if (b.shape === 'box') { _m.makeRotationFromQuaternion(b.quat); const e = _m.elements; return Math.abs(e[1]) * b.half.x + Math.abs(e[5]) * b.half.y + Math.abs(e[9]) * b.half.z; }
    _v.set(0, 1, 0).applyQuaternion(b.quat); const ay = Math.abs(_v.y); return ay * b.half.y + Math.sqrt(Math.max(0, 1 - ay * ay)) * b.half.x;
  }
  function settle(b, k) { // turn toward the nearest resting pose
    if (b.shape === 'box') {
      _m.makeRotationFromQuaternion(b.quat); const e = _m.elements; let best = 0, bv = -1; for (let a = 0; a < 3; a++) { const y = Math.abs(e[a * 4 + 1]); if (y > bv) { bv = y; best = a; } }
      _v.set(e[best * 4], e[best * 4 + 1], e[best * 4 + 2]); if (_v.y < 0) _v.negate(); _q2.setFromUnitVectors(_v, UP);
    } else {
      _v.set(0, 1, 0).applyQuaternion(b.quat); if (Math.abs(_v.y) > 0.72 && b.kind !== 'can' || Math.abs(_v.y) > 0.9) { _v2.set(0, Math.sign(_v.y) || 1, 0); } else { _v2.set(_v.x, 0, _v.z).normalize(); if (_v2.lengthSq() < 0.5) _v2.set(1, 0, 0); }
      _q2.setFromUnitVectors(_v, _v2);
    }
    _q.copy(_q2).multiply(b.quat); b.quat.slerp(_q, Math.min(1, k));
  }
  function stepBody(b, dt) {
    b.vel.y -= G * dt; b.pos.addScaledVector(b.vel, dt);
    const w = b.ang.length(); if (w > 1e-5) { _q.setFromAxisAngle(_v.copy(b.ang).divideScalar(w), w * dt); b.quat.premultiply(_q).normalize(); }
    const ey = extentY(b);
    if (b.pos.y - ey <= 0) {
      const vin = -b.vel.y; b.pos.y = ey;
      if (b.vel.y < 0) { b.vel.y = vin > 0.35 ? vin * PROPS.restitution : 0; if (vin > PROPS.clatterSpeed && b.lastClank <= 0) { sound(b.kind === 'can' || b.kind === 'lantern' ? 'canClatter' : b.kind === 'box' ? 'boxLand' : 'glassTink', b.pos, Math.min(1.5, vin / 2)); b.lastClank = 0.12; } }
      const f = Math.max(0, 1 - PROPS.friction * dt), sf = Math.max(0, 1 - PROPS.spinFriction * dt); b.vel.x *= f; b.vel.z *= f; b.ang.multiplyScalar(sf);
      b.ground = true; settle(b, PROPS.settleRate * dt * (1 + 2 / (1 + 4 * (Math.abs(b.vel.x) + Math.abs(b.vel.z) + w))));
      b.pos.y = extentY(b);
    } else b.ground = false;
    // room walls
    const r = Math.max(b.half.x, b.half.z, b.shape === 'cyl' ? b.half.y * 0.5 : 0);
    for (let i = 0; i < W.length; i++) { const wl = W[i], dx = b.pos.x - wl.cx, dz = b.pos.z - wl.cz, lat = dx * wl.nz - dz * wl.nx; if (Math.abs(lat) > wl.w / 2 + 0.2) continue; const d = dx * wl.nx + dz * wl.nz - r; if (d < 0 && d > -0.5) { b.pos.x -= wl.nx * d; b.pos.z -= wl.nz * d; const vn = b.vel.x * wl.nx + b.vel.z * wl.nz; if (vn < 0) { b.vel.x -= (1 + PROPS.wallBounce) * vn * wl.nx; b.vel.z -= (1 + PROPS.wallBounce) * vn * wl.nz; } } }
    b.lastClank -= dt;
    const sp = Math.abs(b.vel.x) + Math.abs(b.vel.y) + Math.abs(b.vel.z) + b.ang.length() * 0.2;
    if (b.ground && sp < PROPS.sleepSpeed) { b.still += dt; if (b.still > 0.35) { b.awake = false; b.vel.set(0, 0, 0); b.ang.set(0, 0, 0); settle(b, 1); b.pos.y = extentY(b); } } else b.still = 0;
  }
  let flickHold = 0;
  function update(dt) {
    if (dt <= 0) return; if (dt > 0.05) dt = 0.05;
    for (let i = 0; i < list.length; i++) { const b = list[i]; if (b.awake && b.alive && b.enabled && b.kind !== 'work') { stepBody(b, dt); if (b.kind !== 'lantern') writeBody(b); } }
    if (lantern) { if (lantern.flick > 0) { lantern.flick -= dt; lantern.glow = lantern.flick > 0 ? 0.25 + 0.75 * Math.random() * Math.random() : 1; } writeLantern(); }
    if (work && work.enabled) {
      const g = G / Math.max(0.2, work.cord + 0.1), c = WK.damping;
      work.vx += (-g * Math.sin(work.tx) - c * work.vx) * dt; work.vz += (-g * Math.sin(work.tz) - c * work.vz) * dt;
      work.tx = Math.max(-WK.maxAngle, Math.min(WK.maxAngle, work.tx + work.vx * dt)); work.tz = Math.max(-WK.maxAngle, Math.min(WK.maxAngle, work.tz + work.vz * dt));
      const speed = Math.abs(work.vx) + Math.abs(work.vz); if (speed > WK.flickerOn && work.flickT <= 0 && Math.random() < dt * 6) startFlicker(0.15 + Math.random() * 0.25);
      if (work.flickT > 0) {
        work.flickT -= dt; flickHold -= dt;
        if (work.flickT <= 0) { work.level = 1; if (onFlicker) onFlicker(1); }
        else if (flickHold <= 0) { flickHold = 0.03 + Math.random() * 0.07; work.level = Math.random() < 0.45 ? WK.flickerMin + Math.random() * 0.25 : 0.7 + Math.random() * 0.3; if (onFlicker) onFlicker(work.level); }
      }
      writeWork();
    }
  }
  /** Current swing amplitude of the work light (radians) and its angular speed: for tests / audio creak. */
  const swing = () => (work ? { angle: Math.hypot(work.tx, work.tz), speed: Math.hypot(work.vx, work.vz) } : { angle: 0, speed: 0 });
  function dispose() {
    scene.remove(group);
    for (const k in meshes) { meshes[k].geometry.dispose(); meshes[k].dispose(); }
    fixGeo.dispose(); glowGeo.dispose(); glassMat.dispose(); canMat.dispose(); boxMat.dispose(); boxTex.dispose(); fixMat.dispose(); glowMat.dispose();
  }
  return { group, raycast, hit, boardHit, update, clear, setQuality, dispose, swing, list, workLight: work, meshes: { ...meshes, fixtures, glow } };
}
