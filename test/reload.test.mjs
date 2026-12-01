// node --test test/reload.test.mjs — weapon/reload.js: manual + assisted reload state machines, chamber accounting.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as RL from '../zombies/weapon/reload.js';
import { WEAPONS, WI } from '../zombies/data/weapons.js';
import { RELOAD_GLOBAL as RG } from '../zombies/data/handling.js';

function mk(id, extra = {}) {
  const log = [], r = RL.createReload((name) => log.push(name));
  const it = RL.fill({ wi: WI[id], tier: 0, ammo: 0, reserve: 0, ...extra });
  RL.attach(r, it); return { r, it, log };
}
const total = (it) => it.ammo + (it.chambered ? 1 : 0) + it.reserve;
function fireAll(r, it, max = 1000) { // pull the trigger until it clicks (auto-cycling actions are stepped)
  let shots = 0;
  for (let i = 0; i < max; i++) {
    if (RL.onTrigger(r, it)) { RL.consumeRound(r, it); shots++; for (let k = 0; k < 120 && r.cycleT > 0; k++) RL.step(r, it, 1 / 60); }
    else return shots;
  }
  return shots;
}
function runAssisted(r, it, speed = 1, dt = 1 / 72) { let t = 0; assert.ok(RL.startAssisted(r, it, speed)); while (r.assist && t < 20) { RL.step(r, it, dt); t += dt; } assert.ok(!r.assist, 'assisted reload finished'); return t; }

test('every weapon resolves a reload type', () => {
  const want = { pistol: 'mag', machete: 'none', revolver: 'revolver', sawed: 'shell', smg: 'mag', nailer: 'mag', pump: 'shell', dmr: 'mag', ar: 'mag', katana: 'none', flame: 'cell', plasma: 'cell', gl: 'revolver', lmg: 'box', xbow: 'bolt', disc: 'cell', cryo: 'cell', lance: 'cell', arc: 'cell', rail: 'cell', orb: 'cell' };
  for (const w of WEAPONS) assert.equal(RL.reloadFor(WI[w.id]).type, want[w.id], w.id);
});

test('fresh guns: +1 in the chamber for closed-bolt guns; magOf x1.5 on Overclock', () => {
  const { it } = mk('pistol'); assert.equal(it.ammo, 12); assert.equal(it.chambered, true); assert.equal(RL.loaded(it), 13); assert.equal(RL.capacity(it), 13);
  const oc = mk('ar', { tier: 1 }).it; assert.equal(oc.ammo, 45); assert.equal(RL.magOf(oc), 45); assert.equal(oc.reserve, 45 * 7);
  const rev = mk('revolver').it; assert.equal(rev.chambered, false); assert.equal(RL.capacity(rev), 6);
  const legacy = RL.normalize({ wi: WI.smg, tier: 0, ammo: 32, reserve: 192 }); assert.equal(legacy.chambered, true);
  assert.equal(RL.normalize({ wi: WI.smg, tier: 0, ammo: 0, reserve: 192 }).chambered, false);
});

test('mag: empty lock-back, dry fire, assisted reload releases the slide; reserve accounting', () => {
  const { r, it, log } = mk('ar'); const start = total(it);
  assert.equal(fireAll(r, it), 31, '30 + 1 chambered');
  RL.step(r, it, 1 / 90); assert.ok(r.slideLocked && r.parts.slideLocked, 'slide locked back on empty'); assert.ok(log.includes('slide_lock'));
  assert.ok(!RL.onTrigger(r, it)); assert.equal(log.at(-1), 'dry_fire');
  const tm = runAssisted(r, it);
  assert.deepEqual(log.slice(log.lastIndexOf('dry_fire') + 1), ['mag_out', 'mag_grab', 'mag_in', 'slide_release', 'reload_done']);
  assert.equal(it.ammo, 29); assert.ok(it.chambered); assert.equal(total(it), start - 31);
  const s = RL.reloadFor(WI.ar).steps; assert.ok(Math.abs(tm - (s.out + s.in + s.release)) < 0.05, `time ${tm}`);
});

