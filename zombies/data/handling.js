// Weapon handling data for Breach Night — pure data (no three.js, no DOM). Read by weapon/handling.js (recoil, weight,
// two-hand, shoulder, haptics), weapon/reload.js (reload state machines) and the desktop inspector zombies/tune.html.
//
// Units: metres, seconds, DEGREES for every angle (converted to radians once when params are resolved), Hz for spring
// natural frequencies, zeta = damping ratio (1 = critically damped, < 1 overshoots a little, which reads as "snap").
// Gun-local frame = controller target-ray space: +X right, +Y up, +Z back toward the wrist, barrel along -Z.
//
// Layout: HANDLING_CLASSES holds the defaults per handling class; HANDLING maps every weapon id (all 21 in
// data/weapons.js) to { class, ...overrides }. An override block is merged field by field over its class, so
// { recoil: { rise: 9 } } changes only the rise. The tune page (zombies/tune.html) rewrites only the block between the
// weapons markers below when it exports.

// ------------------------------------------------------------------------------------------------ global constants
export const HANDLING_GLOBAL = {
  posHzAt1kg: 16,        // position-follow natural frequency of a 1 kg gun; scales with 1/sqrt(mass)
  rotHzAt1kg: 13,        // rotation-follow natural frequency of a 1 kg gun (about the grip); scales with 1/sqrt(mass)
  minHz: 4.5,            // floor for both follow frequencies (very heavy guns never feel underwater)
  lagZeta: 1.0,          // damping ratio of the follow springs (critically damped: no wobble)
  maxLagPos: 0.03,       // hard limit: the grip never drifts more than this many metres from the hand
  maxLagRot: 5,          // hard limit: degrees the gun may trail the hand's orientation
  twoHandStiff: 1.7,     // follow-frequency multiplier while the support hand grips the fore-end
  shoulderStiff: 1.6,    // follow-frequency multiplier while the stock is in the shoulder
  twoHandSmooth: 0.035,  // seconds: low-pass on the two-hand aim rotation (kills the jitter of two tracked hands)
  blendTau: 0.07,        // seconds: how fast one-hand <-> two-hand <-> shouldered transitions blend
  maxStepDt: 0.25,       // a frame longer than this (tab hidden, session resumed) snaps the gun back to the hand
  maxKick: 0.07,         // hard limit on recoil translation (metres)
  maxRise: 40,           // hard limit on muzzle rise incl. climb (degrees)
  maxYaw: 15,            // hard limit on recoil yaw incl. drift (degrees)
  maxRoll: 20,           // hard limit on recoil roll (degrees)
  // Shoulder pocket estimate, relative to the head: sideways toward the shooting hand, down, forward (metres).
  shoulderSide: 0.16, shoulderDrop: 0.2, shoulderFwd: -0.02,
  shoulderEnter: 0.11,   // the stock end must come this close to the pocket to count as shouldered (metres)
  shoulderExit: 0.17,    // ... and leave beyond this to stop counting (hysteresis)
  kickShoulderPow: 0.5,  // shoulderBonus^this scales the kick translation (the shoulder absorbs less than the rise)
  hapticAutoEvery: 0.07, // seconds: a full-auto buzz is re-issued at least this often while firing
};

// Reload rules shared by every weapon (weapon/reload.js).
export const RELOAD_GLOBAL = {
  keepPartialMags: true,   // rounds left in a dropped magazine go back to the reserve (false = they are lost)
  keepEjectedRounds: true, // a live round racked out of the chamber, or dumped from a cylinder, goes back to the reserve
  quickHands: 0.5,         // assisted-step time multiplier with the Quick Hands perk (also scales cell charge)
  partSpeed: 14,           // 1/s: how fast moving parts (slide, mag, cylinder, pump...) ease to where the state puts them
  kickDecay: 14,           // 1/s: how fast the per-shot slide/bolt/hammer cycle returns
};

