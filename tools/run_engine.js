// Usage: node tools/run_engine.js <request.json> -> the JS engine's schedule as JSON.
// request: {"data", "settings", "base_date", "model"?}; with "model" the ML run times are used.
const fs = require('fs');
const path = require('path');
const Engine = require(path.join(__dirname, '..', 'docs', 'js', 'engine.js'));

const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const pct = req.model ? Engine.durationPctFor(req.model, req.data) : null;
const out = { schedule: Engine.schedule(req.data, req.settings, req.base_date, pct), duration_pct: pct };
if (req.rows) out.ratios = req.rows.map(r => Engine.predictRatio(req.model, r));
process.stdout.write(JSON.stringify(out));
