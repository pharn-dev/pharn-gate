"""Recompute every replay's result with the final rules from the stored base cases and the head JUnit.

python3 -I analyze.py <results-dir> <label-glob>
Rules (as in swapCheck.ts after b85d343a, plus the crash-as-proof variant):
  a base case counts when the same test passed on the head (load errors and missing-api always count, as cannot-run)
  strict:  proof if any assertion; else do-not-detect if any passed and no crash; else no-proof
  crash:   proof if any assertion or crash; else do-not-detect if any passed; else no-proof
"""
import collections
import glob
import json
import os
import re
import sys

d, pat = sys.argv[1], sys.argv[2]


def head_passed(xml_path):
    ids = set()
    if not os.path.exists(xml_path):
        return None
    text = open(xml_path, encoding="utf8").read()
    for m in re.finditer(r"<testcase\b([^>]*?)(/>|>([\s\S]*?)</testcase>)", text):
        attrs = m.group(1)
        body = m.group(3) or ""
        if re.search(r"<(failure|error|skipped)\b", body):
            continue
        cn = re.search(r'\sclassname="([^"]*)"', attrs)
        nm = re.search(r'\sname="([^"]*)"', attrs)
        unesc = lambda s: s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'").replace("&amp;", "&")
        ids.add((unesc(cn.group(1) if cn else ""), unesc(nm.group(1) if nm else "")))
    return ids


def reclass(c):
    o = c["outcome"]
    if o == "crash" and re.search(r"\bENOENT\b|FileNotFoundError", c["message"]):
        return "missing-api"
    if o == "crash" and (c["type"] == "TestTimeoutError" or re.search(r"timed out", c["message"])):
        return "timeout"
    return o


for f in sorted(glob.glob(os.path.join(d, pat + ".json"))):
    lab = os.path.basename(f)[:-5]
    r = json.load(open(f))
    commit_label = lab.split(".")[0]
    hp = head_passed(os.path.join(d, commit_label + ".head.xml"))
    cnt = collections.Counter()
    for c in r["base"]:
        o = reclass(c)
        if o in ("load-error", "missing-api"):
            cnt["cannot-run"] += 1
        elif hp is None or (c["classname"], c["name"]) in hp:
            cnt[o] += 1
        else:
            cnt["not-passed-on-head:" + o] += 1
    if not r["changedTests"]:
        strict = crash = "not-applicable"
    else:
        strict = "proof" if cnt["assertion"] else ("tests-do-not-detect-change" if cnt["passed"] and not cnt["crash"] and not cnt["timeout"] else "no-proof")
        crash = "proof" if cnt["assertion"] or cnt["crash"] else ("tests-do-not-detect-change" if cnt["passed"] and not cnt["timeout"] else "no-proof")
    t = r["timings"]
    print(json.dumps({"label": lab, "strict": strict, "crashAsProof": crash, "counts": dict(cnt), "silent": r["silent"],
                      "changedTests": len(r["changedTests"]), "laidOver": len(r["laidOver"]), "timings": t}))