// --------------------------------------------------------------------------------------------- class defaults
// recoil: per-shot PEAK displacement for a ONE-HANDED, unshouldered shot (the springs are scaled so a single impulse
//   peaks at these values): kick (m, back along the barrel), lift (m, up), side (m, lateral), rise (deg, muzzle up),
//   yaw (deg, muzzle right for a right-handed shooter; mirrored on the left hand), roll (deg, clockwise seen from
//   behind). transHz/transZeta drive the translation springs, rotHz/rotZeta the rotation springs.
//   Pattern: yawBias (-1..1: mean yaw direction as a share of yaw), spread (0..1 random share of yaw and roll),
//   riseSpread (0..1 random share of rise), wave (share of yaw that sweeps side to side over a burst), waveRate
//   (radians per shot of that sweep).
//   Build-up (slow channel): climb (deg of muzzle rise kept per shot), drift (deg of yaw kept per shot, signed like
//   yawBias), climbMax (deg cap), buildup (extra share of rise per consecutive shot in a burst, capped at buildupMax
//   shots), recoveryDelay (s after the last shot before the slow channel starts to recover), recovery (s time constant).
// handling: mass (kg), lagPos/lagRot (multipliers on the follow frequency: < 1 = heavier feel), twoHandBonus
//   (multiplier on rise/yaw/roll/climb when two-handed), shoulderBonus (same when shouldered; 1 = cannot be
//   shouldered), stockLength (m from the ray origin back to the butt; 0 = no stock), twoHandAim (0..1: how much the
//   support hand steers the barrel; 0 = cup grip that only steadies), grip/support/stock (gun-local points: the main
//   grip pivot, the fore-end anchor the support hand grips, the butt), supportRadius (m the support hand must come
//   within to grab the fore-end).
// haptic: [strength 0..1, ms] pulses. fire = semi-auto shot; auto = one pulse of the rolling full-auto buzz (re-issue
//   it per shot or every HANDLING_GLOBAL.hapticAutoEvery s); support = share of the shot the support hand feels;
//   dry = dry-fire click; step = soft reload tick; seat = a part locking home (mag in, cylinder shut, slide forward);
//   melee = impact at 3 m/s (scaled by swing speed).
// reload: type ('mag'|'revolver'|'shell'|'box'|'cell'|'bolt'|'none'), action variant for 'shell' ('pump'|'break'),
//   chamber (true = closed bolt: one more round rides in the chamber), lockBack (slide/bolt locks open on empty),
//   loader (revolver: speedloader fills the cylinder at once), charge (cell/box: seconds before it can fire again),
//   autoCycle (pump/crossbow cycle themselves after a shot), cycleTime (s of that cycle), steps (assisted timings in
//   seconds; an empty reload adds up to about the weapon's legacy `reload` time in data/weapons.js).
export const HANDLING_CLASSES = {
  pistol: {
    recoil: { kick: 0.016, lift: 0.004, side: 0.0015, rise: 7, yaw: 1.4, roll: 2.5, transHz: 11, transZeta: 0.55, rotHz: 4.6, rotZeta: 0.62,
      yawBias: 0.3, spread: 0.45, riseSpread: 0.2, wave: 0, waveRate: 0.9, climb: 0.6, drift: 0.1, climbMax: 6, buildup: 0.04, buildupMax: 6, recoveryDelay: 0.08, recovery: 0.22 },
    handling: { mass: 0.95, lagPos: 1, lagRot: 1, twoHandBonus: 0.65, shoulderBonus: 1, stockLength: 0, twoHandAim: 0,
      grip: [0, -0.05, 0.03], support: [0, -0.09, 0.03], stock: [0, 0, 0], supportRadius: 0.09 },
    haptic: { fire: [0.75, 18], auto: [0.5, 16], support: 0.55, dry: [0.25, 8], step: [0.2, 12], seat: [0.55, 26], melee: [0, 0] },
    reload: { type: 'mag', chamber: true, lockBack: true, steps: { out: 0.2, in: 0.55, rack: 0.35, release: 0.3 } },
  },
  magnum: {
    recoil: { kick: 0.026, lift: 0.006, side: 0.002, rise: 14, yaw: 2.4, roll: 4, transHz: 9, transZeta: 0.55, rotHz: 3.8, rotZeta: 0.6,
      yawBias: 0.35, spread: 0.4, riseSpread: 0.15, wave: 0, waveRate: 0.9, climb: 1.2, drift: 0.2, climbMax: 8, buildup: 0.05, buildupMax: 4, recoveryDelay: 0.1, recovery: 0.3 },
    handling: { mass: 1.4, lagPos: 1, lagRot: 1, twoHandBonus: 0.6, shoulderBonus: 1, stockLength: 0, twoHandAim: 0,
      grip: [0, -0.05, 0.035], support: [0, -0.1, 0.035], stock: [0, 0, 0], supportRadius: 0.09 },
    haptic: { fire: [0.95, 38], auto: [0.8, 30], support: 0.6, dry: [0.3, 8], step: [0.2, 12], seat: [0.6, 28], melee: [0, 0] },
    reload: { type: 'revolver', loader: true, steps: { open: 0.3, eject: 0.35, loader: 0.65, insert: 0.32, close: 0.3 } },
  },
  shotgun: {
    recoil: { kick: 0.038, lift: 0.006, side: 0.002, rise: 10, yaw: 2.6, roll: 3, transHz: 8, transZeta: 0.6, rotHz: 3.5, rotZeta: 0.62,
      yawBias: 0.25, spread: 0.4, riseSpread: 0.15, wave: 0, waveRate: 0.9, climb: 1.5, drift: 0.2, climbMax: 8, buildup: 0.03, buildupMax: 4, recoveryDelay: 0.12, recovery: 0.32 },
    handling: { mass: 3.4, lagPos: 1, lagRot: 1, twoHandBonus: 0.55, shoulderBonus: 0.55, stockLength: 0.32, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, 0.02, -0.28], stock: [0, -0.005, 0.32], supportRadius: 0.1 },
    haptic: { fire: [1, 70], auto: [0.9, 50], support: 0.7, dry: [0.3, 10], step: [0.22, 14], seat: [0.6, 30], melee: [0, 0] },
    reload: { type: 'shell', action: 'pump', chamber: true, autoCycle: true, cycleTime: 0.4, steps: { insert: 0.24, rack: 0.3 } },
  },
  smg: {
    recoil: { kick: 0.009, lift: 0.002, side: 0.0015, rise: 2.6, yaw: 1.2, roll: 1, transHz: 13, transZeta: 0.5, rotHz: 7, rotZeta: 0.5,
      yawBias: 0.15, spread: 0.5, riseSpread: 0.25, wave: 0.5, waveRate: 0.55, climb: 0.55, drift: 0.08, climbMax: 9, buildup: 0.04, buildupMax: 10, recoveryDelay: 0.08, recovery: 0.25 },
    handling: { mass: 2.6, lagPos: 1.1, lagRot: 1.1, twoHandBonus: 0.55, shoulderBonus: 0.7, stockLength: 0.23, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, 0.0, -0.21], stock: [0, 0.01, 0.23], supportRadius: 0.1 },
    haptic: { fire: [0.5, 16], auto: [0.42, 22], support: 0.45, dry: [0.25, 8], step: [0.2, 12], seat: [0.55, 26], melee: [0, 0] },
    reload: { type: 'mag', chamber: true, lockBack: true, steps: { out: 0.25, in: 0.65, rack: 0.4, release: 0.3 } },
  },
  rifle: {
    recoil: { kick: 0.013, lift: 0.003, side: 0.0015, rise: 3.4, yaw: 1.1, roll: 1.2, transHz: 12, transZeta: 0.55, rotHz: 6, rotZeta: 0.55,
      yawBias: 0.25, spread: 0.45, riseSpread: 0.2, wave: 0.35, waveRate: 0.45, climb: 0.45, drift: 0.1, climbMax: 8, buildup: 0.04, buildupMax: 10, recoveryDelay: 0.1, recovery: 0.28 },
    handling: { mass: 3.4, lagPos: 1, lagRot: 1, twoHandBonus: 0.5, shoulderBonus: 0.55, stockLength: 0.31, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, 0.03, -0.31], stock: [0, 0.01, 0.31], supportRadius: 0.1 },
    haptic: { fire: [0.65, 26], auto: [0.5, 24], support: 0.5, dry: [0.25, 8], step: [0.2, 12], seat: [0.6, 28], melee: [0, 0] },
    reload: { type: 'mag', chamber: true, lockBack: true, steps: { out: 0.3, in: 0.75, rack: 0.45, release: 0.32 } },
  },
  marksman: {
    recoil: { kick: 0.02, lift: 0.004, side: 0.0015, rise: 6, yaw: 1.2, roll: 1.5, transHz: 10, transZeta: 0.6, rotHz: 4.6, rotZeta: 0.6,
      yawBias: 0.2, spread: 0.4, riseSpread: 0.15, wave: 0, waveRate: 0.5, climb: 1, drift: 0.12, climbMax: 8, buildup: 0.03, buildupMax: 5, recoveryDelay: 0.1, recovery: 0.3 },
    handling: { mass: 4.3, lagPos: 1, lagRot: 1, twoHandBonus: 0.5, shoulderBonus: 0.5, stockLength: 0.36, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, 0.03, -0.3], stock: [0, 0.01, 0.36], supportRadius: 0.1 },
    haptic: { fire: [0.85, 36], auto: [0.7, 30], support: 0.55, dry: [0.25, 8], step: [0.2, 12], seat: [0.6, 30], melee: [0, 0] },
    reload: { type: 'mag', chamber: true, lockBack: true, steps: { out: 0.3, in: 0.85, rack: 0.5, release: 0.35 } },
  },
  lmg: {
    recoil: { kick: 0.008, lift: 0.002, side: 0.002, rise: 1.1, yaw: 0.9, roll: 0.8, transHz: 14, transZeta: 0.5, rotHz: 8, rotZeta: 0.5,
      yawBias: 0.1, spread: 0.6, riseSpread: 0.3, wave: 0.6, waveRate: 0.3, climb: 0.13, drift: 0.03, climbMax: 7, buildup: 0.02, buildupMax: 20, recoveryDelay: 0.12, recovery: 0.35 },
    handling: { mass: 9.5, lagPos: 1, lagRot: 1, twoHandBonus: 0.45, shoulderBonus: 1, stockLength: 0, twoHandAim: 1,
      grip: [0, -0.05, 0.04], support: [0, -0.03, -0.2], stock: [0, 0, 0], supportRadius: 0.11 },
    haptic: { fire: [0.55, 30], auto: [0.5, 28], support: 0.6, dry: [0.25, 8], step: [0.22, 14], seat: [0.65, 34], melee: [0, 0] },
    reload: { type: 'box', charge: 0, steps: { open: 0.45, out: 0.55, in: 1.3, close: 0.7 } },
  },
  launcher: {
    recoil: { kick: 0.03, lift: 0.006, side: 0.002, rise: 9, yaw: 1.6, roll: 2, transHz: 8, transZeta: 0.6, rotHz: 3.6, rotZeta: 0.65,
      yawBias: 0.2, spread: 0.35, riseSpread: 0.15, wave: 0, waveRate: 0.5, climb: 1.2, drift: 0.15, climbMax: 8, buildup: 0.02, buildupMax: 4, recoveryDelay: 0.12, recovery: 0.32 },
    handling: { mass: 3.2, lagPos: 1, lagRot: 1, twoHandBonus: 0.55, shoulderBonus: 0.6, stockLength: 0.29, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, -0.03, -0.22], stock: [0, 0.01, 0.29], supportRadius: 0.1 },
    haptic: { fire: [0.9, 55], auto: [0.8, 40], support: 0.65, dry: [0.3, 10], step: [0.22, 14], seat: [0.65, 32], melee: [0, 0] },
    reload: { type: 'revolver', loader: true, steps: { open: 0.4, eject: 0.35, loader: 1.0, insert: 0.3, close: 0.45 } },
  },
  energy: {
    recoil: { kick: 0.007, lift: 0.002, side: 0.001, rise: 2, yaw: 0.6, roll: 0.6, transHz: 14, transZeta: 0.6, rotHz: 7, rotZeta: 0.6,
      yawBias: 0, spread: 0.5, riseSpread: 0.2, wave: 0.2, waveRate: 0.6, climb: 0.25, drift: 0, climbMax: 5, buildup: 0.02, buildupMax: 8, recoveryDelay: 0.08, recovery: 0.25 },
    handling: { mass: 2.8, lagPos: 1, lagRot: 1, twoHandBonus: 0.6, shoulderBonus: 0.7, stockLength: 0, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, 0.0, -0.22], stock: [0, 0, 0], supportRadius: 0.1 },
    haptic: { fire: [0.5, 30], auto: [0.3, 40], support: 0.45, dry: [0.2, 14], step: [0.18, 12], seat: [0.5, 26], melee: [0, 0] },
    reload: { type: 'cell', charge: 0.5, steps: { out: 0.35, in: 0.75, charge: 0.5 } },
  },
  stream: { // continuous emitters (flame, cryo, beam): almost no recoil, a steady hum
    recoil: { kick: 0.002, lift: 0.001, side: 0.001, rise: 0.4, yaw: 0.3, roll: 0.3, transHz: 16, transZeta: 0.7, rotHz: 12, rotZeta: 0.7,
      yawBias: 0, spread: 0.8, riseSpread: 0.5, wave: 0.3, waveRate: 0.4, climb: 0, drift: 0, climbMax: 2, buildup: 0, buildupMax: 1, recoveryDelay: 0.1, recovery: 0.2 },
    handling: { mass: 4, lagPos: 1, lagRot: 1, twoHandBonus: 0.7, shoulderBonus: 1, stockLength: 0, twoHandAim: 1,
      grip: [0, -0.05, 0.03], support: [0, 0.0, -0.3], stock: [0, 0, 0], supportRadius: 0.1 },
    haptic: { fire: [0.25, 60], auto: [0.25, 60], support: 0.35, dry: [0.2, 14], step: [0.18, 12], seat: [0.5, 26], melee: [0, 0] },
    reload: { type: 'cell', charge: 0.4, steps: { out: 0.4, in: 0.9, charge: 0.4 } },
  },
  melee: {
    recoil: { kick: 0, lift: 0, side: 0, rise: 0, yaw: 0, roll: 0, transHz: 12, transZeta: 0.7, rotHz: 8, rotZeta: 0.7,
      yawBias: 0, spread: 0, riseSpread: 0, wave: 0, waveRate: 0, climb: 0, drift: 0, climbMax: 0, buildup: 0, buildupMax: 1, recoveryDelay: 0.1, recovery: 0.2 },
    handling: { mass: 0.7, lagPos: 1, lagRot: 1, twoHandBonus: 1, shoulderBonus: 1, stockLength: 0, twoHandAim: 0,
      grip: [0, 0, 0], support: [0, 0, 0], stock: [0, 0, 0], supportRadius: 0 },
    haptic: { fire: [0, 0], auto: [0, 0], support: 0, dry: [0, 0], step: [0.15, 10], seat: [0.4, 20], melee: [0.9, 55] },
    reload: { type: 'none', steps: {} },
  },
};

