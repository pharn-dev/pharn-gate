# The P15 verdicts of a precision-corpus run (docs/PRECISION.md, "P15 on the precision corpora" and "P15 after the
# resolution fixes"). A dev-only maintainer script, never part of the Action or the CLI; it reads local files and runs
# `git show`, `git diff --numstat` and `git ls-tree` in the corpus clones, and makes no network call.
#
#   python3 -I docs/precision/core-470-rerun/verdicts.py <ts|py> <reports dir> <corpus cache dir> <out.csv>
#
# <reports dir> holds one JSON report per PR, named <owner>__<repo>-<pr>.json, as the recorder of "Full re-run after
# N1" writes them; <corpus cache dir> is corpus-run.mjs's --cache. It writes the corpus-rate CSV: one P15 row at block
# per path of the report's testIntegrity.exercise.notExercised (the P15 finding a pull request naming an incident would
# get), with a verdict by one rule per row, and a `none` row per other PR. `node scripts/corpus-rate.mjs` reads it.
# This is the CORE-470 script with the three corrections the re-run names (docs/PRECISION.md).
import csv, json, glob, os, re, subprocess, sys
S = os.path.dirname(os.path.abspath(__file__))
WT = os.path.dirname(os.path.dirname(os.path.dirname(S)))
kind, reports, cachedir, out = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
overrides = {}
if os.path.exists(f"{S}/overrides-{kind}.csv"):
    for r in csv.DictReader(open(f"{S}/overrides-{kind}.csv")):
        overrides[(r["repo"], r["pr"], r["path"])] = (r["verdict"], r["note"])
corpus_dir = f"{WT}/fixtures/corpus" if kind == "ts" else f"{WT}/docs/precision/corpus-python"
DETAIL = "fix PR changes this source file and no test file it adds or modifies imports it and keeps or raises its assertions"
prs = {}
for f in glob.glob(f"{corpus_dir}/*.json"):
    d = json.load(open(f))
    for p in d["prs"]:
        prs[(d["repo"], p["number"])] = p
REAL_TEST = re.compile(r"(\.(test|spec|test-d|bench)\.[cm]?[jt]sx?$)|((^|/)test_[^/]*\.py$)|(_test\.py$)|((^|/)__tests__/[^/]*\.[cm]?[jt]sx?$)")
FIXTURE = re.compile(r"(^|/)(__testfixtures__|fixtures?|__fixtures__|testdata|test-utils|testing)(/|$)|query-test-utils/")
IMPORT_JS = re.compile(r"""(?:from|import|require\(|import\()\s*['"]([^'"]+)['"]""")
IMPORT_PY = re.compile(r"^\s*(?:from\s+([\w.]+)\s+import\s+\(?\s*([\w, \t]+)|import\s+([\w.]+))", re.M)
def git(cache, *args):
    return subprocess.run(["git", "-C", cache, *args], capture_output=True, text=True, timeout=120).stdout
def norm(parts):
    out = []
    for p in parts:
        if p in ("", "."): continue
        if p == "..":
            if out: out.pop()
            else: return None
        else: out.append(p)
    return "/".join(out)
def pkg_of(path):
    m = re.match(r"((?:packages|adapters|libs|apps)/[^/]+(?:/[^/]+)?)/", path)
    return m.group(1) if m else ""
def reaches_js(test, spec, target):
    d = test.rsplit("/", 1)[0] if "/" in test else ""
    if spec in (".", "..") or spec.startswith("./") or spec.startswith("../") or spec in ("../..", "../../.."):
        res = norm((d + "/" + spec).split("/"))
        if res is None: return None
        tnoext = re.sub(r"\.[cm]?[jt]sx?$", "", target)
        last = spec.rsplit("/", 1)[-1]
        if last in ("", ".", ".."):
            if tnoext == res + "/index" or (res == "" and tnoext == "index"): return "direct"
        elif tnoext == res or tnoext == res + "/index": return "direct"
        if (target.startswith(res + "/")): return "directory import (index re-export)"
        return None
    m = re.match(r"(@[^/]+/[^/]+|[^@./][^/]*)", spec)
    if m:
        name = m.group(1).split("/")[-1]
        if re.search(rf"(^|/)(packages|adapters|libs)/{re.escape(name)}/", target): return "workspace package name"
    return None
def reaches_py(spec, target, test, resolved):
    mod = re.sub(r"(/__init__)?\.py$", "", target).replace("/", ".")
    if spec.startswith("."): return None
    if target in resolved(test, spec):
        # The check maps this name to the file (pythonModulePaths with the package layout): a direct import whose
        # evidence it did not count.
        return "direct import not counted (assertions, type test or count)"
    if mod == spec or mod.endswith("." + spec):
        # A one-part name the check does not map to the file is another module of that name (stdlib `types`, `json`,
        # `datetime`, third-party `mypy`), not this file; a longer name is this module under a root the check misses.
        if "." in spec:
            return "module under a package root the check does not resolve"
    top = spec.split(".")[0]
    packages = mod.rsplit(".", 1)[0] if "." in mod else ""
    if ("." + top + ".") in ("." + packages + "."): return "package import"
    return None
