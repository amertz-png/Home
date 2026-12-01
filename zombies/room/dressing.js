// Breach Night — detail at every opening: what a boarded door or window that the dead keep tearing at looks like.
//
//   const dressing = createDressing(scene, openings, { materials, fx });
//   dressing.onPlankBroken(opening, plankIndex, pos)   a board was torn off: rubble drops inside, splinters + dust fly,
//                                                       that opening's loose boards swing. opening = record or index;
//                                                       pos = world Vector3 of the board (or null: the opening centre)
//   dressing.update(dt)                                 every frame (loose-board swing, falling rubble): no allocation
//   dressing.clear()                                    removes the rubble added by onPlankBroken (new game)
//   dressing.dispose()
//   dressing.group                                      THREE.Group (already added to scene)
//
// openings: main.js R.openings records ({ pos, n (into the room), right, w, h, y0, kind, frameW? }).
// materials: render/materials.js factory (glass(), timber()); fx: fx/index.js facade (debris + solid particles), optional.
// Built per opening in its own frame (x = right, y = up, z = into the room), merged across all openings:
//   static detail 1 (splinters, nails and bent nails, door kick plates / threshold, plaster and wood rubble),
//   glass 1 (shards stuck in window frames, bits on the sill and the floor), decals 1 (dust, blood trails and drag
//   marks on the real floor, bloody hand prints and smears, boot scuffs on the real wall and the frame),
//   loose boards 1 (instanced, hanging from one nail, they swing), rubble pool 1 (instanced) = 5 draw calls.
// Decals over passthrough use plain alpha blending (they darken the real floor, never write alpha < 0).
// Tunables: data/environment.js DRESSING.
import * as THREE from 'three';
import { DRESSING } from '../data/environment.js?v=3';
import { GeoBuilder, makeRng, hashSeed } from './yard.js?v=3';
import { IMPACT_TUNING } from '../fx/impacts.js?v=3';

