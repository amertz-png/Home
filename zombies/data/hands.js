// Player hands + arms tunables for Breach Night (pure data: no three.js, no DOM). Read by zombies/player/hands.js.
//
// HAND SPACE (canonical RIGHT hand, metres): origin at the wrist centre, fingers along -Z, back of the hand +Y, pinky side
// +X (so the thumb is on -X). The left hand is the exact mirror (x -> -x) of the right hand: every pose and fit below is
// authored for the right hand and mirrored for the left at run time.
//
// ANCHOR SPACE (what a pose's `fit` is relative to): the anchor's own frame. For gun anchors (data/gunModels.js) that is
// gun space: +X right, +Y up (along the pistol handle once the anchor's rake is applied), barrel along -Z. With no anchor
// attached, the hand uses the CONTROLLER pseudo-anchor = controller grip space rotated -90 deg about X, so its +Y runs up
// the controller handle toward the thumb and -Z points forward (see CONTROLLER below).
//
// A fit is { p: wrist position in anchor space, x: hand +X (pinky side) in anchor space, y: hand +Y (back of hand) in
// anchor space }. x and y need not be unit length or exactly perpendicular (y is re-orthogonalised against x).
//
// POSE PARAMETERS (degrees): f = four fingers [index, middle, ring, pinky], each [curl at the knuckle, curl at the middle
// joint, curl at the end joint, splay away from the middle finger]; t = thumb [flex across the palm, spread away from the
// palm (negative = tucked against the side of the index), roll about its own axis, curl at its middle joint, curl at its
// end joint]; cup = palm arch (ring + pinky side folds toward the palm). Positive curl closes the hand.

// Bind-pose skeleton of the gloved right hand (metres, hand space). Fingers in bind pose point straight down -Z.
export const HAND_SHAPE = {
  scale: 1.0,                    // overall glove size (1 = large adult male hand in a glove, ~20 cm wrist to middle tip)
  fingers: [                     // knuckle (MCP) joint, phalanx lengths [proximal, middle, distal], half width at the base and at the tip
    { mcp: [-0.0300, 0.0010, -0.0890], len: [0.0400, 0.0245, 0.0205], w0: 0.0122, w1: 0.0099, yaw: 2 },   // index
    { mcp: [-0.0085, 0.0020, -0.0935], len: [0.0440, 0.0275, 0.0215], w0: 0.0126, w1: 0.0102, yaw: 0 },   // middle
    { mcp: [0.0125, 0.0005, -0.0895], len: [0.0410, 0.0260, 0.0210], w0: 0.0119, w1: 0.0097, yaw: -2 },   // ring
    { mcp: [0.0315, -0.0030, -0.0800], len: [0.0330, 0.0195, 0.0190], w0: 0.0106, w1: 0.0088, yaw: -5 },  // pinky
  ],
  thick: 0.88,                   // finger height / width (fingers are a little flatter than they are wide)
  thumb: {
    cmc: [-0.0225, -0.0100, -0.0180],   // base joint of the thumb metacarpal (inside the thenar pad)
    dir: [-0.48, -0.42, -0.77],          // bind direction of the thumb (out, down toward the palm, forward)
    nail: [-0.55, 0.80, -0.10],          // which way the thumbnail faces in bind pose (re-orthogonalised)
    len: [0.0460, 0.0320, 0.0270],       // metacarpal, proximal, distal
    w0: 0.0140, w1: 0.0110,
    thenar: [0.45, 0.9],                 // extra width / palm-side depth of the thenar pad at the thumb's base
  },
  cupPivot: [0.006, 0.0, -0.010],        // the palm arch bone pivots here (ring + pinky metacarpals)
  palm: [                                // palm loft: z (along -Z), centre x, half width, back-of-hand height, palm-side depth
    [0.004, 0.000, 0.0305, 0.0150, 0.0140],
    [-0.015, -0.001, 0.0360, 0.0160, 0.0165],
    [-0.035, -0.001, 0.0415, 0.0160, 0.0175],
    [-0.055, 0.000, 0.0440, 0.0155, 0.0170],
    [-0.072, 0.001, 0.0445, 0.0145, 0.0150],
    [-0.084, 0.000, 0.0425, 0.0130, 0.0125],
  ],
  cuff: { len: 0.060, w: 0.0335, h: 0.0300, flare: 1.10, strapZ: [0.016, 0.040], strapLift: 0.0022 }, // glove cuff toward the elbow (+Z)
  knuckleGuard: { y: 0.0150, z: -0.0815, depth: 0.0115, height: 0.0050, bump: 0.0022 },   // moulded guard over the knuckles
  fingerGuard: 0.0016,           // raised pad on the back of every proximal phalanx (metres)
  seam: 0.00055,                 // depth of the stitched seams along the finger sides and palm edge (normal detail)
  crease: 0.16,                  // palm-side crease at every finger joint (fraction of the pad depth)
  segments: { high: 16, low: 12, min: 8 },          // radial segments of the finger / palm sections per detail (quality.handDetail)
  step: { high: 0.0042, low: 0.0060, min: 0.0090 }, // metres between rings along a finger
};

