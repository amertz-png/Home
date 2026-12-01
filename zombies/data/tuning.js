// Global feel constants for Breach Night — pure data. Every value is a plain literal so the tuning page can edit it.

// Where the controller grip sits in target-ray space on Touch Plus (measured from the IWER device profile).
// Guns stay in ray space; hand meshes and blades use these numbers to find the grip.
export const HANDS = {
  gripX: 0.004,      // metres sideways: negative on the left hand, positive on the right (applied as -/+)
  gripY: -0.016,     // metres up
  gripZ: 0.050,      // metres back toward the wrist
  gripPitch: 45,     // degrees the handle is pitched from the pointing ray
  gripYaw: 7,        // degrees of yaw: positive on the left hand, negative on the right (applied as +/-)
};

// Darkness over the real room, the colour grade and the weapon flashlight.
export const MOOD = {
  blackoutOff: 0,          // "Off" preset: passthrough untouched
  blackoutDim: 0.45,       // "Dim" preset (default)
  blackoutDark: 0.7,       // "Dark" preset
  blackoutMax: 0.85,       // hard ceiling: the room must stay visible for safety
  gradeDesaturate: 0.3,    // how much colour the grade removes
  gradeContrast: 0.12,     // extra contrast
  gradeSplit: 0.6,         // strength of the cool-shadow / warm-highlight split
  gradeAmount: 1.0,        // overall grade mix (0 = plain ACES)
  flashlightIntensity: 11, // spot intensity in candela (lights virtual objects; the darkness cut-out uses flashlightReach)
  flashlightAngle: 0.42,   // cone half-angle in radians
  flashlightPenumbra: 0.45,// soft edge as a fraction of the cone
  flashlightReach: 2.0,    // how strongly the beam cuts the darkness (shader gain)
  flashlightFx: 1.4,       // how bright the beam makes particles, decals and dust (fx shader gain)
  flashlightFxRange: 9,    // metres the beam reaches for particles, decals and dust
  blackoutFade: 2,         // seconds to fade the darkness in when a session starts or the setting changes
  exposure: 1.15,          // renderer.toneMappingExposure for the inline ACES + grade
  envIntensity: 1.4,       // scene.environmentIntensity of the procedural night PMREM (quality.env = 1)
  envWidth: 128,           // width of the analytic night equirect (pixels) before PMREM filtering
  hemiSky: 0x8ea4cf,       // dim cool fill from above
  hemiGround: 0x2b2520,    // and from below
  hemiIntensity: 0.55,     // fill intensity with the night environment on
  hemiNoEnv: 1.3,          // fill intensity when quality.env = 0 (no image-based light)
  keyColor: 0xc8d4ff,      // soft moonlight key (directional, never casts a shadow)
  keyIntensity: 0.55,
  keyDir: [-1.2, 3.2, 1.6],// direction the key light comes from (any length)
  shaftIntensity: 0.22,    // additive light-shaft cards at the openings
  shaftPool: 0.55,         // light pool the shafts leave on the real floor/walls (0 = off)
  shaftColor: [0.36, 0.50, 0.78], // display-referred shaft colour
  shaftTilt: 0.75, shaftSkew: 0.15, shaftLength: 2.6,   // shaft direction: down by tilt, sideways by skew; length in metres
  dustShaft: 0.9,          // how bright dust motes are inside a light shaft
  fxAmbient: 0.42,         // light on particles/decals with no blackout
  fxAmbientDark: 0.16,     // ... at the darkest blackout
  fxFlashGain: 0.05,       // extra fx ambient per unit of muzzle/explosion point-light intensity
  flashPresets: [0.25, 0.6, 1.0], // Settings "Flash intensity" Low / Med / High
  volumeSteps: [0, 0.2, 0.4, 0.6, 0.8, 1.0], // Settings "Volume" steps
  flashPoints: 4,          // flash slots the darkness evaluates (2 on the low tier)
  flashPointsLow: 2,
  // light flashes on the real room and on virtual objects: intensity (x settings.flash), life (s), radius (m)
  muzzleFlash: { intensity: 1.3, life: 0.07, radius: 4.5, color: 0xffc070, forward: 0.15 },
  energyFlash: { intensity: 0.8, life: 0.08, radius: 3.5 },
  explosionFlash: { intensity: 2.4, life: 0.4, radiusMul: 3, radiusMin: 4 },
  nukeFlash: { amount: 1, life: 0.6 },
  powerupFlash: { amount: 0.35, life: 0.25 },
};

// Effects routing (fx/impacts.js holds the looks; these are the game-side choices).
export const FX_GAME = {
  wallSprayReach: 2.5,     // metres behind a flesh hit within which a wall gets a blood spray
  wallSprayChance: 0.55,   // share of bullet hits that try a wall spray
  fleshPowerDiv: 30,       // impact power = damage / this (1 = a pistol round)
  heatPerShot: 0.08,       // barrel heat added per shot (drives lingering muzzle smoke)
  heatCool: 0.35,          // heat lost per second
  explosionScale: 0.55,    // fx explosion radius = blast radius x this
  plankDepth: -0.06,       // metres in front of the wall plane where bullets meet the boards (negative: nailed across the outside)
  plateHalfW: 0.32, plateHalfH: 0.23, // station backing plate half size (metres)
  plateTint: 0x3d4a45,     // painted metal behind every wall station
  glassBand: 0.25,         // metres from the window frame where broken glass still hangs
};

// Audio routing (the mix itself is AUDIO_MIX / GUN_LAYERS in core/audio.js).
export const AUDIO_GAME = {
  casingMinSpeed: 0.5,     // m/s below which a bouncing casing makes no sound
  impactGain: 0.8,         // bullet impact level
  groanEvery: [0.8, 2.6],  // seconds between zombie vocals
  reverbIndoor: 0.5,       // wet level indoors
};

// Firing.
export const FIRE = {
  maxShotsPerFrame: 3,     // rounds an automatic may fire in one long frame to hold its rpm
};
