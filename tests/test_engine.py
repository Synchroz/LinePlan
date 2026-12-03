import unittest

from helpers import HAS_NODE, load, roundtrip, run_node

from lineplan.engine import DAY, Calendar, schedule
from lineplan.generator import generate

BASE = "2026-12-07"  # a Monday


class CalendarTest(unittest.TestCase):
    def setUp(self):
        self.cal = Calendar(0, [[480, 720], [780, 1035]], [0, 1, 2, 3, 4])

    def test_skips_lunch_break(self):
        self.assertEqual(self.cal.allocate(660, 120), [[660, 720], [780, 840]])

    def test_friday_overflow_lands_on_monday(self):
        segs = self.cal.allocate(4 * DAY + 1035 - 30, 60)
        self.assertEqual(segs[-1], [7 * DAY + 480, 7 * DAY + 510])

    def test_machine_down_day(self):
        cal = Calendar(0, [[480, 720]], [0, 1, 2, 3, 4], off_days=[0])
        self.assertEqual(cal.allocate(0, 10), [[DAY + 480, DAY + 490]])

    def test_nth_workday_skips_weekend(self):
        self.assertEqual(Calendar(3, [[480, 720]], [0, 1, 2, 3, 4]).nth_workday(2), 4)  # Thu, Fri, Mon


class ScheduleInvariants(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = generate(7)
        cls.res = {s: schedule(cls.data, {"strategy": s}, BASE) for s in ("edd", "campaign")}

    def test_every_order_scheduled_once(self):
        for res in self.res.values():
            placed = sorted(r["id"] for r in res["orders"])
            self.assertEqual(placed, sorted(set(o["id"] for o in self.data["orders"]) - set(res["kpi"]["unplaceable"])))
            self.assertEqual(res["kpi"]["unplaceable"], ["ORD-1042"])  # the planted unknown product

    def test_pin_moves_a_step_to_the_planner_machine(self):
        orders = [dict(o, pin=self.data["planner"]["pins"].get(o["id"], {})) for o in self.data["orders"]]
        res = schedule(dict(self.data, orders=orders), {"strategy": "edd"}, BASE)
        pins = self.data["planner"]["pins"]
        for t in res["tasks"]:
            want = pins.get(t["order"], {}).get(str(t["step"]))
            if want:
                self.assertEqual(t["machine"], want, t["id"])

    def test_no_overlap_per_machine(self):
        for res in self.res.values():
            by = {}
            for t in res["tasks"]:
                if t["machine"]:
                    by.setdefault(t["machine"], []).extend(t["segments"])
            for segs in by.values():
                segs.sort()
                for (_, b1), (a2, _) in zip(segs, segs[1:]):
                    self.assertLessEqual(b1, a2)

    def test_steps_follow_routing_order(self):
        products = {p["id"]: p for p in self.data["products"]}
        orders = {o["id"]: o for o in self.data["orders"]}
        for r in self.res["campaign"]["orders"]:
            route = products[orders[r["id"]]["product"]]["routing"]
            self.assertEqual([s["group"] for s in r["steps"]], [s["group"] for s in route])
            for a, b in zip(r["steps"], r["steps"][1:]):
                self.assertLessEqual(a["end"], b["start"])

    def test_only_eligible_machines(self):
        products = {p["id"]: p for p in self.data["products"]}
        orders = {o["id"]: o for o in self.data["orders"]}
        group_of = {m["id"]: m["group"] for m in self.data["machines"]}
        for t in self.res["campaign"]["tasks"]:
            step = products[orders[t["order"]]["product"]]["routing"][t["step"]]
            if t["machine"]:
                self.assertEqual(group_of[t["machine"]], step["group"])
                if "machines" in step:
                    self.assertIn(t["machine"], step["machines"])

    def test_campaign_reduces_family_changes(self):
        self.assertLess(self.res["campaign"]["kpi"]["family_changes"], self.res["edd"]["kpi"]["family_changes"])

    def test_crew_one_machine_per_person_per_day(self):
        for day, row in self.res["campaign"]["crew"]["assign"].items():
            people = [p for p in row.values() if p]
            self.assertEqual(len(people), len(set(people)), day)

    def test_unknown_product_is_reported_not_crashing(self):
        data = dict(self.data, orders=self.data["orders"] + [
            {"id": "ORD-X", "customer": "Customer A", "product": "NOPE", "qty": 5, "due_day": 3, "rush": False}])
        self.assertIn("ORD-X", schedule(data, {}, BASE)["kpi"]["unplaceable"])


@unittest.skipUnless(HAS_NODE, "node not installed")
class ParityTest(unittest.TestCase):
    """The browser demo must show exactly what the Python engine computes."""

    def test_python_and_js_agree(self):
        data = load("demo.json")
        model = load("model.json")
        from lineplan.ml import duration_pct_for
        cases = [{"strategy": "edd"}, {"strategy": "campaign"},
                 {"strategy": "campaign", "machine_down": {"PRS-2": [1, 2]}, "holidays": [3]}]
        pinned = dict(data, orders=[dict(o, pin=data["planner"]["pins"].get(o["id"], {})) for o in data["orders"]])
        for base in (BASE, "2026-12-10"):
            for settings in cases:
                for use_model in (False, True):
                    d = pinned if settings["strategy"] == "edd" else data
                    req = {"data": d, "settings": settings, "base_date": base}
                    if use_model:
                        req["model"] = model
                    js = run_node("run_engine.js", req)
                    pct = duration_pct_for(model, d) if use_model else None
                    self.assertEqual(js["duration_pct"], pct)
                    self.assertEqual(js["schedule"], roundtrip(schedule(d, settings, base, pct)),
                                     (base, settings, use_model))


if __name__ == "__main__":
    unittest.main()
