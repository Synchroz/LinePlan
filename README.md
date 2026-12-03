# LinePlan
An Prototype Advanced Planning and Scheduling (APS) featuring data cleaning, basic Machine Learning support for schedule recommendations, and interactive views (eg: Gantt chart, what if comparison and other) built with mock data
**Live Demo:** 'https://Synchroz.github.io/LinePlan/' (GitHub Pages, runs entirely in the browser)

LinePlan is a portfolio project that covers the four steps a production planner actually goes through:

1. **Clean the data** – load a messy order export (CSV, Excel or JSON), click which columns to keep and how
   each should look, download a clean file. Every choice is saved as a *recipe* that cleans the next export
   automatically, in the browser or from the command line.
2. **Learn real run times** – a gradient-boosted model learns from 1,600 completed jobs how much longer (or
   shorter) jobs really take than their standard time, per machine, product family, batch size, operator
   level and shift.
3. **Schedule** – a finite-capacity scheduler plans orders through multi-step routings (cutting → pressing →
   curing → finishing → packing) with shift calendars, eligible machines, sequence-dependent setups,
   material stock and crew skills; the plan can use standard or ML-predicted run times.
4. **Track the floor** – every lot carries a barcode label; scans at each work center record what really
   happened, and the Gantt and job board show plan and actual side by side.
5. **Review** – compare the program's proposal with the planner's own plan, check each day how well run times
   were predicted, catch bad order data before it reaches the plan, and see what changed between plan runs.

The ideas come from a scheduling tool I built for a real factory. That tool works with confidential plant
data, so this repository re-implements the approach from scratch for a **generic discrete-manufacturing
line** on **100 % synthetic data**: no real company, customer, product, person or figure is included.

This project was developed together with an AI coding agent
I defined the domain, the requirements and the planning rules and reviewed the results; the agent wrote most of the code, the tests and this documentation.

![Dashboard](docs/img/dashboard.png)

## What's in the demo

| Page | What you can do |
|---|---|
| **Dashboard** | Orders on time / at risk / late, setup time, machine load and an alert list (late orders, material below reorder point, crew gaps). |
| **Ask box** (header) | Type an order, machine or operator ID, or ask about late orders, today's work, materials or setup, in English, Indonesian or Japanese. Keyword matching over the current schedule, no AI; unrecognised questions show examples. |
| **Gantt** | Timeline per work center and machine; setups hatched, breaks and weekends skipped; color by delivery status or product family. |
| **Orders** | Sortable order book with planned start, finish and slack; add a rush order and the plan is recomputed; promise date for a new order (queued or rush) with capacity, material and which orders it would push. |
| **Job board** | What each machine runs on a given day, in sequence, with the assigned operator; done / running comes from scans once there are any; prints a daily work report per machine. |
| **Planner vs program** | The planner's plan (due-date order, machines spread by count) next to the program's proposal: key figures and, per order, the reasons computed from both plans (shorter run, less setup, machine free earlier). |
| **Scan** | Scan station for a USB/Bluetooth barcode scanner (or camera), plan vs. actual, lot trace and printable Code 128 lot labels. |
| **Floor map** | Plant layout with each machine's state now (running, setup, idle, down), operator, next job and lots curing; drag machines to match your floor. |
| **Evaluation** | Day by day on held-out days: standard time vs. model vs. actual, per machine; today from the scan log. |
| **Materials** | Stock projection per material from scheduled consumption (bill of materials) and incoming deliveries, with a reorder-by day. |
| **Crew** | Daily operator assignment from a skill matrix; machines nobody qualified can cover are flagged; a suggestion of who to place, from who ran those product families fastest before. |
| **Data check** | Unknown products, possible duplicate orders, due dates that cannot be met even on free machines, outlier quantities, machines without a qualified operator. |
| **What-if** | Change the sequencing rule, machine down days or holidays, switch ML run times or learned curing times on/off, and compare KPIs with the default plan. A plan history lists what moved at every recalculation. |
| **Data prep** | The cleaning wizard (below). Cleaned orders can be sent straight to the scheduler. |
| **ML run times** | Model comparison, feature importance, learned effects, a "try a job" predictor and the plan with vs. without ML. |

The UI is available in **English, Bahasa Indonesia and Japanese**, with light and dark themes.

![Gantt](docs/img/gantt.png)

## 1 · Data prep: clean by clicking, repeat with a recipe

![Data prep](docs/img/prep.png)

The sample file `docs/data/messy_orders.csv` contains the problems real exports have: mixed date formats
(`2026-01-07`, `07/01/2026`, `7 Jan 2026`, Excel serial numbers), numbers with units and thousands
separators (`1.200 pcs`), inconsistent spelling (`cust-a`, `Customer A `, `CUSTOMER A`), `N/A` and empty
cells, duplicated rows and an obvious typo-outlier.

For each column the wizard guesses a type from the data and shows counts that update as you click:

