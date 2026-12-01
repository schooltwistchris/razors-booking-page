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

## Widgets

`widgets.json` maps each barber's Square team member id to the id of their
Square Advanced Widget (Dashboard → Appointments → Online booking → Advanced
widget). Each widget includes that barber only and the ten real services.
A barber without a widget falls back to Square's main service page.

## Turning it off

Hand out Square's own link instead of this page. Nothing in Square depends
on this page.
