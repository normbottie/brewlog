# Brewlog

A personal coffee tasting journal. Photograph a bag of beans, get a uniform
studio-style shot of it, rate how it tasted on a five-axis radar, and keep
track of the cafes you drink at.

Bags link to the cafe they came from, every roaster gets a page averaging
what you've had from them, and any bean can be turned into a share card
image.

Built as an installable PWA — no build step, no framework, no bundler.
Self-hosted at https://brewlog.norm.network; add it to your iPhone home screen.

---

## Run it locally

Any static server works. From this folder:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

Service workers and the camera need `localhost` or HTTPS — opening
`index.html` from the filesystem will not work.

## Where it runs

Self-hosted at **https://brewlog.norm.network** on the home server
(`/opt/apps/brewlog` there): nginx serves this folder, and `server/` is the API.
The server pulls `main` from GitHub every 5 minutes, so pushing is deploying.
Changes under `server/` rebuild the API container automatically.
Open apps launch from the service worker's cache and fetch the new version in
the background; when it differs they show **Brewlog updated · Reload** (or pull
to refresh).

The old GitHub Pages copy (normbottie.github.io/brewlog) is frozen at the last
Supabase version. It is only useful for exporting a backup from a device that
still has data there.

The repo includes `.nojekyll` so GitHub serves the files as-is.

## Accounts and sync

The app is local-first: everything is stored in IndexedDB on the device and
works with no network. Signing in adds sync across devices and off-device
copies of the bag photos.

**Server.** `server/server.mjs` (Node 24, no dependencies, SQLite through
`node:sqlite`) answers the same small API the app always used — a
PostgREST-shaped `/rest/v1/{beans,cafes,brews,profiles,settings}`,
`/storage/v1` for photos, `/auth/v1/user`, and `/functions/v1/gemini-proxy` —
on the same origin as the app. Data is one SQLite file plus an images folder.

**Sign-in is Cloudflare Access.** The whole site is behind an Access
application: Cloudflare emails a one-time code, and every request then carries
a signed token the server verifies (`server/access.mjs`). Who may use the app
is the Access policy's list of emails; getting through it is the approval. The
first account (or `ADMIN_EMAIL`) is the admin. When the Access session runs
out, API calls come back as a redirect; the app shows **Sign in**, which
reloads through Cloudflare's login.

**Rules** (what row-level security used to do): you read your own rows, all
rows if you are an admin, and the rows of members who share if you are
approved. You write only your own rows, unless you are an admin. Photos live
at `<user-id>/<file>.jpg`; you upload only into your own folder, and the app
reads them through short-lived signed links.

Sync is last-write-wins on `updated_at`, which the server stamps from one
clock. Pushes queue up while offline.

**Moving data in.** Export a backup on the old device (Settings → Export
backup), then on the server:
`docker compose exec brewlog-api node import.mjs --email you@example.com /data/import/<file>.json`.
It keeps the account's original id, so photo paths and ownership carry over.

## Bag photos

Two paths, both producing the same 1080×1350 4:5 frame so every card lines up.

**Photo (default, free, offline).** The photo itself, cover-cropped to the
shared frame. Nothing added or removed.

**AI studio (optional).** Settings → Bag photo rendering → paste a key from
Google (Gemini) or OpenAI. An **AI studio** option then appears when you add a
bag: the photo goes to the model, which re-shoots it as a three-quarter product
shot on the espresso backdrop, with the side gusset blanked to a flat colour.
Costs a few cents per image, billed to you.

The prompt is emphatic about reproducing the label exactly and inventing
nothing, but image models are unreliable with small text — check a render
against the bag before saving it.

**Reading the label.** With the same key, **Read the label** transcribes the
bag and fills in any fields you have left empty. It never overwrites what you
have typed, and is told to leave a field blank rather than guess.

The key is kept in this browser's local storage and sent only to the provider
you picked. A static site cannot hide a key, so anyone with access to the
device can read it — use a key scoped to image generation and rotate it if
the device is shared.

---

## Cafes

Leaflet plus OpenStreetMap tiles — free, no key, no billing account.

**Near me** finds cafes around you via the Overpass API, marking any you have
already rated; **This map area** does the same for wherever the map is centred,
which is the fallback when location permission is off. Or tap the map to drop a
draggable pin, or use **+** to search an address (geocoded via Nominatim).
Five-star rating, notes, and a link out to directions.

Coverage is community-sourced: thorough in cities, patchier than Google in
suburbs. Google Places would be free at this volume (10k map loads and 5k
searches a month) but needs a billing account and a referrer-locked key, which
is a poor fit for a public static site.