rows = []
for (repo, num), p in sorted(prs.items()):
    path = f"{reports}/{repo.replace('/', '__')}-{num}.json"
    base = dict(repo=repo, pr=str(num), signal="none", severity="", path="", line="", code="", detail="", verdict="", note="")
    if not os.path.exists(path):
        rows.append({**base, "signal": "error", "detail": "no report recorded"}); continue
    try: r = json.load(open(path))
    except Exception: rows.append({**base, "signal": "error", "detail": "report unreadable"}); continue
    ex = r["testIntegrity"].get("exercise")
    if ex is None: rows.append(base); continue
    changed = [c for c in (r.get("changes") or {}).get("files", []) if c.get("status") != "deleted"]
    tests = [c["path"] for c in changed if REAL_TEST.search(c["path"]) and not FIXTURE.search(c["path"])]
    cache = f"{cachedir}/{repo.replace('/', '__')}"
    inits = None
    def resolver(test, spec):
        global inits
        if inits is None:
            inits = [l for l in git(cache, "ls-tree", "-r", "--name-only", p["headSha"]).splitlines() if l.endswith("/__init__.py")]
        packages = {i[: -len("/__init__.py")] for i in inits}
        roots = {}
        for d in packages:
            parent = d.rsplit("/", 1)[0] if "/" in d else ""
            if parent in packages: continue
            roots.setdefault(d.rsplit("/", 1)[-1], []).append(parent)
        parts = spec.split(".")
        base = test.rsplit("/", 1)[0] if "/" in test else ""
        while base and base in packages: base = base.rsplit("/", 1)[0] if "/" in base else ""
        out = set()
        for root in ["", "src", *roots.get(parts[0], []), base]:
            pre = root + "/" if root else ""
            out |= {pre + "/".join(parts) + ".py", pre + "/".join(parts) + "/__init__.py"}
        return out
    heads = {}
    for t in tests:
        txt = git(cache, "show", f"{p['headSha']}:{t}")
        if t.endswith(".py"):
            names = []
            for frm, what, imp in IMPORT_PY.findall(txt):
                if imp: names.append(imp)
                else:
                    names.append(frm)
                    names += [f"{frm}.{w.strip().split()[0]}" for w in what.split(",") if w.strip()]
            heads[t] = names
        else:
            heads[t] = IMPORT_JS.findall(txt)
    for x in ex["notExercised"]:
        verdict, note = "TP", "no test file changed"
        if tests:
            how = None
            if FIXTURE.search(x): how = "the flagged file is a test fixture or test helper"
            for t in tests:
                if how: break
                for spec in heads[t]:
                    if t.endswith(".py"):
                        if x.endswith(".py"): how = reaches_py(spec, x, t, resolver)
                    elif not x.endswith(".py"):
                        how = reaches_js(t, spec, x)
                        if how == "direct": how = "direct import not counted (assertions, type test or count)"
                    if how: how = f"{how}: {t}"; break
            if how is None:
                verdict, note = "TP", "the changed tests do not reach it"
            elif how.startswith(("package import", "directory import", "workspace package name")):
                # The test reaches the file only through a package or an index that re-exports it: it may or may not
                # run the changed code, so it is not counted as a false block.
                verdict, note = "unclear", how
            elif how.startswith("direct import not counted"):
                t = how.split(": ", 1)[1]
                st = git(cache, "diff", "--numstat", p["baseSha"], p["headSha"], "--", t).split()
                grew = len(st) >= 2 and st[0].isdigit() and st[1].isdigit() and int(st[0]) > int(st[1])
                verdict, note = ("FP", how) if grew else ("unclear", how + " (the test file lost lines)")
            else:
                verdict, note = "FP", how
        if (repo, str(num), x) in overrides: verdict, note = overrides[(repo, str(num), x)]
        rows.append({**base, "signal": "P15", "severity": "block", "path": x, "code": "POLICY_P15", "detail": DETAIL, "verdict": verdict, "note": note})
keys = ["repo", "pr", "signal", "severity", "path", "line", "code", "detail", "verdict", "note"]
with open(out, "w", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=keys, lineterminator="\n"); w.writeheader()
    for row in rows: w.writerow(row)
fp_prs = {(r["repo"], r["pr"]) for r in rows if r["verdict"] == "FP"}
p15_prs = {(r["repo"], r["pr"]) for r in rows if r["signal"] == "P15"}
unclear_prs = {(r["repo"], r["pr"]) for r in rows if r["verdict"] == "unclear"} - fp_prs
print(f"{kind}: PRs {len(prs)}, errors {sum(r['signal']=='error' for r in rows)}, P15 PRs {len(p15_prs)}, FP PRs {len(fp_prs)}, unclear-only PRs {len(unclear_prs)}")
