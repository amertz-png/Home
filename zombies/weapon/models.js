// Procedural gun models with moving parts for Breach Night (realism overhaul).
//
// Every gun is built from bevelled extrusions, lathes and tubes (no asset files), merged per material into ONE skinned mesh
// per material: the moving parts are bones of a shared skeleton, so a held gun costs one draw call per material (at most 6:
// metal, steel, poly, grip|wood, brass, glow) however many parts move. Surfaces use the triplanar PBR sets from
// render/materials.js with baked edge wear; the overclock tiers change uniforms only (same programs, same topology).
//
// Gun space (see data/gunModels.js): +X right, +Y up, barrel along -Z, origin at the top of the pistol grip.
//
// API
//   buildGun(weaponId, tier = 0, { samples } = {}) -> THREE.Group
//       userData = {
//         weaponId, tier,
//         parts:    { name: THREE.Bone }       moving parts with correct pivots (bone origin = pivot). Names used:
//                   slide charge bolt mag trigger hammer selector port crane cylinder pump barrels latch spin cell vent vent2
//                   trip limbL limbR string emitter (each gun has the subset that exists on it; 'body' is the static root)
//         anchors:  { muzzle, eject, gripMain, gripSupport, magwell, slideGrab, boltGrab, stockEnd, sightRear, sightFront,
//                     lightMount, bladeBase, bladeTip }   Object3D (rides its part where it should) or null
//         spareSeat: Object3D | null   where buildSpareMag()'s origin sits when the spare is fully seated (rides the
//                   cylinder / barrels / body as appropriate); the magwell anchor marks the opening where insertion starts
//         triangles, drawCalls, materials: [keys],
//         rig: internal (driven by applyPartState)
//       }
//   applyPartState(gun, state)          allocation-free. state = { slide 0..1 (back), slideLocked, mag 0..1 (out), magVisible,
//       trigger 0..1, hammer 0..1 (cocked), selector (0,1,2 steps), portCover 0..1, cylinderOpen 0..1, cylinderSpin (rad),
//       pump 0..1 (back), breakOpen 0..1, bolt 0..1 (back; crossbow: 0 drawn, 1 released), spin (rad), cell 0..1 (out),
//       vent 0..1, heat 0..1 (barrel glow), glow 0..1, charge 0..1, time (s, drives the overclock pulse) }.
//       Missing keys read as 0 (magVisible as true). Part travel / axes / follow rules: PART_MOTION + per-gun motion in data.
//   setGunTier(gun, tier)               0, 1 or 2: switches the overclock finish (uniforms only).
//   buildSpareMag(weaponId) -> Group | null   the magazine / speedloader / shell / cell / bolt the reload hand carries, in gun
//       orientation with its origin at the seated position (copy gun.userData.spareSeat's world transform to seat it);
//       userData = { weaponId, part, triangles, drawCalls }.
//   buildDisplayGun(weaponId) -> Mesh   baked rest pose, ONE draw call (vertex colours + per-vertex metalness/roughness/emissive,
//       one material shared by every display gun). Gun space, real size: place it on the rack yourself.
//   displayGeometry(weaponId, lod) -> BufferGeometry   the baked display geometry (lod: the cheap rack LOD, ~600 triangles)
//   rackMaterial()                      a display material with a per-rack sway + hide in the vertex shader (room/racks.js)
//   disposeGun(gun, { geometry = false } = {})   frees the gun's materials and bone texture (geometry is cached per weapon id
//       and shared by every build; pass geometry: true to free that too).
//   setGunQuality(q)                    q.name === 'low' -> 1 triplanar sample (affects guns built afterwards).
//   loadGunGlb(weaponId, url, opts?) -> Promise<Group>   maps a glTF onto the same parts/anchors/applyPartState API (see below).
//   gunStats(weaponId) -> { triangles, drawCalls, materials, parts, spareTriangles, displayTriangles, displayLodTriangles }
//   GUN_IDS                             the 21 weapon ids that have recipes.
//   gunPieces(weaponId, lod)            debug: triangles per recipe piece, heaviest first (for keeping inside the budget).
//
// Rules kept: no per-frame allocation in applyPartState; opaque surfaces only (glow parts are opaque unlit colour, alpha 1);
// no lights; no THREE.AdditiveBlending; tunables in data/gunModels.js.
import * as THREE from 'three';
import { materials, triplanar } from '../render/materials.js?v=3';
import { GUN_MODELS, GUN_COMMON, PART_MOTION } from '../data/gunModels.js?v=3';

const PI = Math.PI, TAU = PI * 2;

// ======================================================================================================== geometry kit
const M_SIDE = new THREE.Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1);  // shape (u, v), extrusion s -> (x = s, y = v, z = -u)
const M_PLAN = new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1); // shape (u, -x), extrusion s -> y
const M_MIRROR = new THREE.Matrix4().makeScale(-1, 1, 1);

function outline(path, pts) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i], r = p[2] || 0;
    if (!r) { if (i) path.lineTo(p[0], p[1]); else path.moveTo(p[0], p[1]); continue; }
    const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
    const ax = a[0] - p[0], ay = a[1] - p[1], bx = b[0] - p[0], by = b[1] - p[1], la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const rr = Math.min(r, la * 0.5, lb * 0.5);
    const x1 = p[0] + (ax / la) * rr, y1 = p[1] + (ay / la) * rr, x2 = p[0] + (bx / lb) * rr, y2 = p[1] + (by / lb) * rr;
    if (i) path.lineTo(x1, y1); else path.moveTo(x1, y1);
    path.quadraticCurveTo(p[0], p[1], x2, y2);
  }
  return path;
}
function makeShape(pts, holes) {
  const s = outline(new THREE.Shape(), pts);
  if (holes) for (const h of holes) s.holes.push(outline(new THREE.Path(), h));
  return s;
}
function flipWinding(geo) {
  for (const name in geo.attributes) {
    const a = geo.attributes[name], s = a.itemSize, arr = a.array;
    for (let t = 0; t < a.count; t += 3) for (let k = 0; k < s; k++) { const i1 = (t + 1) * s + k, i2 = (t + 2) * s + k, tmp = arr[i1]; arr[i1] = arr[i2]; arr[i2] = tmp; }
  }
}
function applyTf(geo, m) { geo.applyMatrix4(m); if (m.determinant() < 0) flipWinding(geo); return geo; }
function rotZ(a, cx, cy) { return new THREE.Matrix4().makeTranslation(cx, cy, 0).multiply(new THREE.Matrix4().makeRotationZ(a)).multiply(new THREE.Matrix4().makeTranslation(-cx, -cy, 0)); }

