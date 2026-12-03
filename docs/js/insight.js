/* Analysis behind the Compare, Evaluation, Data check, Crew and Promise views. Pure functions over the
   dataset and schedule results, so they run the same in the browser and under Node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Insight = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const DAY = 1440;
  const median = xs => { const s = xs.slice().sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
  const quantile = (xs, q) => { const s = xs.slice().sort((a, b) => a - b); if (!s.length) return null; const i = (s.length - 1) * q, lo = Math.floor(i); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo); };
  const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

  // Run minutes exactly as the engine computes them, so a reason quotes the numbers the plan used.
  function runMinutes(order, step, machine, pct) {
    const p = (pct || {})[`${order.id}|${machine.id}`] || 100;
    return Math.max(1, Math.ceil(order.qty * step.rate_cmin * p / (machine.speed_pct * 100)));
  }

  /* Program proposal vs the planner's plan, order by order, with the reasons the data supports.
     ctx: {orders: {id: order}, products: {id: product}, machines: {id: machine}, pct} */
  function comparePlans(prog, plan, ctx) {
    const other = Object.fromEntries(plan.orders.map(r => [r.id, r]));
    const rows = [];
    for (const a of prog.orders) {
      const b = other[a.id];
      if (!b) continue;
      const o = ctx.orders[a.id], route = ctx.products[o.product].routing, reasons = [];
      a.steps.forEach((s, k) => {
        const t = b.steps[k];
        if (!s.machine || !t || !t.machine) return;
        if (s.machine !== t.machine) {
          const mine = runMinutes(o, route[k], ctx.machines[s.machine], ctx.pct), theirs = runMinutes(o, route[k], ctx.machines[t.machine], ctx.pct);
          if (mine < theirs) reasons.push({ code: 'faster', step: k, m: s.machine, other: t.machine, d: theirs - mine });
          else if (s.start < t.start) reasons.push({ code: 'freeEarlier', step: k, m: s.machine, other: t.machine, d: t.start - s.start });
          else reasons.push({ code: 'otherMachine', step: k, m: s.machine, other: t.machine });
        }
        if (s.setup < t.setup) reasons.push({ code: 'setup', step: k, m: s.machine, d: t.setup - s.setup });
      });
      const dEnd = a.end - b.end;
      if (!reasons.length && dEnd < 0) reasons.push({ code: 'queue', d: -dEnd });
      if (dEnd > 0) reasons.push({ code: a.status === 'ok' ? 'laterStillOk' : 'laterTradeoff', d: dEnd, slack: a.slack });
      rows.push({ id: a.id, dEnd, prog: { end: a.end, status: a.status }, plan: { end: b.end, status: b.status }, reasons,
        machinesChanged: a.steps.filter((s, k) => s.machine && b.steps[k] && s.machine !== b.steps[k].machine).length });
    }
    rows.sort((x, y) => Math.abs(y.dEnd) - Math.abs(x.dEnd) || (x.id < y.id ? -1 : 1));
    const k = r => r.kpi;
    return {
      rows,
      earlier: rows.filter(r => r.dEnd < 0).length, later: rows.filter(r => r.dEnd > 0).length, same: rows.filter(r => r.dEnd === 0).length,
      kpi: ['late', 'risk', 'setup_minutes', 'family_changes', 'makespan'].map(key => ({ key, prog: k(prog)[key], plan: k(plan)[key] })),
    };
  }

  /* Day-by-day accuracy on held-out history: standard time (what a planner assumes) vs the model vs actual.
     `predict(row)` returns the model's actual/standard ratio. */
  function dailyEval(history, predict, fromDay) {
    const byDay = new Map();
    for (const r of history) {
      if (r.day < fromDay) continue;
      const ml = r.planned_min * predict(r);
      if (!byDay.has(r.day)) byDay.set(r.day, { day: r.day, jobs: 0, actual: 0, std: 0, ml: 0, stdAbs: 0, mlAbs: 0, machines: {} });
      const d = byDay.get(r.day);
      const m = d.machines[r.machine] || (d.machines[r.machine] = { jobs: 0, actual: 0, std: 0, ml: 0 });
      for (const x of [d, m]) { x.jobs++; x.actual += r.actual_min; x.std += r.planned_min; x.ml += ml; }
      d.stdAbs += Math.abs(r.planned_min - r.actual_min); d.mlAbs += Math.abs(ml - r.actual_min);
    }
    const days = [...byDay.values()].sort((a, b) => b.day - a.day).map(d => Object.assign(d, {
      ml: round(d.ml, 1), mlAbs: round(d.mlAbs, 1),
      stdErrPct: round(d.stdAbs * 100 / d.actual, 1), mlErrPct: round(d.mlAbs * 100 / d.actual, 1),
      machines: Object.fromEntries(Object.entries(d.machines).sort().map(([k, v]) => [k, Object.assign(v, { ml: round(v.ml, 1) })])),
    }));
    const tot = days.reduce((s, d) => ({ actual: s.actual + d.actual, stdAbs: s.stdAbs + d.stdAbs, mlAbs: s.mlAbs + d.mlAbs }), { actual: 0, stdAbs: 0, mlAbs: 0 });
    return { days, stdErrPct: tot.actual ? round(tot.stdAbs * 100 / tot.actual, 1) : null, mlErrPct: tot.actual ? round(tot.mlAbs * 100 / tot.actual, 1) : null,
      mlBetterDays: days.filter(d => d.mlErrPct < d.stdErrPct).length };
  }

  /* Curing time per family learned from recent lots. The planning value is the q-quantile of actual/standard,
     so roughly that share of lots is off the rack within the planned time. Backtest: values learned before the
     last `holdout` workdays, scored on those days. */
  const CURE = { recent: 30, holdout: 10, q: 0.8, minLots: 8 };
  function learnCuring(rows, opt = {}) {
    const o = Object.assign({}, CURE, opt);
    const fit = (data, now) => {
      const fams = {};
      for (const r of data) (fams[r.family] = fams[r.family] || []).push(r);
      const out = {};
      for (const [f, rs] of Object.entries(fams)) {
        const recent = rs.filter(r => r.day >= now - o.recent);
        const use = recent.length >= o.minLots ? recent : rs;
        const ratios = use.map(r => r.actual_min / r.standard_min);
        out[f] = { lots: rs.length, recentLots: recent.length, basis: use === recent ? 'recent' : 'all',
          ratio: round(quantile(ratios, o.q)), median: round(median(ratios)), allMedian: round(median(rs.map(r => r.actual_min / r.standard_min))) };
      }
      return out;
    };
    const families = fit(rows, 0);
    const past = fit(rows.filter(r => r.day < -o.holdout), -o.holdout), test = rows.filter(r => r.day >= -o.holdout);
    const within = (r, ratio) => r.actual_min <= r.standard_min * ratio;
    const backtest = {
      lots: test.length,
      stdWithin: test.filter(r => within(r, 1)).length,
      learnedWithin: test.filter(r => within(r, past[r.family] ? past[r.family].ratio : 1)).length,
      stdMae: round(test.reduce((s, r) => s + Math.abs(r.actual_min - r.standard_min), 0) / Math.max(1, test.length), 1),
      learnedMae: round(test.reduce((s, r) => s + Math.abs(r.actual_min - r.standard_min * (past[r.family] ? past[r.family].median : 1)), 0) / Math.max(1, test.length), 1),
    };
    return { families, backtest, opts: o };
  }

  // Dataset copy whose curing steps use the learned minutes (rounded to 5 min like a rack timer).
  function withCuring(data, learned) {
    return Object.assign({}, data, { products: data.products.map(p => {
      const f = learned.families[p.family];
      if (!f || !p.routing.some(s => s.wait_min)) return p;
      return Object.assign({}, p, { routing: p.routing.map(s => (s.wait_min ? Object.assign({}, s, { wait_min: Math.max(5, Math.round(s.wait_min * f.ratio / 5) * 5) }) : s)) });
    }) });
  }

  /* Earliest promise date for a new order. `normal` queues it behind existing orders (nobody else moves);
     `rush` puts it first and lists who it pushes into risk or late. Material: if the order would take a material
     below zero, the date waits for stock (delivery or reorder lead time). */
  function promise(schedule, data, settings, base, pct, req) {
    const order = { id: 'ATP-NEW', customer: req.customer || '-', product: req.product, qty: req.qty, due_workday: 60, rush: false };
    const before = schedule(data, settings, base, pct);
    const run = rush => {
      const res = schedule(Object.assign({}, data, { orders: data.orders.concat([Object.assign({}, order, { rush, due_workday: rush ? 0 : 60 })]) }), settings, base, pct);
      const row = res.orders.find(r => r.id === order.id);
      if (!row) return { placeable: false };
      const was = Object.fromEntries(before.orders.map(r => [r.id, r.status]));
      const hurt = res.orders.filter(r => r.id !== order.id && was[r.id] === 'ok' && r.status !== 'ok').map(r => ({ id: r.id, status: r.status }));
      const product = data.products.find(p => p.id === req.product);
      const short = [];
      for (const line of product.bom || []) {
        const mat = data.materials.find(m => m.id === line.material), proj = res.materials.find(p => p.material === line.material);
        if (!mat || !proj) continue;
        const neg = proj.stock_milli.findIndex(v => v < 0);
        const was = before.materials.find(p => p.material === line.material);
        if (neg < 0 || (was && was.stock_milli[neg] < 0)) continue;  // only shortages this order causes
        // first day the projection is back above zero thanks to a delivery, else order now and wait the lead time
        const back = proj.stock_milli.findIndex((v, i) => i > neg && v >= 0);
        short.push({ material: mat.id, need: req.qty * line.per_unit_milli / 1000, unit: mat.unit, readyDay: back >= 0 ? back : mat.lead_days, viaDelivery: back >= 0 });
      }
      const span = row.end - row.start;
      const matDay = short.length ? Math.max(...short.map(s => s.readyDay)) : null;
      const capEnd = row.end, matEnd = matDay === null ? null : matDay * DAY + settings_start(data, settings) + span;
      return { placeable: true, start: row.start, capacityEnd: capEnd, materialEnd: matEnd, end: Math.max(capEnd, matEnd || 0), short, hurt };
    };
    return { normal: run(false), rush: run(true) };
  }
  const settings_start = (data, settings) => Object.assign({}, data.settings, settings).start_minute;

  /* Checks on the order book and master data that would make the plan wrong without anyone noticing.
     minFinish(order) returns the earliest possible finish (minutes) if the order started now on free machines. */
  function dataChecks(data, res, minFinish) {
    const out = [], products = Object.fromEntries(data.products.map(p => [p.id, p]));
    const mats = new Set(data.materials.map(m => m.id));
    const ids = new Map();
    for (const o of data.orders) ids.set(o.id, (ids.get(o.id) || 0) + 1);
    for (const [id, n] of ids) if (n > 1) out.push({ sev: 'error', code: 'dupId', id, n });
    const rows = Object.fromEntries(res.orders.map(r => [r.id, r]));
    const seen = [];
    for (const o of data.orders) {
      const p = products[o.product];
      if (!p) { out.push({ sev: 'error', code: 'unknownProduct', id: o.id, product: o.product }); continue; }
      if (!(o.qty > 0)) out.push({ sev: 'error', code: 'badQty', id: o.id, qty: o.qty });
      const r = rows[o.id];
      if (r) {
        const fastest = minFinish(o);
        if (fastest > r.due_t) out.push({ sev: 'error', code: 'dueTooSoon', id: o.id, due: r.due_t, fastest });
      }
      const twin = seen.find(x => x.customer === o.customer && x.product === o.product && x.qty === o.qty &&
        Math.abs((x.due_workday ?? x.due_day) - (o.due_workday ?? o.due_day)) <= 2);
      if (twin) out.push({ sev: 'warn', code: 'duplicate', id: o.id, twin: twin.id });
      seen.push(o);
      for (const line of p.bom || []) if (!mats.has(line.material)) out.push({ sev: 'error', code: 'unknownMaterial', id: o.id, material: line.material });
    }
    const qty = data.orders.map(o => o.qty).filter(q => q > 0), q1 = quantile(qty, 0.25), q3 = quantile(qty, 0.75);
    for (const o of data.orders) if (o.qty > q3 + 3 * (q3 - q1)) out.push({ sev: 'warn', code: 'bigQty', id: o.id, qty: o.qty, fence: Math.round(q3 + 3 * (q3 - q1)) });
    for (const m of data.machines) if (!data.operators.some(op => op.skills[m.id])) out.push({ sev: 'warn', code: 'noOperator', id: m.id });
    for (const p of data.products) if (!(p.bom || []).length) out.push({ sev: 'warn', code: 'noBom', id: p.id });
    const rank = { error: 0, warn: 1 };
    return out.sort((a, b) => rank[a.sev] - rank[b.sev] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  // Compact record of one plan for the change log; times are absolute minutes so different days compare.
  function snapshot(res, baseAbsMin, reason, at) {
    return { at, reason, kpi: { late: res.kpi.late, risk: res.kpi.risk, setup: res.kpi.setup_minutes, makespan: res.kpi.makespan + baseAbsMin },
      orders: Object.fromEntries(res.orders.map(r => [r.id, [r.start + baseAbsMin, r.end + baseAbsMin, r.status, r.steps.map(s => s.machine || '').join(',')]])) };
  }

  function planDiff(prev, cur, minShift = 60) {
    const added = [], removed = [], earlier = [], later = [], machine = [], status = [];
    for (const id of Object.keys(cur.orders)) {
      const a = prev.orders[id], b = cur.orders[id];
      if (!a) { added.push(id); continue; }
      const d = b[1] - a[1];
      if (d <= -minShift) earlier.push({ id, d }); else if (d >= minShift) later.push({ id, d });
      if (a[3] !== b[3]) machine.push({ id, from: a[3], to: b[3] });
      if (a[2] !== b[2]) status.push({ id, from: a[2], to: b[2] });
    }
    for (const id of Object.keys(prev.orders)) if (!cur.orders[id]) removed.push(id);
    const by = (x, y) => Math.abs(y.d) - Math.abs(x.d);
    return { added, removed, earlier: earlier.sort(by), later: later.sort(by), machine, status,
      kpi: Object.fromEntries(Object.keys(cur.kpi).map(k => [k, cur.kpi[k] - prev.kpi[k]])) };
  }

  /* Who has run these product families on this machine before, and how fast relative to standard time.
     Ranked by the average ratio over the matching jobs (lower is quicker); needs `minJobs` to rank at all. */
  function operatorHistory(history, machine, families, minJobs = 3) {
    const stats = {};
    for (const r of history) {
      if (r.machine !== machine) continue;
      const s = stats[r.operator] || (stats[r.operator] = { operator: r.operator, jobs: 0, sum: 0, famJobs: 0, famSum: 0 });
      s.jobs++; s.sum += r.actual_min / r.planned_min;
      if (families.includes(r.family)) { s.famJobs++; s.famSum += r.actual_min / r.planned_min; }
    }
    return Object.values(stats).map(s => ({ operator: s.operator, jobs: s.jobs, famJobs: s.famJobs,
      ratio: round(s.sum / s.jobs), famRatio: s.famJobs ? round(s.famSum / s.famJobs) : null }))
      .filter(s => s.famJobs >= minJobs || s.jobs >= minJobs)
      .sort((a, b) => (a.famJobs >= minJobs ? a.famRatio : a.ratio + 1) - (b.famJobs >= minJobs ? b.famRatio : b.ratio + 1) || (a.operator < b.operator ? -1 : 1));
  }

  /* One person per machine for a day: machines with the fewest candidates choose first, each takes the quickest
     free person from history; machines with no history fall back to whoever the skill plan had. */
  function suggestCrew(history, operators, day, jobsByMachine, current) {
    const free = new Set(operators.filter(o => !(o.off_days || []).includes(day)).map(o => o.id));
    const skilled = m => operators.filter(o => o.skills[m] && free.has(o.id)).map(o => o.id);
    const machines = Object.keys(jobsByMachine).filter(m => jobsByMachine[m].length).sort((a, b) => skilled(a).length - skilled(b).length || (a < b ? -1 : 1));
    const out = {}, taken = new Set();
    for (const m of machines) {
      const fams = [...new Set(jobsByMachine[m])];
      const ranked = operatorHistory(history, m, fams).filter(s => skilled(m).includes(s.operator) && !taken.has(s.operator));
      const pick = ranked[0] || null;
      const cur = current[m] || null;
      const curStat = cur ? operatorHistory(history, m, fams, 1).find(s => s.operator === cur) || null : null;
      if (pick) taken.add(pick.operator); else if (cur && !taken.has(cur)) taken.add(cur);
      out[m] = { families: fams, suggested: pick, current: cur, currentStat: curStat };
    }
    return out;
  }

  return { comparePlans, dailyEval, learnCuring, withCuring, promise, dataChecks, snapshot, planDiff, operatorHistory, suggestCrew, runMinutes, median, quantile, CURE };
});
