// Zombie data for Breach Night — pure data (no three.js, no DOM).

// wide: body width multiplier, crawl: drags itself along the floor, boom: explodes on death
export const ZTYPES = {
  walker: { hp: 100, speed: 0.72, scale: 1.0, wide: 1, dmg: 20, plank: 1, skin: 0x7f9a6a, shirt: [0x4a5568, 0x6b5340, 0x55633f, 0x61486a, 0x7a3b33, 0x8a8f96], pants: [0x4a5a72, 0x6a5a48, 0x555b66], eye: 0xffd23a },
  runner: { hp: 60, speed: 1.9, scale: 0.94, wide: 0.9, dmg: 16, plank: 1, skin: 0x9aa35f, shirt: [0x7b2f2f, 0x2f4d7b, 0xb9b3a2], pants: [0x4b5160, 0x6b6b4c], eye: 0xff8a2a },
  crawler: { hp: 75, speed: 0.95, scale: 0.96, wide: 1, dmg: 18, plank: 1, skin: 0x8a987a, shirt: [0x7a7a6c, 0x8a5d5d], pants: [0x50505a], eye: 0xffd23a, crawl: true },
  brute: { hp: 480, speed: 0.58, scale: 1.3, wide: 1.35, dmg: 45, plank: 3, skin: 0x64806c, shirt: [0x5a5f6e, 0x6e5444], pants: [0x3e424c], eye: 0xff2a1a },
  bloater: { hp: 180, speed: 0.62, scale: 1.08, wide: 1.5, dmg: 24, plank: 1, skin: 0xa9b45f, shirt: [0x9a9a3f, 0x7f8a4a], pants: [0x5a5a38], eye: 0xb6ff3a, boom: true },
};

// Bullet damage multiplier per hit zone.
export const HIT_ZONES = {
  head: 2.5,   // headshots
  torso: 1,    // chest, belly, hips
  arms: 0.75,  // upper arms, forearms, hands
  legs: 0.75,  // thighs, shins, feet
};
