// Stencil geometry on pixel masks.
// Mask convention: 1 = cut out (paint goes through), 0 = stencil material that stays.
'use strict';
const Stencil = (() => {
  const INF = 1e9, DIAG = Math.SQRT2;

  // Approximate distance from every pixel to the nearest pixel whose value is `val`.
  function distTo(m, W, H, val) {
    const d = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) d[i] = m[i] === val ? 0 : INF;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x; let v = d[i];
        if (v === 0) continue;
        if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
        if (y > 0) {
          const j = i - W;
          if (d[j] + 1 < v) v = d[j] + 1;
          if (x > 0 && d[j - 1] + DIAG < v) v = d[j - 1] + DIAG;
          if (x < W - 1 && d[j + 1] + DIAG < v) v = d[j + 1] + DIAG;
        }
        d[i] = v;
      }
    }
    for (let y = H - 1; y >= 0; y--) {
      for (let x = W - 1; x >= 0; x--) {
        const i = y * W + x; let v = d[i];
        if (v === 0) continue;
        if (x < W - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
        if (y < H - 1) {
          const j = i + W;
          if (d[j] + 1 < v) v = d[j] + 1;
          if (x < W - 1 && d[j + 1] + DIAG < v) v = d[j + 1] + DIAG;
          if (x > 0 && d[j - 1] + DIAG < v) v = d[j - 1] + DIAG;
        }
        d[i] = v;
      }
    }
    return d;
  }
  function erode(m, W, H, r) {
    const d = distTo(m, W, H, 0), o = new Uint8Array(W * H);
    for (let i = 0; i < o.length; i++) o[i] = d[i] > r ? 1 : 0;
    return o;
  }
  function dilate(m, W, H, r) {
    const d = distTo(m, W, H, 1), o = new Uint8Array(W * H);
    for (let i = 0; i < o.length; i++) o[i] = d[i] <= r ? 1 : 0;
    return o;
  }
  // Removes cut-out slivers thinner than ~2r.
  const open = (m, W, H, r) => (r < 0.5 ? m : dilate(erode(m, W, H, r), W, H, r));
  // Removes strips of stencil material thinner than ~2r (they would tear).
  const close = (m, W, H, r) => (r < 0.5 ? m : erode(dilate(m, W, H, r), W, H, r));

  // Majority filter on the color labels: removes speckle. Works for up to 256 labels.
  function modeFilter(L, W, H, r, K) {
    const out = new Uint8Array(W * H), cnt = new Int32Array(Math.max(K, 256));
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H - 1, y + r);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W - 1, x + r);
        const own = L[y * W + x];
        let best = own, bc = 0;
        for (let yy = y0; yy <= y1; yy++) {
          const row = yy * W;
          for (let xx = x0; xx <= x1; xx++) {
            const c = L[row + xx], v = ++cnt[c];
            if (v > bc || (v === bc && c === own)) { bc = v; best = c; }
          }
        }
        if (cnt[own] === bc) best = own;
        for (let yy = y0; yy <= y1; yy++) {
          const row = yy * W;
          for (let xx = x0; xx <= x1; xx++) cnt[L[row + xx]] = 0;
        }
        out[y * W + x] = best;
      }
    }
    return out;
  }

  // Color areas smaller than minArea pixels are given the color of the neighbor they touch most.
  // minArea: one number, or an array with a minimum per label.
  // keep (optional): areas touching a keep pixel only need a quarter of the minimum size.
  function mergeSmall(L, W, H, minArea, K, keep) {
    const N = W * H, seen = new Uint8Array(N), q = new Int32Array(N), nb = new Int32Array(Math.max(K, 256));
    for (let s = 0; s < N; s++) {
      if (seen[s]) continue;
      const lab = L[s];
      let qh = 0, qt = 0;
      q[qt++] = s; seen[s] = 1;
      while (qh < qt) {
        const p = q[qh++], x = p % W;
        if (x > 0 && !seen[p - 1] && L[p - 1] === lab) { seen[p - 1] = 1; q[qt++] = p - 1; }
        if (x < W - 1 && !seen[p + 1] && L[p + 1] === lab) { seen[p + 1] = 1; q[qt++] = p + 1; }
        if (p >= W && !seen[p - W] && L[p - W] === lab) { seen[p - W] = 1; q[qt++] = p - W; }
        if (p < N - W && !seen[p + W] && L[p + W] === lab) { seen[p + W] = 1; q[qt++] = p + W; }
      }
      let need = typeof minArea === 'number' ? minArea : minArea[lab];
      if (keep) { for (let i = 0; i < qt; i++) if (keep[q[i]]) { need = need / 4; break; } }
      if (qt >= need) continue;
      nb.fill(0);
      for (let i = 0; i < qt; i++) {
        const p = q[i], x = p % W;
        if (x > 0 && L[p - 1] !== lab) nb[L[p - 1]]++;
        if (x < W - 1 && L[p + 1] !== lab) nb[L[p + 1]]++;
        if (p >= W && L[p - W] !== lab) nb[L[p - W]]++;
        if (p < N - W && L[p + W] !== lab) nb[L[p + W]]++;
      }
      let best = -1, bc = 0;
      for (let c = 0; c < nb.length; c++) if (nb[c] > bc) { bc = nb[c]; best = c; }
      if (best >= 0) for (let i = 0; i < qt; i++) L[q[i]] = best;
    }
  }

  // Connected pieces of stencil material (4-connected: pieces touching only at a corner
  // fall apart when cut).
  function findPieces(m, W, H) {
    const N = W * H, comp = new Int32Array(N).fill(-1), areas = [], st = new Int32Array(N);
    for (let s = 0; s < N; s++) {
      if (m[s] || comp[s] >= 0) continue;
      const id = areas.length;
      let sp = 0, cnt = 0;
      st[sp++] = s; comp[s] = id;
      while (sp) {
        const p = st[--sp], x = p % W; cnt++;
        if (x > 0 && !m[p - 1] && comp[p - 1] < 0) { comp[p - 1] = id; st[sp++] = p - 1; }
        if (x < W - 1 && !m[p + 1] && comp[p + 1] < 0) { comp[p + 1] = id; st[sp++] = p + 1; }
        if (p >= W && !m[p - W] && comp[p - W] < 0) { comp[p - W] = id; st[sp++] = p - W; }
        if (p < N - W && !m[p + W] && comp[p + W] < 0) { comp[p + W] = id; st[sp++] = p + W; }
      }
      areas.push(cnt);
    }
    // Everything touching the sheet's edge counts as the main sheet: the border, or for a
    // stencil cut in pieces, material held by the tape across the join.
    const remap = Int32Array.from(areas, (_, i) => i);
    let main = -1;
    const edge = p => {
      const c = comp[p];
      if (c < 0) return;
      const r = remap[c];
      if (main < 0) main = r;
      else if (r !== main) { for (let i = 0; i < remap.length; i++) if (remap[i] === r) remap[i] = main; }
    };
    for (let x = 0; x < W; x++) { edge(x); edge((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { edge(y * W); edge(y * W + W - 1); }
    const merged = new Array(areas.length).fill(0);
    for (let i = 0; i < areas.length; i++) merged[remap[i]] += areas[i];
    for (let p = 0; p < N; p++) if (comp[p] >= 0) comp[p] = remap[comp[p]];
    return { comp, areas: merged, main };
  }

  // Turns the pieces for which pred(id) is true into cut-out area.
  function dropPieces(m, info, pred) {
    const memo = new Int8Array(info.areas.length).fill(-1);
    const { comp, main } = info;
    for (let p = 0; p < m.length; p++) {
      const c = comp[p];
      if (c < 0 || c === main) continue;
      if (memo[c] < 0) memo[c] = pred(c) ? 1 : 0;
      if (memo[c]) { m[p] = 1; comp[p] = -1; }
    }
  }

  // Sets every pixel within r of the segment to val. Pixels that change are marked in mark.
  function thickLine(m, W, H, x1, y1, x2, y2, r, val, mark) {
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - r - 1)), maxX = Math.min(W - 1, Math.ceil(Math.max(x1, x2) + r + 1));
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - r - 1)), maxY = Math.min(H - 1, Math.ceil(Math.max(y1, y2) + r + 1));
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy, r2 = r * r;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        let t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - (x1 + t * dx), ey = py - (y1 + t * dy);
        if (ex * ex + ey * ey <= r2) {
          const i = y * W + x;
          if (m[i] !== val) { if (mark) mark[i] = 1; m[i] = val; }
        }
      }
    }
  }

  // Simplifies an open pixel path (array of [x,y]) to its main turns.
  function simplifyPath(P, tol) {
    if (P.length < 3) return P;
    const keep = new Uint8Array(P.length);
    keep[0] = keep[P.length - 1] = 1;
    const st = [[0, P.length - 1]];
    while (st.length) {
      const [a, b] = st.pop();
      if (b - a < 2) continue;
      const dx = P[b][0] - P[a][0], dy = P[b][1] - P[a][1], len = Math.hypot(dx, dy) || 1;
      let mi = -1, md = -1;
      for (let i = a + 1; i < b; i++) {
        const d = Math.abs((P[i][0] - P[a][0]) * dy - (P[i][1] - P[a][1]) * dx) / len;
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    return P.filter((_, i) => keep[i]);
  }

  // Connects every loose piece to the main sheet with bridges.
  // Grows outward from every piece through the cut-out area at the same time; where two
  // growing fronts meet is the cheapest gap between those pieces. The cheapest set of gaps
  // that ties everything together gets a bridge. Big pieces get extra bridges spread apart.
  // cover (optional): 1 where a later layer will paint over anyway. Bridges much prefer to
  // run there, so the unpainted line a bridge leaves gets hidden by the next coat.
  // Returns the number of bridges added.
  function autoBridge(m, W, H, info, rad, extra, spacing, mark, cover) {
    const { comp, areas, main } = info, N = W * H, K = areas.length;
    let any = false;
    for (let p = 0; p < N; p++) if (comp[p] >= 0 && comp[p] !== main) { any = true; break; }
    if (!any) return 0;

    // Shortest-path growth (Dial's algorithm, 8 directions, integer step costs).
    const BIG = 0x3fffffff;
    const owner = new Int32Array(N).fill(-1), origin = new Int32Array(N), parent = new Int32Array(N).fill(-1);
    const dist = new Int32Array(N).fill(BIG);
    const buckets = [[]];
    for (let p = 0; p < N; p++) {
      if (comp[p] < 0) continue;
      owner[p] = comp[p]; origin[p] = p; dist[p] = 0;
      const x = p % W;
      if ((x > 0 && m[p - 1]) || (x < W - 1 && m[p + 1]) || (p >= W && m[p - W]) || (p < N - W && m[p + W])) buckets[0].push(p);
    }
    const OFF = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
    const step = (n, diag) => (cover && cover[n] ? (diag ? 3 : 2) : (diag ? 14 : 10)); // covered: 5× cheaper
    let pending = buckets[0].length;
    for (let d = 0; pending > 0; d++) {
      const b = buckets[d];
      if (!b) continue;
      for (let j = 0; j < b.length; j++) {
        const p = b[j];
        pending--;
        if (dist[p] !== d) continue;
        const x = p % W, y = (p / W) | 0;
        for (let o = 0; o < 8; o++) {
          const nx = x + OFF[o][0], ny = y + OFF[o][1];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const n = ny * W + nx;
          if (!m[n]) continue;
          const nd = d + step(n, o >= 4);
          if (nd < dist[n]) {
            dist[n] = nd; owner[n] = owner[p]; origin[n] = origin[p]; parent[n] = p;
            (buckets[nd] || (buckets[nd] = [])).push(n);
            pending++;
          }
        }
      }
      buckets[d] = null;
    }

    const cell = Math.max(8, spacing / 2), gw = Math.ceil(W / cell) + 1;
    const best = new Map();
    const consider = (p, n) => {
      const a = owner[p], b = owner[n];
      if (a < 0 || b < 0 || a === b) return;
      const cost = dist[p] + dist[n] + 10;
      const [lo, hi, plo, phi] = a < b ? [a, b, p, n] : [b, a, n, p];
      const key = (lo * K + hi) * 1e6 + Math.floor(((p / W) | 0) / cell) * gw + Math.floor((p % W) / cell);
      const e = best.get(key);
      if (!e || cost < e.cost) best.set(key, { a: lo, b: hi, qa: plo, qb: phi, cost, used: false });
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (owner[p] < 0) continue;
        if (x < W - 1) consider(p, p + 1);
        if (y < H - 1) consider(p, p + W);
      }
    }

    const edges = [...best.values()].sort((u, v) => u.cost - v.cost);
    const par = new Int32Array(K);
    for (let i = 0; i < K; i++) par[i] = i;
    const find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const chosen = [], attach = new Map();
    const pt = p => [p % W, (p / W) | 0];
    const addAttach = e => {
      if (!attach.has(e.a)) attach.set(e.a, []);
      if (!attach.has(e.b)) attach.set(e.b, []);
      attach.get(e.a).push(pt(origin[e.qa])); attach.get(e.b).push(pt(origin[e.qb]));
    };
    for (const e of edges) {
      const ra = find(e.a), rb = find(e.b);
      if (ra !== rb) { par[ra] = rb; e.used = true; chosen.push(e); addAttach(e); }
    }

    if (extra) {
      const adj = new Map();
      for (const e of edges) {
        for (const c of [e.a, e.b]) {
          if (c === main) continue;
          if (!adj.has(c)) adj.set(c, []);
          adj.get(c).push(e);
        }
      }
      for (const [cid, list] of adj) {
        if (areas[cid] < (spacing * spacing) / 4) continue;
        const pts = attach.get(cid) || [];
        const c0 = list[0].cost;
        const maxExtra = Math.min(3, Math.floor(Math.sqrt(areas[cid]) / spacing) + 1);
        let added = 0;
        for (const e of list) {
          if (e.used) continue;
          if (e.cost > Math.max(3 * c0, c0 + spacing * 5)) break;
          const p = pt(origin[e.a === cid ? e.qa : e.qb]);
          if (pts.every(o => Math.hypot(o[0] - p[0], o[1] - p[1]) >= spacing)) {
            e.used = true; chosen.push(e); addAttach(e);
            if (++added >= maxExtra) break;
          }
        }
      }
    }

    // Draw each bridge along its path (straightened, so it isn't jagged).
    const chain = q => { const P = []; for (let p = q; p >= 0; p = parent[p]) P.push(pt(p)); return P; };
    for (const e of chosen) {
      const path = chain(e.qa).reverse().concat(chain(e.qb));
      const P = simplifyPath(path, Math.max(1, rad));
      for (let i = 0; i + 1 < P.length; i++) {
        thickLine(m, W, H, P[i][0] + 0.5, P[i][1] + 0.5, P[i + 1][0] + 0.5, P[i + 1][1] + 0.5, rad, 0, mark);
      }
    }
    return chosen.length;
  }

  return { open, close, dilate, modeFilter, mergeSmall, findPieces, dropPieces, thickLine, autoBridge };
})();
