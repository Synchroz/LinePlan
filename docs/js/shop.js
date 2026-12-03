'use strict';
// Daily evaluation, floor map, printable work report and crew suggestions from job history.
S.evalDay = null;
S.crewDay = null;
const MAP = { edit: false, drag: null };

// History `day` counts workdays before the plan start; walk back over the shift calendar's weekdays.
function workdayBack(n) {
  const wd = S.res.settings.workdays, d = new Date(S.base);
  let left = -n;
  while (left > 0) { d.setDate(d.getDate() - 1); if (wd.includes((d.getDay() + 6) % 7)) left--; }
  return d;
}
const fmtDate = d => d.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
function printHtml(html) { $('#printArea').innerHTML = html; window.print(); }
const hours = m => fmtNum(m / 60, 1) + ' h';

// ---------- evaluation ----------
VIEWS.evaluation = function () {
  const pg = $('#p-evaluation');
  if (!S.model) { pg.innerHTML = `<div class="head"><h2>${t('nav_evaluation')}</h2></div><p class="dim">${t('loadFail')}</p>`; return; }
  if (!S.history) {
    pg.innerHTML = `<div class="head"><h2>${t('nav_evaluation')}</h2></div><p class="dim">${t('loading')}</p>`;
    getHistory().then(() => S.page === 'evaluation' && VIEWS.evaluation()).catch(() => { pg.innerHTML += `<p class="dim">${t('loadFail')}</p>`; });
    return;
  }
  const from = S.model.test_from_day ?? -20;
  const ev = Insight.dailyEval(S.history, r => Engine.predictRatio(S.model, r), from);
  if (S.evalDay === null || !ev.days.some(d => d.day === S.evalDay)) S.evalDay = ev.days.length ? ev.days[0].day : null;
  const sel = ev.days.find(d => d.day === S.evalDay);
  const err = (est, act) => (act ? Math.round(Math.abs(est - act) * 1000 / act) / 10 : 0);
  // today from the scan log: working minutes between scanned start and finish vs the planned step
  const today = Math.floor(nowT() / DAY);
  const done = S.scans.filter(e => e.kind === 'finish' && Math.floor((e.at - baseMs()) / 6e4 / DAY) === today).map(e => {
    const st = S.scans.find(x => x.code === e.code && x.step === e.step && x.kind === 'start');
    const r = R[e.code], s = r && r.steps[e.step];
    if (!st || !s || !s.machine) return null;
    const a = Math.round((st.at - baseMs()) / 6e4), b = Math.round((e.at - baseMs()) / 6e4);
    return { machine: s.machine, actual: plant.available_between(a, b), plan: plant.available_between(s.start, s.end) };
  }).filter(Boolean);
  const tp = done.reduce((x, y) => x + y.plan, 0), ta = done.reduce((x, y) => x + y.actual, 0);

  pg.innerHTML = `<div class="head"><h2>${t('nav_evaluation')}</h2></div><p class="lead">${t('evLead', { n: -from })}</p>
  <div class="grid kpis">
    ${kpiCard('', ev.stdErrPct + '%', t('evStdErr'), t('evStdErrSub'))}
    ${kpiCard('ok', ev.mlErrPct + '%', t('evMlErr'), t('evMlErrSub'))}
    ${kpiCard('', `${ev.mlBetterDays}/${ev.days.length}`, t('evBetterDays'), t('evBetterDaysSub'))}
    ${kpiCard('', done.length ? `${err(tp, ta)}%` : '—', t('evToday'), done.length ? t('evTodaySub', { n: done.length, p: hours(tp), a: hours(ta) }) : t('evTodayNone'))}
  </div>
  <div class="grid two even">
    <div class="card tablewrap"><h3>${t('evDays')}</h3><table><thead><tr><th>${t('day')}</th><th>${t('evJobs')}</th><th>${t('actualCol')}</th><th>${t('evStd')}</th><th>${t('evMl')}</th></tr></thead><tbody>
      ${ev.days.map(d => `<tr class="click ${d.day === S.evalDay ? 'selrow' : ''}" data-ed="${d.day}"><td>${esc(fmtDate(workdayBack(d.day)))}</td><td class="num">${d.jobs}</td><td class="num">${hours(d.actual)}</td>
        <td class="num ${d.stdErrPct > d.mlErrPct ? 'worse' : ''}">${hours(d.std)} <span class="dim">${d.stdErrPct}%</span></td><td class="num ${d.mlErrPct < d.stdErrPct ? 'better' : ''}">${hours(d.ml)} <span class="dim">${d.mlErrPct}%</span></td></tr>`).join('')}
    </tbody></table><p class="dim small">${t('evNote')}</p></div>
    <div class="card tablewrap"><h3>${sel ? t('evMachines', { d: esc(fmtDate(workdayBack(sel.day))) }) : ''}</h3>
      ${sel ? `<table><thead><tr><th>${t('machine')}</th><th>${t('evJobs')}</th><th>${t('actualCol')}</th><th>${t('evStd')}</th><th>${t('evMl')}</th></tr></thead><tbody>
      ${Object.entries(sel.machines).map(([m, x]) => `<tr><td class="mono">${esc(m)}</td><td class="num">${x.jobs}</td><td class="num">${hours(x.actual)}</td><td class="num">${hours(x.std)} <span class="dim">${err(x.std, x.actual)}%</span></td><td class="num">${hours(x.ml)} <span class="dim">${err(x.ml, x.actual)}%</span></td></tr>`).join('')}
      </tbody></table>` : ''}
      ${done.length ? `<h3 style="margin-top:14px">${t('evTodayTitle')}</h3><p class="dim small">${t('evTodayNote')}</p>` : `<p class="dim small" style="margin-top:14px">${t('evTodayHint')}</p>`}</div>
  </div>`;
  pg.querySelectorAll('[data-ed]').forEach(e => e.onclick = () => { S.evalDay = +e.dataset.ed; VIEWS.evaluation(); });
};

