// Persisted user settings for Breach Night (ARCHITECTURE.md section 5).
// Stored as one JSON object under localStorage['breach-night-settings']; 'breach-night-best-round' is not touched.
//
//   import { settings } from './core/settings.js?v=3';      // the same object as ctx.settings
//   settings.aimDot                 // read a value (plain property, safe in hot paths)
//   settings.get('aimDot')          // same thing
//   settings.set('aimDot', true)    // validate, store, save, then ctx.emit('settingsChanged', 'aimDot')
//
// Always write through set(): assigning a property directly skips validation, saving and the event.
import { ctx } from './ctx.js?v=3';

const KEY = 'breach-night-settings';

// values: allowed strings · min/max: number range · neither: boolean
export const SETTINGS_SCHEMA = {
  quality: { def: 'auto', values: ['auto', 'low', 'medium', 'high', 'ultra'] },
  refresh: { def: '72', values: ['72', '90'] },   // headset refresh rate asked for (Hz) when the browser offers it
  difficulty: { def: 'normal', values: ['easy', 'normal', 'insane'] },
  blackout: { def: 0.45, min: 0, max: 0.85 },
  flash: { def: 0.6, min: 0, max: 1 },
  flashlight: { def: true },
  reload: { def: 'manual', values: ['manual', 'assisted'] },
  weight: { def: 'weighted', values: ['weighted', 'direct'] },
  arms: { def: 'arms', values: ['hands', 'arms'] },
  aimDot: { def: false },
  floor: { def: 'hard', values: ['hard', 'carpet', 'wood'] },
  perfHud: { def: false },
  volume: { def: 0.8, min: 0, max: 1 },
};

// Returns the cleaned value, or undefined when it cannot be made valid.
function clean(key, v) {
  const s = SETTINGS_SCHEMA[key]; if (!s) return undefined;
  if (s.values) return s.values.includes(v) ? v : undefined;
  if (s.min !== undefined) { if (typeof v === 'string' && v.trim() !== '') v = Number(v); return typeof v === 'number' && isFinite(v) ? Math.min(s.max, Math.max(s.min, v)) : undefined; }
  if (v === 'on' || v === 'true') return true;
  if (v === 'off' || v === 'false') return false;
  return typeof v === 'boolean' ? v : undefined;
}
function storage() { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } }

export const settings = {};
for (const k in SETTINGS_SCHEMA) settings[k] = SETTINGS_SCHEMA[k].def;

const api = {
  keys: Object.keys(SETTINGS_SCHEMA),
  get(key) { return settings[key]; },
  // Returns true when the value changed. Invalid keys and values are ignored.
  set(key, value) {
    const v = clean(key, value); if (v === undefined || settings[key] === v) return false;
    settings[key] = v; settings.save(); ctx.emit('settingsChanged', key); return true;
  },
  // Next allowed value for a multiple-choice or on/off setting (for menu buttons that cycle).
  cycle(key) {
    const s = SETTINGS_SCHEMA[key]; if (!s) return false;
    if (s.values) return settings.set(key, s.values[(s.values.indexOf(settings[key]) + 1) % s.values.length]);
    return s.min === undefined ? settings.set(key, !settings[key]) : false;
  },
  reset() { for (const k in SETTINGS_SCHEMA) settings.set(k, SETTINGS_SCHEMA[k].def); },
  // Reads storage over the defaults, dropping anything unknown or out of range. Does not emit.
  load() {
    const st = storage(); if (!st) return settings;
    try {
      const raw = JSON.parse(st.getItem(KEY) || '{}');
      if (raw && typeof raw === 'object') for (const k in SETTINGS_SCHEMA) { const v = clean(k, raw[k]); if (v !== undefined) settings[k] = v; }
    } catch { /* corrupt or unavailable: keep defaults */ }
    return settings;
  },
  save() {
    const st = storage(); if (!st) return;
    try { const out = {}; for (const k in SETTINGS_SCHEMA) out[k] = settings[k]; st.setItem(KEY, JSON.stringify(out)); } catch { /* storage full or blocked */ }
  },
};
for (const k in api) Object.defineProperty(settings, k, { value: api[k], enumerable: false });

settings.load();
ctx.settings = settings;
