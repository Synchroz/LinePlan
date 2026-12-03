// Usage: node tools/run_scan.js <request.json> -> results of docs/js/scan.js for the Python tests.
// request: {"routes", "scans": [[raw, station, at_ms], ...]}, {"code128": text} or {"demo": {orders, now, base, seed}}.
const fs = require('fs');
const path = require('path');
const Scan = require(path.join(__dirname, '..', 'docs', 'js', 'scan.js'));

const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = {};
if (req.scans) {
  const events = [];
  out.results = req.scans.map(([raw, station, at]) => {
    const r = Scan.applyScan(events, raw, req.routes, station, at);
    if (r.ok) events.push(r.event);
    return r;
  });
  out.progress = Object.fromEntries(Object.entries(req.routes).map(([id, steps]) => [id, Scan.progress(events, id, steps.length, 0)]));
}
if (req.code128 !== undefined) out.code128 = { values: Scan.code128Values(req.code128), widths: Scan.code128Widths(req.code128), table: Scan.C128 };
if (req.demo) out.demo = Scan.demoScans(req.demo.orders, req.demo.now, req.demo.base, req.demo.seed);
process.stdout.write(JSON.stringify(out));
