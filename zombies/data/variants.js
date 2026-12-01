// Visual zombie variants + body/skin-shader tunables for Breach Night — pure data (no three.js, no DOM).
// Read by zombie/body.js (geometry + rollAppearance) and zombie/horde.js (skin shader look). Colours are sRGB hex;
// the code converts them to linear. Gameplay stats stay in data/zombies.js (ZTYPES); TYPE_VARIANTS maps them to looks.

// ------------------------------------------------------------------------------------------------ palettes
// Living skin tones (light .. dark). A variant picks one and mixes it towards its deadTint by `pallor`.
export const SKIN_TONES = [0xf0c8a8, 0xe2b08e, 0xc89068, 0xa97250, 0x8c5838, 0x6c4128, 0x52301e];
// Hair colours (picked per instance by the shader from the instance seed): black, dark brown, mouse, grey, dirty blond.
export const HAIR_COLORS = [0x15110e, 0x31241a, 0x54463a, 0x8a857c, 0x6e5530];
// Eye emissive palette (index stored per instance with the glow, see horde.setEye): yellow, orange, red, toxic green, cold white, none.
export const EYE_COLORS = [0xffcf3a, 0xff8426, 0xff2414, 0xa8ff32, 0xcfeaff, 0x000000];

// ------------------------------------------------------------------------------------------------ variants
// shape: per-bone girth [across, along, front-back] applied by body.makeShape (bone names without L/R apply to both sides).
// shirt / trousers: palette (sRGB) for cloth A / cloth B, each pick gets a small random brightness/hue jitter.
// gear: { layerName: { chance 0..1, tints: [sRGB] } } (layer names = body.GEAR_NAMES).
// decay / blood / pallor / eyeGlow / height: [min, max] uniform ranges. missingLimb: chance to spawn with one bone
// from missingBones scaled to 0 (7 foreArmL, 10 foreArmR, 13 shinL, 16 shinR, 8/11 hands).
export const VARIANTS = {
  // office clothes, jeans, hoodies: the everyday dead
  civilian: {
    skinTones: [0, 1, 2, 3, 4, 5, 6], deadTint: 0x868b78, pallor: [0.3, 0.55],
    shape: { chest: [0.96, 1, 0.95], spine: [0.95, 1, 0.94], upperArm: [0.95, 1, 0.95], thigh: [0.96, 1, 0.96] },
    shirt: [0x6b6f78, 0x8a2f2a, 0x2f4a6e, 0xb8b2a0, 0x3e5a3a, 0x5d4a6a, 0x9a8a5a, 0x2a2a2e, 0xc8c4bc],
    trousers: [0x2f3d5c, 0x3a4660, 0x4a4238, 0x2a2a2e, 0x5a5650, 0x6a5a44],
    gear: { backpack: { chance: 0.12, tints: [0x2a2c30, 0x5a2a28, 0x2c3e56] } },
    decay: [0.25, 0.75], blood: [0.1, 0.6], eyeGlow: [0.4, 0.9], eye: 0, height: [0.93, 1.04],
    missingLimb: 0.06, missingBones: [7, 10, 8, 11],
  },
  // construction / warehouse: hi-vis, hard hats, tool belts, work trousers
  worker: {
    skinTones: [0, 1, 2, 3, 4, 5, 6], deadTint: 0x848a76, pallor: [0.3, 0.5],
    shape: { chest: [1.05, 1, 1.03], spine: [1.04, 1, 1.05], upperArm: [1.06, 1, 1.06], foreArm: [1.05, 1, 1.05] },
    shirt: [0x4a5a6a, 0x6e6a60, 0x2e3a4a, 0x7a3a22, 0x8a8a84],
    trousers: [0x3a3a30, 0x2a3446, 0x5a4a34, 0x40403c],
    gear: {
      hardHat: { chance: 0.6, tints: [0xe6b81a, 0xe06812, 0xdcdcd2, 0x2a5aa8] },
      hiVis: { chance: 0.7, tints: [0xc6e012, 0xff7410] },
      toolBelt: { chance: 0.45, tints: [0x5a3a22, 0x3a2a1c] },
    },
    decay: [0.2, 0.65], blood: [0.1, 0.55], eyeGlow: [0.4, 0.9], eye: 1, height: [0.96, 1.05],
    missingLimb: 0.05, missingBones: [7, 10],
  },
  // infected soldiers / security: helmet, plate carrier, pack
  soldier: {
    skinTones: [0, 1, 2, 3, 4, 5], deadTint: 0x80887a, pallor: [0.35, 0.6],
    shape: { chest: [1.02, 1, 1.0], upperArm: [1.03, 1, 1.03] },
    shirt: [0x4d5236, 0x5e5640, 0x3e4434, 0x6b6450],
    trousers: [0x4a4e36, 0x5a523c, 0x3a3e30],
    gear: {
      helmet: { chance: 0.8, tints: [0x4b5334, 0x6e6046, 0x3c4030] },
      plateCarrier: { chance: 0.75, tints: [0x5a5a3e, 0x6e6046, 0x3e4434] },
      backpack: { chance: 0.3, tints: [0x4b5038, 0x6b5d45] },
    },
    decay: [0.3, 0.8], blood: [0.2, 0.7], eyeGlow: [0.5, 1.0], eye: 2, height: [0.97, 1.05],
    missingLimb: 0.08, missingBones: [7, 10, 8, 11],
  },
  // big, heavy, swollen-muscled: brutes
  brute: {
    skinTones: [1, 2, 3, 4, 5, 6], deadTint: 0x76806c, pallor: [0.35, 0.6],
    shape: { hips: [1.18, 1, 1.15], spine: [1.25, 1, 1.25], chest: [1.28, 1.04, 1.22], neck: [1.35, 0.9, 1.3], head: [1.06, 1, 1.04],
      upperArm: [1.35, 1, 1.35], foreArm: [1.3, 1, 1.3], hand: [1.2, 1.05, 1.15], thigh: [1.25, 1, 1.25], shin: [1.2, 1, 1.2] },
    shirt: [0x3a3a3a, 0x5a2a22, 0x2a3a4a, 0x55504a],
    trousers: [0x2a2a2e, 0x3a3a30, 0x2e3440],
    gear: { plateCarrier: { chance: 0.25, tints: [0x2a2a2a, 0x3e4434] } },
    decay: [0.4, 0.85], blood: [0.25, 0.6], eyeGlow: [0.9, 1.6], eye: 2, height: [1.0, 1.06],
    missingLimb: 0.03, missingBones: [7, 10],
  },
  // bloated, yellow-green, ready to burst
  bloated: {
    skinTones: [0, 1, 2, 3], deadTint: 0x8e8e5c, pallor: [0.55, 0.8],
    shape: { hips: [1.22, 1, 1.25], spine: [1.45, 1.02, 1.8], chest: [1.25, 1, 1.35], neck: [1.25, 0.9, 1.25], upperArm: [1.2, 1, 1.2], thigh: [1.22, 1, 1.22] },
    shirt: [0x8a8a5a, 0x6a6a4a, 0x9a8f6e, 0x5a5a4a],
    trousers: [0x4a4a36, 0x3a3a30],
    gear: {},
    decay: [0.65, 1.0], blood: [0.2, 0.6], eyeGlow: [0.7, 1.3], eye: 3, height: [0.97, 1.03],
    missingLimb: 0.0, missingBones: [],
  },
};
// Gameplay type (data/zombies.js ZTYPES) -> weighted visual variants. Crawlers should spawn with shins removed
// (scale bones 13 and 16 to 0, or 12/15 for no legs at all).
export const TYPE_VARIANTS = {
  walker: { civilian: 0.6, worker: 0.3, soldier: 0.1 },
  runner: { civilian: 0.65, soldier: 0.35 },
  crawler: { civilian: 0.6, worker: 0.4, legsMissing: [13, 16] },
  brute: { brute: 1 },
  bloater: { bloated: 1 },
};

