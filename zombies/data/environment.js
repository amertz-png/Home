// Environment polish for Breach Night — pure data (no three.js, no DOM). Every number the yard, the opening dressing,
// the reactive props and the ambience beds use lives here as a commented literal so the tuning page can edit it.
//   room/yard.js      reads YARD          (3D night yard behind every opening)
//   room/dressing.js  reads DRESSING      (glass, splinters, nails, loose boards, rubble, blood at the openings)
//   room/props.js     reads PROPS         (bottles, cans, boxes, lantern, swinging work light)
//   room/environment.js reads AMBIENCE + ENV_GAME (integration: ambience beds, reverb zones, work-light flicker on the
//                     room's darkness, board wear); zombie/ai.js reads TRAIL (blood trails behind crawlers) and
//                     AMBIENCE.yardSend; zombie/ai.js fogs the bodies with room/yard.js yardFogAmount (same curve as YARD)
// Quality tiers are keyed low / medium / high / ultra like data/quality.js.

// ---------------------------------------------------------------------------------------------------------------------
// Yard: the night scene behind each opening. Coordinates per opening: lat = metres along the wall (opening.right),
// depth = metres outside the wall plane (along -opening.n). Everything is visible only through the openings.
// ---------------------------------------------------------------------------------------------------------------------
export const YARD = {
  maxOpenings: 8,            // openings the yard shaders know about (fog distance, path mask); more are drawn but ignore those terms
  seed: 7919,                // base seed; each opening mixes in its own position, so a room always gets the same yard

  // ---- ground patch per opening (merged into one mesh; world-space UVs so overlapping patches are identical)
  groundDepth: 15.5,         // metres out from the wall (the portal backdrop sits at 16 m)
  groundHalfWidth: 15,       // metres either side of the opening centre
  groundOwnMargin: 0.5,      // overlapping patches: a cell is dropped where another opening's patch is this much nearer (overdraw)
  groundUv: 0.42,            // texture repeats per metre of the ground set (render/materials.js ground)
  groundY: 0.0,              // ground height (the real floor is y = 0; the depth-only floor occluder sits at -0.002)
  pathHalfExtra: 0.55,       // concrete path half width = opening half width + this
  pathDepth: 10,             // metres the concrete path runs out from the opening
  dirtTint: [0.42, 0.36, 0.28], // albedo multiplier off the path (muddy dirt instead of concrete)
  dirtRoughness: 0.97,       // roughness off the path
  puddleAmount: 0.28,        // 0..1 share of the ground that is wet (low roughness, darker): catches lamp and moon glints
  puddleRoughness: 0.3,      // roughness inside a puddle
  puddleDarken: 0.6,         // albedo loss inside a puddle (wet ground is darker)

  // ---- approach lane kept clear of props (zombies walk from ~9 m out straight to the opening)
  laneHalfExtra: 0.9,        // clear half width = opening half width + this (metres)
  laneDepth: 11.5,           // clear out to this depth (spawn depth 9 + jitter 1.5 + margin)
  propGap: 0.35,             // minimum clearance between placed props (metres)

  // ---- fog: f = 1 - exp(-(d - fogStart) * fogDensity) by horizontal distance d to the nearest opening, ramped to 1
  // between fogBack and fogFull, thinned with height (ground fog) so tree tops stand dark against the sky.
  // yard.js exports yardFogAmount(d, y) (same curve in JS): zombie/ai.js fogs the bodies with it at chest height, so a
  // walker fades in exactly like the ground it stands on (0.64 at the 9 m spawn depth).
  fogStart: 1,               // metres from the nearest opening where fog begins
  fogDensity: 0.13,          // per metre
  fogBack: 11.5,             // from here the fog ramps up to 1 ...
  fogFull: 15.5,             // ... reaching it here (blends into the portal backdrop at 16 m)
  fogHeight: [1.4, 6.5],     // fog thins between these heights (metres) ...
  fogHeightKeep: 0.5,        // ... down to this fraction
  fogSkyDark: 0.55,          // fog colour multiplier at the top of fogHeight (darker toward the sky)
  fogColor: 0x20343f,        // sRGB hex of gfx.js FOG; the shader uses it in linear space times fogGain
  fogGain: 1.6,              // same lift the portal and the horde use (gfx.js PORTAL_GAIN)
  fogLampLift: 0.25,         // fog near a street lamp is lit: this much of the lamp colour is added to the fog there
  groundEnv: 0.3,            // envMapIntensity of the ground (the PMREM is an interior: keep its reflection out of the yard)
  propsEnv: 0.45,            // envMapIntensity of the yard props and trees

  // ---- fence line (broken wooden fence across the yard, with a gap where the lane runs)
  fenceDepth: [6.2, 8.0],    // metres out (random per opening within the range)
  fenceHalfLen: 9,           // metres either side of the opening centre
  fencePostStep: 2.1,        // metres between posts
  fenceHeight: [1.55, 1.85], // board height range
  fenceBoardW: 0.13,         // board width
  fenceBoardGap: 0.035,      // gap between boards
  fenceMissing: 0.22,        // chance a board is missing
  fenceLean: 0.18,           // max lean of a board (radians)
  fenceColor: [0.20, 0.16, 0.12], // weathered wood albedo (linear-ish vertex colour)
  fenceGapExtra: 0.45,       // the fence gap in front of an opening: half width = opening half width + this

  // ---- dead trees (one instanced procedural tree)
  trees: { low: 2, medium: 4, high: 6, ultra: 7 },   // trees per opening
  treeDepth: [3.5, 13.5],    // metres out
  treeHeight: [3.6, 6.2],    // metres
  treeColor: [0.075, 0.068, 0.062], // bark albedo
  backTree: [12.2, 13.8],    // one tree straight behind the end of the lane (depth range): a dark silhouette in every view
  treeSegments: 5,           // radial segments of the branch tubes

  // ---- big silhouettes: burnt-out car on one side, dumpster on the other
  carDepth: [3.2, 7.5],      // metres out
  carSide: [2.6, 5.5],       // metres off the lane edge
  carColor: [0.085, 0.07, 0.06], // charred paint
  carRust: [0.23, 0.11, 0.05],   // rust streaks
  dumpsterDepth: [2.2, 5.5], // metres out
  dumpsterSide: [1.4, 4.0],  // metres off the lane edge
  dumpsterColor: [0.06, 0.11, 0.08], // dark green paint

  // ---- trash and debris clusters (bags, tyres, cinder blocks, barrels, pallets, planks)
  clusters: { low: 2, medium: 4, high: 6, ultra: 8 },   // clusters per opening
  clusterItems: [3, 6],      // items per cluster
  clusterDepth: [1.0, 12.0], // metres out
  clusterSide: [0.05, 2.2],  // metres off the lane edge (close: these are what you see straight through an opening)
  wallJunk: { low: 1, medium: 2, high: 3, ultra: 4 },   // small items against the outside wall either side of the opening

  // ---- flickering street light (no real light: emissive head, halo, light-cone card, fake pool in the yard shaders)
  lampDepth: [4.2, 6.0],     // metres out
  lampSide: [1.2, 2.6],      // metres off the lane edge (the arm reaches back over the lane)
  lampHeight: 4.3,           // metres to the lamp head
  lampArm: 1.3,              // arm length toward the lane
  lampColor: [1.0, 0.55, 0.22], // linear sodium orange
  lampIntensity: 7.5,        // fake light strength at the lamp (shader units)
  lampRange: 9,              // metres: fake light reaches zero here
  lampHalo: 0.9,             // halo card radius (metres)
  lampHaloGain: 0.55,        // halo brightness
  lampConeGain: 0.035,       // light-cone card brightness
  lampConeRadius: 1.5,       // cone radius at the ground (metres)
  lampConeRim: 3.0,          // rim falloff exponent: higher = thinner, softer cone edges
  lampPoolGain: 0.0,         // extra additive ground pool card (0: the shader light already makes the pool)
  flickerRate: 0.35,         // dropouts per second (average)
  flickerDepth: [0.05, 0.6], // brightness during a dropout (min, max)
  flickerLen: [0.04, 0.35],  // dropout length (seconds)
  flickerBuzz: 0.08,         // constant fast buzz amplitude
  lampDeadChance: 0.0,       // chance a lamp is dead for good (0: every yard has one working lamp)

  // ---- drifting fog cards (soft, depth-faded; off on low)
  fogCards: { low: 0, medium: 3, high: 5, ultra: 7 },  // cards per opening
  fogCardDepth: [2.0, 11.5], // metres out
  fogCardW: [4.5, 9.0],      // width
  fogCardH: [1.1, 2.4],      // height
  fogCardAlpha: 0.32,        // peak opacity
  fogCardColor: [0.11, 0.16, 0.2], // linear colour before the shared fog lift
  fogDrift: 0.22,            // metres per second sideways
  fogNearFade: [0.6, 2.2],   // fully faded within 0.6 m of the camera, fully visible from 2.2 m
  fogGroundFade: 0.45,       // metres over which a card fades into the ground (fakes a soft depth intersection)

  // ---- distant horde silhouettes on a far card
  hordeDepth: 12.6,          // metres out
  hordeHalfWidth: 9,         // half width of the card
  hordeHeight: 2.3,          // card height (figures are ~1.7 m)
  hordeFigures: 22,          // figures on the card texture
  hordeAlpha: 0.62,          // opacity of the figures
  hordeFog: 0.5,             // how far the figures are mixed toward the fog colour
  hordeScale: [0.5, 0.82],   // figure height as a fraction of the card height
  hordeSway: 0.06,           // lateral sway (fraction of a figure width)
  hordeDrift: 0.05,          // slow sideways shuffle (metres per second)
  hordeColor: [0.004, 0.006, 0.008], // figure colour (near black, the fog does the rest)

  // ---- ground decals (blood trails toward the opening, drag marks, oil, litter, contact shadows)
  bloodTrails: { low: 1, medium: 2, high: 3, ultra: 3 },   // trails per opening, ending at the threshold
  trailLength: [3.5, 8.0],   // metres
  trailWidth: [0.35, 0.6],   // metres
  litter: { low: 2, medium: 5, high: 8, ultra: 10 },       // paper / leaf / oil decals per opening
};