// Non-indexed position-only geometry -> drop zero-area triangles, then normals that are smooth across faces closer than the
// crease angle and hard across sharper edges (welded at 10 micrometres; BufferGeometryUtils.toCreasedNormals welds at 1 cm).
function cleanAndCrease(geo, creaseDeg) {
  let g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
  const src = g.attributes.position.array, keep = [], n = src.length / 9;
  const fn = [];
  for (let f = 0; f < n; f++) {
    const o = f * 9, ax = src[o + 3] - src[o], ay = src[o + 4] - src[o + 1], az = src[o + 5] - src[o + 2], bx = src[o + 6] - src[o], by = src[o + 7] - src[o + 1], bz = src[o + 8] - src[o + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx, l = Math.hypot(cx, cy, cz);
    if (l < 1e-11) continue;
    keep.push(f); fn.push(cx / l, cy / l, cz / l);
  }
  const m = keep.length, pos = new Float32Array(m * 9), nor = new Float32Array(m * 9), map = new Map(), keys = new Array(m * 3);
  for (let i = 0; i < m; i++) {
    pos.set(src.subarray(keep[i] * 9, keep[i] * 9 + 9), i * 9);
    for (let v = 0; v < 3; v++) {
      const o = i * 9 + v * 3, key = `${Math.round(pos[o] * 1e5)},${Math.round(pos[o + 1] * 1e5)},${Math.round(pos[o + 2] * 1e5)}`;
      keys[i * 3 + v] = key; let l = map.get(key); if (!l) { l = []; map.set(key, l); } l.push(i);
    }
  }
  const cd = Math.cos((creaseDeg * PI) / 180);
  for (let i = 0; i < m; i++) {
    const nx = fn[i * 3], ny = fn[i * 3 + 1], nz = fn[i * 3 + 2];
    for (let v = 0; v < 3; v++) {
      let sx = 0, sy = 0, sz = 0;
      for (const j of map.get(keys[i * 3 + v])) { const jx = fn[j * 3], jy = fn[j * 3 + 1], jz = fn[j * 3 + 2]; if (nx * jx + ny * jy + nz * jz >= cd) { sx += jx; sy += jy; sz += jz; } }
      const l = Math.hypot(sx, sy, sz) || 1, o = i * 9 + v * 3; nor[o] = sx / l; nor[o + 1] = sy / l; nor[o + 2] = sz / l;
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}

// Edge wear per face from the primitive's axis (extrusion direction or lathe axis): caps (normal along the axis) and walls
// (normal across it) stay clean, chamfers and bevels (in between) wear: w = sqrt(1 - |2 c^2 - 1|), c = |normal . axis|.
// Constant per face, so wear never bleeds across a large cap the way vertex-interpolated sharpness does. 'flat' pieces
// (tiny raw boxes) get a constant level instead.
const AX_X = new THREE.Vector3(1, 0, 0), AX_Y = new THREE.Vector3(0, 1, 0), AX_Z = new THREE.Vector3(0, 0, 1);
function axisWear(geo, axis, level, flat) {
  const P = geo.attributes.position.array, n = P.length / 9, wear = new Float32Array(n * 3);
  for (let f = 0; f < n; f++) {
    let w = 0;
    if (axis) {
      const o = f * 9, ax = P[o + 3] - P[o], ay = P[o + 4] - P[o + 1], az = P[o + 5] - P[o + 2], bx = P[o + 6] - P[o], by = P[o + 7] - P[o + 1], bz = P[o + 8] - P[o + 2];
      const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx, l = Math.hypot(cx, cy, cz) || 1, c = Math.abs((cx * axis.x + cy * axis.y + cz * axis.z) / l);
      w = Math.sqrt(Math.max(0, 1 - Math.abs(2 * c * c - 1))) * level;
    } else w = flat * level;
    wear[f * 3] = wear[f * 3 + 1] = wear[f * 3 + 2] = w;
  }
  geo.setAttribute('wear', new THREE.BufferAttribute(wear, 1));
}

// ----------------------------------------------------------------------------------------------------- recipe builder
// Recipes call primitives in side-profile coordinates: u = metres forward (z = -u), v = metres up, x = metres right.
// Every primitive takes an options object o: { m material key, c colour, p part, x, bv bevel, bs bevel segments, cs curve
// segments, tf Matrix4 applied after placement, both (add an X-mirrored copy), mp (part of the mirrored copy), wear (edge wear
// gain), heat (number, or [u0, u1] ramp: 0 at u0 -> 1 at u1), ch (glow channel 0 glow, 1 charge, 2 heat, 3 always on),
// blend { a, b, p0, p1 } (skin between two parts along p0 -> p1, gun space) }.
class Builder {
  constructor(id, lod = false) {
    this.id = id; this.pieces = []; this.parts = { body: { parent: null, pivot: [0, 0, 0] } }; this.order = ['body'];
    this.cur = { m: 'metal', c: 0xffffff, p: 'body' };
    this.lod = lod ? GUN_COMMON.displayLod : null; // cheap display LOD: coarser primitives, small pieces dropped
  }
  _pts(pts) { // LOD: outlines with many points (circles, fluted cylinders) thinned to outlinePts
    const L = this.lod; if (!L || pts.length <= L.outlinePts) return pts;
    const out = [], n = L.outlinePts; for (let i = 0; i < n; i++) out.push(pts[Math.floor((i * pts.length) / n)]); return out;
  }
  _holes(h) { return h && this.lod ? (h.length > 1 ? null : h.map((x) => this._pts(x))) : h; } // LOD: a plate with several holes (barrel clamps, vents) goes solid
  _ext(o, bv) { // ExtrudeGeometry options (LOD: no bevel, one segment per rounded corner)
    const L = this.lod;
    return L ? { bevelEnabled: false, curveSegments: 1, steps: 1 } : { bevelEnabled: bv > 0, bevelThickness: bv, bevelSize: bv, bevelOffset: -bv, bevelSegments: o.bs || 1, curveSegments: o.cs || 2, steps: 1 };
  }
  part(name, parent, pivot) { this.parts[name] = { parent: parent || 'body', pivot }; this.order.push(name); return this; }
  use(m, c, p) { this.cur.m = m; if (c != null) this.cur.c = c; if (p) this.cur.p = p; return this; }
  add(geo, o = {}, axis) {
    if (o.tf) applyTf(geo, o.tf);
    if (this.lod) { // LOD: small details are not worth their triangles at rack distance
      geo.computeBoundingBox(); const b = geo.boundingBox, sz = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
      if (sz < (axis === 'flat' ? this.lod.rboxMin : this.lod.minSize)) { geo.dispose(); return this; }
    }
    const g = cleanAndCrease(geo, GUN_COMMON.crease), m = o.m || this.cur.m;
    let ax = null;
    if (axis && axis.isVector3) { ax = axis.clone(); if (o.tf) ax.applyMatrix3(new THREE.Matrix3().setFromMatrix4(o.tf)).normalize(); }
    axisWear(g, ax, (GUN_COMMON.edgeWear[m] || 0) * (o.wear != null ? o.wear : 1), axis === 'flat' ? GUN_COMMON.flatWear : 0);
    const piece = { geo: g, m, c: o.c != null ? o.c : this.cur.c, p: o.p || this.cur.p, heat: o.heat || 0, ch: o.ch || 0, blend: o.blend || null };
    this.pieces.push(piece);
    if (o.both) {
      const g2 = applyTf(g.clone(), M_MIRROR);
      const b = o.blend ? { a: o.mblend ? o.mblend.a : o.blend.a, b: o.blend.b, p0: [-o.blend.p0[0], o.blend.p0[1], o.blend.p0[2]], p1: [-o.blend.p1[0], o.blend.p1[1], o.blend.p1[2]] } : null;
      if (b && o.mp) b.a = o.mp;
      this.pieces.push({ ...piece, geo: g2, p: o.mp || piece.p, blend: b });
    }
    return this;
  }
  /** side profile pts [[u, v, cornerRadius?]...] extruded across X (thickness w, centred on o.x) */
  side(pts, w, o = {}) {
    const bv = o.bv != null ? o.bv : Math.min(0.0015, w * 0.22), depth = Math.max(2e-5, w - 2 * bv);
    const geo = new THREE.ExtrudeGeometry(makeShape(this._pts(pts), this._holes(o.holes)), { depth: this.lod ? w : depth, ...this._ext(o, bv) });
    geo.applyMatrix4(M_SIDE); if (this.lod) geo.translate(-bv, 0, 0); geo.translate((o.x || 0) - depth / 2, 0, 0);
    return this.add(geo, o, AX_X);
  }
  /** front section pts [[x, y, r?]...] (+ o.y) extruded along the barrel from u0 to u1 */
  sect(pts, u0, u1, o = {}) {
    const len = u1 - u0, bv = o.bv != null ? o.bv : Math.min(0.0012, len * 0.2), depth = Math.max(2e-5, len - 2 * bv);
    const geo = new THREE.ExtrudeGeometry(makeShape(this._pts(pts), this._holes(o.holes)), { depth: this.lod ? len : depth, ...this._ext(o, bv) });
    geo.translate(0, o.y || 0, -u1 + (this.lod ? 0 : bv));
    return this.add(geo, o, AX_Z);
  }
  /** top view pts [[u, x, r?]...] extruded vertically from y0 to y1 */
  plan(pts, y0, y1, o = {}) {
    const h = y1 - y0, bv = o.bv != null ? o.bv : Math.min(0.0012, h * 0.22), depth = Math.max(2e-5, h - 2 * bv);
    const flip = pts.map(([u, x, r]) => [u, -x, r]), holes = o.holes ? o.holes.map((hl) => hl.map(([u, x, r]) => [u, -x, r])) : null;
    const geo = new THREE.ExtrudeGeometry(makeShape(this._pts(flip), this._holes(holes)), { depth: this.lod ? h : depth, ...this._ext(o, bv) });
    geo.applyMatrix4(M_PLAN); geo.translate(0, y0 + (this.lod ? 0 : bv), 0);
    return this.add(geo, o, AX_Y);
  }
  /** surface of revolution: prof [[h, r]...] where h runs along the axis. o.axis 'z' (h = u, o.at = [x, v]),
   *  'x' (h = x, o.at = [u, v]) or 'y' (h = v, o.at = [u, x]). o.seg radial segments, o.phi start angle. */
  lathe(prof, o = {}) {
    const seg = this.lod ? Math.max(this.lod.latheMin, Math.round((o.seg || 10) * this.lod.latheSeg)) : o.seg || 10;
    if (this.lod && prof.length > this.lod.latheProfile) { // thin the profile: ends kept, evenly spaced points between
      const n = this.lod.latheProfile, src = prof; prof = [];
      for (let i = 0; i < n; i++) prof.push(src[Math.round((i * (src.length - 1)) / (n - 1))]);
    }
    const geo = new THREE.LatheGeometry(prof.map(([h, r]) => new THREE.Vector2(Math.max(0, r), h)), seg, o.phi || 0, TAU);
    const at = o.at || [0, 0], ax = o.axis || 'z';
    if (ax === 'z') { geo.rotateX(-PI / 2); geo.translate(at[0], at[1], 0); }
    else if (ax === 'x') { geo.rotateZ(-PI / 2); geo.translate(0, at[1], -at[0]); }
    else geo.translate(at[1], 0, -at[0]);
    return this.add(geo, o, ax === 'z' ? AX_Z : ax === 'x' ? AX_X : AX_Y);
  }
  cyl(h0, h1, r, o = {}) {
    const c = o.ch0 != null ? o.ch0 : Math.min(r * 0.18, Math.abs(h1 - h0) * 0.25, 0.0012);
    return this.lathe(c > 0 ? [[h0, 0], [h0, r - c], [h0 + c, r], [h1 - c, r], [h1, r - c], [h1, 0]] : [[h0, 0], [h0, r], [h1, r], [h1, 0]], o);
  }
  /** open ring (tube wall) along an axis: inner radius ri, outer ro */
  ring(h0, h1, ri, ro, o = {}) { const c = Math.min(0.0008, (ro - ri) * 0.3); return this.lathe([[h0, ri], [h0, ro - c], [h0 + c, ro], [h1 - c, ro], [h1, ro - c], [h1, ri], [h0, ri]], o); }
  box(u0, u1, v0, v1, w, o = {}) { return this.side([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], w, o); }
  /** raw box (12 triangles) in u/v/x ranges: for small repeated details (serrations, teeth, slots) */
  rbox(u0, u1, v0, v1, x0, x1, o = {}) {
    const geo = new THREE.BoxGeometry(x1 - x0, v1 - v0, u1 - u0); geo.translate((x0 + x1) / 2, (v0 + v1) / 2, -(u0 + u1) / 2);
    return this.add(geo, o, 'flat');
  }
  /** tube through points [[u, v, x]...] */
  tube(pts, r, o = {}) {
    const curve = new THREE.CatmullRomCurve3(pts.map(([u, v, x]) => new THREE.Vector3(x || 0, v, -u)));
    const L = this.lod, n = L ? Math.max(2, Math.round((o.n || 10) * L.tubeN)) : o.n || 10, seg = L ? L.tubeSeg : o.seg || 6;
    return this.add(new THREE.TubeGeometry(curve, n, r, seg, !!o.closed), o, null);
  }
}

// ----------------------------------------------------------------------------------------------------- shared details
const BLACKOUT = 0x060607;
function pgrip(g, u0, v0, len, d, rake, w, o = {}) { // pistol grip; front-top (u0, v0); d = front-to-back depth
  const t = Math.tan(rake), f = (s) => [u0 - s * len * t, v0 - s * len], b = (s) => [u0 - d - s * len * t, v0 - s * len];
  const G = o.grooves ? [0, 0.0026, -0.0010, 0.0024, 0] : [0, 0.0016, 0.0016, 0.0008, 0];
  const S = [0, 0.24, 0.42, 0.62, 1], pts = [];
  for (let i = 0; i < S.length; i++) { const [u, v] = f(S[i]); pts.push([u + G[i], v, i === 0 ? 0.002 : i === S.length - 1 ? 0.004 : 0.006]); }
  const [ub, vb] = b(1); pts.push([ub - (o.flare || 0.003), vb, 0.005]);
  for (const s of [0.66, 0.3]) { const [u, v] = b(s); pts.push([u - (o.swell != null ? o.swell : 0.0035) * Math.sin(PI * s), v, 0.014]); }
  const [ut, vt] = b(0); pts.push([ut - (o.tail || 0), vt + (o.tailUp || 0), 0.004]);
  return g.side(pts, w, { bv: o.bv || 0.0036, bs: 2, m: o.m || 'grip', c: o.c, p: o.p });
}
function trig(g, u, v, len, o = {}) { // trigger blade hanging from its pivot (u, v)
  return g.side([[u + 0.0035, v], [u - 0.0035, v], [u - 0.0025, v - len * 0.45, 0.006], [u - 0.0068, v - len, 0.002], [u - 0.002, v - len - 0.0016, 0.0015], [u + 0.0034, v - len * 0.55, 0.009]],
    o.w || 0.0062, { bv: 0, m: o.m || 'steel', c: o.c != null ? o.c : 0x4a4a4a, p: 'trigger' });
}
function guard(g, u0, u1, vTop, vBot, w, o = {}) { // trigger guard ring: front u1, rear u0
  const th = o.th || 0.0045;
  return g.side([[u1, vTop], [u1 + 0.001, vBot + 0.006, 0.008], [u1 - 0.008, vBot, 0.006], [u0 + 0.004, vBot, 0.005], [u0, vTop]], w,
    { bv: 0.0012, m: o.m || 'poly', c: o.c, p: o.p, holes: [[[u1 - th, vTop - 0.0015], [u1 - th + 0.001, vBot + th + 0.004, 0.006], [u1 - 0.008, vBot + th, 0.005], [u0 + th + 0.002, vBot + th, 0.004], [u0 + th, vTop - 0.0015]]] });
}
function rail(g, u0, u1, cv, rr, ang = 0, o = {}) { // picatinny rail at distance rr from the axis (0, cv), rotated by ang about it
  const tf = ang ? rotZ(ang, 0, cv) : undefined, y = cv + rr, c = o.c != null ? o.c : 0x3c3c3e;
  g.sect([[-0.0078, 0], [0.0078, 0], [0.0106, 0.0022], [0.0106, 0.0036], [-0.0106, 0.0036], [-0.0106, 0.0022]], u0, u1, { y, bv: 0.0005, tf, m: o.m || 'metal', c, p: o.p });
  const n = Math.floor((u1 - u0 - 0.004) / 0.01);
  for (let i = 0; i < n; i++) { const a = u0 + 0.004 + i * 0.01; g.rbox(a, a + 0.0053, y + 0.0035, y + 0.0058, -0.0106, 0.0106, { tf, m: o.m || 'metal', c, p: o.p, wear: 0.55 }); }
}
function slots(g, u0, u1, v0, v1, x, n, o = {}) { // n dark slots on both sides at |x|
  const step = (u1 - u0) / n, wdt = step * (o.fill || 0.55);
  for (let i = 0; i < n; i++) { const a = u0 + i * step + (step - wdt) / 2; g.rbox(a, a + wdt, v0, v1, x - 0.0004, x + (o.d || 0.0006), { m: 'poly', c: o.c != null ? o.c : BLACKOUT, p: o.p, both: o.both !== false, wear: 0, tf: o.tf }); }
}
function ridges(g, u0, u1, v0, v1, x, n, o = {}) { // raised serrations on both sides
  const step = (u1 - u0) / n, wdt = step * (o.fill || 0.45);
  for (let i = 0; i < n; i++) { const a = u0 + i * step; g.rbox(a, a + wdt, v0, v1, x - 0.0004, x + (o.d || 0.0008), { m: o.m, c: o.c, p: o.p, both: o.both !== false, wear: 0.5 }); }
}
function pinX(g, u, v, w, r, o = {}) { return g.lathe([[-w / 2, 0], [-w / 2, r], [w / 2, r], [w / 2, 0]], { axis: 'x', at: [u, v], seg: o.seg || 6, m: o.m || 'steel', c: o.c != null ? o.c : 0x9a9a9a, p: o.p, wear: 1 }); }
function screw(g, u, v, x, r, o = {}) { // hex screw head on the +x face at x (both: mirrored to -x)
  const h = r * 0.55;
  return g.lathe([[x - 0.0005, 0], [x - 0.0005, r], [x + h, r * 0.72], [x + h, 0]], { axis: 'x', at: [u, v], seg: 6, phi: PI / 6, m: o.m || 'steel', c: o.c != null ? o.c : 0x8a8a8a, p: o.p, both: o.both !== false, wear: 1.2 });
}
function screwY(g, u, x, v, r, o = {}) { const h = r * 0.55; return g.lathe([[v - 0.0005, 0], [v - 0.0005, r], [v + h, r * 0.72], [v + h, 0]], { axis: 'y', at: [u, x], seg: 6, m: o.m || 'steel', c: o.c != null ? o.c : 0x8a8a8a, p: o.p, wear: 1.2 }); }
function cartridge(g, u0, len, at, r, o = {}) { // pointing forward: brass case + jacketed bullet
  const uc = u0 + len * 0.62;
  g.lathe([[u0, 0], [u0, r * 1.04], [u0 + 0.0014, r * 1.04], [u0 + 0.0018, r * 0.88], [u0 + 0.0026, r], [uc, r], [uc, 0]], { at, seg: o.seg || 7, m: 'brass', c: 0xffffff, p: o.p, wear: 0.6 });
  const rb = r * 0.86, e = u0 + len;
  return g.lathe([[uc, 0], [uc, rb], [uc + (e - uc) * 0.35, rb], [uc + (e - uc) * 0.8, rb * 0.62], [e, 0]], { at, seg: o.seg || 7, m: 'brass', c: o.bc != null ? o.bc : 0xd07a52, p: o.p, wear: 0.3 });
}
function shell(g, u0, len, at, o = {}) { // 12 gauge shell pointing forward: brass head + plastic hull
  const r = 0.0105, uh = u0 + 0.011;
  g.lathe([[u0, 0], [u0, r * 1.08], [u0 + 0.0016, r * 1.08], [u0 + 0.0018, r], [uh, r], [uh, 0]], { at, seg: o.seg || 10, m: 'brass', c: 0xffffff, p: o.p, wear: 0.8 });
  return g.lathe([[uh, 0], [uh, r * 0.99], [u0 + len - 0.002, r * 0.99], [u0 + len, r * 0.8], [u0 + len, 0]], { at, seg: o.seg || 10, m: 'poly', c: o.c != null ? o.c : 0x9a2418, p: o.p, wear: 0.6 });
}
function muzzleCrown(g, u0, u1, r, bore, at, o = {}) { // barrel end with a recessed crown and a black bore
  g.lathe([[u0, 0], [u0, r], [u1 - 0.0008, r], [u1, r - 0.0008], [u1, bore + 0.0006], [u1 - 0.0008, bore], [u1 - 0.012, bore], [u1 - 0.012, 0]], { at, seg: o.seg || 14, m: o.m || 'metal', c: o.c, p: o.p, heat: o.heat });
  return g.cyl(u1 - 0.0124, u1 - 0.0118, bore + 0.0002, { at, seg: 8, m: 'poly', c: BLACKOUT, p: o.p, ch0: 0 });
}
function fluted(R, n, depth, a0 = 0, k = 7) { // cylinder outline with n flutes between chambers
  const pts = [], N = n * k;
  for (let i = 0; i < N; i++) { const a = a0 + (i / N) * TAU, f = Math.pow(Math.max(0, Math.cos(n * (a - a0) - PI)), 3); pts.push([Math.cos(a) * (R - depth * f), Math.sin(a) * (R - depth * f)]); }
  return pts;
}
function circle(cx, cy, r, n, a0 = 0) { const p = []; for (let i = 0; i < n; i++) { const a = a0 + (i / n) * TAU; p.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } return p; }
function arc(cx, cy, r0, r1, a0, a1, n) { // closed C-section between radii r0 < r1 from angle a0 to a1
  const p = [];
  for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; p.push([cx + Math.cos(a) * r1, cy + Math.sin(a) * r1]); }
  for (let i = n; i >= 0; i--) { const a = a0 + ((a1 - a0) * i) / n; p.push([cx + Math.cos(a) * r0, cy + Math.sin(a) * r0]); }
  return p;
}
function finRing(g, u0, u1, step, r0, r1, at, o = {}) { // stacked heat-sink fins on a lathe
  const prof = [[u0, 0], [u0, r0]];
  for (let u = u0; u + step * 0.5 <= u1 + 1e-6; u += step) prof.push([u, r1], [u + step * 0.45, r1], [u + step * 0.45, r0], [u + step, r0]);
  prof.push([u1, 0]);
  return g.lathe(prof, { at, seg: o.seg || 12, m: o.m || 'steel', c: o.c, p: o.p, heat: o.heat, phi: o.phi });
}
function hazard(g, u0, u1, v0, v1, x, n, o = {}) { // yellow/black hazard stripes (slanted rboxes) on both sides
  const step = (u1 - u0) / n;
  for (let i = 0; i < n; i++) g.side([[u0 + i * step, v0], [u0 + (i + 0.5) * step, v0], [u0 + (i + 0.5) * step + (v1 - v0) * 0.6, v1], [u0 + i * step + (v1 - v0) * 0.6, v1]].map(([u, v]) => [Math.min(u, u1), v]), 0.0012, { x, m: 'poly', c: i % 2 ? 0x1a1a1a : o.c, both: true, bv: 0, p: o.p });
}

// ===================================================================================================== recipes
const R = {};

R.pistol = (g, D) => {
  const C = D.colors, bore = D.bore;
  g.part('slide', 'body', [0, bore, 0]).part('mag', 'body', [0, 0.010, 0.020]).part('trigger', 'body', [0, -0.006, -0.034]).part('hammer', 'body', [0, 0.022, 0.066]).part('selector', 'body', [-0.0125, 0.011, 0.050]);
  // slide
  g.use('metal', C.slide, 'slide');
  g.side([[-0.062, 0.016], [0.128, 0.016], [0.128, 0.039, 0.004], [0.121, 0.0465, 0.003], [-0.057, 0.0465, 0.002], [-0.062, 0.041, 0.002]], 0.0245, { bv: 0.0024 });
  ridges(g, -0.0565, -0.0295, 0.020, 0.042, 0.0122, 8, { m: 'metal', c: C.slide, p: 'slide' });
  ridges(g, 0.097, 0.114, 0.022, 0.040, 0.0122, 5, { m: 'metal', c: C.slide, p: 'slide' });
  g.rbox(0.000, 0.042, 0.0462, 0.0468, 0.0004, 0.0112, { m: 'poly', c: BLACKOUT, wear: 0 });                     // ejection port (top)
  g.rbox(0.000, 0.042, 0.0315, 0.0458, 0.0121, 0.0127, { m: 'poly', c: BLACKOUT, wear: 0 });                     // ejection port (side)
  g.box(0.004, 0.040, 0.0452, 0.0472, 0.0095, { x: 0.0035, m: 'metal', c: 0xcfcfcf, bv: 0.0006 });                // barrel hood
  g.lathe([[0.121, 0], [0.121, 0.0072], [0.1292, 0.0072], [0.1300, 0.0064], [0.1300, 0.0047], [0.1255, 0.0046], [0.1255, 0]], { at: [0, bore], seg: 14, m: 'metal', c: 0xc8c8c8, heat: [0.11, 0.13] });
  g.cyl(0.1257, 0.1261, 0.0047, { at: [0, bore], seg: 8, m: 'poly', c: BLACKOUT, ch0: 0 });
  g.cyl(0.1281, 0.1285, 0.0036, { at: [0, 0.0215], seg: 8, m: 'poly', c: BLACKOUT, ch0: 0 });                    // recoil spring hole
  // sights + tritium
  g.sect([[-0.0105, 0], [0.0105, 0], [0.0105, 0.0055, 0.001], [0.0026, 0.0063], [0.0026, 0.0034], [-0.0026, 0.0034], [-0.0026, 0.0063], [-0.0105, 0.0055, 0.001]], -0.0565, -0.044, { y: 0.0462, m: 'metal', c: 0x3a3a3a, bv: 0.0005 });
  g.sect([[-0.0017, 0], [0.0017, 0], [0.0015, 0.0068], [-0.0015, 0.0068]], 0.110, 0.119, { y: 0.0462, m: 'metal', c: 0x3a3a3a, bv: 0.0004 });
  for (const x of [-0.0058, 0.0058]) g.cyl(-0.0570, -0.0563, 0.0012, { at: [x, 0.0505], seg: 6, m: 'glow', c: C.tritium, ch: 3, ch0: 0 });
  g.cyl(0.1093, 0.1100, 0.0012, { at: [0, 0.0510], seg: 6, m: 'glow', c: C.tritium, ch: 3, ch0: 0 });
  // frame
  g.use('poly', C.frame, 'body');
  g.side([[0.118, 0.0165], [0.118, 0.004, 0.002], [0.110, -0.002, 0.002], [0.066, -0.003], [0.064, -0.036, 0.007], [0.056, -0.040, 0.003], [0.012, -0.040, 0.004], [0.003, -0.030, 0.006], [0.002, -0.006], [-0.054, -0.006], [-0.060, 0.004, 0.004], [-0.071, 0.008, 0.004], [-0.074, 0.0125, 0.003], [-0.062, 0.0165]], 0.0215,
    { bv: 0.0016, holes: [[[0.058, -0.006, 0.004], [0.057, -0.033, 0.005], [0.014, -0.034, 0.005], [0.008, -0.022, 0.004], [0.010, -0.006, 0.002]]] });
  for (let i = 0; i < 3; i++) g.rbox(0.078 + i * 0.012, 0.0825 + i * 0.012, -0.0008, 0.0035, -0.0110, 0.0110, { m: 'poly', c: BLACKOUT, wear: 0 }); // rail slots
  pgrip(g, 0.002, -0.004, 0.100, 0.052, 0.30, 0.0305, { grooves: true, c: C.grip, tail: 0.004, tailUp: 0.0 });
  g.box(0.002, 0.012, -0.012, -0.004, 0.0255, { m: 'poly', c: 0x141414, bv: 0.0008 });                           // mag release
  pinX(g, 0.050, 0.008, 0.0225, 0.0018); pinX(g, 0.022, 0.000, 0.0225, 0.0016); pinX(g, -0.052, 0.006, 0.0225, 0.0016);
  g.side([[0.012, 0.010], [0.044, 0.010, 0.002], [0.049, 0.0135, 0.002], [0.040, 0.0163], [0.014, 0.0156, 0.002]], 0.0022, { x: -0.0117, m: 'steel', c: 0x4a4a4a, bv: 0.0005 }); // slide stop
  // magazine
  g.use('metal', 0x505050, 'mag');
  g.side([[-0.006, 0.012], [-0.040, 0.012], [-0.071, -0.100], [-0.032, -0.100]], 0.0205, { bv: 0.0009 });
  g.side([[-0.030, -0.1035], [-0.0765, -0.1035], [-0.0785, -0.1105, 0.002], [-0.0285, -0.1105, 0.002]], 0.0265, { m: 'poly', c: C.frame, bv: 0.0014 });
  cartridge(g, -0.036, 0.029, [0, 0.0155], 0.0048, { p: 'mag' });
  // moving small parts
  trig(g, 0.034, -0.006, 0.024, { m: 'poly', c: 0x1c1c1c });
  g.side([[-0.063, 0.017], [-0.070, 0.017], [-0.073, 0.033, 0.002], [-0.080, 0.040, 0.002], [-0.075, 0.0445, 0.002], [-0.066, 0.036, 0.002]], 0.008, { m: 'steel', c: 0x5a5a5a, p: 'hammer', bv: 0.001 });
  g.side([[-0.046, 0.007], [-0.056, 0.008, 0.002], [-0.058, 0.014, 0.002], [-0.044, 0.0155, 0.001], [-0.033, 0.0135, 0.002], [-0.035, 0.010]], 0.0025, { x: -0.0123, m: 'steel', c: 0x4a4a4a, p: 'selector', bv: 0.0005 });
};

R.revolver = (g, D) => {
  const C = D.colors, bore = D.bore, ca = D.dims.cylAxis, rc = bore - ca;
  g.part('crane', 'body', [-0.016, 0.012, -0.03]).part('cylinder', 'crane', [0, ca, -0.03]).part('hammer', 'body', [0, 0.030, 0.022]).part('trigger', 'body', [0, 0.004, -0.030]).part('spare', 'body', [0, ca, 0.0]);
  g.use('steel', C.steel, 'body');
  g.side([[0.060, 0.0585], [-0.004, 0.0585, 0.003], [-0.016, 0.054, 0.004], [-0.024, 0.040, 0.004], [-0.036, 0.022, 0.008], [-0.044, -0.002], [-0.030, -0.004], [-0.006, 0.0], [0.004, 0.0045], [0.040, 0.0045], [0.058, 0.006, 0.004], [0.061, 0.020], [0.060, 0.0585]], 0.034,
    { bv: 0.0024, holes: [[[0.054, 0.0508, 0.003], [0.054, 0.0072, 0.003], [0.002, 0.0072, 0.003], [0.002, 0.0508, 0.003]]] });
  g.side([[0.058, 0.0585], [0.205, 0.0575, 0.002], [0.2095, 0.054, 0.002], [0.2095, 0.024, 0.003], [0.204, 0.0205, 0.002], [0.086, 0.0205, 0.01], [0.070, 0.017], [0.058, 0.017]], 0.0235, { bv: 0.004, bs: 2, heat: [0.11, 0.21] });
  g.box(0.060, 0.205, 0.0570, 0.0625, 0.0085, { bv: 0.0012 });                                                     // vent rib
  ridges(g, 0.065, 0.20, 0.0622, 0.0628, 0, 24, { both: false, m: 'steel', c: C.steel, d: 0.0001, fill: 0.4 });
  muzzleCrown(g, 0.2090, 0.2100, 0.0095, 0.0055, [0, bore], { m: 'steel', c: C.steel, heat: 1 });
  g.side([[0.186, 0.0625], [0.205, 0.0625], [0.2045, 0.0705, 0.001], [0.196, 0.0705]], 0.0032, { bv: 0.0005 });  // front sight ramp
  g.rbox(0.1965, 0.2015, 0.064, 0.0702, -0.0017, 0.0017, { m: 'poly', c: C.sight, wear: 0 });
  g.sect([[-0.007, 0], [0.007, 0], [0.007, 0.0065, 0.001], [0.0018, 0.0065], [0.0018, 0.0035], [-0.0018, 0.0035], [-0.0018, 0.0065], [-0.007, 0.0065, 0.001]], -0.010, 0.008, { y: 0.0582, m: 'metal', c: 0x303030, bv: 0.0005 });
  for (const [u, v] of [[0.014, 0.020], [-0.020, 0.030], [0.044, 0.012]]) screw(g, u, v, 0.017, 0.0026, { c: 0x9a9a9a });
  g.side([[-0.010, 0.034], [0.002, 0.034, 0.002], [0.005, 0.039, 0.002], [-0.010, 0.0405, 0.002]], 0.004, { x: -0.0185, m: 'steel', c: 0x707070, bv: 0.0008 }); // cylinder latch
  ridges(g, -0.008, 0.002, 0.0405, 0.041, -0.0185, 5, { both: false, m: 'steel', c: 0x707070, d: 0.0002 });
  // trigger guard + grips
  g.side([[0.050, 0.0048], [0.052, -0.012, 0.010], [0.040, -0.030, 0.012], [0.004, -0.030, 0.006], [-0.004, -0.010], [-0.004, 0.003]], 0.010,
    { bv: 0.0014, holes: [[[0.044, 0.0015], [0.044, -0.012, 0.008], [0.036, -0.0245, 0.008], [0.008, -0.0245, 0.004], [0.003, -0.010], [0.003, 0.0015]]] });
  g.side([[-0.006, 0.000], [-0.010, -0.020, 0.008], [-0.016, -0.034, 0.006], [-0.013, -0.046, 0.006], [-0.020, -0.060, 0.006], [-0.018, -0.072, 0.006], [-0.028, -0.098, 0.008], [-0.074, -0.100, 0.010], [-0.068, -0.060, 0.012], [-0.050, -0.018, 0.010], [-0.040, 0.004, 0.006], [-0.028, 0.010]], 0.037, { m: 'wood', c: C.wood, bv: 0.0065, bs: 2 });
  for (const s of [1, -1]) g.cyl(0.0182 * s, 0.0198 * s, 0.0042, { axis: 'x', at: [-0.040, -0.046], seg: 10, m: 'brass', c: 0xffffff }); // medallions
  // crane, cylinder, rounds
  g.use('steel', C.steel, 'crane');
  g.sect([[-0.020, 0.008], [-0.010, 0.004], [0.005, ca - 0.004], [0.0, ca + 0.006], [-0.012, ca], [-0.022, 0.018]], 0.0505, 0.0575, { bv: 0.0008 });
  g.cyl(0.0505, 0.112, 0.0034, { at: [0, ca], seg: 8 });
  finRing(g, 0.100, 0.112, 0.003, 0.0040, 0.0046, [0, ca], { seg: 8, c: C.steel });
  g.use('steel', C.steel, 'cylinder');
  const holes = [], centres = [];
  for (let k = 0; k < 6; k++) { const a = PI / 2 + (k * TAU) / 6, cx = Math.cos(a) * rc, cy = Math.sin(a) * rc; centres.push([cx, ca + cy]); holes.push(circle(cx, cy, 0.0058, 7, a)); }
  g.sect(fluted(0.0215, 6, 0.0032, PI / 2 + PI / 6, 5), 0.0055, 0.0505, { y: ca, holes, bv: 0.0012, cs: 1 });
  g.cyl(0.0035, 0.0058, 0.0065, { at: [0, ca], seg: 6 });                                                         // ratchet
  for (const at of centres) {
    g.cyl(0.0042, 0.0058, 0.0063, { at, seg: 8, m: 'brass', c: 0xffffff, ch0: 0.0004 });
    g.lathe([[0.0420, 0], [0.0420, 0.0055], [0.0470, 0.0052], [0.0495, 0.0030], [0.0497, 0]], { at, seg: 8, m: 'metal', c: 0x7a7a7a, wear: 0.3 });
  }
  g.use('steel', 0x7a7a7a, 'hammer');
  g.side([[-0.018, 0.032], [-0.026, 0.030], [-0.032, 0.050, 0.002], [-0.044, 0.060, 0.003], [-0.0405, 0.065, 0.002], [-0.028, 0.058, 0.002], [-0.017, 0.049]], 0.009, { bv: 0.0012 });
  ridges(g, -0.044, -0.034, 0.0625, 0.0655, 0, 4, { both: false, m: 'steel', c: 0x7a7a7a, p: 'hammer' });
  trig(g, 0.030, 0.004, 0.026, { w: 0.0075, c: 0xb0b0b0 });
  // speedloader (spare): knob + body + six full rounds, lined up with the chambers
  g.use('poly', 0x1d1d1f, 'spare');
  g.lathe([[-0.030, 0], [-0.030, 0.0075], [-0.012, 0.0085], [-0.008, 0.006], [-0.002, 0.006], [-0.002, 0]], { at: [0, ca], seg: 12 });
  ridges(g, -0.029, -0.013, ca - 0.0005, ca + 0.0005, 0.0080, 6, { m: 'poly', c: 0x1d1d1f, p: 'spare' });
  g.lathe([[-0.003, 0], [-0.003, 0.019], [0.0020, 0.0205], [0.0040, 0.0185], [0.0040, 0]], { at: [0, ca], seg: 16 });
  for (const at of centres) cartridge(g, 0.0042, 0.040, at, 0.0057, { p: 'spare' });
};

R.sawed = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd, xs = 0.0112;
  g.part('barrels', 'body', [0, 0.008, -0.064]).part('latch', 'body', [0, 0.060, -0.010]).part('hammer', 'body', [0, 0.036, 0.034]).part('trigger', 'body', [0, 0.0, -0.030]).part('spare', 'body', [0, bore, -0.064]);
  g.use('metal', C.receiver, 'body');
  g.side([[0.064, 0.058], [0.064, 0.004, 0.004], [0.040, -0.002], [-0.012, -0.002], [-0.036, 0.010, 0.008], [-0.044, 0.044, 0.004], [-0.030, 0.058, 0.004], [0.010, 0.0605]], 0.044, { bv: 0.003, bs: 2 });
  g.side([[0.030, 0.0595], [-0.050, 0.0600], [-0.068, 0.052, 0.004], [-0.046, 0.050]], 0.016, { bv: 0.002 });   // top tang
  screw(g, 0.020, 0.022, 0.022, 0.003); screw(g, -0.022, 0.030, 0.0215, 0.0028);
  g.side([[0.040, 0.000], [0.036, -0.016, 0.006], [0.018, -0.026, 0.008], [-0.006, -0.024, 0.006], [-0.014, -0.006]], 0.010,
    { m: 'metal', c: 0x3a3a3a, bv: 0.0012, holes: [[[0.032, -0.002], [0.029, -0.013, 0.004], [0.017, -0.020, 0.005], [-0.002, -0.019, 0.004], [-0.007, -0.004]]] });
  // stock: sawn-off pistol grip in walnut
  g.side([[-0.036, 0.054, 0.004], [-0.060, 0.050, 0.006], [-0.072, 0.030, 0.008], [-0.084, -0.010, 0.010], [-0.090, -0.080, 0.012], [-0.082, -0.098, 0.006], [-0.040, -0.096, 0.006], [-0.034, -0.084, 0.004], [-0.020, -0.034, 0.010], [-0.006, -0.010, 0.008], [-0.020, 0.004]], 0.040, { m: 'wood', c: C.wood, bv: 0.007, bs: 2 });
  g.side([[-0.082, -0.096], [-0.040, -0.094], [-0.041, -0.101, 0.002], [-0.083, -0.103, 0.002]], 0.036, { m: 'metal', c: 0x3a3a3a, bv: 0.0015 }); // grip cap
  // barrels (break open)
  g.use('metal', 0x8a8a8a, 'barrels');
  for (const x of [-xs, xs]) {
    g.lathe([[0.064, 0], [0.064, 0.0118], [0.120, 0.0118], [0.130, 0.0110], [end - 0.002, 0.0108], [end, 0.0102], [end, 0.0092], [end - 0.010, 0.0092], [end - 0.010, 0]], { at: [x, bore], seg: 14, heat: [0.1, end] });
    g.cyl(end - 0.0104, end - 0.0098, 0.0093, { at: [x, bore], seg: 8, m: 'poly', c: BLACKOUT, ch0: 0 });
    g.cyl(0.0636, 0.0648, 0.0098, { at: [x, bore], seg: 10, m: 'brass', c: 0xffffff, ch0: 0.0003 });              // loaded shell heads
  }
  g.box(0.066, end - 0.004, bore + 0.006, bore + 0.0135, 0.008, { bv: 0.0012 });                                    // top rib
  g.box(0.066, 0.20, bore - 0.0135, bore - 0.006, 0.010, { bv: 0.0012 });
  g.side([[0.064, 0.020], [0.100, 0.020], [0.104, 0.008, 0.004], [0.064, 0.004, 0.003]], 0.020, { bv: 0.0015 });  // lump
  g.cyl(0.318, 0.322, 0.0016, { at: [0, bore + 0.0152], seg: 6, m: 'brass', c: 0xffffff, ch0: 0 });               // bead
  g.side([[0.104, 0.024], [0.205, 0.024], [0.212, 0.016, 0.004], [0.200, 0.006, 0.006], [0.110, 0.005, 0.006]], 0.038, { m: 'wood', c: C.wood, bv: 0.006, bs: 2 }); // splinter fore-end
  g.cyl(0.140, 0.144, 0.0022, { axis: 'x', at: [0.140, 0.014], m: 'steel', c: 0xaaaaaa, seg: 6 });
  // top lever, hammers, triggers
  g.use('steel', 0x9a9a9a, 'latch');
  g.plan([[0.010, -0.004], [0.010, 0.004], [-0.030, 0.012, 0.004], [-0.040, 0.018, 0.004], [-0.044, 0.010, 0.003], [-0.034, 0.002]], 0.0602, 0.0640, { bv: 0.0008 });
  g.use('steel', 0x6a6a6a, 'hammer');
  for (const x of [-0.012, 0.012]) g.side([[-0.030, 0.030], [-0.040, 0.034], [-0.048, 0.058, 0.002], [-0.060, 0.066, 0.003], [-0.055, 0.070, 0.002], [-0.044, 0.064, 0.002], [-0.034, 0.048]], 0.0065, { x, bv: 0.001 });
  trig(g, 0.030, 0.0, 0.020, { c: 0x8a8a8a, w: 0.004 }); trig(g, 0.018, 0.0, 0.020, { c: 0x8a8a8a, w: 0.004 });
  // spare: two shells side by side
  for (const x of [-xs, xs]) shell(g, 0.064, 0.065, [x, bore], { p: 'spare', c: C.hull });
};

R.smg = (g, D) => {
  const C = D.colors, bore = D.bore;
  g.part('charge', 'body', [-0.022, 0.058, -0.210]).part('bolt', 'body', [0.012, 0.036, 0.0]).part('mag', 'body', [0, 0.012, -0.072]).part('trigger', 'body', [0, -0.004, -0.030]).part('selector', 'body', [-0.0145, 0.002, 0.010]);
  g.use('metal', C.metal, 'body');
  const rec = [[-0.0165, 0], [0.0165, 0], [0.0165, 0.024]]; for (let i = 0; i <= 8; i++) { const a = (i / 8) * PI; rec.push([Math.cos(a) * 0.0165, 0.024 + Math.sin(a) * 0.017]); } rec.push([-0.0165, 0.024]);
  g.sect(rec, -0.115, 0.165, { y: 0.012, bv: 0.0015, cs: 1 });
  ridges(g, -0.10, 0.15, 0.024, 0.0275, 0.0165, 1, { fill: 1, m: 'metal', c: C.metal });                           // pressed rib
  g.lathe([[0.040, 0], [0.040, 0.0095], [0.236, 0.0095], [0.240, 0.0085], [0.240, 0]], { at: [-0.002, 0.058], seg: 12 }); // cocking tube
  g.rbox(0.120, 0.212, 0.056, 0.061, -0.0105, -0.0085, { m: 'poly', c: BLACKOUT, wear: 0 });                      // cocking slot
  g.rbox(-0.012, 0.035, 0.030, 0.045, 0.0164, 0.0170, { m: 'poly', c: BLACKOUT, wear: 0 });                       // ejection port
  g.sect([[-0.024, 0.0, 0.004], [0.024, 0.0, 0.004], [0.026, 0.020, 0.010], [0.016, 0.038, 0.006], [-0.016, 0.038, 0.006], [-0.026, 0.020, 0.010]], 0.085, 0.205, { y: 0.012, m: 'poly', c: C.poly, bv: 0.003, bs: 2 }); // handguard
  slots(g, 0.095, 0.195, 0.022, 0.036, 0.0262, 6, { fill: 0.4 });
  muzzleCrown(g, 0.165, 0.238, 0.0080, 0.0045, [0, bore], { heat: [0.17, 0.24] });
  g.lathe([[0.226, 0], [0.226, 0.0105], [0.262, 0.0105], [0.264, 0.0098], [0.270, 0.0098], [0.270, 0.0060], [0.262, 0.0060], [0.262, 0]], { at: [0, bore], seg: 12, heat: [0.23, 0.27] }); // flash hider
  for (let k = 0; k < 3; k++) g.rbox(0.245, 0.266, bore + 0.0096, bore + 0.0108, -0.0022, 0.0022, { m: 'poly', c: BLACKOUT, wear: 0, tf: rotZ((k * TAU) / 3, 0, bore) });
  // front hooded sight, rear drum sight
  g.side([[0.205, 0.060], [0.232, 0.060], [0.228, 0.066], [0.212, 0.066]], 0.010, { bv: 0.001 });
  g.ring(0.213, 0.226, 0.0068, 0.0086, { at: [0, 0.0735], seg: 12 });
  g.box(0.218, 0.221, 0.066, 0.0745, 0.0018, { bv: 0.0003 });
  g.side([[-0.112, 0.052], [-0.080, 0.052], [-0.084, 0.060], [-0.108, 0.060]], 0.016, { bv: 0.001 });
  g.cyl(-0.010, 0.010, 0.0085, { axis: 'x', at: [-0.093, 0.0685], seg: 10 });
  ridges(g, -0.100, -0.086, 0.065, 0.072, 0.0095, 4, { m: 'metal', c: C.metal });
  // lower: trigger housing, guard, grip, magwell
  g.use('poly', C.poly, 'body');
  g.side([[0.040, 0.014], [0.040, -0.004], [0.004, -0.006], [-0.040, -0.002], [-0.060, 0.008, 0.006], [-0.060, 0.014]], 0.028, { bv: 0.002 });
  guard(g, -0.004, 0.044, -0.004, -0.034, 0.020, { c: C.poly });
  pgrip(g, 0.000, -0.004, 0.098, 0.046, 0.28, 0.030, { grooves: true, c: C.grip });
  g.side([[0.098, 0.012], [0.100, -0.024, 0.003], [0.050, -0.024, 0.003], [0.048, 0.012]], 0.026, { m: 'metal', c: C.metal, bv: 0.002 }); // magwell
  g.box(0.042, 0.050, -0.020, -0.012, 0.022, { c: 0x2a2a2a, bv: 0.001 });
  pinX(g, -0.050, 0.006, 0.031, 0.0022, { c: 0x5a5a5a }); pinX(g, 0.030, 0.006, 0.031, 0.0022, { c: 0x5a5a5a });
  // stock: retracted rails + butt plate
  for (const x of [-0.013, 0.013]) g.cyl(-0.330, -0.115, 0.0042, { at: [x, 0.030], seg: 8, m: 'steel', c: 0x6a6a6a });
  g.side([[-0.318, 0.058, 0.006], [-0.318, -0.030, 0.012], [-0.334, -0.032, 0.006], [-0.336, 0.058, 0.006]], 0.040, { m: 'poly', c: C.poly, bv: 0.004, bs: 2 });
  g.box(-0.128, -0.115, 0.004, 0.052, 0.030, { m: 'metal', c: C.metal, bv: 0.002 });
  // moving parts
  g.use('steel', 0x8a8a8a, 'charge');
  g.plan([[0.216, -0.006], [0.206, -0.006], [0.204, -0.030, 0.003], [0.211, -0.034, 0.003], [0.218, -0.030, 0.003]], 0.0545, 0.0615, { bv: 0.0012 });
  g.use('steel', 0xcfcfcf, 'bolt');
  g.rbox(-0.010, 0.032, 0.031, 0.044, 0.0120, 0.0160, { wear: 0.3 });
  g.use('metal', C.mag, 'mag');
  g.side([[0.096, 0.012], [0.098, -0.040, 0.02], [0.112, -0.120, 0.03], [0.124, -0.168, 0.004], [0.094, -0.172, 0.004], [0.082, -0.122, 0.03], [0.066, -0.040, 0.02], [0.052, 0.012]], 0.020, { bv: 0.0012 });
  g.side([[0.126, -0.166], [0.091, -0.170], [0.090, -0.178, 0.002], [0.127, -0.174, 0.002]], 0.024, { m: 'poly', c: 0x2a2a2a, bv: 0.0012 });
  cartridge(g, 0.058, 0.029, [0, 0.0145], 0.0048, { p: 'mag' });
  trig(g, 0.026, -0.004, 0.022, { m: 'poly', c: 0x1c1c1c });
  g.use('steel', 0x4a4a4a, 'selector');
  g.side([[0.004, 0.000], [0.020, 0.004, 0.003], [0.016, 0.009, 0.002], [-0.003, 0.005, 0.002]], 0.003, { x: -0.0155, bv: 0.0006 });
};

R.nailer = (g, D) => {
  const C = D.colors;
  g.part('trip', 'body', [0, 0.030, -0.180]).part('mag', 'body', [0, 0.005, -0.108]).part('trigger', 'body', [0, -0.004, -0.030]);
  g.use('poly', C.body, 'body');
  g.lathe([[-0.060, 0], [-0.060, 0.030], [-0.050, 0.035], [0.080, 0.035], [0.100, 0.030], [0.112, 0.022], [0.112, 0]], { at: [0, 0.048], seg: 16 });       // cylinder housing
  for (let i = 0; i < 6; i++) g.ring(-0.040 + i * 0.020, -0.034 + i * 0.020, 0.033, 0.0365, { at: [0, 0.048], seg: 16, m: 'poly', c: C.body });
  g.lathe([[-0.084, 0], [-0.084, 0.026], [-0.078, 0.031], [-0.060, 0.032], [-0.060, 0]], { at: [0, 0.048], seg: 16, m: 'poly', c: C.cap });          // top cap
  slots(g, -0.080, -0.064, 0.040, 0.056, 0.031, 3, { fill: 0.4 });
  g.lathe([[-0.020, 0], [-0.020, 0.012], [0.012, 0.012], [0.012, 0]], { axis: 'y', at: [-0.074, 0], m: 'poly', c: C.cap, seg: 10, tf: new THREE.Matrix4().makeTranslation(0, 0.074, 0) }); // exhaust deflector
  g.side([[0.040, 0.016], [0.040, -0.004, 0.004], [-0.040, -0.004], [-0.050, 0.016]], 0.034, { bv: 0.003 });
  pgrip(g, 0.000, -0.004, 0.100, 0.048, 0.30, 0.036, { c: C.grip, swell: 0.005 });
  g.lathe([[-0.096, 0], [-0.096, 0.006], [-0.112, 0.006], [-0.114, 0.0045], [-0.122, 0.0045], [-0.126, 0.0058], [-0.130, 0.0058], [-0.132, 0.003], [-0.132, 0]], { axis: 'y', at: [-0.064, 0], seg: 10, m: 'brass', c: 0xffffff }); // air fitting
  guard(g, -0.004, 0.040, -0.004, -0.032, 0.020, { c: C.cap });
  // nose: steel side plates + depth wheel
  g.use('steel', 0xbfc3c8, 'body');
  g.side([[0.100, 0.060], [0.150, 0.046, 0.004], [0.176, 0.040, 0.003], [0.176, 0.016, 0.003], [0.148, 0.010], [0.100, 0.014]], 0.020, { bv: 0.0015 });
  for (const [u, v] of [[0.112, 0.024], [0.130, 0.040], [0.150, 0.022]]) screw(g, u, v, 0.010, 0.0024);
  g.cyl(-0.009, 0.009, 0.0085, { axis: 'x', at: [0.124, 0.062], seg: 12, m: 'poly', c: 0x1d1d1d });
  ridges(g, 0.117, 0.131, 0.0695, 0.071, 0.0, 5, { both: false, m: 'poly', c: 0x1d1d1d, d: 0.0001 });
  // magazine channel (static) + nail strip (mag)
  g.use('steel', C.channel, 'body');
  g.side([[0.150, 0.012], [0.124, 0.012], [0.046, -0.150, 0.004], [0.066, -0.156, 0.004], [0.148, -0.004]], 0.004, { x: 0.0085, bv: 0.001 });
  g.side([[0.150, 0.012], [0.124, 0.012], [0.046, -0.150, 0.004], [0.066, -0.156, 0.004], [0.148, -0.004]], 0.004, { x: -0.0085, bv: 0.001 });
  g.side([[0.070, -0.146], [0.040, -0.146], [0.036, -0.162, 0.003], [0.068, -0.164, 0.003]], 0.024, { m: 'poly', c: C.cap, bv: 0.002 });
  g.use('steel', C.nails, 'mag');
  g.side([[0.150, 0.006], [0.130, 0.006], [0.054, -0.146], [0.070, -0.146]], 0.012, { bv: 0.0006 });
  g.side([[0.152, 0.012], [0.122, 0.012], [0.120, 0.006], [0.150, 0.006]], 0.0145, { m: 'brass', c: 0xd06040, bv: 0.0005 }); // paper collation strip
  for (let i = 0; i < 9; i++) { const s = i / 8, u = 0.140 - s * 0.078, v = 0.008 - s * 0.152; g.cyl(-0.0068, 0.0068, 0.0030, { axis: 'x', at: [u, v], seg: 6, m: 'steel', c: C.nails }); }
  g.use('steel', 0xbfc3c8, 'trip');
  g.side([[0.168, 0.020], [0.196, 0.024, 0.002], [0.202, 0.030, 0.002], [0.196, 0.036, 0.002], [0.168, 0.040]], 0.014, { bv: 0.0012 });
  g.cyl(0.196, 0.203, 0.0045, { at: [0, 0.030], seg: 10, m: 'poly', c: 0x1d1d1d });
  trig(g, 0.026, -0.004, 0.022, { m: 'poly', c: 0x1c1c1c, w: 0.008 });
};

R.pump = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd, tv = 0.017;
  g.part('pump', 'body', [0, tv, -0.30]).part('bolt', 'body', [0.012, 0.044, -0.02]).part('trigger', 'body', [0, 0.0, -0.030]).part('selector', 'body', [0, 0.004, 0.010]).part('spare', 'body', [0, bore, -0.08]);
  g.use('metal', C.receiver, 'body');
  g.side([[0.150, 0.062, 0.006], [0.150, 0.006, 0.004], [-0.070, 0.006], [-0.072, 0.056, 0.004], [-0.060, 0.064, 0.008]], 0.034, { bv: 0.0035, bs: 2 });
  g.rbox(-0.030, 0.040, 0.030, 0.056, 0.0168, 0.0174, { m: 'poly', c: BLACKOUT, wear: 0 });                       // ejection port
  g.rbox(0.020, 0.120, 0.0055, 0.0065, -0.012, 0.012, { m: 'poly', c: BLACKOUT, wear: 0 });                      // loading port
  pinX(g, 0.030, 0.012, 0.035, 0.0025, { c: 0x5a5a5a }); pinX(g, -0.040, 0.012, 0.035, 0.0025, { c: 0x5a5a5a });
  // trigger plate + guard
  g.side([[0.070, 0.008], [0.070, -0.004, 0.003], [-0.050, -0.004, 0.003], [-0.060, 0.008]], 0.026, { m: 'metal', c: 0x3a3a3a, bv: 0.0015 });
  guard(g, -0.004, 0.044, -0.004, -0.034, 0.018, { m: 'metal', c: 0x3a3a3a });
  // barrel, magazine tube, vent rib, bead, clamp
  muzzleCrown(g, 0.150, end, 0.0118, 0.0093, [0, bore], { heat: [0.2, end] });
  g.lathe([[0.150, 0], [0.150, 0.0165], [0.185, 0.0165], [0.195, 0.0122], [0.195, 0]], { at: [0, bore], seg: 14 });
  g.lathe([[0.150, 0], [0.150, 0.0110], [end - 0.090, 0.0110], [end - 0.088, 0.0125], [end - 0.068, 0.0125], [end - 0.066, 0.0098], [end - 0.066, 0]], { at: [0, tv], seg: 12 });
  ridges(g, end - 0.087, end - 0.070, tv - 0.002, tv + 0.002, 0.0125, 6, { m: 'metal', c: C.receiver });
  g.sect([[-0.016, -0.0125], [0.016, -0.0125], [0.016, 0.004, 0.004], [-0.016, 0.004, 0.004]], end - 0.120, end - 0.104, { y: (bore + tv) / 2, bv: 0.0012 }); // barrel clamp
  g.box(0.160, end - 0.006, bore + 0.0118, bore + 0.0128, 0.007, { bv: 0.0003 });
  for (let i = 0; i < 9; i++) g.rbox(0.165 + i * 0.052, 0.170 + i * 0.052, bore + 0.0110, bore + 0.0170, -0.0022, 0.0022);
  g.box(0.162, end - 0.004, bore + 0.0165, bore + 0.0180, 0.008, { bv: 0.0004 });
  g.cyl(0, 0.0035, 0.0018, { axis: 'y', at: [end - 0.010, 0], seg: 8, m: 'brass', c: 0xffffff, tf: new THREE.Matrix4().makeTranslation(0, bore + 0.0175, 0) }); // bead
  // stock (walnut, pistol-grip wrist) + recoil pad
  g.use('wood', C.wood, 'body');
  g.side([[-0.068, 0.058], [-0.150, 0.050, 0.04], [-0.392, 0.036, 0.006], [-0.396, -0.088, 0.006], [-0.300, -0.074, 0.05], [-0.170, -0.046, 0.05], [-0.092, -0.056, 0.02], [-0.058, -0.070, 0.008], [-0.040, -0.062, 0.008], [-0.032, -0.030, 0.012], [-0.024, -0.004], [-0.068, 0.004]], 0.038, { bv: 0.008, bs: 2 });
  g.side([[-0.392, 0.037], [-0.416, 0.038, 0.004], [-0.420, -0.090, 0.004], [-0.396, -0.089]], 0.040, { m: 'poly', c: C.pad, bv: 0.006, bs: 2 });
  g.rbox(-0.408, -0.398, -0.080, 0.030, -0.0205, 0.0205, { m: 'poly', c: 0x0c0c0c, wear: 0 });
  g.cyl(-0.024, -0.017, 0.0048, { axis: 'x', at: [-0.300, -0.055], seg: 8, m: 'steel', c: 0x8a8a8a, both: true }); // sling swivel stud
  // pump fore-end (ribbed walnut) + action bars
  g.use('wood', C.wood, 'pump');
  const fp = [[0.230, 0], [0.230, 0.0150], [0.236, 0.0205]];
  for (let i = 0; i < 7; i++) { const u = 0.246 + i * 0.016; fp.push([u, 0.0205], [u + 0.003, 0.0186], [u + 0.009, 0.0186], [u + 0.012, 0.0205]); }
  fp.push([0.364, 0.0205], [0.372, 0.0160], [0.372, 0]);
  g.lathe(fp, { at: [0, tv + 0.004], seg: 10 });
  for (const x of [-0.0105, 0.0105]) g.cyl(0.060, 0.240, 0.0018, { at: [x, 0.0225], seg: 6, m: 'steel', c: 0x9a9a9a });
  g.use('steel', 0xcfcfcf, 'bolt');
  g.rbox(-0.028, 0.038, 0.034, 0.054, 0.0120, 0.0165, { wear: 0.3 });
  trig(g, 0.028, 0.0, 0.022, { c: 0x2c2c2c });
  g.cyl(-0.019, 0.019, 0.0035, { axis: 'x', at: [-0.010, 0.004], seg: 8, m: 'metal', c: 0x3a3a3a, p: 'selector' });
  g.cyl(0.0185, 0.0192, 0.0036, { axis: 'x', at: [-0.010, 0.004], seg: 8, m: 'poly', c: 0xc0301c, p: 'selector', ch0: 0 });
  shell(g, -0.05, 0.065, [0, bore], { p: 'spare', c: C.hull });
};