// Per gear layer: woven (cloth detail maps) or hard shell, base roughness, secondary colour (layer clothB, sRGB).
export const GEAR_LOOK = {
  hardHat: { cloth: false, roughness: 0.42, secondary: 0x1c1c1c },
  helmet: { cloth: true, roughness: 0.85, secondary: 0x2a2a24 },
  hiVis: { cloth: true, roughness: 0.8, secondary: 0xc4c8cc },  // secondary = retro-reflective strips
  plateCarrier: { cloth: true, roughness: 0.88, secondary: 0x3a3a30 },
  backpack: { cloth: true, roughness: 0.85, secondary: 0x2a2a2a },
  toolBelt: { cloth: true, roughness: 0.7, secondary: 0x3a2a1c },
};

// ------------------------------------------------------------------------------------------------ skin shader look
export const HORDE_LOOK = {
  bloodColor: 0x7a1410,     // fresh blood albedo (wet); darker than ~0x70 crushes to black under ACES away from the flashlight
  oldBloodColor: 0x561810,  // dried / clotted blood
  goreColor: 0x5a0e08,      // wound cores, stumps
  decayColor: 0x4c5634,     // rot patches (green-brown)
  bruiseColor: 0x5e3d5c,    // livor mortis / bruising (purple)
  veinColor: 0x2c2440,      // visible veins (dark blue-purple)
  lipColor: 0x4a2a2c,       // rotted lips and the skin around the mouth
  socketColor: 0x2a1a1e,    // darkened skin around the eyes
  sssColor: 0x9a4436,       // subsurface warmth added at the light terminator
  sssWrap: 0.5,             // wrap-lighting width (0 = none, 1 = half the sphere)
  sssStrength: 0.3,         // strength of the wrap term on skin
  skinRoughness: 0.58,      // dry skin
  wetRoughness: 0.16,       // fresh blood, wet rot, gums, eyes
  clothRoughness: 0.92,
  shoeRoughness: 0.62,
  grimeColor: 0x3a3024,     // dirt on cloth (more towards the feet and with decay)
  shoeTint: 0x2a2420,       // shoes / boots (uniform)
  eyeCloud: 0x9a9480,       // milky dead eye albedo
  plain: [0xcfbf98, 0x6e1610, 0x5a2022, 0x0c0606], // plain palette stops at 0 (teeth/bone), 0.35 (raw meat), 0.6 (gums), 0.95 (cavity)
  skinDetail: 2,            // skin detail uv multiplier (integer keeps seams invisible); 1 tile = BODY_BUILD.tile metres
  clothDetail: 4,           // cloth weave uv multiplier (integer)
  skinNormal: 0.9,          // skin detail normal strength
  clothNormal: 0.9,         // cloth detail normal strength
  woundDepth: 0.35,         // wound crater depth as a fraction of the wound radius
  tearBase: 0.12,           // cloth tear amount at decay 0 ...
  tearDecay: 0.5,           // ... plus this times decay
  baldness: [0.0, 0.7],     // per-instance hair loss range (seeded)
};

