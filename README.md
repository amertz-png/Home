# Quest Apps

Two WebXR apps for the Meta Quest Browser. No build step, no dependencies to install — plain static files.

| App | Folder | What it is |
| --- | --- | --- |
| Golf Range Tools | `golf/` | Swing tempo trainer (3:1 guide tones, club speed, estimated carry) and a putting green that scores start line and pace |
| Breach Night | `zombies/` | Mixed-reality round-based zombie survival. Zombies enter through the doors and windows in your room scan; points buy 21 weapons, perks and upgrades mounted on your walls |

Also in this repo: `gander/`, a 2D browser game (not WebXR). `index.html` holds the game, with `car3d.js` and `seg/` beside it. Street mode opens a scanner screen (live viewfinder where the browser allows the camera, otherwise the phone's own camera): photograph a real parked car and it is outlined, identified, cropped into its own photo card and parked in a stall with game stats (lock tier, tracker, condition, fence value) rolled from its class. In the Claude artifact copy a stored car is registered in a shared registry under a fingerprint of its plate, so no other player can take it, and a leaderboard counts registered cars; served from this repo there is no shared registry. Each scanned car also gets a studio-style image: the car is cut out of the player's own photo on the device and set on a clean backdrop, with the plate blacked out (the original photo stays one tap away). A quick cutout appears at once; a precision cutout then replaces it, made by MobileSAM (a small Segment Anything model) running in a Web Worker on the device and prompted with the car's box. The model files are large and are not in git: run `sh gander/seg/fetch-models.sh` to fetch them, or the game keeps the quick cutout (see `gander/seg/README.md`). In the garage each car is shown as a 3D model you can turn (`gander/car3d.js`, three.js from a CDN): it is generated from the model's dimensions, roofline, lamps, grille and wheels as Claude recalls them, or from a body-style template, then painted and fitted with the garage parts. It is a generated model, not a 3D scan. Cars in the garage can be sold to the shop (65% of fence value, clean cars only), to salvage (40%), or to other players on a market with fixed-price listings and timed auctions paid in game cash; the player market, like the registry, exists only in the Claude artifact copy. Then pop the locks in a timing mini-game and fill buyers' wish lists while keeping heat under 100. Automatic identification of the car only works in the Claude artifact copy, where the page can ask Claude; served from this repo you tag make, model and class yourself. Practice lot mode needs no camera and uses invented cars. When you call it a night you choose which cars to sell and which to keep; kept cars go to a garage where you can rename, replate, respray and fit them out (finish, livery, spoiler, glass, body kit, roof, underglow), restore the bodywork, and sell later. Open `http://localhost:8767/gander/` or the file itself.

## Put it on the headset

WebXR needs an `https://` address, so the folder has to be hosted somewhere.

**GitHub Pages:** create a repository, upload the contents of this folder, then Settings → Pages → Deploy from branch → `main` / root. Open `https://<user>.github.io/<repo>/` in the Quest Browser.

Any other static host works the same way (Netlify Drop, Cloudflare Pages, …).

## Try it on a computer

```bash
python3 -m http.server 8767
```

Then open `http://localhost:8767/`. Golf shows a demo view (Space = demo swing, M = switch tool). Breach Night (`/zombies/`) has a mouse-and-keyboard preview: mouse aims and fires, F = grip (buy / repair), R = reload, wheel or Q / E = switch weapon, H = hands free, L = flashlight, Esc or P = pause.

URL options for `/zombies/`:

| Option | What it does |
| --- | --- |
| `?bot=1` | Self-playing desktop preview (aims at the nearest zombie and fires) |
| `?debug=1` | Opens the **debug / test gallery** straight after entering (desktop preview, or after the room scan in the headset) |

### Debug / test gallery

In the headset menu: Settings → "Debug / test gallery" (or `?debug=1`). Three tabs:

- **Zombies**: spawn each visual variant (Civilian, Worker, Soldier, Heavy, Bloated) or gameplay type (walker, runner, crawler, brute, bloater) 2.5 m in front of you (pulled in front of a nearer wall), frozen or walking; a line-up of all five; kill all; ragdoll on the next kill; cut a limb or behead the nearest zombie; set the round; time scale 1× / 0.25×.
- **Weapons**: give any of the 21 weapons at tier 0, 1 or 2 to the left or right hand; infinite ammo; god mode; +10,000 points.
- **World**: blackout, flashlight, shadows and performance HUD toggles; cycle the quality tier; hit-zone capsule and room plane / opening debug draws; time scale.

The world keeps running behind the page (walking spawns walk), the hands do not fire while it is open. Blackout, shadows, god mode, infinite ammo and time scale are session-only; flashlight, perf HUD and quality are your saved settings. If no game is running, the first spawn / weapon / round action starts one and leaves it paused behind the page.

### Tuning

- Every gameplay and feel number lives in `zombies/data/*.js` (table in `REALISM_OVERHAUL_PLAN.md`, "Where every tuning value lives").
- `http://localhost:8767/zombies/tune.html` is the desktop **weapon handling inspector**: per-weapon recoil, weight / lag, two-hand and shoulder bonuses, haptics and reload timings, with a plot of the simulated recoil response; it exports the edited `data/handling.js` text to paste back.

## Tests

Start the dev server first (`python3 -m http.server 8767` in the repo root). Browser tests use Playwright's Chromium (`/opt/node22/lib/node_modules/playwright` by default, or set `NODE_GLOBAL`), run headless with SwiftShader at 480×270, and take `URL=http://host:port` to test another server. The XR tests drive a real WebXR session through Meta's IWER emulator (Quest 3 profile, synthetic room scan with a door and a window): pass a folder that holds `node_modules/iwer`.

```bash
# pure / Node
node --test test/skeleton.test.mjs test/zombie.anim.test.mjs test/zombie.damage.test.mjs test/handling.test.mjs test/reload.test.mjs
node test/room.test.mjs
node test/golf.test.mjs
# browser (desktop preview)
node test/zombies.browser.mjs <shots> 3      # self-play
node test/zombies.economy.mjs <shots>        # points, buys, crate, overclock, perks, every weapon, power-ups, settings, game over
node test/zombies.combat.mjs <shots>         # hit zones, damage, dismemberment, corpses
node test/guns.verify.mjs  node test/hands.verify.mjs  node test/fx.verify.mjs  node test/zombies.body.verify.mjs
node test/materials.verify.mjs  node test/audio.verify.mjs  node test/env.verify.mjs
node test/debug.verify.mjs <shots>           # the gallery page alone, stub actions, layout
node test/debug.game.mjs <shots>             # the gallery in the real game: every action checked on the live game
# XR (IWER)
node test/xr.emulated.mjs <dir with node_modules/iwer>
node test/mood.xr.mjs <dir with node_modules/iwer> [shots]
node test/playthrough.e2e.mjs <dir with node_modules/iwer> [shots] [desktop|xr]   # end-to-end play-through, both modes
# performance harness (draw calls, triangles, programs, garbage, JS ms; before / after against another build; see test/perf/README.md)
node test/perf.measure.mjs --url http://localhost:8767 --label current --out <dir>/current.json --iwer <dir with node_modules/iwer>/node_modules/iwer
```

## Layout

- `lib/xrkit.js` — shared session, controller, panel and synth-audio helpers
- `lib/three.module.js`, `lib/three.core.js`, `lib/three-addons/` — three.js r187 (MIT, see `lib/THREE-LICENSE`)
- `golf/physics.js` — tempo detector, ball flight and putting maths (pure, unit-tested)
- `zombies/` — Breach Night; module map and contracts in `zombies/ARCHITECTURE.md`, the realism overhaul plan, status and owner checklist in `REALISM_OVERHAUL_PLAN.md`, optional asset slots in `zombies/assets/README.md`
