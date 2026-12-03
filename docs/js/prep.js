'use strict';
// Data prep: load any table, choose what to keep and how each column should look, get a cleaned file
// plus a reusable recipe (python -m lineplan clean ... --recipe recipe.json does the same headless).
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const TARGETS = ['order_id', 'customer', 'product', 'qty', 'due_date', 'rush'];
const TARGET_RE = {
  order_id: /order|^po\b|so\s*no|nomor|no\.?\s*order/i, customer: /cust|client|buyer|pelanggan/i,
  product: /item\s*code|product|sku|part|kode/i, qty: /qty|quantity|jumlah|pcs/i,
  due_date: /due|deliver|ship|kirim|deadline/i, rush: /rush|urgent|priority|mendesak/i,
};
const DP = { name: '', table: null, sheets: null, cols: [], rules: null, out: null, rep: null, err: null, view: 'after', alignDays: 2, align: true, msg: null };

const snake = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'column';
const tokens = v => v.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const similar = (a, b) => a.length === b.length && a.every((x, i) => x === b[i] || (x.length >= 3 && b[i].length >= 3 && (x.startsWith(b[i]) || b[i].startsWith(x))));
const caseOf = (s, k) => (k === 'upper' ? s.toUpperCase() : k === 'lower' ? s.toLowerCase() : k === 'title' ? s.split(' ').map(w => w.slice(0, 1).toUpperCase() + w.slice(1).toLowerCase()).join(' ') : s);

function rawValues(i) { return DP.table.slice(1).map(r => String(r[i] ?? '').trim().replace(/\s+/g, ' ')); }

// Variants of one value ("Cust. C", "customer c", "CUSTOMER C ") grouped by matching word tokens.
function clusters(col) {
  const counts = new Map();
  for (const v of rawValues(col.i)) if (!Clean.MISSING.has(v.toLowerCase())) counts.set(v, (counts.get(v) || 0) + 1);
  const groups = [];
  // on equal counts the longer spelling leads, so "Customer B" is suggested over the abbreviation "Cust. B"
  for (const [v, n] of [...counts].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1))) {
    const tok = tokens(v);
    if (!tok.length) continue;
    const g = groups.find(x => similar(x.tok, tok));
    if (g) g.items.push([v, n]); else groups.push({ tok, items: [[v, n]] });
  }
  return groups.filter(g => g.items.length > 1).map(g => {
    const cased = g.items.map(([v]) => caseOf(v, col.case));
    const target = cased.find(v => v !== v.toUpperCase() && v !== v.toLowerCase()) || cased[0];
    return { target, items: g.items, keys: [...new Set(g.items.map(([v]) => Clean.normKey(v)))] };
  });
}

function guessColumns() {
  const header = DP.table[0].map(h => String(h ?? '').trim());
  const used = new Set();
  DP.cols = header.map((h, i) => {
    const vals = DP.table.slice(1).map(r => r[i]);
    let type = Clean.guessType(vals);
    const nonMissing = vals.filter(v => !Clean.MISSING.has(String(v ?? '').trim().toLowerCase()));
    if (/date|tgl|tanggal|due|deadline/i.test(h) && type === 'integer' && nonMissing.every(v => +v >= 20000 && +v <= 80000)) type = 'date';
    let target = '';
    for (const k of TARGETS) if (!used.has(k) && TARGET_RE[k].test(h)) { target = k; used.add(k); break; }
    if (target === 'qty' && !['integer', 'number'].includes(type)) type = 'integer';
    if (target === 'due_date') type = 'date';
    if (target === 'rush') type = 'boolean';
    const col = { i, source: h || `column_${i + 1}`, keep: nonMissing.length / Math.max(1, vals.length) > 0.2, name: target || snake(h),
      type, case: ['order_id', 'product'].includes(target) ? 'upper' : target === 'customer' ? 'title' : 'none',
      missing: ['order_id', 'product', 'due_date'].includes(target) ? 'drop' : target === 'qty' ? 'median' : target === 'customer' ? 'fill' : target === 'rush' ? 'fill' : 'keep',
      fill: target === 'customer' ? 'Unknown' : target === 'rush' ? 'no' : '',
      outliers: target === 'qty' ? 'drop' : 'keep', outlier_k: 3, decimals: null, decimal: 'auto', date_order: 'auto', date_format: 'YYYY-MM-DD', map: {}, target };
    if (type === 'category' || target === 'customer') for (const g of clusters(col)) for (const k of g.keys) col.map[k] = g.target;
    return col;
  });
  DP.rules = { trim: true, collapse_spaces: true, drop_empty_rows: true, dedupe: used.has('order_id') ? 'key' : 'rows', dedupe_key: used.has('order_id') ? ['order_id'] : [] };
}

