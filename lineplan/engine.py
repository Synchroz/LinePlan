"""Finite-capacity scheduler for a multi-step manufacturing line.

Model
- groups: work centers. kind "machine" (finite capacity, sequence-dependent setups) or "wait"
  (elapsed time without a resource: curing, cooling, drying, inspection hold).
- products: a routing (ordered steps), a setup family (die, mold, color, tooling...) and a bill of materials.
- orders: product, quantity, due date, rush flag.

All times are integer minutes from the base date 00:00, so the Python engine and the JavaScript port
(docs/js/engine.js) produce byte-identical results.
"""
from __future__ import annotations

from datetime import date

DAY = 1440


def ceil_div(a: int, b: int) -> int:
    return -(-a // b)


class Calendar:
    """Working windows of one resource; `off_days` are day offsets with no work."""

    def __init__(self, base_weekday: int, shifts, workdays, holidays=(), off_days=()):
        self.base_weekday = base_weekday
        self.shifts = [tuple(s) for s in shifts]
        self.workdays = set(workdays)
        self.closed = set(holidays) | set(off_days)

    def is_workday(self, day: int) -> bool:
        return (self.base_weekday + day) % 7 in self.workdays and day not in self.closed

    def windows(self, day: int):
        if not self.is_workday(day):
            return []
        return [(day * DAY + a, day * DAY + b) for a, b in self.shifts]

    def allocate(self, t: int, minutes: int):
        """Consume `minutes` of working time from t; returns the segments used."""
        segs = []
        day = t // DAY
        limit = day + 730
        while minutes > 0:
            for a, b in self.windows(day):
                if b <= t:
                    continue
                s = max(a, t)
                take = min(b - s, minutes)
                segs.append([s, s + take])
                minutes -= take
                t = s + take
                if minutes == 0:
                    break
            day += 1
            if day > limit:
                raise ValueError("no working time within two years; check the calendar")
        return segs

    def nth_workday(self, n: int) -> int:
        day, seen = 0, -1
        while True:
            if self.is_workday(day):
                seen += 1
                if seen == n:
                    return day
            day += 1

    def available_between(self, a: int, b: int) -> int:
        total = 0
        for day in range(a // DAY, (b - 1) // DAY + 1):
            for wa, wb in self.windows(day):
                total += max(0, min(wb, b) - max(wa, a))
        return total


def order_key(o):
    return (0 if o["rush"] else 1, o["due_day"], o["id"])


def weekday_of(base_iso: str) -> int:
    return date.fromisoformat(base_iso).weekday()


def schedule(data: dict, settings: dict | None = None, base_date: str = "2026-01-05",
             duration_pct: dict | None = None) -> dict:
    """`duration_pct` maps "ORDER|MACHINE" to a run-time percentage (e.g. from the ML model)."""
    cfg = dict(data["settings"])
    cfg.update(settings or {})
    duration_pct = duration_pct or {}
    base_wd = weekday_of(base_date)
    products = {p["id"]: p for p in data["products"]}
    groups = {g["id"]: g for g in data["groups"]}
    machines = data["machines"]
    mach = {m["id"]: m for m in machines}
    down = cfg.get("machine_down", {})
    cals = {m["id"]: Calendar(base_wd, cfg["shifts"], cfg["workdays"], cfg["holidays"], down.get(m["id"], []))
            for m in machines}
    plant = Calendar(base_wd, cfg["shifts"], cfg["workdays"], cfg["holidays"])
    start = cfg["start_minute"]
    # due dates given as working-day numbers keep the demo stable whatever weekday it is opened on
    weekdays = Calendar(base_wd, cfg["shifts"], cfg["workdays"])
    all_orders = [dict(o, due_day=weekdays.nth_workday(o["due_workday"])) if "due_workday" in o else o
                  for o in data["orders"]]

    def eligible(step):
        ids = step.get("machines") or [m["id"] for m in machines if m["group"] == step["group"]]
        return [mach[i] for i in ids if i in mach]

    def eligible_for(o, k, step):
        # an order may pin a step to one machine (a planner's manual choice); ignored if not eligible
        ms = eligible(step)
        pin = o.get("pin", {}).get(str(k))
        return [m for m in ms if m["id"] == pin] or ms if pin else ms

    def family(pid):
        return products[pid]["family"]

    def setup_for(g, last_prod, prod):
        if last_prod is None:
            return g.get("setup_first_min", 0)
        if family(last_prod) != family(prod):
            return g.get("setup_family_min", 0)
        if last_prod != prod:
            return g.get("setup_product_min", 0)
        return 0

    def run_minutes(o, step, m):
        pct = duration_pct.get(f'{o["id"]}|{m["id"]}', 100)
        return max(1, ceil_div(o["qty"] * step["rate_cmin"] * pct, m["speed_pct"] * 100))

    unplaceable = []
    active = []
    for o in sorted((o for o in all_orders if not o.get("done")), key=order_key):
        route = products[o["product"]]["routing"] if o["product"] in products else None
        if not route or any(groups[s["group"]]["kind"] == "machine" and not eligible(s) for s in route):
            unplaceable.append(o["id"])
        else:
            active.append(o)

    avail = {m["id"]: start for m in machines}
    last = {m["id"]: None for m in machines}
    family_changes = {m["id"]: 0 for m in machines}
    ready = {o["id"]: start for o in active}
    tasks = []

    def plan_on(o, step, m, release):
        setup = setup_for(groups[step["group"]], last[m["id"]], o["product"])
        segs = cals[m["id"]].allocate(max(avail[m["id"]], release), setup + run_minutes(o, step, m))
        return setup, segs

    def commit(o, k, step, m, setup, segs):
        mid = m["id"]
        if last[mid] is not None and family(last[mid]) != family(o["product"]):
            family_changes[mid] += 1
        avail[mid] = segs[-1][1]
        last[mid] = o["product"]
        ready[o["id"]] = segs[-1][1]
        tasks.append({"id": f'{o["id"]}-{k + 1}', "order": o["id"], "step": k, "group": step["group"],
                      "machine": mid, "start": segs[0][0], "end": segs[-1][1], "setup": setup, "segments": segs})

    max_steps = max((len(products[o["product"]]["routing"]) for o in active), default=0)
    for k in range(max_steps):
        queue = [o for o in active if len(products[o["product"]]["routing"]) > k]
        queue.sort(key=lambda o: (ready[o["id"]], order_key(o)))
        while queue:
            head = queue[0]
            step = products[head["product"]]["routing"][k]
            g = groups[step["group"]]
            if g["kind"] == "wait":
                t0 = ready[head["id"]]
                ready[head["id"]] = t0 + step["wait_min"]
                tasks.append({"id": f'{head["id"]}-{k + 1}', "order": head["id"], "step": k, "group": g["id"],
                              "machine": None, "start": t0, "end": t0 + step["wait_min"], "setup": 0,
                              "segments": [[t0, t0 + step["wait_min"]]]})
                queue.pop(0)
                continue
            best = None
            for m in eligible_for(head, k, step):
                setup, segs = plan_on(head, step, m, ready[head["id"]])
                if best is None or segs[-1][1] < best[2][-1][1]:
                    best = (m, setup, segs)
            m = best[0]
            chosen = head
            if (cfg["strategy"] == "campaign" and g.get("setup_family_min", 0) > 0 and last[m["id"]] is not None
                    and family(last[m["id"]]) != family(head["product"])):
                horizon = head["due_day"] + cfg["campaign_window_days"]
                free_at = max(avail[m["id"]], ready[head["id"]])
                for o in queue[1:]:
                    s = products[o["product"]]["routing"][k]
                    if (o["rush"] == head["rush"] and o["due_day"] <= horizon and ready[o["id"]] <= free_at
                            and s["group"] == step["group"] and m in eligible_for(o, k, s)
                            and family(o["product"]) == family(last[m["id"]])):
                        chosen = o
                        break
            if chosen is head:
                commit(head, k, step, m, best[1], best[2])
            else:
                s = products[chosen["product"]]["routing"][k]
                setup, segs = plan_on(chosen, s, m, ready[chosen["id"]])
                commit(chosen, k, s, m, setup, segs)
            queue.remove(chosen)

    by_order = {}
    for t in tasks:
        by_order.setdefault(t["order"], []).append(t)
    order_rows = []
    for o in active:
        own = sorted(by_order[o["id"]], key=lambda t: t["step"])
        due_t = o["due_day"] * DAY + cfg["due_minute"]
        end = own[-1]["end"]
        slack = due_t - end
        order_rows.append({"id": o["id"], "start": own[0]["start"], "end": end, "due_t": due_t, "slack": slack,
                           "status": "late" if slack < 0 else "risk" if slack < cfg["at_risk_min"] else "ok",
                           "steps": [{"group": t["group"], "machine": t["machine"], "start": t["start"],
                                      "end": t["end"], "setup": t["setup"]} for t in own]})

    makespan = max((t["end"] for t in tasks), default=start)
    machine_rows = []
    for m in machines:
        own = [t for t in tasks if t["machine"] == m["id"]]
        busy = sum(b - a for t in own for a, b in t["segments"])
        open_min = cals[m["id"]].available_between(start, makespan) if makespan > start else 0
        machine_rows.append({"id": m["id"], "group": m["group"], "jobs": len(own), "busy": busy,
                             "setup": sum(t["setup"] for t in own), "available": open_min,
                             "family_changes": family_changes[m["id"]],
                             "utilization_pct": busy * 100 // open_min if open_min else 0})

    orders_by_id = {o["id"]: o for o in active}
    first_start = {r["id"]: r["start"] for r in order_rows}
    materials = material_projection(data, cfg, products, orders_by_id, first_start)
    crew = assign_crew(data, tasks, plant)
    late = sum(1 for r in order_rows if r["status"] == "late")
    risk = sum(1 for r in order_rows if r["status"] == "risk")
    kpi = {"orders": len(order_rows), "late": late, "risk": risk, "ok": len(order_rows) - late - risk,
           "makespan": makespan, "unplaceable": unplaceable,
           "setup_minutes": sum(r["setup"] for r in machine_rows),
           "family_changes": sum(r["family_changes"] for r in machine_rows),
           "crew_gaps": len(crew["gaps"]),
           "material_short": sum(1 for p in materials if p["first_short_day"] is not None)}
    tasks.sort(key=lambda t: (t["start"], t["machine"] or "", t["id"]))
    return {"base_date": base_date, "settings": cfg, "tasks": tasks, "orders": order_rows,
            "machines": machine_rows, "materials": materials, "crew": crew, "kpi": kpi}


def material_projection(data, cfg, products, orders_by_id, first_start):
    """Stock in milli-units per day: consumption is booked on the day the order's first step starts."""
    horizon = cfg["horizon_days"]
    rows = []
    for mat in data["materials"]:
        use = [0] * horizon
        for oid, t in first_start.items():
            o = orders_by_id[oid]
            for line in products[o["product"]].get("bom", []):
                day = t // DAY
                if line["material"] == mat["id"] and day < horizon:
                    use[day] += o["qty"] * line["per_unit_milli"]
        incoming = [0] * horizon
        for d in data.get("deliveries", []):
            if d["material"] == mat["id"] and 0 <= d["day"] < horizon:
                incoming[d["day"]] += d["qty"] * 1000
        stock, level, first_short = mat["stock"] * 1000, [], None
        for day in range(horizon):
            stock += incoming[day] - use[day]
            level.append(stock)
            if first_short is None and stock < mat["reorder"] * 1000:
                first_short = day
        rows.append({"material": mat["id"], "stock_milli": level, "use_milli": use, "in_milli": incoming,
                     "first_short_day": first_short,
                     "order_by_day": None if first_short is None else first_short - mat["lead_days"]})
    return rows


def assign_crew(data, tasks, plant):
    """Greedy daily assignment: scarcest machine first, best skill, least versatile person."""
    need = {}
    for t in tasks:
        if t["machine"] is None:
            continue
        for a, _ in t["segments"]:
            need.setdefault(a // DAY, set()).add(t["machine"])
    ops = data["operators"]
    assign, gaps = {}, []
    for day in sorted(need):
        if not plant.is_workday(day):
            continue
        free = [o for o in ops if day not in o.get("off_days", [])]
        used, today = set(), {}
        todo = sorted(need[day], key=lambda m: (sum(1 for o in free if o["skills"].get(m, 0) > 0), m))
        for m in todo:
            cands = [o for o in free if o["id"] not in used and o["skills"].get(m, 0) > 0]
            cands.sort(key=lambda o: (-o["skills"][m], len(o["skills"]), o["id"]))
            if cands:
                today[m] = cands[0]["id"]
                used.add(cands[0]["id"])
            else:
                today[m] = None
                gaps.append({"day": day, "machine": m})
        assign[str(day)] = today
    return {"assign": assign, "gaps": gaps}