| Choice | Options |
|---|---|
| Keep / rename | keep or drop the column, give it a new name |
| Type | text, category, whole number, decimal number, date, yes/no |
| Text | trim and collapse spaces, upper / lower / title case, merge spelling variants into one value |
| Numbers | decimal separator (auto / `.` / `,`), rounding, outliers by IQR fence (keep / clip / drop) |
| Dates | day-month vs. month-day (auto-detected), output format |
| Empty or invalid | leave empty, drop row, fill with a value, mean, median or most frequent value |
| Rows | drop empty rows, remove duplicates (whole row or by key columns) |

The result page shows before/after, a per-column report (what was changed, filled, dropped and why) and
downloads as **CSV, Excel, JSON** and the **recipe**. The same recipe runs from the command line, so the
next export is cleaned with no clicks:

```bash
python -m lineplan clean raw_export.csv --recipe my_recipe.json --out clean.csv
```

Files are processed in the browser only; nothing is uploaded. Python (`lineplan/clean.py`) and JavaScript
(`docs/js/clean.js`) implement the same recipe engine, and a parity test checks they produce identical output.

## 2 · ML: predicting real run times

![ML](docs/img/ml.png)

Standard times are the same for every job; real jobs are not. The synthetic history (`history.json`) has
effects planted into it — a slower press, a family that is hard on one machine, small batches that lose
time to start-up, newer operators, an afternoon-shift effect — plus noise. The model has to find them.

- **Target:** `actual minutes ÷ standard minutes`, so one model works for every product.
- **Features:** quantity, operator skill level, shift, machine (one-hot), product family (one-hot).
- **Models compared on a held-out test set:** standard time (no ML), standard × mean ratio, linear
  regression, gradient boosting (scikit-learn). Gradient boosting has the lowest error; the page shows
  the numbers computed at training time.
- **Deployment without a server:** the trained trees are exported to `model.json` and scored in plain
  JavaScript (`Engine.predictRatio`), so the static site uses the same model as Python.
- **Planning with it:** for each order and eligible machine the predicted ratio becomes a run-time
  percentage that the scheduler applies. The What-if and ML pages show how many orders change status
  when the plan uses predicted instead of standard times.

```bash
pip install -r requirements-ml.txt
python -m lineplan train          # writes docs/data/model.json and prints the comparison
python -m lineplan schedule --ml  # plan with predicted run times
```

## 3 · Shop-floor scanning: plan vs. actual

![Scan](docs/img/scan.png)

- **One barcode per lot.** The label carries the order ID as Code 128, generated in the browser (no
  library) and printed from the Scan page on plain paper or label sheets.
- **Scanner = keyboard.** A USB or Bluetooth scanner types the code and presses Enter, so it needs no driver
  or integration. Phones and laptops can read labels with the camera where the browser supports barcode
  detection (https only).
- **Scans walk the routing.** Each scan of a lot is the next event of its routing: step 1 start, step 1
  finish, step 2 start, … A scan is refused, with the reason on screen, when the label is not in the plan,
  when the station is not where the lot's next step happens, when every step is finished, or when the same
  label is read twice within a few seconds (trigger bounce).
- **Plan vs. actual.** Every scan is compared with its planned time; the page shows the average start
  deviation, steps finished vs. planned by now and a per-lot trace. The Gantt draws the scanned intervals
  under the planned bars and the job board switches from "assumed by the clock" to "confirmed by scan".
- **Try it without a scanner:** click a lot in *Expected next here*, or *Simulate this morning* to fill the
  log with plausible scans up to the current time. Scans are stored in the browser and can be downloaded
  as CSV.

## 4 · Review: planner vs. program, evaluation, data check

![Planner vs program](docs/img/compare.png)

- **Planner vs. program.** The demo data contains a planner's version of the plan: due-date order and orders
  spread evenly over machines by count, a common manual rule. Both plans run through the same engine (an order
  can pin a step to a machine), so the comparison is like for like. Each order gets reasons computed from the
  two plans — e.g. *Step 2: PRS-2 instead of PRS-3, run 33 min shorter* — never a canned sentence.
- **Evaluation.** The run-time model is trained on older jobs and tested on the newest 20 workdays (a time
  split, as in real use). The Evaluation page shows those days one by one, per machine.
- **Learned curing times.** Curing has no machine, so it usually gets a fixed standard. LinePlan learns a
  value per product family from recent lots (80th percentile of actual ÷ standard) and backtests it on the last
  10 workdays before using it.
- **Data check, promise dates, plan history, crew suggestions** use the same data; see the table above.

![Floor map](docs/img/map.png)

## 5 · How the scheduler works

All times are integer minutes from the plan start, which keeps the engine deterministic.

1. **Calendar** – Mon–Fri shifts 08:00–12:00 and 13:00–17:15. Jobs pause over breaks, nights and weekends.
   Machines can have their own down days; the plant can have holidays.
