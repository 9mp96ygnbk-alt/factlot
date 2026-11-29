"""Usage: python compare.py CASES.json TS.json PY.json — exits 1 on any difference."""

import collections
import json
import sys

cases, ts, py = (json.load(open(p)) for p in sys.argv[1:4])


def walk(a, b, path, out):
    if isinstance(a, dict) and isinstance(b, dict):
        # An input error carried inside a result (an item of calculate_batch): as for a whole-call error
        # (run_py.py and the TypeScript runner keep only the error type and the issue paths), the two SDKs
        # word their messages differently; the type, the paths and every other key must agree.
        nested_error = all({"message", "issues"} <= set(o) and isinstance(o["issues"], list) for o in (a, b))
        for k in sorted(set(a) | set(b)):
            if k == "producer":  # names the SDK that produced a fact; differs by design
                continue
            if nested_error and k == "message":
                continue
            if nested_error and k == "issues":
                walk([i.get("path") if isinstance(i, dict) else i for i in a[k]],
                     [i.get("path") if isinstance(i, dict) else i for i in b[k]], f"{path}.{k}", out)
                continue
            walk(a.get(k, "<missing>"), b.get(k, "<missing>"), f"{path}.{k}", out)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append((path, f"len {len(a)}", f"len {len(b)}"))
            return
        for i, (x, y) in enumerate(zip(a, b)):
            walk(x, y, f"{path}.{i}", out)
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        # JavaScript writes doubles below 1e21 without an exponent, so json.load reads a large
        # TypeScript result as an exact int; compare both as doubles.
        if float(a) != float(b):
            out.append((path, a, b))
    elif a != b:
        out.append((path, a, b))


bad = collections.Counter()
examples = {}
for c, t, y in zip(cases, ts, py):
    diffs = []
    if "tool" in c or ("draft" in c and "error" not in t and "error" not in y):
        walk(t, y, "", diffs)  # draft packs: the whole result, steps and warnings included
    elif ("error" in t) != ("error" in y):
        diffs.append(("error", t.get("error"), y.get("error")))
    else:
        walk(t.get("value"), y.get("value"), "value", diffs)
        if len(t.get("warnings", [])) != len(y.get("warnings", [])):
            diffs.append(("warnings", len(t.get("warnings", [])), len(y.get("warnings", []))))
    if diffs:
        key = c.get("calc") or c.get("rule") or c.get("draft") or c["tool"]
        bad[key] += 1
        examples.setdefault(key, (c.get("input", c.get("arguments")), diffs[:3]))
print(f"{len(cases)} cases, {sum(bad.values())} mismatched")
for calc, (inp, diffs) in examples.items():
    print(f"  {calc}: {diffs}\n    input: {json.dumps(inp)[:400]}")
sys.exit(1 if bad else 0)
