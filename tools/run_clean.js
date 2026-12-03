// Usage: node tools/run_clean.js <request.json> -> {"parsed", "result", "report"} from the JS cleaner.
// request: {"csv": "<text>"} or {"table": [[...]]}, plus "recipe".
const fs = require('fs');
const path = require('path');
const Clean = require(path.join(__dirname, '..', 'docs', 'js', 'clean.js'));

const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const table = req.table || Clean.parseCSV(req.csv);
const [result, report] = Clean.applyRecipe(table, req.recipe);
process.stdout.write(JSON.stringify({ parsed: table, result, report }));