function recipe() {
  const pick = c => {
    const o = { source: c.source, name: c.name, type: c.type, missing: c.missing };
    if (c.missing === 'fill') o.fill = c.fill;
    if (['text', 'category'].includes(c.type)) { if (c.case !== 'none') o.case = c.case; if (Object.keys(c.map).length) o.map = c.map; }
    if (['integer', 'number'].includes(c.type)) { o.decimal = c.decimal; if (c.outliers !== 'keep') { o.outliers = c.outliers; o.outlier_k = c.outlier_k; } if (c.type === 'number' && c.decimals != null) o.decimals = c.decimals; }
    if (c.type === 'date') { o.date_order = c.date_order; o.date_format = c.date_format; }
    return o;
  };
  return Object.assign({ version: 1 }, DP.rules, { columns: DP.cols.filter(c => c.keep).map(pick) });
}

function recompute() {
  DP.msg = null;
  try { [DP.out, DP.rep] = Clean.applyRecipe(DP.table, recipe()); DP.err = null; } catch (e) { DP.out = null; DP.rep = null; DP.err = e.message; }
}

function loadTable(name, table) {
  DP.name = name;
  DP.table = table.filter((r, i) => i === 0 || r.length);
  if (!DP.table.length || !DP.table[0].length) { DP.err = t('dpEmpty'); DP.cols = []; render(); return; }
  guessColumns(); recompute(); render();
}

function loadScript(src) {
  return new Promise((ok, fail) => { if (window.XLSX) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => fail(new Error('could not load ' + src)); document.head.appendChild(s); });
}

async function readFile(file) {
  const name = file.name, ext = name.split('.').pop().toLowerCase();
  try {
    if (ext === 'xlsx' || ext === 'xls') {
      await loadScript(XLSX_URL);
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      DP.sheets = { wb, names: wb.SheetNames, current: wb.SheetNames[0] };
      return loadTable(name, sheetTable(wb, wb.SheetNames[0]));
    }
    DP.sheets = null;
    const text = await file.text();
    if (ext === 'json') {
      const rows = JSON.parse(text);
      if (!Array.isArray(rows)) throw new Error(t('dpJsonShape'));
      const header = [...new Set(rows.flatMap(r => Object.keys(r)))];
      return loadTable(name, [header, ...rows.map(r => header.map(h => (r[h] == null ? '' : typeof r[h] === 'object' ? JSON.stringify(r[h]) : String(r[h]))))]);
    }
    loadTable(name, Clean.parseCSV(text));
  } catch (e) { DP.err = e.message; render(); }
}
const sheetTable = (wb, nm) => XLSX.utils.sheet_to_json(wb.Sheets[nm], { header: 1, raw: true, defval: '' }).map(r => r.map(v => (v == null ? '' : String(v))));

async function loadRecipeFile(file) {
  try {
    const rec = JSON.parse(await file.text());
    if (!Array.isArray(rec.columns)) throw new Error(t('dpRecipeShape'));
    if (!DP.table) throw new Error(t('dpRecipeFirst'));
    const bySrc = new Map(rec.columns.map(c => [c.source.trim().toLowerCase(), c]));
    for (const col of DP.cols) {
      const r = bySrc.get(col.source.trim().toLowerCase());
      col.keep = !!r;
      if (r) Object.assign(col, { name: r.name || col.source, type: r.type || 'text', case: r.case || 'none', missing: r.missing || 'keep', fill: r.fill ?? '',
        outliers: r.outliers || 'keep', outlier_k: r.outlier_k ?? 3, decimals: r.decimals ?? null, decimal: r.decimal || 'auto',
        date_order: r.date_order || 'auto', date_format: r.date_format || 'YYYY-MM-DD', map: r.map || {} });
    }
    DP.rules = { trim: rec.trim !== false, collapse_spaces: rec.collapse_spaces !== false, drop_empty_rows: rec.drop_empty_rows !== false, dedupe: rec.dedupe || 'none', dedupe_key: rec.dedupe_key || [] };
    recompute();
  } catch (e) { DP.err = e.message; }
  render();
}