---

## Project layout

```
index.html          app shell
manifest.json       PWA manifest
sw.js               service worker (app shell + map tile cache)
js/version.js       the app's version; bump it with sw.js's VERSION on every deploy (launchfresh.mjs checks they match)
server/             the API: server.mjs, access.mjs, import.mjs, Dockerfile
css/styles.css      the whole theme
js/
  app.js            hash router + tab bar
  store.js          domain model, local-first store, sync engine
  idb.js            IndexedDB wrapper
  supabase.js       REST + Storage client for the server (Supabase-shaped API)
  imaging.js        framing, API renders, label transcription
  auth.js           identity from Cloudflare Access
  places.js         nearby cafes via OpenStreetMap Overpass
  radar.js          tasting radar SVG
  card.js           the share card, drawn on a canvas
  ui.js             DOM helpers, sheets, stars, toasts
  seed.js           sample data
  views/            one module per screen
vendor/             Leaflet 1.9.4, vendored so the app works offline
test/               Playwright checks (views, edit flow, auth, imaging)
```

## Tests

Unit tests (no browser) run in a Node container:

```bash
docker run --rm -v "$PWD":/w -w /w node:24-alpine node --test \
  test/postnotify.mjs test/hearts.mjs test/visits.mjs test/feed.mjs test/internal.mjs \
  test/exif.mjs test/placescap.mjs test/searchfold.mjs test/cluster.mjs test/shotchart.mjs
```

Browser tests run against a real, throwaway stack: the API (with
`BREWLOG_DEV_IDENTITY=1`, so a test can be any member by sending an
`X-Dev-Email` header; never set it in production) and nginx, on a private
Docker network, with Playwright in its own container. `test/run-browser.sh`
starts all of it and cleans up after:

```bash
sh test/run-browser.sh                      # every browser test
sh test/run-browser.sh test/brews.mjs       # just some
```

Each test builds on `test/lib/stack.mjs`: `t.device('norm')` is a signed-in,
set-up browser; `t.rows` / `t.upload` seed data as any member; `t.api` reads
the server; `t.store(page, s => …)` runs store functions in the page. People
are named per test (`norm.brews@example.com`), so tests share one stack.
`admin.admin@example.com` is the stack's only admin. Google Maps, Places and
Gemini can't be reached from the stack, so tests stub Places and the Gemini
proxy, and the map-only checks live in unit tests (`test/cluster.mjs`).
Screenshots (`shots.mjs`, `edit.mjs`, `imaging.mjs`, `sharing.mjs`) land in
`test/shots/`.

## Internal service API (Bianca)

The Bianca espresso app on the same server logs each shot as a brew. The API
opens a second listener on `INTERNAL_PORT` (8092) only when
`BIANCA_SERVICE_TOKEN` is set; nginx never proxies it, and the compose file
publishes it on the host's `127.0.0.1` only. Calls carry
`Authorization: Bearer <token>` and act as one account,
`BIANCA_SERVICE_EMAIL` (default `ADMIN_EMAIL`), which must have signed in once.

- `GET /internal/v1/beans`: that account's beans that aren't deleted, most
  recently brewed first: `[{ id, name, roaster, source, last_used, created_at }]`.
- `POST /internal/v1/beans`: a bag made from the machine (Bianca's NEW BEAN,
  for a bag not logged yet; the details are filled in on the phone).
  `{ id, name }` creates or renames it, with the app's blank fields and
  `source: "bianca"`. `{ id, deleted: true }` removes it, but only a bag Bianca
  made, and only once it has no brews left (409 `has_brews`): Bianca moves its
  shots to the real bag first.
- `POST /internal/v1/brews`: create or update a brew by `id`. Only `bean_id`,
  `brewed_on`, `method`, `grind`, `recipe`, `verdict`, `notes`, `deleted`,
  `shot` are taken, and only the fields sent change, so edits made on a phone survive. A
  new brew gets the app's blank fields and `source: "bianca"`. Rows go through
  the same `stamp()` path as the app's own, so phones pull them on sync.
  `shot` is the machine's record of the pull, drawn as a graph on the brew page
  (`js/views/shot-chart.js`) with a link back to the shot in Bianca:
  `{ seconds, yield_g, dose_g, peak_bar, url, t, p, w, f }`, where `t` is
  seconds and `p` / `w` / `f` are pressure (bar), weight (g) and flow (g/s),
  numbers or null, each as long as `t` (600 points at most). `url` must be
  http(s). The phone keeps the field through its own edits and sync.
