/* Log or edit one visit to a café: the day, a thumb, a note and up to six
   photos. Photos are prepared like cup photos (a 320 square thumbnail that
   every device syncs, a 1280 full size fetched when opened). */

import {
  blankVisit, saveVisit, removeVisit, visitPhotoURL, VISIT_PHOTOS_MAX, verdictOf,
} from '../store.js';
import { h, esc, icon, verdictPicker, bindVerdict, toast, confirmSheet, sheet } from '../ui.js';
import { brewVariants, photoMeta } from '../imaging.js';
import { photoViewer } from '../deck.js';

export function visitSheet(cafe, existing, onDone) {
  const isNew = !existing;
  const visit = existing ? { ...existing, photos: (existing.photos || []).slice() } : blankVisit(cafe.id);
  let verdict = verdictOf(visit);
  const added = [];        // { thumb, full, url } not stored yet
  const urls = [];

  return sheet(isNew ? 'Log a visit' : 'Edit visit', (close) => {
    const node = h(`<div>
      <div style="font-size:13.5px;color:var(--tan);font-weight:550;line-height:1.35;margin:-2px 0 16px;padding-top:2px">
        ${esc(cafe.name || 'Untitled')}
      </div>
      <div class="field">
        <label for="v-date">Date</label>
        <input id="v-date" type="date" data-date value="${esc(visit.visited_on || '')}">
        <div class="hint" data-datehint></div>
      </div>
      <div class="field">
        <label>How was it?</label>
        ${verdictPicker(verdict)}
      </div>
      <div class="field">
        <label>Photos</label>
        <div class="visit-photos edit" data-photos></div>
        <input type="file" accept="image/*" multiple hidden data-file>
        <div class="hint" data-imgstatus></div>
      </div>
      <div class="field">
        <label for="v-notes">Note</label>
        <textarea id="v-notes" data-notes placeholder="What you had, who you went with…">${esc(visit.notes || '')}</textarea>
      </div>
      <div class="hint" data-status style="color:#E9A08E"></div>
      <button class="btn-primary btn-block" data-save>${isNew ? 'Save visit' : 'Save changes'}</button>
      ${isNew ? '' : `<button class="btn btn-block btn-danger" data-del style="margin-top:10px">Delete visit</button>`}
    </div>`);

    bindVerdict(node.querySelector('[data-verdict]'), () => verdict, v => { verdict = v; });

    bindPhotoDate(node, photoPicker, visit, added, urls, isNew);

    node.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!await confirmSheet('Delete this visit?', 'Its photos and note will be removed.')) return;
      await removeVisit(visit.id);
      close();
      toast('Visit deleted');
      onDone && onDone();
    });

    node.querySelector('[data-save]').onclick = async (e) => {
      const btn = e.currentTarget;
      visit.visited_on = node.querySelector('[data-date]').value;
      if (!visit.visited_on) { toast('Pick the day you went'); return; }
      visit.verdict = verdict;
      visit.rating = 0;   // thumbs replace stars
      visit.notes = node.querySelector('[data-notes]').value;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>Saving…';
      try {
        await saveVisit(visit, added);
        urls.forEach(u => URL.revokeObjectURL(u));
        close();
        toast(isNew ? 'Visit logged' : 'Visit saved');
        onDone && onDone();
      } catch (err) {
        node.querySelector('[data-status]').textContent = err.message || 'Could not save that';
        btn.disabled = false;
        btn.textContent = isNew ? 'Save visit' : 'Save changes';
      }
    };

    return node;
  });
}

/**
 * Fill the visit's date from its photos: the day most of the new ones were
 * taken (the earliest on a tie). It only changes the date on its own while
 * nobody has touched the field; otherwise it offers the photo's day.
 */
