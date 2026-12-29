/* Single bean — bag shot, radar, details, notes.

   The header is deliberately a portrait beside the facts rather than a
   full-bleed hero: at 4:5 a hero pushed everything worth reading below the
   fold. Tapping the portrait still opens it full width. */

import {
  getBean, beanImageURL, removeBean, AXES, AXIS_LABELS, isForeign, membersById,
  importBean, myBeanLike, beanNeighbours, canEdit, listBrews, brewImageURL,
  cafeForBean, roasterKey, beanAverageRatings, verdictAverage, verdictLean, ratedCount,
} from '../store.js';
import { brewSheet, thumbIcon } from './brew-sheet.js';
import { h, esc, icon, fmtDate, confirmSheet, toast, ownerBadge, goReplace, goBack, sheet } from '../ui.js';
import { radarSVG, tastingGuide } from '../radar.js';
import { shareBeanCard } from '../card.js';

/* Five columns across a phone leaves no room for "Aromatics"; the radar
   beside them already carries the full names. */
const AXIS_SHORT = {
  aromatics: 'Aroma', acidity: 'Acid', sweetness: 'Sweet',
  aftertaste: 'Finish', body: 'Body',
};

/** "Today", "Sat", or a short date — whichever is most use at a glance. */
function shortWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso.length <= 10 ? iso + 'T12:00:00' : iso);
  if (isNaN(d)) return '';
  const days = Math.round((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function brewSummary(brews) {
  const last = brews.find(b => b.recipe);
  const bits = [];
  if (last) bits.push(`Last pulled ${last.recipe}`);
  const v = verdictAverage(brews);
  if (v) {
    bits.push([
      v.counts.up ? `${v.counts.up} up` : '',
      v.counts.neutral ? `${v.counts.neutral} fine` : '',
      v.counts.down ? `${v.counts.down} down` : '',
    ].filter(Boolean).join(', '));
  }
  return bits.join(' · ');
}

export async function render(root, id) {
  const b = await getBean(id);
  if (!b || b.deleted) {
    root.innerHTML = `<div class="view"><div class="empty glass card-pad">
      <h3>Bean not found</h3><p>It may have been deleted.</p></div></div>`;
    return;
  }

  const foreign = isForeign(b);
  const owner = foreign ? membersById().get(b.user_id) : null;
  /* Admins may correct anyone's entry; everyone else sees a shared one
     read-only. `locked` is about the controls, `foreign` about ownership —
     an admin editing someone else's bag is still not the owner of it. */
  const locked = foreign && !canEdit(b);

  /* The two facts most likely to be wanted at a glance sit beside the
     photo; the rest go in the grid below rather than repeating. */
  const headFacts = [
    ['Origin', [b.origin, b.region].filter(Boolean).join(' · ')],
  ].filter(([, v]) => v);

  const { prev, next, index, total } = await beanNeighbours(id);
  const brews = await listBrews(id);
  const avgRatings = await beanAverageRatings(id);
  const verdict = verdictAverage(brews);
  const rated = ratedCount(brews);
  const cafe = await cafeForBean(b);
  const rKey = roasterKey(b.roaster);

  const kv = [
    ['Process', b.process],
    ['Varietal', b.varietal],
    ['Roast', b.roast_level],
    ['Roasted', b.roast_date ? fmtDate(b.roast_date) : ''],
    ['Grind', brews[0]?.grind || ''],
    ['Price', b.price ? (b.weight_g ? `${b.price} · ${b.weight_g}g` : String(b.price)) : ''],
  ].filter(([, v]) => v);

  const view = h(`<div>
    <div class="topbar">
      <button class="icon-btn" data-back aria-label="Back">${icon('back')}</button>
      <div class="spacer"></div>
      ${locked ? '' : `<button class="icon-btn" data-edit aria-label="Edit">${icon('edit')}</button>
      <button class="icon-btn btn-danger" data-del aria-label="Delete">${icon('trash')}</button>`}
    </div>
    <div class="view">
      <div class="head-wrap">
        ${total > 1 ? `<button class="pager-btn prev" data-prev
            aria-label="Previous bag">${icon('back')}</button>
          <button class="pager-btn next" data-next
            aria-label="Next bag">${icon('back')}</button>` : ''}
        <div class="bean-head glass">
          <button class="portrait" data-expand aria-label="Show the full photo">
            <img data-hero alt="${esc(b.name || 'Coffee bag')}"
                 src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
          </button>
          <div class="head-meta">
            <h2>${esc(b.name || 'Untitled')}</h2>
            ${b.roaster ? (rKey
              ? `<a class="roaster link" href="#/roaster/${encodeURIComponent(rKey)}">${esc(b.roaster)}</a>`
              : `<div class="roaster">${esc(b.roaster)}</div>`) : ''}
            ${headFacts.length ? `<dl class="head-facts">${headFacts.map(([k, v]) =>
              `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
          </div>
        </div>
      </div>
      ${total > 1 ? `<div class="pager-pos">${index + 1} of ${total}</div>` : ''}

      ${foreign ? `<div class="read-only-note" style="margin-bottom:10px">
          ${ownerBadge(owner)} <span>${locked ? 'Shared entry — read only'
            : 'Shared entry — you are editing it as an admin'}</span></div>
        <button class="btn-primary btn-block" data-import style="margin-bottom:16px">
          ${icon('plus')} Log my own
        </button>
        <div class="hint" data-importstatus style="margin:-8px 0 16px"></div>` : ''}

      ${(b.flavor_notes || []).length ? `
        <div style="display:flex;flex-wrap:wrap;gap:7px;margin-bottom:16px">
          ${b.flavor_notes.map(n => `<span class="chip">${esc(n)}</span>`).join('')}
        </div>` : ''}

      ${cafe ? `<a class="glass cafe-row" href="#/cafe/${esc(cafe.id)}" style="margin-bottom:16px">
          <div class="avatar">${esc((cafe.name || '?').trim().charAt(0).toUpperCase())}</div>
          <div class="body">
            <div class="hint" style="margin:0 0 1px">Got it at</div>
            <div class="nm">${esc(cafe.name || 'Untitled')}</div>
            <div class="addr">${esc(cafe.address || 'No address')}</div>
          </div>
          <span class="chev">${icon('back')}</span>
        </a>` : ''}

      <div class="brews-head">
        <h2 class="section" style="margin:0">Brews</h2>
        ${brews.length ? `<span class="brews-count">· ${brews.length}</span>` : ''}
        ${verdict ? `<span title="Average verdict"
            style="display:inline-flex;align-items:center;justify-content:center;width:21px;height:21px;
                   border-radius:50%;margin-left:7px;background:rgba(255,255,255,.07);color:var(--tan-bright)">
            ${thumbIcon(verdictLean(verdict.avg), 12, 'currentColor')}</span>` : ''}
        <div style="flex:1"></div>
        ${brews.length > 3 ? '<button class="linky" data-allbrews>See all</button>' : ''}
      </div>
      <div class="glass" style="padding:12px" data-brews></div>

      <h2 class="section">Tasting profile</h2>
      <div class="glass tasting">
        <div class="radar-wrap">${radarSVG(avgRatings)}</div>
        <div class="axis-strip">
          ${AXES.map(a => `<div class="axis-stat">
            <div class="n">${Number.isFinite(avgRatings[a]) ? avgRatings[a].toFixed(1) : '—'}</div>
            <div class="k" title="${esc(AXIS_LABELS[a])}">${esc(AXIS_SHORT[a] || AXIS_LABELS[a])}</div>
          </div>`).join('')}
        </div>
        ${tastingGuide()}
      </div>
      ${rated ? `<div class="hint" style="margin-top:8px;text-align:center">
             Averaged over ${rated} rated brew${rated === 1 ? '' : 's'}.
           </div>` : `<div class="hint" style="margin-top:8px;text-align:center">
             ${brews.length ? 'Rate a brew' : 'Log a brew'} to start its tasting profile.
           </div>`}

      ${kv.length ? `<h2 class="section">Details</h2>
        <div class="kv">${kv.map(([k, v]) =>
          `<div><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>` : ''}

      <div style="height:20px"></div>
      <button class="btn-block" data-card>${icon('card')} Make a share card</button>

      <div style="height:14px"></div>
      <div class="hint" style="text-align:center">Logged ${fmtDate(b.created_at)}</div>
    </div>
  </div>`);

  view.querySelector('[data-back]').onclick = () => goBack('#/beans');
  view.querySelector('[data-edit]')?.addEventListener('click', () => { location.hash = `#/bean/${b.id}/edit`; });
  view.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (await confirmSheet('Delete this bean?', `“${b.name || 'Untitled'}” and its photo will be removed.`)) {
      await removeBean(b.id);
      toast('Deleted');
      goReplace('#/beans');   // don't leave a deleted bean in the back stack
    }
  });

  const cardBtn = view.querySelector('[data-card]');
  cardBtn?.addEventListener('click', async () => {
    const label = cardBtn.innerHTML;
    cardBtn.disabled = true;
    cardBtn.innerHTML = '<span class="spinner"></span> Drawing…';
    try {
      await shareBeanCard(b, { cafe });
    } catch (err) {
      toast(err.message || 'Could not make the card');
    } finally {
      cardBtn.disabled = false;
      cardBtn.innerHTML = label;
    }
  });

  /* Copy a shared bag into your own log and go straight to the editor, so
     the next thing you do is record how it tasted to you. */
  const importStatus = view.querySelector('[data-importstatus]');
  const importBtn = view.querySelector('[data-import]');

  async function doImport() {
    importBtn.disabled = true;
    importBtn.innerHTML = '<span class="spinner"></span> Adding…';
    importStatus.textContent = '';
    try {
      const mine = await importBean(b.id);
      toast('Added to your beans');
      // replace: Back should return to the list, not to their copy
      goReplace(`#/bean/${mine.id}/edit`);
    } catch (err) {
      importStatus.textContent = err.message || 'Could not add that';
      importBtn.disabled = false;
      importBtn.innerHTML = `${icon('plus')} Log my own`;
    }
  }

  importBtn?.addEventListener('click', async () => {
    const existing = await myBeanLike(b);
    if (!existing) return doImport();
    /* Silently making a second copy is the wrong default — you almost
       always meant the one you already have. */
    sheet('You already logged this', (close) => {
      const node = h(`<div>
        <p style="color:var(--text-muted);margin:0 0 20px;line-height:1.55">
          “${esc(existing.name || 'Untitled')}” is already in your beans.
        </p>
        <div class="stack">
          <button class="btn-primary btn-block" data-open>Open mine</button>
          <button class="btn-block" data-again>Add a second entry</button>
        </div></div>`);
      node.querySelector('[data-open]').onclick = () => {
        close();
        goReplace(`#/bean/${existing.id}`);
      };
      node.querySelector('[data-again]').onclick = () => { close(); doImport(); };
      return node;
    });
  });

  /* Paging. goReplace, not a push: walking twenty bags should not bury the
     list under twenty back-presses. */
  const goTo = (bean) => { if (bean) goReplace(`#/bean/${bean.id}`); };
  view.querySelector('[data-prev]')?.addEventListener('click', () => goTo(prev));
  view.querySelector('[data-next]')?.addEventListener('click', () => goTo(next));

  const onKey = (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (e.key === 'ArrowLeft') goTo(prev);
    else if (e.key === 'ArrowRight') goTo(next);
  };
  document.addEventListener('keydown', onKey);

  view.querySelector('[data-expand]')?.addEventListener('click', (e) => {
    e.currentTarget.closest('.bean-head').classList.toggle('expanded');
  });

  /* The strip: an add tile, then the most recent cups. Thumbnails only —
     the full photo waits until you open one. */
  const brewsEl = view.querySelector('[data-brews]');
  let showAll = false;

  function paintBrews() {
    const shown = showAll ? brews : brews.slice(0, 3);
    brewsEl.innerHTML = `
      <div class="brew-strip">
        ${locked ? '' : `<button class="brew-add" data-newbrew>
          ${icon('plus')}<span>Log</span>
        </button>`}
        ${shown.map(x => `<button class="brew-tile" data-brew="${esc(x.id)}">
          <span class="brew-ph">${icon('cup')}</span>
          <img data-bimg="${esc(x.id)}" alt="" hidden>
          ${x.verdict ? `<span class="brew-verdict ${esc(x.verdict)}">${
            thumbIcon(x.verdict, 11, 'currentColor')}</span>` : ''}
          <span class="brew-when">${esc(shortWhen(x.brewed_on))}</span>
        </button>`).join('')}
      </div>
      ${brews.length
        ? `<div class="brew-foot">${esc(brewSummary(brews))}</div>`
        : `<div class="hint" style="margin:9px 2px 2px">
             ${locked ? 'No brews logged from this bag yet.'
                      : 'Photograph the cup and it lands here, next to the bag it came from.'}
           </div>`}`;

    shown.forEach(async (x) => {
      const url = await brewImageURL(x, 'thumb');
      if (!url) return;
      const img = brewsEl.querySelector(`[data-bimg="${x.id}"]`);
      if (img) { img.src = url; img.hidden = false; }
    });
  }

  brewsEl.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-brew]');
    if (tile) { location.hash = `#/brew/${tile.dataset.brew}`; return; }
    if (e.target.closest('[data-newbrew]')) {
      brewSheet(b, null, () => document.dispatchEvent(new CustomEvent('brewlog:data')));
    }
  });

  view.querySelector('[data-allbrews]')?.addEventListener('click', (e) => {
    showAll = !showAll;
    e.currentTarget.textContent = showAll ? 'Show fewer' : 'See all';
    paintBrews();
  });

  paintBrews();

  root.appendChild(view);

  const url = await beanImageURL(b);
  if (url) view.querySelector('[data-hero]').src = url;
  else view.querySelector('.portrait').classList.add('no-photo');

  return { destroy() { document.removeEventListener('keydown', onKey); } };
}
