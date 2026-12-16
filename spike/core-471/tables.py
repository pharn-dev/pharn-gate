import json, os, re, subprocess, sys
import os
S = os.environ["SPIKE_DIR"]
R = S + "/results"
def an(pat):
    out = subprocess.run(["python3", "-I", S + "/analyze.py", R, pat], capture_output=True, text=True).stdout
    return {json.loads(l)["label"]: json.loads(l) for l in out.splitlines()}
def headrun(label):
    p = f"{R}/{label}.log"
    if not os.path.exists(p): return None
    m = re.search(r"head run took (\d+) ms", open(p).read())
    return int(m.group(1)) if m else None
def s(ms): return "" if ms is None else f"{ms/1000:.1f}"
kind = sys.argv[1]
if kind == "click":
    A = an("click-*")
    for c, k in [("7e2545f","fix"),("c53d373","fix"),("f67c2bb","fix"),("fc518e4","fix"),("f58ca3e","fix"),("07c909f","fix"),("bec5928","fix"),("762c97e","fix"),("82f377c","fix"),("4d3db84","fix"),("0551bf5","fix"),("a09c1c6","fix"),("6ca1f70","tests only"),("685dadf","tests only"),("10b43c2","tests only")]:
        two = A[f"click-{c}"]; bo = A[f"click-{c}.baseonly"]; ed = A[f"click-{c}.editable.baseonly"]
        h = headrun(f"click-{c}"); sw = two["timings"]["swapTotal"]
        msg = subprocess.run(["git","-C",S+"/click","log","-1","--format=%s",c],capture_output=True,text=True).stdout.strip()[:60]
        print(f"| `{c}` | {k} | {msg} | {s(h)} | {s(sw)} | {sw/h*100:.0f} % | {s(bo['timings']['swapTotal'])} | `{two['strict']}` | `{two['crashAsProof']}` | `{ed['strict']}` |")
else:
    pre = kind
    A = an(f"{pre}-*")
    log = open(sys.argv[2]).read()
    commits = sys.argv[3].split(",")
    repo = sys.argv[4]
    for c in commits:
        k = "tests only" if c.startswith("!") else "fix"; c = c.lstrip("!")
        bo = A.get(f"{pre}-{c}.baseonly"); ns = A.get(f"{pre}-{c}.nosupport.baseonly"); ln = A.get(f"{pre}-{c}.links.baseonly")
        if bo is None: continue
        m = re.search(rf"{pre}-{c}: .*?head changed-only run (\d+) ms", log)
        hc = int(m.group(1)) if m else None
        msg = subprocess.run(["git","-C",repo,"log","-1","--format=%s",c],capture_output=True,text=True).stdout.strip()[:60]
        t = bo["timings"]
        print(f"| `{c}` | {k} | {msg} | {bo['changedTests']} | {s(hc)} | {s(t.get('setup'))} | {s(t['swapTotal'])} | {s(ln['timings']['swapTotal']) if ln else ''} | `{bo['strict']}` | `{bo['crashAsProof']}` | `{ns['strict'] if ns else ''}` |")
