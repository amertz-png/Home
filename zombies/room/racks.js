// Breach Night — wall-rack guns (System 6 performance pass): every weapon station's display gun, merged per room.
//
//   const racks = createRacks({ parent, renderer })
//   racks.build(list)        list = [{ id, matrix, pivot: Vector3, phase }] after the stations are laid out (main.js
//                            buildStations): id = weapon id, matrix = gun space -> room space at rest (the display gun's
//                            placement on its rack), pivot = the point it sways about (vertical axis), phase = sway phase.
//   racks.update(t, head, q) every frame: t = wall seconds (sway), head = Vector3, q = ctx.quality (rackDetail)
//   racks.dispose()          frees the merged geometry (the cached per-weapon display geometry stays in weapon/models.js)
//   racks.meshes             { lod, full } (tests, debug); racks.visible = false hides them all
//
// Draw cost: ONE draw call per eye for all the racks (was one per rack), plus one more for the near-detail swap below.
//   quality.rackDetail 1 (high, ultra): the full display models (~2-4k triangles each), merged.
//   quality.rackDetail 0 (low, medium): the cheap rack LOD (weapon/models.js displayGeometry(id, true), ~400-1,100
//     triangles), merged; the one rack nearest the head inside RACK.near metres is drawn from the full-detail mesh instead
//     (its LOD copy collapses in the vertex shader), so the gun the player walks up to buy is the detailed one.
// Both meshes are built at room build and share one shader program: a governor step between the tiers only toggles them.
// The sway (weapon/models.js rackMaterial) runs in the vertex shader; nothing is re-uploaded per frame.
import * as THREE from 'three';
import { displayGeometry, rackMaterial } from '../weapon/models.js?v=3';
import { RACK } from '../data/environment.js?v=3';

const _v = new THREE.Vector3();

function bake(list, lod) { // -> { geo, start[], count[] }  non-indexed concat of every rack, + rackSway (pivot x, z, phase, index)
  const geos = list.map((r) => displayGeometry(r.id, lod)), names = Object.keys(geos[0].attributes).filter((k) => geos.every((g) => g.attributes[k]));
  let n = 0; for (const g of geos) n += g.attributes.position.count;
  const out = new THREE.BufferGeometry(), arrays = {}, sway = new Float32Array(n * 4), start = [], count = [];
  for (const k of names) arrays[k] = new Float32Array(n * geos[0].attributes[k].itemSize);
  const nm = new THREE.Matrix3();
  let o = 0;
  geos.forEach((g, i) => {
    const r = list[i], c = g.attributes.position.count; nm.getNormalMatrix(r.matrix); start.push(o); count.push(c);
    for (const k of names) {
      const a = g.attributes[k], sz = a.itemSize, dst = arrays[k];
      if (k === 'position') for (let j = 0; j < c; j++) { _v.fromBufferAttribute(a, j).applyMatrix4(r.matrix); dst[(o + j) * 3] = _v.x; dst[(o + j) * 3 + 1] = _v.y; dst[(o + j) * 3 + 2] = _v.z; }
      else if (k === 'normal') for (let j = 0; j < c; j++) { _v.fromBufferAttribute(a, j).applyMatrix3(nm).normalize(); dst[(o + j) * 3] = _v.x; dst[(o + j) * 3 + 1] = _v.y; dst[(o + j) * 3 + 2] = _v.z; }
      else dst.set(a.array.subarray(0, c * sz), o * sz);
    }
    for (let j = 0; j < c; j++) { const q = (o + j) * 4; sway[q] = r.pivot.x; sway[q + 1] = r.pivot.z; sway[q + 2] = r.phase; sway[q + 3] = i; }
    o += c;
  });
  for (const k of names) out.setAttribute(k, new THREE.BufferAttribute(arrays[k], geos[0].attributes[k].itemSize));
  out.setAttribute('rackSway', new THREE.BufferAttribute(sway, 4));
  out.computeBoundingSphere(); out.boundingSphere.radius += 0.1; // the sway moves a muzzle a few centimetres
  return { geo: out, start, count };
}

export function createRacks({ parent }) {
  const matLod = rackMaterial(), matFull = rackMaterial(); // same program; own uRackHide each
  let list = [], lod = null, full = null, near = -1;
  const meshes = { lod: null, full: null };
  function dispose() {
    for (const m of [meshes.lod, meshes.full]) if (m) { m.removeFromParent(); m.geometry.dispose(); }
    meshes.lod = meshes.full = null; lod = full = null; list = []; near = -1;
  }
  function mesh(b, mat, name) {
    const m = new THREE.Mesh(b.geo, mat); m.name = name; m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false; parent.add(m); return m;
  }
  const api = {
    meshes,
    visible: true, // false hides every rack (tests, debug)
    get count() { return list.length; },
    get near() { return near; },
    build(racks) {
      dispose(); list = racks.slice(); if (!list.length) return;
      lod = bake(list, true); full = bake(list, false);
      meshes.lod = mesh(lod, matLod, 'racksLod'); meshes.full = mesh(full, matFull, 'racksFull');
    },
    update(t, head, q) {
      matLod.userData.time.value = t; // shared by both materials
      if (!list.length) return;
      if (!api.visible) { meshes.lod.visible = meshes.full.visible = false; return; }
      if (q.rackDetail) { // everything full detail
        meshes.lod.visible = false; meshes.full.visible = true; full.geo.setDrawRange(0, Infinity); near = -1; return;
      }
      let best = -1, bd = RACK.near; // nearest rack within RACK.near (the current one keeps RACK.keep metres of hysteresis)
      for (let i = 0; i < list.length; i++) { const p = list[i].pivot, dx = p.x - head.x, dy = p.y - head.y, dz = p.z - head.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) - (i === near ? RACK.keep : 0); if (d < bd) { bd = d; best = i; } }
      near = best; meshes.lod.visible = true; matLod.userData.hide.value = best;
      meshes.full.visible = best >= 0; if (best >= 0) full.geo.setDrawRange(full.start[best], full.count[best]);
    },
    dispose,
  };
  return api;
}
