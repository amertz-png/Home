// Gun model tunables for Breach Night (pure data: no three.js, no DOM). Read by zombies/weapon/models.js.
//
// Coordinate frame of every gun ("gun space", metres): +X right, +Y up, barrel along -Z (the controller target-ray
// convention). The origin is the top of the pistol grip where the web of the hand sits; the bore runs at y = bore.
// Recipes in models.js think in side-profile coordinates u = -z (metres forward of the origin) and v = y.
//
// GUN_COMMON      look shared by all guns (edge crease, overclock tier finishes, heat colour, idle glow level)
// PART_MOTION     how each named moving part responds to applyPartState(): the state key it reads, a translation per
//                 unit (t, gun-space metres) and/or a rotation per unit (axis + ang radians), optional `follow`
//                 (take the larger of two state keys) and `lock` (value held while state.slideLocked)
// GUN_MODELS[id]  per weapon: bore height, colours, a few main dimensions the recipe reads, anchors, motion overrides,
//                 spare (which part the reload hand carries), spareSeat (the part the seated spare rides, default the
//                 spare part's parent), glow colour of the energy elements, glbLength (optional glTF fit length).
//
// Anchors: [x, y, z] gun space, optional rot [x, y, z] (radians, XYZ Euler) and part (the moving part the anchor rides
// on). null = the gun has no such point. Every gun has every key so callers can test for null.

export const GUN_COMMON = {
  crease: 38,               // degrees: faces meeting at a sharper angle keep a hard edge (bevels catch a highlight line)
  edgeWear: { metal: 0.6, steel: 0.6, brass: 0.62, poly: 0.55, grip: 0.4, wood: 0, glow: 0 },   // wear on chamfers/bevels per material
  flatWear: 0.5,            // tiny raw boxes (serrations, teeth): constant wear level x edgeWear
  bareWear: { metal: 1, steel: 1, brass: 1, poly: 0, grip: 0, wood: 0 },   // 1 = worn areas show the bare material, not the tint
  triScale: { metal: 30, steel: 26, poly: 26, grip: 20, wood: 11, brass: 30 },   // triplanar repeats per metre on the guns
  albedoMax: { metal: 0.056, steel: 0.07 },   // linear albedo ceiling for the metal texture (flattens its baked wear blotches)
  flatten: { metal: [0.5, 0.85, 0.9, 0.92], steel: [0.36, 0.7, 0.95, 0.85], poly: [0.62, 0.4, 0, 0] },   // [roughness, amount, metalness, amount]: evens out the texture's wear spots (edge wear kept)
  glowIdle: 0.16,           // energy elements at state.glow 0: dim coloured glass, not black
  glowGain: 1.05,           // energy elements at full glow (toneMapped false: 1 = full colour)
  heatColor: [1.0, 0.22, 0.03], heatGain: 2.2,          // barrel glow: colour * (uHeat * vertexHeat)^2 * gain ...
  heatWhite: [1.0, 0.62, 0.22], heatWhiteGain: 2.0,     // ... plus a yellow-white core at the top of the range
  triSamples: 3,            // triplanar samples on the held guns (1 on the low quality tier via setGunQuality)
  // Overclock tiers. finish: heat-treated colour on metallic surfaces (mixed by noise between finA and finB);
  // etch: emissive circuitry etched into every surface, pulsing along the barrel; glowTint: energy elements recoloured.
  tiers: [
    null,
    { finish: 0.85, finA: [0.32, 0.20, 0.08], finB: [0.10, 0.16, 0.42], etch: 0.45, etchColor: [1.0, 0.55, 0.12], pulse: 3.0, etchScale: 330, glowTint: 0xffa040, glowTintMix: 0.7 },
    { finish: 0.9, finA: [0.10, 0.05, 0.16], finB: [0.28, 0.06, 0.24], etch: 0.9, etchColor: [1.0, 0.18, 0.78], pulse: 5.0, etchScale: 360, glowTint: 0xff4fd8, glowTintMix: 0.8 },
  ],
  displayRough: { metal: 0.85, steel: 0.6, poly: 1.0, grip: 1.15, wood: 0.95, brass: 0.6, glow: 1.0 },
  displayMetal: { metal: 0.9, steel: 0.95, poly: 0, grip: 0, wood: 0, brass: 1, glow: 0 },
  displayColor: { metal: 0x3d4043, steel: 0x464d59, brass: 0xd0aa58, wood: 0x6a3f22 },  // base albedo of each texture set: the baked display gun multiplies the piece colour by it
  // cheap wall-rack LOD (quality.rackDetail 0): the same recipes rebuilt with no bevels, 1 curve segment per rounded corner,
  // lathes / tubes at a fraction of their radial segments (lathe profiles thinned to latheProfile points), and pieces smaller
  // than minSize (rboxMin for raw boxes: pins, screws, serrations, sight dots) left out. Target <= ~600 triangles per gun (the full display model is ~2-4k).
  displayLod: { minSize: 0.024, rboxMin: 0.04, latheSeg: 0.3, latheMin: 5, latheProfile: 6, outlinePts: 12, tubeN: 0.3, tubeSeg: 4 },
  rackSway: [0.8, 0.12],    // wall-rack guns sway about their vertical axis: rad/s of the sine, amplitude in radians
};

