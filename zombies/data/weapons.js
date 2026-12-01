// Weapon data for Breach Night — pure data (no three.js, no DOM) so the page and the Node tests can read it too.

// kind: hitscan | proj | cone | beam | chain | melee
// price: wall-buy cost (0 = starting gear). crate: can come out of the Mystery Crate.
// reserve: spare magazines carried (Infinity = never runs out).
// impact: damage a projectile does on contact before its blast (scaled by the Overclock tier).
// snd: legacy synth parameters (used by the Sfx compatibility path). audio: layered-audio preset for core/audio.js
//   ({ preset: GUN_LAYERS key, plus optional overrides: sample, rate, gain, mech, mechGain, sub, subRate, tierGain };
//   loop: looping event for cone/beam weapons; swing/hit: melee events).
export const WEAPONS = [
  { id: 'pistol', name: 'P-9 Sidearm', kind: 'hitscan', cls: 'ballistic', price: 0, crate: false, auto: false, rpm: 450, dmg: 30, pellets: 1, spread: 0.006, mag: 12, reserve: Infinity, reload: 1.1, range: 40, kick: 0.6, note: 'Starting pistol. Never runs out of spare magazines.', snd: { f: 2600, d: 0.09, low: 190 }, audio: { preset: 'pistol' } },
  { id: 'machete', name: 'Machete', kind: 'melee', cls: 'melee', price: 0, crate: false, dmg: 150, range: 0.6, mag: 0, reserve: 0, reload: 0, rpm: 0, kick: 0, note: 'Starting blade. Swing it — melee kills pay the most.', snd: { f: 900, d: 0.08, low: 0 }, audio: { preset: 'melee', swing: 'melee.swing', hit: 'melee.hit' } },
  { id: 'revolver', name: 'Bulldog .44', kind: 'hitscan', cls: 'ballistic', price: 750, crate: true, auto: false, rpm: 170, dmg: 125, pellets: 1, spread: 0.004, mag: 6, reserve: 8, reload: 1.7, range: 50, kick: 1.3, pierce: 1, note: 'Hand cannon. Punches through two.', snd: { f: 1500, d: 0.16, low: 110 }, audio: { preset: 'magnum' } },
  { id: 'sawed', name: 'Twin Barrel', kind: 'hitscan', cls: 'ballistic', price: 900, crate: true, auto: false, rpm: 260, dmg: 24, pellets: 14, spread: 0.11, mag: 2, reserve: 20, reload: 1.3, range: 9, kick: 1.6, note: 'Two shells, fourteen pellets each.', snd: { f: 900, d: 0.24, low: 80 }, audio: { preset: 'sawed' } },
  { id: 'smg', name: 'Viper SMG', kind: 'hitscan', cls: 'ballistic', price: 1000, crate: true, auto: true, rpm: 850, dmg: 18, pellets: 1, spread: 0.022, mag: 32, reserve: 6, reload: 1.3, range: 30, kick: 0.35, note: 'Fast and light.', snd: { f: 3000, d: 0.06, low: 220 }, audio: { preset: 'smg' } },
  { id: 'nailer', name: 'Nailer', kind: 'hitscan', cls: 'ballistic', price: 1100, crate: true, auto: true, rpm: 520, dmg: 22, pellets: 1, spread: 0.012, mag: 50, reserve: 5, reload: 1.6, range: 25, kick: 0.25, pin: 1.2, note: 'Framing nails. Every hit pins a zombie in place.', snd: { f: 4200, d: 0.04, low: 300 }, audio: { preset: 'nailer' } },
  { id: 'pump', name: 'Ripsaw 12G', kind: 'hitscan', cls: 'ballistic', price: 1200, crate: true, auto: false, rpm: 75, dmg: 22, pellets: 9, spread: 0.07, mag: 6, reserve: 8, reload: 1.9, range: 12, kick: 1.4, note: 'Pump shotgun. Clears a doorway.', snd: { f: 1100, d: 0.22, low: 90 }, audio: { preset: 'shotgun' } },
  { id: 'dmr', name: 'Longshot DMR', kind: 'hitscan', cls: 'ballistic', price: 1600, crate: true, auto: false, rpm: 230, dmg: 150, pellets: 1, spread: 0.002, mag: 10, reserve: 6, reload: 1.7, range: 60, kick: 1.0, pierce: 2, note: 'Marksman rifle. Pierces three.', snd: { f: 1800, d: 0.14, low: 120 }, audio: { preset: 'dmr' } },
  { id: 'ar', name: 'Warden AR', kind: 'hitscan', cls: 'ballistic', price: 1800, crate: true, auto: true, rpm: 600, dmg: 32, pellets: 1, spread: 0.012, mag: 30, reserve: 7, reload: 1.5, range: 50, kick: 0.45, note: 'Balanced automatic rifle.', snd: { f: 2200, d: 0.08, low: 160 }, audio: { preset: 'rifle' } },
  { id: 'katana', name: 'Plasma Edge', kind: 'melee', cls: 'energy', price: 2000, crate: true, dmg: 420, range: 0.85, mag: 0, reserve: 0, reload: 0, rpm: 0, kick: 0, glow: 0x66e0ff, note: 'Energy blade. Cuts through anything it touches.', snd: { f: 2400, d: 0.1, low: 0 }, audio: { preset: 'melee', swing: 'melee.energySwing', hit: 'melee.hit' } },
  { id: 'flame', name: 'Dragon', kind: 'cone', cls: 'ballistic', price: 2500, crate: true, auto: true, rpm: 1300, dmg: 110, drain: 22, spread: 0.2, mag: 100, reserve: 3, reload: 2.0, range: 4.4, kick: 0.1, note: 'Flamethrower. Burns over time.', snd: { f: 700, d: 0.12, low: 0 }, audio: { preset: 'flame', loop: 'loop.flame' } },
  { id: 'plasma', name: 'Plasma Repeater', kind: 'proj', proj: 'plasma', cls: 'energy', price: 2800, crate: true, auto: true, rpm: 420, dmg: 85, radius: 0.9, speed: 22, mag: 40, reserve: 4, reload: 1.8, range: 40, kick: 0.3, glow: 0x5dff9a, note: 'Bolts of green plasma that splash on impact.', snd: { f: 1900, d: 0.12, low: 420, slide: 0.3 }, audio: { preset: 'plasma' } },
  { id: 'gl', name: 'Thumper', kind: 'proj', proj: 'grenade', cls: 'ballistic', price: 3000, crate: true, auto: false, rpm: 70, dmg: 260, radius: 2.4, speed: 15, mag: 6, reserve: 4, reload: 2.2, range: 30, kick: 1.2, note: 'Grenade launcher. 2.4 m blast.', snd: { f: 500, d: 0.18, low: 80 }, audio: { preset: 'gl' } },
  { id: 'lmg', name: 'Hailstorm', kind: 'hitscan', cls: 'ballistic', price: 3500, crate: true, auto: true, rpm: 1400, dmg: 16, pellets: 1, spread: 0.03, mag: 150, reserve: 3, reload: 3.0, range: 35, kick: 0.22, spin: 0.45, note: 'Rotary cannon. Spins up, then shreds.', snd: { f: 2600, d: 0.045, low: 240 }, audio: { preset: 'lmg' } },
  { id: 'xbow', name: 'Boltcaster', kind: 'proj', proj: 'bolt', cls: 'ballistic', price: 0, crate: true, auto: false, rpm: 80, dmg: 300, radius: 2.0, speed: 30, impact: 60, mag: 5, reserve: 5, reload: 1.8, range: 40, kick: 0.5, note: 'Crossbow. Bolts stick, beep, then detonate.', snd: { f: 600, d: 0.1, low: 150 }, audio: { preset: 'xbow' } },
  { id: 'disc', name: 'Ripper', kind: 'proj', proj: 'disc', cls: 'energy', price: 0, crate: true, auto: false, rpm: 120, dmg: 190, speed: 16, bounces: 5, mag: 8, reserve: 4, reload: 1.6, range: 30, kick: 0.6, glow: 0xffb13a, note: 'Saw disc that ricochets between up to six zombies.', snd: { f: 3200, d: 0.14, low: 500, slide: 2 }, audio: { preset: 'disc' } },
  { id: 'cryo', name: 'Cryo Blaster', kind: 'cone', cone: 'cryo', cls: 'energy', price: 0, crate: true, auto: true, rpm: 1300, dmg: 25, drain: 20, spread: 0.24, mag: 100, reserve: 3, reload: 2.0, range: 5, kick: 0.1, glow: 0x8fe9ff, note: 'Freezes zombies solid. Frozen ones take four times the damage.', snd: { f: 5200, d: 0.12, low: 0 }, audio: { preset: 'cryo', loop: 'loop.cryo' } },
  { id: 'lance', name: 'Photon Lance', kind: 'beam', cls: 'energy', price: 0, crate: true, auto: true, rpm: 1300, dmg: 90, drain: 14, mag: 100, reserve: 3, reload: 1.9, range: 40, kick: 0.05, glow: 0xff4fd8, note: 'Continuous beam. Damage ramps up the longer you hold.', snd: { f: 1200, d: 0.1, low: 0 }, audio: { preset: 'beam', loop: 'loop.beam' } },
  { id: 'arc', name: 'Arc Caster', kind: 'chain', cls: 'energy', price: 0, crate: true, auto: false, rpm: 110, dmg: 220, chain: 6, mag: 10, reserve: 4, reload: 1.9, range: 14, kick: 0.9, glow: 0x7fd4ff, note: 'Lightning that jumps to six more zombies.', snd: { f: 6000, d: 0.25, low: 70 }, audio: { preset: 'arc' } },
  { id: 'rail', name: 'Railgun', kind: 'hitscan', cls: 'energy', price: 0, crate: true, auto: false, rpm: 50, dmg: 480, pellets: 1, spread: 0, mag: 4, reserve: 5, reload: 2.0, range: 60, kick: 1.3, pierce: 99, beam: true, glow: 0x4fc3ff, note: 'Pierces every zombie in the line.', snd: { f: 5200, d: 0.3, low: 60 }, audio: { preset: 'rail' } },
  { id: 'orb', name: 'Singularity Projector', kind: 'proj', proj: 'orb', cls: 'energy', price: 0, crate: true, auto: false, rpm: 30, dmg: 200, radius: 3.6, speed: 9, mag: 2, reserve: 3, reload: 2.6, range: 30, kick: 1.0, glow: 0xb06bff, note: 'Opens a small black hole that drags the horde in, then implodes.', snd: { f: 300, d: 0.5, low: 40 }, audio: { preset: 'orb' } },
];
export const WI = Object.fromEntries(WEAPONS.map((w, i) => [w.id, i]));