// Two-tone tactical glove: vertex colours multiply the glove leather texture (materials.glove(tint)).
export const HAND_LOOK = {
  gloveTint: 0x8a7a62,           // base leather tint (the palm leather shows this almost as-is)
  palm: [1.0, 0.97, 0.92],       // palm and finger pads: coyote synthetic leather (linear multipliers of the tint)
  back: [0.17, 0.18, 0.15],      // back of the hand: dark olive-grey stretch fabric
  guard: [0.07, 0.07, 0.07],     // knuckle and finger guards: black moulded rubber
  cuff: [0.13, 0.13, 0.12],      // cuff and strap: black neoprene
  seamDark: 0.5,                 // stitched seams are this much darker
  wear: { roughness: 0.62, strength: 0.55, breakup: 0.9 },  // scuffing on knuckles, fingertips, palm edge (lighter, smoother)
  triScale: 26,                  // leather texture repeats per metre (triplanar, bind space)
  sleeveTint: 0x3c4236,          // jacket sleeves: dark olive cloth
  sleeveTriScale: 16,
};

// Arm geometry + body estimate from the head pose (metres / degrees / per-second rates).
export const ARMS = {
  upperLen: 0.300,               // shoulder to elbow
  foreLen: 0.265,                // elbow to wrist
  headPivot: [0, -0.095, 0.085], // top of the neck in head space (below and behind the eyes)
  neckLen: 0.115,                // top of the neck down to the base (world down)
  shoulderHalf: 0.185,           // half the shoulder width
  shoulderDrop: 0.035,           // shoulders sit this far below the neck base
  shoulderBack: 0.015,           // ... and this far behind it
  shrug: 0.12,                   // shoulder rises by this fraction of how far the hand is above it (max 0.04 m)
  torsoTwist: 35,                // the head can turn this far from the torso before the torso follows
  torsoRate: 3.0,                // torso yaw smoothing (1/s, exponential)
  handsYaw: 0.35,                // share of the torso yaw taken from the hands' average direction (when they are in front)
  pole: { down: 1.0, out: 0.55, back: 0.30, raiseOut: 1.1,   // elbow pole in torso space; raiseOut adds outward bend as the hand rises above the shoulder
    ulnar: 0.45,                 // + the pinky side of the hand (the elbow sits behind the ulnar edge of the forearm)
    lowBack: 0.9,                // + backward as the hand drops below the shoulder (hands at the hips: elbows go back, not out)
    hold: [0.15, 0.45] },        // pole closer to the shoulder->hand line than this (sine): keep the previous bend instead (no flips)
  soft: 0.03,                    // IK soft-reach band (fraction of the arm length)
  overReach: [1.0, 1.12],        // hand distance / arm length: upper arm fades out over this range (the shoulder slides toward the hand)
  behind: [0.04, 0.16],          // hand this far behind the shoulder plane: upper arm fades out
  nearEye: [0.10, 0.16],         // upper arm closer than this to the eyes: fades out (never clips the near plane)
  fadeRate: 10,                  // upper-arm visibility smoothing (1/s)
  upper: { r0: 0.056, r1: 0.047, folds: 0.05 },   // sleeve radius at the shoulder / elbow, fold depth (fraction)
  fore: { r0: 0.045, r1: 0.0395, folds: 0.035, hem: 0.040 },   // forearm sleeve radius at the elbow / hem; hem = sleeve ends this far before the wrist
  segments: { high: 18, low: 12, min: 8 },        // radial segments of the sleeves per detail (quality.handDetail)
};

