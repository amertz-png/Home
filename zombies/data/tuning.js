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
  flashlightIntensity: 22, // spot intensity in candela
  flashlightAngle: 0.42,   // cone half-angle in radians
  flashlightPenumbra: 0.45,// soft edge as a fraction of the cone
  flashlightReach: 2.0,    // how strongly the beam cuts the darkness (shader gain)
};

// Firing.
export const FIRE = {
  maxShotsPerFrame: 3,     // rounds an automatic may fire in one long frame to hold its rpm
};