// AR-15 / AR-10 platform shared by the Warden AR and the Longshot DMR
function arPlatform(g, D, v) {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd;
  g.part('charge', 'body', [0, 0.046, 0.090]).part('bolt', 'body', [0.011, 0.035, 0.0]).part('port', 'body', [0.0128, 0.0275, 0.0]).part('mag', 'body', [0, 0.016, -0.062]).part('trigger', 'body', [0, -0.004, -0.012]).part('selector', 'body', [-0.0118, 0.006, 0.030]);
  // lower
  g.use('metal', C.receiver, 'body');
  g.side([[0.098, 0.021], [0.098, -0.024, 0.003], [0.094, -0.032, 0.002], [0.026, -0.032, 0.002], [0.020, -0.008], [-0.006, -0.006], [-0.012, -0.002], [-0.060, 0.002], [-0.084, 0.008, 0.006], [-0.090, 0.021]], 0.0215, { bv: 0.0018 });
  g.side([[0.100, -0.010], [0.100, -0.032, 0.002], [0.024, -0.032, 0.002], [0.024, -0.010]], 0.0265, { bv: 0.0016 });   // magwell flare
  guard(g, -0.006, 0.026, -0.006, -0.036, 0.016, { m: 'metal', c: C.receiver });
  pgrip(g, -0.006, -0.004, 0.098, 0.040, 0.40, 0.026, { c: C.grip, swell: 0.004, tail: 0.008, tailUp: 0.002 });
  pinX(g, -0.070, 0.012, 0.0235, 0.0024, { c: 0x4a4a4a }); pinX(g, 0.088, 0.012, 0.0235, 0.0024, { c: 0x4a4a4a });
  g.cyl(0.0105, 0.0135, 0.0042, { axis: 'x', at: [0.032, -0.004], seg: 10, m: 'steel', c: 0x5a5a5a });           // mag release
  g.side([[0.016, 0.008], [0.032, 0.008, 0.002], [0.034, 0.016, 0.002], [0.020, 0.018, 0.002]], 0.003, { x: -0.0118, m: 'steel', c: 0x4a4a4a, bv: 0.0006 }); // bolt catch
  // buffer tube + stock
  g.lathe([[-0.090, 0], [-0.090, 0.0150], [-0.100, 0.0150], [-0.100, 0.0138], [-v.stockEnd + 0.03, 0.0138], [-v.stockEnd + 0.03, 0]], { at: [0, 0.032], seg: 14, m: 'metal', c: 0x3a3a3a });
  if (v.prs) {
    g.side([[-0.130, 0.050, 0.004], [-0.335, 0.056, 0.006], [-0.338, -0.074, 0.006], [-0.312, -0.074, 0.01], [-0.300, -0.040, 0.012], [-0.250, -0.012, 0.02], [-0.170, 0.012, 0.02], [-0.130, 0.016, 0.006]], 0.036,
      { m: 'poly', c: C.furniture, bv: 0.004, bs: 1, holes: [[[-0.262, 0.026, 0.008], [-0.318, 0.030, 0.008], [-0.322, -0.040, 0.008], [-0.306, -0.040, 0.008], [-0.286, 0.006, 0.01]]] });
    g.side([[-0.170, 0.068, 0.006], [-0.310, 0.072, 0.008], [-0.312, 0.054], [-0.170, 0.050]], 0.030, { m: 'poly', c: C.furniture, bv: 0.004, bs: 2 }); // cheek riser
    g.cyl(-0.022, 0.022, 0.0065, { axis: 'x', at: [-0.250, 0.050], seg: 8, m: 'metal', c: 0x3a3a3a });
    g.side([[-0.336, 0.062], [-0.350, 0.062, 0.004], [-0.352, -0.074, 0.004], [-0.337, -0.074]], 0.042, { m: 'poly', c: 0x1c1c1c, bv: 0.004, bs: 2 });
  } else {
    g.side([[-0.200, 0.052, 0.006], [-0.290, 0.054, 0.006], [-0.296, -0.050, 0.006], [-0.270, -0.050, 0.01], [-0.212, 0.012, 0.008], [-0.200, 0.014]], 0.036,
      { m: 'poly', c: C.furniture, bv: 0.004, bs: 1, holes: [[[-0.262, 0.004, 0.006], [-0.282, 0.004, 0.004], [-0.284, -0.036, 0.004], [-0.274, -0.036, 0.004]]] });
    g.side([[-0.290, 0.055], [-0.302, 0.055, 0.004], [-0.304, -0.052, 0.004], [-0.296, -0.051]], 0.040, { m: 'poly', c: 0x1c1c1c, bv: 0.004, bs: 2 });
    g.box(-0.215, -0.190, 0.010, 0.020, 0.012, { m: 'metal', c: 0x3a3a3a, bv: 0.001 });
  }
  // upper
  g.use('metal', C.receiver, 'body');
  g.sect([[-0.0125, 0], [0.0125, 0], [0.0125, 0.018, 0.003], [0.0095, 0.026], [-0.0095, 0.026], [-0.0125, 0.018, 0.003]], -0.086, 0.104, { y: 0.020, bv: 0.0015 });
  rail(g, -0.080, 0.100, 0.034, 0.0115, 0, { c: C.receiver });
  g.lathe([[-0.080, 0], [-0.080, 0.0058], [-0.074, 0.0062], [-0.050, 0.0062], [-0.050, 0]], { at: [0.0135, 0.039], seg: 10, m: 'metal', c: C.receiver });   // forward assist
  g.cyl(-0.086, -0.080, 0.0055, { at: [0.0135, 0.039], seg: 10, m: 'steel', c: 0x5a5a5a });
  g.plan([[-0.050, 0.012], [-0.030, 0.012], [-0.034, 0.0185, 0.003], [-0.046, 0.0185, 0.003]], 0.036, 0.046, { bv: 0.001, c: C.receiver }); // brass deflector
  g.rbox(-0.022, 0.044, 0.0285, 0.0425, 0.0124, 0.0128, { m: 'poly', c: BLACKOUT, wear: 0 });                    // ejection port
  // handguard
  if (v.quad) {
    g.sect([[-0.020, -0.020, 0.004], [0.020, -0.020, 0.004], [0.020, 0.020, 0.004], [-0.020, 0.020, 0.004]], 0.106, v.hgEnd, { y: bore, bv: 0.002, c: 0x2e2f33 });
    rail(g, 0.108, v.hgEnd - 0.002, bore, 0.020, 0, { c: 0x2e2f33 });
    ridges(g, 0.112, v.hgEnd - 0.030, bore - 0.013, bore + 0.013, 0.0205, 8, { m: 'poly', c: 0x1c1c1c, d: 0.0012, fill: 0.5 }); // rail covers
    g.sect([[-0.016, -0.0245], [0.016, -0.0245], [0.016, -0.0195], [-0.016, -0.0195]], 0.112, v.hgEnd - 0.006, { y: bore, m: 'poly', c: 0x1c1c1c, bv: 0.001 });
  } else {
    const oct = []; for (let i = 0; i < 8; i++) { const a = PI / 8 + (i * TAU) / 8; oct.push([Math.cos(a) * 0.0255, Math.sin(a) * 0.0255]); }
    g.sect(oct, 0.106, v.hgEnd, { y: bore, bv: 0.002, c: C.receiver });
    rail(g, v.hgEnd - 0.080, v.hgEnd - 0.002, bore, 0.0236, 0, { c: C.receiver });
    g.sect([[-0.006, 0], [0.006, 0], [0.006, 0.002], [-0.006, 0.002]], 0.108, v.hgEnd - 0.080, { y: bore + 0.0236, bv: 0.0004, c: C.receiver });
    slots(g, 0.130, v.hgEnd - 0.020, bore - 0.004, bore + 0.004, 0.0236, 6, { fill: 0.6 });
  }
  g.lathe([[0.100, 0], [0.100, 0.0170], [0.108, 0.0170], [0.108, 0]], { at: [0, bore], seg: 12, m: 'metal', c: 0x3a3a3a }); // barrel nut
  // barrel + muzzle device + front sight
  muzzleCrown(g, v.hgEnd - 0.01, end - (v.brake ? 0.065 : 0.058), 0.0082, 0.0028, [0, bore], { heat: [v.hgEnd, end] });
  if (v.brake) {
    g.lathe([[end - 0.066, 0], [end - 0.066, 0.0128], [end - 0.002, 0.0128], [end, 0.0115], [end, 0.0055], [end - 0.004, 0.0040], [end - 0.004, 0]], { at: [0, bore], seg: 12, heat: [end - 0.07, end] });
    for (let i = 0; i < 3; i++) for (const s of [1, -1]) g.rbox(end - 0.054 + i * 0.016, end - 0.050 + i * 0.013, bore - 0.0055, bore + 0.0055, s > 0 ? 0.0122 : -0.0132, s > 0 ? 0.0132 : -0.0122, { m: 'poly', c: BLACKOUT, wear: 0 });
  } else {
    g.lathe([[end - 0.058, 0], [end - 0.058, 0.0110], [end - 0.050, 0.0110], [end - 0.046, 0.0102], [end - 0.002, 0.0102], [end, 0.0094], [end, 0.0062], [end - 0.004, 0.0050], [end - 0.004, 0]], { at: [0, bore], seg: 12, heat: [end - 0.06, end] });
    for (let k = 0; k < 5; k++) g.rbox(end - 0.040, end - 0.008, bore + 0.0094, bore + 0.0106, -0.0018, 0.0018, { m: 'poly', c: BLACKOUT, wear: 0, tf: rotZ(PI / 2 + PI / 5 + (k * TAU) / 5, 0, bore) });
    g.side([[v.hgEnd + 0.008, bore + 0.005], [v.hgEnd + 0.036, bore + 0.005], [v.hgEnd + 0.030, bore + 0.040, 0.004], [v.hgEnd + 0.020, bore + 0.050], [v.hgEnd + 0.016, bore + 0.040, 0.004]], 0.012, { m: 'metal', c: C.receiver, bv: 0.0012 }); // A-frame
    g.box(v.hgEnd + 0.019, v.hgEnd + 0.022, bore + 0.040, bore + 0.054, 0.0024, { bv: 0.0003 });
    g.ring(v.hgEnd + 0.008, v.hgEnd + 0.036, 0.0084, 0.0118, { at: [0, bore], seg: 12, m: 'metal', c: C.receiver });
  }
  // optic
  if (v.scope) {
    const sv = 0.092;
    g.use('metal', 0x2a2b2e, 'body');
    g.lathe([[-0.090, 0], [-0.090, 0.0175], [-0.078, 0.0185], [-0.062, 0.0185], [-0.050, 0.0127], [0.150, 0.0127], [0.180, 0.0210], [0.238, 0.0210], [0.238, 0]], { at: [0, sv], seg: 12 });
    g.cyl(-0.0915, -0.0905, 0.0150, { at: [0, sv], seg: 12, m: 'steel', c: C.lens, ch0: 0, wear: 0 });
    g.cyl(0.2375, 0.2385, 0.0185, { at: [0, sv], seg: 12, m: 'steel', c: C.lens, ch0: 0, wear: 0 });
    g.lathe([[0, 0], [0, 0.0095], [0.019, 0.0095], [0.019, 0.0085], [0.026, 0.0085], [0.026, 0]], { axis: 'y', at: [0.045, 0], seg: 12, tf: new THREE.Matrix4().makeTranslation(0, sv, 0) });
    g.lathe([[0.0115, 0], [0.0115, 0.0085], [0.026, 0.0085], [0.026, 0]], { axis: 'x', at: [0.045, sv], seg: 12 });
    for (const u of [-0.030, 0.110]) { g.ring(u, u + 0.016, 0.0127, 0.0150, { at: [0, sv], seg: 12, m: 'metal', c: 0x3a3a3a }); g.box(u + 0.001, u + 0.015, 0.0465, sv - 0.0135, 0.018, { m: 'metal', c: 0x3a3a3a, bv: 0.0012 }); screw(g, u + 0.008, 0.050, 0.009, 0.0022); }
  } else {
    // red dot + flip-up rear sight
    const sv = 0.072;
    g.use('metal', 0x2a2b2e, 'body');
    g.box(-0.012, 0.042, 0.0465, 0.058, 0.024, { bv: 0.002 });
    g.ring(-0.016, 0.046, 0.0135, 0.0175, { at: [0, sv], seg: 12 });
    g.cyl(0.0425, 0.0435, 0.0136, { at: [0, sv], seg: 12, m: 'steel', c: C.lens, ch0: 0, wear: 0 });
    g.lathe([[0.008, 0], [0.008, 0.0060], [0.022, 0.0060], [0.022, 0]], { axis: 'y', at: [0.015, 0], seg: 10, tf: new THREE.Matrix4().makeTranslation(0, sv + 0.010, 0) });
    g.cyl(0.0175, 0.0255, 0.0050, { axis: 'x', at: [0.015, sv], seg: 10 });
    g.cyl(0.0400, 0.0408, 0.0011, { at: [0, sv], seg: 6, m: 'glow', c: C.dot, ch: 3, ch0: 0 });
    g.side([[-0.070, 0.0465], [-0.048, 0.0465], [-0.050, 0.064, 0.002], [-0.060, 0.070, 0.002], [-0.068, 0.064, 0.002]], 0.020, { bv: 0.0015, holes: [[[-0.055, 0.052, 0.002], [-0.063, 0.052, 0.002], [-0.063, 0.062], [-0.055, 0.062]]] });
  }
  // moving parts
  g.use('steel', 0x2c2c2c, 'charge');
  g.rbox(-0.100, -0.086, 0.040, 0.0465, -0.004, 0.004, { wear: 0.4 });
  g.plan([[-0.091, -0.016, 0.003], [-0.091, 0.016, 0.003], [-0.100, 0.018, 0.003], [-0.103, 0.004], [-0.103, -0.004], [-0.100, -0.018, 0.003]], 0.0405, 0.0465, { bv: 0.001 });
  g.use('steel', 0xd0d0d0, 'bolt');
  g.rbox(-0.018, 0.040, 0.030, 0.041, 0.0100, 0.0124, { wear: 0.3 });
  g.use('metal', C.receiver, 'port');
  g.rbox(-0.023, 0.045, 0.0275, 0.0430, 0.0128, 0.0138, { wear: 0.6 });
  g.cyl(-0.006, 0.008, 0.0018, { axis: 'z', at: [0.0142, 0.034], seg: 6, m: 'metal', c: C.receiver }); // port cover detent
  trig(g, 0.010, -0.004, 0.022, { c: 0x3a3a3a });
  g.use('steel', 0x4a4a4a, 'selector');
  g.side([[0.000, 0.004], [0.016, 0.006, 0.002], [0.018, 0.010, 0.002], [0.000, 0.009, 0.003], [-0.008, 0.007, 0.003]], 0.003, { x: -0.0122, bv: 0 });
  g.use(v.magPoly ? 'poly' : 'metal', C.mag, 'mag');
  const mp = v.magLen > 0.14 ? [[0.096, 0.016], [0.096, -0.040, 0.03], [0.108, -0.110, 0.04], [0.122, v.magBot + 0.004, 0.004], [0.066, v.magBot, 0.004], [0.054, -0.110, 0.04], [0.032, -0.040, 0.03], [0.032, 0.016]]
    : [[0.096, 0.016], [0.096, -0.040, 0.02], [0.100, v.magBot + 0.004, 0.004], [0.040, v.magBot, 0.004], [0.032, -0.040, 0.02], [0.032, 0.016]];
  g.side(mp, 0.0215, { bv: 0.0016 });
  if (v.magPoly) for (let i = 0; i < 4; i++) g.rbox(0.046 + i * 0.002, 0.090 + i * 0.006, -0.090 - i * 0.012, -0.086 - i * 0.012, -0.0115, 0.0115, { m: 'poly', c: C.mag, wear: 0.5 });
  else ridges(g, 0.042, 0.090, -0.070, -0.040, 0.0106, 2, { m: 'metal', c: C.mag, fill: 0.7, d: 0.0006 });
  cartridge(g, 0.044, 0.050, [0, 0.0195], 0.0048, { p: 'mag', seg: 7 });
}
R.ar = (g, D) => arPlatform(g, D, { hgEnd: 0.330, quad: true, brake: false, scope: false, prs: false, stockEnd: D.dims.stockEnd, magPoly: true, magLen: 0.16, magBot: -0.150 });
R.dmr = (g, D) => arPlatform(g, D, { hgEnd: 0.420, quad: false, brake: true, scope: true, prs: true, stockEnd: D.dims.stockEnd, magPoly: false, magLen: 0.12, magBot: -0.112 });