export const PART_MOTION = {
  slide:    { key: 'slide', t: [0, 0, 0.030], lock: 1 },                 // pistol slide: 1 = fully back
  charge:   { key: 'slide', t: [0, 0, 0.060] },                          // rifle charging handle (state.slide = the pull)
  bolt:     { key: 'bolt', follow: 'slide', t: [0, 0, 0.060], lock: 1 },  // bolt carrier; follows the charging handle
  mag:      { key: 'mag', t: [0, -0.14, 0] },                            // 1 = clear of the magwell
  trigger:  { key: 'trigger', axis: [1, 0, 0], ang: -0.30 },
  hammer:   { key: 'hammer', axis: [1, 0, 0], ang: 0.62 },               // 1 = cocked
  selector: { key: 'selector', axis: [1, 0, 0], ang: -0.75 },            // per step (0 safe, 1 semi, 2 auto)
  port:     { key: 'portCover', axis: [0, 0, 1], ang: -1.9 },            // ejection-port cover, 1 = open
  crane:    { key: 'cylinderOpen', axis: [0, 0, 1], ang: 1.6 },          // swing-out crane (cylinder goes to the left)
  cylinder: { key: 'cylinderSpin', axis: [0, 0, 1], ang: 1 },            // radians
  pump:     { key: 'pump', t: [0, 0, 0.085] },
  barrels:  { key: 'breakOpen', axis: [1, 0, 0], ang: -0.62 },           // break action, muzzles drop
  latch:    { key: 'breakOpen', axis: [0, 1, 0], ang: -0.5 },            // top lever swings right
  spin:     { key: 'spin', axis: [0, 0, 1], ang: 1 },                    // radians
  cell:     { key: 'cell', t: [0, -0.10, 0] },
  vent:     { key: 'vent', axis: [0, 0, 1], ang: 0.9 },
  vent2:    { key: 'vent', axis: [0, 0, 1], ang: -0.9 },
  trip:     { key: 'slide', t: [0, 0, 0.012] },                          // nailer contact trip
  limbL:    { key: 'bolt', axis: [0, 1, 0], ang: -0.30 },                // crossbow: state.bolt 0 = drawn, 1 = released
  limbR:    { key: 'bolt', axis: [0, 1, 0], ang: 0.30 },
  string:   { key: 'bolt', t: [0, 0, -0.165] },
  emitter:  { key: 'charge', t: [0, 0, -0.006] },
};

const BLK = 0x1e1f22, GRP = 0x232427, STEEL = 0xffffff, DARK = 0x8c8c8c;

