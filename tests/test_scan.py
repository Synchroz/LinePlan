import json
import unittest

from helpers import DATA_DIR, HAS_NODE, run_node

from lineplan.engine import schedule

MIN = 60000
ROUTES = {"ORD-1": [{"group": "CUT", "machine": "CUT-1"}, {"group": "CUR", "machine": None}],
          "ORD-2": [{"group": "PRS", "machine": "PRS-2"}]}


@unittest.skipUnless(HAS_NODE, "node not installed")
class ScanSequenceTest(unittest.TestCase):
    def test_scans_walk_the_routing_and_reject_mistakes(self):
        scans = [["ord-1", "PRS", 0],             # wrong station: next event of ORD-1 is at CUT
                 [" ord-1 ", "CUT", 1 * MIN],     # step 1 start
                 ["ORD-1", "CUT", 1 * MIN + 500],  # same label read again by the trigger
                 ["ORD-9", "", 2 * MIN],          # not in the plan
                 ["ORD-1", "CUT", 30 * MIN],      # step 1 finish
                 ["ORD-1", "", 31 * MIN],         # step 2 start (any station)
                 ["ORD-1", "CUR", 90 * MIN],      # step 2 finish
                 ["ORD-1", "", 95 * MIN]]         # nothing left
        res = run_node("run_scan.js", {"routes": ROUTES, "scans": scans})
        got = [r["event"]["kind"] + str(r["event"]["step"]) if r["ok"] else r["reason"] for r in res["results"]]
        self.assertEqual(got, ["station", "start0", "double", "unknown", "finish0", "start1", "finish1", "done"])
        self.assertEqual(res["results"][0]["expected"], "CUT")
        p = res["progress"]["ORD-1"]
        self.assertTrue(p["done"])
        self.assertEqual([(s["start"], s["end"]) for s in p["steps"]], [(1, 30), (31, 90)])
        self.assertEqual(res["progress"]["ORD-2"]["scans"], 0)


@unittest.skipUnless(HAS_NODE, "node not installed")
class Code128Test(unittest.TestCase):
    def test_symbols_and_checksum(self):
        res = run_node("run_scan.js", {"code128": "ORD-1004"})["code128"]
        table = res["table"]
        self.assertEqual(len(set(table)), 107)
        for pattern in table[:106]:
            widths = [int(c) for c in pattern]
            self.assertEqual(sum(widths), 11, pattern)
            self.assertEqual(sum(widths[0::2]) % 2, 0, pattern)  # bars cover an even number of modules
        values = res["values"]
        data = [ord(c) - 32 for c in "ORD-1004"]
        self.assertEqual(values[:-2], [104] + data)
        self.assertEqual(values[-2], (104 + sum(v * i for i, v in enumerate(data, 1))) % 103)
        self.assertEqual(values[-1], 106)
        self.assertEqual(sum(res["widths"]), 11 * (len(values) - 1) + 13)


@unittest.skipUnless(HAS_NODE, "node not installed")
class DemoScansTest(unittest.TestCase):
    def test_simulated_scans_respect_time_and_routing(self):
        data = json.loads((DATA_DIR / "demo.json").read_text(encoding="utf-8"))
        res = schedule(data, {}, "2026-01-05")
        now = 14 * 60 + 30
        req = {"demo": {"orders": res["orders"], "now": now, "base": 0, "seed": 42}}
        a, b = run_node("run_scan.js", req)["demo"], run_node("run_scan.js", req)["demo"]
        self.assertEqual(a, b)
        self.assertTrue(a)
        self.assertTrue(all(e["at"] <= now * MIN for e in a))
        by_order = {}
        for e in a:
            by_order.setdefault(e["code"], []).append(e)
        for evs in by_order.values():
            evs.sort(key=lambda e: (e["step"], e["kind"] == "finish"))
            self.assertEqual([(e["step"], e["kind"]) for e in evs],
                             [(i // 2, "finish" if i % 2 else "start") for i in range(len(evs))])
            self.assertEqual([e["at"] for e in evs], sorted(e["at"] for e in evs))


if __name__ == "__main__":
    unittest.main()
