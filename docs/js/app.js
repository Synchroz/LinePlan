'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = Engine.DAY;
// pages grouped the way a plant thinks about them: the plan, the shop floor, resources, analysis
const NAV = [['plan', ['dashboard', 'gantt', 'orders', 'board', 'compare']], ['floor', ['scan', 'map', 'evaluation']],
  ['resources', ['materials', 'crew']], ['analyze', ['whatif', 'check', 'prep', 'ml']], ['', ['about']]];
const PAGES = NAV.flatMap(([, ps]) => ps);
const VIEWS = {};
const store = {
  get(k, d) { try { const v = localStorage.getItem('lineplan.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lineplan.' + k, JSON.stringify(v)); } catch { /* private mode or quota */ } },
};

const S = {
  data: null, model: null, res: null, ref: null, base: null,
  lang: store.get('lang', (navigator.language || 'en').slice(0, 2)),
  settings: store.get('settings', {}), useML: store.get('useML', false),
  extra: store.get('extra', []), imported: store.get('imported', null), source: store.get('source', 'demo'),
  useCure: store.get('useCure', false), cure: null, plan: null, history: null, runs: store.get('runs', []), reason: 'open',
  page: 'dashboard', dayW: store.get('dayW', 200), colorBy: 'status', boardDay: null,
  sel: null, filter: 'all', q: '', sort: ['due_t', 1],
};
if (!I18N[S.lang]) S.lang = 'en';
const t = (k, v = {}) => (I18N[S.lang][k] ?? I18N.en[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => v[x] ?? '');

// Day 0 is today (or the next Monday on a weekend), so the demo always looks live.
function demoBase(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); const wd = x.getDay(); if (wd === 6) x.setDate(x.getDate() + 2); if (wd === 0) x.setDate(x.getDate() + 1); return x; }
const pad = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateOfDay = day => new Date(S.base.getFullYear(), S.base.getMonth(), S.base.getDate() + day);
const dayOfIso = iso => { const [y, m, d] = iso.split('-').map(Number); return Math.round((new Date(y, m - 1, d) - S.base) / 864e5); };
const locale = () => ({ en: 'en-GB', id: 'id-ID', ja: 'ja-JP' }[S.lang]);
const fmtDay = day => dateOfDay(day).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const hhmm = x => `${pad(Math.floor(x % DAY / 60))}:${pad(x % 60)}`;
const fmtT = x => `${fmtDay(Math.floor(x / DAY))} ${hhmm(x)}`;
const fmtDur = m => { m = Math.abs(Math.round(m)); const h = Math.floor(m / 60); return !h ? t('durM', { m }) : m % 60 ? t('durHM', { h, m: m % 60 }) : t('durH', { h }); };
const fmtNum = (n, d = 0) => Number(n).toLocaleString(locale(), { maximumFractionDigits: d, minimumFractionDigits: d });
function nowT() {
  const n = new Date(), today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  return Math.round((today - S.base) / 864e5) * DAY + n.getHours() * 60 + n.getMinutes();
}
function download(name, text, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

let P = {}, O = {}, R = {}, G = {}, plant = null;
function baseOrders() { return S.source === 'imported' && S.imported ? S.imported : S.data.orders; }
function dataset() {
  const d = Object.assign({}, S.data, { orders: baseOrders().concat(S.extra) });
  return S.useCure && S.cure ? Insight.withCuring(d, S.cure) : d;
}
// the planner's version: same orders and run times, their machine choices and due-date sequence
function plannerData(d) {
  const pins = (S.data.planner || {}).pins || {};
  return Object.assign({}, d, { orders: d.orders.map(o => (pins[o.id] ? Object.assign({}, o, { pin: pins[o.id] }) : o)) });
}
const RUNS_KEPT = 30;
function logRun() {
  const snap = Insight.snapshot(S.res, Math.round(S.base / 6e4), S.reason, Date.now());
  const last = S.runs[S.runs.length - 1];
  const same = last && JSON.stringify(last.orders) === JSON.stringify(snap.orders) && JSON.stringify(last.kpi) === JSON.stringify(snap.kpi);
  if (!same) { S.runs = S.runs.concat([snap]).slice(-RUNS_KEPT); store.set('runs', S.runs); }
  S.reason = 'open';
}
function getHistory() { return S.history ? Promise.resolve(S.history) : getJSON('data/history.json').then(h => (S.history = h)); }
function run() {
  const d = dataset(), base = isoOf(S.base);
  const pct = S.useML && S.model ? Engine.durationPctFor(S.model, d) : null;
  S.res = Engine.schedule(d, S.settings, base, pct);
  S.ref = Engine.schedule(d, {}, base, null);
  S.plan = S.data.planner ? Engine.schedule(plannerData(d), { strategy: S.data.planner.strategy }, base, pct) : null;
  logRun();
  P = Object.fromEntries(d.products.map(p => [p.id, p]));
  O = Object.fromEntries(d.orders.map(o => [o.id, o]));
  R = Object.fromEntries(S.res.orders.map(r => [r.id, r]));
  G = Object.fromEntries(d.groups.map(g => [g.id, g]));
  const c = S.res.settings;
  plant = new Engine.Calendar(Engine.weekdayOf(base), c.shifts, c.workdays, c.holidays);
  render();
}
function saveScenario(reason) {
  S.reason = reason || 'scenario';
  store.set('useCure', S.useCure);
  store.set('settings', S.settings); store.set('extra', S.extra); store.set('useML', S.useML);
  store.set('imported', S.imported); store.set('source', S.source);
  run();
}
const machineIds = () => S.data.machines.map(m => m.id);
const groupName = id => (G[id] ? t('grp_' + id) !== 'grp_' + id ? t('grp_' + id) : G[id].name : id);
const pill = s => `<span class="pill ${s}">${esc(t('st_' + s))}</span>`;
const workdays = (from, to) => { const a = []; for (let d = from; d <= to; d++) if (plant.isWorkday(d)) a.push(d); return a; };
const lastDay = () => Math.floor((S.res.kpi.makespan - 1) / DAY);
const dueDay = r => Math.floor(r.due_t / DAY);

// ---------- navigation ----------
function render() {
  document.documentElement.lang = S.lang;
  document.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach(e => { e.placeholder = t(e.dataset.i18nPh); });
  if (!$('#askOut').hidden) showAnswer();
  $('#nav').innerHTML = NAV.map(([g, ps]) => (g ? `<span class="navgrp">${esc(t('navg_' + g))}</span>` : '<span class="navgrp"></span>') +
    ps.map(p => `<a href="#${p}" class="${p === S.page ? 'on' : ''}">${esc(t('nav_' + p))}</a>`).join('')).join('');
  PAGES.forEach(p => $('#p-' + p).classList.toggle('on', p === S.page));
  VIEWS[S.page]();
}
function route() {
  const h = location.hash.slice(1);
  S.page = PAGES.includes(h) ? h : 'dashboard';
  render();
  window.scrollTo(0, 0);
}
const kpiCard = (cls, v, l, s) => `<div class="card kpi ${cls}"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;
const pct = (a, b) => (b ? Math.round(a * 100 / b) + '%' : '');
function sourceNote() {
  const parts = [];
  if (S.source === 'imported' && S.imported) parts.push(t('srcImported', { n: S.imported.length }));
  if (S.useML) parts.push(t('srcML'));
  return parts.length ? `<div class="note">${parts.join(' · ')}</div>` : '';
}

// ---------- dashboard ----------
VIEWS.dashboard = function () {
  const k = S.res.kpi, now = nowT();
  const busiest = S.res.machines.reduce((a, b) => (b.utilization_pct > a.utilization_pct ? b : a));
  const running = S.res.tasks.filter(x => x.machine && x.start <= now && now < x.end);
  const todayTasks = S.res.tasks.filter(x => x.machine && Math.floor(x.start / DAY) === Math.floor(now / DAY));
  const alerts = [];
  S.res.orders.filter(r => r.status !== 'ok').sort((a, b) => a.slack - b.slack).forEach(r => {
    const o = O[r.id], last = r.steps[r.steps.length - 1];
    alerts.push(`<li data-order="${esc(r.id)}">${pill(r.status)}<span>${t(r.status === 'late' ? 'alertLate' : 'alertRisk', {
      id: `<b class="mono">${esc(r.id)}</b>`, cust: esc(o.customer), d: fmtDur(r.slack), due: fmtDay(dueDay(r)), m: esc(last.machine || groupName(last.group)) })}</span></li>`);
  });
  S.res.materials.filter(p => p.first_short_day !== null).forEach(p => alerts.push(`<li data-go="materials">${pill('risk')}<span>${t('alertMat', {
    g: `<b>${esc(S.data.materials.find(m => m.id === p.material).name)}</b>`, day: fmtDay(p.first_short_day), by: p.order_by_day < 0 ? t('today') : fmtDay(p.order_by_day) })}</span></li>`));
  S.res.crew.gaps.forEach(g => alerts.push(`<li data-go="crew">${pill('late')}<span>${t('alertCrew', { m: `<b class="mono">${esc(g.machine)}</b>`, day: fmtDay(g.day) })}</span></li>`));
  k.unplaceable.forEach(id => alerts.push(`<li>${pill('late')}<span>${t('alertNoMachine', { id: esc(id) })}</span></li>`));

  $('#p-dashboard').innerHTML = `
  <div class="head"><h2>${t('nav_dashboard')}</h2><span class="dim">${t('planFrom', { d: fmtDay(0) })} · ${t('strategyIs', { s: t('strat_' + S.res.settings.strategy) })}</span></div>
  ${sourceNote()}
  <div class="grid kpis">
    ${kpiCard('', k.orders, t('k_orders'), t('k_ordersSub', { n: S.data.machines.length, g: S.data.groups.length }))}
    ${kpiCard('ok', k.ok, t('k_ok'), pct(k.ok, k.orders))}
    ${kpiCard('risk', k.risk, t('k_risk'), t('k_riskSub', { d: fmtDur(S.res.settings.at_risk_min) }))}
    ${kpiCard('late', k.late, t('k_late'), pct(k.late, k.orders))}
    ${kpiCard('', fmtDur(k.setup_minutes), t('k_setup'), t('k_setupSub', { n: k.family_changes }))}
    ${kpiCard('', busiest.utilization_pct + '%', t('k_util', { m: busiest.id }), t('k_utilSub', { d: fmtDay(Math.floor(k.makespan / DAY)) }))}
  </div>
  <div class="grid two">
    <div class="card"><h3>${t('attention')} <span class="dim">(${alerts.length})</span></h3>
      ${alerts.length ? `<ul class="alerts">${alerts.join('')}</ul>` : `<p class="dim">${t('noAlerts')}</p>`}</div>
    <div class="grid" style="align-content:start">
      <div class="card"><h3>${t('machineLoad')}</h3>
        ${S.res.machines.map(m => `<div class="mrow"><span class="mono">${m.id}</span><div class="bar" title="${esc(t('busyOf', { b: fmtDur(m.busy), a: fmtDur(m.available) }))}"><i style="width:${Math.min(100, m.utilization_pct)}%"></i></div><span class="num">${m.utilization_pct}%</span></div>`).join('')}
        <p class="dim small">${t('loadNote')}</p></div>
      <div class="card"><h3>${t('rightNow')}</h3>
        ${running.length ? running.map(x => `<div class="mono">${x.machine} → ${esc(x.order)} <span class="dim">${t('until', { t: hhmm(x.end) })}</span></div>`).join('') : `<p class="dim" style="margin:0">${t('nothingRunning')}</p>`}
        <p class="dim" style="margin:8px 0 0">${t('todayTasks', { n: todayTasks.length, d: todayTasks.filter(x => x.end <= now).length })}</p></div>
      <div class="card"><h3>${t('pipeline')}</h3><ol class="steps">
        <li><a href="#prep">${t('nav_prep')}</a> — ${t('pipePrep')}</li>
        <li><a href="#ml">${t('nav_ml')}</a> — ${t('pipeML')}</li>
        <li><a href="#gantt">${t('nav_gantt')}</a> — ${t('pipePlan')}</li>
        <li><a href="#whatif">${t('nav_whatif')}</a> — ${t('pipeWhatif')}</li></ol></div>
    </div>
  </div>`;
  $('#p-dashboard').querySelectorAll('[data-order]').forEach(e => e.onclick = () => openOrder(e.dataset.order));
  $('#p-dashboard').querySelectorAll('[data-go]').forEach(e => e.onclick = () => { location.hash = e.dataset.go; });
};

// ---------- gantt ----------
const VIEW0 = 450, VIEW1 = 1065, LEFT = 74, ROW = 36, TOP = 44;
VIEWS.gantt = function () {
  const days = workdays(0, Math.max(lastDay(), 4));
  const idx = new Map(days.map((d, i) => [d, i])), W = S.dayW;
  const xAt = tm => {
    let d = Math.floor(tm / DAY), m = tm % DAY;
    if (!idx.has(d)) { const nx = days.find(x => x > d); if (nx === undefined) return LEFT + days.length * W; d = nx; m = VIEW0; }
    return LEFT + idx.get(d) * W + (Math.min(Math.max(m, VIEW0), VIEW1) - VIEW0) / (VIEW1 - VIEW0) * W;
  };
  const rows = [];
  for (const g of S.data.groups) {
    const ms = S.data.machines.filter(m => m.group === g.id);
    if (ms.length) { rows.push({ group: g.id }); ms.forEach(m => rows.push({ machine: m.id })); }
  }
  const rowY = {};
  let y = TOP;
  rows.forEach(r => { r.y = y; y += r.group ? 20 : ROW; if (r.machine) rowY[r.machine] = r.y; });
  const width = LEFT + days.length * W + 10, height = y + 8;
  const down = S.res.settings.machine_down || {};
  const fams = [...new Set(S.data.products.map(p => p.family))].sort();
  const famFill = f => `hsl(${Math.round(fams.indexOf(f) * 300 / Math.max(1, fams.length - 1))} 62% 50%)`;
  const q = S.q.trim().toLowerCase();
  const match = id => !q || (id + ' ' + O[id].customer + ' ' + O[id].product).toLowerCase().includes(q);
  let svg = `<svg class="gantt" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="rgba(0,0,0,.35)"/><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,255,255,.55)" stroke-width="3"/></pattern></defs>`;
  days.forEach((d, i) => {
    const x = LEFT + i * W;
    svg += `<rect x="${x}" y="${TOP}" width="${W}" height="${height - TOP}" fill="${i % 2 ? 'var(--bg)' : 'var(--panel)'}"/>`;
    svg += `<rect x="${xAt(d * DAY + 720)}" y="${TOP}" width="${xAt(d * DAY + 780) - xAt(d * DAY + 720)}" height="${height - TOP}" fill="var(--night)"/>`;
    svg += `<text x="${x + 6}" y="16" class="lbl">${esc(fmtDay(d))}</text>`;
    for (const h of [8, 10, 12, 14, 16]) svg += `<text x="${xAt(d * DAY + h * 60)}" y="34" style="fill:var(--dim)" text-anchor="middle">${h}</text>`;
    svg += `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="var(--line)"/>`;
  });
  rows.forEach(r => {
    if (r.group) { svg += `<text x="8" y="${r.y + 14}" class="grp">${esc(groupName(r.group))}</text>`; return; }
    svg += `<line x1="0" y1="${r.y + ROW}" x2="${width}" y2="${r.y + ROW}" stroke="var(--line)"/><text x="12" y="${r.y + ROW / 2 + 4}" class="lbl">${r.machine}</text>`;
    (down[r.machine] || []).forEach(d => { if (idx.has(d)) svg += `<rect x="${LEFT + idx.get(d) * W}" y="${r.y}" width="${W}" height="${ROW}" fill="url(#hatch)" opacity=".35"/>`; });
  });
  for (const x of S.res.tasks) {
    if (!x.machine) continue;
    const yy = rowY[x.machine] + 6, h = ROW - 12, st = R[x.order].status;
    const dim = q && !match(x.order) ? ' dim-bar' : '';
    const fill = S.colorBy === 'family' ? `style="fill:${famFill(P[O[x.order].product].family)}"` : '';
    let setupLeft = x.setup;
    x.segments.forEach(([a, b], i) => {
      const x0 = xAt(a), x1 = Math.max(xAt(b), x0 + 1.5);
      svg += `<rect data-task="${esc(x.id)}" x="${x0}" y="${yy}" width="${x1 - x0}" height="${h}" rx="3" class="bar-${st}${dim}${S.sel === x.order ? ' sel' : ''}" ${fill}/>`;
      if (setupLeft > 0) { const sEnd = Math.min(b, a + setupLeft); svg += `<rect x="${x0}" y="${yy}" width="${Math.max(0, xAt(sEnd) - x0)}" height="${h}" rx="3" class="setup${dim}" pointer-events="none"/>`; setupLeft -= sEnd - a; }
      if (i === 0 && x1 - x0 > 52) svg += `<text x="${x0 + 5}" y="${yy + h / 2 + 4}" style="fill:#fff;font-weight:600" pointer-events="none">${esc(x.order.replace('ORD-', ''))}</text>`;
    });
  }
  const now = nowT();
  // scanned reality as a thin strip under the planned bar, on the machine the lot was scanned at
  if (scanMode()) for (const r of S.res.orders) {
    const a = actualOf(r.id);
    if (!a.scans) continue;
    a.steps.forEach((x, i) => {
      const ev = S.scans.find(e => e.code === r.id && e.step === i && e.kind === 'start');
      if (x.start === null || !ev || !ev.machine || rowY[ev.machine] === undefined) return;
      const x0 = xAt(x.start), x1 = Math.max(xAt(x.end === null ? now : x.end), x0 + 2);
      svg += `<rect x="${x0}" y="${rowY[ev.machine] + ROW - 6}" width="${x1 - x0}" height="4" rx="1" class="actual${x.end === null ? ' open' : ''}"><title>${esc(r.id)} ${esc(t('actualCol'))}: ${esc(hhmm(x.start))} → ${x.end === null ? esc(t('running')) : esc(hhmm(x.end))}</title></rect>`;
    });
  }
  if (now >= days[0] * DAY && now <= (days[days.length - 1] + 1) * DAY) svg += `<line x1="${xAt(now)}" y1="${TOP - 6}" x2="${xAt(now)}" y2="${height}" stroke="var(--accent)" stroke-width="2"/><text x="${xAt(now) + 4}" y="${TOP - 2}" style="fill:var(--accent);font-weight:600">${t('now')}</text>`;
  svg += '</svg>';
  $('#p-gantt').innerHTML = `
  <div class="head"><h2>${t('nav_gantt')}</h2>
    <input id="gq" placeholder="${esc(t('searchPh'))}" value="${esc(S.q)}">
    <select id="gcolor"><option value="status">${t('colorStatus')}</option><option value="family">${t('colorFamily')}</option></select>
    <select id="gzoom">${[[120, 'S'], [200, 'M'], [320, 'L']].map(([v, l]) => `<option value="${v}" ${v === S.dayW ? 'selected' : ''}>${t('zoom')} ${l}</option>`).join('')}</select></div>
  ${sourceNote()}
  <p class="lead">${t('ganttLead')}</p>
  <div class="legend" style="margin-bottom:8px">${S.colorBy === 'status' ? ['ok', 'risk', 'late'].map(s => `<span><i style="background:var(--${s})"></i>${t('st_' + s)}</span>`).join('') : fams.map(f => `<span><i style="background:${famFill(f)}"></i>${esc(f)}</span>`).join('')}<span><svg width="12" height="12" style="vertical-align:-2px"><rect width="12" height="12" fill="url(#hatch)"/></svg> ${t('setupLegend')}</span><span><i style="background:var(--night)"></i>${t('breakLegend')}</span>${scanMode() ? `<span><i style="background:var(--ink);height:4px"></i>${t('actualLegend')}</span>` : ''}</div>
  <div class="gwrap">${svg}</div>`;
  $('#gcolor').value = S.colorBy;
  $('#gq').oninput = e => { S.q = e.target.value; const pos = e.target.selectionStart; VIEWS.gantt(); const i = $('#gq'); i.focus(); i.setSelectionRange(pos, pos); };
  $('#gcolor').onchange = e => { S.colorBy = e.target.value; VIEWS.gantt(); };
  $('#gzoom').onchange = e => { S.dayW = +e.target.value; store.set('dayW', S.dayW); VIEWS.gantt(); };
  const byId = Object.fromEntries(S.res.tasks.map(x => [x.id, x]));
  $('#p-gantt').querySelectorAll('[data-task]').forEach(el => {
    const x = byId[el.dataset.task];
    el.style.cursor = 'pointer';
    el.onclick = () => openOrder(x.order);
    el.onmousemove = ev => showTip(ev, `<b>${esc(x.order)}</b> · ${esc(groupName(x.group))} ${esc(x.machine)}<br>${esc(P[O[x.order].product].name)} · ${O[x.order].qty} pcs · ${esc(P[O[x.order].product].family)}<br>${fmtT(x.start)} → ${hhmm(x.end)}${x.setup ? `<br>${t('setupIncl', { d: fmtDur(x.setup) })}` : ''}`);
    el.onmouseleave = hideTip;
  });
};
function showTip(ev, html) { const tp = $('#tip'); tp.innerHTML = html; tp.hidden = false; tp.style.left = Math.min(ev.clientX + 14, innerWidth - 290) + 'px'; tp.style.top = (ev.clientY + 14) + 'px'; }
function hideTip() { $('#tip').hidden = true; }

