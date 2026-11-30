// Self-playing desktop run: loads the game with ?bot=1 and reports state every few seconds of game time.
// usage: node test/zombies.browser.mjs [screenshot-dir] [samples]      (URL=http://host:port to test another server)
import { createRequire } from 'node:module'; const { chromium } = createRequire(process.env.NODE_GLOBAL || '/opt/node22/lib/node_modules/')('playwright');
import assert from 'node:assert/strict';
const out = process.argv[2], N = Number(process.argv[3] || 5), url = process.env.URL || 'http://localhost:8767';
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 480, height: 270 } }); // SwiftShader is a CPU rasteriser: keep it small so game time keeps up
const errs = []; pg.on('pageerror', (e) => errs.push(String(e.stack || e))); pg.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await pg.goto(url + '/zombies/?bot=1');
await pg.waitForFunction(() => window.__z && window.__z.G.state === 'intermission', null, { timeout: 30000 });
const gameWait = (sec) => pg.evaluate((sec) => new Promise((res) => { const z = window.__z, t0 = z.ctx.time.game, w0 = performance.now(); const id = setInterval(() => { if (z.ctx.time.game - t0 >= sec || z.G.state === 'over' || performance.now() - w0 > sec * 6000) { clearInterval(id); res(); } }, 50); }), sec);
const snap = () => pg.evaluate(() => { const z = window.__z; return { state: z.G.state, round: z.G.round, game: +z.ctx.time.game.toFixed(1), hp: Math.round(z.G.hp), pts: z.G.points, kills: z.G.kills, alive: z.alive, open: z.R.openings.length, st: z.R.stations.length, tier: z.ctx.quality.name, zs: z.zombies.filter((q) => q.state !== 'dead').map((q) => q.state[0] + ':' + q.typeName).join(',') }; });
const log = [];
for (let i = 0; i < N; i++) { await gameWait(5); log.push(await snap()); if (out) await pg.screenshot({ path: `${out}/z-${i}.png` }); }
console.log(log.map((l) => JSON.stringify(l)).join('\n')); console.log('errors:', errs.slice(0, 8));
const last = log[log.length - 1];
assert.equal(errs.length, 0, 'no page errors'); assert.equal(last.st, 19, 'every wall station is present'); assert.ok(last.game >= N * 5 - 1 || last.state === 'over', 'game time advances');
await b.close(); console.log('bot run OK');
