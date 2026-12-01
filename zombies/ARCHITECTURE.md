# Breach Night — architecture contract (realism overhaul)

This file is the contract every module is written against. If you change an interface here, update every caller in the same change. The plan and checklist live in `/REALISM_OVERHAUL_PLAN.md`.

## 1. Ground rules

- **Platform**: WebXR `immersive-ar` in the Meta Quest Browser, three.js **r187** (`lib/three.module.js`), plain ES modules, **no build step**. Quest 3 is the floor. Forward rendering, 4x MSAA from the XR framebuffer, no multiview (every draw call is issued once per eye), no post-processing passes.
- **The camera is sacred**: nothing ever moves, shakes or re-projects the XR camera. Weight comes from weapon physics, haptics, audio and world reaction.
- **No per-frame allocation** in update paths: no `new`, array/object literals, closures, `.map/.filter/.slice`, or string building per frame. Use module-level scratch objects. Each module owns its own scratch vectors (never share temps across modules).
- **Pool and cap everything** that can grow (zombies, corpses, ragdolls, gibs, decals, particles, casings, projectiles, audio voices). Caps come from the active quality tier.
- **Fixed light count**: lights are created once; animate intensity instead of adding/removing (changing the count recompiles every lit material).
- **One material, one kind of object**: never share a material between objects whose program parameters differ (a `Mesh` and an `InstancedMesh` / `SkinnedMesh`, different `receiveShadow`, vertex colours with 3 vs 4 components). three.js then re-evaluates the program for every draw of either object every frame (garbage and CPU; System 6 found the yard's props + trees doing it). Clone the material instead: same program, no thrash.
- **Data-driven**: every tunable number lives in `zombies/data/*.js`, not in logic files.
- **Module identity**: every internal import carries the same `?v=N` query (currently `?v=3`), e.g. `import { ctx } from '../core/ctx.js?v=3'`. A mismatched specifier loads a second copy of the module. `tools/version.mjs` rewrites all of them at release. Node tests import the same files without a query (pure modules must not depend on singletons created elsewhere).
- **Pure modules** (no three.js, no DOM; unit-tested in Node): `room/room.js`, `zombie/skeleton.js`, `data/*`, and any maths helpers. Keep them that way.
- `lib/xrkit.js` is shared with the golf app: do not change the behaviour of its existing exports.

## 2. Mixed-reality rendering contract (verified in Phase 0)

The framebuffer is composited over camera passthrough with **premultiplied alpha**.

- Opaque virtual surfaces must write alpha 1. Black with alpha A dims the real room to (1 − A).
- **Never use `THREE.AdditiveBlending`** for glows, flashes, beams or particles: it adds to framebuffer alpha and so darkens the passthrough behind every sprite. Use `additiveOverPassthrough(material)` from `render/mood.js` (custom blending that leaves alpha untouched).
- `MultiplyBlending` cannot tint passthrough. `ShadowMaterial`-style output (rgb 0, alpha = shadow strength) can.
- Render order (opaque list is drawn before the transparent list; each sorted by `renderOrder`):

| List | renderOrder | What | Notes |
| --- | --- | --- | --- |
| opaque | −1000 / −990 | darkness layers (`mood`) | room planes then full-view fallback |
| opaque | −980 | light-shaft erase (`mood`) | optional |
| opaque | −20 | opening "portal" planes | write alpha 1, `depthWrite: false` |
| opaque | −10 | wall occluders | `colorWrite: false`, depth only |
| opaque | 0 | zombies, guns, props, stations | alpha 1 |
| transparent | 2–4 | decals, light-shaft cards | |
| transparent | 5+ | particles, glow segments | zero-alpha additive |
| transparent | 30–70 | aim dot, prompts, HUD, banner, menu | `depthTest: false` |

- Tone mapping + grade are inline (`THREE.CustomToneMapping`, installed by `installGrade(renderer)` before the first frame). UI/emissive sprites that must not be graded set `toneMapped = false`.
- Depth-sensing occlusion stays optional and off by default (it fights with the held weapon).

## 3. Directory layout (as built)

```
zombies/
  index.html            page, import map, start options
  main.js               boot, XR session, frame loop, room build + stations, economy, projectiles, HUD, menu, wiring
  data.js               barrel re-export of data/* (kept for compatibility)
  gfx.js                legacy procedural textures (TEX), yard portal material, fog colour, geometry merge helper
  room.js               room-scan parsing: walls, real doors / windows, wall-mount slots (pure, unit-tested)
  tune.html / tune.js   desktop tuning inspector for weapon handling (recoil, weight, haptics, reload timings)
  data/
    weapons.js          WEAPONS[] stats + per-weapon overrides; MATERIAL_PEN, BALLISTICS, SHOT_FX, RELOAD_AUDIO
    economy.js          POINTS, PERKS, POWERUPS, DROPS, prices, WALL_ORDER, DIFFICULTY (roundSpec / pickType via data.js)
    zombies.js          ZTYPES (gameplay), HIT_ZONES, LOCOMOTION, ZOMBIE_ATTACKS, ZOMBIE_AI, ZOMBIE_VOICE, GIB_PHYS
    variants.js         VARIANTS (visual), TYPE_VARIANTS, skin / hair / eye palettes, GEAR_LOOK, HORDE_LOOK, BODY_BUILD
    zombieAnim.js       gaits, motion, look, attacks, bash, climb, reactions, anim LOD, zone multipliers, dismember, wounds, gibs, corpses
    handling.js         recoil / weight / two-hand / haptics / reload type per class and per weapon (edited by tune.html)
    gunModels.js        gun model dimensions, anchors, part motion, tier finishes, display LOD, rack sway
    hands.js            hand shape and look, arm IK, poses, belt zones, push-out, gun holds, reach distances
    environment.js      YARD, DRESSING, PROPS, AMBIENCE, ENV_GAME, TRAIL, RACK
    quality.js          QUALITY tiers (low/medium/high/ultra), PERF (governor)
    tuning.js           global feel constants: MOOD, FX_GAME, AUDIO_GAME, FIRE, HANDS
  core/
    ctx.js              shared context singleton + event emitter
    settings.js         persisted user settings (localStorage)
    quality.js          applies a tier, perf monitor, automatic governor, perf HUD data
    audio.js            audio engine (mixer, reverb, voices, occlusion, sample slots); AUDIO_MIX, GUN_LAYERS
  render/
    mood.js             blackout, flashlight, flashes, room shadows, light shafts, environment, tone map + grade
    textures.js         procedural PBR texture sets (RECIPES)
    materials.js        shared material factory (LOOK)
  fx/
    particles.js decals.js debris.js segs.js   pooled effects (*_TUNING at the top of each)
    impacts.js          surface-aware impact API
    index.js            createFx: builds the pools + impacts facade (ctx.fx)
  room/
    yard.js             night yard behind every opening (ground, fence, trees, car, dumpster, lamps, fog, horde card)
    dressing.js         opening detail: glass, splinters, nails, loose boards, rubble, floor / frame decals
    props.js            reactive props on the real floor (bottles, cans, boxes, lantern) + the swinging work light
    environment.js      System 5 glue: builds / disposes the three per room, props ballistics hook, board wear,
                        ambience beds per phase + per opening, reverb zones, work-light flicker on the darkness
    racks.js            System 6: every wall-rack display gun of a room merged into one mesh (sway in the vertex shader),
                        cheap display LOD on low / medium with the nearest rack swapped to full detail
  zombie/
    skeleton.js         18-bone rig, FK/IK, look-at, Verlet ragdoll, hit zones (pure)
    body.js             procedural skinned body + gear meshes, variants, gib meshes
    horde.js            GPU-instanced skinned renderer + skin shader
    anim.js             locomotion, attacks, barricade/climb, reactions
    damage.js           hit zones, wounds, dismemberment, corpses, ragdoll hand-over
    ai.js               state machine, crowd avoidance, spawning, LOD, gibs, creature voice calls
  weapon/
    models.js           gun models with moving parts + PBR wear; loadGunGlb() maps a glTF onto the same parts (API only,
                        nothing loads assets/weapons/*.glb yet)
    handling.js         6-DOF recoil springs, weight/lag, two-hand, shoulder, haptics
    reload.js           manual/assisted reload state machines, chamber tracking
    fire.js             hitscan ballistics: penetration through boards / glass / zombies / props, range falloff
    rig.js              per-hand integration: models + handling + reload + hands, grabs, reload gestures, part state,
                        barrel heat, reload foley + haptics (projectiles, cone/beam/chain still in main.js)
  player/
    hands.js            hand meshes + poses, arm IK, wall push-out, belt slots
  game/
    debug.js            the debug / test gallery page (layout, tabs, buttons; owns no game state)
    debugTools.js       its actions on the live game + the hit-zone capsule and room-plane debug draws (System 7)
  assets/               optional drop-in assets (see assets/README.md); the game runs without any of them
```

Not built (planned in Phase 0, still in `main.js` or absent): `room/build.js` and `room/stations.js` (room build, boards and
wall stations are `main.js` `buildRoom` / `buildStations`), `game/rounds.js economy.js powerups.js hud.js menu.js` (all in
`main.js`), `zombie/voice.js` (creature calls live in `zombie/ai.js` + `core/audio.js`) and `zombie/assets.js` (the zombie
GLB loader: not implemented, the procedural body is the only body).

## 4. Shared context (`core/ctx.js`)

```js
export const ctx = {
  THREE, renderer, scene, camera, controllers,
  audio, mood, settings, quality,            // set at boot
  G, R, opt,                                 // game state, room, page options (same objects the tests see)
  hands: [], zombies: [],                    // live arrays, never reassigned
  headPos, headDir,                          // THREE.Vector3, refreshed at the top of every frame
  time: { t: 0, dt: 0, game: 0 },            // wall seconds, clamped frame dt, game seconds (frozen while paused)
  fx: {},                                    // effect pools + impacts facade
  fn: {},                                    // late-bound game functions (see below)
  on(name, cb), off(name, cb), emit(name, a, b, c),   // tiny synchronous event bus (no payload objects in hot paths)
};
```

`ctx.fn` holds functions whose call graph is cyclic, registered by whichever module owns them:
`hurtZombie(z, amount, opts)`, `killZombie(z, opts)`, `maybeDrop(z)`, `hitPlank(op, plank, amount)`, `fuseTick(pos)`, `prewarm(root)` (System 6, main.js: compiles the shader programs a governor step-down can switch to, for `root` or the whole scene; weapon/rig.js calls it for every gun model it builds), System 5 hooks `rayProps(origin, dir, maxT) -> t` (with `rayProps.hit = { p, n, surface, pen, prop }`) and `hitProp(prop, point, dir, power)` (registered by `main.js` from `room/environment.js`), `explode(pos, radius, dmg, color, hand)`, `hurtPlayer(amount, fromPos)`, `award(points, atPos)`, `wallHit(origin, dir, maxT)`, `rayZombies(origin, dir, range, fat)`, `say(title, sub, secs, color)`, `giveWeapon(wi, hand)`, `equip(hand, slot)`, `interact(station, hand)`, `repairPlank(p)`, `repairAll()`, `newGame()`, `gameOver()`, `clearField()`.

Events (emit sparingly; arguments are positional):
`sessionStart(mode)`, `sessionEnd()`, `roomBuilt()`, `roundStart(n)`, `shot(hand, weapon)`, `impact(surface, pos, normal, dir, power)`, `zombieHit(z, zone, amount)`, `zombieKilled(z, opts)`, `playerHurt(amount)`, `purchase(station)`, `settingsChanged(key)`, `qualityChanged(tierName)`, `reload(hand, step)` (every reload.js event of a hand's gun: mag_out, mag_in, slide_back, dry_fire …).

`ctx.R.pushPlanes`: the scanned wall panels (openings left out) and the floor as push-out planes `{ centre, normal, halfW, halfH, axis }` for held guns and hands; `weapon/rig.js` adds one plane per live board each frame.

## 5. Settings and quality

`ctx.settings` (persisted under `localStorage['breach-night-settings']`; the existing key `breach-night-best-round` is untouched):

| Key | Values | Default |
| --- | --- | --- |
| `quality` | `auto`, `low`, `medium`, `high`, `ultra` | `auto` |
| `refresh` | `'72'`, `'90'` (Hz asked of the headset when the browser lists it; re-asked when changed mid-session) | `'72'` |
| `difficulty` | `easy`, `normal`, `insane` | `normal` |
| `blackout` | 0–0.85 (Off / Dim / Dark presets) | 0.45 |
| `flash` | 0–1 muzzle/explosion flash strength on the real room | 0.6 |
| `flashlight` | bool | true |
| `reload` | `manual`, `assisted` (the desktop preview is always assisted) | `manual` |
| `weight` | `weighted`, `direct` (1:1 guns) | `weighted` |
| `arms` | `hands`, `arms` | `arms` |
| `aimDot` | bool | false |
| `floor` | `hard`, `carpet`, `wood` (footstep and casing sounds) | `hard` |
| `perfHud` | bool | false |
| `volume` | 0–1 | 0.8 |

`ctx.quality` is the live tier object from `data/quality.js`:

```js
{ name, renderScale, foveation, shadows /*0 off,1 on*/, shadowMap, env /*PMREM on*/, maxZombies, corpses, ragdolls,
  particles /*multiplier*/, decals, gibs, casings, glowSprites, shafts, darknessRoom /*per-plane lit darkness*/,
  hrtfVoices, voices, reverb, animLodNear, animLodFarHz, bodyLod /*distance to switch*/,
  lod0Max /*most full-detail bodies (the nearest)*/, lod1Shadow /*LOD1 bodies, gear, gibs cast shadows*/,
  handDetail /*'high'|'low'|'min' glove + sleeve mesh*/, rackDetail /*0 cheap rack LOD, 1 full*/, textures /*'low'|'medium'|'high'*/ }
```

`renderScale` only applies when a session starts; `textures` and the glove / gun / skin shader sample counts at load or when chosen in the settings. `foveation` and everything else apply immediately. The governor in `core/quality.js` steps `auto` down a tier when the 3-second average frame time exceeds the refresh budget (1.15 x 13.9 ms at 72 Hz, 11.1 ms at 90 Hz), and never steps up during a round. A step must never link a shader program (System 6): everything it changes is a count, a distance, a uniform, a geometry swap or a `castShadow` flag, and the programs that do differ between tiers (lit materials without the flashlight shadow map, the darkness shader's flash-point / opening counts) are compiled ahead by `ctx.fn.prewarm` after every room build, quality choice and gun build while the quality setting is `auto` (~77 programs at the scan end on the emulated Quest 3, since `renderer.compile` also walks hidden objects); their first use (link status, uniform locations) is taken by `finishPrewarm` in the following frames, up to 4 per frame once the driver reports the link done. `test/perf.measure.mjs` scenario `XR_G_govstep` checks it. The perf HUD (`settings.perfHud`) shows the frame interval against the budget, the main-thread ms of the frame callback, draw calls / triangles (both eyes, shadow pass included) and the programs linked since the session started.

## 6. Zombies

- **Skeleton** (`zombie/skeleton.js`, already written and tested): 18 bones, model space Y up / faces +Z / left = +X. Bone indices: 0 hips, 1 spine, 2 chest, 3 neck, 4 head, 5 jaw, 6 upperArmL, 7 foreArmL, 8 handL, 9 upperArmR, 10 foreArmR, 11 handR, 12 thighL, 13 shinL, 14 footL, 15 thighR, 16 shinR, 17 footR. Poses are model-space delta rotations; `solvePose(rig, pose, out, offset)` writes 18 skinning matrices.
- **Renderer** (`zombie/horde.js`, from the Phase 0 spike): one instanced draw call for all bodies. Bone matrices live in an RGBA32F texture, one row per instance. Per-instance: skin tint, cloth A, cloth B, params (decay, blood, eyeGlow, fog), four bind-space wounds. Vertex attribute `hordeRegion`: 0 skin, 1 shirt, 2 trousers, 3 shoes, 4 plain (teeth, hair), 5 eyes. The full body uses 14 of the 16 available vertex attributes: **do not add attributes**. Gear and LOD bodies are extra layers sharing the bone texture.
- **Zombie record** (one per pool slot, in `ctx.zombies`; fields the rest of the game may read):
  `i, state ('dead'|'approach'|'bash'|'enter'|'hunt'|'dying'), typeName, type, variant, op (opening), pos (Vector3, feet), yaw, depth, lat, hp, speed, scale, pose (skeleton pose), head/chestA/chestB (Vector3 world, kept for compatibility), frozen, chill, burn, slow, fuse, fuseDmg, lastHand, severed (bitmask), crawling (bool), fog`.
  `state` strings and `typeName` values are used by tests and must not change.
- **Damage entry point** stays `ctx.fn.hurtZombie(z, amount, opts)` with `opts = { head, zone, bone, point, dir, power, hand, melee, silent, noPoints }`. `dir` and `power` now drive hit reactions, wound placement and the ragdoll impulse.
- **Ray query** stays `ctx.fn.rayZombies(origin, dir, range, fat)` returning a reused array of reused hit records `{ z, t, head, zone, bone, px, py, pz }` sorted by `t`.
- Hit-zone damage multipliers live in `data/zombies.js` (`HIT_ZONES`; per damage kind `data/zombieAnim.js` `ZONE_MULT`): head 2.5, torso 1, arms 0.75, legs 0.75 for bullets.

## 7. Weapons and hands

- Guns stay parented to the controller **target-ray** space (barrel along −Z); gun space (data/gunModels.js) = ray space with the origin at the top of the pistol grip. `weapon/handling.js` writes the gun's pose relative to the ray (lag, recoil, two-hand aim); the push-out correction is added on top (at most `PUSH.maxShift` = 11 cm of slide off the controller; past that the gun pitches about its grip into a high / low ready, data/hands.js `PUSH`); the muzzle (`h.mz / h.md / h.mu / h.mr`, world) is read from that final pose. Held guns, gloves and sleeves cast no shadows (they are always behind the muzzle flashlight). Hand meshes (`player/hands.js`, world-space bones under the scene root) attach to the gun anchors; blades and carried magazines sit in **grip** space via `hands.holdPose`. Grip pose in ray space on Touch Plus: position (∓0.004, −0.016, +0.050) m, pitch +45°, yaw ±7° — kept in `data/tuning.js`, not hard-coded.
- Controller mapping: `buttons[0]` trigger (analog), `[1]` grip (analog), `[3]` stick click, `[4]` A/X, `[5]` B/Y; `axes[2..3]` stick. Do not rely on the menu button or thumbrest. Haptics: `gamepad.hapticActuators[0].pulse(0..1, ms)`, one actuator per controller.
- **Recoil never touches aim input**: it offsets the gun model and the muzzle transform derived from it, so recoil does move where the next shot goes, exactly as much as it moves the gun.
- Inventory item shape stays `{ wi, tier, ammo, reserve }` plus `chambered` (bool). `ammo` counts rounds in the magazine. `magOf`, `reserveMax` (now exported by weapon/reload.js), `dmgOf` keep their meaning; `fill(it)` = full magazine + chambered + full reserve (buys, Max Ammo, Overclock). Never call `fill` on a HELD item directly: its reload machine (magazine out, slide locked / held, cylinder open) lives on the hand. Use `main.js` `refill(it)` (release → fill → re-equip) or `rig.resetReload(h, fill)` (abort → fill → re-attach, keeps the model and a two-hand grip; Max Ammo). Replacing `G.inv` (new game) must release the hands first (`clearField` does). Every shot calls `reload.consumeRound`, continuous weapons `consumeAmount`; `reload.canFire` gates the trigger.
- Hand slots: `h.slot = -1` is a free hand (thumbstick flick up / `H` on the desktop). GRIP priority: an empty hand at the other gun's `gripSupport` = two-hand hold; a free or blade hand at a belt zone / the slide while that gun needs it = reload work; otherwise buy / repair (`h.gripUsed` tells main.js the rig used the squeeze).
- Frame order: `readInput` → `rig.pre(dt, playing, cam)` (poses, grabs, reload gestures) → `updateHand` per hand (trigger, melee, buying) → `rig.post(dt, t, playing)` (reload timers, part state, heat smoke, hands and arms).
- Weapon data additions (all optional with defaults per class): `recoil { kick, rise, yaw, roll, spring, damping, pattern, buildup, recovery }`, `handling { mass, lag, twoHand, stockLen }`, `haptic { main, support, ms, auto }`, `audio { preset, sample }`, `reloadType ('mag'|'revolver'|'shell'|'cell'|'box'|'none')`, `ballistics { penetration, falloffStart, falloffEnd }`, `grips { main, support, magwell, slide }`.

## 8. Audio (`core/audio.js`)

One engine instance at `ctx.audio`. Game code calls named events; it never builds node graphs.

```js
ctx.audio.play(event, x, y, z, { gain, pitch, occlusion, variant, priority })   // one-shots; x/y/z omitted = non-positional
ctx.audio.gunshot(weapon, x, y, z, { tier, indoor })                             // layered shot
ctx.audio.loop(event, opts) -> handle; handle.set(x, y, z, occlusion, gain); handle.stop()
ctx.audio.setListener(camera); ctx.audio.setReverb('indoor'|'outdoor', amount); ctx.audio.resume()
ctx.audio.startAmbience({ room, wind, horde }); ctx.audio.setAmbience(levels); ctx.audio.setOpenings([{ x, y, z, open }]); ctx.audio.ambienceOn
```

`play` also takes `send` (reverb send override): zombies outside in the yard use `AMBIENCE.yardSend` instead of the room's send (the reverb "zone" of a source). Ambience beds and the room's reverb level are driven only by `room/environment.js` (phases menu / intermission / wave / waveLate / over, one wind + horde bed per opening muffled by the boards left).

Voices are capped (`quality.voices`), only the nearest `quality.hrtfVoices` use HRTF. Recorded samples in `assets/audio/` override synthesis per event when present (manifest in `assets/audio/manifest.json`).

## 9. Invariants (do not break)

- Economy: `POINTS` hit 10 / kill 60 / head 100 / melee 130 / plank 10 / nuke 400 / start 500; Carpenter pays 200; crate 950; Overclock 5000 then 10000 with damage ×2 then ×3.2 and magazine ×1.5; ammo refill `round(price × 0.4 × (tier ? 3 : 1) / 50) × 50`; 21 weapons with their prices and crate flags.
- Perks: Iron Skin (HP 220), Quick Hands (reload ×0.5), Overdrive (rpm ×1.33), Second Wind (one revive at 50% with a shockwave, then re-buyable), Deep Pockets (4th gun). Reset in `newGame`.
- Bag: 3 guns + 1 blade; a new blade replaces the old; when full a new gun replaces the gun in the buying hand.
- Crate result chosen at purchase, delivered after 2.4 s of game time. Power-ups: 4.5% per kill during a wave, max 3 per round, 22 s life, 25 s buffs. Nuke kills roll no drop and set off no bloater (deliberate since the overhaul: the baseline chained both).
- Round loop: `roundSpec`/`DIFFICULTY` formulas; states `menu/scan/intermission/wave/over`; intermission 6 s then 9 s; zombies stay outside the wall plane until the boards are gone.
- Save data: `localStorage['breach-night-best-round']`.
- URL params: `?bot` (self-playing desktop preview), `?debug=1` (open the debug / test gallery at boot). Test hook `window.__z` keeps the fields the tests use (`G, R, zombies, hands, WEAPONS, WI, opt, menu, interact, giveWeapon, equip, newGame, applyScan, spawnZombie, THREE, scene, camera, renderer, room, alive`, plus `debug`, `ctx`, `settings`, `zs`, `rig`, `perf` used by the newer tests).
- No console errors or warnings introduced.

## 10. Debug / test gallery

`game/debug.js` draws the page on the in-headset menu panel; `game/debugTools.js` implements its actions. Reached from
Settings > "Debug / test gallery", or straight from boot with `?debug=1` (after the room scan in a headset, after "Desktop
preview" on a computer). While the page is open the world keeps running behind it (zombies walk, bodies fall) even if the
game is paused; the hands do not fire. Actions that need a game (spawns, round, weapons, points) start one from the menu
and leave it paused behind the page. Session overrides live in `main.js` `dbgFlags` (`god`, `infiniteAmmo`, `timeScale`,
`noShadows`, `blackoutOff`), are read every frame and are never saved; flashlight, perf HUD and quality are the real
settings. `zombie/ai.js` adds `z.hold` (a gallery "frozen" spawn: stands, takes hits, never walks or attacks) and
`zs.forceRagdoll` (one-shot: the next body is a ragdoll past the tier's cap). `window.__z.debug = { tools, page, flags }`.

## 11. Testing

- Dev server: `python3 -m http.server 8767` from the repo root (game at `/zombies/`). Headless Chromium runs SwiftShader
  (a CPU rasteriser) and the game clamps `dt` to 50 ms, so game time runs slow: **browser tests use a 480×270 viewport**
  and wait on game state, not wall-clock sleeps.
- The suite, the commands and what each covers are listed in `/README.md` ("Tests"). Every system leaves all of them
  passing with zero page errors.
- XR tests drive a real WebXR session through Meta's IWER emulator (Quest 3 profile, synthetic room scan); they need
  `node_modules/iwer` in the folder passed as their first argument.