// ---------- orders ----------
VIEWS.orders = function () {
  const extraIds = new Set(S.extra.map(o => o.id));
  const q = S.q.trim().toLowerCase();
  let rows = S.res.orders.filter(r => (S.filter === 'all' || r.status === S.filter) &&
    (!q || (r.id + ' ' + O[r.id].customer + ' ' + O[r.id].product).toLowerCase().includes(q)));
  const [key, dir] = S.sort;
  const val = r => (['customer', 'product', 'qty'].includes(key) ? O[r.id][key] : r[key]);
  rows = rows.slice().sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * dir);
  const cols = [['id', 'c_id'], ['customer', 'c_customer'], ['product', 'c_product'], ['qty', 'c_qty'], ['due_t', 'c_due'], ['start', 'c_start'], ['end', 'c_finish'], ['slack', 'c_slack'], ['status', 'c_status']];
  const counts = { all: S.res.orders.length, ok: S.res.kpi.ok, risk: S.res.kpi.risk, late: S.res.kpi.late };
  const firstDue = Math.max(1, Math.floor(nowT() / DAY) + 1);
  $('#p-orders').innerHTML = `
  <div class="head"><h2>${t('nav_orders')}</h2><input id="oq" placeholder="${esc(t('searchPh'))}" value="${esc(S.q)}">
    <div class="chips">${Object.keys(counts).map(f => `<span class="chip ${S.filter === f ? 'sel' : ''}" data-f="${f}">${t(f === 'all' ? 'all' : 'st_' + f)} ${counts[f]}</span>`).join('')}</div></div>
  <div class="chips" style="margin-bottom:10px"><span class="dim small" style="align-self:center">${t('orderSource')}</span>
    <span class="chip ${S.source === 'demo' ? 'sel' : ''}" data-src="demo">${t('srcDemo', { n: S.data.orders.length })}</span>
    ${S.imported ? `<span class="chip ${S.source === 'imported' ? 'sel' : ''}" data-src="imported">${t('srcImportedChip', { n: S.imported.length })}</span>` : `<a class="small" href="#prep">${t('importHint')}</a>`}</div>
  ${S.res.kpi.unplaceable.length ? `<div class="note warn">${t('unplaceableNote', { list: S.res.kpi.unplaceable.map(esc).join(', ') })}</div>` : ''}
  <div class="card tablewrap"><table><thead><tr>${cols.map(([k, l]) => `<th data-k="${k}">${t(l)}${key === k ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}<th></th></tr></thead><tbody>
  ${rows.map(r => { const o = O[r.id]; return `<tr class="click" data-order="${esc(r.id)}">
    <td class="mono">${esc(r.id)}${o.rush ? ' ⚡' : ''}</td><td>${esc(o.customer)}</td><td><span class="mono">${esc(o.product)}</span> <span class="dim">${esc(P[o.product].name)}</span></td><td class="num">${fmtNum(o.qty)}</td>
    <td>${esc(fmtDay(dueDay(r)))}</td><td class="num">${esc(fmtT(r.start))}</td><td class="num">${esc(fmtT(r.end))}</td>
    <td class="num">${r.slack < 0 ? '−' : ''}${fmtDur(r.slack)}</td><td>${pill(r.status)}</td>
    <td>${extraIds.has(r.id) ? `<button class="ghost" data-del="${esc(r.id)}" title="${esc(t('remove'))}">✕</button>` : ''}</td></tr>`; }).join('')}
  </tbody></table>${rows.length ? '' : `<p class="dim">${t('noRows')}</p>`}</div>
  <div class="card" style="margin-top:14px"><h3>${t('addOrder')}</h3><p class="lead" style="margin:0 0 10px">${t('addOrderLead')}</p>
    <form id="fadd" class="form">
      <label>${t('c_product')}<select name="product">${S.data.products.map(p => `<option value="${esc(p.id)}">${esc(p.id)} · ${esc(p.name)}</option>`).join('')}</select></label>
      <label>${t('c_customer')}<select name="customer">${[...new Set(S.data.orders.map(o => o.customer))].sort().map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
      <label>${t('c_qty')}<input name="qty" type="number" min="1" max="20000" value="300" required></label>
      <label>${t('c_due')}<input name="due" type="date" value="${isoOf(dateOfDay(firstDue + 2))}" min="${isoOf(dateOfDay(firstDue))}" required></label>
      <label class="check"><input type="checkbox" name="rush"> ⚡ ${t('rush')}</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="primary">${t('addAndRun')}</button>${S.extra.length ? `<button type="button" id="clearExtra">${t('clearAdded', { n: S.extra.length })}</button>` : ''}</div>
    </form></div>`;
  const pg = $('#p-orders');
  $('#oq').oninput = e => { S.q = e.target.value; const pos = e.target.selectionStart; VIEWS.orders(); const i = $('#oq'); i.focus(); i.setSelectionRange(pos, pos); };
  pg.querySelectorAll('[data-f]').forEach(e => e.onclick = () => { S.filter = e.dataset.f; VIEWS.orders(); });
  pg.querySelectorAll('[data-src]').forEach(e => e.onclick = () => { S.source = e.dataset.src; saveScenario('source'); });
  pg.querySelectorAll('th[data-k]').forEach(e => e.onclick = () => { S.sort = [e.dataset.k, S.sort[0] === e.dataset.k ? -S.sort[1] : 1]; VIEWS.orders(); });
  pg.querySelectorAll('tr[data-order]').forEach(e => e.onclick = ev => { if (!ev.target.closest('[data-del]')) openOrder(e.dataset.order); });
  pg.querySelectorAll('[data-del]').forEach(e => e.onclick = () => { S.extra = S.extra.filter(o => o.id !== e.dataset.del); saveScenario('orderRemoved'); });
  const clr = $('#clearExtra'); if (clr) clr.onclick = () => { S.extra = []; saveScenario('orderRemoved'); };
  $('#fadd').onsubmit = ev => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const used = S.extra.map(o => +o.id.slice(4)), n = used.length ? Math.max(...used) + 1 : 9001, id = `ORD-${n}`;
    S.extra.push({ id, customer: f.get('customer'), product: f.get('product'), qty: Math.max(1, Math.min(20000, +f.get('qty') || 1)),
      due_day: dayOfIso(f.get('due')), rush: !!f.get('rush'), added: true });
    S.filter = 'all'; S.q = ''; saveScenario('orderAdded'); openOrder(id);
  };
};

// ---------- job board ----------
VIEWS.board = function () {
  const days = workdays(0, lastDay()), today = Math.floor(nowT() / DAY);
  if (S.boardDay === null || !days.includes(S.boardDay)) S.boardDay = days.includes(today) ? today : days[0];
  const d = S.boardDay, now = nowT(), crewDay = S.res.crew.assign[String(d)] || {};
  const cols = machineIds().map(m => {
    const jobs = S.res.tasks.filter(x => x.machine === m && x.segments.some(([a]) => Math.floor(a / DAY) === d));
    const who = crewDay[m];
    return `<div class="card"><div class="head" style="margin:0"><h3 style="margin:0"><span class="mono">${m}</span> <span class="dim small">${esc(groupName(S.data.machines.find(x => x.id === m).group))}</span></h3>${who ? `<span class="dim">👤 ${esc(who)}</span>` : jobs.length ? `<span class="pill late">${esc(t('noOperator'))}</span>` : ''}</div>
      ${jobs.length ? jobs.map(x => {
        const seg = x.segments.filter(([a]) => Math.floor(a / DAY) === d), o = O[x.order], st = R[x.order].status;
        // once anything has been scanned the board shows scans; before that it can only assume the plan ran on time
        const act = scanMode() ? actualOf(x.order).steps[x.step] : null;
        const state = act ? (act.end !== null ? 'done' : act.start !== null ? 'run' : '') : x.end <= now ? 'done' : x.start <= now ? 'run' : '';
        const mark = act ? (act.end !== null ? ` · ✓ ${hhmm(act.end)}` : act.start !== null ? ` · ▶ ${esc(t('since', { t: hhmm(act.start) }))}` : '') : state === 'done' ? ' · ✓' : state === 'run' ? ' · ' + esc(t('running')) : '';
        return `<div class="job ${st} ${state}" data-order="${esc(x.order)}"><div class="t num">${hhmm(seg[0][0])}–${hhmm(seg[seg.length - 1][1])}${mark}</div>
          <b class="mono">${esc(x.order)}</b> ${o.rush ? '⚡' : ''} <span class="dim">${esc(t('stepN', { n: x.step + 1 }))}</span><div>${esc(P[o.product].name)}</div>
          <div class="t">${fmtNum(o.qty)} pcs · ${esc(o.customer)}${x.setup ? ' · ' + esc(t('setupIncl', { d: fmtDur(x.setup) })) : ''}</div></div>`;
      }).join('') : `<p class="dim">${t('idle')}</p>`}</div>`;
  }).join('');
  $('#p-board').innerHTML = `<div class="head"><h2>${t('nav_board')}</h2></div><p class="lead">${t(scanMode() ? 'boardLeadScan' : 'boardLead')}</p>
    <div class="chips" style="margin-bottom:12px">${days.map(x => `<span class="chip ${x === d ? 'sel' : ''}" data-d="${x}">${esc(fmtDay(x))}${x === today ? ' •' : ''}</span>`).join('')}</div>
    <div class="board">${cols}</div>`;
  $('#p-board').querySelectorAll('[data-d]').forEach(e => e.onclick = () => { S.boardDay = +e.dataset.d; VIEWS.board(); });
  $('#p-board').querySelectorAll('[data-order]').forEach(e => e.onclick = () => openOrder(e.dataset.order));
};

// ---------- materials ----------
VIEWS.materials = function () {
  const H = S.res.settings.horizon_days;
  const cards = S.res.materials.map(p => {
    const g = S.data.materials.find(x => x.id === p.material), u = g.unit;
    const w = 520, h = 160, pl = 48, pb = 22, rp = g.reorder * 1000;
    const max = Math.max(g.stock * 1000, ...p.stock_milli, rp) * 1.1, min = Math.min(0, ...p.stock_milli);
    const X = i => pl + i * (w - pl - 8) / (H - 1), Y = v => 8 + (h - pb - 8) * (1 - (v - min) / (max - min));
    const amt = v => fmtNum(v / 1000);
    let s = `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(t('matChart', { g: g.name }))}">`;
    for (const v of [0, max / 2]) s += `<line x1="${pl}" x2="${w - 8}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="10" style="fill:var(--dim)">${amt(v)}</text>`;
    s += `<line x1="${pl}" x2="${w - 8}" y1="${Y(rp)}" y2="${Y(rp)}" stroke="var(--risk)" stroke-dasharray="4 3"/>`;
    p.in_milli.forEach((v, i) => { if (v) s += `<text x="${X(i)}" y="${h - 26}" text-anchor="middle" font-size="12" style="fill:var(--ink)">▲</text>`; });
    s += `<polyline fill="none" stroke="var(--accent)" stroke-width="2" points="${p.stock_milli.map((v, i) => `${X(i)},${Y(v)}`).join(' ')}"/>`;
    p.stock_milli.forEach((v, i) => { s += `<circle cx="${X(i)}" cy="${Y(v)}" r="2.5" fill="${v < rp ? 'var(--late)' : 'var(--accent)'}"><title>${esc(fmtDay(i))}: ${amt(v)} ${u}</title></circle>`; });
    for (let i = 0; i < H; i += 7) s += `<text x="${X(i)}" y="${h - 6}" font-size="10" style="fill:var(--dim)" text-anchor="middle">${esc(fmtDay(i))}</text>`;
    s += '</svg>';
    const used = p.use_milli.reduce((a, b) => a + b, 0), got = p.in_milli.reduce((a, b) => a + b, 0);
    const msg = p.first_short_day === null ? t('matOk', { v: amt(Math.min(...p.stock_milli)), u })
      : t('matShort', { day: fmtDay(p.first_short_day), by: p.order_by_day < 0 ? t('today') : fmtDay(p.order_by_day), lead: g.lead_days });
    return `<div class="card"><div class="head" style="margin-bottom:4px"><h3 style="margin:0">${esc(g.name)} <span class="mono dim small">${esc(g.id)}</span></h3>${p.first_short_day === null ? pill('ok') : pill('risk')}</div>
      <div class="dim small">${t('matFacts', { now: fmtNum(g.stock), rp: fmtNum(g.reorder), use: amt(used), inc: amt(got), u })}</div>
      ${s}<p style="margin:4px 0 0">${msg}</p></div>`;
  }).join('');
  $('#p-materials').innerHTML = `<div class="head"><h2>${t('nav_materials')}</h2></div><p class="lead">${t('matLead', { n: H })}</p>
    <div class="legend" style="margin-bottom:10px"><span><i style="background:var(--accent)"></i>${t('matLegendStock')}</span><span><i style="background:var(--risk)"></i>${t('matLegendRp')}</span><span>▲ ${t('matLegendIn')}</span></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">${cards}</div>`;
};

