// Breach Night effects facade: builds every pooled effect system once and drives them together.
//
//   const fx = createFx(scene, ctx.quality);   // ctx.fx = fx
//   fx.update(dt); fx.setQuality(q); fx.clear(); fx.dispose();
//   fx.solid / fx.glow  ParticleSystem (emit/burst/spawn/cone/bloom)     fx.dust   DustMotes (setCenter/setShaft/clearShaft)
//   fx.decals  DecalPool (add/addV)   fx.debris  DebrisPool (spawn/spawnV/setPlanes)   fx.segs  SegPool (seg/bolt)
//   fx.impacts impact/bloodSpray/wallSpray/bleed/pool/explosion/muzzle/eject
//   fx.setFloor(y), fx.setAmbient(r,g,b), fx.setSpot(...), fx.setSpotFrom(spotLight, gain), fx.embers(x,y,z, radius, n)
// Draw calls: solid 1, glow 1, dust 1, decals 1, segs 0-1, debris 0-6 (one per shape with something alive).
import { ParticleSystem, DustMotes, emitEmbers, setFxAmbient, setFxSpot, setFxSpotFrom, PARTICLE_TUNING } from './particles.js?v=3';
import { DecalPool } from './decals.js?v=3';
import { DebrisPool } from './debris.js?v=3';
import { SegPool } from './segs.js?v=3';
import { createImpacts, IMPACT_TUNING } from './impacts.js?v=3';

export function createFx(scene, quality, { onSound = null } = {}) {
  const solid = new ParticleSystem(scene, { glow: false, cap: PARTICLE_TUNING.solidCap });
  const glow = new ParticleSystem(scene, { glow: true, cap: PARTICLE_TUNING.glowCap });
  const dust = new DustMotes(scene), decals = new DecalPool(scene), debris = new DebrisPool(scene), segs = new SegPool(scene);
  const sound = { fn: onSound };
  const impacts = createImpacts({ solid, glow, decals, debris, onSound: (k, x, y, z, p) => { if (sound.fn !== null) sound.fn(k, x, y, z, p); } });
  const fx = {
    solid, glow, dust, decals, debris, segs, impacts,
    /** Route impact / debris sounds: fn(kind, x, y, z, power). */
    setSoundHandler(fn) { sound.fn = fn || null; },
    update(dt) { solid.update(dt); glow.update(dt); dust.update(dt); decals.update(dt); debris.update(dt); segs.update(dt); impacts.update(dt); },
    setQuality(q) { solid.setQuality(q); glow.setQuality(q); dust.setQuality(q); decals.setQuality(q); debris.setQuality(q); segs.setQuality(q); },
    clear() { solid.clear(); glow.clear(); decals.clear(); debris.clear(); segs.clear(); },
    dispose() { solid.dispose(); glow.dispose(); dust.dispose(); decals.dispose(); debris.dispose(); segs.dispose(); },
    setFloor(y) { solid.floorY = glow.floorY = debris.floorY = IMPACT_TUNING.floorY = y; },
    setAmbient: setFxAmbient, setSpot: setFxSpot, setSpotFrom: setFxSpotFrom,
    embers(x, y, z, radius, n) { emitEmbers(glow, x, y, z, radius, n); },
    /** Pool usage for the perf HUD / tests (allocates: not for the frame loop). */
    stats() { return { solid: solid.live, solidCap: solid.cap, glow: glow.live, glowCap: glow.cap, dust: dust.count, decals: decals.caps, debris: debris.live, debrisCaps: debris.caps, segs: segs.live, segCap: segs.cap }; },
  };
  fx.setQuality(quality);
  return fx;
}
