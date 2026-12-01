// Ballistics for Breach Night (realism overhaul, system 3): hitscan rounds with penetration and range falloff.
//
// A round walks its ray through everything in the way, nearest first: the boards nailed across an opening, the glass
// still hanging in a window, door/window frames, zombies (the skeleton hit zones of zombie/ai.js), props (System 5 hook)
// and finally the scanned walls, floor and ceiling. Each thing it passes through costs penetration energy
// (data/weapons.js MATERIAL_PEN); every hit after that does damage x min(1, energy left) x range falloff
// (data/weapons.js BALLISTICS per weapon). Walls, frames and the metal station plates stop it. Shotguns call this once
// per pellet. Surface impacts go through ctx.fx.impacts.
//
// API
//   const B = createBallistics()
//   B.hitscan(origin, dir, w, it, hand, dmg, shotPower, fxPower) -> metres to where the round stopped (or left the room /
//       ran out of range; capped at the weapon's range). Damage entry point: ctx.fn.hurtZombie with zone/bone/point/dir.
//   B.rayBoards(o, d, maxT) -> 'wood' | 'glass' | 'frame' | null    nearest board / glass / frame of any opening; the point
//       and normal land in B.boardHit.p / B.boardHit.n (reused)
//   B.stationAt(p) -> bool                                          point on the wall inside a station's metal plate
//   B.last = { zombies, boards, energy }                             what the last hitscan passed through (tests, debug)
//
// Props hook (System 5): when ctx.fn.rayProps(origin, dir, maxT) exists it returns the distance to the first prop the
// ray meets (Infinity for none) and fills ctx.fn.rayProps.hit = { p: Vector3, n: Vector3, surface, pen, prop }; the round
// then pays `pen` (default MATERIAL_PEN.prop) and ctx.fn.hitProp(prop, point, dir, power) is called if it exists.
//
// Nothing here allocates per call (module scratch; the hit list of rayZombies is consumed before the next ray query).
import * as THREE from 'three';
import { ctx } from '../core/ctx.js?v=3';
import { MATERIAL_PEN, ballisticsOf } from '../data/weapons.js?v=3';
import { FX_GAME } from '../data/tuning.js?v=3';

const V = () => new THREE.Vector3();
const MAX_BOARDS = 4;

