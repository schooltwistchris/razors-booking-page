#!/usr/bin/env node
// Builds the Razors barber-first booking page (static HTML) from LIVE Square data.
//
//   SQUARE_ACCESS_TOKEN=… node build.js            → writes dist/index.html (Somerville)
//   SHOP=cambridge SQUARE_ACCESS_TOKEN_CAMBRIDGE=… node build.js
//                                                  → writes dist/cambridge/index.html
//
// SHOP picks the config file: widgets.json (default) or widgets-<shop>.json.
//
// Reads, read-only: the appointment catalog (per-barber variations), the team
// member booking profiles (display names, photos) and widgets.json (one Square
// Advanced Widget per barber). Nothing is written to Square. No dependencies.
//
// Flow on the page: services → barbers for that service (photo, own length,
// price) → Square, with that barber and service already chosen. "Any available
// barber" goes to the Cloudflare Worker in worker/any-available.js, which sends
// the customer to whichever barber is free soonest, at that barber's own
// length. Without a worker configured it opens the service's hidden twin item
// inside the any-barber widget (longest length, Square assigns); without a twin
// it falls back to Square's own service page.

const fs = require('fs');
const path = require('path');
const https = require('https');

const SHOP = process.env.SHOP || '';
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, SHOP ? `widgets-${SHOP}.json` : 'widgets.json'), 'utf8'));
const TOKEN_ENV = CFG.token_env || 'SQUARE_ACCESS_TOKEN';
const TOKEN = process.env[TOKEN_ENV];
if (!TOKEN) { console.error(`${TOKEN_ENV} is not set`); process.exit(2); }
const OUT = path.join(__dirname, 'dist', CFG.out_dir || '');
const LOGO = CFG.logo || 'https://seller-brand-assets-f.squarecdn.com/AAZ37SVB39M9Q/d382de84966638f8bb1ef86827cd5886.png?height=250';
const ADDRESS = CFG.address || '308 Highland Ave, Somerville';
const ANY = 'Any available barber';
const TWIN = ' · any available barber';   // hidden twin items: one shared option, reached only via the any-barber widget
const ORDER = ['Haircut', 'Haircut & Express Beard Trim', 'Haircut & Full Service Beard Treatment', 'Haircut & Face Shave',
  'Express Beard Trim', 'Full Service Beard Treatment', 'Traditional Face Shave', 'Head Shave', 'Head Shave & Face Shave',
  'Head Shave & Full Service Beard Treatment'];

function square(method, p, body) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: 'connect.squareup.com', path: p, method, headers: {
      Authorization: `Bearer ${TOKEN}`, 'Square-Version': '2026-09-16', 'Content-Type': 'application/json' } }, res => {
      let data = ''; res.on('data', c => data += c);
      res.on('end', () => { const j = JSON.parse(data || '{}'); if (res.statusCode >= 300) reject(new Error(`${res.statusCode} ${p}: ${data.slice(0, 200)}`)); else resolve(j); });
    });
    req.on('error', reject); if (body) req.write(JSON.stringify(body)); req.end();
  });
}