// ---------------------------------------------------------------------------------------------------------------------
// Dressing: detail at each opening, in the opening's frame (x = right, y = up, z = into the room).
// ---------------------------------------------------------------------------------------------------------------------
export const DRESSING = {
  frameW: 0.085,             // frame member width used by main.js buildRoom (keep in sync)
  frameDepth: 0.07,          // frame member depth
  // windows
  rimShards: [7, 11],        // small jagged shards still stuck in the window frame edges
  rimShardSize: [0.03, 0.09],// metres
  sillShards: [6, 10],       // glass bits on the sill and the floor below the window
  splinters: [4, 7],         // raw splinters at the frame corners and edges (windows and doors)
  splinterLen: [0.03, 0.08], // metres
  // doors
  kickPlate: [0.32, 0.18],   // metal threshold plate: depth into the room, height (thickness 0.004)
  scuffs: [4, 7],            // dark boot scuffs low on a door frame
  smears: [2, 4],            // blood smears / handprints on frames
  // nails
  nails: [6, 12],            // nails left in the frame face (some bent)
  nailBent: 0.45,            // chance a nail is bent over
  // loose boards hanging from one nail (sway when a plank is broken)
  looseBoards: [1, 2],       // per opening
  looseSwing: { stiffness: 9, damping: 1.6, kick: 1.4, max: 0.5 }, // angular spring (rad/s^2 per rad), damping (1/s), impulse per break (rad/s), clamp (rad)
  // floor just inside each opening
  rubbleChunks: [8, 14],     // static plaster / wood chunks on the floor inside
  rubbleSpread: [0.9, 0.7],  // metres: lateral half spread beyond the opening edge, depth into the room
  rubblePool: 48,            // dynamic chunks added by onPlankBroken (recycled oldest first)
  perBreak: [2, 4],          // chunks added per broken plank
  dustDecals: [2, 3],        // dust patches on the floor inside
  bloodTrails: [1, 2],       // blood trails / drag marks on the real floor leading in from each opening
  trailLength: [1.4, 2.8],   // metres into the room
  decalOpacity: 0.85,        // global opacity of the floor and frame decals (they darken the real floor)
};