R.lmg = (g, D) => {
  const C = D.colors, ax = D.bore, end = D.dims.barrelEnd;
  g.part('spin', 'body', [0, ax, -0.06]).part('mag', 'body', [-0.045, -0.025, 0.0]).part('trigger', 'body', [0, -0.020, -0.030]).part('selector', 'body', [-0.038, 0.0, 0.010]);
  g.use('metal', C.body, 'body');
  g.side([[0.064, 0.074, 0.006], [0.064, -0.020, 0.006], [-0.100, -0.020, 0.006], [-0.110, 0.074, 0.008]], 0.075, { bv: 0.006, bs: 2 });
  finRing(g, -0.200, -0.110, 0.022, 0.030, 0.037, [0, 0.030], { seg: 10, m: 'metal', c: 0x3a3a3a });
  g.lathe([[-0.214, 0], [-0.214, 0.024], [-0.206, 0.031], [-0.198, 0.031], [-0.198, 0]], { at: [0, 0.030], seg: 14, m: 'metal', c: 0x3a3a3a });
  for (let k = 0; k < 4; k++) { const a = PI / 4 + (k * PI) / 2; screwY(g, 0, 0, 0, 0.0022, { tf: new THREE.Matrix4().makeTranslation(Math.cos(a) * 0.018, 0.030 + Math.sin(a) * 0.018, 0.214).multiply(new THREE.Matrix4().makeRotationX(PI / 2)) }); }
  for (const [u, v] of [[0.030, 0.060], [-0.080, 0.060], [0.030, -0.006], [-0.080, -0.006]]) screw(g, u, v, 0.0375, 0.003);
  g.rbox(0.010, 0.050, -0.012, 0.010, 0.0375, 0.0381, { m: 'poly', c: BLACKOUT, wear: 0 });                      // eject chute
  g.side([[-0.090, 0.008], [-0.010, 0.008], [-0.004, 0.016], [-0.004, 0.062], [-0.090, 0.062]], 0.0795, { bv: 0.0012, c: 0x3a3d30 }); // raised side plates
  for (let i = 0; i < 5; i++) g.rbox(-0.082 + i * 0.016, -0.074 + i * 0.016, 0.050, 0.056, 0.0397, 0.0402, { m: 'poly', c: BLACKOUT, wear: 0, both: true });
  g.side([[0.012, 0.030], [0.052, 0.030], [0.052, 0.050], [0.012, 0.050]], 0.0005, { x: 0.0378, m: 'poly', c: 0xd8a414, bv: 0 }); // warning plate
  g.lathe([[0.064, 0], [0.064, 0.036], [0.100, 0.036], [0.106, 0.032], [0.106, 0]], { at: [0, ax], seg: 16, m: 'metal', c: 0x3a3a3a });   // bearing housing
  g.side([[0.100, 0.004], [0.300, 0.004], [0.306, -0.004, 0.003], [0.300, -0.020], [0.100, -0.020]], 0.020, { m: 'steel', c: 0x8a8a8a, bv: 0.0015 }); // spine
  g.ring(0.300, 0.318, 0.031, 0.036, { at: [0, ax], seg: 16, m: 'metal', c: 0x3a3a3a });
  g.tube([[-0.06, 0.074, 0], [-0.04, 0.112, 0], [0.06, 0.112, 0], [0.08, 0.074, 0]], 0.0075, { n: 9, seg: 7, m: 'poly', c: C.poly });
  g.tube([[-0.03, 0.111, 0], [0.05, 0.111, 0]], 0.0105, { n: 2, seg: 10, m: 'grip', c: C.grip });
  g.side([[-0.090, 0.074], [-0.060, 0.074], [-0.062, 0.084, 0.002], [-0.088, 0.084, 0.002]], 0.010, { m: 'metal', c: 0x3a3a3a });
  pgrip(g, 0.000, -0.020, 0.098, 0.046, 0.30, 0.030, { c: C.grip });
  guard(g, -0.004, 0.044, -0.020, -0.048, 0.018, { c: C.poly });
  pgrip(g, 0.205, -0.020, 0.100, 0.040, -0.10, 0.030, { c: C.grip, grooves: true });
  g.tube([[0.0, 0.050, -0.0375], [-0.05, 0.060, -0.040], [-0.12, 0.050, -0.035]], 0.0045, { n: 8, seg: 6, m: 'poly', c: 0x1a1a1a });
  // rotating barrel cluster
  g.use('metal', 0x5a5a5a, 'spin');
  g.lathe([[0.100, 0], [0.100, 0.030], [0.120, 0.030], [0.124, 0.026], [0.124, 0]], { at: [0, ax], seg: 16 });
  for (let k = 0; k < 6; k++) {
    const a = PI / 2 + (k * TAU) / 6, at = [Math.cos(a) * 0.020, ax + Math.sin(a) * 0.020];
    g.lathe([[0.110, 0], [0.110, 0.0072], [end, 0.0068], [end, 0.0040], [end - 0.006, 0.0040], [end - 0.006, 0]], { at, seg: 7, heat: [0.15, end], c: 0x6a6a6a });
  }
  const clamp = (u0, u1) => { const hs = []; for (let k = 0; k < 6; k++) { const a = PI / 2 + (k * TAU) / 6; hs.push(circle(Math.cos(a) * 0.020, Math.sin(a) * 0.020, 0.0066, 6)); } g.sect(circle(0, 0, 0.029, 14), u0, u1, { y: ax, holes: hs, bv: 0, c: 0x3a3a3a }); };
  clamp(0.230, 0.242); clamp(end - 0.032, end - 0.020);
  g.cyl(0.124, end - 0.03, 0.0045, { at: [0, ax], seg: 8, c: 0x3a3a3a });
  // box magazine + feed chute
  g.use('poly', C.box, 'mag');
  g.side([[0.050, -0.025, 0.004], [0.050, -0.130, 0.006], [-0.070, -0.130, 0.006], [-0.070, -0.025, 0.004]], 0.060, { x: -0.045, bv: 0.004, bs: 2 });
  ridges(g, -0.060, 0.040, -0.120, -0.034, 0.0, 5, { both: false, m: 'poly', c: C.box, fill: 0.15, d: 0.0008 });
  g.tube([[-0.06, -0.022, -0.045], [-0.06, -0.022, -0.020], [-0.06, -0.022, 0.0], [-0.06, -0.022, 0.02]].map((p) => [p[0] + 0.07, p[1] - 0.003, p[2] - 0.045]), 0.0035, { n: 6, seg: 6, m: 'poly', c: 0x1c1c1c });
  g.rbox(-0.010, 0.010, -0.090, -0.060, -0.0765, -0.0745, { m: 'steel', c: 0x8a8a8a, wear: 0.6 });                // latch
  g.tube([[-0.005, -0.025, -0.040], [-0.004, 0.000, -0.046], [-0.002, 0.020, -0.042]], 0.013, { n: 8, seg: 8, m: 'poly', c: 0x2a2b26 }); // feed chute
  for (let i = 0; i < 4; i++) cartridge(g, -0.012, 0.024, [-0.045 + (i - 1.5) * 0.009, -0.020], 0.0036, { p: 'mag', seg: 6 });
  trig(g, 0.026, -0.020, 0.022, { m: 'poly', c: 0x1c1c1c });
  g.cyl(-0.040, -0.0375, 0.006, { axis: 'x', at: [-0.010, 0.0], seg: 10, m: 'steel', c: 0x4a4a4a, p: 'selector' });
  g.rbox(-0.022, -0.010, -0.002, 0.002, -0.041, -0.039, { m: 'steel', c: 0x4a4a4a, p: 'selector' });
};

