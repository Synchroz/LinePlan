"""Run-time model: predicts actual / standard run time of a job from the job history.

Training needs numpy + scikit-learn (`pip install -r requirements-ml.txt`). The trained gradient-boosted
trees are exported to plain JSON so the browser (docs/js/app.js) and `predict_ratio` below can score
jobs without any ML library. Planning uses the prediction as a run-time percentage per order and machine.
"""
from __future__ import annotations

import math
from pathlib import Path
import json

NUMERIC = ["qty", "operator_level", "pm_shift"]
PLAN_OPERATOR_LEVEL = 2  # who runs the job is decided after scheduling, so plan with a typical operator


def feature_names(data):
    return (NUMERIC + [f"machine={m['id']}" for m in data["machines"] if m["group"] != "wait"]
            + [f"family={f}" for f in sorted({p["family"] for p in data["products"]})])


def encode(row, names):
    x = []
    for n in names:
        if n == "qty":
            x.append(row["qty"])
        elif n == "operator_level":
            x.append(row["operator_level"])
        elif n == "pm_shift":
            x.append(1 if row.get("shift") == "PM" else 0)
        else:
            key, val = n.split("=", 1)
            x.append(1 if row.get(key) == val else 0)
    return x


def export_tree(tree):
    t = tree.tree_
    return {"f": t.feature.tolist(), "t": t.threshold.tolist(), "l": t.children_left.tolist(),
            "r": t.children_right.tolist(), "v": [v[0][0] for v in t.value.tolist()]}


def tree_value(tree, x):
    i = 0
    while tree["l"][i] != -1:
        i = tree["l"][i] if x[tree["f"][i]] <= tree["t"][i] else tree["r"][i]
    return tree["v"][i]


def predict_ratio(model, row):
    x = encode(row, model["features"])
    y = model["init"]
    for tree in model["trees"]:
        y += model["learning_rate"] * tree_value(tree, x)
    return y


def metrics(name, actual, pred):
    n = len(actual)
    mae = sum(abs(a - p) for a, p in zip(actual, pred)) / n
    mape = 100 * sum(abs(a - p) / a for a, p in zip(actual, pred)) / n
    mean_a = sum(actual) / n
    ss_res = sum((a - p) ** 2 for a, p in zip(actual, pred))
    ss_tot = sum((a - mean_a) ** 2 for a in actual)
    return {"model": name, "mae_min": round(mae, 2), "mape_pct": round(mape, 2), "r2": round(1 - ss_res / ss_tot, 4)}


TEST_DAYS = 20  # the newest workdays are held out, as if the model had been trained before them


def train(history, data, seed=7):
    import numpy as np
    from sklearn.ensemble import GradientBoostingRegressor
    from sklearn.linear_model import LinearRegression

    names = feature_names(data)
    X = np.array([encode(r, names) for r in history], dtype=float)
    y = np.array([r["actual_min"] / r["planned_min"] for r in history])
    # split by time, not at random: a planning model is always used on jobs newer than its training data
    tr = np.array([i for i, r in enumerate(history) if r["day"] < -TEST_DAYS])
    te = np.array([i for i, r in enumerate(history) if r["day"] >= -TEST_DAYS])
    gb = GradientBoostingRegressor(n_estimators=150, max_depth=3, learning_rate=0.08, subsample=0.9, random_state=seed)
    gb.fit(X[tr], y[tr])
    lin = LinearRegression().fit(X[tr], y[tr])
    model = {"kind": "gradient_boosting_ratio", "features": names, "learning_rate": gb.learning_rate,
             "init": float(gb.init_.constant_[0][0]), "trees": [export_tree(e[0]) for e in gb.estimators_],
             "train_rows": len(tr), "test_rows": len(te), "test_from_day": -TEST_DAYS,
             "trained_on": "history.json (synthetic)"}

    planned = np.array([history[i]["planned_min"] for i in te], dtype=float)
    actual = [float(history[i]["actual_min"]) for i in te]
    mean_ratio = float(y[tr].mean())
    preds = {
        "Standard time": list(planned),
        "Standard × mean ratio": list(planned * mean_ratio),
        "Linear regression": list(planned * lin.predict(X[te])),
        "Gradient boosting": list(planned * gb.predict(X[te])),
    }
    model["metrics"] = [metrics(k, actual, v) for k, v in preds.items()]
    imp = sorted(zip(names, gb.feature_importances_.tolist()), key=lambda p: -p[1])
    model["importance"] = [{"feature": f, "value": round(v, 4)} for f, v in imp if v > 0.002]
    model["test_sample"] = [{"job": history[i]["job"], "machine": history[i]["machine"], "family": history[i]["family"],
                             "qty": history[i]["qty"], "planned": history[i]["planned_min"],
                             "actual": history[i]["actual_min"], "pred": round(p, 1)}
                            for i, p in list(zip(te, preds["Gradient boosting"]))[:300]]
    return model


def load_model(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def duration_pct_for(model, data):
    """Run-time percentage for every order on every machine that can run one of its steps."""
    products = {p["id"]: p for p in data["products"]}
    machines = data["machines"]
    out = {}
    for o in data["orders"]:
        p = products.get(o["product"])
        if not p:
            continue
        for step in p["routing"]:
            if "rate_cmin" not in step:
                continue
            ids = step.get("machines") or [m["id"] for m in machines if m["group"] == step["group"]]
            for mid in ids:
                ratio = (predict_ratio(model, {"qty": o["qty"], "operator_level": PLAN_OPERATOR_LEVEL, "shift": "AM",
                                              "machine": mid, "family": p["family"]})
                         + predict_ratio(model, {"qty": o["qty"], "operator_level": PLAN_OPERATOR_LEVEL, "shift": "PM",
                                                 "machine": mid, "family": p["family"]})) / 2
                out[f'{o["id"]}|{mid}'] = max(50, min(300, math.floor(ratio * 100 + 0.5)))
    return out
