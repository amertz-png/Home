# Breach Night performance harness

`test/perf.measure.mjs` plays fixed, seeded workloads in headless Chromium (WebGL through SwiftShader, a CPU rasteriser) and records, per frame, what the game submits and how much main-thread JavaScript it costs. It writes a JSON file and a Markdown report next to it (`<out>.md`).

```sh
# frozen pre-overhaul baseline (served on 8766) and the working copy (8767)
node test/perf.measure.mjs --url http://localhost:8766 --label baseline --out <dir>/baseline.json
node test/perf.measure.mjs --url http://localhost:8767 --label current  --out <dir>/current.json --compare <dir>/baseline.json
# comparison table only, from two saved runs
node test/perf.measure.mjs --diff <dir>/baseline.json <dir>/current.json
```

Useful options: `--only C_heavy,XR_C_heavy`, `--frames 200`, `--warm 120`, `--repeats 3` (per-frame minimum of identical repeats; slower, steadier), `--tiers low,medium,high,ultra|none`, `--no-xr`, `--xr-tier medium`, `--alloc` (adds a sampling heap-profiler pass that names the top allocating functions), `--desktop-tier medium` (A-E at that tier; use with `--tiers none`), `--shots`. The XR run needs the IWER emulator (`IWER=<dir>` holding `build/iwer.min.js`; by default the session scratchpad copy). A full current-build run takes 30 to 45 minutes on a 4-core host, mostly SwiftShader rasterising skinned zombies.

## How it works

