// Breach Night effects: surface-aware impacts, blood, explosions and muzzle effects on top of the pooled systems.
//
//   const imp = createImpacts({ solid, glow, decals, debris, onSound });
//   imp.impact(surface, px,py,pz, nx,ny,nz, dx,dy,dz, power)    surface: 'plaster'|'wood'|'metal'|'glass'|'flesh'|'dirt'
//   imp.bloodSpray(px,py,pz, dx,dy,dz, power)                    droplets + mist; droplets that land leave drips (rate limited)
//   imp.wallSpray(px,py,pz, nx,ny,nz, dx,dy,dz, size)            exit-wound spray on a wall + a run creeping down it
//   imp.bleed(px,py,pz, rate, dt)                                 a dripping wound (call every frame; leaves a drip trail)
//   imp.pool(px,py,pz, size)                                      a spreading blood pool under a body
//   imp.explosion(px,py,pz, radius, colorHex, nx,ny,nz)          fireball, sparks, embers, smoke, chips, scorch
//   imp.muzzle(px,py,pz, dx,dy,dz, weaponClass, heat)             flash + smoke; smoke lingers longer as heat (0..1) rises
//   imp.eject(kind, px,py,pz, rx,ry,rz, ux,uy,uz)                 spent brass / hulls thrown to the right (r) and up (u)
//   imp.update(dt)                                                refills the floor-decal budget
// onSound(kind, x, y, z, power) is called for surface impacts (kind = surface) and debris bounces (kind = debris kind).
// Every count, speed, size and colour lives in IMPACT_TUNING. Nothing here allocates per call.
import { style, SPRITE, FLOOR, emitEmbers } from './particles.js?v=3';
import { DECAL_KINDS } from './decals.js?v=3';

