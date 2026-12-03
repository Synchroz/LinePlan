"""Recipe-driven table cleaning.

A recipe is a JSON document made by clicking through the web "Data prep" page (or written by hand).
`apply_recipe` replays it on any new file, so a messy export can be cleaned automatically every day.
docs/js/clean.js is a line-by-line port; tests/test_clean.py requires identical output from both.

Pipeline: drop empty rows -> per column: trim, case, value map, type parse -> outliers -> missing
values -> de-duplicate -> rename/reorder.
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
from datetime import date, timedelta
from pathlib import Path

WS = "[ \t\r\n\f\v ]"
MISSING = {"", "na", "n/a", "null", "none", "-", "--", "nan", "?", "#n/a"}
TRUE = {"true", "yes", "y", "1", "ya", "t", "benar", "ok"}
FALSE = {"false", "no", "n", "0", "tidak", "f", "salah"}
MONTHS = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "mei": 5, "jun": 6, "jul": 7, "aug": 8, "agu": 8,
          "ags": 8, "sep": 9, "oct": 10, "okt": 10, "nov": 11, "dec": 12, "des": 12}
DATE_FORMATS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD.MM.YYYY", "YYYYMMDD"]
TYPES = ["text", "category", "integer", "number", "date", "boolean"]

RE_YMD = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})")
RE_ABY = re.compile(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})")
RE_DMONY = re.compile(r"^(\d{1,2})[ -]([A-Za-z]{3,})\.?[ ,-]*(\d{2,4})")
RE_MONDY = re.compile(r"^([A-Za-z]{3,})\.?[ -](\d{1,2}),?[ -](\d{2,4})")
RE_COMPACT = re.compile(r"^(\d{4})(\d{2})(\d{2})$")
RE_NUM = re.compile(r"^[-+]?[0-9]+(\.[0-9]+)?$")
RE_NUM_TEXT = re.compile(r"^[-+]?(?:[A-Za-z$€£¥]{1,3}\.?)?[0-9.,]+(?:[A-Za-z%]{1,6}\.?)?$")


def trim(s: str) -> str:
    return re.sub(f"^{WS}+|{WS}+$", "", s)


def norm_key(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def title(s: str) -> str:
    return " ".join(w[:1].upper() + w[1:].lower() for w in s.split(" "))


def round_half_up(x: float, decimals: int = 0) -> float:
    f = 10 ** decimals
    return math.floor(x * f + 0.5) / f


def tidy_number(x):
    if isinstance(x, float) and x.is_integer() and abs(x) < 1e15:
        return int(x)
    return x


def parse_number(s: str, decimal: str = "auto", integer: bool = False):
    # a short currency/unit prefix or unit suffix is allowed ("Rp 12.500", "300 pcs"); codes like "P-112" are not numbers
    compact = re.sub(f"{WS}+", "", s)
    if not RE_NUM_TEXT.match(compact):
        return None
    t = re.sub(r"[^0-9,.+-]", "", compact)
    if not re.search(r"[0-9]", t) or not re.fullmatch(r"[-+]?[0-9,.]+", t):
        return None
    if decimal == ",":
        t = t.replace(".", "").replace(",", ".")
    elif decimal == ".":
        t = t.replace(",", "")
    elif "," in t and "." in t:
        t = t.replace(".", "").replace(",", ".") if t.rfind(",") > t.rfind(".") else t.replace(",", "")
    else:
        sep = "," if "," in t else "." if "." in t else None
        if sep:
            parts = t.split(sep)
            if len(parts) > 2 or (len(parts[1]) == 3 and (integer or sep == ",") and len(parts[0].lstrip("+-")) <= 3):
                t = t.replace(sep, "")
            else:
                t = t.replace(sep, ".")
    if not RE_NUM.match(t):
        return None
    v = float(t)
    return int(round_half_up(v)) if integer else tidy_number(v)


def days_in_month(y: int, m: int) -> int:
    if m == 2:
        return 29 if (y % 4 == 0 and y % 100 != 0) or y % 400 == 0 else 28
    return 30 if m in (4, 6, 9, 11) else 31


def valid(y, m, d):
    return (y, m, d) if 1 <= m <= 12 and 1 <= d <= days_in_month(y, m) and 1900 <= y <= 2200 else None


def full_year(y: str) -> int:
    return 2000 + int(y) if len(y) <= 2 else int(y)


def parse_date(s: str, order: str = "dmy"):
    if re.fullmatch(r"\d{5}(\.\d+)?", s):
        v = float(s)
        if 20000 <= v <= 80000:
            dt = date(1899, 12, 30) + timedelta(days=int(v))
            return (dt.year, dt.month, dt.day)
    m = RE_COMPACT.match(s)
    if m:
        return valid(int(m[1]), int(m[2]), int(m[3]))
    m = RE_YMD.match(s)
    if m:
        return valid(int(m[1]), int(m[2]), int(m[3]))
    m = RE_ABY.match(s)
    if m:
        a, b, y = int(m[1]), int(m[2]), full_year(m[3])
        return valid(y, b, a) if order == "dmy" else valid(y, a, b)
    m = RE_DMONY.match(s)
    if m and m[2][:3].lower() in MONTHS:
        return valid(full_year(m[3]), MONTHS[m[2][:3].lower()], int(m[1]))
    m = RE_MONDY.match(s)
    if m and m[1][:3].lower() in MONTHS:
        return valid(full_year(m[3]), MONTHS[m[1][:3].lower()], int(m[2]))
    return None


def detect_date_order(values) -> str:
    seen_b = False
    for s in values:
        m = RE_ABY.match(s)
        if m and int(m[1]) > 12:
            return "dmy"
        if m and int(m[2]) > 12:
            seen_b = True
    return "mdy" if seen_b else "dmy"


def format_date(ymd, fmt: str) -> str:
    y, m, d = ymd
    return (fmt.replace("YYYY", f"{y:04d}").replace("MM", f"{m:02d}").replace("DD", f"{d:02d}"))


def as_text(v) -> str:
    if v is None:
        return ""
    if v is True:
        return "true"
    if v is False:
        return "false"
    return str(v) if not isinstance(v, float) else repr(v)


def quantile(sorted_vals, q):
    pos = (len(sorted_vals) - 1) * q
    lo = math.floor(pos)
    hi = min(lo + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def mean(vals):
    tot = 0.0
    for v in vals:  # plain left-to-right sum, like the JS port (Python 3.12 sum() is compensated)
        tot += v
    return tot / len(vals)


def mode(vals):
    counts, first = {}, {}
    for i, v in enumerate(vals):
        k = as_text(v)
        counts[k] = counts.get(k, 0) + 1
        first.setdefault(k, (i, v))
    best = min(counts, key=lambda k: (-counts[k], first[k][0]))
    return first[best][1]


def convert(raw: str, col: dict, cfg: dict, date_order: str):
    """Returns (value, was_missing, was_invalid, was_mapped)."""
    s = raw
    if cfg.get("trim", True):
        s = trim(s)
    if cfg.get("collapse_spaces", True):
        s = re.sub(f"{WS}+", " ", s)
    if s.lower() in MISSING:
        return None, True, False, False
    typ = col.get("type", "text")
    case = col.get("case", "none")
    if typ in ("text", "category"):
        s = s.upper() if case == "upper" else s.lower() if case == "lower" else title(s) if case == "title" else s
    mapped = False
    vmap = col.get("map") or {}
    if norm_key(s) in vmap:
        s, mapped = vmap[norm_key(s)], True
    if typ in ("text", "category"):
        return s, False, False, mapped
    if typ in ("integer", "number"):
        v = parse_number(s, col.get("decimal", "auto"), typ == "integer")
        if v is not None and typ == "number" and col.get("decimals") is not None:
            v = tidy_number(round_half_up(v, col["decimals"]))
    elif typ == "date":
        ymd = parse_date(s, date_order)
        v = format_date(ymd, col.get("date_format", "YYYY-MM-DD")) if ymd else None
    elif typ == "boolean":
        low = s.lower()
        v = True if low in TRUE else False if low in FALSE else None
    else:
        raise ValueError(f"unknown type {typ!r}; use one of {TYPES}")
    return v, False, v is None, mapped


def apply_recipe(table, recipe: dict):
    """`table` is a list of rows, the first row being the header. Returns (output, report)."""
    header = [trim(str(h)) for h in table[0]] if table else []
    body = [[("" if c is None else str(c)) for c in r] for r in table[1:]]
    width = len(header)
    body = [(r + [""] * width)[:width] for r in body]
    rows_in = len(body)
    report = {"rows_in": rows_in, "empty_rows": 0, "outlier_rows": 0, "missing_rows": 0,
              "duplicate_rows": 0, "columns": [], "log": []}
    if recipe.get("drop_empty_rows", True):
        kept = [r for r in body if any(trim(c) for c in r)]
        report["empty_rows"] = len(body) - len(kept)
        body = kept

    lookup = {h.lower(): i for i, h in reversed(list(enumerate(header)))}
    cols = []
    for col in recipe["columns"]:
        idx = lookup.get(trim(col["source"]).lower())
        if idx is None:
            raise ValueError(f'column "{col["source"]}" not found in the file')
        cols.append((col, idx))

    values, stats = [], []
    for col, idx in cols:
        order = col.get("date_order", "auto")
        if col.get("type") == "date" and order == "auto":
            order = detect_date_order([trim(r[idx]) for r in body])
        st = {"name": col.get("name") or col["source"], "date_order": order if col.get("type") == "date" else None,
              "missing": 0, "invalid": 0, "mapped": 0, "clipped": 0, "filled": 0, "changed": 0}
        vals = []
        for r in body:
            v, miss, bad, mapped = convert(r[idx], col, recipe, order)
            st["missing"] += miss
            st["invalid"] += bad
            st["mapped"] += mapped
            vals.append(v)
        values.append(vals)
        stats.append(st)

    drop = [False] * len(body)
    for (col, _), vals, st in zip(cols, values, stats):
        how = col.get("outliers", "keep")
        if col.get("type") not in ("integer", "number") or how == "keep":
            continue
        nums = sorted(v for v in vals if v is not None)
        if len(nums) < 4:
            continue
        q1, q3 = quantile(nums, 0.25), quantile(nums, 0.75)
        k = col.get("outlier_k", 3)  # 3 x IQR flags only far-out values; 1.5 is the textbook "mild" fence
        lo, hi = q1 - k * (q3 - q1), q3 + k * (q3 - q1)
        st["bounds"] = [tidy_number(lo), tidy_number(hi)]
        for i, v in enumerate(vals):
            if v is None or lo <= v <= hi:
                continue
            if how == "drop":
                drop[i] = True
            else:
                c = lo if v < lo else hi
                vals[i] = int(round_half_up(c)) if col["type"] == "integer" else tidy_number(c)
                st["clipped"] += 1
    report["outlier_rows"] = sum(drop)
    keep_idx = [i for i in range(len(body)) if not drop[i]]

    drop = {i: False for i in keep_idx}
    for (col, _), vals, st in zip(cols, values, stats):
        how = col.get("missing", "keep")
        present = [vals[i] for i in keep_idx if vals[i] is not None]
        fill = None
        if how in ("mean", "median") and col.get("type") in ("integer", "number") and present:
            if how == "mean":
                fill = mean(present)
            else:
                s = sorted(present)
                n = len(s)
                fill = s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2
            fill = int(round_half_up(fill)) if col["type"] == "integer" else tidy_number(
                round_half_up(fill, col["decimals"]) if col.get("decimals") is not None else fill)
        elif how == "mode" and present:
            fill = mode(present)
        elif how == "fill":
            v, _, bad, _ = convert(str(col.get("fill", "")), dict(col, map={}), recipe, st["date_order"] or "dmy")
            fill = str(col.get("fill", "")) if bad or v is None else v
        for i in keep_idx:
            if vals[i] is None:
                if how == "drop":
                    drop[i] = True
                elif fill is not None:
                    vals[i] = fill
                    st["filled"] += 1
    report["missing_rows"] = sum(drop.values())
    keep_idx = [i for i in keep_idx if not drop[i]]

    names = [st["name"] for st in stats]
    out = [[values[c][i] for c in range(len(cols))] for i in keep_idx]
    src = [[body[i][idx] for _, idx in cols] for i in keep_idx]
    mode_d = recipe.get("dedupe", "none")
    if mode_d != "none":
        key_cols = ([names.index(k) for k in recipe.get("dedupe_key", []) if k in names]
                    if mode_d == "key" else list(range(len(names))))
        seen, rows2, src2 = set(), [], []
        for r, s in zip(out, src):
            k = json.dumps([as_text(r[c]) for c in key_cols])
            if k in seen:
                continue
            seen.add(k)
            rows2.append(r)
            src2.append(s)
        report["duplicate_rows"] = len(out) - len(rows2)
        out, src = rows2, src2
    for c, st in enumerate(stats):
        st["changed"] = sum(1 for r, s in zip(out, src) if as_text(r[c]) != s[c])
    report["columns"] = stats
    report["rows_out"] = len(out)
    report["log"] = make_log(report)
    return {"columns": names, "rows": out}, report


def make_log(rep):
    lines = []
    for key, label in (("empty_rows", "empty rows removed"), ("outlier_rows", "rows removed as outliers"),
                       ("missing_rows", "rows removed for missing required values"),
                       ("duplicate_rows", "duplicate rows removed")):
        if rep[key]:
            lines.append(f"{rep[key]} {label}")
    for st in rep["columns"]:
        parts = [f"{st[k]} {k}" for k in ("invalid", "mapped", "clipped", "filled", "changed") if st[k]]
        if parts:
            lines.append(f'{st["name"]}: ' + ", ".join(parts))
    return lines


def read_table(path: Path):
    text = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() == ".json":
        rows = json.loads(text)
        header = list(dict.fromkeys(k for r in rows for k in r))
        return [header] + [[as_text(r.get(h)) for h in header] for r in rows]
    first = text.splitlines()[0] if text else ""
    delim = max([",", ";", "\t"], key=first.count)
    return [r for r in csv.reader(io.StringIO(text), delimiter=delim)]


def write_table(result, path: Path):
    if path.suffix.lower() == ".json":
        rows = [dict(zip(result["columns"], r)) for r in result["rows"]]
        path.write_text(json.dumps(rows, indent=1, ensure_ascii=False), encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(result["columns"])
        for r in result["rows"]:
            w.writerow([as_text(v) for v in r])
