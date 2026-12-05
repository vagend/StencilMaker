// Stencil Maker: photo -> color layers -> cuttable stencil sheets (SVG) for Cricut.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const IN = 25.4;
  // Usable cut area of Cricut Maker / Explore mats (a bit smaller than the mat itself).
  const MATS = {
    '12x12': { w: 11.5 * IN, h: 11.5 * IN, name: '12 × 12 in mat' },
    '12x24': { w: 11.5 * IN, h: 23.5 * IN, name: '12 × 24 in mat' },
    // Cricut Maker 3 / Explore 3 cut "Smart" materials straight off the roll, up to 12 ft.
    roll: { w: 11.5 * IN, h: 140 * IN, name: 'roll (no mat)' },
  };
  const SHEET = [154, 162, 174], OPEN = [255, 255, 255], ISLAND = [255, 45, 85], BRIDGE = [240, 160, 32];

  const S = {
    img: null, imgId: 0, crop: null,
    view: { type: 'photo' },
    palette: [], // in paint order: { id, rgb, hex, origRgb, skip, pinned, actions: [] }
    pins: [],    // must-have colors: { u, v } spot in the photo (0..1), rgb filled in when sampled
    tool: 'crop', // Photo tab tool: crop | mark | erase | color
    mark: null,  // canvas (photo display size): painted "important" areas
    markVersion: 0,
    areaVersion: 0, // bumps when a must-have color's area is painted
    areaPin: 0,  // which must-have color the Color area tool paints for
  };
  let outside = null; // working pixels the photo doesn't cover (bare canvas), or null
  let imp = null; // important areas in working pixels (1 = important), or null if none
  let G = null, prep = null, bins = null, quant = null, V = null, solid = null, layers = [];
  const keys = {};

  // ---------- helpers ----------
  const hex = rgb => '#' + rgb.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  const rgbOf = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const toMM = (v, u) => (u === 'in' ? v * IN : v * 10);
  const fmtLen = (mm, u) => (u === 'in' ? (mm / IN).toFixed(2) + ' in' : (mm / 10).toFixed(1) + ' cm');
  const setStatus = t => { $('status').textContent = t; };

  function ctl() {
    return {
      brightness: +$('brightness').value, contrast: +$('contrast').value,
      saturation: +$('saturation').value, smoothing: +$('smoothing').value,
      width: Math.max(0.5, +$('width').value || 1), units: $('units').value,
      height: Math.max(0.5, +$('height').value || 1),
      mat: $('mat').value, margin: Math.max(0.1, +$('margin').value || 1),
      nColors: $('nColors').value, accuracy: +$('accuracy').value, colorStyle: $('colorStyle').value,
      shading: $('shading').value, dotSpacing: +$('dotSpacing').value,
      layerMode: $('layerMode').value,
      canvasColor: $('canvasColor').value,
      minDetail: +$('minDetail').value, bridgeWidth: +$('bridgeWidth').value,
      bridgeMode: $('bridgeMode').value, extraBridges: $('extraBridges').checked,
      smoothCurves: +$('smoothCurves').value,
      get cropShape() { return String(this.height / this.width); }, // picture shape: height / width
    };
  }

  // ---------- geometry & sheets ----------
  function geometry(c) {
    const cr = S.crop;
    const wMM = Math.max(20, toMM(c.width, c.units)), hMM = wMM * (+c.cropShape);
    const ppm = clamp(2000 / Math.max(wMM, hMM), 1.5, 8); // working pixels per mm
    const W = Math.max(16, Math.round(wMM * ppm)), H = Math.max(16, Math.round(hMM * ppm));
    const marginMM = Math.max(5, toMM(c.margin, c.units)), mp = Math.round(marginMM * ppm);
    // Each layer is one big stencil (picture + border all round). If it's bigger than the
    // mat, it is cut into equal pieces that butt edge to edge and tape together.
    const mat = MATS[c.mat], sheetW = wMM + 2 * marginMM, sheetH = hMM + 2 * marginMM;
    let best = null;
    for (const [mw, mh] of [[mat.w, mat.h], [mat.h, mat.w]]) {
      const cols = Math.ceil(sheetW / mw - 1e-9), rows = Math.ceil(sheetH / mh - 1e-9);
      if (!best || cols * rows < best.cols * best.rows) best = { cols, rows };
    }
    const badMargin = false;
    const SWt = W + 2 * mp, SHt = H + 2 * mp, tiles = [];
    for (let r = 0; r < best.rows; r++) {
      for (let k = 0; k < best.cols; k++) {
        const sx0 = Math.round(k * SWt / best.cols), sx1 = Math.round((k + 1) * SWt / best.cols);
        const sy0 = Math.round(r * SHt / best.rows), sy1 = Math.round((r + 1) * SHt / best.rows);
        const x0 = clamp(sx0 - mp, 0, W), x1 = clamp(sx1 - mp, 0, W), y0 = clamp(sy0 - mp, 0, H), y1 = clamp(sy1 - mp, 0, H);
        // ox, oy: where the picture part starts inside this piece
        tiles.push({ r, c: k, sx0, sx1, sy0, sy1, x0, x1, y0, y1, ox: x0 + mp - sx0, oy: y0 + mp - sy0 });
      }
    }
    const joinX = [], joinY = [];
    for (let k = 1; k < best.cols; k++) joinX.push(Math.round(k * SWt / best.cols));
    for (let r = 1; r < best.rows; r++) joinY.push(Math.round(r * SHt / best.rows));
    return { joinX, joinY, wMM, hMM, ppm, W, H, marginMM, mp, SWt, SHt, cols: best.cols, rows: best.rows, tiles, badMargin, mat,
      pieceW: sheetW / best.cols, pieceH: sheetH / best.rows };
  }

  // ---------- photo -> working image ----------
  function prepare(c) {
    const cv = document.createElement('canvas');
    cv.width = G.W; cv.height = G.H;
    const x = cv.getContext('2d', { willReadFrequently: true });
    x.fillStyle = c.canvasColor; x.fillRect(0, 0, G.W, G.H);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    const cr = S.crop;
    const pr = photoInWork(cr);
    x.drawImage(S.img, pr.x, pr.y, pr.w, pr.h);
    outside = null;
    if (pr.x > 0.5 || pr.y > 0.5 || pr.x + pr.w < G.W - 0.5 || pr.y + pr.h < G.H - 0.5) {
      outside = new Uint8Array(G.W * G.H);
      const x0 = Math.round(pr.x), x1 = Math.round(pr.x + pr.w), y0 = Math.round(pr.y), y1 = Math.round(pr.y + pr.h);
      for (let y = 0; y < G.H; y++) for (let xx = 0; xx < G.W; xx++) if (xx < x0 || xx >= x1 || y < y0 || y >= y1) outside[y * G.W + xx] = 1;
    }
    const d = x.getImageData(0, 0, G.W, G.H).data;
    const C = c.contrast * 1.28, cf = (259 * (C + 255)) / (255 * (259 - C)), B = c.brightness * 1.28, sat = c.saturation / 100;
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * sat; g = gray + (g - gray) * sat; b = gray + (b - gray) * sat;
      d[i] = cf * (r - 128) + 128 + B; d[i + 1] = cf * (g - 128) + 128 + B; d[i + 2] = cf * (b - 128) + 128 + B;
    }
    const rad = Math.round(c.smoothing * 0.35 * G.ppm);
    if (rad > 0) {
      // Important areas get half the smoothing, so they keep more detail.
      const fine = imp ? new Uint8ClampedArray(d) : null;
      Filters.kuwahara(d, G.W, G.H, rad);
      if (fine) {
        Filters.kuwahara(fine, G.W, G.H, Math.floor(rad / 2));
        for (let i = 0; i < imp.length; i++) if (imp[i]) { d[i * 4] = fine[i * 4]; d[i * 4 + 1] = fine[i * 4 + 1]; d[i * 4 + 2] = fine[i * 4 + 2]; }
      }
    }
    return d;
  }

  // Where the whole photo lands in working pixels (it can stick out past the canvas).
  function photoInWork(cr) {
    const kx = G.W / cr.w, ky = G.H / cr.h;
    return { x: -cr.x * kx, y: -cr.y * ky, w: S.img.naturalWidth * kx, h: S.img.naturalHeight * ky };
  }

  // Important areas (painted on the Photo tab) in working pixels, or null if none.
  function importantMask() {
    if (!S.mark || !S.markVersion) return null;
    return paintedMask(S.mark);
  }
  // A painted overlay canvas (photo display size) as a 0/1 mask in working pixels, or null if empty.
  function paintedMask(src) {
    const cr = S.crop;
    const pr = photoInWork(cr);
    const cv = document.createElement('canvas');
    cv.width = G.W; cv.height = G.H;
    const x = cv.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, pr.x, pr.y, pr.w, pr.h);
    const a = x.getImageData(0, 0, G.W, G.H).data, m = new Uint8Array(G.W * G.H);
    let any = 0;
    for (let i = 0; i < m.length; i++) if (a[i * 4 + 3] > 64) { m[i] = 1; any++; }
    return any ? m : null;
  }

  // ---------- colors ----------
  // Must-have colors: the photo's color around each picked spot (after the photo settings).
  function pinColors() {
    const cr = S.crop;
    const out = [], rad = Math.max(2, Math.round(G.ppm));
    for (const pin of S.pins) {
      const sx = pin.u * S.img.naturalWidth, sy = pin.v * S.img.naturalHeight;
      pin.rgb = null; pin.slot = -1;
      if (sx < cr.x || sy < cr.y || sx >= cr.x + cr.w || sy >= cr.y + cr.h) continue;
      const wx = Math.floor((sx - cr.x) / cr.w * G.W), wy = Math.floor((sy - cr.y) / cr.h * G.H);
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = Math.max(0, wy - rad); y <= Math.min(G.H - 1, wy + rad); y++) {
        for (let x = Math.max(0, wx - rad); x <= Math.min(G.W - 1, wx + rad); x++) {
          const i = (y * G.W + x) * 4;
          sum[0] += prep[i]; sum[1] += prep[i + 1]; sum[2] += prep[i + 2]; n++;
        }
      }
      pin.rgb = sum.map(v => Math.round(v / n));
      pin.slot = out.length;
      out.push(pin.rgb);
    }
    return out;
  }

  // Must-have colors with a painted area are only used inside it. Pixels outside that ended
  // up with that paint (alone or in a dot mix) get the best look that doesn't use it.
  let areaMasks = null; // [{ id: palette id, m: mask }] for must-have colors that have an area
  function pinAreaMasks(q) {
    const pinIds = [];
    q.pinned.forEach((f, id) => { if (f) pinIds.push(id); });
    const out = [];
    for (const pin of S.pins) {
      if (!pin.area || !pin.areaUsed || pin.slot < 0 || pinIds[pin.slot] === undefined) continue;
      const m = paintedMask(pin.area);
      if (m) out.push({ id: pinIds[pin.slot], m });
    }
    return out.length ? out : null;
  }
  function restrictPins(labels, list, q, c, masks) {
    if (!masks) return;
    const hw = c.colorStyle === 'value' ? 0.35 : 1, pen = penalties(list);
    const labs = list.map(v => v.lab || Quant.rgbToLab(q.colors[v.a]));
    const uses = masks.map(({ id }) => list.map(v => v.a === id || v.b === id));
    for (let i = 0; i < labels.length; i++) {
      let banned = 0;
      masks.forEach((mk, k) => { if (!mk.m[i] && uses[k][labels[i]]) banned = 1; });
      if (!banned) continue;
      const j = bins.pixSlot[i], L = bins.lab[j * 3], A = bins.lab[j * 3 + 1], B = bins.lab[j * 3 + 2];
      let best = -1, bs = Infinity;
      for (let v = 0; v < list.length; v++) {
        let ok = true;
        for (let k = 0; k < masks.length; k++) if (!masks[k].m[i] && uses[k][v]) { ok = false; break; }
        if (!ok) continue;
        const dl = (L - labs[v][0]) * 1.3, da = A - labs[v][1], db = B - labs[v][2];
        const sc = Math.sqrt(dl * dl + hw * hw * (da * da + db * db)) + pen[v];
        if (sc < bs) { bs = sc; best = v; }
      }
      if (best >= 0) labels[i] = best;
    }
  }

  // Dot sizes that can actually be cut: every dot at least the smallest detail across, and
  // every gap between dots too. Returns the dot coverage levels (fraction of area) to use.
  function dotLevels(c) {
    if (c.shading !== 'dots') return [];
    const P = c.dotSpacing, m = c.minDetail * 1.3;
    const rMin = m / 2, rMax = (P - m) / 2;
    const tMin = Math.PI * rMin * rMin / (P * P), tMax = Math.PI * rMax * rMax / (P * P);
    const lo = Math.max(tMin * 1.25, 0.05);
    if (tMax < lo * 1.6) return [];
    return [lo, lo + (tMax - lo) / 3, lo + (tMax - lo) * 2 / 3, tMax].map(t => Math.round(t * 1000) / 1000);
  }

  // Every look a region can have: one solid paint, or a paint (or bare canvas) with dots of a
  // paint that is sprayed later. Dots are always holes in the later stencil, so they never
  // make loose pieces.
  function virtualColors(c, levels, palette, visible) {
    const order = palette.filter(p => !p.skip);
    const list = palette.map(p => ({ a: p.id, b: -1, t: 0, lab: Quant.rgbToLab(visible(p)) }));
    for (const pa of palette) {
      const ra = pa.skip ? -1 : order.indexOf(pa), A = Quant.rgbToLin(visible(pa));
      for (const pb of order) {
        if (order.indexOf(pb) <= ra) continue;
        const B = Quant.rgbToLin(pb.rgb);
        for (const t of levels) {
          if (list.length >= 255) break;
          const la = Quant.rgbToLab(visible(pa)), lb = Quant.rgbToLab(pb.rgb);
          const hueJump = Math.hypot(la[1] - lb[1], la[2] - lb[2]);
          list.push({
            a: pa.id, b: pb.id, t, pen: DOT_HUE_PENALTY * t * hueJump + DOT_BASE_PENALTY,
            lab: Quant.linToLab(A[0] * (1 - t) + B[0] * t, A[1] * (1 - t) + B[1] * t, A[2] * (1 - t) + B[2] * t),
          });
        }
      }
    }
    return list;
  }

  const DOT_HUE_PENALTY = 0.6, DOT_BASE_PENALTY = 1.5; // in ΔE; see virtualColors
  const penalties = list => Float32Array.from(list, v => v.pen || 0);
  const ACCURACY = [15, 12, 10, 8, 6.5];
  const IMPORTANT_WEIGHT = 8; // an important pixel counts like 8 ordinary ones when picking colors // average color difference (ΔE) allowed, rough → very high

  // Picks the paint colors. With "Auto" it tries 2, 3, 4… layers and keeps the first count
  // that matches the photo well enough (counting what dot shading adds).
  const VALUE_ACCURACY = [7, 5.5, 4.2, 3.3, 2.6]; // average brightness difference allowed (realistic style)
  function chooseColors(c, pins) {
    if (c.colorStyle === 'value') {
      // Realistic: brightness steps, plus a layer for each must-have color.
      if (c.nColors !== 'auto') return Quant.valueBandsPinned(bins, Math.max(+c.nColors, pins.length + 1), pins);
      S.autoTrace = [];
      let q = null, prev = null;
      for (let k = Math.max(2, pins.length + 2); k <= Math.max(10, pins.length + 2); k++) {
        q = Quant.valueBandsPinned(bins, k, pins);
        S.autoTrace.push([k, +q.error.toFixed(2)]);
        if (q.error <= VALUE_ACCURACY[c.accuracy - 1]) break;
        if (prev && prev.error - q.error < 0.04 * prev.error) { q = prev; break; }
        prev = q;
      }
      return q;
    }
    if (c.nColors !== 'auto') return Quant.cluster(bins, Math.max(+c.nColors, pins.length), pins);
    const levels = dotLevels(c), target = ACCURACY[c.accuracy - 1];
    S.autoTrace = [];
    let q = null, prev = null;
    for (let k = Math.max(2, pins.length); k <= 10; k++) {
      q = Quant.cluster(bins, k, pins);
      q.score = q.error;
      if (levels.length) {
        const pal = q.colors.map((rgb, id) => ({ id, rgb, L: q.lightness[id], skip: false })).sort((a, b) => b.L - a.L);
        const vl = virtualColors(c, levels, pal, p => p.rgb);
        q.score = Quant.assign(bins, vl.map(v => v.lab), penalties(vl)).error;
      }
      S.autoTrace.push([k, +q.score.toFixed(2)]);
      if (q.score <= target) break;
      // One more layer that improves the match by less than 4% isn't worth cutting and spraying.
      if (prev && prev.score - q.score < 0.04 * prev.score) { q = prev; break; }
      prev = q;
    }
    return q;
  }

  // Final paint color of every pixel: the region's base paint, or the dot paint where a dot
  // of the dot grid (rotated 45°, like print) falls.
  function renderDots(L, list, spacingPx) {
    const { W, H } = G, out = new Uint8Array(W * H), k = Math.SQRT1_2 / spacingPx;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x, v = list[L[i]];
        if (v.b < 0) { out[i] = v.a; continue; }
        const u = (x + y + 1) * k, w = (x - y) * k;
        const fu = u - Math.floor(u) - 0.5, fw = w - Math.floor(w) - 0.5;
        out[i] = fu * fu + fw * fw < v.t / Math.PI ? v.b : v.a;
      }
    }
    return out;
  }

  // New color groups after re-matching: keep the user's color choices, skips and fixes
  // for groups that are (nearly) the same color as before.
  function updatePalette(q) {
    const old = S.palette.slice(), used = new Set();
    const fresh = q.colors.map((rgb, id) => ({ id, rgb: rgb.slice(), hex: hex(rgb), origRgb: rgb, L: q.lightness[id], pinned: q.pinned[id], skip: false, actions: [] }));
    let allMatched = old.length === fresh.length;
    for (const p of fresh) {
      let best = null, bd = 45;
      for (const o of old) {
        if (used.has(o)) continue;
        const d = Math.hypot(o.origRgb[0] - p.origRgb[0], o.origRgb[1] - p.origRgb[1], o.origRgb[2] - p.origRgb[2]);
        if (d < bd) { bd = d; best = o; }
      }
      if (best) {
        used.add(best);
        if (best.hex !== hex(best.origRgb)) { p.hex = best.hex; p.rgb = best.rgb; }
        p.skip = best.skip; p.actions = best.actions; p.prevOrder = old.indexOf(best);
      } else allMatched = false;
    }
    if (allMatched) fresh.sort((a, b) => a.prevOrder - b.prevOrder);
    else fresh.sort((a, b) => b.L - a.L); // lightest first
    if (S.view.type === 'layer') {
      const o = old.find(p => p.id === S.view.id);
      const n = o && fresh.find(p => p.actions === o.actions);
      S.view = n ? { type: 'layer', id: n.id } : { type: 'preview' };
    }
    S.palette = fresh;
  }

  // Removes speckle. Dot-shaded areas must be big enough to hold a real patch of dots
  // (about 2 × 2 dots); smaller ones join their neighbor, so shading looks smooth, not scattered.
  function cleanLabels(L0, minPx, list, spacingPx) {
    const K = list.length, r = minPx >= 5 ? 2 : 1;
    const L = Stencil.modeFilter(L0, G.W, G.H, r, K);
    if (imp) for (let i = 0; i < L.length; i++) if (imp[i]) L[i] = L0[i]; // no speckle filter on important areas
    const solidMin = Math.max(4, Math.round(minPx * minPx * 1.5)), dotMin = Math.round((2 * spacingPx) ** 2);
    const minArea = Int32Array.from(list, v => (v.b < 0 ? solidMin : Math.max(solidMin, dotMin)));
    Stencil.mergeSmall(L, G.W, G.H, minArea, K, imp);
    Stencil.mergeSmall(L, G.W, G.H, minArea, K, imp);
    return L;
  }

  // ---------- layers ----------
  function buildLayers(c) {
    const { W, H } = G, N = W * H, K = S.palette.length;
    const order = S.palette.filter(p => !p.skip);
    const rank = new Int16Array(K).fill(-1);
    order.forEach((p, i) => { rank[p.id] = i; });
    const minPx = c.minDetail * G.ppm, bridgePx = Math.max(1.5, c.bridgeWidth * G.ppm);
    return order.map((p, k) => {
      let m = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        const rk = rank[solid[i]];
        m[i] = c.layerMode === 'stacked' ? (rk >= k ? 1 : 0) : (rk === k ? 1 : 0);
      }
      m = Stencil.open(m, W, H, minPx / 2);
      m = Stencil.close(m, W, H, minPx / 2);
      for (const a of p.actions) {
        if (a.type === 'bridge') Stencil.thickLine(m, W, H, a.x1 * W, a.y1 * H, a.x2 * W, a.y2 * H, bridgePx / 2, 0, null);
      }
      let cover = null;
      if (c.layerMode === 'stacked' && k < order.length - 1) {
        cover = new Uint8Array(N);
        for (let i = 0; i < N; i++) cover[i] = rank[solid[i]] > k ? 1 : 0;
      }
      const ly = { p, index: k, open: new Uint8Array(N), islands: new Uint8Array(N), bridges: new Uint8Array(N), sheets: [], loose: 0, bridgeCount: 0 };
      for (const t of G.tiles) {
        const sh = buildSheet(m, t, p, c, bridgePx, minPx, cover);
        ly.sheets.push(sh);
        ly.loose += sh.loose; ly.bridgeCount += sh.bridgeCount; ly.pieces = (ly.pieces || 0) + sh.pieces;
        const tw = t.x1 - t.x0, th = t.y1 - t.y0;
        for (let y = 0; y < th; y++) {
          for (let x = 0; x < tw; x++) {
            const si = (y + t.oy) * sh.SW + x + t.ox, gi = (t.y0 + y) * W + t.x0 + x;
            ly.open[gi] = sh.s[si]; ly.islands[gi] = sh.islandMask[si]; ly.bridges[gi] = sh.bridgeMask[si];
          }
        }
      }
      return ly;
    });
  }

  function buildSheet(m, t, p, c, bridgePx, minPx, cover) {
    const tw = t.x1 - t.x0, th = t.y1 - t.y0, SW = t.sx1 - t.sx0, SH = t.sy1 - t.sy0, { ox, oy } = t;
    const s = new Uint8Array(SW * SH);
    for (let y = 0; y < th; y++) s.set(m.subarray((t.y0 + y) * G.W + t.x0, (t.y0 + y) * G.W + t.x1), (y + oy) * SW + ox);
    addRegMarks(s, SW, SH, t, minPx);
    addJoinMarks(s, SW, SH, t);
    let cov = null;
    if (cover) {
      cov = new Uint8Array(SW * SH);
      for (let y = 0; y < th; y++) cov.set(cover.subarray((t.y0 + y) * G.W + t.x0, (t.y0 + y) * G.W + t.x1), (y + oy) * SW + ox);
    }

    const info = Stencil.findPieces(s, SW, SH);
    const drop = new Set();
    for (const a of p.actions) {
      if (a.type !== 'drop') continue;
      const gx = Math.floor(a.x * G.W), gy = Math.floor(a.y * G.H);
      if (gx < t.x0 || gx >= t.x1 || gy < t.y0 || gy >= t.y1) continue;
      const cid = info.comp[(gy - t.y0 + oy) * SW + gx - t.x0 + ox];
      if (cid >= 0 && cid !== info.main) drop.add(cid);
    }
    const minArea = minPx * minPx;
    Stencil.dropPieces(s, info, id => drop.has(id) || info.areas[id] < minArea);

    const islandMask = new Uint8Array(SW * SH), bridgeMask = new Uint8Array(SW * SH);
    const ids = new Set();
    for (let i = 0; i < s.length; i++) {
      const cid = info.comp[i];
      if (cid >= 0 && cid !== info.main) { islandMask[i] = 1; ids.add(cid); }
    }
    let bridgeCount = 0;
    if (c.bridgeMode === 'auto') bridgeCount = Stencil.autoBridge(s, SW, SH, info, bridgePx / 2, c.extraBridges, 25 * G.ppm, bridgeMask, cov);
    return { s, SW, SH, t, islandMask, bridgeMask, loose: c.bridgeMode === 'assist' ? ids.size : 0, pieces: ids.size, bridgeCount };
  }

  // "+" shaped registration holes in the border, outside the four corners of the picture.
  // Same spot on every layer: spray or pencil through them on layer 1, line the others up.
  // When a layer is cut in pieces, each mark is on the piece that holds that corner.
  // Diamond notches in the border, centered on each join between pieces. Each piece gets
  // half a diamond, so the pieces line up when the halves make a whole diamond.
  function addJoinMarks(s, SW, SH, t) {
    const mp = G.mp, a = Math.min(mp * 0.3, 5 * G.ppm), marks = [];
    for (const x of G.joinX) marks.push([x, mp / 2], [x, G.SHt - mp / 2]);
    for (const y of G.joinY) marks.push([mp / 2, y], [G.SWt - mp / 2, y]);
    for (const [gx, gy] of marks) {
      const cx = gx - t.sx0, cy = gy - t.sy0;
      for (let y = Math.max(0, Math.floor(cy - a)); y <= Math.min(SH - 1, Math.ceil(cy + a)); y++) {
        for (let x = Math.max(0, Math.floor(cx - a)); x <= Math.min(SW - 1, Math.ceil(cx + a)); x++) {
          if (Math.abs(x + 0.5 - cx) + Math.abs(y + 0.5 - cy) <= a) s[y * SW + x] = 1;
        }
      }
    }
  }

  function addRegMarks(s, SW, SH, t, minPx) {
    const mp = G.mp, arm = Math.min(mp * 0.3, 6 * G.ppm), hw = Math.max(0.6 * G.ppm, minPx / 2, 1);
    for (const gx of [mp / 2, G.SWt - mp / 2]) {
      for (const gy of [mp / 2, G.SHt - mp / 2]) {
        const cx = gx - t.sx0, cy = gy - t.sy0;
        for (let y = Math.max(0, Math.floor(cy - arm)); y <= Math.min(SH - 1, Math.ceil(cy + arm)); y++) {
          for (let x = Math.max(0, Math.floor(cx - arm)); x <= Math.min(SW - 1, Math.ceil(cx + arm)); x++) {
            const dx = Math.abs(x + 0.5 - cx), dy = Math.abs(y + 0.5 - cy);
            if ((dx <= arm && dy <= hw) || (dx <= hw && dy <= arm)) s[y * SW + x] = 1;
          }
        }
      }
    }
  }


  // ---------- run ----------
  let timer = null;
  function schedule(delay = 200) {
    if (!S.img) return;
    clearTimeout(timer);
    setStatus('Working…');
    timer = setTimeout(run, delay);
  }
  function run() {
    if (!S.img) return;
    const t0 = performance.now();
    try {
      const c = ctl();
      G = geometry(c);
      const kPrep = JSON.stringify([S.imgId, S.crop, G.W, G.H, c.brightness, c.contrast, c.saturation, c.smoothing, S.markVersion]);
      if (kPrep !== keys.prep) {
        imp = importantMask();
        prep = prepare(c);
        bins = Quant.makeBins(prep, G.W * G.H, imp, IMPORTANT_WEIGHT, outside);
        keys.prep = kPrep; keys.quant = null;
      }
      const pins = pinColors(), levels = dotLevels(c);
      const kQuant = JSON.stringify([kPrep, c.nColors, c.colorStyle, pins, c.nColors === 'auto' ? [c.accuracy, levels] : 0]);
      if (kQuant !== keys.quant) { quant = chooseColors(c, pins); updatePalette(quant); keys.quant = kQuant; keys.assign = null; }
      const kAssign = JSON.stringify([kQuant, levels, levels.length ? [S.palette.map(p => [p.id, p.skip, p.rgb]), c.canvasColor] : 0, S.areaVersion, S.pins.map(p => !!p.areaUsed)]);
      if (kAssign !== keys.assign) {
        if (levels.length) {
          const canvasRgb = rgbOf(c.canvasColor);
          V = virtualColors(c, levels, S.palette, p => (p.skip ? canvasRgb : p.rgb));
          // Realistic style: match brightness first, hue only a little.
          V.labels = Quant.toPixels(bins, Quant.assign(bins, V.map(v => v.lab), penalties(V), c.colorStyle === 'value' ? 0.35 : 1).binLabel);
        } else {
          V = quant.colors.map((_, id) => ({ a: id, b: -1, t: 0 }));
          V.labels = Quant.toPixels(bins, quant.binLabel);
        }
        areaMasks = pinAreaMasks(quant);
        restrictPins(V.labels, V, quant, c, areaMasks);
        keys.assign = kAssign; keys.clean = null;
      }
      const kClean = JSON.stringify([kAssign, c.minDetail, c.dotSpacing]);
      if (kClean !== keys.clean) {
        const cl = cleanLabels(V.labels, c.minDetail * G.ppm, V, c.dotSpacing * G.ppm);
        solid = renderDots(cl, V, c.dotSpacing * G.ppm);
        if (outside) for (let i = 0; i < solid.length; i++) if (outside[i]) solid[i] = 255; // no paint where there's no photo
        keys.clean = kClean;
      }
      layers = buildLayers(c);
      $('exportZip').disabled = layers.length === 0; $('saveProject').disabled = false;
      render();
      const loose = layers.reduce((n, l) => n + l.loose, 0);
      const sheets = G.tiles.length;
      let msg = `${layers.length} stencil${layers.length === 1 ? '' : 's'}`;
      if (c.nColors === 'auto') msg += ` (auto)`;
      if (c.shading === 'dots' && !levels.length) msg += ' · dots off: spacing too small for the smallest detail';
      if (sheets > 1) msg += ` × ${sheets} sheets each`;
      if (loose) msg += ` · ${loose} loose piece${loose === 1 ? '' : 's'} to fix (red)`;
      msg += ` · ${Math.round(performance.now() - t0)} ms`;
      setStatus(msg);
      autosave();
    } catch (e) {
      console.error(e);
      setStatus('Something went wrong: ' + e.message);
    }
  }

  // ---------- drawing ----------
  const canvas = $('canvas'), ctx = canvas.getContext('2d');
  let base = null; // ImageData of the current view, for redrawing under drag lines

  function render() {
    updateSideInfo();
    renderLayerList();
    renderTabs();
    if (!S.img) return;
    $('drop').hidden = true; canvas.hidden = false;
    const v = S.view;
    if (v.type === 'layer' && !layers.find(l => l.p.id === v.id)) S.view = { type: 'preview' };
    if (S.view.type === 'photo') drawPhoto();
    else if (S.view.type === 'preview') drawPreview();
    else if (S.view.type === 'steps') drawSteps();
    else if (S.view.type === 'compare') drawCompare();
    else drawLayer(layers.find(l => l.p.id === S.view.id));
    updateViewBar(); // first: the bar's height decides how much room the picture has
    fitCanvas();
  }

  function fitCanvas() {
    const st = $('stage'), pad = 24;
    const sc = Math.min((st.clientWidth - pad) / canvas.width, (st.clientHeight - pad) / canvas.height, 4);
    canvas.style.width = Math.max(50, canvas.width * sc) + 'px';
    canvas.style.height = Math.max(50, canvas.height * sc) + 'px';
  }

  function setSize(w, h) { if (canvas.width !== w) canvas.width = w; if (canvas.height !== h) canvas.height = h; }

  // ---------- Photo tab: the canvas with the photo placed on it ----------
  // S.crop is the part of the photo (in photo pixels) that lands on the canvas. It can reach
  // past the photo's edges: then the photo is smaller than the canvas and the rest stays bare.
  const fillCrop = ratio => shapeCrop(ratio);
  function fitCrop(ratio) { // whole photo visible, centered, bare canvas around it
    const iw = S.img.naturalWidth, ih = S.img.naturalHeight;
    let w = iw, h = iw * ratio;
    if (h < ih) { h = ih; w = ih / ratio; }
    return { x: (iw - w) / 2, y: (ih - h) / 2, w, h };
  }
  // Keeps the photo a sensible size and at least partly on the canvas.
  function limitCrop(cr) {
    const ratio = +ctl().cropShape, iw = S.img.naturalWidth, ih = S.img.naturalHeight;
    const lo = Math.max(20, fillCrop(ratio).w / 10), hi = fitCrop(ratio).w * 6;
    const w = clamp(cr.w, lo, hi), h = w * ratio, cx = cr.x + cr.w / 2, cy = cr.y + cr.h / 2;
    const mx = 0.1 * Math.min(w, iw), my = 0.1 * Math.min(h, ih);
    return { x: clamp(cx - w / 2, mx - w, iw - mx), y: clamp(cy - h / 2, my - h, ih - my), w, h };
  }
  function photoLayout(cr = S.crop) {
    const ratio = +ctl().cropShape, cw = ratio <= 1 ? 1000 : 1000 / ratio, ch = cw * ratio, pad = 200, k = cw / cr.w;
    return { cw, ch, pad, k, W: Math.round(cw + 2 * pad), H: Math.round(ch + 2 * pad),
      photo: { x: pad - cr.x * k, y: pad - cr.y * k, w: S.img.naturalWidth * k, h: S.img.naturalHeight * k } };
  }
  // The crop that puts the photo at display rectangle (px, py, width pw).
  function cropFromPhoto(L, px, py, pw) {
    const k = pw / S.img.naturalWidth;
    return { x: (L.pad - px) / k, y: (L.pad - py) / k, w: L.cw / k, h: L.ch / k };
  }
  const photoCorners = ph => [[ph.x, ph.y], [ph.x + ph.w, ph.y], [ph.x, ph.y + ph.h], [ph.x + ph.w, ph.y + ph.h]];

  function drawPhoto(tmpCrop) {
    const L = photoLayout(tmpCrop || S.crop), ph = L.photo, c = ctl();
    S.photoLayout = L;
    setSize(L.W, L.H);
    ctx.save();
    ctx.fillStyle = '#7d828b'; ctx.fillRect(0, 0, L.W, L.H);
    ctx.fillStyle = c.canvasColor; ctx.fillRect(L.pad, L.pad, L.cw, L.ch);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(S.img, ph.x, ph.y, ph.w, ph.h);
    if (S.mark && S.markVersion && S.tool !== 'area') { ctx.globalAlpha = 0.45; ctx.drawImage(S.mark, ph.x, ph.y, ph.w, ph.h); ctx.globalAlpha = 1; }
    if (S.tool === 'area') S.pins.forEach((pin, i) => { if (pin.area && pin.areaUsed) drawArea(pin, ph, i === S.areaPin); });
    // Dim what falls off the canvas.
    ctx.fillStyle = 'rgba(30,32,36,.62)';
    ctx.beginPath(); ctx.rect(0, 0, L.W, L.H); ctx.rect(L.pad, L.pad, L.cw, L.ch); ctx.fill('evenodd');
    const lw = Math.max(1, cssToCanvas() * 1.5);
    ctx.lineWidth = lw * 2; ctx.strokeStyle = '#fff'; ctx.strokeRect(L.pad, L.pad, L.cw, L.ch);
    ctx.fillStyle = '#fff'; ctx.font = `${Math.round(13 * cssToCanvas())}px system-ui`; ctx.textBaseline = 'bottom';
    ctx.fillText(`Your canvas: ${fmtLen(toMM(c.width, c.units), c.units)} × ${fmtLen(toMM(c.height, c.units), c.units)}`, L.pad, L.pad - 6 * cssToCanvas());
    if (S.tool === 'crop') {
      ctx.setLineDash([8 * lw, 6 * lw]); ctx.lineWidth = lw; ctx.strokeStyle = '#ffd23f';
      ctx.strokeRect(ph.x, ph.y, ph.w, ph.h); ctx.setLineDash([]);
      const hs = handleSize();
      ctx.fillStyle = '#ffd23f'; ctx.strokeStyle = '#000'; ctx.lineWidth = hs / 6;
      for (const [hx, hy] of photoCorners(ph)) { ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs); ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs); }
    }
    ctx.restore();
    drawPins(ph);
    if (!tmpCrop) syncPhotoSize();
  }
  // A must-have color's area: stripes in its color and white, so it shows on any photo.
  function drawArea(pin, ph, current) {
    const t = document.createElement('canvas'); t.width = pin.area.width; t.height = pin.area.height;
    const x = t.getContext('2d'), st = document.createElement('canvas'); st.width = st.height = 16;
    const sx = st.getContext('2d');
    sx.fillStyle = '#fff'; sx.fillRect(0, 0, 16, 16);
    sx.strokeStyle = pin.rgb ? hex(pin.rgb) : '#888'; sx.lineWidth = 6;
    sx.beginPath(); sx.moveTo(-4, 20); sx.lineTo(20, -4); sx.moveTo(-4, 4); sx.lineTo(4, -4); sx.moveTo(12, 20); sx.lineTo(20, 12); sx.stroke();
    x.fillStyle = x.createPattern(st, 'repeat'); x.fillRect(0, 0, t.width, t.height);
    x.globalCompositeOperation = 'destination-in'; x.drawImage(pin.area, 0, 0);
    ctx.globalAlpha = current ? 0.7 : 0.3; ctx.drawImage(t, ph.x, ph.y, ph.w, ph.h); ctx.globalAlpha = 1;
  }
  // Photo tab size readout and slider (100% = the photo just covers the canvas).
  function syncPhotoSize(cr = S.crop) {
    if (!S.img) return;
    const c = ctl(), pct = fillCrop(+c.cropShape).w / cr.w * 100;
    $('photoSize').value = Math.round(clamp(Math.log(pct / 100) / Math.log(2) * 100, -330, 250));
    const wMM = toMM(c.width, c.units) * S.img.naturalWidth / cr.w, hMM = wMM * S.img.naturalHeight / S.img.naturalWidth;
    $('photoSizeOut').textContent = `photo ${fmtLen(wMM, c.units)} × ${fmtLen(hMM, c.units)}`;
  }

  const cssToCanvas = () => { const w = canvas.getBoundingClientRect().width; return w ? canvas.width / w : 1; };
  const handleSize = () => 12 * cssToCanvas();

  // Largest centered crop with the chosen shape (height / width): the photo fills the canvas.
  function shapeCrop(ratio) {
    const iw = S.img.naturalWidth, ih = S.img.naturalHeight;
    if (!(ratio > 0)) ratio = ih / iw;
    let w = iw, h = iw * ratio;
    if (h > ih) { h = ih; w = ih / ratio; }
    return { x: (iw - w) / 2, y: (ih - h) / 2, w, h };
  }

  // Zoom the photo by factor f, keeping the photo point under display point (px, py) still.
  function zoomPhoto(f, px, py) {
    const L = photoLayout(), cr = S.crop;
    const ix = cr.x + (px - L.pad) / L.k, iy = cr.y + (py - L.pad) / L.k, k2 = L.k * f;
    let n = { x: ix - (px - L.pad) / k2, y: iy - (py - L.pad) / k2, w: L.cw / k2, h: L.ch / k2 };
    const lim = limitCrop(n);
    if (Math.abs(lim.w - n.w) > 1e-6) { // hit the size limit: zoom about the canvas center instead
      n = { x: cr.x + cr.w / 2 - lim.w / 2, y: cr.y + cr.h / 2 - lim.h / 2, w: lim.w, h: lim.h };
    }
    S.crop = limitCrop(n);
    drawPhoto();
    schedule(400);
  }

  function addPin(u, v) {
    const iw = S.img.naturalWidth, ih = S.img.naturalHeight, sx = u * iw, sy = v * ih, cr = S.crop;
    if (u < 0 || v < 0 || u >= 1 || v >= 1 || sx < cr.x || sy < cr.y || sx >= cr.x + cr.w || sy >= cr.y + cr.h) { setStatus('Pick a color on the photo, inside the canvas.'); return; }
    if (S.pins.length >= 8) { setStatus('Up to 8 must-have colors.'); return; }
    S.pins.push({ u, v });
    drawPhoto();
    schedule(0);
  }

  function drawPins(ph) {
    const r = Math.max(6, canvas.width / 90);
    ctx.save();
    S.pins.forEach((pin, i) => {
      const x = ph.x + pin.u * ph.w, y = ph.y + pin.v * ph.h;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = pin.rgb ? hex(pin.rgb) : '#888'; ctx.fill();
      ctx.lineWidth = r / 3; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.lineWidth = r / 6; ctx.strokeStyle = '#000'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `bold ${r * 1.4}px system-ui`; ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), x + r * 1.4, y);
    });
    ctx.restore();
  }

  function drawPreview() {
    const { W, H } = G;
    setSize(W, H);
    const img = ctx.createImageData(W, H), d = img.data, cc = rgbOf(ctl().canvasColor);
    for (let i = 0; i < W * H; i++) { d[i * 4] = cc[0]; d[i * 4 + 1] = cc[1]; d[i * 4 + 2] = cc[2]; d[i * 4 + 3] = 255; }
    for (const ly of layers) {
      const [r, g, b] = ly.p.rgb, o = ly.open;
      for (let i = 0; i < W * H; i++) if (o[i]) { d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; }
    }
    ctx.putImageData(img, 0, 0);
    base = img;
    drawTileLines();
  }

  // Stencil material is drawn hatched, in a gray that contrasts with the paint, so the holes
  // (shown in the paint color) stand out.
  function sheetColors(rgb) {
    const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    return lum > 140 ? [[62, 66, 74], [84, 89, 98]] : [[214, 218, 224], [190, 195, 203]];
  }
  function stencilPixels(ly, d, W, H, showIssues) {
    const [m0, m1] = sheetColors(ly.p.rgb), paint = ly.p.rgb, loose = showIssues && ly.loose;
    for (let y = 0, i = 0; y < H; y++) {
      for (let x = 0; x < W; x++, i++) {
        const c = showIssues && ly.bridges[i] ? BRIDGE : ly.open[i] ? paint : loose && ly.islands[i] ? ISLAND : (x + y) % 14 < 3 ? m1 : m0;
        d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
      }
    }
  }
  function drawLayer(ly, line) {
    const { W, H } = G;
    setSize(W, H);
    if (!line) {
      const img = ctx.createImageData(W, H);
      stencilPixels(ly, img.data, W, H, true);
      base = img;
    }
    ctx.putImageData(base, 0, 0);
    drawTileLines(`Stencil ${ly.index + 1}`);
    if (line) {
      ctx.save();
      ctx.strokeStyle = 'rgba(240,160,32,.95)';
      ctx.lineWidth = Math.max(2, ctl().bridgeWidth * G.ppm);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(line.x0, line.y0); ctx.lineTo(line.x1, line.y1); ctx.stroke();
      ctx.restore();
    }
  }

  // ---------- before / after: the same settings without marks and must-have colors ----------
  let alt = { key: null };
  function paintImage(sol, pal, c) {
    const { W, H } = G, img = new ImageData(W, H), d = img.data, cc = rgbOf(c.canvasColor), byId = [];
    for (const p of pal) byId[p.id] = p.skip ? cc : p.rgb;
    for (let i = 0; i < W * H; i++) {
      const col = (sol[i] !== 255 && byId[sol[i]]) || cc;
      d[i * 4] = col[0]; d[i * 4 + 1] = col[1]; d[i * 4 + 2] = col[2]; d[i * 4 + 3] = 255;
    }
    return img;
  }
  function computeAlt(c) {
    const drop = $('cmpWhat').value, noMarks = drop !== 'pins', noPins = drop !== 'marks';
    const key = JSON.stringify([keys.prep, drop, noPins ? 0 : [pinColors(), S.areaVersion, S.pins.map(p => !!p.areaUsed)], c.nColors, c.colorStyle, c.accuracy, c.shading, c.dotSpacing, c.minDetail, c.canvasColor]);
    if (alt.key === key) return alt;
    const sv = { imp, prep, bins, quant, at: S.autoTrace };
    try {
      const pins = noPins ? [] : pinColors();
      if (noMarks) { imp = null; prep = prepare(c); bins = Quant.makeBins(prep, G.W * G.H, null, 1, outside); }
      quant = chooseColors(c, pins);
      const pal = quant.colors.map((rgb, id) => ({ id, rgb, L: quant.lightness[id], skip: false })).sort((a, b) => b.L - a.L);
      const levels = dotLevels(c);
      let list, labels;
      if (levels.length) {
        list = virtualColors(c, levels, pal, p => p.rgb);
        labels = Quant.toPixels(bins, Quant.assign(bins, list.map(v => v.lab), penalties(list), c.colorStyle === 'value' ? 0.35 : 1).binLabel);
      } else {
        list = quant.colors.map((_, id) => ({ a: id, b: -1, t: 0 }));
        labels = Quant.toPixels(bins, quant.binLabel);
      }
      if (!noPins) restrictPins(labels, list, quant, c, pinAreaMasks(quant));
      const sol = renderDots(cleanLabels(labels, c.minDetail * G.ppm, list, c.dotSpacing * G.ppm), list, c.dotSpacing * G.ppm);
      if (outside) for (let i = 0; i < sol.length; i++) if (outside[i]) sol[i] = 255;
      alt = { key, img: paintImage(sol, pal, c), n: pal.length };
    } finally {
      imp = sv.imp; prep = sv.prep; bins = sv.bins; quant = sv.quant; S.autoTrace = sv.at;
    }
    return alt;
  }
  // Outline of the marked areas, a few pixels thick, in working pixels.
  function markOutline() {
    if (!imp) return null;
    const { W, H } = G, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const x = cv.getContext('2d'), img = x.createImageData(W, H), d = img.data, r = Math.max(2, Math.round(W / 400));
    for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
      const i = y * W + xx;
      if (!imp[i]) continue;
      if (xx > 0 && xx < W - 1 && y > 0 && y < H - 1 && imp[i - 1] && imp[i + 1] && imp[i - W] && imp[i + W]) continue;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const X = xx + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const j = (Y * W + X) * 4; d[j] = 255; d[j + 1] = 20; d[j + 2] = 150; d[j + 3] = 255;
      }
    }
    x.putImageData(img, 0, 0);
    return cv;
  }
  function drawCompare() {
    const c = ctl();
    const a = computeAlt(c), withImg = paintImage(solid, S.palette, c);
    // Region to show: the whole picture, or zoomed to the marked areas.
    let rx = 0, ry = 0, rw = G.W, rh = G.H;
    if (S.compareZoom && imp) {
      let x0 = G.W, y0 = G.H, x1 = 0, y1 = 0;
      for (let y = 0; y < G.H; y++) for (let x = 0; x < G.W; x++) if (imp[y * G.W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const m = 0.12 * Math.max(x1 - x0, y1 - y0, 40);
      rx = Math.max(0, x0 - m); ry = Math.max(0, y0 - m); rw = Math.min(G.W, x1 + m) - rx; rh = Math.min(G.H, y1 + m) - ry;
    }
    const st = $('stage'), aw = st.clientWidth - 24, ah = st.clientHeight - 24, gap = 14, head = 34;
    const sc = Math.min((aw - 3 * gap) / 2 / rw, (ah - head - 2 * gap) / rh);
    const pw = Math.round(rw * sc), ph = Math.round(rh * sc);
    setSize(pw * 2 + gap * 3, ph + head + gap * 2);
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    ctx.fillStyle = dark ? '#15171b' : '#f4f5f7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const tmp = document.createElement('canvas'); tmp.width = G.W; tmp.height = G.H;
    const tx = tmp.getContext('2d'), outline = markOutline();
    const what = { both: 'marks & must-have colors', marks: 'marked areas', pins: 'must-have colors' }[$('cmpWhat').value];
    const panels = [[a.img, `Without ${what} (${a.n} layers)`], [withImg, `With them (${layers.length} layers)`]];
    panels.forEach(([img, title], k) => {
      const x0 = gap + k * (pw + gap), y0 = head + gap;
      tx.putImageData(img, 0, 0);
      if (outline) tx.drawImage(outline, 0, 0);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(tmp, rx, ry, rw, rh, x0, y0, pw, ph);
      // must-have color spots
      const cr = S.crop, R = 9;
      S.pins.forEach((pin, i) => {
        const px = x0 + ((pin.u * S.img.naturalWidth - cr.x) / cr.w * G.W - rx) * sc, py = y0 + ((pin.v * S.img.naturalHeight - cr.y) / cr.h * G.H - ry) * sc;
        if (px < x0 || py < y0 || px > x0 + pw || py > y0 + ph) return;
        ctx.beginPath(); ctx.arc(px, py, R, 0, 2 * Math.PI); ctx.fillStyle = pin.rgb ? hex(pin.rgb) : '#888'; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 13px system-ui'; ctx.textBaseline = 'middle'; ctx.fillText(String(i + 1), px + R + 3, py);
      });
      ctx.fillStyle = dark ? '#e7e9ed' : '#1d2129'; ctx.font = 'bold 15px system-ui'; ctx.textBaseline = 'middle';
      ctx.fillText(title, x0, head / 2 + gap / 2, pw);
    });
  }

  // ---------- painting steps: every stencil in order, and the canvas after each coat ----------
  function drawSteps() {
    // Pick the column count and thumbnail size that fill the window at full size, so text stays readable.
    const n = layers.length, st = $('stage'), aw = st.clientWidth - 24, ah = st.clientHeight - 24, gap = 14, head = 54, ar = G.H / G.W;
    let best = null;
    for (let cols = 1; cols <= Math.min(n, 4); cols++) {
      const rows = Math.ceil(n / cols);
      const byW = ((aw - gap * (cols + 1)) / cols - gap * 3) / 2, byH = ((ah - gap * (rows + 1)) / rows - head - gap) / ar;
      const tw = Math.floor(Math.min(byW, byH));
      if (!best || tw > best.tw) best = { cols, rows, tw };
    }
    const { cols, rows } = best, tw = Math.max(90, best.tw), th = Math.round(tw * ar), cardW = tw * 2 + gap * 3, cardH = th + head + gap;
    setSize(cols * cardW + gap * (cols + 1), rows * cardH + gap * (rows + 1));
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    ctx.fillStyle = dark ? '#15171b' : '#f4f5f7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const full = document.createElement('canvas'); full.width = G.W; full.height = G.H;
    const fx = full.getContext('2d'), img = fx.createImageData(G.W, G.H), d = img.data;
    const after = document.createElement('canvas'); after.width = G.W; after.height = G.H;
    const ax = after.getContext('2d'), aimg = ax.createImageData(G.W, G.H), ad = aimg.data, cc = rgbOf(ctl().canvasColor);
    for (let i = 0; i < G.W * G.H; i++) { ad[i * 4] = cc[0]; ad[i * 4 + 1] = cc[1]; ad[i * 4 + 2] = cc[2]; ad[i * 4 + 3] = 255; }
    S.stepCards = [];
    layers.forEach((ly, k) => {
      const x0 = gap + (k % cols) * (cardW + gap), y0 = gap + Math.floor(k / cols) * (cardH + gap);
      ctx.fillStyle = dark ? '#1e2126' : '#fff'; ctx.strokeStyle = dark ? '#30353d' : '#dde1e7'; ctx.lineWidth = 1;
      ctx.fillRect(x0, y0, cardW, cardH); ctx.strokeRect(x0 + 0.5, y0 + 0.5, cardW - 1, cardH - 1);
      const fs = clamp(Math.round(cardW / 24), 12, 17);
      ctx.fillStyle = ly.p.hex; ctx.fillRect(x0 + gap, y0 + 12, fs + 6, fs + 6);
      ctx.strokeStyle = 'rgba(128,128,128,.7)'; ctx.strokeRect(x0 + gap + 0.5, y0 + 12.5, fs + 5, fs + 5);
      ctx.fillStyle = dark ? '#e7e9ed' : '#1d2129'; ctx.font = `bold ${fs}px system-ui`; ctx.textBaseline = 'middle';
      ctx.fillText(`Step ${k + 1}: spray ${ly.p.hex}`, x0 + gap + fs + 14, y0 + 15 + fs / 2, cardW - 3 * gap - fs - 6);
      stencilPixels(ly, d, G.W, G.H, false); fx.putImageData(img, 0, 0);
      const o = ly.open, [r, g, b] = ly.p.rgb;
      for (let i = 0; i < G.W * G.H; i++) if (o[i]) { ad[i * 4] = r; ad[i * 4 + 1] = g; ad[i * 4 + 2] = b; }
      ax.putImageData(aimg, 0, 0);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(full, x0 + gap, y0 + head, tw, th);
      ctx.drawImage(after, x0 + gap * 2 + tw, y0 + head, tw, th);
      ctx.font = '12px system-ui'; ctx.fillStyle = dark ? '#9aa2ae' : '#5d6573'; ctx.textBaseline = 'bottom';
      ctx.fillText('Stencil', x0 + gap, y0 + head - 3, tw);
      ctx.fillText('After this coat', x0 + gap * 2 + tw, y0 + head - 3, tw);
      S.stepCards.push({ x: x0, y: y0, w: cardW, h: cardH, id: ly.p.id });
    });
  }

  function drawTileLines(label) {
    if (G.tiles.length < 2) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(46,107,230,.9)'; ctx.lineWidth = Math.max(1.5, G.W / 500); ctx.setLineDash([10, 7]);
    ctx.beginPath();
    for (const t of G.tiles) {
      if (t.c > 0) { ctx.moveTo(t.sx0 - G.mp, 0); ctx.lineTo(t.sx0 - G.mp, G.H); }
      if (t.r > 0) { ctx.moveTo(0, t.sy0 - G.mp); ctx.lineTo(G.W, t.sy0 - G.mp); }
    }
    ctx.stroke();
    if (label) {
      // Name each piece the way its cut file is named (…_row1-col2.svg).
      const fs = Math.max(14, Math.round(G.W / 45));
      ctx.setLineDash([]); ctx.font = `bold ${fs}px system-ui`; ctx.textBaseline = 'top';
      for (const t of G.tiles) {
        const txt = `${label} · row ${t.r + 1}, col ${t.c + 1}`, w = ctx.measureText(txt).width + fs;
        ctx.fillStyle = 'rgba(46,107,230,.92)'; ctx.fillRect(t.x0 + fs / 2, t.y0 + fs / 2, w, fs * 1.6);
        ctx.fillStyle = '#fff'; ctx.fillText(txt, t.x0 + fs, t.y0 + fs * 0.8);
      }
    }
    ctx.restore();
  }

  // ---------- side panel ----------
  function updateSideInfo() {
    for (const el of document.querySelectorAll('#panel input[type=range]')) {
      const o = el.parentElement.querySelector('output');
      if (!o) continue;
      const v = +el.value;
      o.textContent = ['minDetail', 'bridgeWidth', 'dotSpacing'].includes(el.id) ? v.toFixed(1) + ' mm'
        : el.id === 'saturation' ? v + '%'
        : el.id === 'accuracy' ? ['rough', 'fair', 'good', 'high', 'very high'][v - 1] : String(v);
    }
    const c = ctl();
    document.querySelector('#margin + .unit').textContent = c.units;
    $('accuracyRow').hidden = c.nColors !== 'auto';
    $('bridgeRow').hidden = $('extraRow').hidden = c.bridgeMode !== 'auto' && c.bridgeMode !== 'assist';
    $('bridgeHint').textContent = {
      keep: 'Best for photos: no bridge lines in the picture. Cut from adhesive stencil vinyl, weed out the holes, and use transfer tape to lay each layer down. The tape keeps every separate piece in its place. Each stencil is used once.',
      auto: 'For reusable stencils (Mylar, stencil film). Bridges leave thin unpainted lines.',
      assist: 'For reusable stencils. Red pieces would fall out. Fix them on each Stencil tab.',
    }[c.bridgeMode];
    $('dotRow').hidden = $('dotHint').hidden = c.shading !== 'dots';
    const lv = dotLevels(c);
    $('dotHint').textContent = lv.length
      ? `Blends paints with dots ${(c.minDetail * 1.3).toFixed(1)}–${(c.dotSpacing - c.minDetail * 1.3).toFixed(1)} mm across, like a printed photo. Looks best from a few feet away. Wider spacing gives more shades but coarser dots. Every dot is a hole to pop out after cutting.`
      : 'Dot spacing must be at least about 3× the smallest detail. Dots are off.';
    $('modeHint').textContent = c.layerMode === 'stacked'
      ? 'Each stencil also opens the areas of the darker colors that come after it, so layers overlap and small misalignments don\'t leave gaps. Best for spray paint.'
      : 'Each stencil only opens its own color. Fewer overspray layers, but you must line them up exactly.';
    $('heightUnit').textContent = c.units;
    if (!G) { $('tileInfo').textContent = ''; return; }
    const full = `${fmtLen(G.wMM + 2 * G.marginMM, c.units)} × ${fmtLen(G.hMM + 2 * G.marginMM, c.units)}`;
    let t = `Each stencil: ${full} (picture + border). `;
    if (G.tiles.length === 1) t += `Fits one ${G.mat.name}.`;
    else t += `Cut on a ${G.mat.name} in ${G.cols} × ${G.rows} = ${G.tiles.length} pieces of about ${fmtLen(G.pieceW, c.units)} × ${fmtLen(G.pieceH, c.units)} that butt together (blue dashed lines).`;
    $('tileInfo').textContent = t;
  }

  function renderPins() {
    const box = $('pins');
    box.innerHTML = '';
    S.pins.forEach((pin, i) => {
      const chip = document.createElement('span');
      chip.className = 'pin';
      chip.innerHTML = `<span class="sw" style="background:${pin.rgb ? hex(pin.rgb) : '#888'}"></span>${i + 1}${pin.areaUsed ? ' <span title="Only used in its painted area">(area only)</span>' : ''}<button title="Remove this must-have color">×</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        S.pins.splice(i, 1);
        if (S.areaPin >= i && S.areaPin > 0) S.areaPin--;
        S.areaVersion++;
        if (S.view.type === 'photo') drawPhoto();
        renderPins(); schedule(0);
      });
      box.appendChild(chip);
    });
    if (!S.pins.length) box.innerHTML = '<span class="hint inline">None yet.</span>';
  }

  function renderLayerList() {
    renderPins();
    const ol = $('layerList');
    ol.innerHTML = '';
    let n = 0;
    S.palette.forEach((p, i) => {
      const ly = layers.find(l => l.p.id === p.id);
      const li = document.createElement('li');
      if (p.skip) li.classList.add('skipped');
      if (S.view.type === 'layer' && S.view.id === p.id) li.classList.add('active');
      const num = p.skip ? '–' : String(++n);
      let badge = '';
      if (ly && ly.loose) badge = `<span class="badge" title="Loose pieces that would fall out">${ly.loose} loose</span>`;
      else if (ly && ly.bridgeCount) badge = `<span class="badge ok" title="Bridges added automatically">${ly.bridgeCount} bridges</span>`;
      else if (ly && ly.pieces && ctl().bridgeMode === 'keep') badge = `<span class="badge info" title="Separate pieces the transfer tape holds in place">${ly.pieces} pieces</span>`;
      li.innerHTML = `<span class="num">${num}</span>
        <input type="color" value="${p.hex}" title="Your paint color">
        <span class="name">${p.skip ? 'bare canvas' : p.hex}${p.pinned ? ' <span title="Must-have color">📌</span>' : ''}</span>${badge}
        <label class="skip" title="Don't paint this color, leave the canvas bare"><input type="checkbox" ${p.skip ? 'checked' : ''}>skip</label>
        <button class="mv" title="Paint earlier">▲</button><button class="mv" title="Paint later">▼</button>`;
      const [color, skip] = li.querySelectorAll('input');
      const [up, down] = li.querySelectorAll('.mv');
      color.addEventListener('click', e => e.stopPropagation());
      color.addEventListener('input', () => { p.hex = color.value; p.rgb = rgbOf(p.hex); renderTabs(); if (S.view.type === 'preview') drawPreview(); });
      // With dot shading, which paint mix best matches each area depends on the real paint colors.
      color.addEventListener('change', () => { if (ctl().shading === 'dots') schedule(0); else renderLayerList(); });
      skip.parentElement.addEventListener('click', e => e.stopPropagation());
      skip.addEventListener('change', () => { p.skip = skip.checked; schedule(0); });
      const move = d => e => {
        e.stopPropagation();
        const j = i + d;
        if (j < 0 || j >= S.palette.length) return;
        [S.palette[i], S.palette[j]] = [S.palette[j], S.palette[i]];
        schedule(0);
      };
      up.addEventListener('click', move(-1));
      down.addEventListener('click', move(1));
      li.addEventListener('click', () => { if (!p.skip) { S.view = { type: 'layer', id: p.id }; render(); } });
      ol.appendChild(li);
    });
  }

  function renderTabs() {
    const nav = $('tabs');
    nav.innerHTML = '';
    if (!S.img) return;
    const add = (label, view, color) => {
      const b = document.createElement('button');
      if (color) { const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = color; b.appendChild(sw); }
      b.appendChild(document.createTextNode(label));
      const v = S.view;
      if (v.type === view.type && (v.type !== 'layer' || v.id === view.id)) b.classList.add('active');
      b.addEventListener('click', () => { S.view = view; render(); });
      nav.appendChild(b);
    };
    add('Photo', { type: 'photo' });
    add('Painted preview', { type: 'preview' });
    if (layers.length) add('Painting steps', { type: 'steps' });
    if (layers.length && (S.markVersion || S.pins.length)) add('Before / after', { type: 'compare' });
    else if (S.view.type === 'compare') S.view = { type: 'preview' };
    layers.forEach((ly, k) => add(`Stencil ${k + 1}`, { type: 'layer', id: ly.p.id }, ly.p.hex));
  }

  function updateViewBar() {
    const v = S.view, isLayer = v.type === 'layer';
    $('undo').hidden = $('clearEdits').hidden = $('downloadLayer').hidden = !isLayer;
    $('photoTools').hidden = v.type !== 'photo';
    for (const b of document.querySelectorAll('#photoTools [data-tool]')) b.classList.toggle('active', b.dataset.tool === S.tool);
    $('brushWrap').hidden = !['mark', 'erase', 'area'].includes(S.tool);
    $('areaWrap').hidden = S.tool !== 'area';
    if (S.tool === 'area') {
      if (S.areaPin >= S.pins.length) S.areaPin = Math.max(0, S.pins.length - 1);
      const sel = $('areaPin');
      sel.innerHTML = S.pins.length ? S.pins.map((p, i) => `<option value="${i}">${i + 1}${p.rgb ? ' ' + hex(p.rgb) : ''}</option>`).join('') : '<option>none yet</option>';
      sel.value = String(S.areaPin);
      const pin = S.pins[S.areaPin];
      $('clearArea').disabled = !(pin && pin.areaUsed);
    }
    $('sizeWrap').hidden = S.tool !== 'crop';
    $('clearMarks').disabled = !S.markVersion;
    let h = '';
    if (v.type === 'photo') h = {
      crop: 'Drag the photo to move it. Drag a yellow corner, scroll, or use the slider to size it. Anything off the canvas is cut away; canvas the photo doesn\'t cover stays bare.',
      mark: 'Paint over the parts that matter most (face, hands, guitar). They get priority for colors and keep more detail.',
      erase: 'Paint to remove important-area marks.',
      color: 'Click a color that must get its own layer. To use it only in one spot (say, red only on the guitar), then use Color area.',
      area: 'Paint where this must-have color may be used. Outside the painted area it isn\'t used. A color with no area painted is used everywhere.',
    }[S.tool];
    else if (v.type === 'preview') h = 'What the painted canvas will look like, including bridge gaps. Click a color to open its stencil.';
    else if (v.type === 'compare') h = 'Left: the same settings with that turned off. Right: what you have now. Pink outline = marked areas, numbered dots = must-have colors.';
    else if (v.type === 'steps') h = 'Every stencil in spray order. Left: the stencil (color = holes you spray through). Right: the canvas after that coat. Click a step to open its stencil.';
    let head = '';
    $('prevLayer').hidden = $('nextLayer').hidden = !isLayer;
    $('cmpZoom').hidden = v.type !== 'compare' || !imp;
    $('cmpWrap').hidden = v.type !== 'compare';
    $('cmpZoom').textContent = S.compareZoom ? 'Show whole picture' : 'Zoom to marked areas';
    if (isLayer) {
      const ly = layers.find(l => l.p.id === v.id);
      head = `<span class="sw big" style="background:${ly.p.hex}"></span><b>Stencil ${ly.index + 1} of ${layers.length}: spray ${ly.p.hex}</b> `;
      h = 'Color = holes you spray through. Hatched gray = stencil material (no paint).';
      if (G.tiles.length > 1) h += ' Blue labels name each piece like its cut file.';
      if (ctl().bridgeMode === 'keep') h += ' Separate pieces stay on the transfer tape.';
      else h += ly.loose ? ' Red = loose pieces: drag across a gap to add a bridge, or click a red piece to let it fall out.'
        : ' Orange = bridges: drag across a gap to add your own, or click a bridged piece to let it fall out instead.';
      $('undo').disabled = !ly.p.actions.length;
      $('clearEdits').disabled = !ly.p.actions.length;
      $('prevLayer').disabled = ly.index === 0;
      $('nextLayer').disabled = ly.index === layers.length - 1;
    }
    $('viewHint').innerHTML = head;
    $('viewHint').append(h);
  }

  // ---------- mouse ----------
  let drag = null;
  const toCanvas = e => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width * canvas.width, y: (e.clientY - r.top) / r.height * canvas.height };
  };
  // Photo tab: what a drag does depends on the tool and, for Move / size, where it starts.
  function photoDragStart(p) {
    if (S.tool === 'area' && !S.pins[S.areaPin]) { setStatus('Pick a must-have color first (Pick must-have color), then paint where it may be used.'); return 'none'; }
    if (S.tool === 'mark' || S.tool === 'erase' || S.tool === 'area') { paintMark(p, p); return 'paint'; }
    if (S.tool !== 'crop') return 'click';
    const L = photoLayout(), hs = handleSize() * 1.3, cs = photoCorners(L.photo);
    drag.L = L; drag.crop = { ...S.crop };
    for (let i = 0; i < 4; i++) {
      if (Math.abs(p.x - cs[i][0]) < hs && Math.abs(p.y - cs[i][1]) < hs) {
        drag.ax = cs[3 - i][0]; drag.ay = cs[3 - i][1]; // resize from the opposite corner
        drag.dx = Math.sign(cs[i][0] - drag.ax); drag.dy = Math.sign(cs[i][1] - drag.ay);
        return 'resize';
      }
    }
    return 'move';
  }
  // The crop a Move / size drag would give.
  function dragCrop(d) {
    const L = d.L;
    if (d.mode === 'move') return limitCrop({ ...d.crop, x: d.crop.x - (d.x1 - d.sx) / L.k, y: d.crop.y - (d.y1 - d.sy) / L.k });
    const a = S.img.naturalHeight / S.img.naturalWidth;
    const pw = Math.max(10, d.dx * (d.x1 - d.ax), d.dy * (d.y1 - d.ay) / a), ph = pw * a;
    const px = d.dx > 0 ? d.ax : d.ax - pw, py = d.dy > 0 ? d.ay : d.ay - ph;
    return limitCrop(cropFromPhoto(L, px, py, pw));
  }
  const paintDone = () => { if (S.tool === 'area') S.areaVersion++; else S.markVersion++; };
  function paintMark(a, b) {
    let target = S.mark, erase = S.tool === 'erase';
    if (S.tool === 'area') {
      const pin = S.pins[S.areaPin];
      if (!pin.area) { pin.area = document.createElement('canvas'); pin.area.width = S.mark.width; pin.area.height = S.mark.height; }
      pin.areaUsed = true; target = pin.area; erase = $('areaErase').checked;
    }
    const ph = photoLayout().photo, m = target.getContext('2d'), sc = target.width / ph.w;
    const mx = q => (q.x - ph.x) * sc, my = q => (q.y - ph.y) * sc;
    m.save();
    m.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    m.strokeStyle = 'rgb(255,40,90)'; m.lineCap = 'round';
    m.lineWidth = +$('brushSize').value * cssToCanvas() * sc;
    m.beginPath(); m.moveTo(mx(a), my(a)); m.lineTo(mx(b) + 0.01, my(b)); m.stroke();
    m.restore();
  }

  canvas.addEventListener('pointerdown', e => {
    if (!S.img) return;
    const p = toCanvas(e);
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, sx: p.x, sy: p.y, cx: e.clientX, cy: e.clientY };
    if (S.view.type === 'photo') drag.mode = photoDragStart(p);
    canvas.setPointerCapture(e.pointerId);
    if (drag.mode === 'paint') drawPhoto();
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) {
      if (S.view.type === 'photo' && S.tool === 'crop' && S.img) {
        const p = toCanvas(e), hs = handleSize() * 1.3;
        const nearCorner = photoCorners(photoLayout().photo).some(c => Math.abs(p.x - c[0]) < hs && Math.abs(p.y - c[1]) < hs);
        canvas.style.cursor = nearCorner ? 'nwse-resize' : 'move';
      }
      return;
    }
    const p = toCanvas(e);
    const prev = { x: drag.x1, y: drag.y1 };
    const photo = S.view.type === 'photo';
    drag.x1 = photo ? p.x : clamp(p.x, 0, canvas.width); drag.y1 = photo ? p.y : clamp(p.y, 0, canvas.height);
    if (photo) {
      if (drag.mode === 'paint') { paintMark(prev, { x: drag.x1, y: drag.y1 }); if (S.tool !== 'area') S.markVersion = S.markVersion || 1; drawPhoto(); }
      else if (drag.mode === 'move' || drag.mode === 'resize') { const cr = dragCrop(drag); drawPhoto(cr); syncPhotoSize(cr); }
    } else if (S.view.type === 'layer') {
      drawLayer(layers.find(l => l.p.id === S.view.id), drag);
    }
  });
  // Never let the browser's own drag-and-drop take over a drag on the picture.
  canvas.addEventListener('dragstart', e => e.preventDefault());
  canvas.addEventListener('pointercancel', () => { if (drag && drag.mode === 'paint') { paintDone(); schedule(0); } drag = null; if (S.img) render(); });
  canvas.addEventListener('pointerup', e => {
    if (!drag) return;
    const d = drag; drag = null;
    const moved = Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 5;
    const v = S.view;
    if (v.type === 'photo') {
      if (d.mode === 'paint') { paintDone(); drawPhoto(); updateViewBar(); renderPins(); schedule(0); return; }
      if (d.mode === 'none') return;
      if (d.mode === 'click') { if (!moved) { const ph = photoLayout().photo; addPin((d.x0 - ph.x) / ph.w, (d.y0 - ph.y) / ph.h); } return; }
      if (!moved) { drawPhoto(); return; }
      S.crop = dragCrop(d);
      drawPhoto(); updateViewBar();
      schedule(0);
    } else if (v.type === 'steps') {
      if (moved) return;
      const card = (S.stepCards || []).find(r => d.x0 >= r.x && d.x0 < r.x + r.w && d.y0 >= r.y && d.y0 < r.y + r.h);
      if (card) { S.view = { type: 'layer', id: card.id }; render(); }
    } else if (v.type === 'preview') {
      if (moved) return;
      const i = Math.floor(d.y0) * G.W + Math.floor(d.x0);
      for (let k = layers.length - 1; k >= 0; k--) {
        if (layers[k].open[i]) { S.view = { type: 'layer', id: layers[k].p.id }; render(); return; }
      }
    } else if (v.type === 'layer') {
      const ly = layers.find(l => l.p.id === v.id);
      if (moved) {
        ly.p.actions.push({ type: 'bridge', x1: d.x0 / G.W, y1: d.y0 / G.H, x2: d.x1 / G.W, y2: d.y1 / G.H });
        schedule(0);
      } else {
        const i = Math.floor(d.y0) * G.W + Math.floor(d.x0);
        if (ly.islands[i] && !ly.open[i]) {
          ly.p.actions.push({ type: 'drop', x: (Math.floor(d.x0) + 0.5) / G.W, y: (Math.floor(d.y0) + 0.5) / G.H });
          schedule(0);
        } else drawLayer(ly);
      }
    }
  });

  // ---------- export ----------
  function sheetSVG(sh, ly, c) {
    const k = 1 / G.ppm, w = sh.SW * k, h = sh.SH * k, n = Trace.num;
    const d = `M0 0H${n(w)}V${n(h)}H0Z` + Trace.maskToPath(sh.s, sh.SW, sh.SH, c.smoothCurves, k);
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}mm" height="${n(h)}mm" viewBox="0 0 ${n(w)} ${n(h)}">
<title>Stencil ${ly.index + 1} of ${layers.length} (${ly.p.hex})${G.tiles.length > 1 ? ` sheet row ${sh.t.r + 1} col ${sh.t.c + 1}` : ''}</title>
<path fill="${ly.p.hex}" fill-rule="evenodd" stroke="#000000" stroke-width="0.2" d="${d}"/>
</svg>
`;
  }
  const fileName = (ly, sh) => `stencil${ly.index + 1}-of-${layers.length}_${ly.p.hex.slice(1)}` +
    (G.tiles.length > 1 ? `_row${sh.t.r + 1}-col${sh.t.c + 1}` : '') + '.svg';

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  function guideText(c) {
    const sw = G.wMM + 2 * G.marginMM, sh = G.hMM + 2 * G.marginMM;
    const lines = [
      'STENCIL MAKER: PAINT GUIDE', '',
      `Picture size: ${fmtLen(G.wMM, 'in')} x ${fmtLen(G.hMM, 'in')} (${fmtLen(G.wMM, 'cm')} x ${fmtLen(G.hMM, 'cm')})`,
      `Stencil size: ${fmtLen(sw, 'in')} x ${fmtLen(sh, 'in')} (picture + border), cut on a ${G.mat.name}`,
      G.tiles.length > 1 ? `Each stencil is cut in ${G.cols} x ${G.rows} pieces of about ${fmtLen(G.pieceW, 'in')} x ${fmtLen(G.pieceH, 'in')} (files end in _row#-col#). Lay the pieces edge to edge, row 1 col 1 at top left: the half-diamond notches in the border meet to make whole diamonds when two pieces line up. Tape the joins (or put them all on one sheet of transfer tape).` : null,
      `Style: ${c.layerMode === 'stacked' ? 'stacked (each layer overlaps the next)' : 'separate (no overlap)'}`,
      `Canvas color (not painted): ${c.canvasColor}`,
      ...S.palette.filter(p => p.skip).map(p => `Left as bare canvas: ${p.hex}`),
      '', 'PAINT ORDER (let each coat dry before the next):',
      ...layers.map((ly, k) => `  ${k + 1}. ${ly.p.hex}   ${ly.sheets.map(s => fileName(ly, s)).join(', ')}`),
      '', 'CRICUT DESIGN SPACE',
      '  Upload each SVG (Upload > Upload Image). Check the size matches the sheet size above before cutting.',
      '  The outer rectangle is the sheet edge; everything inside is cut out.',
      '', 'TIPS',
      '  - The + marks in the corners are registration marks. On stencil 1, lightly spray or pencil through them.',
      '    Line up each later stencil\'s + marks over those before spraying.',
      '  - Light, even coats from about 8-12 in away. Repositionable spray adhesive on the back stops paint creeping under.',
      c.bridgeMode === 'keep'
        ? '  - Cut from adhesive stencil vinyl. Weed out every cut-out area (and dot), put transfer tape over the stencil, lay it on the canvas lining up the + marks, rub it down, peel the tape off, spray, then peel the stencil. Let paint dry before the next layer.'
        : '  - Bridges leave thin unpainted lines. Touch them up with a brush, or shift the stencil slightly and spray again.',
    ];
    return lines.filter(l => l !== null).join('\n') + '\n';
  }

  async function exportZip() {
    setStatus('Making cut files…');
    await new Promise(r => setTimeout(r, 30));
    const c = ctl(), enc = new TextEncoder(), files = [];
    for (const ly of layers) for (const sh of ly.sheets) files.push({ name: fileName(ly, sh), data: enc.encode(sheetSVG(sh, ly, c)) });
    files.push({ name: 'paint-guide.txt', data: enc.encode(guideText(c)) });
    const prevView = S.view;
    S.view = { type: 'preview' }; drawPreview();
    const png = await new Promise(r => canvas.toBlob(r, 'image/png'));
    S.view = prevView; render();
    files.push({ name: 'preview.png', data: new Uint8Array(await png.arrayBuffer()) });
    download(Zip.make(files), 'stencils.zip');
    setStatus(`Exported ${files.length - 2} cut files.`);
  }

  $('exportZip').addEventListener('click', exportZip);
  $('downloadLayer').addEventListener('click', () => {
    const ly = layers.find(l => l.p.id === S.view.id);
    if (!ly) return;
    const c = ctl();
    if (ly.sheets.length === 1) download(new Blob([sheetSVG(ly.sheets[0], ly, c)], { type: 'image/svg+xml' }), fileName(ly, ly.sheets[0]));
    else {
      const enc = new TextEncoder();
      download(Zip.make(ly.sheets.map(sh => ({ name: fileName(ly, sh), data: enc.encode(sheetSVG(sh, ly, c)) }))), `stencil${ly.index + 1}.zip`);
    }
  });
  const undo = () => { const ly = S.view.type === 'layer' && layers.find(l => l.p.id === S.view.id); if (ly && ly.p.actions.length) { ly.p.actions.pop(); schedule(0); } };
  $('undo').addEventListener('click', undo);
  const stepLayer = dir => () => {
    const ly = S.view.type === 'layer' && layers.find(l => l.p.id === S.view.id), nx = ly && layers[ly.index + dir];
    if (nx) { S.view = { type: 'layer', id: nx.p.id }; render(); }
  };
  $('prevLayer').addEventListener('click', stepLayer(-1));
  $('cmpWhat').addEventListener('change', () => { if (S.view.type === 'compare') { setStatus('Comparing…'); setTimeout(() => { render(); setStatus('Compared.'); }, 20); } });
  $('cmpZoom').addEventListener('click', () => { S.compareZoom = !S.compareZoom; render(); });
  $('nextLayer').addEventListener('click', stepLayer(1));
  $('clearEdits').addEventListener('click', () => { const ly = layers.find(l => l.p.id === S.view.id); if (ly) { ly.p.actions.length = 0; schedule(0); } });
  document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input[type=number]')) { e.preventDefault(); undo(); } });

  // ---------- loading ----------
  // proj (optional): a saved project to restore once the photo has loaded.
  function loadImage(src, fromUrl, name, blob, proj) {
    const img = new Image();
    if (fromUrl) img.crossOrigin = 'anonymous'; // needed so the page may read the pixels
    img.onload = async () => {
      S.img = img; S.imgId++; S.palette = []; S.pins = []; S.view = { type: 'photo' };
      S.name = name || 'stencil'; S.imgBlob = blob || null;
      const sc = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      S.mark = document.createElement('canvas');
      S.mark.width = Math.round(img.naturalWidth * sc); S.mark.height = Math.round(img.naturalHeight * sc);
      S.markVersion = 0; S.tool = 'crop';
      S.crop = shapeCrop(+ctl().cropShape);
      if (proj) await applyProject(proj);
      for (const k in keys) delete keys[k];
      schedule(0);
    };
    img.onerror = () => setStatus(fromUrl
      ? "Couldn't load that link. It must link straight to an image, and some sites don't let other pages use their pictures. Instead, right-click the picture → Copy image, then press Ctrl+V (Cmd+V on Mac) here, or save it and use Open photo."
      : 'Could not open that image. Try a JPG or PNG.');
    img.src = src;
  }
  const baseName = n => (n || '').split(/[\\/?#]/).filter(Boolean).pop()?.replace(/\.[a-z0-9]+$/i, '') || 'stencil';
  function loadFile(file) {
    if (!file) return;
    if (/\.stencil$/i.test(file.name) || file.type === 'application/json') { openProjectFile(file); return; }
    if (!file.type.startsWith('image/')) return;
    loadImage(URL.createObjectURL(file), false, baseName(file.name), file);
  }
  function loadUrl(url) {
    url = (url || '').trim();
    if (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url)) { setStatus('Paste a link that starts with http:// or https://'); return; }
    setStatus('Loading picture…');
    loadImage(url, true, /^data:/.test(url) ? 'picture' : baseName(url));
  }

  // ---------- save / open projects ----------
  // A project file (.stencil) holds the photo, every setting, the photo's place on the canvas,
  // must-have colors, important-area marks, and your paint colors, skips, order and fixes.
  const panelFields = () => [...document.querySelectorAll('#panel input[id], #panel select[id]')].filter(el => !el.closest('#layerList'));
  const blobOf = cv => new Promise(r => cv.toBlob(r, 'image/png'));
  const dataUrlOf = blob => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
  async function photoBlob() {
    if (S.imgBlob) return S.imgBlob;
    const cv = document.createElement('canvas');
    cv.width = S.img.naturalWidth; cv.height = S.img.naturalHeight;
    cv.getContext('2d').drawImage(S.img, 0, 0);
    return (S.imgBlob = await blobOf(cv));
  }
  function projectState() {
    const settings = {};
    for (const el of panelFields()) settings[el.id] = el.type === 'checkbox' ? el.checked : el.value;
    return {
      app: 'StencilMaker', version: 1, name: S.name, settings, crop: S.crop,
      pins: S.pins.map(p => ({ u: p.u, v: p.v, area: p.areaUsed && p.area ? p.area.toDataURL('image/png') : null })),
      palette: S.palette.map(p => ({ origRgb: p.origRgb, rgb: p.rgb, hex: p.hex, L: p.L, skip: p.skip, actions: p.actions })),
    };
  }
  async function makeProject() {
    const st = projectState();
    st.image = await dataUrlOf(await photoBlob());
    st.mark = S.markVersion ? S.mark.toDataURL('image/png') : null;
    return st;
  }
  function applySettings(settings) {
    for (const el of panelFields()) {
      if (!(el.id in settings)) continue;
      if (el.type === 'checkbox') el.checked = !!settings[el.id]; else el.value = settings[el.id];
    }
    updateSideInfo();
  }
  async function applyProject(pj) {
    if (pj.crop) S.crop = pj.crop;
    S.pins = (pj.pins || []).map(p => ({ u: p.u, v: p.v }));
    for (const [i, p] of (pj.pins || []).entries()) {
      if (!p.area) continue;
      const im = new Image();
      await new Promise(r => { im.onload = im.onerror = r; im.src = p.area; });
      if (!im.width) continue;
      const a = document.createElement('canvas'); a.width = S.mark.width; a.height = S.mark.height;
      a.getContext('2d').drawImage(im, 0, 0, a.width, a.height);
      S.pins[i].area = a; S.pins[i].areaUsed = true;
    }
    S.palette = (pj.palette || []).map((p, id) => ({ ...p, id, actions: p.actions || [] }));
    if (pj.mark) {
      const m = new Image();
      await new Promise(r => { m.onload = m.onerror = r; m.src = pj.mark; });
      if (m.width) { S.mark.getContext('2d').drawImage(m, 0, 0, S.mark.width, S.mark.height); S.markVersion = 1; }
    }
    if (S.palette.length) S.view = { type: 'preview' };
  }
  async function saveProject() {
    if (!S.img) return;
    setStatus('Saving…');
    const pj = await makeProject();
    download(new Blob([JSON.stringify(pj)], { type: 'application/json' }), `${S.name || 'stencil'}.stencil`);
    setStatus(`Saved ${S.name || 'stencil'}.stencil to your downloads. Open it later with Open project.`);
  }
  function openProject(pj) {
    if (!pj || pj.app !== 'StencilMaker' || !pj.image) { setStatus("That isn't a Stencil Maker project file."); return; }
    setStatus('Opening project…');
    applySettings(pj.settings || {});
    fetch(pj.image).then(r => r.blob()).then(blob => loadImage(URL.createObjectURL(blob), false, pj.name, blob, pj))
      .catch(() => setStatus("Couldn't read the photo in that project file."));
  }
  function openProjectFile(file) {
    const f = new FileReader();
    f.onload = () => { try { openProject(JSON.parse(f.result)); } catch { setStatus("That isn't a Stencil Maker project file."); } };
    f.readAsText(file);
  }
  $('saveProject').addEventListener('click', saveProject);
  $('openProject').addEventListener('change', e => { if (e.target.files[0]) openProjectFile(e.target.files[0]); e.target.value = ''; });

  // Autosave: the last project is kept in this browser, so you can pick up where you left off.
  const DB = () => new Promise((res, rej) => {
    const rq = indexedDB.open('stencilmaker', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('projects');
    rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
  });
  const dbDo = (mode, fn) => DB().then(db => new Promise((res, rej) => {
    const tx = db.transaction('projects', mode), rq = fn(tx.objectStore('projects'));
    tx.oncomplete = () => res(rq && rq.result); tx.onerror = () => rej(tx.error);
  }));
  let autoTimer = null, autoBusy = false;
  function autosave() {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(async () => {
      if (!S.img || autoBusy) return;
      autoBusy = true;
      try {
        const rec = { state: projectState(), image: await photoBlob(), mark: S.markVersion ? await blobOf(S.mark) : null, saved: Date.now() };
        await dbDo('readwrite', st => st.put(rec, 'last'));
      } catch (e) { /* storage unavailable (private window, file://): saving to a file still works */ }
      autoBusy = false;
    }, 1500);
  }
  async function offerResume() {
    try {
      const rec = await dbDo('readonly', st => st.get('last'));
      if (!rec || !rec.image || S.img) return;
      const b = $('resume');
      b.textContent = `Continue where you left off: ${rec.state.name || 'last project'}`;
      b.hidden = false;
      b.onclick = async () => {
        const pj = { ...rec.state };
        if (rec.mark) pj.mark = await dataUrlOf(rec.mark);
        applySettings(pj.settings || {});
        loadImage(URL.createObjectURL(rec.image), false, pj.name, rec.image, pj);
      };
    } catch (e) { /* no stored project */ }
  }

  $('loadUrl').addEventListener('click', () => loadUrl($('url').value));
  $('url').addEventListener('keydown', e => { if (e.key === 'Enter') loadUrl($('url').value); });
  $('file').addEventListener('change', e => loadFile(e.target.files[0]));
  const stage = $('stage');
  stage.addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
  stage.addEventListener('dragleave', () => $('drop').classList.remove('over'));
  stage.addEventListener('drop', e => {
    e.preventDefault(); $('drop').classList.remove('over');
    if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
    else {
      const u = (e.dataTransfer.getData('text/uri-list').split('\n')[0] || e.dataTransfer.getData('text/plain') || '').trim();
      if (/^https?:\/\//i.test(u)) loadUrl(u); // a picture dragged from another browser tab
    }
  });
  document.addEventListener('paste', e => {
    if (e.target.matches && e.target.matches('input')) return;
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
    else { const t = e.clipboardData?.getData('text') || ''; if (/^https?:\/\/\S+$/i.test(t.trim())) loadUrl(t); }
  });
  for (const b of document.querySelectorAll('#photoTools [data-tool]')) {
    b.addEventListener('click', () => { S.tool = b.dataset.tool; canvas.style.cursor = 'crosshair'; if (S.img && S.view.type === 'photo') drawPhoto(); updateViewBar(); });
  }
  $('areaPin').addEventListener('change', e => { S.areaPin = +e.target.value || 0; drawPhoto(); updateViewBar(); });
  $('clearArea').addEventListener('click', () => {
    const pin = S.pins[S.areaPin];
    if (!pin || !pin.area) return;
    pin.area.getContext('2d').clearRect(0, 0, pin.area.width, pin.area.height);
    pin.areaUsed = false; S.areaVersion++;
    drawPhoto(); updateViewBar(); renderPins(); schedule(0);
  });
  $('clearMarks').addEventListener('click', () => {
    if (!S.mark) return;
    S.mark.getContext('2d').clearRect(0, 0, S.mark.width, S.mark.height);
    S.markVersion = 0; drawPhoto(); updateViewBar(); schedule(0);
  });
  const placePhoto = f => () => { if (!S.img) return; S.crop = f(+ctl().cropShape); if (S.view.type === 'photo') drawPhoto(); schedule(0); };
  $('resetCrop').addEventListener('click', placePhoto(fillCrop));
  $('fillPhoto').addEventListener('click', placePhoto(fillCrop));
  $('fitPhoto').addEventListener('click', placePhoto(fitCrop));
  $('photoSize').addEventListener('input', e => {
    if (!S.img) return;
    const L = photoLayout(), want = fillCrop(+ctl().cropShape).w / (2 ** (+e.target.value / 100));
    zoomPhoto(S.crop.w / want, L.pad + L.cw / 2, L.pad + L.ch / 2);
  });
  canvas.addEventListener('wheel', e => {
    if (!S.img || S.view.type !== 'photo') return;
    e.preventDefault();
    const p = toCanvas(e);
    zoomPhoto(Math.exp(-clamp(e.deltaY, -200, 200) * 0.0015), p.x, p.y);
  }, { passive: false });
  // A new width × height shape: keep the photo where it was, at the same size on the canvas
  // (if it filled the canvas before, it still does).
  function refitCrop() {
    if (!S.img) return;
    const ratio = +ctl().cropShape, iw = S.img.naturalWidth, ih = S.img.naturalHeight, c = S.crop;
    const filled = c.x >= -0.5 && c.y >= -0.5 && c.x + c.w <= iw + 0.5 && c.y + c.h <= ih + 0.5;
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    let w = Math.sqrt(c.w * c.h / ratio), h = w * ratio;
    if (filled) {
      const k = Math.min(1, iw / w, ih / h);
      w *= k; h *= k;
      S.crop = { x: clamp(cx - w / 2, 0, iw - w), y: clamp(cy - h / 2, 0, ih - h), w, h };
    } else S.crop = limitCrop({ x: cx - w / 2, y: cy - h / 2, w, h });
    if (S.view.type === 'photo') drawPhoto();
  }
  for (const id of ['width', 'height']) $(id).addEventListener('change', () => { $('preset').value = ''; refitCrop(); schedule(0); });
  $('preset').addEventListener('change', e => {
    const v = e.target.value, u = ctl().units, f = u === 'cm' ? 2.54 : 1;
    if (!v) return;
    if (v === 'photo') {
      if (!S.img) return;
      $('height').value = +(+$('width').value * S.img.naturalHeight / S.img.naturalWidth).toFixed(2);
      S.crop = shapeCrop(S.img.naturalHeight / S.img.naturalWidth);
      if (S.view.type === 'photo') drawPhoto();
    } else {
      const [w, h] = v.split('x').map(Number);
      $('width').value = +(w * f).toFixed(2); $('height').value = +(h * f).toFixed(2);
      refitCrop();
    }
    updateSideInfo(); schedule(0);
  });

  for (const el of document.querySelectorAll('#panel input, #panel select')) {
    if (el.closest('#layerList')) continue;
    if (el.id === 'canvasColor') {
      el.addEventListener('input', () => { if (!S.img) return; if (S.view.type === 'preview') drawPreview(); else if (S.view.type === 'photo') drawPhoto(); });
      el.addEventListener('change', () => { if (ctl().shading === 'dots') schedule(0); }); // dots over bare canvas
      continue;
    }
    el.addEventListener('input', () => { updateSideInfo(); schedule(); });
  }
  $('units').addEventListener('change', e => {
    const u = e.target.value, f = u === 'cm' ? 2.54 : 1 / 2.54;
    $('width').value = +(+$('width').value * f).toFixed(2);
    $('height').value = +(+$('height').value * f).toFixed(2);
    $('margin').value = +(+$('margin').value * f).toFixed(2);
    updateSideInfo(); schedule();
  });
  window.addEventListener('resize', () => { if (!S.img) return; if (S.view.type === 'steps') drawSteps(); else if (S.view.type === 'compare') drawCompare(); fitCanvas(); });
  window.StencilApp = { S, makeProject, openProject, get layers() { return layers; }, get G() { return G; }, loadFile, exportZip, sheetSVG, guideText, ctl };
  updateSideInfo();
  offerResume();
})();
