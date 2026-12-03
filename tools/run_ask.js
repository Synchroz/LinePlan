// Usage: node tools/run_ask.js <request.json> -> docs/js/ask.js answers on the demo schedule for the Python tests.
// request: {"base": "YYYY-MM-DD", "now": plan minutes, "questions": [...]}
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const Engine = require(path.join(root, 'docs', 'js', 'engine.js'));
const Ask = require(path.join(root, 'docs', 'js', 'ask.js'));
const data = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'data', 'demo.json'), 'utf8'));

const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const res = Engine.schedule(data, {}, req.base, null);
process.stdout.write(JSON.stringify({
  kpi: res.kpi, crew: res.crew.assign[String(Math.floor(req.now / 1440))],
  answers: req.questions.map(q => Ask.answer(q, { res, data, now: req.now })),
}));
