// Breach Night effects: small rigid debris (brass, shotgun hulls, magazines, splinters, plaster chips, glass shards).
//
// One InstancedMesh per shape (6 at most, a mesh with nothing alive is hidden), lit MeshStandardMaterial with instance
// colour. Each piece has gravity, floor bounce with restitution and friction, spin that bleeds off on every bounce, optional
// wall planes, and settles into a believable resting pose (casings on their side, mags on their flat) before it sleeps.
// Sleeping pieces cost nothing: only slots whose matrix changed this frame are uploaded. Rings per shape; the oldest piece
// is recycled when a shape is full. onBounce(kind, x, y, z, speed) fires on every audible floor hit.
import * as THREE from 'three';
import { addRange } from './particles.js?v=3';

export const DEBRIS_TUNING = {
  gravity: 9.8,
  floorY: 0,
  sleepSpeed: 0.05,        // m/s below which a settled piece stops
  bounceMin: 0.45,         // m/s vertical impact speed below which a piece stops bouncing and settles
  soundMin: 0.35,          // m/s impact speed below which onBounce is not called
  settleTime: 0.18,        // seconds to rotate into the resting pose
  maxPlanes: 8,            // wall planes pieces bounce off
  wallRestitution: 0.35,
  fadeTime: 0.6,           // seconds a piece takes to shrink away at the end of its life
  // per shape: max instances (allocated), share of quality.casings (cap = round(casings * share)), lit material
  shapes: {
    casing:   { max: 72, share: 1.0,  min: 6, color: 0xffffff, roughness: 0.32, metalness: 1.0 },
    hull:     { max: 24, share: 0.35, min: 4, color: 0xffffff, roughness: 0.55, metalness: 0.15 },
    mag:      { max: 10, share: 0.15, min: 3, color: 0xffffff, roughness: 0.5, metalness: 0.55 },
    splinter: { max: 64, share: 0.9,  min: 6, color: 0xffffff, roughness: 0.9, metalness: 0 },
    chip:     { max: 64, share: 0.9,  min: 6, color: 0xffffff, roughness: 0.95, metalness: 0 },
    shard:    { max: 48, share: 0.6,  min: 4, color: 0xffffff, roughness: 0.06, metalness: 0.3 },
  },
};
// kind -> shape, size (x = width, y = length, z = depth, metres), colour, life, restitution, friction, spin (rad/s), resting pose
// rest: 'side' = long axis (local Y) horizontal; 'flat' = local Y up (thin pieces); 'edge' = local X up (mags)
export const DEBRIS_KINDS = {
  pistolBrass: { shape: 'casing', size: [0.0099, 0.019, 0.0099], color: 0xc9953f, life: 14, rest: 'side', bounce: 0.42, friction: 0.55, spin: 28, sizeVar: 0 },
  rifleBrass:  { shape: 'casing', size: [0.0096, 0.045, 0.0096], color: 0xc08a36, life: 14, rest: 'side', bounce: 0.38, friction: 0.55, spin: 22, sizeVar: 0 },
  shotgunHull: { shape: 'hull', size: [0.0205, 0.065, 0.0205], color: 0xffffff, life: 14, rest: 'side', bounce: 0.3, friction: 0.6, spin: 16, sizeVar: 0 },
  magazine:    { shape: 'mag', size: [0.024, 0.12, 0.06], color: 0x2a2c30, life: 10, rest: 'edge', bounce: 0.2, friction: 0.75, spin: 6, sizeVar: 0 },
  energyCell:  { shape: 'mag', size: [0.03, 0.08, 0.05], color: 0x3b4e66, life: 10, rest: 'edge', bounce: 0.2, friction: 0.75, spin: 6, sizeVar: 0 },
  splinter:    { shape: 'splinter', size: [0.006, 0.06, 0.003], color: 0xb98a55, life: 8, rest: 'flat', bounce: 0.25, friction: 0.8, spin: 30, sizeVar: 0.5 },
  plank:       { shape: 'splinter', size: [0.09, 0.22, 0.02], color: 0x7a5632, life: 9, rest: 'flat', bounce: 0.2, friction: 0.85, spin: 9, sizeVar: 0.35 },
  plaster:     { shape: 'chip', size: [0.014, 0.006, 0.012], color: 0xd8d2c6, life: 7, rest: 'flat', bounce: 0.18, friction: 0.85, spin: 25, sizeVar: 0.6 },
  concrete:    { shape: 'chip', size: [0.012, 0.007, 0.011], color: 0x8d8a84, life: 7, rest: 'flat', bounce: 0.22, friction: 0.85, spin: 25, sizeVar: 0.6 },
  glass:       { shape: 'shard', size: [0.014, 0.0025, 0.02], color: 0x9fb4ba, life: 8, rest: 'flat', bounce: 0.15, friction: 0.7, spin: 22, sizeVar: 0.6 },
};

