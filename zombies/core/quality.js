// Quality tiers, the frame-time monitor and the automatic governor (ARCHITECTURE.md section 5).
//
//   ctx.quality            live copy of the active tier from data/quality.js. The object is never replaced, its
//                          fields are overwritten in place, so modules may keep a reference and read it per frame.
//   initQuality(renderer)  once at boot: resolves settings.quality and applies it.
//   setTier(name, source)  apply 'low' | 'medium' | 'high' | 'ultra' now; emits ctx 'qualityChanged'(name, source) on a
//                          change. source is 'governor' for the automatic step-down (mid-round: listeners should skip
//                          anything that recompiles shaders), otherwise undefined.
//   prepareSession()       call just before requesting an XR session (render scale can only change then).
//   attachSession(session) call once the session runs: requests the refresh rate from settings.refresh (72 or 90 Hz,
//                          when the browser lists it; changing the setting mid-session asks again), reads the frame budget.
//   qualityFrame(dtRaw, cpuMs) once per frame after renderer.render(), with the unclamped frame delta in seconds and the
//                          main-thread milliseconds the frame callback took (JS + GL submission, measured by the caller).
//   perf                   monitor read-out; call perf.refresh() (a few times a second at most) before reading
//                          mean / p95 / worst / fps / cpu / cpuP95. calls, tris, programs, links, hz, last and budget are live.
//
// The user's choice lives in settings.quality ('auto' or a tier name). Changing that setting re-resolves the tier.
// On 'auto' the governor steps down one tier whenever the mean frame time of a 3-second window of play is more than
// 1.15x the display's frame period. It never steps back up on its own (so never during a round): choosing a quality
// in the settings, or reloading the page, is what resets it.
import { ctx } from './ctx.js?v=3';
import { settings } from './settings.js?v=3';
import { QUALITY, QUALITY_ORDER, PERF } from '../data/quality.js?v=3';

const live = Object.assign({}, QUALITY[PERF.autoDesktop]);
ctx.quality = live;

const ring = new Float32Array(PERF.window), sorted = new Float32Array(PERF.window); // frame deltas in ms
const cpuRing = new Float32Array(PERF.window);                                         // frame-callback CPU ms
let renderer = null, session = null, ringN = 0, ringK = 0, accMs = 0, accN = 0, stepped = 0, lastPrograms = 0;

export const perf = {
  tier: live.name,                    // active tier name
  auto: true,                         // settings.quality === 'auto'
  stepped: 0,                         // tiers the governor has dropped since the setting was last chosen
  budget: 1000 / PERF.fallbackHz,     // display frame period in ms
  last: 0, calls: 0, tris: 0,         // last frame: delta ms, draw calls, triangles (both eyes in XR, shadow pass included)
  mean: 0, p95: 0, worst: 0, fps: 0,  // frame interval over the last PERF.window frames, filled by refresh()
  cpu: 0, cpuP95: 0,                  // main-thread ms inside the frame callback (game JS + render submission), same window
  programs: 0, links: 0,              // shader programs alive; programs linked since the session (or the page) started
  hz: 0,                              // refresh rate the session reports (0 outside a session)
  frames: 0,
  refresh() {
    if (!ringN) return perf;
    const base = sorted.length - ringN; let sum = 0;
    sorted.set(ring); sorted.sort();  // unused slots are 0 and sort to the front
    for (let i = base; i < sorted.length; i++) sum += sorted[i];
    perf.mean = sum / ringN; perf.worst = sorted[sorted.length - 1]; perf.p95 = sorted[base + Math.floor(0.95 * (ringN - 1))]; perf.fps = perf.mean > 0 ? 1000 / perf.mean : 0;
    sorted.set(cpuRing); sorted.sort(); sum = 0;
    for (let i = base; i < sorted.length; i++) sum += sorted[i];
    perf.cpu = sum / ringN; perf.cpuP95 = sorted[base + Math.floor(0.95 * (ringN - 1))];
    return perf;
  },
};