// Formatted date back to ISO, using the output format the user chose.
function isoFrom(s, fmt) {
  const order = fmt.startsWith('MM') ? 'mdy' : 'dmy';
  const ymd = Clean.parseDate(String(s), order);
  return ymd ? `${ymd[0]}-${pad(ymd[1])}-${pad(ymd[2])}` : null;
}

function toPlanner() {
  const names = DP.out.columns, kept = DP.cols.filter(c => c.keep);
  const at = k => { const c = kept.find(x => x.target === k); return c ? names.indexOf(c.name) : -1; };
  const fmt = (kept.find(c => c.target === 'due_date') || {}).date_format || 'YYYY-MM-DD';
  const orders = [], skipped = { product: 0, qty: 0, id: 0, due: 0 }, seen = new Set();
  for (const r of DP.out.rows) {
    const id = r[at('order_id')], prod = String(r[at('product')] ?? ''), qty = Number(r[at('qty')]);
    const iso = r[at('due_date')] == null ? null : isoFrom(r[at('due_date')], fmt);
    if (id == null || id === '' || seen.has(String(id))) { skipped.id++; continue; }
    if (!P[prod]) { skipped.product++; continue; }
    if (!(qty > 0)) { skipped.qty++; continue; }
    if (!iso) { skipped.due++; continue; }
    seen.add(String(id));
    const rush = at('rush') >= 0 ? r[at('rush')] === true || /^(true|yes|y|1)$/i.test(String(r[at('rush')])) : false;
    orders.push({ id: String(id), customer: at('customer') >= 0 && r[at('customer')] != null ? String(r[at('customer')]) : 'Unknown',
      product: prod, qty: Math.round(qty), due_day: dayOfIso(iso), rush, imported: true });
  }
  if (orders.length && DP.align) {
    const target = plant.nthWorkday(DP.alignDays);
    const min = Math.min(...orders.map(o => o.due_day));
    const shift = Math.ceil((target - min) / 7) * 7; // whole weeks keep each due date on its weekday
    orders.forEach(o => { o.due_day += shift; });
  }
  S.imported = orders; S.source = 'imported';
  DP.msg = { orders: orders.length, skipped };
  saveScenario('source');
}

function opt(v, cur, label) { return `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(label)}</option>`; }

function colCard(c) {
  const st = DP.rep && DP.rep.columns.find(s => s.name === c.name);
  const vals = rawValues(c.i), miss = vals.filter(v => Clean.MISSING.has(v.toLowerCase())).length;
  const distinct = new Set(vals).size, samples = [...new Set(vals.filter(v => v))].slice(0, 3);
  const T = (k, ...a) => t(k, ...a);
  let typeOpts = '';
  if (['text', 'category'].includes(c.type)) typeOpts = `<label>${T('dpCase')}<select data-f="case">${['none', 'upper', 'lower', 'title'].map(v => opt(v, c.case, T('case_' + v))).join('')}</select></label>`;
  if (['integer', 'number'].includes(c.type)) typeOpts = `<label>${T('dpDecimal')}<select data-f="decimal">${opt('auto', c.decimal, T('dec_auto'))}${opt('.', c.decimal, '1,234.5')}${opt(',', c.decimal, '1.234,5')}</select></label>
    <label>${T('dpOutliers')}<select data-f="outliers">${['keep', 'clip', 'drop'].map(v => opt(v, c.outliers, T('out_' + v))).join('')}</select></label>
    ${c.outliers !== 'keep' ? `<label>${T('dpFence')}<select data-f="outlier_k">${opt(1.5, c.outlier_k, '1.5 × IQR')}${opt(3, c.outlier_k, '3 × IQR')}</select></label>` : ''}
    ${c.type === 'number' ? `<label>${T('dpDecimals')}<select data-f="decimals">${opt('', c.decimals ?? '', T('dec_asis'))}${[0, 1, 2, 3].map(d => opt(d, c.decimals ?? '', d)).join('')}</select></label>` : ''}`;
  if (c.type === 'date') typeOpts = `<label>${T('dpDateOrder')}<select data-f="date_order">${opt('auto', c.date_order, T('do_auto') + (st && st.date_order ? ` (${st.date_order})` : ''))}${opt('dmy', c.date_order, 'DD/MM')}${opt('mdy', c.date_order, 'MM/DD')}</select></label>
    <label>${T('dpDateFormat')}<select data-f="date_format">${Clean.DATE_FORMATS.map(f => opt(f, c.date_format, f)).join('')}</select></label>`;
  const missOpts = ['keep', 'drop', 'fill', ...(['integer', 'number'].includes(c.type) ? ['mean', 'median'] : []), 'mode'];
  return `<div class="card colcard ${c.keep ? '' : 'off'}" data-col="${c.i}">
    <div class="colhead"><label class="check"><input type="checkbox" data-f="keep" ${c.keep ? 'checked' : ''}> <b>${esc(c.source)}</b></label>
      ${c.target ? `<span class="pill gray">→ ${esc(T('tg_' + c.target))}</span>` : ''}</div>
    <div class="dim small">${T('dpProfile', { miss, n: vals.length, d: distinct })}${samples.length ? ' · ' + samples.map(s => `<code>${esc(s.length > 18 ? s.slice(0, 18) + '…' : s)}</code>`).join(' ') : ''}</div>
    ${c.keep ? `<div class="form tight">
      <label>${T('dpName')}<input data-f="name" value="${esc(c.name)}"></label>
      <label>${T('dpType')}<select data-f="type">${Clean.TYPES.map(v => opt(v, c.type, T('type_' + v))).join('')}</select></label>
      ${typeOpts}
      <label>${T('dpMissing')}<select data-f="missing">${missOpts.map(v => opt(v, c.missing, T('miss_' + v))).join('')}</select></label>
      ${c.missing === 'fill' ? `<label>${T('dpFill')}<input data-f="fill" value="${esc(c.fill)}"></label>` : ''}
      <label>${T('dpUseAs')}<select data-f="target">${opt('', c.target, '—')}${TARGETS.map(k => opt(k, c.target, T('tg_' + k))).join('')}</select></label>
    </div>
    ${st ? `<div class="colstats small">${['invalid', 'mapped', 'clipped', 'filled', 'changed'].filter(k => st[k]).map(k => `<span class="${k === 'invalid' ? 'bad' : ''}">${T('cs_' + k, { n: st[k] })}</span>`).join('') || `<span class="dim">${T('cs_none')}</span>`}</div>` : ''}` : ''}
  </div>`;
}