export const GUN_MODELS = {
  pistol: {
    bore: 0.031, colors: { slide: [0.95, 0.95, 1.0], frame: BLK, grip: GRP, tritium: 0x7dff8a },
    dims: { slideLen: 0.19 },
    spare: 'mag', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.031, -0.131], eject: [0.013, 0.040, -0.022], gripMain: { pos: [0, -0.050, 0.036], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [-0.018, -0.062, 0.038], rot: [-0.30, 0, 0] }, magwell: [0, -0.104, 0.052],
      slideGrab: { pos: [0, 0.032, 0.046], part: 'slide' }, boltGrab: null, stockEnd: null,
      sightRear: [0, 0.0512, 0.050], sightFront: [0, 0.0525, -0.114], lightMount: [0, -0.002, -0.096], bladeBase: null, bladeTip: null,
    },
    motion: { mag: { t: [0, -0.13, 0.039] }, hammer: { follow: 'slide' } },
  },
  revolver: {
    bore: 0.042, colors: { steel: [7.6, 6.6, 5.0], wood: 0xffffff, sight: 0xd0361c },
    dims: { barrelEnd: 0.209, cylAxis: 0.0285 },
    spare: 'spare', spareSeat: 'cylinder', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.042, -0.210], eject: [-0.03, 0.03, -0.03], gripMain: { pos: [0, -0.045, 0.040], rot: [-0.34, 0, 0] },
      gripSupport: { pos: [-0.02, -0.058, 0.044], rot: [-0.34, 0, 0] }, magwell: [0, 0.0285, 0.0],
      slideGrab: null, boltGrab: { pos: [0, 0.062, 0.042], part: 'hammer' }, stockEnd: null,
      sightRear: [0, 0.0635, 0.002], sightFront: [0, 0.0705, -0.198], lightMount: [0, 0.019, -0.15], bladeBase: null, bladeTip: null,
    },
    motion: { hammer: { follow: 'trigger' } },
  },
  sawed: {
    bore: 0.036, colors: { receiver: 0xd9d4cc, wood: 0xffffff, hull: 0x9a2418 },
    dims: { barrelEnd: 0.33 },
    spare: 'spare', spareSeat: 'barrels', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.036, -0.332], eject: [0, 0.04, -0.06], gripMain: { pos: [0, -0.046, 0.042], rot: [-0.42, 0, 0] },
      gripSupport: { pos: [0, 0.012, -0.135], part: 'barrels' }, magwell: [0, 0.036, -0.064],
      slideGrab: null, boltGrab: { pos: [0, 0.060, 0.010], part: 'latch' }, stockEnd: null,
      sightRear: [0, 0.060, 0.0], sightFront: [0, 0.0535, -0.32], lightMount: [0, 0.006, -0.20], bladeBase: null, bladeTip: null,
    },
    motion: {},
  },
  smg: {
    bore: 0.036, colors: { metal: 0x5c5f64, poly: BLK, grip: GRP, mag: 0x45474b },
    dims: { stockEnd: 0.33 },
    spare: 'mag', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.036, -0.270], eject: [0.019, 0.040, -0.035], gripMain: { pos: [0, -0.048, 0.034], rot: [-0.28, 0, 0] },
      gripSupport: { pos: [0, 0.018, -0.150], rot: [0, 0, 0] }, magwell: [0, -0.024, -0.072],
      slideGrab: null, boltGrab: { pos: [-0.030, 0.058, -0.210], part: 'charge' }, stockEnd: [0, 0.028, 0.330],
      sightRear: [0, 0.074, 0.092], sightFront: [0, 0.071, -0.222], lightMount: [0.026, 0.034, -0.16], bladeBase: null, bladeTip: null,
    },
    motion: { mag: { t: [0, -0.13, -0.022] }, charge: { t: [0, 0, 0.085] }, bolt: { t: [0, 0, 0.05] } },
  },
  nailer: {
    bore: 0.034, colors: { body: 0xd8a414, cap: BLK, grip: 0x2a2b2e, channel: [2.0, 2.0, 2.1], nails: [5.0, 4.6, 4.0] },
    dims: {},
    spare: 'mag', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.030, -0.202], eject: null, gripMain: { pos: [0, -0.050, 0.038], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [-0.034, 0.040, -0.040] }, magwell: [0, -0.140, -0.085],
      slideGrab: null, boltGrab: null, stockEnd: null,
      sightRear: [0, 0.078, 0.02], sightFront: [0, 0.060, -0.150], lightMount: [0, 0.070, -0.08], bladeBase: null, bladeTip: null,
    },
    motion: { mag: { t: [0, -0.10, -0.050] } },
  },
  pump: {
    bore: 0.044, colors: { receiver: 0xffffff, wood: 0xffffff, pad: 0x1a1a1a, hull: 0x9a2418 },
    dims: { barrelEnd: 0.62, stockEnd: 0.40 },
    spare: 'spare', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.044, -0.622], eject: [0.018, 0.046, -0.050], gripMain: { pos: [0, -0.040, 0.040], rot: [-0.55, 0, 0] },
      gripSupport: { pos: [0, 0.012, -0.300], part: 'pump' }, magwell: [0, 0.004, -0.060],
      slideGrab: null, boltGrab: { pos: [0, 0.012, -0.300], part: 'pump' }, stockEnd: [0, -0.02, 0.405],
      sightRear: [0, 0.064, 0.0], sightFront: [0, 0.0645, -0.612], lightMount: [0, 0.018, -0.50], bladeBase: null, bladeTip: null,
    },
    motion: { bolt: { key: 'pump', follow: null, t: [0, 0, 0.085] } },
  },
  dmr: {
    bore: 0.034, colors: { receiver: [2.6, 2.2, 1.6], furniture: 0x9b8a66, grip: 0x8f7f5d, mag: 0x3c3d40, lens: 0x0c1a2c },
    dims: { barrelEnd: 0.665, stockEnd: 0.34 },
    spare: 'mag', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.034, -0.668], eject: [0.019, 0.038, -0.035], gripMain: { pos: [0, -0.046, 0.030], rot: [-0.40, 0, 0] },
      gripSupport: { pos: [0, 0.010, -0.250] }, magwell: [0, -0.030, -0.052],
      slideGrab: null, boltGrab: { pos: [0, 0.052, 0.090], part: 'charge' }, stockEnd: [0, 0.010, 0.345],
      sightRear: [0, 0.092, 0.09], sightFront: [0, 0.092, -0.238], lightMount: [0.026, 0.034, -0.36], bladeBase: null, bladeTip: null,
    },
    motion: {},
  },
  ar: {
    bore: 0.034, colors: { receiver: [1.7, 1.7, 1.8], furniture: BLK, grip: GRP, mag: 0x8a7a58, dot: 0xff2a1a, lens: 0x0c1a2c },
    dims: { barrelEnd: 0.53, stockEnd: 0.30 },
    spare: 'mag', glow: 0xff2a1a,
    anchors: {
      muzzle: [0, 0.034, -0.532], eject: [0.019, 0.038, -0.035], gripMain: { pos: [0, -0.046, 0.030], rot: [-0.40, 0, 0] },
      gripSupport: { pos: [0, 0.008, -0.230] }, magwell: [0, -0.030, -0.052],
      slideGrab: null, boltGrab: { pos: [0, 0.052, 0.090], part: 'charge' }, stockEnd: [0, 0.006, 0.305],
      sightRear: [0, 0.072, 0.016], sightFront: [0, 0.072, -0.046], lightMount: [0.028, 0.034, -0.27], bladeBase: null, bladeTip: null,
    },
    motion: {},
  },
  lmg: {
    bore: 0.034, colors: { body: 0x4b5038, metal: 0xffffff, box: 0x4a5139, grip: GRP, poly: BLK },
    dims: { barrelEnd: 0.50 },
    spare: 'mag', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.034, -0.505], eject: [0.05, 0.0, -0.02], gripMain: { pos: [0, -0.050, 0.038], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.060, -0.180], rot: [0.12, 0, 0] }, magwell: [-0.045, -0.035, -0.010],
      slideGrab: null, boltGrab: { pos: [0, 0.108, -0.04] }, stockEnd: null,
      sightRear: [0, 0.112, 0.03], sightFront: [0, 0.088, -0.47], lightMount: [0.06, 0.034, -0.20], bladeBase: null, bladeTip: null,
    },
    motion: { mag: { t: [-0.02, -0.14, 0] } },
  },
  gl: {
    bore: 0.052, colors: { frame: 0x3c3f36, metal: 0xffffff, poly: 0x4b5038, grip: GRP, round: 0x6d6a3a },
    dims: { barrelEnd: 0.40, cylAxis: 0.014 },
    spare: 'spare', spareSeat: 'cylinder', glow: 0x7dff8a,
    anchors: {
      muzzle: [0, 0.052, -0.402], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.050, -0.280], rot: [0.1, 0, 0] }, magwell: [0, 0.014, -0.005],
      slideGrab: null, boltGrab: null, stockEnd: [0, 0.02, 0.325],
      sightRear: [0, 0.112, -0.02], sightFront: [0, 0.098, -0.37], lightMount: [0.035, 0.052, -0.30], bladeBase: null, bladeTip: null,
    },
    motion: { crane: { ang: -1.45 } },
  },
  xbow: {
    bore: 0.050, colors: { stock: BLK, grip: GRP, rail: 0x7a7e85, limb: 0x2c2f33, cam: 0xffffff, string: 0x2a2622, vane: 0xe0601c, tip: 0xd0661e },
    dims: { railEnd: 0.42 },
    spare: 'mag', glow: 0xff3020,
    anchors: {
      muzzle: [0, 0.050, -0.46], eject: null, gripMain: { pos: [0, -0.048, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, 0.018, -0.230] }, magwell: [0, 0.052, -0.30],
      slideGrab: null, boltGrab: { pos: [0, 0.052, -0.13], part: 'string' }, stockEnd: [0, 0.01, 0.33],
      sightRear: [0, 0.098, 0.02], sightFront: [0, 0.098, -0.06], lightMount: [0, 0.018, -0.36], bladeBase: null, bladeTip: null,
    },
    motion: { mag: { t: [0, 0, -0.40] } },
  },
  flame: {
    bore: 0.040, colors: { body: 0x55585e, tank: 0x8e2a1c, shield: 0xffffff, grip: GRP, poly: BLK, gauge: 0xe8e4d8 },
    dims: { nozzleEnd: 0.58 },
    spare: 'mag', glow: 0x58a8ff,
    anchors: {
      muzzle: [0, 0.040, -0.585], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.058, -0.300], rot: [0.12, 0, 0] }, magwell: [0, -0.04, -0.06],
      slideGrab: null, boltGrab: null, stockEnd: null,
      sightRear: [0, 0.080, 0.0], sightFront: [0, 0.070, -0.30], lightMount: [0.03, 0.040, -0.22], bladeBase: null, bladeTip: null,
    },
    motion: { mag: { t: [0, -0.12, 0] } },
  },
  machete: {
    bore: 0, colors: { blade: [3.0, 2.8, 2.4], handle: 0x2a2b2e, rivet: 0xffffff },
    dims: { bladeLen: 0.46 },
    spare: null, glow: 0x7dff8a,
    anchors: {
      muzzle: null, eject: null, gripMain: { pos: [0, 0, 0.010] }, gripSupport: null, magwell: null,
      slideGrab: null, boltGrab: null, stockEnd: null, sightRear: null, sightFront: null, lightMount: null,
      bladeBase: [0, 0.002, -0.085], bladeTip: [0, 0.006, -0.545],
    },
    motion: {},
  },
  katana: {
    bore: 0, colors: { hilt: 0x2c2f35, metal: 0xffffff, wrap: 0x1b1c1f, coil: 0xffffff },
    dims: { bladeLen: 0.78 },
    spare: null, glow: 0x66e0ff,
    anchors: {
      muzzle: null, eject: null, gripMain: { pos: [0, 0, 0.010] }, gripSupport: { pos: [0, 0, 0.105] }, magwell: null,
      slideGrab: null, boltGrab: null, stockEnd: null, sightRear: null, sightFront: null, lightMount: null,
      bladeBase: [0, 0, -0.100], bladeTip: [0, 0, -0.880],
    },
    motion: {},
  },
  plasma: {
    bore: 0.044, colors: { shell: 0x3d4148, panel: 0x9aa0a4, metal: 0xffffff, coil: 0xd07a3a, grip: GRP, hazard: 0xd8a414 },
    dims: { barrelEnd: 0.42 },
    spare: 'cell', glow: 0x5dff9a,
    anchors: {
      muzzle: [0, 0.044, -0.425], eject: [0.03, 0.05, -0.04], gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.002, -0.230] }, magwell: [0, -0.012, -0.075],
      slideGrab: null, boltGrab: null, stockEnd: [0, 0.03, 0.235],
      sightRear: [0, 0.104, 0.06], sightFront: [0, 0.104, -0.10], lightMount: [0.032, 0.044, -0.25], bladeBase: null, bladeTip: null,
    },
    motion: { cell: { t: [0, -0.11, 0.0] }, vent: { axis: [0, 0, 1], ang: 1.0 }, vent2: { axis: [0, 0, 1], ang: -1.0 } },
  },
  lance: {
    bore: 0.040, colors: { shell: 0x4c5258, dark: 0x25282d, metal: 0xffffff, coil: 0xc07038, grip: GRP },
    dims: { barrelEnd: 0.66 },
    spare: 'cell', glow: 0xff4fd8,
    anchors: {
      muzzle: [0, 0.040, -0.665], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, 0.006, -0.270] }, magwell: [0, -0.012, 0.150],
      slideGrab: null, boltGrab: null, stockEnd: [0, 0.03, 0.36],
      sightRear: [0, 0.094, 0.05], sightFront: [0, 0.094, -0.12], lightMount: [0.032, 0.040, -0.40], bladeBase: null, bladeTip: null,
    },
    motion: { cell: { t: [0, -0.10, 0.02] } },
  },
  arc: {
    bore: 0.042, colors: { shell: 0x3a3f4a, metal: 0xffffff, coil: 0xc8743a, ceramic: 0xe6e2d6, grip: GRP, hazard: 0xd8a414 },
    dims: { barrelEnd: 0.50 },
    spare: 'cell', glow: 0x7fd4ff,
    anchors: {
      muzzle: [0, 0.042, -0.505], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.004, -0.180] }, magwell: [0, -0.014, -0.072],
      slideGrab: null, boltGrab: null, stockEnd: null,
      sightRear: [0, 0.116, 0.04], sightFront: [0, 0.10, -0.14], lightMount: [0.04, 0.042, -0.18], bladeBase: null, bladeTip: null,
    },
    motion: { vent: { t: [0, 0, -0.010], ang: 0 } },
  },
  cryo: {
    bore: 0.040, colors: { shell: 0x6b7176, dark: 0x2c3036, metal: 0xffffff, grip: GRP, hose: 0x1d2a33, frost: 0x9fe6ff },
    dims: { nozzleEnd: 0.40 },
    spare: 'cell', glow: 0x8fe9ff,
    anchors: {
      muzzle: [0, 0.040, -0.405], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.056, -0.200], rot: [0.12, 0, 0] }, magwell: [0, 0.104, 0.10],
      slideGrab: null, boltGrab: null, stockEnd: null,
      sightRear: [0, 0.150, 0.05], sightFront: [0, 0.150, -0.08], lightMount: [0.04, 0.040, -0.24], bladeBase: null, bladeTip: null,
    },
    motion: { cell: { t: [0, 0.07, 0.0] }, vent: { axis: [1, 0, 0], ang: 0.7 } },
  },
  rail: {
    bore: 0.040, colors: { shell: 0x1e3350, dark: 0x22252a, metal: 0xffffff, coil: 0xc8743a, grip: GRP, lens: 0x0c1a2c },
    dims: { barrelEnd: 0.73, stockEnd: 0.36 },
    spare: 'cell', glow: 0x4fc3ff,
    anchors: {
      muzzle: [0, 0.040, -0.735], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.004, -0.300] }, magwell: [0, -0.012, -0.080],
      slideGrab: null, boltGrab: null, stockEnd: [0, 0.02, 0.365],
      sightRear: [0, 0.112, 0.06], sightFront: [0, 0.112, -0.20], lightMount: [0.03, 0.040, -0.45], bladeBase: null, bladeTip: null,
    },
    motion: {},
  },
  disc: {
    bore: 0.044, colors: { shell: 0x5a4632, dark: 0x2a2b2f, metal: 0xffffff, blade: 0xffffff, grip: GRP, hazard: 0xd8a414 },
    dims: { discR: 0.072 },
    spare: 'cell', glow: 0xffb13a,
    anchors: {
      muzzle: [0, 0.044, -0.345], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [-0.112, 0.050, -0.205], rot: [0, 0, 1.4] }, magwell: [0, -0.012, -0.065],
      slideGrab: null, boltGrab: null, stockEnd: null,
      sightRear: [0, 0.092, 0.03], sightFront: [0, 0.092, -0.12], lightMount: [0.075, 0.044, -0.20], bladeBase: null, bladeTip: null,
    },
    motion: {},
  },
  orb: {
    bore: 0.050, colors: { shell: 0x2a2333, dark: 0x1f2024, metal: 0xffffff, coil: 0xc8743a, grip: GRP, hazard: 0xd8a414 },
    dims: { coreR: 0.032 },
    spare: 'cell', glow: 0xb06bff,
    anchors: {
      muzzle: [0, 0.050, -0.420], eject: null, gripMain: { pos: [0, -0.050, 0.034], rot: [-0.30, 0, 0] },
      gripSupport: { pos: [0, -0.056, -0.165], rot: [0.12, 0, 0] }, magwell: [0, -0.012, 0.090],
      slideGrab: null, boltGrab: null, stockEnd: [0, 0.03, 0.30],
      sightRear: [0, 0.128, 0.04], sightFront: [0, 0.128, -0.10], lightMount: [0.05, 0.050, -0.10], bladeBase: null, bladeTip: null,
    },
    motion: { cell: { t: [0, -0.10, 0.02] } },
  },
};

export { BLK, GRP, STEEL, DARK };
