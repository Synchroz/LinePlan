import unittest

from helpers import DATA_DIR, HAS_NODE, load, roundtrip, run_node

from lineplan.clean import apply_recipe, parse_date, parse_number, read_table


class ParserTest(unittest.TestCase):
    def test_numbers(self):
        cases = [("1,200", True, 1200), ("1.200", True, 1200), ("1.200", False, 1.2), ("1,5", False, 1.5),
                 ("1.234,56", False, 1234.56), ("1,234.56", False, 1234.56), ("300 pcs", True, 300),
                 ("Rp 12.500", True, 12500), ("-7", True, -7), ("abc", True, None), ("1-2", True, None),
                 ("ORD-1001", True, None), ("P-112", True, None), ("$1,200", True, 1200), ("12.5%", False, 12.5)]
        for s, integer, want in cases:
            self.assertEqual(parse_number(s, "auto", integer), want, s)

    def test_dates(self):
        self.assertEqual(parse_date("2026-01-07"), (2026, 1, 7))
        self.assertEqual(parse_date("07/01/2026", "dmy"), (2026, 1, 7))
        self.assertEqual(parse_date("07/01/2026", "mdy"), (2026, 7, 1))
        self.assertEqual(parse_date("12.1.26"), (2026, 1, 12))
        self.assertEqual(parse_date("19 Jan 2026"), (2026, 1, 19))
        self.assertEqual(parse_date("Des 3, 2026"), (2026, 12, 3))
        self.assertEqual(parse_date("46029"), (2026, 1, 7))  # Excel serial
        self.assertIsNone(parse_date("31/02/2026"))


class RecipeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.table = read_table(DATA_DIR / "messy_orders.csv")
        cls.recipe = load("messy_orders.recipe.json")
        cls.out, cls.rep = apply_recipe(cls.table, cls.recipe)

    def test_sample_is_cleaned(self):
        cols = self.out["columns"]
        ids = [r[cols.index("order_id")] for r in self.out["rows"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(all(i.startswith("ORD-") for i in ids))
        self.assertNotIn("ORD-1999", ids)  # the 999999 qty outlier
        customers = {r[cols.index("customer")] for r in self.out["rows"]}
        self.assertTrue(customers <= {f"Customer {c}" for c in "ABCDEF"} | {"Unknown"}, customers)
        self.assertTrue(all(isinstance(r[cols.index("qty")], int) for r in self.out["rows"]))

    def test_report_counts_add_up(self):
        r = self.rep
        self.assertEqual(r["rows_in"] - r["empty_rows"] - r["outlier_rows"] - r["missing_rows"] - r["duplicate_rows"],
                         r["rows_out"])

    def test_missing_column_is_a_clear_error(self):
        with self.assertRaisesRegex(ValueError, "not found"):
            apply_recipe(self.table, {"columns": [{"source": "Nope"}]})


@unittest.skipUnless(HAS_NODE, "node not installed")
class CleanParityTest(unittest.TestCase):
    def test_python_and_js_agree(self):
        csv_text = (DATA_DIR / "messy_orders.csv").read_text(encoding="utf-8")
        table = read_table(DATA_DIR / "messy_orders.csv")
        recipe = load("messy_orders.recipe.json")
        variants = [recipe,
                    dict(recipe, dedupe="rows", columns=[dict(c, missing="mean", outliers="clip", outlier_k=1.5)
                                                         if c["name"] == "qty" else c for c in recipe["columns"]]),
                    dict(recipe, columns=[dict(c, date_format="DD.MM.YYYY", date_order="mdy") if c["name"] == "due_date"
                                          else dict(c, missing="mode") if c["name"] == "customer" else c
                                          for c in recipe["columns"]])]
        for i, rec in enumerate(variants):
            js = run_node("run_clean.js", {"csv": csv_text, "recipe": rec})
            self.assertEqual(js["parsed"], table)
            out, rep = apply_recipe(table, rec)
            self.assertEqual(js["result"], roundtrip(out), i)
            self.assertEqual(js["report"], roundtrip(rep), i)


if __name__ == "__main__":
    unittest.main()