2. **Routings** – each product has a list of steps on work centers. A work center is either a group of
   machines (finite capacity) or a *wait* step such as curing (elapsed time, no machine).
3. **Machine choice** – a step can only run on the machines listed as eligible; the scheduler takes the one
   that finishes the job first, including setup and the machine's speed.
4. **Setups** – sequence-dependent: a long changeover when the product family changes, a short one when
   only the product changes.
5. **Sequencing rule** – *rush first, then earliest due date*, or **family campaigns**: before a family
   change, orders of the current family due within a window are pulled forward. What-if shows the trade-off:
   fewer setup hours vs. orders moving closer to their due date.
6. **Materials** – bill-of-materials consumption is booked on the order's start day and compared with stock,
   deliveries, reorder point and supplier lead time.
7. **Crew** – greedy daily assignment: the machine with the fewest qualified people is staffed first, by
   the most skilled free person.

![What-if](docs/img/whatif.png)

## Architecture

```
lineplan/              Python package (reference implementation)
  engine.py            scheduler, calendar, material projection, crew assignment
  clean.py             recipe-driven data cleaning (CSV / JSON in and out; Excel is read in the browser)
  ml.py                training, tree export, scoring, run-time percentages for the scheduler
  generator.py         seeded synthetic data: plant, orders, job history, messy export
  server.py            stdlib HTTP server: static demo + JSON API
  __main__.py          CLI: generate | schedule | clean | train | serve
docs/                  static site published by GitHub Pages (no build step)
  js/engine.js         JavaScript port of engine.py + model scoring
  js/clean.js          JavaScript port of clean.py
  js/app.js            planner pages (vanilla JS + hand-drawn SVG)
  js/prep.js, ml.js    Data prep wizard and ML page
  js/ask.js            ask box: question -> intent -> facts from the schedule (pure, tested under Node)
  js/scan.js           scan sequencing, Code 128 encoder, demo scans (pure, tested under Node)
  js/insight.js        plan comparison, daily evaluation, learned curing, promise dates, data checks,
                       plan history, crew suggestions (pure, tested under Node)
  js/floor.js          Scan page: station, plan vs. actual, lot trace, labels
  js/planning.js       Planner vs program, Data check, promise dates, plan history, curing
  js/shop.js           Evaluation, Floor map, work report, crew suggestions
  js/i18n.js           English / Indonesian / Japanese
  data/                demo.json, history.json, model.json, messy_orders.csv + recipe
tests/                 unit tests + Python ↔ JavaScript parity tests
tools/                 Node runners used by the parity tests
```

The live demo has no backend: the browser loads the JSON files and runs the JavaScript ports. Parity tests
run Python and JavaScript on the same inputs — scheduler (several weekdays, strategies, down days,
holidays, ML on/off), cleaner (several recipes) and model scoring — and require identical output, so the
browser shows exactly what the Python code computes.

## Run locally

Requires Python 3.10+; the scheduler, cleaner and server use only the standard library. Node.js is optional
(parity tests). scikit-learn is only needed to retrain the model.

```bash
python -m lineplan serve              # http://127.0.0.1:8000  (demo + API)
python -m lineplan serve --host 0.0.0.0   # also reachable from phones / PCs on the same network
python -m lineplan schedule           # plan summary in the terminal
python -m lineplan schedule --strategy edd --out result.json
python -m lineplan clean docs/data/messy_orders.csv --recipe docs/data/messy_orders.recipe.json --out clean.csv
python -m lineplan generate --seed 7  # regenerate the synthetic data
python -m lineplan train              # retrain the run-time model
python -m unittest discover -s tests -t tests -v
```

API (local server only):

| Method | Path | Body / result |
|---|---|---|
| GET | `/api/health` | `{"ok": true}` |
| GET | `/api/demo` | the demo dataset |
| POST | `/api/schedule` | `{"data"?, "settings"?, "base_date"?, "ml"?}` → full schedule |
| POST | `/api/clean` | `{"table": [[header…], [row…]], "recipe"}` → `{"result", "report"}` |

## Use it for your own line

`docs/data/demo.json` is plain JSON: `groups` (work centers and setup minutes), `machines`, `products`
(routing steps with minutes per unit and eligible machines, family, bill of materials), `orders`,
`materials`, `deliveries`, `operators` (skills per work center) and `settings`. Replace it with your own
plant description, or clean an order export in Data prep and send it to the scheduler.

## Publish the live demo on GitHub Pages

1. Push this folder to a new GitHub repository.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. The workflow in `.github/workflows/pages.yml` runs the tests and publishes `docs/` on every push to `main`.
   The demo appears at `https://<user>.github.io/<repo>/`.

## Data disclaimer

Every customer, product, part name, operator, machine and figure in this repository is generated by
`lineplan/generator.py` from a fixed random seed. Any resemblance to a real plant is coincidental.

## License

MIT — see [LICENSE](LICENSE).
