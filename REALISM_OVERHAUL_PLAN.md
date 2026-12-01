# Breach Night — Realism Overhaul Plan

Living document. Status key: `[ ]` not started · `[~]` in progress · `[x]` done and tested · `[!]` done but needs headset check · `[-]` not applicable / deferred (reason given).

Rollback point for everything below: branch `backup/pre-realism-overhaul` (commit `a84ca75`).

---

## 0. Audit

### 0.1 What this project actually is

| Question | Answer |
| --- | --- |
| Engine | WebXR + three.js **r187** (vendored in `lib/`), plain ES modules, no build step |
| Renderer | `THREE.WebGLRenderer` (WebGL2), single-pass **forward** rendering, MSAA from the XR framebuffer |
| XR stack | Raw WebXR Device API through three's `WebXRManager`; session mode `immersive-ar` (passthrough) with `local-floor`, optional `plane-detection`, `mesh-detection`, `anchors`, `depth-sensing` |
| Target | Meta Quest Browser, standalone. **Quest 3 is the performance floor.** |
| Hosting | Static files on GitHub Pages (`gh-pages` branch of `amertz-png/Home`) |
| Game | Mixed-reality round-based zombie survival: zombies enter through the real doors and windows in the headset's room scan; points buy wall weapons, perks, Mystery Crate rolls and Overclock upgrades |

There is no Unity/Unreal editor, no ScriptableObjects, no lightmapper and no post-processing stack. Every item in the brief is mapped to its closest real equivalent on this platform in section 0.3, and anything with no equivalent is listed in section 9.

### 0.2 What exists and what is weak (before the overhaul)

| System | Where it lived (pre-overhaul) | What it did | What was weak |
| --- | --- | --- | --- |
| Player rig | `lib/xrkit.js` `Controllers`, `main.js` `makeHand` | Guns glued to the controller ray pose; a dark ellipsoid for a glove | No hands or arms, no two-handed grip, no weight or inertia, no damage direction |
| Weapons | `data.js`, `main.js` fire/reload/animate, `gfx.js` models | 21 weapons; hitscan, projectile, cone, beam, chain, melee; timer reload with a canned animation; two 1-D recoil springs on the mesh only | Recoil never moved the shot; synthetic noise for gunshots; untextured extruded models; bullets passed through boards; one identical hit reaction for every calibre |
| Zombies | `gfx.js` `Horde`, `main.js` AI | 9 rigid flat-shaded segments per zombie, instanced; one head sphere + one body capsule; straight-line chase; instant-damage swipe with no wind-up; canned fall-over death | No skinning, no textures, no hit zones, no dismemberment, no ragdoll, shot direction ignored, feet slide |
| Materials | `gfx.js` | Lambert/Phong with vertex colours; five canvas textures | Nothing physically based, no normal/roughness detail, no environment reflections |
| Lighting | `main.js` | Hemisphere + two fixed directionals + one point light for flashes | Unrelated to the real room, no shadows, room at full brightness |
| Post / tone mapping | none | `NoToneMapping` | No tone curve or grade |
| Particles / decals | `gfx.js` pools | Square-ish point sprites, wall bullet holes, floor blood | One hole type, glows used a blend mode that darkens passthrough, every buffer re-uploaded every frame |
| Audio | `lib/xrkit.js` `Sfx` | Oscillator tones and noise bursts, HRTF panner per sound | Thin, no layering, no reverb, no occlusion, unbounded node creation |
| Room | `room.js`, `main.js` | Parses scan planes into walls and real doors/windows; depth-only wall occluders; boarded openings; yard shader | Solid. Station layout random and often incomplete; rescans leaked GPU memory |
| Economy / rounds / menu | `main.js` | Points, wall buys, crate, Overclock, perks, power-ups, rounds, in-headset menu and tutorial | Working. Several bugs (section 0.5) |

Measured before the overhaul (headless, software renderer): 69–73 draw calls and ~41k triangles per frame on desktop; 142–146 draw calls and ~81k triangles in an emulated Quest session (both eyes). All 32 zombie slots were submitted every frame even with no zombies alive.

### 0.3 How the brief maps onto a mixed-reality WebXR game

| Brief asks for | What it means here | Decision |
| --- | --- | --- |
| PBR materials everywhere | `MeshStandardMaterial` + procedural albedo/normal/roughness/AO sets, patched for per-instance data | Do it |
| Baked GI / lightmaps for static geometry | There is no static level: the "map" is the player's real room. Nothing to bake | Replace with image-based lighting (PMREM environment) + real-room light estimation where the browser offers it |
| Light probes / reflection probes | One PMREM environment acts as both for all dynamic objects | Do it |
| Real-time shadow lights | Weapon flashlight (spot, shadowed) + muzzle-flash light; virtual shadows cast onto the **real** floor and walls through shadow-receiver planes built from the room scan | Do it, quality-gated |
| Darker, moody atmosphere | Passthrough cannot be re-lit, but it **can be dimmed**: draw darkness with partial alpha over the real room, cut open by the flashlight cone and by muzzle flashes | Do it ("Blackout" setting) |
| Post-processing | A full-screen pass costs a full extra resolve per eye on Quest. ACES + colour grade is done **inside the material shaders** instead (custom tone-mapping chunk); bloom is faked with additive glow sprites | Do it without a post pass |
| SSAO | Not affordable in the Quest browser | Replaced by baked vertex AO + contact shadows; listed in section 9 |
| Motion blur / chromatic aberration / head-locked grain / DoF | Never added | Confirmed absent |
| Volumetric fog / light shafts | Fake light-shaft cards + drifting dust at each opening; analytic fog on the yard | Do it |
| Decals per surface type | Surface types here: real wall (plaster), wood (boards, frames, crate), metal (wall stations), glass (window panes), flesh | Do it, pooled and capped |
| MSAA 4x | Already what the XR framebuffer provides; verified in Phase 0 | Keep |
| Quality menu | Low / Medium / High / Ultra scaling shadows, render scale, particles, decals, glow, max zombies, ragdolls | Do it |
| Higher-detail rigged zombie meshes | No assets exist in the project. Build a GPU-skinned procedural humanoid as the default **and** a GLB drop-in pipeline with named slots | Do both; asset list in section 8 |
| 4 variants + per-instance randomisation | Civilian, worker, soldier, heavy; per-instance skin tone, decay, tints, blood, grime, missing parts as instanced shader parameters (one draw call) | Do it |
| Skin shader, eyes | Patched standard material: subsurface tint, rot/vein mask, accumulating blood, wet specular, emissive eyes | Do it |
| Hit zones, dismemberment, wound decals, hit reactions, ragdoll deaths | All done on the skinned rig: capsule zones per bone, bone-scale dismemberment + gib pool, wound points in bind space, spring flinch, Verlet ragdoll started from the live pose | Do it |
| Locomotion sets, foot IK, look IK, barricade/vault animation, attack variety, crowd avoidance, LOD | Procedural animation on the skeleton with planted-foot IK | Do it |
| Detailed guns with moving parts | Procedural models gain separate slide/bolt, magazine, trigger, hammer, safety, charging handle, port cover; PBR wear; GLB slots | Do it |
| Two-handed grip, manual reloads, chambered round, hand poses | Do it. Manual reload is the default with an "Assisted" option |
| Recoil that moves the gun, never the camera | 6-DOF spring-damper on the gun only, per-weapon data, pattern + build-up, one- vs two-handed, shoulder detection, haptics | Do it |
| Shot VFX, ballistics, layered gun audio | Do it; audio is synthesised with drop-in sample slots |
| Upper-body avatar with arm IK | Gloved hands + forearms/upper arms solved from head and controller poses (toggleable — in passthrough the player can also see their real arms) | Do it |
| Weighted weapon handling | Spring-follow lag scaled by weapon mass, with a "1:1" option | Do it |
| Physical hands that do not clip | Guns and hands are pushed out of scanned walls and barricades | Do it |
| Melee | Velocity-based blade damage with zones and dismemberment | Do it |
| Comfort vignette for smooth locomotion | The game is room-scale with no artificial locomotion or turning | N/A — nothing moves the camera |
| Environment detail pass | The room is real. Detail goes into the yard outside, the barricades, breakable glass, reactive props at the openings, wall stations | Do it |
| Hold native refresh rate, profile before/after | No headset in the build environment. Proxy metrics (draw calls, triangles, JS frame time) are logged before/after; an in-headset perf HUD and an automatic quality governor are added | Do it; real numbers need the headset |
| Data-driven tuning exposed in the editor | Tuning lives in `zombies/data/*.js`; a desktop tuning inspector page edits it live and exports it | Do it |
| Test scene / debug menu | In-headset debug page: spawn any variant, grant any weapon, toggle systems | Do it |

### 0.4 Decisions made without asking (reasonable calls)

1. **Stay on WebXR/three.js.** Porting to a native engine would discard the working game and the zero-install delivery to the headset.
2. **Default loadout becomes pistol in the right hand, left hand empty** (machete on the belt, reached with the weapon-swap button). An empty hand is required for two-handed grip and manual reloads. Dual-wielding still works.
3. **Manual reload is the default**, with "Assisted" (one-button, animated) in Settings.
4. **Passthrough dimming ("Blackout") defaults to a moderate level** with a weapon light, and muzzle flashes briefly light the room. A "Flash intensity" setting limits this for photosensitive players.
5. **No full-screen post-processing pass.** Tone mapping and grade run in-shader.
6. **Hit-zone multipliers**: head 2.5 (unchanged), torso 1.0, arms 0.75, legs 0.75. Points values and prices are unchanged.
7. **No copyrighted or ripped assets.** Anything not clearly redistributable is used for local pipeline tests only and listed in section 8 for the owner to source.

### 0.5 Phase 0 findings

**Platform facts that shape the plan** (from spec/source reading and emulator runs — nothing here was run on a headset):

- Quest Browser has **no light estimation**, so real-room lighting cannot be sampled. Lighting is authored, with a brightness setting.
- **No multiview** in three.js r187: every draw call is issued once per eye. Draw-call count is the main CPU cost, so instancing matters more than triangle count. Working budget: ≤ ~150 draw calls per frame in the headset (both eyes), ≤ ~300k triangles per eye.
- **Resolution cannot change mid-session**; render scale applies when a session starts. Fixed foveation can change at any time and is the cheap GPU lever.
- 4x MSAA is already what the XR framebuffer uses.
- Framebuffer alpha composites over passthrough as premultiplied alpha. **Black with partial alpha dims the real room**, and a shadow-only material darkens the real floor. three's stock additive blending also writes alpha, which darkens the room behind every glow — the old build did this everywhere.
- Controller mapping, grip-versus-ray pose (45° pitch, ~5 cm offset) and haptics (`hapticActuators[0].pulse`, one actuator) are known; the menu button is not exposed.
- Room-scan labels are exactly `wall`, `door`, `window`, `floor`, `ceiling`. A second `initiateRoomCapture()` in one session is expected to be refused, so "Rescan" may need leaving and re-entering.
- Depth-sensing occlusion works but would also hide the held gun behind the player's real hand; it stays optional.
- Audio: moving HRTF voices are about 15x the cost of plain panning. Cap HRTF to the nearest few voices and use one shared reverb.

**Prototypes built and verified in Phase 0**

| Prototype | Result |
| --- | --- |
| GPU-instanced skinned horde | 32 individually posed, tinted, wounded, dismembered zombies in **one draw call** (plus one in the shadow pass); output matches three's own skinning to 1/255 per pixel; 62 automated checks pass |
| Room darkening + lighting | Darkness layers lit by a flashlight cone, muzzle flashes and window light pools; virtual shadows on the real floor and walls; ACES + grade with no post pass; procedural night environment; light-shaft cards. 75 pixel checks + 9 in an emulated stereo session pass |
| Skeleton / IK / ragdoll maths | 18-bone rig, FK, two-bone IK, look-at, Verlet ragdoll that takes over from the live pose, hit-zone ray test; dependency-free and unit-tested |
| Audio engine | _pending_ |
| Performance harness + baseline | _pending_ |

**Bugs found in the pre-overhaul build** (fixed during the Foundation step unless noted)

1. Power-ups could be collected two or three times in one frame (Carpenter paid 400 instead of 200).
2. Crawlers reached through intact boards (fixed with the new zombie rig).
3. Buying the Plasma Edge with the gun hand left both hands on the same weapon.
4. Fire rate was quantised to the frame rate (850 rpm delivered ~720 at 72 Hz).
5. Rescans leaked geometries and textures.
6. The wall-station layout was random; some weapons and perks never appeared and small rooms often had no Overclock bench.
7. Game time ran slow below 20 fps (only affects the headless tests).
8. Buff and regen timers kept running while paused.
9. Shot direction was computed and then discarded (fixed with the new damage system).
10. A zombie spawned in a reused slot was hittable at the previous corpse's position for one frame.
11. `wallHit` let bullets escape through an opening even when a duplicate wall plane was in front of it, and ignored floor and ceiling.
12. Ending the session did not clear the field or the pause state.
13. Nuke kills chained bloater explosions for points and rolled for drops.
14. Smaller text and tier-scaling slips.

---

## Execution order and checklist

Each numbered system is one commit (or a short run of commits) so it can be reverted on its own.

- [x] **Phase 0** — audit, capability research, tech spikes, baseline metrics, this plan
- [x] **F. Foundation** — split `zombies/main.js` into modules behind a shared context with no behaviour change; move tuning into `zombies/data/`; settings store
- [!] **1. Graphics and rendering** — done and tested in headless Chromium and the IWER emulator; look and GPU cost need a headset (section 1)
- [!] **2. Zombies** — done and tested in headless Chromium and the IWER emulator; motion feel, attack readability and GPU cost need a headset (section 2)
- [!] **3. Guns** — done and tested in headless Chromium and the IWER emulator (manual reload and two-hand grip driven with emulated controllers); feel, haptics, fit and GPU cost need a headset (section 3)
- [!] **4. Player body** — done and tested in headless Chromium and the IWER emulator; hand fit against real hands, arm comfort and GPU cost need a headset (section 4)
- [!] **5. Environment polish** — done and tested in headless Chromium and the IWER emulator; the look over passthrough, the ambience mix and GPU cost need a headset (section 5)
- [!] **6. Performance pass** — done and measured in headless Chromium and the IWER emulator (draw calls, triangles, programs, garbage, JS cost); GPU frame time and the 72 / 90 Hz hold need a headset (section 6)
- [x] **7. Verification, debug menu, final report** — debug gallery wired into the game and tested; full suite run twice, perf harness run, end-to-end play-through in the desktop preview and the IWER emulator; docs brought up to date (section 7). Section 9.1 is the checklist for the first headset session