export function createBallistics() {
  const R = () => ctx.R;
  const boardHit = { p: V(), n: V() };
  const crossings = Array.from({ length: MAX_BOARDS }, () => ({ t: 0, kind: '', p: V(), n: V() }));
  const _o = V(), _wp = V(), _wn = V(), _pt = V(), _bq = V(), _pp = V(), _pn = V();
  const HIT = { head: false, zone: -1, bone: -1, point: null, dir: null, power: 0, hand: null, kind: 'bullet' }; // reused, consumed at once
  const last = { zombies: 0, boards: 0, energy: 0 };
  const params = [];
  const paramsOf = (w) => params[w.id] || (params[w.id] = ballisticsOf(w.id));

  function stationAt(p) {
    const st = R().stations;
    for (let i = 0; i < st.length; i++) {
      const s = st[i]; _bq.copy(p).sub(s.c);
      if (Math.abs(_bq.dot(s.n)) < 0.06 && Math.abs(_bq.x * s.n.z - _bq.z * s.n.x) < FX_GAME.plateHalfW && Math.abs(_bq.y) < FX_GAME.plateHalfH) return true;
    }
    return false;
  }
  function inTri(px, py, ax, ay, bx, by, cx, cy) {
    const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by), d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy), d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
    return !(((d1 < 0) || (d2 < 0) || (d3 < 0)) && ((d1 > 0) || (d2 > 0) || (d3 > 0)));
  }
  // Cheap ray test against the boards, frames and hanging glass of every opening (a plane per opening, then 2-D tests).
  function rayBoards(o, d, maxT) {
    let best = maxT, kind = null; const ops = R().openings;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i], dn = d.dot(op.n); if (dn > -1e-4) continue;
      const t = (op.pos.x + op.n.x * FX_GAME.plankDepth - o.x) * op.n.x / dn + (op.pos.z + op.n.z * FX_GAME.plankDepth - o.z) * op.n.z / dn;
      if (t <= 0.02 || t >= best) continue;
      const qx = o.x + d.x * t, qy = o.y + d.y * t, qz = o.z + d.z * t, u = (qx - op.pos.x) * op.right.x + (qz - op.pos.z) * op.right.z, au = Math.abs(u), F = op.frameW;
      let k = null;
      if (au < op.w / 2 + F && qy > op.y0 - 0.05 && qy < op.y0 + op.h + F && (au > op.w / 2 || qy > op.y0 + op.h)) k = 'frame';
      else if (au < op.w / 2 + 0.15 && qy > op.y0 && qy < op.y0 + op.h + 0.1) {
        for (let j = 0; j < op.planks.length; j++) { const pl = op.planks[j], m = pl.mesh; if (pl.hp <= 0 || !m.visible) continue; if (Math.abs(qy - (m.position.y + (u - m.position.x) * Math.sin(m.rotation.z))) < 0.0775) { k = 'wood'; break; } }
        if (!k && op.shards.length && au < op.w / 2) { const S = op.shards; for (let j = 0; j < S.length; j += 6) if (inTri(u, qy, S[j], S[j + 1], S[j + 2], S[j + 3], S[j + 4], S[j + 5])) { k = 'glass'; break; } }
      }
      if (k) { best = t; kind = k; boardHit.p.set(qx, qy, qz); boardHit.n.copy(op.n); }
    }
    return kind;
  }

  // Board / glass / frame crossings along the ray, nearest first (each opening plane is crossed at most once per ray).
  function collectBoards(o, d, maxT) {
    let n = 0, from = 0;
    while (n < MAX_BOARDS) {
      _o.copy(o).addScaledVector(d, from);
      const k = rayBoards(_o, d, maxT - from); if (!k) break;
      const c = crossings[n++]; c.kind = k; c.p.copy(boardHit.p); c.n.copy(boardHit.n); c.t = from + _o.distanceTo(boardHit.p);
      if (k === 'frame') break;
      from = c.t + 0.03;
    }
    return n;
  }

  function hitscan(o, d, w, it, hand, dmg, shotPower, fxPower) {
    const P = paramsOf(w), fn = ctx.fn, imp = ctx.fx.impacts;
    const wt = fn.wallHit(o, d), solid = wt < Infinity; if (solid) { _wp.copy(R().hit.p); _wn.copy(R().hit.n); }
    const maxT = Math.min(w.range, wt);
    let propT = Infinity, propPen = 0;
    if (fn.rayProps) { propT = fn.rayProps(o, d, maxT); if (propT < maxT) { const ph = fn.rayProps.hit; _pp.copy(ph.p); _pn.copy(ph.n); propPen = ph.pen != null ? ph.pen : MATERIAL_PEN.prop; } }
    const nb = collectBoards(o, d, maxT);
    const hits = fn.rayZombies(o, d, maxT); // reused array: consumed below before any other ray query
    let energy = P.pen, i = 0, j = 0, nz = 0, nbx = 0, end = maxT, stopped = false;
    while (!stopped) {
      const tz = i < hits.length ? hits[i].t : Infinity, tb = j < nb ? crossings[j].t : Infinity, tp = propT;
      const t = Math.min(tz, tb, tp); if (t >= maxT || t === Infinity) break;
      if (t === tb) { // board, glass or frame
        const c = crossings[j++]; nbx++;
        imp.impact(c.kind === 'frame' ? 'wood' : c.kind, c.p.x, c.p.y, c.p.z, c.n.x, c.n.y, c.n.z, d.x, d.y, d.z, fxPower * Math.min(1, energy));
        energy -= MATERIAL_PEN[c.kind];
        if (energy <= P.minEnergy) { stopped = true; end = t; }
      } else if (t === tp) { // prop (System 5)
        if (fn.hitProp) fn.hitProp(fn.rayProps.hit.prop, _pp, d, shotPower * Math.min(1, energy));
        else imp.impact(fn.rayProps.hit.surface || 'wood', _pp.x, _pp.y, _pp.z, _pn.x, _pn.y, _pn.z, d.x, d.y, d.z, fxPower);
        energy -= propPen; propT = Infinity;
        if (energy <= P.minEnergy) { stopped = true; end = t; }
      } else { // zombie
        const h = hits[i++], k = Math.min(1, energy) * falloff(P, t);
        _pt.set(h.px, h.py, h.pz);
        HIT.head = h.head; HIT.zone = h.zone; HIT.bone = h.bone; HIT.point = _pt; HIT.dir = d; HIT.power = shotPower * Math.min(1, energy); HIT.hand = hand;
        fn.hurtZombie(h.z, dmg * k, HIT); if (w.pin) h.z.slow = w.pin; nz++;
        energy -= MATERIAL_PEN.flesh;
        if (energy <= P.minEnergy) { stopped = true; end = t; }
      }
    }
    if (!stopped && solid && wt < w.range) imp.impact(stationAt(_wp) ? 'metal' : 'plaster', _wp.x, _wp.y, _wp.z, _wn.x, _wn.y, _wn.z, d.x, d.y, d.z, fxPower * Math.min(1, energy));
    last.zombies = nz; last.boards = nbx; last.energy = Math.max(0, energy);
    return end;
  }
  function falloff(P, t) {
    if (t <= P.falloffStart) return 1;
    const u = Math.min(1, (t - P.falloffStart) / Math.max(1e-3, P.falloffEnd - P.falloffStart));
    return 1 + (P.falloffMin - 1) * u * u * (3 - 2 * u);
  }

  return { hitscan, rayBoards, stationAt, inTri, boardHit, last };
}
