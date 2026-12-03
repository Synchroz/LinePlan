'use strict';
// Scan page: station scanning, plan vs actual, lot trace and printable labels. Logic lives in scan.js.
S.scans = store.get('scans', []);
S.station = store.get('station', '');
S.labelDay = null;
S.traceId = '';
let scanMsg = null, cam = null, clearArmed = false;

const baseMs = () => S.base.getTime();
const routes = () => Object.fromEntries(S.res.orders.map(r => [r.id, r.steps]));
function saveScans() { store.set('scans', S.scans); }
function actualOf(id) { const r = R[id]; return r ? Scan.progress(S.scans, id, r.steps.length, baseMs()) : null; }
const scanMode = () => S.scans.length > 0;
const signed = m => (m === 0 ? '±0' : (m > 0 ? '+' : '−') + fmtDur(m));
// end time alone when it is on the start's day, with the date when the step runs overnight or over a weekend
const endFmt = (a, b) => (Math.floor(a / DAY) === Math.floor(b / DAY) ? hhmm(b) : fmtT(b));
const evName = e => t(e.kind === 'start' ? 'evStart' : 'evFinish');
// planned minute of a scan event, so every scan can be compared with the plan it belongs to
function planAt(e) { const s = R[e.code] && R[e.code].steps[e.step]; return s ? (e.kind === 'start' ? s.start : s.end) : null; }

function beep(ok) {
  try {
    const ac = beep.ac || (beep.ac = new (window.AudioContext || window.webkitAudioContext)());
    [0, ok ? null : 0.18].forEach(d => {
      if (d === null) return;
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = ok ? 1250 : 330; g.gain.value = 0.08;
      o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + d); o.stop(ac.currentTime + d + 0.12);
    });
  } catch { /* no audio available */ }
}

function doScan(raw) {
  const res = Scan.applyScan(S.scans, raw, routes(), S.station, Date.now());
  if (res.ok) { S.scans.push(res.event); saveScans(); }
  scanMsg = res;
  beep(res.ok);
  if (S.page === 'scan') VIEWS.scan();
}

function msgHtml() {
  if (!scanMsg) return `<div class="scanmsg idle">${t('scanReady')}</div>`;
  const m = scanMsg;
  if (m.ok) {
    const e = m.event, p = planAt(e), now = Math.round((e.at - baseMs()) / 60000);
    return `<div class="scanmsg ok"><b class="mono">${esc(e.code)}</b> · ${esc(evName(e))} · ${t('stepN', { n: e.step + 1 })} ${esc(groupName(e.group))} ${e.machine ? `<span class="mono">${esc(e.machine)}</span>` : ''}
      <div class="small">${p === null ? '' : t('vsPlan', { p: hhmm(p), d: signed(now - p) })}</div></div>`;
  }
  const txt = m.reason === 'station' ? t('scanWrongStation', { id: esc(m.code), exp: esc(groupName(m.expected)), st: esc(groupName(m.station)) })
    : t('scanErr_' + m.reason, { id: esc(m.code || ''), s: Scan.DOUBLE_READ_MS / 1000 });
  return `<div class="scanmsg err">${txt}</div>`;
}