// ---------- floor map ----------
function layout() { return store.get('layout', null) || S.data.layout; }
function machineState(m, now) {
  const day = Math.floor(now / DAY);
  if ((S.res.settings.machine_down[m] || []).includes(day)) return { state: 'down' };
  if (!plant.isWorkday(day)) return { state: 'closed' };
  let cur = null;
  if (scanMode()) {
    const open = {};
    for (const e of S.scans) if (e.machine === m) { if (e.kind === 'start') open[e.code + '|' + e.step] = e; else delete open[e.code + '|' + e.step]; }
    const e = Object.values(open).pop();
    if (e) cur = { order: e.code, since: Math.round((e.at - baseMs()) / 6e4), scanned: true };
  } else {
    const x = S.res.tasks.find(k => k.machine === m && k.segments.some(([a, b]) => a <= now && now < b));
    if (x) cur = { order: x.order, until: x.end, setup: now < x.start + x.setup };
  }
  const next = S.res.tasks.filter(k => k.machine === m && k.start > now && (!cur || k.order !== cur.order)).sort((a, b) => a.start - b.start)[0];
  const crew = S.res.crew.assign[String(day)] || {};
  return { state: cur ? (cur.setup ? 'setup' : 'run') : 'idle', cur, next, who: crew[m], gap: m in crew && !crew[m] };
}
VIEWS.map = function () {
  const L = layout(), now = nowT(), pg = $('#p-map');
  const curing = S.res.tasks.filter(k => !k.machine && k.start <= now && now < k.end);
  let svg = `<svg class="floormap" viewBox="0 0 ${L.width} ${L.height}" width="100%" role="img" aria-label="${esc(t('nav_map'))}">
    <defs><pattern id="mapdown" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="var(--late-soft)"/><line x1="0" y1="0" x2="0" y2="8" stroke="var(--late)" stroke-width="2"/></pattern></defs>
    <rect x="1" y="1" width="${L.width - 2}" height="${L.height - 2}" rx="10" class="plant"/>`;
  for (const z of L.zones) {
    svg += `<rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="8" class="zone"/><text x="${z.x + 10}" y="${z.y + 20}" class="zlbl">${esc(groupName(z.group))}</text>`;
    if (G[z.group] && G[z.group].kind === 'wait') svg += `<text x="${z.x + z.w / 2}" y="${z.y + z.h / 2}" text-anchor="middle" class="rack">${t('mapCuring', { n: curing.length })}</text>
      ${curing.slice(0, 8).map((k, i) => `<text x="${z.x + z.w / 2}" y="${z.y + z.h / 2 + 22 + i * 16}" text-anchor="middle" class="mono small">${esc(k.order)} → ${hhmm(k.end)}</text>`).join('')}`;
  }
  for (const [m, p] of Object.entries(L.machines)) {
    if (!S.data.machines.some(x => x.id === m)) continue;
    const s = machineState(m, now);
    const line2 = s.state === 'run' ? `▶ ${s.cur.order}` : s.state === 'setup' ? `⚙ ${s.cur.order}` : t('mapState_' + s.state);
    // time only for today, with the date when it falls on another day
    const at = x => (Math.floor(x / DAY) === Math.floor(now / DAY) ? hhmm(x) : fmtT(x));
    const line3 = s.cur && s.cur.until ? t('until', { t: at(s.cur.until) }) : s.cur && s.cur.scanned ? t('since', { t: at(s.cur.since) }) : s.next ? t('mapNext', { o: s.next.order, t: at(s.next.start) }) : '';
    svg += `<g class="mach ${s.state}${MAP.edit ? ' edit' : ''}" data-m="${esc(m)}" transform="translate(${p.x},${p.y})">
      <rect width="${p.w}" height="${p.h}" rx="8" ${s.state === 'down' ? 'fill="url(#mapdown)"' : ''}/>
      <text x="8" y="18" class="mid">${esc(m)}</text>${s.gap ? `<text x="${p.w - 8}" y="18" text-anchor="end" class="gap">⚠</text>` : s.who ? `<text x="${p.w - 8}" y="18" text-anchor="end" class="who">${esc(s.who)}</text>` : ''}
      <text x="8" y="40" class="l2">${esc(line2)}</text><text x="8" y="58" class="l3">${esc(line3)}</text></g>`;
  }
  svg += '</svg>';
  const states = ['run', 'setup', 'idle', 'down'];
  pg.innerHTML = `<div class="head"><h2>${t('nav_map')}</h2>
    <button id="mapEdit" class="${MAP.edit ? 'primary' : ''}">${MAP.edit ? t('mapDone') : t('mapEdit')}</button>
    ${store.get('layout', null) ? `<button id="mapReset">${t('mapReset')}</button>` : ''}<button id="mapJson">⬇ JSON</button></div>
  <p class="lead">${t(scanMode() ? 'mapLeadScan' : 'mapLead')}</p>
  <div class="legend" style="margin-bottom:8px">${states.map(s => `<span><i class="lg-${s}"></i>${t('mapState_' + s)}</span>`).join('')}<span>⚠ ${t('mapGap')}</span></div>
  <div class="card mapwrap">${svg}</div>${MAP.edit ? `<p class="dim small">${t('mapEditHint')}</p>` : ''}`;
  $('#mapEdit').onclick = () => { MAP.edit = !MAP.edit; VIEWS.map(); };
  const rs = $('#mapReset'); if (rs) rs.onclick = () => { store.set('layout', null); VIEWS.map(); };
  $('#mapJson').onclick = () => download('layout.json', JSON.stringify(layout(), null, 1), 'application/json');
  const sv = pg.querySelector('svg');
  pg.querySelectorAll('g.mach').forEach(g => {
    const m = g.dataset.m;
    if (!MAP.edit) { g.onclick = () => { S.boardDay = null; location.hash = 'board'; }; return; }
    g.onpointerdown = ev => {
      const pt = sv.createSVGPoint(), toSvg = e => { pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(sv.getScreenCTM().inverse()); };
      const L2 = JSON.parse(JSON.stringify(layout())), p = L2.machines[m], s0 = toSvg(ev), x0 = p.x, y0 = p.y;
      MAP.drag = true; g.setPointerCapture(ev.pointerId);
      g.onpointermove = e => { const q = toSvg(e); p.x = Math.round((x0 + q.x - s0.x) / 5) * 5; p.y = Math.round((y0 + q.y - s0.y) / 5) * 5; g.setAttribute('transform', `translate(${p.x},${p.y})`); };
      g.onpointerup = () => { MAP.drag = null; g.onpointermove = null; store.set('layout', L2); VIEWS.map(); };
    };
  });
};
setInterval(() => { if (S.res && S.page === 'map' && !MAP.drag) VIEWS.map(); }, 60000);