// ------------------------------------------------------------------------------------------------- per weapon
// <weapons>
export const HANDLING = {
  pistol: { class: 'pistol' },
  machete: { class: 'melee', handling: { mass: 0.6 }, haptic: { melee: [0.9, 50] } },
  revolver: { class: 'magnum' },
  sawed: { class: 'shotgun', recoil: { kick: 0.042, rise: 13, roll: 4, climb: 2 }, handling: { mass: 2.6, stockLength: 0, shoulderBonus: 1, support: [0, 0.01, -0.13] },
    haptic: { fire: [1, 80] }, reload: { type: 'shell', action: 'break', chamber: false, autoCycle: false, steps: { open: 0.35, insert: 0.3, close: 0.35 } } },
  smg: { class: 'smg' },
  nailer: { class: 'smg', recoil: { kick: 0.006, rise: 1.8, yaw: 0.8, wave: 0.2, climb: 0.3 }, handling: { mass: 3.1, stockLength: 0, shoulderBonus: 1, twoHandAim: 0.4, support: [0, 0.1, 0.0] },
    haptic: { fire: [0.45, 14], auto: [0.38, 14] }, reload: { type: 'mag', chamber: false, lockBack: false, steps: { out: 0.35, in: 1.0 } } },
  pump: { class: 'shotgun' },
  dmr: { class: 'marksman' },
  ar: { class: 'rifle' },
  katana: { class: 'melee', handling: { mass: 1.1 }, haptic: { melee: [1, 60] } },
  flame: { class: 'stream', handling: { mass: 6, support: [0, 0.01, -0.33] }, haptic: { auto: [0.28, 70] } },
  plasma: { class: 'energy', recoil: { kick: 0.006, rise: 1.6, climb: 0.22 }, handling: { mass: 3, support: [0, 0.02, -0.2] }, reload: { charge: 0.45, steps: { out: 0.35, in: 0.75, charge: 0.45 } } },
  gl: { class: 'launcher' },
  lmg: { class: 'lmg' },
  xbow: { class: 'launcher', recoil: { kick: 0.012, rise: 3, yaw: 0.8, roll: 1, climb: 0.3 }, handling: { mass: 3, stockLength: 0.26, stock: [0, 0.01, 0.26], support: [0, 0.0, -0.15] },
    haptic: { fire: [0.6, 30] }, reload: { type: 'bolt', chamber: true, autoCycle: true, cycleTime: 0.45, steps: { insert: 0.3, rack: 0.3 } } },
  disc: { class: 'energy', recoil: { kick: 0.01, rise: 2.5, yaw: 1, climb: 0.3 }, handling: { mass: 3.2, support: [0, 0.0, -0.22] }, reload: { charge: 0.3, steps: { out: 0.35, in: 0.7, charge: 0.3 } } },
  cryo: { class: 'stream', handling: { mass: 3.8, support: [0, 0.01, -0.25] }, haptic: { auto: [0.22, 60] } },
  lance: { class: 'stream', handling: { mass: 3.5, support: [0, 0.01, -0.4] }, haptic: { auto: [0.3, 50] } },
  arc: { class: 'energy', recoil: { kick: 0.014, rise: 5, yaw: 1.6, roll: 2.5, climb: 0.8 }, handling: { mass: 3.2, support: [0, 0.0, -0.3] }, haptic: { fire: [0.8, 60] },
    reload: { charge: 0.4, steps: { out: 0.35, in: 0.8, charge: 0.4 } } },
  rail: { class: 'energy', recoil: { kick: 0.03, rise: 8, yaw: 1.2, roll: 1.5, rotHz: 5, climb: 1.2 }, handling: { mass: 5.2, stockLength: 0.36, shoulderBonus: 0.5, stock: [0, 0.01, 0.36], support: [0, 0.0, -0.4] },
    haptic: { fire: [1, 65] }, reload: { charge: 0.6, steps: { out: 0.35, in: 0.85, charge: 0.6 } } },
  orb: { class: 'energy', recoil: { kick: 0.035, lift: 0.008, rise: 9, yaw: 1, roll: 1, transHz: 7, rotHz: 4, climb: 1.5 }, handling: { mass: 6.5, support: [0, -0.01, -0.12] },
    haptic: { fire: [1, 90] }, reload: { charge: 1.0, steps: { out: 0.45, in: 1.1, charge: 1.0 } } },
};
// </weapons>