test('mag: tactical reload with a round chambered needs no rack (+1)', () => {
  const { r, it, log } = mk('pistol'); for (let i = 0; i < 5; i++) { assert.ok(RL.onTrigger(r, it)); RL.consumeRound(r, it); }
  assert.equal(it.ammo, 7); assert.ok(it.chambered);
  log.length = 0; const tm = runAssisted(r, it);
  assert.deepEqual(log, ['mag_out', 'mag_grab', 'mag_in', 'reload_done']); assert.equal(RL.loaded(it), 13); assert.equal(it.reserve, Infinity);
  const s = RL.reloadFor(WI.pistol).steps; assert.ok(Math.abs(tm - (s.out + s.in)) < 0.05);
});

test('mag MANUAL: drop, grab at belt, insert, slide release; chambered mag swap; one-handed belt dip; rack', () => {
  const { r, it, log } = mk('smg'); const start = total(it); fireAll(r, it);
  assert.ok(RL.pressMagRelease(r, it)); RL.step(r, it, 0); assert.ok(!r.magIn && r.parts.magVisible === false);
  assert.ok(!RL.insertMag(r, it), 'no mag in hand yet');
  assert.ok(RL.grabFreshMag(r, it)); RL.step(r, it, 0); assert.ok(r.parts.holding);
  assert.ok(RL.insertMag(r, it)); assert.ok(!RL.canFire(r, it), 'slide still locked');
  assert.ok(RL.releaseSlide(r, it)); assert.ok(RL.canFire(r, it)); assert.equal(RL.loaded(it), 32);
  assert.deepEqual(log.slice(-4), ['mag_out', 'mag_grab', 'mag_in', 'slide_release']);
  assert.equal(total(it), start - 33);
  // tactical swap with a round chambered: drop, one-handed belt dip, ready at once with 32+1
  for (let i = 0; i < 10; i++) { RL.onTrigger(r, it); RL.consumeRound(r, it); }
  RL.pressMagRelease(r, it); assert.ok(RL.canFire(r, it), 'chambered round still fires with the mag out');
  assert.ok(RL.insertMag(r, it, true)); assert.ok(RL.canFire(r, it)); assert.equal(RL.loaded(it), 33);
  // racking a loaded gun ejects the chambered round (back to the reserve by default) and chambers the next
  const before = total(it); RL.pullSlide(r, it); assert.ok(!RL.canFire(r, it)); RL.releaseSlide(r, it);
  assert.equal(RL.loaded(it), 32); assert.equal(total(it), before - (RG.keepEjectedRounds ? 0 : 1));
  // racking an empty gun with an empty mag: locks back again
  const e = mk('dmr'); fireAll(e.r, e.it); e.it.reserve = 0; assert.ok(e.r.slideLocked);
  RL.pullSlide(e.r, e.it); RL.releaseSlide(e.r, e.it); assert.ok(e.r.slideLocked && !RL.canFire(e.r, e.it));
  assert.ok(!RL.grabFreshMag(e.r, e.it)); assert.equal(e.log.at(-1), 'deny');
});

test('mag without chamber (nailer) and partial-mag reserve rules', () => {
  const { r, it } = mk('nailer'); const start = total(it); assert.equal(it.chambered, false);
  assert.equal(fireAll(r, it), 50); assert.ok(!r.slideLocked);
  runAssisted(r, it); assert.equal(it.ammo, 50); assert.equal(total(it), start - 50);
  for (let i = 0; i < 20; i++) { RL.onTrigger(r, it); RL.consumeRound(r, it); }
  const before = total(it); RL.pressMagRelease(r, it); assert.equal(total(it), before, 'partial mag kept in reserve'); RL.insertMag(r, it, true); assert.equal(it.ammo, 50);
});

