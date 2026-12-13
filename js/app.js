// Stencil Maker: photo -> color layers -> cuttable stencil sheets (SVG) for Cricut.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const IN = 25.4;
  // Usable cut area of Cricut Maker / Explore mats (a bit smaller than the mat itself).
  // Saved settings (this browser only).
  const Presets = (() => {
    const K = 'stencilmaker.presets', D = 'stencilmaker.presetDefault';
    const get = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
    const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
    return {
      all: () => get(K, {}),
      save(n, st) { const a = get(K, {}); a[n] = st; put(K, a); },
      drop(n) { const a = get(K, {}); delete a[n]; put(K, a); if (get(D, '') === n) put(D, ''); },
      defName: () => get(D, ''),
      setDef: n => put(D, n),
      def() { const n = get(D, ''); return n ? get(K, {})[n] || null : null; },
    };
  })();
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
    pz: { z: 1, x: 0, y: 0 },
    palette: [], // in paint order: { id, rgb, hex, origRgb, skip, pinned, actions: [] }
    pins: [],    // must-have colors: { u, v } spot in the photo (0..1), rgb filled in when sampled
    tool: 'crop', // Photo tab tool: crop | mark | erase | color
    mark: null,  // canvas (photo display size): painted "important" areas
    markVersion: 0,
    bg: null, bgVersion: 0, // painted background (photo display size) that becomes one flat color
    canOverride: {}, // your paint for a computed can color: { '#computed': '#yours' }
    areaVersion: 0, // bumps when a must-have color's area is painted
    areaPin: 0,  // which must-have color the Color area tool paints for
  };
  let outside = null, bgMask = null; // working pixels the photo doesn't cover (bare canvas), or null
  let imp = null; // important areas in working pixels (1 = important), or null if none
  let G = null, prep = null, bins = null, quant = null, labels = null, solid = null, layers = [];
  let Z = null; // spray zones: { cans: [{ rgb, hex, orig, letter }], byId: { [id]: { can: Uint8Array|null, list: [can index, biggest first] } } }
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
      zones: $('sprayZones').value === 'on', maxCans: $('maxCans').value,
      layerMode: $('layerMode').value,
      canvasColor: $('canvasColor').value,
      brand: $('brand').value, minePrefer: +$('minePrefer').value,
      baseCoat: $('baseCoat').value,
      bgFill: $('bgFill').value, minDetail: +$('minDetail').value, weedClean: $('weedClean').value === 'on', bridgeWidth: +$('bridgeWidth').value,
      bridgeMode: $('bridgeMode').value, extraBridges: $('extraBridges').checked, touchUp: +$('touchUp').value,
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
    // Each layer is one big stencil (picture + border all round). If it's bigger than the
    // mat, it is cut into equal pieces that butt edge to edge and tape together.
    const mat = MATS[c.mat], wantMargin = Math.max(5, toMM(c.margin, c.units)), MIN_MARGIN = 6.35; // 1/4 in
    const layout = m => {
      let b = null;
      for (const [mw, mh] of [[mat.w, mat.h], [mat.h, mat.w]]) {
        const cols = Math.ceil((wMM + 2 * m) / mw - 1e-9), rows = Math.ceil((hMM + 2 * m) / mh - 1e-9);
        if (!b || cols * rows < b.cols * b.rows) b = { cols, rows, mw, mh };
      }
      return b;
    };
    let best = layout(wantMargin), marginMM = wantMargin, marginShrunk = 0;
    // When only the border makes it spill onto another piece, a thinner border is better
    // than cutting the stencil in two.
    const thin = layout(Math.min(wantMargin, MIN_MARGIN));
    if (thin.cols * thin.rows < best.cols * best.rows) {
      best = thin;
      marginMM = Math.max(Math.min(wantMargin, MIN_MARGIN), Math.min(wantMargin, (best.cols * best.mw - wMM) / 2, (best.rows * best.mh - hMM) / 2) - 0.5);
      marginShrunk = wantMargin;
    }
    const mp = Math.round(marginMM * ppm), sheetW = wMM + 2 * marginMM, sheetH = hMM + 2 * marginMM;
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
    return { joinX, joinY, wMM, hMM, ppm, W, H, marginMM, mp, SWt, SHt, cols: best.cols, rows: best.rows, tiles, badMargin, mat, marginShrunk,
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
    // Flat background: those pixels get no photo colors (so they don't use up layers), and
    // later become bare canvas / base coat, or the darkest paint.
    bgMask = S.bg && S.bgVersion ? paintedMask(S.bg) : null;
    if (bgMask) {
      if (!outside) outside = new Uint8Array(G.W * G.H);
      for (let i = 0; i < bgMask.length; i++) if (bgMask[i]) { if (outside[i]) bgMask[i] = 0; else outside[i] = 1; }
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
    const out = [], rad = Math.max(1, Math.round(G.ppm / 2));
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

  // Forced (must-have) colors with a painted region are only used inside it.
  // Returns one entry per forced color (by its slot): a 0/1 mask, or null for anywhere.
  let areaMasks = null, forcedCounts = null;
  function pinAreaMasks() {
    const out = [];
    for (const pin of S.pins) {
      if (pin.slot < 0) continue;
      out[pin.slot] = pin.area && pin.areaUsed ? paintedMask(pin.area) || new Uint8Array(G.W * G.H) : null;
    }
    return out;
  }
  // Pixels → layers, forced colors included. Returns the labels and the paints to show.
  function assignPixels(q) {
    areaMasks = pinAreaMasks();
    const fp = Quant.forcedPixels(bins, q, areaMasks, prep, outside);
    return { labels: fp.labels, q: Object.assign({}, q, { colors: fp.colors }), counts: fp.counts };
  }

  const ACCURACY = [15, 12, 10, 8, 6.5];
  const IMPORTANT_WEIGHT = 8; // an important pixel counts like 8 ordinary ones when picking colors // average color difference (ΔE) allowed, rough → very high

  // Picks the paint colors. With "Auto" it tries 2, 3, 4… layers and keeps the first count
  // that matches the photo well enough.
  const VALUE_ACCURACY = [7, 5.5, 4.2, 3.3, 2.6]; // average brightness difference allowed (realistic style)
  // The photo's own layers are picked WITHOUT the forced colors; each forced color is then
  // added as an extra layer, so forcing a color never costs one of the photo's layers.
  function chooseColors(c, pins) {
    return Quant.addForced(bins, photoColors(c), pins);
  }
  function photoColors(c) {
    const q = photoColors0(c);
    return c.colorStyle === 'value' && !c.zones ? Quant.vividBands(bins, q) : q;
  }
  function photoColors0(c) {
    if (c.colorStyle === 'value') {
      // Realistic: brightness steps.
      if (c.nColors !== 'auto') return Quant.valueBands(bins, +c.nColors);
      S.autoTrace = [];
      let q = null, prev = null;
      for (let k = 2; k <= 10; k++) {
        q = Quant.valueBands(bins, k);
        S.autoTrace.push([k, +q.error.toFixed(2)]);
        if (q.error <= VALUE_ACCURACY[c.accuracy - 1]) break;
        if (prev && prev.error - q.error < 0.04 * prev.error) { q = prev; break; }
        prev = q;
      }
      return q;
    }
    if (c.nColors !== 'auto') return Quant.cluster(bins, +c.nColors);
    const target = ACCURACY[c.accuracy - 1];
    S.autoTrace = [];
    let q = null, prev = null;
    for (let k = 2; k <= 10; k++) {
      q = Quant.cluster(bins, k);
      q.score = q.error;
      S.autoTrace.push([k, +q.score.toFixed(2)]);
      if (q.score <= target) break;
      // One more layer that improves the match by less than 4% isn't worth cutting and spraying.
      if (prev && prev.score - q.score < 0.04 * prev.score) { q = prev; break; }
      prev = q;
    }
    return q;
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
        if (best.userHex) { p.hex = best.hex; p.rgb = best.rgb; p.userHex = true; }
        p.skip = best.skip; p.baseManual = best.baseManual; p.actions = best.actions; p.prevOrder = old.indexOf(best);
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

  // Removes speckle: regions smaller than the smallest detail join their neighbor.
  function cleanLabels(L0, minPx, K) {
    const r = minPx >= 5 ? 2 : 1;
    const L = Stencil.modeFilter(L0, G.W, G.H, r, K);
    if (imp) for (let i = 0; i < L.length; i++) if (imp[i]) L[i] = L0[i]; // no speckle filter on important areas
    const minArea = Math.max(4, Math.round(minPx * minPx * 1.5));
    Stencil.mergeSmall(L, G.W, G.H, minArea, K, imp);
    Stencil.mergeSmall(L, G.W, G.H, minArea, K, imp);
    return L;
  }

  // ---------- base coat ----------
  // The whole canvas is painted in one of the colors first (roller or spray, no stencil),
  // so that color needs no stencil at all. Auto: in stacked layering the first color in the
  // spray order, otherwise the color that covers the most picture.
  // A color you picked yourself (base button in the list) wins.
  function pickBase(pal, sol, c) {
    for (const p of pal) p.base = false;
    if (c.baseCoat === 'none') return null;
    const ok = pal.filter(p => !p.skip);
    let b = ok.find(p => p.baseManual);
    // Stacked: the first color sprayed already covers nearly the whole picture, and later
    // (darker) paints cover it well, so it becomes the base coat.
    if (!b && c.layerMode === 'stacked') b = ok.find(p => !p.pinned);
    if (!b) {
      const cnt = new Float64Array(256);
      for (let i = 0; i < sol.length; i++) cnt[sol[i]]++;
      for (const p of ok) if (!p.pinned && (!b || cnt[p.id] > cnt[b.id])) b = p;
    }
    if (b) b.base = true;
    return b || null;
  }
  // What the canvas looks like before any stencil: the base coat, or the bare canvas.
  function bareRGB(c, pal = S.palette, z = Z) {
    const b = pal.find(p => p.base);
    if (!b) return rgbOf(c.canvasColor);
    const zb = z && z.byId[b.id];
    return zb ? z.cans[zb.list[0]].rgb : b.rgb;
  }

  // ---------- real paint brands ----------
  // Locks every paint to the nearest color a brand actually sells (Paints in paints.js).
  const mineKey = key => /^mine/.test(key || '');
  function brandColors(key, prefer = 8) {
    if (!key || key === 'none') return null;
    if (mineKey(key)) {
      const mine = MyPaints.load().map(e => ({ code: e.code, name: e.name, hex: e.hex, finish: e.finish, lab: Quant.rgbToLab(rgbOf(e.hex)), have: e.n || 1 }));
      // "mine+montana": your own cans first, then a brand's cans to buy for what yours can't match.
      const buy = key.includes('+') ? brandColors(key.split('+')[1]) : null;
      if (!mine.length) return buy;
      if (!buy) return { label: 'My paints', can: 'can', m2PerCan: 1.5, mine: true, list: mine };
      const owned = new Set(mine.map(e => e.code + '|' + e.name));
      return { label: `My paints + ${buy.label}`, can: buy.can, m2PerCan: buy.m2PerCan, mine: true, mixed: true, prefer,
        list: mine.concat(buy.list.filter(e => !owned.has(e.code + '|' + e.name)).map(e => ({ ...e, buy: true }))) };
    }
    const b = Paints[key.split('-')[0]], noGloss = key.endsWith('-nogloss');
    if (!b.lab) b.lab = b.colors.map(e => Quant.rgbToLab(rgbOf(e[2])));
    const list = b.colors.map((e, i) => ({ code: e[0], name: e[1], hex: e[2], finish: e[3], lab: b.lab[i] }))
      .filter(e => (!noGloss || !/gloss/.test(e.finish)) && !(b.skipFinish || []).includes(e.finish));
    return { ...b, list };
  }
  const brandName = e => (e ? (e.code && e.code !== e.name ? `${e.code} ${e.name}` : e.name).trim() : '');
  // Brand colors nearest to rgb, closest first (lightness counts a bit more, like elsewhere).
  function nearestBrand(br, rgb, n = 6) {
    // A can that loses the color's strength (turns a muted teal gray) counts as a bit farther.
    const L = Quant.rgbToLab(rgb), C = Math.hypot(L[1], L[2]);
    // With "my paints first", a can you'd have to buy counts as farther, so one you own wins
    // whenever it's nearly as close (br.prefer ΔE).
    return br.list.map(e => { const t = Math.hypot((L[0] - e.lab[0]) * 1.2, L[1] - e.lab[1], L[2] - e.lab[2]) + 0.5 * Math.max(0, C - Math.hypot(e.lab[1], e.lab[2])); return { e, t, d: t + (e.buy ? br.prefer : 0) }; })
      .sort((a, b) => a.d - b.d).slice(0, n);
  }
  // Pick a brand color for each target in order; a later target avoids colors already taken
  // when an unused one is nearly as close (within 10), so two stencils don't get the same can.
  let farPaints = 0; // paints with no close can (only counted for My paints)
  function assignBrand(br, targets) {
    const used = new Set();
    return targets.map(rgb => {
      const near = nearestBrand(br, rgb);
      if (near[0].t > 20) farPaints++;
      const free = near.find(x => !used.has(x.e.code + x.e.name));
      const pick = free && free.d <= near[0].d + 10 ? free : near[0];
      used.add(pick.e.code + pick.e.name);
      return pick.e;
    });
  }
  // Without spray zones: each stencil's paint (unless you set your own).
  function brandPalette(c) {
    const br = brandColors(c.brand, c.minePrefer), list = S.palette.filter(p => !p.userHex);
    if (!br) { for (const p of list) { p.rgb = p.origRgb.slice(); p.hex = hex(p.origRgb); p.brand = null; } return; }
    const picks = assignBrand(br, list.map(p => p.origRgb));
    list.forEach((p, i) => { p.brand = picks[i]; p.hex = picks[i].hex; p.rgb = rgbOf(p.hex); });
  }
  // With spray zones: snap every can, then merge cans that became the same paint (one can to
  // buy), and drop a stencil's extra zone when it got the same paint as the stencil's main one
  // (no mask needed for it).
  function brandZones(z, c, pal) {
    const br = brandColors(c.brand, c.minePrefer);
    if (!br) return z;
    const order = [];
    for (const p of pal) { const zb = z.byId[p.id]; if (zb) zb.list.forEach((k, j) => order.push({ k, main: j === 0 })); }
    const mains = order.filter(o => o.main), rest = order.filter(o => !o.main);
    const pick = [], mp = assignBrand(br, mains.map(o => z.cans[o.k].rgb));
    mains.forEach((o, i) => { pick[o.k] = mp[i]; });
    for (const o of rest) if (!pick[o.k]) pick[o.k] = nearestBrand(br, z.cans[o.k].rgb, 1)[0].e;
    // one can per brand color
    const key = e => e.code + '|' + e.name, newIdx = new Map(), cans = [], remap = [];
    z.cans.forEach((cn, k) => {
      const e = pick[k] || nearestBrand(br, cn.rgb, 1)[0].e;
      if (!newIdx.has(key(e))) { newIdx.set(key(e), cans.length); cans.push({ rgb: rgbOf(e.hex), orig: e.hex, hex: e.hex, letter: '', brand: e }); }
      remap[k] = newIdx.get(key(e));
    });
    const byId = {};
    for (const [id, zb] of Object.entries(z.byId)) {
      const list = [];
      for (const k of zb.list) if (!list.includes(remap[k])) list.push(remap[k]);
      let can = null;
      if (zb.can && list.length > 1) { can = new Uint8Array(zb.can.length); for (let i = 0; i < can.length; i++) can[i] = remap[zb.can[i]]; }
      byId[id] = { can, list };
    }
    let n = 0;
    for (const p of pal) for (const k of (byId[p.id] || { list: [] }).list) if (!cans[k].letter) cans[k].letter = String.fromCharCode(65 + n++);
    return { cans, byId };
  }
  // Rough cost: cans still to buy, and vinyl for every stencil piece.
  const TYPICAL_CAN = { montana: 9.5, rustoleum: 7, rustoleumMore: 7, mtn94: 7.5, krylon: 8, montanaBlack: 8, hardcore: 7.5 }; // US store prices, roughly
  function costOf(c) {
    const key = (c.brand || '').split('+').pop().split('-')[0];
    const can = $('canPrice').value !== '' ? +$('canPrice').value : TYPICAL_CAN[key] || 8;
    const vinyl = +$('vinylPrice').value || 0;
    const cuts = layers.reduce((n, ly) => n + 1 + (ly.masks || []).length, 0) + (baseLayer ? (baseLayer.masks || []).length : 0) + touchups.length;
    const perPiece = c.mat === '12x12' ? 0.5 : c.mat === 'roll' ? Math.max(0.25, G.pieceH / (24 * IN)) : 1;
    return { can, vinyl, cuts, sheets: Math.ceil(cuts * G.tiles.length * perPiece * 10) / 10 };
  }
  const money = v => '$' + v.toFixed(2);
  function costText(sl) {
    const k = sl.cost, buy = sl.items.reduce((n, it) => {
      const have = sl.br && sl.br.mine && it.brand && !it.brand.buy ? it.brand.have || 0 : 0;
      return n + Math.max(0, it.cans - have);
    }, 0);
    const paint = buy * k.can, vinyl = k.sheets * k.vinyl;
    return { buy, paint, vinyl, total: paint + vinyl,
      line: `About ${money(paint + vinyl)}: ${buy} can${buy === 1 ? '' : 's'} to buy × ${money(k.can)} = ${money(paint)}, vinyl ${k.sheets} sheet${k.sheets === 1 ? '' : 's'} (${k.cuts} stencil${k.cuts === 1 ? '' : 's'} × ${G.tiles.length} piece${G.tiles.length === 1 ? '' : 's'}) = ${money(vinyl)}` };
  }
  // What to buy: each paint, roughly how many cans, and where it's used.
  function shoppingList(c) {
    const br = brandColors(c.brand, c.minePrefer), m2 = px => px / (G.ppm * G.ppm) / 1e6, items = new Map();
    const add = (cn, px, coats, use) => {
      const b = cn.brand && !cn.custom ? cn.brand : null, k = b ? brandName(b) : cn.hex;
      let it = items.get(k);
      if (!it) { it = { name: b ? brandName(b) : `color ${cn.hex}`, hex: cn.hex, brand: b, area: 0, use: [] }; items.set(k, it); }
      it.area += m2(px) * coats;
      if (!it.use.includes(use)) it.use.push(use);
    };
    const N = G.W * G.H, count = (ly, k) => { const zb = Z && Z.byId[ly.p.id]; let n = 0; for (let i = 0; i < N; i++) if (ly.open[i] && (!zb || !zb.can || zb.can[i] === k)) n++; return n; };
    if (baseLayer) {
      const cs = layerCans(baseLayer);
      add(cs[0], N, 2, 'base coat');
      (baseLayer.masks || []).forEach(mk => add(mk.can, mk.m.reduce((a, b) => a + b, 0) * 1.5, 1, `base coat mask ${mk.can.letter}`));
    }
    for (const ly of layers) {
      const cs = layerCans(ly), zb = Z && Z.byId[ly.p.id];
      add(cs[0], ly.open.reduce((a, b) => a + b, 0) * 1.5, 1, `stencil ${ly.index + 1}`);
      if (zb) zb.list.slice(1).forEach(k => add(Z.cans[k], count(ly, k) * 2, 1, `stencil ${ly.index + 1} mask ${Z.cans[k].letter}`));
    }
    for (const tu of touchups) add(tu.can, 0, 1, `touch-up ${tu.index + 1}`);
    const per = br ? br.m2PerCan : 1.5;
    return { br, items: [...items.values()].map(it => ({ ...it, cans: Math.max(1, Math.ceil(it.area / per)) })), cost: costOf(c) };
  }

  // ---------- spray zones ----------
  function zoneOptions(c) {
    const mm = G.ppm;
    return { radius: 0.025 * Math.max(G.W, G.H), maxZones: 4, sameDE: 10, accents: true, accentDE: 25,
      accentMin: Math.round((8 * mm) ** 2), accentClean: Math.max(1, c.minDetail * mm / 2), accentPad: 4 * mm, maxAccents: 3 };
  }
  // Works out each stencil's zones and the paint cans for them. pal: palette entries in paint order.
  function sprayZones(c, sol, pal) {
    const lys = pal.filter(p => !p.skip).map(p => ({ id: p.id, fixed: p.pinned, fixedLab: p.pinned ? Quant.rgbToLab(p.origRgb) : null }));
    const zs = Zones.split(sol, G.W, G.H, bins, lys, zoneOptions(c));
    const limit = c.maxCans === 'auto' ? 0 : Math.max(+c.maxCans, lys.length);
    const cn = Zones.cans(zs, lys, limit, 6);
    const N = G.W * G.H, byId = {};
    for (const ly of lys) {
      const z = zs[ly.id];
      if (!z) continue;
      const canOfZone = z.paints.map((_, k) => cn.item(ly.id, k)), area = {};
      z.paints.forEach((_, k) => { area[canOfZone[k]] = (area[canOfZone[k]] || 0) + z.areas[k]; });
      const list = Object.keys(area).map(Number).sort((a, b) => area[b] - area[a]);
      let can = null;
      if (z.zone && list.length > 1) { can = new Uint8Array(N); for (let i = 0; i < N; i++) can[i] = canOfZone[z.zone[i]]; }
      byId[ly.id] = { can, list };
    }
    // Letters in the order you first pick the can up.
    const cans = cn.list.map(cc => ({ rgb: cc.rgb, orig: hex(cc.rgb), hex: hex(cc.rgb), letter: '' }));
    let n = 0;
    for (const ly of lys) for (const k of (byId[ly.id] || { list: [] }).list) if (!cans[k].letter) cans[k].letter = String.fromCharCode(65 + n++);
    return { cans, byId };
  }
  function applyCanOverrides(z) {
    for (const cn of z.cans) { cn.hex = S.canOverride[cn.orig] || cn.orig; cn.rgb = rgbOf(cn.hex); cn.custom = !!S.canOverride[cn.orig]; }
  }
  // The cans a stencil is sprayed with, biggest zone first (sprayed through the whole stencil).
  const layerCans = ly => (Z && Z.byId[ly.p.id] ? Z.byId[ly.p.id].list.map(k => Z.cans[k]) : [{ rgb: ly.p.rgb, hex: ly.p.hex, letter: '', brand: ly.p.brand, custom: !!ly.p.userHex }]);
  // Paint showing at pixel i through stencil ly.
  function paintAt(ly, i) {
    const zb = Z && Z.byId[ly.p.id];
    if (!zb) return ly.p.rgb;
    return Z.cans[zb.can ? zb.can[i] : zb.list[0]].rgb;
  }
  // Masks for the extra cans of a stencil: a sheet laid over the stencil that opens only where
  // that can goes. Its edges stay inside the can's zone, so the other zones stay covered.
  function zoneMasks(ly, c, minPx) {
    const zb = Z && Z.byId[ly.p.id];
    if (!zb || !zb.can) return [];
    const { W, H } = G, N = W * H, out = [];
    for (const k of zb.list.slice(1)) {
      const own = new Uint8Array(N), region = new Uint8Array(N);
      // Only where this paint actually shows matters: the rest of the stencil's holes are
      // covered by later, darker stencils anyway.
      for (let i = 0; i < N; i++) { if (zb.can[i] === k) { region[i] = 1; if (ly.open[i] && solid[i] === ly.p.id) own[i] = 1; } }
      let m = Stencil.dilate(own, W, H, 5 * G.ppm);
      for (let i = 0; i < N; i++) m[i] &= region[i];
      m = Stencil.close(m, W, H, 3 * G.ppm);
      for (let i = 0; i < N; i++) m[i] = (m[i] & region[i]) | own[i];
      m = Stencil.open(m, W, H, minPx / 2);
      for (let i = 0; i < N; i++) m[i] |= own[i];
      const cm = { ...c, bridgeMode: c.bridgeMode === 'keep' ? 'keep' : 'auto' };
      const mk = { can: Z.cans[k], m, sheets: G.tiles.map(t => buildSheet(m, t, { actions: [] }, cm, Math.max(1.5, c.bridgeWidth * G.ppm), minPx, null)) };
      out.push(mk);
    }
    return out;
  }

  // ---------- bridge touch-up ----------
  // Bridges leave thin unpainted lines. Most run where a later stencil paints over them
  // anyway; the ones still showing at the end get filled through touch-up stencils sprayed
  // last: one per paint that has lines to fill, holes only on those lines.
  let touchups = [], touchLeft = 0;
  function buildTouchups(c) {
    touchLeft = 0;
    if (!c.touchUp || (c.bridgeMode !== 'auto' && c.bridgeMode !== 'assist') || !layers.length) return [];
    const { W, H } = G, N = W * H, minPx = c.minDetail * G.ppm;
    const byId = []; layers.forEach(ly => { for (const id of ly.ids) byId[id] = ly; });
    const groups = new Map(), want = new Int16Array(N).fill(-1); // want: group index each pixel should have
    const gap = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const ly = byId[solid[i]];
      if (!ly) continue;
      const cn = layerCans(ly), col = Z && Z.byId[ly.p.id] ? Z.cans[Z.byId[ly.p.id].can ? Z.byId[ly.p.id].can[i] : Z.byId[ly.p.id].list[0]] : cn[0];
      let g = groups.get(col.hex);
      if (!g) { g = { can: col, idx: groups.size, n: 0 }; groups.set(col.hex, g); }
      want[i] = g.idx;
      if (!ly.want[i] || ly.open[i]) continue;
      let hidden = false;
      for (let j = ly.index + 1; j < layers.length && !hidden; j++) if (layers[j].open[i]) hidden = true;
      if (!hidden) { gap[i] = 1; g.n++; }
    }
    // Group the lines' paints into at most c.touchUp touch-ups: each touch-up uses the paint
    // most of its lines need, and fills only lines whose paint is close to it (ΔE ≤ 22),
    // so a dark line never gets a light paint.
    const pad = Math.max(1, 0.5 * G.ppm), minArea = Math.max(2, (0.5 * G.ppm) ** 2), REACH = 22;
    const gs = [...groups.values()].filter(g => g.n >= minArea).map(g => ({ ...g, lab: Quant.rgbToLab(g.can.rgb) }));
    const dE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const picks = [];
    const left = gs.slice().sort((a, b) => b.n - a.n);
    while (left.length && picks.length < c.touchUp) {
      // the paint that fills the most line pixels among what's left
      let best = null, bn = 0;
      for (const g of left) { const n = left.reduce((s2, h) => s2 + (dE(g.lab, h.lab) <= REACH ? h.n : 0), 0); if (n > bn) { bn = n; best = g; } }
      const mem = left.filter(h => dE(best.lab, h.lab) <= REACH);
      picks.push({ can: best.can, members: new Set(mem.map(h => h.idx)), n: bn });
      for (const h of mem) left.splice(left.indexOf(h), 1);
    }
    touchLeft = left.reduce((s2, h) => s2 + h.n, 0);
    const out = [];
    for (const pk of picks) {
      let m = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (gap[i] && pk.members.has(want[i])) m[i] = 1;
      // a little overlap so the line fills cleanly, but never onto another color group
      m = Stencil.dilate(m, W, H, pad);
      for (let i = 0; i < N; i++) if (!pk.members.has(want[i])) m[i] = 0;
      const tu = { can: pk.can, m, px: pk.n, index: out.length };
      let sheets = null;
      const cm = { ...c, bridgeMode: 'auto' };
      Object.defineProperty(tu, 'sheets', { get: () => sheets || (sheets = G.tiles.map(t => buildSheet(m, t, { actions: [] }, cm, Math.max(1.5, c.bridgeWidth * G.ppm), minPx, null))) });
      out.push(tu);
    }
    return out;
  }

  // ---------- layers ----------
  // The base coat has no stencil, but if it has extra zone paints (say yellow hair on a cream
  // base) those still get masks, laid straight on the base coat.
  let baseLayer = null;
  function buildBaseLayer(c) {
    const p = S.palette.find(q => q.base);
    if (!p) return null;
    const ly = { p, base: true, index: -1, open: new Uint8Array(G.W * G.H).fill(1), sheets: [], loose: 0, bridgeCount: 0 };
    let masks = null;
    Object.defineProperty(ly, 'masks', { get: () => masks || (masks = zoneMasks(ly, c, c.minDetail * G.ppm)) });
    return ly;
  }

  function buildLayers(c) {
    const { W, H } = G, N = W * H, K = S.palette.length;
    // Neighbouring stencils that came out with the very same single can (it happens with a
    // short list of paints) are one stencil: cutting and spraying both would be wasted work.
    const order = [], rank = new Int16Array(K).fill(-1), oneCan = p => {
      const zb = Z && Z.byId[p.id];
      return zb ? (zb.list.length === 1 ? Z.cans[zb.list[0]].hex : null) : p.hex;
    };
    for (const p of S.palette) {
      p.sameAs = null;
      if (p.skip || p.base) continue;
      const prev = order[order.length - 1], h = oneCan(p);
      if (prev && h && oneCan(prev.p) === h) { prev.ids.push(p.id); p.sameAs = prev.p.id; rank[p.id] = order.length - 1; continue; }
      order.push({ p, ids: [p.id] }); rank[p.id] = order.length - 1;
    }
    const minPx = c.minDetail * G.ppm, bridgePx = Math.max(1.5, c.bridgeWidth * G.ppm);
    return order.map(({ p, ids }, k) => {
      let m = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        const rk = rank[solid[i]];
        m[i] = c.layerMode === 'stacked' ? (rk >= k ? 1 : 0) : (rk === k ? 1 : 0);
      }
      m = Stencil.open(m, W, H, minPx / 2);
      m = Stencil.close(m, W, H, minPx / 2);
      const want = m.slice(); // what this stencil would open with no bridges
      for (const a of p.actions) {
        if (a.type === 'bridge') Stencil.thickLine(m, W, H, a.x1 * W, a.y1 * H, a.x2 * W, a.y2 * H, bridgePx / 2, 0, null);
      }
      let cover = null;
      if (c.layerMode === 'stacked' && k < order.length - 1) {
        cover = new Uint8Array(N);
        for (let i = 0; i < N; i++) cover[i] = rank[solid[i]] > k ? 1 : 0;
      }
      const ly = { p, ids, index: k, want, open: new Uint8Array(N), islands: new Uint8Array(N), bridges: new Uint8Array(N), sheets: [], loose: 0, bridgeCount: 0 };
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
      // Masks are only worked out when needed (painting steps, mask view, export).
      let masks = null;
      Object.defineProperty(ly, 'masks', { get: () => masks || (masks = zoneMasks(ly, c, minPx)) });
      return ly;
    });
  }

  function buildSheet(m, t, p, c, bridgePx, minPx, cover) {
    const tw = t.x1 - t.x0, th = t.y1 - t.y0, SW = t.sx1 - t.sx0, SH = t.sy1 - t.sy0, { ox, oy } = t;
    const s = new Uint8Array(SW * SH);
    for (let y = 0; y < th; y++) s.set(m.subarray((t.y0 + y) * G.W + t.x0, (t.y0 + y) * G.W + t.x1), (y + oy) * SW + ox);
    if (c.weedClean) {
      // Clean up hard-to-weed bits: holes thinner than the smallest detail close up, then
      // vinyl strips that thin are cut away (that spot gets this layer's paint).
      const r = Math.max(1, Math.round(c.minDetail * G.ppm / 2));
      let o = dilateSq(erodeSq(s, SW, SH, r), SW, SH, r);
      o = erodeSq(dilateSq(o, SW, SH, r), SW, SH, r);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const i = (y + oy) * SW + x + ox; s[i] = o[i]; }
    }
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
      const kPrep = JSON.stringify([S.imgId, S.crop, G.W, G.H, c.brightness, c.contrast, c.saturation, c.smoothing, S.markVersion, S.bgVersion]);
      if (kPrep !== keys.prep) {
        imp = importantMask();
        prep = prepare(c);
        bins = Quant.makeBins(prep, G.W * G.H, imp, IMPORTANT_WEIGHT, outside);
        keys.prep = kPrep; keys.quant = null;
      }
      const pins = pinColors();
      const kQuant = JSON.stringify([kPrep, c.nColors, c.colorStyle, c.colorStyle === 'value' && c.zones, pins, c.nColors === 'auto' ? c.accuracy : 0]);
      if (kQuant !== keys.quant) { quant = chooseColors(c, pins); keys.quant = kQuant; keys.assign = null; }
      const kAssign = JSON.stringify([kQuant, S.areaVersion, S.pins.map(p => !!p.areaUsed)]);
      if (kAssign !== keys.assign) {
        const a = assignPixels(quant);
        labels = a.labels; forcedCounts = a.counts;
        updatePalette(a.q);
        keys.assign = kAssign; keys.clean = null;
      }
      const kClean = JSON.stringify([kAssign, c.minDetail, c.bgFill]);
      if (kClean !== keys.clean) {
        solid = cleanLabels(labels, c.minDetail * G.ppm, quant.colors.length);
        if (outside) for (let i = 0; i < solid.length; i++) if (outside[i]) solid[i] = 255; // no paint where there's no photo
        if (bgMask && c.bgFill === 'dark') {
          let dk = -1;
          for (let id = 0; id < (quant.K0 || quant.colors.length); id++) if (dk < 0 || quant.lightness[id] < quant.lightness[dk]) dk = id;
          if (dk >= 0) for (let i = 0; i < solid.length; i++) if (bgMask[i]) solid[i] = dk;
        }
        keys.clean = kClean;
      }
      pickBase(S.palette, solid, c);
      farPaints = 0;
      brandPalette(c);
      if (c.zones) farPaints = 0; // with zones the cans are what's sprayed, counted below
      const kZones = JSON.stringify([kClean, c.zones, c.maxCans, c.brand, mineKey(c.brand) ? [MyPaints.encode(), c.minePrefer] : 0, S.palette.map(p => [p.id, p.skip, p.base, p.pinned && p.origRgb])]);
      if (kZones !== keys.zones) { Z = c.zones ? brandZones(sprayZones(c, solid, S.palette), c, S.palette) : null; keys.zones = kZones; keys.far = farPaints; }
      else if (c.zones) farPaints += keys.far || 0;
      if (Z) applyCanOverrides(Z);
      layers = buildLayers(c);
      baseLayer = buildBaseLayer(c);
      touchups = buildTouchups(c);
      $('exportZip').disabled = $('printSheet').disabled = $('showOptions').disabled = layers.length === 0; $('findBg').disabled = $('findFaces').disabled = false; $('saveProject').disabled = false;
      render();
      const loose = layers.reduce((n, l) => n + l.loose, 0);
      const sheets = G.tiles.length;
      const nf = layers.filter(l => l.p.pinned).length, nb = layers.length - nf;
      let msg = `${nb} stencil${nb === 1 ? '' : 's'}`;
      if (c.nColors === 'auto') msg += ` (auto)`;
      if (nf) msg += ` + ${nf} forced color${nf === 1 ? '' : 's'}`;
      if (S.palette.some(p => p.base)) msg += ' + base coat';
      if (touchups.length) msg += ` + ${touchups.length} touch-up${touchups.length === 1 ? '' : 's'}`;
      const none = S.pins.map((p, i) => p.slot >= 0 && forcedCounts && !forcedCounts[quant.K0 + p.slot] ? i + 1 : 0).filter(Boolean);
      const tot = forcedCounts ? forcedCounts.reduce((a, b) => a + b, 0) : 0;
      const wide = S.pins.map((p, i) => p.slot >= 0 && !p.areaUsed && forcedCounts && forcedCounts[quant.K0 + p.slot] > 0.04 * tot ? i + 1 : 0).filter(Boolean);
      let warn = '';
      if (mineKey(c.brand) && !MyPaints.load().length) warn += ` · My paints is empty: click “My paints…” to scan or add your cans${c.brand === 'mine' ? '' : ' (using only cans to buy for now)'}`;
      else if (c.brand === 'mine' && farPaints) warn += ` · ${farPaints} paint${farPaints === 1 ? ' has' : 's have'} no close match in your cans`;
      const leftMM = touchLeft / (G.ppm * G.ppm * Math.max(0.5, c.bridgeWidth));
      if (leftMM > 50) warn += ` · about ${Math.round(leftMM / 25.4)} in of bridge lines stay unpainted: another touch-up fills more`;
      if (wide.length) warn += ` · must-have ${wide.join(', ')} spreads over much of the picture: click “everywhere ✎” to paint where it belongs`;
      if (none.length) warn += ` · must-have ${none.join(', ')} found nothing like it${S.pins.some(p => p.areaUsed) ? ' in its area' : ''}`;
      if (sheets > 1) msg += ` × ${sheets} sheets each`;
      if (loose) msg += ` · ${loose} loose piece${loose === 1 ? '' : 's'} to fix (red)`;
      msg += warn + ` · ${Math.round(performance.now() - t0)} ms`;
      if (S.faceNote) { msg += ` · ${S.faceNote}`; S.faceNote = null; }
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
    limitZoom();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#7d828b'; ctx.fillRect(0, 0, L.W, L.H);
    ctx.setTransform(S.pz.z, 0, 0, S.pz.z, -S.pz.x * S.pz.z, -S.pz.y * S.pz.z);
    ctx.imageSmoothingEnabled = S.pz.z < 3; // zoomed in: show the real photo pixels
    ctx.save();
    ctx.fillStyle = c.canvasColor; ctx.fillRect(L.pad, L.pad, L.cw, L.ch);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(S.img, ph.x, ph.y, ph.w, ph.h);
    if (S.mark && S.markVersion && S.tool !== 'area') { ctx.globalAlpha = 0.45; ctx.drawImage(S.mark, ph.x, ph.y, ph.w, ph.h); ctx.globalAlpha = 1; }
    if (S.bg && S.bgVersion) drawBg(ph);
    if (S.tool === 'area') S.pins.forEach((pin, i) => { if (pin.area && pin.areaUsed) drawArea(pin, ph, i === S.areaPin); });
    // Dim what falls off the canvas.
    ctx.fillStyle = 'rgba(30,32,36,.62)';
    ctx.beginPath(); ctx.rect(0, 0, L.W, L.H); ctx.rect(L.pad, L.pad, L.cw, L.ch); ctx.fill('evenodd');
    const lw = Math.max(1 / S.pz.z, pzk() * 1.5);
    ctx.lineWidth = lw * 2; ctx.strokeStyle = '#fff'; ctx.strokeRect(L.pad, L.pad, L.cw, L.ch);
    ctx.fillStyle = '#fff'; ctx.font = `${13 * pzk()}px system-ui`; ctx.textBaseline = 'bottom';
    ctx.fillText(`Your canvas: ${fmtLen(toMM(c.width, c.units), c.units)} × ${fmtLen(toMM(c.height, c.units), c.units)}`, L.pad, L.pad - 6 * pzk());
    if (S.tool === 'crop') {
      ctx.setLineDash([8 * lw, 6 * lw]); ctx.lineWidth = lw; ctx.strokeStyle = '#ffd23f';
      ctx.strokeRect(ph.x, ph.y, ph.w, ph.h); ctx.setLineDash([]);
      const hs = handleSize();
      ctx.fillStyle = '#ffd23f'; ctx.strokeStyle = '#000'; ctx.lineWidth = hs / 6;
      for (const [hx, hy] of photoCorners(ph)) { ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs); ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs); }
    }
    ctx.restore();
    drawPins(ph);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = true;
    if (!tmpCrop) syncPhotoSize();
  }
  // A must-have color's area: stripes in its color and white, so it shows on any photo.
  // The flat background, shown as blue stripes over the photo.
  function drawBg(ph) {
    const t = document.createElement('canvas'); t.width = S.bg.width; t.height = S.bg.height;
    const x = t.getContext('2d'), st = document.createElement('canvas'); st.width = st.height = 12;
    const sx = st.getContext('2d');
    sx.fillStyle = 'rgba(40,120,255,.55)'; sx.fillRect(0, 0, 12, 12);
    sx.strokeStyle = 'rgba(255,255,255,.7)'; sx.lineWidth = 2; sx.beginPath(); sx.moveTo(0, 12); sx.lineTo(12, 0); sx.stroke();
    x.drawImage(S.bg, 0, 0); x.globalCompositeOperation = 'source-in';
    x.fillStyle = x.createPattern(st, 'repeat'); x.fillRect(0, 0, t.width, t.height);
    ctx.save(); ctx.globalAlpha = S.tool === 'bg' ? 0.85 : 0.5; ctx.drawImage(t, ph.x, ph.y, ph.w, ph.h); ctx.restore();
  }
  // ---------- faces ----------
  // Faces are found with pico.js (MIT, runs in the browser, loaded only when needed) and
  // marked important, so they get more color detail and no speckle clean-up. The photo is
  // also searched turned a little each way, since faces on stage are often tilted.
  const loadScript = src => new Promise((res, rej) => { const el = document.createElement('script'); el.src = src; el.onload = res; el.onerror = rej; document.head.append(el); });
  let picoCls = null;
  async function detectFaces(img) {
    if (!picoCls) {
      await loadScript('js/vendor/pico.js?v=1'); await loadScript('js/vendor/facefinder.js?v=1');
      picoCls = pico.unpack_cascade(Uint8Array.from(atob(window.PICO_FACEFINDER), ch => ch.charCodeAt(0)));
    }
    const sc = Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight)), W = Math.round(img.naturalWidth * sc), H = Math.round(img.naturalHeight * sc);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d', { willReadFrequently: true }), found = [];
    for (const deg of [0, -20, 20, -35, 35]) {
      const th = deg * Math.PI / 180;
      x.setTransform(1, 0, 0, 1, 0, 0); x.fillStyle = '#808080'; x.fillRect(0, 0, W, H);
      x.translate(W / 2, H / 2); x.rotate(th); x.drawImage(img, -W / 2, -H / 2, W, H);
      const d = x.getImageData(0, 0, W, H).data, g = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) g[i] = (2 * d[i * 4] + 7 * d[i * 4 + 1] + d[i * 4 + 2]) / 10;
      let dets = pico.run_cascade({ pixels: g, nrows: H, ncols: W, ldim: W }, picoCls, { shiftfactor: 0.1, minsize: Math.max(24, Math.min(W, H) / 20), maxsize: 1000, scalefactor: 1.1 });
      dets = pico.cluster_detections(dets, 0.2);
      for (const [r, c, size, q] of dets) {
        const dx = c - W / 2, dy = r - H / 2;
        const ox = dx * Math.cos(th) + dy * Math.sin(th), oy = -dx * Math.sin(th) + dy * Math.cos(th);
        found.push({ u: (ox + W / 2) / W, v: (oy + H / 2) / H, s: size / Math.max(W, H), q, deg });
      }
    }
    found.sort((a, b) => b.q - a.q);
    const best = found.length ? found[0].q : 0, keep = [];
    for (const f of found) {
      if (f.q < Math.max(8, best * 0.45)) continue;
      if (keep.some(k => Math.hypot((k.u - f.u) * W, (k.v - f.v) * H) < 0.6 * Math.max(k.s, f.s) * Math.max(W, H))) continue;
      keep.push(f);
    }
    return keep;
  }
  async function markFaces(auto) {
    if (!S.img) return;
    const img = S.img;
    let faces;
    try { faces = await detectFaces(img); } catch (e) { if (!auto) setStatus("Couldn't load the face finder."); return; }
    if (img !== S.img) return; // another photo was opened meanwhile
    if (!faces.length) { if (!auto) setStatus('No face found. Use Mark important on the Photo tab to paint over faces yourself.'); return; }
    const m = S.mark.getContext('2d'), M = Math.max(S.mark.width, S.mark.height);
    m.save(); m.fillStyle = 'rgb(255,40,90)';
    for (const f of faces) {
      m.beginPath();
      m.ellipse(f.u * S.mark.width, f.v * S.mark.height, 0.62 * f.s * M, 0.8 * f.s * M, -f.deg * Math.PI / 180, 0, 2 * Math.PI);
      m.fill();
    }
    m.restore();
    S.markVersion++;
    if (S.view.type === 'photo') drawPhoto();
    updateViewBar(); schedule(0);
    S.faceNote = `Found ${faces.length} face${faces.length === 1 ? '' : 's'} and marked ${faces.length === 1 ? 'it' : 'them'} important (pink on the Photo tab) for extra detail. Use Erase marks to take a wrong one back.`;
  }

  // Find the background: grow from the photo's edges over pixels that change gently and
  // stay close to the edge colors. Paint over the result to fix what it got wrong.
  function findBackground() {
    if (!S.img) return;
    const bg = bgCanvas(), W = bg.width, H = bg.height, N = W * H;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(S.img, 0, 0, W, H);
    const d = cx.getImageData(0, 0, W, H).data, lab = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { const L = Quant.rgbToLab([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]); lab[i * 3] = L[0]; lab[i * 3 + 1] = L[1]; lab[i * 3 + 2] = L[2]; }
    // smooth a little so grain and noise don't stop the fill
    const sm = new Float32Array(N * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) {
      let a = 0, n = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) { a += lab[(yy * W + xx) * 3 + k]; n++; } }
      sm[(y * W + x) * 3 + k] = a / n;
    }
    const tol = +$('bgTol').value, step = 2 + tol / 6;
    const edge = []; for (let x = 0; x < W; x++) edge.push(x, (H - 1) * W + x); for (let y = 0; y < H; y++) edge.push(y * W, y * W + W - 1);
    // the most common edge color is the background's
    const groups = [];
    for (const i of edge) {
      let g = groups.find(g => Math.hypot(g.L - sm[i * 3], g.a - sm[i * 3 + 1], g.b - sm[i * 3 + 2]) < tol);
      if (!g) groups.push(g = { L: sm[i * 3], a: sm[i * 3 + 1], b: sm[i * 3 + 2], n: 0 });
      g.n++;
    }
    groups.sort((p, q) => q.n - p.n);
    const keep = groups.filter(g => g.n >= 0.08 * edge.length);
    const near = i => keep.some(g => Math.hypot(g.L - sm[i * 3], g.a - sm[i * 3 + 1], g.b - sm[i * 3 + 2]) < tol * 1.6);
    const m = new Uint8Array(N), st = [];
    for (const i of edge) if (!m[i] && near(i)) { m[i] = 1; st.push(i); }
    while (st.length) {
      const i = st.pop(), x = i % W, y = (i / W) | 0;
      for (const [xx, yy] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (m[j]) continue;
        if (Math.hypot(sm[i * 3] - sm[j * 3], sm[i * 3 + 1] - sm[j * 3 + 1], sm[i * 3 + 2] - sm[j * 3 + 2]) > step || !near(j)) continue;
        m[j] = 1; st.push(j);
      }
    }
    const out = new ImageData(W, H);
    for (let i = 0; i < N; i++) if (m[i]) { out.data[i * 4] = 40; out.data[i * 4 + 1] = 120; out.data[i * 4 + 2] = 255; out.data[i * 4 + 3] = 255; }
    const bx = bg.getContext('2d');
    bx.clearRect(0, 0, W, H); bx.putImageData(out, 0, 0);
    S.bgVersion++;
    S.view = { type: 'photo' }; S.tool = 'bg';
    const pct = Math.round(m.reduce((a, b) => a + b, 0) / N * 100);
    drawPhoto(); updateViewBar(); renderTabs(); schedule(0);
    setStatus(pct ? `Found the background (${pct}% of the photo, blue stripes). Brush over anything it missed; tick erase to take parts back.` : 'Couldn\'t find a plain background. Paint it with the Background brush instead.');
  }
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
  // Photo tab view zoom (only how it's shown: the photo's place on the canvas doesn't change).
  // S.pz.z = magnification, S.pz.x/y = the layout point at the canvas's top-left corner.
  const pzk = () => cssToCanvas() / S.pz.z; // layout units per screen pixel
  const handleSize = () => 12 * pzk();
  const unzoom = p => ({ x: S.pz.x + p.x / S.pz.z, y: S.pz.y + p.y / S.pz.z });
  function limitZoom() {
    const L = S.photoLayout || photoLayout(), z = S.pz.z = clamp(S.pz.z, 1, 24);
    S.pz.x = clamp(S.pz.x, 0, L.W - L.W / z); S.pz.y = clamp(S.pz.y, 0, L.H - L.H / z);
  }
  // Zoom the view by f about canvas point (px, py) (canvas pixels).
  function zoomView(f, px, py) {
    const a = unzoom({ x: px, y: py });
    S.pz.z *= f;
    S.pz.z = clamp(S.pz.z, 1, 24);
    S.pz.x = a.x - px / S.pz.z; S.pz.y = a.y - py / S.pz.z;
    limitZoom(); drawPhoto(); updateViewBar();
  }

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

  // Jump to the Photo tab with the Color area brush set to must-have color i.
  function paintAreaFor(i) {
    S.view = { type: 'photo' }; S.tool = 'area'; S.areaPin = i; canvas.style.cursor = 'crosshair';
    render(); updateViewBar();
  }

  function drawPins(ph) {
    const r = Math.max(6, canvas.width / 90) / S.pz.z;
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
    const img = paintedImage();
    ctx.putImageData(img, 0, 0);
    base = img;
    drawTileLines();
  }
  function paintedImage() {
    const { W, H } = G;
    const img = new ImageData(W, H), d = img.data, cc = bareRGB(ctl());
    for (let i = 0; i < W * H; i++) { d[i * 4] = cc[0]; d[i * 4 + 1] = cc[1]; d[i * 4 + 2] = cc[2]; d[i * 4 + 3] = 255; }
    if (baseLayer) for (let i = 0; i < W * H; i++) if (solid[i] === baseLayer.p.id) { const q = paintAt(baseLayer, i); d[i * 4] = q[0]; d[i * 4 + 1] = q[1]; d[i * 4 + 2] = q[2]; }
    for (const ly of layers) {
      const o = ly.open;
      for (let i = 0; i < W * H; i++) if (o[i]) { const q = paintAt(ly, i); d[i * 4] = q[0]; d[i * 4 + 1] = q[1]; d[i * 4 + 2] = q[2]; }
    }
    for (const tu of touchups) { const q = tu.can.rgb; for (let i = 0; i < W * H; i++) if (tu.m[i]) { d[i * 4] = q[0]; d[i * 4 + 1] = q[1]; d[i * 4 + 2] = q[2]; } }
    return img;
  }
  // ---------- printable test sheet ----------
  // A letter-size page: the painted result, every stencil small, and the paints, so you can
  // check the look and colors (markers, paint chips) before cutting any vinyl.
  function printSheet() {
    if (!layers.length) return;
    const c = ctl(), url = img => { const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; cv.getContext('2d').putImageData(img, 0, 0); return cv.toDataURL('image/png'); };
    const stencilUrl = (ly, mk) => { const img = new ImageData(G.W, G.H); stencilPixels(ly, img.data, G.W, G.H, false, mk); return url(img); };
    const nm = cn => `${cn.letter ? cn.letter + ' ' : ''}${cn.brand && !cn.custom ? escHtml(brandName(cn.brand)) + ' ' : ''}${cn.hex}`;
    const sw = hx => `<span class="sw" style="background:${hx}"></span>`;
    const cards = [];
    if (baseLayer) cards.push(`<div class="card"><div class="base" style="background:${hex(bareRGB(c))}"></div><p><b>Base coat</b><br>${layerCans(baseLayer).map(cn => sw(cn.hex) + nm(cn)).join('<br>')}</p></div>`);
    for (const ly of layers) {
      cards.push(`<div class="card"><img src="${stencilUrl(ly, null)}"><p><b>Stencil ${ly.index + 1}</b><br>${layerCans(ly).map(cn => sw(cn.hex) + nm(cn)).join('<br>')}</p></div>`);
    }
    touchups.forEach(tu => cards.push(`<div class="card"><p><b>Touch-up ${tu.index + 1}</b><br>${sw(tu.can.hex)}${nm(tu.can)}</p></div>`));
    const sl = shoppingList(c), wIn = G.wMM / IN, hIn = G.hMM / IN, scale = Math.max(wIn / 4.6, hIn / 4.9);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Test sheet: ${escHtml(S.name)}</title><style>
      @page { size: letter; margin: 0.4in; }
      body { font: 11px/1.35 system-ui, sans-serif; color: #111; margin: 0; padding: 12px; }
      h1 { font-size: 16px; margin: 0 0 4px; } .muted { color: #555; }
      .top { display: flex; gap: 14px; align-items: flex-start; }
      .top img { width: ${(wIn / scale).toFixed(2)}in; height: ${(hIn / scale).toFixed(2)}in; border: 1px solid #999; image-rendering: pixelated; }
      .grid { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
      .card { width: 1.1in; break-inside: avoid; } .card img, .card .base { width: 1.1in; height: ${(1.1 * hIn / wIn).toFixed(2)}in; border: 1px solid #999; display: block; }
      .card p { margin: 3px 0 0; font-size: 9px; }
      .sw { display: inline-block; width: 10px; height: 10px; border: 1px solid #666; margin-right: 4px; vertical-align: -1px; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      img, .base { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      ul { padding-left: 16px; margin: 4px 0; } button { font: inherit; padding: 6px 14px; margin-bottom: 8px; }
      @media print { button { display: none; } }
    </style></head><body>
      <button onclick="print()">Print</button>
      <h1>Test sheet: ${escHtml(S.name)}</h1>
      <p class="muted">${fmtLen(G.wMM, 'in')} × ${fmtLen(G.hMM, 'in')} picture, shown at 1:${scale.toFixed(1)}. ${layers.length} stencil${layers.length === 1 ? '' : 's'}${baseLayer ? ' + base coat' : ''}${touchups.length ? ` + ${touchups.length} touch-up${touchups.length === 1 ? '' : 's'}` : ''}. Color in the stencils with markers or paint chips to check the look before cutting. Printer colors are only close to real paint.</p>
      <div class="top"><img src="${url(paintedImage())}">
        <div><b>Paints${sl.br ? ` (${escHtml(sl.br.label)})` : ''}</b><ul>${sl.items.map(it => `<li>${sw(it.hex)}${escHtml(it.name)}: ${escHtml(it.use.join(', '))}</li>`).join('')}</ul>
        <p>${escHtml(costText(sl).line)}</p></div></div>
      <div class="grid">${cards.join('')}</div>
      <p class="muted">Stencil pictures: color = holes you spray through. Made with Stencil Maker.</p>
    </body></html>`;
    const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank');
    if (!w) setStatus('Your browser blocked the test sheet window: allow pop-ups for this page and try again.');
  }

  // Stencil material is drawn hatched, in a gray that contrasts with the paint, so the holes
  // (shown in the paint color) stand out.
  function sheetColors(rgb) {
    const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    return lum > 140 ? [[62, 66, 74], [84, 89, 98]] : [[214, 218, 224], [190, 195, 203]];
  }
  // The stencil, its holes colored by the paint that goes through each part of it.
  // mask (optional): a zone mask; then its holes are drawn in that mask's paint instead.
  // Weeding check: spots narrower than the smallest detail. 1 = a thin strip of vinyl that
  // can tear or lift while weeding, 2 = a thin or tiny hole that's fiddly to weed out.
  const WEED_VINYL = [255, 0, 200], WEED_HOLE = [0, 170, 255];
  function erodeSq(m, W, H, r) {
    let a = m;
    for (let k = 0; k < r; k++) {
      const b = a.slice(); // edge pixels stay as they are
      for (let y = 1; y < H - 1; y++) for (let x = 1, i = y * W + 1; x < W - 1; x++, i++)
        b[i] = a[i] & a[i - 1] & a[i + 1] & a[i - W] & a[i + W] & a[i - W - 1] & a[i - W + 1] & a[i + W - 1] & a[i + W + 1];
      a = b;
    }
    return a;
  }
  const dilateSq = (m, W, H, r) => { const inv = m.map(v => 1 - v); return erodeSq(inv, W, H, r).map(v => 1 - v); };
  function weedMap(open, W, H) {
    const r = Math.max(1, Math.round(ctl().minDetail * G.ppm / 2));
    const vinyl = open.map(v => 1 - v);
    const keptV = dilateSq(erodeSq(vinyl, W, H, r), W, H, r), keptO = dilateSq(erodeSq(open, W, H, r), W, H, r);
    const out = new Uint8Array(W * H);
    let nv = 0, nh = 0;
    for (let i = 0; i < out.length; i++) {
      if (vinyl[i] && !keptV[i]) { out[i] = 1; nv++; } else if (open[i] && !keptO[i]) { out[i] = 2; nh++; }
    }
    // count spots, not pixels
    const spots = v => { const seen = new Uint8Array(out.length); let n = 0;
      for (let i = 0; i < out.length; i++) if (out[i] === v && !seen[i]) { n++; const st = [i]; seen[i] = 1;
        while (st.length) { const j = st.pop(), x = j % W; for (const q of [j - 1, j + 1, j - W, j + W]) if (q >= 0 && q < out.length && Math.abs(q % W - x) <= 1 && out[q] === v && !seen[q]) { seen[q] = 1; st.push(q); } } }
      return n; };
    return { out, vinylSpots: nv ? spots(1) : 0, holeSpots: nh ? spots(2) : 0 };
  }
  function layerWeed(ly, mask) {
    const k = JSON.stringify([mask ? ly.masks.indexOf(mask) : -1, ctl().minDetail]);
    ly.weedCache = ly.weedCache || {};
    if (!ly.weedCache[k]) ly.weedCache[k] = weedMap(mask ? mask.m : ly.open, G.W, G.H);
    return ly.weedCache[k];
  }
  function stencilPixels(ly, d, W, H, showIssues, mask) {
    const cans = layerCans(ly), dark = cans.reduce((s, c) => s + 0.299 * c.rgb[0] + 0.587 * c.rgb[1] + 0.114 * c.rgb[2], 0) / cans.length;
    const [m0, m1] = sheetColors(mask ? mask.can.rgb : [dark, dark, dark]), loose = showIssues && ly.loose;
    const open = mask ? mask.m : ly.open, wd = showIssues && S.weed ? layerWeed(ly, mask).out : null;
    for (let y = 0, i = 0; y < H; y++) {
      for (let x = 0; x < W; x++, i++) {
        const c = wd && wd[i] ? (wd[i] === 1 ? WEED_VINYL : WEED_HOLE) : showIssues && !mask && ly.bridges[i] ? BRIDGE : open[i] ? (mask ? mask.can.rgb : paintAt(ly, i)) : loose && !mask && ly.islands[i] ? ISLAND : (x + y) % 14 < 3 ? m1 : m0;
        d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
      }
    }
  }
  function drawLayer(ly, line) {
    const { W, H } = G;
    setSize(W, H);
    if (!line) {
      const img = ctx.createImageData(W, H), mk = S.view.mask ? (ly.masks || [])[S.view.mask - 1] : null;
      stencilPixels(ly, img.data, W, H, true, mk);
      base = img;
    }
    ctx.putImageData(base, 0, 0);
    drawTileLines(`Stencil ${ly.index + 1}${S.view.mask && ly.masks[S.view.mask - 1] ? ` mask ${ly.masks[S.view.mask - 1].can.letter}` : ''}`);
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
  function paintImage(sol, pal, c, z) {
    const { W, H } = G, img = new ImageData(W, H), d = img.data, cc = bareRGB(c, pal, z), byId = [];
    for (const p of pal) byId[p.id] = p.skip ? cc : p.rgb;
    for (let i = 0; i < W * H; i++) {
      const id = sol[i], zb = z && id !== 255 && z.byId[id];
      const col = zb ? z.cans[zb.can ? zb.can[i] : zb.list[0]].rgb : (id !== 255 && byId[id]) || cc;
      d[i * 4] = col[0]; d[i * 4 + 1] = col[1]; d[i * 4 + 2] = col[2]; d[i * 4 + 3] = 255;
    }
    return img;
  }
  function computeAlt(c) {
    const drop = $('cmpWhat').value, noMarks = drop !== 'pins', noPins = drop !== 'marks';
    const key = JSON.stringify([keys.prep, drop, noPins ? 0 : [pinColors(), S.areaVersion, S.pins.map(p => !!p.areaUsed)], c.nColors, c.colorStyle, c.accuracy, c.minDetail, c.canvasColor, c.baseCoat, c.layerMode, c.zones, c.maxCans]);
    if (alt.key === key) return alt;
    const sv = { imp, prep, bins, quant, at: S.autoTrace };
    try {
      const pins = noPins ? [] : pinColors();
      if (noMarks) { imp = null; prep = prepare(c); bins = Quant.makeBins(prep, G.W * G.H, null, 1, outside); }
      quant = chooseColors(c, pins);
      const am = areaMasks, fc = forcedCounts, a = assignPixels(quant);
      areaMasks = am; forcedCounts = fc;
      const pal = a.q.colors.map((rgb, id) => ({ id, rgb, L: quant.lightness[id], pinned: quant.pinned[id], skip: false })).sort((x, y) => y.L - x.L);
      const lab = a.labels;
      const sol = cleanLabels(lab, c.minDetail * G.ppm, quant.colors.length);
      if (outside) for (let i = 0; i < sol.length; i++) if (outside[i]) sol[i] = 255;
      pickBase(pal, sol, c);
      alt = { key, img: paintImage(sol, pal, c, c.zones ? sprayZones(c, sol, pal) : null), n: pal.length };
    } finally {
      imp = sv.imp; prep = sv.prep; bins = sv.bins; quant = sv.quant; S.autoTrace = sv.at;
    }
    return alt;
  }
  // ---------- show me 3 options ----------
  // The painted result with k photo layers (everything else as set now), plus its counts.
  function optionFor(c0, k) {
    const c = { ...c0, nColors: String(k) };
    const sv = { quant, at: S.autoTrace, am: areaMasks, fc: forcedCounts, far: farPaints };
    try {
      quant = chooseColors(c, pinColors());
      const a = assignPixels(quant);
      const pal = a.q.colors.map((rgb, id) => ({ id, rgb, origRgb: rgb, hex: hex(rgb), L: quant.lightness[id], pinned: quant.pinned[id], skip: false })).sort((x, y) => y.L - x.L);
      const sol = cleanLabels(a.labels, c.minDetail * G.ppm, quant.colors.length);
      if (outside) for (let i = 0; i < sol.length; i++) if (outside[i]) sol[i] = 255;
      pickBase(pal, sol, c);
      const br = brandColors(c.brand, c.minePrefer);
      let z = null;
      if (c.zones) z = brandZones(sprayZones(c, sol, pal), c, pal);
      else if (br) assignBrand(br, pal.map(p => p.rgb)).forEach((e, i) => { pal[i].rgb = rgbOf(e.hex); });
      const used = new Set(sol);
      const stencils = pal.filter(p => !p.base && !p.skip && used.has(p.id)).length;
      const cans = z ? z.cans.filter(cn => cn.letter).length : pal.filter(p => !p.skip && used.has(p.id)).length;
      return { k, img: paintImage(sol, pal, c, z), stencils, cans, base: pal.some(p => p.base) };
    } finally {
      quant = sv.quant; S.autoTrace = sv.at; areaMasks = sv.am; forcedCounts = sv.fc; farPaints = sv.far;
    }
  }
  async function showOptions() {
    if (!S.img || !quant) return;
    const c = ctl(), now = quant.K0 || quant.colors.length;
    let ks = [now - 1, now, now + 1];
    if (ks[0] < 2) ks = [2, 3, 4]; else if (ks[2] > 10) ks = [8, 9, 10];
    const box = $('optionsBox'), row = box.querySelector('.opts');
    row.innerHTML = ''; box.hidden = false;
    box.querySelector('p').textContent = 'Working out 3 options…';
    for (const k of ks) {
      await new Promise(r => setTimeout(r, 20));
      const o = optionFor(c, k), cv = document.createElement('canvas');
      cv.width = o.img.width; cv.height = o.img.height; cv.getContext('2d').putImageData(o.img, 0, 0);
      const card = document.createElement('button');
      card.className = 'opt' + (k === now ? ' cur' : '');
      card.append(cv);
      const cap = document.createElement('span');
      cap.innerHTML = `<b>${k} layers${k === now ? ' (now)' : ''}</b><br>${o.stencils} stencil${o.stencils === 1 ? '' : 's'}${o.base ? ' + base coat' : ''} · ${o.cans} paint${o.cans === 1 ? '' : 's'}`;
      card.append(cap);
      card.addEventListener('click', () => { box.hidden = true; $('nColors').value = String(k); updateSideInfo(); schedule(0); });
      row.append(card);
    }
    box.querySelector('p').textContent = 'Click the one you like. Fewer layers = less cutting and spraying; more = more detail. Must-have colors, marks and paint choice are included.';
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
    const a = computeAlt(c), withImg = paintImage(solid, S.palette, c, Z);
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
  // Every spray, in order: each stencil with its main can, then a mask for each extra can.
  function sprays() {
    const out = [], b = S.palette.find(p => p.base);
    if (b && baseLayer) {
      const cans = layerCans(baseLayer);
      out.push({ base: b, can: cans[0] });
      for (const mk of baseLayer.masks || []) out.push({ ly: baseLayer, can: mk.can, mask: mk });
    }
    layers.forEach(ly => {
      const cans = layerCans(ly);
      out.push({ ly, can: cans[0], mask: null, more: cans.length > 1 });
      for (const mk of ly.masks || []) out.push({ ly, can: mk.can, mask: mk });
    });
    for (const tu of touchups) out.push({ touch: tu, can: tu.can });
    return out;
  }
  function drawSteps() {
    // Pick the column count and thumbnail size that fill the window at full size, so text stays readable.
    const steps = sprays(), n = steps.length, st = $('stage'), aw = st.clientWidth - 24, ah = st.clientHeight - 24, gap = 14, head = 58, ar = G.H / G.W;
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
    steps.forEach((sp, k) => {
      const { ly, can, mask } = sp;
      const x0 = gap + (k % cols) * (cardW + gap), y0 = gap + Math.floor(k / cols) * (cardH + gap);
      ctx.fillStyle = dark ? '#1e2126' : '#fff'; ctx.strokeStyle = dark ? '#30353d' : '#dde1e7'; ctx.lineWidth = 1;
      ctx.fillRect(x0, y0, cardW, cardH); ctx.strokeRect(x0 + 0.5, y0 + 0.5, cardW - 1, cardH - 1);
      const fs = clamp(Math.round(cardW / 24), 12, 17);
      ctx.fillStyle = can.hex; ctx.fillRect(x0 + gap, y0 + 10, fs + 6, fs + 6);
      ctx.strokeStyle = 'rgba(128,128,128,.7)'; ctx.strokeRect(x0 + gap + 0.5, y0 + 10.5, fs + 5, fs + 5);
      ctx.fillStyle = dark ? '#e7e9ed' : '#1d2129'; ctx.font = `bold ${fs}px system-ui`; ctx.textBaseline = 'middle';
      const name = can.letter ? `paint ${can.letter} (${can.hex})` : can.hex;
      if (sp.base) {
        ctx.fillText(`${k + 1}. Base coat: paint the whole canvas ${name}`, x0 + gap + fs + 14, y0 + 13 + fs / 2, cardW - 3 * gap - fs - 6);
        ctx.font = `${Math.max(11, fs - 4)}px system-ui`; ctx.fillStyle = dark ? '#9aa2ae' : '#5d6573';
        ctx.fillText('No stencil: roller, brush or spray the whole canvas. Let it dry.', x0 + gap, y0 + 22 + fs, cardW - 2 * gap);
        const [r, g, b] = can.rgb;
        for (let i = 0; i < G.W * G.H; i++) { ad[i * 4] = r; ad[i * 4 + 1] = g; ad[i * 4 + 2] = b; }
        ax.putImageData(aimg, 0, 0);
        ctx.fillStyle = can.hex; ctx.fillRect(x0 + gap, y0 + head, tw, th);
        ctx.drawImage(after, x0 + gap * 2 + tw, y0 + head, tw, th);
        S.stepCards.push({ x: x0, y: y0, w: cardW, h: cardH, id: null });
        return;
      }
      if (sp.touch) {
        const tu = sp.touch;
        ctx.fillText(`${k + 1}. Touch-up ${tu.index + 1}: spray ${name}`, x0 + gap + fs + 14, y0 + 13 + fs / 2, cardW - 3 * gap - fs - 6);
        ctx.font = `${Math.max(11, fs - 4)}px system-ui`; ctx.fillStyle = dark ? '#9aa2ae' : '#5d6573';
        ctx.fillText('Fills the bridge lines still showing. Line it up by the + marks, spray lightly.', x0 + gap, y0 + 22 + fs, cardW - 2 * gap);
        const [m0, m1] = sheetColors(can.rgb), tm = tu.m;
        for (let y = 0, i = 0; y < G.H; y++) for (let x = 0; x < G.W; x++, i++) {
          const q = tm[i] ? can.rgb : (x + y) % 14 < 3 ? m1 : m0;
          d[i * 4] = q[0]; d[i * 4 + 1] = q[1]; d[i * 4 + 2] = q[2]; d[i * 4 + 3] = 255;
        }
        fx.putImageData(img, 0, 0);
        const [r, g, b] = can.rgb;
        for (let i = 0; i < G.W * G.H; i++) if (tm[i]) { ad[i * 4] = r; ad[i * 4 + 1] = g; ad[i * 4 + 2] = b; }
        ax.putImageData(aimg, 0, 0);
        ctx.drawImage(full, x0 + gap, y0 + head, tw, th);
        ctx.drawImage(after, x0 + gap * 2 + tw, y0 + head, tw, th);
        S.stepCards.push({ x: x0, y: y0, w: cardW, h: cardH, id: null });
        return;
      }
      ctx.fillText(ly.base ? `${k + 1}. Mask ${can.letter} on the base coat: spray ${name}` : `${k + 1}. Stencil ${ly.index + 1}${mask ? ` + mask ${can.letter}` : ''}: spray ${name}`, x0 + gap + fs + 14, y0 + 13 + fs / 2, cardW - 3 * gap - fs - 6);
      ctx.font = `${Math.max(11, fs - 4)}px system-ui`; ctx.fillStyle = dark ? '#9aa2ae' : '#5d6573';
      ctx.fillText(ly.base ? 'No stencil under it. Lay this mask on the dry base coat, spray, lift it.' : mask ? `Leave stencil ${ly.index + 1} down. Lay this mask over it, spray, lift the mask.` : sp.more ? 'Spray through the whole stencil. The other colors go on top next.' : 'Spray through the whole stencil.', x0 + gap, y0 + 22 + fs, cardW - 2 * gap);
      stencilPixels(ly, d, G.W, G.H, false, mask); fx.putImageData(img, 0, 0);
      const o = ly.open, mm = mask && mask.m, [r, g, b] = can.rgb;
      for (let i = 0; i < G.W * G.H; i++) if (o[i] && (!mm || mm[i])) { ad[i * 4] = r; ad[i * 4 + 1] = g; ad[i * 4 + 2] = b; }
      ax.putImageData(aimg, 0, 0);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(full, x0 + gap, y0 + head, tw, th);
      ctx.drawImage(after, x0 + gap * 2 + tw, y0 + head, tw, th);
      S.stepCards.push({ x: x0, y: y0, w: cardW, h: cardH, id: ly.base ? null : ly.p.id });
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
      o.textContent = ['minDetail', 'bridgeWidth'].includes(el.id) ? v.toFixed(1) + ' mm'
        : el.id === 'saturation' ? v + '%'
        : el.id === 'accuracy' ? ['rough', 'fair', 'good', 'high', 'very high'][v - 1] : String(v);
    }
    const c = ctl();
    document.querySelector('#margin + .unit').textContent = c.units;
    $('accuracyRow').hidden = c.nColors !== 'auto';
    $('bridgeRow').hidden = $('extraRow').hidden = $('touchRow').hidden = $('touchHint').hidden = c.bridgeMode !== 'auto' && c.bridgeMode !== 'assist';
    $('bridgeHint').textContent = {
      keep: 'Best for photos: no bridge lines in the picture. Cut from adhesive stencil vinyl, weed out the holes, and use transfer tape to lay each layer down. The tape keeps every separate piece in its place. Each stencil is used once.',
      auto: 'For reusable stencils (Mylar, stencil film). Bridges leave thin unpainted lines.',
      assist: 'For reusable stencils. Red pieces would fall out. Fix them on each Stencil tab.',
    }[c.bridgeMode];
    $('cansRow').hidden = !c.zones;
    $('preferRow').hidden = !/^mine\+/.test(c.brand);
    $('zoneHint').textContent = c.zones
      ? (Z ? `${Z.cans.filter(cn => cn.letter).length} paint cans. ` : '') + 'A stencil can be sprayed in more than one color: hair, skin and background often have the same brightness but different colors. Spray the main color through the whole stencil, then lay a simple cut mask over it for each other color.'
      : 'Each stencil is sprayed in one color.';
    $('modeHint').textContent = c.layerMode === 'stacked'
      ? 'Each stencil also opens the areas of the darker colors that come after it, so layers overlap and small misalignments don\'t leave gaps. Best for spray paint.'
      : 'Each stencil only opens its own color. Fewer overspray layers, but you must line them up exactly.';
    $('heightUnit').textContent = c.units;
    if (!G) { $('tileInfo').textContent = ''; return; }
    const full = `${fmtLen(G.wMM + 2 * G.marginMM, c.units)} × ${fmtLen(G.hMM + 2 * G.marginMM, c.units)}`;
    let t = `Each stencil: ${full} (picture + border). `;
    if (G.marginShrunk) t += `Border made thinner (${fmtLen(G.marginMM, c.units)} instead of ${fmtLen(G.marginShrunk, c.units)}) so it fits without an extra piece. `;
    if (G.tiles.length === 1) t += `Fits one ${G.mat.name}.`;
    else {
      const one = oneMatSize(c);
      t += `Cut on a ${G.mat.name} in ${G.cols} × ${G.rows} = ${G.tiles.length} pieces of about ${fmtLen(G.pieceW, c.units)} × ${fmtLen(G.pieceH, c.units)} that butt together (blue dashed lines). The Cricut cuts at most ${fmtLen(G.mat.w, c.units)} × ${fmtLen(G.mat.h, c.units)} on this mat`;
      t += one ? `: a picture up to ${fmtLen(one.w, c.units)} × ${fmtLen(one.h, c.units)} fits in one piece.` : '.';
    }
    $('tileInfo').textContent = t;
    $('fitMat').hidden = G.tiles.length === 1 || !oneMatSize(c);
  }

  // Largest picture with this shape that fits one mat with a 1/4 in border (mm), or null.
  function oneMatSize(c) {
    const mat = MATS[c.mat], r = +c.cropShape, m = 6.35;
    if (c.mat === 'roll') return null;
    let best = null;
    for (const [mw, mh] of [[mat.w, mat.h], [mat.h, mat.w]]) {
      const w = Math.min(mw - 2 * m, (mh - 2 * m) / r) - 0.5;
      if (w > 0 && (!best || w > best.w)) best = { w, h: w * r };
    }
    if (!best) return null;
    // round down to a quarter inch (or half cm), keeping the shape
    const step = c.units === 'cm' ? 5 : 6.35, w = Math.floor(best.w / step) * step;
    return w > 0 ? { w, h: w * r } : null;
  }

  function renderPins() {
    const box = $('pins');
    box.innerHTML = '';
    S.pins.forEach((pin, i) => {
      const chip = document.createElement('span');
      chip.className = 'pin';
      chip.innerHTML = `<span class="sw" style="background:${pin.rgb ? hex(pin.rgb) : '#888'}"></span>${i + 1}<button class="area" title="Paint where this color may be used (it's used everywhere until you paint an area)">${pin.areaUsed ? 'area only ✎' : 'everywhere ✎'}</button><button class="del" title="Remove this must-have color">×</button>`;
      chip.querySelector('button.area').addEventListener('click', () => paintAreaFor(i));
      chip.querySelector('button.del').addEventListener('click', () => {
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

  // A stencil's main paint as text: the brand can's code and name when there is one.
  function mainName(p) {
    const zb = Z && Z.byId[p.id], cn = zb ? Z.cans[zb.list[0]] : { hex: p.hex, brand: p.brand, custom: p.userHex };
    return cn.brand && !cn.custom ? brandName(cn.brand) : cn.hex;
  }
  function renderMyPaints() {
    const n = MyPaints.load().length, opt = document.querySelector('#brand option[value=mine]');
    opt.textContent = `My paints on hand (${n})`;
    $('myPaintsCount').textContent = n ? `${n} color${n === 1 ? '' : 's'} on hand` : 'scan or add the cans you have';
  }
  // One shopping-list line: what you have and what to buy.
  function shopLine(it, br) {
    const have = it.brand && it.brand.have || 0;
    if (br && br.mine && !(it.brand && it.brand.buy)) return `${it.name} <span class="hint inline">(${have} on hand${it.cans > have ? `, need about ${it.cans}: buy ${it.cans - have} more` : ''})</span>`;
    return `${br && br.mixed ? '<b>Buy</b> ' : ''}${it.cans} × ${it.name}`;
  }
  const shopSummary = sl => {
    if (!sl.br || !sl.br.mixed) return '';
    const own = sl.items.filter(it => !(it.brand && it.brand.buy)).length, buy = sl.items.length - own;
    return `<p class="hint">${own} of your paints used · ${buy} to buy</p>`;
  };
  function renderShop() {
    renderMyPaints();
    const box = $('shopList');
    if (!layers.length) { box.innerHTML = ''; return; }
    const sl = shoppingList(ctl());
    box.innerHTML = `<b>Shopping list${sl.br ? `: ${sl.br.label}` : ''}</b>` +
      shopSummary(sl) + `<p class="shoptotal" title="Change the prices under All settings">${costText(sl).line}</p>` +
      sl.items.map(it => `<div class="shop${it.brand && it.brand.buy ? ' buy' : ''}"><span class="sw" style="background:${it.hex}"></span><span>${shopLine(it, sl.br)}</span><span class="hint inline">${it.use.join(', ')}</span></div>`).join('') +
      `<p class="hint">${sl.br ? `${sl.br.can}s; counts are rough estimates. Screen colors are the maker's own values: check real cans or a color chart before buying.` : 'Pick a paint brand to lock the colors to real cans and get their names.'}</p>`;
  }
  function renderLayerList() {
    renderShop();
    renderPins();
    const ol = $('layerList');
    ol.innerHTML = '';
    let n = 0;
    S.palette.forEach((p, i) => {
      const ly = layers.find(l => l.p.id === p.id);
      const li = document.createElement('li');
      if (p.skip) li.classList.add('skipped');
      if (p.base) li.classList.add('baserow');
      if (S.view.type === 'layer' && S.view.id === p.id) li.classList.add('active');
      const num = p.skip ? '–' : p.base ? 'B' : p.sameAs !== null && p.sameAs !== undefined ? '=' : String(++n);
      let badge = '';
      if (ly && ly.loose) badge = `<span class="badge" title="Loose pieces that would fall out">${ly.loose} loose</span>`;
      else if (ly && ly.bridgeCount) badge = `<span class="badge ok" title="Bridges added automatically">${ly.bridgeCount} bridges</span>`;
      else if (ly && ly.pieces && ctl().bridgeMode === 'keep') badge = `<span class="badge info" title="Separate pieces the transfer tape holds in place">${ly.pieces} pieces</span>`;
      const zb = Z && Z.byId[p.id];
      const chips = zb ? zb.list.map(k => `<label class="can" title="Paint ${Z.cans[k].letter}${Z.cans[k].brand && !Z.cans[k].custom ? ': ' + brandName(Z.cans[k].brand) : ''}. Click to set the paint you have"><input type="color" data-can="${k}" value="${Z.cans[k].hex}">${Z.cans[k].letter}</label>`).join('') : '';
      li.innerHTML = `<span class="num">${num}</span>
        ${zb ? `<span class="cans">${chips}</span>` : `<input type="color" value="${p.hex}" title="Your paint color">`}
        <span class="name">${p.skip ? 'bare canvas' : (nm => p.base ? `${nm} base coat` : p.sameAs !== null && p.sameAs !== undefined ? `${nm} (same can as above: one stencil)` : nm)(mainName(p))}${p.pinned ? ' <span title="Must-have color">📌</span>' : ''}</span>${badge}
        <button class="basebtn${p.base ? ' on' : ''}" title="${p.base ? (p.baseManual ? 'Your base coat. Click to let the app choose again.' : 'Chosen as the base coat: the whole canvas is painted this color first, so it needs no stencil.') : 'Make this the base coat: paint the whole canvas this color first, no stencil needed'}">base</button>
        <label class="skip" title="Don't paint this color, leave the canvas bare"><input type="checkbox" ${p.skip ? 'checked' : ''}>skip</label>
        <button class="mv" title="Paint earlier">▲</button><button class="mv" title="Paint later">▼</button>`;
      const skip = li.querySelector('label.skip input');
      const [up, down] = li.querySelectorAll('.mv');
      for (const color of li.querySelectorAll('input[type=color]')) {
        color.addEventListener('click', e => e.stopPropagation());
        color.addEventListener('input', () => {
          if (color.dataset.can) { const cn = Z.cans[+color.dataset.can]; S.canOverride[cn.orig] = color.value; applyCanOverrides(Z); }
          else { p.hex = color.value; p.rgb = rgbOf(p.hex); p.userHex = true; p.brand = null; }
          renderTabs(); if (S.view.type === 'preview') drawPreview(); else if (S.view.type !== 'photo') render();
        });
        color.addEventListener('change', () => { renderLayerList(); autosave(); });
      }
      li.querySelector('.basebtn').addEventListener('click', e => {
        e.stopPropagation();
        const was = p.baseManual;
        for (const q of S.palette) q.baseManual = false;
        p.baseManual = !was;
        if (p.baseManual) { p.skip = false; $('baseCoat').value = 'auto'; }
        schedule(0);
      });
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
      li.addEventListener('click', () => { if (!p.skip && !p.base) { S.view = { type: 'layer', id: p.id }; render(); } });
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
    layers.forEach((ly, k) => add(`Stencil ${k + 1}${ly.p.pinned ? ' 📌' : ''}`, { type: 'layer', id: ly.p.id }, layerCans(ly)[0].hex));
  }

  function updateViewBar() {
    const v = S.view, isLayer = v.type === 'layer';
    $('zoomPct').textContent = Math.round(S.pz.z * 100) + '%'; $('zoomFit').disabled = S.pz.z <= 1; $('zoomOut').disabled = S.pz.z <= 1;
    $('undo').hidden = $('clearEdits').hidden = $('downloadLayer').hidden = !isLayer;
    $('photoTools').hidden = v.type !== 'photo';
    for (const b of document.querySelectorAll('#photoTools [data-tool]')) b.classList.toggle('active', b.dataset.tool === S.tool);
    $('brushWrap').hidden = !['mark', 'erase', 'area', 'bg'].includes(S.tool);
    $('bgWrap').hidden = S.tool !== 'bg';
    $('clearBg').disabled = !S.bgVersion;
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
      mark: 'Scroll to zoom in. Paint over the parts that matter most (face, hands, guitar). They get priority for colors and keep more detail.',
      erase: 'Paint to remove important-area marks.',
      color: 'Scroll or + to zoom in for precision (right-drag or Space+drag to move around). Click a color that must get its own stencil. It is added on top of the normal layers (none given up). To use it only in one spot (say, red only on the guitar), click “everywhere ✎” on its chip in Layers, or use Color area.',
      bg: 'Paint the background (blue stripes): it becomes one flat color, set under Layers → Background, and uses no layers. “Find it for me” finds it from the photo edges; “match” sets how far it spreads. Tick erase to take parts back.',
      area: 'Scroll or + to zoom in for precise edges (right-drag or Space+drag to move around). Paint where this must-have color may be used. Outside the painted area the photo keeps its normal layers. A color with no area painted is used everywhere it matches.',
    }[S.tool];
    else if (v.type === 'preview') h = touchups.length ? 'What the painted canvas will look like after the touch-ups fill the bridge lines. Click a color to open its stencil.' : 'What the painted canvas will look like, including bridge gaps. Click a color to open its stencil.';
    else if (v.type === 'compare') h = 'Left: the same settings with that turned off. Right: what you have now. Pink outline = marked areas, numbered dots = must-have colors.';
    else if (v.type === 'steps') h = 'Every spray in order. Left: the stencil or mask you lay down (color = where that paint goes through). Right: the canvas after that spray. Click a step to open its stencil.';
    let head = '';
    $('prevLayer').hidden = $('nextLayer').hidden = !isLayer;
    $('cmpZoom').hidden = v.type !== 'compare' || !imp;
    $('cmpWrap').hidden = v.type !== 'compare';
    $('cmpZoom').textContent = S.compareZoom ? 'Show whole picture' : 'Zoom to marked areas';
    if (isLayer) {
      const ly = layers.find(l => l.p.id === v.id);
      const cans = layerCans(ly), mk = S.view.mask ? (ly.masks || [])[S.view.mask - 1] : null;
      const nm = cn => (cn.letter ? `${cn.letter} ${cn.hex}` : cn.hex);
      head = cans.map(cn => `<span class="sw big" style="background:${cn.hex}"></span>`).join('') +
        `<b>Stencil ${ly.index + 1} of ${layers.length}${mk ? `, mask ${mk.can.letter}` : ''}: spray ${mk ? nm(mk.can) : cans.map(nm).join(', ')}</b> `;
      h = mk ? `Lay this mask over stencil ${ly.index + 1} after spraying ${nm(cans[0])}, then spray ${nm(mk.can)}. Color = where the mask is open.`
        : cans.length > 1 ? `Color = holes, in the paint that goes through each part. Spray ${nm(cans[0])} through the whole stencil, then use the mask for each other color (buttons on the right).`
          : 'Color = holes you spray through.';
      h += ' Hatched gray = stencil material.';
      if (G.tiles.length > 1) h += ' Blue labels name each piece like its cut file.';
      if (S.weed) {
        const w = layerWeed(ly, mk);
        h = (w.vinylSpots || w.holeSpots)
          ? `Weeding check: ${w.vinylSpots} pink spot${w.vinylSpots === 1 ? '' : 's'} = vinyl thinner than ${ctl().minDetail.toFixed(1)} mm that can tear or lift; ${w.holeSpots} blue spot${w.holeSpots === 1 ? '' : 's'} = holes that thin or tiny, fiddly to weed. ${ctl().weedClean ? 'The rest sit on piece edges or need a bigger Smallest detail (All settings). ' : 'Set Hard-to-weed bits to “Clean them up” (Cutting) to remove most of them. '}`
          : `Weeding check: nothing thinner than ${ctl().minDetail.toFixed(1)} mm on this ${mk ? 'mask' : 'stencil'}. `;
      }
      if (ctl().bridgeMode === 'keep') h += ' Separate pieces stay on the transfer tape.';
      else h += ly.loose ? ' Red = loose pieces: drag across a gap to add a bridge, or click a red piece to let it fall out.'
        : ' Orange = bridges: drag across a gap to add your own, or click a bridged piece to let it fall out instead.';
      $('undo').disabled = !ly.p.actions.length;
      $('clearEdits').disabled = !ly.p.actions.length;
      $('prevLayer').disabled = ly.index === 0;
      $('nextLayer').disabled = ly.index === layers.length - 1;
    }
    const mb = $('maskBtns');
    mb.innerHTML = '';
    const lyM = isLayer && layers.find(l => l.p.id === v.id);
    const extra = lyM ? layerCans(lyM).slice(1) : [];
    mb.hidden = !isLayer;
    if (isLayer) {
      const wb = document.createElement('button');
      wb.className = 'btn small' + (S.weed ? ' active' : ''); wb.textContent = 'Weeding check';
      wb.title = 'Show spots that are hard to cut or weed';
      wb.addEventListener('click', () => { S.weed = !S.weed; render(); });
      mb.appendChild(wb);
    }
    if (extra.length) {
      ['Stencil', ...extra.map(cn => `Mask ${cn.letter}`)].forEach((t, k) => {
        const b = document.createElement('button');
        b.className = 'btn small' + ((v.mask || 0) === k ? ' active' : ''); b.textContent = t;
        b.addEventListener('click', () => { S.view = { type: 'layer', id: v.id, mask: k }; render(); });
        mb.appendChild(b);
      });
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
    if (S.tool === 'mark' || S.tool === 'erase' || S.tool === 'area' || S.tool === 'bg') { paintMark(p, p); return 'paint'; }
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
  const paintDone = () => { if (S.tool === 'area') S.areaVersion++; else if (S.tool === 'bg') S.bgVersion++; else S.markVersion++; };
  function bgCanvas() {
    if (!S.bg) { S.bg = document.createElement('canvas'); S.bg.width = S.mark.width; S.bg.height = S.mark.height; }
    return S.bg;
  }
  function paintMark(a, b) {
    let target = S.mark, erase = S.tool === 'erase';
    if (S.tool === 'bg') { target = bgCanvas(); erase = $('bgErase').checked; }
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
    m.lineWidth = +$('brushSize').value * pzk() * sc;
    m.beginPath(); m.moveTo(mx(a), my(a)); m.lineTo(mx(b) + 0.01, my(b)); m.stroke();
    m.restore();
  }

  canvas.addEventListener('pointerdown', e => {
    if (!S.img) return;
    const photoV = S.view.type === 'photo', p = photoV ? unzoom(toCanvas(e)) : toCanvas(e);
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, sx: p.x, sy: p.y, cx: e.clientX, cy: e.clientY };
    if (photoV && (e.button === 1 || e.button === 2 || spaceDown)) { e.preventDefault(); drag.mode = 'pan'; drag.pz = { ...S.pz }; canvas.style.cursor = 'grabbing'; }
    else if (photoV) drag.mode = photoDragStart(p);
    canvas.setPointerCapture(e.pointerId);
    if (drag.mode === 'paint') drawPhoto();
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) {
      if (S.view.type === 'photo' && S.tool === 'crop' && S.img) {
        const p = unzoom(toCanvas(e)), hs = handleSize() * 1.3;
        const nearCorner = photoCorners(photoLayout().photo).some(c => Math.abs(p.x - c[0]) < hs && Math.abs(p.y - c[1]) < hs);
        canvas.style.cursor = nearCorner ? 'nwse-resize' : 'move';
      }
      return;
    }
    const photo = S.view.type === 'photo';
    if (photo && drag.mode === 'pan') {
      const k = cssToCanvas() / S.pz.z;
      S.pz.x = drag.pz.x - (e.clientX - drag.cx) * k; S.pz.y = drag.pz.y - (e.clientY - drag.cy) * k;
      limitZoom(); drawPhoto(); return;
    }
    const p = photo ? unzoom(toCanvas(e)) : toCanvas(e);
    const prev = { x: drag.x1, y: drag.y1 };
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
  let spaceDown = false;
  addEventListener('keydown', e => { if (e.code === 'Space' && S.view.type === 'photo' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { spaceDown = true; e.preventDefault(); canvas.style.cursor = 'grab'; } });
  addEventListener('keyup', e => { if (e.code === 'Space') { spaceDown = false; canvas.style.cursor = S.tool === 'crop' ? 'move' : 'crosshair'; } });
  canvas.addEventListener('contextmenu', e => { if (S.view.type === 'photo') e.preventDefault(); });
  $('zoomIn').addEventListener('click', () => zoomView(1.6, canvas.width / 2, canvas.height / 2));
  $('zoomOut').addEventListener('click', () => zoomView(1 / 1.6, canvas.width / 2, canvas.height / 2));
  $('zoomFit').addEventListener('click', () => { S.pz = { z: 1, x: 0, y: 0 }; drawPhoto(); updateViewBar(); });
  canvas.addEventListener('pointercancel', () => { if (drag && drag.mode === 'paint') { paintDone(); schedule(0); } drag = null; if (S.img) render(); });
  canvas.addEventListener('pointerup', e => {
    if (!drag) return;
    const d = drag; drag = null;
    const moved = Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 5;
    const v = S.view;
    if (v.type === 'photo') {
      if (d.mode === 'paint') { paintDone(); drawPhoto(); updateViewBar(); renderPins(); schedule(0); return; }
      if (d.mode === 'none') return;
      if (d.mode === 'pan') { canvas.style.cursor = S.tool === 'crop' ? 'move' : 'crosshair'; return; }
      if (d.mode === 'click') { if (!moved) { const ph = photoLayout().photo; addPin((d.x0 - ph.x) / ph.w, (d.y0 - ph.y) / ph.h); } return; }
      if (!moved) { drawPhoto(); return; }
      S.crop = dragCrop(d);
      drawPhoto(); updateViewBar();
      schedule(0);
    } else if (v.type === 'steps') {
      if (moved) return;
      const card = (S.stepCards || []).find(r => d.x0 >= r.x && d.x0 < r.x + r.w && d.y0 >= r.y && d.y0 < r.y + r.h);
      if (card && card.id !== null) { S.view = { type: 'layer', id: card.id }; render(); }
    } else if (v.type === 'preview') {
      if (moved) return;
      const i = Math.floor(d.y0) * G.W + Math.floor(d.x0);
      for (let k = layers.length - 1; k >= 0; k--) {
        if (layers[k].open[i]) { S.view = { type: 'layer', id: layers[k].p.id }; render(); return; }
      }
    } else if (v.type === 'layer') {
      const ly = layers.find(l => l.p.id === v.id);
      if (v.mask) return;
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
  function sheetSVG(sh, ly, c, mk) {
    const k = 1 / G.ppm, w = sh.SW * k, h = sh.SH * k, n = Trace.num, fill = mk ? mk.can.hex : ly.touch ? ly.can.hex : layerCans(ly)[0].hex;
    const d = `M0 0H${n(w)}V${n(h)}H0Z` + Trace.maskToPath(sh.s, sh.SW, sh.SH, c.smoothCurves, k);
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}mm" height="${n(h)}mm" viewBox="0 0 ${n(w)} ${n(h)}">
<title>${ly.touch ? `Touch-up ${ly.index + 1} (${ly.can.hex})` : ly.base ? 'Base coat' : `Stencil ${ly.index + 1} of ${layers.length}`}${mk ? ` mask ${mk.can.letter} (${mk.can.hex})` : ''}${G.tiles.length > 1 ? ` sheet row ${sh.t.r + 1} col ${sh.t.c + 1}` : ''}</title>
<path fill="${fill}" fill-rule="evenodd" stroke="#000000" stroke-width="0.2" d="${d}"/>
</svg>
`;
  }
  const fileName = (ly, sh, mk) => (ly.touch ? `touchup${ly.index + 1}-of-${touchups.length}` : ly.base ? 'basecoat' : `stencil${ly.index + 1}-of-${layers.length}`) + (mk ? `_mask${mk.can.letter}` : '') +
    (G.tiles.length > 1 ? `_row${sh.t.r + 1}-col${sh.t.c + 1}` : '') + '.svg';
  // Every cut file of a stencil: its sheets, then its zone masks' sheets.
  const layerFiles = (ly, c) => [
    ...ly.sheets.map(sh => ({ name: fileName(ly, sh), svg: sheetSVG(sh, ly, c) })),
    ...(ly.masks || []).flatMap(mk => mk.sheets.map(sh => ({ name: fileName(ly, sh, mk), svg: sheetSVG(sh, ly, c, mk) }))),
  ];

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  function shopText(c) {
    const sl = shoppingList(c);
    return [`SHOPPING LIST${sl.br ? ` (${sl.br.label}, ${sl.br.can}s)` : ''} - can counts are rough estimates:`,
      ...sl.items.map(it => { const have = sl.br && sl.br.mine && it.brand && !it.brand.buy ? it.brand.have || 0 : 0;
        return have ? `  [x] ${it.name} (${it.hex}): on hand ${have}${it.cans > have ? `, buy ${it.cans - have} more` : ''}   for ${it.use.join(', ')}`
          : `  [ ] ${sl.br && sl.br.mixed ? 'BUY ' : ''}${it.cans} x ${it.name}${it.brand ? ` (${it.hex})` : ''}   for ${it.use.join(', ')}`; }),
      sl.br ? '  Screen colors are the maker\'s own values; check real cans or a color chart before buying.' : '  Pick a paint brand in the app to get real can names.',
      `  ${costText(sl).line}`];
  }
  function guideText(c) {
    const sw = G.wMM + 2 * G.marginMM, sh = G.hMM + 2 * G.marginMM;
    const lines = [
      'STENCIL MAKER: PAINT GUIDE', '',
      `Picture size: ${fmtLen(G.wMM, 'in')} x ${fmtLen(G.hMM, 'in')} (${fmtLen(G.wMM, 'cm')} x ${fmtLen(G.hMM, 'cm')})`,
      `Stencil size: ${fmtLen(sw, 'in')} x ${fmtLen(sh, 'in')} (picture + border), cut on a ${G.mat.name}`,
      G.tiles.length > 1 ? `Each stencil is cut in ${G.cols} x ${G.rows} pieces of about ${fmtLen(G.pieceW, 'in')} x ${fmtLen(G.pieceH, 'in')} (files end in _row#-col#). Lay the pieces edge to edge, row 1 col 1 at top left: the half-diamond notches in the border meet to make whole diamonds when two pieces line up. Tape the joins (or put them all on one sheet of transfer tape).` : null,
      `Style: ${c.layerMode === 'stacked' ? 'stacked (each layer overlaps the next)' : 'separate (no overlap)'}`,
      baseLayer ? `Base coat: paint the whole canvas ${bareRGB(c).length ? hex(bareRGB(c)) : ''} first (no stencil).` : `Canvas color (not painted): ${c.canvasColor}`,
      ...S.palette.filter(p => p.skip).map(p => `Left as bare canvas: ${p.hex}`),
      ...(Z ? ['', 'PAINTS (one can each):', ...Z.cans.filter(cn => cn.letter).sort((a, b) => (a.letter < b.letter ? -1 : 1)).map(cn => `  ${cn.letter}: ${cn.brand && !cn.custom ? brandName(cn.brand) + ' ' : ''}${cn.hex}`)] : []),
      '', ...shopText(c),
      '', 'SPRAY ORDER (let each coat dry before the next):',
      ...sprays().map((sp, k) => {
        const nm = sp.can.letter ? `paint ${sp.can.letter} (${sp.can.hex})` : sp.can.hex;
        if (sp.touch) return `  ${k + 1}. Touch-up ${sp.touch.index + 1}: lay it on by the + marks, spray ${nm} lightly to fill the bridge lines.   ${sp.touch.sheets.map(s => fileName({ touch: true, index: sp.touch.index }, s)).join(', ')}`;
        if (sp.base) return `  ${k + 1}. Base coat: paint the whole canvas ${nm} (roller, brush or spray). No stencil.`;
        if (sp.ly.base) return `  ${k + 1}. On the dry base coat (no stencil), lay mask ${sp.can.letter}, spray ${nm}, lift the mask.   ${sp.mask.sheets.map(s => fileName(sp.ly, s, sp.mask)).join(', ')}`;
        return sp.mask
          ? `  ${k + 1}. Leave stencil ${sp.ly.index + 1} down, lay mask ${sp.can.letter} over it, spray ${nm}, lift the mask.   ${sp.mask.sheets.map(s => fileName(sp.ly, s, sp.mask)).join(', ')}`
          : `  ${k + 1}. Stencil ${sp.ly.index + 1}: spray ${nm} through the whole stencil.   ${sp.ly.sheets.map(s => fileName(sp.ly, s)).join(', ')}`;
      }),
      Z && layers.some(l => layerCans(l).length > 1) ? '  Masks: cut them from paper, card or cheap vinyl. Line them up by the same + marks as the stencils.' : null,
      '', 'CRICUT DESIGN SPACE',
      '  Upload each SVG (Upload > Upload Image). Check the size matches the sheet size above before cutting.',
      '  The outer rectangle is the sheet edge; everything inside is cut out.',
      '', 'TIPS',
      '  - The + marks in the corners are registration marks. On stencil 1, lightly spray or pencil through them.',
      '    Line up each later stencil\'s + marks over those before spraying.',
      '  - Light, even coats from about 8-12 in away. Repositionable spray adhesive on the back stops paint creeping under.',
      c.bridgeMode === 'keep'
        ? '  - Cut from adhesive stencil vinyl. Weed out every cut-out area, put transfer tape over the stencil, lay it on the canvas lining up the + marks, rub it down, peel the tape off, spray, then peel the stencil. Let paint dry before the next layer.'
        : '  - Bridges leave thin unpainted lines. Touch them up with a brush, or shift the stencil slightly and spray again.',
    ];
    return lines.filter(l => l !== null).join('\n') + '\n';
  }

  async function exportZip() {
    setStatus('Making cut files…');
    await new Promise(r => setTimeout(r, 30));
    const c = ctl(), enc = new TextEncoder(), files = [];
    for (const ly of baseLayer ? [baseLayer, ...layers] : layers) for (const f of layerFiles(ly, c)) files.push({ name: f.name, data: enc.encode(f.svg) });
    for (const tu of touchups) {
      const tl = { touch: true, index: tu.index, can: tu.can, p: { hex: tu.can.hex, rgb: tu.can.rgb } };
      for (const sh of tu.sheets) files.push({ name: fileName(tl, sh), data: enc.encode(sheetSVG(sh, tl, c)) });
    }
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
  $('printSheet').addEventListener('click', printSheet);
  $('showOptions').addEventListener('click', showOptions);
  $('optionsBox').addEventListener('click', e => { if (e.target.id === 'optionsBox' || e.target.id === 'optionsClose') $('optionsBox').hidden = true; });
  $('downloadLayer').addEventListener('click', () => {
    const ly = layers.find(l => l.p.id === S.view.id);
    if (!ly) return;
    const c = ctl();
    const fl = layerFiles(ly, c);
    if (fl.length === 1) download(new Blob([fl[0].svg], { type: 'image/svg+xml' }), fl[0].name);
    else {
      const enc = new TextEncoder();
      download(Zip.make(fl.map(f => ({ name: f.name, data: enc.encode(f.svg) }))), `stencil${ly.index + 1}.zip`);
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
      S.img = img; S.imgId++; S.pz = { z: 1, x: 0, y: 0 }; S.palette = []; S.pins = []; S.canOverride = {}; S.view = { type: 'photo' };
      S.name = name || 'stencil'; S.imgBlob = blob || null;
      const sc = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      S.mark = document.createElement('canvas');
      S.mark.width = Math.round(img.naturalWidth * sc); S.mark.height = Math.round(img.naturalHeight * sc);
      S.markVersion = 0; S.tool = 'crop'; S.bg = null; S.bgVersion = 0;
      if (!proj) { const d = Presets.def(); if (d) applySettings(d); }
      S.crop = shapeCrop(+ctl().cropShape);
      if (proj) await applyProject(proj);
      for (const k in keys) delete keys[k];
      schedule(0);
      if (!proj && $('autoFace').checked) markFaces(true);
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
  const panelFields = () => [...document.querySelectorAll('#panel input[id], #panel select[id]')].filter(el => !el.closest('#layerList') && !el.closest('.modebar'));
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
      app: 'StencilMaker', version: 1, name: S.name, settings, crop: S.crop, canOverride: S.canOverride,
      pins: S.pins.map(p => ({ u: p.u, v: p.v, area: p.areaUsed && p.area ? p.area.toDataURL('image/png') : null })),
      palette: S.palette.map(p => ({ origRgb: p.origRgb, rgb: p.rgb, hex: p.hex, L: p.L, skip: p.skip, baseManual: !!p.baseManual, userHex: !!p.userHex, actions: p.actions })),
    };
  }
  async function makeProject() {
    const st = projectState();
    st.image = await dataUrlOf(await photoBlob());
    st.mark = S.markVersion ? S.mark.toDataURL('image/png') : null;
    st.bg = S.bgVersion ? S.bg.toDataURL('image/png') : null;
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
    S.canOverride = pj.canOverride || {};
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
    if (pj.bg) {
      const m = new Image();
      await new Promise(r => { m.onload = m.onerror = r; m.src = pj.bg; });
      if (m.width) { bgCanvas().getContext('2d').drawImage(m, 0, 0, S.bg.width, S.bg.height); S.bgVersion = 1; }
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
  $('findBg').addEventListener('click', findBackground);
  $('findFaces').addEventListener('click', () => markFaces(false));
  $('findBg2').addEventListener('click', findBackground);
  $('bgTol').addEventListener('change', () => { if (S.bgVersion) findBackground(); });
  $('clearBg').addEventListener('click', () => { if (!S.bg) return; S.bg.getContext('2d').clearRect(0, 0, S.bg.width, S.bg.height); S.bgVersion = 0; drawPhoto(); updateViewBar(); schedule(0); });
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
    const p = toCanvas(e), f = Math.exp(-clamp(e.deltaY, -200, 200) * 0.0015);
    // Move / size: scrolling sizes the photo (Ctrl/Cmd+scroll zooms the view).
    // Other tools: scrolling zooms the view so you can pick and paint precisely.
    if (S.tool === 'crop' && !e.ctrlKey && !e.metaKey) { const q = unzoom(p); zoomPhoto(f, q.x, q.y); }
    else zoomView(f, p.x, p.y);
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
  $('fitMat').addEventListener('click', () => {
    const c = ctl(), one = oneMatSize(c);
    if (!one) return;
    const w = one.w, h = one.h;
    const toU = mm => +(c.units === 'cm' ? mm / 10 : mm / 25.4).toFixed(2);
    $('width').value = toU(w); $('height').value = toU(h); $('preset').value = '';
    refitCrop(); updateSideInfo(); schedule(0);
  });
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
    if (el.closest('#layerList') || el.closest('.modebar')) continue;
    if (el.id === 'canPrice' || el.id === 'vinylPrice') { el.addEventListener('input', () => renderShop()); continue; }
    if (el.id === 'canvasColor') {
      el.addEventListener('input', () => { if (!S.img) return; if (S.view.type === 'preview') drawPreview(); else if (S.view.type === 'photo') drawPhoto(); });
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
  window.StencilApp = { printSheet, get dbg() { return { solid, prep, bins, quant, imp, outside, keys, touchups }; }, S, makeProject, openProject, get layers() { return layers; }, get G() { return G; }, loadFile, exportZip, sheetSVG, guideText, ctl };
  // ---------- simple / all settings, saved settings ----------
  function setMode(m) {
    document.body.classList.toggle('simple', m === 'simple');
    $('modeSimple').classList.toggle('on', m === 'simple'); $('modeAll').classList.toggle('on', m !== 'simple');
    try { localStorage.setItem('stencilmaker.mode', m); } catch (e) {}
  }
  $('modeSimple').addEventListener('click', () => setMode('simple'));
  $('modeAll').addEventListener('click', () => setMode('all'));
  setMode((() => { try { return localStorage.getItem('stencilmaker.mode') || 'simple'; } catch (e) { return 'simple'; } })());
  const escHtml = t => String(t).replace(/[&<>"]/g, ch => '&#' + ch.charCodeAt(0) + ';');
  function renderPresets(sel) {
    const all = Presets.all(), d = Presets.defName(), box = $('presetSel');
    box.innerHTML = '<option value="">My settings…</option>' + Object.keys(all).sort().map(n => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('');
    box.value = sel && all[sel] ? sel : '';
    $('presetDel').disabled = !box.value; $('presetDefWrap').hidden = !box.value; $('presetDef').checked = !!box.value && d === box.value;
  }
  $('presetSel').addEventListener('change', e => {
    const name = e.target.value, st = Presets.all()[name];
    renderPresets(name);
    if (!st) return;
    applySettings(st); refitCrop(); schedule(0);
    setStatus(`Using your settings “${name}”.`);
  });
  $('presetSave').addEventListener('click', () => {
    const name = (prompt('Name for these settings (e.g. "2×3 ft portrait"):', $('presetSel').value || '') || '').trim();
    if (!name) return;
    const st = {};
    for (const el of panelFields()) st[el.id] = el.type === 'checkbox' ? el.checked : el.value;
    Presets.save(name, st); renderPresets(name);
    setStatus(`Saved your settings as “${name}”. Tick “start new photos with these” to use them for every new photo.`);
  });
  $('presetDel').addEventListener('click', () => {
    const n = $('presetSel').value;
    if (n && confirm(`Delete your saved settings “${n}”?`)) { Presets.drop(n); renderPresets(''); }
  });
  $('presetDef').addEventListener('change', e => { Presets.setDef(e.target.checked ? $('presetSel').value : ''); });
  renderPresets('');

  // A "My paints" link from the phone (index.html#paints=…) adds those cans to this browser.
  function importPaintsLink() {
    const m = location.hash.match(/#paints=(.*)$/);
    if (!m) return;
    const n = MyPaints.merge(decodeURIComponent(m[1]));
    history.replaceState(null, '', location.pathname);
    if (!mineKey($('brand').value)) $('brand').value = 'mine';
    renderMyPaints();
    setStatus(`Added ${n} new paint${n === 1 ? '' : 's'} to My paints (${MyPaints.load().length} on hand). Paint brand is set to My paints.`);
  }
  // The My paints page (another tab) changed the list.
  const paintsChanged = () => { renderMyPaints(); if (S.img && mineKey(ctl().brand)) schedule(0); };
  window.addEventListener('storage', e => { if (!e.key || e.key === 'stencilmaker.mypaints') paintsChanged(); });
  window.addEventListener('hashchange', () => { importPaintsLink(); paintsChanged(); });
  updateSideInfo();
  renderMyPaints();
  importPaintsLink();
  offerResume();
})();
