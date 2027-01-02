/* The espresso machine's graph of a pull (brew.shot, sent by Bianca — see the
   README, "Internal service API"): pressure and weight over time, drawn as
   plain SVG. Told apart by line style and a label at each line's end as well
   as by colour, so it reads without colour vision. */

import { esc } from '../ui.js';

const W = 340, H = 180, L = 30, R = 58, T = 12, B = 24;   // viewBox and margins

const niceMax = (v, steps) => {
  for (const s of steps) if (v <= s) return s;
  return Math.ceil(v / 10) * 10;
};

/* When the pull stops, the machine vents the group and the pressure falls to
   nothing in a moment. That isn't part of the shot, so leave it off: cut
   the samples after pressure last stood at half its peak, if they all come
   within a couple of seconds. A shot that tapers off slowly on purpose
   (a lever profile, a decline) keeps its whole curve. */
const RELEASE_S = 2.5;
export function withoutRelease(shot) {
  const t = shot?.t, p = shot?.p;
  if (!Array.isArray(t) || !Array.isArray(p) || t.length < 3) return shot;
  const peak = Math.max(0, ...p.filter(Number.isFinite));
  if (!peak) return shot;
  let k = -1;
  for (let i = p.length - 1; i >= 0; i--) if (Number.isFinite(p[i]) && p[i] >= peak / 2) { k = i; break; }
  if (k < 1 || k >= t.length - 1 || !Number.isFinite(t[k])) return shot;
  const tail = t.slice(k + 1).filter(Number.isFinite);
  if (!tail.length || Math.max(...tail) - t[k] > RELEASE_S) return shot;
  const cut = (a) => Array.isArray(a) ? a.slice(0, k + 1) : a;
  return { ...shot, t: cut(t), p: cut(p), w: cut(shot.w) };
}

