// Game side of the debug / test gallery (System 7): the ACTIONS that zombies/game/debug.js documents, implemented on
// the live game, plus the two debug draws (hit-zone capsules, scanned room planes and openings).
//
// main.js builds it once and hands `tools.actions` to createDebugPage:
//   const tools = createDebugTools({ scene, ctx, zs, menu, settings, mood, spawnVariant, giveWeapon, refill, newGame,
//     nextRound, killZombie, wallHit, applyMoodQuality, alive, flags });   flags: main.js's dbgFlags object (optional)
//   tools.flags            session overrides read by main.js every frame (never saved):
//                          { god, infiniteAmmo, timeScale, noShadows, blackoutOff }
//   tools.update()         once per frame, after the zombies moved (redraws the capsules while that draw is on)
//   (the room draw rebuilds itself on ctx 'roomBuilt' while it is on)
//
// Spawns land SPAWN_DISTANCE m in front of the head (horizontal), pulled in so they stay inside the room, facing the
// player, as hunters already inside. "Frozen" sets z.hold (zombie/ai.js: stands, no walk / turn / attack, still takes
// hits, reacts and dies normally); "walking" is an ordinary hunter. Actions that need a game in progress (spawns, set
// round, weapons, points) start one first when the menu is up (newGame, then the game waits paused behind the page).
// While the debug page is open the world keeps running behind it (main.js), so walking spawns walk and bodies fall.
import * as THREE from 'three';
import { HIT_ZONES } from '../zombie/skeleton.js?v=3';
import { WEAPONS } from '../data/weapons.js?v=3';
import { SPAWN_DISTANCE } from './debug.js?v=3';

const LINEUP_GAP = 0.9;      // metres between line-up neighbours
const WALL_KEEP = 0.45;      // a spawn stays this far inside the wall it would land behind
const ZONE_COLORS = [[1, 0.25, 0.2], [1, 0.82, 0.25], [0.3, 0.85, 1], [0.3, 0.85, 1], [0.45, 1, 0.45], [0.45, 1, 0.45]]; // head, torso, arms, legs
const RING = 8;              // segments per capsule ring
const SEG_PER_ZONE = RING * 3; // 24 line segments: two rings + 4 sides (20) or 3 great circles (24) for the head sphere

