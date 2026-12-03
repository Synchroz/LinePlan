/* Ask box: a free-text question (EN / ID / JA) -> intent from IDs and keywords -> facts picked from the
   current schedule. No language model; anything not recognised returns 'unknown' so the UI shows examples. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Ask = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const DAY = 1440, MAX_ROWS = 8;
  const WORDS = {
    help: [/\bhelp\b/, /\bhow (do|to)\b/, /bantuan/, /\bcara\b/, /bingung/, /(tidak|gak|nggak) (ngerti|mengerti|paham)/, /使い方/, /わから/, /分から/],
    material: [/material/, /\bstock/, /shortage/, /\bbahan/, /\bstok/, /kurang/, /材料/, /在庫/, /欠品/],
    setup: [/\bsetup/, /changeover/, /\bganti\b/, /段取/],
    late: [/\blate\b/, /delay/, /behind/, /\brisk/, /telat/, /terlambat/, /mepet/, /berisiko/, /遅れ/, /遅延/, /間に合/],
    today: [/today/, /right now/, /running/, /hari ini/, /sekarang/, /dikerjakan/, /今日/, /本日/, /作業中/],
  };
  // an ID is found as a whole token; a bare number also matches an order ID ending in it ("1004" -> ORD-1004)
  function findId(text, ids) {
    const up = ' ' + text.toUpperCase().replace(/[^A-Z0-9-]+/g, ' ') + ' ';
    const exact = ids.find(id => up.includes(' ' + id.toUpperCase() + ' '));
    if (exact) return exact;
    const nums = up.match(/\b\d{3,}\b/g) || [];
    return ids.find(id => nums.some(n => id.endsWith('-' + n))) || null;
  }
  function intent(text, ids) {
    const low = text.toLowerCase();
    const order = findId(text, ids.orders);
    if (order) return { intent: 'order', id: order };
    const op = findId(text, ids.operators);
    if (op) return { intent: 'operator', id: op };
    const m = findId(text, ids.machines);
    if (m) return { intent: 'machine', id: m };
    for (const k of Object.keys(WORDS)) if (WORDS[k].some(re => re.test(low))) return { intent: k };
    return { intent: 'unknown' };
  }
  // ctx: { res (Engine.schedule result), data, now (plan minutes) }
  function answer(text, ctx) {
    const { res, data, now } = ctx;
    if (!String(text || '').trim()) return { intent: 'help' };
    const ids = { orders: data.orders.map(o => o.id), operators: data.operators.map(o => o.id), machines: data.machines.map(m => m.id) };
    const q = intent(text, ids), day = String(Math.floor(now / DAY));
    if (q.intent === 'order') {
      const row = res.orders.find(r => r.id === q.id) || null;
      return Object.assign(q, { row, unplaceable: res.kpi.unplaceable.includes(q.id) });
    }
    if (q.intent === 'operator') {
      const today = res.crew.assign[day] || {};
      const machine = Object.keys(today).find(m => today[m] === q.id) || null;
      const op = data.operators.find(o => o.id === q.id);
      return Object.assign(q, { machine, skills: Object.keys(op.skills), off: (op.off_days || []).includes(+day) });
    }
    if (q.intent === 'machine') {
      const own = res.tasks.filter(x => x.machine === q.id);
      const cur = own.find(x => x.start <= now && now < x.end) || null;
      const next = own.filter(x => x.start > now).sort((a, b) => a.start - b.start)[0] || null;
      return Object.assign(q, { cur, next, operator: (res.crew.assign[day] || {})[q.id] || null, util: res.machines.find(m => m.id === q.id).utilization_pct });
    }
    if (q.intent === 'late') {
      const all = res.orders.filter(r => r.status !== 'ok').sort((a, b) => a.slack - b.slack);
      return Object.assign(q, { rows: all.slice(0, MAX_ROWS), total: all.length, late: res.kpi.late, risk: res.kpi.risk });
    }
    if (q.intent === 'today') {
      const all = res.tasks.filter(x => x.machine && Math.floor(x.start / DAY) === +day).sort((a, b) => a.start - b.start);
      return Object.assign(q, { rows: all.slice(0, MAX_ROWS), total: all.length, done: all.filter(x => x.end <= now).length });
    }
    if (q.intent === 'material') {
      const all = res.materials.filter(p => p.first_short_day !== null).sort((a, b) => a.first_short_day - b.first_short_day);
      return Object.assign(q, { rows: all, total: all.length });
    }
    if (q.intent === 'setup') {
      const rows = res.machines.filter(m => m.setup > 0).sort((a, b) => b.setup - a.setup).slice(0, MAX_ROWS);
      return Object.assign(q, { rows, minutes: res.kpi.setup_minutes, changes: res.kpi.family_changes });
    }
    return q;
  }
  return { answer, intent, findId, MAX_ROWS };
});