/** SVG markup for a shot, or '' when there is nothing to draw. */
export function shotChart(shot) {
  shot = withoutRelease(shot);
  const t = shot?.t;
  if (!Array.isArray(t) || t.length < 2) return '';
  const tMax = Math.max(1, Math.ceil(Math.max(...t, shot.seconds || 0) / 5) * 5);
  const series = (k) => Array.isArray(shot[k]) ? shot[k] : [];
  const p = series('p'), w = series('w');
  const pMax = niceMax(Math.max(0, ...p.filter(Number.isFinite)), [10, 12, 15]);
  const wMax = niceMax(Math.max(0, ...w.filter(Number.isFinite), shot.yield_g || 0), [20, 30, 40, 50, 60]);
  const x = (s) => L + (s / tMax) * (W - L - R);
  const yP = (v) => T + (1 - v / pMax) * (H - T - B);
  const yW = (v) => T + (1 - v / wMax) * (H - T - B);

  // gaps (null) break the line rather than dropping to zero
  const path = (vals, y) => {
    let d = '', pen = false;
    vals.forEach((v, i) => {
      if (!Number.isFinite(v) || !Number.isFinite(t[i])) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(t[i]).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const last = (vals) => {
    for (let i = vals.length - 1; i >= 0; i--) if (Number.isFinite(vals[i]) && Number.isFinite(t[i])) return i;
    return -1;
  };

  const grid = [];
  for (let s = 0; s <= tMax; s += tMax > 40 ? 10 : 5) {
    grid.push(`<line x1="${x(s)}" x2="${x(s)}" y1="${T}" y2="${H - B}" class="sc-grid"/>`,
      `<text x="${x(s)}" y="${H - B + 15}" text-anchor="middle" class="sc-tick">${s}s</text>`);
  }
  for (let v = 0; v <= pMax; v += pMax > 12 ? 5 : 3) {
    grid.push(`<line x1="${L}" x2="${W - R}" y1="${yP(v)}" y2="${yP(v)}" class="sc-grid"/>`,
      `<text x="${L - 6}" y="${yP(v) + 3.5}" text-anchor="end" class="sc-tick">${v}</text>`);
  }

  // end labels, nudged apart if the two lines finish close together
  const ends = [];
  const ip = last(p), iw = last(w);
  if (ip >= 0) ends.push({ y: yP(p[ip]), x: x(t[ip]), s: 'pressure', c: 'sc-p' });
  if (iw >= 0) ends.push({ y: yW(w[iw]), x: x(t[iw]), s: `${(shot.yield_g ?? w[iw]).toFixed(1)} g`, c: 'sc-w' });
  if (ends.length === 2 && Math.abs(ends[0].y - ends[1].y) < 13) {
    const [a, b] = ends[0].y < ends[1].y ? ends : [ends[1], ends[0]];
    const mid = (a.y + b.y) / 2; a.y = mid - 7; b.y = mid + 7;
  }
  // in the right margin, level with where each line ends
  const labels = ends.map(e =>
    `<text x="${W - R + 6}" y="${(e.y + 4).toFixed(1)}" class="sc-lbl ${e.c}">${esc(e.s)}</text>`).join('');

  return `<svg class="shot-chart" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="${esc(`Shot graph: ${shot.seconds ?? ''} s, ${shot.yield_g ?? ''} g out, ${shot.peak_bar ?? ''} bar peak`)}">
    ${grid.join('')}
    <text x="${L - 6}" y="${T - 2}" text-anchor="end" class="sc-tick">bar</text>
    <path d="${path(w, yW)}" class="sc-line sc-w"/>
    <path d="${path(p, yP)}" class="sc-line sc-p"/>
    ${labels}
  </svg>
  <div class="sc-key"><span class="sc-p">━ pressure (bar)</span>${
    iw >= 0 ? `<span class="sc-w">┅ weight (g, 0–${wMax})</span>` : ''}</div>`;
}

/* A small graph of a shot for the feed, where a photo would go: pressure
   (solid, with a soft fill) and weight (dashed) over time, peak and time
   written underneath so it reads without the axes. */
export function shotSpark(shot) {
  shot = withoutRelease(shot);
  const t = shot?.t;
  if (!Array.isArray(t) || t.length < 2) return '';
  const W = 120, H = 92, P = 6;
  const tMax = Math.max(1, ...t.filter(Number.isFinite), shot.seconds || 0);
  const p = Array.isArray(shot.p) ? shot.p : [], w = Array.isArray(shot.w) ? shot.w : [];
  const pMax = Math.max(10, ...p.filter(Number.isFinite));
  const wMax = Math.max(1, ...w.filter(Number.isFinite), shot.yield_g || 0);
  const x = (s) => P + (s / tMax) * (W - 2 * P);
  const line = (vals, max) => {
    let d = '', pen = false;
    vals.forEach((v, i) => {
      if (!Number.isFinite(v) || !Number.isFinite(t[i])) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(t[i]).toFixed(1)} ${(H - P - (v / max) * (H - 2 * P)).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const pd = line(p, pMax), wd = line(w, wMax);
  const fill = pd ? `${pd}L${x(t[t.length - 1]).toFixed(1)} ${H - P}L${x(t[0]).toFixed(1)} ${H - P}Z` : '';
  const peak = Number(shot.peak_bar ?? Math.max(...p.filter(Number.isFinite)));
  const secs = Number(shot.seconds ?? tMax);
  const words = [Number.isFinite(peak) ? `${peak.toFixed(1)} bar` : '', Number.isFinite(secs) ? `${Math.round(secs)} s` : '',
    Number.isFinite(Number(shot.yield_g)) && shot.yield_g != null ? `${Number(shot.yield_g).toFixed(0)} g` : ''].filter(Boolean).join(' · ');
  return `<div class="shot-spark">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Shot graph: ${words}`)}">
      <line x1="${P}" x2="${W - P}" y1="${H - P}" y2="${H - P}" class="ss-base"/>
      ${fill ? `<path d="${fill}" class="ss-fill"/>` : ''}
      ${wd ? `<path d="${wd}" class="ss-w"/>` : ''}
      ${pd ? `<path d="${pd}" class="ss-p"/>` : ''}
    </svg>
    <div class="ss-words">${esc(words)}</div>
  </div>`;
}
