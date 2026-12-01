// Quality tiers for Breach Night — pure data. core/quality.js copies the active tier into ctx.quality.
// Fields are described once, on the low tier.

export const QUALITY_ORDER = ['low', 'medium', 'high', 'ultra']; // cheapest first; the governor steps toward index 0

export const QUALITY = {
  // no shadows, 0.8 render scale: the fallback when the headset cannot hold its refresh rate
  low: {
    name: 'low',          // tier name
    renderScale: 0.8,     // XR framebuffer scale; only applies when a session starts
    foveation: 1.0,       // fixed foveation 0..1 (1 = strongest, cheapest)
    shadows: 0,           // flashlight shadow map: 0 off, 1 on
    shadowMap: 512,       // flashlight shadow-map size in texels
    shadowEvery: 2,       // re-render the shadow map every n-th frame
    env: 0,               // PMREM image-based lighting: 0 off (hemisphere fill only), 1 on
    maxZombies: 16,       // most zombies alive at once (the round spec can ask for fewer)
    corpses: 4,           // bodies left lying before the oldest sinks away
    ragdolls: 2,          // ragdolls simulated at the same time
    particles: 0.5,       // particle count multiplier
    decals: 24,           // decal pool size (blood, bullet holes)
    gibs: 8,              // gib pool size
    casings: 12,          // spent-casing pool size
    glowSprites: 8,       // glow sprite pool size (fake bloom)
    shafts: 0,            // light-shaft cards per axis per opening (0 = none)
    darknessRoom: 0,      // per-plane lit darkness on the real room: 0 = full-view layer only
    hrtfVoices: 2,        // nearest voices that get HRTF panning
    voices: 14,           // most audio voices playing at once
    reverb: 0,            // convolution reverb send: 0 off, 1 on
    animLodNear: 4,       // metres within which zombies animate every frame
    animLodFarHz: 15,     // animation rate for zombies beyond animLodNear
    bodyLod: 3,           // metres at which a zombie switches to the low-detail body
    lod0Max: 4,           // most zombies drawn with the full body at once (the nearest; the rest use LOD1)
    lod1Shadow: 0,        // LOD1 bodies, gear and gibs cast flashlight shadows too (0: only the full-detail bodies)
    handDetail: 'min',    // glove + sleeve mesh detail: 'high' | 'low' | 'min' (a geometry swap: a governor step changes it too)
    rackDetail: 0,        // wall-rack guns: 0 = cheap display LOD (~600 triangles each), 1 = full display model
    textures: 'low',      // procedural texture resolution: 'low' 256, 'medium' 512, 'high' 1024 (load / settings only)
  },
  // Quest 3 default: 1024 flashlight shadow refreshed every 2nd frame
  medium: {
    name: 'medium',       // tier name
    renderScale: 1.0,     // XR framebuffer scale; only applies when a session starts
    foveation: 1.0,       // fixed foveation 0..1 (1 = strongest, cheapest)
    shadows: 1,           // flashlight shadow map: 0 off, 1 on
    shadowMap: 1024,      // flashlight shadow-map size in texels
    shadowEvery: 2,       // re-render the shadow map every n-th frame
    env: 1,               // PMREM image-based lighting: 0 off (hemisphere fill only), 1 on
    maxZombies: 20,       // most zombies alive at once (the round spec can ask for fewer)
    corpses: 6,           // bodies left lying before the oldest sinks away
    ragdolls: 3,          // ragdolls simulated at the same time
    particles: 0.75,      // particle count multiplier
    decals: 48,           // decal pool size (blood, bullet holes)
    gibs: 16,             // gib pool size
    casings: 24,          // spent-casing pool size
    glowSprites: 16,      // glow sprite pool size (fake bloom)
    shafts: 1,            // light-shaft cards per axis per opening (0 = none)
    darknessRoom: 1,      // per-plane lit darkness on the real room: 0 = full-view layer only
    hrtfVoices: 4,        // nearest voices that get HRTF panning
    voices: 20,           // most audio voices playing at once
    reverb: 1,            // convolution reverb send: 0 off, 1 on
    animLodNear: 6,       // metres within which zombies animate every frame
    animLodFarHz: 20,     // animation rate for zombies beyond animLodNear
    bodyLod: 4.5,         // metres at which a zombie switches to the low-detail body
    lod0Max: 8,           // most zombies drawn with the full body at once (the nearest; the rest use LOD1)
    lod1Shadow: 0,        // LOD1 bodies, gear and gibs cast flashlight shadows too (0: only the full-detail bodies)
    handDetail: 'low',    // glove + sleeve mesh detail: 'high' | 'low' | 'min' (a geometry swap: a governor step changes it too)
    rackDetail: 0,        // wall-rack guns: 0 = cheap display LOD (~600 triangles each), 1 = full display model
    textures: 'medium',   // procedural texture resolution: 'low' 256, 'medium' 512, 'high' 1024 (load / settings only)
  },
  // desktop default: more zombies, particles and decals
  high: {
    name: 'high',         // tier name
    renderScale: 1.0,     // XR framebuffer scale; only applies when a session starts
    foveation: 0.8,       // fixed foveation 0..1 (1 = strongest, cheapest)
    shadows: 1,           // flashlight shadow map: 0 off, 1 on
    shadowMap: 1024,      // flashlight shadow-map size in texels
    shadowEvery: 1,       // re-render the shadow map every n-th frame
    env: 1,               // PMREM image-based lighting: 0 off (hemisphere fill only), 1 on
    maxZombies: 24,       // most zombies alive at once (the round spec can ask for fewer)
    corpses: 10,          // bodies left lying before the oldest sinks away
    ragdolls: 5,          // ragdolls simulated at the same time
    particles: 1.0,       // particle count multiplier
    decals: 96,           // decal pool size (blood, bullet holes)
    gibs: 32,             // gib pool size
    casings: 48,          // spent-casing pool size
    glowSprites: 24,      // glow sprite pool size (fake bloom)
    shafts: 2,            // light-shaft cards per axis per opening (0 = none)
    darknessRoom: 1,      // per-plane lit darkness on the real room: 0 = full-view layer only
    hrtfVoices: 8,        // nearest voices that get HRTF panning
    voices: 32,           // most audio voices playing at once
    reverb: 1,            // convolution reverb send: 0 off, 1 on
    animLodNear: 8,       // metres within which zombies animate every frame
    animLodFarHz: 30,     // animation rate for zombies beyond animLodNear
    bodyLod: 9,           // metres at which a zombie switches to the low-detail body
    lod0Max: 12,          // most zombies drawn with the full body at once (the nearest; the rest use LOD1)
    lod1Shadow: 1,        // LOD1 bodies, gear and gibs cast flashlight shadows too (0: only the full-detail bodies)
    handDetail: 'high',   // glove + sleeve mesh detail: 'high' | 'low' | 'min' (a geometry swap: a governor step changes it too)
    rackDetail: 1,        // wall-rack guns: 0 = cheap display LOD (~600 triangles each), 1 = full display model
    textures: 'medium',   // procedural texture resolution: 'low' 256, 'medium' 512, 'high' 1024 (load / settings only)
  },
  // everything on, 1.2 render scale
  ultra: {
    name: 'ultra',        // tier name
    renderScale: 1.2,     // XR framebuffer scale; only applies when a session starts
    foveation: 0.5,       // fixed foveation 0..1 (1 = strongest, cheapest)
    shadows: 1,           // flashlight shadow map: 0 off, 1 on
    shadowMap: 2048,      // flashlight shadow-map size in texels
    shadowEvery: 1,       // re-render the shadow map every n-th frame
    env: 1,               // PMREM image-based lighting: 0 off (hemisphere fill only), 1 on
    maxZombies: 28,       // most zombies alive at once (the round spec can ask for fewer)
    corpses: 14,          // bodies left lying before the oldest sinks away
    ragdolls: 8,          // ragdolls simulated at the same time
    particles: 1.25,      // particle count multiplier
    decals: 128,          // decal pool size (blood, bullet holes)
    gibs: 48,             // gib pool size
    casings: 64,          // spent-casing pool size
    glowSprites: 32,      // glow sprite pool size (fake bloom)
    shafts: 3,            // light-shaft cards per axis per opening (0 = none)
    darknessRoom: 1,      // per-plane lit darkness on the real room: 0 = full-view layer only
    hrtfVoices: 8,        // nearest voices that get HRTF panning
    voices: 32,           // most audio voices playing at once
    reverb: 1,            // convolution reverb send: 0 off, 1 on
    animLodNear: 12,      // metres within which zombies animate every frame
    animLodFarHz: 36,     // animation rate for zombies beyond animLodNear
    bodyLod: 14,          // metres at which a zombie switches to the low-detail body
    lod0Max: 32,          // most zombies drawn with the full body at once (the nearest; the rest use LOD1)
    lod1Shadow: 1,        // LOD1 bodies, gear and gibs cast flashlight shadows too (0: only the full-detail bodies)
    handDetail: 'high',   // glove + sleeve mesh detail: 'high' | 'low' | 'min' (a geometry swap: a governor step changes it too)
    rackDetail: 1,        // wall-rack guns: 0 = cheap display LOD (~600 triangles each), 1 = full display model
    textures: 'high',     // procedural texture resolution: 'low' 256, 'medium' 512, 'high' 1024 (load / settings only)
  },
};

// Automatic tier choice and the frame-time governor.
export const PERF = {
  autoHeadset: 'medium',   // tier 'auto' resolves to on Quest-class browsers
  autoDesktop: 'high',     // tier 'auto' resolves to everywhere else
  targetHz: 72,            // refresh rate requested from the headset when it offers a choice (settings.refresh overrides: '72' | '90')
  fallbackHz: 72,          // frame-rate budget assumed when the session does not report one
  window: 180,             // frames kept by the frame-time monitor
  governSeconds: 3,        // length of the averaging window the governor judges
  governRatio: 1.15,       // step down when the mean frame time exceeds this multiple of the frame period
  ignoreMs: 250,           // frames longer than this are hitches (system menu, tab switch), not load
};