export function createDebugTools(d) {
  const { scene, ctx, zs, menu, settings, mood } = d;
  const G = ctx.G, R = ctx.R, zombies = ctx.zombies;
  const flags = d.flags || { god: false, infiniteAmmo: false, timeScale: 1, noShadows: false, blackoutOff: false };
  const _p = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _o = new THREE.Vector3();

  const playing = () => G.state === 'wave' || G.state === 'intermission';
  // spawns, rounds and weapons need a game: from the menu (or game over) one starts and waits paused behind the page
  function ensureGame() {
    if (playing()) return false;
    d.newGame(); G.paused = true; menu.go('debug');
    return true;
  }
  // a point `dist` m in front of the head (horizontal), `side` m to its right, kept inside the room's walls
  function spot(dist, side, out) {
    const hp = ctx.headPos; _f.copy(ctx.headDir).setY(0); if (_f.lengthSq() < 1e-4) _f.set(0, 0, -1); _f.normalize();
    _r.set(-_f.z, 0, _f.x);
    _o.set(hp.x, 1.0, hp.z); const wall = d.wallHit(_o, _f, dist + WALL_KEEP + 1);
    const ahead = Math.max(0.8, Math.min(dist, wall - WALL_KEEP));
    out.set(hp.x, 0, hp.z).addScaledVector(_f, ahead).addScaledVector(_r, side);
    for (const w of R.walls) { // a line-up wider than the room: pull each one back inside every wall
      const dd = (out.x - w.c.x) * w.n.x + (out.z - w.c.z) * w.n.z;
      if (dd < WALL_KEEP && dd > -2) { out.x += w.n.x * (WALL_KEEP - dd); out.z += w.n.z * (WALL_KEEP - dd); }
    }
    return out;
  }
  function place(variant, typeName, opts, side = 0) {
    const z = d.spawnVariant(variant, typeName, spot(opts && opts.distance > 0 ? opts.distance : SPAWN_DISTANCE, side, _p));
    if (!z) return null;
    z.hold = !!(opts && opts.frozen); if (z.hold) z.cur = 0;
    return z;
  }
  function nearest() {
    let best = null, bd = Infinity;
    for (const z of zombies) { if (!d.alive(z)) continue; const dd = Math.hypot(z.pos.x - ctx.headPos.x, z.pos.z - ctx.headPos.z); if (dd < bd) { bd = dd; best = z; } }
    return best;
  }
  function handFor(side) {
    const hands = ctx.hands;
    return hands.find((h) => h.ctrl && h.ctrl.handedness === side) || (side === 'right' ? hands[hands.length - 1] : hands.find((h) => !h.ctrl || h.ctrl.handedness !== 'right')) || hands[0] || null;
  }
  const mode = (o) => (o && o.frozen ? 'frozen' : 'walking');

  const actions = {
    back() { menu.go('settings'); },
    state() {
      return { round: G.round, ragdollOnKill: zs.forceRagdoll, infiniteAmmo: flags.infiniteAmmo, god: flags.god, blackout: !flags.blackoutOff,
        flashlight: settings.flashlight, shadows: !flags.noShadows, perfHud: settings.perfHud, quality: settings.quality, hitZones: hit.on, roomDebug: room.on, timeScale: flags.timeScale };
    },
    spawnVariant(variant, opts) { ensureGame(); const z = place(variant, 'walker', opts); return z ? `Spawned ${variant} (${mode(opts)})` : false; },
    spawnType(typeName, opts) { ensureGame(); const z = place(null, typeName, opts); return z ? `Spawned ${typeName} as ${z.variant} (${mode(opts)})` : false; },
    spawnLineup(opts) {
      ensureGame(); const ids = (opts && opts.variants) || [], n = ids.length; let k = 0;
      for (let i = 0; i < n; i++) if (place(ids[i], 'walker', opts, (i - (n - 1) / 2) * LINEUP_GAP)) k++;
      return k ? `Line-up of ${k} (${mode(opts)})` : false;
    },
    killAll() { let n = 0; for (const z of zombies) if (d.alive(z)) { d.killZombie(z, { noPoints: true }); n++; } return `Killed ${n} zombie${n === 1 ? '' : 's'}`; },
    setRagdollOnKill(on) { zs.forceRagdoll = on; return zs.forceRagdoll; },
    dismemberNearest(bone) {
      const z = nearest(); if (!z) return 'No live zombie to cut';
      const before = z.ds.severed, after = zs.dismember(z, bone);
      return bone === 4 ? `Beheaded the nearest ${z.variant}` : after !== before ? `Severed bone ${bone} of the nearest ${z.variant}` : `Bone ${bone} was already gone`;
    },
    setRound(n) {
      n = Math.max(1, Math.min(999, n | 0)); ensureGame();
      zs.clear(); G.round = n - 1; d.nextRound(); return n;
    },
    giveWeapon(wi, tier, hand) {
      ensureGame(); const h = handFor(hand); if (!h) return false;
      const it = d.giveWeapon(wi, h); it.tier = Math.max(0, Math.min(2, tier | 0)); d.refill(it);
      const side = h.ctrl ? h.ctrl.handedness : 'only';
      return `Gave ${WEAPONS[wi].name}${it.tier ? ' ' + '★'.repeat(it.tier) : ''} to the ${side} hand`;
    },
    setInfiniteAmmo(on) { flags.infiniteAmmo = !!on; return flags.infiniteAmmo; },
    setGodMode(on) { flags.god = !!on; if (on) G.hp = G.maxHp; return flags.god; },
    addPoints(n) { ensureGame(); G.points += n; return `+${n} points (${G.points})`; },
    setBlackout(on) { flags.blackoutOff = !on; mood.setBlackout(on ? settings.blackout : 0, 0.3); return !flags.blackoutOff; },
    setFlashlight(on) { settings.set('flashlight', !!on); return settings.flashlight; },
    setShadows(on) { flags.noShadows = !on; d.applyMoodQuality(); return !flags.noShadows; },
    setPerfHud(on) { settings.set('perfHud', !!on); return settings.perfHud; },
    cycleQuality() { settings.cycle('quality'); return settings.quality; },
    setHitZones(on) { hit.set(on); return hit.on; },
    setRoomDebug(on) { room.set(on); return room.on; },
    setTimeScale(s) { flags.timeScale = s === 0.25 ? 0.25 : 1; return flags.timeScale; },
  };

  // ---- hit-zone capsules of every live zombie (line segments, one draw call, refreshed every frame while on)
  const hit = (() => {
    const NZ = HIT_ZONES.length, maxV = zombies.length * NZ * SEG_PER_ZONE * 2;
    const pos = new Float32Array(maxV * 3), col = new Float32Array(maxV * 3), geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    const mesh = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.85, toneMapped: false }));
    mesh.name = 'debugHitZones'; mesh.renderOrder = 36; mesh.frustumCulled = false; mesh.visible = false; scene.add(mesh);
    const A = new THREE.Vector3(), B = new THREE.Vector3(), U = new THREE.Vector3(), P = new THREE.Vector3(), Q = new THREE.Vector3(), T = new THREE.Vector3();
    let n = 0, cr = 1, cg = 1, cb = 1;
    const v = (x, y, z) => { const i = n * 3; pos[i] = x; pos[i + 1] = y; pos[i + 2] = z; col[i] = cr; col[i + 1] = cg; col[i + 2] = cb; n++; };
    function ring(c, a, b, r) { // circle around c in the plane of unit vectors a, b
      for (let k = 0; k < RING; k++) {
        const t0 = (k / RING) * Math.PI * 2, t1 = ((k + 1) / RING) * Math.PI * 2;
        v(c.x + (a.x * Math.cos(t0) + b.x * Math.sin(t0)) * r, c.y + (a.y * Math.cos(t0) + b.y * Math.sin(t0)) * r, c.z + (a.z * Math.cos(t0) + b.z * Math.sin(t0)) * r);
        v(c.x + (a.x * Math.cos(t1) + b.x * Math.sin(t1)) * r, c.y + (a.y * Math.cos(t1) + b.y * Math.sin(t1)) * r, c.z + (a.z * Math.cos(t1) + b.z * Math.sin(t1)) * r);
      }
    }
    function update() {
      n = 0;
      for (const z of zombies) {
        if (!d.alive(z)) continue;
        const wp = z.pose.wp, ws = z.pose.ws, sc = z.rig.scale;
        for (let k = 0; k < NZ; k++) {
          const Z = HIT_ZONES[k], bs = ws[Z[4]]; if (bs === 0) continue; // severed: no zone (as in the ray test)
          const r = Z[2] * sc * bs, c = ZONE_COLORS[Z[3]]; cr = c[0]; cg = c[1]; cb = c[2];
          A.set(wp[Z[0] * 3], wp[Z[0] * 3 + 1], wp[Z[0] * 3 + 2]); B.set(wp[Z[1] * 3], wp[Z[1] * 3 + 1], wp[Z[1] * 3 + 2]);
          if (k === 0) { // the head is a sphere at the middle of neck-top..head-top
            A.lerp(B, 0.5); P.set(1, 0, 0); Q.set(0, 1, 0); T.set(0, 0, 1);
            ring(A, P, Q, r); ring(A, Q, T, r); ring(A, P, T, r); continue;
          }
          U.subVectors(B, A); if (U.lengthSq() < 1e-10) U.set(0, 1, 0); U.normalize();
          P.set(Math.abs(U.y) < 0.9 ? 0 : 1, Math.abs(U.y) < 0.9 ? 1 : 0, 0).cross(U).normalize(); Q.crossVectors(U, P);
          ring(A, P, Q, r); ring(B, P, Q, r);
          for (let s = 0; s < 4; s++) { const a = s * Math.PI / 2, ox = (P.x * Math.cos(a) + Q.x * Math.sin(a)) * r, oy = (P.y * Math.cos(a) + Q.y * Math.sin(a)) * r, oz = (P.z * Math.cos(a) + Q.z * Math.sin(a)) * r; v(A.x + ox, A.y + oy, A.z + oz); v(B.x + ox, B.y + oy, B.z + oz); }
        }
      }
      geo.setDrawRange(0, n); geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
      geo.attributes.position.clearUpdateRanges(); geo.attributes.position.addUpdateRange(0, n * 3);
      geo.attributes.color.clearUpdateRanges(); geo.attributes.color.addUpdateRange(0, n * 3);
    }
    return { mesh, update, get on() { return mesh.visible; }, set(on) { mesh.visible = !!on; if (on) update(); }, get segments() { return n / 2; } };
  })();

  // ---- scanned room: wall rectangles (+ normal ticks), openings (cross-braced), the floor; rebuilt with each room
  const room = (() => {
    const group = new THREE.Group(); group.name = 'debugRoom'; group.visible = false; scene.add(group);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9, toneMapped: false });
    let mesh = null, segs = 0;
    function build() {
      if (mesh) { mesh.geometry.dispose(); group.remove(mesh); mesh = null; }
      const P = [], C = [], seg = (a, b, c) => { P.push(a.x, a.y, a.z, b.x, b.y, b.z); C.push(...c, ...c); };
      const corner = (c, right, u, y) => new THREE.Vector3().copy(c).addScaledVector(right, u).setY(y);
      const quad = (c, right, u0, u1, y0, y1, colr, cross) => {
        const a = corner(c, right, u0, y0), b = corner(c, right, u1, y0), e = corner(c, right, u1, y1), f = corner(c, right, u0, y1);
        seg(a, b, colr); seg(b, e, colr); seg(e, f, colr); seg(f, a, colr); if (cross) { seg(a, e, colr); seg(b, f, colr); }
      };
      for (const w of R.walls) {
        quad(w.c, w.right, -w.w / 2, w.w / 2, 0.01, w.h, [0.35, 0.75, 1], false);
        const m = new THREE.Vector3().copy(w.c).setY(1.2); seg(m, new THREE.Vector3().copy(m).addScaledVector(w.n, 0.35), [0.35, 0.75, 1]); // normal (into the room)
      }
      for (const op of R.openings) quad(op.pos, op.right, -op.w / 2, op.w / 2, op.y0, op.y0 + op.h, op.real ? [1, 0.55, 0.15] : [1, 0.2, 0.75], true);
      for (const pl of R.pushPlanes || []) if (pl.normal.y > 0.5) { // the floor plane: a 2 m cross where the room's centre is
        const c = pl.centre; seg(new THREE.Vector3(c.x - 1, 0.01, c.z), new THREE.Vector3(c.x + 1, 0.01, c.z), [0.6, 1, 0.5]); seg(new THREE.Vector3(c.x, 0.01, c.z - 1), new THREE.Vector3(c.x, 0.01, c.z + 1), [0.6, 1, 0.5]);
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      mesh = new THREE.LineSegments(g, mat); mesh.renderOrder = 36; mesh.frustumCulled = false; group.add(mesh); segs = P.length / 6;
    }
    return { group, build, get on() { return group.visible; }, set(on) { group.visible = !!on; if (on) build(); }, get segments() { return segs; } };
  })();

  function update() { if (hit.on) hit.update(); }
  function roomBuilt() { if (room.on) room.build(); }
  ctx.on('roomBuilt', roomBuilt);
  return { actions, flags, update, roomBuilt, hitDraw: hit, roomDraw: room, ensureGame };
}