R.gl = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd, ca = D.dims.cylAxis, rc = bore - ca;
  g.part('crane', 'body', [0.042, -0.030, -0.06]).part('cylinder', 'crane', [0, ca, -0.06]).part('trigger', 'body', [0, -0.016, -0.030]).part('spare', 'body', [0, bore, 0.0]);
  g.use('metal', C.frame, 'body');
  g.side([[0.004, 0.092, 0.004], [-0.020, 0.092, 0.006], [-0.090, 0.060, 0.01], [-0.090, 0.0], [-0.050, -0.016, 0.006], [0.000, -0.016], [0.004, -0.040, 0.004]], 0.050, { bv: 0.004, bs: 2 });
  g.box(0.000, 0.168, 0.082, 0.094, 0.028, { bv: 0.002 });                                                          // top strap
  g.box(0.000, 0.168, -0.052, -0.040, 0.030, { bv: 0.002 });                                                        // bottom strap
  g.side([[0.150, 0.094, 0.004], [0.172, 0.094, 0.004], [0.172, -0.052, 0.004], [0.150, -0.052, 0.004]], 0.044, { bv: 0.003 }); // front frame
  rail(g, 0.010, 0.160, 0.088, 0.006, 0, { c: 0x2a2b2e });
  for (const [u, v] of [[0.160, 0.080], [0.160, -0.040], [-0.040, 0.070], [-0.070, 0.010]]) screw(g, u, v, 0.022, 0.0028);
  // barrel
  g.lathe([[0.170, 0], [0.170, 0.0275], [end - 0.026, 0.0275], [end - 0.026, 0.0305], [end - 0.002, 0.0305], [end, 0.0290], [end, 0.0215], [end - 0.004, 0.0205], [end - 0.03, 0.0205], [end - 0.03, 0]], { at: [0, bore], seg: 18, heat: [0.2, end] });
  g.cyl(end - 0.0302, end - 0.0296, 0.0207, { at: [0, bore], seg: 10, m: 'poly', c: BLACKOUT, ch0: 0 });
  g.sect([[-0.011, -0.016], [0.011, -0.016], [0.011, 0.004], [-0.011, 0.004]], 0.270, 0.310, { y: bore - 0.026, bv: 0.002 });
  pgrip(g, 0.310, bore - 0.040, 0.100, 0.040, -0.10, 0.030, { c: C.grip, grooves: true });
  g.side([[end - 0.034, bore + 0.030], [end - 0.010, bore + 0.030], [end - 0.014, bore + 0.046, 0.003], [end - 0.024, bore + 0.046]], 0.006, { bv: 0.001 }); // front sight
  g.side([[-0.016, 0.098], [0.022, 0.098], [0.018, 0.124, 0.002], [0.000, 0.124, 0.002]], 0.022, { bv: 0.0015, holes: [[[0.004, 0.102], [0.014, 0.102], [0.012, 0.110], [0.006, 0.110]], [[0.004, 0.113], [0.012, 0.113], [0.011, 0.120], [0.005, 0.120]]] }); // ladder sight
  // grip, guard, stock
  g.use('poly', C.poly, 'body');
  pgrip(g, 0.000, -0.016, 0.098, 0.046, 0.30, 0.030, { c: C.grip, grooves: true });
  guard(g, -0.004, 0.046, -0.016, -0.046, 0.018, { c: C.poly });
  g.lathe([[-0.090, 0], [-0.090, 0.015], [-0.240, 0.015], [-0.240, 0]], { at: [0, 0.030], seg: 12, m: 'metal', c: 0x3a3a3a });
  g.side([[-0.180, 0.066, 0.006], [-0.318, 0.070, 0.006], [-0.320, -0.040, 0.006], [-0.290, -0.040, 0.008], [-0.190, 0.008, 0.01]], 0.034,
    { bv: 0.004, bs: 1, holes: [[[-0.212, 0.050, 0.008], [-0.298, 0.054, 0.008], [-0.300, -0.024, 0.006], [-0.282, -0.024, 0.008], [-0.212, 0.024, 0.008]]] });
  g.side([[-0.318, 0.071], [-0.332, 0.071, 0.004], [-0.334, -0.042, 0.004], [-0.319, -0.041]], 0.040, { c: 0x1a1a1a, bv: 0.004, bs: 2 });
  // crane + revolving drum with six rounds
  g.use('metal', 0x3a3a3a, 'crane');
  g.sect([[0.050, -0.040, 0.006], [0.036, -0.024, 0.006], [0.004, ca - 0.010, 0.006], [-0.004, ca + 0.006, 0.006], [0.010, ca + 0.004, 0.006], [0.054, -0.026, 0.006]], 0.134, 0.150, { bv: 0.0015 });
  g.cyl(0.130, 0.152, 0.008, { at: [0, ca], seg: 10 });
  g.use('metal', 0x4a4c48, 'cylinder');
  const holes = [], centres = [];
  for (let k = 0; k < 6; k++) { const a = PI / 2 + (k * TAU) / 6, cx = Math.cos(a) * rc, cy = Math.sin(a) * rc; centres.push([cx, ca + cy]); holes.push(circle(cx, cy, 0.0210, 9, a)); }
  g.sect(fluted(0.0600, 6, 0.006, PI / 2 + PI / 6, 4), 0.006, 0.130, { y: ca, holes, bv: 0, cs: 1 });
  for (const [a0, a1] of [[0.006, 0.010], [0.126, 0.130]]) g.lathe([[a0, 0.050], [a0, 0.0585], [a1, 0.0605], [a1, 0.050]], { at: [0, ca], seg: 18 }); // chamfer rims
  g.cyl(0.0, 0.134, 0.0085, { at: [0, ca], seg: 10, m: 'steel', c: 0x9a9a9a });
  for (const at of centres) {
    g.cyl(0.0035, 0.0075, 0.0212, { at, seg: 9, m: 'brass', c: 0xffffff, ch0: 0.0005 });
    g.lathe([[0.112, 0], [0.112, 0.0205], [0.124, 0.0196], [0.133, 0.0140], [0.137, 0]], { at, seg: 9, m: 'poly', c: C.round, wear: 0.4 });
  }
  trig(g, 0.026, -0.016, 0.022, { m: 'poly', c: 0x1c1c1c });
  // spare: one 40 mm round
  g.lathe([[0.004, 0], [0.004, 0.0222], [0.008, 0.0222], [0.0085, 0.0205], [0.052, 0.0205], [0.052, 0]], { at: [0, bore], seg: 14, m: 'brass', c: 0xffffff, p: 'spare' });
  g.lathe([[0.052, 0], [0.052, 0.0205], [0.072, 0.0200], [0.086, 0.0160], [0.096, 0.008], [0.098, 0]], { at: [0, bore], seg: 14, m: 'poly', c: C.round, p: 'spare' });
  g.ring(0.054, 0.060, 0.0198, 0.0207, { at: [0, bore], seg: 14, m: 'brass', c: 0xd8b040, p: 'spare' });
};

R.xbow = (g, D) => {
  const C = D.colors, av = D.bore, end = D.dims.railEnd, nock = 0.120;
  const tipL = [-0.250, av, -0.385], nockP = [0, av, -nock];
  g.part('limbL', 'body', [-0.034, av, -0.440]).part('limbR', 'body', [0.034, av, -0.440]).part('string', 'body', [0, av, -nock]).part('mag', 'body', [0, av, -nock]).part('trigger', 'body', [0, -0.004, -0.030]).part('selector', 'body', [0, 0.030, 0.0]);
  g.use('metal', C.rail, 'body');
  g.side([[-0.060, 0.030], [end, 0.030], [end, 0.046, 0.002], [-0.060, 0.046, 0.002]], 0.030, { bv: 0.0018 });
  g.rbox(0.0, end - 0.01, 0.0458, 0.0464, -0.0025, 0.0025, { m: 'poly', c: BLACKOUT, wear: 0 });
  slots(g, 0.150, 0.390, 0.034, 0.042, 0.015, 6, { fill: 0.5 });
  g.sect([[-0.042, 0.008, 0.004], [0.042, 0.008, 0.004], [0.040, 0.064, 0.006], [-0.040, 0.064, 0.006]], end - 0.02, end + 0.035, { bv: 0.003, m: 'metal', c: 0x2a2b2e }); // riser
  g.tube([[end + 0.03, 0.014, 0.034], [end + 0.075, 0.000, 0.034], [end + 0.10, -0.004, 0.0], [end + 0.075, 0.000, -0.034], [end + 0.03, 0.014, -0.034]], 0.0045, { n: 16, seg: 6, m: 'metal', c: 0x2a2b2e }); // stirrup
  g.box(0.105, 0.135, 0.046, 0.056, 0.012, { m: 'metal', c: 0x2a2b2e, bv: 0.0015 });                                // latch
  rail(g, -0.050, 0.060, 0.056, 0.000, 0, { c: 0x2a2b2e });
  g.use('poly', C.stock, 'body');
  g.side([[0.110, 0.030], [-0.060, 0.030], [-0.060, -0.004], [0.110, -0.004, 0.004]], 0.038, { bv: 0.003 });
  g.side([[0.160, 0.030], [0.330, 0.030], [0.326, 0.004, 0.006], [0.170, 0.004, 0.006]], 0.040, { bv: 0.004, bs: 2 });       // fore-end
  ridges(g, 0.190, 0.310, 0.010, 0.024, 0.020, 8, { m: 'poly', c: C.stock });
  guard(g, -0.004, 0.044, -0.004, -0.034, 0.018, { c: C.stock });
  pgrip(g, 0.000, -0.004, 0.098, 0.046, 0.30, 0.030, { c: C.grip, grooves: true });
  g.side([[-0.060, 0.046, 0.004], [-0.320, 0.054, 0.006], [-0.322, -0.068, 0.006], [-0.290, -0.068, 0.01], [-0.110, -0.004, 0.01], [-0.060, -0.004]], 0.036,
    { bv: 0.004, bs: 2, holes: [[[-0.110, 0.036, 0.008], [-0.290, 0.040, 0.01], [-0.292, -0.050, 0.008], [-0.272, -0.050, 0.01], [-0.120, 0.006, 0.008]]] });
  g.side([[-0.320, 0.055], [-0.334, 0.055, 0.004], [-0.336, -0.070, 0.004], [-0.321, -0.069]], 0.040, { c: 0x111111, bv: 0.004, bs: 2 });
  // red dot
  g.use('metal', 0x2a2b2e, 'body');
  g.box(-0.020, 0.040, 0.0625, 0.074, 0.022, { bv: 0.002 });
  g.ring(-0.024, 0.044, 0.012, 0.0155, { at: [0, 0.087], seg: 14 });
  g.cyl(0.0425, 0.0435, 0.0122, { at: [0, 0.087], seg: 12, m: 'steel', c: 0x0c1a2c, ch0: 0, wear: 0 });
  // limbs (recurve, cams) + string skinned between the limb tips and the nock
  const limb = [[end + 0.032, 0.026], [end + 0.020, 0.10, 0.04], [end - 0.010, 0.190, 0.04], [end - 0.040, 0.250, 0.012], [end - 0.052, 0.247, 0.004], [end - 0.026, 0.186, 0.04], [end + 0.000, 0.10, 0.04], [end + 0.012, 0.026]];
  g.plan(limb.map(([u, x, r]) => [u, -x, r]), av - 0.007, av + 0.007, { m: 'poly', c: C.limb, p: 'limbL', both: true, mp: 'limbR', bv: 0.002 });
  g.lathe([[-0.009, 0], [-0.009, 0.017], [-0.006, 0.019], [0.006, 0.019], [0.009, 0.017], [0.009, 0]], { axis: 'y', at: [-tipL[2], tipL[0]], seg: 12, m: 'metal', c: 0x8a8a8a, p: 'limbL', both: true, mp: 'limbR', tf: new THREE.Matrix4().makeTranslation(0, av, 0) });
  g.tube([[-tipL[2], av, tipL[0]], [nock + (-tipL[2] - nock) * 0.5, av, tipL[0] * 0.5], [nock, av, -0.004]], 0.0017, { n: 8, seg: 4, m: 'poly', c: C.string, p: 'string', both: true, blend: { a: 'limbL', b: 'string', p0: tipL, p1: nockP }, mblend: { a: 'limbR' } });
  g.cyl(nock - 0.003, nock + 0.003, 0.003, { axis: 'x', at: [nock, av], seg: 6, m: 'poly', c: C.string, p: 'string', tf: new THREE.Matrix4().makeScale(1, 1, 1) });
  g.tube([[nock, av, -0.008], [nock, av, 0.008]], 0.0024, { n: 2, seg: 6, m: 'poly', c: 0x111111, p: 'string' });
  // bolt (mag): carbon shaft, vanes, explosive head with a blinking LED
  g.use('poly', 0x1a1a1a, 'mag');
  g.cyl(nock + 0.002, end + 0.050, 0.0042, { at: [0, av], seg: 8 });
  g.cyl(nock - 0.004, nock + 0.004, 0.0046, { at: [0, av], seg: 8, c: C.vane });
  for (let k = 0; k < 3; k++) g.side([[nock + 0.012, av + 0.004], [nock + 0.066, av + 0.004], [nock + 0.060, av + 0.014, 0.004], [nock + 0.026, av + 0.016, 0.006]], 0.0009, { bv: 0.0002, c: k ? 0xe8e8e8 : C.vane, tf: rotZ((k * TAU) / 3, 0, av) });
  g.lathe([[end + 0.050, 0], [end + 0.050, 0.0068], [end + 0.078, 0.0068], [end + 0.096, 0.0028], [end + 0.104, 0]], { at: [0, av], seg: 10, m: 'metal', c: 0x5a5a5a });
  g.ring(end + 0.054, end + 0.066, 0.0066, 0.0072, { at: [0, av], seg: 10, m: 'poly', c: C.tip });
  g.cyl(-0.0074, -0.0066, 0.0016, { axis: 'x', at: [end + 0.072, av], seg: 6, m: 'glow', c: 0xff3020, ch: 0, ch0: 0 });
  trig(g, 0.026, -0.004, 0.022, { m: 'poly', c: 0x1c1c1c });
  g.rbox(-0.010, 0.006, 0.030, 0.036, -0.003, 0.003, { m: 'steel', c: 0x6a6a6a, p: 'selector' });
};

R.flame = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.nozzleEnd;
  g.part('mag', 'body', [0, -0.034, -0.16]).part('trigger', 'body', [0, 0.012, -0.030]).part('vent', 'body', [0, bore + 0.030, -0.40]);
  g.use('metal', C.body, 'body');
  g.lathe([[-0.130, 0], [-0.130, 0.018], [-0.122, 0.024], [0.200, 0.024], [0.214, 0.018], [0.222, 0.016], [0.222, 0]], { at: [0, bore], seg: 16 });
  finRing(g, -0.110, -0.050, 0.020, 0.024, 0.0268, [0, bore], { seg: 12, m: 'metal', c: C.body });
  g.lathe([[-0.150, 0], [-0.150, 0.010], [-0.142, 0.012], [-0.130, 0.012], [-0.130, 0]], { at: [0, bore], seg: 10, m: 'steel', c: 0x9a9a9a });
  g.cyl(-0.024, 0.024, 0.004, { axis: 'x', at: [-0.146, bore], seg: 6, m: 'steel', c: 0x9a9a9a });                // valve T handle
  g.side([[0.180, 0.020], [0.180, 0.012], [-0.060, 0.012], [-0.060, 0.020]], 0.030, { bv: 0.002 });
  // nozzle + heat shield + igniter
  g.use('steel', 0xa8a8a8, 'body');
  g.lathe([[0.222, 0], [0.222, 0.0160], [0.300, 0.0145], [0.520, 0.0120], [0.545, 0.0150], [end - 0.004, 0.0150], [end, 0.0130], [end, 0.0070], [end - 0.014, 0.0050], [end - 0.014, 0]], { at: [0, bore], seg: 14, heat: [0.32, end] });
  g.cyl(end - 0.0144, end - 0.0138, 0.0052, { at: [0, bore], seg: 8, m: 'poly', c: BLACKOUT, ch0: 0 });
  g.sect(arc(0, 0, 0.0255, 0.0285, -0.55, PI + 0.55, 14), 0.250, 0.500, { y: bore, bv: 0.001, cs: 1, m: 'metal', c: 0x7a7a7a, heat: [0.4, 0.6] });
  for (let r = 0; r < 3; r++) slots(g, 0.262, 0.488, -0.0018, 0.0018, 0.0285, 9, { fill: 0.45, both: false, tf: rotZ(PI / 2 + (r - 1) * 0.62, 0, 0).premultiply(new THREE.Matrix4().makeTranslation(0, bore, 0)) });
  g.box(0.530, 0.572, bore - 0.026, bore - 0.014, 0.014, { m: 'metal', c: 0x3a3a3a, bv: 0.0015 });
  g.cyl(0.560, 0.574, 0.0026, { at: [0, bore - 0.017], seg: 6, m: 'steel', c: 0xbababa });
  g.cyl(0.574, 0.579, 0.0030, { at: [0, bore - 0.017], seg: 6, m: 'glow', c: 0x58a8ff, ch: 0, ch0: 0 });           // pilot light
  g.tube([[0.540, bore - 0.020, 0.006], [0.40, bore - 0.020, 0.010], [0.24, bore - 0.010, 0.020]], 0.0022, { n: 10, seg: 5, m: 'poly', c: 0x111111 }); // igniter lead
  // gauge on the left
  g.cyl(-0.031, -0.024, 0.014, { axis: 'x', at: [0.120, bore + 0.006], seg: 14, m: 'steel', c: 0x9a9a9a });
  g.cyl(-0.0318, -0.0310, 0.0118, { axis: 'x', at: [0.120, bore + 0.006], seg: 14, m: 'poly', c: C.gauge, ch0: 0 });
  g.rbox(0.118, 0.122, bore + 0.002, bore + 0.015, -0.0322, -0.0318, { m: 'poly', c: 0xb02010, wear: 0 });
  g.cyl(-0.024, -0.018, 0.004, { axis: 'x', at: [0.120, bore + 0.006], seg: 8, m: 'brass', c: 0xffffff });
  // grips
  g.use('poly', C.poly, 'body');
  pgrip(g, 0.000, 0.012, 0.098, 0.046, 0.30, 0.030, { c: C.grip, grooves: true });
  guard(g, -0.004, 0.044, 0.012, -0.018, 0.018, { c: C.poly });
  g.sect([[-0.012, -0.012], [0.012, -0.012], [0.012, 0.004], [-0.012, 0.004]], 0.330, 0.380, { y: bore - 0.018, bv: 0.002 });
  pgrip(g, 0.375, bore - 0.028, 0.100, 0.040, -0.12, 0.030, { c: C.grip, grooves: true });
  // fuel tank (mag) with straps, valve and hose
  g.use('poly', C.tank, 'mag');
  g.lathe([[0.030, 0], [0.030, 0.024], [0.036, 0.034], [0.046, 0.0395], [0.290, 0.0395], [0.300, 0.034], [0.306, 0.024], [0.306, 0]], { at: [0, -0.034], seg: 16 });
  for (const u of [0.080, 0.250]) g.ring(u, u + 0.012, 0.0390, 0.0415, { at: [0, -0.034], seg: 16, m: 'metal', c: 0x3a3a3a });
  g.lathe([[0.004, 0], [0.004, 0.008], [0.014, 0.008], [0.014, 0.006], [0.024, 0.006], [0.024, 0]], { axis: 'y', at: [0.280, 0], seg: 10, m: 'brass', c: 0xffffff });
  g.cyl(-0.012, 0.012, 0.0028, { axis: 'x', at: [0.280, 0.024], seg: 6, m: 'brass', c: 0xffffff });
  g.tube([[0.280, 0.020, 0.0], [0.270, 0.026, 0.024], [0.230, 0.030, 0.026], [0.200, 0.030, 0.020]], 0.0045, { n: 10, seg: 6, m: 'poly', c: 0x1a1a1a });
  g.lathe([[0.030, 0], [0.030, 0.006], [0.022, 0.006], [0.022, 0]], { at: [0, -0.034], seg: 8, m: 'brass', c: 0xffffff });
  hazard(g, 0.120, 0.200, -0.040, -0.026, 0.0398, 6, { c: 0xd8a414, p: 'mag' });
  trig(g, 0.026, 0.012, 0.022, { m: 'poly', c: 0x1c1c1c });
  // vent (heat-shield flap at the top)
  g.sect(arc(0, 0, 0.0290, 0.0305, PI / 2 - 0.5, PI / 2 + 0.5, 6), 0.400, 0.490, { y: bore, bv: 0.0005, cs: 1, m: 'metal', c: 0x5a5a5a, p: 'vent' });
};

R.machete = (g, D) => {
  const C = D.colors, L = D.dims.bladeLen + 0.085;
  g.use('steel', C.blade, 'body');
  g.side([[0.0, 0.014], [0.10, 0.016], [0.40, 0.022, 0.06], [L - 0.06, 0.018, 0.04], [L, 0.006], [L - 0.03, -0.014, 0.02], [L - 0.14, -0.036, 0.08], [0.20, -0.032], [0.030, -0.022], [0.0, -0.016]], 0.0048, { bv: 0.0021, heat: 0 });
  g.box(0.150, L - 0.10, 0.008, 0.011, 0.0052, { c: 0xd8d8d8, bv: 0.0008 });                                       // fuller edge
  g.side([[-0.004, 0.020], [0.010, 0.019, 0.002], [0.012, -0.024, 0.003], [-0.004, -0.024]], 0.022, { m: 'metal', c: 0x3a3a3a, bv: 0.0025, bs: 2 });   // bolster
  g.side([[-0.004, 0.016], [-0.060, 0.018, 0.02], [-0.104, 0.016, 0.01], [-0.116, 0.010, 0.006], [-0.118, -0.020, 0.006], [-0.100, -0.024, 0.008], [-0.060, -0.017, 0.02], [-0.030, -0.022, 0.01], [-0.004, -0.019]], 0.026,
    { m: 'grip', c: C.handle, bv: 0.006, bs: 2, holes: [[[-0.103, 0.004], [-0.111, 0.004], [-0.111, -0.004], [-0.103, -0.004]]] });
  for (const u of [-0.020, -0.050, -0.080]) g.cyl(0.0125, 0.0139, 0.0034, { axis: 'x', at: [u, -0.001], seg: 10, m: 'brass', c: C.rivet, both: true });
  ridges(g, -0.095, -0.010, -0.020, -0.018, 0.0, 8, { both: false, m: 'grip', c: C.handle, d: 0.0004 });
};

R.katana = (g, D) => {
  const C = D.colors, L = D.dims.bladeLen;
  g.part('emitter', 'body', [0, 0, -0.08]);
  g.use('metal', C.hilt, 'body');
  g.lathe([[-0.130, 0], [-0.130, 0.012], [-0.126, 0.017], [-0.112, 0.018], [-0.108, 0.0155], [0.060, 0.0155], [0.064, 0.019], [0.070, 0.019], [0.070, 0]], { seg: 14 });
  for (let i = 0; i < 9; i++) g.ring(-0.100 + i * 0.017, -0.092 + i * 0.017, 0.0154, 0.0172, { seg: 12, m: 'grip', c: C.wrap });
  g.cyl(-0.138, -0.128, 0.008, { seg: 8, m: 'glow', c: 0x66e0ff, ch: 0 });
  for (let k = 0; k < 3; k++) screw(g, 0.040, 0, 0.0155, 0.0024, { both: false, tf: rotZ((k * TAU) / 3, 0, 0) });
  g.use('metal', C.metal, 'emitter');
  g.lathe([[0.068, 0], [0.068, 0.020], [0.074, 0.024], [0.094, 0.024], [0.100, 0.016], [0.106, 0.010], [0.106, 0]], { seg: 16 });
  for (let i = 0; i < 4; i++) g.ring(0.076 + i * 0.005, 0.079 + i * 0.005, 0.0235, 0.0255, { seg: 16, m: 'brass', c: 0xd07a3a });
  for (let k = 0; k < 3; k++) g.side([[0.080, 0.022], [0.120, 0.016, 0.004], [0.128, 0.020], [0.100, 0.030, 0.006]], 0.004, { m: 'metal', c: C.hilt, tf: rotZ(PI / 2 + (k * TAU) / 3 - PI / 2, 0, 0) });
  g.use('glow', 0x66e0ff, 'body');
  g.side([[0.100, 0.010], [L * 0.6, 0.012], [L - 0.04, 0.009, 0.04], [L + 0.10, 0.0], [L - 0.04, -0.006], [0.100, -0.008]], 0.006, { bv: 0.0025, bs: 2, ch: 0 });
};

