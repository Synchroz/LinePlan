import unittest

from helpers import HAS_NODE, load, run_node

QUESTIONS = ["ORD-1004 kapan selesai?", "1004", "which orders are late?", "apa yang telat minggu ini", "遅れている注文は？",
             "OP-03 hari ini di mana?", "PRS-3", "bahan kurang", "waktu setup", "apa yang dikerjakan hari ini?", "cuaca besok", ""]


@unittest.skipUnless(HAS_NODE, "node not installed")
class AskTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.r = run_node("run_ask.js", {"base": "2026-12-07", "now": 600, "questions": QUESTIONS})
        cls.a = dict(zip(QUESTIONS, cls.r["answers"]))

    def test_intents_in_three_languages(self):
        got = {q: a["intent"] for q, a in self.a.items()}
        self.assertEqual(got, {
            "ORD-1004 kapan selesai?": "order", "1004": "order", "which orders are late?": "late",
            "apa yang telat minggu ini": "late", "遅れている注文は？": "late", "OP-03 hari ini di mana?": "operator",
            "PRS-3": "machine", "bahan kurang": "material", "waktu setup": "setup",
            "apa yang dikerjakan hari ini?": "today", "cuaca besok": "unknown", "": "help"})

    def test_answers_match_the_schedule(self):
        kpi = self.r["kpi"]
        late = self.a["which orders are late?"]
        self.assertEqual((late["late"], late["risk"], late["total"]), (kpi["late"], kpi["risk"], kpi["late"] + kpi["risk"]))
        self.assertTrue(all(r["status"] != "ok" for r in late["rows"]))
        self.assertEqual(self.a["1004"]["id"], "ORD-1004")
        self.assertEqual(self.a["waktu setup"]["minutes"], kpi["setup_minutes"])
        op = self.a["OP-03 hari ini di mana?"]
        self.assertEqual(op["machine"], next((m for m, o in self.r["crew"].items() if o == "OP-03"), None))
        skills = {o["id"]: sorted(o["skills"]) for o in load("demo.json")["operators"]}
        self.assertEqual(sorted(op["skills"]), skills["OP-03"])


if __name__ == "__main__":
    unittest.main()
