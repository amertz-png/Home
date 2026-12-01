# Credits and licences

Everything in this repository is original work unless it is listed here.

## Breach Night (`zombies/`)

### Audio

**Recorded gunshots: `zombies/assets/audio/guns/*.ogg` (26 files)**

- **Source:** Free Firearm SFX Library by Ben Jaszczak / Still North Media (Kickstarter, 2014), from the mirror at https://github.com/buddingmonkey/FreeFirearmsSFXLibrary (branch `main`, folder `Prepared SFX/`).
- **Licence:** CC0 1.0 Universal (public domain dedication), per that repository's `LICENSE` file. Attribution is not required; it is given here for provenance.
- **Processing** (this project): single shots cut from the near-distance perspective files, using one microphone channel per variation. Each was resampled to 48 kHz, high-passed at 30 Hz and trimmed to the transient with 4 ms of lead-in. The tail was faded over the last 40 %, peaks were normalised to −1 dBFS, and the result was encoded mono Ogg Vorbis q4.

| Files | Source file (`Prepared SFX/<folder>/`) | Firearm |
| --- | --- | --- |
| `pistol_1`, `pistol_2` | `1911/A_42P.wav` | Colt 1911, .45 ACP |
| `pistol_3`, `pistol_4` | `Walther PPQ/X_39P.wav` | Walther PPQ, 9 mm |
| `revolver_1`–`revolver_3` | `Smith & Wesson 642/V_27P.wav` | S&W 642, .38 Special |
| `smg_1`–`smg_3` | `Carl Gustav M45/G_31P.wav` | Carl Gustaf m/45, 9 mm |
| `smg_4` | `PPSh/P_30P.wav` | PPSh-41, 7.62×25 |
| `shotgun_1`, `shotgun_4` | `Nova/O_21P.wav` | Benelli Nova, 12 gauge |
| `shotgun_2` | `Model 12/K_22P.wav` | Winchester Model 12, 12 gauge |
| `shotgun_3` | `CD/H_21P.wav` | Charles Daly pump, 12 gauge |
| `rifle_1`, `rifle_2` | `AR-15/D_32P.wav` | AR-15, 5.56×45 |
| `rifle_3`, `rifle_4` | `AK-47/C_28P.wav` | AK-47, 7.62×39 |
| `heavy_1`, `heavy_2` | `Mosin Nagant/M_21P.wav` | Mosin–Nagant, 7.62×54R |
| `heavy_3` | `Tikka/W_29P.wav` | Tikka T3, .30-06 |
| `lmg_1`–`lmg_3` | `SKS/U_14P.wav` | Norinco SKS, 7.62×39 |
| `lmg_4` | `AK-47/C_29P.wav` | AK-47, 7.62×39 (first shot of a burst) |

**Synthesised audio:** everything else is generated at run time by `zombies/core/audio.js` and is original to this project. That covers the mechanical and foley sounds, sub layers, Overclock layers, energy weapons, creatures, impacts, footsteps, ambience, UI and the reverb impulse responses.

### Other assets

None. The zombie bodies and gear, the guns, the hands and arms, the yard, the props, every texture and the night environment map are generated in code at run time (`zombies/zombie/body.js`, `zombies/weapon/models.js`, `zombies/player/hands.js`, `zombies/room/*.js`, `zombies/render/textures.js`, `zombies/render/mood.js`) and are original to this project. Optional owner-supplied drop-ins are described in `zombies/assets/README.md` (only the audio slots are read by the game today); anyone who adds a file should add its source and licence here.

## Third-party code

- three.js r187 (`lib/three.module.js`, `lib/three.core.js`) and the add-ons vendored in `lib/three-addons/`: MIT licence, © 2010–2026 three.js authors (see `lib/THREE-LICENSE`).

## Test-only tools (not shipped, not in the repository)

- IWER (Immersive Web Emulation Runtime) 2.8.0 by Meta, MIT licence, with its dependencies gl-matrix (MIT) and webxr-layers-polyfill (Apache-2.0): loaded from a local `node_modules` by the XR tests (`test/xr.emulated.mjs`, `test/mood.xr.mjs`, `test/playthrough.e2e.mjs`, `test/perf.measure.mjs`).
- Playwright with its bundled Chromium (Apache-2.0): drives every browser test.