const UP = new THREE.Vector3(0, 1, 0);
const rr = (rng, a) => a[0] + (a[1] - a[0]) * rng();
const ri = (rng, a) => Math.floor(a[0] + (a[1] - a[0] + 1) * rng());
const vh = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const L = (px, py, pz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ')), new THREE.Vector3(sx, sy, sz));

// decal atlas: 4 x 2 cells: 0 dust, 1 blood trail, 2 hand print, 3 scuffs, 4 splat, 5 glass glitter, 6 drag marks, 7 smear
const CELL = { dust: 0, trail: 1, hand: 2, scuff: 3, splat: 4, glitter: 5, drag: 6, smear: 7 };
function atlas(seed) {
  const rng = makeRng(seed), c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d');
  const cell = (i, f) => { g.save(); g.translate((i % 4) * 256, Math.floor(i / 4) * 256); g.beginPath(); g.rect(0, 0, 256, 256); g.clip(); f(); g.restore(); };
  const fadeEnds = () => { g.globalCompositeOperation = 'destination-in'; const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.18, 'rgba(0,0,0,1)'); gr.addColorStop(0.85, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 256, 256); g.globalCompositeOperation = 'source-over'; };
  const blob = (x, y, r, a, col) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(1, `rgba(${col},0)`); g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
  const BLOOD = '62,5,4', DRY = '36,7,5';
  const hand = (x, y, s, rot, a) => { g.save(); g.translate(x, y); g.rotate(rot); g.fillStyle = `rgba(${BLOOD},${a})`; g.strokeStyle = g.fillStyle; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-17 * s, -8 * s); g.quadraticCurveTo(-19 * s, 22 * s, 0, 26 * s); g.quadraticCurveTo(19 * s, 22 * s, 17 * s, -8 * s); g.closePath(); g.fill(); // palm
    const F = [[-13, 30, 0.12], [-4.5, 38, 0.03], [4.5, 36, -0.03], [12.5, 27, -0.12]];
    g.lineWidth = 7.5 * s; for (const [fx, len, ang] of F) { g.beginPath(); g.moveTo(fx * s, -6 * s); g.lineTo(fx * s + Math.sin(-ang) * len * s, -6 * s - len * s); g.stroke(); }
    g.lineWidth = 8 * s; g.beginPath(); g.moveTo(16 * s, 10 * s); g.lineTo(30 * s, -6 * s); g.stroke(); g.restore(); };   // thumb
  cell(0, () => { for (let i = 0; i < 90; i++) blob(128 + (rng() - 0.5) * 200, 128 + (rng() - 0.5) * 200, 10 + rng() * 34, 0.16, '150,145,136'); for (let i = 0; i < 160; i++) { const v = 90 + rng() * 50 | 0; g.fillStyle = `rgba(${v},${v - 4},${v - 10},${0.25 + rng() * 0.35})`; g.fillRect(128 + (rng() - 0.5) * 220, 128 + (rng() - 0.5) * 220, 1 + rng() * 3, 1 + rng() * 3); } });
  cell(1, () => { for (let y = 0; y < 256; y += 2) blob(128 + 16 * Math.sin(y * 0.025), y, 22 + 18 * Math.sin(y * 0.06) + rng() * 8, 0.1 + 0.06 * rng(), y > 140 ? BLOOD : DRY); for (let i = 0; i < 40; i++) blob(128 + (rng() - 0.5) * 140, rng() * 256, 2 + rng() * 5, 0.7, BLOOD); for (let k = 0; k < 3; k++) hand(70 + rng() * 116, 60 + k * 70, 0.7, (rng() - 0.5) * 0.8, 0.55);  fadeEnds(); });
  cell(2, () => { hand(128, 110, 1.6, 0.15, 0.85); for (let i = 0; i < 12; i++) { g.fillStyle = `rgba(${BLOOD},0.6)`; g.fillRect(104 + i * 4 + rng() * 2, 140, 2.2, 60 + rng() * 60); } });
  cell(3, () => { g.lineCap = 'round'; for (let i = 0; i < 14; i++) { g.strokeStyle = `rgba(8,8,8,${0.25 + rng() * 0.4})`; g.lineWidth = 2 + rng() * 6; g.beginPath(); const y = 40 + rng() * 180, x = 20 + rng() * 120; g.moveTo(x, y); g.quadraticCurveTo(x + 40 + rng() * 40, y - 10 + rng() * 20, x + 60 + rng() * 80, y + (rng() - 0.5) * 30); g.stroke(); } });
  cell(4, () => { blob(128, 128, 56, 0.9, BLOOD); for (let i = 0; i < 22; i++) { const a = rng() * 6.28, r = 40 + rng() * 70; blob(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 3 + rng() * 10, 0.85, BLOOD); } });
  cell(5, () => { for (let i = 0; i < 220; i++) { const x = 128 + (rng() - 0.5) * 230, y = 128 + (rng() - 0.5) * 230, s = 0.6 + rng() * 2.2; g.fillStyle = `rgba(${150 + rng() * 60 | 0},${165 + rng() * 50 | 0},${190 + rng() * 40 | 0},${0.25 + rng() * 0.4})`; g.beginPath(); g.moveTo(x, y - s); g.lineTo(x + s * 0.8, y + s * 0.6); g.lineTo(x - s, y + s * 0.4); g.fill(); } });
  cell(6, () => { for (const ox of [96, 160]) for (let y = 0; y < 256; y += 2) blob(ox + 7 * Math.sin(y * 0.035 + ox), y, 8 + rng() * 6, 0.14, y % 50 < 36 ? BLOOD : DRY); for (let i = 0; i < 30; i++) blob(128 + (rng() - 0.5) * 120, rng() * 256, 1.5 + rng() * 4, 0.6, BLOOD);  fadeEnds(); });
  cell(7, () => { for (let k = 0; k < 4; k++) { const x = 92 + k * 22; for (let y = 10; y < 246; y += 3) blob(x + Math.sin(y * 0.03 + k) * 4, y, 7 + rng() * 3, 0.12 * (1 - y / 300), BLOOD); } });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