function mergePanel() {
  const cols = DP.cols.filter(c => c.keep && ['text', 'category'].includes(c.type));
  const blocks = cols.map(c => ({ c, groups: clusters(c) })).filter(b => b.groups.length);
  if (!blocks.length) return `<p class="dim">${t('dpNoMerges')}</p>`;
  return blocks.map(({ c, groups }) => `<div class="merge"><h4>${esc(c.name)}</h4>${groups.map((g, gi) => {
    const on = g.keys.every(k => k in c.map), target = on ? c.map[g.keys[0]] : g.target;
    return `<div class="mrow2"><label class="check"><input type="checkbox" data-merge="${c.i}:${gi}" ${on ? 'checked' : ''}></label>
      <div class="chips">${g.items.map(([v, n]) => `<span class="chip">${esc(v)} <span class="dim">×${n}</span></span>`).join('')}</div>
      <span>→</span><input data-target="${c.i}:${gi}" value="${esc(target)}"></div>`;
  }).join('')}</div>`).join('');
}

function previewTable() {
  const before = DP.view === 'before';
  const head = before ? DP.table[0] : DP.out.columns;
  const rows = (before ? DP.table.slice(1) : DP.out.rows).slice(0, 40);
  return `<table class="prev"><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, i) => {
    const v = r[i];
    return v === null || v === undefined || v === '' ? `<td class="nullcell">${before ? '' : '∅'}</td>` : `<td>${esc(typeof v === 'boolean' ? String(v) : v)}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;
}

