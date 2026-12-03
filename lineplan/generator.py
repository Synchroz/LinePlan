"""Synthetic demo data for a generic discrete-manufacturing line. Nothing here comes from a real
plant: every value is drawn from a seeded RNG, so the same seed always gives the same dataset."""
from __future__ import annotations

import csv
import io
import math
import random
from datetime import date, timedelta

GROUPS = [
    {"id": "CUT", "name": "Cutting", "kind": "machine", "setup_first_min": 15, "setup_family_min": 20, "setup_product_min": 5},
    {"id": "PRS", "name": "Pressing", "kind": "machine", "setup_first_min": 30, "setup_family_min": 60, "setup_product_min": 15},
    {"id": "CUR", "name": "Curing", "kind": "wait"},
    {"id": "FIN", "name": "Finishing", "kind": "machine", "setup_first_min": 10, "setup_family_min": 15, "setup_product_min": 5},
    {"id": "PCK", "name": "Packing", "kind": "machine", "setup_first_min": 5, "setup_family_min": 5, "setup_product_min": 5},
]

MACHINES = [
    {"id": "CUT-1", "group": "CUT", "speed_pct": 100},
    {"id": "CUT-2", "group": "CUT", "speed_pct": 120},
    {"id": "PRS-1", "group": "PRS", "speed_pct": 100, "sizes": ["S", "M"]},
    {"id": "PRS-2", "group": "PRS", "speed_pct": 95, "sizes": ["M", "L"]},
    {"id": "PRS-3", "group": "PRS", "speed_pct": 85, "sizes": ["S", "M", "L"]},
    {"id": "FIN-1", "group": "FIN", "speed_pct": 100},
    {"id": "FIN-2", "group": "FIN", "speed_pct": 110},
    {"id": "PCK-1", "group": "PCK", "speed_pct": 100},
]

# Stock is set as a multiple of what the generated orders need, so exactly one material runs low
# whatever products and orders the seed produces.
MATERIALS = [
    {"id": "MAT-SHEET", "name": "Sheet stock", "unit": "kg", "cover": 1.05, "lead_days": 5},
    {"id": "MAT-RESIN", "name": "Resin", "unit": "kg", "cover": 1.6, "lead_days": 7},
    {"id": "MAT-FAST", "name": "Fastener kit", "unit": "pcs", "cover": 1.5, "lead_days": 4},
    {"id": "MAT-BOX", "name": "Carton", "unit": "pcs", "cover": 1.7, "lead_days": 3},
]
REORDER_SHARE = 0.25  # reorder point as a share of the open orders' demand


def stock_levels(products, orders):
    bom = {p["id"]: p["bom"] for p in products}
    need = {m["id"]: 0 for m in MATERIALS}
    for o in orders:
        for line in bom.get(o["product"], []):
            need[line["material"]] += o["qty"] * line["per_unit_milli"] / 1000
    return [{"id": m["id"], "name": m["name"], "unit": m["unit"], "stock": round(need[m["id"]] * m["cover"]),
             "reorder": round(need[m["id"]] * REORDER_SHARE), "lead_days": m["lead_days"]} for m in MATERIALS]

SETTINGS = {
    "strategy": "campaign",
    "campaign_window_days": 3,
    "shifts": [[480, 720], [780, 1035]],
    "workdays": [0, 1, 2, 3, 4],
    "holidays": [],
    "machine_down": {},
    "start_minute": 480,
    "due_minute": 1035,
    "at_risk_min": 1440,
    "horizon_days": 21,
}

FAMILIES = ["F-A", "F-B", "F-C", "F-D", "F-E"]
CUSTOMERS = ["Customer A", "Customer B", "Customer C", "Customer D", "Customer E", "Customer F"]
PART_NAMES = ["Bracket", "Housing", "Cover", "Panel", "Clip", "Frame", "Base plate", "Handle"]