VIEWS.scan = function () {
  const rt = routes(), now = nowT(), B = baseMs();
  const groups = S.data.groups.map(g => g.id);
  // lots whose next scan belongs at this station, earliest planned first: a worker sees what to expect
  const queue = S.res.orders.map(r => {
    const n = S.scans.filter(e => e.code === r.id).length, nx = Scan.nextEvent(r.steps, n);
    if (!nx || (S.station && nx.group !== S.station)) return null;
    const s = r.steps[nx.step];
    return { id: r.id, nx, plan: nx.kind === 'start' ? s.start : s.end };
  }).filter(Boolean).sort((a, b) => a.plan - b.plan).slice(0, 8);

  const recent = S.scans.slice(-12).reverse();
  const lots = [...new Set(S.scans.map(e => e.code))].filter(id => R[id]);
  const prog = lots.map(id => ({ id, p: actualOf(id) }));
  const running = prog.filter(x => !x.p.done);
  const delays = S.scans.filter(e => e.kind === 'start').map(e => Math.round((e.at - B) / 60000) - planAt(e)).filter(Number.isFinite);
  const avgDelay = delays.length ? Math.round(delays.reduce((a, b) => a + b, 0) / delays.length) : null;
  const dueByNow = S.res.tasks.filter(x => x.end <= now).length;
  const doneSteps = S.scans.filter(e => e.kind === 'finish').length;

  const tr = S.traceId && R[S.traceId] ? S.traceId : '';
  const trace = tr ? (() => {
    const r = R[tr], a = actualOf(tr);
    return `<table><thead><tr><th>${t('route')}</th><th>${t('planCol')}</th><th>${t('actualCol')}</th><th>Δ</th></tr></thead><tbody>${r.steps.map((s, i) => {
      const x = a.steps[i], d = x.end !== null ? x.end - s.end : x.start !== null ? x.start - s.start : null;
      return `<tr><td>${i + 1}. ${esc(groupName(s.group))} ${s.machine ? `<span class="mono">${esc(s.machine)}</span>` : ''}</td>
        <td class="num">${esc(fmtT(s.start))} → ${esc(endFmt(s.start, s.end))}</td>
        <td class="num">${x.start === null ? '<span class="dim">—</span>' : `${esc(fmtT(x.start))} → ${x.end === null ? esc(t('running')) : esc(endFmt(x.start, x.end))}`}</td>
        <td class="num ${d > 15 ? 'worse' : ''}">${d === null ? '' : esc(signed(d))}</td></tr>`;
    }).join('')}</tbody></table>`;
  })() : '';

  const days = workdays(0, lastDay());
  if (S.labelDay === null || (S.labelDay !== 'all' && !days.includes(S.labelDay))) S.labelDay = days.includes(Math.floor(now / DAY)) ? Math.floor(now / DAY) : days[0];
  const labelOrders = S.res.orders.filter(r => S.labelDay === 'all' || Math.floor(r.start / DAY) === S.labelDay).sort((a, b) => a.start - b.start);
  const label = r => { const o = O[r.id]; return `<div class="label"><div class="lhead"><b class="mono">${esc(r.id)}</b>${o.rush ? ' ⚡' : ''}<span>${esc(fmtDay(dueDay(r)))}</span></div>
    ${Scan.code128Svg(r.id, 46, 2)}
    <div>${esc(o.product)} · ${esc(P[o.product].name)}</div><div class="small">${fmtNum(o.qty)} pcs · ${esc(o.customer)}</div>
    <div class="small mono">${r.steps.map(s => esc(s.group)).join(' → ')}</div></div>`; };

  $('#p-scan').innerHTML = `<div class="head"><h2>${t('nav_scan')}</h2></div>
  <p class="lead">${t('scanLead')}</p>
  <div class="grid two even">
    <div class="card"><h3>${t('scanStation')}</h3>
      <div class="form">
        <label>${t('stationIs')}<select id="scStation"><option value="">${t('anyStation')}</option>${groups.map(g => `<option value="${g}" ${g === S.station ? 'selected' : ''}>${esc(groupName(g))}</option>`).join('')}</select></label>
      </div>
      <form id="scForm" class="scanrow"><input id="scIn" class="mono" autocomplete="off" spellcheck="false" placeholder="${esc(t('scanPh'))}" aria-label="${esc(t('scanPh'))}"><button class="primary">${t('scanBtn')}</button>
        <button type="button" id="scCam">📷 ${t('camera')}</button></form>
      <video id="scVideo" playsinline muted hidden></video>
      ${msgHtml()}
      <p class="dim small">${t('scanHow')}</p>
      <h3 style="margin-top:14px">${t('nextHere')} <span class="dim">(${queue.length})</span></h3>
      ${queue.length ? `<div class="queue">${queue.map(q => `<button class="qitem" data-code="${esc(q.id)}"><b class="mono">${esc(q.id)}</b> ${esc(t(q.nx.kind === 'start' ? 'evStart' : 'evFinish'))} · ${esc(groupName(q.nx.group))} ${q.nx.machine ? esc(q.nx.machine) : ''} <span class="dim">${t('planShort', { t: esc(fmtT(q.plan)) })}</span></button>`).join('')}</div><p class="dim small">${t('queueNote')}</p>` : `<p class="dim">${t('queueEmpty')}</p>`}
    </div>
    <div class="grid" style="align-content:start">
      <div class="grid kpis small4">
        ${kpiCard('', lots.length, t('k_lotsScanned'), t('k_lotsSub', { n: running.length }))}
        ${kpiCard('', doneSteps, t('k_stepsDone'), t('k_stepsDoneSub', { n: dueByNow }))}
        ${kpiCard(avgDelay > 15 ? 'late' : '', avgDelay === null ? '—' : signed(avgDelay), t('k_avgDelay'), t('k_avgDelaySub', { n: delays.length }))}
      </div>
      <div class="card tablewrap"><div class="head" style="margin:0 0 6px"><h3 style="margin:0">${t('recentScans')}</h3>
        <div class="row-actions"><button id="scDemo">${t('demoScans')}</button>${S.scans.length ? `<button id="scUndo">${t('undoLast')}</button><button id="scCsv">CSV</button><button id="scClear">${clearArmed ? t('clearConfirm') : t('clearScans')}</button>` : ''}</div></div>
        ${recent.length ? `<table><thead><tr><th>${t('timeCol')}</th><th>${t('c_id')}</th><th>${t('eventCol')}</th><th>Δ ${t('planCol')}</th></tr></thead><tbody>${recent.map(e => {
          const p = planAt(e), a = Math.round((e.at - B) / 60000), d = p === null ? null : a - p;
          return `<tr class="click" data-trace="${esc(e.code)}"><td class="num">${esc(fmtT(a))}</td><td class="mono">${esc(e.code)}</td><td>${esc(evName(e))} · ${esc(groupName(e.group))} ${e.machine ? `<span class="mono">${esc(e.machine)}</span>` : ''}</td><td class="num ${d > 15 ? 'worse' : ''}">${d === null ? '' : esc(signed(d))}</td></tr>`;
        }).join('')}</tbody></table><p class="dim small">${t('scansStored', { n: S.scans.length })}</p>` : `<p class="dim">${t('noScans')}</p>`}
      </div>
    </div>
  </div>
  <div class="card" style="margin-top:14px"><h3>${t('lotTrace')}</h3>
    <div class="form"><label>${t('c_id')}<input id="scTrace" list="scIds" class="mono" value="${esc(tr)}" placeholder="${esc(S.res.orders[0] ? S.res.orders[0].id : '')}"><datalist id="scIds">${S.res.orders.map(r => `<option value="${esc(r.id)}">`).join('')}</datalist></label></div>
    ${trace || `<p class="dim">${t('traceHint')}</p>`}
  </div>
  <div class="card" style="margin-top:14px"><div class="head" style="margin:0 0 6px"><h3 style="margin:0">${t('labels')}</h3><button class="primary" id="scPrint" ${labelOrders.length ? '' : 'disabled'}>🖨 ${t('printLabels', { n: labelOrders.length })}</button></div>
    <p class="dim small">${t('labelsLead')}</p>
    <div class="chips" style="margin-bottom:10px">${days.map(d => `<span class="chip ${d === S.labelDay ? 'sel' : ''}" data-ld="${d}">${esc(fmtDay(d))}</span>`).join('')}<span class="chip ${S.labelDay === 'all' ? 'sel' : ''}" data-ld="all">${t('all')}</span></div>
    <div class="labels">${labelOrders.map(label).join('') || `<p class="dim">${t('noRows')}</p>`}</div>
  </div>`;

  const pg = $('#p-scan'), inp = $('#scIn');
  $('#scStation').onchange = e => { S.station = e.target.value; store.set('station', S.station); scanMsg = null; VIEWS.scan(); };
  // a USB/Bluetooth scanner types the code and presses Enter, so a plain form submit is the whole integration
  $('#scForm').onsubmit = ev => { ev.preventDefault(); const v = inp.value; inp.value = ''; doScan(v); };
  pg.querySelectorAll('[data-code]').forEach(b => b.onclick = () => doScan(b.dataset.code));
  pg.querySelectorAll('[data-trace]').forEach(r => r.onclick = () => { S.traceId = r.dataset.trace; VIEWS.scan(); });
  pg.querySelectorAll('[data-ld]').forEach(c => c.onclick = () => { S.labelDay = c.dataset.ld === 'all' ? 'all' : +c.dataset.ld; VIEWS.scan(); });
  $('#scTrace').onchange = e => { S.traceId = Scan.normCode(e.target.value); VIEWS.scan(); };
  $('#scPrint').onclick = () => printHtml(`<div class="labels">${labelOrders.map(label).join('')}</div>`);
  $('#scDemo').onclick = () => {
    S.scans = Scan.demoScans(S.res.orders, now, B, S.base.getFullYear() * 400 + S.base.getMonth() * 32 + S.base.getDate());
    saveScans(); scanMsg = S.scans.length ? null : { ok: false, reason: 'nothingYet' }; VIEWS.scan();
  };
  const undo = $('#scUndo'); if (undo) undo.onclick = () => { S.scans.pop(); saveScans(); scanMsg = null; VIEWS.scan(); };
  const csv = $('#scCsv'); if (csv) csv.onclick = () => download(`scans_${isoOf(S.base)}.csv`, Scan.toCSV(S.scans, B), 'text/csv');
  const clr = $('#scClear');
  if (clr) clr.onclick = () => { if (!clearArmed) { clearArmed = true; VIEWS.scan(); return; } clearArmed = false; S.scans = []; saveScans(); scanMsg = null; VIEWS.scan(); };
  const camBtn = $('#scCam');
  if (!('BarcodeDetector' in window)) { camBtn.disabled = true; camBtn.title = t('cameraNo'); }
  else camBtn.onclick = () => (cam ? stopCamera() : startCamera());
  if (cam) { const v = $('#scVideo'); v.hidden = false; v.srcObject = cam.stream; v.play().catch(() => {}); camBtn.textContent = '■ ' + t('cameraStop'); }
  // ?sample fills the log once, like the Data prep page, so a shared link opens with something to look at
  if (!S.scans.length && !VIEWS.scan.sampled && new URLSearchParams(location.search).has('sample')) { VIEWS.scan.sampled = true; $('#scDemo').click(); return; }
  if (!matchMedia('(pointer: coarse)').matches) inp.focus();
};

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const det = new BarcodeDetector({ formats: ['code_128', 'qr_code'] });
    cam = { stream, det, timer: null, last: '' };
    VIEWS.scan();
    cam.timer = setInterval(async () => {
      const v = $('#scVideo');
      if (!cam || !v || v.readyState < 2) return;
      try {
        const found = await cam.det.detect(v);
        if (found[0] && found[0].rawValue !== cam.last) { cam.last = found[0].rawValue; doScan(found[0].rawValue); setTimeout(() => { if (cam) cam.last = ''; }, Scan.DOUBLE_READ_MS); }
      } catch { /* frame not ready */ }
    }, 250);
  } catch (e) { scanMsg = { ok: false, reason: 'camera' }; cam = null; VIEWS.scan(); }
}
function stopCamera() { if (!cam) return; clearInterval(cam.timer); cam.stream.getTracks().forEach(x => x.stop()); cam = null; VIEWS.scan(); }
addEventListener('hashchange', () => { if (location.hash !== '#scan') stopCamera(); });