// ---------------------------------------------------------------------------------------------------------------------
// Props: destructible / reactive items on the real floor plus a hanging work light. Counts per quality tier.
// ---------------------------------------------------------------------------------------------------------------------
export const PROPS = {
  seed: 104729,              // base seed (mixed with the room's walls: a room always gets the same layout)
  bottles: { low: 3, medium: 5, high: 7, ultra: 8 },
  cans: { low: 2, medium: 4, high: 6, ultra: 7 },
  boxes: { low: 1, medium: 2, high: 3, ultra: 4 },
  lanterns: { low: 1, medium: 1, high: 1, ultra: 1 },
  workLight: { low: 1, medium: 1, high: 1, ultra: 1 },
  wallOffset: [0.12, 0.35], // metres from the wall to the prop centre
  cornerClear: 0.3,          // keep this far from wall ends
  openingClear: 0.6,         // keep this far beyond an opening's edge
  stationClear: 0.45,        // keep this far (laterally) from a wall station
  clusterSpread: 0.35,       // items of one cluster stay within this radius
  // sizes (metres)
  bottle: { r: 0.034, h: 0.27, colors: [0x1d3a18, 0x3b230f, 0x26402e, 0x5a4a2a] },
  can: { r: 0.033, h: 0.12, colors: [0x8a1a14, 0x9aa0a6, 0x1d3f7a, 0x2c5a2a] },
  box: { size: [[0.42, 0.3, 0.32], [0.34, 0.26, 0.28], [0.5, 0.36, 0.38], [0.3, 0.22, 0.24]], colors: [0xffffff, 0xe6dccb, 0xd2c6b2, 0xf2ead8] }, // tint over the cardboard texture
  lantern: { r: 0.075, h: 0.27, glow: [1.0, 0.62, 0.28], glowGain: 2.2 },
  // rigid bodies
  gravity: 9.8,
  restitution: 0.28,         // floor bounce
  friction: 4.5,             // horizontal velocity loss per second while touching the floor
  spinFriction: 5.5,         // angular velocity loss per second while touching the floor
  settleRate: 6,             // how fast a slow body rotates into its nearest resting pose (1/s)
  sleepSpeed: 0.05,          // below this (m/s and rad/s) a body on the floor goes to sleep
  wallBounce: 0.3,           // restitution against the room walls
  impulse: { glass: 0, metal: 2.6, cardboard: 1.6, lantern: 1.4 }, // m/s per unit power along the shot
  hop: { metal: 1.4, cardboard: 0.6, lantern: 1.0 },               // extra upward kick (m/s per unit power)
  spin: { metal: 22, cardboard: 6, lantern: 9 },                    // rad/s per unit power
  shatterPieces: [7, 11],    // glass debris pieces per bottle
  shatterGlints: 12,         // glint particles per bottle
  // hanging work light
  work: {
    clearIn: 0.85,           // metres into the room from the opening's wall
    side: 0.35,              // metres beyond the opening's edge
    bulbY: 1.95,             // bulb height (cord length = ceiling - bulbY, clamped below)
    cord: [0.35, 1.2],       // cord length clamp (metres)
    damping: 0.55,           // pendulum damping (1/s)
    maxAngle: 0.9,           // clamp (radians)
    shotKick: 1.6,           // rad/s per unit power for a shot
    boardKick: 0.55,         // rad/s per unit strength when a zombie hits that opening's boards
    color: [1.0, 0.78, 0.5], // bulb colour (linear)
    glowGain: 3.2,           // bulb emissive strength
    haloGain: 0.42,          // halo card brightness
    haloSize: 0.32,          // halo card radius
    poolGain: 0.16,          // warm pool on the floor under the bulb (additive over passthrough)
    poolSize: 1.35,          // pool radius
    flickerOn: 0.35,         // swing speed (rad/s) above which it flickers
    flickerTime: [0.4, 1.3], // seconds of flicker after a hit
    flickerMin: 0.08,        // darkest flicker level
    settleAngle: 0.004,      // considered still below this amplitude (radians)
  },
  // sound events (core/audio.js names): [event, gain, pitch]
  sounds: {
    glassShatter: ['imp.metal', 0.55, 2.3],
    glassTink: ['imp.metal', 0.18, 2.6],
    canPing: ['imp.metal', 0.45, 1.7],
    canClatter: ['imp.metal', 0.16, 1.9],
    box: ['imp.wood', 0.35, 0.62],
    boxLand: ['imp.wood', 0.22, 0.55],
    lantern: ['imp.metal', 0.4, 1.2],
    workLight: ['imp.metal', 0.5, 1.45],
  },
  clatterSpeed: 0.7,         // landing speed (m/s) above which a body makes a sound
};

