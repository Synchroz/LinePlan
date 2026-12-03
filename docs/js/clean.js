// JavaScript port of lineplan/clean.py; tests/test_clean.py checks both give identical output.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Clean = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const WS = '[ \\t\\r\\n\\f\\v\\u00a0]';
  const MISSING = new Set(['', 'na', 'n/a', 'null', 'none', '-', '--', 'nan', '?', '#n/a']);
  const TRUE = new Set(['true', 'yes', 'y', '1', 'ya', 't', 'benar', 'ok']);
  const FALSE = new Set(['false', 'no', 'n', '0', 'tidak', 'f', 'salah']);
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, agu: 8, ags: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, des: 12 };
  const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY', 'YYYYMMDD'];
  const TYPES = ['text', 'category', 'integer', 'number', 'date', 'boolean'];
  const RE_YMD = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/;
  const RE_ABY = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/;
  const RE_DMONY = /^(\d{1,2})[ -]([A-Za-z]{3,})\.?[ ,-]*(\d{2,4})/;
  const RE_MONDY = /^([A-Za-z]{3,})\.?[ -](\d{1,2}),?[ -](\d{2,4})/;
  const RE_COMPACT = /^(\d{4})(\d{2})(\d{2})$/;
  const RE_NUM = /^[-+]?[0-9]+(\.[0-9]+)?$/;
  const RE_NUM_TEXT = /^[-+]?(?:[A-Za-z$€£¥]{1,3}\.?)?[0-9.,]+(?:[A-Za-z%]{1,6}\.?)?$/;
  const RE_TRIM = new RegExp(`^${WS}+|${WS}+$`, 'g');
  const RE_SPACES = new RegExp(`${WS}+`, 'g');

  const trim = s => s.replace(RE_TRIM, '');
  const normKey = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const title = s => s.split(' ').map(w => w.slice(0, 1).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  const roundHalfUp = (x, d = 0) => { const f = 10 ** d; return Math.floor(x * f + 0.5) / f; };
  const tidyNumber = x => x; // JS numbers have no int/float split
  const pad = (n, w) => String(n).padStart(w, '0');

  function parseNumber(s, decimal = 'auto', integer = false) {
    const compact = s.replace(RE_SPACES, '');
    if (!RE_NUM_TEXT.test(compact)) return null;
    let t = compact.replace(/[^0-9,.+-]/g, '');
    if (!/[0-9]/.test(t) || !/^[-+]?[0-9,.]+$/.test(t)) return null;
    if (decimal === ',') t = t.replace(/\./g, '').replace(/,/g, '.');
    else if (decimal === '.') t = t.replace(/,/g, '');
    else if (t.includes(',') && t.includes('.')) {
      t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(/,/g, '.') : t.replace(/,/g, '');
    } else {
      const sep = t.includes(',') ? ',' : t.includes('.') ? '.' : null;
      if (sep) {
        const parts = t.split(sep);
        if (parts.length > 2 || (parts[1].length === 3 && (integer || sep === ',') && parts[0].replace(/^[+-]+/, '').length <= 3)) t = t.split(sep).join('');
        else t = t.split(sep).join('.');
      }
    }
    if (!RE_NUM.test(t)) return null;
    const v = parseFloat(t);
    return integer ? roundHalfUp(v) : v;
  }

  const daysInMonth = (y, m) => m === 2 ? (((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
  const valid = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m) && y >= 1900 && y <= 2200 ? [y, m, d] : null);
  const fullYear = y => (y.length <= 2 ? 2000 + parseInt(y, 10) : parseInt(y, 10));

  function parseDate(s, order = 'dmy') {
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      const v = parseFloat(s);
      if (v >= 20000 && v <= 80000) {
        const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5);
        return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
      }
    }
    let m = s.match(RE_COMPACT);
    if (m) return valid(+m[1], +m[2], +m[3]);
    m = s.match(RE_YMD);
    if (m) return valid(+m[1], +m[2], +m[3]);
    m = s.match(RE_ABY);
    if (m) { const a = +m[1], b = +m[2], y = fullYear(m[3]); return order === 'dmy' ? valid(y, b, a) : valid(y, a, b); }
    m = s.match(RE_DMONY);
    if (m && m[2].slice(0, 3).toLowerCase() in MONTHS) return valid(fullYear(m[3]), MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
    m = s.match(RE_MONDY);
    if (m && m[1].slice(0, 3).toLowerCase() in MONTHS) return valid(fullYear(m[3]), MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
    return null;
  }

  function detectDateOrder(values) {
    let seenB = false;
    for (const s of values) {
      const m = s.match(RE_ABY);
      if (m && +m[1] > 12) return 'dmy';
      if (m && +m[2] > 12) seenB = true;
    }
    return seenB ? 'mdy' : 'dmy';
  }

  const formatDate = ([y, m, d], fmt) => fmt.replace('YYYY', pad(y, 4)).replace('MM', pad(m, 2)).replace('DD', pad(d, 2));
  const asText = v => (v === null || v === undefined ? '' : v === true ? 'true' : v === false ? 'false' : String(v));

  function quantile(sorted, q) {
    const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.min(lo + 1, sorted.length - 1);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  const mean = vals => { let tot = 0; for (const v of vals) tot += v; return tot / vals.length; };
  function mode(vals) {
    const counts = new Map(), first = new Map();
    vals.forEach((v, i) => { const k = asText(v); counts.set(k, (counts.get(k) || 0) + 1); if (!first.has(k)) first.set(k, [i, v]); });
    let best = null;
    for (const k of counts.keys()) if (best === null || counts.get(k) > counts.get(best) || (counts.get(k) === counts.get(best) && first.get(k)[0] < first.get(best)[0])) best = k;
    return first.get(best)[1];
  }
  const numCmp = (a, b) => a - b;

  function convert(raw, col, cfg, dateOrder) {
    let s = raw;
    if (cfg.trim !== false) s = trim(s);
    if (cfg.collapse_spaces !== false) s = s.replace(RE_SPACES, ' ');
    if (MISSING.has(s.toLowerCase())) return [null, true, false, false];
    const typ = col.type || 'text', kase = col.case || 'none';
    if (typ === 'text' || typ === 'category') s = kase === 'upper' ? s.toUpperCase() : kase === 'lower' ? s.toLowerCase() : kase === 'title' ? title(s) : s;
    let mapped = false;
    const vmap = col.map || {};
    if (Object.prototype.hasOwnProperty.call(vmap, normKey(s))) { s = vmap[normKey(s)]; mapped = true; }
    if (typ === 'text' || typ === 'category') return [s, false, false, mapped];
    let v;
    if (typ === 'integer' || typ === 'number') {
      v = parseNumber(s, col.decimal || 'auto', typ === 'integer');
      if (v !== null && typ === 'number' && col.decimals != null) v = roundHalfUp(v, col.decimals);
    } else if (typ === 'date') {
      const ymd = parseDate(s, dateOrder);
      v = ymd ? formatDate(ymd, col.date_format || 'YYYY-MM-DD') : null;
    } else if (typ === 'boolean') {
      const low = s.toLowerCase();
      v = TRUE.has(low) ? true : FALSE.has(low) ? false : null;
    } else throw new Error(`unknown type "${typ}"`);
    return [v, false, v === null, mapped];
  }

  function applyRecipe(table, recipe) {
    const header = table.length ? table[0].map(h => trim(String(h ?? ''))) : [];
    const width = header.length;
    let body = table.slice(1).map(r => { const x = r.map(c => (c === null || c === undefined ? '' : String(c))); while (x.length < width) x.push(''); return x.slice(0, width); });
    const report = { rows_in: body.length, empty_rows: 0, outlier_rows: 0, missing_rows: 0, duplicate_rows: 0, columns: [], log: [] };
    if (recipe.drop_empty_rows !== false) {
      const kept = body.filter(r => r.some(c => trim(c)));
      report.empty_rows = body.length - kept.length;
      body = kept;
    }
    const lookup = new Map();
    header.forEach((h, i) => { if (!lookup.has(h.toLowerCase())) lookup.set(h.toLowerCase(), i); });
    const cols = recipe.columns.map(col => {
      const idx = lookup.get(trim(col.source).toLowerCase());
      if (idx === undefined) throw new Error(`column "${col.source}" not found in the file`);
      return [col, idx];
    });

    const values = [], stats = [];
    for (const [col, idx] of cols) {
      let order = col.date_order || 'auto';
      if (col.type === 'date' && order === 'auto') order = detectDateOrder(body.map(r => trim(r[idx])));
      const st = { name: col.name || col.source, date_order: col.type === 'date' ? order : null, missing: 0, invalid: 0, mapped: 0, clipped: 0, filled: 0, changed: 0 };
      const vals = [];
      for (const r of body) {
        const [v, miss, bad, mapped] = convert(r[idx], col, recipe, order);
        st.missing += miss; st.invalid += bad; st.mapped += mapped;
        vals.push(v);
      }
      values.push(vals); stats.push(st);
    }

    let drop = new Array(body.length).fill(false);
    cols.forEach(([col], c) => {
      const vals = values[c], st = stats[c], how = col.outliers || 'keep';
      if (!['integer', 'number'].includes(col.type) || how === 'keep') return;
      const nums = vals.filter(v => v !== null).sort(numCmp);
      if (nums.length < 4) return;
      const q1 = quantile(nums, 0.25), q3 = quantile(nums, 0.75), k = col.outlier_k ?? 3;
      const lo = q1 - k * (q3 - q1), hi = q3 + k * (q3 - q1);
      st.bounds = [lo, hi];
      vals.forEach((v, i) => {
        if (v === null || (lo <= v && v <= hi)) return;
        if (how === 'drop') drop[i] = true;
        else { const cl = v < lo ? lo : hi; vals[i] = col.type === 'integer' ? roundHalfUp(cl) : cl; st.clipped += 1; }
      });
    });
    report.outlier_rows = drop.filter(Boolean).length;
    let keepIdx = body.map((_, i) => i).filter(i => !drop[i]);

    const drop2 = new Map(keepIdx.map(i => [i, false]));
    cols.forEach(([col], c) => {
      const vals = values[c], st = stats[c], how = col.missing || 'keep';
      const present = keepIdx.map(i => vals[i]).filter(v => v !== null);
      let fill = null;
      if ((how === 'mean' || how === 'median') && ['integer', 'number'].includes(col.type) && present.length) {
        if (how === 'mean') fill = mean(present);
        else { const s = present.slice().sort(numCmp), n = s.length; fill = n % 2 ? s[Math.floor(n / 2)] : (s[n / 2 - 1] + s[n / 2]) / 2; }
        fill = col.type === 'integer' ? roundHalfUp(fill) : (col.decimals != null ? roundHalfUp(fill, col.decimals) : fill);
      } else if (how === 'mode' && present.length) fill = mode(present);
      else if (how === 'fill') {
        const [v, , bad] = convert(String(col.fill ?? ''), Object.assign({}, col, { map: {} }), recipe, st.date_order || 'dmy');
        fill = bad || v === null ? String(col.fill ?? '') : v;
      }
      for (const i of keepIdx) {
        if (vals[i] !== null) continue;
        if (how === 'drop') drop2.set(i, true);
        else if (fill !== null) { vals[i] = fill; st.filled += 1; }
      }
    });
    report.missing_rows = [...drop2.values()].filter(Boolean).length;
    keepIdx = keepIdx.filter(i => !drop2.get(i));

    const names = stats.map(s => s.name);
    let out = keepIdx.map(i => cols.map((_, c) => values[c][i]));
    let src = keepIdx.map(i => cols.map(([, idx]) => body[i][idx]));
    const modeD = recipe.dedupe || 'none';
    if (modeD !== 'none') {
      const keyCols = modeD === 'key' ? (recipe.dedupe_key || []).filter(k => names.includes(k)).map(k => names.indexOf(k)) : names.map((_, i) => i);
      const seen = new Set(), rows2 = [], src2 = [];
      out.forEach((r, j) => {
        const k = JSON.stringify(keyCols.map(c => asText(r[c])));
        if (seen.has(k)) return;
        seen.add(k); rows2.push(r); src2.push(src[j]);
      });
      report.duplicate_rows = out.length - rows2.length;
      out = rows2; src = src2;
    }
    stats.forEach((st, c) => { st.changed = out.filter((r, j) => asText(r[c]) !== src[j][c]).length; });
    report.columns = stats;
    report.rows_out = out.length;
    report.log = makeLog(report);
    return [{ columns: names, rows: out }, report];
  }

  function makeLog(rep) {
    const lines = [];
    for (const [key, label] of [['empty_rows', 'empty rows removed'], ['outlier_rows', 'rows removed as outliers'],
      ['missing_rows', 'rows removed for missing required values'], ['duplicate_rows', 'duplicate rows removed']]) {
      if (rep[key]) lines.push(`${rep[key]} ${label}`);
    }
    for (const st of rep.columns) {
      const parts = ['invalid', 'mapped', 'clipped', 'filled', 'changed'].filter(k => st[k]).map(k => `${st[k]} ${k}`);
      if (parts.length) lines.push(`${st.name}: ${parts.join(', ')}`);
    }
    return lines;
  }

  // Guess a column type from raw strings: the type under which most non-missing values parse.
  function guessType(values) {
    const vals = values.map(v => trim(String(v ?? ''))).filter(v => !MISSING.has(v.toLowerCase()));
    if (!vals.length) return 'text';
    const share = f => vals.filter(f).length / vals.length;
    if (share(v => TRUE.has(v.toLowerCase()) || FALSE.has(v.toLowerCase())) >= 0.9) return 'boolean';
    const order = detectDateOrder(vals);
    if (share(v => /[-/.\s]/.test(v) && parseDate(v, order) !== null) >= 0.8) return 'date';
    if (share(v => parseNumber(v, 'auto', true) !== null && /\d/.test(v)) >= 0.8) {
      return share(v => { const t = v.replace(/[^0-9,.]/g, ''); return /[.,]\d{1,2}$/.test(t); }) > 0.2 ? 'number' : 'integer';
    }
    const distinct = new Set(vals.map(normKey)).size;
    return distinct <= Math.max(3, vals.length * 0.3) ? 'category' : 'text';
  }

  function parseCSV(text) {
    text = text.replace(/^﻿/, '');
    const first = text.split(/\r?\n/)[0] || '';
    const delim = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function toCSV(result) {
    const q = v => { const s = asText(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return [result.columns.map(q).join(','), ...result.rows.map(r => r.map(q).join(','))].join('\n') + '\n';
  }

  return { applyRecipe, parseCSV, toCSV, guessType, normKey, detectDateOrder, parseNumber, parseDate, DATE_FORMATS, TYPES, MISSING };
});