# Effects planted in the job history; the ML page shows whether the model recovers them.
PLANTED = {
    "machine": {"PRS-3": 0.12, "FIN-2": -0.05},
    "machine_family": {("PRS-1", "F-D"): 0.18},
    "small_batch": 0.15,          # qty < 150
    "operator_level": {1: 0.12, 2: 0.0, 3: -0.06},
    "pm_shift": 0.04,
    "operator_specialty": -0.08,  # each operator is quicker on one product family and gets it more often
}
# Curing in the history runs longer for some families and big batches, and all of it slowed down recently
# (e.g. a colder season): a learned recent value beats the fixed standard and the all-time average.
CURE_EFFECT = {"family": {"F-B": 0.25, "F-E": -0.10}, "big_batch": 0.10, "recent_days": 30, "recent": 0.12}


def make_products(rng):
    rows = []
    for i in range(16):
        fam = FAMILIES[i % len(FAMILIES)]
        size = rng.choice(["S", "M", "M", "L"])
        presses = [m["id"] for m in MACHINES if m["group"] == "PRS" and size in m["sizes"]]
        routing = []
        if rng.random() < 0.8:
            routing.append({"group": "CUT", "rate_cmin": rng.choice([4, 5, 6, 8])})
        routing.append({"group": "PRS", "rate_cmin": rng.choice([12, 15, 18, 22]) + {"S": 0, "M": 4, "L": 9}[size],
                        "machines": presses})
        if rng.random() < 0.6:
            routing.append({"group": "CUR", "wait_min": rng.choice([120, 180, 240, 300])})
        if rng.random() < 0.7:
            routing.append({"group": "FIN", "rate_cmin": rng.choice([6, 8, 10, 12])})
        routing.append({"group": "PCK", "rate_cmin": rng.choice([2, 3, 4])})
        bom = [{"material": "MAT-SHEET", "per_unit_milli": rng.choice([80, 120, 200, 350])},
               {"material": "MAT-BOX", "per_unit_milli": rng.choice([20, 25, 50])}]
        if any(s["group"] == "CUR" for s in routing):
            bom.append({"material": "MAT-RESIN", "per_unit_milli": rng.choice([15, 25, 40])})
        if rng.random() < 0.5:
            bom.append({"material": "MAT-FAST", "per_unit_milli": rng.choice([2000, 4000])})
        rows.append({"id": f"P-{i + 101}", "name": f"{PART_NAMES[i % len(PART_NAMES)]} {size}-{i + 1:02d}",
                     "family": fam, "size": size, "routing": routing, "bom": bom})
    return rows


def make_orders(rng, products, n=40):
    rows = []
    for i in range(n):
        p = rng.choice(products)
        rows.append({"id": f"ORD-{1001 + i}", "customer": rng.choice(CUSTOMERS), "product": p["id"],
                     "qty": rng.choice([100, 150, 200, 300, 400, 500, 800, 1000, 1200]),
                     "due_workday": rng.randint(2, 10), "rush": rng.random() < 0.08})
    return rows


def make_operators(rng):
    ids = [m["id"] for m in MACHINES]
    rows = []
    for i in range(10):
        skills = {mid: rng.randint(1, 3) for mid in rng.sample(ids, rng.randint(1, 3))}
        off = sorted(rng.sample(range(1, 20), rng.randint(0, 2)))
        rows.append({"id": f"OP-{i + 1:02d}", "skills": dict(sorted(skills.items())), "off_days": off,
                     "specialty": rng.choice(FAMILIES)})
    return rows


