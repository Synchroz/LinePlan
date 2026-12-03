import unittest

from helpers import HAS_NODE, load, run_node

from lineplan.ml import predict_ratio

try:
    import sklearn  # noqa: F401
    HAS_SKLEARN = True
except ImportError:
    HAS_SKLEARN = False


class ModelFileTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = load("model.json")

    def test_boosting_beats_standard_times(self):
        m = {r["model"]: r for r in self.model["metrics"]}
        self.assertLess(m["Gradient boosting"]["mape_pct"], m["Standard time"]["mape_pct"])

    def test_planted_slow_press_is_learned(self):
        # averaged over families and batch sizes: one cell can have few jobs on a press
        gaps = [predict_ratio(self.model, dict(row, machine="PRS-3")) - predict_ratio(self.model, dict(row, machine="PRS-2"))
                for row in ({"qty": q, "operator_level": 2, "shift": "AM", "family": f}
                            for q in (100, 400, 800) for f in ("F-A", "F-B", "F-C", "F-D", "F-E"))]
        self.assertGreater(sum(gaps) / len(gaps), 0.08)  # planted: +12 %


@unittest.skipUnless(HAS_SKLEARN, "scikit-learn not installed")
class ExportTest(unittest.TestCase):
    def test_json_trees_match_sklearn(self):
        import numpy as np
        from sklearn.ensemble import GradientBoostingRegressor

        from lineplan.ml import encode, export_tree
        rows = load("history.json")[:400]
        names = ["qty", "operator_level", "pm_shift", "machine=PRS-3"]
        X = np.array([encode(r, names) for r in rows], dtype=float)
        y = [r["actual_min"] / r["planned_min"] for r in rows]
        gb = GradientBoostingRegressor(n_estimators=20, max_depth=3, random_state=0).fit(X, y)
        model = {"features": names, "learning_rate": gb.learning_rate, "init": float(gb.init_.constant_[0][0]),
                 "trees": [export_tree(e[0]) for e in gb.estimators_]}
        for r, want in zip(rows[:50], gb.predict(X[:50])):
            self.assertAlmostEqual(predict_ratio(model, r), want, places=9)


@unittest.skipUnless(HAS_NODE, "node not installed")
class ScoringParityTest(unittest.TestCase):
    def test_js_scores_like_python(self):
        model, data = load("model.json"), load("demo.json")
        rows = [{"qty": q, "operator_level": lv, "shift": s, "machine": m["id"], "family": f}
                for q in (60, 400) for lv in (1, 3) for s in ("AM", "PM")
                for m in data["machines"] for f in ("F-A", "F-D")]
        js = run_node("run_engine.js", {"data": data, "settings": {}, "base_date": "2026-12-07",
                                        "model": model, "rows": rows})
        self.assertEqual(js["ratios"], [predict_ratio(model, r) for r in rows])


if __name__ == "__main__":
    unittest.main()
