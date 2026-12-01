# Optional assets (drop-in slots)

Breach Night runs with **no** files in this folder. Each slot below replaces a procedural or synthesised default. A missing, broken or undecodable file is skipped silently and the default stays in place. Record the source and licence of anything you add in `/CREDITS.md`.

```
zombies/assets/
  audio/
    manifest.json      event name -> sample files (the audio loader reads only this)
    guns/              recorded gunshots (shipped, CC0, see /CREDITS.md)
    zombie/            creature vocals            (empty: add your own)
    foley/ impacts/ steps/ ambience/              (empty: add your own)
  zombies/<variant>.glb                            NOT READ: no zombie GLB loader exists (procedural bodies only)
  weapons/<weapon id>.glb                          NOT READ by the game: weapon/models.js loadGunGlb() exists, nothing calls it
  env/night.hdr                                    NOT READ: the night environment map is generated in code
```

## Audio: live now

`zombies/core/audio.js` loads `audio/manifest.json` after the first user gesture, while synthesis is already playing, and never blocks a frame. A manifest entry replaces the synthesis of its event:

```json
{
  "gun.pistol": { "urls": ["guns/pistol_1.ogg", "guns/pistol_2.ogg"], "gain": 1.5 },
  "zom.walker.growl": ["zombie/walker_growl_1.ogg", "zombie/walker_growl_2.ogg"],
  "foley.magInsert": "foley/mag_in.ogg"
}
```

- **Form:** `event: url | [urls] | { urls, gain, bus, positional, loop, prio, send, maxInst }`. URLs are relative to `manifest.json`. Keys starting with `_` are ignored.
- **Unknown names:** an event name the engine does not know becomes a new sample-only event. Use the object form to set its `bus` (`weapons | creatures | impacts | ambience | ui`), `positional: false` for head-locked, and `loop: true`.
- **Variations:** each event picks a random file without repeating the previous one, with slight pitch and level jitter on every play.
- **List only files that exist.** The engine ignores a missing file, but the browser still logs a 404 for it.

### File format

- 48 kHz **mono** Ogg Vorbis (or Opus), about q4 / 96–128 kbps.
  - Stereo is accepted, but positional sounds are panned by the engine.
  - Loops may be stereo.
- Peaks around **−1 dBFS**, at most 5 ms of silence before the transient, and tails faded to silence.
- **Dry and close.** The engine adds the room with its own convolution reverb.
- Lengths:
  - gunshots ≤ 1.6 s, automatic weapons ≤ 0.9 s
  - foley 0.05–0.6 s
  - vocals ≤ 2.5 s
  - loops 6–20 s, seamless
- 3–6 variations per one-shot event.
- Keep the whole `audio/` folder small. The shipped gunshots total about 260 KB, and the budget is about 1.5 MB.

### Event names

| Group | Events |
| --- | --- |
| Gun bodies | `gun.pistol` `gun.revolver` `gun.smg` `gun.rifle` `gun.dmr` `gun.lmg` `gun.shotgun` (recorded, shipped). These are synthesised: `gun.magnum` `gun.sawed` `gun.nailer` `gun.gl` `gun.xbow` `gun.plasma` `gun.rail` `gun.arc` `gun.disc` `gun.orb` `gun.explosion` |
| Weapon loops | `loop.flame` `loop.cryo` `loop.beam` |
| Reload and handling | `foley.dryFire` `magEject` `magInsert` `slideRack` `slideRelease` `boltRack` `hammerCock` `cylOpen` `cylClose` `cylSpin` `shellInsert` `pumpBack` `pumpForward` `cellEject` `cellInsert` `cellCharge` `holster` `handling` (all prefixed `foley.`) |
| Casings | `casing.hard` `casing.carpet` `casing.wood` `shell.hard` |
| Melee | `melee.swing` `melee.hit` `melee.energySwing` |
| Creatures | `zom.<set>.<vocal>`. Sets: `walker` `runner` `crawler` `brute` `bloater`. Vocals: `growl` `moan` `breath` `attack` `pain` `death` `scream` |
| Footsteps | `step.hard` `step.carpet` `step.wood` `step.drag` |
| Barricades | `barricade.thump` `barricade.crack` `barricade.break` `barricade.repair` |
| Impacts | `imp.flesh` `imp.gore` `imp.bone` `imp.headshot` `imp.plaster` `imp.wood` `imp.metal` |
| Ambience (loops) | `amb.roomtone` `amb.wind` `amb.horde` |
| UI | `ui.buy` `ui.deny` `ui.round` `ui.pickup` `ui.hit` `ui.perk` |