// ---------------------------------------------------------------------------------------------------- ballistics
// Hitscan rounds walk the ray through everything in their way (weapon/fire.js). A round starts with `pen` units of
// penetration energy; each thing it passes through costs MATERIAL_PEN[material] units and every hit after that does
// damage x min(1, energy left). It stops when the energy is gone or it meets something that stops it (cost Infinity:
// the scanned walls, the floor, door/window frames, the metal station plates). Range falloff: full damage up to
// falloffStart metres, then down to falloffMin x damage at falloffEnd and beyond.
// pen 1 = one zombie at full damage and nothing after it (a few units of pen ~ the old `pierce` + 1).
export const MATERIAL_PEN = { flesh: 1, wood: 0.35, glass: 0.1, prop: 0.5, plaster: Infinity, frame: Infinity, metal: Infinity };
export const BALLISTICS_DEFAULT = { pen: 1.1, falloffStart: 20, falloffEnd: 50, falloffMin: 0.6, minEnergy: 0.06 };
export const BALLISTICS = {
  pistol: { pen: 1.15, falloffStart: 15, falloffEnd: 40, falloffMin: 0.6 },
  revolver: { pen: 2.2, falloffStart: 20, falloffEnd: 50, falloffMin: 0.65 },
  sawed: { pen: 1.05, falloffStart: 4, falloffEnd: 10, falloffMin: 0.3 },     // per pellet
  smg: { pen: 1.1, falloffStart: 12, falloffEnd: 30, falloffMin: 0.55 },
  nailer: { pen: 1.05, falloffStart: 8, falloffEnd: 25, falloffMin: 0.5 },
  pump: { pen: 1.05, falloffStart: 5, falloffEnd: 12, falloffMin: 0.35 },      // per pellet
  dmr: { pen: 3.3, falloffStart: 40, falloffEnd: 80, falloffMin: 0.8 },
  ar: { pen: 1.6, falloffStart: 30, falloffEnd: 60, falloffMin: 0.7 },
  lmg: { pen: 1.4, falloffStart: 25, falloffEnd: 50, falloffMin: 0.65 },
  rail: { pen: 99, falloffStart: 60, falloffEnd: 100, falloffMin: 1 },
};
export function ballisticsOf(id) { return BALLISTICS[id] ? Object.assign({}, BALLISTICS_DEFAULT, BALLISTICS[id]) : BALLISTICS_DEFAULT; }

