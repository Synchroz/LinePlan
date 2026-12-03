'use strict';
// ML page: the model is trained in Python (scikit-learn) and exported as plain trees; scoring happens here.
const ML = { history: null, form: { machine: null, product: null, qty: 300, level: 2, shift: 'AM' } };

function featLabel(f) {
  if (f === 'qty') return t('f_qty');
  if (f === 'operator_level') return t('f_level');
  if (f === 'pm_shift') return t('f_pm');
  const [k, v] = f.split('=');
  return t(k === 'machine' ? 'f_machine' : 'f_family', { v });
}

function avgRatio(rows) { return rows.reduce((s, r) => s + Engine.predictRatio(S.model, r), 0) / rows.length; }
function typicalRows(over) {
  const fams = [...new Set(S.data.products.map(p => p.family))], out = [];
  for (const family of fams) for (const shift of ['AM', 'PM']) out.push(Object.assign({ qty: 300, operator_level: 2, shift, family }, over));
  return out;
}

function scatter(sample) {
  const w = 460, h = 300, pl = 44, pb = 30, lo = 1, hi = Math.max(...sample.map(s => Math.max(s.actual, s.pred, s.planned))) * 1.2;
  const L = v => Math.log10(Math.max(v, lo)), X = v => pl + (L(v) - L(lo)) / (L(hi) - L(lo)) * (w - pl - 10), Y = v => h - pb - (L(v) - L(lo)) / (L(hi) - L(lo)) * (h - pb - 10);
  let s = `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(t('mlScatter'))}">`;
  for (const v of [1, 10, 100, 1000].filter(v => v <= hi)) s += `<line x1="${X(v)}" x2="${X(v)}" y1="10" y2="${h - pb}" stroke="var(--line)"/><line x1="${pl}" x2="${w - 10}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${X(v)}" y="${h - pb + 14}" font-size="10" text-anchor="middle" style="fill:var(--dim)">${v}</text><text x="${pl - 6}" y="${Y(v) + 3}" font-size="10" text-anchor="end" style="fill:var(--dim)">${v}</text>`;
  s += `<line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="var(--dim)" stroke-dasharray="4 3"/>`;
  for (const r of sample) s += `<circle cx="${X(r.actual)}" cy="${Y(r.planned)}" r="2.2" fill="var(--dim)" opacity=".45"/>`;
  for (const r of sample) s += `<circle cx="${X(r.actual)}" cy="${Y(r.pred)}" r="2.4" fill="var(--accent)" opacity=".8"><title>${esc(r.job)} ${esc(r.machine)} · ${t('mlActual')} ${r.actual} · ${t('mlPred')} ${r.pred} · ${t('mlStd')} ${r.planned}</title></circle>`;
  s += `<text x="${(w + pl) / 2}" y="${h - 4}" font-size="11" text-anchor="middle" style="fill:var(--dim)">${t('mlAxisActual')}</text>`;
  s += `<text x="12" y="${(h - pb) / 2}" font-size="11" text-anchor="middle" transform="rotate(-90 12 ${(h - pb) / 2})" style="fill:var(--dim)">${t('mlAxisPred')}</text></svg>`;
  return s;
}

function bars(items, fmt, signed) {
  const max = Math.max(...items.map(i => Math.abs(i.v)), 1e-9);
  return items.map(i => `<div class="mrow wide"><span>${esc(i.label)}</span><div class="bar ${signed ? 'signed' : ''}">${signed
    ? `<i style="margin-left:${i.v < 0 ? 50 - Math.abs(i.v) / max * 50 : 50}%;width:${Math.abs(i.v) / max * 50}%;background:${i.v > 0 ? 'var(--late)' : 'var(--ok)'}"></i>`
    : `<i style="width:${i.v / max * 100}%"></i>`}</div><span class="num">${esc(fmt(i.v))}</span></div>`).join('');
}