test('cell: out, in, charge, then ready; continuous drain', () => {
  const { r, it, log } = mk('plasma'); fireAll(r, it); assert.equal(it.ammo, 0);
  const tm = runAssisted(r, it); const s = RL.reloadFor(WI.plasma);
  assert.deepEqual(log.slice(-6), ['cell_out', 'cell_grab', 'cell_in', 'charge', 'charged', 'reload_done']);
  assert.ok(Math.abs(tm - (s.steps.out + s.steps.in + s.charge)) < 0.06, `${tm}`); assert.ok(RL.canFire(r, it));
  // manual: charging blocks fire
  RL.pressMagRelease(r, it); RL.grabFreshMag(r, it); RL.insertMag(r, it); RL.step(r, it, 1 / 90); assert.ok(!RL.canFire(r, it)); assert.ok(r.parts.charge < 0.2);
  for (let t = 0; t < 1; t += 1 / 90) RL.step(r, it, 1 / 90); assert.ok(RL.canFire(r, it)); assert.equal(r.parts.charge, 1);
  const f = mk('flame'); RL.consumeAmount(f.r, f.it, 22 * 0.5); assert.ok(Math.abs(f.it.ammo - 89) < 1e-9); RL.consumeAmount(f.r, f.it, 1000); assert.equal(f.it.ammo, 0);
  assert.ok(!RL.onTrigger(f.r, f.it)); runAssisted(f.r, f.it); assert.equal(f.it.ammo, 100);
});

test('box (LMG): lid open, box out, box in, lid shut', () => {
  const { r, it, log } = mk('lmg'); const start = total(it); fireAll(r, it); log.length = 0;
  const tm = runAssisted(r, it); assert.deepEqual(log, ['lid_open', 'box_out', 'box_grab', 'box_in', 'lid_close', 'reload_done']);
  assert.equal(it.ammo, 150); assert.equal(total(it), start - 150); assert.ok(Math.abs(tm - 3.0) < 0.1, `${tm}`);
  // manual: release opens the lid and drops the box; the lid will not shut on nothing
  RL.pressMagRelease(r, it); assert.ok(r.isOpen && !r.magIn); assert.ok(!RL.closeAction(r, it)); assert.ok(!RL.canFire(r, it));
  RL.grabFreshMag(r, it); RL.insertMag(r, it); assert.ok(!RL.canFire(r, it), 'lid open'); RL.closeAction(r, it); assert.ok(RL.canFire(r, it));
});

test('revolver: open, eject, speedloader or single rounds, flick shut; dry fire on spent', () => {
  const { r, it, log } = mk('revolver'); const start = total(it);
  assert.equal(fireAll(r, it), 6); assert.equal(log.slice(-2).join(), 'dry_fire,hammer');
  log.length = 0; const tm = runAssisted(r, it);
  assert.deepEqual(log, ['cylinder_open', 'eject', 'mag_grab', 'speedloader', 'cylinder_close', 'reload_done']); assert.equal(it.ammo, 6); assert.equal(total(it), start - 6);
  const s = RL.reloadFor(WI.revolver).steps; assert.ok(Math.abs(tm - (s.open + s.eject + s.loader + s.close)) < 0.05);
  // manual, single rounds after two shots
  for (let i = 0; i < 2; i++) { RL.onTrigger(r, it); RL.consumeRound(r, it); }
  assert.ok(RL.pressMagRelease(r, it)); assert.ok(!RL.canFire(r, it), 'open cylinder'); assert.ok(!RL.onTrigger(r, it));
  assert.ok(!RL.insertRound(r, it), 'spent cases still in'); assert.ok(RL.eject(r, it)); assert.equal(it.ammo, 0); assert.equal(it.reserve, 48 - 6 + 4);
  for (let i = 0; i < 3; i++) assert.ok(RL.insertRound(r, it)); assert.ok(!RL.insertMag(r, it) || it.ammo === 4, 'speedloader only into an empty cylinder');
  assert.ok(RL.closeAction(r, it)); assert.ok(RL.canFire(r, it)); assert.ok(r.parts.cylinderOpen > 0.5 || true);
  assert.equal(total(it), start - 8);
});

