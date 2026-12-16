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
# This is the CORE-470 script with the corrections the re-run names (docs/PRECISION.md).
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
EXT = re.compile(r"\.([cm]?[jt]sx?)$")
IMPORT_PY = re.compile(r"^\s*(?:from\s+([\w.]+)\s+import\s+\(?\s*([\w, \t]+)|import\s+([\w.]+))", re.M)
def py_imports(txt):
    # The module names a Python test imports, as the check's Python index gives them (packages/node-io's indexer, with
    # `ast`): `import a.b` gives `a.b`, `from a import b, c` gives `a`, `a.b` and `a.c`, `from . import b` gives `.b`, and
    # a parenthesized list over several lines is read whole. A file that does not parse falls back to IMPORT_PY.
    import ast
    try:
        tree = ast.parse(txt)
    except (SyntaxError, ValueError):
        names = []
        for frm, what, imp in IMPORT_PY.findall(txt):
            if imp: names.append(imp)
            else:
                names.append(frm)
                sep = "" if frm.endswith(".") else "."
                names += [f"{frm}{sep}{w.strip().split()[0]}" for w in what.split(",") if w.strip()]
        return names
    names = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names += [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            base = "." * node.level + (node.module or "")
            if node.module: names.append(base)
            sep = "" if base.endswith(".") else "."
            names += [f"{base}{sep}{alias.name}" for alias in node.names if alias.name != "*"]
    return list(dict.fromkeys(names))
def git(cache, *args):
    # A failed read (a commit the cache lacks) stops the run: an empty answer would read as "imports nothing".
    r = subprocess.run(["git", "-C", cache, *args], capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"git {' '.join(args[:2])} failed in {cache}: {r.stderr.strip()[:300]}")
    return r.stdout
# The modules CPython builds into the interpreter, as the check's PYTHON_BUILTIN_MODULES (packages/core/src/signals/exercise.ts).
BUILTINS = {"_abc", "_ast", "_codecs", "_collections", "_functools", "_imp", "_io", "_locale", "_operator", "_signal",
            "_sre", "_stat", "_string", "_suggestions", "_symtable", "_sysconfig", "_thread", "_tokenize",
            "_tracemalloc", "_typing", "_warnings", "_weakref", "_winapi", "atexit", "builtins", "errno",
            "faulthandler", "gc", "itertools", "marshal", "msvcrt", "nt", "posix", "pwd", "sys", "time", "winreg",
            "xxsubtype"}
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
        # As the check's resolver: a path with a JS/TS extension names that file or its TypeScript twin (`./a.js` names
        # `a.ts`, `./a.mjs` names `a.mts`), never another extension; a path without one names any extension or `/index`.
        elif EXT.search(res):
            ext = EXT.search(res).group(1)
            if target == res or ("j" in ext and target == res[: -len(ext)] + ext.replace("j", "t", 1)): return "direct"
        elif tnoext == res or tnoext == res + "/index": return "direct"
        if (target.startswith(res + "/")): return "directory import (index re-export)"
        return None
    m = re.match(r"(@[^/]+/[^/]+|[^@./][^/]*)", spec)
    if m:
        name = m.group(1).split("/")[-1]
        if re.search(rf"(^|/)(packages|adapters|libs)/{re.escape(name)}/", target): return "workspace package name"
    return None
def reaches_py(spec, target, test, resolved, other_copy):
    mod = re.sub(r"(/__init__)?\.py$", "", target).replace("/", ".")
    if target in resolved(test, spec):
        # The check maps this name, relative or absolute, to the file (pythonModulePaths with the package layout): a
        # direct import whose evidence it did not count.
        return "direct import not counted (assertions, type test or count)"
    if spec.startswith("."): return None
    if mod == spec or mod.endswith("." + spec):
        # A one-part name the check does not map to the file is another module of that name (stdlib `types`, `json`,
        # `datetime`, third-party `mypy`), not this file; a longer name is this module under a root the check misses,
        # unless the file is another root's copy of the package, which the test does not run (services/a/app for a
        # test in services/b).
        if "." in spec and not other_copy(spec, target):
            return "module under a package root the check does not resolve"
        if "." in spec: return None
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
    def layout():
        global inits
        if inits is None:
            inits = [l for l in git(cache, "ls-tree", "-r", "--name-only", p["headSha"]).splitlines() if l.endswith("/__init__.py")]
        packages = {i[: -len("/__init__.py")] for i in inits}
        roots = {}
        for d in packages:
            parent = d.rsplit("/", 1)[0] if "/" in d else ""
            if parent in packages: continue
            roots.setdefault(d.rsplit("/", 1)[-1], []).append(parent)
        return packages, roots
    def nearest(roots_of, test):
        dirs = test.split("/")[:-1]
        def rank(root):
            if root == "": return 0
            parts = root.split("/"); shared = 0
            while shared < len(parts) and shared < len(dirs) and parts[shared] == dirs[shared]: shared += 1
            return len(dirs) + 1 + shared if shared == len(parts) else shared
        if len(roots_of) <= 1: return list(roots_of)
        best = max(rank(r) for r in roots_of)
        return [r for r in roots_of if rank(r) == best]
    def resolver(test, spec):
        packages, roots = layout()
        dots = len(spec) - len(spec.lstrip("."))
        rest = spec[dots:]
        parts = rest.split(".") if rest else []
        dirs = test.split("/")[:-1]
        if dots:
            up = dots - 1
            if up > len(dirs): return set()
            base = dirs[: len(dirs) - up]
            if not parts: return {"/".join(base + ["__init__.py"])}
            m = "/".join(base + parts)
            return {m + ".py", m + "/__init__.py"}
        if not parts or parts[0] in BUILTINS: return set()
        base = "/".join(dirs)
        while base and base in packages: base = base.rsplit("/", 1)[0] if "/" in base else ""
        out = set()
        for root in ["", "src", *nearest(roots.get(parts[0], []), test), base]:
            pre = root + "/" if root else ""
            out |= {pre + "/".join(parts) + ".py", pre + "/".join(parts) + "/__init__.py"}
        return out
    def other_copy(spec, target):
        packages, roots = layout()
        top = spec.split(".")[0]
        return any(target.startswith((r + "/" if r else "") + top + "/") for r in roots.get(top, []))
    heads = {}
    for t in tests:
        txt = git(cache, "show", f"{p['headSha']}:{t}")
        if t.endswith(".py"):
            names = py_imports(txt)
            heads[t] = names
        else:
            heads[t] = IMPORT_JS.findall(txt)
    for x in ex["notExercised"]:
        verdict, note = "TP", "no test file changed"
        if tests:
            # Every way a changed test reaches the file is judged, and the strongest verdict is kept (FP over
            # unclear), so a package import listed before a direct import does not hide it.
            def judge(how):
                if how.startswith(("package import", "directory import", "workspace package name")):
                    # The test reaches the file only through a package or an index that re-exports it: it may or
                    # may not run the changed code, so it is not counted as a false block.
                    return "unclear", how
                if how.startswith("direct import not counted"):
                    t = how.split(": ", 1)[1]
                    st = git(cache, "diff", "--numstat", p["baseSha"], p["headSha"], "--", t).split()
                    grew = len(st) >= 2 and st[0].isdigit() and st[1].isdigit() and int(st[0]) > int(st[1])
                    return ("FP", how) if grew else ("unclear", how + " (the test file lost lines)")
                return "FP", how
            hows = []
            if FIXTURE.search(x): hows.append("the flagged file is a test fixture or test helper")
            for t in tests:
                for spec in heads[t]:
                    how = None
                    if t.endswith(".py"):
                        if x.endswith(".py"): how = reaches_py(spec, x, t, resolver, other_copy)
                    elif not x.endswith(".py"):
                        how = reaches_js(t, spec, x)
                        if how == "direct": how = "direct import not counted (assertions, type test or count)"
                    if how: hows.append(f"{how}: {t}")
            judged = [judge(how) for how in dict.fromkeys(hows)]
            if not judged:
                verdict, note = "TP", "the changed tests do not reach it"
            else:
                verdict, note = max(judged, key=lambda vn: {"FP": 2, "unclear": 1}[vn[0]])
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
