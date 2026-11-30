import assert from 'node:assert/strict';
import { parseRoom, layoutSlots, virtualOpenings, wallPanels, fallbackRoom, labelKind, seededRandom, SLOT_ROWS, SLOT_HALF_H } from '../zombies/room.js';
import { WALL_ORDER } from '../zombies/data.js';

// Layout rules every slot list must obey: clear of openings, no overlapping panels, rows that fit under the ceiling.
function checkSlots(walls, openings, slots, what) {
  for (const s of slots) {
    assert.ok(SLOT_ROWS.includes(s.y) && s.y === SLOT_ROWS[s.row], what + ': slot sits on a known row');
    assert.ok(s.row === 0 || walls[s.wall].h >= s.y + SLOT_HALF_H, what + ': upper rows fit under the ceiling');
    assert.ok(Math.abs(s.u) <= walls[s.wall].w / 2 - 0.3, what + ': panel stays on its wall');
    for (const o of openings) if (o.wall === s.wall) assert.ok(Math.abs(s.u - o.u) > o.w / 2 + 0.45, what + ': slots keep clear of openings');
    const w = walls[s.wall]; assert.ok(Math.hypot(s.x - (w.cx + w.nz * s.u), s.z - (w.cz - w.nx * s.u)) < 1e-9, what + ': world position matches the wall');
  }
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) if (slots[i].wall === slots[j].wall && slots[i].row === slots[j].row) assert.ok(Math.abs(slots[i].u - slots[j].u) > 0.65, what + ': slots do not overlap');
}
const slotKey = (s) => `${s.row}|${s.x.toFixed(3)}|${s.z.toFixed(3)}`;