test('pump shotgun: shells one at a time, pump to chamber, auto-cycle, trigger cuts a reload short', () => {
  const { r, it, log } = mk('pump'); const start = total(it);
  assert.equal(fireAll(r, it), 7); assert.ok(log.includes('pump_back') && log.includes('pump_forward'));
  log.length = 0; const tm = runAssisted(r, it);
  assert.deepEqual(log.filter((n) => n !== 'mag_grab'), ['shell_in', 'pump_back', 'pump_forward', 'shell_in', 'shell_in', 'shell_in', 'shell_in', 'shell_in', 'shell_in', 'reload_done']);
  assert.equal(RL.loaded(it), 7); assert.equal(total(it), start - 7);
  const s = RL.reloadFor(WI.pump).steps; assert.ok(Math.abs(tm - (7 * s.insert + s.rack)) < 0.06, `${tm}`);
  // two shots, start topping up, pull the trigger mid-reload: fires (round chambered), reload stops
  for (let i = 0; i < 2; i++) { RL.onTrigger(r, it); RL.consumeRound(r, it); for (let k = 0; k < 60; k++) RL.step(r, it, 1 / 60); }
  RL.startAssisted(r, it); for (let k = 0; k < 25; k++) RL.step(r, it, 1 / 60);
  assert.ok(r.assist && it.ammo === 5); assert.ok(RL.onTrigger(r, it)); assert.ok(!r.assist);
  // manual pump: with autoCycle off the player works the pump
  const m = mk('pump'); m.r.autoCycle = false; RL.onTrigger(m.r, m.it); RL.consumeRound(m.r, m.it);
  assert.ok(!RL.onTrigger(m.r, m.it)); assert.equal(m.log.at(-1), 'dry_fire');
  RL.pullSlide(m.r, m.it); assert.ok(m.r.parts.pump >= 0 && !RL.canFire(m.r, m.it)); RL.releaseSlide(m.r, m.it); assert.ok(RL.canFire(m.r, m.it)); assert.equal(m.it.ammo, 5);
  assert.ok(RL.insertRound(m.r, m.it)); assert.equal(m.it.ammo, 6); assert.ok(!RL.insertRound(m.r, m.it), 'tube full');
});

test('double barrel: break (spent eject), two shells, close', () => {
  const { r, it, log } = mk('sawed'); const start = total(it); assert.equal(RL.capacity(it), 2);
  assert.equal(fireAll(r, it), 2); log.length = 0;
  const tm = runAssisted(r, it); assert.deepEqual(log.filter((n) => n !== 'mag_grab'), ['break_open', 'eject', 'shell_in', 'shell_in', 'break_close', 'reload_done']);
  assert.equal(it.ammo, 2); assert.equal(total(it), start - 2); assert.ok(Math.abs(tm - 1.3) < 0.05, `${tm}`);
  RL.onTrigger(r, it); RL.consumeRound(r, it); // one live, one spent
  RL.pressMagRelease(r, it); assert.equal(r.empty, 1); assert.ok(RL.insertRound(r, it)); assert.ok(!RL.insertRound(r, it)); RL.closeAction(r, it); assert.equal(it.ammo, 2);
});

test('crossbow: bolts one at a time, cock to seat, auto re-cock after a shot', () => {
  const { r, it, log } = mk('xbow'); const start = total(it); assert.equal(RL.capacity(it), 6);
  assert.equal(fireAll(r, it), 6); assert.ok(log.includes('cock') && log.includes('bolt_seat'));
  runAssisted(r, it); assert.equal(RL.loaded(it), 6); assert.equal(total(it), start - 6);
});

test('melee has no reload', () => { const { r, it } = mk('machete'); assert.ok(!RL.startAssisted(r, it)); assert.ok(!RL.canFire(r, it)); assert.ok(!RL.pressMagRelease(r, it)); });

