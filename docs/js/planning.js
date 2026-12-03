'use strict';
// Planner vs program, data check, promise dates, plan history and learned curing. Analysis in insight.js.
S.atp = null;
S.cmpFilter = 'all';

const signedDur = m => (m === 0 ? '±0' : (m > 0 ? '+' : '−') + fmtDur(m));
function reasonText(r) {
  const v = { n: (r.step ?? 0) + 1, m: r.m, other: r.other, d: fmtDur(r.d || 0), s: r.slack === undefined ? '' : fmtDur(r.slack) };
  return t('why_' + r.code, v);
}
function machinesById() { return Object.fromEntries(S.data.machines.map(m => [m.id, m])); }

// ---------- planner vs program ----------
VIEWS.compare = function () {
  const pg = $('#p-compare');
  if (!S.plan) { pg.innerHTML = `<div class="head"><h2>${t('nav_compare')}</h2></div><p class="dim">${t('cmpNoPlanner')}</p>`; return; }
  const d = dataset();
  const pct = S.useML && S.model ? Engine.durationPctFor(S.model, d) : null;
  const c = Insight.comparePlans(S.res, S.plan, { orders: O, products: P, machines: machinesById(), pct });
  const fmtK = (k, v) => (k === 'setup_minutes' ? fmtDur(v) : k === 'makespan' ? fmtT(v) : v);
  const lowerBetter = { late: 1, risk: 1, setup_minutes: 1, family_changes: 1, makespan: 1 };
  const kpiRows = c.kpi.map(x => {
    const dlt = x.prog - x.plan, cls = !dlt ? '' : (dlt < 0) === !!lowerBetter[x.key] ? 'better' : 'worse';
    const dtxt = !dlt ? '–' : ['setup_minutes', 'makespan'].includes(x.key) ? signedDur(dlt) : (dlt > 0 ? '+' : '') + dlt;
    return `<tr><td>${t('cmpK_' + x.key)}</td><td>${esc(fmtK(x.key, x.plan))}</td><td>${esc(fmtK(x.key, x.prog))}</td><td class="${cls}">${esc(dtxt)}</td></tr>`;
  }).join('');
  const filters = { all: c.rows.length, machine: c.rows.filter(r => r.machinesChanged).length, later: c.later, status: c.rows.filter(r => r.prog.status !== r.plan.status).length };
  const rows = c.rows.filter(r => S.cmpFilter === 'all' || (S.cmpFilter === 'machine' && r.machinesChanged) || (S.cmpFilter === 'later' && r.dEnd > 0) || (S.cmpFilter === 'status' && r.prog.status !== r.plan.status));
  pg.innerHTML = `<div class="head"><h2>${t('nav_compare')}</h2></div>
  <p class="lead">${t('cmpLead', { s: t('strat_' + S.res.settings.strategy), ml: S.useML ? t('cmpWithML') : t('cmpStdTimes') })}</p>
  ${sourceNote()}
  <div class="grid two even">
    <div class="card tablewrap"><h3>${t('cmpKpis')}</h3><table class="cmp"><thead><tr><th></th><th>${t('cmpPlanner')}</th><th>${t('cmpProgram')}</th><th>Δ</th></tr></thead><tbody>${kpiRows}</tbody></table></div>
    <div class="card"><h3>${t('cmpSummary')}</h3>
      <p>${t('cmpCounts', { e: c.earlier, l: c.later, s: c.same, n: c.rows.length })}</p>
      <p class="dim small">${t('cmpNote')}</p></div>
  </div>
  <div class="card tablewrap" style="margin-top:14px">
    <div class="chips" style="margin-bottom:8px">${Object.entries(filters).map(([k, n]) => `<span class="chip ${S.cmpFilter === k ? 'sel' : ''}" data-cf="${k}">${t('cmpF_' + k)} ${n}</span>`).join('')}</div>
    <table><thead><tr><th>${t('c_id')}</th><th>${t('cmpPlanner')}</th><th>${t('cmpProgram')}</th><th>Δ ${t('c_finish')}</th><th>${t('cmpWhy')}</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="click" data-order="${esc(r.id)}"><td class="mono">${esc(r.id)}</td>
      <td class="num">${esc(fmtT(r.plan.end))} ${pill(r.plan.status)}</td><td class="num">${esc(fmtT(r.prog.end))} ${pill(r.prog.status)}</td>
      <td class="num ${r.dEnd < 0 ? 'better' : r.dEnd > 0 ? 'worse' : ''}">${esc(signedDur(r.dEnd))}</td>
      <td class="wrap small">${r.reasons.length ? r.reasons.map(x => esc(reasonText(x))).join('<br>') : '<span class="dim">' + t('why_none') + '</span>'}</td></tr>`).join('')}
    </tbody></table>${rows.length ? '' : `<p class="dim">${t('noRows')}</p>`}</div>`;
  pg.querySelectorAll('[data-cf]').forEach(e => e.onclick = () => { S.cmpFilter = e.dataset.cf; VIEWS.compare(); });
  pg.querySelectorAll('[data-order]').forEach(e => e.onclick = () => openOrder(e.dataset.order));
};

// ---------- data check ----------
// Earliest finish if the order started now with every machine free and standard speed: a lower bound.
function fastestFinish(o) {
  const p = P[o.product], mach = machinesById();
  let tm = Math.max(nowT(), S.res.settings.start_minute);
  for (const s of p.routing) {
    if (s.wait_min) { tm += s.wait_min; continue; }
    const ids = s.machines || S.data.machines.filter(m => m.group === s.group).map(m => m.id);
    const run = Math.min(...ids.filter(i => mach[i]).map(i => Insight.runMinutes(o, s, mach[i], null)));
    const segs = plant.allocate(tm, run);
    tm = segs[segs.length - 1][1];
  }
  return tm;
}
VIEWS.check = function () {
  const d = dataset();
  const issues = Insight.dataChecks(d, S.res, o => fastestFinish(o));
  const errors = issues.filter(i => i.sev === 'error'), warns = issues.filter(i => i.sev === 'warn');
  const text = i => t('chk_' + i.code, { id: `<b class="mono">${esc(i.id)}</b>`, twin: `<b class="mono">${esc(i.twin || '')}</b>`, product: esc(i.product || ''),
    material: esc(i.material || ''), qty: fmtNum(i.qty || 0), fence: fmtNum(i.fence || 0), n: i.n,
    due: i.due === undefined ? '' : esc(fmtT(i.due)), fastest: i.fastest === undefined ? '' : esc(fmtT(i.fastest)) });
  const isOrder = id => !!O[id];
  $('#p-check').innerHTML = `<div class="head"><h2>${t('nav_check')}</h2></div><p class="lead">${t('chkLead')}</p>${sourceNote()}
  <div class="grid kpis">
    ${kpiCard(errors.length ? 'late' : 'ok', errors.length, t('chkErrors'), t('chkErrorsSub'))}
    ${kpiCard(warns.length ? 'risk' : 'ok', warns.length, t('chkWarns'), t('chkWarnsSub'))}
    ${kpiCard('', d.orders.length, t('chkChecked'), t('chkCheckedSub', { p: d.products.length, m: d.machines.length }))}
  </div>
  <div class="card">${issues.length ? `<ul class="alerts">${issues.map(i => `<li ${isOrder(i.id) ? `data-order="${esc(i.id)}"` : ''}>${pill(i.sev === 'error' ? 'late' : 'risk')}<span>${text(i)}</span></li>`).join('')}</ul>` : `<p class="dim">${t('chkNone')}</p>`}
    <p class="dim small">${t('chkNote')}</p></div>`;
  $('#p-check').querySelectorAll('[data-order]').forEach(e => e.onclick = () => openOrder(e.dataset.order));
};

// ---------- orders: promise date for a new order ----------
const ordersView = VIEWS.orders;
VIEWS.orders = function () {
  ordersView();
  const a = S.atp, card = document.createElement('div');
  card.className = 'card'; card.style.marginTop = '14px';
  const res = (k, r) => {
    if (!r) return '';
    if (!r.placeable) return `<p>${t('atpNoPlace')}</p>`;
    const mat = r.short.map(s => t(s.viaDelivery ? 'atpMatDelivery' : 'atpMatLead', { m: esc(S.data.materials.find(x => x.id === s.material).name), q: fmtNum(s.need, 1), u: esc(s.unit), d: esc(fmtDay(s.readyDay)) })).join('<br>');
    return `<div class="atp"><div class="l">${t('atp_' + k)}</div><div class="v">${esc(fmtT(r.end))}</div>
      <div class="small dim">${t('atpCapacity', { t: esc(fmtT(r.capacityEnd)) })}${mat ? '<br>' + mat : ''}</div>
      <div class="small">${r.hurt.length ? t('atpHurt', { list: r.hurt.map(h => `<span class="mono">${esc(h.id)}</span> → ${esc(t('st_' + h.status))}`).join(', ') }) : t('atpNoHurt')}</div></div>`;
  };
  card.innerHTML = `<h3>${t('atpTitle')}</h3><p class="lead" style="margin:0 0 10px">${t('atpLead')}</p>
    <form id="fatp" class="form">
      <label>${t('c_product')}<select name="product">${S.data.products.map(p => `<option value="${esc(p.id)}" ${a && a.product === p.id ? 'selected' : ''}>${esc(p.id)} · ${esc(p.name)}</option>`).join('')}</select></label>
      <label>${t('c_qty')}<input name="qty" type="number" min="1" max="20000" value="${a ? a.qty : 500}" required></label>
      <div><button class="primary">${t('atpCheck')}</button></div></form>
    ${a ? `<div class="grid two even" style="margin-top:12px">${res('normal', a.normal)}${res('rush', a.rush)}</div><p class="dim small">${t('atpNote')}</p>` : ''}`;
  $('#p-orders').appendChild(card);
  $('#fatp').onsubmit = ev => {
    ev.preventDefault();
    const f = new FormData(ev.target), req = { product: f.get('product'), qty: Math.max(1, Math.min(20000, +f.get('qty') || 1)) };
    const d = dataset(), pct = S.useML && S.model ? Engine.durationPctFor(S.model, Object.assign({}, d, { orders: d.orders.concat([{ id: 'ATP-NEW', product: req.product, qty: req.qty }]) })) : null;
    // a promise is made from now, not from this morning's shift start
    const from = Object.assign({}, S.settings, { start_minute: Math.max(S.res.settings.start_minute, nowT()) });
    S.atp = Object.assign(req, Insight.promise(Engine.schedule, d, from, isoOf(S.base), pct, req));
    VIEWS.orders();
  };
};

// ---------- what-if: learned curing + plan history ----------
const whatifView = VIEWS.whatif;
VIEWS.whatif = function () {
  whatifView();
  const pg = $('#p-whatif');
  const ml = $('#wML');
  if (ml && S.cure) {
    const lab = document.createElement('label');
    lab.className = 'check';
    lab.innerHTML = `<input type="checkbox" id="wCure" ${S.useCure ? 'checked' : ''}> ${t('useCure')}`;
    ml.closest('label').after(lab);
    $('#wCure').onchange = e => { S.useCure = e.target.checked; saveScenario('cure'); };
  }
  const runs = S.runs.slice().reverse();
  const card = document.createElement('div');
  card.className = 'card'; card.style.marginTop = '14px';
  const absT = m => fmtT(m - Math.round(S.base / 6e4));  // snapshots store minutes since the epoch
  const item = (r, i) => {
    const prev = runs[i + 1];
    const when = new Date(r.at).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (!prev) return `<li><span class="dim mono small">${esc(when)}</span> <b>${t('rr_' + reasonKey(r.reason))}</b> <span class="dim">${t('runFirst')}</span></li>`;
    const df = Insight.planDiff(prev, r);
    const parts = [];
    if (df.added.length) parts.push(t('runAdded', { n: df.added.length }));
    if (df.removed.length) parts.push(t('runRemoved', { n: df.removed.length }));
    if (df.earlier.length) parts.push(t('runEarlier', { n: df.earlier.length }));
    if (df.later.length) parts.push(t('runLater', { n: df.later.length }));
    if (df.machine.length) parts.push(t('runMachine', { n: df.machine.length }));
    if (df.status.length) parts.push(t('runStatus', { n: df.status.length }));
    const k = df.kpi, kp = [['late', k.late], ['risk', k.risk]].filter(([, v]) => v).map(([n, v]) => `${t('k_' + n)} ${v > 0 ? '+' : ''}${v}`);
    if (k.setup) kp.push(`${t('k_setup')} ${signedDur(k.setup)}`);
    const detail = df.status.slice(0, 6).map(s => `<span class="mono">${esc(s.id)}</span> ${pill(s.from)}→${pill(s.to)}`)
      .concat(df.later.slice(0, 4).map(s => `<span class="mono">${esc(s.id)}</span> ${t('runFinish', { d: signedDur(s.d), t: esc(absT(r.orders[s.id][1])) })}`)).join(' · ');
    return `<li><span class="dim mono small">${esc(when)}</span> <b>${t('rr_' + reasonKey(r.reason))}</b> — ${parts.length ? parts.join(', ') : t('runNoChange')}${kp.length ? ` <span class="dim">(${kp.map(esc).join(', ')})</span>` : ''}${detail ? `<div class="small">${detail}</div>` : ''}</li>`;
  };
  card.innerHTML = `<div class="head" style="margin:0 0 6px"><h3 style="margin:0">${t('runsTitle')} <span class="dim">(${runs.length})</span></h3>${runs.length ? `<button id="runsClear">${t('runsClear')}</button>` : ''}</div>
    <p class="dim small">${t('runsLead', { n: RUNS_KEPT })}</p>
    ${runs.length ? `<ul class="runs">${runs.map(item).join('')}</ul>` : ''}`;
  pg.appendChild(card);
  const clr = $('#runsClear'); if (clr) clr.onclick = () => { S.runs = []; store.set('runs', []); VIEWS.whatif(); };
};
function reasonKey(r) { return String(r || 'open').startsWith('set_') ? 'settings' : r; }

// ---------- ML page: learned curing ----------
const mlView = VIEWS.ml;
VIEWS.ml = function () {
  mlView();
  if (!S.cure) return;
  const c = S.cure, b = c.backtest, card = document.createElement('div');
  card.className = 'card'; card.style.marginTop = '14px';
  card.innerHTML = `<h3>${t('cureTitle')}</h3><p class="lead" style="margin:0 0 10px">${t('cureLead', { q: Math.round(c.opts.q * 100), r: c.opts.recent, n: c.opts.minLots })}</p>
    <div class="tablewrap"><table><thead><tr><th>${t('cureFamily')}</th><th>${t('cureLots')}</th><th>${t('cureAllMedian')}</th><th>${t('cureRecentMedian')}</th><th>${t('curePlanRatio', { q: Math.round(c.opts.q * 100) })}</th></tr></thead><tbody>
    ${Object.entries(c.families).sort().map(([f, x]) => `<tr><td>${esc(f)}</td><td class="num">${x.lots} <span class="dim">(${t('cureRecentN', { n: x.recentLots })})</span></td><td class="num">${x.allMedian.toFixed(2)}×</td><td class="num">${x.median.toFixed(2)}×</td><td class="num"><b>${x.ratio.toFixed(2)}×</b>${x.basis === 'all' ? ` <span class="dim small">${t('cureAllBasis')}</span>` : ''}</td></tr>`).join('')}
    </tbody></table></div>
    <p>${t('cureBacktest', { d: c.opts.holdout, n: b.lots, s: b.stdWithin, l: b.learnedWithin, sm: fmtDur(b.stdMae), lm: fmtDur(b.learnedMae) })}</p>
    <label class="check"><input type="checkbox" id="mlCure" ${S.useCure ? 'checked' : ''}> ${t('useCure')}</label>`;
  $('#p-ml').appendChild(card);
  $('#mlCure').onchange = e => { S.useCure = e.target.checked; saveScenario('cure'); };
};