`engine.describeEvents()` prints the live list with each event's bus, maximum length and current source (`sample`, `baked` or `synth`).

Gunshots are layered, so a replaced `gun.*` body still gets the synthesised trigger click, action cycling, sub thump, Overclock layer and reverb.

- Per-class layer settings live in `GUN_LAYERS` in `core/audio.js`.
- Per-weapon overrides live in the `audio` field of `data/weapons.js`, for example `audio: { preset: 'magnum', sub: 0.12 }`.
- To give one weapon its own recordings, add a manifest event such as `"gun.bulldog": { "urls": [...] }` and set `audio: { preset: 'magnum', sample: 'gun.bulldog' }`.

### Wanted (owner-supplied)

| Slot | Suggested files |
| --- | --- |
| `audio/zombie/` | Mono, ≤ 2.5 s. Ideally idle ×6, alert ×4, attack ×4, pain ×4, death ×4 and brute roar ×2, mapped to `zom.<set>.<vocal>` |
| `audio/foley/` | Magazine out and in, slide or bolt rack, dry fire, shell insert, pump, mapped to `foley.*`. The FFSL "Prepared SFX" set has no clean mechanical takes, so these are still synthesised |
| `audio/impacts/`, `audio/steps/` | `imp.*`, `step.*` |
| `audio/ambience/` | `amb.roomtone`, `amb.wind`, `amb.horde`; stereo loops ≤ 20 s |

Legitimate sources:

- freesound.org with the CC0 filter
- OpenGameArt CC0 packs
- Kenney (CC0)
- your own recordings

## Models and environment (slots reserved, not read yet)

Only the audio slots above are live. The three slots below are documented so assets can be sourced to the right spec, but
**the game does not load any of them today**:

- **Zombie bodies**: there is no loader. It needs `zombie/assets.js` (GLTFLoader without Draco, a Mixamo `mixamorig:*` /
  Unreal `pelvis, spine_01…` bone-name map onto the 18-bone rig in `zombie/skeleton.js`, `createRig({ joints })` +
  `restCorrection`, re-binding the skin to the canonical skeleton, fallback to the procedural body) and a path in
  `zombie/horde.js` for a second skinned geometry with the same `hordeRegion` attribute layout.
- **Weapons**: `loadGunGlb(weaponId, url)` in `weapon/models.js` maps a glTF onto the procedural gun's parts and anchors
  (`test/guns.verify.mjs` exercises it when `GLB=<file>` is set), but nothing in the game calls it for
  `assets/weapons/<id>.glb` yet: it needs a probe at load and a swap in `weapon/rig.js` where held models are built.
- **Environment map**: `render/mood.js` `makeNightEnvironmentEquirect` generates the night sky; an `.hdr` slot needs the
  vendored `three/addons/loaders/HDRLoader.js` and a PMREM pass in `main.js` `applyEnvironment`.

| Slot | Requirements |
| --- | --- |
| `zombies/<variant>.glb` (civilian, worker, soldier, heavy) | Binary glTF 2.0 without Draco, meshopt or KTX2. One skinned mesh and one material, ≤ 4 bone influences. Humanoid rig with Mixamo (`mixamorig:*`) or Unreal-style bone names, in T- or A-pose. Metres, ~1.75 m tall (heavy ~2.1 m), feet at the origin. ≤ 8,000 triangles (heavy ≤ 12,000). Base colour + normal + ORM at 1024² or 512². No animation clips needed |
| `weapons/<weapon id>.glb` | Barrel along −Z, +Y up, origin at the grip, real-world metres. ≤ 12,000 triangles and one 1024² PBR set. Rigid child nodes named `Body`, `Magazine`, `Trigger`, `Slide` or `Bolt`/`ChargingHandle`, `Pump`, `Cylinder`, `Hammer`, plus empties `Muzzle`, `EjectPort`, `GripR`, `GripL`. Weapon ids are in `data/weapons.js` |
| `env/night.hdr` | Equirectangular Radiance `.hdr`, 1024×512, ≤ 2 MB (e.g. Poly Haven `moonless_golf`, CC0) |
