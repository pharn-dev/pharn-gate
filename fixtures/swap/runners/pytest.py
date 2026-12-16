"""A stand-in for pytest in the swap check's CLI tests (CORE-786): it writes the JUnit shapes pytest 9 writes
(fixtures/swap/junit/pytest-*.xml) without pytest itself. Usage:

    python3 pytest.py --junitxml=<junit.xml> [--continue-on-collection-errors] [file...]

With no file it runs every tests/test_*.py below the working directory, importing each as a dotted module (the
working directory first on sys.path, as `python -m pytest` does) and calling its test_* functions. Each run appends
"<cwd> <calc.__file__>" to $SWAP_RUN_LOG when a module named calc was imported. Exits 1 when a test failed.
"""

import importlib
import os
import sys
import traceback
from xml.sax.saxutils import quoteattr, escape

out = "out/junit.xml"
files = []
for arg in sys.argv[1:]:
    if arg.startswith("--junitxml="):
        out = arg.split("=", 1)[1]
    elif arg.startswith("-"):
        continue
    else:
        files.append(arg)

cwd = os.getcwd()
sys.path.insert(0, cwd)
if not files:
    for root, dirs, names in os.walk(os.path.join(cwd, "tests")):
        files += [os.path.relpath(os.path.join(root, n), cwd) for n in names if n.startswith("test_") and n.endswith(".py")]
    files.sort()


def where(path):
    return os.path.relpath(path, cwd) if path.startswith(cwd + os.sep) else path


cases = []
failed = False
for path in files:
    module = path[:-3].replace(os.sep, ".")
    try:
        mod = importlib.import_module(module)
    except Exception as error:
        failed = True
        text = "ImportError while importing test module %s.\nE   %s: %s" % (path, type(error).__name__, error)
        cases.append('<testcase classname="" name=%s time="0.000"><error message="collection failure">%s</error></testcase>' % (quoteattr(module), escape(text)))
        continue
    for name in sorted(n for n in dir(mod) if n.startswith("test_")):
        try:
            getattr(mod, name)()
            cases.append('<testcase classname=%s name=%s time="0.000" />' % (quoteattr(module), quoteattr(name)))
        except Exception as error:
            failed = True
            message = "%s: %s" % (type(error).__name__, error)
            lines = []
            for frame in traceback.extract_tb(error.__traceback__)[1:]:
                lines.append("%s:%d: in %s" % (where(frame.filename), frame.lineno, frame.name))
            last = traceback.extract_tb(error.__traceback__)[-1]
            lines.append("E   %s" % message)
            lines.append("")
            lines.append("%s:%d: %s" % (where(last.filename), last.lineno, type(error).__name__))
            cases.append('<testcase classname=%s name=%s time="0.000"><failure message=%s>%s</failure></testcase>' % (quoteattr(module), quoteattr(name), quoteattr(message), escape("\n".join(lines))))

calc = sys.modules.get("calc")
log = os.environ.get("SWAP_RUN_LOG")
if log:
    with open(log, "a") as handle:
        handle.write("%s %s\n" % (cwd, getattr(calc, "__file__", "-")))
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
with open(out, "w") as handle:
    handle.write('<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest">%s</testsuite></testsuites>' % "".join(cases))
sys.exit(1 if failed else 0)
