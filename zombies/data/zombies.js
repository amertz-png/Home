// Zombie data for Breach Night — pure data (no three.js, no DOM).

// wide: body width multiplier, crawl: drags itself along the floor, boom: explodes on death
export const ZTYPES = {
  walker: { hp: 100, speed: 0.72, scale: 1.0, wide: 1, dmg: 20, plank: 1, skin: 0x7f9a6a, shirt: [0x4a5568, 0x6b5340, 0x55633f, 0x61486a, 0x7a3b33, 0x8a8f96], pants: [0x4a5a72, 0x6a5a48, 0x555b66], eye: 0xffd23a },
  runner: { hp: 60, speed: 1.9, scale: 0.94, wide: 0.9, dmg: 16, plank: 1, skin: 0x9aa35f, shirt: [0x7b2f2f, 0x2f4d7b, 0xb9b3a2], pants: [0x4b5160, 0x6b6b4c], eye: 0xff8a2a },
  crawler: { hp: 75, speed: 0.95, scale: 0.96, wide: 1, dmg: 18, plank: 1, skin: 0x8a987a, shirt: [0x7a7a6c, 0x8a5d5d], pants: [0x50505a], eye: 0xffd23a, crawl: true },
  brute: { hp: 480, speed: 0.58, scale: 1.14, wide: 1.35, dmg: 45, plank: 3, skin: 0x64806c, shirt: [0x5a5f6e, 0x6e5444], pants: [0x3e424c], eye: 0xff2a1a },
  bloater: { hp: 180, speed: 0.62, scale: 1.08, wide: 1.5, dmg: 24, plank: 1, skin: 0xa9b45f, shirt: [0x9a9a3f, 0x7f8a4a], pants: [0x5a5a38], eye: 0xb6ff3a, boom: true },
};

// Bullet damage multiplier per hit zone.
export const HIT_ZONES = {
  head: 2.5,   // headshots
  torso: 1,    // chest, belly, hips
  arms: 0.75,  // upper arms, forearms, hands
  legs: 0.75,  // thighs, shins, feet
};

// ------------------------------------------------------------------------------------------------ zombie system (zombie/ai.js)
// Locomotion per gameplay type. gait: anim gait set; limp: chance of the limping gait instead; sprint: later-round
// runners switch to the sprint set ({ from: first round, chance at that round, perRound: added per round, max, speed: speed
// multiplier }). crawl: always prone (legless crawler).
export const LOCOMOTION = {
  walker: { gait: 'shamble', limp: 0.22 },
  runner: { gait: 'jog', limp: 0, sprint: { from: 6, chance: 0.3, perRound: 0.1, max: 0.85, speed: 1.45 } },
  crawler: { gait: 'crawl', limp: 0, crawl: true },
  brute: { gait: 'shamble', limp: 0.1 },
  bloater: { gait: 'shamble', limp: 0.5 },
  legless: { speed: 0.5 },     // m/s cap once a shin is shot off and the zombie drops to a crawl
};

// Attacks per type: weighted attack kinds (anim ATTACKS: swipe, lunge, grab, bite; armless zombies always bite).
export const ZOMBIE_ATTACKS = {
  walker: { swipe: 0.6, grab: 0.4 },
  runner: { lunge: 0.6, swipe: 0.4 },
  crawler: { swipe: 1 },
  brute: { swipe: 0.75, lunge: 0.25 },
  bloater: { grab: 1 },
};