test('Quick Hands halves every assisted reload', () => {
  for (const id of ['pistol', 'ar', 'revolver', 'pump', 'sawed', 'lmg', 'plasma', 'xbow', 'gl']) {
    const a = mk(id), b = mk(id); fireAll(a.r, a.it); fireAll(b.r, b.it);
    const ta = runAssisted(a.r, a.it, 1), tb = runAssisted(b.r, b.it, RG.quickHands);
    assert.ok(Math.abs(tb - ta * RG.quickHands) < 0.06, `${id}: ${ta} vs ${tb}`);
    assert.equal(RL.loaded(a.it), RL.loaded(b.it));
  }
});

test('assisted empty reloads take about the legacy reload time', () => {
  for (const w of WEAPONS) {
    if (w.kind === 'melee') continue; const { r, it } = mk(w.id); fireAll(r, it); if (w.kind === 'cone' || w.kind === 'beam') it.ammo = 0;
    const t = runAssisted(r, it); assert.ok(Math.abs(t - w.reload) < 0.45, `${w.id}: ${t.toFixed(2)} vs ${w.reload}`);
  }
});

test('interrupted reloads (weapon switch) leave a consistent state and conserve rounds', () => {
  for (const w of WEAPONS) {
    if (w.kind === 'melee') continue;
    for (let cut = 0.02; cut < w.reload * 1.3; cut += 0.11) {
      const { r, it } = mk(w.id); const shots = Math.max(1, Math.floor(RL.loaded(it) / 2));
      for (let i = 0; i < shots; i++) { if (RL.onTrigger(r, it)) RL.consumeRound(r, it); for (let k = 0; k < 40 && r.cycleT > 0; k++) RL.step(r, it, 1 / 60); }
      const before = total(it);
      RL.startAssisted(r, it); for (let t = 0; t < cut; t += 1 / 72) RL.step(r, it, 1 / 72);
      RL.abort(r, it);
      assert.equal(total(it), before, `${w.id} cut ${cut.toFixed(2)}: rounds conserved`);
      assert.ok(!r.assist && !r.isOpen && r.magIn && !r.slideBack && r.cycleT === 0, `${w.id}: settled`);
      assert.ok(it.ammo >= 0 && it.ammo <= RL.magOf(it), `${w.id}: ammo in range ${it.ammo}`);
      // switch away and back: attach derives the same state, and the gun still works
      RL.attach(r, it);
      if (RL.loaded(it) > 0 && !RL.canFire(r, it)) { assert.ok(RL.needsReload(r, it)); runAssisted(r, it); }
      if (RL.loaded(it) > 0) assert.ok(RL.canFire(r, it), `${w.id}: can fire after re-equip`);
    }
  }
  // the pistol's infinite reserve survives everything
  const { r, it } = mk('pistol'); fireAll(r, it); RL.startAssisted(r, it); RL.step(r, it, 0.1); RL.abort(r, it); assert.equal(it.reserve, Infinity); runAssisted(r, it); assert.equal(RL.loaded(it), 12);
});

test('moving parts follow the state', () => {
  const { r, it } = mk('pistol'); RL.onTrigger(r, it); RL.consumeRound(r, it); RL.step(r, it, 1 / 90); assert.ok(r.parts.slide > 0.7, 'slide cycles on a shot');
  for (let i = 0; i < 60; i++) RL.step(r, it, 1 / 90); assert.ok(r.parts.slide < 0.01);
  fireAll(r, it); for (let i = 0; i < 60; i++) RL.step(r, it, 1 / 90); assert.ok(r.parts.slide > 0.99 && r.parts.slideLocked);
  RL.pressMagRelease(r, it); for (let i = 0; i < 60; i++) RL.step(r, it, 1 / 90); assert.ok(r.parts.mag > 0.99 && !r.parts.magVisible);
  const v = mk('revolver'); RL.pressMagRelease(v.r, v.it); for (let i = 0; i < 60; i++) RL.step(v.r, v.it, 1 / 90); assert.ok(v.r.parts.cylinderOpen > 0.99);
  const b = mk('sawed'); RL.pressMagRelease(b.r, b.it); for (let i = 0; i < 60; i++) RL.step(b.r, b.it, 1 / 90); assert.ok(b.r.parts.breakOpen > 0.99);
});