// ---------------------------------------------------------------------------------------------------------- geometry
function colorize(geo, fn) { const p = geo.attributes.position, c = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { const v = fn(p.getX(i), p.getY(i), p.getZ(i)); c[i * 3] = v[0]; c[i * 3 + 1] = v[1]; c[i * 3 + 2] = v[2]; } geo.setAttribute('color', new THREE.BufferAttribute(c, 3)); return geo; }
function shapeGeometry(name) { // unit sized: x, y, z in -0.5..0.5 (y = length)
  if (name === 'casing') { // straight case, extractor groove, open mouth
    const P = [[0, -0.5], [0.46, -0.5], [0.48, -0.47], [0.48, -0.42], [0.41, -0.39], [0.41, -0.34], [0.5, -0.31], [0.5, 0.5], [0.42, 0.5], [0.42, 0.35]].map(([x, y]) => new THREE.Vector2(x, y));
    return colorize(new THREE.LatheGeometry(P, 10), (x, y) => (y > 0.49 ? [0.6, 0.6, 0.6] : y < -0.45 ? [0.85, 0.85, 0.85] : [1, 1, 1]));
  }
  if (name === 'hull') { // red plastic hull on a brass head
    const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 4, false); g.translate(0, 0, 0);
    const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) < -0.2) p.setX(i, p.getX(i) * 1.03), p.setZ(i, p.getZ(i) * 1.03);
    g.computeVertexNormals();
    return colorize(g, (x, y) => (y < -0.2 ? [0.78, 0.55, 0.22] : y > 0.49 ? [0.35, 0.03, 0.03] : [0.55, 0.05, 0.04]));
  }
  if (name === 'mag') { // box, darker feed lips
    const g = new THREE.BoxGeometry(1, 1, 1, 1, 3, 1).toNonIndexed(); g.computeVertexNormals();
    return colorize(g, (x, y) => (y > 0.49 ? [0.75, 0.75, 0.75] : [1, 1, 1]));
  }
  if (name === 'splinter') { // bevelled stick, pale fresh ends
    const g = new THREE.BoxGeometry(1, 1, 1, 1, 2, 1); const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (Math.abs(y) > 0.49) { p.setX(i, p.getX(i) * 0.4); p.setZ(i, p.getZ(i) * 0.6); } }
    g.computeVertexNormals(); return colorize(g.toNonIndexed(), (x, y) => (Math.abs(y) > 0.45 ? [1.35, 1.25, 1.1] : [1, 1, 1]));
  }
  if (name === 'chip') { // flat irregular lump
    const g = new THREE.IcosahedronGeometry(0.5, 0), p = g.attributes.position; // already non-indexed
    for (let i = 0; i < p.count; i++) { const k = 0.75 + 0.5 * ((Math.round(p.getX(i) * 40) * 7 + Math.round(p.getY(i) * 40) * 13 + Math.round(p.getZ(i) * 40) * 29) % 10) / 10; p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k); }
    g.computeVertexNormals(); return colorize(g, (x, y) => (y > 0.2 ? [1.1, 1.1, 1.1] : [0.85, 0.85, 0.85]));
  }
  // shard: thin triangular plate in xz, thickness along y
  const g = new THREE.CylinderGeometry(0.58, 0.58, 1, 3, 1).toNonIndexed(); g.computeVertexNormals();
  return colorize(g, () => [1, 1, 1]);
}

