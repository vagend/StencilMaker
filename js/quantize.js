// Color matching: groups the photo's pixels into N colors (k-means in Lab color space,
// which follows how people see color differences better than plain RGB).
'use strict';
const Quant = (() => {
  const LIN = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

  function toLab(rgba, n) {
    const lab = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const R = LIN[rgba[i * 4]], G = LIN[rgba[i * 4 + 1]], B = LIN[rgba[i * 4 + 2]];
      const fx = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
      const fy = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
      const fz = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
      lab[i * 3] = 116 * fy - 16;
      lab[i * 3 + 1] = 500 * (fx - fy);
      lab[i * 3 + 2] = 200 * (fy - fz);
    }
    return lab;
  }

  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function nearest(lab, o, C, k) {
    let best = 0, bd = Infinity;
    for (let c = 0; c < k; c++) {
      const a = lab[o] - C[c * 3], b = lab[o + 1] - C[c * 3 + 1], d = lab[o + 2] - C[c * 3 + 2];
      const dd = a * a + b * b + d * d;
      if (dd < bd) { bd = dd; best = c; }
    }
    return best;
  }

  // Returns { labels: Uint8Array (one per pixel), colors: [[r,g,b]...], lightness: [L...] }
  // Pixels are first grouped into fine color bins. Each bin's vote is the square root of
  // its pixel count, so a small but distinct color (dark outlines, eyes, text) still gets
  // its own layer instead of being swallowed by a big background gradient.
  function run(rgba, W, H, k) {
    const n = W * H, NB = 32768;
    const binOf = new Uint16Array(n), cnt = new Float64Array(NB), sum = new Float64Array(NB * 3);
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      binOf[i] = bin; cnt[bin]++; sum[bin * 3] += r; sum[bin * 3 + 1] += g; sum[bin * 3 + 2] += b;
    }
    const used = [];
    for (let b = 0; b < NB; b++) if (cnt[b] > 0) used.push(b);
    const m = used.length, px = new Uint8ClampedArray(m * 4), wt = new Float64Array(m);
    for (let j = 0; j < m; j++) {
      const b = used[j];
      px[j * 4] = sum[b * 3] / cnt[b]; px[j * 4 + 1] = sum[b * 3 + 1] / cnt[b]; px[j * 4 + 2] = sum[b * 3 + 2] / cnt[b];
      wt[j] = Math.sqrt(cnt[b]);
    }
    const lab = toLab(px, m);
    const rnd = mulberry32(12345); // fixed seed: same photo + settings => same layers
    k = Math.min(k, m);

    // k-means++ start (weighted)
    const C = new Float32Array(k * 3), D = new Float64Array(m).fill(Infinity);
    let heavy = 0;
    for (let j = 1; j < m; j++) if (wt[j] > wt[heavy]) heavy = j;
    let pick = heavy;
    for (let c = 0; c < k; c++) {
      C[c * 3] = lab[pick * 3]; C[c * 3 + 1] = lab[pick * 3 + 1]; C[c * 3 + 2] = lab[pick * 3 + 2];
      let tot = 0;
      for (let j = 0; j < m; j++) {
        const o = j * 3, a = lab[o] - C[c * 3], b = lab[o + 1] - C[c * 3 + 1], d = lab[o + 2] - C[c * 3 + 2];
        const dd = a * a + b * b + d * d;
        if (dd < D[j]) D[j] = dd;
        tot += D[j] * wt[j];
      }
      let r = rnd() * tot;
      pick = m - 1;
      for (let j = 0; j < m; j++) { r -= D[j] * wt[j]; if (r <= 0) { pick = j; break; } }
    }

    const assign = new Uint8Array(m).fill(255), acc = new Float64Array(k * 4);
    for (let it = 0; it < 40; it++) {
      acc.fill(0);
      let moved = 0;
      for (let j = 0; j < m; j++) {
        const o = j * 3, c = nearest(lab, o, C, k), w = wt[j];
        if (c !== assign[j]) moved++;
        assign[j] = c;
        acc[c * 4] += lab[o] * w; acc[c * 4 + 1] += lab[o + 1] * w; acc[c * 4 + 2] += lab[o + 2] * w; acc[c * 4 + 3] += w;
      }
      for (let c = 0; c < k; c++) {
        if (acc[c * 4 + 3] > 0) {
          C[c * 3] = acc[c * 4] / acc[c * 4 + 3]; C[c * 3 + 1] = acc[c * 4 + 1] / acc[c * 4 + 3]; C[c * 3 + 2] = acc[c * 4 + 2] / acc[c * 4 + 3];
        } else {
          let far = 0, fd = -1; // empty group: restart on the bin farthest from its center
          for (let j = 0; j < m; j++) {
            const o = j * 3, a = assign[j];
            const dd = (lab[o] - C[a * 3]) ** 2 + (lab[o + 1] - C[a * 3 + 1]) ** 2 + (lab[o + 2] - C[a * 3 + 2]) ** 2;
            if (dd * wt[j] > fd) { fd = dd * wt[j]; far = j; }
          }
          C[c * 3] = lab[far * 3]; C[c * 3 + 1] = lab[far * 3 + 1]; C[c * 3 + 2] = lab[far * 3 + 2];
          moved++;
        }
      }
      if (it > 3 && moved === 0) break;
    }

    const binLabel = new Uint8Array(NB);
    for (let j = 0; j < m; j++) binLabel[used[j]] = nearest(lab, j * 3, C, k);
    const labels = new Uint8Array(n), sums = new Float64Array(k * 4);
    for (let i = 0; i < n; i++) {
      const c = binLabel[binOf[i]];
      labels[i] = c;
      sums[c * 4] += rgba[i * 4]; sums[c * 4 + 1] += rgba[i * 4 + 1]; sums[c * 4 + 2] += rgba[i * 4 + 2]; sums[c * 4 + 3]++;
    }
    const colors = [], lightness = [];
    for (let c = 0; c < k; c++) {
      const cnt2 = Math.max(1, sums[c * 4 + 3]);
      colors.push([sums[c * 4] / cnt2, sums[c * 4 + 1] / cnt2, sums[c * 4 + 2] / cnt2].map(Math.round));
      lightness.push(C[c * 3]);
    }
    return { labels, colors, lightness };
  }

  return { run };
})();
