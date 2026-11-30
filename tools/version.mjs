#!/usr/bin/env node
// Rewrites the cache-busting query on every internal import, script and stylesheet of Breach Night.
//
//   node tools/version.mjs 4     every "?v=N" in zombies/**/*.js and zombies/*.html becomes "?v=4"
//   node tools/version.mjs       report the versions in use and change nothing
//
// Every internal specifier must carry the same number: a mismatched one loads a second copy of that module.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dir = path.join(root, 'zombies');
const arg = process.argv[2], next = arg === undefined ? null : Number(arg);
if (arg !== undefined && (!Number.isInteger(next) || next < 0)) { console.error('usage: node tools/version.mjs <whole number>'); process.exit(1); }

function files(d, top = true) {
  const out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'assets') out.push(...files(p, false)); }
    else if (e.name.endsWith('.js') || (top && e.name.endsWith('.html'))) out.push(p);
  }
  return out;
}
// only a query that directly follows a file name inside a quoted specifier or attribute, e.g. './gfx.js?v=3'
const RE = /(\.(?:js|mjs|css|json|html))\?v=(\d+)(?=['"`])/g;
const seen = new Map(); let changed = 0;
for (const f of files(dir).sort()) {
  const src = fs.readFileSync(f, 'utf8'); let hits = 0;
  const out = src.replace(RE, (m, ext, n) => { hits++; seen.set(n, (seen.get(n) || 0) + 1); return next === null ? m : `${ext}?v=${next}`; });
  if (next !== null && out !== src) { fs.writeFileSync(f, out); changed++; console.log(`${path.relative(root, f)}  (${hits})`); }
  else if (next === null && hits) console.log(`${path.relative(root, f)}  (${hits})`);
}
const found = [...seen.entries()].map(([n, c]) => `v=${n} x${c}`).join(', ') || 'none';
if (next === null) { console.log(`versions in use: ${found}`); if (seen.size > 1) { console.error('MISMATCH: more than one version in use'); process.exit(2); } }
else console.log(changed ? `${changed} file(s) changed to ?v=${next} (was: ${found})` : `nothing to change: every specifier already says ?v=${next}`);
