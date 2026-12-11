// Local check of the worker's choice, read-only against Square:
//   SQUARE_ACCESS_TOKEN=… node worker/test-local.mjs [itemId ...]
//   SHOP=cambridge SQUARE_ACCESS_TOKEN=<cambridge token> node worker/test-local.mjs
// Prints, per service, which barber it would send the customer to and when they are next free.
import fs from 'node:fs';
import path from 'node:path';
import { pick, fallback } from './any-available.js';

const here = path.dirname(new URL(import.meta.url).pathname);
const dist = path.join(here, '..', 'dist', process.env.SHOP || '', 'widgets.json');
if (!fs.existsSync(dist)) { console.error('run `node build.js` first (needs dist/widgets.json)'); process.exit(2); }
const cfg = JSON.parse(fs.readFileSync(dist, 'utf8'));
const env = { SQUARE_ACCESS_TOKEN: process.env.SQUARE_ACCESS_TOKEN, WIDGETS_JSON: JSON.stringify(cfg) };
const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cfg.twins);
const byWidget = Object.fromEntries(Object.entries(cfg.widgets).map(([tm, w]) => [w, tm]));

for (const id of ids) {
  const t0 = Date.now();
  const dest = await pick(id, env);
  const ms = Date.now() - t0;
  if (!dest) { console.log(`${id}: nobody free in window → fallback ${fallback(id, cfg)}`); continue; }
  const w = dest.split('/appointments/')[1].split('/')[0];
  console.log(`${id}: → widget ${w} (team member ${byWidget[w]})  ${ms} ms`);
}