// 'medium' on Quest-class (standalone headset / mobile) browsers, 'high' on desktop.
export function autoTier() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
  return /OculusBrowser|Quest|Pico|Android|Mobile/i.test(ua) ? PERF.autoHeadset : PERF.autoDesktop;
}
// The tier settings.quality asks for right now, including any governor step-downs on 'auto'.
export function resolveTier() {
  const q = settings.quality;
  if (q !== 'auto') return QUALITY[q] ? q : PERF.autoDesktop;
  return QUALITY_ORDER[Math.max(0, QUALITY_ORDER.indexOf(autoTier()) - stepped)];
}
function applyRenderer() {
  if (!renderer) return;
  const xr = renderer.xr;
  if (xr.setFoveation) xr.setFoveation(live.foveation);                                                   // takes effect on the next frame
  if (!xr.isPresenting && xr.setFramebufferScaleFactor) xr.setFramebufferScaleFactor(live.renderScale); // ignored (with a warning) mid-session
}
export function setTier(name, source) {
  if (!QUALITY[name]) return false;
  const changed = live.name !== name;
  Object.assign(live, QUALITY[name]); perf.tier = name; perf.auto = settings.quality === 'auto'; perf.stepped = stepped;
  applyRenderer();
  if (changed) ctx.emit('qualityChanged', name, source);
  return changed;
}
export function initQuality(r) {
  renderer = r; setTier(resolveTier());
  ctx.on('settingsChanged', (key) => {
    if (key === 'quality') { stepped = 0; accMs = 0; accN = 0; setTier(resolveTier()); }
    if (key === 'refresh' && session) requestRate(session);
  });
  return live;
}
export function prepareSession() { applyRenderer(); }
function readBudget() {
  const hz = session && session.frameRate > 0 ? session.frameRate : 0;
  perf.hz = hz; perf.budget = 1000 / (hz || PERF.fallbackHz); accMs = 0; accN = 0; // a new rate starts a new governor window
}
// The rate in settings.refresh when the session lists it, else PERF.targetHz when listed, else whatever the session runs at.
export function wantedRate(rates) {
  const want = Number(settings.refresh) || PERF.targetHz; let has = false, hasDef = false;
  if (rates) for (let i = 0; i < rates.length; i++) { if (rates[i] === want) has = true; if (rates[i] === PERF.targetHz) hasDef = true; }
  return has ? want : hasDef ? PERF.targetHz : 0;
}
function requestRate(s) {
  const hz = wantedRate(s.supportedFrameRates);
  if (hz && s.updateTargetFrameRate && s.frameRate !== hz) { try { s.updateTargetFrameRate(hz).then(readBudget, () => {}); } catch { /* not supported after all */ } }
}
export function attachSession(s) {
  session = s; accMs = 0; accN = 0; ringN = 0; ringK = 0; ring.fill(0); cpuRing.fill(0); readBudget();
  perf.links = 0; lastPrograms = renderer && renderer.info.programs ? renderer.info.programs.length : 0;
  s.addEventListener('end', () => { if (session === s) { session = null; perf.hz = 0; } });
  s.addEventListener('frameratechange', readBudget);
  requestRate(s);
  applyRenderer();
}

function stepDown() {
  const i = QUALITY_ORDER.indexOf(live.name); if (i <= 0) return;
  stepped++; setTier(QUALITY_ORDER[i - 1], 'governor');
  if (ctx.fn.say) ctx.fn.say('PERFORMANCE', `Quality lowered to ${live.name} to keep the frame rate`, 2.5, '#ffd166');
}
export function qualityFrame(dtRaw, cpuMs = 0) {
  const ms = dtRaw * 1000;
  ring[ringK] = ms; cpuRing[ringK] = cpuMs; ringK = (ringK + 1) % ring.length; if (ringN < ring.length) ringN++;
  perf.last = ms; perf.frames++;
  if (renderer) {
    const info = renderer.info.render; perf.calls = info.calls; perf.tris = info.triangles;
    const n = renderer.info.programs ? renderer.info.programs.length : 0; // three.js creates a program only when it links one
    if (n > lastPrograms) perf.links += n - lastPrograms; lastPrograms = n; perf.programs = n;
  }
  // governor: only while a headset session is running a round, and only on 'auto'
  const G = ctx.G;
  if (!session || settings.quality !== 'auto' || !G || G.paused || (G.state !== 'wave' && G.state !== 'intermission')) { accMs = 0; accN = 0; return; }
  if (ms > PERF.ignoreMs) return;
  accMs += ms; accN++;
  if (accMs >= PERF.governSeconds * 1000) {
    const mean = accMs / accN; accMs = 0; accN = 0;
    if (mean > perf.budget * PERF.governRatio) stepDown();
  }
}