const S = SPRITE;
export const IMPACT_TUNING = {
  floorY: 0,
  // ---- particle looks (style() fills in the defaults; see particles.js STYLE_DEFAULTS)
  styles: {
    dust:      style({ sprite: S.SMOKE, size: 0.04, grow: 4.5, life: 1.7, lifeVar: 0.35, alpha: 0.3, fadeIn: 0.04, fadeOut: 0.25, spin: 0.7, gravity: 0.12, drag: 3.2, turb: 0.35 }),
    fleck:     style({ sprite: S.CHUNK, size: 0.009, sizeVar: 0.5, life: 1.3, alpha: 1, fadeOut: 0.8, spin: 18, gravity: 9.8, drag: 0.6, floor: FLOOR.BOUNCE, bounce: 0.25 }),
    splinter:  style({ sprite: S.CHUNK, size: 0.012, sizeVar: 0.5, life: 1.2, alpha: 1, fadeOut: 0.8, spin: 14, elong: 3.5, gravity: 9.8, drag: 0.9, floor: FLOOR.BOUNCE, bounce: 0.2 }),
    glint:     style({ sprite: S.CHUNK, size: 0.006, sizeVar: 0.6, life: 1.1, alpha: 1, fadeOut: 0.7, spin: 20, gravity: 9.8, drag: 0.5, floor: FLOOR.BOUNCE, bounce: 0.3, flicker: 0.75 }),
    clod:      style({ sprite: S.CHUNK, size: 0.014, sizeVar: 0.6, life: 1.4, alpha: 1, fadeOut: 0.8, spin: 10, gravity: 9.8, drag: 0.4, floor: FLOOR.STICK }),
    drop:      style({ sprite: S.DROP, size: 0.011, sizeVar: 0.5, life: 1.6, lifeVar: 0.2, alpha: 1, fadeOut: 0.9, stretch: 0.028, gravity: 9.8, drag: 0.35, floor: FLOOR.DIE, tag: 1 }),
    mist:      style({ sprite: S.PUFF, size: 0.03, grow: 2.6, life: 0.35, lifeVar: 0.3, alpha: 0.4, fadeOut: 0.15, drag: 7, gravity: 0.4 }),
    smoke:     style({ sprite: S.SMOKE, size: 0.04, grow: 5.5, life: 1.8, lifeVar: 0.35, alpha: 0.3, fadeIn: 0.05, fadeOut: 0.3, spin: 0.5, gravity: -0.14, drag: 2.6, turb: 0.5 }),
    wisp:      style({ sprite: S.SMOKE, size: 0.022, grow: 4.5, life: 2.6, lifeVar: 0.3, alpha: 0.14, fadeIn: 0.15, fadeOut: 0.4, spin: 0.4, gravity: -0.22, drag: 1.5, turb: 0.35 }),
    bigSmoke:  style({ sprite: S.SMOKE, size: 0.35, grow: 3.2, life: 3.6, lifeVar: 0.3, alpha: 0.5, fadeIn: 0.06, fadeOut: 0.35, spin: 0.3, gravity: -0.35, drag: 1.6, turb: 0.4 }),
    ring:      style({ sprite: S.SMOKE, size: 0.15, grow: 3.0, life: 1.4, lifeVar: 0.3, alpha: 0.4, fadeOut: 0.3, spin: 0.4, drag: 3.5, gravity: 0 }),
    // glow (zero-alpha additive) looks; colours are linear and may exceed 1
    spark:     style({ sprite: S.STREAK, size: 0.006, sizeVar: 0.4, life: 0.4, lifeVar: 0.5, alpha: 1, fadeOut: 0.5, stretch: 0.022, gravity: 9.8, drag: 0.7, floor: FLOOR.BOUNCE, bounce: 0.35, cool: 0.85 }),
    jet:       style({ sprite: S.FLASH, size: 0.035, grow: 0.8, sizeVar: 0.2, life: 0.04, lifeVar: 0.2, alpha: 1, fadeOut: 0.3, rot: 0, stretch: 0.01 }),
    flash:     style({ sprite: S.FLASH, size: 0.07, grow: 1.3, sizeVar: 0.25, life: 0.055, lifeVar: 0.2, alpha: 1, fadeOut: 0.2 }),
    hotPuff:   style({ sprite: S.PUFF, size: 0.03, grow: 2.2, life: 0.09, lifeVar: 0.3, alpha: 0.8, fadeOut: 0.2, drag: 12, cool: 0.6 }),
    fire:      style({ sprite: S.SMOKE, size: 0.22, grow: 2.6, sizeVar: 0.35, life: 0.55, lifeVar: 0.35, alpha: 1, fadeIn: 0.03, fadeOut: 0.25, spin: 1.5, gravity: -1.6, drag: 3.5, turb: 0.8, cool: 1, flicker: 0.2 }),
  },
  // ---- per surface: counts are at quality.particles = 1 and scale with power (1 = a pistol round)
  surface: {
    plaster: { decal: 'plaster', hole: [0.06, 0.09], dust: 5, dustRGB: [0.62, 0.6, 0.56], flecks: 10, fleckRGB: [0.8, 0.77, 0.72], fleckSpeed: [1.2, 3.2], debris: 'plaster', debrisN: 2, sparks: 0 },
    wood:    { decal: 'wood', hole: [0.045, 0.06], dust: 3, dustRGB: [0.42, 0.33, 0.24], flecks: 8, fleckRGB: [0.62, 0.45, 0.28], fleckSpeed: [1.5, 3.5], debris: 'splinter', debrisN: 3, sparks: 0 },
    metal:   { decal: 'metal', hole: [0.03, 0.045], dust: 1, dustRGB: [0.35, 0.34, 0.33], flecks: 0, fleckRGB: [0.5, 0.5, 0.5], fleckSpeed: [1, 2], debris: '', debrisN: 0, sparks: 16, sparkRGB: [5.0, 2.6, 0.9], sparkSpeed: [2.5, 7], flash: 1 },
    glass:   { decal: 'glass', hole: [0.11, 0.16], dust: 1, dustRGB: [0.7, 0.74, 0.76], flecks: 0, fleckRGB: [0.8, 0.85, 0.9], fleckSpeed: [1, 2.5], debris: 'glass', debrisN: 5, glints: 14, glintRGB: [1.2, 1.3, 1.4], sparks: 0 },
    dirt:    { decal: 'dirt', hole: [0.07, 0.1], dust: 5, dustRGB: [0.33, 0.27, 0.2], flecks: 0, fleckRGB: [0.3, 0.24, 0.18], fleckSpeed: [1, 3], debris: '', debrisN: 0, clods: 9, clodRGB: [0.26, 0.2, 0.14], sparks: 0 },
    flesh:   { decal: '', hole: [0, 0], dust: 0, dustRGB: [0, 0, 0], flecks: 0, fleckRGB: [0, 0, 0], fleckSpeed: [0, 0], debris: '', debrisN: 0, sparks: 0 },
  },
  blood: {
    rgb: [0.2, 0.01, 0.008],    // droplet colour (lit)
    drops: 14, dropSpeed: [1.2, 4.2], spread: 0.55, back: 0.35,     // back = fraction thrown back toward the shooter
    mist: 3, mistRGB: [0.22, 0.02, 0.02],
    floorDecalsPerSec: 7, floorDecalBurst: 5,                          // drops that land leave drip decals, rate limited
    dripSize: [0.04, 0.09], splatSize: [0.12, 0.2],                    // decal sizes for landed drops (big drops make splats)
    sprayDecal: [0.35, 0.55], sprayGlancing: 0.35, runChance: 0.6, runSize: [0.04, 0.07],   // glancing = in-plane fraction of the direction above which the spray is directional
    bleedDropsPerSec: 6,
  },
  explosion: {
    fire: 11, sparks: 34, sparkSpeed: [3, 10], embers: 12, smoke: 9, ring: 10, chips: 8, flashSize: 1.4,
    fireRGB: [1.6, 0.52, 0.09], sparkRGB: [5, 2.8, 1.0], smokeRGB: [0.12, 0.115, 0.11], ringRGB: [0.3, 0.28, 0.25],
    scorch: [1.0, 1.4], scorchReach: 0.6,   // scorch decal size (x radius) when the blast is within scorchReach x radius of the surface
  },
  // per weapon class: flash size (m), flash count, smoke puffs, linger wisps at full heat, side sparks, flash colour
  muzzle: {
    // jet = metres of forward flame tongue
    pistol:  { flash: 0.06, flashes: 1, jet: 0.07, smoke: 2, wisps: 3, sparks: 0, rgb: [2.4, 1.3, 0.45] },
    smg:     { flash: 0.065, flashes: 1, jet: 0.08, smoke: 2, wisps: 3, sparks: 0, rgb: [2.4, 1.25, 0.42] },
    rifle:   { flash: 0.08, flashes: 2, jet: 0.14, smoke: 3, wisps: 4, sparks: 2, rgb: [2.6, 1.35, 0.42] },
    lmg:     { flash: 0.09, flashes: 2, jet: 0.15, smoke: 3, wisps: 5, sparks: 2, rgb: [2.6, 1.3, 0.4] },
    sniper:  { flash: 0.11, flashes: 2, jet: 0.2, smoke: 5, wisps: 4, sparks: 3, rgb: [2.6, 1.35, 0.42] },
    shotgun: { flash: 0.12, flashes: 2, jet: 0.24, smoke: 6, wisps: 5, sparks: 6, rgb: [2.7, 1.3, 0.38] },
    energy:  { flash: 0.05, flashes: 1, jet: 0.05, smoke: 0, wisps: 2, sparks: 3, rgb: [0.5, 1.2, 2.8] },
    ballistic: null, // resolved to rifle
  },
  smokeRGB: [0.5, 0.49, 0.47],
  heatSmokeLife: 2.0,   // smoke/wisp life multiplier added at heat 1
  eject: { speed: [1.4, 2.4], up: [0.8, 1.6], back: 0.3 },
};
IMPACT_TUNING.muzzle.ballistic = IMPACT_TUNING.muzzle.rifle;