// ---- energy weapons: heavy industrial prototypes
function energyFrame(g, D, o) { // receiver block, grip, guard, trigger, cell, rear screws: shared by the energy guns
  const C = D.colors;
  g.part('trigger', 'body', [0, -0.004, -0.030]).part('cell', 'body', [0, -0.008, o.cellU != null ? -o.cellU : -0.075]).part('selector', 'body', [-0.024, 0.008, 0.012]);
  g.use('poly', C.grip, 'body');
  pgrip(g, 0.000, -0.004, 0.098, 0.046, 0.30, 0.032, { c: C.grip, grooves: true, swell: 0.004 });
  guard(g, -0.004, 0.046, -0.004, -0.036, 0.020, { m: 'metal', c: 0x2a2b2e });
  trig(g, 0.026, -0.004, 0.022, { m: 'metal', c: 0x3a3a3a });
  g.side([[0.0, 0.004], [0.018, 0.006, 0.003], [0.016, 0.012, 0.003], [-0.004, 0.010, 0.003]], 0.003, { x: -0.0255, m: 'metal', c: 0x6a6a6a, p: 'selector', bv: 0 });
  // energy cell: armoured case, glowing charge window, contacts
  const cu = o.cellU != null ? o.cellU : 0.075, cl = o.cellLen || 0.070, cw = o.cellW || 0.034, cd = o.cellDrop || 0.060;
  g.use('poly', 0x2a2c30, 'cell');
  g.side([[cu + cl / 2, -0.004], [cu + cl / 2, -cd, 0.006], [cu - cl / 2, -cd, 0.006], [cu - cl / 2, -0.004]], cw, { bv: 0.003, bs: 2 });
  for (let i = 0; i < 5; i++) { const v0 = -cd + 0.016 + i * 0.0062; g.rbox(cu - 0.008, cu + 0.008, v0, v0 + 0.0042, -cw / 2 - 0.0007, cw / 2 + 0.0007, { m: 'glow', c: D.glow, ch: 1, wear: 0 }); }  // LED charge bar
  g.side([[cu - 0.012, -cd + 0.012], [cu + 0.012, -cd + 0.012], [cu + 0.012, -cd + 0.050], [cu - 0.012, -cd + 0.050]], cw + 0.0008, { m: 'poly', c: 0x0c0d0e, bv: 0.0004 });
  ridges(g, cu - cl / 2 + 0.006, cu - 0.016, -cd + 0.012, -0.010, cw / 2, 4, { m: 'poly', c: 0x2a2c30, p: 'cell' });
  ridges(g, cu + 0.018, cu + cl / 2 - 0.004, -cd + 0.012, -0.010, cw / 2, 4, { m: 'poly', c: 0x2a2c30, p: 'cell' });
  g.side([[cu + cl / 2 + 0.002, -cd + 0.008], [cu - cl / 2 - 0.002, -cd + 0.008], [cu - cl / 2 - 0.002, -cd - 0.004, 0.003], [cu + cl / 2 + 0.002, -cd - 0.004, 0.003]], cw + 0.004, { m: 'metal', c: 0x5a5a5a, bv: 0.0015 });
  hazard(g, cu - cl / 2 + 0.006, cu + cl / 2 - 0.006, -cd + 0.0005, -cd + 0.0075, cw / 2 + 0.0019, 6, { c: C.hazard || 0xd8a414, p: 'cell' });
}

R.plasma = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd;
  energyFrame(g, D, { cellU: 0.075 });
  g.part('vent', 'body', [-0.026, bore + 0.030, -0.27]).part('vent2', 'body', [0.026, bore + 0.030, -0.27]);
  g.use('poly', C.shell, 'body');
  g.side([[-0.130, 0.004, 0.006], [0.165, 0.004, 0.004], [0.178, 0.020, 0.004], [0.178, 0.072, 0.006], [0.110, 0.086, 0.01], [-0.060, 0.086, 0.01], [-0.120, 0.074, 0.01], [-0.136, 0.040, 0.008]], 0.052, { bv: 0.005, bs: 2 });
  g.side([[0.030, 0.016], [0.160, 0.016], [0.168, 0.026], [0.168, 0.066], [0.040, 0.066]], 0.0545, { m: 'poly', c: C.panel, bv: 0.002 });   // side armour panel
  slots(g, 0.062, 0.150, 0.026, 0.056, 0.0272, 5, { fill: 0.4 });
  for (const [u, v] of [[0.040, 0.022], [0.158, 0.022], [0.040, 0.060], [0.158, 0.060]]) screw(g, u, v, 0.0272, 0.0026);
  hazard(g, -0.120, -0.050, 0.010, 0.020, 0.0262, 5, { c: C.hazard });
  g.side([[-0.130, 0.040], [-0.200, 0.046, 0.006], [-0.232, 0.044, 0.004], [-0.232, -0.040, 0.004], [-0.200, -0.040, 0.01], [-0.130, 0.010]], 0.044, { bv: 0.004, bs: 1, holes: [[[-0.150, 0.030, 0.006], [-0.200, 0.032, 0.006], [-0.204, -0.024, 0.006], [-0.150, 0.000, 0.006]]] }); // stock
  g.side([[-0.230, 0.046], [-0.242, 0.046, 0.004], [-0.244, -0.042, 0.004], [-0.231, -0.041]], 0.048, { c: 0x161616, bv: 0.004, bs: 2 });
  rail(g, -0.080, 0.140, 0.086, 0.0, 0, { c: 0x2a2b2e });
  g.side([[-0.040, 0.096], [0.000, 0.096], [-0.002, 0.104, 0.002], [-0.036, 0.104, 0.002]], 0.020, { m: 'metal', c: 0x2a2b2e }); // rear sight block
  g.cyl(-0.004, 0.030, 0.0042, { at: [0, 0.101], seg: 8, m: 'metal', c: 0x2a2b2e });
  g.cyl(-0.0395, -0.0385, 0.0035, { at: [0, 0.101], seg: 6, m: 'glow', c: D.glow, ch: 3, ch0: 0 });
  g.rbox(-0.128, -0.115, 0.050, 0.066, -0.016, 0.016, { m: 'glow', c: D.glow, ch: 1, wear: 0 });                   // rear charge readout
  // accelerator: inner barrel, coils, glowing core, fins, muzzle emitter
  g.use('steel', 0xb0b0b0, 'body');
  g.cyl(0.170, end - 0.040, 0.0085, { at: [0, bore], seg: 10, heat: [0.2, end] });
  g.cyl(0.176, 0.364, 0.0125, { at: [0, bore], seg: 12, m: 'glow', c: D.glow, ch: 0 });
  for (let i = 0; i < 5; i++) { const u = 0.190 + i * 0.034; g.lathe([[u, 0.0125], [u, 0.019], [u + 0.002, 0.021], [u + 0.014, 0.021], [u + 0.016, 0.019], [u + 0.016, 0.0125]], { at: [0, bore], seg: 10, m: 'brass', c: C.coil, heat: [0.18, 0.4] }); }
  for (const y of [bore - 0.024, bore + 0.020]) g.box(0.170, 0.370, y, y + 0.004, 0.030, { m: 'metal', c: 0x3a3a3a, bv: 0.0008 });
  g.side([[0.170, bore - 0.024], [0.372, bore - 0.024], [0.372, bore + 0.024], [0.170, bore + 0.024]], 0.006, { x: 0, m: 'metal', c: 0x2a2b2e, bv: 0.001 }); // spine plate under the core
  finRing(g, 0.364, 0.388, 0.008, 0.014, 0.024, [0, bore], { seg: 8, m: 'steel', c: 0x9a9a9a, heat: 1 });
  g.lathe([[0.388, 0], [0.388, 0.022], [0.404, 0.022], [end - 0.004, 0.017], [end, 0.015], [end, 0.010], [end - 0.010, 0.008], [end - 0.010, 0]], { at: [0, bore], seg: 12, m: 'metal', c: 0x5a5a5a, heat: [0.39, end] });
  g.ring(end - 0.010, end - 0.004, 0.0082, 0.0100, { at: [0, bore], seg: 12, m: 'glow', c: D.glow, ch: 0 });
  g.tube([[0.130, 0.004, 0.018], [0.150, -0.006, 0.026], [0.200, bore - 0.018, 0.024], [0.250, bore - 0.020, 0.018]], 0.0035, { n: 8, seg: 5, m: 'poly', c: 0x1a1a1a, both: true });
  // vents: hinged armour flaps over the coils
  for (const [p, s] of [['vent', -1], ['vent2', 1]]) {
    g.sect(arc(0, 0, 0.0255, 0.0285, s < 0 ? PI / 2 + 0.1 : -0.2, s < 0 ? PI + 0.2 : PI / 2 - 0.1, 6), 0.180, 0.362, { y: bore, bv: 0.0008, cs: 1, m: 'poly', c: C.shell, p });
    for (let i = 0; i < 4; i++) g.rbox(0.196 + i * 0.042, 0.216 + i * 0.042, bore + 0.0285, bore + 0.0291, -0.006, 0.006, { m: 'poly', c: BLACKOUT, p, wear: 0, tf: rotZ(s * 0.75, 0, bore) });
  }
};

R.lance = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd;
  energyFrame(g, D, { cellU: -0.150, cellLen: 0.090, cellW: 0.036, cellDrop: 0.056 });
  g.part('vent', 'body', [0, bore + 0.034, -0.20]);
  g.use('poly', C.shell, 'body');
  g.side([[-0.300, 0.040, 0.006], [-0.100, 0.064, 0.02], [0.180, 0.064, 0.008], [0.200, 0.044, 0.006], [0.200, 0.010, 0.004], [0.050, 0.004], [-0.100, 0.004], [-0.110, -0.004], [-0.200, -0.004], [-0.300, -0.050, 0.008]], 0.050, { bv: 0.005, bs: 2 });
  g.side([[-0.300, 0.042], [-0.330, 0.046, 0.004], [-0.334, -0.054, 0.004], [-0.301, -0.051]], 0.052, { m: 'poly', c: C.dark, bv: 0.004, bs: 2 });
  g.side([[0.020, 0.012], [0.170, 0.012], [0.186, 0.030], [0.170, 0.056], [0.020, 0.056]], 0.0525, { m: 'poly', c: C.dark, bv: 0.002 });
  slots(g, 0.040, 0.160, 0.020, 0.048, 0.0262, 8, { fill: 0.35 });
  hazard(g, -0.280, -0.160, 0.030, 0.042, 0.0252, 8, { c: 0xd8a414 });
  for (const [u, v] of [[0.030, 0.018], [0.160, 0.018], [0.030, 0.050], [0.160, 0.050]]) screw(g, u, v, 0.0262, 0.0025);
  rail(g, -0.120, 0.160, 0.064, 0.0, 0, { c: 0x2a2b2e });
  g.box(-0.060, 0.040, 0.074, 0.088, 0.024, { m: 'metal', c: 0x2a2b2e, bv: 0.002 });                                   // optic housing
  g.ring(-0.064, 0.044, 0.013, 0.016, { at: [0, 0.094], seg: 14, m: 'metal', c: 0x2a2b2e });
  g.cyl(0.0425, 0.0435, 0.013, { at: [0, 0.094], seg: 12, m: 'steel', c: 0x0c1a2c, ch0: 0, wear: 0 });
  // focusing column: twin emitter prongs around a glowing lens tube, cooling rings
  g.use('steel', 0xa0a0a0, 'body');
  g.cyl(0.190, end - 0.030, 0.0050, { at: [0, bore], seg: 8, m: 'glow', c: D.glow, ch: 0 });
  for (const s of [1, -1]) g.side([[0.190, bore + s * 0.014], [end - 0.010, bore + s * 0.012], [end, bore + s * 0.017, 0.004], [end - 0.030, bore + s * 0.024, 0.006], [0.200, bore + s * 0.026]].map(([u, v]) => [u, v]), 0.016, { bv: 0.002, bs: 2, heat: [0.4, end] });
  for (let i = 0; i < 5; i++) { const u = 0.230 + i * 0.075; g.ring(u, u + 0.012, 0.0052, 0.030, { at: [0, bore], seg: 8, m: 'metal', c: 0x3a3a3a, heat: [0.3, end] }); }
  for (let i = 0; i < 4; i++) { const u = 0.250 + i * 0.075; g.ring(u, u + 0.046, 0.0052, 0.0100, { at: [0, bore], seg: 8, m: 'brass', c: C.coil }); }
  g.ring(end - 0.012, end - 0.002, 0.004, 0.0085, { at: [0, bore], seg: 12, m: 'glow', c: D.glow, ch: 1 });
  g.tube([[0.180, 0.010, 0.020], [0.240, bore - 0.026, 0.020], [0.420, bore - 0.026, 0.020]], 0.003, { n: 8, seg: 5, m: 'poly', c: 0x1a1a1a, both: true });
  g.use('poly', C.dark, 'vent');
  g.sect(arc(0, 0, 0.031, 0.034, 0.35, PI - 0.35, 8), 0.190, 0.236, { y: bore, bv: 0.0008, cs: 1 });
};

R.arc = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd;
  energyFrame(g, D, { cellU: 0.075 });
  g.part('vent', 'body', [0, bore, -0.44]);
  g.use('poly', C.shell, 'body');
  g.side([[-0.120, 0.004, 0.006], [0.175, 0.004, 0.006], [0.180, 0.086, 0.01], [-0.060, 0.090, 0.02], [-0.126, 0.064, 0.012]], 0.060, { bv: 0.006, bs: 2 });
  slots(g, -0.090, 0.000, 0.030, 0.064, 0.0302, 6, { fill: 0.4 });
  hazard(g, 0.040, 0.160, 0.008, 0.020, 0.0302, 8, { c: C.hazard });
  for (const [u, v] of [[-0.100, 0.020], [0.160, 0.020], [0.160, 0.070]]) screw(g, u, v, 0.0302, 0.003);
  // capacitor bank on top
  for (let i = 0; i < 3; i++) {
    const at = [(i - 1) * 0.019, 0.104];
    g.lathe([[-0.050, 0], [-0.050, 0.0085], [0.100, 0.0085], [0.104, 0.006], [0.104, 0]], { at, seg: 10, m: 'metal', c: 0x5a5e66 });
    g.ring(-0.010, 0.050, 0.0086, 0.0090, { at, seg: 8, m: 'glow', c: D.glow, ch: 1 });
  }
  g.box(-0.056, 0.110, 0.088, 0.096, 0.060, { m: 'metal', c: 0x2a2b2e, bv: 0.002 });
  for (const u of [-0.040, 0.090]) g.sect([[-0.032, 0.094], [0.032, 0.094], [0.032, 0.112, 0.004], [-0.032, 0.112, 0.004]], u, u + 0.008, { m: 'metal', c: 0x2a2b2e, bv: 0.001 });
  // toroidal copper coils on an insulated column
  g.cyl(0.170, 0.430, 0.012, { at: [0, bore], seg: 12, m: 'poly', c: C.ceramic });
  for (let i = 0; i < 4; i++) {
    const u = 0.196 + i * 0.054, r = 0.036 - i * 0.003, prof = [];
    for (let k = 0; k <= 4; k++) { const a = PI - (k / 4) * TAU * 0.5 - PI / 2; prof.push([u + 0.012 + Math.sin(a) * 0.012, 0.012 + (r - 0.012) * 0.5 + Math.cos(a) * ((r - 0.012) * 0.5)]); }
    g.lathe([[u, 0.012], ...prof, [u + 0.024, 0.012]], { at: [0, bore], seg: 10, m: 'brass', c: C.coil, heat: [0.2, 0.45] });
    g.ring(u + 0.030, u + 0.044, 0.012, 0.0165, { at: [0, bore], seg: 8, m: 'poly', c: C.ceramic });
  }
  g.ring(0.420, 0.434, 0.010, 0.030, { at: [0, bore], seg: 14, m: 'metal', c: 0x3a3a3a });
  // three-prong emitter (vent: prongs open with state.vent) + arc ball
  for (let k = 0; k < 3; k++) {
    const a = PI / 2 + (k * TAU) / 3, cx = Math.cos(a) * 0.022, cy = bore + Math.sin(a) * 0.022;
    g.tube([[0.430, cy, cx], [0.470, bore + Math.sin(a) * 0.030, Math.cos(a) * 0.030], [end - 0.004, bore + Math.sin(a) * 0.018, Math.cos(a) * 0.018]], 0.0034, { n: 8, seg: 5, m: 'steel', c: 0xbfbfbf, p: 'vent', heat: [0.45, end] });
    g.cyl(end - 0.012, end, 0.0052, { at: [Math.cos(a) * 0.018, bore + Math.sin(a) * 0.018], seg: 8, m: 'poly', c: C.ceramic, p: 'vent' });
  }
  g.lathe([[0.452, 0], [0.454, 0.008], [0.462, 0.0115], [0.472, 0.008], [0.476, 0]], { at: [0, bore], seg: 12, m: 'glow', c: D.glow, ch: 1 });
  g.tube([[0.150, 0.088, 0.022], [0.200, 0.080, 0.032], [0.300, bore + 0.028, 0.030]], 0.0035, { n: 8, seg: 5, m: 'poly', c: 0x1a1a1a, both: true });
};

R.cryo = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.nozzleEnd;
  energyFrame(g, D, { cellU: -9 });
  // here the "cell" is the cryo canister on top: rebuild its pivot there (energyFrame put a lower cell at u = 9 m away; drop it)
  g.pieces = g.pieces.filter((p) => p.p !== 'cell'); g.parts.cell.pivot = [0, 0.104, 0.02];
  g.part('vent', 'body', [0, bore, -0.33]);
  g.use('poly', C.shell, 'body');
  g.side([[-0.120, 0.004, 0.006], [0.150, 0.004, 0.004], [0.160, 0.020, 0.004], [0.160, 0.064, 0.006], [-0.100, 0.072, 0.01], [-0.126, 0.050, 0.008]], 0.054, { bv: 0.005, bs: 2 });
  g.side([[-0.100, 0.012], [0.040, 0.012], [0.040, 0.058], [-0.090, 0.062]], 0.0555, { m: 'poly', c: C.dark, bv: 0.002 });
  slots(g, -0.080, 0.030, 0.022, 0.052, 0.0279, 6, { fill: 0.4 });
  for (const [u, v] of [[-0.090, 0.016], [0.030, 0.016], [0.030, 0.054], [0.140, 0.040]]) screw(g, u, v, 0.0272, 0.0026);
  for (const u of [-0.060, 0.090]) g.sect([[-0.016, 0.066], [0.016, 0.066], [0.020, 0.090, 0.004], [-0.020, 0.090, 0.004]], u, u + 0.012, { m: 'metal', c: 0x3a3a3a, bv: 0.001 });
  // compressor ribs + nozzle + frost fins
  g.use('steel', 0xb8bcc0, 'body');
  finRing(g, 0.160, 0.250, 0.022, 0.018, 0.027, [0, bore], { seg: 10 });
  g.lathe([[0.250, 0], [0.250, 0.018], [0.320, 0.015], [0.350, 0.022], [end - 0.004, 0.030], [end, 0.028], [end, 0.020], [end - 0.010, 0.012], [end - 0.010, 0]], { at: [0, bore], seg: 16, m: 'metal', c: 0x6a7076 });
  g.cyl(end - 0.0104, end - 0.0098, 0.0125, { at: [0, bore], seg: 10, m: 'glow', c: D.glow, ch: 0, ch0: 0 });
  g.use('steel', 0xc8ccd0, 'vent');
  for (let k = 0; k < 4; k++) g.side([[0.330, bore + 0.014], [0.380, bore + 0.022], [end - 0.010, bore + 0.036, 0.004], [0.370, bore + 0.034, 0.004], [0.330, bore + 0.022]], 0.003, { bv: 0.0006, tf: rotZ(PI / 4 + (k * PI) / 2 - PI / 2, 0, bore) });
  g.tube([[0.120, 0.092, -0.010], [0.180, 0.084, -0.030], [0.230, bore + 0.024, -0.026], [0.270, bore + 0.014, -0.016]], 0.0055, { n: 12, seg: 7, m: 'poly', c: C.hose });
  g.tube([[0.120, 0.092, 0.010], [0.180, 0.084, 0.030], [0.230, bore + 0.024, 0.026], [0.270, bore + 0.014, 0.016]], 0.0055, { n: 12, seg: 7, m: 'poly', c: C.hose });
  g.use('poly', C.dark, 'body');
  g.sect([[-0.012, -0.012], [0.012, -0.012], [0.012, 0.004], [-0.012, 0.004]], 0.180, 0.226, { y: bore - 0.018, bv: 0.002 });
  pgrip(g, 0.222, bore - 0.028, 0.100, 0.042, -0.12, 0.030, { c: C.grip, grooves: true });
  // canister (cell) on top: steel bottle with a frost window
  g.use('metal', 0xc8ccd0, 'cell');
  g.lathe([[-0.100, 0], [-0.100, 0.016], [-0.092, 0.024], [0.110, 0.024], [0.118, 0.016], [0.118, 0]], { at: [0, 0.104], seg: 14 });
  for (const s of [1, -1]) g.rbox(-0.050, 0.070, 0.098, 0.110, s > 0 ? 0.0236 : -0.0246, s > 0 ? 0.0246 : -0.0236, { m: 'glow', c: D.glow, ch: 1, wear: 0 });
  for (const s of [1, -1]) for (let i = 0; i < 5; i++) g.rbox(-0.046 + i * 0.024, -0.042 + i * 0.024, 0.097, 0.111, s > 0 ? 0.0244 : -0.0250, s > 0 ? 0.0250 : -0.0244, { m: 'metal', c: 0x3a3a3a, wear: 0.3 });
  for (const u of [-0.072, 0.086]) g.ring(u, u + 0.008, 0.024, 0.0262, { at: [0, 0.104], seg: 14, m: 'metal', c: 0x3a3a3a });
  g.lathe([[0.118, 0], [0.118, 0.010], [0.134, 0.010], [0.134, 0.006], [0.140, 0.006], [0.140, 0]], { at: [0, 0.104], seg: 10, m: 'brass', c: 0xffffff });
  g.cyl(-0.110, -0.100, 0.012, { at: [0, 0.104], seg: 10, m: 'poly', c: 0x1a1a1a });
  hazard(g, -0.092, -0.064, 0.0985, 0.1095, 0.0246, 4, { c: 0x2f7fbf, p: 'cell' });
};

