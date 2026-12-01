// zombieAnim.js — tunables for zombie/anim.js and zombie/damage.js (pure data: no three.js, no DOM).
// Units: metres, seconds, radians, metres per second. Distances are for the canonical 1.78 m rig and are multiplied by
// rig.scale at run time. Angles follow skeleton.js: positive pitch leans a bone forward (nods the head down / swings a
// hanging limb backwards), positive yaw turns towards the zombie's left (+X), positive roll tips +X towards +Y.

// ------------------------------------------------------------------------------------------------ locomotion sets
// Stride = one full cycle (two steps), chosen from speed: strideRef * (speed / speedRef)^0.6, clamped to
// [strideMin, strideMax]. Cadence (cycles/s) follows as speed / stride, so the gait phase advances with DISTANCE and the
// feet cannot slide. swing = fraction of a cycle each foot spends in the air ([left, right]; > 0.5 gives a flight
// phase). stepHeight = swing-foot lift ([left, right]). Arm angles are upper-arm pitch (negative raises the arm forward).
export const GAITS = {
  shamble: {
    speedRef: 0.7, strideRef: 1.0, strideMin: 0.45, strideMax: 1.3,
    swing: [0.40, 0.40], stepHeight: [0.075, 0.06],
    width: 0.25,          // distance between the two feet (stance width)
    toeOut: 0.14,         // foot yaw outward
    crouch: 0.07,         // pelvis lowered from standing (knees soft)
    bob: 0.02,            // extra vertical pelvis bob (two per cycle)
    pelvisRoll: 0.08, pelvisYaw: 0.14,   // hip drop and hip rotation with the stride
    sway: 0.06,           // lateral torso sway (roll) with the stride
    lean: 0.24, chestLean: 0.14, neck: 0.18,   // forward hunch of spine / chest, neck pitch
    armRaise: [-0.25, -1.25],   // per-instance random upper-arm carriage range (reaching zombie arms)
    armSwing: 0.18, elbow: [-0.25, -0.9], armOut: 0.12,
    heelStrike: 0.18, toeOff: 0.35,        // foot pitch at heel strike (toe up) / toe-off (heel up)
    turnSteps: 0.16,      // planted foot further than this from its home (or 0.45 rad twisted) takes a step
  },
  limp: {
    speedRef: 0.55, strideRef: 0.85, strideMin: 0.4, strideMax: 1.0,
    swing: [0.30, 0.55],  // the RIGHT leg drags by default (mirrored per instance): slow swing, toes scraping
    stepHeight: [0.08, 0.012],
    width: 0.27, toeOut: 0.18, crouch: 0.09, bob: 0.035,
    pelvisRoll: 0.16, pelvisYaw: 0.18, sway: 0.16,     // big lurch onto the good leg
    lean: 0.3, chestLean: 0.16, neck: 0.22,
    armRaise: [-0.1, -0.9], armSwing: 0.12, elbow: [-0.2, -0.7], armOut: 0.18,
    heelStrike: 0.12, toeOff: 0.25,
    dragToe: 0.55,        // plantar-flexed drag foot (toes down) while it swings
    turnSteps: 0.16,
  },
  jog: {
    speedRef: 1.9, strideRef: 1.75, strideMin: 0.9, strideMax: 2.1,
    swing: [0.56, 0.56], stepHeight: [0.14, 0.14],
    width: 0.18, toeOut: 0.06, crouch: 0.1, bob: 0.035,
    pelvisRoll: 0.06, pelvisYaw: 0.2, sway: 0.04,
    lean: 0.32, chestLean: 0.12, neck: 0.12,
    armRaise: [-0.2, -0.55], armSwing: 0.65, elbow: [-1.1, -1.45], armOut: 0.18,
    heelStrike: 0.12, toeOff: 0.55,
    turnSteps: 0.14,
  },
  sprint: {
    speedRef: 3.4, strideRef: 2.5, strideMin: 1.4, strideMax: 2.9,
    swing: [0.62, 0.62], stepHeight: [0.2, 0.2],
    width: 0.14, toeOut: 0.04, crouch: 0.13, bob: 0.04,
    pelvisRoll: 0.05, pelvisYaw: 0.24, sway: 0.03,
    lean: 0.45, chestLean: 0.15, neck: -0.05,     // thrown forward, head up
    armRaise: [-0.6, -1.2], armSwing: 0.9, elbow: [-0.9, -1.4], armOut: 0.3,   // flailing, reaching
    heelStrike: 0.05, toeOff: 0.7,
    turnSteps: 0.14,
  },
  // Crawl (legless or downed): the HANDS are the planted effectors and pull the body along; the legs drag.
  crawl: {
    speedRef: 0.5, strideRef: 0.55, strideMin: 0.3, strideMax: 0.7,
    swing: [0.45, 0.45], stepHeight: [0.09, 0.09],   // hand lift
    width: 0.42,          // hand spacing
    handFwd: 0.62,        // hand plants this far ahead of the hips joint (on average)
    wristHeight: 0.045,   // wrist joint above the floor when a hand is planted
    bodyPitch: 1.32,      // root pitch when prone (1.57 = flat)
    hipHeight: 0.17,      // hips joint above the floor
    chestLift: -0.42,     // spine + chest pitch lifting the chest off the floor (propped on the arms)
    neck: -0.5,           // head raised to look ahead
    shoulderRoll: 0.18, legKick: 0.22, legSpread: 0.14,
    turnSteps: 0.14,
  },
};