// ---------- crew ----------
VIEWS.crew = function () {
  const ms = machineIds(), A = S.res.crew.assign, days = Object.keys(A).map(Number).sort((a, b) => a - b);
  $('#p-crew').innerHTML = `<div class="head"><h2>${t('nav_crew')}</h2></div><p class="lead">${t('crewLead')}</p>
  <div class="grid">
    <div class="card tablewrap"><h3>${t('crewPlan')}</h3><table class="crew"><thead><tr><th>${t('day')}</th>${ms.map(m => `<th class="mono">${m}</th>`).join('')}</tr></thead><tbody>
      ${days.map(d => `<tr><td>${esc(fmtDay(d))}</td>${ms.map(m => (m in A[d] ? (A[d][m] ? `<td class="mono">${esc(A[d][m])}</td>` : `<td class="gap">${t('gap')}</td>`) : '<td class="off">·</td>')).join('')}</tr>`).join('')}
    </tbody></table><p class="dim small">${t('crewNote')}</p></div>
    <div class="card tablewrap"><h3>${t('skills')}</h3><table><thead><tr><th>${t('operator')}</th>${ms.map(m => `<th class="mono">${m}</th>`).join('')}<th>${t('offDays')}</th></tr></thead><tbody>
      ${S.data.operators.map(o => `<tr><td class="mono">${esc(o.id)}</td>${ms.map(m => `<td>${o.skills[m] ? `<span class="skill">${o.skills[m]}</span>` : ''}</td>`).join('')}<td class="dim">${(o.off_days || []).filter(d => plant.isWorkday(d)).map(fmtDay).map(esc).join(', ')}</td></tr>`).join('')}
    </tbody></table><p class="dim small">${t('skillNote')}</p></div>
  </div>`;
};