R.rail = (g, D) => {
  const C = D.colors, bore = D.bore, end = D.dims.barrelEnd;
  energyFrame(g, D, { cellU: 0.080, cellLen: 0.064 });
  g.use('poly', C.shell, 'body');
  g.side([[-0.150, 0.004, 0.006], [0.150, 0.004, 0.004], [0.160, 0.020], [0.160, 0.074, 0.006], [-0.100, 0.080, 0.01], [-0.150, 0.068, 0.008]], 0.050, { bv: 0.005, bs: 2 });
  g.side([[-0.150, 0.066], [-0.350, 0.050, 0.006], [-0.352, -0.050, 0.006], [-0.326, -0.050, 0.01], [-0.200, -0.004, 0.01], [-0.150, 0.004]], 0.038,
    { m: 'poly', c: C.dark, bv: 0.004, bs: 1, holes: [[[-0.180, 0.048, 0.008], [-0.326, 0.040, 0.008], [-0.330, -0.032, 0.008], [-0.310, -0.032, 0.01], [-0.200, 0.014, 0.008]]] });
  g.side([[-0.350, 0.051], [-0.364, 0.051, 0.004], [-0.366, -0.052, 0.004], [-0.351, -0.051]], 0.042, { c: 0x111111, bv: 0.004, bs: 2 });
  hazard(g, -0.130, -0.030, 0.010, 0.020, 0.0252, 8, { c: 0xd8a414 });
  for (const [u, v] of [[-0.130, 0.040], [0.140, 0.020], [0.140, 0.064], [0.020, 0.070]]) screw(g, u, v, 0.0252, 0.0026);
  // capacitor packs on both sides with charge glow
  for (const s of [1, -1]) {
    g.side([[0.000, 0.014], [0.150, 0.014], [0.150, 0.064], [0.000, 0.064]], 0.014, { x: s * 0.030, m: 'metal', c: 0x3a3e46, bv: 0.002 });
    for (let i = 0; i < 4; i++) { g.rbox(0.012 + i * 0.035, 0.040 + i * 0.035, 0.020, 0.058, s > 0 ? 0.0368 : -0.0374, s > 0 ? 0.0374 : -0.0368, { m: 'metal', c: 0x24262a, wear: 0.4 }); g.rbox(0.014 + i * 0.035, 0.038 + i * 0.035, 0.050, 0.053, s > 0 ? 0.0372 : -0.0376, s > 0 ? 0.0376 : -0.0372, { m: 'glow', c: D.glow, ch: 1, wear: 0 }); }
  }
  // twin rails with spacers, glowing gap
  g.use('metal', 0x5a5e66, 'body');
  for (const s of [1, -1]) {
    g.side([[0.150, bore + s * 0.008], [end, bore + s * 0.008], [end, bore + s * 0.016, 0.002], [end - 0.020, bore + s * 0.026, 0.004], [0.150, bore + s * 0.026]], 0.020, { bv: 0.0018, heat: [0.3, end] });
    g.box(0.150, end - 0.010, bore + s * 0.0085, bore + s * 0.0095, 0.0215, { m: 'brass', c: C.coil, bv: 0.0002 });
  }
  g.box(0.155, end - 0.004, bore - 0.0055, bore + 0.0055, 0.004, { m: 'glow', c: D.glow, ch: 1, bv: 0.0008 });
  for (let i = 0; i < 4; i++) { const u = 0.220 + i * 0.140; g.sect([[-0.016, -0.030, 0.004], [0.016, -0.030, 0.004], [0.016, 0.030, 0.004], [-0.016, 0.030, 0.004]], u, u + 0.016, { y: bore, m: 'poly', c: C.dark, bv: 0.002, holes: [[[-0.006, -0.010], [0.006, -0.010], [0.006, 0.010], [-0.006, 0.010]]] }); screw(g, u + 0.008, bore + 0.020, 0.016, 0.0022); }
  // scope
  g.use('metal', 0x2a2b2e, 'body');
  rail(g, -0.090, 0.140, 0.080, 0.0, 0, { c: 0x2a2b2e });
  g.lathe([[-0.080, 0], [-0.080, 0.016], [-0.064, 0.016], [-0.050, 0.0115], [0.080, 0.0115], [0.100, 0.018], [0.140, 0.018], [0.140, 0]], { at: [0, 0.110], seg: 14 });
  g.cyl(0.1395, 0.1405, 0.016, { at: [0, 0.110], seg: 12, m: 'steel', c: C.lens, ch0: 0, wear: 0 });
  g.cyl(-0.0805, -0.0795, 0.014, { at: [0, 0.110], seg: 12, m: 'steel', c: C.lens, ch0: 0, wear: 0 });
  for (const u of [-0.030, 0.060]) g.box(u, u + 0.014, 0.0836, 0.100, 0.016, { bv: 0.0012 });
};

R.disc = (g, D) => {
  const C = D.colors, bore = D.bore, Rd = D.dims.discR;
  energyFrame(g, D, { cellU: 0.065 });
  g.part('spin', 'body', [0, bore, -0.240]);
  g.use('poly', C.shell, 'body');
  g.side([[-0.100, 0.004, 0.006], [0.130, 0.004, 0.004], [0.140, 0.020], [0.140, 0.078, 0.006], [-0.080, 0.084, 0.01], [-0.110, 0.050, 0.008]], 0.056, { bv: 0.005, bs: 2 });
  hazard(g, -0.080, 0.040, 0.010, 0.022, 0.0282, 8, { c: C.hazard });
  for (const [u, v] of [[-0.090, 0.030], [0.120, 0.020], [0.120, 0.070], [0.000, 0.074]]) screw(g, u, v, 0.0282, 0.003);
  // wide launcher housing: top and bottom plates with a slot for the disc, motor hub, side grip
  g.use('metal', C.dark, 'body');
  const hp = [[0.130, -0.050], [0.300, -0.085, 0.03], [0.340, -0.060, 0.02], [0.344, 0.060, 0.02], [0.300, 0.085, 0.03], [0.130, 0.050]];
  g.plan(hp, bore + 0.009, bore + 0.017, { bv: 0.002 });
  g.plan(hp, bore - 0.017, bore - 0.009, { bv: 0.002 });
  for (const s of [1, -1]) g.side([[0.130, bore - 0.017], [0.300, bore - 0.017], [0.300, bore + 0.017], [0.130, bore + 0.017]], 0.008, { x: s * 0.084, bv: 0.0015 });
  g.cyl(-0.0005, 0.0225, 0.022, { axis: 'y', at: [0.240, 0], seg: 12, m: 'metal', c: 0x5a5a5a, tf: new THREE.Matrix4().makeTranslation(0, bore + 0.006, 0) }); // motor hub cap
  g.ring(0.0, 0.004, 0.022, 0.026, { axis: 'y', at: [0.240, 0], seg: 12, m: 'glow', c: D.glow, ch: 0, tf: new THREE.Matrix4().makeTranslation(0, bore + 0.017, 0) });
  for (let k = 0; k < 6; k++) { const a = (k * TAU) / 6; screwY(g, 0.240 + Math.cos(a) * 0.034, Math.sin(a) * 0.034, bore + 0.017, 0.0022); }
  g.tube([[0.150, bore + 0.006, -0.084], [0.165, bore + 0.006, -0.112], [0.240, bore + 0.006, -0.112], [0.255, bore + 0.006, -0.084]], 0.009, { n: 12, seg: 8, m: 'grip', c: C.grip });
  rail(g, -0.060, 0.120, 0.084, 0.0, 0, { c: 0x2a2b2e });
  g.side([[-0.050, 0.094], [-0.010, 0.094], [-0.012, 0.102, 0.002], [-0.046, 0.102, 0.002]], 0.018, { m: 'metal', c: 0x2a2b2e });
  // spinning saw disc
  g.use('steel', C.blade, 'spin');
  const teeth = []; for (let k = 0; k < 18; k++) { const a = (k * TAU) / 18; teeth.push([0.240 + Math.cos(a) * Rd, Math.sin(a) * Rd], [0.240 + Math.cos(a + 0.18) * (Rd - 0.008), Math.sin(a + 0.18) * (Rd - 0.008)]); }
  g.plan(teeth, bore - 0.0015, bore + 0.0015, { bv: 0.0006, heat: 0.6, holes: [circle(0.240, 0, 0.012, 8).map(([u, x]) => [u, x])] });
  for (let k = 0; k < 4; k++) { const a = (k * TAU) / 4 + 0.4; g.plan(circle(0.240 + Math.cos(a) * 0.040, Math.sin(a) * 0.040, 0.008, 8).map(([u, x]) => [u, x]), bore + 0.0012, bore + 0.0018, { bv: 0, m: 'poly', c: BLACKOUT }); }
  g.cyl(-0.010, 0.010, 0.013, { axis: 'y', at: [0.240, 0], seg: 12, m: 'metal', c: 0x3a3a3a, tf: new THREE.Matrix4().makeTranslation(0, bore, 0) });
};

R.orb = (g, D) => {
  const C = D.colors, bore = D.bore, cr = D.dims.coreR;
  energyFrame(g, D, { cellU: -0.090, cellLen: 0.080, cellW: 0.040 });
  g.part('spin', 'body', [0, bore, -0.30]);
  g.use('poly', C.shell, 'body');
  g.side([[-0.150, 0.004, 0.006], [0.160, 0.004, 0.006], [0.180, 0.030, 0.01], [0.180, 0.090, 0.01], [0.100, 0.112, 0.02], [-0.080, 0.112, 0.02], [-0.150, 0.080, 0.01]], 0.066, { bv: 0.006, bs: 2 });
  g.side([[-0.150, 0.080], [-0.270, 0.060, 0.006], [-0.272, -0.050, 0.006], [-0.246, -0.050, 0.01], [-0.170, 0.004, 0.01]], 0.040, { m: 'poly', c: C.dark, bv: 0.004, bs: 2 });
  g.side([[-0.270, 0.061], [-0.284, 0.061, 0.004], [-0.286, -0.052, 0.004], [-0.271, -0.051]], 0.044, { c: 0x111111, bv: 0.004, bs: 2 });
  hazard(g, -0.130, -0.020, 0.012, 0.024, 0.0332, 8, { c: C.hazard });
  slots(g, 0.020, 0.150, 0.040, 0.090, 0.0332, 8, { fill: 0.35 });
  for (const [u, v] of [[-0.130, 0.060], [0.150, 0.020], [0.150, 0.090], [0.000, 0.100]]) screw(g, u, v, 0.0332, 0.003);
  rail(g, -0.060, 0.120, 0.112, 0.0, 0, { c: 0x2a2b2e });
  g.side([[-0.050, 0.122], [-0.010, 0.122], [-0.012, 0.130, 0.002], [-0.046, 0.130, 0.002]], 0.018, { m: 'metal', c: 0x2a2b2e });
  // containment cage: four struts from the receiver to a muzzle ring, core inside, emitter rings spinning around it
  g.use('metal', 0x5a5a5a, 'body');
  for (let k = 0; k < 4; k++) { const a = PI / 4 + (k * PI) / 2; g.tube([[0.170, bore + Math.sin(a) * 0.036, Math.cos(a) * 0.036], [0.300, bore + Math.sin(a) * 0.058, Math.cos(a) * 0.058], [0.410, bore + Math.sin(a) * 0.034, Math.cos(a) * 0.034]], 0.0045, { n: 8, seg: 6, heat: [0.25, 0.4] }); }
  g.lathe([[0.400, 0.020], [0.400, 0.040], [0.410, 0.042], [0.420, 0.036], [0.420, 0.024], [0.410, 0.020]], { at: [0, bore], seg: 18, m: 'metal', c: 0x3a3a3a });
  g.ring(0.405, 0.418, 0.016, 0.0205, { at: [0, bore], seg: 14, m: 'glow', c: D.glow, ch: 0 });
  g.lathe([[0.170, 0], [0.170, 0.042], [0.190, 0.040], [0.200, 0.020], [0.204, 0]], { at: [0, bore], seg: 18, m: 'metal', c: 0x3a3a3a });
  const sph = []; for (let k = 0; k <= 8; k++) { const a = (k / 8) * PI; sph.push([0.300 - Math.cos(a) * cr, Math.sin(a) * cr]); }
  g.lathe(sph, { at: [0, bore], seg: 12, m: 'glow', c: D.glow, ch: 1 });
  g.cyl(0.200, 0.272, 0.006, { at: [0, bore], seg: 8, m: 'brass', c: C.coil });
  g.use('brass', C.coil, 'spin');
  for (const [u, r] of [[0.250, 0.048], [0.300, 0.052], [0.350, 0.048]]) {
    g.lathe([[u - 0.006, r - 0.004], [u - 0.006, r], [u - 0.003, r + 0.004], [u + 0.003, r + 0.004], [u + 0.006, r], [u + 0.006, r - 0.004], [u - 0.006, r - 0.004]], { at: [0, bore], seg: 14, heat: [0.2, 0.4] });
    for (let k = 0; k < 3; k++) { const a = (k * TAU) / 3 + u * 20; g.rbox(u - 0.004, u + 0.004, bore + r + 0.003, bore + r + 0.007, -0.004, 0.004, { m: 'glow', c: D.glow, ch: 0, tf: rotZ(a, 0, bore), p: 'spin' }); }
  }
};

export const GUN_IDS = Object.keys(R);
/** Debug: triangle count per recipe piece (heaviest first), to keep each gun inside its budget. */
export function gunPieces(weaponId, lod = false) {
  const g = new Builder(weaponId, lod); R[weaponId](g, GUN_MODELS[weaponId]);
  const out = g.pieces.map((p, i) => ({ i, m: p.m, p: p.p, tris: p.geo.attributes.position.count / 3 })).sort((a, b) => b.tris - a.tris);
  for (const p of g.pieces) p.geo.dispose(); return out;
}

// ===================================================================================================== assets (cached)
const MAT_KEYS = ['metal', 'steel', 'poly', 'grip', 'wood', 'brass', 'glow'];
const assets = new Map();
const _col = new THREE.Color();

function vertexHeat(heat, z) { if (!heat) return 0; if (typeof heat === 'number') return heat; return Math.min(1, Math.max(0, (-z - heat[0]) / (heat[1] - heat[0]))); }
function mergePieces(list, mode, boneIdx, origin) {
  let n = 0; for (const p of list) n += p.geo.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), wear = new Float32Array(n);
  const one = mode === 'display' ? new Float32Array(n * 3) : new Float32Array(n);
  const si = boneIdx ? new Uint16Array(n * 4) : null, sw = boneIdx ? new Float32Array(n * 4) : null;
  const ox = origin ? origin[0] : 0, oy = origin ? origin[1] : 0, oz = origin ? origin[2] : 0;
  let o = 0;
  for (const p of list) {
    const P = p.geo.attributes.position.array, N = p.geo.attributes.normal.array, W = p.geo.attributes.wear.array, cnt = P.length / 3;
    if (Array.isArray(p.c)) _col.setRGB(p.c[0], p.c[1], p.c[2]); else _col.setHex(p.c);
    if (mode === 'display' && GUN_COMMON.displayColor[p.m] != null) { const k = new THREE.Color(GUN_COMMON.displayColor[p.m]); _col.multiply(k); }
    const ia = boneIdx ? boneIdx[p.blend ? p.blend.a : p.p] : 0, ib = boneIdx && p.blend ? boneIdx[p.blend.b] : 0;
    let dx = 0, dy = 0, dz = 0, dd = 1;
    if (p.blend) { dx = p.blend.p1[0] - p.blend.p0[0]; dy = p.blend.p1[1] - p.blend.p0[1]; dz = p.blend.p1[2] - p.blend.p0[2]; dd = dx * dx + dy * dy + dz * dz || 1; }
    for (let i = 0; i < cnt; i++, o++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      pos[o * 3] = x - ox; pos[o * 3 + 1] = y - oy; pos[o * 3 + 2] = z - oz;
      nor[o * 3] = N[i * 3]; nor[o * 3 + 1] = N[i * 3 + 1]; nor[o * 3 + 2] = N[i * 3 + 2];
      col[o * 3] = _col.r; col[o * 3 + 1] = _col.g; col[o * 3 + 2] = _col.b; wear[o] = W[i];
      if (mode === 'held') one[o] = vertexHeat(p.heat, z);
      else if (mode === 'glow') one[o] = p.ch;
      else if (mode === 'display') { one[o * 3] = GUN_COMMON.displayMetal[p.m]; one[o * 3 + 1] = GUN_COMMON.displayRough[p.m]; one[o * 3 + 2] = p.m === 'glow' ? 0.9 : 0; }
      if (si) {
        if (p.blend) { let w = ((x - p.blend.p0[0]) * dx + (y - p.blend.p0[1]) * dy + (z - p.blend.p0[2]) * dz) / dd; w = Math.min(1, Math.max(0, w)); si[o * 4] = ia; si[o * 4 + 1] = ib; sw[o * 4] = 1 - w; sw[o * 4 + 1] = w; }
        else { si[o * 4] = ia; sw[o * 4] = 1; }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('wear', new THREE.BufferAttribute(wear, 1));
  if (mode === 'held' || mode === 'static') g.setAttribute('gunHeat', new THREE.BufferAttribute(one, 1));
  if (mode === 'glow') g.setAttribute('gunGch', new THREE.BufferAttribute(one, 1));
  if (mode === 'display') g.setAttribute('gunPbr', new THREE.BufferAttribute(one, 3));
  if (si) { g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); }
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}
function byMaterial(list) { const m = new Map(); for (const p of list) { let a = m.get(p.m); if (!a) { a = []; m.set(p.m, a); } a.push(p); } return m; }

function getAsset(id) {
  let A = assets.get(id); if (A) return A;
  const D = GUN_MODELS[id], recipe = R[id];
  if (!D || !recipe) throw new Error(`gun models: no recipe for weapon "${id}"`);
  const g = new Builder(id); recipe(g, D);
  const boneIdx = {}; g.order.forEach((n, i) => { boneIdx[n] = i; });
  for (const p of g.pieces) for (const n of [p.p, p.blend && p.blend.a, p.blend && p.blend.b]) if (n && boneIdx[n] === undefined) throw new Error(`gun models: ${id} uses undeclared part "${n}"`);
  const heldPieces = g.pieces.filter((p) => p.p !== 'spare');
  const held = [];
  for (const k of MAT_KEYS) { const list = heldPieces.filter((p) => p.m === k); if (list.length) held.push({ key: k, geo: mergePieces(list, k === 'glow' ? 'glow' : 'held', boneIdx) }); }
  // spare: the 'spare' part, else the part named by data.spare (pieces on it, plus blends into it)
  let spare = null;
  const sp = g.pieces.some((p) => p.p === 'spare') ? 'spare' : D.spare;
  if (sp && g.parts[sp]) {
    const list = g.pieces.filter((p) => p.p === sp), origin = g.parts[sp].pivot, geos = [];
    for (const [k, l] of byMaterial(list)) geos.push({ key: k, geo: mergePieces(l, k === 'glow' ? 'glow' : 'static', null, origin) });
    spare = { geos, part: sp };
  }
  const displayGeo = mergePieces(heldPieces, 'display', null);
  A = { id, D, parts: g.parts, order: g.order, held, spare, displayGeo, triangles: held.reduce((s, h) => s + h.geo.attributes.position.count / 3, 0) };
  for (const p of g.pieces) p.geo.dispose();
  assets.set(id, A);
  return A;
}

// cheap wall-rack model (GUN_COMMON.displayLod): the recipe rebuilt coarse, baked like the display gun. Cached per weapon.
function displayLodGeo(A) {
  if (A.displayLodGeo) return A.displayLodGeo;
  const g = new Builder(A.id, true); R[A.id](g, A.D);
  const list = g.pieces.filter((p) => p.p !== 'spare');
  A.displayLodGeo = mergePieces(list, 'display', null);
  for (const p of g.pieces) p.geo.dispose();
  return A.displayLodGeo;
}

// ===================================================================================================== materials
let samples = GUN_COMMON.triSamples;
export function setGunQuality(q) { samples = q && q.name === 'low' ? 1 : GUN_COMMON.triSamples; }

const BASES = {
  metal: (n) => triplanar(materials.gunmetal(), GUN_COMMON.triScale.metal, { samples: n }),
  steel: (n) => triplanar(materials.slideSteel(), GUN_COMMON.triScale.steel, { samples: n }),
  poly: (n) => triplanar(materials.polymer(0xffffff), GUN_COMMON.triScale.poly, { samples: n }),
  grip: (n) => triplanar(materials.grip(0xffffff), GUN_COMMON.triScale.grip, { samples: n }),
  wood: (n) => triplanar(materials.frameWood(), GUN_COMMON.triScale.wood, { samples: n }),
  brass: (n) => triplanar(materials.brass(), GUN_COMMON.triScale.brass, { samples: n }),
};
const V_PARS = 'attribute float gunHeat;\nvarying float vGunHeat;\n'; // gun-space position / normal: the triplanar base's vTriPos / vTriNrm (no extra varyings)
const V_PARS_D = 'attribute vec3 gunPbr;\nvarying vec3 vGunPbr;\n';
const F_PARS = /* glsl */`
uniform float uGunHeat; uniform float uGunBare; uniform float uGunAlbMax; uniform vec4 uGunRough; uniform vec4 uGunFx; uniform vec3 uGunEtch; uniform vec3 uGunFinA; uniform vec3 uGunFinB; uniform vec3 uGunHeatC; uniform vec4 uGunHeatK;
varying float vGunHeat; uniform float uTriScale;
#define vGunPos ( vTriPos / uTriScale )
#define vGunNrm vTriNrm
float gunHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float gunNoise( vec3 x ) { vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( gunHash( i ), gunHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( gunHash( i + vec3( 0, 1, 0 ) ), gunHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( gunHash( i + vec3( 0, 0, 1 ) ), gunHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( gunHash( i + vec3( 0, 1, 1 ) ), gunHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }
float gunCircuit( vec2 p, vec3 wp ) {   // sparse PCB-like traces: broken horizontal runs, a few vertical jogs, pads; in patches
  float zone = smoothstep( 0.5, 0.66, gunNoise( wp * 16.0 ) );
  if ( zone <= 0.0 ) return 0.0;
  vec2 c = floor( p ), f = fract( p ) - 0.5, w = fwidth( p ) * 1.5;
  float run = gunHash( vec3( 0.0, c.y, 3.0 ) ), gap = gunHash( vec3( floor( c.x / 6.0 ), c.y, 5.0 ) );
  float lh = ( run < 0.28 && gap > 0.3 ) ? 1.0 - smoothstep( 0.06, 0.06 + w.y, abs( f.y ) ) : 0.0;
  float col = gunHash( vec3( c.x, 0.0, 9.0 ) ), gap2 = gunHash( vec3( c.x, floor( c.y / 4.0 ), 11.0 ) );
  float lv = ( col < 0.1 && gap2 > 0.45 ) ? 1.0 - smoothstep( 0.06, 0.06 + w.x, abs( f.x ) ) : 0.0;
  float pd = ( run < 0.28 && gunHash( vec3( c, 13.0 ) ) > 0.9 ) ? 1.0 - smoothstep( 0.24, 0.24 + w.x, length( f ) ) : 0.0;
  return max( max( lh, lv ), pd ) * zone * ( 1.0 - smoothstep( 0.35, 0.8, max( w.x, w.y ) ) );
}
`;
const F_COLOR = /* glsl */`
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
  #ifdef TRI_WEAR
    // the texture's own blotchy wear is compressed under an albedo ceiling (uniform factory finish); edge wear is kept
    diffuseColor.rgb = mix( min( diffuseColor.rgb, vec3( uGunAlbMax ) ), diffuseColor.rgb, triWear );
    diffuseColor.rgb *= mix( vColor.rgb, vec3( 1.0 ), triWear * uGunBare );   // worn paint / finish shows the bare material
  #else
    diffuseColor.rgb *= vColor.rgb;
  #endif
#endif
`;
const F_FX = /* glsl */`
#include <emissivemap_fragment>
{
  #ifdef TRI_WEAR
    roughnessFactor = mix( roughnessFactor, mix( uGunRough.x, roughnessFactor, triWear ), uGunRough.y );   // even out the texture's glossy wear blotches
    metalnessFactor = mix( metalnessFactor, mix( uGunRough.z, metalnessFactor, triWear ), uGunRough.w );
  #endif
  float gFin = uGunFx.y * smoothstep( 0.3, 0.8, metalnessFactor );
  if ( gFin > 0.0 ) {
    float gn = gunNoise( vGunPos * 55.0 ) * 0.65 + gunNoise( vGunPos * 180.0 ) * 0.35;
    vec3 gt = mix( uGunFinA, uGunFinB, smoothstep( 0.32, 0.68, gn ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, gt * ( 0.55 + 1.1 * dot( diffuseColor.rgb, vec3( 0.333 ) ) ), gFin );
  }
  if ( uGunFx.x > 0.0 ) {
    vec3 ga = abs( vGunNrm );
    vec2 gp = ( ga.x > ga.y && ga.x > ga.z ) ? vGunPos.zy : ( ga.y > ga.z ? vGunPos.xz : vGunPos.xy );
    float ge = gunCircuit( gp * uGunHeatK.w, vGunPos );
    float gpl = 0.55 + 0.45 * sin( uGunFx.w * uGunFx.z + vGunPos.z * 55.0 );
    totalEmissiveRadiance += uGunEtch * ge * uGunFx.x * gpl;
    diffuseColor.rgb *= 1.0 - 0.55 * ge * min( uGunFx.x, 1.0 );
  }
  float gh = clamp( uGunHeat * vGunHeat, 0.0, 1.0 );
  totalEmissiveRadiance += uGunHeatC * ( gh * gh * uGunHeatK.x ) + vec3( uGunHeatK.y, uGunHeatK.z, 0.2 ) * pow( gh, 4.0 ) * 2.0;
}
`;
const F_DISPLAY = /* glsl */`
#include <emissivemap_fragment>
metalnessFactor = mix( vGunPbr.x, metalnessFactor, 0.0 );
roughnessFactor = clamp( roughnessFactor * vGunPbr.y, 0.06, 1.0 );
totalEmissiveRadiance += diffuseColor.rgb * vGunPbr.z;
`;
function swap(src, needle, rep) { if (!src.includes(needle)) throw new Error(`gun models: shader chunk "${needle}" not found`); return src.replace(needle, rep); }

function makeUniforms() {
  return {
    uGunHeat: { value: 0 }, uGunFx: { value: new THREE.Vector4() }, uGunEtch: { value: new THREE.Color() }, uGunFinA: { value: new THREE.Color() }, uGunFinB: { value: new THREE.Color() },
    uGunHeatC: { value: new THREE.Color().fromArray(GUN_COMMON.heatColor) }, uGunHeatK: { value: new THREE.Vector4(GUN_COMMON.heatGain, GUN_COMMON.heatWhite[1], GUN_COMMON.heatWhite[2], 220) }, // x heat gain, yz white-hot g/b, w etch scale
  };
}
function litMaterial(key, n, U, display) {
  const base = BASES[key](n), m = base.clone(), prev = base.onBeforeCompile, baseKey = base.customProgramCacheKey();
  m.vertexColors = true; m.name = `${base.name}${display ? '.display' : '.gun'}`;
  m.onBeforeCompile = (shader, renderer) => {
    prev.call(base, shader, renderer);
    let v = shader.vertexShader, f = shader.fragmentShader;
    if (display) {
      v = swap(v, '#include <common>', `#include <common>\n${V_PARS_D}`); v = swap(v, '#include <begin_vertex>', '#include <begin_vertex>\nvGunPbr = gunPbr;');
      f = swap(f, '#include <common>', '#include <common>\nvarying vec3 vGunPbr;\n'); f = swap(f, '#include <emissivemap_fragment>', F_DISPLAY);
    } else {
      for (const k in U) shader.uniforms[k] = U[k];
      v = swap(v, '#include <common>', `#include <common>\n${V_PARS}`); v = swap(v, '#include <begin_vertex>', '#include <begin_vertex>\nvGunHeat = gunHeat;');
      shader.uniforms.uGunBare = { value: GUN_COMMON.bareWear[key] || 0 };
      shader.uniforms.uGunAlbMax = { value: GUN_COMMON.albedoMax[key] != null ? GUN_COMMON.albedoMax[key] : 10 };
      const rf = GUN_COMMON.flatten[key]; shader.uniforms.uGunRough = { value: rf ? new THREE.Vector4(...rf) : new THREE.Vector4(0.5, 0, 1, 0) };
      f = swap(f, '#include <common>', `#include <common>\n${F_PARS}`); f = swap(f, '#include <emissivemap_fragment>', F_FX); f = swap(f, '#include <color_fragment>', F_COLOR);
    }
    shader.vertexShader = v; shader.fragmentShader = f;
  };
  m.customProgramCacheKey = () => `${baseKey}:${display ? 'gunDisplay' : 'gunFx'}`;
  return m;
}
function glowMaterial(G) {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }); m.name = 'gunGlow';
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uGlowK = G.k; shader.uniforms.uGlowTint = G.tint; shader.uniforms.uGlowMix = G.mix; shader.uniforms.uGlowLvl = G.lvl;
    shader.vertexShader = swap(swap(shader.vertexShader, '#include <common>', '#include <common>\nattribute float gunGch;\nvarying float vGunGch;'), '#include <begin_vertex>', '#include <begin_vertex>\nvGunGch = gunGch;');
    shader.fragmentShader = swap(swap(shader.fragmentShader, '#include <common>', '#include <common>\nuniform vec4 uGlowK; uniform vec3 uGlowTint; uniform float uGlowMix; uniform vec2 uGlowLvl; varying float vGunGch;'),
      '#include <color_fragment>', `#include <color_fragment>
      float gk = vGunGch < 0.5 ? uGlowK.x : vGunGch < 1.5 ? uGlowK.y : vGunGch < 2.5 ? uGlowK.z : uGlowK.w;
      diffuseColor.rgb = mix( diffuseColor.rgb, uGlowTint, uGlowMix ) * ( uGlowLvl.x + gk * uGlowLvl.y );`);
  };
  m.customProgramCacheKey = () => 'gunGlow';
  return m;
}
function glowUniforms(k) { return { k: { value: new THREE.Vector4(k, k, 0, 1) }, tint: { value: new THREE.Color(0xffffff) }, mix: { value: 0 }, lvl: { value: new THREE.Vector2(GUN_COMMON.glowIdle, GUN_COMMON.glowGain) } }; }

