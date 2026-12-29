/* Tasting radar — SVG, no dependencies. */

import { AXES, AXIS_LABELS, ratedOf } from './store.js';

const MAX = 5;

/**
 * @param {object} ratings  { aromatics, acidity, sweetness, aftertaste, body }
 * @param {object} opts     { size, showRingLabels }
 * @returns {string} SVG markup
 */
export function radarSVG(ratings = {}, opts = {}) {
  const size = opts.size || 440;
  const cx = size / 2;
  const cy = size / 2 + 4;
  const R = size * 0.325;

  const n = AXES.length;
  const angle = (i) => (-90 + i * (360 / n)) * (Math.PI / 180);
  const pt = (i, r) => [cx + Math.cos(angle(i)) * r, cy + Math.sin(angle(i)) * r];

  const poly = (r) => AXES.map((_, i) => pt(i, r).map(v => v.toFixed(1)).join(',')).join(' ');

  let g = '';

  /* rings */
  for (let k = 1; k <= MAX; k++) {
    g += `<polygon class="grid-line" points="${poly((R * k) / MAX)}"/>`;
  }

  /* spokes */
  AXES.forEach((_, i) => {
    const [x, y] = pt(i, R);
    g += `<line class="spoke" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
  });

  const rated = ratedOf(ratings);
  const any = Object.keys(rated).length > 0;

  /* ring numbers, running left from the centre like the reference chart
     (left out on an empty compass: there is nothing to read them against) */
  if (any && opts.showRingLabels !== false) {
    for (let k = 1; k <= MAX; k++) {
      const x = cx - (R * k) / MAX;
      g += `<text class="ring-label" x="${x.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle">${k}</text>`;
    }
  }

  /* data: only axes that were rated. With none, the compass stays empty
     rather than drawing a shape nobody chose. */
  const vals = AXES.map(a => rated[a] ?? 0);
  if (any) {
    const dataPts = vals.map((v, i) => pt(i, (R * v) / MAX));
    g += `<polygon class="area" points="${dataPts.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ')}"/>`;
    dataPts.forEach(([x, y], i) => {
      if (AXES[i] in rated) g += `<circle class="pt" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5"/>`;
    });
  } else {
    // a small pill over the centre, where the shape would grow from
    const w = 118, hgt = 32;
    g += `<g class="radar-empty">
      <rect x="${(cx - w / 2).toFixed(1)}" y="${(cy - hgt / 2).toFixed(1)}" width="${w}" height="${hgt}" rx="${hgt / 2}"/>
      <text x="${cx}" y="${cy.toFixed(1)}" text-anchor="middle" dominant-baseline="central">Not rated yet</text>
    </g>`;
  }

  /* axis labels */
  AXES.forEach((a, i) => {
    const [x, y] = pt(i, R + size * 0.075);
    const dx = Math.cos(angle(i));
    const anchor = dx > 0.3 ? 'start' : dx < -0.3 ? 'end' : 'middle';
    const dy = Math.sin(angle(i)) > 0.3 ? 12 : Math.sin(angle(i)) < -0.3 ? -4 : 5;
    g += `<text class="axis-label" x="${x.toFixed(1)}" y="${(y + dy).toFixed(1)}" text-anchor="${anchor}">${AXIS_LABELS[a]}</text>`;
  });

  return `<svg class="radar" viewBox="0 0 ${size} ${size}" role="img"
    aria-label="${any
      ? `Tasting profile: ${AXES.map((a, i) => `${AXIS_LABELS[a]} ${a in rated ? vals[i].toFixed(1) : 'not rated'}`).join(', ')}`
      : 'Tasting profile: not rated yet'}">${g}</svg>`;
}

/** Tiny sparkline version for list cards. */
export function radarMini(ratings = {}, size = 34) {
  const cx = size / 2, cy = size / 2, R = size * 0.42;
  const n = AXES.length;
  const angle = (i) => (-90 + i * (360 / n)) * (Math.PI / 180);
  const rated = ratedOf(ratings);
  const any = Object.keys(rated).length > 0;
  const pts = AXES.map((a, i) => {
    const v = rated[a] ?? 0;
    const r = (R * v) / 5;
    return `${(cx + Math.cos(angle(i)) * r).toFixed(1)},${(cy + Math.sin(angle(i)) * r).toFixed(1)}`;
  }).join(' ');
  const outline = AXES.map((_, i) =>
    `${(cx + Math.cos(angle(i)) * R).toFixed(1)},${(cy + Math.sin(angle(i)) * R).toFixed(1)}`).join(' ');
  return `<svg class="radar-mini" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <polygon points="${outline}" fill="none" stroke="rgba(255,240,220,.14)" stroke-width="1"/>
    ${any ? `<polygon points="${pts}" fill="rgba(201,168,124,.34)" stroke="#C9A87C" stroke-width="1.4" stroke-linejoin="round"/>` : ''}
  </svg>`;
}

/* What each axis means, for anyone new to cupping vocabulary. */
export const AXIS_HELP = {
  aromatics: 'What you smell: the dry grounds and the brewed cup. Score how strong and pleasant it is.',
  acidity: 'Brightness on the tongue, like the tang of citrus or green apple. Lively, not sour.',
  sweetness: 'Natural sweetness such as caramel, honey or ripe fruit, which softens any harsh edges.',
  aftertaste: 'The flavour left after you swallow. How long it stays, and whether it stays pleasant.',
  body: 'Weight and texture in the mouth, from thin and tea-like to heavy and syrupy.',
};

/** A "?" that folds open to explain the five axes. Uses <details> so it
    works without JavaScript and survives the radar being redrawn. */
export function tastingGuide() {
  return `<details class="radar-help">
    <summary aria-label="What do these mean?"><span aria-hidden="true">?</span></summary>
    <dl>${AXES.map(a => `<div><dt>${AXIS_LABELS[a]}</dt><dd>${AXIS_HELP[a]}</dd></div>`).join('')}</dl>
  </details>`;
}