// How the hand finds the controller when nothing is attached. Grip space -> pseudo-anchor = Rx(-90 deg).
export const CONTROLLER = {
  fit: { p: [0.030, -0.032, 0.068], x: [0, -0.905, -0.424], y: [1, 0, 0] },  // the handle runs through the curled fingers; knuckles ~20 deg below the ray
};

// Blend rates (1/s, frame-rate independent: k = 1 - exp(-rate * dt)).
export const BLEND = {
  pose: 14,                      // finger pose toward its target
  trigger: 30,                   // trigger finger (follows the analog trigger closely)
  attach: 18,                    // wrist toward a new anchor / back to the controller
  triggerTouch: 0.04,            // trigger value above which the index finger sits on the trigger
};

// Poses (degrees, right hand). See the header for the parameter order.
export const POSES = {
  relaxed: { f: [[14, 18, 8, 3], [18, 24, 10, 0], [22, 28, 12, 3], [26, 30, 14, 7]], t: [-6, 4, 10, 10, 12], cup: 6 },
  point: { f: [[0, 2, 0, 2], [78, 95, 45, -1], [82, 98, 45, 1], [86, 98, 45, 3]], t: [45, -15, 25, 25, 25], cup: 14 },
  fist: { f: [[86, 100, 55, 0], [88, 102, 55, 0], [90, 102, 55, 0], [92, 100, 55, 2]], t: [60, -13, 30, 30, 30], cup: 16 },
  // index finger: off the trigger (straight along the frame) here; `trigger` gives the on-trigger and fully-pulled index
  pistol: { f: [[-6, 4, 2, -18], [74, 84, 34, 0], [78, 86, 36, 2], [82, 86, 36, 5]], t: [14, -18, 20, 8, 6], cup: 12,
    trigger: { on: [40, 50, 22, -12], pull: [52, 76, 34, -10] },
    fit: { p: [0.040, 0.023, 0.069], x: [0.068, -0.997, -0.025], y: [0.966, 0.072, -0.248] } },
  pistolSupport: { f: [[54, 62, 26, 0], [58, 64, 26, 0], [62, 64, 26, 2], [66, 62, 26, 4]], t: [18, -20, 20, 6, 4], cup: 10,
    fit: { p: [0.045, 0.027, 0.034], x: [0.109, -0.954, 0.28], y: [0.931, -0.001, -0.366] } },
  foreEnd: { f: [[58, 62, 30, 2], [62, 64, 30, 0], [66, 66, 30, 3], [70, 66, 30, 6]], t: [-24, 8, 10, 6, 8], cup: 12,
    fit: { p: [0.031, -0.054, 0.087], x: [-0.654, -0.294, 0.697], y: [0.044, -0.934, -0.354] } },
  vertGrip: { f: [[76, 88, 38, 0], [80, 90, 38, 0], [84, 92, 40, 2], [88, 90, 40, 5]], t: [40, -18, 26, 20, 15], cup: 14,
    fit: { p: [0.042, 0.027, 0.080], x: [0.072, -0.968, 0.24], y: [0.951, -0.006, -0.309] } },
  // spare magazine held fingers-up: index along the front edge, the body in the curled fingers, the top clear
  magPinch: { f: [[12, 10, 6, 0], [62, 70, 30, 0], [70, 76, 32, 2], [76, 78, 34, 5]], t: [41, -19, 20, 12, 10], cup: 12,
    fit: { p: [-0.019, -0.170, 0.028], x: [0, 0.119, 0.993], y: [-1, 0, 0] } },
  // overhand rack: palm over the rear of the slide / charging handle, fingers hooked down the far side
  slidePinch: { f: [[48, 72, 34, 0], [52, 74, 34, 0], [58, 76, 34, 2], [62, 74, 34, 5]], t: [45, -5, 20, 10, 20], cup: 10,
    fit: { p: [0.070, 0.052, -0.021], x: [0.239, -0.072, -0.968], y: [-0.285, 0.948, -0.141] } },
  pump: { f: [[60, 62, 30, 2], [64, 64, 30, 0], [68, 66, 30, 3], [72, 66, 30, 6]], t: [-24, 8, 10, 6, 8], cup: 12,
    fit: { p: [0.029, -0.050, 0.087], x: [-0.654, -0.294, 0.697], y: [0.044, -0.934, -0.354] } },
  blade: { f: [[78, 92, 44, 0], [82, 94, 44, 0], [86, 94, 44, 0], [90, 92, 44, 3]], t: [50, -15, 30, 30, 30], cup: 16,
    fit: { p: [0.030, -0.032, 0.068], x: [0, -0.905, -0.424], y: [1, 0, 0] } },
};
export const POSE_NAMES = Object.keys(POSES);