// Gait speeds the AI can use to pick a set (not used by anim itself): below the first = shamble, ...
export const GAIT_FOR_SPEED = [1.2, 2.6];   // shamble < 1.2 m/s <= jog < 2.6 m/s <= sprint

// ------------------------------------------------------------------------------------------------ general motion
export const MOTION = {
  idleSpeed: 0.06,        // below this the gait does not trigger steps (only turn / balance steps)
  maxSwingTime: 0.62,     // a swing never lasts longer than this: slow walks take shorter strides instead
  retarget: 2.0,          // m/s (+1.5 x body speed): how fast a swinging foot's landing point may move (no pops)
  idleStepTime: 0.32,     // duration of a balance / turning step
  turnRate: 3.2,          // max root yaw rate (rad/s)
  turnSmooth: 0.12,       // yaw follow time constant (s)
  velSmooth: 0.08,        // velocity estimate smoothing (s)
  postureSmooth: 0.22,    // time constant of posture blending between gaits and modes (s)
  ikBlend: 0.18,          // time constant of IK on/off weights (s)
  teleport: 1.5,          // root jumps further than this in one call: feet are re-planted (spawn, respawn)
  reachFrac: 0.985,       // legs never straighten beyond this fraction of their length
  maxDrop: 0.32,          // most the pelvis may be lowered to keep planted feet reachable
  ankleHeight: 0.085, heelBack: 0.055,   // foot geometry (ankle joint above the sole, heel behind it)
  breathRate: 0.28, breathAmp: 0.035,    // breaths per second, chest pitch
  idleSway: 0.03,         // slow idle body sway (rad)
  jawIdle: 0.12, jawChatter: 0.05,       // jaw hang and noisy chatter (rad)
  maxDt: 0.5,             // larger frame times are clamped (LOD updates should stay below this)
};

// Look-at: lazy follow with twitchy saccades.
export const LOOK = {
  follow: 0.32,           // time constant of the smoothed gaze point (s)
  maxYaw: 1.1, maxPitch: 0.6, neckShare: 0.45,
  twitchEvery: [0.7, 2.6],// random interval between head twitches (s)
  twitchAmp: 0.22,        // twitch size (rad)
  twitchDecay: 9,         // 1/s
  weight: { idle: 0.85, walk: 0.75, attack: 1, bash: 0.35, climb: 0.25, crawl: 0.8, stagger: 0.3 },
};

// ------------------------------------------------------------------------------------------------ attacks
// Phases: windup -> strike (damage window: apply damage on the STRIKE event, once) -> recover. A grab holds its strike
// while input.attackHold is true (up to hold seconds). repeat: pause before the next attack while the mode stays 'attack'.
export const ATTACKS = {
  swipe: { windup: 0.45, strike: 0.2,  recover: 0.42, repeat: 0.35, reach: 0.85, interruptPower: 0.35 },
  lunge: { windup: 0.6, strike: 0.22, recover: 0.65, repeat: 0.6, reach: 1.25, lungeDist: 0.38, interruptPower: 0.5 },
  grab:  { windup: 0.5, strike: 0.2, hold: 1.6, recover: 0.5, repeat: 0.5, reach: 0.75, interruptPower: 0.6 },
  // armless zombies bite instead (head + torso throw)
  bite:  { windup: 0.4, strike: 0.15, recover: 0.4, repeat: 0.45, reach: 0.6, lungeDist: 0.2, interruptPower: 0.3 },
};