// ---------- job board: printable work report ----------
const boardView = VIEWS.board;
VIEWS.board = function () {
  boardView();
  const head = $('#p-board .head');
  const btn = document.createElement('button');
  btn.textContent = '🖨 ' + t('reportBtn');
  head.appendChild(btn);
  btn.onclick = () => printHtml(workReport(S.boardDay));
};
function workReport(d) {
  const crew = S.res.crew.assign[String(d)] || {};
  const blank = '<td></td>'.repeat(5);
  return S.data.machines.map(mc => {
    const jobs = S.res.tasks.filter(x => x.machine === mc.id && x.segments.some(([a]) => Math.floor(a / DAY) === d));
    if (!jobs.length) return '';
    return `<section class="report"><div class="rhead"><b>${t('reportTitle')}</b><span>${esc(fmtDay(d))}</span><span class="mono">${esc(mc.id)} · ${esc(groupName(mc.group))}</span><span>${t('operator')}: ${esc(crew[mc.id] || '________')}</span></div>
      <table><thead><tr><th>#</th><th>${t('c_id')}</th><th>${t('c_product')}</th><th>${t('c_qty')}</th><th>${t('planCol')}</th><th>${t('reportStart')}</th><th>${t('reportEnd')}</th><th>${t('reportGood')}</th><th>${t('reportScrap')}</th><th>${t('reportNote')}</th></tr></thead><tbody>
      ${jobs.map((x, i) => { const o = O[x.order], seg = x.segments.filter(([a]) => Math.floor(a / DAY) === d);
        return `<tr><td>${i + 1}</td><td class="mono">${esc(x.order)}</td><td>${esc(o.product)} ${esc(P[o.product].name)}</td><td class="num">${fmtNum(o.qty)}</td><td class="num">${hhmm(seg[0][0])}–${hhmm(seg[seg.length - 1][1])}${x.setup ? ` (${t('setupShort', { d: fmtDur(x.setup) })})` : ''}</td>${blank}</tr>`; }).join('')}
      </tbody></table><div class="sign">${t('reportSign')}</div></section>`;
  }).join('');
}

