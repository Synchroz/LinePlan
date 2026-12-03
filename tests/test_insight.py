import unittest

from helpers import HAS_NODE, load, run_node


@unittest.skipUnless(HAS_NODE, "node not installed")
class InsightTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.r = run_node("run_insight.js", {"base": "2026-12-07"})
        cls.data = load("demo.json")

    def test_compare_counts_and_reasons_agree_with_the_plans(self):
        c = self.r["compare"]
        self.assertEqual(c["earlier"] + c["later"] + c["same"], len(c["rows"]))
        kpi = {k["key"]: k for k in c["kpi"]}
        self.assertEqual(kpi["late"]["prog"], self.r["prog_kpi"]["late"])
        self.assertEqual(kpi["late"]["plan"], self.r["plan_kpi"]["late"])
        for row in c["rows"]:
            for why in row["reasons"]:
                self.assertGreaterEqual(why.get("d", 0), 0, why)
            if row["dEnd"] > 0:
                self.assertTrue(any(w["code"].startswith("later") for w in row["reasons"]), row)

    def test_evaluation_uses_only_held_out_days(self):
        ev, model = self.r["eval"], load("model.json")
        self.assertTrue(all(d["day"] >= model["test_from_day"] for d in ev["days"]))
        self.assertEqual(sum(d["jobs"] for d in ev["days"]), model["test_rows"])
        self.assertLess(ev["mlErrPct"], ev["stdErrPct"])

    def test_learned_curing_backtest_and_plan(self):
        cure = self.r["cure"]
        b = cure["backtest"]
        self.assertGreater(b["learnedWithin"], b["stdWithin"])  # planted: recent lots cure longer
        self.assertEqual(len(self.r["cured_waits"]), len(self.r["base_waits"]))
        self.assertGreater(sum(self.r["cured_waits"]), sum(self.r["base_waits"]))
        self.assertTrue(all(w % 5 == 0 for w in self.r["cured_waits"]))

    def test_data_check_finds_the_planted_issues(self):
        found = {(c["code"], c["id"]) for c in self.r["checks"]}
        self.assertIn(("unknownProduct", "ORD-1042"), found)
        self.assertIn(("duplicate", "ORD-1041"), found)
        self.assertEqual([c["sev"] for c in self.r["checks"]], sorted((c["sev"] for c in self.r["checks"]), key=["error", "warn"].index))

    def test_plan_diff_sees_curing_change(self):
        d = self.r["diff"]
        self.assertFalse(d["added"] or d["removed"])
        self.assertTrue(d["later"])  # longer curing pushes some orders back

    def test_crew_suggestion_uses_each_person_once(self):
        people = [s["suggested"]["operator"] for s in self.r["crew"].values() if s["suggested"]]
        self.assertEqual(len(people), len(set(people)))
        skills = {o["id"]: o["skills"] for o in self.data["operators"]}
        for machine, s in self.r["crew"].items():
            if s["suggested"]:
                self.assertIn(machine, skills[s["suggested"]["operator"]])

    def test_rush_promise_is_not_later_than_normal(self):
        p = self.r["promise"]
        self.assertTrue(p["normal"]["placeable"] and p["rush"]["placeable"])
        self.assertLessEqual(p["rush"]["end"], p["normal"]["end"])


if __name__ == "__main__":
    unittest.main()