VIEWS.prep = function () {
  const pg = $('#p-prep'), rep = DP.rep;
  const kept = DP.cols.filter(c => c.keep);
  const need = ['order_id', 'product', 'qty', 'due_date'].filter(k => !kept.some(c => c.target === k));
  pg.innerHTML = `<div class="head"><h2>${t('nav_prep')}</h2></div><p class="lead">${t('dpLead')}</p>
  <div class="card"><h3><span class="stepno">1</span>${t('dpStep1')}</h3>
    <div class="dropzone" id="dz">${t('dpDrop')} <label class="link">${t('dpChoose')}<input type="file" id="dpFile" accept=".csv,.tsv,.txt,.json,.xlsx,.xls" hidden></label></div>
    <div class="row-actions"><button id="dpSample">${t('dpSample')}</button>
      <label class="button">${t('dpLoadRecipe')}<input type="file" id="dpRecipe" accept=".json" hidden></label>
      ${DP.table ? `<span class="dim">${t('dpLoaded', { f: esc(DP.name), r: DP.table.length - 1, c: DP.table[0].length })}</span>` : ''}
      ${DP.sheets && DP.sheets.names.length > 1 ? `<select id="dpSheet">${DP.sheets.names.map(n => opt(n, DP.sheets.current, n)).join('')}</select>` : ''}</div>
    <p class="dim small">${t('dpPrivacy')}</p>
    ${DP.err ? `<div class="note warn">${esc(DP.err)}</div>` : ''}</div>
  ${DP.table && DP.cols.length ? `
  <div class="card"><h3><span class="stepno">2</span>${t('dpStep2')}</h3><p class="dim small">${t('dpStep2Lead')}</p>
    <div class="colgrid">${DP.cols.map(colCard).join('')}</div></div>
  <div class="card"><h3><span class="stepno">3</span>${t('dpStep3')}</h3>
    <div class="chips" style="margin-bottom:8px">
      ${['trim', 'collapse_spaces', 'drop_empty_rows'].map(k => `<label class="chip ${DP.rules[k] ? 'sel' : ''}"><input type="checkbox" data-rule="${k}" ${DP.rules[k] ? 'checked' : ''} hidden>${t('rule_' + k)}</label>`).join('')}</div>
    <div class="form tight" style="max-width:640px"><label>${t('dpDedupe')}<select id="dpDedupe">${['none', 'rows', 'key'].map(v => opt(v, DP.rules.dedupe, t('dd_' + v))).join('')}</select></label>
      ${DP.rules.dedupe === 'key' ? `<div><span class="dim small">${t('dpKeyCols')}</span><div class="chips">${kept.map(c => `<span class="chip ${DP.rules.dedupe_key.includes(c.name) ? 'sel' : ''}" data-key="${esc(c.name)}">${esc(c.name)}</span>`).join('')}</div></div>` : ''}</div>
    <h4 style="margin:14px 0 6px">${t('dpMerges')}</h4><p class="dim small">${t('dpMergesLead')}</p>${mergePanel()}</div>
  <div class="card"><h3><span class="stepno">4</span>${t('dpStep4')}</h3>
    ${rep ? `<div class="grid kpis">
      ${kpiCard('', `${rep.rows_in} → ${rep.rows_out}`, t('dpRows'), '')}
      ${kpiCard('', rep.empty_rows, t('dpEmptyRows'), '')}
      ${kpiCard('', rep.duplicate_rows, t('dpDupRows'), '')}
      ${kpiCard('', rep.missing_rows, t('dpMissRows'), '')}
      ${kpiCard('', rep.outlier_rows, t('dpOutRows'), '')}</div>
    <div class="row-actions"><button class="primary" id="dlCsv">⬇ CSV</button><button id="dlXlsx">⬇ Excel</button><button id="dlJson">⬇ JSON</button><button id="dlRecipe">⬇ ${t('dpRecipe')}</button></div>
    <p class="dim small">${t('dpAuto')}</p><pre class="code">python -m lineplan clean ${esc(DP.name || 'data.csv')} --recipe recipe.json --out clean.csv</pre>
    <div class="chips" style="margin:10px 0"><span class="chip ${DP.view === 'after' ? 'sel' : ''}" data-view="after">${t('dpAfter')}</span><span class="chip ${DP.view === 'before' ? 'sel' : ''}" data-view="before">${t('dpBefore')}</span></div>
    <div class="tablewrap prevwrap">${previewTable()}</div>
    <h4 style="margin:16px 0 6px">${t('dpToPlanner')}</h4>
    ${need.length ? `<p class="dim">${t('dpNeed', { list: need.map(k => t('tg_' + k)).join(', ') })}</p>` : `
      <label class="check"><input type="checkbox" id="dpAlign" ${DP.align ? 'checked' : ''}> ${t('dpAlign', { n: DP.alignDays })}</label>
      <div class="row-actions"><button class="primary" id="dpSend">${t('dpSend')}</button>${S.source === 'imported' ? `<button id="dpRevert">${t('dpRevert')}</button>` : ''}</div>`}
    ${DP.msg ? `<div class="note">${t('dpSent', { n: DP.msg.orders })}${Object.entries(DP.msg.skipped).filter(([, n]) => n).map(([k, n]) => ' · ' + t('skip_' + k, { n })).join('')} — <a href="#dashboard">${t('nav_dashboard')}</a> · <a href="#gantt">${t('nav_gantt')}</a></div>` : ''}` : ''}
  </div>` : ''}`;
  wirePrep(pg);
};

