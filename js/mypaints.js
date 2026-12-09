// "My paints": the spray cans you have on hand. Kept in this browser (localStorage), and
// moved between devices with a link (index.html#paints=...), since the site has no server.
// Entry: { b: 'montana' | 'rustoleum' | 'own', code, name, hex, finish, barcode, n (cans) }
'use strict';
const MyPaints = (() => {
  const KEY = 'stencilmaker.mypaints';
  const digits = s => String(s || '').replace(/\D/g, '').replace(/^0+/, '');

  function load() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
  }
  const same = (a, b) => a.b === b.b && (a.b === 'own' ? a.name === b.name && a.hex === b.hex : a.code === b.code);

  // Every can of both brands, as entries.
  function catalog() {
    const out = [];
    for (const b of ['montana', 'rustoleum']) {
      for (const e of Paints[b].colors) out.push({ b, code: e[0], name: e[1], hex: e[2], finish: e[3], barcode: e[4] || '' });
    }
    return out;
  }
  // The can with this barcode (UPC-A and EAN-13 match with or without the leading 0), or null.
  function byBarcode(code, list = load()) {
    const d = digits(code);
    if (!d) return null;
    return catalog().find(e => e.barcode && digits(e.barcode) === d)
      || list.find(e => e.barcode && digits(e.barcode) === d) || null;
  }
  // Search both brands by code, SKU or name words.
  function search(q, max = 40) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const label = e => `${e.code} ${e.name} ${Paints[e.b].label}`.toLowerCase();
    return catalog().filter(e => words.every(w => label(e).includes(w))).slice(0, max);
  }
  function add(e, n = 1) {
    const list = load(), have = list.find(x => same(x, e));
    if (have) { have.n = (have.n || 1) + n; if (e.barcode && !have.barcode) have.barcode = e.barcode; }
    else list.push({ b: e.b, code: e.code || '', name: e.name, hex: e.hex, finish: e.finish || '', barcode: e.barcode || '', n });
    save(list);
    return list;
  }
  function setCount(i, n) {
    const list = load();
    if (!list[i]) return list;
    if (n <= 0) list.splice(i, 1); else list[i].n = n;
    save(list);
    return list;
  }
  const brandLabel = e => (e.b === 'own' ? 'my own' : Paints[e.b].label);

  // Compact text for the link: m~G1000~2 | r~334072~1 | o~name~#hex~barcode~1
  function encode(list = load()) {
    const esc = s => String(s).replace(/[~|]/g, ' ');
    return list.map(e => (e.b === 'own' ? ['o', esc(e.name), e.hex, e.barcode || '', e.n || 1] : [e.b[0], esc(e.code), e.n || 1]).join('~')).join('|');
  }
  function decode(text) {
    const cat = catalog(), out = [];
    for (const part of String(text).split('|')) {
      const f = part.split('~');
      if (f[0] === 'o' && /^#[0-9a-f]{6}$/i.test(f[2] || '')) out.push({ b: 'own', code: '', name: f[1] || 'My color', hex: f[2].toLowerCase(), finish: '', barcode: f[3] || '', n: +f[4] || 1 });
      else if (f[0] === 'm' || f[0] === 'r') {
        const b = f[0] === 'm' ? 'montana' : 'rustoleum', e = cat.find(x => x.b === b && x.code === f[1]);
        if (e) out.push({ ...e, n: +f[2] || 1 });
      }
    }
    return out;
  }
  // Adds the cans in a link's text to this browser's list. Returns how many kinds were new.
  function merge(text) {
    const list = load();
    let fresh = 0;
    for (const e of decode(text)) {
      const have = list.find(x => same(x, e));
      if (have) have.n = Math.max(have.n || 1, e.n || 1); else { list.push(e); fresh++; }
    }
    save(list);
    return fresh;
  }
  const link = (base, list = load()) => `${base}#paints=${encodeURIComponent(encode(list))}`;

  return { load, save, catalog, byBarcode, search, add, setCount, brandLabel, encode, decode, merge, link };
})();