// ---------------------------------------------------------------------------------------------------------- pool
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qr = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color(), _e = new THREE.Euler();
const _ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const REST = { side: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2), flat: new THREE.Quaternion(), edge: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2) };
const KIND_LIST = Object.keys(DEBRIS_KINDS);

class Shape {
  constructor(scene, name, S) {
    const n = this.max = S.max; this.name = name; this.S = S; this.cap = n; this.head = 0;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.quat = new Float32Array(n * 4); this.ang = new Float32Array(n * 3); this.scale = new Float32Array(n * 3);
    this.rest = new Float32Array(n * 4); this.life = new Float32Array(n); this.age = new Float32Array(n); this.state = new Uint8Array(n); // 0 dead 1 flying 2 settling 3 asleep
    this.kind = new Uint8Array(n); this.restH = new Float32Array(n); this.settle = new Float32Array(n);
    const mat = this.material = new THREE.MeshStandardMaterial({ color: S.color, roughness: S.roughness, metalness: S.metalness, vertexColors: true });
    const mesh = this.mesh = new THREE.InstancedMesh(shapeGeometry(name), mat, n);
    mesh.name = 'fx-debris-' + name; mesh.frustumCulled = false; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < n; i++) { mesh.setMatrixAt(i, _ZERO); mesh.setColorAt(i, _c.setRGB(1, 1, 1)); }
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage); mesh.visible = false; mesh.count = n;
    this.live = 0; this.dMin = 1e9; this.dMax = -1; this.cMin = 1e9; this.cMax = -1;
    scene.add(mesh);
  }
  dirty(i) { if (i < this.dMin) this.dMin = i; if (i > this.dMax) this.dMax = i; }
}