Detailed per-system task lists are written in at the start of each system.

---

## 1. Graphics and rendering

### What was done

| Area | Result | Where |
| --- | --- | --- |
| Tone map + grade | ACES + desaturate / contrast / split-tone inside every material (`CustomToneMapping`), no post pass. Installed before the first frame. Canvas UI, glow strips and the aim dot are `toneMapped: false` | `render/mood.js` `installGrade`, `setGrade` |
| Environment | Procedural night interior painted into a 128×64 half-float equirect and PMREM-filtered at load (no download). Gated by `quality.env`; with `env 0` the hemisphere fill is raised instead. Only switched from the settings menu, never by a governor step | `render/mood.js` `makeNightEnvironmentEquirect`, `main.js` `applyEnvironment` |
| Light rig | Fixed, created once: dim cool hemisphere, one soft moonlight directional (no shadow), the weapon flashlight (`mood.spot`, shadow-casting per tier) and one flash point light (`mood.point`). The old flash PointLight, rim light and bright key are gone | `main.js` top, `render/mood.js` |
| Flashes | Every muzzle flash, explosion, nuke and power-up goes through `mood.addFlash` / `mood.flash`, scaled by Settings › Flash intensity. Flashes light virtual objects and lift the darkness on the real room | `main.js` `fireWeapon`, `explode`, `collectDrop` |
| Blackout | Darkness drawn over passthrough (alpha = blackout × (1 − light)) on the scanned walls/floor/ceiling plus a full-view fallback; flashlight cone, flash points and window light pools cut into it, and the flashlight shadow is computed on the real room. `setPassthrough(true)` only in immersive-ar; the desktop preview and immersive-vr blend it over the grey backdrop instead | `render/mood.js`, `main.js` `roomLighting`, `enter`, `startDesktop` |
| Light shafts | Moonlight shaft cards + matching floor pools at every opening (card count = `quality.shafts`, pools off when 0), dust motes light up inside the shafts and the flashlight cone | `main.js` `roomLighting`, `fx/particles.js` `DustMotes` |
| Flashlight | On the gun in the main hand (right when connected; the other hand when the main hand holds a blade and the other a gun), from the muzzle along the barrel. Toggle: thumbstick flick down on that hand; `L` on desktop; Settings › Flashlight | `main.js` `lightHand`, `updateLighting` |
| Shadows | Zombies, planks, frames, crate, bench, guns and the glove cast into the flashlight shadow map when `quality.shadows` is on (1024 map, every 2nd frame on medium; off on low). The blob shadow under each zombie stays as grounding | `main.js` `applyCasters`, `gfx.js` |
| Materials | PBR everywhere in the room and hands: timber planks (plank-band UVs), frame wood (grain UVs), glass shards, crate wood, painted-metal bench and station backing plates (one merged mesh), triplanar gunmetal / brushed steel / polymer / wood with baked edge wear on held guns, triplanar PBR wall display guns, leather glove, PBR projectiles. Still Lambert: the old zombie horde (replaced by system 2) | `render/materials.js`, `render/textures.js`, `gfx.js` `pbrFor`, `bakeModel` |
| Blending | No `THREE.AdditiveBlending` left: the singularity ring uses `additiveOverPassthrough`, the old flash quads, blast spheres and glow pools are gone. Yard portal writes alpha 1 and is graded | `gfx.js` `portalMaterial`, `main.js` |
| Effects | Old Particles/Decals/Debris/GlowSegs replaced by `fx/` (`createFx`). Hits route by surface: walls/floor/ceiling → plaster, boards and frames → wood (cheap plane test per opening; boards and glass let the round through, a frame stops it), station plates → metal, hanging window glass → glass, zombies → flesh + a blood spray on any wall within 2.5 m behind. Explosions with scorch, muzzle flash/smoke with barrel heat, ejected casings, dropped magazines, splinters, plank debris, bleeding, blood pools | `main.js` `fireWeapon`, `rayBoards`, `stationAt`, `fleshHit`, `explode`, `hitPlank` |
| Audio | `core/audio.js` engine at `ctx.audio`, old `Sfx` swapped for `createCompatSfx(engine)`. Gunshots are layered recorded samples (`audio.gunshot` with Overclock tier); flame / cryo / lance are loops; impacts, casing bounces (per floor type), barricade hits, reload foley, zombie vocals, UI and melee swing/hit are named events. Indoor reverb sized from the room; quality caps voices / HRTF / reverb; Settings › Volume | `main.js` `fxSound` and call sites |
| Settings | In-headset SETTINGS page from the main and pause menus (Quality, Blackout Off/Dim/Dark, Flashlight, Flash intensity Low/Med/High, Aim dot, Performance HUD, Volume, Difficulty) and the same choices as `<select>`s on the page. Menu button positions the tests click are unchanged | `main.js` menu, `index.html` |
| Perf HUD | Head-locked panel (depthTest off), redrawn at most 4×/s: tier, mean / p95 frame ms against the budget, draw calls, triangles, zombies alive, live particles, audio voices | `main.js` `updatePerfHud` |

### Where each tuning value lives

- `zombies/data/tuning.js` `MOOD`: blackout presets, grade, exposure (1.15), flashlight intensity (11 cd) / angle / penumbra / darkness reach / fx gain, environment intensity, hemisphere and key colours and intensities, shaft intensity / pool / colour / angle / length, dust-in-shaft gain, fx ambient light, flash presets, volume steps, muzzle / energy / explosion / nuke / power-up flash strength, life and radius.
- `zombies/data/tuning.js` `FX_GAME`: wall-spray reach and chance, impact power scale, barrel heat, explosion size, board plane depth, station plate size and tint, glass band. `AUDIO_GAME`: casing sound threshold, impact gain, zombie vocal interval, indoor reverb.
- `zombies/data/quality.js`: everything per tier (shadows, map size and refresh, env, shafts, darkness room, particles, decals, casings, voices, HRTF, reverb).
- Still inside module files (not moved to `data/`; section 11 lists them): effect looks in `fx/*.js` (`PARTICLE_TUNING`, `DECAL_TUNING`, `DEBRIS_TUNING`, `SEG_TUNING`, `IMPACT_TUNING`), the audio mix in `core/audio.js` (`AUDIO_MIX`, `GUN_LAYERS`), texture recipes in `render/textures.js` (`RECIPES`) and material looks in `render/materials.js` (`LOOK`), darkness-shader constants in `render/mood.js` (`uDarkTint`, `uLightTint`, `uShadowK`, `uSquash`), portal gain in `gfx.js`.

### Impossible or replaced on this platform

- No post-processing pass (bloom, SSAO, motion blur): tone map and grade run inside the materials; glow sprites stand in for bloom.
- Passthrough cannot be re-lit or tinted brighter, only dimmed: "lighting the real room" means cutting holes in the darkness. With Blackout Off the flashlight and flashes only add a faint tint.
- No light estimation in the Quest Browser, so the virtual lighting cannot follow the real room's lamps.
- Light shafts, pools and room shadows assume the scan matches the room; floor and ceiling are bounding rectangles invented from the walls.
- Changing shadows or the environment recompiles every lit material: done in the settings menu; a governor step-down mid-wave that turns shadows off causes one compile hitch.

### Needs a headset

- How the darkness, flashlight tint, shadow strength, shafts and muzzle flashes look over real passthrough, and whether Dim (0.45) is the right default.
- GPU cost of two darkness layers, room shadow lookups, opening pools, triplanar gun shaders and the PMREM environment at Quest eye-buffer resolution.
- Whether the flashlight follows the barrel well with real controller tracking, and whether the stick-flick-down toggle collides with anything.
- Audio balance by ear (nobody has listened to the mix), HRTF switching clicks, bake time on the XR2.
- Point-size limits for particles in the Quest Browser.

## 2. Zombies

### What was done