// ------------------------------------------------------------------------------------------------ body build
export const BODY_BUILD = {
  tile: 0.25,        // metres per detail-texture tile (uv unit)
  waistY: 0.99,      // shirt / trousers border height (bind pose, 1.78 m body)
  collarY: 1.475,    // collar height at the back (drops ~5 cm at the front)
  sleeve: 0.4,       // sleeve length from the shoulder joint (m along the arm; elbow at 0.30, wrist at 0.56)
  trouserHem: 0.12,  // trouser cuff height
  offset: { shirt: 0.006, sleeve: 0.005, trousers: 0.007, hemFlare: 0.005, cuff: 0.003 }, // cloth thickness over skin (m)
  lod: [
    { // LOD0 (~4,500 triangles)
      torsoN: 20, torsoY: [0.865, 0.905, 0.945, 0.985, 1.03, 1.075, 1.12, 1.165, 1.21, 1.255, 1.3, 1.33, 1.36], fan: [12, 24, 36, 48, 60], neckY: [1.478, 1.5],
      bridgeZ: [0.045, -0.005, -0.055], legY: [0.8, 0.72, 0.645, 0.58, 0.54, 0.505, 0.47, 0.42, 0.35, 0.27, 0.2, 0.14, 0.105], legRelax: 3, legCap: 2,
      shoeN: 10, shoeRings: 5, shoeCap: 2,
      armN: 10, armUpper: 6, armFore: 5, handN: 14, handRings: 6, handCap: 2, thumb: true, thumbN: 6, thumbRings: 4,
      headCols: 30, headFront: 0.5, headSeamY: 1.52, headRows: [146, 137, 128, 120, 114, 108, 102, 97, 92, 87, 83, 79, 75, 71, 66, 59, 51, 42, 32, 21, 10],
      mouth: true, mouthAlpha: 120, mouthCols: 3, bagRings: 2, teeth: 8, eyeN: 8,
    },
    { // LOD1 (~1,200 triangles)
      torsoN: 12, torsoY: [0.865, 0.95, 1.06, 1.18, 1.29, 1.36], fan: [28, 52], neckY: [1.49],
      bridgeZ: [-0.005], legY: [0.78, 0.62, 0.51, 0.4, 0.24, 0.1], legRelax: 2, legCap: 1,
      shoeN: 6, shoeRings: 3, shoeCap: 1,
      armN: 6, armUpper: 3, armFore: 3, handN: 6, handRings: 3, handCap: 1, thumb: false,
      headCols: 12, headFront: 0.7, headSeamY: 1.52, headRows: [140, 120, 100, 82, 64, 42, 20],
      mouth: false, eyeN: 5,
    },
  ],
};