export class DebrisPool {
  constructor(scene) {
    this.shapes = {}; this.shapeList = [];
    for (const k in DEBRIS_TUNING.shapes) { const s = new Shape(scene, k, DEBRIS_TUNING.shapes[k]); this.shapes[k] = s; this.shapeList.push(s); }
    this.floorY = DEBRIS_TUNING.floorY;
    /** onBounce(kind, x, y, z, speed): kind is a DEBRIS_KINDS key. */
    this.onBounce = null;
    this.planes = new Float32Array(DEBRIS_TUNING.maxPlanes * 4); this.planeCount = 0;
  }
  /** Walls to bounce off: n planes as (nx, ny, nz, d) with the inside where nx*x + ny*y + nz*z + d > 0. */
  setPlanes(arr, n) { n = Math.min(n, DEBRIS_TUNING.maxPlanes); for (let i = 0; i < n * 4; i++) this.planes[i] = arr[i]; this.planeCount = n; }
  /** Throw one piece. kind: DEBRIS_KINDS key. Velocity in m/s. scale multiplies the kind's size. color: hex or -1 = the kind's. */
  spawn(kind, px, py, pz, vx, vy, vz, scale = 1, color = -1) {
    const K = DEBRIS_KINDS[kind]; if (!K) return -1;
    const S = this.shapes[K.shape], cap = S.cap, i = S.head; S.head = i + 1 >= cap ? 0 : i + 1;
    const j = i * 3, q = i * 4, sv = scale * (1 + (Math.random() * 2 - 1) * K.sizeVar);
    S.pos[j] = px; S.pos[j + 1] = py; S.pos[j + 2] = pz; S.vel[j] = vx; S.vel[j + 1] = vy; S.vel[j + 2] = vz;
    S.scale[j] = K.size[0] * sv * (K.sizeVar ? 0.7 + Math.random() * 0.6 : 1); S.scale[j + 1] = K.size[1] * sv; S.scale[j + 2] = K.size[2] * sv * (K.sizeVar ? 0.7 + Math.random() * 0.6 : 1);
    _q.setFromEuler(_e.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28)); S.quat[q] = _q.x; S.quat[q + 1] = _q.y; S.quat[q + 2] = _q.z; S.quat[q + 3] = _q.w;
    const w = K.spin; S.ang[j] = (Math.random() * 2 - 1) * w; S.ang[j + 1] = (Math.random() * 2 - 1) * w; S.ang[j + 2] = (Math.random() * 2 - 1) * w;
    S.life[i] = K.life * (0.85 + Math.random() * 0.3); S.age[i] = 0; S.state[i] = 1; S.kind[i] = KIND_LIST.indexOf(kind);
    S.restH[i] = (K.rest === 'side' ? S.scale[j] : K.rest === 'edge' ? S.scale[j] : S.scale[j + 1]) * 0.5 + 0.0005;
    _c.set(color >= 0 ? color : K.color); const v = 0.9 + Math.random() * 0.2; S.mesh.setColorAt(i, _c.multiplyScalar(v));
    if (i < S.cMin) S.cMin = i; if (i > S.cMax) S.cMax = i;
    S.dirty(i); S.mesh.visible = true;
    return i;
  }
  /** Old Debris.spawn(pos, vel, sx, sy, sz, color) shape. */
  spawnV(kind, p, v, scale = 1, color = -1) { return this.spawn(kind, p.x, p.y, p.z, v.x, v.y, v.z, scale, color); }

  update(dt) {
    const T = DEBRIS_TUNING, g = T.gravity, fy = this.floorY, P = this.planes, np = this.planeCount;
    for (let si = 0; si < this.shapeList.length; si++) {
      const S = this.shapeList[si], pos = S.pos, vel = S.vel, qa = S.quat, ang = S.ang, st = S.state; let live = 0;
      for (let i = 0, cap = S.cap; i < cap; i++) {
        const s = st[i]; if (s === 0) continue;
        S.age[i] += dt; const left = S.life[i] - S.age[i];
        if (left <= 0) { st[i] = 0; S.mesh.setMatrixAt(i, _ZERO); S.dirty(i); continue; }
        live++;
        if (s === 3 && left > T.fadeTime) continue;                    // asleep: nothing to do, nothing to upload
        const j = i * 3, q = i * 4, K = DEBRIS_KINDS[KIND_LIST[S.kind[i]]];
        _q.set(qa[q], qa[q + 1], qa[q + 2], qa[q + 3]);
        if (s === 1) {
          vel[j + 1] -= g * dt;
          pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
          // integrate spin: q += 0.5 * (0, w) * q * dt
          const wx = ang[j], wy = ang[j + 1], wz = ang[j + 2], h = 0.5 * dt;
          _q.set(_q.x + h * (wx * _q.w + wy * _q.z - wz * _q.y), _q.y + h * (wy * _q.w + wz * _q.x - wx * _q.z), _q.z + h * (wz * _q.w + wx * _q.y - wy * _q.x), _q.w - h * (wx * _q.x + wy * _q.y + wz * _q.z)).normalize();
          for (let k = 0; k < np; k++) { // walls
            const o = k * 4, nx = P[o], ny = P[o + 1], nz = P[o + 2], d = nx * pos[j] + ny * pos[j + 1] + nz * pos[j + 2] + P[o + 3], vn = nx * vel[j] + ny * vel[j + 1] + nz * vel[j + 2];
            if (d < S.restH[i] && vn < 0) {
              const r = (1 + T.wallRestitution) * vn; vel[j] -= r * nx; vel[j + 1] -= r * ny; vel[j + 2] -= r * nz;
              pos[j] += (S.restH[i] - d) * nx; pos[j + 1] += (S.restH[i] - d) * ny; pos[j + 2] += (S.restH[i] - d) * nz;
              if (this.onBounce !== null && -vn > T.soundMin) this.onBounce(KIND_LIST[S.kind[i]], pos[j], pos[j + 1], pos[j + 2], -vn);
            }
          }
          const rh = S.restH[i], lowest = fy + rh;
          if (pos[j + 1] < lowest && vel[j + 1] < 0) {
            const vy = -vel[j + 1]; pos[j + 1] = lowest;
            if (this.onBounce !== null && vy > T.soundMin) this.onBounce(KIND_LIST[S.kind[i]], pos[j], pos[j + 1], pos[j + 2], vy);
            if (vy > T.bounceMin) {
              vel[j + 1] = vy * K.bounce * (0.8 + Math.random() * 0.4); vel[j] *= 1 - K.friction * 0.5; vel[j + 2] *= 1 - K.friction * 0.5;
              ang[j] = ang[j] * 0.5 + (Math.random() - 0.5) * vy * 8; ang[j + 1] *= 0.6; ang[j + 2] = ang[j + 2] * 0.5 + (Math.random() - 0.5) * vy * 8;
            } else { // settle: pick the resting pose with the current heading
              vel[j + 1] = 0; st[i] = 2; S.settle[i] = 0;
              _e.setFromQuaternion(_q, 'YXZ'); _qr.setFromAxisAngle(_s.set(0, 1, 0), _e.y).multiply(REST[K.rest]);
              S.rest[q] = _qr.x; S.rest[q + 1] = _qr.y; S.rest[q + 2] = _qr.z; S.rest[q + 3] = _qr.w;
            }
          }
        } else if (s === 2) { // sliding into the rest pose, friction on the floor
          const f = Math.max(0, 1 - K.friction * 6 * dt); vel[j] *= f; vel[j + 2] *= f;
          pos[j] += vel[j] * dt; pos[j + 2] += vel[j + 2] * dt; pos[j + 1] = fy + S.restH[i];
          S.settle[i] += dt / T.settleTime; _qr.set(S.rest[q], S.rest[q + 1], S.rest[q + 2], S.rest[q + 3]); _q.slerp(_qr, Math.min(1, S.settle[i]));
          if (S.settle[i] >= 1 && vel[j] * vel[j] + vel[j + 2] * vel[j + 2] < T.sleepSpeed * T.sleepSpeed) st[i] = 3;
        }
        qa[q] = _q.x; qa[q + 1] = _q.y; qa[q + 2] = _q.z; qa[q + 3] = _q.w;
        const k = left < T.fadeTime ? left / T.fadeTime : 1;
        if (k < 1 && s === 3) pos[j + 1] = fy + S.restH[i] * k;
        _m.compose(_p.set(pos[j], pos[j + 1], pos[j + 2]), _q, _s.set(S.scale[j] * k, S.scale[j + 1] * k, S.scale[j + 2] * k));
        S.mesh.setMatrixAt(i, _m); S.dirty(i);
      }
      S.live = live;
      const im = S.mesh.instanceMatrix;
      if (S.dMax >= 0) { addRange(im, S.dMin * 16, (S.dMax - S.dMin + 1) * 16, S.max * 16); im.needsUpdate = true; S.dMin = 1e9; S.dMax = -1; }
      if (S.cMax >= 0) { const ic = S.mesh.instanceColor; addRange(ic, S.cMin * 3, (S.cMax - S.cMin + 1) * 3, S.max * 3); ic.needsUpdate = true; S.cMin = 1e9; S.cMax = -1; }
      S.mesh.visible = live > 0;
    }
  }
  get live() { let n = 0; for (const S of this.shapeList) n += S.live; return n; }
  clear() { for (const S of this.shapeList) { S.state.fill(0); for (let i = 0; i < S.max; i++) S.mesh.setMatrixAt(i, _ZERO); S.dMin = 0; S.dMax = S.max - 1; S.head = 0; S.live = 0; S.mesh.visible = false; } }
  /** q = ctx.quality: casings sets every shape's cap (shape.share of it). Shrinking removes the pieces that no longer fit. */
  setQuality(q) {
    const base = q && q.casings !== undefined ? q.casings : 48;
    for (const S of this.shapeList) {
      const cap = Math.max(S.S.min, Math.min(S.max, Math.round(base * S.S.share)));
      if (cap < S.cap) { for (let i = cap; i < S.cap; i++) { S.state[i] = 0; S.mesh.setMatrixAt(i, _ZERO); S.dirty(i); } if (S.head >= cap) S.head = 0; }
      S.cap = cap; S.mesh.count = cap;
    }
  }
  get caps() { const o = {}; for (const S of this.shapeList) o[S.name] = S.cap; return o; }
  dispose() { for (const S of this.shapeList) { if (S.mesh.parent) S.mesh.parent.remove(S.mesh); S.mesh.geometry.dispose(); S.material.dispose(); S.mesh.dispose(); } }
}