export function bindPhotoDate(node, picker, visit, added, urls, auto = true, { onPhotos } = {}) {
  const dateEl = node.querySelector('[data-date]');
  const hintEl = node.querySelector('[data-datehint]');
  let touched = !auto;
  dateEl.addEventListener('input', () => { touched = true; if (hintEl) hintEl.innerHTML = ''; });
  const pretty = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  picker(node, visit, added, urls, {
    onPhotos,
    onTaken(days) {
      if (!days.length || !hintEl) return;
      const n = new Map();
      days.forEach(d => n.set(d, (n.get(d) || 0) + 1));
      const day = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      if (day === dateEl.value) { hintEl.textContent = 'Matches the day your photos were taken.'; return; }
      if (!touched) {
        dateEl.value = day;
        hintEl.textContent = `Set from your photos: ${pretty(day)}.`;
      } else {
        hintEl.innerHTML = `Your photos are from ${esc(pretty(day))}. <button type="button" class="linky" data-usephoto>Use that date</button>`;
        hintEl.querySelector('[data-usephoto]').onclick = () => {
          dateEl.value = day;
          hintEl.textContent = `Set from your photos: ${pretty(day)}.`;
        };
      }
    },
  });
}

/** The photo tiles of a visit: kept ones from `visit.photos`, new ones pushed to `added`. */
export function photoPicker(node, visit, added, urls = [], { onTaken, onPhotos } = {}) {
  const grid = node.querySelector('[data-photos]');
  const fileEl = node.querySelector('[data-file]');
  const imgStatus = node.querySelector('[data-imgstatus]');
  const count = () => visit.photos.length + added.length;

  function paint() {
    const tiles = [
      ...visit.photos.map((p, i) => `<div class="vp" data-kept="${i}">
          <img data-pid="${esc(p.id)}" alt="">
          <button type="button" class="vp-x" data-unkeep="${i}" aria-label="Remove photo">&times;</button></div>`),
      ...added.map((p, i) => `<div class="vp"><img src="${p.url}" alt="">
          <button type="button" class="vp-x" data-unadd="${i}" aria-label="Remove photo">&times;</button></div>`),
    ];
    if (count() < VISIT_PHOTOS_MAX) {
      tiles.push(`<button type="button" class="vp vp-add" data-pick aria-label="Add photos">${icon('camera')}<span>Add</span></button>`);
    }
    grid.innerHTML = tiles.join('');
    visit.photos.forEach(async (p) => {
      const url = await visitPhotoURL(visit, p, 'thumb');
      const img = grid.querySelector(`img[data-pid="${p.id}"]`);
      if (url && img) img.src = url;
    });
  }
  paint();

  grid.addEventListener('click', (e) => {
    if (e.target.closest('[data-pick]')) { fileEl.click(); return; }
    const k = e.target.closest('[data-unkeep]');
    if (k) { visit.photos.splice(Number(k.dataset.unkeep), 1); paint(); return; }
    const a = e.target.closest('[data-unadd]');
    if (a) { const [gone] = added.splice(Number(a.dataset.unadd), 1); URL.revokeObjectURL(gone.url); paint(); }
  });

  fileEl.onchange = async () => {
    const files = [...(fileEl.files || [])];
    fileEl.value = '';
    if (!files.length) return;
    const room = VISIT_PHOTOS_MAX - count();
    if (files.length > room) toast(`Up to ${VISIT_PHOTOS_MAX} photos a visit`);
    imgStatus.innerHTML = '<span class="busy"><span class="spinner"></span>Preparing…</span>';
    for (const file of files.slice(0, room)) {
      try {
        const [v, meta] = await Promise.all([brewVariants(file), photoMeta(file)]);
        const url = URL.createObjectURL(v.thumb);
        urls.push(url);
        added.push({ ...v, url, taken: meta.day, takenAt: meta.at, loc: meta.lat !== null ? { lat: meta.lat, lng: meta.lng } : null });
      } catch (err) {
        toast(err.message || 'Could not read a photo');
      }
    }
    imgStatus.textContent = '';
    paint();
    onTaken?.(added.map(p => p.taken).filter(Boolean));
    onPhotos?.(added);
  };
}

/** A visit's photos full screen, as a deck, starting on the one tapped. */
export function showVisitPhoto(visit, photo) {
  const photos = visit.photos?.length ? visit.photos : [photo];
  const start = Math.max(0, photos.findIndex(p => p.id === photo.id));
  photoViewer(photos.map(p => ({
    thumb: visitPhotoURL(visit, p, 'thumb').catch(() => null),
    full: visitPhotoURL(visit, p, 'full').catch(() => null),
  })), start);
}
