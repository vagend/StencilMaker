// Color matching: picks the paint colors for the layers and decides which color goes where.
// Works on "bins" (the photo's pixels grouped into 32×32×32 color boxes) so everything is
// fast enough to re-run on every slider change.
'use strict';
const Quant = (() => {
  const LIN = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  function linToLab(R, G, B) {
    const fx = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
    const fy = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
    const fz = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }
  const rgbToLab = rgb => linToLab(LIN[clamp8(rgb[0])], LIN[clamp8(rgb[1])], LIN[clamp8(rgb[2])]);
  const rgbToLin = rgb => [LIN[clamp8(rgb[0])], LIN[clamp8(rgb[1])], LIN[clamp8(rgb[2])]];
  function clamp8(v) { return v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }

  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Lightness differences count a bit more than hue: value structure is what makes a
  // stencil read as a photo from a distance.
  const LW = 1.3;
  function dist2(lab, o, C, c) {
    const a = (lab[o] - C[c * 3]) * LW, b = lab[o + 1] - C[c * 3 + 1], d = lab[o + 2] - C[c * 3 + 2];
    return a * a + b * b + d * d;
  }
  function nearest(lab, o, C, k) {
    let best = 0, bd = Infinity;
    for (let c = 0; c < k; c++) { const d = dist2(lab, o, C, c); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  // Groups the pixels into color bins. Returns what the other functions need.
  function makeBins(rgba, n) {
    const NB = 32768, binOf = new Uint16Array(n), cnt = new Float64Array(NB), sum = new Float64Array(NB * 3);
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      binOf[i] = bin; cnt[bin]++; sum[bin * 3] += r; sum[bin * 3 + 1] += g; sum[bin * 3 + 2] += b;
    }
    const used = [];
    for (let b = 0; b < NB; b++) if (cnt[b] > 0) used.push(b);
    const m = used.length, lab = new Float32Array(m * 3), rgb = new Float32Array(m * 3), count = new Float64Array(m);
    const slot = new Int32Array(NB).fill(-1);
    for (let j = 0; j < m; j++) {
      const b = used[j];
      slot[b] = j; count[j] = cnt[b];
      for (let ch = 0; ch < 3; ch++) rgb[j * 3 + ch] = sum[b * 3 + ch] / cnt[b];
      const L = rgbToLab([rgb[j * 3], rgb[j * 3 + 1], rgb[j * 3 + 2]]);
      lab[j * 3] = L[0]; lab[j * 3 + 1] = L[1]; lab[j * 3 + 2] = L[2];
    }
    const pixSlot = new Int32Array(n);
    for (let i = 0; i < n; i++) pixSlot[i] = slot[binOf[i]];
    return { m, lab, rgb, count, pixSlot, n };
  }

  // k-means over the bins. Each bin votes with count^0.7, so smaller distinct colors still
  // matter without letting a big background swallow every layer.
  // pins: [[r,g,b], ...] must-have colors. They get a layer each and keep their exact color.
  // Returns { binLabel, colors, lightness, pinned:[bool], error } (error = average color
  // difference, ΔE, over all pixels).
  function cluster(bins, k, pins = []) {
    const { m, lab, rgb, count } = bins;
    const wt = new Float64Array(m);
    for (let j = 0; j < m; j++) wt[j] = Math.pow(count[j], 0.7);
    const np = Math.min(pins.length, k);
    k = Math.max(1, Math.min(k, m + np));
    const C = new Float32Array(k * 3);
    for (let c = 0; c < np; c++) { const L = rgbToLab(pins[c]); C[c * 3] = L[0]; C[c * 3 + 1] = L[1]; C[c * 3 + 2] = L[2]; }

    // k-means++ start: the free centers are spread away from the pins and each other.
    const rnd = mulberry32(12345);
    const D = new Float64Array(m).fill(Infinity);
    const addDist = c => { for (let j = 0; j < m; j++) { const d = dist2(lab, j * 3, C, c); if (d < D[j]) D[j] = d; } };
    for (let c = 0; c < np; c++) addDist(c);
    for (let c = np; c < k; c++) {
      let pick = 0;
      if (c === 0) { for (let j = 1; j < m; j++) if (wt[j] > wt[pick]) pick = j; }
      else {
        let tot = 0;
        for (let j = 0; j < m; j++) tot += D[j] * wt[j];
        let r = rnd() * tot;
        pick = m - 1;
        for (let j = 0; j < m; j++) { r -= D[j] * wt[j]; if (r <= 0) { pick = j; break; } }
      }
      C[c * 3] = lab[pick * 3]; C[c * 3 + 1] = lab[pick * 3 + 1]; C[c * 3 + 2] = lab[pick * 3 + 2];
      addDist(c);
    }

    const assign = new Uint8Array(m).fill(255), acc = new Float64Array(k * 4);
    for (let it = 0; it < 50; it++) {
      acc.fill(0);
      let moved = 0;
      for (let j = 0; j < m; j++) {
        const o = j * 3, c = nearest(lab, o, C, k), w = wt[j];
        if (c !== assign[j]) moved++;
        assign[j] = c;
        acc[c * 4] += lab[o] * w; acc[c * 4 + 1] += lab[o + 1] * w; acc[c * 4 + 2] += lab[o + 2] * w; acc[c * 4 + 3] += w;
      }
      for (let c = np; c < k; c++) {
        if (acc[c * 4 + 3] > 0) {
          C[c * 3] = acc[c * 4] / acc[c * 4 + 3]; C[c * 3 + 1] = acc[c * 4 + 1] / acc[c * 4 + 3]; C[c * 3 + 2] = acc[c * 4 + 2] / acc[c * 4 + 3];
        } else {
          let far = 0, fd = -1; // empty group: restart on the worst-fitting bin
          for (let j = 0; j < m; j++) { const d = dist2(lab, j * 3, C, assign[j]) * wt[j]; if (d > fd) { fd = d; far = j; } }
          C[c * 3] = lab[far * 3]; C[c * 3 + 1] = lab[far * 3 + 1]; C[c * 3 + 2] = lab[far * 3 + 2];
          moved++;
        }
      }
      if (it > 3 && moved === 0) break;
    }

    const binLabel = new Uint8Array(m), sums = new Float64Array(k * 4);
    let err = 0, tot = 0;
    for (let j = 0; j < m; j++) {
      const c = nearest(lab, j * 3, C, k);
      binLabel[j] = c;
      const w = count[j];
      sums[c * 4] += rgb[j * 3] * w; sums[c * 4 + 1] += rgb[j * 3 + 1] * w; sums[c * 4 + 2] += rgb[j * 3 + 2] * w; sums[c * 4 + 3] += w;
      err += Math.sqrt(dist2(lab, j * 3, C, c)) * w; tot += w;
    }
    const colors = [], lightness = [], pinned = [];
    for (let c = 0; c < k; c++) {
      if (c < np) colors.push(pins[c].map(Math.round));
      else { const w = Math.max(1, sums[c * 4 + 3]); colors.push([sums[c * 4] / w, sums[c * 4 + 1] / w, sums[c * 4 + 2] / w].map(Math.round)); }
      lightness.push(C[c * 3]);
      pinned.push(c < np);
    }
    return { binLabel, colors, lightness, pinned, error: err / tot };
  }

  // Assigns every bin to the best of a list of target colors (given as Lab triples).
  // penalty (optional): extra cost per target, in ΔE units, added to its color difference.
  // Returns { binLabel, error }.
  function assign(bins, targets, penalty) {
    const { m, lab, count } = bins, k = targets.length, C = new Float32Array(k * 3);
    targets.forEach((t, i) => { C[i * 3] = t[0]; C[i * 3 + 1] = t[1]; C[i * 3 + 2] = t[2]; });
    const pen = penalty || new Float32Array(k);
    const binLabel = new Uint8Array(m);
    let err = 0, tot = 0;
    for (let j = 0; j < m; j++) {
      let best = 0, bs = Infinity, be = 0;
      for (let c = 0; c < k; c++) {
        const e = Math.sqrt(dist2(lab, j * 3, C, c)), sc = e + pen[c];
        if (sc < bs) { bs = sc; best = c; be = e; }
      }
      binLabel[j] = best;
      err += be * count[j]; tot += count[j];
    }
    return { binLabel, error: err / tot };
  }

  // Per-pixel labels from per-bin labels.
  function toPixels(bins, binLabel) {
    const out = new Uint8Array(bins.n), ps = bins.pixSlot;
    for (let i = 0; i < bins.n; i++) out[i] = binLabel[ps[i]];
    return out;
  }

  return { makeBins, cluster, assign, toPixels, rgbToLab, rgbToLin, linToLab };
})();