def make_history(rng, products, operators, n=1600):
    """Completed jobs over the last 120 workdays (`day` = workdays before the plan start): planned (standard)
    vs actual run minutes."""
    rows = []
    machines = {m["id"]: m for m in MACHINES}
    for i in range(n):
        p = rng.choice(products)
        step = rng.choice([s for s in p["routing"] if "rate_cmin" in s])
        cands = step.get("machines") or [m for m in machines if machines[m]["group"] == step["group"]]
        mid = rng.choice(cands)
        qty = rng.choice([50, 80, 100, 150, 200, 300, 500, 800, 1200])
        qualified = [o for o in operators if mid in o["skills"]] or operators
        op = rng.choice(qualified + [o for o in qualified if o["specialty"] == p["family"]] * 2)
        level = op["skills"].get(mid, 1)
        shift = rng.choice(["AM", "PM"])
        planned = max(1, math.ceil(qty * step["rate_cmin"] / machines[mid]["speed_pct"]))
        effect = (PLANTED["machine"].get(mid, 0) + PLANTED["machine_family"].get((mid, p["family"]), 0)
                  + (PLANTED["small_batch"] if qty < 150 else 0) + PLANTED["operator_level"][level]
                  + (PLANTED["pm_shift"] if shift == "PM" else 0)
                  + (PLANTED["operator_specialty"] if op["specialty"] == p["family"] else 0))
        actual = max(1, round(planned * (1 + effect) * math.exp(rng.gauss(0, 0.07))))
        rows.append({"job": f"J-{5001 + i}", "day": -rng.randint(1, 120), "machine": mid, "group": step["group"],
                     "product": p["id"], "family": p["family"], "qty": qty, "operator": op["id"],
                     "operator_level": level, "shift": shift, "planned_min": planned, "actual_min": actual})
    rows.sort(key=lambda r: (r["day"], r["job"]))
    return rows


def make_cure_history(rng, products, n=320):
    """Curing (wait step) records over the last 120 workdays: standard vs actual minutes on the rack."""
    cured = [p for p in products if any(s["group"] == "CUR" for s in p["routing"])]
    rows = []
    for i in range(n):
        p = rng.choice(cured)
        std = next(s["wait_min"] for s in p["routing"] if s["group"] == "CUR")
        qty = rng.choice([100, 200, 300, 500, 800, 1000, 1200])
        day = -rng.randint(1, 120)
        effect = (CURE_EFFECT["family"].get(p["family"], 0) + (CURE_EFFECT["big_batch"] if qty > 800 else 0)
                  + (CURE_EFFECT["recent"] if -day <= CURE_EFFECT["recent_days"] else 0))
        actual = max(30, round(std * (1 + effect) * math.exp(rng.gauss(0, 0.08)) / 5) * 5)
        rows.append({"lot": f"C-{7001 + i}", "day": day, "product": p["id"], "family": p["family"], "qty": qty,
                     "standard_min": std, "actual_min": actual})
    rows.sort(key=lambda r: (r["day"], r["lot"]))
    return rows


def make_planner(rng, data):
    """A planner's version of the plan: due-date order, and orders spread evenly over the machines by count
    (a common manual rule that ignores machine speed and setup families)."""
    machines = data["machines"]
    pins, count = {}, {m["id"]: 0 for m in machines}
    for o in data["orders"]:
        p = next((x for x in data["products"] if x["id"] == o["product"]), None)
        for k, s in enumerate(p["routing"] if p else []):
            cands = s.get("machines") or [m["id"] for m in machines if m["group"] == s["group"]]
            if len(cands) > 1:
                pick = min(cands, key=lambda m: count[m]) if rng.random() < 0.85 else rng.choice(cands)
                count[pick] += 1
                pins.setdefault(o["id"], {})[str(k)] = pick
    return {"strategy": "edd", "pins": pins}


def make_layout(groups, machines):
    """Floor plan: one zone per work center in routing order, machines stacked inside (units = cm / 10)."""
    zones, places, x = [], {}, 20
    for g in groups:
        ms = [m["id"] for m in machines if m["group"] == g["id"]]
        w = 170 if g["kind"] == "wait" else 220
        zones.append({"group": g["id"], "x": x, "y": 40, "w": w, "h": 400})
        for i, mid in enumerate(ms):
            places[mid] = {"x": x + 20, "y": 80 + i * 115, "w": w - 40, "h": 80}
        x += w + 30
    return {"width": x - 10, "height": 470, "zones": zones, "machines": places}


