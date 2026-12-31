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

/** SVG markup for a shot, or '' when there is nothing to draw. */
export function shotChart(shot) {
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
  <div class="sc-key"><span class="sc-p">━ pressure (bar)</span><span class="sc-w">┅ weight (g, 0–${wMax})</span></div>`;
}

/* A pressure gauge for a shot with no photo: a 0–15 bar dial like the one on
   the machine, the 8–10 bar espresso range marked by a thicker band (not by
   colour alone), the needle at the shot's peak, and the time underneath. */
export function shotGauge(shot) {
  if (shot?.peak_bar == null) return '';
  const peak = Number(shot.peak_bar);
  if (!Number.isFinite(peak)) return '';
  const MAX = 15, C = 60, R = 46;
  const ang = (v) => (-225 + (Math.min(Math.max(v, 0), MAX) / MAX) * 270) * Math.PI / 180;
  const pt = (v, r) => [C + r * Math.cos(ang(v)), C + r * Math.sin(ang(v))];
  const arc = (a, b, r) => {
    const [x1, y1] = pt(a, r), [x2, y2] = pt(b, r);
    return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 ${(b - a) / MAX * 270 > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  };
  const ticks = [];
  for (let v = 0; v <= MAX; v++) {
    const major = v % 5 === 0;
    const [x1, y1] = pt(v, R), [x2, y2] = pt(v, R - (major ? 8 : 4));
    ticks.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="sg-tick${major ? ' major' : ''}"/>`);
    // 5 and 10 only: 0 and 15 sit low, where the reading goes
    if (major && v > 0 && v < MAX) { const [tx, ty] = pt(v, R - 16); ticks.push(`<text x="${tx.toFixed(1)}" y="${(ty + 3.5).toFixed(1)}" class="sg-num">${v}</text>`); }
  }
  const [nx, ny] = pt(peak, R - 6);
  const secs = Number(shot.seconds);
  return `<svg class="shot-gauge" viewBox="0 0 120 120" role="img"
      aria-label="${esc(`Peak ${peak.toFixed(1)} bar${Number.isFinite(secs) ? `, ${Math.round(secs)} seconds` : ''}`)}">
    <circle cx="${C}" cy="${C}" r="57" class="sg-face"/>
    <path d="${arc(0, MAX, R)}" class="sg-arc"/>
    <path d="${arc(8, 10, R - 1.5)}" class="sg-zone"/>
    ${ticks.join('')}
    <line x1="${C}" y1="${C}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" class="sg-needle"/>
    <circle cx="${C}" cy="${C}" r="4.5" class="sg-hub"/>
    <text x="${C}" y="${C + 25}" class="sg-val">${peak.toFixed(1)}<tspan class="sg-unit"> bar</tspan></text>
    ${Number.isFinite(secs) ? `<text x="${C}" y="${C + 37}" class="sg-sub">${Math.round(secs)} s</text>` : ''}
  </svg>`;
}