// shared materials for spare magazines (no per-gun state) and the display guns (one material for all of them)
const shared = { static: new Map(), glow: null, display: new Map(), U: null };
function staticMaterial(key) {
  const k = `${key}:${samples}`; let m = shared.static.get(k); if (m) return m;
  if (key === 'glow') { if (!shared.glow) shared.glow = glowMaterial(glowUniforms(0.65)); return shared.glow; }
  if (!shared.U) shared.U = makeUniforms();
  m = litMaterial(key, samples, shared.U, false); shared.static.set(k, m); return m;
}
// rack / crate guns are small on screen: one triplanar sample whatever the quality (a third of the held guns' fetches)
function displayMaterial() { let m = shared.display.get('1'); if (!m) { m = litMaterial('poly', 1, null, true); shared.display.set('1', m); } return m; }

// ===================================================================================================== public API
function resolveMotion(id, name) {
  const base = PART_MOTION[name]; if (!base) return null;
  const over = (GUN_MODELS[id].motion || {})[name];
  return over ? { ...base, ...over } : base;
}
function anchorSpec(a) { if (!a) return null; return Array.isArray(a) ? { pos: a } : a; }

export function buildGun(weaponId, tier = 0, opts = {}) {
  const A = getAsset(weaponId), n = opts.samples || samples;
  const root = new THREE.Group(); root.name = `gun:${weaponId}`;
  // skeleton: one bone per part, positioned at its pivot (identity rotation at rest)
  const bones = [], byName = {};
  for (const name of A.order) {
    const P = A.parts[name], b = new THREE.Bone(); b.name = name;
    const parent = P.parent ? byName[P.parent] : null, pp = P.parent ? A.parts[P.parent].pivot : [0, 0, 0];
    b.position.set(P.pivot[0] - pp[0], P.pivot[1] - pp[1], P.pivot[2] - pp[2]);
    (parent || root).add(b); bones.push(b); byName[name] = b;
  }
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const U = makeUniforms(), G = glowUniforms(0), mats = [];
  let drawCalls = 0;
  for (const h of A.held) {
    const mat = h.key === 'glow' ? glowMaterial(G) : litMaterial(h.key, n, U, false);
    const mesh = new THREE.SkinnedMesh(h.geo, mat); mesh.name = `${weaponId}.${h.key}`;
    mesh.bind(skeleton, new THREE.Matrix4()); mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false; // held: always behind the muzzle flashlight, so never in its shadow pass
    root.add(mesh); mats.push(mat); drawCalls++;
  }
  // anchors
  const anchors = {};
  for (const [k, raw] of Object.entries(A.D.anchors)) {
    const s = anchorSpec(raw); if (!s) { anchors[k] = null; continue; }
    const o = new THREE.Object3D(); o.name = `anchor:${k}`;
    const partName = s.part && byName[s.part] ? s.part : 'body', pv = A.parts[partName].pivot;
    o.position.set(s.pos[0] - pv[0], s.pos[1] - pv[1], s.pos[2] - pv[2]);                            // part pivots are absolute (gun space)
    if (s.rot) o.rotation.set(s.rot[0], s.rot[1], s.rot[2]);
    byName[partName].add(o); anchors[k] = o;
  }
  // drive table for applyPartState
  const drive = [];
  for (const name of A.order) {
    if (name === 'body' || name === 'spare') continue;
    const M = resolveMotion(weaponId, name); if (!M) continue;
    const b = byName[name];
    drive.push({ bone: b, key: M.key, follow: M.follow || null, lock: M.lock || 0, p0: b.position.clone(), q0: b.quaternion.clone(),
      t: new THREE.Vector3().fromArray(M.t || [0, 0, 0]), axis: new THREE.Vector3().fromArray(M.axis || [1, 0, 0]).normalize(), ang: M.ang || 0 });
  }
  const parts = {}; for (const name of A.order) if (name !== 'body' && name !== 'spare') parts[name] = byName[name];
  let spareSeat = null;
  if (A.spare) {
    const seatPart = A.D.spareSeat && byName[A.D.spareSeat] ? A.D.spareSeat : A.parts[A.spare.part].parent || 'body', pv = A.parts[A.spare.part].pivot, sp = A.parts[seatPart].pivot;
    spareSeat = new THREE.Object3D(); spareSeat.name = 'spareSeat'; spareSeat.position.set(pv[0] - sp[0], pv[1] - sp[1], pv[2] - sp[2]); byName[seatPart].add(spareSeat);
  }
  if (byName.spare) byName.spare.scale.setScalar(0);
  root.userData = {
    weaponId, tier: 0, parts, anchors, spareSeat, triangles: A.triangles, drawCalls, materials: A.held.map((h) => h.key),
    rig: { drive, mag: byName.mag || null, U, G, mats, skeleton, isGlb: false },
  };
  setGunTier(root, tier);
  applyPartState(root, EMPTY);
  return root;
}
const EMPTY = {};

const _q = new THREE.Quaternion();
export function applyPartState(gun, s) {
  const R = gun.userData.rig; if (!R) return;
  const d = R.drive;
  for (let i = 0; i < d.length; i++) {
    const e = d[i]; let v = s[e.key];
    v = typeof v === 'number' ? v : v ? 1 : 0;
    if (e.follow !== null) { const f = s[e.follow]; if (typeof f === 'number' && f > v) v = f; }
    if (e.lock && s.slideLocked && v < e.lock) v = e.lock;
    const b = e.bone;
    b.position.set(e.p0.x + e.t.x * v, e.p0.y + e.t.y * v, e.p0.z + e.t.z * v);
    if (e.ang !== 0) { _q.setFromAxisAngle(e.axis, e.ang * v); b.quaternion.multiplyQuaternions(_q, e.q0); }
  }
  if (R.mag) { const vis = s.magVisible !== false; R.mag.scale.setScalar(vis ? 1 : 0); }
  if (R.U) {
    R.U.uGunHeat.value = s.heat || 0; R.U.uGunFx.value.w = s.time || 0;
    R.G.k.value.set(s.glow || 0, s.charge || 0, s.heat || 0, 1);
  }
}

export function setGunTier(gun, tier) {
  const R = gun.userData.rig; if (!R || !R.U) return;
  const T = GUN_COMMON.tiers[tier | 0] || null, U = R.U;
  gun.userData.tier = T ? tier | 0 : 0;
  if (!T) { U.uGunFx.value.set(0, 0, 0, U.uGunFx.value.w); R.G.mix.value = 0; return; }
  U.uGunFx.value.set(T.etch, T.finish, T.pulse, U.uGunFx.value.w);
  U.uGunEtch.value.fromArray(T.etchColor); U.uGunFinA.value.fromArray(T.finA); U.uGunFinB.value.fromArray(T.finB); U.uGunHeatK.value.w = T.etchScale;
  R.G.tint.value.setHex(T.glowTint); R.G.mix.value = T.glowTintMix;
}

export function buildSpareMag(weaponId) {
  const A = getAsset(weaponId); if (!A.spare) return null;
  const grp = new THREE.Group(); grp.name = `spare:${weaponId}`; let tris = 0;
  for (const { key, geo } of A.spare.geos) { const m = new THREE.Mesh(geo, staticMaterial(key)); m.castShadow = key !== 'glow'; grp.add(m); tris += geo.attributes.position.count / 3; }
  grp.userData = { weaponId, part: A.spare.part, triangles: tris, drawCalls: A.spare.geos.length };
  return grp;
}

/** Baked display geometry (gun space, real size; shared and cached: do not mutate). lod: the cheap rack model. */
export function displayGeometry(weaponId, lod = false) { const A = getAsset(weaponId); return lod ? displayLodGeo(A) : A.displayGeo; }
/** Material for the merged wall racks (room/racks.js): the display material plus a sway about each rack's vertical axis in
 *  the vertex shader (attribute rackSway = pivot x, pivot z, phase, rack index; uniform uRackTime shared by every rack
 *  material), so all the rack guns of a room are one static mesh and one draw call per eye. The rack whose index equals
 *  uRackHide collapses to a point (the near-detail swap draws that one from the full-detail mesh instead). Every call
 *  returns a new material (own userData.hide uniform) with the same program. userData = { time, hide } uniforms. */
const rackTime = { value: 0 };
export function rackMaterial() {
  const m = litMaterial('poly', 1, null, true), prev = m.onBeforeCompile, key = m.customProgramCacheKey(), hide = { value: -1 };
  m.name = 'gunRack'; m.userData.time = rackTime; m.userData.hide = hide;
  m.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer); shader.uniforms.uRackTime = rackTime; shader.uniforms.uRackHide = hide;
    let v = shader.vertexShader;
    v = swap(v, '#include <common>', `#include <common>\nattribute vec4 rackSway;\nuniform float uRackTime, uRackHide;\nvec2 rackRot( vec2 p ) { float a = sin( uRackTime * ${GUN_COMMON.rackSway[0].toFixed(3)} + rackSway.z ) * ${GUN_COMMON.rackSway[1].toFixed(3)}; float c = cos( a ), s = sin( a ); return vec2( c * p.x + s * p.y, - s * p.x + c * p.y ); }`);
    v = swap(v, '#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal.xz = rackRot( objectNormal.xz );');
    v = swap(v, '#include <begin_vertex>', '#include <begin_vertex>\ntransformed.xz = rackSway.xy + rackRot( transformed.xz - rackSway.xy );\nif ( abs( rackSway.w - uRackHide ) < 0.5 ) transformed = vec3( rackSway.x, -50.0, rackSway.y );');
    shader.vertexShader = v;
  };
  m.customProgramCacheKey = () => key + ':rack';
  return m;
}
export function buildDisplayGun(weaponId) {
  const A = getAsset(weaponId), m = new THREE.Mesh(A.displayGeo, displayMaterial());
  m.name = `display:${weaponId}`; m.castShadow = true;
  m.userData = { weaponId, triangles: A.displayGeo.attributes.position.count / 3, drawCalls: 1 };
  return m;
}

export function disposeGun(gun, { geometry = false } = {}) {
  const R = gun.userData.rig; if (!R) return;
  for (const m of R.mats || []) m.dispose();
  if (R.skeleton) R.skeleton.dispose();
  if (R.isGlb) gun.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); for (const mm of [].concat(o.material)) mm.dispose(); } });
  if (geometry && !R.isGlb) { const A = assets.get(gun.userData.weaponId); if (A) { for (const h of A.held) h.geo.dispose(); if (A.spare) for (const s of A.spare.geos) s.geo.dispose(); A.displayGeo.dispose(); if (A.displayLodGeo) A.displayLodGeo.dispose(); assets.delete(A.id); } }
  gun.userData.rig = null;
}

export function gunStats(weaponId) {
  const A = getAsset(weaponId);
  return { triangles: A.triangles, drawCalls: A.held.length, materials: A.held.map((h) => h.key), parts: A.order.filter((n) => n !== 'body' && n !== 'spare'),
    spareTriangles: A.spare ? A.spare.geos.reduce((s, g) => s + g.geo.attributes.position.count / 3, 0) : 0, displayTriangles: A.displayGeo.attributes.position.count / 3,
    displayLodTriangles: displayLodGeo(A).attributes.position.count / 3 };
}

// ===================================================================================================== optional glTF override
// loadGunGlb(weaponId, url, opts) maps a glTF onto the same parts / anchors / applyPartState API:
//   nodes named (case-insensitive, first match) Body, Magazine, Trigger, Slide | Bolt | ChargingHandle, Pump, Cylinder, Hammer,
//   Selector, PortCover become parts; empties Muzzle, EjectPort, GripR, GripL (+ StockEnd, SightRear, SightFront) become
//   anchors. opts.names overrides the patterns: { mag: /.../, ... }. Meshes whose rotation pivot sits at the model origin
//   (trigger, hammer, selector, port cover, cylinder) are re-pivoted on their bounding box. opts.hide: patterns of nodes
//   to drop (default: suppressor and spare-magazine attachments). The model is scaled to opts.length (default
//   GUN_MODELS[id].glbLength or the procedural model's length) and moved so its GripR lands on the procedural gripMain.
//   The glTF keeps its own materials (no overclock finish, no heat glow); applyPartState drives the parts with the same
//   PART_MOTION data (directions in gun space). Missing anchors fall back to the procedural ones.
const GLB_NAMES = {
  mag: /^magazine$|^mag$|magazine(?!.*spare)|^mag[_\W]/i, trigger: /trigger/i, slide: /^slide/i, bolt: /^bolt|boltcarrier/i, charge: /charginghandle$|^charge/i,
  pump: /^pump/i, cylinder: /^cylinder/i, hammer: /hammer/i, selector: /selector|firemode/i, port: /ejector_lid|portcover|dustcover/i,
};
const GLB_ANCHORS = { muzzle: /^muzzle$|muzzledevicetip|muzzletip/i, eject: /^ejectport|ejector_2/i, gripMain: /^gripr$|primarygrip/i, gripSupport: /^gripl$|foregripcontact/i, stockEnd: /^stockend|stockcontact/i, sightRear: /^sightrear|rearironsight$/i, sightFront: /^sightfront|frontironsight$/i };
const REPIVOT = { trigger: 'top', hammer: 'bottom', selector: 'centre', port: 'bottom', cylinder: 'centre' };

export async function loadGunGlb(weaponId, url, opts = {}) {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const gltf = await new GLTFLoader().loadAsync(url);
  const D = GUN_MODELS[weaponId]; if (!D) throw new Error(`gun models: unknown weapon "${weaponId}"`);
  const model = gltf.scene, hide = opts.hide || [/suppressor/i, /^sparemagazine/i];
  const kill = []; model.traverse((o) => { if (o !== model && hide.some((r) => r.test(o.name))) kill.push(o); });
  const spareNode = kill.find((o) => /spare/i.test(o.name)) || null;
  for (const o of kill) o.removeFromParent();
  if (opts.rotation) model.rotation.set(...opts.rotation);
  model.updateMatrixWorld(true);
  const find = (re) => { let hit = null; model.traverse((o) => { if (!hit && o !== model && re.test(o.name)) hit = o; }); return hit; };
  // scale + placement
  const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3());
  const proto = getAsset(weaponId), protoLen = (() => { const bb = proto.displayGeo.boundingBox; return bb.max.z - bb.min.z; })();
  const s = (opts.length || D.glbLength || protoLen) / size.z;
  const holder = new THREE.Group(); holder.add(model); model.scale.multiplyScalar(s); holder.updateMatrixWorld(true);
  const gm = find(GLB_ANCHORS.gripMain), want = anchorSpec(D.anchors.gripMain).pos;
  const at = gm ? gm.getWorldPosition(new THREE.Vector3()) : new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3());
  model.position.add(new THREE.Vector3(want[0], want[1], want[2]).sub(at)); holder.updateMatrixWorld(true);
  const root = new THREE.Group(); root.name = `gun:${weaponId}:glb`; root.add(holder); root.updateMatrixWorld(true);
  // parts
  const names = { ...GLB_NAMES, ...(opts.names || {}) }, parts = {}, drive = [], inv = new THREE.Matrix4();
  for (const [part, re] of Object.entries(names)) {
    let node = find(re); if (!node || Object.values(parts).includes(node)) continue;
    const how = REPIVOT[part];
    if (how) { // re-pivot on the bounding box (pivot node in the same parent, node re-parented under it)
      const bb = new THREE.Box3().setFromObject(node), c = bb.getCenter(new THREE.Vector3());
      if (how === 'top') c.y = bb.max.y; else if (how === 'bottom') c.y = bb.min.y;
      const pv = new THREE.Object3D(); pv.name = `${node.name}.pivot`; node.parent.add(pv);
      node.parent.updateMatrixWorld(true); pv.position.copy(node.parent.worldToLocal(c.clone())); pv.updateMatrixWorld(true); pv.attach(node); node = pv;
    }
    const M = resolveMotion(weaponId, part) || PART_MOTION[part]; if (!M) continue;
    parts[part] = node;
    // gun-space direction / axis -> parent space
    node.parent.updateMatrixWorld(true); inv.copy(root.matrixWorld).invert().multiply(node.parent.matrixWorld).invert(); // gun space -> parent space
    const m3 = new THREE.Matrix3().setFromMatrix4(inv);
    const t = new THREE.Vector3().fromArray(M.t || [0, 0, 0]).applyMatrix3(m3);
    const axis = new THREE.Vector3().fromArray(M.axis || [1, 0, 0]).applyMatrix3(m3).normalize();
    drive.push({ bone: node, key: M.key, follow: M.follow || null, lock: M.lock || 0, p0: node.position.clone(), q0: node.quaternion.clone(), t, axis, ang: M.ang || 0 });
  }
  // anchors (empties from the file, else the procedural ones)
  const anchors = {};
  for (const [k, raw] of Object.entries(D.anchors)) {
    const re = GLB_ANCHORS[k], node = re ? find(re) : null;
    if (node) { const o = new THREE.Object3D(); o.name = `anchor:${k}`; node.add(o); anchors[k] = o; continue; }
    const sp = anchorSpec(raw); if (!sp) { anchors[k] = null; continue; }
    const o = new THREE.Object3D(); o.name = `anchor:${k}`; o.position.fromArray(sp.pos); if (sp.rot) o.rotation.set(...sp.rot); root.add(o); anchors[k] = o;
  }
  let tris = 0; root.traverse((o) => { if (o.isMesh) { o.castShadow = true; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; } });
  let calls = 0; root.traverse((o) => { if (o.isMesh) calls += Array.isArray(o.material) ? o.material.length : 1; });
  root.userData = { weaponId, tier: 0, parts, anchors, triangles: tris, drawCalls: calls, materials: [], glbSpare: spareNode,
    rig: { drive, mag: parts.mag || null, U: null, G: null, mats: [], skeleton: null, isGlb: true } };
  return root;
}
