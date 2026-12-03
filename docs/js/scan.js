/* Shop-floor scanning: one barcode per lot (the order ID); each scan moves the lot to the next event of its
   routing (step 1 start, step 1 finish, step 2 start, ...). Pure functions so they can be tested under Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Scan = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DOUBLE_READ_MS = 3000;  // a trigger held down or a second beep re-reads the same label within this window
  const normCode = s => String(s ?? '').trim().toUpperCase().replace(/\s+/g, '');

  function eventsOf(events, code) { return events.filter(e => e.code === code); }

  // What the next scan of this lot means, or null when every step is finished.
  function nextEvent(steps, n) {
    if (n >= steps.length * 2) return null;
    const i = n >> 1, s = steps[i];
    return { step: i, kind: n % 2 ? 'finish' : 'start', group: s.group, machine: s.machine || null };
  }

  /* routes: {orderId: [{group, machine}]} from the current plan; station: a group id or '' for any.
     Returns {ok: true, event} or {ok: false, reason, ...details}; never changes `events`. */
  function applyScan(events, raw, routes, station, at) {
    const code = normCode(raw);
    if (!code) return { ok: false, reason: 'empty' };
    const steps = routes[code];
    if (!steps) return { ok: false, reason: 'unknown', code };
    const mine = eventsOf(events, code), last = mine[mine.length - 1];
    if (last && at - last.at < DOUBLE_READ_MS) return { ok: false, reason: 'double', code };
    const nx = nextEvent(steps, mine.length);
    if (!nx) return { ok: false, reason: 'done', code };
    if (station && station !== nx.group) return { ok: false, reason: 'station', code, expected: nx.group, station, kind: nx.kind };
    return { ok: true, event: Object.assign({ code, at, station: station || '' }, nx) };
  }

  // Actual start/finish per step from the scan log, in minutes from the plan's base (same clock as the schedule).
  function progress(events, code, nSteps, baseMs) {
    const steps = Array.from({ length: nSteps }, () => ({ start: null, end: null }));
    for (const e of eventsOf(events, code)) {
      if (e.step >= nSteps) continue;
      steps[e.step][e.kind === 'start' ? 'start' : 'end'] = Math.round((e.at - baseMs) / 60000);
    }
    const n = eventsOf(events, code).length;
    return { steps, scans: n, done: n >= nSteps * 2, current: n >= nSteps * 2 ? null : n >> 1, running: n % 2 === 1 };
  }

  // Small seeded generator so demo scans look the same on every reload of the same day.
  function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  /* Plausible scans for everything the plan says should have started by `now`: starts drift a little,
     run times stretch more often than they shrink, and a step never starts before the previous one ended. */
  function demoScans(orders, now, baseMs, seed) {
    const r = rng(seed), out = [];
    for (const o of orders) {
      let ready = -Infinity;
      for (let i = 0; i < o.steps.length; i++) {
        const s = o.steps[i];
        if (s.start > now) break;
        const start = Math.max(ready, s.start + Math.round((r() - 0.35) * 30));
        if (start > now) break;
        const station = s.group;
        out.push({ code: o.id, at: baseMs + start * 60000, step: i, kind: 'start', group: s.group, machine: s.machine || null, station });
        const end = start + Math.round((s.end - s.start) * (0.92 + r() * 0.3));
        if (end > now) break;
        out.push({ code: o.id, at: baseMs + end * 60000, step: i, kind: 'finish', group: s.group, machine: s.machine || null, station });
        ready = end;
      }
    }
    return out.sort((a, b) => a.at - b.at || (a.code < b.code ? -1 : 1));
  }

  // Code 128 (set B) bar/space widths for values 0..106; 106 is the stop pattern.
  const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 ' +
    '122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 ' +
    '212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 ' +
    '113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 ' +
    '431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 ' +
    '241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 ' +
    '131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ');

  function code128Values(text) {
    const vals = [104];  // start code B
    for (const ch of String(text)) {
      const c = ch.charCodeAt(0);
      if (c < 32 || c > 126) throw new Error('Code 128 set B cannot encode ' + JSON.stringify(ch));
      vals.push(c - 32);
    }
    vals.push(vals.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103, 106);
    return vals;
  }

  // Module widths alternating bar, space, bar... with the 10-module quiet zones left to the caller.
  function code128Widths(text) { return code128Values(text).map(v => C128[v]).join('').split('').map(Number); }

  function code128Svg(text, height = 48, module = 2) {
    const w = code128Widths(text), quiet = 10 * module;
    let x = quiet, rects = '';
    w.forEach((n, i) => { if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${n * module}" height="${height}"/>`; x += n * module; });
    return `<svg xmlns="http://www.w3.org/2000/svg" class="barcode" viewBox="0 0 ${x + quiet} ${height}" width="${x + quiet}" height="${height}" role="img" aria-label="${text}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
  }

  function toCSV(events, baseMs) {
    const pad = n => String(n).padStart(2, '0');
    const iso = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
    return 'time,order_id,step,event,work_center,machine,station\n' +
      events.map(e => [iso(e.at), e.code, e.step + 1, e.kind, e.group, e.machine || '', e.station || ''].join(',')).join('\n') + '\n';
  }

  return { applyScan, nextEvent, progress, demoScans, normCode, code128Values, code128Widths, code128Svg, toCSV, C128, DOUBLE_READ_MS };
});