// ---------- crew: suggestion from job history ----------
const crewView = VIEWS.crew;
VIEWS.crew = function () {
  crewView();
  const card = document.createElement('div');
  card.className = 'card'; card.style.marginTop = '14px';
  $('#p-crew').appendChild(card);
  if (!S.history) {
    card.innerHTML = `<h3>${t('sugTitle')}</h3><p class="dim">${t('loading')}</p>`;
    getHistory().then(() => S.page === 'crew' && VIEWS.crew()).catch(() => { card.innerHTML += `<p class="dim">${t('loadFail')}</p>`; });
    return;
  }
  const days = Object.keys(S.res.crew.assign).map(Number).sort((a, b) => a - b);
  if (S.crewDay === null || !days.includes(S.crewDay)) S.crewDay = days[0];
  const d = S.crewDay, jobs = {};
  for (const x of S.res.tasks) if (x.machine && x.segments.some(([a]) => Math.floor(a / DAY) === d)) (jobs[x.machine] = jobs[x.machine] || []).push(P[O[x.order].product].family);
  const sug = Insight.suggestCrew(S.history, S.data.operators, d, jobs, S.res.crew.assign[String(d)] || {});
  const stat = s => (s ? `${s.famJobs >= 3 ? s.famRatio.toFixed(2) : s.ratio.toFixed(2)}× <span class="dim small">${t('sugJobs', { n: s.famJobs >= 3 ? s.famJobs : s.jobs, f: s.famJobs >= 3 ? t('sugTheseFam') : t('sugAnyFam') })}</span>` : '<span class="dim">—</span>');
  card.innerHTML = `<h3>${t('sugTitle')}</h3><p class="lead" style="margin:0 0 10px">${t('sugLead')}</p>
    <div class="chips" style="margin-bottom:10px">${days.map(x => `<span class="chip ${x === d ? 'sel' : ''}" data-cd="${x}">${esc(fmtDay(x))}</span>`).join('')}</div>
    <div class="tablewrap"><table><thead><tr><th>${t('machine')}</th><th>${t('sugFamilies')}</th><th>${t('sugCurrent')}</th><th>${t('sugSuggested')}</th></tr></thead><tbody>
    ${Object.entries(sug).map(([m, s]) => `<tr><td class="mono">${esc(m)}</td><td>${s.families.map(esc).join(', ')}</td>
      <td>${s.current ? `<span class="mono">${esc(s.current)}</span> ${stat(s.currentStat)}` : `<span class="pill late">${t('gap')}</span>`}</td>
      <td>${s.suggested ? `<span class="mono">${esc(s.suggested.operator)}</span> ${stat(s.suggested)}${s.suggested.operator === s.current ? ` <span class="dim small">${t('sugSame')}</span>` : ''}` : `<span class="dim">${t('sugNone')}</span>`}</td></tr>`).join('')}
    </tbody></table></div><p class="dim small">${t('sugNote')}</p>`;
  card.querySelectorAll('[data-cd]').forEach(e => e.onclick = () => { S.crewDay = +e.dataset.cd; VIEWS.crew(); });
};
