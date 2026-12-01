// Photo smoothing that keeps edges sharp (Kuwahara filter).
// Each pixel takes the average color of whichever of its four neighboring squares is the
// most even. Flat areas get smoothed, but edges are never blurred into in-between colors,
// so the layers don't get thin "outline" bands of a middle color.
'use strict';
const Filters = (() => {
  function kuwahara(d, W, H, r) {
    if (r < 1) return;
    const SW = W + 1, N = SW * (H + 1);
    const sR = new Float64Array(N), sG = new Float64Array(N), sB = new Float64Array(N), sQ = new Float64Array(N);
    for (let y = 0; y < H; y++) {
      let rr = 0, gg = 0, bb = 0, qq = 0;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4, R = d[i], G = d[i + 1], B = d[i + 2];
        rr += R; gg += G; bb += B; qq += R * R + G * G + B * B;
        const o = (y + 1) * SW + x + 1, u = y * SW + x + 1;
        sR[o] = sR[u] + rr; sG[o] = sG[u] + gg; sB[o] = sB[u] + bb; sQ[o] = sQ[u] + qq;
      }
    }
    const out = new Uint8ClampedArray(d.length);
    // box [x0,x1) × [y0,y1) sums
    const box = (S, x0, y0, x1, y1) => S[y1 * SW + x1] - S[y0 * SW + x1] - S[y1 * SW + x0] + S[y0 * SW + x0];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let best = Infinity, mr = 0, mg = 0, mb = 0;
        for (let q = 0; q < 4; q++) {
          const x0 = q & 1 ? x : Math.max(0, x - r), x1 = q & 1 ? Math.min(W, x + r + 1) : x + 1;
          const y0 = q & 2 ? y : Math.max(0, y - r), y1 = q & 2 ? Math.min(H, y + r + 1) : y + 1;
          const n = (x1 - x0) * (y1 - y0);
          const R = box(sR, x0, y0, x1, y1), G = box(sG, x0, y0, x1, y1), B = box(sB, x0, y0, x1, y1);
          const v = box(sQ, x0, y0, x1, y1) / n - (R * R + G * G + B * B) / (n * n);
          if (v < best) { best = v; mr = R / n; mg = G / n; mb = B / n; }
        }
        const i = (y * W + x) * 4;
        out[i] = mr; out[i + 1] = mg; out[i + 2] = mb; out[i + 3] = 255;
      }
    }
    d.set(out);
  }
  return { kuwahara };
})();
