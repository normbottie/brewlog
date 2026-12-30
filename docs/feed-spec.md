# Feed: spec (draft, 2026-12-30)

Status: **built 2026-12-30** (visits, the Drip tab, hearts, heart notifications). Norm's answers are under *Decisions*.

## What it is

One timeline of what members log: brews, bags added, café visits, and later anything new.
It covers your own entries and those of members who share their log (`profiles.share_log`). It's the same
set of entries the "Everyone" toggle already shows, so nobody's privacy changes.
Each card can get hearts. A run of brews collapses into one card, so a dial-in session doesn't flood it.

## Cards

| Card | When it appears | Shows | Tap opens |
|---|---|---|---|
| **Brews** (stacked) | brews logged | who, bag (photo + name + roaster), how many, the newest cup photo, then thumbnails of the rest, the verdict mix (👍 2 · OK 1), a small compass of the stack's average when any brew is rated | the stack expanded in place; each brew opens its page |
| **New bag** | a bean row is created | who, bag photo, name, roaster, origin/process | the bag |
| **Café visit** | a visit is logged (see *Café visits*) | who, café name and area, stars, note, visit photos (up to 4, "+n") | the café |
| **Want to go** | a café saved to the wishlist | who, café, "wants to go" | the café |

Later cards, with no build now: a roaster's first bag, "first 👍 on a bag", milestones like a 100th brew.

**What isn't a card:** edits, deletes (a deleted entry's card disappears), Bianca's placeholder bags while still unfilled
(`source = 'bianca'` with no roaster), and the legacy-rating brews I made on 2026-12-28 (their notes mark them).

### Stacking brews

- **Rule:** brews by the **same person on the same bag on the same local day** are one card. Its time is that of the
  newest brew, so a stack rises to the top again when another shot is added.
- **Title:** "Norm pulled 5 shots of Jamaican Blue Mountain" for espresso methods, otherwise "Norm brewed 3 cups of…".
- **Single brew:** a stack of one is a normal brew card: photo, method, recipe, verdict, notes, compass.
- **Different bags on the same day:** separate cards, since they are different coffees.
- **Expanded:** shows every brew in the stack as a compact row (time, recipe, verdict, thumbnail).

### Hearts

- **Who:** any member who can see a card can heart it, including on their own entries. Tapping again removes it.
- **What gets hearted:** each card has a stable key, and the heart goes on that key:
  - `bean:<id>`
  - `visit:<id>`
  - `wish:<cafe id>`
  - `brews:<user>:<bean>:<YYYY-MM-DD>` for a stack. Hearting a stack hearts the session, not one shot.
    A single brew is a stack of one.
- **Display:** a heart count with the names on long-press or tap of the count ("Micah, Norm"). The heart turns filled
  once you've hearted it. Colour is not the only signal: it's filled vs outlined, plus the count (Norm is colourblind).
- **Notification:** none in v1. See question 4.

## Café visits (new)

Today a café is one row with a single `visited_on` and `rating`, so a second visit overwrites the first, and there's
nowhere to put photos of a visit.

- **New synced table `visits`:**
  `{ id, user_id, cafe_id, visited_on, rating (0-5), notes, photos: [{ image_url, thumb_url }], created_at, updated_at, deleted }`.
- **The café** keeps its name, address and pin. Its stars and "visited" date become the latest visit's, worked out on
  read. A café with no visits is a Want to go.
- **Migration:** every café with a `visited_on` or a rating gets one visit row with those values, dated
  `visited_on` (or its `created_at` date). The old fields stay on the café row, unused, so older app versions still
  show something.
- **Photos:** up to 6 per visit, made like brew photos (full 1280 long side, thumb 320 square), stored as
  `<owner>/visit-<id>-<n>.jpg` and `-t.jpg`. Thumbnails sync; full images load when opened.
- **UI:** the café page gets a "Log a visit" sheet (date, stars, note, photos) and a list of past visits. Rating a café
  from the Add-café sheet makes its first visit.

## How it's built

- **Built on each device:** the feed comes from the rows every device already syncs (beans, cafés, brews, visits,
  hearts). It works offline, and the server needs no feed endpoint. Pages of 30 cards, loaded by date as you scroll.