// ---------------------------------------------------------------------------------------------------------------------
// Ambience beds (core/audio.js): startAmbience({room, wind, horde}) once the session starts, setOpenings([{x,y,z,open}])
// after every room build, setAmbience({...}) when the game phase changes. Loop events behind them: 'amb.roomtone',
// 'amb.wind', 'amb.horde' (the engine starts those itself; game code never calls loop() for ambience).
// open = 1 - (boards left / boards total) * boardDamp: a boarded opening muffles its wind and horde.
// ---------------------------------------------------------------------------------------------------------------------
export const AMBIENCE = {
  menu: { room: 0.55, wind: 0.35, horde: 0.0 },          // main menu / scan
  intermission: { room: 0.6, wind: 0.5, horde: 0.12 },   // between rounds: distant moaning only
  wave: { room: 0.5, wind: 0.45, horde: 0.55 },          // during a wave
  waveLate: { room: 0.45, wind: 0.4, horde: 0.8 },       // last 30 % of a wave's spawns / many alive
  over: { room: 0.7, wind: 0.6, horde: 0.25 },           // game over
  boardDamp: 0.65,           // how much intact boards close an opening for the outdoor beds
  openingY: 1.2,             // height of the per-opening ambience source (metres)
  outdoorSourceBack: 1.5,    // metres outside the opening the source sits (so it pans through the hole)
  fade: 0.4,                 // seconds (the engine's own crossfade constant; informational)
  lateShare: 0.3,            // a wave turns 'waveLate' once no more than this share of its zombies is left to spawn ...
  lateAlive: 10,             // ... or when this many are alive at once
  hordeRound: { base: 0.7, perRound: 0.06, max: 1.35 }, // distant-horde level multiplier: base + perRound x (round - 1), capped
  reverbOpenCut: 0.3,        // the room's reverb wet level drops by up to this share as the openings are torn open (zone: indoor)
  yardSend: 0.12,            // reverb send of sounds made out in the yard (zombies outside): the room's IR barely touches them
};

