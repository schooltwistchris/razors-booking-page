// "Any available barber" → the barber with the soonest opening, at THEIR length.
//
// Cloudflare Worker (free tier). One route:
//   GET /?service=<Square item id>               → Somerville
//   GET /?service=<Square item id>&shop=cambridge → Cambridge (its own Square account)
//   → 302 to that barber's Square schedule, with the service already chosen
//
// How: load the catalog (per-barber options for the service) and the widget map
// published next to the booking page, ask Square for each barber's next opening,
// pick the earliest, redirect. If nobody has an opening in the window, fall back
// to the service's any-barber twin (longest length, Square assigns), and if that
// is missing, to Square's own service page.
//
// Secrets / vars (Worker settings → Variables):
//   SQUARE_ACCESS_TOKEN             secret, Somerville's production token (read-only use here)
//   SQUARE_ACCESS_TOKEN_CAMBRIDGE   secret, Cambridge's production token; without it Cambridge
//                                   taps go straight to the any-barber twin (longest length)
//   WIDGETS_URL           optional, default https://schooltwistchris.github.io/razors-booking-page/widgets.json
//                         (a shop's map is read from <shop>/widgets.json next to it)
//
// Nothing is written to Square. Square answers are cached for 60 s per service so
// a burst of taps does not become a burst of API calls.

const SQUARE = 'https://connect.squareup.com';
const VERSION = '2026-09-16';
const WINDOW_DAYS = 14;          // how far ahead "soonest" looks
const CACHE_SECONDS = 60;
const TWIN = ' · any available barber';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const service = url.searchParams.get('service');
    if (!service || !/^[A-Z0-9]{10,40}$/.test(service)) return new Response('missing or bad ?service=', { status: 400 });
    const shop = url.searchParams.get('shop') || '';
    if (shop && !/^[a-z]{2,20}$/.test(shop)) return new Response('bad ?shop=', { status: 400 });
    env = shopEnv(env, shop);

    const cache = caches.default;
    const cacheKey = new Request(`${url.origin}/_any/${shop || 'main'}/${service}`);
    const hit = await cache.match(cacheKey);
    if (hit) return Response.redirect(await hit.text(), 302);

    const target = env.SQUARE_ACCESS_TOKEN
      ? await pick(service, env).catch(e => { console.log('any-available error', e.message); return null; })
      : null;   // no token for this shop: use the twin fallback
    const dest = target || fallback(service, await widgets(env).catch(() => null));
    ctx.waitUntil(cache.put(cacheKey, new Response(dest, { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } })));
    return Response.redirect(dest, 302);
  },
};

async function pick(itemId, env) {
  const [cfg, item] = await Promise.all([widgets(env), square(env, 'GET', `/v2/catalog/object/${itemId}`)]);
  const vars = (item.object?.item_data?.variations || []).filter(v => {
    const d = v.item_variation_data;
    return d.available_for_booking !== false && / · \d+ min$/.test(d.name || '') && (d.team_member_ids || []).length === 1 && cfg.widgets[d.team_member_ids[0]];
  });
  if (!vars.length) return null;

  const start = new Date(Date.now() + 5 * 60 * 1000);
  const end = new Date(start.getTime() + WINDOW_DAYS * 86400 * 1000);
  const results = await Promise.all(vars.map(async v => {
    const tm = v.item_variation_data.team_member_ids[0];
    const r = await square(env, 'POST', '/v2/bookings/availability/search', {
      query: { filter: {
        location_id: cfg.location_id,
        start_at_range: { start_at: start.toISOString(), end_at: end.toISOString() },
        segment_filters: [{ service_variation_id: v.id, team_member_id_filter: { any: [tm] } }],
      } },
    }).catch(() => ({}));
    const first = (r.availabilities || []).map(a => a.start_at).sort()[0];
    return first ? { tm, first, variation: v.id } : null;
  }));
  const ranked = results.filter(Boolean).sort((a, b) => a.first.localeCompare(b.first));
  if (!ranked.length) return null;
  // Several barbers free at the same moment: pick one at random so "any" spreads
  // the work instead of always landing on the first name alphabetically.
  const tied = ranked.filter(r => r.first === ranked[0].first);
  const best = tied[Math.floor(Math.random() * tied.length)];
  // Lands on Square's schedule with that barber and their own variation already chosen (skips Square's
  // service page). 'rebooking' is Square's own rebook-link option, not a documented one: if Square drops
  // it, the link opens that barber's service list instead.
  const chosen = encodeURIComponent(JSON.stringify([{ variation_token: best.variation, employee_token: best.tm }]));
  return `https://book.squareup.com/appointments/${cfg.widgets[best.tm]}/location/${cfg.location_id}/services?rebooking=${chosen}`;
}

// Per-shop token and widget map. Somerville (no shop) keeps the original names.
function shopEnv(env, shop) {
  if (!shop) return env;
  const base = (env.WIDGETS_URL || 'https://schooltwistchris.github.io/razors-booking-page/widgets.json').replace(/widgets\.json$/, '');
  return { ...env, SQUARE_ACCESS_TOKEN: env[`SQUARE_ACCESS_TOKEN_${shop.toUpperCase()}`], WIDGETS_URL: `${base}${shop}/widgets.json`, WIDGETS_JSON: env[`WIDGETS_JSON_${shop.toUpperCase()}`] };
}

function fallback(itemId, cfg) {
  if (!cfg) return 'https://book.squareup.com';
  const twin = cfg.twins?.[itemId];
  if (twin && cfg.any_widget) return `https://book.squareup.com/appointments/${cfg.any_widget}/location/${cfg.location_id}/services/${twin}`;
  return cfg.main_booking_url ? `${cfg.main_booking_url}/services/${itemId}` : 'https://book.squareup.com';
}

async function widgets(env) {
  if (env.WIDGETS_JSON) return JSON.parse(env.WIDGETS_JSON);   // local tests
  const r = await fetch(env.WIDGETS_URL || 'https://schooltwistchris.github.io/razors-booking-page/widgets.json', { cf: { cacheTtl: 300 } });
  if (!r.ok) throw new Error(`widgets.json ${r.status}`);
  return r.json();
}

export { pick, fallback, shopEnv };

async function square(env, method, path, body) {
  const r = await fetch(SQUARE + path, {
    method,
    headers: { Authorization: `Bearer ${env.SQUARE_ACCESS_TOKEN}`, 'Square-Version': VERSION, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`Square ${r.status} ${path}`);
  return r.json();
}