def add_data_issues(orders, products):
    """Three problems the Data check page should catch: a re-entered order, an unknown product, a due date
    that leaves too little time."""
    first = orders[0]
    orders.append(dict(first, id="ORD-1041", due_workday=first["due_workday"] + 1, rush=False))
    orders.append({"id": "ORD-1042", "customer": "Customer C", "product": "P-199", "qty": 300, "due_workday": 6, "rush": False})
    long_route = max(products, key=lambda p: len(p["routing"]))
    orders.append({"id": "ORD-1043", "customer": "Customer E", "product": long_route["id"], "qty": 1200,
                   "due_workday": 0, "rush": False})


MESSY_ANCHOR = date(2026, 1, 5)  # a Monday; the web import can re-align dates to today


def workday_date(anchor: date, n: int) -> date:
    day, seen = anchor, 0
    while seen < n or day.weekday() >= 5:
        day += timedelta(days=1)
        if day.weekday() < 5:
            seen += 1
    return day


MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def messy_orders_csv(rng, orders, products) -> str:
    """The same kind of order book a planner gets by e-mail: mixed formats, typos, duplicates, gaps."""
    names = {p["id"]: p["name"] for p in products}
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\n")
    w.writerow(["Order No.", " customer ", "Item code", "Item name", "Qty (pcs)", "Due Date", "Rush?", "Notes", "Entered by"])
    spellings = lambda c: rng.choice([c, c.upper(), c.lower(), "  " + c, c.replace("Customer ", "Cust. "), c + " "])
    for i, o in enumerate(orders[:40]):
        due_date = workday_date(MESSY_ANCHOR, o["due_workday"])
        y, m, d = due_date.year, due_date.month, due_date.day
        due = rng.choice([f"{y}-{m:02d}-{d:02d}", f"{d:02d}/{m:02d}/{y}", f"{d} {MONTHS[m - 1]} {y}", f"{d}.{m}.{y}"])
        qty = o["qty"]
        qty_txt = rng.choice([str(qty), f"{qty:,}", f"{qty} pcs", f" {qty} ", f"{qty:,}".replace(",", ".")])
        row = [o["id"].lower() if rng.random() < 0.15 else o["id"], spellings(o["customer"]), o["product"],
               names[o["product"]], qty_txt, due, rng.choice(["yes", "no", "Y", "N", "", "TRUE"]) if o["rush"] else rng.choice(["no", "N", "", "0"]),
               rng.choice(["", "", "", "call before ship", "n/a"]), rng.choice(["planner", "sales", "-"])]
        if rng.random() < 0.08:
            row[4] = rng.choice(["", "?", "N/A"])
        if rng.random() < 0.06:
            row[5] = ""
        w.writerow(row)
        if rng.random() < 0.12:
            w.writerow(row)
        if rng.random() < 0.05:
            w.writerow([""] * 9)
    w.writerow(["ORD-1999", "Customer B", "P-104", names["P-104"], "999999", "2026-05-05", "no", "typo?", "sales"])
    return out.getvalue()


def generate(seed: int = 7) -> dict:
    rng = random.Random(seed)
    products = make_products(rng)
    orders = make_orders(rng, products)
    operators = make_operators(rng)
    add_data_issues(orders, products)
    materials = stock_levels(products, orders)
    data = {
        "about": "Synthetic demo data generated by lineplan.generator; not from any real company.",
        "seed": seed,
        "settings": SETTINGS,
        "groups": GROUPS,
        "machines": MACHINES,
        "materials": materials,
        "products": products,
        "orders": orders,
        "deliveries": [{"material": m["id"], "day": rng.randint(3, 12), "qty": m["reorder"]}
                       for m in materials if rng.random() < 0.6],
        "operators": operators,
        "layout": make_layout(GROUPS, MACHINES),
    }
    data["planner"] = make_planner(rng, data)
    data["cure_history"] = make_cure_history(rng, products)
    return data


def history_and_messy(data: dict, seed: int = 7):
    rng = random.Random(seed * 1000 + 1)
    return make_history(rng, data["products"], data["operators"]), messy_orders_csv(rng, data["orders"], data["products"])