const rnd = (a, b) => a + Math.random() * (b - a);

export function createImpacts({ solid, glow, decals = null, debris = null, onSound = null }) {
  const T = IMPACT_TUNING, ST = T.styles, B = T.blood;
  let budget = B.floorDecalBurst;
  // landed blood drops -> drip / splat decals on the floor (one handler, created once)
  solid.onFloor = (x, z, tag, size) => {
    if (tag !== 1 || !decals || budget < 1) return;
    budget -= 1;
    if (size > ST.drop.size * 1.25 && Math.random() < 0.5) decals.add('blood', x, T.floorY, z, 0, 1, 0, rnd(B.splatSize[0], B.splatSize[1]) * 0.6);
    else decals.add('drip', x, T.floorY, z, 0, 1, 0, rnd(B.dripSize[0], B.dripSize[1]));
  };
  if (debris && onSound) debris.onBounce = onSound;

  function bloodSpray(px, py, pz, dx, dy, dz, power = 1) {
    const p = Math.max(0.3, power), n = B.drops * p;
    solid.cone(ST.drop, n * (1 - B.back), px, py, pz, dx, dy, dz, B.spread, B.dropSpeed[0], B.dropSpeed[1] * Math.min(1.6, p), B.rgb[0], B.rgb[1], B.rgb[2], 0.35);
    solid.cone(ST.drop, n * B.back, px, py, pz, -dx, -dy, -dz, B.spread * 1.4, B.dropSpeed[0] * 0.5, B.dropSpeed[1] * 0.6, B.rgb[0], B.rgb[1], B.rgb[2], 0.35, 0.8);
    solid.cone(ST.mist, B.mist * p, px, py, pz, dx, dy, dz, 0.8, 0.3, 1.4, B.mistRGB[0], B.mistRGB[1], B.mistRGB[2], 0.3, 0.8 + 0.4 * p);
  }
  function wallSpray(px, py, pz, nx, ny, nz, dx, dy, dz, size = 0) {
    if (!decals) return;
    const s = size || rnd(B.sprayDecal[0], B.sprayDecal[1]), dn = dx * nx + dy * ny + dz * nz, tx = dx - dn * nx, ty = dy - dn * ny, tz = dz - dn * nz;
    const glancing = tx * tx + ty * ty + tz * tz > B.sprayGlancing * B.sprayGlancing * (dx * dx + dy * dy + dz * dz);
    let sx = px, sy = py, sz = pz;
    if (glancing) { // directional spray; its source sits 0.28 of its length behind the centre
      decals.add('spray', px, py, pz, nx, ny, nz, s, dx, dy, dz);
      const l = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1, back = s * DECAL_KINDS.spray.aspect * 0.28 / l; sx -= tx * back; sy -= ty * back; sz -= tz * back;
    } else decals.add('splash', px, py, pz, nx, ny, nz, s * 0.6);               // head-on: a radial splash
    if (Math.abs(ny) < 0.5 && Math.random() < B.runChance) decals.add('run', sx, sy, sz, nx, ny, nz, rnd(B.runSize[0], B.runSize[1]), 0, 1, 0); // creeps down the wall
  }
  let bleedAcc = 0;
  function bleed(px, py, pz, rate = 1, dt = 0.016) {
    bleedAcc += B.bleedDropsPerSec * rate * dt;
    while (bleedAcc >= 1) { bleedAcc -= 1; solid.spawn(ST.drop, px + rnd(-0.03, 0.03), py, pz + rnd(-0.03, 0.03), rnd(-0.1, 0.1), rnd(-0.3, 0), rnd(-0.1, 0.1), B.rgb[0], B.rgb[1], B.rgb[2], 1.3); }
  }
  function pool(px, py, pz, size) { if (decals) decals.add('pool', px, py, pz, 0, 1, 0, size); }

  function impact(surface, px, py, pz, nx, ny, nz, dx, dy, dz, power = 1) {
    const C = T.surface[surface] || T.surface.plaster;
    if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }   // hit from behind
    const p = Math.max(0.25, Math.min(4, power)), q = Math.sqrt(p);
    if (onSound) onSound(surface, px, py, pz, p);
    if (surface === 'flesh') { bloodSpray(px, py, pz, dx, dy, dz, p); return; }
    // the hole first (the bullet is gone before the dust)
    if (decals && C.decal) decals.add(C.decal, px, py, pz, nx, ny, nz, rnd(C.hole[0], C.hole[1]) * Math.min(1.6, q));
    const ox = px + nx * 0.01, oy = py + ny * 0.01, oz = pz + nz * 0.01;
    // dust puff off the surface, drifting along the normal and a little back along the shot
    if (C.dust) solid.cone(ST.dust, C.dust * q, ox, oy, oz, nx - dx * 0.25, ny - dy * 0.25, nz - dz * 0.25, 0.7, 0.4, 1.6, C.dustRGB[0], C.dustRGB[1], C.dustRGB[2], 0.15, q);
    if (C.flecks) solid.cone(surface === 'wood' ? ST.splinter : ST.fleck, C.flecks * p, ox, oy, oz, nx, ny, nz, 0.9, C.fleckSpeed[0], C.fleckSpeed[1], C.fleckRGB[0], C.fleckRGB[1], C.fleckRGB[2], 0.3);
    if (C.clods) solid.cone(ST.clod, C.clods * p, ox, oy, oz, nx, ny + 0.5, nz, 0.8, 1.0, 3.2, C.clodRGB[0], C.clodRGB[1], C.clodRGB[2], 0.4);
    if (C.glints) solid.cone(ST.glint, C.glints * p, ox, oy, oz, nx + dx * 0.6, ny + dy * 0.6, nz + dz * 0.6, 0.8, 0.8, 3.0, C.glintRGB[0], C.glintRGB[1], C.glintRGB[2], 0.2);
    if (C.sparks) { // ricochet: sparks fan out around the reflected direction
      const dn = dx * nx + dy * ny + dz * nz, rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
      glow.cone(ST.spark, C.sparks * p, ox, oy, oz, rx + nx, ry + ny, rz + nz, 0.75, C.sparkSpeed[0], C.sparkSpeed[1], C.sparkRGB[0], C.sparkRGB[1], C.sparkRGB[2], 0.4);
      if (C.flash) glow.spawn(ST.flash, ox, oy, oz, 0, 0, 0, C.sparkRGB[0], C.sparkRGB[1], C.sparkRGB[2], 0.6 * q);
    }
    if (debris && C.debrisN) { const n = solid.scaled(C.debrisN * p); for (let i = 0; i < n; i++) { const s = rnd(1, 3); debris.spawn(C.debris, ox, oy, oz, (nx + rnd(-0.6, 0.6)) * s, (ny + rnd(-0.2, 0.8)) * s, (nz + rnd(-0.6, 0.6)) * s); } }
  }

  function explosion(px, py, pz, radius = 1, colorHex = 0xff8a3a, nx = 0, ny = 1, nz = 0) {
    const E = T.explosion, r = Math.max(0.3, radius), k = Math.min(2, r);
    const cr = ((colorHex >> 16) & 255) / 255, cg = ((colorHex >> 8) & 255) / 255, cb = (colorHex & 255) / 255;
    const fr = E.fireRGB[0] * (0.4 + 0.6 * cr), fg = E.fireRGB[1] * (0.4 + 0.6 * cg), fb = E.fireRGB[2] * (0.4 + 0.6 * cb) + cb * 2;
    if (onSound) onSound('explosion', px, py, pz, r);
    glow.bloom(px, py, pz, E.flashSize * k, fr * 0.35, fg * 0.35, fb * 0.35, 0.2, 0.7);
    glow.spawn(ST.flash, px, py, pz, 0, 0, 0, fr * 1.5, fg * 1.5, fb * 1.5, 5 * k);
    glow.cone(ST.fire, E.fire * k, px, py, pz, nx * 0.3, ny * 0.3, nz * 0.3, 8, 0.6 * r, 3.2 * r, fr, fg, fb, 0.35, k * 0.9);
    glow.cone(ST.spark, E.sparks * k, px, py, pz, nx * 0.5, ny * 0.5 + 0.3, nz * 0.5, 8, E.sparkSpeed[0], E.sparkSpeed[1] * Math.sqrt(k), E.sparkRGB[0], E.sparkRGB[1], E.sparkRGB[2], 0.4);
    emitEmbers(glow, px, py, pz, r * 0.5, E.embers * k, 3.2 * cr + 0.3, 1.2 * (0.4 + 0.6 * cg), 0.25 + cb, 2.2);
    solid.cone(ST.bigSmoke, E.smoke * k, px, py, pz, nx * 0.2, ny * 0.2 + 0.25, nz * 0.2, 8, 0.4, 1.6 * r, E.smokeRGB[0], E.smokeRGB[1], E.smokeRGB[2], 0.3, k);
    const fy = T.floorY, nearFloor = py - fy < r * E.scorchReach;
    if (nearFloor) { // dust ring rolling out along the floor
      const n = solid.scaled(E.ring * k);
      for (let i = 0; i < n; i++) { const a = (i / Math.max(1, n)) * 6.2832 + Math.random() * 0.5, s = rnd(1.5, 3.5) * Math.sqrt(r); solid.spawn(ST.ring, px, fy + 0.06, pz, Math.cos(a) * s, 0.15, Math.sin(a) * s, E.ringRGB[0], E.ringRGB[1], E.ringRGB[2], k); }
    }
    if (debris) { const n = solid.scaled(E.chips * k); for (let i = 0; i < n; i++) { const a = Math.random() * 6.2832, s = rnd(2, 5); debris.spawn('concrete', px, py + 0.05, pz, Math.cos(a) * s, rnd(1.5, 4.5), Math.sin(a) * s, rnd(1, 2.2)); } }
    if (decals) {
      if (nearFloor) decals.add('scorch', px, fy, pz, 0, 1, 0, rnd(E.scorch[0], E.scorch[1]) * r);
      else if (nx * nx + nz * nz > 0.25) decals.add('scorch', px, py, pz, nx, ny, nz, rnd(E.scorch[0], E.scorch[1]) * r);
    }
  }

  function muzzle(px, py, pz, dx, dy, dz, weaponClass = 'rifle', heat = 0) {
    const M = T.muzzle[weaponClass] || T.muzzle.rifle, h = Math.max(0, Math.min(1, heat)), L = 1 + h * T.heatSmokeLife;
    for (let i = 0; i < M.flashes; i++) { const o = M.flash * 0.45 * i; glow.spawn(ST.flash, px + dx * o, py + dy * o, pz + dz * o, dx * 2, dy * 2, dz * 2, M.rgb[0], M.rgb[1], M.rgb[2], (M.flash / ST.flash.size) * (1 - 0.3 * i)); }
    glow.spawn(ST.jet, px, py, pz, dx * M.jet / ST.jet.stretch, dy * M.jet / ST.jet.stretch, dz * M.jet / ST.jet.stretch, M.rgb[0], M.rgb[1], M.rgb[2], M.flash / 0.07);
    glow.cone(ST.hotPuff, 3, px, py, pz, dx, dy, dz, 0.35, 2, 5, M.rgb[0] * 0.5, M.rgb[1] * 0.5, M.rgb[2] * 0.5, 0.2, M.flash / 0.07);
    if (M.sparks) glow.cone(ST.spark, M.sparks, px, py, pz, dx, dy, dz, 0.3, 4, 9, M.rgb[0], M.rgb[1], M.rgb[2], 0.3, 0.7);
    const sr = T.smokeRGB;
    if (M.smoke) solid.cone(ST.smoke, M.smoke * (1 + h), px + dx * 0.03, py + dy * 0.03, pz + dz * 0.03, dx, dy + 0.1, dz, 0.45, 0.4, 2.2, sr[0], sr[1], sr[2], 0.15, 1 + h * 0.6, L);
    if (h > 0.05) solid.cone(ST.wisp, M.wisps * h, px, py, pz, dx * 0.1, 0.3, dz * 0.1, 0.3, 0.05, 0.25, sr[0], sr[1], sr[2], 0.1, 1, L); // barrel smoke once it is hot
  }

  function eject(kind, px, py, pz, rx, ry, rz, ux, uy, uz) {
    if (!debris) return;
    const E = T.eject, s = rnd(E.speed[0], E.speed[1]), u = rnd(E.up[0], E.up[1]);
    debris.spawn(kind, px, py, pz, rx * s + ux * u, ry * s + uy * u, rz * s + uz * u);
  }

  function update(dt) { budget = Math.min(B.floorDecalBurst, budget + dt * B.floorDecalsPerSec); }
  return { impact, bloodSpray, wallSpray, bleed, pool, explosion, muzzle, eject, update };
}