// ---------------------------------------------------------------------------------------------------- shot effects
// Barrel heat per weapon (0..1): rises per shot, cools per second. Above smokeAt the barrel trails smoke wisps between
// shots (wispRate per second at heat 1); above glowAt the barrel part glows (the heat uniform of weapon/models.js), on
// medium quality and up.
export const SHOT_FX_DEFAULT = { heatPerShot: 0.08, heatCool: 0.35, smokeAt: 0.25, wispRate: 7, glowAt: 0.45, glowGain: 1.3 };
export const SHOT_FX = {
  pistol: { heatPerShot: 0.06 }, revolver: { heatPerShot: 0.12 }, sawed: { heatPerShot: 0.2, heatCool: 0.25 }, pump: { heatPerShot: 0.16, heatCool: 0.25 },
  smg: { heatPerShot: 0.035, heatCool: 0.3 }, nailer: { heatPerShot: 0.02, glowAt: 2 }, ar: { heatPerShot: 0.03, heatCool: 0.25 }, dmr: { heatPerShot: 0.09 },
  lmg: { heatPerShot: 0.012, heatCool: 0.18, glowAt: 0.35 }, flame: { heatPerShot: 0, glowAt: 2 }, cryo: { heatPerShot: 0, glowAt: 2 }, lance: { heatPerShot: 0, glowAt: 2 },
  gl: { heatPerShot: 0.1 }, xbow: { heatPerShot: 0, glowAt: 2 }, plasma: { heatPerShot: 0.04, smokeAt: 2 }, disc: { heatPerShot: 0, glowAt: 2 }, arc: { heatPerShot: 0.08, smokeAt: 2 },
  rail: { heatPerShot: 0.35, smokeAt: 2, heatCool: 0.3 }, orb: { heatPerShot: 0, glowAt: 2 },
};
const SHOT_FX_CACHE = new Map(); // merged once per id: read every frame per held gun (no per-frame allocation)
export function shotFxOf(id) { let f = SHOT_FX_CACHE.get(id); if (!f) { f = SHOT_FX[id] ? Object.assign({}, SHOT_FX_DEFAULT, SHOT_FX[id]) : SHOT_FX_DEFAULT; SHOT_FX_CACHE.set(id, f); } return f; }

