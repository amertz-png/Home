// Economy and round data for Breach Night — pure data and pure functions (no three.js, no DOM).

// Wall-mounted things, in the order they claim wall space. w:<id> = weapon buy.
export const WALL_ORDER = ['w:smg', 'crate', 'w:pump', 'perk:iron', 'w:ar', 'bench', 'perk:hands', 'w:revolver', 'perk:wind', 'w:dmr', 'perk:overdrive', 'w:sawed', 'w:flame', 'perk:pockets', 'w:nailer', 'w:plasma', 'w:katana', 'w:gl', 'w:lmg'];
export const CRATE_PRICE = 950;
export const BENCH_PRICES = [5000, 10000]; // Overclock tier 1, tier 2
export const BENCH_MULT = [1, 2, 3.2];
export const AMMO_PRICE_FRAC = 0.4;

export const PERKS = {
  iron: { name: 'Iron Skin', price: 2500, color: 0xd9483b, note: 'Health 100 → 220' },
  hands: { name: 'Quick Hands', price: 3000, color: 0x4fbf6b, note: 'Reload twice as fast' },
  overdrive: { name: 'Overdrive', price: 2000, color: 0xe7a23a, note: 'Fire rate +33%' },
  wind: { name: 'Second Wind', price: 1500, color: 0x4f9fe0, note: 'Get back up once with a shockwave' },
  pockets: { name: 'Deep Pockets', price: 4000, color: 0xa56be0, note: 'Carry a fourth gun' },
};

export const POWERUPS = {
  ammo: { name: 'MAX AMMO', color: 0x4fe07a },
  insta: { name: 'INSTA-KILL', color: 0xffffff, time: 25 },
  double: { name: 'DOUBLE POINTS', color: 0xffd23a, time: 25 },
  nuke: { name: 'NUKE', color: 0xff6a3a },
  boards: { name: 'CARPENTER', color: 0xc9925a, points: 200 },
};

// Power-up drops from kills during a wave.
export const DROPS = {
  chance: 0.045,  // probability that a kill drops a power-up
  perRound: 3,    // most drops in one round
  life: 22,       // seconds a drop stays on the floor
};

export const POINTS = { hit: 10, kill: 60, head: 100, melee: 130, plank: 10, nuke: 400, start: 500 };

export const DIFFICULTY = {
  easy: { hp: 0.8, speed: 0.9, dmg: 0.6, count: 0.8 },
  normal: { hp: 1, speed: 1, dmg: 1, count: 1 },
  insane: { hp: 1.3, speed: 1.2, dmg: 1.5, count: 1.4 },
};

// What round n (1-based) looks like.
export function roundSpec(n, diff = DIFFICULTY.normal) {
  const weights = {
    walker: 1,
    runner: n >= 3 ? Math.min(0.9, 0.15 * (n - 1)) : 0,
    crawler: n >= 2 ? 0.25 : 0,
    brute: n >= 5 ? Math.min(0.3, 0.06 * (n - 3)) : 0,
    bloater: n >= 4 ? 0.18 : 0,
  };
  return {
    count: Math.round((5 + 3 * n + 0.15 * n * n) * diff.count),
    interval: Math.max(0.35, 2.0 - 0.13 * n),
    maxAlive: Math.min(28, 6 + 2 * n),
    hpMul: diff.hp * (n < 10 ? 1 + 0.12 * (n - 1) : 2.08 * Math.pow(1.1, n - 10)),
    weights,
  };
}

export function pickType(weights, rnd = Math.random) {
  let total = 0; for (const k in weights) total += weights[k];
  let r = rnd() * total;
  for (const k in weights) { r -= weights[k]; if (r <= 0) return k; }
  return 'walker';
}