// Attack key poses (RIGHT-handed; mirrored for left-handed instances). Torso / jaw / lunge / crouch channels are added
// to the locomotion posture; arm channels are absolute angles blended in by armW (0..1) so the wind-up reads the same
// whatever the arm carriage was. grabW = weight of the two-hand IK reach towards the look target.
// Envelope: rest -> windup key (eased in/out over the wind-up) -> strike key (fast ease-out) -> rest (over the recover).
export const ATTACK_KEYS = {
  swipe: {
    windup: { spinePitch: -0.12, spineYaw: -0.12, chestYaw: -0.42, jaw: 0.35, crouch: 0.03, headPitch: 0.05,
      armWR: 1, armPitchR: -2.45, armYawR: -0.55, armRollR: -0.35, elbowR: -1.25,
      armWL: 0.5, armPitchL: -0.6, armRollL: 0.25, elbowL: -0.5 },
    strike: { spinePitch: 0.32, spineYaw: 0.15, chestYaw: 0.5, jaw: 0.55, crouch: 0.07, headPitch: 0.15, lungeFwd: 0.1,
      armWR: 1, armPitchR: -0.55, armYawR: 0.95, armRollR: -0.1, elbowR: -0.25,
      armWL: 0.5, armPitchL: -0.3, armRollL: 0.2, elbowL: -0.4 },
  },
  lunge: {
    windup: { spinePitch: -0.26, chestPitch: -0.12, jaw: 0.5, crouch: 0.11, headPitch: -0.1,
      armWL: 1, armPitchL: -1.95, armRollL: 0.38, elbowL: -0.95, armWR: 1, armPitchR: -1.95, armRollR: -0.38, elbowR: -0.95 },
    strike: { spinePitch: 0.52, chestPitch: 0.16, jaw: 0.78, crouch: 0.13, lungeFwd: 0.38, headPitch: 0.1,
      armWL: 1, armPitchL: -1.42, armRollL: 0.08, elbowL: -0.15, armWR: 1, armPitchR: -1.42, armRollR: -0.08, elbowR: -0.15 },
  },
  grab: {
    windup: { spinePitch: 0.04, jaw: 0.3, crouch: 0.04, grabW: 0.35,
      armWL: 1, armPitchL: -1.3, armRollL: 0.3, elbowL: -0.75, armWR: 1, armPitchR: -1.3, armRollR: -0.3, elbowR: -0.75 },
    strike: { spinePitch: 0.28, jaw: 0.62, crouch: 0.06, lungeFwd: 0.14, grabW: 1,
      armWL: 1, armPitchL: -1.5, armRollL: 0.1, elbowL: -0.3, armWR: 1, armPitchR: -1.5, armRollR: -0.1, elbowR: -0.3 },
  },
  bite: {
    windup: { spinePitch: -0.3, headPitch: -0.28, jaw: 0.62, crouch: 0.06 },
    strike: { spinePitch: 0.6, headPitch: 0.32, jaw: 0.12, lungeFwd: 0.2, crouch: 0.1 },
  },
};

// Barricade tearing: one cycle = reach, grab, wrench, let go. WRENCH event fires at wrench time.
export const BASH = {
  cycle: 1.45,            // seconds per pull
  reach: 0.32, grab: 0.46, wrench: 0.72, release: 0.9,   // phase fractions of the cycle
  wrenchDist: 0.28,       // hands pull the plank points this far back towards the body
  wrenchLean: -0.5,       // torso leans back while wrenching (negative pitch)
  poundSwing: 0.9,        // no planks left: fists pound the opening
};

// Window climb, keyed by input.climb 0..1 (see anim.js header for the key table).
export const CLIMB = {
  standOff: 0.42,         // root this far outside the wall plane at progress 0
  landIn: 0.45,           // and this far inside at progress 1
  gripSpread: 0.24,       // hands this far either side of the window centre line
  footSpread: 0.11,
  lean: 0.65,             // forward lean while hoisting
};

