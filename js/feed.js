/* The feed, built on the device from rows it already syncs: no server
   endpoint, works offline. Pure functions, so the stacking rules can be
   tested without a browser. See docs/feed-spec.md. */

/* Brews by one person on one bag stay in one stack while each comes within
   this long of the one before it, on the same day. */
export const STACK_GAP_MS = 3 * 60 * 60 * 1000;

const LEGACY_NOTE = 'Tasting notes from the bag, before ratings moved to brews.';
const ESPRESSO = /espresso|ristretto|lungo|cortado|latte|cappuccino|flat white|macchiato|americano/i;

const pad = (n) => String(n).padStart(2, '0');
export const localDayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/* A day with no real time behind it (logged for another day): noon local, so
   it sorts inside its day, marked so no one shows "12:00" as if it were true. */
/* When a photo says it was taken, if that was on the day the post is for
   (a changed date makes the photo's time beside the point). */
export function takenOn(iso, day) {
  if (!iso) return null;
  const d = new Date(iso);
  return !isNaN(d) && (!day || localDayOf(d) === day) ? d : null;
}

export function dayOnly(day) {
  const d = new Date(`${day}T12:00:00`);
  d.untimed = true;
  return d;
}

/** When a brew happened: its created time, unless it was logged for another day. */
export function brewTime(b) {
  const at = new Date(b.created_at || b.updated_at || 0);
  const day = b.brewed_on;
  const shot = takenOn(b.taken_at, day);
  if (shot) return shot;
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day !== localDayOf(at) && day !== (b.created_at || '').slice(0, 10)) {
    return dayOnly(day);   // backdated: noon that day, local
  }
  return at;
}

const isPlaceholderBean = (b) => b.source === 'bianca' && !b.roaster;
/** A café's overall thumb: up or down only when most of its visits say so,
 *  otherwise Fine. (Bags still lean on their average: see verdictLean.) */
export function verdictMajority(counts) {
  const n = (counts.up || 0) + (counts.neutral || 0) + (counts.down || 0);
  if (!n) return null;
  return counts.up * 2 > n ? 'up' : counts.down * 2 > n ? 'down' : 'neutral';
}

export const isWish = (c) => !!c && !c.visited_on && !Number(c.rating) && !c.verdict;

/**
 * @returns cards, newest first: { key, kind: 'brews'|'bean'|'visit'|'wish', user_id, at: Date, ... }
 */
export const FEED_ORDERS = ['posted', 'happened'];

/**
 * order 'posted': by when each was logged (a visit logged today for last week
 * is news today). 'happened': by when it really was. `at` is always the
 * posting time and `happened` the real one; brews, bags and want-to-go are
 * the same either way.
 */
export function buildFeed({ beans = [], cafes = [], brews = [], visits = [], order = 'posted' }) {
  const beanById = new Map(beans.filter(b => !b.deleted).map(b => [b.id, b]));
  const cafeById = new Map(cafes.filter(c => !c.deleted).map(c => [c.id, c]));
  const cards = [];

  // ---- brews, stacked
  const groups = new Map();
  for (const b of brews) {
    if (b.deleted || b.notes === LEGACY_NOTE) continue;
    const bean = beanById.get(b.bean_id);
    if (!bean) continue;
    const t = brewTime(b);
    const k = `${b.user_id}|${b.bean_id}|${localDayOf(t)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ b, t });
  }
  for (const list of groups.values()) {
    list.sort((x, y) => x.t - y.t);
    let stack = [];
    const flush = () => {
      if (!stack.length) return;
      const first = stack[0].b, last = stack[stack.length - 1];
      cards.push({
        key: `brews:${first.id}`,
        kind: 'brews',
        user_id: first.user_id,
        at: last.t,
        bean: beanById.get(first.bean_id),
        brews: stack.map(s => s.b).reverse(),   // newest first
        espresso: stack.some(s => ESPRESSO.test(s.b.method || '') || s.b.shot),
      });
      stack = [];
    };
    for (const s of list) {
      if (stack.length && s.t - stack[stack.length - 1].t > STACK_GAP_MS) flush();
      stack.push(s);
    }
    flush();
  }

  // ---- new bags
  for (const bean of beanById.values()) {
    if (isPlaceholderBean(bean)) continue;
    cards.push({ key: `bean:${bean.id}`, kind: 'bean', user_id: bean.user_id, at: new Date(bean.created_at || 0), bean });
  }

  // ---- visits
  for (const v of visits) {
    if (v.deleted) continue;
    const cafe = cafeById.get(v.cafe_id);
    if (!cafe) continue;
    // visits carried over from the old café rows have a day and no time
    const at = v.migrated && v.visited_on ? dayOnly(v.visited_on) : new Date(v.created_at || 0);
    /* When it happened: the earliest photo taken that day, if the photos say;
       else the time it was logged, if that was the same day; else just the day. */
    const shots = (v.photos || []).map(p => takenOn(p.taken_at, v.visited_on)).filter(Boolean).sort((x, y) => x - y);
    const happened = shots[0] || (!v.visited_on || (!isNaN(at) && v.visited_on === localDayOf(at)) ? at : dayOnly(v.visited_on));
    cards.push({ key: `visit:${v.id}`, kind: 'visit', user_id: v.user_id, at, happened, visit: v, cafe });
  }

  // ---- want to go
  for (const cafe of cafeById.values()) {
    if (!isWish(cafe)) continue;
    cards.push({ key: `wish:${cafe.id}`, kind: 'wish', user_id: cafe.user_id, at: new Date(cafe.created_at || 0), cafe });
  }

  for (const c of cards) if (!c.happened || isNaN(c.happened)) c.happened = c.at;
  const key = order === 'happened' ? 'happened' : 'at';
  return cards.filter(c => !isNaN(c.at)).sort((a, b) => b[key] - a[key] || b.at - a.at);
}

/** "just now", "12 min", "3 h", "Yesterday", "Mon", "Dec 3", "Dec 3, 2025". */
export function ago(at, now = new Date()) {
  const s = (now - at) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  const today = localDayOf(now);
  if (localDayOf(at) === today) return `${Math.floor(s / 3600)} h`;
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (localDayOf(at) === localDayOf(y)) return 'Yesterday';
  if (s < 6 * 86400) return at.toLocaleDateString(undefined, { weekday: 'short' });
  return at.toLocaleDateString(undefined, at.getFullYear() === now.getFullYear()
    ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}
