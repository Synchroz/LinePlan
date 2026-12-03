import json
import threading
import unittest
import urllib.request
from functools import partial
from http.server import ThreadingHTTPServer

from lineplan.server import DOCS, Handler


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(DOCS)))
        cls.url = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def post(self, path, obj):
        req = urllib.request.Request(self.url + path, json.dumps(obj).encode(), {"Content-Type": "application/json"})
        return json.loads(urllib.request.urlopen(req).read())

    def test_schedule_endpoint(self):
        res = self.post("/api/schedule", {"settings": {"strategy": "edd"}, "base_date": "2026-12-07"})
        self.assertEqual(res["settings"]["strategy"], "edd")
        self.assertTrue(res["orders"])

    def test_clean_endpoint(self):
        res = self.post("/api/clean", {"table": [["Qty"], [" 1.200 pcs "], ["n/a"]],
                                       "recipe": {"columns": [{"source": "Qty", "type": "integer", "missing": "drop"}]}})
        self.assertEqual(res["result"]["rows"], [[1200]])

    def test_static_page(self):
        html = urllib.request.urlopen(self.url + "/").read().decode()
        self.assertIn("LinePlan", html)


if __name__ == "__main__":
    unittest.main()