VIEWS.ml = function () {
  const pg = $('#p-ml'), m = S.model;
  if (!m) { pg.innerHTML = `<h2>${t('nav_ml')}</h2><div class="card">${t('mlMissing')}</div>`; return; }
  const met = Object.fromEntries(m.metrics.map(r => [r.model, r])), gb = met['Gradient boosting'], std = met['Standard time'];
  const machines = S.data.machines;
  const machineEffect = machines.map(x => ({ label: x.id, v: (avgRatio(typicalRows({ machine: x.id })) - 1) * 100 }));
  const qtys = [50, 80, 100, 150, 200, 300, 500, 800, 1200];
  const qtyEffect = qtys.map(q => ({ label: `${q} pcs`, v: (avgRatio(machines.flatMap(x => typicalRows({ machine: x.id, qty: q }))) - 1) * 100 }));
  const levelEffect = [1, 2, 3].map(l => ({ label: t('levelN', { n: l }), v: (avgRatio(machines.flatMap(x => typicalRows({ machine: x.id, operator_level: l }))) - 1) * 100 }));

  const F = ML.form;
  F.machine = F.machine || machines[2].id;
  const grp = machines.find(x => x.id === F.machine).group;
  const prods = S.data.products.filter(p => p.routing.some(s => s.group === grp && (!s.machines || s.machines.includes(F.machine))));
  if (!prods.some(p => p.id === F.product)) F.product = prods.length ? prods[0].id : null;
  let pred = '';
  if (F.product) {
    const p = P[F.product], step = p.routing.find(s => s.group === grp), mach = machines.find(x => x.id === F.machine);
    const stdMin = Math.max(1, Math.ceil(F.qty * step.rate_cmin / mach.speed_pct));
    const ratio = Engine.predictRatio(m, { qty: F.qty, operator_level: F.level, shift: F.shift, machine: F.machine, family: p.family });
    pred = `<div class="grid kpis" style="margin:10px 0 0">${kpiCard('', fmtDur(stdMin), t('mlStdTime'), t('mlStdSub'))}${kpiCard(ratio > 1.03 ? 'risk' : 'ok', fmtDur(stdMin * ratio), t('mlPredTime'), t('mlRatio', { r: fmtNum(ratio, 2) }))}</div>`;
  } else pred = `<p class="dim">${t('mlNoProduct')}</p>`;

  const d = dataset(), base = isoOf(S.base);
  const off = Engine.schedule(d, S.settings, base, null), on = Engine.schedule(d, S.settings, base, Engine.durationPctFor(m, d));

  pg.innerHTML = `<div class="head"><h2>${t('nav_ml')}</h2></div><p class="lead">${t('mlLead')}</p>
  <div class="grid kpis">
    ${kpiCard('', fmtNum(m.train_rows + m.test_rows), t('mlJobs'), t('mlJobsSub', { tr: m.train_rows, te: m.test_rows, d: -(m.test_from_day || 0) }))}
    ${kpiCard('', fmtNum(std.mape_pct, 1) + '%', t('mlStdErr'), t('mlStdErrSub'))}
    ${kpiCard('ok', fmtNum(gb.mape_pct, 1) + '%', t('mlGbErr'), t('mlGbErrSub', { p: Math.round((std.mape_pct - gb.mape_pct) / std.mape_pct * 100) }))}
    ${kpiCard('', fmtNum(gb.r2, 3), 'R²', t('mlR2Sub'))}
  </div>
  <div class="grid two even">
    <div class="card tablewrap"><h3>${t('mlCompare')}</h3><table class="cmp"><thead><tr><th>${t('mlModel')}</th><th>MAE</th><th>MAPE</th><th>R²</th></tr></thead><tbody>
      ${m.metrics.map(r => `<tr${r.model === 'Gradient boosting' ? ' class="best"' : ''}><td>${esc(t('mdl_' + r.model.replace(/[^A-Za-z]/g, '')))}</td><td>${fmtNum(r.mae_min, 2)} ${t('min')}</td><td>${fmtNum(r.mape_pct, 1)}%</td><td>${fmtNum(r.r2, 3)}</td></tr>`).join('')}</tbody></table>
      <p class="dim small">${t('mlCompareNote')}</p></div>
    <div class="card"><h3>${t('mlScatter')}</h3>${scatter(m.test_sample)}
      <div class="legend"><span><i style="background:var(--accent)"></i>${t('mlPred')}</span><span><i style="background:var(--dim)"></i>${t('mlStd')}</span><span>--- ${t('mlPerfect')}</span></div></div>
  </div>
  <div class="grid two even" style="margin-top:14px">
    <div class="card"><h3>${t('mlImportance')}</h3>${bars(m.importance.slice(0, 10).map(i => ({ label: featLabel(i.feature), v: i.value * 100 })), v => fmtNum(v, 1) + '%')}
      <p class="dim small">${t('mlImportanceNote')}</p></div>
    <div class="card"><h3>${t('mlLearned')}</h3><p class="dim small">${t('mlLearnedLead')}</p>
      <h4>${t('mlByMachine')}</h4>${bars(machineEffect, v => (v > 0 ? '+' : '') + fmtNum(v, 1) + '%', true)}
      <h4>${t('mlByQty')}</h4>${bars(qtyEffect, v => (v > 0 ? '+' : '') + fmtNum(v, 1) + '%', true)}
      <h4>${t('mlByLevel')}</h4>${bars(levelEffect, v => (v > 0 ? '+' : '') + fmtNum(v, 1) + '%', true)}</div>
  </div>
  <div class="grid two even" style="margin-top:14px">
    <div class="card"><h3>${t('mlTry')}</h3>
      <div class="form tight">
        <label>${t('mlMachine')}<select id="mlM">${machines.map(x => `<option ${x.id === F.machine ? 'selected' : ''}>${x.id}</option>`).join('')}</select></label>
        <label>${t('c_product')}<select id="mlP">${prods.map(p => `<option value="${esc(p.id)}" ${p.id === F.product ? 'selected' : ''}>${esc(p.id)} · ${esc(p.name)} (${esc(p.family)})</option>`).join('')}</select></label>
        <label>${t('c_qty')}<input id="mlQ" type="number" min="1" max="5000" value="${F.qty}"></label>
        <label>${t('f_level')}<select id="mlL">${[1, 2, 3].map(l => `<option value="${l}" ${l === F.level ? 'selected' : ''}>${t('levelN', { n: l })}</option>`).join('')}</select></label>
        <label>${t('mlShift')}<select id="mlS"><option value="AM" ${F.shift === 'AM' ? 'selected' : ''}>${t('shiftAM')}</option><option value="PM" ${F.shift === 'PM' ? 'selected' : ''}>${t('shiftPM')}</option></select></label>
      </div>${pred}</div>
    <div class="card"><h3>${t('mlPlan')}</h3><p class="dim small">${t('mlPlanLead')}</p>
      <table class="cmp"><thead><tr><th></th><th>${t('mlPlanStd')}</th><th>${t('mlPlanML')}</th></tr></thead><tbody>
        <tr><td>${t('k_late')}</td><td>${off.kpi.late}</td><td>${on.kpi.late}</td></tr>
        <tr><td>${t('k_risk')}</td><td>${off.kpi.risk}</td><td>${on.kpi.risk}</td></tr>
        <tr><td>${t('makespan')}</td><td>${esc(fmtT(off.kpi.makespan))}</td><td>${esc(fmtT(on.kpi.makespan))}</td></tr></tbody></table>
      <label class="check" style="margin-top:10px"><input type="checkbox" id="mlUse" ${S.useML ? 'checked' : ''}> ${t('useML')}</label>
      <p class="dim small">${t('mlPlanNote')}</p></div>
  </div>
  <div class="card" style="margin-top:14px"><h3>${t('mlHistory')}</h3><p class="dim small">${t('mlHistoryLead')}</p>
    <div class="row-actions"><button id="mlHist">${ML.history ? t('mlHistShown', { n: ML.history.length }) : t('mlHistLoad')}</button>${ML.history ? `<button id="mlHistDl">⬇ CSV</button>` : ''}</div>
    ${ML.history ? `<div class="tablewrap"><table class="prev"><thead><tr>${Object.keys(ML.history[0]).map(k => `<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>${ML.history.slice(0, 12).map(r => `<tr>${Object.values(r).map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
    <pre class="code">pip install -r requirements-ml.txt
python -m lineplan train        # retrain, writes docs/data/model.json
python -m lineplan schedule --ml</pre></div>`;

  const set = (k, v) => { F[k] = v; VIEWS.ml(); };
  $('#mlM').onchange = e => set('machine', e.target.value);
  $('#mlP').onchange = e => set('product', e.target.value);
  $('#mlQ').onchange = e => set('qty', Math.max(1, Math.min(5000, +e.target.value || 1)));
  $('#mlL').onchange = e => set('level', +e.target.value);
  $('#mlS').onchange = e => set('shift', e.target.value);
  $('#mlUse').onchange = e => { S.useML = e.target.checked; saveScenario('ml'); };
  $('#mlHist').onclick = async () => { if (!ML.history) { try { ML.history = await getJSON('data/history.json'); } catch (e) { return; } } VIEWS.ml(); };
  const dl = $('#mlHistDl');
  if (dl) dl.onclick = () => { const cols = Object.keys(ML.history[0]); download('job_history.csv', Clean.toCSV({ columns: cols, rows: ML.history.map(r => cols.map(c => r[c])) }), 'text/csv'); };
};