// ------------------------------------------------------------------------------------------------ hit reactions
// Additive spring-damper channels driven by impulses (never canned clips). k = stiffness (1/s^2), c = damping (1/s).
// gain = angular velocity (rad/s) per unit of weapon power. power 1 ~ a rifle round, 0.3 a pistol, 2+ a shotgun blast.
export const REACT = {
  spine: { k: 90, c: 11, gain: 1.6 },
  chest: { k: 110, c: 12, gain: 2.2 },
  head:  { k: 160, c: 13, gain: 5.5 },
  shoulder: { k: 120, c: 12, gain: 5 },
  buckle: { k: 45, c: 9, gain: 1.4 },     // knee buckle depth (m/s of pelvis drop per power) on leg hits
  maxAngle: 0.9,          // channels are clamped to +-this (rad)
  staggerPower: 0.8,      // hits at or above this push the root back (stagger steps)
  staggerGain: 1.4,       // m/s of root push per unit of power above staggerPower
  staggerMax: 0.75,       // m: most the root can be displaced
  staggerK: 7, staggerC: 5.5,   // root displacement recovery spring
  substep: 1 / 90,        // spring integration sub-step (any frame time is stable)
};

// ------------------------------------------------------------------------------------------------ LOD
// The caller may update far zombies less often (accumulate dt and call animate with it). lod >= 1 skips look twitches
// and arm IK when idle/walking; lod 2 also skips foot roll.
export const ANIM_LOD = {
  nearDist: 6,            // full rate inside this distance (m)
  farHz: 20,              // update rate beyond it
  lod2Dist: 12,           // lod 2 beyond this
};

// ------------------------------------------------------------------------------------------------ damage
// Damage multipliers per skeleton ZONE (0 head, 1 torso, 2 armL, 3 armR, 4 legL, 5 legR) and damage kind.
export const ZONE_MULT = {
  bullet:    [2.5, 1, 0.75, 0.75, 0.75, 0.75],
  melee:     [1.8, 1, 0.9, 0.9, 0.9, 0.9],
  explosive: [1, 1, 1, 1, 1, 1],
};

// Severed-limb bits (input.severed / damage.severed).
export const SEV = {
  FOREARM_L: 1, ARM_L: 2, FOREARM_R: 4, ARM_R: 8, SHIN_L: 16, SHIN_R: 32, HEAD: 64,
};

// Dismemberment: a hit on the listed bones severs when the ACCUMULATED damage of its zone reaches `dmg` AND the hit's
// weapon power reaches `power`. Explosions (kind 'explosive') use dmg * blastFactor on every limb in range.
export const DISMEMBER = {
  forearm: { dmg: 55, power: 0.6 },       // forearm / hand hits sever at the elbow
  arm:     { dmg: 90, power: 1.1 },       // upper-arm hits sever at the shoulder
  shin:    { dmg: 70, power: 0.8 },       // shin / foot hits sever at the knee -> crawler
  blastFactor: 0.6,
  headPopPower: 1.6,      // lethal headshot at or above this power: the head bursts (scale 0 + gibs); below: crater
  craterRadius: 0.075,
  stumpRadius: 0.06,
};

export const WOUNDS = {
  slots: 4,               // matches the 4 wound slots of the horde renderer
  rMin: 0.022, rMax: 0.07, rPerPower: 0.025,   // radius = rMin + power * rPerPower, clamped
  merge: 0.6,             // a new wound closer than merge * radius to an old one grows it instead
  bloodPerDmg: 0.006,     // blood 0..1 gained per point of damage
  bloodPerWound: 0.05,
};

export const GIBS = {
  max: 8,                 // gib requests queued per hit at most
  speed: 2.2,             // m/s along the shot per unit of power
  up: 1.4,                // m/s upward kick
  headChunks: 5,          // pieces when a head pops
};

// Ragdolls and corpses (caps also come from the quality tier: pass them to createCorpses).
export const CORPSE = {
  ragdolls: 6,            // active ragdoll simulations at most; extra deaths fall procedurally
  corpses: 16,            // corpse slots (oldest is recycled when full)
  keep: 9,                // seconds a settled corpse stays
  sink: 2.5,              // seconds to sink / fade out
  sinkDepth: 0.35,        // m sunk through the floor by the end
  impulse: 2.6,           // m/s velocity change per unit of power at the hit point
  impulseRadius: 0.35,
  blastRadius: 1.2,
  fallTime: 0.85,         // procedural fall duration (s)
  maxRagdollTime: 6,      // a ragdoll still awake after this long is frozen anyway
};
