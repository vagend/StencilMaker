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
  };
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
      mat: $('mat').value, cropShape: $('cropShape').value, margin: Math.max(0.1, +$('margin').value || 1),
      nColors: $('nColors').value, accuracy: +$('accuracy').value,
      shading: $('shading').value, dotSpacing: +$('dotSpacing').value,
      layerMode: $('layerMode').value,
      canvasColor: $('canvasColor').value,
      minDetail: +$('minDetail').value, bridgeWidth: +$('bridgeWidth').value,
      bridgeMode: $('bridgeMode').value, extraBridges: $('extraBridges').checked,
      smoothCurves: +$('smoothCurves').value,
    };
  }

  // ---------- geometry & sheets ----------
  function geometry(c) {
    const cr = S.crop || { x: 0, y: 0, w: S.img.naturalWidth, h: S.img.naturalHeight };
    const wMM = Math.max(20, toMM(c.width, c.units)), hMM = wMM * (+c.cropShape > 0 ? +c.cropShape : cr.h / cr.w);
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
    return { wMM, hMM, ppm, W, H, marginMM, mp, SWt, SHt, cols: best.cols, rows: best.rows, tiles, badMargin, mat,
      pieceW: sheetW / best.cols, pieceH: sheetH / best.rows };
  }

  // ---------- photo -> working image ----------
  function prepare(c) {
    const cv = document.createElement('canvas');
    cv.width = G.W; cv.height = G.H;
    const x = cv.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, G.W, G.H);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    const cr = S.crop || { x: 0, y: 0, w: S.img.naturalWidth, h: S.img.naturalHeight };
    x.drawImage(S.img, cr.x, cr.y, cr.w, cr.h, 0, 0, G.W, G.H);
    const d = x.getImageData(0, 0, G.W, G.H).data;
    const C = c.contrast * 1.28, cf = (259 * (C + 255)) / (255 * (259 - C)), B = c.brightness * 1.28, sat = c.saturation / 100;
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * sat; g = gray + (g - gray) * sat; b = gray + (b - gray) * sat;
      d[i] = cf * (r - 128) + 128 + B; d[i + 1] = cf * (g - 128) + 128 + B; d[i + 2] = cf * (b - 128) + 128 + B;
    }
    const rad = Math.round(c.smoothing * 0.35 * G.ppm);
    if (rad > 0) Filters.kuwahara(d, G.W, G.H, rad);
    return d;
  }

  // ---------- colors ----------
  // Must-have colors: the photo's color around each picked spot (after the photo settings).
  function pinColors() {
    const cr = S.crop || { x: 0, y: 0, w: S.img.naturalWidth, h: S.img.naturalHeight };
    const out = [], rad = Math.max(2, Math.round(G.ppm));
    for (const pin of S.pins) {
      const sx = pin.u * S.img.naturalWidth, sy = pin.v * S.img.naturalHeight;
      pin.rgb = null;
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
      out.push(pin.rgb);
    }
    return out;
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
  const ACCURACY = [15, 12, 10, 8, 6.5]; // average color difference (ΔE) allowed, rough → very high

  // Picks the paint colors. With "Auto" it tries 2, 3, 4… layers and keeps the first count
  // that matches the photo well enough (counting what dot shading adds).
  function chooseColors(c, pins) {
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
    const solidMin = Math.max(4, Math.round(minPx * minPx * 1.5)), dotMin = Math.round((2 * spacingPx) ** 2);
    const minArea = Int32Array.from(list, v => (v.b < 0 ? solidMin : Math.max(solidMin, dotMin)));
    Stencil.mergeSmall(L, G.W, G.H, minArea, K);
    Stencil.mergeSmall(L, G.W, G.H, minArea, K);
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
      const kPrep = JSON.stringify([S.imgId, S.crop, G.W, G.H, c.brightness, c.contrast, c.saturation, c.smoothing]);
      if (kPrep !== keys.prep) { prep = prepare(c); bins = Quant.makeBins(prep, G.W * G.H); keys.prep = kPrep; keys.quant = null; }
      const pins = pinColors(), levels = dotLevels(c);
      const kQuant = JSON.stringify([kPrep, c.nColors, pins, c.nColors === 'auto' ? [c.accuracy, levels] : 0]);
      if (kQuant !== keys.quant) { quant = chooseColors(c, pins); updatePalette(quant); keys.quant = kQuant; keys.assign = null; }
      const kAssign = JSON.stringify([kQuant, levels, levels.length ? [S.palette.map(p => [p.id, p.skip, p.rgb]), c.canvasColor] : 0]);
      if (kAssign !== keys.assign) {
        if (levels.length) {
          const canvasRgb = rgbOf(c.canvasColor);
          V = virtualColors(c, levels, S.palette, p => (p.skip ? canvasRgb : p.rgb));
          V.labels = Quant.toPixels(bins, Quant.assign(bins, V.map(v => v.lab), penalties(V)).binLabel);
        } else {
          V = quant.colors.map((_, id) => ({ a: id, b: -1, t: 0 }));
          V.labels = Quant.toPixels(bins, quant.binLabel);
        }
        keys.assign = kAssign; keys.clean = null;
      }
      const kClean = JSON.stringify([kAssign, c.minDetail, c.dotSpacing]);
      if (kClean !== keys.clean) {
        const cl = cleanLabels(V.labels, c.minDetail * G.ppm, V, c.dotSpacing * G.ppm);
        solid = renderDots(cl, V, c.dotSpacing * G.ppm);
        keys.clean = kClean;
      }
      layers = buildLayers(c);
      $('exportZip').disabled = layers.length === 0;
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
    else drawLayer(layers.find(l => l.p.id === S.view.id));
    fitCanvas();
    updateViewBar();
  }

  function fitCanvas() {
    const st = $('stage'), pad = 24;
    const sc = Math.min((st.clientWidth - pad) / canvas.width, (st.clientHeight - pad) / canvas.height, 4);
    canvas.style.width = Math.max(50, canvas.width * sc) + 'px';
    canvas.style.height = Math.max(50, canvas.height * sc) + 'px';
  }

  function setSize(w, h) { if (canvas.width !== w) canvas.width = w; if (canvas.height !== h) canvas.height = h; }

  function drawPhoto(dragRect) {
    const iw = S.img.naturalWidth, ih = S.img.naturalHeight, sc = Math.min(1, 1600 / Math.max(iw, ih));
    S.photoScale = sc;
    setSize(Math.round(iw * sc), Math.round(ih * sc));
    ctx.drawImage(S.img, 0, 0, canvas.width, canvas.height);
    const r = dragRect || (S.crop && { x: S.crop.x * sc, y: S.crop.y * sc, w: S.crop.w * sc, h: S.crop.h * sc });
    if (r) {
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.beginPath(); ctx.rect(0, 0, canvas.width, canvas.height); ctx.rect(r.x, r.y, r.w, r.h); ctx.fill('evenodd');
      ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, canvas.width / 600); ctx.setLineDash([8, 6]);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    drawPins();
  }

  // Largest centered crop with the chosen shape (height / width), or null for the whole photo.
  function shapeCrop(ratio) {
    if (!(ratio > 0)) return null;
    const iw = S.img.naturalWidth, ih = S.img.naturalHeight;
    let w = iw, h = Math.round(iw * ratio);
    if (h > ih) { h = ih; w = Math.round(ih / ratio); }
    return { x: Math.round((iw - w) / 2), y: Math.round((ih - h) / 2), w, h };
  }

  // Keeps a dragged crop box at the chosen shape and inside the photo.
  function shapeDrag(d) {
    const ratio = +ctl().cropShape;
    let w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
    if (ratio > 0) {
      h = w * ratio;
      const sx = Math.sign(d.x1 - d.x0) || 1, sy = Math.sign(d.y1 - d.y0) || 1;
      const maxW = sx > 0 ? canvas.width - d.x0 : d.x0, maxH = sy > 0 ? canvas.height - d.y0 : d.y0;
      const k = Math.min(1, maxW / w || 1, maxH / h || 1);
      w *= k; h *= k;
      return { x: sx > 0 ? d.x0 : d.x0 - w, y: sy > 0 ? d.y0 : d.y0 - h, w, h };
    }
    return { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w, h };
  }

  function addPin(sx, sy) {
    const cr = S.crop || { x: 0, y: 0, w: S.img.naturalWidth, h: S.img.naturalHeight };
    if (sx < cr.x || sy < cr.y || sx >= cr.x + cr.w || sy >= cr.y + cr.h) { setStatus('Pick a color inside the cropped area.'); return; }
    if (S.pins.length >= 8) { setStatus('Up to 8 must-have colors.'); return; }
    S.pins.push({ u: sx / S.img.naturalWidth, v: sy / S.img.naturalHeight });
    drawPhoto();
    schedule(0);
  }

  function drawPins() {
    const r = Math.max(6, canvas.width / 90);
    ctx.save();
    S.pins.forEach((pin, i) => {
      const x = pin.u * canvas.width, y = pin.v * canvas.height;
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

  function drawLayer(ly, line) {
    const { W, H } = G;
    setSize(W, H);
    if (!line) {
      const img = ctx.createImageData(W, H), d = img.data;
      for (let i = 0; i < W * H; i++) {
        const c = ly.bridges[i] ? BRIDGE : ly.open[i] ? OPEN : ly.islands[i] && ly.loose ? ISLAND : SHEET;
        d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
      }
      base = img;
    }
    ctx.putImageData(base, 0, 0);
    drawTileLines();
    if (line) {
      ctx.save();
      ctx.strokeStyle = 'rgba(240,160,32,.95)';
      ctx.lineWidth = Math.max(2, ctl().bridgeWidth * G.ppm);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(line.x0, line.y0); ctx.lineTo(line.x1, line.y1); ctx.stroke();
      ctx.restore();
    }
  }

  function drawTileLines() {
    if (G.tiles.length < 2) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(46,107,230,.9)'; ctx.lineWidth = Math.max(1.5, G.W / 500); ctx.setLineDash([10, 7]);
    ctx.beginPath();
    for (const t of G.tiles) {
      if (t.c > 0) { ctx.moveTo(t.sx0 - G.mp, 0); ctx.lineTo(t.sx0 - G.mp, G.H); }
      if (t.r > 0) { ctx.moveTo(0, t.sy0 - G.mp); ctx.lineTo(G.W, t.sy0 - G.mp); }
    }
    ctx.stroke(); ctx.restore();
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
    if (!G) { $('heightOut').textContent = '–'; $('tileInfo').textContent = ''; return; }
    $('heightOut').textContent = fmtLen(G.hMM, c.units);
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
      chip.innerHTML = `<span class="sw" style="background:${pin.rgb ? hex(pin.rgb) : '#888'}"></span>${i + 1}<button title="Remove this must-have color">×</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        S.pins.splice(i, 1);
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
    layers.forEach((ly, k) => add(`Stencil ${k + 1}`, { type: 'layer', id: ly.p.id }, ly.p.hex));
  }

  function updateViewBar() {
    const v = S.view, isLayer = v.type === 'layer';
    $('undo').hidden = $('clearEdits').hidden = $('downloadLayer').hidden = !isLayer;
    let h = '';
    if (v.type === 'photo') h = 'Click a color that must get its own layer (a must-have color). Drag a box to crop.';
    else if (v.type === 'preview') h = 'What the painted canvas will look like, including bridge gaps. Click a color to open its stencil.';
    else {
      const ly = layers.find(l => l.p.id === v.id);
      h = 'Gray = stencil sheet, white = cut out (paint goes through)';
      if (ctl().bridgeMode === 'keep') h += '. Separate pieces stay on the transfer tape, so nothing needs bridges.';
      else h += ly.loose ? ', red = loose pieces. Drag across a gap to add a bridge, or click a red piece to let it fall out (paint over it).'
        : ', orange = bridges. Drag across a gap to add your own bridge, or click a bridged piece to let it fall out instead.';
      $('undo').disabled = !ly.p.actions.length;
      $('clearEdits').disabled = !ly.p.actions.length;
    }
    $('viewHint').textContent = h;
  }

  // ---------- mouse ----------
  let drag = null;
  const toCanvas = e => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width * canvas.width, y: (e.clientY - r.top) / r.height * canvas.height };
  };
  canvas.addEventListener('pointerdown', e => {
    if (!S.img) return;
    const p = toCanvas(e);
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, cx: e.clientX, cy: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) return;
    const p = toCanvas(e);
    drag.x1 = clamp(p.x, 0, canvas.width); drag.y1 = clamp(p.y, 0, canvas.height);
    if (S.view.type === 'photo') {
      drawPhoto(shapeDrag(drag));
    } else if (S.view.type === 'layer') {
      drawLayer(layers.find(l => l.p.id === S.view.id), drag);
    }
  });
  canvas.addEventListener('pointerup', e => {
    if (!drag) return;
    const d = drag; drag = null;
    const moved = Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 5;
    const v = S.view;
    if (v.type === 'photo') {
      if (!moved) { addPin(d.x0 / S.photoScale, d.y0 / S.photoScale); return; }
      const sc = S.photoScale;
      const r = shapeDrag(d), x = r.x / sc, y = r.y / sc, w = r.w / sc, h = r.h / sc;
      if (w < 20 || h < 20) { drawPhoto(); return; }
      S.crop = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
      drawPhoto();
      schedule(0);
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
      G.tiles.length > 1 ? `Each stencil is cut in ${G.cols} x ${G.rows} pieces of about ${fmtLen(G.pieceW, 'in')} x ${fmtLen(G.pieceH, 'in')} (files end in _row#-col#). Lay the pieces edge to edge, row 1 col 1 at top left, and tape the joins (or put them all on one sheet of transfer tape).` : null,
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
  $('clearEdits').addEventListener('click', () => { const ly = layers.find(l => l.p.id === S.view.id); if (ly) { ly.p.actions.length = 0; schedule(0); } });
  document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input[type=number]')) { e.preventDefault(); undo(); } });

  // ---------- loading ----------
  function loadFile(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const img = new Image();
    img.onload = () => {
      S.img = img; S.imgId++; S.palette = []; S.pins = []; S.view = { type: 'preview' };
      S.crop = shapeCrop(+ctl().cropShape);
      for (const k in keys) delete keys[k];
      schedule(0);
    };
    img.onerror = () => setStatus('Could not open that image. Try a JPG or PNG.');
    img.src = URL.createObjectURL(file);
  }
  $('file').addEventListener('change', e => loadFile(e.target.files[0]));
  const stage = $('stage');
  stage.addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
  stage.addEventListener('dragleave', () => $('drop').classList.remove('over'));
  stage.addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); loadFile(e.dataTransfer.files[0]); });
  document.addEventListener('paste', e => {
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });
  $('resetCrop').addEventListener('click', () => { if (S.img) { S.crop = shapeCrop(+ctl().cropShape); schedule(0); } });
  $('cropShape').addEventListener('change', () => { if (S.img) { S.crop = shapeCrop(+ctl().cropShape); if (S.view.type === 'photo') drawPhoto(); } });

  for (const el of document.querySelectorAll('#panel input, #panel select')) {
    if (el.closest('#layerList')) continue;
    if (el.id === 'canvasColor') {
      el.addEventListener('input', () => { if (S.view.type === 'preview' && S.img) drawPreview(); });
      el.addEventListener('change', () => { if (ctl().shading === 'dots') schedule(0); }); // dots over bare canvas
      continue;
    }
    el.addEventListener('input', () => { updateSideInfo(); schedule(); });
  }
  $('units').addEventListener('change', e => {
    const u = e.target.value, f = u === 'cm' ? 2.54 : 1 / 2.54;
    $('width').value = +(+$('width').value * f).toFixed(2);
    $('margin').value = +(+$('margin').value * f).toFixed(2);
    updateSideInfo(); schedule();
  });
  window.addEventListener('resize', () => { if (S.img) fitCanvas(); });
  window.StencilApp = { S, get layers() { return layers; }, get G() { return G; }, loadFile, exportZip, sheetSVG, guideText, ctl };
  updateSideInfo();
})();