export function createDressing(scene, openings, { materials = null, fx = null } = {}) {
  const group = new THREE.Group(); group.name = 'dressing'; scene.add(group);
  const stat = new GeoBuilder(), glassB = new GeoBuilder({ uv: true }), decB = new GeoBuilder({ uv: true });
  const loose = []; // { op, pivot (world), axis (world, swing axis = opening normal), ang, vel, base, len, M (local->world) }
  const frames = openings.map((o) => new THREE.Matrix4().makeBasis(o.right, UP, o.n).setPosition(o.pos.x, 0, o.pos.z));
  const WOOD = [0.2, 0.135, 0.08], NAIL = [0.09, 0.085, 0.08], RUST = [0.2, 0.09, 0.04], STEEL = [0.2, 0.2, 0.21];
  const paint = (c, k = 0.3) => (x, y, z) => { const s = 1 - k / 2 + k * vh(Math.round(x * 40), Math.round(y * 40), Math.round(z * 40)); return [c[0] * s, c[1] * s, c[2] * s]; };
  const add = (b, geo, M, local, col, uvFn) => b.add(geo, new THREE.Matrix4().multiplyMatrices(M, local), col, uvFn);
  const decal = (M, cell, w, h, local, alpha = 1) => { // quad in the local xy plane (faces +z) placed by `local`
    const cu = (cell % 4) * 0.25, cv = 1 - (Math.floor(cell / 4) + 1) * 0.5;
    add(decB, new THREE.PlaneGeometry(w, h), M, local, [alpha, alpha, alpha], (x, y, z, u, v) => [cu + 0.004 + u * 0.242, cv + 0.008 + v * 0.484]);
  };
  const floorDecal = (M, cell, w, h, x, z, rot, alpha = 1) => decal(M, cell, w, h, L(x, 0.002 + 0.0004 * cell, z, -Math.PI / 2, 0, rot), alpha);

  openings.forEach((o, oi) => {
    const M = frames[oi], rng = makeRng(hashSeed(DRESSING.frameW, o.pos.x, o.pos.z, o.w, oi)), F = o.frameW || DRESSING.frameW, hw = o.w / 2, y0 = o.y0 || 0, top = y0 + o.h, win = o.kind === 'window';
    // ---- splinters: raw pale wedges torn out of the inner frame edges
    for (let i = 0, n = ri(rng, DRESSING.splinters); i < n; i++) {
      const side = rng() < 0.5 ? -1 : 1, onTop = rng() < 0.25, len = rr(rng, DRESSING.splinterLen), g = new THREE.ConeGeometry(0.012 + rng() * 0.012, len, 4).scale(1, 1, 0.35).rotateZ(-Math.PI / 2).translate(len / 2, 0, 0);
      const lm = onTop ? L((rng() - 0.5) * o.w * 0.9, top - 0.005, 0.05, 0, (rng() - 0.5) * 0.6, -Math.PI / 2 + (rng() - 0.5) * 0.7) : L(side * hw, y0 + 0.1 + rng() * (o.h - 0.2), 0.03 + rng() * 0.025, 0, side > 0 ? Math.PI : 0, (rng() - 0.5) * 0.9);
      add(stat, g, M, lm, paint(WOOD, 0.5));
    }
    // ---- nails left in the jambs (sticking into the opening), some bent over
    for (let i = 0, n = ri(rng, DRESSING.nails); i < n; i++) {
      const side = rng() < 0.5 ? -1 : 1, y = y0 + 0.08 + rng() * (o.h - 0.16), z = -0.005 + rng() * 0.05, bent = rng() < DRESSING.nailBent, col = rng() < 0.5 ? NAIL : RUST;
      const base = L(side * hw, y, z, 0, 0, side > 0 ? Math.PI / 2 : -Math.PI / 2); // cylinder axis (y) pointing into the opening
      const g1 = new THREE.CylinderGeometry(0.0022, 0.0022, bent ? 0.022 : 0.045, 4).translate(0, (bent ? 0.022 : 0.045) / 2, 0);
      add(stat, g1, M, base, col);
      if (bent) { const g2 = new THREE.CylinderGeometry(0.0022, 0.0018, 0.028, 4).translate(0, 0.014, 0).rotateZ(1.2 * (rng() < 0.5 ? 1 : -1)).translate(0, 0.022, 0); add(stat, g2, M, base, col); }
      else add(stat, new THREE.CylinderGeometry(0.005, 0.005, 0.002, 6).translate(0, 0.045, 0), M, base, col);
    }
    // ---- door: steel threshold plate + dented kick plates low on both jambs; window: plaster crumbs on the sill
    if (!win) {
      add(stat, new THREE.BoxGeometry(o.w + 0.06, 0.006, DRESSING.kickPlate[0]), M, L(0, 0.003, DRESSING.kickPlate[0] / 2 - 0.01), paint(STEEL, 0.5));
      for (const s of [-1, 1]) add(stat, new THREE.BoxGeometry(0.004, DRESSING.kickPlate[1], 0.07), M, L(s * (hw + 0.002) * 1, DRESSING.kickPlate[1] / 2 + 0.01, 0.02, 0, 0, s * 0.02), paint(STEEL, 0.6));
    } else for (let i = 0; i < 10; i++) add(stat, new THREE.IcosahedronGeometry(0.005 + rng() * 0.009, 0), M, L((rng() - 0.5) * o.w, y0 + 0.003, 0.01 + rng() * 0.09, rng() * 3, rng() * 3, 0, 1, 0.5, 1), paint([0.28, 0.27, 0.25], 0.4));
    // ---- rubble on the floor just inside (plaster lumps, wood chips)
    for (let i = 0, n = ri(rng, DRESSING.rubbleChunks); i < n; i++) {
      const x = (rng() - 0.5) * 2 * (hw + DRESSING.rubbleSpread[0] * rng()), z = 0.04 + Math.pow(rng(), 1.6) * DRESSING.rubbleSpread[1], s = 0.012 + Math.pow(rng(), 2) * 0.045, wood = rng() < 0.35;
      const g = wood ? new THREE.BoxGeometry(s * 4, s * 0.5, s * 0.9) : new THREE.IcosahedronGeometry(s, 0);
      add(stat, g, M, L(x, s * (wood ? 0.25 : 0.55), z, wood ? 0 : rng() * 3, rng() * 6, wood ? 0 : rng() * 3, 1, wood ? 1 : 0.6, 1), wood ? paint([0.17, 0.12, 0.075], 0.5) : paint([0.3, 0.29, 0.27], 0.5));
    }
    // ---- glass (windows): jagged shards stuck along the frame edges, bits on the sill and on the floor below
    if (win) {
      for (let i = 0, n = ri(rng, DRESSING.rimShards); i < n; i++) {
        const edge = Math.floor(rng() * 4), s = rr(rng, DRESSING.rimShardSize), sh = new THREE.Shape(), t = (rng() - 0.5) * s * 0.9, w2 = s * (0.55 + rng() * 0.5);
        if (edge < 2) { const sd = edge ? 1 : -1, x = sd * hw, y = y0 + 0.05 + rng() * (o.h - 0.1); sh.moveTo(x, y - w2); sh.lineTo(x - sd * s, y + t); sh.lineTo(x, y + w2); }
        else { const sd = edge === 2 ? 1 : -1, x = (rng() - 0.5) * o.w * 0.92, y = edge === 2 ? y0 : top; sh.moveTo(x - w2, y); sh.lineTo(x + t, y + sd * s); sh.lineTo(x + w2, y); }
        add(glassB, new THREE.ShapeGeometry(sh), M, L(0, 0, -0.002 + rng() * 0.004), [1, 1, 1], (px, py, pz, u, v) => [vh(px * 9, py * 9, 1), vh(py * 9, pz * 9, 2)]);
      }
      for (let i = 0, n = ri(rng, DRESSING.sillShards); i < n; i++) {
        const onSill = i % 2 === 0, s = 0.01 + rng() * 0.03, g = new THREE.CircleGeometry(s, 3).rotateX(-Math.PI / 2);
        add(glassB, g, M, onSill ? L((rng() - 0.5) * o.w, y0 + 0.002, 0.01 + rng() * 0.1, 0, rng() * 6, 0) : L((rng() - 0.5) * (o.w + 0.6), 0.003, 0.08 + rng() * 0.6, 0, rng() * 6, 0), [1, 1, 1], (px, py, pz) => [vh(px * 9, pz * 9, 3), vh(pz * 9, px * 9, 4)]);
      }
      floorDecal(M, CELL.glitter, o.w + 0.4, 0.7, 0, 0.38, 0, 0.75);
    }
    // ---- decals: dust inside, blood trails / drag marks into the room, prints, hand prints and smears, scuffs
    for (let i = 0, n = ri(rng, DRESSING.dustDecals); i < n; i++) floorDecal(M, CELL.dust, 0.6 + rng() * 0.7, 0.5 + rng() * 0.6, (rng() - 0.5) * o.w, 0.25 + rng() * 0.45, rng() * 6, 0.8);
    for (let i = 0, n = ri(rng, DRESSING.bloodTrails); i < n; i++) {
      const len = rr(rng, DRESSING.trailLength), yaw = (rng() - 0.5) * 0.7, x0 = (rng() - 0.5) * o.w * 0.5;
      floorDecal(M, i % 2 ? CELL.drag : CELL.trail, i % 2 ? 0.5 : 0.42 + rng() * 0.2, len, x0 + Math.sin(yaw) * len / 2, 0.05 + Math.cos(yaw) * len / 2, Math.PI - yaw, DRESSING.decalOpacity);
    }
    floorDecal(M, CELL.splat, 0.45, 0.45, (rng() - 0.5) * o.w * 0.6, 0.15 + rng() * 0.2, rng() * 6, DRESSING.decalOpacity);
    for (let i = 0, n = ri(rng, DRESSING.smears); i < n; i++) { // on the real wall beside the frame
      const side = rng() < 0.5 ? -1 : 1, x = side * (hw + F + 0.05 + rng() * 0.25), y = (win ? y0 + 0.1 : 0.7) + rng() * (win ? o.h * 0.8 : 0.8);
      decal(M, rng() < 0.5 ? CELL.hand : CELL.smear, 0.2 + rng() * 0.08, 0.26 + rng() * 0.12, L(x, y, 0.003, 0, 0, (rng() - 0.5) * 0.7), DRESSING.decalOpacity);
    }
    for (let i = 0, n = win ? 0 : ri(rng, DRESSING.scuffs); i < n; i++) { const side = rng() < 0.5 ? -1 : 1; decal(M, CELL.scuff, 0.3, 0.14, L(side * (hw + F + 0.12 + rng() * 0.3), 0.06 + rng() * 0.25, 0.003, 0, 0, (rng() - 0.5) * 0.3), 0.7); }
    for (const s of [-1, 1]) if (rng() < 0.7) decal(M, CELL.smear, F * 0.9, 0.35 + rng() * 0.3, L(s * (hw + F / 2), y0 + 0.3 + rng() * (o.h * 0.6), 0.0565), DRESSING.decalOpacity); // on the frame face
    // ---- loose boards hanging from one nail on the outside of the frame
    for (let i = 0, n = ri(rng, DRESSING.looseBoards); i < n; i++) {
      const side = i % 2 ? 1 : -1, py = y0 + o.h * (0.55 + rng() * 0.4), len = 0.55 + rng() * 0.35, base = side * (0.35 + rng() * 0.35);
      const pivot = new THREE.Vector3(side * (hw + F * 0.4), py, -0.09 - i * 0.012).applyMatrix4(M);
      loose.push({ op: o, oi, pivot, base, ang: base, vel: 0, len, side });
    }
  });

  // ---- meshes
  const statMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.1, name: 'dressingDetail' });
  const stMesh = new THREE.Mesh(stat.count ? stat.build() : new THREE.BufferGeometry(), statMat); stMesh.castShadow = true; stMesh.name = 'dressingDetail'; group.add(stMesh);
  const glassMat = materials && materials.glass ? materials.glass() : new THREE.MeshStandardMaterial({ color: 0x9fb7c0, roughness: 0.05, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide });
  const glMesh = new THREE.Mesh(glassB.count ? glassB.build() : new THREE.BufferGeometry(), glassMat); glMesh.renderOrder = 3; glMesh.name = 'dressingGlass'; glMesh.visible = glassB.count > 0; group.add(glMesh);
  const decTex = atlas(41);
  const decMat = new THREE.MeshStandardMaterial({ map: decTex, transparent: true, depthWrite: false, roughness: 0.6, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, name: 'dressingDecals' });
  decMat.onBeforeCompile = (sh) => { // per-quad alpha from the colour attribute (r)
    if (THREE.Material.prototype.onBeforeCompile) THREE.Material.prototype.onBeforeCompile.call(decMat, sh); // keeps the game's grade uniform
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 color; varying float vDA;').replace('#include <uv_vertex>', '#include <uv_vertex>\nvDA = color.r;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vDA;').replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vDA;');
  };
  decMat.customProgramCacheKey = () => 'bn-dressing-decal';
  const deMesh = new THREE.Mesh(decB.count ? decB.build() : new THREE.BufferGeometry(), decMat); deMesh.renderOrder = 2; deMesh.name = 'dressingDecals'; group.add(deMesh);
  // loose boards: one instanced board, pivot at the top end
  const boardGeo = new THREE.BoxGeometry(0.15, 1, 0.03).translate(0, -0.5, 0);
  { const uv = boardGeo.attributes.uv, p = boardGeo.attributes.position; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getY(i) * -0.9, (1 + 0.04 + 0.92 * (p.getX(i) / 0.15 + 0.5)) / 4); } // timber band 1, grain along the board
  const boardMat = materials && materials.timber ? materials.timber() : new THREE.MeshStandardMaterial({ color: 0x5a4330, roughness: 0.85 });
  const boards = new THREE.InstancedMesh(boardGeo, boardMat, Math.max(1, loose.length)); boards.count = loose.length; boards.castShadow = true; boards.name = 'dressingLooseBoards'; boards.frustumCulled = false; group.add(boards);
  // rubble pool (falls from the torn board to the floor)
  const R = DRESSING.rubblePool, rubGeo = new THREE.IcosahedronGeometry(1, 0); rubGeo.scale(1, 0.6, 1);
  const rubble = new THREE.InstancedMesh(rubGeo, new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, name: 'dressingRubble' }), R); rubble.count = 0; rubble.name = 'dressingRubble'; rubble.frustumCulled = false; group.add(rubble);
  const rub = { px: new Float32Array(R), py: new Float32Array(R), pz: new Float32Array(R), vy: new Float32Array(R), vx: new Float32Array(R), vz: new Float32Array(R), s: new Float32Array(R), rot: new Float32Array(R), live: new Uint8Array(R), head: 0, used: 0 };
  for (let i = 0; i < R; i++) rubble.setColorAt(i, _c.setRGB(0.4, 0.38, 0.35));

  // per-frame board placement without allocation: precompute basis quaternions
  const boardQ = loose.map((b) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(b.op.right, UP, b.op.n)));
  const _qa = new THREE.Quaternion();
  function writeBoard(i) {
    const b = loose[i]; _qa.setFromAxisAngle(b.op.n, b.ang * b.side); _q.copy(boardQ[i]).premultiply(_qa);
    _m.compose(b.pivot, _q, _s.set(1, b.len, 1)); boards.setMatrixAt(i, _m);
  }
  for (let i = 0; i < loose.length; i++) writeBoard(i);
  boards.instanceMatrix.needsUpdate = true;

  const S = DRESSING.looseSwing;
  function onPlankBroken(opening, plankIndex, pos) {
    const oi = typeof opening === 'number' ? opening : openings.indexOf(opening); const o = openings[oi]; if (!o) return;
    const px = pos ? pos.x : o.pos.x, py = pos ? pos.y : (o.y0 || 0) + o.h / 2, pz = pos ? pos.z : o.pos.z;
    for (const b of loose) if (b.oi === oi) b.vel += (Math.random() - 0.3) * S.kick * 2;
    // rubble: a few lumps fall from the board height to the floor just inside
    for (let k = 0, n = DRESSING.perBreak[0] + Math.floor(Math.random() * (DRESSING.perBreak[1] - DRESSING.perBreak[0] + 1)); k < n; k++) {
      const i = rub.head; rub.head = (i + 1) % R; rub.used = Math.min(R, rub.used + 1);
      const lat = (Math.random() - 0.5) * o.w * 0.8;
      rub.px[i] = px + o.right.x * lat * 0.3 + o.n.x * 0.05; rub.py[i] = Math.max(0.05, py - 0.05); rub.pz[i] = pz + o.right.z * lat * 0.3 + o.n.z * 0.05;
      const sp = 0.4 + Math.random() * 1.2; rub.vx[i] = o.n.x * sp + o.right.x * (Math.random() - 0.5); rub.vz[i] = o.n.z * sp + o.right.z * (Math.random() - 0.5); rub.vy[i] = Math.random() * 1.2;
      rub.s[i] = 0.012 + Math.random() * 0.03; rub.rot[i] = Math.random() * 6.28; rub.live[i] = 1;
      const wood = Math.random() < 0.5; rubble.setColorAt(i, wood ? _c.setRGB(0.34, 0.24, 0.15) : _c.setRGB(0.45, 0.43, 0.39));
    }
    rubble.count = rub.used; if (rubble.instanceColor) rubble.instanceColor.needsUpdate = true;
    if (fx) { // splinters + dust from the torn board
      if (fx.debris) for (let k = 0; k < 4; k++) fx.debris.spawn('splinter', px, py, pz, o.n.x * (0.5 + Math.random() * 1.5) + (Math.random() - 0.5), Math.random() * 1.5, o.n.z * (0.5 + Math.random() * 1.5) + (Math.random() - 0.5));
      const st = IMPACT_TUNING.styles; if (fx.solid && st) fx.solid.cone(st.dust, 4, px, py, pz, o.n.x, 0.3, o.n.z, 0.9, 0.2, 0.8, 0.42, 0.38, 0.33, 0.1);
    }
  }
  function update(dt) {
    if (dt <= 0) return;
    let moved = false;
    for (let i = 0; i < loose.length; i++) {
      const b = loose[i]; if (Math.abs(b.vel) < 1e-4 && Math.abs(b.ang - b.base) < 1e-4) continue;
      b.vel += (-(b.ang - b.base) * S.stiffness - b.vel * S.damping) * dt; b.ang += b.vel * dt;
      if (b.ang - b.base > S.max) { b.ang = b.base + S.max; b.vel *= -0.3; } else if (b.ang - b.base < -S.max) { b.ang = b.base - S.max; b.vel *= -0.3; }
      writeBoard(i); moved = true;
    }
    if (moved) boards.instanceMatrix.needsUpdate = true;
    let any = false;
    for (let i = 0; i < R; i++) {
      if (!rub.live[i]) continue;
      rub.vy[i] -= 9.8 * dt; rub.px[i] += rub.vx[i] * dt; rub.py[i] += rub.vy[i] * dt; rub.pz[i] += rub.vz[i] * dt; rub.rot[i] += 6 * dt;
      const rest = rub.s[i] * 0.6; if (rub.py[i] <= rest) { rub.py[i] = rest; rub.vx[i] = 0; rub.vz[i] = 0; rub.vy[i] = 0; rub.live[i] = 0; }
      _q.setFromEuler(_e.set(rub.rot[i] * 0.7, rub.rot[i], 0)); _m.compose(_v.set(rub.px[i], rub.py[i], rub.pz[i]), _q, _s.set(rub.s[i], rub.s[i], rub.s[i])); rubble.setMatrixAt(i, _m); any = true;
    }
    if (any) rubble.instanceMatrix.needsUpdate = true;
  }
  function clear() { rub.live.fill(0); rub.used = 0; rub.head = 0; rubble.count = 0; for (const b of loose) { b.ang = b.base; b.vel = 0; } for (let i = 0; i < loose.length; i++) writeBoard(i); boards.instanceMatrix.needsUpdate = true; }
  function dispose() {
    scene.remove(group);
    for (const m of [stMesh, glMesh, deMesh]) m.geometry.dispose();
    boardGeo.dispose(); rubGeo.dispose(); statMat.dispose(); decMat.dispose(); decTex.dispose(); rubble.material.dispose(); boards.dispose(); rubble.dispose();
    if (!(materials && materials.glass)) glassMat.dispose(); if (!(materials && materials.timber)) boardMat.dispose();
  }
  return { group, onPlankBroken, update, clear, dispose, meshes: { detail: stMesh, glass: glMesh, decals: deMesh, boards, rubble }, loose, stats: () => ({ looseBoards: loose.length, rubble: rubble.count }) };
}
