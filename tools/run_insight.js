// Usage: node tools/run_insight.js <request.json> -> docs/js/insight.js results on the demo data for the Python tests.
// request: {"base": "YYYY-MM-DD"}
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const Engine = require(path.join(root, 'docs', 'js', 'engine.js'));
const Insight = require(path.join(root, 'docs', 'js', 'insight.js'));
const load = f => JSON.parse(fs.readFileSync(path.join(root, 'docs', 'data', f), 'utf8'));

const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const data = load('demo.json'), model = load('model.json'), history = load('history.json');
const base = req.base;
const prog = Engine.schedule(data, {}, base, null);
const pinned = Object.assign({}, data, { orders: data.orders.map(o => Object.assign({}, o, { pin: data.planner.pins[o.id] || {} })) });
const plan = Engine.schedule(pinned, { strategy: data.planner.strategy }, base, null);
const byId = xs => Object.fromEntries(xs.map(x => [x.id, x]));
const cmp = Insight.comparePlans(prog, plan, { orders: byId(data.orders), products: byId(data.products), machines: byId(data.machines), pct: null });
const cure = Insight.learnCuring(data.cure_history);
const cured = Engine.schedule(Insight.withCuring(data, cure), {}, base, null);
const checks = Insight.dataChecks(data, prog, () => 0);
const snapA = Insight.snapshot(prog, 0, 'open', 0), snapB = Insight.snapshot(cured, 0, 'cure', 1);
const crewDay = Object.keys(prog.crew.assign)[0];
const jobs = {};
for (const t of prog.tasks) if (t.machine && Math.floor(t.start / 1440) === +crewDay) (jobs[t.machine] = jobs[t.machine] || []).push(byId(data.products)[byId(data.orders)[t.order].product].family);
const product = data.products[0].id;
process.stdout.write(JSON.stringify({
  compare: cmp, plan_kpi: plan.kpi, prog_kpi: prog.kpi,
  eval: Insight.dailyEval(history, r => Engine.predictRatio(model, r), model.test_from_day),
  cure, cured_waits: cured.tasks.filter(t => t.group === 'CUR').map(t => t.end - t.start),
  base_waits: prog.tasks.filter(t => t.group === 'CUR').map(t => t.end - t.start),
  checks, diff: Insight.planDiff(snapA, snapB),
  crew: Insight.suggestCrew(history, data.operators, +crewDay, jobs, prog.crew.assign[crewDay]),
  promise: Insight.promise(Engine.schedule, data, {}, base, null, { product, qty: 400 }),
}));
