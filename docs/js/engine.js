// JavaScript port of lineplan/engine.py and the scoring half of lineplan/ml.py.
// tests/test_engine.py checks both languages give identical output.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const DAY = 1440;
  const ceilDiv = (a, b) => Math.ceil(a / b);
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const cmpKey = (a, b) => { for (let i = 0; i < a.length; i++) { const c = cmp(a[i], b[i]); if (c) return c; } return 0; };
  const orderKey = o => [o.rush ? 0 : 1, o.due_day, o.id];

  function weekdayOf(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0, like Python
  }

  class Calendar {
    constructor(baseWeekday, shifts, workdays, holidays = [], offDays = []) {
      this.baseWeekday = baseWeekday;
      this.shifts = shifts;
      this.workdays = new Set(workdays);
      this.closed = new Set([...holidays, ...offDays]);
    }
    isWorkday(day) { return this.workdays.has((this.baseWeekday + day) % 7) && !this.closed.has(day); }
    windows(day) { return this.isWorkday(day) ? this.shifts.map(([a, b]) => [day * DAY + a, day * DAY + b]) : []; }
    allocate(t, minutes) {
      const segs = [];
      let day = Math.floor(t / DAY);
      const limit = day + 730;
      while (minutes > 0) {
        for (const [a, b] of this.windows(day)) {
          if (b <= t) continue;
          const s = Math.max(a, t), take = Math.min(b - s, minutes);
          segs.push([s, s + take]);
          minutes -= take; t = s + take;
          if (minutes === 0) break;
        }
        day += 1;
        if (day > limit) throw new Error('no working time within two years; check the calendar');
      }
      return segs;
    }
    nthWorkday(n) { for (let day = 0, seen = -1; ; day++) if (this.isWorkday(day) && ++seen === n) return day; }
    availableBetween(a, b) {
      let total = 0;
      for (let day = Math.floor(a / DAY); day <= Math.floor((b - 1) / DAY); day++)
        for (const [wa, wb] of this.windows(day)) total += Math.max(0, Math.min(wb, b) - Math.max(wa, a));
      return total;
    }
  }

  function schedule(data, settings = {}, baseDate = '2026-01-05', durationPct = null) {
    const cfg = Object.assign({}, data.settings, settings || {});
    durationPct = durationPct || {};
    const baseWd = weekdayOf(baseDate);
    const products = Object.fromEntries(data.products.map(p => [p.id, p]));
    const groups = Object.fromEntries(data.groups.map(g => [g.id, g]));
    const machines = data.machines;
    const mach = Object.fromEntries(machines.map(m => [m.id, m]));
    const down = cfg.machine_down || {};
    const cals = {};
    for (const m of machines) cals[m.id] = new Calendar(baseWd, cfg.shifts, cfg.workdays, cfg.holidays, down[m.id] || []);
    const plant = new Calendar(baseWd, cfg.shifts, cfg.workdays, cfg.holidays);
    const start = cfg.start_minute;
    const weekdays = new Calendar(baseWd, cfg.shifts, cfg.workdays);
    const allOrders = data.orders.map(o => ('due_workday' in o ? Object.assign({}, o, { due_day: weekdays.nthWorkday(o.due_workday) }) : o));

    const eligible = step => (step.machines || machines.filter(m => m.group === step.group).map(m => m.id)).filter(i => i in mach).map(i => mach[i]);
    // an order may pin a step to one machine (a planner's manual choice); ignored if not eligible
    const eligibleFor = (o, k, step) => {
      const ms = eligible(step), pin = (o.pin || {})[String(k)];
      if (!pin) return ms;
      const hit = ms.filter(m => m.id === pin);
      return hit.length ? hit : ms;
    };
    const family = pid => products[pid].family;
    const setupFor = (g, lastProd, prod) => {
      if (lastProd == null) return g.setup_first_min || 0;
      if (family(lastProd) !== family(prod)) return g.setup_family_min || 0;
      if (lastProd !== prod) return g.setup_product_min || 0;
      return 0;
    };
    const runMinutes = (o, step, m) => {
      const pct = durationPct[`${o.id}|${m.id}`] ?? 100;
      return Math.max(1, ceilDiv(o.qty * step.rate_cmin * pct, m.speed_pct * 100));
    };

    const unplaceable = [], active = [];
    for (const o of allOrders.filter(o => !o.done).sort((a, b) => cmpKey(orderKey(a), orderKey(b)))) {
      const route = products[o.product] ? products[o.product].routing : null;
      if (!route || !route.length || route.some(s => groups[s.group].kind === 'machine' && !eligible(s).length)) unplaceable.push(o.id);
      else active.push(o);
    }

    const avail = {}, last = {}, familyChanges = {};
    for (const m of machines) { avail[m.id] = start; last[m.id] = null; familyChanges[m.id] = 0; }
    const ready = Object.fromEntries(active.map(o => [o.id, start]));
    const tasks = [];
    const endOf = segs => segs[segs.length - 1][1];

    const planOn = (o, step, m, release) => {
      const setup = setupFor(groups[step.group], last[m.id], o.product);
      return [setup, cals[m.id].allocate(Math.max(avail[m.id], release), setup + runMinutes(o, step, m))];
    };
    const commit = (o, k, step, m, setup, segs) => {
      if (last[m.id] != null && family(last[m.id]) !== family(o.product)) familyChanges[m.id] += 1;
      avail[m.id] = endOf(segs); last[m.id] = o.product; ready[o.id] = endOf(segs);
      tasks.push({ id: `${o.id}-${k + 1}`, order: o.id, step: k, group: step.group, machine: m.id,
        start: segs[0][0], end: endOf(segs), setup, segments: segs });
    };

    const maxSteps = active.reduce((mx, o) => Math.max(mx, products[o.product].routing.length), 0);
    for (let k = 0; k < maxSteps; k++) {
      let queue = active.filter(o => products[o.product].routing.length > k);
      queue.sort((a, b) => cmp(ready[a.id], ready[b.id]) || cmpKey(orderKey(a), orderKey(b)));
      while (queue.length) {
        const head = queue[0];
        const step = products[head.product].routing[k], g = groups[step.group];
        if (g.kind === 'wait') {
          const t0 = ready[head.id];
          ready[head.id] = t0 + step.wait_min;
          tasks.push({ id: `${head.id}-${k + 1}`, order: head.id, step: k, group: g.id, machine: null,
            start: t0, end: t0 + step.wait_min, setup: 0, segments: [[t0, t0 + step.wait_min]] });
          queue.shift();
          continue;
        }
        let best = null;
        for (const m of eligibleFor(head, k, step)) {
          const [setup, segs] = planOn(head, step, m, ready[head.id]);
          if (best === null || endOf(segs) < endOf(best[2])) best = [m, setup, segs];
        }
        const m = best[0];
        let chosen = head;
        if (cfg.strategy === 'campaign' && (g.setup_family_min || 0) > 0 && last[m.id] != null && family(last[m.id]) !== family(head.product)) {
          const horizon = head.due_day + cfg.campaign_window_days;
          const freeAt = Math.max(avail[m.id], ready[head.id]);
          for (const o of queue.slice(1)) {
            const s = products[o.product].routing[k];
            if (o.rush === head.rush && o.due_day <= horizon && ready[o.id] <= freeAt && s.group === step.group &&
              eligibleFor(o, k, s).some(x => x.id === m.id) && family(o.product) === family(last[m.id])) { chosen = o; break; }
          }
        }
        if (chosen === head) commit(head, k, step, m, best[1], best[2]);
        else {
          const s = products[chosen.product].routing[k];
          const [setup, segs] = planOn(chosen, s, m, ready[chosen.id]);
          commit(chosen, k, s, m, setup, segs);
        }
        queue = queue.filter(o => o !== chosen);
      }
    }

    const byOrder = {};
    for (const t of tasks) (byOrder[t.order] = byOrder[t.order] || []).push(t);
    const orderRows = active.map(o => {
      const own = byOrder[o.id].slice().sort((a, b) => a.step - b.step);
      const dueT = o.due_day * DAY + cfg.due_minute, end = own[own.length - 1].end, slack = dueT - end;
      return { id: o.id, start: own[0].start, end, due_t: dueT, slack,
        status: slack < 0 ? 'late' : slack < cfg.at_risk_min ? 'risk' : 'ok',
        steps: own.map(t => ({ group: t.group, machine: t.machine, start: t.start, end: t.end, setup: t.setup })) };
    });

    const makespan = tasks.length ? tasks.reduce((mx, t) => Math.max(mx, t.end), -Infinity) : start;
    const machineRows = machines.map(m => {
      const own = tasks.filter(t => t.machine === m.id);
      const busy = own.reduce((s, t) => s + t.segments.reduce((u, [a, b]) => u + b - a, 0), 0);
      const open = makespan > start ? cals[m.id].availableBetween(start, makespan) : 0;
      return { id: m.id, group: m.group, jobs: own.length, busy, setup: own.reduce((s, t) => s + t.setup, 0), available: open,
        family_changes: familyChanges[m.id], utilization_pct: open ? Math.floor(busy * 100 / open) : 0 };
    });

    const ordersById = Object.fromEntries(active.map(o => [o.id, o]));
    const firstStart = new Map(orderRows.map(r => [r.id, r.start]));
    const materials = materialProjection(data, cfg, products, ordersById, firstStart);
    const crew = assignCrew(data, tasks, plant);
    const late = orderRows.filter(r => r.status === 'late').length, risk = orderRows.filter(r => r.status === 'risk').length;
    const kpi = { orders: orderRows.length, late, risk, ok: orderRows.length - late - risk, makespan, unplaceable,
      setup_minutes: machineRows.reduce((s, r) => s + r.setup, 0),
      family_changes: machineRows.reduce((s, r) => s + r.family_changes, 0),
      crew_gaps: crew.gaps.length,
      material_short: materials.filter(p => p.first_short_day !== null).length };
    tasks.sort((a, b) => cmp(a.start, b.start) || cmp(a.machine || '', b.machine || '') || cmp(a.id, b.id));
    return { base_date: baseDate, settings: cfg, tasks, orders: orderRows, machines: machineRows, materials, crew, kpi };
  }

  function materialProjection(data, cfg, products, ordersById, firstStart) {
    const horizon = cfg.horizon_days;
    return data.materials.map(mat => {
      const use = new Array(horizon).fill(0), incoming = new Array(horizon).fill(0);
      for (const [oid, t] of firstStart) {
        const o = ordersById[oid];
        for (const line of products[o.product].bom || []) {
          const day = Math.floor(t / DAY);
          if (line.material === mat.id && day < horizon) use[day] += o.qty * line.per_unit_milli;
        }
      }
      for (const d of data.deliveries || []) if (d.material === mat.id && d.day >= 0 && d.day < horizon) incoming[d.day] += d.qty * 1000;
      let stock = mat.stock * 1000, firstShort = null;
      const level = [];
      for (let day = 0; day < horizon; day++) {
        stock += incoming[day] - use[day];
        level.push(stock);
        if (firstShort === null && stock < mat.reorder * 1000) firstShort = day;
      }
      return { material: mat.id, stock_milli: level, use_milli: use, in_milli: incoming, first_short_day: firstShort,
        order_by_day: firstShort === null ? null : firstShort - mat.lead_days };
    });
  }

  function assignCrew(data, tasks, plant) {
    const need = new Map();
    for (const t of tasks) {
      if (t.machine === null) continue;
      for (const [a] of t.segments) {
        const d = Math.floor(a / DAY);
        if (!need.has(d)) need.set(d, new Set());
        need.get(d).add(t.machine);
      }
    }
    const assign = {}, gaps = [];
    const skill = (o, m) => o.skills[m] || 0;
    for (const day of [...need.keys()].sort((a, b) => a - b)) {
      if (!plant.isWorkday(day)) continue;
      const free = data.operators.filter(o => !(o.off_days || []).includes(day));
      const used = new Set(), today = {};
      const todo = [...need.get(day)].sort((a, b) =>
        cmp(free.filter(o => skill(o, a) > 0).length, free.filter(o => skill(o, b) > 0).length) || cmp(a, b));
      for (const m of todo) {
        const cands = free.filter(o => !used.has(o.id) && skill(o, m) > 0).sort((a, b) =>
          cmp(-a.skills[m], -b.skills[m]) || cmp(Object.keys(a.skills).length, Object.keys(b.skills).length) || cmp(a.id, b.id));
        if (cands.length) { today[m] = cands[0].id; used.add(cands[0].id); } else { today[m] = null; gaps.push({ day, machine: m }); }
      }
      assign[String(day)] = today;
    }
    return { assign, gaps };
  }

  // ---- ML scoring (mirror of lineplan/ml.py) ----
  function encode(row, names) {
    return names.map(n => {
      if (n === 'qty') return row.qty;
      if (n === 'operator_level') return row.operator_level;
      if (n === 'pm_shift') return row.shift === 'PM' ? 1 : 0;
      const i = n.indexOf('='), key = n.slice(0, i), val = n.slice(i + 1);
      return row[key] === val ? 1 : 0;
    });
  }
  function predictRatio(model, row) {
    const x = encode(row, model.features);
    let y = model.init;
    for (const tr of model.trees) {
      let i = 0;
      while (tr.l[i] !== -1) i = x[tr.f[i]] <= tr.t[i] ? tr.l[i] : tr.r[i];
      y += model.learning_rate * tr.v[i];
    }
    return y;
  }
  const PLAN_OPERATOR_LEVEL = 2;
  function durationPctFor(model, data) {
    const products = Object.fromEntries(data.products.map(p => [p.id, p])), out = {};
    for (const o of data.orders) {
      const p = products[o.product];
      if (!p) continue;
      for (const step of p.routing) {
        if (!('rate_cmin' in step)) continue;
        const ids = step.machines || data.machines.filter(m => m.group === step.group).map(m => m.id);
        for (const mid of ids) {
          const base = { qty: o.qty, operator_level: PLAN_OPERATOR_LEVEL, machine: mid, family: p.family };
          const ratio = (predictRatio(model, Object.assign({}, base, { shift: 'AM' })) + predictRatio(model, Object.assign({}, base, { shift: 'PM' }))) / 2;
          out[`${o.id}|${mid}`] = Math.max(50, Math.min(300, Math.floor(ratio * 100 + 0.5)));
        }
      }
    }
    return out;
  }

  return { DAY, Calendar, schedule, weekdayOf, predictRatio, durationPctFor };
});