const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = n => n.replace(/["“”]/g, '').split(/\s+/).filter(Boolean).map(p => p[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase();
const sortKey = n => n.replace(/["“”]/g, '').trim().toLowerCase();
const lengthOf = s => s.min === s.max ? `${s.min} min` : `${s.min}–${s.max} min`;

async function load() {
  const profiles = {};
  for (const p of (await square('GET', `/v2/bookings/team-member-booking-profiles?limit=50${CFG.include_unbookable ? '' : '&bookable_only=true'}`)).team_member_booking_profiles || []) profiles[p.team_member_id] = p;
  const items = []; let cursor;
  do {
    const r = await square('POST', '/v2/catalog/search-catalog-items', { product_types: ['APPOINTMENTS_SERVICE'], limit: 100, ...(cursor ? { cursor } : {}) });
    items.push(...(r.items || [])); cursor = r.cursor;
  } while (cursor);
  const twins = new Map(items.filter(it => it.item_data.name.endsWith(TWIN)).map(it => [it.item_data.name.slice(0, -TWIN.length), it.id]));
  const services = [];
  for (const it of items) {
    const d = it.item_data; const vars = d.variations || [];
    if (d.name.endsWith(TWIN)) continue;
    const per = vars.filter(v => { const x = v.item_variation_data; return x.available_for_booking && x.name !== ANY && / · \d+ min$/.test(x.name) && (x.team_member_ids || []).length === 1; });
    if (!per.length) continue;
    const barbers = per.map(v => { const x = v.item_variation_data; const p = profiles[x.team_member_ids[0]]; if (!p) return null; const w = CFG.widgets[x.team_member_ids[0]]; return {
      name: p.display_name, minutes: Math.round(x.service_duration / 60000), price: x.price_money.amount / 100,
      // Square profile photo first; else a photo kept in this repo (config 'photos', copied next to the page).
      photo: p.profile_image_url || (CFG.photos && CFG.photos[x.team_member_ids[0]] ? `photos/${path.basename(CFG.photos[x.team_member_ids[0]])}` : null),
      // Lands on Square's schedule with this barber and their own variation already chosen (skips Square's
      // service page). 'rebooking' is Square's own rebook-link option, not a documented one: if Square drops
      // it, the link opens this barber's service list instead.
      link: w ? `https://book.squareup.com/appointments/${w}/location/${CFG.location_id}/services?rebooking=${encodeURIComponent(JSON.stringify([{ variation_token: v.id, employee_token: x.team_member_ids[0] }]))}` : CFG.main_booking_url ? `${CFG.main_booking_url}/services/${it.id}` : null,
    }; }).filter(b => b && b.link).sort((a, b) => sortKey(a.name).localeCompare(sortKey(b.name)));
    if (!barbers.length) continue;
    services.push({ id: it.id, name: d.name, description: d.description || '', price: barbers[0].price, twinId: twins.get(d.name) || null,
      min: Math.min(...barbers.map(b => b.minutes)), max: Math.max(...barbers.map(b => b.minutes)),
      // Any available barber: the worker picks whoever is free soonest, at their own length.
      // Without a worker, the hidden twin (longest length, Square assigns); without a twin, Square's page.
      anyLink: CFG.any_redirect_base
        ? `${CFG.any_redirect_base}?service=${it.id}${SHOP ? `&shop=${SHOP}` : ''}`
        : CFG.any_widget && twins.get(d.name)
          ? `https://book.squareup.com/appointments/${CFG.any_widget}/location/${CFG.location_id}/services/${twins.get(d.name)}`
          : CFG.main_booking_url ? `${CFG.main_booking_url}/services/${it.id}` : null,   // null = no Any button
      barbers });
  }
  services.sort((a, b) => (ORDER.indexOf(a.name) + 1 || 99) - (ORDER.indexOf(b.name) + 1 || 99));
  return services;
}

function render(services, builtAt) {
  const svc = services.map(s => `
      <button class="svc" data-svc="${s.id}">
        <span class="svc-name">${esc(s.name)}</span>
        <span class="svc-desc">${esc(s.description)}</span>
        <span class="svc-meta">$${s.price.toFixed(0)} · ${lengthOf(s)}</span>
      </button>`).join('');
  const panels = services.map(s => `
    <section class="panel" id="p-${s.id}" hidden>
      <button class="back" data-back>‹ All services</button>
      <h2>${esc(s.name)}</h2>
      <p class="p-meta">$${s.price.toFixed(0)} · ${lengthOf(s)}</p>
      ${s.anyLink ? `<a class="any" href="${esc(s.anyLink)}">Any available barber</a>
      <p class="hint">Or pick who you'd like</p>` : `<p class="hint">Pick who you'd like</p>`}
      <div class="grid">${s.barbers.map(b => `
        <a class="barber" href="${esc(b.link)}">
          ${b.photo ? `<img class="ph" src="${esc(b.photo)}" alt="" loading="lazy">` : `<span class="ph ph-txt">${esc(initials(b.name))}</span>`}
          <span class="b-name">${esc(b.name)}</span>
          <span class="b-meta">${b.minutes} min · $${b.price.toFixed(0)}</span>
        </a>`).join('')}
      </div>
    </section>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Razors Barbershop · Book</title>
<style>
  :root { --canvas:#F4F4F2; --surface:#fff; --text:#111; --muted:#8A8A8A; --accent:#006040; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--canvas); color:var(--text); font:16px/1.5 -apple-system, "Inter", "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing:antialiased; }
  .wrap { max-width:560px; margin:0 auto; padding:24px 16px 64px; }
  header { display:flex; align-items:center; gap:12px; margin-bottom:28px; }
  header img { width:48px; height:48px; border-radius:50%; }
  header .t { font-size:14px; color:var(--muted); }
  header .t b { display:block; color:var(--text); font-weight:500; font-size:16px; }
  h1 { font-size:28px; font-weight:300; margin:0 0 20px; letter-spacing:-.01em; }
  h2 { font-size:26px; font-weight:300; margin:12px 0 2px; }
  .svc { display:block; width:100%; text-align:left; background:var(--surface); border:0; border-radius:20px; padding:18px 20px; margin-bottom:10px; cursor:pointer; box-shadow:0 8px 30px rgba(0,0,0,.04); font:inherit; color:inherit; }
  .svc:active, .barber:active, .any:active { transform:scale(.97); }
  .svc-name { display:block; font-weight:500; font-size:17px; }
  .svc-desc { color:var(--muted); font-size:14px; margin:4px 0 8px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
  .svc-meta { display:block; font-size:14px; }
  .back { background:none; border:0; color:var(--muted); font:inherit; font-size:14px; padding:0; cursor:pointer; }
  .p-meta { color:var(--muted); margin:0 0 20px; font-size:14px; }
  .any { display:block; text-align:center; background:var(--accent); color:#fff; text-decoration:none; border-radius:999px; padding:15px; font-weight:500; font-size:16px; }
  .hint { color:var(--muted); font-size:14px; margin:22px 0 10px; }
  .grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:10px; }
  .barber { background:var(--surface); border-radius:20px; padding:16px 14px; text-decoration:none; color:inherit; display:flex; flex-direction:column; align-items:center; text-align:center; box-shadow:0 8px 30px rgba(0,0,0,.04); }
  .ph { width:84px; height:84px; border-radius:50%; object-fit:cover; margin-bottom:12px; background:#E9ECE8; }
  .ph-txt { display:flex; align-items:center; justify-content:center; color:var(--accent); font-weight:500; font-size:22px; }
  .b-name { font-weight:500; font-size:15px; line-height:1.25; }
  .b-meta { color:var(--muted); font-size:13px; margin-top:4px; }
  footer { color:var(--muted); font-size:12px; text-align:center; margin-top:40px; }
</style>
</head>
<body>
<div class="wrap">
  <header><img src="${LOGO}" alt=""><div class="t"><b>Razors Barbershop</b>${esc(ADDRESS)}</div></header>
  <section id="home">
    <h1>What are you in for?</h1>${svc}
  </section>${panels}
  <footer>Bookings are taken by Square · updated ${builtAt}</footer>
</div>
<script>
  const home = document.getElementById('home');
  const show = id => { home.hidden = !!id; document.querySelectorAll('.panel').forEach(p => p.hidden = p.id !== 'p-' + id); window.scrollTo(0, 0); };
  document.querySelectorAll('[data-svc]').forEach(b => b.addEventListener('click', () => { location.hash = b.dataset.svc; }));
  document.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', () => { history.back(); }));
  const route = () => show(location.hash.slice(1));
  window.addEventListener('hashchange', route); route();
</script>
</body>
</html>
`;
}

(async () => {
  const services = await load();
  if (services.length < 5) throw new Error(`only ${services.length} services came back; refusing to publish a thin page`);
  const rows = services.reduce((n, s) => n + s.barbers.length, 0);
  const photos = services.reduce((n, s) => n + s.barbers.filter(b => b.photo).length, 0);
  const builtAt = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
  fs.mkdirSync(OUT, { recursive: true });
  if (CFG.photos) {
    fs.mkdirSync(path.join(OUT, 'photos'), { recursive: true });
    for (const f of Object.values(CFG.photos)) fs.copyFileSync(path.join(__dirname, f), path.join(OUT, 'photos', path.basename(f)));
  }
  fs.writeFileSync(path.join(OUT, 'index.html'), render(services, builtAt));
  // The any-available worker reads this: widget ids plus real-service → twin map.
  const twinsOut = Object.fromEntries(services.filter(s => s.twinId).map(s => [s.id, s.twinId]));
  fs.writeFileSync(path.join(OUT, 'widgets.json'), JSON.stringify({ ...CFG, twins: twinsOut }, null, 2));
  console.log(`built ${path.relative(__dirname, path.join(OUT, 'index.html'))}: ${services.length} services, ${rows} barber rows, ${photos} with photos`);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
