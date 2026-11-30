// Shared context for Breach Night: one singleton every module imports (always as './core/ctx.js?v=N' with the
// project-wide N) plus a tiny synchronous event bus. No three.js and no DOM in here, so Node tests can load it.
//
// main.js fills the engine fields at boot, before the first frame. Modules must read them at call time
// (ctx.scene inside a function), never capture them while the module is still being evaluated.
//
// Events are positional and allocation-free: ctx.emit('zombieKilled', z, opts). See ARCHITECTURE.md section 4.

const lists = Object.create(null); // event name -> array of callbacks (null = removed while an emit was running)
let emitting = 0, holes = false;

export const ctx = {
  THREE: null, renderer: null, scene: null, camera: null, controllers: null,
  audio: null, mood: null, settings: null, quality: null,
  G: null, R: null, opt: null,          // game state, room, page options (the same objects the tests see)
  hands: [], zombies: [],               // live arrays, never reassigned
  headPos: null, headDir: null,         // THREE.Vector3, refreshed at the top of every frame
  time: { t: 0, dt: 0, game: 0 },       // wall seconds, clamped frame dt, game seconds (frozen while paused or in a menu)
  fx: {},                               // effect pools + impacts facade
  fn: {},                               // late-bound game functions, registered by whichever module owns them

  // Subscribe. Returns cb so callers can keep it for off().
  on(name, cb) { (lists[name] || (lists[name] = [])).push(cb); return cb; },
  off(name, cb) {
    const l = lists[name]; if (!l) return;
    const i = l.indexOf(cb); if (i < 0) return;
    if (emitting) { l[i] = null; holes = true; } else l.splice(i, 1);
  },
  // Synchronous, in subscription order. Listeners added during an emit are first called on the next one.
  emit(name, a, b, c) {
    const l = lists[name]; if (!l) return;
    emitting++;
    for (let i = 0, n = l.length; i < n; i++) { const cb = l[i]; if (cb) cb(a, b, c); }
    if (--emitting === 0 && holes) { holes = false; for (const k in lists) { const q = lists[k]; for (let i = q.length - 1; i >= 0; i--) if (!q[i]) q.splice(i, 1); } }
  },
};