// ---------------------------------------------------------------------------------------------------------------------
// Integration (room/environment.js): what the game does with the yard / dressing / props.
// ---------------------------------------------------------------------------------------------------------------------
export const ENV_GAME = {
  yardFogGain: 1.6,          // yard fog colour = gfx.js FOG x this (the same lift the portal and the horde bodies use)
  cardboardPen: 0.25,        // penetration energy a round loses through a cardboard box (bottles: MATERIAL_PEN.glass, cans / lantern: .prop)
  boardKick: 0.6,            // work-light swing strength per unit of board damage (a board hit near the light; 1 = a broken board)
  ambienceRetry: 2,
  scissor: { on: true, margin: 0.12, near: 0.02, cullPad: 1.4 }, // yard draws are scissored to the openings' screen rectangle
                             // (margin: metres around each opening for its frame; near: clip distance of the test); with no
                             // opening inside +-cullPad NDC (padded: the XR test uses last frame's pose) the yard is not drawn          // seconds between attempts to start the ambience beds (waits for the AudioContext + the bake)
  flicker: {                 // the swinging work light flickers: each bright stutter lifts the room's darkness (mood.flash)
    flash: 0.22,             // flash amount at full flicker level (x settings.flash)
    life: 0.09,              // seconds each stutter takes to decay
    minLevel: 0.5,           // dim stutters below this level leave the room dark
  },
  wear: {                    // barricade boards darken and redden as they are beaten (vertex colours on the plank material)
    perHit: 0.22,            // wear added per point of board damage (a board has 3 hit points)
    dark: [0.25, 0.6],       // albedo loss at full wear (per-vertex range: patchy)
    blood: 0.35,             // extra loss of green / blue at full wear (grime + blood from the hands that tore at it)
    repairKeep: 0.55,        // share of the wear a board keeps when it is nailed back up (battered boards stay battered)
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Blood trails: crawlers (legless or born crawling) smear blood along the real floor as they drag themselves in.
// Placed as fx decals ('smear', fx/decals.js) from zombie/ai.js under the hips.
// ---------------------------------------------------------------------------------------------------------------------
export const TRAIL = {
  step: 0.34,                // metres of crawling between smears
  size: [0.2, 0.28],         // smear width (metres; the smear is 2.2x as long, so they overlap into a trail)
  alpha: [0.5, 0.85],        // opacity range
  maxDepth: 0.4,             // only from this far outside the wall plane inward (the real floor and the threshold)
  maxFog: 0.05,              // never under yard fog
  lateral: 0.05,             // metres of random side jitter per smear
};

// Wall-rack guns (room/racks.js, System 6): on quality.rackDetail 0 the racks use the cheap display LOD, except the one
// nearest the head within `near` metres, drawn at full detail (the gun the player walks up to buy).
export const RACK = {
  near: 1.6,                 // metres from the head to a rack's pivot for the full-detail swap
  keep: 0.15,                // hysteresis: the rack shown in full detail keeps it until it is this much farther than `near`
};