- **One adapter.** Everything the harness knows about the game is in `installAdapter()` at the top of the file, the only code that touches `window.__z`. It feature-detects the hook: the baseline offers `spawnZombie, G, R, zombies, hands, giveWeapon, newGame, renderer, scene`; the current build adds `ctx, settings, setTier, zs, spawnVariant`. The detected set is written to the report (`caps`). If the hook changes, fix the adapter, not the scenarios.
- **Deterministic.** `Math.random` is replaced by a seeded generator before any page script runs. `requestAnimationFrame` is gated: the page only advances when the driver asks for n frames, and every frame gets the next fixed virtual timestamp (1000/72 ms), so game time does not depend on how slowly SwiftShader draws. In XR the `XRSession` frame callback is wrapped the same way. Player health is frozen, ammo is bottomless and the game's own spawner is parked. The harness spawns every zombie.
- **What is timed.** *frame* is the wall time inside the animation-loop callback (the three.js loop and the game's frame function; in XR, the XRSession callback). *render* is the time inside `renderer.render()` (wrapped on the instance): scene traversal, sorting, state changes, uniform and buffer uploads and GL command submission, not rasterisation. *update* is frame minus render: game logic, including `zs.render` bone-texture uploads. Before each frame starts, outside the timed window, the harness calls `gl.finish()` so SwiftShader's back-pressure from the previous frame is not counted as JavaScript (`--no-drain` turns this off).
- **What is counted.** `renderer.info.render.calls/triangles` is read inside the wrapper right after each `render()` (both eyes in XR, and the shadow pass is included). The harness also counts raw GL draws, triangles, instances, buffer and texture uploads and `linkProgram` calls on the WebGL2 prototype, as a cross-check that does not depend on three.js. It records `renderer.info.programs` at the start and end of the measured frames: **"recompile? YES" means a shader program was linked during play**, which shows up as a hitch on the headset. It also records `renderer.info.memory` textures and geometries, and the JS heap.
- **Pools.** After every scenario on a build with quality tiers the adapter reads the live pools against the tier's caps (full-detail bodies against `lod0Max`, corpses, ragdolls, gibs, live decals, particles, audio voices and their peak). They go into a table of their own: a value over its cap is a bug. One allowance: the audio engine lets up to 12 voices that were just stolen fade out for ~12 ms on top of `quality.voices` (the panner slots stay at the cap), so the peak can read up to `cap (+12)`.
- **Heap.** *alloc MB/s* is heap growth inside the frame callbacks, skipping frames in which a GC ran, at 72 Hz. It is garbage the collector must clean up later. *retained KB/s* is the difference between the heap after a forced full GC before the measured frames and after another one at the end, divided by the virtual seconds measured. A clearly positive number that keeps growing with `--frames` is a leak. Over 200 frames (2.8 s) a few hundred KB/s is still mostly caches filling up.

## Scenarios

| Id | Workload |
| --- | --- |
| A_menu | Desktop preview idling on the in-world main menu. |
| B_light | Round 1 feel: 6 normal-health walkers approaching the boards, refilled as they die; pistol. |
| C_heavy | `quality.maxZombies` of the active tier (24 on a build without tiers, the desktop default "high"), unkillable: half inside hunting the player, half held at the boards (boards repaired every frame); LMG on full auto. The current build also runs `C_heavy@low/medium/high/ultra` (tier forced through settings before boot and through `__z.setTier`). |
| D_effects | 12 unkillable targets plus a one-hit bloater (explodes) every 20 frames; the gun cycles plasma, grenade launcher, SMG, sawed-off and flamethrower. |
| E_corpses | One-hit zombies refilled into free pool slots and killed by the AR, so the pool and corpse caps stay saturated. |
| XR_C_heavy | C inside an emulated Quest 3 `immersive-ar` session (IWER, synthetic 4 x 5 m room with a door and a window). It runs at tier `medium`, the Quest default, with 20 zombies; a build without tiers uses 20. This is the stereo draw-call and triangle figure. |
| XR_G_govstep | Current build only (needs `setTier`). XR C on quality `auto` with a Quest Browser user agent, so `auto` resolves to `medium` as on the headset; 60 frames into the measured window the adapter makes the step the automatic governor makes when frames run late (`setTier(lower, 'governor')`, medium to low). The report gives the step frame's time and the programs linked from the step on (0 = no hitch from shader compiles). |

## What these numbers predict for a Quest 3, and what they do not

SwiftShader runs the GPU work on the host CPU, so the measurements fall into three groups.

**Meaningful (they transfer to the headset almost 1:1):**
- **Draw calls and triangles.** They depend on the scene, not on the device. Quest Browser has no multiview, so every call is issued once per eye. The XR row is the real stereo count. Desktop rows are mono: doubling them gives an upper bound, because the shadow pass is not doubled.
- **Program count and recompiles.** A link during play is a visible hitch on Adreno.
- **JS cost in relative terms.** Update/render JS time, allocation rate and retained growth show where main-thread time and garbage come from, and whether a change made them better or worse. The Quest 3 CPU (Snapdragon XR2 Gen 2, in a browser) is several times slower than this host. Compare ratios between runs on the same host, not absolute milliseconds against the budget. The report records a CPU calibration number so runs on different hosts can be compared roughly.
- **Texture and geometry counts and estimated texture MB.** These are a proxy for GPU memory and upload stalls.

**Not meaningful:**
- **GPU time.** Fill rate, overdraw, MSAA resolve, shader ALU cost, the shadow-map pass, foveation and render scale all run on a CPU rasteriser here, at a tiny viewport. The "SwiftShader wall ms / frame" column only shows that one scene is heavier to rasterise than another; it does not predict the headset's GPU frame time. Use the in-headset Performance HUD (OVR Metrics Tool or the game's `perfHud` setting) for that.
- **Absolute frame rate, thermal throttling, compositor, passthrough and the XR runtime's own cost.**

## Budget targets (Quest 3, Meta Quest Browser)

| Budget | Target |
| --- | --- |
| Frame time at 72 Hz | 13.9 ms, CPU and GPU each (they overlap, and either one over budget drops frames) |
| Frame time at 90 Hz | 11.1 ms |
| Draw calls per frame, stereo (both eyes) | <= ~150 |
| Triangles per eye | <= ~300k |
| Shader programs linked during play | 0 after warm-up |
| Steady-state garbage | as close to 0 as possible; every MB/s is a future GC pause |

The report marks values over the draw-call and triangle budgets with `!`. For JS, aim for a host-side frame mean well under a quarter of the 13.9 ms budget in the heavy scenario. That is a rule of thumb, not a measurement, because of the CPU gap described above.
