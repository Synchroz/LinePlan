"""Standard-library server: static demo from docs/ plus a JSON API backed by the Python modules.

GET  /api/health             -> {"ok": true}
GET  /api/demo               -> the demo dataset
POST /api/schedule           -> body {"data"?, "settings"?, "base_date"?, "ml"?}; returns the schedule
POST /api/clean              -> body {"table": [[header...], [row...]], "recipe": {...}}; returns {"result", "report"}
"""
from __future__ import annotations

import json
from datetime import date
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .clean import apply_recipe
from .engine import schedule

DOCS = Path(__file__).resolve().parent.parent / "docs"
MAX_BODY = 5_000_000


def load(name):
    return json.loads((DOCS / "data" / name).read_text(encoding="utf-8"))


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # edits to docs/ should show on the next reload during local development
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/health":
            return self._json(200, {"ok": True})
        if self.path == "/api/demo":
            return self._json(200, load("demo.json"))
        return super().do_GET()

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        if size > MAX_BODY:
            return self._json(413, {"error": "body too large"})
        try:
            req = json.loads(self.rfile.read(size) or b"{}")
            if self.path == "/api/schedule":
                data = req.get("data") or load("demo.json")
                pct = None
                if req.get("ml"):
                    from .ml import duration_pct_for
                    pct = duration_pct_for(load("model.json"), data)
                return self._json(200, schedule(data, req.get("settings"),
                                                 req.get("base_date") or date.today().isoformat(), pct))
            if self.path == "/api/clean":
                result, report = apply_recipe(req["table"], req["recipe"])
                return self._json(200, {"result": result, "report": report})
        except (ValueError, KeyError, TypeError, IndexError) as e:
            return self._json(400, {"error": str(e)})
        return self._json(404, {"error": "not found"})


def serve(port: int = 8000, host: str = "127.0.0.1"):
    httpd = ThreadingHTTPServer((host, port), partial(Handler, directory=str(DOCS)))
    shown = "<this computer's IP>" if host == "0.0.0.0" else host
    print(f"LinePlan demo on http://{shown}:{port}  (Ctrl+C to stop)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
