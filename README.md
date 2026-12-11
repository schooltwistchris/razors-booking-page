# Razors booking page

A static, barber-first front page for Razors Barbershop's Square Appointments
booking. Customers pick a service, then a barber (photo, that barber's own
length and price), and land in Square with both already chosen. "Any
available barber" goes to Square's own service page.

Everything on the page comes from Square at build time: services, per-barber
lengths and prices, display names and profile photos. Nothing is written to
Square. The page is rebuilt every morning by the GitHub Action in
`.github/workflows/build.yml` and published to GitHub Pages, so it cannot
drift from the catalog for more than a day.

## Build locally

    SQUARE_ACCESS_TOKEN=… node build.js     # writes dist/index.html

Needs a production Square access token with read access to the catalog and
bookings (the shop's personal access token works). No dependencies.

## Cambridge

Cambridge has its own Square account, so it has its own config,
`widgets-cambridge.json`, and its own token:

    SHOP=cambridge SQUARE_ACCESS_TOKEN_CAMBRIDGE=… node build.js   # writes dist/cambridge/index.html

The Action builds it into `/cambridge/` once the repository secret
`SQUARE_ACCESS_TOKEN_CAMBRIDGE` exists, and skips it until then. Cambridge's "Any available barber" uses its hidden twin items and any-barber
widget (longest length, Square assigns); the worker covers Somerville only.

Barber photos come from each barber's Square booking profile. Where there is
none, `photos` in the shop's config points at a headshot kept in `photos/`
(Cambridge's four come from Booker); the build copies it next to the page.

## Widgets

`widgets.json` maps each barber's Square team member id to the id of their
Square Advanced Widget (Dashboard → Appointments → Online booking → Advanced
widget). Each widget includes that barber only and the ten real services.
A barber without a widget falls back to Square's main service page.

## "Any available barber"

Square can only hold one length on a shared option, so a plain "any barber"
booking would always reserve the longest length. `worker/any-available.js` is a
Cloudflare Worker that fixes that: when a customer taps "Any available barber"
the page sends them to the worker, which asks Square which barber is free
soonest for that service and redirects into that barber's own widget, at that
barber's own length. Ties are broken at random so the work spreads out.

Setup (once, in the Cloudflare dashboard): Workers & Pages → Create → paste
`worker/any-available.js` → Settings → Variables: add secret
`SQUARE_ACCESS_TOKEN` → Deploy. Put the worker's URL in `widgets.json` as
`any_redirect_base` and rebuild. Leave it empty and the Any buttons fall back to
the hidden any-barber twin items (longest length, Square assigns).

Cambridge: add a second secret `SQUARE_ACCESS_TOKEN_CAMBRIDGE` and set
`any_redirect_base` in `widgets-cambridge.json`; the page then calls the worker
with `&shop=cambridge`. Without that secret the worker sends Cambridge taps to
the twin.

The worker reads `widgets.json` from the published page, caches Square's answer
for a minute per service, and never writes to Square.

Local check: `SQUARE_ACCESS_TOKEN=… node worker/test-local.mjs` (after a build).

## Turning it off

Hand out Square's own link instead of this page. Nothing in Square depends
on this page.
