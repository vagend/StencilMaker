// Spray zones: one stencil, several paints. Where a stencil's paint shows in clearly different
// colors (blond hair, skin, a teal background, all at the same brightness), its area is split
// into a few big zones, each sprayed its own color. Small, strongly colored details the zones
// would miss (a green mic, a red light) get their own small accent zone.
'use strict';
const Zones = (() => {
  function labToRgb([L, a, b]) {
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200, f = t => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
    const X = 0.95047 * f(fx), Y = f(fy), Z = 1.08883 * f(fz);
    const r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, bb = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;
    const s = v => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
    return [s(r), s(g), s(bb)];
  }
  const dE = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  // Near-black colors look the same on a wall even when the numbers differ: be more generous there.
  const same = (p, q, th) => dE(p, q) < th * (Math.min(p[0], q[0]) < 22 ? 2.5 : 1);

  // Box sum of `src` over a (2R+1)² window, via a summed-area table.
  function boxSum(src, W, H, R) {
    const S = new Float64Array((W + 1) * (H + 1)), out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) { row += src[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; }
    }
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1);
        out[y * W + x] = S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0];
      }
    }
    return out;
  }

  // Average color of a set of pixels, with its color strength (chroma) set back to the average
  // strength of those pixels: averaging different hues would otherwise wash the paint out.
  function zonePaint(idx, bins) {
    const { lab, pixSlot: ps } = bins;
    let L = 0, a = 0, b = 0, ch = 0;
    for (const i of idx) { const j = ps[i] * 3; L += lab[j]; a += lab[j + 1]; b += lab[j + 2]; ch += Math.hypot(lab[j + 1], lab[j + 2]); }
    const n = idx.length; L /= n; a /= n; b /= n; ch /= n;
    const c0 = Math.hypot(a, b), k = c0 > 1 ? ch / c0 : 1;
    return [L, a * k, b * k];
  }

  // Hue groups of a stencil's visible pixels: k-means on (a, b), adding groups while they help.
  function hueGroups(idx, bins, maxZ) {
    const { lab, pixSlot: ps } = bins;
    const step = Math.max(1, Math.floor(idx.length / 30000)), smp = [];
    for (let k = 0; k < idx.length; k += step) smp.push(ps[idx[k]] * 3);
    let best = null;
    for (let z = 1; z <= maxZ; z++) {
      let C = [[lab[smp[0] + 1], lab[smp[0] + 2]]];
      while (C.length < z) { // farthest-first start
        let bj = smp[0], bd = -1;
        for (const j of smp) { let d = Infinity; for (const q of C) d = Math.min(d, (lab[j + 1] - q[0]) ** 2 + (lab[j + 2] - q[1]) ** 2); if (d > bd) { bd = d; bj = j; } }
        C.push([lab[bj + 1], lab[bj + 2]]);
      }
      let err = 0;
      for (let it = 0; it < 15; it++) {
        const s = C.map(() => [0, 0, 0]); err = 0;
        for (const j of smp) {
          let b = 0, bd = Infinity;
          for (let c = 0; c < C.length; c++) { const d = (lab[j + 1] - C[c][0]) ** 2 + (lab[j + 2] - C[c][1]) ** 2; if (d < bd) { bd = d; b = c; } }
          s[b][0] += lab[j + 1]; s[b][1] += lab[j + 2]; s[b][2]++; err += Math.sqrt(bd);
        }
        C = C.map((q, c) => (s[c][2] ? [s[c][0] / s[c][2], s[c][1] / s[c][2]] : q));
      }
      err /= smp.length;
      if (best && (best.err < 5 || best.err - err < 0.2 * best.err)) break;
      best = { C, err };
    }
    return best.C;
  }
  const nearestGroup = (lab, j, C) => {
    let b = 0, bd = Infinity;
    for (let c = 0; c < C.length; c++) { const d = (lab[j + 1] - C[c][0]) ** 2 + (lab[j + 2] - C[c][1]) ** 2; if (d < bd) { bd = d; b = c; } }
    return b;
  };

  // Splits every stencil into zones. layers: [{ id, fixed (rgb or null: must-have colors keep
  // their exact paint) }]. Returns { [id]: { zone: Uint8Array|null, paints: [lab], areas: [] } }.
  function split(solid, W, H, bins, layers, o) {
    const N = W * H, R = Math.max(2, Math.round(o.radius)), out = {};
    const { lab, pixSlot: ps } = bins;
    const byId = {};
    for (let i = 0; i < N; i++) { const id = solid[i]; if (id !== 255) (byId[id] || (byId[id] = [])).push(i); }
    for (const ly of layers) {
      const idx = byId[ly.id] || [];
      if (!idx.length) continue;
      if (ly.fixed) { out[ly.id] = { zone: null, paints: [ly.fixedLab], areas: [idx.length] }; continue; }
      const C = hueGroups(idx, bins, o.maxZones);
      let zone = new Uint8Array(N);
      if (C.length > 1) {
        // Smooth the hue groups into big blobs you can mask by hand or with a simple cut mask.
        const grp = new Uint8Array(idx.length);
        for (let k = 0; k < idx.length; k++) grp[k] = nearestGroup(lab, ps[idx[k]] * 3, C);
        const D = C.map((_, c) => { const ind = new Float32Array(N); for (let k = 0; k < idx.length; k++) if (grp[k] === c) ind[idx[k]] = 1; return boxSum(ind, W, H, R); });
        for (let i = 0; i < N; i++) { let b = 0, bd = -1; for (let c = 0; c < D.length; c++) if (D[c][i] > bd) { bd = D[c][i]; b = c; } zone[i] = b; }
      }
      let groups = C.map(() => []);
      for (const i of idx) groups[zone[i]].push(i);
      let paints = groups.map(g => (g.length ? zonePaint(g, bins) : null));
      // Zones that came out nearly the same color are one zone.
      const map = paints.map((_, z) => z);
      for (let a = 0; a < paints.length; a++) for (let b = a + 1; b < paints.length; b++) {
        if (paints[a] && paints[b] && map[b] === b && same(paints[a], paints[b], o.sameDE)) map[b] = map[a];
      }
      // Renumber zones 0..n-1.
      const ids = [...new Set(map.filter((m, z) => groups[z].length))];
      const renum = map.map(m => ids.indexOf(m));
      for (let i = 0; i < N; i++) zone[i] = Math.max(0, renum[zone[i]]);
      groups = ids.map(() => []);
      for (const i of idx) groups[zone[i]].push(i);
      paints = groups.map(g => zonePaint(g, bins));
      const areas = groups.map(g => g.length);
      if (o.accents) addAccents(ly.id, solid, W, H, bins, zone, paints, areas, idx, o);
      out[ly.id] = { zone: paints.length > 1 ? zone : null, paints, areas };
    }
    return out;
  }

  // Small details whose color the zones get badly wrong (a green mic, a red light) get their own
  // accent zone, if they are big enough to cut and spray.
  function addAccents(id, solid, W, H, bins, zone, paints, areas, idx, o) {
    const N = W * H, { lab, pixSlot: ps } = bins;
    let bad = new Uint8Array(N);
    for (const i of idx) { const j = ps[i] * 3; if (dE([lab[j], lab[j + 1], lab[j + 2]], paints[zone[i]]) > o.accentDE) bad[i] = 1; }
    bad = Stencil.open(bad, W, H, o.accentClean);
    const info = Stencil.findPieces(bad, W, H);
    const found = [];
    info.areas.forEach((a, c) => { if (a >= o.accentMin && c !== info.main) found.push(c); });
    if (info.main >= 0 && info.areas[info.main] >= o.accentMin) found.push(info.main);
    const cands = [], pxOf = new Map(found.map(c => [c, []]));
    for (let i = 0; i < N; i++) if (bad[i]) { const l = pxOf.get(info.comp[i]); if (l) l.push(i); }
    for (const c of found) {
      const px = pxOf.get(c);
      if (px.length < o.accentMin) continue;
      const col = zonePaint(px, bins), around = paints[zone[px[0]]];
      const miss = dE(col, around);
      if (miss < o.accentDE) continue;
      cands.push({ px, col, score: px.length * miss });
    }
    cands.sort((a, b) => b.score - a.score);
    const acc = []; // accent zones: similar colors share one
    for (const cd of cands) {
      let g = acc.find(a => dE(a.col, cd.col) < o.sameDE);
      if (!g) { if (acc.length >= o.maxAccents) continue; g = { col: cd.col, px: [] }; acc.push(g); }
      g.px.push(...cd.px);
    }
    for (const g of acc) {
      const z = paints.length;
      if (z >= 250) break;
      const ind = new Uint8Array(N);
      for (const i of g.px) ind[i] = 1;
      const near = Stencil.dilate(ind, W, H, o.accentPad);
      let n = 0;
      for (let i = 0; i < N; i++) if (near[i] && (ind[i] || solid[i] !== id)) { zone[i] = z; } // only recolor the detail itself
      for (const i of g.px) if (zone[i] === z) n++;
      paints.push(zonePaint(g.px, bins)); areas.push(n);
    }
  }

  // Paint cans: zones of all stencils that came out (nearly) the same color share a can; with a
  // limit, the closest colors are merged until it fits. Must-have colors are never merged.
  function cans(zs, layers, limit, sameDE) {
    const items = [];
    for (const ly of layers) {
      const z = zs[ly.id];
      if (!z) continue;
      const big = z.areas.indexOf(Math.max(...z.areas));
      z.paints.forEach((p, k) => items.push({ id: ly.id, k, lab: p, area: z.areas[k], fixed: !!ly.fixed, main: k === big }));
    }
    const parent = items.map((_, i) => i), find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const color = items.map(it => ({ lab: it.lab.slice(), area: it.area, fixed: it.fixed }));
    const join = (a, b) => {
      a = find(a); b = find(b);
      if (a === b) return;
      const A = color[a], B = color[b], t = A.area + B.area || 1;
      parent[b] = a;
      A.lab = A.lab.map((v, c) => (v * A.area + B.lab[c] * B.area) / t); A.area = t;
    };
    const roots = () => [...new Set(items.map((_, i) => find(i)))];
    for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
      if (items[a].fixed || items[b].fixed) continue;
      if (items[a].main && items[b].main && items[a].id !== items[b].id) continue; // each stencil keeps its own main paint
      if (same(color[find(a)].lab, color[find(b)].lab, sameDE)) join(a, b);
    }
    while (limit && roots().length > limit) {
      const r = roots().filter(i => !color[i].fixed);
      let best = null;
      for (let a = 0; a < r.length; a++) for (let b = a + 1; b < r.length; b++) {
        const d = dE(color[r[a]].lab, color[r[b]].lab);
        if (!best || d < best.d) best = { a: r[a], b: r[b], d };
      }
      if (!best) break;
      join(best.a, best.b);
    }
    const list = roots().map(r => ({ root: r, lab: color[r].lab, rgb: labToRgb(color[r].lab), area: color[r].area }));
    const canOf = items.map((_, i) => list.findIndex(c => c.root === find(i)));
    return { list, item: (id, k) => canOf[items.findIndex(it => it.id === id && it.k === k)] };
  }

  return { split, cans, labToRgb, boxSum };
})();