// ---------------------------------------------------------------------------------------------------- reload audio
// Every reload event of weapon/reload.js -> a named foley event of core/audio.js (foley.<name>) with an optional pitch
// and gain; '' = silent. 'casings' throws spent brass on the floor (revolver ejector rod, break-open shotgun).
export const RELOAD_AUDIO = {
  mag_out: ['magEject'], mag_grab: ['handling', 1.2, 0.5], mag_in: ['magInsert'],
  slide_back: ['slideRack'], slide_forward: ['slideRelease'], slide_release: ['slideRelease'], slide_lock: ['slideRelease', 1.3, 0.5],
  cell_out: ['cellEject'], cell_grab: ['handling', 1.2, 0.5], cell_in: ['cellInsert'], charge: ['cellCharge'], charged: ['slideRelease', 1.8, 0.35],
  lid_open: ['cylOpen', 0.75], box_out: ['magEject', 0.7], box_grab: ['handling', 0.9, 0.6], box_in: ['magInsert', 0.75], lid_close: ['cylClose', 0.75],
  cylinder_open: ['cylOpen'], eject: ['cylSpin', 1.4, 0.5], shell_in: ['shellInsert'], speedloader: ['magInsert', 1.25], cylinder_close: ['cylClose'], hammer: ['hammerCock'],
  pump_back: ['pumpBack'], pump_forward: ['pumpForward'], break_open: ['cylOpen', 0.7], break_close: ['cylClose', 0.65],
  bolt_in: ['shellInsert', 0.8], cock: ['boltRack'], bolt_seat: ['slideRelease', 0.8],
  dry_fire: ['dryFire'], deny: [''], reload_done: [''],
};
