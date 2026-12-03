import json
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "docs" / "data"
HAS_NODE = shutil.which("node") is not None


def load(name):
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


def run_node(script, request):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
        json.dump(request, f)
    try:
        out = subprocess.run(["node", str(ROOT / "tools" / script), f.name],
                             capture_output=True, text=True, check=True, encoding="utf-8").stdout
    finally:
        Path(f.name).unlink()
    return json.loads(out)


def roundtrip(obj):
    return json.loads(json.dumps(obj))