// Body zones for manual reloads and holsters (torso space: +x right, +y up, -z forward; relative to the neck base).
export const ZONES = {
  beltL: { at: [-0.17, -0.50, -0.03], r: 0.13 },
  beltR: { at: [0.17, -0.50, -0.03], r: 0.13 },
  chest: { at: [0.00, -0.20, -0.13], r: 0.11 },
  shoulderL: { at: [-0.16, 0.04, 0.06], r: 0.12 },   // over the shoulder (reach back past the ear)
  shoulderR: { at: [0.16, 0.04, 0.06], r: 0.12 },
};
export const ZONE_NAMES = ['beltL', 'beltR', 'chest', 'shoulderL', 'shoulderR'];

// Wall / world push-out.
export const PUSH = {
  margin: 0.012,                 // keep points this far in front of a plane (metres)
  edge: 0.03,                    // a plane reaches this far past its half extents
  depth: 0.45,                   // points deeper than this behind a plane are on its far side: ignored (doorways, the yard)
  relax: 9,                      // the correction eases back at this rate (1/s) when it is no longer needed; pushing is immediate
  iterations: 4,                 // projection passes over the planes (corners need 2)
  // held guns / blades (weapon/rig.js): the gun never slides more than maxShift off the controller. Past that, it pitches
  // about the grip (muzzle up = high ready, or down = low ready, whichever needs less) in pitchStep increments up to
  // pitchMax; the pitch is immediate and relaxes at relax. Every sample counts whatever its depth, unless the grip is more
  // than refDepth behind the plane and off its rectangle (reaching through an opening).
  maxShift: 0.11, pitchStep: 0.12, pitchMax: 1.4, refDepth: 0.12,
};

// How the hands hold and work the weapons (read by weapon/rig.js). Poses are names from POSES above.
// support: the support-hand pose per weapon id on its gripSupport anchor (default foreEnd).
export const GUN_HOLD = {
  main: 'pistol',                // gun hand on gripMain (trigger finger follows the analog trigger)
  blade: 'blade',                // blade hand: the blade sits in the hand at the controller grip
  support: { pistol: 'pistolSupport', revolver: 'pistolSupport', pump: 'pump', lmg: 'vertGrip', flame: 'vertGrip', cryo: 'vertGrip', gl: 'vertGrip', orb: 'vertGrip' },
  supportDefault: 'foreEnd',
  mag: 'magPinch',               // off hand carrying a fresh magazine / cell / shell / speedloader
  rack: 'slidePinch',            // off hand racking a slide or charging handle
  free: 'fist',                  // an empty hand closes with the analog grip (weight = grip value)
};
// Reach distances for the off hand (metres from the palm / grip point of the controller) and reload gestures.
export const REACH = {
  grab: 0.12,                    // two-hand grab: palm within this of the gun's gripSupport anchor when GRIP is squeezed
  magwell: 0.075,                // a carried magazine / round within this of the magwell anchor goes in
  slide: 0.075,                  // palm within this of slideGrab / boltGrab when GRIP is squeezed starts a rack
  rackTravel: 0.032,             // pull the slide this far back (along the gun) to lock it back / strip a round
  pumpTravel: 0.055,             // support hand slides the pump this far back to work it (and returns past pumpReturn)
  pumpReturn: 0.02,
  dipEvery: 0.35,                // one-handed fallback: seconds between rounds while the magwell is dipped in a belt pouch
  ejectUp: 0.65,                 // revolver / break action: muzzle pointing up this much (dir.y) dumps the empties
  flickRate: 7,                  // rad/s of gun rotation that flicks a cylinder / break action shut
};
