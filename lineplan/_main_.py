"""Command line: `python -m lineplan generate|schedule|clean|train|serve`."""
from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path

from .engine import DAY, schedule
from .generator import generate, history_and_messy

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "docs" / "data"
DATA = DATA_DIR / "demo.json"


def fmt(t: int) -> str:
    return f"d{t // DAY} {t % DAY // 60:02d}:{t % 60:02d}"


def write_json(path: Path, obj, indent=1):
    path.write_text(json.dumps(obj, indent=indent, ensure_ascii=False), encoding="utf-8")


def cmd_generate(a):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    data = generate(a.seed)
    history, messy = history_and_messy(data, a.seed)
    write_json(DATA, data)
    write_json(DATA_DIR / "history.json", history, indent=None)
    (DATA_DIR / "messy_orders.csv").write_text(messy, encoding="utf-8")
    print(f"wrote demo.json ({len(data['orders'])} orders), history.json ({len(history)} jobs), messy_orders.csv")


def cmd_schedule(a):
    data = json.loads(Path(a.data).read_text(encoding="utf-8"))
    over = {"strategy": a.strategy} if a.strategy else {}
    pct = None
    if a.ml:
        from .ml import duration_pct_for, load_model
        pct = duration_pct_for(load_model(DATA_DIR / "model.json"), data)
    res = schedule(data, over, a.base or date.today().isoformat(), pct)
    if a.out:
        write_json(Path(a.out), res)
    k = res["kpi"]
    print(f"strategy={res['settings']['strategy']}  ml={'on' if pct else 'off'}  orders={k['orders']}  ok={k['ok']}  "
          f"risk={k['risk']}  late={k['late']}  setup={k['setup_minutes']} min  "
          f"family changes={k['family_changes']}  makespan={fmt(k['makespan'])}")
    for m in res["machines"]:
        print(f"  {m['id']:6} jobs={m['jobs']:3}  utilization={m['utilization_pct']:3}%  setup={m['setup']} min")
    for r in res["orders"]:
        if r["status"] != "ok":
            print(f"  {r['status']:4} {r['id']}  done {fmt(r['end'])}  due {fmt(r['due_t'])}")


def cmd_clean(a):
    from .clean import apply_recipe, read_table, write_table
    rows = read_table(Path(a.input))
    recipe = json.loads(Path(a.recipe).read_text(encoding="utf-8"))
    out, report = apply_recipe(rows, recipe)
    write_table(out, Path(a.out))
    print(f"{report['rows_in']} rows in -> {report['rows_out']} rows out; wrote {a.out}")
    for line in report["log"]:
        print("  " + line)


def cmd_train(a):
    from .ml import train
    history = json.loads((DATA_DIR / "history.json").read_text(encoding="utf-8"))
    data = json.loads(DATA.read_text(encoding="utf-8"))
    model = train(history, data, seed=a.seed)
    write_json(DATA_DIR / "model.json", model, indent=None)
    for m in model["metrics"]:
        print(f"  {m['model']:22} MAE={m['mae_min']:6.2f} min  MAPE={m['mape_pct']:5.1f}%  R2={m['r2']:.3f}")


def cmd_serve(a):
    from .server import serve
    serve(a.port, a.host)


def main():
    ap = argparse.ArgumentParser(prog="lineplan")
    sub = ap.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("generate", help="write synthetic demo data to docs/data/")
    g.add_argument("--seed", type=int, default=7)
    g.set_defaults(fn=cmd_generate)
    s = sub.add_parser("schedule", help="schedule a dataset and print a summary")
    s.add_argument("--data", default=str(DATA))
    s.add_argument("--base", help="base date YYYY-MM-DD (default today)")
    s.add_argument("--strategy", choices=["edd", "campaign"])
    s.add_argument("--ml", action="store_true", help="use run times predicted by docs/data/model.json")
    s.add_argument("--out", help="write the full result as JSON")
    s.set_defaults(fn=cmd_schedule)
    c = sub.add_parser("clean", help="apply a cleaning recipe (made in the web Data prep page) to a CSV/JSON file")
    c.add_argument("input")
    c.add_argument("--recipe", required=True)
    c.add_argument("--out", required=True, help=".csv or .json")
    c.set_defaults(fn=cmd_clean)
    t = sub.add_parser("train", help="train the run-time model on history.json (needs scikit-learn)")
    t.add_argument("--seed", type=int, default=7)
    t.set_defaults(fn=cmd_train)
    v = sub.add_parser("serve", help="serve the web demo plus a small JSON API")
    v.add_argument("--port", type=int, default=8000)
    v.add_argument("--host", default="127.0.0.1", help="0.0.0.0 to open the demo from other devices on the same network")
    v.set_defaults(fn=cmd_serve)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