// Build a Quest-style vertical plane: plane-space Y is the normal, polygon lies in plane XZ.
function plane(label, cx, cy, cz, yaw, w, h, flip = false) {
  const tx = Math.cos(yaw), tz = -Math.sin(yaw);        // horizontal tangent
  let nx = Math.sin(yaw), nz = Math.cos(yaw); if (flip) { nx = -nx; nz = -nz; }
  const m = [tx, 0, tz, 0, nx, 0, nz, 0, 0, -1, 0, 0, cx, cy, cz, 1]; // col2 = down
  return { label, m, poly: [{ x: -w / 2, y: 0, z: -h / 2 }, { x: w / 2, y: 0, z: -h / 2 }, { x: w / 2, y: 0, z: h / 2 }, { x: -w / 2, y: 0, z: h / 2 }, { x: -w / 2, y: 0, z: -h / 2 }] };
}
const rot = (x, z, a) => [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)];
for (const A of [0, 0.5, 2.1]) {
  // 4 m x 5 m room, 2.5 m ceiling, rotated by A, centred at (1, -2)
  const P = (label, lx, ly, lz, yaw, w, h, flip) => { const [x, z] = rot(lx, lz, A); return plane(label, x + 1, ly, z - 2, yaw + A, w, h, flip); };
  const planes = [
    P('wall', 0, 1.25, -2.5, 0, 4, 2.5), P('wall', 0, 1.25, 2.5, Math.PI, 4, 2.5, true), // one normal deliberately facing out
    P('wall', -2, 1.25, 0, Math.PI / 2, 5, 2.5), P('wall', 2, 1.25, 0, -Math.PI / 2, 5, 2.5),
    P('door', 1, 1.0, -2.49, 0, 0.9, 2.0), P('window', -1.98, 1.5, 0.8, Math.PI / 2, 1.4, 1.0),
    P('door frame', 1, 1.02, -2.48, 0, 1.0, 2.04),
    { label: 'floor', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, -2, 1], poly: [{ x: -2, y: 0, z: -2.5 }, { x: 2, y: 0, z: 2.5 }] },
    P('couch', 0, 0.4, 1, 0, 2, 0.8), P('wall art', 1.9, 1.5, 1, -Math.PI / 2, 0.6, 0.4),
  ];
  const r = parseRoom(planes, { x: 1.2, z: -1.8 });
  assert.equal(r.walls.length, 4, 'four walls'); assert.equal(r.openings.length, 2, 'door + window, frame de-duplicated');
  for (const w of r.walls) assert.ok((1 - w.cx) * w.nx + (-2 - w.cz) * w.nz > 0, 'normals face into the room');
  const door = r.openings.find((o) => o.kind === 'door'), win = r.openings.find((o) => o.kind === 'window');
  assert.ok(door && win);
  assert.ok(Math.abs(door.w - 1.0) < 0.11 && door.y0 === 0 && Math.abs(door.h - 2.04) < 0.06, `door size ${door.w} ${door.h}`);
  assert.ok(Math.abs(win.w - 1.4) < 0.02 && Math.abs(win.y0 - 1.0) < 0.02 && Math.abs(win.h - 1.0) < 0.02, 'window size');
  // opening world position must match where the real door is
  const dw = r.walls[door.wall], [ex, ez] = rot(1, -2.5, A);
  assert.ok(Math.hypot(dw.cx + dw.nz * door.u - (ex + 1), dw.cz - dw.nx * door.u - (ez - 2)) < 0.05, 'door position');
  const ww = r.walls[win.wall], [wx, wz] = rot(-2, 0.8, A);
  assert.ok(Math.hypot(ww.cx + ww.nz * win.u - (wx + 1), ww.cz - ww.nx * win.u - (wz - 2)) < 0.05, 'window position');
  const slots = layoutSlots(r.walls, r.openings);
  assert.ok(slots.length >= WALL_ORDER.length, 'every station fits a 4 x 5 m room: ' + slots.length);
  checkSlots(r.walls, r.openings, slots, '4x5');
  for (const s of slots.filter((q) => q.row === 0)) for (const o of r.openings) if (o.wall === s.wall) assert.ok(Math.abs(s.u - o.u) > o.w / 2 + 0.5, 'main row keeps the full clearance');
  // deterministic: the same scan gives the same slots, and so does the same scan with its planes listed in another order
  assert.deepEqual(layoutSlots(r.walls, r.openings), slots, 'same room, same slots');
  const r2 = parseRoom([...planes].reverse(), { x: 1.2, z: -1.8 });
  assert.deepEqual(layoutSlots(r2.walls, r2.openings).map(slotKey), slots.map(slotKey), 'slot order does not depend on the order of the scan');
  const wp = wallPanels(ww, r.openings, win.wall);
  assert.equal(wp.panels.length, 4, 'window wall: left, above, below, right');
  assert.equal(r.found.other, 3);
}
// No doors/windows labelled -> virtual ones; no planes at all -> nothing
{
  const walls = fallbackRoom(0, 0), v = virtualOpenings(walls, () => 0.5);
  assert.equal(v.length, 4); assert.ok(v.some((o) => o.kind === 'door') && v.some((o) => o.kind === 'window'));
  assert.equal(parseRoom([], { x: 0, z: 0 }).walls.length, 0);
  assert.equal(labelKind('wall art'), 'other'); assert.equal(labelKind('wall face'), 'wall'); assert.equal(labelKind('Door Frame'), 'door');
}
// Stand-in room (5.2 m): the layout is the same every time and holds every entry of WALL_ORDER
{
  const walls = fallbackRoom(0, 0), v = virtualOpenings(walls), slots = layoutSlots(walls, v);
  assert.deepEqual(virtualOpenings(fallbackRoom(0, 0)), v, 'stand-in openings are deterministic');
  assert.deepEqual(virtualOpenings(fallbackRoom(3, -7)).map((o) => o.u), v.map((o) => o.u), 'moving the room does not reshuffle it');
  assert.ok(slots.length >= WALL_ORDER.length, 'stand-in room fits all stations: ' + slots.length);
  assert.equal(WALL_ORDER.length, 19);
  checkSlots(walls, v, slots, 'stand-in');
  assert.ok(slots.slice(0, 8).every((s) => s.row === 0), 'the first stations stay on the main row');
  // wherever the stand-in openings land, everything still fits
  const rnd = seededRandom(12345);
  for (let i = 0; i < 400; i++) { const o = virtualOpenings(walls, rnd), s = layoutSlots(walls, o); assert.ok(s.length >= 19, 'stand-in sweep: ' + s.length); checkSlots(walls, o, s, 'stand-in sweep'); }
}
// Small rooms: a 3 x 3 m room with a real door and window fits everything on extra rows; even with four boarded
// stand-in openings it keeps the first twelve stations (crate, bench and the cheap guns among them)
{
  const walls = fallbackRoom(0, 0, 1.5).map((w) => ({ ...w, h: 2.4 }));
  const real = [{ wall: 0, u: 0.3, y0: 0, w: 0.9, h: 2.0, kind: 'door', real: true }, { wall: 2, u: -0.2, y0: 1.0, w: 1.2, h: 1.0, kind: 'window', real: true }];
  const a = layoutSlots(walls, real); assert.ok(a.length >= 19, '3x3 with a door and a window: ' + a.length); checkSlots(walls, real, a, '3x3');
  assert.ok(a.some((s) => s.row > 0), 'a short room uses a second row');
  const rnd = seededRandom(777), must = ['crate', 'bench', 'w:smg', 'w:pump', 'w:ar', 'perk:iron'];
  for (let i = 0; i < 400; i++) {
    const o = virtualOpenings(walls, rnd), s = layoutSlots(walls, o); checkSlots(walls, o, s, '3x3 sweep');
    assert.ok(s.length >= 12, '3x3 sweep: ' + s.length); for (const k of must) assert.ok(WALL_ORDER.indexOf(k) < s.length, k + ' gets a slot');
  }
  // a low ceiling gets no row above
  const low = walls.map((w) => ({ ...w, h: 1.9 })); for (const s of layoutSlots(low, real)) assert.notEqual(s.row, 1, 'no upper row under a 1.9 m ceiling');
}
// A lone door with no wall behind it in the scan still becomes an entry
{
  const r = parseRoom([plane('door', 0, 1, -3, 0, 0.9, 2)], { x: 0, z: 0 });
  assert.equal(r.openings.length, 1); assert.ok(r.walls[0].nz > 0);
}
console.log('room parsing OK');
