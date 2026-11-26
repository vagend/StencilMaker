// Turns a cut mask into smooth vector cut lines (SVG path data).
'use strict';
const Trace = (() => {
  // Follows pixel edges between cut (1) and material (0). Returns closed outlines as flat
  // [x0,y0,x1,y1,...] arrays of pixel-corner coordinates, with a point at every turn.
  function outlines(m, W, H) {
    const VW = W + 1, out = new Uint8Array(VW * (H + 1));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!m[i]) continue;
        if (y === 0 || !m[i - W]) out[y * VW + x] |= 1;            // east along top
        if (x === W - 1 || !m[i + 1]) out[y * VW + x + 1] |= 2;    // south along right
        if (y === H - 1 || !m[i + W]) out[(y + 1) * VW + x + 1] |= 4; // west along bottom
        if (x === 0 || !m[i - 1]) out[(y + 1) * VW + x] |= 8;      // north along left
      }
    }
    const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1], polys = [];
    for (let v = 0; v < out.length; v++) {
      while (out[v]) {
        let dir = out[v] & 1 ? 0 : out[v] & 2 ? 1 : out[v] & 4 ? 2 : 3;
        let x = v % VW, y = (v / VW) | 0, cur = v;
        const pts = [x, y];
        for (;;) {
          out[cur] &= ~(1 << dir);
          x += DX[dir]; y += DY[dir]; cur = y * VW + x;
          if (cur === v) break;
          const b = out[cur], r = (dir + 1) & 3, l = (dir + 3) & 3;
          let nd;
          if (b & (1 << r)) nd = r; else if (b & (1 << dir)) nd = dir; else if (b & (1 << l)) nd = l; else break;
          if (nd !== dir) pts.push(x, y);
          dir = nd;
        }
        if (pts.length >= 6) polys.push(pts);
      }
    }
    return polys;
  }

  // Douglas-Peucker simplification of a closed outline; returns [[x,y], ...].
  function simplify(flat, tol) {
    const n = flat.length / 2;
    const P = i => [flat[(i % n) * 2], flat[(i % n) * 2 + 1]];
    if (n < 4) return Array.from({ length: n }, (_, i) => P(i));
    let far = 0, fd = -1;
    for (let i = 1; i < n; i++) {
      const dx = flat[i * 2] - flat[0], dy = flat[i * 2 + 1] - flat[1], d = dx * dx + dy * dy;
      if (d > fd) { fd = d; far = i; }
    }
    const keep = new Uint8Array(n);
    keep[0] = keep[far] = 1;
    const st = [[0, far], [far, n]], tol2 = tol * tol;
    while (st.length) {
      const [a, b] = st.pop();
      if (b - a < 2) continue;
      const [ax, ay] = P(a), [bx, by] = P(b);
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      let mi = -1, md = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = P(i);
        let d;
        if (len2 === 0) d = (px - ax) ** 2 + (py - ay) ** 2;
        else { const c = (px - ax) * dy - (py - ay) * dx; d = (c * c) / len2; }
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol2) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    const res = [];
    for (let i = 0; i < n; i++) if (keep[i]) res.push(P(i));
    return res;
  }

  const num = v => String(Math.round(v * 100) / 100);

  // Smooth closed path through the simplified points. Sharp turns (> 60°) stay corners.
  function toPath(P, k) {
    const n = P.length;
    if (n < 3) return '';
    const mid = i => { const a = P[i], b = P[(i + 1) % n]; return [(a[0] + b[0]) / 2 * k, (a[1] + b[1]) / 2 * k]; };
    let m = mid(n - 1);
    let d = `M${num(m[0])} ${num(m[1])}`;
    for (let i = 0; i < n; i++) {
      const a = P[(i + n - 1) % n], p = P[i], b = P[(i + 1) % n];
      const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
      const cos = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
      m = mid(i);
      if (cos < 0.5) d += `L${num(p[0] * k)} ${num(p[1] * k)}L${num(m[0])} ${num(m[1])}`;
      else d += `Q${num(p[0] * k)} ${num(p[1] * k)} ${num(m[0])} ${num(m[1])}`;
    }
    return d + 'Z';
  }

  // All cut lines of a mask as one SVG path string, scaled by k (pixels -> mm).
  function maskToPath(m, W, H, tol, k) {
    let d = '';
    for (const poly of outlines(m, W, H)) d += toPath(simplify(poly, tol), k);
    return d;
  }

  return { outlines, simplify, toPath, maskToPath, num };
})();