function wirePrep(pg) {
  const file = $('#dpFile');
  file.onchange = () => file.files[0] && readFile(file.files[0]);
  const dz = $('#dz');
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
  dz.ondragleave = () => dz.classList.remove('over');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); };
  $('#dpSample').onclick = async () => { try { const r = await fetch('data/messy_orders.csv', { cache: 'no-cache' }); loadTable('messy_orders.csv', Clean.parseCSV(await r.text())); } catch (e) { DP.err = e.message; render(); } };
  $('#dpRecipe').onchange = e => e.target.files[0] && loadRecipeFile(e.target.files[0]);
  const sheet = $('#dpSheet');
  if (sheet) sheet.onchange = () => { DP.sheets.current = sheet.value; loadTable(DP.name, sheetTable(DP.sheets.wb, sheet.value)); };
  // ?sample opens the page with the sample loaded, so a link (or README screenshot) can show the wizard in use
  if (!DP.table && !DP.autoSample && new URLSearchParams(location.search).has('sample')) { DP.autoSample = true; $('#dpSample').click(); }
  if (!DP.table) return;
  const update = () => { recompute(); render(); };
  pg.querySelectorAll('.colcard [data-f]').forEach(el => {
    el.addEventListener('change', () => {
      const c = DP.cols[+el.closest('[data-col]').dataset.col], f = el.dataset.f;
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if (f === 'outlier_k') v = +v;
      if (f === 'decimals') v = v === '' ? null : +v;
      if (f === 'name') { const old = c.name; v = v.trim() || snake(c.source); DP.rules.dedupe_key = DP.rules.dedupe_key.map(k => (k === old ? v : k)); }
      if (f === 'target' && v) DP.cols.forEach(o => { if (o !== c && o.target === v) o.target = ''; });
      c[f] = v;
      update();
    });
  });
  pg.querySelectorAll('[data-rule]').forEach(el => el.onchange = () => { DP.rules[el.dataset.rule] = el.checked; update(); });
  $('#dpDedupe').onchange = e => { DP.rules.dedupe = e.target.value; update(); };
  pg.querySelectorAll('[data-key]').forEach(el => el.onclick = () => {
    const k = el.dataset.key, keys = DP.rules.dedupe_key;
    DP.rules.dedupe_key = keys.includes(k) ? keys.filter(x => x !== k) : [...keys, k];
    update();
  });
  const groupOf = s => { const [ci, gi] = s.split(':').map(Number), c = DP.cols[ci]; return [c, clusters(c)[gi]]; };
  pg.querySelectorAll('[data-merge]').forEach(el => el.onchange = () => {
    const [c, g] = groupOf(el.dataset.merge), target = pg.querySelector(`[data-target="${el.dataset.merge}"]`).value;
    g.keys.forEach(k => { if (el.checked) c.map[k] = target; else delete c.map[k]; });
    update();
  });
  pg.querySelectorAll('[data-target]').forEach(el => el.onchange = () => {
    const [c, g] = groupOf(el.dataset.target);
    g.keys.forEach(k => { c.map[k] = el.value; });
    update();
  });
  pg.querySelectorAll('[data-view]').forEach(el => el.onclick = () => { DP.view = el.dataset.view; render(); });
  const base = (DP.name || 'data').replace(/\.[^.]+$/, '');
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('#dlCsv', () => download(base + '_clean.csv', Clean.toCSV(DP.out), 'text/csv'));
  on('#dlJson', () => download(base + '_clean.json', JSON.stringify(DP.out.rows.map(r => Object.fromEntries(DP.out.columns.map((c, i) => [c, r[i]]))), null, 1), 'application/json'));
  on('#dlRecipe', () => download('recipe.json', JSON.stringify(recipe(), null, 1), 'application/json'));
  on('#dlXlsx', async () => {
    try {
      await loadScript(XLSX_URL);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([DP.out.columns, ...DP.out.rows]), 'clean');
      download(base + '_clean.xlsx', new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })]));
    } catch (e) { DP.err = e.message; render(); }
  });
  const al = $('#dpAlign'); if (al) al.onchange = () => { DP.align = al.checked; };
  on('#dpSend', toPlanner);
  on('#dpRevert', () => { S.source = 'demo'; DP.msg = null; saveScenario('source'); });
}