// ---------- what-if ----------
VIEWS.whatif = function () {
  const c = S.res.settings, def = S.data.settings, down = c.machine_down || {};
  const days = workdays(0, 11);
  const busiest = res => Math.max(...res.machines.map(m => m.utilization_pct));
  const rows = [
    ['k_late', r => r.kpi.late, -1], ['k_risk', r => r.kpi.risk, -1], ['k_ok', r => r.kpi.ok, 1],
    ['k_setup', r => r.kpi.setup_minutes, -1, fmtDur], ['famChanges', r => r.kpi.family_changes, -1],
    ['makespan', r => r.kpi.makespan, -1, fmtT], ['busiest', r => busiest(r), 0, v => v + '%'],
    ['crewGaps', r => r.kpi.crew_gaps, -1], ['matShortCount', r => r.kpi.material_short, -1],
  ];
  const cmpRows = rows.map(([l, f, good, fmt = v => v]) => {
    const a = f(S.ref), b = f(S.res), dlt = b - a;
    const cls = !dlt || !good ? '' : (dlt * good > 0 ? 'better' : 'worse');
    const dtxt = !dlt ? '–' : l === 'makespan' || l === 'k_setup' ? (dlt > 0 ? '+' : '−') + fmtDur(dlt) : (dlt > 0 ? '+' : '') + dlt;
    return `<tr><td>${t(l)}</td><td>${esc(fmt(a))}</td><td>${esc(fmt(b))}</td><td class="${cls}">${esc(dtxt)}</td></tr>`;
  }).join('');
  const refStatus = Object.fromEntries(S.ref.orders.map(r => [r.id, r.status]));
  const changed = S.res.orders.filter(r => refStatus[r.id] !== r.status);
  const chips = (key, list) => list.map(d => `<span class="chip ${(key ? (down[key] || []) : c.holidays).includes(d) ? 'on' : ''}" data-key="${key}" data-day="${d}">${esc(fmtDay(d))}</span>`).join('');
  $('#p-whatif').innerHTML = `<div class="head"><h2>${t('nav_whatif')}</h2><button id="wReset">${t('resetScenario')}</button></div>
  <p class="lead">${t('whatifLead')}</p>
  <div class="grid two even">
    <div class="card"><h3>${t('scenario')}</h3>
      <div class="form">
        <label>${t('strategy')}<select id="wStrat"><option value="campaign">${t('strat_campaign')}</option><option value="edd">${t('strat_edd')}</option></select></label>
        <label>${t('campaignWindow')}<input id="wWin" type="number" min="0" max="10" value="${c.campaign_window_days}"></label>
        <label>${t('riskThreshold')}<select id="wRisk">${[480, 1440, 2880].map(v => `<option value="${v}" ${v === c.at_risk_min ? 'selected' : ''}>${fmtDur(v)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" id="wML" ${S.useML ? 'checked' : ''} ${S.model ? '' : 'disabled'}> ${t('useML')}</label>
      </div>
      <p class="dim small">${t('strategyHelp')}</p>
      <h3 style="margin-top:14px">${t('downDays')}</h3>
      ${machineIds().map(m => `<div class="downrow"><span class="mono">${m}</span><div class="chips">${chips(m, days)}</div></div>`).join('')}
      <h3 style="margin-top:14px">${t('holidays')}</h3><div class="chips">${chips('', days)}</div>
    </div>
    <div class="grid" style="align-content:start">
      <div class="card tablewrap"><h3>${t('compare')}</h3><table class="cmp"><thead><tr><th></th><th>${t('defaultPlan')}</th><th>${t('scenario')}</th><th>Δ</th></tr></thead><tbody>${cmpRows}</tbody></table>
        <p class="dim small">${t('compareNote', { s: t('strat_' + def.strategy) })}</p></div>
      <div class="card"><h3>${t('statusChanged')} <span class="dim">(${changed.length})</span></h3>
        ${changed.length ? `<ul class="alerts">${changed.map(r => `<li data-order="${esc(r.id)}"><b class="mono">${esc(r.id)}</b> ${pill(refStatus[r.id])} → ${pill(r.status)}</li>`).join('')}</ul>` : `<p class="dim">${t('noChange')}</p>`}</div>
    </div>
  </div>`;
  $('#wStrat').value = c.strategy;
  const set = (k, v) => { S.settings[k] = v; if (JSON.stringify(v) === JSON.stringify(def[k])) delete S.settings[k]; saveScenario('set_' + k); };
  $('#wStrat').onchange = e => set('strategy', e.target.value);
  $('#wWin').onchange = e => set('campaign_window_days', Math.max(0, Math.min(10, +e.target.value | 0)));
  $('#wRisk').onchange = e => set('at_risk_min', +e.target.value);
  $('#wML').onchange = e => { S.useML = e.target.checked; saveScenario('ml'); };
  $('#wReset').onclick = () => { S.settings = {}; S.useML = false; S.useCure = false; saveScenario('reset'); };
  $('#p-whatif').querySelectorAll('[data-day]').forEach(e => e.onclick = () => {
    const d = +e.dataset.day, key = e.dataset.key;
    const toggle = arr => (arr.includes(d) ? arr.filter(x => x !== d) : [...arr, d].sort((a, b) => a - b));
    if (key) { const md = Object.assign({}, c.machine_down); md[key] = toggle(md[key] || []); if (!md[key].length) delete md[key]; set('machine_down', md); }
    else set('holidays', toggle(c.holidays));
  });
  $('#p-whatif').querySelectorAll('[data-order]').forEach(e => e.onclick = () => openOrder(e.dataset.order));
};

// ---------- about ----------
VIEWS.about = function () {
  const d = S.data;
  $('#p-about').innerHTML = `<div class="prose"><h2>${t('nav_about')}</h2><p class="lead">${t('aboutLead')}</p>
  <div class="arch">
    <div class="card"><h3>1 · ${t('a_data')}</h3><p class="dim">${t('a_dataTxt', { o: d.orders.length, p: d.products.length, m: d.machines.length, g: d.groups.length, op: d.operators.length, seed: d.seed })}</p></div>
    <div class="card"><h3>2 · ${t('nav_prep')}</h3><p class="dim">${t('a_prepTxt')}</p></div>
    <div class="card"><h3>3 · ${t('nav_ml')}</h3><p class="dim">${t('a_mlTxt')}</p></div>
    <div class="card"><h3>4 · ${t('a_engine')}</h3><p class="dim">${t('a_engineTxt')}</p></div>
    <div class="card"><h3>5 · ${t('a_parity')}</h3><p class="dim">${t('a_parityTxt')}</p></div>
    <div class="card"><h3>6 · ${t('a_ui')}</h3><p class="dim">${t('a_uiTxt')}</p></div>
  </div>
  <h3 style="margin-top:18px">${t('a_adapt')}</h3><p>${t('a_adaptTxt')}</p>
  <h3>${t('a_how')}</h3><ol>${t('a_howList').split('|').map(x => `<li>${x}</li>`).join('')}</ol>
  <h3>${t('a_ai')}</h3><p>${t('a_aiTxt')}</p>
  <h3>${t('a_disclaimer')}</h3><p>${t('a_disclaimerTxt')}</p></div>`;
};

// ---------- order drawer ----------
function openOrder(id) {
  const o = O[id], r = R[id], dr = $('#drawer');
  if (!r) return;
  const p = P[o.product];
  S.sel = id;
  dr.innerHTML = `<div class="head"><h2 class="mono">${esc(id)}</h2>${pill(r.status)}<button class="ghost" id="dClose" aria-label="close">✕</button></div>
  <dl>
    <dt>${t('c_customer')}</dt><dd>${esc(o.customer)}${o.rush ? ' · ⚡ ' + t('rush') : ''}${o.added ? ' · ' + t('addedByYou') : ''}</dd>
    <dt>${t('c_product')}</dt><dd><span class="mono">${esc(p.id)}</span> · ${esc(p.name)}<br><span class="dim">${t('familyIs', { f: esc(p.family) })}</span></dd>
    <dt>${t('c_qty')}</dt><dd class="num">${fmtNum(o.qty)} pcs</dd>
    <dt>${t('c_due')}</dt><dd>${esc(fmtT(r.due_t))}</dd>
  </dl>
  <h3 style="margin-top:16px">${t('route')}</h3>
  <dl>${r.steps.map((s, i) => `<dt>${i + 1}. ${esc(groupName(s.group))} ${s.machine ? `<span class="mono">${esc(s.machine)}</span>` : ''}</dt>
    <dd class="num">${s.machine ? `${esc(fmtT(s.start))} → ${esc(hhmm(s.end))}${s.setup ? ` <span class="dim">(${t('setupIncl', { d: fmtDur(s.setup) })})</span>` : ''}` : `${t('waitFor', { d: fmtDur(s.end - s.start) })} → ${esc(fmtT(s.end))}`}</dd>`).join('')}
    <dt>${t('c_slack')}</dt><dd class="num">${r.slack < 0 ? t('lateBy', { d: fmtDur(r.slack) }) : t('earlyBy', { d: fmtDur(r.slack) })}</dd>
  </dl>
  <p class="dim small" style="margin-top:14px">${t('whyMachine')}</p>
  <button id="dGantt" class="primary" style="margin-top:8px">${t('showOnGantt')}</button>`;
  dr.hidden = false;
  $('#dClose').onclick = closeDrawer;
  $('#dGantt').onclick = () => { closeDrawer(); S.sel = id; if (S.page === 'gantt') VIEWS.gantt(); else location.hash = 'gantt'; setTimeout(scrollToSel, 50); };
}
function scrollToSel() { const el = document.querySelector('.gantt .sel'); if (el) el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); }
function closeDrawer() { $('#drawer').hidden = true; }

// ---------- ask box ----------
function askExamples() {
  const first = S.res.orders.slice().sort((a, b) => a.slack - b.slack)[0];
  return [first && first.id, t('askExLate'), t('askExToday'), S.data.operators[0].id, S.data.machines[0].id, t('askExMat'), t('askExSetup')].filter(Boolean);
}
function showAnswer() {
  const q = $('#askQ').value, a = Ask.answer(q, { res: S.res, data: S.data, now: nowT() });
  const li = xs => xs.length ? `<ul>${xs.map(x => `<li>${x}</li>`).join('')}</ul>` : '';
  const ord = id => `<a href="#" class="mono" data-order="${esc(id)}">${esc(id)}</a>`;
  const more = (n, shown) => (n > shown ? `<p class="dim small">${t('askMore', { n: n - shown })}</p>` : '');
  let head = '', body = '', go = null;
  if (a.intent === 'order') {
    const r = a.row;
    head = r ? t('askOrder', { id: ord(a.id), st: pill(r.status), end: esc(fmtT(r.end)), due: esc(fmtT(r.due_t)) })
      : t('alertNoMachine', { id: esc(a.id) });
    if (r) body = li([r.slack < 0 ? t('lateBy', { d: fmtDur(r.slack) }) : t('earlyBy', { d: fmtDur(r.slack) })]);
    go = 'orders';
  } else if (a.intent === 'operator') {
    head = a.machine ? t('askOpAt', { id: esc(a.id), m: `<b class="mono">${esc(a.machine)}</b>` }) : t(a.off ? 'askOpOff' : 'askOpFree', { id: esc(a.id) });
    body = li([t('askOpSkills', { list: a.skills.map(esc).join(', ') })]); go = 'crew';
  } else if (a.intent === 'machine') {
    head = a.cur ? t('askMNow', { m: esc(a.id), id: ord(a.cur.order), t: hhmm(a.cur.end) }) : t('askMIdle', { m: esc(a.id) });
    body = li([a.next && t('askMNext', { id: ord(a.next.order), at: esc(fmtT(a.next.start)) }),
      t('askMOp', { op: esc(a.operator || '—') }), t('askMUtil', { p: a.util })].filter(Boolean)); go = 'map';
  } else if (a.intent === 'late') {
    head = t('askLateHead', { late: a.late, risk: a.risk });
    body = li(a.rows.map(r => { const last = r.steps[r.steps.length - 1]; return `${pill(r.status)} ` + t(r.status === 'late' ? 'alertLate' : 'alertRisk', {
      id: ord(r.id), cust: esc(O[r.id].customer), d: fmtDur(r.slack), due: fmtDay(dueDay(r)), m: esc(last.machine || groupName(last.group)) }); })) + more(a.total, a.rows.length);
    go = 'orders';
  } else if (a.intent === 'today') {
    head = t('todayTasks', { n: a.total, d: a.done });
    body = li(a.rows.map(x => `<span class="mono">${esc(x.machine)}</span> → ${ord(x.order)} <span class="dim">${hhmm(x.start)}–${hhmm(x.end)}</span>`)) + more(a.total, a.rows.length);
    go = 'board';
  } else if (a.intent === 'material') {
    head = a.total ? t('askMatHead', { n: a.total }) : t('askMatNone');
    body = li(a.rows.map(p => t('alertMat', { g: `<b>${esc(S.data.materials.find(m => m.id === p.material).name)}</b>`, day: fmtDay(p.first_short_day),
      by: p.order_by_day < 0 ? t('today') : fmtDay(p.order_by_day) }))); go = 'materials';
  } else if (a.intent === 'setup') {
    head = t('askSetupHead', { d: fmtDur(a.minutes), n: a.changes });
    body = li(a.rows.map(m => `<span class="mono">${esc(m.id)}</span> ${fmtDur(m.setup)} · ${t('askChanges', { n: m.family_changes })}`)); go = 'gantt';
  } else {
    head = t(a.intent === 'help' ? 'askHelp' : 'askUnknown');
  }
  const chips = a.intent === 'unknown' || a.intent === 'help'
    ? `<div class="chips">${askExamples().map(x => `<button type="button" class="ghost" data-ask="${esc(x)}">${esc(x)}</button>`).join('')}</div>` : '';
  const out = $('#askOut');
  out.innerHTML = `<div>${head}</div>${body}${chips}<p class="dim small" style="margin:6px 0 0">${go ? `<a href="#${go}">→ ${esc(t('nav_' + go))}</a> · ` : ''}${t('askBasis')} · <a href="#" id="askClose">${t('askClose')}</a></p>`;
  out.hidden = false;
  out.querySelectorAll('[data-order]').forEach(e => e.onclick = ev => { ev.preventDefault(); openOrder(e.dataset.order); });
  out.querySelectorAll('[data-ask]').forEach(e => e.onclick = () => { $('#askQ').value = e.dataset.ask; showAnswer(); });
  $('#askClose').onclick = ev => { ev.preventDefault(); out.hidden = true; };
}

// ---------- boot ----------
function applyTheme(m) { if (m === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = m; }
async function getJSON(path) { const r = await fetch(path, { cache: 'no-cache' }); if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); }
async function boot() {
  S.base = demoBase(new Date());
  const gh = location.hostname.match(/^([\w-]+)\.github\.io$/);
  if (gh) $('#repoLink').href = `https://github.com/${gh[1]}/${location.pathname.split('/')[1] || gh[0]}`;
  applyTheme(store.get('theme', 'auto'));
  $('#lang').value = S.lang;
  $('#lang').onchange = e => { S.lang = e.target.value; store.set('lang', S.lang); render(); };
  $('#themeBtn').onclick = () => { const order = ['auto', 'dark', 'light'], cur = store.get('theme', 'auto'), nx = order[(order.indexOf(cur) + 1) % 3]; store.set('theme', nx); applyTheme(nx); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
  $('#askForm').onsubmit = e => { e.preventDefault(); if (S.res) showAnswer(); };
  $('#askQ').onfocus = () => { if (S.res && !$('#askQ').value && $('#askOut').hidden) showAnswer(); };
  addEventListener('hashchange', route);
  const tick = () => { $('#clock').textContent = new Date().toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }); };
  tick(); setInterval(tick, 30000);
  try {
    S.data = await getJSON('data/demo.json');
  } catch (e) {
    $('#main').innerHTML = `<div class="card">${esc(t('loadFail'))}</div>`;
    return;
  }
  try { S.model = await getJSON('data/model.json'); } catch { S.model = null; S.useML = false; }
  S.cure = S.data.cure_history ? Insight.learnCuring(S.data.cure_history) : null;
  if (!S.cure) S.useCure = false;
  run();
  route();
}