// AI, crowd and attack tuning (metres, seconds; distances along the opening normal are scaled by the zombie's size).
export const ZOMBIE_AI = {
  lane: 9, laneJitter: 1.5,       // spawn this far outside the opening (+ up to jitter)
  bashDepth: 0.78,                // feet this far outside the wall plane while tearing boards (x scale)
  crawlDepth: 0.95,               // the same for a crawler (its body lies forward of its feet)
  wallMargin: 0.03,               // nothing of a zombie outside may come closer to the wall plane than this
  wallAnimBand: 0.5,              // approaching zombies this close (m) to their stop depth animate every frame (wall clamp)
  lodBand: 0.25,                  // body LOD switches at quality.bodyLod +- this (hysteresis: no flicker at the edge)
  lodKeep: 0.12,                  // a zombie on the full body ranks this much nearer when quality.lod0Max picks the nearest (no swapping every frame)
  gripBack: 0.29,                 // wrist grip point this far behind the boards' wall plane (fingers end behind the boards)
  queueGap: 0.75, queueLat: 0.42, // approach lane: a zombie waits while one ahead is closer than gap (and within lat)
  sidestep: 0.6,                  // m/s lateral shuffle of a blocked zombie looking for room at the opening
  enterFrom: 0.55, enterTo: -0.6, // walk-through (doors, crawlers): depth where entering starts / hunting begins
  enterSpeedMin: 0.5,             // m/s at least while stepping through an opening
  climbTime: 2.3, climbPerMetre: 0.9, // window climb duration: base + per metre of sill height (/ type speed factor)
  sillDepth: 0.24, sillBack: 0.22,// climb sill box: depth, and its centre this far outside the scanned plane (knees stay behind the wall below the sill)
  sillPassOut: 1.0, sillPassIn: 0.35, sillClimbRate: 1.6, // crawlers at a window: ground at sill height between these depths (x scale), m/s up/down
  speedRamp: 5,                   // 1/s: speed follows its target (no instant jumps into a sprint)
  crawlerClaw: 1.25,              // s between board hits of a crawler (it claws at the bottom boards)
  separation: 0.62, crawlSeparation: 0.85, // hunters keep their body centres this far apart (x scale)
  separationSpeed: 6,             // m/s at most that two overlapping hunters are pushed apart
  roomMargin: 0.3,                // hunters stay this far inside the scanned walls
  playerRadius: 0.22,             // player body radius (capsule from the head down to the knees)
  reachPad: 0.85,                 // a hunter starts its attack within reach x this (+ player radius)
  strikeRadius: 0.3,              // the striking hand / head must come this close to the player capsule to hurt
  attackChase: 0.25,              // speed fraction while winding up (keeps pressure without sliding)
  staggerPause: 0.45,             // s of no forward motion after a staggering hit
  dyingTime: 2.6,                 // s a killed zombie keeps its slot (state 'dying') before the corpse goes on alone
  fogMax: 0.95,                   // cap on the yard fog over a body (the curve itself is room/yard.js yardFogAmount, data/environment.js YARD)
  fogHeight: 1.0,                 // height (metres) the yard fog curve is read at for a body (chest: below YARD.fogHeight, so no thinning)
  hitPowerDiv: 100,               // weapon power = damage of the whole shot / this (pistol 0.3, rifle ~1, shotgun ~2)
  meleePowerDiv: 150,             // (legacy) melee power = blade damage x swing factor / this
  meleeSpeedPower: 2.5,           // melee power = blade speed (m/s) / this, x1.4 for energy blades: a 4 m/s slash ~1.6 severs limbs
  blastPowerDiv: 150,             // explosion power = damage at the body / this
  reactRepeat: 0.25,              // further hits in the same frame react at this fraction (shotgun pellets)
  bloodGain: 0.45,                // body blood shown = rolled look + damage blood (damage.js, 0..1) x this
  corpseWalls: true,              // ragdolls collide with the scanned walls
};

// Creature audio (core/audio.js events zom.<typeName>.<kind>, step.<surface>).
export const ZOMBIE_VOICE = {
  every: [2.2, 6.5],              // s between a zombie's idle vocals (growl / moan / breath)
  range: 14,                      // m: vocals and steps beyond this are skipped
  breathNear: 2.6,                // m: closer than this a zombie breathes instead of moaning
  stepRange: 7, crawlStep: 'drag',// m: footsteps only within this range; crawler hands drag
  outsideStep: 'carpet',          // muffled steps in the yard (the floor setting applies indoors)
  occlusionBoarded: 0.75, occlusionOpen: 0.4, // outside the wall: behind boards / through an open gap
  painChance: 0.6, painGap: 0.7,  // pain vocal on a hit (chance, min seconds between)
  gain: { growl: 1, moan: 0.9, breath: 0.8, step: 0.55, attack: 1.1, pain: 1, death: 1 },
};

// Gibs (severed limbs, skull pieces): pooled, capped by quality.gibs.
export const GIB_PHYS = {
  gravity: 9.8, restitution: 0.28, friction: 0.55, spin: 9, life: 12, fade: 0.6, sleep: 0.08,
};