- **New tables:**
  - `visits` (above).
  - `hearts`: `{ id: <user>:<card key>, user_id, card, card_owner, created_at, deleted }`. Only the person who
    hearted can write it. Anyone who can read the card's owner (the existing `canRead` rule, checked against
    `card_owner`) can read it. The server checks that `card_owner` really owns the card: for a stack it is in the key;
    for the others it is looked up.
- **Sync:** both tables join the existing push/pull loop (`ROW_TABLES`), with server-stamped `updated_at`, so hearts
  arrive on the next sync. Real-time updates are not in v1.
- **Tab:** a new **Feed** tab (see question 1).
- **Tests:**
  - the stacking rule (same person/bag/day, the boundaries around midnight local);
  - the hearts read/write rules on the server;
  - the visits migration (a café with a rating gets exactly one visit);
  - photos on a visit on a second device;
  - a feed of 500 items stays smooth on the iPhone (cards render in pages; no sticky or 3D per card).

## Rough order

1. Visits table, migration and café-page visits UI with photos (useful even without the feed).
2. The feed tab, built on the device, with all four card types and stacking.
3. Hearts.
4. Polish: empty state, "new since you last looked" divider, pull to refresh.

## Decisions (Norm, 2026-12-30)

1. **Where:** a new tab, named **Drip** (Beans · Cafés · Drip · Settings).
2. **Stacking:** same person, same bag, same local day, *and* each brew within **3 hours** of the one before it.
   A longer gap starts a new card. Different days are always different cards. The card key is
   `brews:<id of the stack's first brew>` (not the date, since one day can hold two stacks).
3. **Want to go:** yes, cards for cafés saved to try. The card goes once the café is visited (its visit card takes over).
4. **Heart notifications:** yes. Web push from the Brewlog server (`server/push.mjs`, no dependencies), switched on per
   device in Settings → Notifications. On an iPhone only the Home Screen app can get them. The body reads
   "Micah ❤️ your Jamaican Blue Mountain brew"; tapping opens Drip. A heart taken back and given again notifies again; a repeat
   save does not; hearts on your own cards never do.
5. **Visits:** yes, built as specced. The café keeps `visited_on` and `rating` as a summary of its latest visit, written
   by the app whenever a visit changes (not worked out on read), so lists, the map and older app versions read them as before.
   Deleting a café's last visit makes it a Want to go again. Visits can be logged only on cafés you can edit.
6. **Bianca shots:** all of them, stacked like any brew.

Hearts are stored with a random id (the id format can't hold the card key); the app keeps one per person per card and
the server checks the card exists, is visible to the person hearting, and sets `card_owner` itself.

## The questions as asked

1. **Where the feed lives:** a new tab (Beans · Cafés · Feed · Settings), or replacing Beans as the first screen?
2. **Stacking rule:** same person + same bag + same day, OK? Or a rolling window, such as brews less than 3 hours apart?
3. **Want to go cards:** should saving a café to Want to go show in the feed, or only real visits?
4. **Heart notifications:** a push to the person whose entry got a heart? Brewlog has no push yet, so this needs web
   push like Bianca's (iPhone: the installed app only). It could be part of v1 or later.
5. **Multiple visits per café:** OK to change cafés to keep every visit (the migration above)? That is what makes
   photos per visit possible.
6. **Bianca shots:** in the feed like any brew (stacked), or only once rated, or with a cup photo?

## Posts and comments (added 2026-12-30)

- Tapping a card (anywhere that isn't a link or button) opens it as a post at `#/post/<card key>`: the card with any
  stack expanded, its hearts, and a comment thread with a reply box. The 💬 count on each card opens the same page.
- `comments` table: `{ id, user_id, card, card_owner, text (≤ 2000), created_at, deleted }`. Same card rules as hearts
  (server checks the card and sets `card_owner`; readable by whoever can see the card). Text is fixed once written; the
  author can delete.
- A new comment notifies the card's owner and everyone else who has commented on it, never its author:
  "Micah on your visit to Ray's Cafe: “Ooh, which cortado?”". Heart and comment notifications open the post.
- A sync while the post is open redraws only the thread, so a half-typed comment stays.

## Order of backdated posts (Norm, 2026-12-30)

Posts sit where they were posted, since that's when they're news. A visit logged for an earlier day shows
"Visited Sun, Dec 20" on its card. Brews logged for an earlier day stay on that day (a stack is one day's shots).