| Area | Result | Where |
| --- | --- | --- |
| System module | Everything zombie moved out of `main.js` into `zombie/ai.js` (`createZombies`): pool, spawning, AI states, crowd, animation LOD, rendering, hit queries, damage, deaths, corpses, gibs, creature audio. `main.js` keeps thin wrappers (`spawnZombie`, `rayZombies`, `hurtZombie`, `killZombie`) and registers `ctx.fn.maybeDrop`, `hitPlank`, `fuseTick` for it. The old rigid `Horde` and its colour/pose code are gone from `gfx.js` / `main.js` | `zombie/ai.js`, `main.js` |
| Bodies | `zombie/body.js` procedural skinned body (LOD0 5,150 tris, LOD1 1,278 tris) + 6 gear layers through `zombie/horde.js`: one draw call per layer (LOD0, LOD1, each gear piece in use) sharing one bone texture; only dirty rows upload. LOD by distance (`quality.bodyLod`). Bodies, gear and gibs cast into the flashlight shadow when `quality.shadows`; `quality 'low'` drops the skin detail maps | `zombie/ai.js` `skinRow`, `setQuality` |
| Variants | Each spawn rolls a visual variant from `TYPE_VARIANTS` (walker → civilian/worker/soldier, runner → civilian/soldier, crawler → civilian/worker with both shins gone, brute → brute, bloater → bloated with its swollen girth shape) and a per-instance look (`rollAppearance`: skin tone, pallor, clothes, gear, decay, blood, eyes, height, a missing forearm now and then). Size = type scale × rolled height, applied by a per-size rig, so hit zones, IK and the mesh agree | `data/variants.js`, `zombie/ai.js` `spawn` |
| AI → animation | approach: shamble / limp / jog, sprint for a growing share of runners from round 6 (speed ramps, no instant sprints). bash: hands IK onto the actual board being torn (wrist grip behind the boards), WRENCH event damages that board, which bends out with the pull; crawlers claw the lowest board on a timer. enter: doors and crawlers walk through (crawlers haul over a window sill at sill height); windows with a sill (`y0 > 0.3`) use the climb (one climber per window), and the root hands back to the AI at the inside landing. hunt: locomotion toward the player with look-at, then attacks | `zombie/ai.js` `aiOutside`, `aiHunt`, `fillInput` |
| Wall plane | Boards are now nailed across the outside of the frame. While boards remain, every joint (feet, body, head, hands) of a zombie outside is kept `wallMargin` outside the wall plane: stand-off depths per body type plus a hard per-frame clamp (audit bug #2 fixed: crawlers no longer poke through). Boards are never put back around a zombie part-way through an opening: grip repair skips it, a Carpenter boards it once the zombie is in, and an entering zombie whose boards went back up before it crossed the plane goes back to tearing them | `zombie/ai.js` `wallExcess`, `main.js` `buildRoom` |
| Attacks | swipe / lunge / grab / bite (armless) with the wind-up, strike, recover timings of `data/zombieAnim.js`; the player is hurt only in the strike window, and only if the striking hand (or the biting head) actually comes within reach of the player's body capsule. Stepping back during the wind-up dodges. `hurtPlayer(amount, fromPos)` keeps its signature; the direction now places the hit sound on that side and rumbles that hand harder | `zombie/ai.js` `tryStrike`, `main.js` `hurtPlayer` |
| Hits | `rayZombies` = per-zombie bounding-sphere reject + `skeleton.rayZones` (head sphere + 15 capsules); records `{ z, t, head, zone, bone, px, py, pz }` reused, sorted without allocation. Fat rays (projectiles, chain) and fat variants fall back to a thicker torso capsule only when the exact test misses. Melee tests the blade line against the zones | `zombie/ai.js` `ray`, `bladeHit` |
| Damage | `hurtZombie(z, amount, opts)` applies `HIT_ZONES` to bullet hits (head 2.5, torso 1, arms/legs 0.75; head kills still pay `POINTS.head`); disc / blade / beam keep their own head multipliers (`scaled`). Hits place bind-space wounds (4 slots), raise blood, drive additive hit reactions (one full reaction per frame, pellets add a quarter), stagger on heavy hits, dismember forearms / arms / shins, pop or crater heads on lethal high-power head hits; a lost shin turns the zombie into a crawler. Explosions use `registerBlast` (limbs in range) and a blast impulse. Burning (charred tint), frozen (no animation, icy tint, ×4 damage, shatters on death), chill and bolt fuses work as before; the bloater blast is unchanged | `zombie/ai.js` `hurt`, `applyHitResult`, `kill` |
| Gibs | Severed limbs and skull pieces are a pooled `HordeGibs` layer (one draw call, `quality.gibs` cap, ring) with gravity, floor bounce, room walls, spin, a bleeding trail and a fade; blood spray at the stump | `zombie/ai.js` `addGib`, `updateGibs` |
| Death | The live pose (with the bullet impulse at the hit point) hands over to the Verlet ragdoll (`damage.js` corpses); ragdolls beyond `quality.ragdolls` get the procedural fall. A procedural fall starting above the ground (a crawler on a window sill) drops to the floor. Two corpse managers: bodies inside collide with the scanned walls, bodies outside with the opening walls facing out (so nothing falls through the boards). Corpses persist up to `quality.corpses` (the oldest starts sinking early, past the cap it goes), rest 9 s, sink 2.5 s under a new depth-only floor occluder, then free their row. The zombie slot is free again after 2.6 s. Points and kills are awarded at the moment of death exactly as before | `zombie/ai.js` `startCorpse`, `updateCorpses`, `main.js` `buildRoom` |
| Crowd | Approach lanes queue per opening and blocked zombies shuffle sideways for room; hunters keep body centres (pelvis to chest, with any lunge) apart after they moved, and a hunter whose way to the player is taken by a nearer one waits and edges round instead of pushing in (crawlers further); hunters stay inside the scanned walls. Animation variation per instance (stride, phase, posture, arm carriage, limp side, handedness, speed ×0.9–1.1) | `zombie/ai.js` `blocked`, `separate`, `keepInRoom` |
| Animation LOD | Every frame within `quality.animLodNear`, else at `animLodFarHz` with the accumulated dt (anim `lod` 1/2 beyond); climbers and zombies near their stop depth always full rate. Between updates the last pose rides along with the root (skin translations and hit points), so distant zombies move smoothly; body LOD switches with a ±0.25 m band and corpses re-check it. The bone texture uploads only the rows that changed, and instance attributes only the changed rows' groups in the layers that draw them (yard fog quantized to 2 %) | `zombie/ai.js` `update` |
| Creature audio | Per-zombie idle vocals (moan / growl outside, growl / breath close), attack wind-up vocal, pain (rate-limited), death rattle, footsteps on the WRENCH/FOOT events (floor setting indoors, muffled outside, drag for crawler hands), board tearing (thump / crack / break). Occluded behind boards / the wall while outside; the engine gives HRTF to the nearest voices | `zombie/ai.js` `vocal`, `step`, `occlusionOf` |
| Tests | New `test/zombies.combat.mjs` (desktop preview): head / torso / arm / leg multipliers on all five variants, forearm dismemberment with a gib, shin shot → crawler on the floor, attacks hurt only in the strike window and miss when the player steps back during the wind-up, hit / head-kill / body-kill points, head pop, ragdoll corpses at rest on the floor with no NaN, corpse clean-up, and every joint of zombies outside (walkers, runners, brutes, bloaters, crawlers) staying outside the wall plane while boards remain. All earlier tests pass unchanged (`test/mood.xr.mjs` uses the kept `horde.pose` surface) | `test/zombies.combat.mjs` |
| Debug | `window.__z.spawnVariant(variant, typeName, pos)` (inside at `pos` as a hunter, else at the nearest opening) and `__z.dismember(zIndex, bone)`; `__z.zs` is the system, `__z.horde.pose/commit` stay for the old tests | `main.js` |

### Where each tuning value lives

- `zombies/data/zombies.js`: `ZTYPES` (gameplay; brute scale lowered to 1.14 for the new body), `HIT_ZONES`, `LOCOMOTION` (gait per type, limp chance, later-round sprinters), `ZOMBIE_ATTACKS` (attack mix per type), `ZOMBIE_AI` (lanes, stand-off depths, wall margin, board grip, queueing, climb timing, crowd spacing, reach and strike radius, stagger, dying time, yard fog, power scales, blood gain), `ZOMBIE_VOICE` (vocal intervals, ranges, step surfaces, occlusion, gains), `GIB_PHYS`.
- `zombies/data/zombieAnim.js`: gaits, motion, look, attack timings and key poses, bash, climb, reactions, anim LOD, zone multipliers per damage kind, dismember thresholds, wounds, gibs, corpse limits.
- `zombies/data/variants.js`: visual variants, type → variant map, skin shader look, body build, gear look.
- `zombies/data/quality.js`: `maxZombies`, `corpses`, `ragdolls`, `gibs`, `animLodNear`, `animLodFarHz`, `bodyLod`, `shadows`.
- `zombies/data/tuning.js` `FX_GAME.plankDepth` is now −0.06 (boards outside the wall plane).

### Zombie asset slot

The procedural body is the default and the only body that ships. The GLB slot `zombies/assets/zombies/<variant>.glb` (section 8) has **no loader yet**: `zombie/assets.js` (GLTFLoader without Draco, Mixamo `mixamorig:*` / Unreal `pelvis, spine_01…` name map to the 18 bones, `createRig({ joints })` + `restCorrection`, re-binding the skin to the canonical skeleton, fallback to the procedural body when the file is missing) is listed in section 9.

### Needs a headset

- Motion feel at 1:1 scale: gait speeds, stagger strength, how readable the attack wind-ups are and whether the strike radius feels fair.
- GPU cost of ~20 skinned bodies (vertex skinning from the bone texture, the skin shader) per eye with no multiview; whether `bodyLod` / `animLodNear` per tier need to come down.
- Boards outside the wall plane: how they read against the real window/door frame over passthrough.
- Ragdoll and gib tuning by eye; corpse sinking under the real floor (hidden by the floor occluder).
- Creature audio mix, occlusion strength and footstep density by ear.

## 3. Guns

### What was done

| Area | Result | Where |
| --- | --- | --- |
| Models | `gfx.js` `buildGun` / `bakeModel` are gone. Held guns are `weapon/models.js` skinned models (≤ 6 draw calls, moving parts as bones, PBR wear), built once per hand per weapon × Overclock tier and cached; the three tiers are distinct finishes (tier 1 heat-treated blue/bronze with amber traces, tier 2 purple with magenta traces), uniforms only. Wall racks and the crate roll use `buildDisplayGun` (one draw call each, shared geometry + material), laid flat on the plate, real size up to 0.58 m | `weapon/rig.js` `modelFor`, `displayGun`; `main.js` `buildStations`, `updateStations` |
| Moving parts | Every frame `applyPartState` gets: slide / bolt cycling per shot and locked back on empty, hammer (revolver: rises with the analog trigger, falls on the shot; pistol: cocked while a round is chambered), trigger = analog trigger value, selector, AR port cover opens on the first shot, cylinder swings out / turns one chamber per shot, pump follows the support hand, break action opens, LMG barrels spin with the spin-up, energy vents open with heat / charge, energy glow follows the cell charge, barrel heat glow, the magazine / cell drops out and goes back in | `weapon/rig.js` `partState` (state from `weapon/reload.js` `r.parts`) |
| Handling | Per hand `weapon/handling.js` turns the controller target-ray pose into the gun pose: weighted lag by mass (`settings.weight` Weighted / 1:1), 6-DOF recoil springs, two-hand aim, shoulder detection (stock anchor vs a shoulder pocket estimated from the head). Recoil moves the GUN; the muzzle is read from the recoiled, pushed-out gun, so the next shot leaves where the gun points. The camera is never touched | `weapon/rig.js` `pre` |
| Two hands | An EMPTY hand (flick the stick up to free it) that squeezes GRIP within `REACH.grab` of the other gun's `gripSupport` anchor holds that gun: aim follows main grip → support grip, recoil and lag drop (`twoHandBonus`, `twoHandStiff`), haptics go to both hands; letting go of GRIP releases. This takes priority over GRIP = buy / repair; the slide wins over the fore-end when the palm is nearer to it. The solver's fore-end and butt points are aligned with each model's anchors at first build (`handling.setGeometry`) | `weapon/rig.js` `pre`, `main.js` `updateHand` (`gripUsed`) |
| Reloads | `weapon/reload.js` owns the rounds: `{ wi, tier, ammo, reserve, chambered }` (+1 in the chamber of closed-bolt guns; HUD shows `12+1 / ∞`). Manual (default): A/X drops the magazine (a physical magazine via `fx.debris`), the off hand (empty or holding a blade, which is sheathed while it works) squeezes GRIP in a belt zone (`hands.zoneAt`) to take a fresh one (shown in that hand), brings it to the magwell, then racks the slide / charging handle (GRIP near `slideGrab` / `boltGrab`, pull back ≥ 3.2 cm, let go) or presses A/X for the slide release. Revolver / Thumper: A/X swings the cylinder out, muzzle up dumps the empties, a speedloader (empty cylinder) or single rounds from the belt, a wrist flick or A/X shuts it. Pump: shells one at a time from the belt into the port, work the pump with the support hand (or A/X one-handed). Cells like magazines, then they charge. One-handed fallback: dip the gun's magwell / port into a belt pouch. Assisted: A/X plays the same steps on timers (Quick Hands ×0.5) and an empty gun starts it on the trigger. The trigger on an empty / open / unracked gun dry-fires (no automatic reload in manual). Desktop preview and `?bot`: always assisted, with a fake support hand on every gun that has a fore-end | `weapon/rig.js` `gestures`, `reloadButton`; `main.js` `triggerGun` |
| Ballistics | Hitscan rounds walk the ray through boards, hanging glass, frames (stop), zombies, props (System 5 hook) and the room: each crossing costs penetration energy (`MATERIAL_PEN`: flesh 1, board 0.35, glass 0.1, prop 0.5, walls / frames / metal plates stop it), every hit does damage × min(1, energy left) × range falloff. Shotguns: one ray per pellet. Surface impacts through `fx.impacts` | `weapon/fire.js` |
| Shot effects | Barrel heat per weapon (`SHOT_FX`): rises per shot, cools per second; above `smokeAt` the muzzle trails smoke wisps between shots (rate × quality particles); above `glowAt` the barrel glows (medium tier and up). Muzzle flash + light on the real room and ejected casings with per-floor bounce sounds as before (casings now leave the model's ejection port) | `weapon/rig.js` `post`, `main.js` `fireWeapon` |
| Audio + haptics | Gunshots as before (`audio.gunshot`, Overclock tier, indoor tail). Every reload event → a named foley event (`RELOAD_AUDIO`: mag_out → magEject … dry_fire → dryFire) at the magwell, and a haptic pulse from `handling.hapticFor` on the gun hand plus the working / supporting hand. Per shot: `fire` / `fire_auto` (rolling buzz) on the gun hand and the support hand's share when two-handed. Melee hits pulse by swing speed | `weapon/rig.js` `onReloadEvent`, `haptic` |
| Melee | Machete and Plasma Edge sit in the hand at the controller grip (`hands.holdPose`). Damage and push scale with the blade speed, the cut direction is the blade's velocity, `power = speed / 2.5` (×1.4 energy) so strong slashes sever limbs through System 2's zone hits | `main.js` `updateHand`, `data/zombies.js` `meleeSpeedPower` |
| HUD | Gun-mounted HUD over the wrist: magazine + `+1` chamber, reserve, points, health, perks; a small manual-reload hint (`eject → belt → insert → rack`, per reload type) with the current step lit replaces the perk row while it applies. The panel rides on the gun, lifted clear of whatever the model has above the wrist (LMG carry handle, DMR scope), and fades to 10 % while the eye is on the sight line (aiming down the sights) | `main.js` `drawHud`, `weapon/rig.js` `hint`, `hudSpot`, `fadeHud` |
| Settings | Settings page: Reload Manual / Assisted, Weapon weight Weighted / 1:1, Body Hands + arms / Hands only, Floor (casing and step sounds); the same on the start page. The tutorial controls page explains GRIP (two-hand first, then buy / repair / belt) and the reload | `main.js` menu, `index.html` |
| Tests | `test/xr.emulated.mjs` drives a manual pistol reload with emulated controller poses (lock-back, dry fire, A ejects, left palm to the belt zone + GRIP, carried magazine to the magwell, rack the slide back and let go: 11 + 1, fires again) and a two-handed DMR shot (peak rise sampled after every handling step: 6.4–6.9° one-handed vs 3.4–3.6° two-handed; the earlier setInterval sampler missed frames and was flaky). It also checks the review fixes: Max Ammo with the magazine out (full gun, magazine in, slide forward), the racking hand drawing a weapon (the slide goes forward), one-handed A on an unchambered gun (racks it), and a new game started while the old pistol's magazine was out (12 + 1). `test/mood.xr.mjs` now also hides the rack guns for its glow alpha check: they sway on wall time, and with the faster frames after the shadow-pass cuts their edges moved outside the learned unstable-pixel mask (2–14 px). `test/zombies.economy.mjs`: the crate result is pinned in the bag check (a Plasma Edge roll replaced the machete) | `test/` |

### Where each tuning value lives

- `zombies/data/handling.js`: recoil, weight / lag, two-hand and shoulder bonuses, haptic patterns and reload types / assisted timings per weapon class and per weapon (edited on `zombies/tune.html`); `RELOAD_GLOBAL` (partial mags back to the reserve, Quick Hands ×0.5, part easing).
- `zombies/data/gunModels.js`: model dimensions, anchors (grip, fore-end, magwell, slide, ejection port, muzzle, stock, blade), part motion, tier finishes, heat and glow colours.
- `zombies/data/weapons.js`: `MATERIAL_PEN`, `BALLISTICS` (penetration, falloff per weapon), `SHOT_FX` (heat per shot, cooling, smoke and glow thresholds), `RELOAD_AUDIO` (reload event → foley, pitch, gain).
- `zombies/data/hands.js`: `GUN_HOLD` (which pose holds what: main grip, support per weapon, magazine, rack, blade, free hand), `REACH` (grab / magwell / slide distances, rack and pump travel, dip interval, eject angle, flick rate), poses and belt zones.
- `zombies/data/zombies.js` `ZOMBIE_AI.meleeSpeedPower`; `zombies/data/tuning.js` `HANDS` (grip-vs-ray offset).

### Needs a headset

- Recoil amplitude, lag limits (3 cm / 5°), two-hand stiffness and the shoulder pocket by feel; haptic strengths on the Touch Plus actuators.
- Reload reach distances (belt zones, magwell 7.5 cm, slide 7.5 cm, rack 3.2 cm, pump 5.5 cm), the revolver flick threshold (7 rad/s) and whether the one-handed dip fires by accident when the gun rests at the hip.
- Fragment cost of the triplanar gun materials filling the view; display-gun rack cost (one call per gun, 19 guns).

## 4. Player body

### What was done

| Area | Result | Where |
| --- | --- | --- |
| Hands + arms | The old ellipsoid glove is gone. `player/hands.js` gloved hands (1 skinned draw call) and sleeves with two-bone IK from a body estimated off the head (1 more; Settings › Body: Hands only drops it). Gun hand: `pistol` pose on `gripMain` with the index finger on the analog trigger; support hand: `foreEnd` / `pistolSupport` / `pump` / `vertGrip` per weapon on `gripSupport`; `magPinch` carrying a magazine, `slidePinch` on the slide while racking, `blade` around the blade grip, free hands close with the analog grip | `weapon/rig.js` `poseHands` |
| Grip space | `hands.holdPose(side, pose, src)` gives the pose of an object held in a pose with the hand exactly at its controller (blades, carried magazines); `hands.gripPose` the palm point used for reach tests | `player/hands.js` |
| Walls and boards | Gun sample points (muzzle, grip, magwell, stock, light mount, fore-end; blade tip / base / grip) go through `hands.pushOut` against the scanned wall panels (openings left open), the floor and one plane per live board; the correction moves the gun (attached hands follow) and the muzzle, but never more than 11 cm off the controller: past that the gun pitches about its grip (muzzle up = high ready first, else down), up to 80°, immediately, relaxing when the wall is left; every sample counts however deep it reaches (no pop-through of long barrels), unless the grip itself reaches past the plane's edge (through an opening). Free hands are pushed by `hands.update` with the same planes | `weapon/rig.js` `rebuildPlanes`, `pushGun`; `main.js` `buildRoom` (`R.pushPlanes`) |
| Weight | Weighted handling (lag and inertia from mass) or fully 1:1 (Settings › Weapon weight) | `weapon/handling.js` |
| Comfort | The game has no artificial locomotion or turning (room-scale only), so no comfort vignette is needed; nothing moves the camera (recoil, hits and explosions use the gun, haptics, audio and the world) | — |
| Desktop | The desktop preview shows the right hand on the gun and a fake support hand on two-handed guns, assisted reloads; `H` frees the hand | `main.js` `readInput`, `weapon/rig.js` |

### Needs a headset

- Whether the virtual hands sit where the real hands are (grip fits were tuned on the models' anchors in the emulator), arm comfort seated / crouching, the belt zone height for different players. Measured in the emulator (review): on a gun the hand wrist sits 2.6–3.8 cm forward (−Z) of the free hand at the same controller pose and ~1–1.5 cm high on the raked AR / LMG grips, so every gun sits that much forward of the real hand. The fix (one global gun-space shift of ~+3 cm Z in `weapon/handling.js` rest pose, then a per-weapon lower fit on raked grips) is deferred to a headset session.
- The wall push-out pitch (high / low ready) by feel next to a real wall, e.g. while repairing boards.
- GPU cost: 13.7k hand triangles + 4.3k arm triangles per eye (no longer in the shadow pass); the low tier halves the hand rings but only takes effect at session start or a quality chosen in the menu.

## 5. Environment polish

### What was done

| Area | Result | Where |
| --- | --- | --- |
| Night yard | Every opening looks out onto a small real 3D night scene instead of a painted backdrop: PBR concrete path through mud with puddles, a broken fence with a gap at the lane, dead trees (one behind the end of each lane), a burnt-out car, a dumpster, trash clusters, a flickering sodium street lamp (emissive head, halo, light cone, a fake point light inside the yard shaders; no real light), drifting fog cards, a far horde-silhouette card and ground decals (blood trails and drag marks up to the threshold). Built with every room build, disposed explicitly (it lives under `scene`, not `room`), updated every frame, tier changes only change counts. The approach lanes stay clear to 11.5 m | `room/yard.js`, `room/environment.js` `build` |
| Yard cost | Each yard draw is scissored to the screen rectangle of the openings in view (per eye in XR: the eye camera and viewport three.js is drawing), so nothing behind the real walls is rasterised; with no opening near the view (both eyes, padded for last frame's pose) the yard's 7 draw calls are skipped; ground patches no longer overlap where another opening is nearer (3,840 → 3,058 triangles in the stand-in room). In the desktop bot view this took the game from 0.11 to 0.19 game seconds per wall second under SwiftShader (0.21 before system 5) | `room/environment.js` `scissorRect`, `cull`, `room/yard.js` `ownedElsewhere` |
| Dressing | Splinters, nails (some bent), door kick plates and threshold, plaster and wood rubble, glass shards in window frames and on the sill, dust, blood trails and drag marks on the real floor, hand prints and smears on the frames, boot scuffs; 1–2 loose boards hanging from one nail swing when a board is torn off, rubble falls inside | `room/dressing.js`, `main.js` `hitPlank` → `env.plankBroken` |
| Props | Bottles shatter (glass debris, glints, sound), cans ping and tumble, boxes get shoved and topple, the lantern is knocked over; all come to rest on the real floor. Placement is deterministic per room, away from openings, stations and corners. Bullets reach them through the `ctx.fn.rayProps` / `hitProp` hook in `weapon/fire.js` (bottle: glass penetration, can / lantern: prop, box: cardboard 0.25) | `room/props.js`, `room/environment.js` `rayProps`, `hitProp` |
| Work light | A bulb hanging beside the first door on a cord from the scanned ceiling: a damped pendulum kicked by shots and by zombies hitting the boards of the nearest opening; it flickers while it swings, and every bright stutter lifts the room's darkness through `mood.flash` (× Settings › Flash intensity; Flash Off = no flicker on the room) | `room/props.js`, `room/environment.js` `onFlicker`, `boardHit` |
| Board wear | Boards darken and redden as they are beaten (vertex colours on a clone of the timber material, patchy per vertex); a repaired board keeps 55 % of its wear; a new game resets it | `room/environment.js` `wear`, `main.js` `buildRoom` |
| Blood trails | Crawlers (born crawling or legless) leave overlapping blood smears on the real floor under their hips from the threshold inward (fx decal kind `smear`, never under yard fog) | `zombie/ai.js` `bloodTrail`, `fx/decals.js` |
| Zombie fog | Bodies outside use the yard's own fog curve (`yardFogAmount` at chest height; 0.64 at the 9 m spawn instead of 0.88), so a walker fades in exactly like the ground it stands on | `zombie/ai.js` `fogAt` |
| Portal band | The sky texture clamps vertically (it used to wrap, filtering the top row against the bottom and drawing a grey band at the top of a door seen from close by) | `gfx.js` |
| Ambience | Starts with the session (retried until the AudioContext and the bake are ready): indoor room tone, plus a wind + distant-horde pair per opening placed 1.5 m outside it at 1.2 m, low-passed and quieter while its boards are up (`open = 1 − boards left × 0.65`). Phases menu / intermission / wave / late wave (≤ 30 % left to spawn or ≥ 10 alive) / game over set the levels; the horde rises with the round (× 0.7 + 0.06 per round, max 1.35) | `room/environment.js` `updateAmbience`, `core/audio.js` |
| Reverb zones | The room's indoor reverb thins (up to −30 %) as the openings are torn open; zombie voices and steps out in the yard use a small reverb send (0.12) instead of the room's, so the room's IR does not colour sounds that happen outside | `room/environment.js`, `zombie/ai.js` `vocal`, `step` |

### Where each tuning value lives

- `zombies/data/environment.js`: `YARD` (layout, lane clearance, fog curve, lamp and flicker, fog cards, horde card, per-tier counts, `groundOwnMargin`), `DRESSING`, `PROPS` (counts, sizes, rigid bodies, pendulum, sounds), `AMBIENCE` (levels per phase, board damping, source placement, late-wave thresholds, horde per round, reverb cut, yard send), `ENV_GAME` (fog gain, cardboard penetration, work-light kick from board hits, flicker flash, board wear, scissor margin), `TRAIL` (crawler blood trails).
- `zombies/data/zombies.js` `ZOMBIE_AI.fogMax` / `fogHeight` (cap and read height of the yard fog over bodies); `zombies/fx/decals.js` `DECAL_KINDS.smear` (the decal itself).

### Needs a headset

- How the yard reads through real doors and windows over passthrough (fog density, lamp brightness, the horde card), and whether the dressing decals on the real floor and frames line up with the real room.
- Props, the work light and the dressing sit on the scanned floor and walls: they can overlap real furniture (they collide with the floor and the wall planes only). The work light hangs from the scanned ceiling height beside the first door.
- The flicker on the room's darkness (strobe strength and comfort), the ambience mix by ear (room tone, wind and horde levels per phase, how much the boards muffle), the yard reverb send.
- GPU cost: yard ground (full PBR plus fog / lamp / path loops over up to 8 openings per pixel), fog cards and decals over passthrough; 16–17 extra draw calls per eye (yard 7, dressing 4–5, props 5) and 17 more shader programs (all compiled at room build, none during play). The emulated XR heavy scenario rose from 159.5 to 191 stereo calls (section 10): over the ~150 budget, which the build already exceeded before system 5.

## 6. Performance pass

Target: the headset's native refresh on Quest 3 (72 Hz = 13.9 ms, or 90 Hz = 11.1 ms when chosen), with the research budgets of ≤ ~150 draw calls per frame in stereo (Quest Browser has no multiview: every call is issued once per eye), ≤ ~300k triangles per eye and few HRTF voices. Nothing was cut: every feature that does not fit the Quest floor is still there on a higher tier.

### Measuring

`test/perf.measure.mjs` (README: `test/perf/README.md`) is finished and committed. One adapter object around `window.__z` feature-detects the hook, so the same scenarios run on the frozen pre-overhaul baseline (port 8766), on every system's commit and on the working copy: A menu idle, B round 1 light, C heavy (the tier's `maxZombies`, half hunting inside, half held at the boards, LMG on full auto), D effects stress, E corpses, C at each tier (low / medium / high / ultra), XR C in an emulated Quest 3 `immersive-ar` session (IWER) for the stereo figures, and XR G (new): the governor's medium → low step made mid-window on quality `auto` with a Quest user agent. Per scenario: `renderer.info` calls / triangles read right after `render()`, raw GL draws and uploads, program count and links during play, JS ms split into update and render (mean / p95 / max), heap allocation rate and retained growth, textures / geometries, and (new) every pool against its tier cap. Results and logs: `scratchpad/perf/s6/` (`baseline`, `s1`, `s2`, `s34`, `system5`, `current` .json / .md).

### What was done

| Area | Result | Where |
| --- | --- | --- |
| Wall occluders | Every depth-only wall panel and the floor are one merged mesh: 1 draw call per eye instead of ~10 | `main.js` `buildRoom` |
| Station panels | The 19 station panels draw into their own canvases as before, but those are copied into one atlas texture (only the redrawn cell, `copyTextureToTexture`, batched once per frame with one mip rebuild) and all panels are quads of one merged mesh: 1 call per eye instead of up to 19 | `main.js` `panelAtlas`, `flushPanels`, `buildStations` |
| Rack guns | All wall-rack display guns of a room are one merged mesh (1 call per eye instead of 12); the sway runs in the vertex shader. Low / medium draw a cheap display LOD built from the same recipes (no bevels, coarse lathes and outlines, small parts dropped: 164–1,412 triangles, mean ~760, against 1,146–4,374); the one rack nearest the head inside 1.6 m is drawn from the full-detail mesh (draw range of the same merged geometry, its LOD copy collapsed in the shader), so the gun you walk up to buy is the detailed one. High / ultra draw the full models merged. Both meshes share one program: a tier step only toggles them | `room/racks.js`, `weapon/models.js` `displayGeometry`, `rackMaterial`, `Builder(id, lod)` |
| Zombie bodies | New `quality.lod0Max`: only the N nearest bodies (live and corpses) inside `bodyLod` use LOD0 (4.5k triangles), the rest LOD1 (1.2k), with 12 cm of rank hysteresis; low 4, medium 8, high 12, ultra all. `bodyLod` itself is 3 / 4.5 / 9 / 14 m. LOD1 bodies, gear and gibs cast the flashlight shadow only on high / ultra (`lod1Shadow`). Everything is a per-row LOD flag or a `castShadow` flag, so a governor step changes body detail without a shader compile | `zombie/ai.js` `pickLods`, `setQuality`, `data/quality.js` |
| Gloves + sleeves | Three detail levels (`quality.handDetail`): high 13.7k + 4.3k triangles (high, ultra), low 8.6k + 2.9k (medium), min 5.1k + 1.9k (low). A detail change swaps geometry under the same skinned meshes and materials, so the governor steps it mid-wave too; the lower levels are built at session start | `player/hands.js` `setDetail`, `prepare`, `weapon/rig.js` |
| Governor without hitches | Measured before: a medium → low step linked 25 programs (every lit material without the shadow map, the darkness fallback, the yard, props, gun and glove materials). Now, while the setting is `auto` in a headset session, `ctx.fn.prewarm` compiles every program a step down can switch to (lit materials without the flashlight shadow, the darkness shader with the low tier's flash-point and opening counts) after every room build, quality choice and gun / spare-magazine build. three.js keeps every program a material has used, so the step just picks the other one; the programs' first use (link status, uniform and attribute locations) is also done ahead, which took the step frame from 118 ms to 7 ms of JS under SwiftShader (1,455 ms before system 6). Since the final review that first use is no longer forced inside the pre-warm: `finishPrewarm` takes it in the following frames (up to 4 per frame, once the driver reports the link done), so with `KHR_parallel_shader_compile` the driver links in the background; the step frame is unchanged (7.2 ms, 0 programs linked, re-measured). XR G measures 0 programs linked from the step on. Everything else a step changes is a count, distance, uniform, geometry swap or `castShadow`; the particle pools keep their live particles and take the new size once the ring empties (≤ 2 s; they used to wipe every particle in flight), so the step shows only its intended changes (fewer full-detail bodies, coarser gloves, no flashlight shadow on low, fewer new particles and decals) | `main.js` `prewarmGovernor`, `weapon/rig.js`, `fx/particles.js` `setQuality` |
| Program thrash | Found with the allocation profiler: three.js re-evaluated program parameters for every draw of (1) the yard props + trees, which shared one material between a `Mesh` and an `InstancedMesh`, and (2) every transparent double-sided material (UI panels, the panel atlas, fog cards, shafts, glows, arcs), which three.js draws twice (back faces, then front) with a program check each time. Trees got their own material; flat transparent cards and all zero-alpha additive materials are single pass. ~33 KB/frame of garbage and up to two draw calls per card gone | `room/yard.js`, `render/mood.js` `additiveOverPassthrough`, `fx/particles.js` `zeroAlphaAdditive`, `main.js` `uiPanel` |
| Refresh rate | Settings › Refresh rate 72 / 90 Hz (page and in-headset menu, persisted as `settings.refresh`): the session asks for it when `supportedFrameRates` lists it (else 72 when listed), and again when changed mid-session; the governor's budget follows the session's `frameRate` | `core/quality.js` `wantedRate`, `requestRate`, `core/settings.js` |
| Perf HUD | Shows the frame interval (mean / p95) against the budget and the refresh rate, the main-thread ms of the frame callback (game JS + render submission, mean / p95), draw calls / triangles (both eyes, shadow pass included), zombies, fx, voices, and the programs alive plus those linked since the session started (orange when any) | `main.js` `updatePerfHud`, `core/quality.js` `perf` |
| Per-tier caps | Audio: low 14 voices / 2 HRTF, medium 20 / 4, high and ultra 32 / 8 (was 16 / 4 and 24 / 6). Texture resolution per tier (`quality.textures`: low 256, medium / high 512, ultra 1024, at load or when chosen). Decals, particles, casings, glow sprites, corpses, ragdolls, gibs, shadow-map size and refresh, foveation, render scale and the animation LOD were already per tier; the harness now checks every pool against its cap after each stress scenario | `data/quality.js`, `test/perf.measure.mjs` `pools` |

### Per-tier budget (what each tier is meant to cost on the headset)

| Tier | Who | Render scale / foveation | Shadows | Bodies (full / total) | Hands | Racks | Expected stereo calls (heavy wave) | Triangles per eye (heavy wave) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| low | governor floor | 0.8 / 1.0 | none | 4 / 16 | min | LOD | ≤ 128 (desktop 58 / 64 × 2, an upper bound) | ~96k |
| medium | Quest 3 `auto` | 1.0 / 1.0 | 1024², every 2nd frame, LOD0 bodies only | 8 / 20 | low | LOD + 1 near | **131 / 136 measured** (XR C) | **132k / 144k measured** |
| high | desktop `auto` | 1.0 / 0.8 | 1024², every frame | 12 / 24 | high | full | ≤ 172 (desktop 78 / 86 × 2): over 150, a desktop tier | ~320k (shadow pass on every frame) |
| ultra | by choice | 1.2 / 0.5 | 2048², every frame | 28 / 28 | high | full | ≤ 160 (desktop 71 / 80 × 2) | ~451k: desktop GPUs only |

### Where each tuning value lives

- `zombies/data/quality.js`: every per-tier field (now also `lod0Max`, `lod1Shadow`, `handDetail`, `rackDetail`, `textures`), `PERF` (governor window and ratio, the default refresh rate).
- `zombies/data/gunModels.js` `GUN_COMMON.displayLod` (rack LOD recipe coarseness) and `rackSway`; `zombies/data/environment.js` `RACK` (near-detail distance and hysteresis); `zombies/data/zombies.js` `ZOMBIE_AI.lodBand` / `lodKeep`; `zombies/data/hands.js` `segments` / `step` per hand detail.

### Needs a headset

- Every frame-time number: SwiftShader runs the GPU work on the CPU at 320×180, so the harness predicts draw calls, triangles, programs, garbage and JS cost, not the Adreno GPU time, fill rate, MSAA, foveation or thermal behaviour (section 10). The perf HUD is the tool on the device.
- Whether 72 Hz holds on medium in a heavy wave over passthrough, how often the governor steps on its own, and whether 90 Hz is offered (and held) by the Quest Browser.
- The LOD choices by eye: the rack LOD seen from a few metres, LOD1 bodies at 1.5–3 m when more than 8 crowd in (medium), the min-detail gloves on low.
- The one-off costs at quiet moments: the ~77 programs compiled at the end of the room scan on `auto` (the low tier's variants plus the medium programs of everything not drawn yet, since `renderer.compile` walks hidden objects; 95 programs in the session at the menu vs 35 on an explicit `medium`), a gun's programs compiled when it is first built, the panel-atlas upload when a purchase redraws every panel.

## 7. Verification, debug menu, final report

### What was done

| Area | Result | Where |
| --- | --- | --- |
| Debug / test gallery in the game | The page (`game/debug.js`, written earlier and tested alone by `test/debug.verify.mjs`) is wired into the in-headset menu: Settings → "Debug / test gallery", or straight from boot with `?debug=1` (after "Desktop preview", or after the room scan in a headset). `onShow` / `onHide` run on entering and leaving the page (also when the menu hides). Every documented action is implemented on the live game (below) | `main.js` menu (`go`, `hide`, `build`, `ui.draw`), `game/debugTools.js` |
| Spawns | Each visual variant (the "Heavy" button sends `brute`) and each gameplay type, one at a time or a line-up of all five 0.9 m apart, 2.5 m in front of the head (horizontal), pulled in to 0.45 m in front of a nearer wall, facing the player as hunters already inside. **Frozen** = `z.hold` (new in `zombie/ai.js`: stands in its idle pose, no walk / turn / attack, still takes hits, staggers, dies normally); **walking** = an ordinary hunter | `debugTools.js` `spot`, `place`; `ai.js` `hold` |
| Horde tools | Kill all (no points); ragdoll on the next kill (`zs.forceRagdoll`, one-shot, skips the tier's ragdoll cap); cut a random limb / behead the nearest live zombie (`zs.dismember`); set round 1–999 (clears the field, starts that round's intermission) | `ai.js`, `debugTools.js` |
| Weapons | Any of the 21 weapons at tier 0 / 1 / 2 into the left or right hand (through the normal `giveWeapon` + `refill`, so bag limits hold); infinite ammo (the magazine is topped up after each shot unless a reload is in progress; reserve kept full); god mode (`hurtPlayer` ignores damage); +10,000 points | `main.js` `dbgFlags`, `debugTools.js` |
| World | Blackout and shadows as session overrides (not saved); flashlight and perf HUD write the real settings; quality cycles the real setting; **hit-zone capsules** (one `LineSegments` of every live zombie's 16 capsules, colour per zone, refreshed every frame only while on, no allocation); **room planes** (scanned wall rectangles with their inward normals, real openings in orange and stand-ins in magenta, the floor centre; rebuilt on every room build); time scale 1× / 0.25× (scales the game simulation, not the hands or the menu) | `debugTools.js`, `main.js` frame loop |
| World behind the page | While the gallery is open the simulation keeps running even when the game is paused (walking spawns walk, bodies fall, time scale shows); the hands do not fire. From the main menu, the first action that needs a game starts one and leaves it paused behind the page | `main.js` frame loop (`debugOpen`), `debugTools.js` `ensureGame` |
| Tests | `test/debug.game.mjs`: the gallery in the real game, opened by `?debug=1` and by a real mouse click on the Settings button; all 47 buttons pressed through the real panel ray path and each action checked on the live game (positions, variants, types, hold, ragdoll past the low tier's cap of 2, severed bits, round, all 63 weapon / tier gifts, shots fired with and without infinite ammo, god mode against an attacking walker, blackout level, shadow map, perf HUD, quality tier, capsule and room segment counts, measured time-scale ratio). `test/playthrough.e2e.mjs`: the end-to-end play-through below | `test/` |

### Verification runs

The full suite ran twice on the final code (`/README.md` "Tests" has the commands), one test at a time, every test passing with zero page errors (the browser tests fail on any page error or console error; the newer ones also on console warnings). Pass 1 ran partly alongside other browser jobs, hence its longer times.

| Test | Pass 1 | Pass 2 |
| --- | --- | --- |
| `node --test` skeleton, zombie.anim, zombie.damage, handling, reload | pass, 1 s | pass, 1 s |
| room.test | pass, 0 s | pass, 0 s |
| golf.test | pass, 4 s | pass, 4 s |
| zombies.browser (self-play, 3 samples) | pass, 95 s | pass, 94 s |
| zombies.economy | pass, 1464 s | pass, 998 s |
| zombies.combat | pass, 471 s | pass, 228 s |
| xr.emulated (IWER) | pass, 385 s | pass, 191 s |
| mood.xr (IWER) | pass, 37 s | pass, 35 s |
| guns.verify | pass, 43 s | pass, 40 s |
| hands.verify | pass, 28 s | pass, 28 s |
| fx.verify | pass, 8 s | pass, 7 s |
| zombies.body.verify | pass, 31 s | pass, 30 s |
| materials.verify | pass, 43 s | pass, 42 s |
| audio.verify | pass, 22 s | pass, 22 s |
| env.verify | pass, 89 s | pass, 89 s |
| debug.verify | pass, 2 s | pass, 2 s |
| debug.game (new) | pass, 668 s | pass, 652 s |

No test was flaky in either pass, and no assertion was weakened. The perf harness ran once on the final code (section 10, "System 7" rows): no change outside the run-to-run noise against System 6 (XR C heavy on medium: 129.1 / 133 stereo calls vs 131.3 / 136, 263k vs 264k triangles, 6.10 vs 6.27 ms JS per frame, 11.3 vs 12.1 MB/s garbage, no program linked during play; the governor's medium → low step links 0 programs in a 9.6 ms frame). The debug hooks cost nothing while the gallery is closed (one flag read per hit, per trigger pull and per frame).

### End-to-end play-through

`test/playthrough.e2e.mjs` (both runs pass, zero page errors, console errors or warnings):

| Step | Desktop preview | Emulated Quest 3 `immersive-ar` (IWER, 4 × 5 m room, a door and a window) |
| --- | --- | --- |
| Start | START pressed through the menu panel | START pressed with the right controller's laser and trigger |
| Rounds 1–3 | `?bot` input (aims at the nearest zombie, fires, reloads) with the Warden AR: 20 kills, 2,090 points earned | Scripted input: the right controller aimed at the nearest zombie every 30 ms, trigger pulled and released (Warden AR, assisted reloads): 22 kills, 17 headshots, 2,220 points earned; the governor stepped medium → low under SwiftShader |
| Pace | Intermissions cut to 1 s and spawns 0.3 s apart (SwiftShader runs game time ~10× slower than real time); god mode on until game over | same |
| Buy / Overclock / perk | Camera on the station + F: Longshot DMR (1,600), Overclock → tier 1 (5,000), Quick Hands (3,000) | Controller ray on the station + GRIP: Longshot DMR, Overclock → tier 1, Iron Skin (HP 220) |
| Points | Topped up with the gallery's +points to afford all three (the rounds earn ~2,100) | same |
| Reload | Three shots, R: assisted reload refills the magazine (the desktop preview is always assisted) | **Manual**: pistol fired dry (slide locks), A drops the magazine, left hand takes one at the belt, seats it, racks the slide: `slide_lock mag_out mag_grab mag_in slide_back slide_forward`, 11 + 1 |
| Two-hand grip | n/a (one hand) | Free left hand squeezes GRIP on the DMR fore-end: two-handed, a shot fired, released back to one hand |
| Pause | Escape → pause page | Stick click → pause page, game time frozen |
| Settings | All 13 buttons pressed once: each value changes and is saved (`quality auto→low` applied the tier) | All 13 by laser, same checks |
| Debug gallery | (covered by `test/debug.game.mjs`) | Settings → gallery by laser, Weapons tab, LEFT HAND, TIER 2, Viper SMG → the left hand holds a tier-2 SMG, the right keeps its gun |
| Game over | Damage through `hurtPlayer` with god mode off: OVERRUN page, `breach-night-best-round` = 3 | same |
| Play again | PLAY AGAIN: round 1, 500 points, pistol + machete, perks cleared; a worse game keeps best = 3 | PLAY AGAIN by laser: same, max HP back to 100; session ended, best = 3 kept |

Run time on this 4-core host: ~17 min in all (rounds 1–3 ~10 min on the desktop at tier high, ~2 min in XR after the governor stepped to low), run alone (with a second browser test in parallel SwiftShader slows to a crawl and the round wait times out). `E2E_QUICK=1` jumps to round 3 through the gallery for test development only.

### Fixes made during verification

- No game defect surfaced in the two suite runs or the play-throughs; everything changed in this system is the gallery wiring (above) and its two `zombie/ai.js` hooks.
- The gallery's World tab text said every toggle is unsaved; flashlight, perf HUD and quality are real settings, so it now says which are session overrides.
- Test fixes while writing the new tests (no assertion weakened): spawns are pulled in front of a nearer wall, so `debug.game.mjs` faces a direction with room for 2.5 m and checks the pulled-in distance (2.15 m) separately; five frozen spawns placed on one spot are pushed apart by the crowd separation first, then checked for standing still; in XR the left controller is pointed at the floor before a menu press (the first hand whose ray is on the panel owns it).
- Running two SwiftShader browser tests at once on this 4-core host slows game time by 5–10× (round waits time out); the suite runner and the play-through run one test at a time.

### Final review fixes

- Ending the headset session left the ambience beds (room tone, wind, the opening beds) playing on the flat page: the session `end` handler now suspends the AudioContext; `enter()` / `startDesktop()` resume it (`sfx.resume()`), so re-entry gets its ambience back (checked in IWER: `suspended` after the end, `running` with the beds after re-entry).
- The hurt vignette (a near full-screen blended quad per eye) was drawn every frame at opacity 0; it is now hidden below opacity 0.004 and shown again by `hurtPlayer` (one draw call less per eye, checked in IWER).
- Governor pre-warm: the forced first use of every pre-warmed program moved out of the scan-end pass into `finishPrewarm` (above, section 6); the docs now give the real count (~77 programs, not ~25).
- Full suite run twice after these fixes, every script passing with no page errors (the only console errors are the three intentional 404s of `audio.verify.mjs`'s missing-sample check); `perf.measure.mjs --only XR_G_govstep` re-run: step frame 7.2 ms, 0 programs linked.
- Nuke kills rolling no power-up and setting off no bloater is intended (bug 13 in section 0.5, "nuke kills chained bloater explosions for points and rolled for drops"): now recorded with the power-up rule in `ARCHITECTURE.md` section 9.

## 8. Assets the owner needs to source

The game ships with procedural models and textures, a generated night environment map, synthesised audio and 26 recorded CC0 gunshots (Free Firearm SFX Library, provenance in `/CREDITS.md`). Nothing license-clean and high-detail was reachable from the build environment, so everything below is an **optional** drop-in. This list matches `zombies/assets/README.md`.

**Slots the game reads today (drop the file in, add it to `zombies/assets/audio/manifest.json`, done):**

| Slot | File(s) | Requirements | Legitimate sources |
| --- | --- | --- | --- |
| Zombie voices | `zombies/assets/audio/zombie/*.ogg` → `zom.<walker\|runner\|crawler\|brute\|bloater>.<growl\|moan\|breath\|attack\|pain\|death\|scream>` | Mono 48 kHz Ogg Vorbis, ≤ 2.5 s, peaks ≈ −1 dBFS, dry; 3–6 takes per event (ideally idle ×6, alert ×4, attack ×4, pain ×4, death ×4, brute roar ×2) | freesound.org (CC0 filter), OpenGameArt CC0 creature packs, your own recordings |
| Reload / handling foley | `audio/foley/*.ogg` → `foley.magEject`, `magInsert`, `slideRack`, `slideRelease`, `boltRack`, `hammerCock`, `cylOpen`, `cylClose`, `cylSpin`, `shellInsert`, `pumpBack`, `pumpForward`, `dryFire`, `holster` | Mono, 0.05–0.6 s, close-miked, ≤ 5 ms pre-roll | freesound CC0, Kenney (CC0), your own recordings of a replica / airsoft gun |
| Impacts and footsteps | `audio/impacts/` → `imp.flesh gore bone headshot plaster wood metal`; `audio/steps/` → `step.hard carpet wood drag` | Mono, short, dry | Kenney (CC0), freesound CC0 |
| Ambience beds | `audio/ambience/` → `amb.roomtone`, `amb.wind`, `amb.horde` | Stereo allowed, seamless loops 6–20 s | freesound CC0, your own recordings |
| More gunshots (optional) | `audio/guns/` → `gun.magnum`, `gun.sawed`, `gun.nailer` … or a per-weapon event via `audio.sample` in `data/weapons.js` | Mono, ≤ 1.6 s (automatics ≤ 0.9 s) | Free Firearm SFX Library (CC0, already the source of the shipped shots) |

Keep `audio/` under ~1.5 MB in total (the shipped shots are ~260 KB).

**Slots reserved but NOT read by the game yet** (source to this spec only if the loader below gets built):

| Slot | File(s) | Requirements | Missing code | Legitimate sources |
| --- | --- | --- | --- | --- |
| Zombie bodies: civilian, worker, soldier, heavy | `zombies/assets/zombies/<variant>.glb` | Binary glTF 2.0, no Draco/meshopt/KTX2. One skinned mesh, one material, ≤ 4 bone influences. Humanoid rig with Mixamo (`mixamorig:*`) or Unreal-style (`pelvis`, `spine_01`…) bone names, T- or A-pose, metres, ~1.75 m (heavy ~2.1 m), feet at origin. ≤ 8,000 triangles (heavy ≤ 12,000). Base colour + normal + ORM at 1024² or 512². Animation clips not required | **The zombie GLB loader is not implemented** (`zombie/assets.js`: bone-name map, re-bind to the 18-bone rig, a second geometry path in `zombie/horde.js`); the procedural body is the only body | Quaternius (CC0, stylised); Mixamo with your own Adobe account (do not commit the raw files to a public repo); Sketchfab CC0/CC-BY; commissioned |
| Weapons with moving parts | `zombies/assets/weapons/<weapon id>.glb` | Barrel along −Z, +Y up, origin at the grip, real-world metres, ≤ 12,000 triangles, one 1024² PBR set. Separate rigid child nodes named `Body`, `Magazine`, `Trigger`, `Slide` or `Bolt`/`ChargingHandle`, `Pump`, `Cylinder`, `Hammer`, and empties `Muzzle`, `EjectPort`, `GripR`, `GripL` | `weapon/models.js` `loadGunGlb()` maps such a file onto the parts and anchors (verified with the CC0 "Steel Tide" M4A1 in `test/guns.verify.mjs`), but nothing loads `assets/weapons/` at run time: a probe at load + a swap where `weapon/rig.js` builds held models | Quaternius Ultimate Guns (CC0); OpenGameArt CC0; the CC0 "Steel Tide" M4A1 already matches this layout |
| Environment map | `zombies/assets/env/night.hdr` | Equirectangular Radiance `.hdr`, 1024×512, ≤ 2 MB | `HDRLoader` (vendored in `lib/three-addons/`) + PMREM in `main.js` `applyEnvironment`; today `render/mood.js` generates the map | Poly Haven (CC0), e.g. `moonless_golf`, `dikhololo_night` |

Record the source and licence of anything added in `/CREDITS.md`.

## 9. Not done / needs headset testing

**Deployed:** commit `bf01e39` is live on the `gh-pages` branch at https://amertz-png.github.io/Home/zombies/ (Pages deployment succeeded 2026-12-01; checked beforehand that the committed tree loads under a `/Home/` sub-path with no errors or missing files). The previous version is preserved on branch `backup/pre-realism-overhaul`.

**Nothing has been run on a real headset.** Every visual and performance claim comes from headless Chromium with a software renderer (SwiftShader) or Meta's IWER emulator. The checklist in 9.1 is the plan for the owner's first headset session; 9.2 lists what is not finished in code; 9.3 what the platform cannot do.

### 9.1 First headset session (Quest 3, Quest Browser) — checklist

Before: open https://amertz-png.github.io/Home/zombies/ (already deployed), mark the room's doors and windows in the headset's Space Setup, and have a pen ready for the numbers (they go into section 10). The debug gallery (Settings → "Debug / test gallery", or open the page with `?debug=1`) is the tool for most of these.

**A. Boot, scan, room fit** (5 min)
- [ ] Enter mixed reality; the scan banner reports the right number of walls, doors and windows; the menu appears.
- [ ] Gallery → World → **Room planes**: the cyan wall rectangles sit on the real walls, the orange opening frames on the real doors / windows (magenta = stand-in openings). Boards sit just outside the real frames; stations do not overlap real furniture you care about.
- [ ] RESCAN ROOM once (the yard rebuild hitches 150–500 ms on SwiftShader: is it visible?).

**B. Performance** (10 min, Performance HUD on: Settings or gallery → World)
- [ ] Quality `auto` resolves to medium; menu idle frame vs the 13.9 ms budget; `programs +0 linked` after the scan.
- [ ] Gallery → Zombies → SET ROUND 15 → back to the game: heavy wave. Note frame mean / p95, cpu ms, calls, triangles, governor steps ("-1" after the tier name). Expected from the harness: ~131 stereo calls, ~132k triangles per eye on medium; the GPU time is the unknown.
- [ ] Repeat on `low` and `high` (gallery → World → Quality), and at 90 Hz (Settings → Refresh rate). Does 90 Hz get offered and held?
- [ ] Watch for one-off hitches: first draw of each weapon / Overclock tier (model build), the first crate roll, a purchase (panel-atlas upload), the ~77 programs compiled at the end of the scan on `auto` (SwiftShader: two frames of ~5.5 s and ~2.5 s at the scan end vs one on an explicit `medium`; SwiftShader has no `KHR_parallel_shader_compile`, so the headset number is the one that counts). Compare against quality `medium` set by hand.
- [ ] Ten minutes of play: thermal throttling, GC pauses (12 MB/s of garbage in the emulated heavy wave).

**C. Look over passthrough** (5 min)
- [ ] Blackout Off / Dim / Dark; is Dim (0.45) the right default? Darkness edges at walls and openings, shaft cards at windows, the work-light flicker strength (comfort), the yard and its fog through the doorway, muzzle / explosion flash on the real room (Flash intensity Low / Med / High).
- [ ] Flashlight on the barrel with real tracking; shadows on / off (gallery → World) for cost vs look; zombies are grounded only by that shadow (none on low): is a contact shadow needed?
- [ ] Particles' point size, decals on the real floor and frames lining up.

**D. Zombies** (10 min, gallery → Zombies)
- [ ] LINE-UP frozen: scale against the real door, skin / gear look, LOD1 bodies at 1.5–3 m, the Heavy and Bloated builds. Hit-zone capsules (World) against the bodies.
- [ ] Each type WALKING (god mode on): gait speed at 1:1, attack wind-up readability, whether the strike radius feels fair, crawler sill crossing (no dedicated animation), queueing at the openings. Time 0.25× to inspect.
- [ ] Ragdoll next ON + a kill, CUT A LIMB, BEHEAD, corpses on the real floor, sinking (hidden by the floor occluder), gibs. Creature audio: occlusion behind boards, footsteps density.

**E. Guns and hands** (10 min, gallery → Weapons, infinite ammo on)
- [ ] One weapon per reload type (P-9 mag, Bulldog revolver, Twin Barrel break, Ripsaw pump, Warden AR, Hailstorm box, an energy cell) at tier 0 and 2: recoil amplitude, lag (3 cm / 5° limits), two-hand stiffness, shoulder pocket, haptic strength on Touch Plus.
- [ ] Manual reloads (infinite ammo off): belt zone height, magwell / slide reach (7.5 cm), rack 3.2 cm, pump 5.5 cm, revolver flick (7 rad/s); does the one-handed dip fire by accident with the gun at the hip?
- [ ] Hand fit: the guns sit 2.6–3.8 cm forward of the real hand in the emulator (fix deferred: one gun-space shift of ~+3 cm Z in `weapon/handling.js`, then raked grips). Arms seated / crouching; push-out next to a real wall (high / low ready); held-gun triplanar wear look; barrel heat glow.

**F. Audio, comfort, lifecycle** (5 min)
- [ ] Mix by ear: gunshot level vs creatures vs ambience beds per phase, HRTF switching clicks, reverb indoor vs yard send, board muffling.
- [ ] Taking the headset off or opening the system menu pauses; exit and re-enter; the best round persists; nothing ever moves the camera.

### 9.2 Not finished in code

- **Zombie GLB loader not implemented** (section 8): the procedural body is the only body. Weapon GLBs have a mapping function (`loadGunGlb`) but no run-time slot; the environment `.hdr` slot has no loader.
- Grounding: System 2 removed the blob shadows; zombies are grounded only by the flashlight shadow (none on low).
- Crawlers cross a window sill by raising their ground to the sill height (no crawl-over animation); zombies do not path around furniture; corpses collide with walls and the floor only (not furniture or each other).
- Hit capsules are the canonical skeleton's radii scaled by size; fat variants get a thicker torso only as a fallback when the exact capsules miss.
- Bullets do not damage the boards they pass through. Props take hitscan rounds; projectiles, explosions and blades pass through them. No exit hole on the far side of a board.
- Distant zombies (beyond `animLodNear`) carry their last pose between animation updates: a planted foot slides up to ~3 cm (runners ~8 cm). Raise `animLodFarHz` if that reads worse in the headset.
- Garbage: 12 MB/s in the emulated heavy wave (16 in the baseline); remaining sources: boxed numbers in the anim stages / ragdoll during the first ~150 frames after a spawn, ~30 KB per frame in three.js's own uniform setters, the audio bake's first seconds.
- Textures are generated on the main thread at load (~0.5–0.7 s at medium in headless Chromium); held gun models and crate display guns are built on first use (tens of ms).
- Governor steps never change the horde skin detail maps, the gun / glove triplanar sample counts, texture resolution or render scale (those follow a tier chosen in the settings).
- Merged wall racks sample their triplanar texture in room space (grain follows the room, not the gun); the crate roll still builds one display gun per step. The held gun costs one call per material (up to 6) per eye and each board is its own mesh. The panel atlas re-uploads all 19 cells on a purchase.
- Props and dressing collide only with the floor and scanned walls; the work light hangs beside the first door whatever is there; bottles are opaque dark glass; slid corpses leave no drag marks. The yard scissor is the union of the openings in view. Ambience levels, the yard send and flicker strength were set by numbers, not by ear.
- Effect, audio-mix, texture and material tunables still live at the top of their module files (`fx/*.js` `*_TUNING`, `core/audio.js` `AUDIO_MIX` / `GUN_LAYERS`, `render/textures.js` `RECIPES`, `render/materials.js` `LOOK`), not in `zombies/data/` (section 11 lists them).
- Recoil from a shot reaches the muzzle on the next frame (the rounds an automatic fires within one long frame leave from one pose). Two-hand grabs need an empty hand (stick flick up). The emulator's controller poses are synthetic: belt zones and reach were exercised there, not with real arms.
- Planned modules never split out of `main.js` (room build, stations, rounds, economy, power-ups, HUD, menu): `ARCHITECTURE.md` section 3.
- Governor pre-warm at the scan end compiles ~77 programs in one pass (final review). If the first headset session shows a long freeze there, spread the compile itself over the menu frames (a few top-level scene subtrees per frame with the step-down quality set and restored in the same frame); with `KHR_parallel_shader_compile` on the Quest Browser the links already run in the background (`finishPrewarm`). Not done blind: SwiftShader has no parallel compile, so the gain cannot be measured here.
- Once, in one emulated Quest 3 run on `auto`, a program was built mid-play after the pre-warm (95 → 96 between the round-2 wave and the round-3 intermission); two longer runs with a watcher that names new programs (through round 5, and rounds 1–2 with weapon swaps) built none, so the cause (some rare drop, variant or effect) is not found. The perf HUD's `+N linked` counter shows it in the headset.
- Debug gallery: the world runs behind the page (a walking spawn can hurt you unless god mode is on) and the round spawner keeps running in a gallery-started game; on the desktop preview both hand buttons give to the one hand.

### 9.3 Not possible on this platform

- SSAO, a real bloom pass, lightmaps and multiview are not available (section 0.3); every draw call is issued once per eye.
- Light estimation from the real room is not available in the Quest Browser; passthrough can only be dimmed, never re-lit brighter.

## 10. Frame-time and budget log

All numbers are headless Chromium with the SwiftShader software renderer (CPU), so frame times are only useful as ratios. Draw calls and triangles are what `renderer.info` reports for one frame (both eyes in XR).

| When | Scene | Draw calls | Triangles | Notes |
| --- | --- | --- | --- | --- |
| Baseline (pre-overhaul) | desktop, bot play | 69–73 | ~41k | |
| Baseline (pre-overhaul) | emulated Quest 3, immersive-ar, wave | 142–146 | ~81k | |
| After system 1 | desktop, menu view of an opening, flashlight off | 68 | 38k | no shadow pass while the light is off |
| After system 1 | desktop, flashlight on a boarded window | 80 | 71k | shadow pass re-draws the casters |
| After system 1 | desktop heavy combat, 20 zombies, LMG on full auto, **high** | 82–99 (mean 89) | 71–81k | 779 solid + 26 glow particles, 72 debris, 23 peak voices |
| After system 1 | same, **low** (no shadows, 0.5× particles) | 68–79 (mean 74) | 38–41k | 420 solid particles, 21 peak voices |
| After system 1 | emulated Quest 3, immersive-ar, wave (governor stepped medium → low) | 136 | 78k | mean 77.6 ms / p95 89 ms under SwiftShader at 480×270 |
| After system 2 | desktop heavy combat, 20 skinned zombies (12 hunting inside, 8 at the openings), LMG on full auto, **high** | 57–104 (mean 79) | 227–238k (mean 236k) | all bodies LOD0 inside 9 m, shadow pass re-draws them; `zs.update` (AI + animation + skinning + corpses) 1.2 ms mean / 2.8 ms p95 of JS on this CPU; SwiftShader frame ~490 ms |
| After system 2 | same, **medium** (Quest default) | 52–106 (mean 71) | 111–235k (mean 175k) | `zs.update` 1.0 ms mean / 1.9 ms p95; SwiftShader frame ~380 ms |
| After system 2 | same, **low** (no shadows, no skin detail maps) | 52–90 (mean 68) | 91–114k (mean 107k) | `zs.update` 1.0 ms mean / 1.7 ms p95; SwiftShader frame ~190 ms |
| After system 2 | medium, 20 zombies standing in view: bodies visible / all forced to LOD1 / horde hidden | 85 / 85 / 77 | 116k / 39k / 4k | SwiftShader frame 202–222 / 142 / 60 ms: the skinned horde is the dominant GPU cost under the software rasteriser and is largely vertex-bound (LOD1 halves it) |
| After system 2 | emulated Quest 3, immersive-ar, wave (governor stepped medium → low) | 122–126 | 47–51k | mean 72.5–78.5 ms / p95 87–90 ms under SwiftShader at 480×270 (zombies mostly outside on LOD1) |
| After systems 3+4 | desktop bot, round 5, 2–3 zombies, pistol + hands/arms + fake support hand, **high** | 93–105 | 93–116k | wall racks now show the full-detail display guns: 12 racks = 43.5k triangles (the old baked display models were much simpler); hands 13.7k + arms 4.3k, held pistol 2.2k. Hiding the hands changed nothing measurable within the run-to-run noise (zombie count dominates) |
| After systems 3+4 | emulated Quest 3, immersive-ar, wave (governor stepped medium → low) | 130–134 | 119–133k | mean 177 ms / p95 195 ms under SwiftShader at 480×270 (system 2: 72–79 ms, 47–51k): both eyes draw the display guns (~87k of the rise) and the gloves + sleeves (~36k). Open item for the performance pass: a reduced display-gun recipe or distance LOD, and the low hand detail on a governor step |
| After systems 3+4 review fixes | emulated Quest 3, immersive-ar, wave (governor stepped medium → low) | 136 | 134–136k | mean 154–182 ms under SwiftShader (noisy). Rack guns use 1 triplanar sample. Held guns, gloves and sleeves no longer cast shadows (always behind the muzzle flashlight: 7 of 14 shadow-pass calls and ~22k triangles with an AR held, on desktop high, per the review); unequipped gun models leave the scene graph; the gun shader reuses the triplanar varyings (2 fewer vec3) |
| Before system 5 (commit b4876ce) | `perf.measure.mjs` C_heavy: desktop, 24 unkillable zombies, LMG on full auto, **high**, 320×180 | 78.7 / max 92 | 309k | frame JS 6.61 ms mean / 11.4 p95; 27 programs |
| Before system 5 (commit b4876ce) | `perf.measure.mjs` XR_C_heavy: emulated Quest 3, immersive-ar, 20 zombies, **medium** | 159.5 / max 163 | 371k (both eyes) | frame JS 7.18 ms mean; 28 programs |
| After system 5 | C_heavy, same run settings | 95.4 / max 113 | 365k | +16.7 calls (yard 7, dressing 4–5, props 5 plus their shadow casters on shadow frames), +56k triangles (yard high tier ~42k: trees 24k, merged yard props 15k, ground 3k; dressing 2.6k; props 1.2k + shadow pass); frame JS 7.79 / 15.0 p95 (render +1.1 ms: more objects to sort and submit); 44 programs, no compile during play |
| After system 5 | XR_C_heavy, same run settings | 191.2 / max 199 | 420k (both eyes) | +32 stereo calls (the yard, dressing and props are drawn once per eye); 45 programs, none linked during play; frame JS 7.01 ms. Candidates for system 6: one decal pass for yard + dressing (one atlas), props' bottles / cans / boxes as one instanced mesh, props and dressing out of the shadow pass on medium, per-eye yard skip through the eye layers |
| After system 6 | C_heavy, same run settings (high) | 77.7 / max 86 | 319k | merged occluders, panel atlas, merged rack LOD, `lod0Max`, hand LOD, single-pass cards; frame JS 7.1 ms; 44 programs, none linked during play (full table: "System 6" below) |
| After system 6 | XR_C_heavy, same run settings (medium) | 131.3 / max 136 | 264k (both eyes) | inside the ~150 stereo-call and ~300k-per-eye budgets; 12.1 MB/s of garbage (28.8 before); governor step medium → low links 0 programs (25 before) |
| After system 7 | XR_C_heavy, same run settings (medium) | 129.1 / max 133 | 263k (both eyes) | debug gallery wired in; unchanged within run-to-run noise: 11.3 MB/s of garbage, 6.1 ms frame JS, no program linked during play (full rows: "System 7" below) |

System 2 notes: the horde draws one call per layer in use (LOD0, LOD1, each gear piece worn by someone) plus the gib layer, each doubled by the flashlight shadow pass when `quality.shadows`; a JS CPU profile of heavy combat shows the zombie code (anim, skeleton, ai) at well under 1 % of samples, the rest being rendering. Bone uploads are partial (`texSubImage2D` of the dirty rows only). fx adds at most 11 draw calls (5 pools + up to 6 debris shapes); the darkness adds 2 (room planes + fallback) plus 1 for shaft cards; the station backing plates are one merged mesh. 21–32 shader programs after a wave. Software-renderer frame time at 480×270: ~84 ms in a light round, ~170 ms with 20 zombies and the LMG on high, ~120 ms on low; real Quest numbers need the in-headset Performance HUD.

### System 6: every build re-measured with one harness

All rows below come from `test/perf.measure.mjs` on the same 4-core host on the same day (2026-12-01), 200 measured frames after 120 warm-up frames, fixed 72 Hz virtual step, seed 12345, 320×180, the GPU drained before each frame. The builds are the frozen baseline and each system's commit served side by side (`git archive`); the older builds ran C and XR C only. Desktop rows are mono (one camera, shadow pass included); XR rows are the emulated Quest 3 `immersive-ar` session, both eyes. "programs" is the shader-program count at the start → end of the measured frames: a change is a compile during play. The host's CPU calibration varied between 28 and 37.6 ms across these runs (±15 %), so JS milliseconds compare only roughly between rows; calls, triangles, programs and allocation do not depend on it.

| Build | Scenario | tier | draw calls mean / max | triangles mean / max | XR triangles per eye mean / max | JS frame ms mean / p95 / max | update / render ms | programs | alloc MB/s | SwiftShader ms / frame | notes |
|---|---|---|--:|--:|--:|--:|--:|--:|--:|--:|---|
| Baseline a84ca75 | A · menu idle | - | 76 / 76 | 41k / 41k | - | 2.58 / 5.54 / 12 | 0.39 / 2.19 | 16→16 | 6.7 | 67 |  |
| Baseline a84ca75 | B · round 1 light | - | 78 / 86 | 40k / 40k | - | 4.25 / 9.17 / 22 | 0.86 / 3.39 | 18→18 | 9.3 | 67 |  |
| Baseline a84ca75 | C · heavy horde | - | 83 / 87 | 40k / 41k | - | 4.27 / 10.32 / 20 | 1.24 / 3.03 | 18→18 | 11.1 | 100 |  |
| Baseline a84ca75 | D · effects stress | - | 76 / 86 | 41k / 42k | - | 3.98 / 8.81 / 18 | 0.98 / 3.00 | 19→19 | 9.2 | 100 |  |
| Baseline a84ca75 | E · corpses | - | 82 / 85 | 40k / 40k | - | 3.56 / 7.14 / 13 | 0.80 / 2.75 | 18→18 | 9.7 | 83 |  |
| Baseline a84ca75 | XR C · heavy (stereo) | - | 123 / 128 | 80k / 80k | 40k / 40k | 2.68 / 4.01 / 8 | 0.83 / 1.86 | 17→17 | 16.1 | 50 |  |
| System 1 c6ecc6b | C · heavy horde | high | 96 / 99 | 82k / 83k | - | 5.78 / 12.95 / 20 | 1.88 / 3.90 | 23→23 | 12.9 | 233 |  |
| System 1 c6ecc6b | XR C · heavy (stereo) | medium | 163 / 173 | 104k / 121k | 52k / 61k | 4.27 / 6.38 / 11 | 1.01 / 3.26 | 23→23 | 22.1 | 100 |  |
| System 2 7e0fa8d | C · heavy horde | high | 79 / 91 | 281k / 282k | - | 5.91 / 11.37 / 29 | 2.26 / 3.65 | 25→25 | 10.4 | 717 |  |
| System 2 7e0fa8d | XR C · heavy (stereo) | medium | 140 / 146 | 294k / 351k | 147k / 175k | 5.37 / 8.47 / 19 | 1.58 / 3.79 | 25→25 | 23.4 | 267 |  |
| Systems 3+4 b4876ce | C · heavy horde | high | 79 / 92 | 309k / 322k | - | 6.70 / 14.02 / 21 | 2.70 / 4.00 | 27→27 | 12.4 | 917 |  |
| Systems 3+4 b4876ce | XR C · heavy (stereo) | medium | 159 / 165 | 371k / 426k | 185k / 213k | 6.48 / 10.37 / 21 | 1.93 / 4.55 | 28→28 | 25.7 | 350 |  |
| System 5 645f801 | A · menu idle | high | 104 / 104 | 104k / 104k | - | 5.17 / 10.21 / 22 | 0.75 / 4.42 | 39→39 | 13.0 | 467 |  |
| System 5 645f801 | B · round 1 light | high | 105 / 114 | 204k / 227k | - | 6.98 / 12.76 / 27 | 1.86 / 5.12 | 45→45 | 15.8 | 533 |  |
| System 5 645f801 | C · heavy horde | high | 95 / 113 | 364k / 378k | - | 7.35 / 13.35 / 24 | 2.69 / 4.67 | 44→44 | 14.7 | 1017 |  |
| System 5 645f801 | D · effects stress | high | 92 / 117 | 474k / 542k | - | 7.43 / 15.93 / 42 | 2.64 / 4.79 | 45→45 | 14.5 | 1150 |  |
| System 5 645f801 | E · corpses | high | 102 / 119 | 341k / 355k | - | 7.23 / 13.31 / 28 | 2.16 / 5.07 | 45→45 | 15.4 | 750 |  |
| System 5 645f801 | C · heavy horde @low | low | 76 / 84 | 126k / 132k | - | 6.30 / 12.15 / 21 | 2.25 / 4.05 | 36→36 | 11.0 | 433 |  |
| System 5 645f801 | C · heavy horde @medium | medium | 84 / 101 | 246k / 313k | - | 7.36 / 14.62 / 40 | 2.79 / 4.57 | 44→44 | 13.2 | 850 |  |
| System 5 645f801 | C · heavy horde @high | high | 95 / 113 | 364k / 378k | - | 7.75 / 14.26 / 27 | 2.61 / 5.14 | 44→44 | 14.4 | 950 |  |
| System 5 645f801 | C · heavy horde @ultra | ultra | 100 / 114 | 421k / 429k | - | 8.43 / 16.39 / 34 | 3.11 / 5.32 | 44→44 | 15.3 | 1100 |  |
| System 5 645f801 | XR C · heavy (stereo) | medium | 192 / 198 | 420k / 478k | 210k / 239k | 7.31 / 10.86 / 17 | 1.93 / 5.38 | 45→45 | 28.8 | 383 |  |
| System 5 645f801 | B · round 1 light @medium | medium | 101 / 114 | 138k / 170k | - | 6.76 / 13.93 / 19 | 1.73 / 5.03 | 45→45 | 15.9 | 467 |  |
| System 5 645f801 | D · effects stress @medium | medium | 82 / 111 | 301k / 402k | - | 6.36 / 13.57 / 27 | 2.34 / 4.01 | 45→45 | 13.5 | 917 |  |
| System 5 645f801 | E · corpses @medium | medium | 97 / 116 | 234k / 296k | - | 6.70 / 13.59 / 27 | 1.92 / 4.77 | 44→44 | 16.1 | 617 |  |
| System 5 645f801 | XR G · governor step (stereo) | low | 186 / 198 | 351k / 478k | 176k / 239k | 14.61 / 11.28 / 1455 | 1.97 / 12.64 | 45→70 (25 linked) | 29.2 | 317 | step frame 1455 ms JS, 25 programs linked from the step on |
| System 6 | A · menu idle | high | 63 / 63 | 120k / 120k | - | 3.89 / 7.24 / 18 | 0.82 / 3.07 | 39→39 | 4.3 | 467 |  |
| System 6 | B · round 1 light | high | 70 / 74 | 207k / 217k | - | 6.06 / 13.56 / 28 | 1.94 / 4.12 | 44→44 | 7.8 | 550 |  |
| System 6 | C · heavy horde | high | 78 / 86 | 319k / 320k | - | 7.09 / 13.60 / 24 | 2.88 / 4.20 | 44→44 | 12.4 | 933 |  |
| System 6 | D · effects stress | high | 78 / 89 | 442k / 485k | - | 7.41 / 15.41 / 38 | 2.78 / 4.62 | 45→45 | 12.4 | 1133 |  |
| System 6 | E · corpses | high | 78 / 93 | 293k / 297k | - | 6.33 / 15.52 / 22 | 2.41 / 3.93 | 44→44 | 9.0 | 700 |  |
| System 6 | C · heavy horde @low | low | 58 / 64 | 96k / 96k | - | 5.79 / 13.85 / 25 | 2.32 / 3.47 | 36→36 | 8.2 | 433 |  |
| System 6 | C · heavy horde @medium | medium | 68 / 80 | 158k / 182k | - | 6.78 / 13.24 / 26 | 2.81 / 3.97 | 43→43 | 10.0 | 783 |  |
| System 6 | C · heavy horde @high | high | 78 / 86 | 319k / 320k | - | 7.92 / 17.25 / 29 | 3.43 / 4.49 | 44→44 | 12.3 | 967 |  |
| System 6 | C · heavy horde @ultra | ultra | 71 / 80 | 451k / 451k | - | 8.29 / 16.49 / 73 | 3.44 / 4.85 | 44→44 | 10.5 | 1050 |  |
| System 6 | XR C · heavy (stereo) | medium | 131 / 136 | 264k / 287k | 132k / 144k | 6.27 / 9.00 / 66 | 2.00 / 4.26 | 44→44 | 12.1 | 267 |  |
| System 6 | B · round 1 light @medium | medium | 61 / 74 | 86k / 118k | - | 5.91 / 12.45 / 40 | 1.74 / 4.18 | 42→44 (2 linked) | 8.1 | 350 |  |
| System 6 | D · effects stress @medium | medium | 63 / 81 | 202k / 229k | - | 5.86 / 12.87 / 44 | 2.41 / 3.45 | 44→44 | 11.4 | 717 |  |
| System 6 | E · corpses @medium | medium | 64 / 76 | 159k / 184k | - | 6.28 / 13.82 / 25 | 2.39 / 3.90 | 44→44 | 9.3 | 550 |  |
| System 6 | XR G · governor step (stereo) | low | 126 / 135 | 208k / 287k | 104k / 144k | 5.74 / 8.63 / 16 | 1.87 / 3.87 | 94→94 | 11.9 | 183 | step frame 7 ms JS, 0 programs linked from the step on |
| System 7 | A · menu idle | high | 63 / 63 | 120k / 120k | - | 3.54 / 6.50 / 24 | 0.66 / 2.87 | 39→39 | 5.0 | - | re-run on the final code (calibration 28.2 ms vs 37.1 for the System 6 run) |
| System 7 | B · round 1 light | high | 69 / 72 | 202k / 229k | - | 6.59 / 15.26 / 45 | 2.15 / 4.43 | 44→44 | 9.8 | - |  |
| System 7 | C · heavy horde | high | 80 / 85 | 301k / 301k | - | 7.21 / 16.29 / 27 | 3.09 / 4.12 | 44→44 | 10.8 | - |  |
| System 7 | D · effects stress | high | 73 / 81 | 451k / 483k | - | 6.33 / 11.26 / 20 | 2.34 / 3.99 | 45→45 | 11.5 | - |  |
| System 7 | E · corpses | high | 78 / 87 | 312k / 315k | - | 6.13 / 13.41 / 23 | 2.30 / 3.83 | 45→45 | 10.1 | - |  |
| System 7 | C · heavy horde @low | low | 56 / 60 | 94k / 94k | - | 5.61 / 13.98 / 34 | 2.25 / 3.35 | 35→35 | 8.4 | - |  |
| System 7 | C · heavy horde @medium | medium | 61 / 72 | 161k / 185k | - | 6.21 / 13.47 / 36 | 2.66 / 3.56 | 43→43 | 10.4 | - |  |
| System 7 | C · heavy horde @ultra | ultra | 78 / 84 | 446k / 446k | - | 7.75 / 15.05 / 34 | 3.08 / 4.67 | 44→44 | 10.7 | - |  |
| System 7 | XR C · heavy (stereo) | medium | 129 / 133 | 263k / 286k | 132k / 143k | 6.10 / 8.88 / 19 | 1.94 / 4.16 | 44→44 | 11.3 | - |  |
| System 7 | XR G · governor step (stereo) | low | 124 / 133 | 208k / 286k | 104k / 143k | 5.71 / 9.02 / 20 | 1.96 / 3.75 | 96→96 | 10.5 | - | step frame 9.6 ms JS, 0 programs linked from the step on |

What the perf pass changed, emulated Quest 3 on medium in the heavy wave (XR C): stereo draw calls 192 / 198 → **131 / 136** (budget ~150; the baseline game drew 123 / 128), triangles per eye 210k / 239k → **132k / 144k** (budget ~300k), garbage 28.8 → 12.1 MB/s, render JS 5.38 → 4.26 ms, no program compiled during play. The governor's medium → low step mid-wave linked 25 programs in one 1,455 ms frame under SwiftShader before (a multi-frame freeze on the headset); it now links none and its frame costs 7 ms of JS against a 5.7 ms mean. On desktop medium the heavy wave went from 84 / 101 calls and 246k / 313k triangles to 68 / 80 and 158k / 182k; low from 76 / 84 and 126k to 58 / 64 and 96k. Desktop high and ultra (not Quest tiers) still exceed the per-eye triangle budget in the effects scenario (D, 442k mean): their bodies, LOD1 bodies, gear and gibs all cast the flashlight shadow every frame.

What SwiftShader numbers predict for a Quest 3, and what they do not:
- **They predict** draw calls and triangles exactly (they depend on the scene, not the device; the Quest Browser has no multiview, so the XR row is the real stereo submission), program compiles during play (each one is a visible hitch on Adreno), garbage per second (every MB/s is a future GC pause on the headset's slower CPU) and the relative JS cost of update vs render between builds. The XR2 Gen 2 in a browser is several times slower than this host per thread: the 6.3 ms of JS per frame here is an unknown multiple there, so the perf HUD's "cpu" line on the headset is the number that decides whether 13.9 ms holds.
- **They do not predict** GPU time at all: fill rate, overdraw of the darkness / fog / glow layers over passthrough, the MSAA resolve, the skin and triplanar shader cost, the shadow pass, foveation and render scale all run on a CPU rasteriser at 320×180 here ("SwiftShader ms / frame" only ranks scenes against each other). Nor thermal throttling, the compositor and passthrough cost, or 90 Hz behaviour. A headset run with the perf HUD on (or OVR Metrics) is required before any "holds 72 Hz" claim.
- **Per-tier expectation** (section 6 table): medium is inside both budgets in the heaviest wave with headroom (~15 calls, ~150k triangles per eye), so whether the Quest holds 72 Hz there is a GPU fill / shader question the harness cannot answer; low cuts the shadow pass, a fifth of the pixels (render scale 0.8) and half the full-detail bodies again, as the governor's floor.

## 11. Where every tuning value lives

One table for the whole game; the per-system sections above add detail. Every file is under `zombies/`. Data files are pure (no three.js) and can be edited while the dev server runs (reload the page).

| File | What it tunes |
| --- | --- |
| `data/weapons.js` | `WEAPONS` (21: name, kind, damage, rpm, magazine, reserve, spread, pellets, range, projectile speed / radius, price, crate flag, audio preset, notes), `MATERIAL_PEN` (penetration cost per surface), `BALLISTICS(_DEFAULT)` (penetration and range falloff per weapon), `SHOT_FX(_DEFAULT)` (barrel heat per shot, cooling, smoke and glow thresholds), `RELOAD_AUDIO` (reload event → foley, pitch, gain) |
| `data/handling.js` | `HANDLING_CLASSES` + per-weapon `HANDLING`: recoil springs and pattern, weight / lag, two-hand and shoulder bonuses, haptics, reload type and assisted timings; `HANDLING_GLOBAL`, `RELOAD_GLOBAL` (partial mags back to the reserve, Quick Hands ×0.5, part easing). **Edited live on `tune.html`** |
| `tune.html` / `tune.js` | Desktop weapon-handling inspector (`/zombies/tune.html`): sliders for the recoil, weight / lag, two-hand and shoulder, haptic and reload-timing fields of a chosen weapon (per-weapon overrides of `data/handling.js`), the simulated recoil response plotted; exports the edited `data/handling.js` text to paste back. Edits nothing on disk itself |
| `data/gunModels.js` | `GUN_COMMON` (display LOD coarseness, rack sway, finishes), `GUN_MODELS` (dimensions, anchors: grip, fore-end, magwell, slide, ejection port, muzzle, stock, blade; tier finishes, heat and glow colours, `glbLength`), `PART_MOTION` (moving-part travel) |
| `data/hands.js` | Hand shape and look, `ARMS` (IK, sleeves), `CONTROLLER`, `BLEND`, `POSES`, belt `ZONES`, `PUSH` (wall push-out, 11 cm max slide), `GUN_HOLD` (which pose holds what), `REACH` (grab / magwell / slide distances, rack and pump travel, flick rate), `segments` / `step` per hand detail |
| `data/zombies.js` | `ZTYPES` (hp, speed, damage, scale, board damage per type), `HIT_ZONES` multipliers, `LOCOMOTION` (gait, limp chance, later-round sprinters), `ZOMBIE_ATTACKS` (attack mix), `ZOMBIE_AI` (lanes, stand-off, wall margin, board grip, queueing, climb, crowd spacing, reach, strike radius, stagger, dying time, yard fog, LOD band, power scales, blood), `ZOMBIE_VOICE`, `GIB_PHYS` |
| `data/zombieAnim.js` | `GAITS`, `MOTION`, `LOOK` (head tracking), `ATTACKS` + key poses, `BASH`, `CLIMB`, `REACT` (hit reactions), `ANIM_LOD`, `ZONE_MULT` (per damage kind), `SEV` / `DISMEMBER` thresholds, `WOUNDS`, `GIBS`, `CORPSE` (ragdoll / fall / rest / sink) |
| `data/variants.js` | `VARIANTS` (civilian, worker, soldier, brute = "Heavy", bloated), `TYPE_VARIANTS` (type → variant odds), skin / hair / eye palettes, `GEAR_LOOK`, `HORDE_LOOK` (skin shader), `BODY_BUILD` |
| `data/economy.js` | `POINTS`, `PERKS`, `POWERUPS`, `DROPS`, `CRATE_PRICE`, `BENCH_PRICES`, `BENCH_MULT`, `AMMO_PRICE_FRAC`, `WALL_ORDER` (which guns hang on the walls), `DIFFICULTY`, `roundSpec` (count, hp, interval, max alive per round), `pickType` — section 9 invariants of `ARCHITECTURE.md` |
| `data/environment.js` | `YARD` (layout, fog curve, lamps and flicker, fog / horde cards, per-tier counts), `DRESSING`, `PROPS` (counts, sizes, rigid bodies, pendulum, sounds), `AMBIENCE` (levels per phase, board damping, horde per round, reverb cut, yard send), `ENV_GAME`, `TRAIL` (crawler blood), `RACK` (near-detail distance, hysteresis) |
| `data/quality.js` | `QUALITY` low / medium / high / ultra (render scale, foveation, shadows and map size, env map, max zombies, corpses, ragdolls, particles, decals, gibs, casings, glow sprites, shafts, darkness room, voices / HRTF / reverb, anim and body LOD, `lod0Max`, `lod1Shadow`, hand / rack detail, textures), `PERF` (auto tier per device, refresh rate, governor window and ratio) |
| `data/tuning.js` | `MOOD` (blackout presets, grade, exposure, flashlight, environment, hemisphere / key light, shafts, dust, fx ambient, flash presets and strengths, volume steps), `FX_GAME` (wall spray, impact power, barrel heat, explosion size, board depth, station plates), `AUDIO_GAME` (casing threshold, impact gain, vocal interval, indoor reverb), `FIRE` (shots per long frame), `HANDS` (grip-vs-ray offset) |
| `fx/particles.js` `decals.js` `debris.js` `segs.js` `impacts.js` | `PARTICLE_TUNING`, `DECAL_TUNING` (+ `DECAL_KINDS`), `DEBRIS_TUNING`, `SEG_TUNING`, `IMPACT_TUNING`: effect looks and lifetimes (still in the module files) |
| `core/audio.js` | `AUDIO_MIX` (bus levels, voices, HRTF, reverb), `GUN_LAYERS` (per-class gunshot layers); recorded samples via `assets/audio/manifest.json` |
| `render/textures.js` / `render/materials.js` / `render/mood.js` | `RECIPES` (procedural texture recipes), `LOOK` (material looks), darkness-shader constants (`uDarkTint`, `uLightTint`, fallback distance) |
| `core/settings.js` | `SETTINGS_SCHEMA`: the player's settings, their allowed values and defaults (section 5 of `ARCHITECTURE.md`) |
| `game/debug.js` / `game/debugTools.js` | Gallery layout (`SPAWN_DISTANCE` 2.5 m, limb list, weapons per page); spawn wall clearance and line-up spacing (`WALL_KEEP`, `LINEUP_GAP`), capsule colours |
