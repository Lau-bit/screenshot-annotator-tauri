'use strict';

// Pure colour maths for the Color tool: no DOM and no app state. Loaded ahead of
// app.js, which owns the picking and the panel.

// An exact colour holding at least this share of an area is always listed on its
// own, so two near-identical UI greys (#1e1e1e / #252526) are never blended.
const EXACT_COLOR_SHARE = 0.02;
// Rarer colours (antialiasing, gradients, photos) are grouped by RGB distance.
const NEAR_EXACT_DIST = 24;
const GROUP_DIST = 32;
const MAX_LISTED_COLORS = 8;

function rgbToHex(r, g, b) {
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l: Math.round(l * 100) };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r / 255) h = ((g - b) / 255 / d) % 6;
  else if (max === g / 255) h = (b - r) / 255 / d + 2;
  else h = (r - g) / 255 / d + 4;
  return { h: Math.round(h * 60 + 360) % 360, s: Math.round(s * 100), l: Math.round(l * 100) };
}

function nearestColor(list, r, g, b, maxDist) {
  let best = null;
  let bestD = maxDist * maxDist;
  for (const c of list) {
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
    if (d <= bestD) { bestD = d; best = c; }
  }
  return best;
}

// RGBA bytes in, summary out. Fully transparent pixels have no meaningful colour,
// so they are reported as a share and kept out of every average. Returns
// avg/min/max as [r, g, b] (null when nothing was visible) and the main colours,
// largest first; `share` is a fraction of the visible pixels.
function analyzePixels(data) {
  const total = data.length / 4;
  const keys = new Uint32Array(total);
  const sum = [0, 0, 0];
  const min = [255, 255, 255];
  const max = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    for (let c = 0; c < 3; c++) {
      const v = data[i + c];
      sum[c] += v;
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
    }
    keys[n++] = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
  }
  const transparent = total ? (total - n) / total : 0;
  if (!n) return { avg: null, min: null, max: null, transparent, colors: [], otherShare: 0 };

  // Sorting puts equal colours side by side, so counting them is one pass.
  const sorted = keys.subarray(0, n).sort();
  const exact = [];
  const bins = new Map();
  for (let i = 0; i < n;) {
    const key = sorted[i];
    let j = i + 1;
    while (j < n && sorted[j] === key) j++;
    const count = j - i;
    i = j;
    const r = key >> 16;
    const g = (key >> 8) & 255;
    const b = key & 255;
    if (count >= n * EXACT_COLOR_SHARE) {
      exact.push({ r, g, b, count, exact: true });
      continue;
    }
    const id = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let bin = bins.get(id);
    if (!bin) bins.set(id, bin = { r: 0, g: 0, b: 0, count: 0, shades: 0 });
    bin.r += r * count;
    bin.g += g * count;
    bin.b += b * count;
    bin.count += count;
    bin.shades++;
  }

  const groups = [];
  for (const bin of [...bins.values()].sort((a, b) => b.count - a.count)) {
    const r = bin.r / bin.count;
    const g = bin.g / bin.count;
    const b = bin.b / bin.count;
    const near = nearestColor(exact, r, g, b, NEAR_EXACT_DIST);
    if (near) { near.count += bin.count; continue; }
    const group = nearestColor(groups, r, g, b, GROUP_DIST);
    if (group) {
      group.sumR += bin.r; group.sumG += bin.g; group.sumB += bin.b;
      group.count += bin.count;
      group.shades += bin.shades;
    } else {
      groups.push({ r, g, b, sumR: bin.r, sumG: bin.g, sumB: bin.b, count: bin.count, shades: bin.shades });
    }
  }

  const all = exact.concat(groups.map((g) => ({
    r: Math.round(g.sumR / g.count),
    g: Math.round(g.sumG / g.count),
    b: Math.round(g.sumB / g.count),
    count: g.count,
    exact: g.shades === 1,
  }))).sort((a, b) => b.count - a.count);
  const colors = all.slice(0, MAX_LISTED_COLORS)
    .map((c) => ({ r: c.r, g: c.g, b: c.b, exact: c.exact, share: c.count / n }));
  const otherShare = all.slice(MAX_LISTED_COLORS).reduce((s, c) => s + c.count, 0) / n;
  return { avg: sum.map((s) => Math.round(s / n)), min, max, transparent, colors, otherShare };
}
