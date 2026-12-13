// "My paints": the spray cans you have on hand. Kept in this browser (localStorage), and
// moved between devices with a link (index.html#paints=...), since the site has no server.
// Entry: { b: 'montana' | 'rustoleum' | 'mtn94' | 'own', code, name, hex, finish, barcode, n (cans) }
'use strict';
const MyPaints = (() => {
  const KEY = 'stencilmaker.mypaints';
  // Every brand in Paints is known; each has a one-letter prefix for the link.
  const BRANDS = Object.keys(Paints), PFX = { montana: 'm', rustoleum: 'r', mtn94: 't', rustoleumMore: 's', krylon: 'k', valspar: 'v', behr: 'b', montanaBlack: 'n', hardcore: 'h', molotow: 'w' };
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
    for (const b of BRANDS) {
      for (const e of Paints[b].colors) out.push({ b, code: e[0], name: e[1], hex: e[2], finish: e[3], barcode: e[4] || '' });
    }
    return out;
  }
  // The can with this barcode (UPC-A and EAN-13 match with or without the leading 0), or null.
  // Barcodes learned from your scans (brands that don't publish them, like MTN 94), kept even
  // after the can is used up and removed: { digits: [brand, code] }.
  const LEARN = 'stencilmaker.barcodes';
  const learned = () => { try { return JSON.parse(localStorage.getItem(LEARN) || '{}') || {}; } catch (e) { return {}; } };
  function learn(code, e) {
    const d = digits(code);
    if (!d || e.b === 'own') return;
    const m = learned(); m[d] = [e.b, e.code];
    try { localStorage.setItem(LEARN, JSON.stringify(m)); } catch (err) {}
  }
  function byBarcode(code, list = load()) {
    const d = digits(code);
    if (!d) return null;
    const cat = catalog(), l = learned()[d];
    return cat.find(e => e.barcode && digits(e.barcode) === d)
      || list.find(e => e.barcode && digits(e.barcode) === d)
      || (l && cat.find(e => e.b === l[0] && e.code === l[1]) && { ...cat.find(e => e.b === l[0] && e.code === l[1]), barcode: code }) || null;
  }
  // Montana Colors (MTN 94, Hardcore...) barcodes start with 8427744.
  const looksMTN = code => digits(code).startsWith('8427744');
  // Search both brands by code, SKU or name words.
  function search(q, max = 40) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const label = e => `${e.code} ${e.name} ${Paints[e.b].label}`.toLowerCase();
    return catalog().filter(e => words.every(w => label(e).includes(w))).slice(0, max);
  }
  function add(e, n = 1) {
    if (e.barcode) learn(e.barcode, e);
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

  // Compact text for the link: m~G1000~2 | r~334072~1 | t~RV-302~1~barcode | o~name~#hex~barcode~1
  function encode(list = load()) {
    const esc = s => String(s).replace(/[~|]/g, ' ');
    return list.map(e => (e.b === 'own' ? ['o', esc(e.name), e.hex, e.barcode || '', e.n || 1] : [PFX[e.b], esc(e.code), e.n || 1, e.barcode || '']).join('~')).join('|');
  }
  function decode(text) {
    const cat = catalog(), out = [];
    for (const part of String(text).split('|')) {
      const f = part.split('~');
      if (f[0] === 'o' && /^#[0-9a-f]{6}$/i.test(f[2] || '')) out.push({ b: 'own', code: '', name: f[1] || 'My color', hex: f[2].toLowerCase(), finish: '', barcode: f[3] || '', n: +f[4] || 1 });
      else {
        const b = BRANDS.find(k => PFX[k] === f[0]), e = b && cat.find(x => x.b === b && x.code === f[1]);
        if (e) out.push({ ...e, n: +f[2] || 1, barcode: e.barcode || f[3] || '' });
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
  // Cans scanned that no list knows yet, to sort out later: [{ code, t }].
  const UNK = 'stencilmaker.unknown';
  const unknown = () => { try { return JSON.parse(localStorage.getItem(UNK) || '[]') || []; } catch (e) { return []; } };
  function setUnknown(l) { try { localStorage.setItem(UNK, JSON.stringify(l)); } catch (e) {} }
  function addUnknown(code) { const l = unknown(); const c = l.find(x => digits(x.code) === digits(code)); if (c) c.n = (c.n || 1) + 1; else l.push({ code, n: 1, t: Date.now() }); setUnknown(l); return l; }
  const dropUnknown = code => setUnknown(unknown().filter(x => digits(x.code) !== digits(code)));
  function noteUnknown(code, fields) { const l = unknown(); const c = l.find(x => digits(x.code) === digits(code)); if (c) { Object.assign(c, fields); setUnknown(l); } }

  // The can named by text read off its label (code like RV-302, G6280, BLK 1005, 334072, or
  // the color's name). Returns { e, sure } for the best match, or null. barcode narrows it to
  // Montana Colors when it is one of theirs.
  const norm = t => ' ' + String(t).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim() + ' ';
  function fromText(text, barcode = '') {
    const T = norm(text);
    // letter O / I / L next to digits is usually a misread 0 / 1
    const D = T.replace(/O(?=\d)|(?<=\d)O/g, '0').replace(/[IL](?=\d)|(?<=\d)[IL]/g, '1');
    const mtn = barcode && looksMTN(barcode);
    const hits = [];
    for (const e of catalog()) {
      if (mtn && e.b !== 'mtn94' && e.b !== 'hardcore') continue;
      let s = 0;
      const name = norm(e.name.replace(/\(.*?\)/g, ' ')), code = norm(e.code);
      if (code !== name && code.replace(/ /g, '').length >= 3) {
        const re = new RegExp(code.trim().replace(/ /g, ' ?').replace(/([A-Z])(\d)/g, '$1 ?$2').replace(/(\d)([A-Z])/g, '$1 ?$2'));
        if (new RegExp(' ' + re.source + ' ').test(D)) s += 3;
      }
      if (name.trim().length >= 6 && T.includes(name)) s += 2;
      if (s) hits.push({ e, s: s + (e.barcode ? 0 : 0.5) });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.s - a.s);
    return { e: hits[0].e, sure: hits[0].s >= 2 && (hits.length === 1 || hits[0].s > hits[1].s) };
  }

  // Every can the text read off a label might be, best first: [{ e, s }]. Forgiving: words of
  // the color's name count even with one letter misread, and the brand / product line
  // (ColorMaxx, Fusion, Gloss...) helps break ties. For "Read the name" on the phone.
  function lev(a, b) {
    const d = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let p = d[0]; d[0] = i;
      for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; }
    }
    return d[b.length];
  }
  function candidates(text, barcode = '', max = 6) {
    const T = norm(text), D = T.replace(/O(?=\d)|(?<=\d)O/g, '0').replace(/[IL](?=\d)|(?<=\d)[IL]/g, '1');
    const words = s => norm(s).trim().split(' ').filter(w => w.length >= 3);
    const read = [...new Set(words(T).concat(words(D)))];
    if (!read.length) return [];
    const memo = new Map();
    const near = w => {
      if (memo.has(w)) return memo.get(w);
      let v = read.includes(w) ? 1 : 0;
      if (!v && w.length >= 5) for (const r of read) if (Math.abs(r.length - w.length) <= 1 && lev(r, w) <= 1) { v = 0.8; break; }
      memo.set(w, v); return v;
    };
    const mtn = barcode && looksMTN(barcode), hits = [];
    for (const e of catalog()) {
      if (mtn && e.b !== 'mtn94' && e.b !== 'hardcore') continue;
      const nameW = words(e.name.replace(/\(.*?\)/g, ' '));
      let s = 0;
      if (nameW.length) {
        let got = 0;
        for (const w of nameW) got += near(w);
        // a whole name counts more, unless it's one short common word ("Red", "Gold")
        const whole = got >= nameW.length * 0.99 && (nameW.length > 1 || nameW[0].length >= 6);
        if (got) s += 2 * got / nameW.length + (whole ? 1 : 0) + 0.15 * got;
      }
      const code = norm(e.code);
      if (code !== norm(e.name) && code.replace(/ /g, '').length >= 3) {
        const re = code.trim().replace(/ /g, ' ?').replace(/([A-Z])(\d)/g, '$1 ?$2').replace(/(\d)([A-Z])/g, '$1 ?$2');
        if (new RegExp(' ' + re + ' ').test(D)) s += 3;
      }
      if (!s) continue;
      for (const w of words(((e.name.match(/\((.*?)\)/) || [])[1] || ''))) s += 0.4 * near(w); // product line, finish
      for (const w of new Set(words(Paints[e.b].label))) s += 0.8 * near(w); // brand
      hits.push({ e, s });
    }
    hits.sort((a, b) => b.s - a.s);
    return hits.filter(h => h.s >= hits[0].s * 0.5).slice(0, max);
  }

  const link = (base, list = load()) => `${base}#paints=${encodeURIComponent(encode(list))}`;

  return { load, save, catalog, byBarcode, looksMTN, unknown, addUnknown, dropUnknown, noteUnknown, fromText, candidates, search, add, setCount, brandLabel, encode, decode, merge, link };
})();
