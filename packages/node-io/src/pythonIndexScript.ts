// The Python source the test index runs, as two constants. Each is an untagged template literal with no substitution,
// no backtick and no backslash (the Python code writes line feeds with chr(10) and so on), so esbuild sees a pure
// constant and drops it from a bundle that does not import it.

/**
 * The first program, valid Python 2 and 3. It reports an interpreter older than 3.8 (exit code 3, one line on stderr)
 * and otherwise compiles and runs the main script, which arrives as the second command-line argument.
 */
export const PYTHON_BOOTSTRAP = `import sys
if sys.version_info < (3, 8):
    sys.stderr.write("pharn-guard-python-too-old " + ".".join([str(part) for part in sys.version_info[:3]]) + chr(10))
    sys.exit(3)
exec(compile(sys.argv[1], "<pharn-guard-python-index>", "exec"), {"__name__": "__pharn_guard__"})
`;

/**
 * The main script, Python 3.8 and later, standard library only (ast, json, sys, time, warnings). It reads
 * [{"id": n, "text": ...}] from stdin and writes one JSON array to stdout: per file either a refusal or the
 * normalized text with its test blocks and mock calls, and, when the file has any, the module names it imports
 * (`imports`, at most 1000) and the top-level import bindings into pytest or unittest whose local name differs from the
 * target (`aliases`, [local, target] pairs; TI03 resolves aliased skip spellings with them). A file with more than 1000
 * such bindings, or one whose name or target is longer than 500, is refused as too-large rather than cut. A test under
 * literal parametrize tables carries the product of their counted rows (`tableRows`, for TI02's row rule). It only
 * parses (ast.parse); nothing in a file is run.
 *
 * An item flagged "source": true (a changed Python source file, after every test item) gets a source entry instead: its
 * top-level definitions with their class members (`defs`, each starting at its first decorator line; a class entry also
 * carries `hasBases`, whether the class statement has a base, a keyword or a decorator, and `rebound`, the names its body
 * binds by a statement other than a direct def or class), its top-level import bindings (`binds`), whether it has a star
 * import at any module-scope depth (`star`), the other names it binds at module scope (`rebound`: assignment, loop, with,
 * except and del targets, walrus targets, match captures, every import, def and class under an if, try, with, for or
 * while, and every name a global statement declares anywhere) and the dotted attribute paths a module-scope assignment
 * target binds (`reboundAttrs`, as `Client.get`), or a refusal. A source name longer than 500 UTF-16 units, or any of
 * these lists longer than 65,536 names, is refused as too-large, never cut.
 * Two budgets, both best effort, turn a source into a too-large refusal without parsing it: the output budget (in UTF-8
 * bytes, as core's cap and the parent's output buffer are) and a start deadline. A test entry is never refused for
 * either.
 */
export const PYTHON_INDEX_SCRIPT = `import ast
import json
import sys
import time
import warnings

warnings.simplefilter("ignore")

LF = chr(10)
CR = chr(13)
BOM = chr(0xFEFF)

# The deepest syntax tree node the index walks, as core's MAX_TEST_INDEX_DEPTH for the TS index: the module is at
# depth 0 and every child one deeper. A deeper tree is refused as too-deep whether or not this Python's parser
# accepted it, so every version from 3.8 gives the same answer.
MAX_DEPTH = 1000

DECORATOR_MODIFIERS = {
    "pytest.mark.skip": "skip",
    "mark.skip": "skip",
    "unittest.skip": "skip",
    "skip": "skip",
    "pytest.mark.skipif": "skipIf",
    "unittest.skipIf": "skipIf",
    "skipIf": "skipIf",
    "unittest.skipUnless": "runIf",
    "skipUnless": "runIf",
    "pytest.mark.xfail": "fails",
    "unittest.expectedFailure": "fails",
    "expectedFailure": "fails",
    "pytest.mark.parametrize": "each",
}
FIXTURES = ("pytest.fixture", "fixture")
APPROX = ("pytest.approx", "approx")
BODY_CALLS = ("pytest.skip", "pytest.xfail")
# A raise of one of these in a test body skips the test (pytest reports unittest.SkipTest as a skip).
SKIP_EXCEPTIONS = ("unittest.SkipTest", "unittest.case.SkipTest")
# Called at module level, these skip the whole module: importorskip always, skip with allow_module_level=True.
MODULE_SKIPS = ("pytest.importorskip", "pytest.skip")
SKIP_MODIFIERS = ("skip", "skipIf", "runIf", "fails")
# The longest name and path entry the index writes, in characters, as core's MAX_TEST_NAME_CHARS.
MAX_NAME = 500
# The most distinct module names the index writes per file, as core's MAX_TEST_IMPORTS for the TS index's imports.
MAX_IMPORTS = 1000
# The most bytes of output the script means to write, counted in UTF-8 bytes as core's cap (utf8ByteLength in
# pythonOutcome.ts) and the spawn's maxBuffer are, as core's PYTHON_INDEX_MAX_STDOUT_BYTES. Best effort: it only turns a
# source into a too-large refusal; a test entry is never refused for it.
MAX_OUTPUT_BYTES = 67108864
# The most definitions, and the most bindings, a source entry may hold, as core's MAX_PYTHON_RAW_ARRAY.
MAX_SOURCE_ENTRIES = 524288
# The most names a source entry may hold in each of its rebound lists (the module's, its attribute paths and each
# class's), as core's MAX_PYTHON_REBOUND_NAMES.
MAX_REBOUND = 65536
# Of the parent's 30 s (PYTHON_INDEX_TIMEOUT_MS) the 20 s from the start of main bound when a source parse may start; the
# 10 s left cover the stdin decode, the test items, the last source parse started, serialization and the write. A
# parent timeout change should move it. Best effort: nothing guaranteed rests on it.
SOURCE_SECONDS = 20
CLOCK = time.monotonic
CLASS_HOOKS = (
    "setup_method", "teardown_method", "setup_class", "teardown_class",
    "setUp", "tearDown", "setUpClass", "tearDownClass", "asyncSetUp", "asyncTearDown",
)
MODULE_HOOKS = ("setUpModule", "tearDownModule")
MOCK_CALLEES = (
    "patch", "mock.patch", "unittest.mock.patch", "mocker.patch",
    "patch.object", "mock.patch.object", "unittest.mock.patch.object", "mocker.patch.object",
    "monkeypatch.setattr",
)
RAISING_CALLEES = ("pytest.raises", "pytest.warns", "pytest.fail")
OPERATORS = {
    ast.Eq: "==", ast.NotEq: "!=", ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">=",
    ast.Is: "is", ast.IsNot: "is not", ast.In: "in", ast.NotIn: "not in",
}

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
TRIES = (ast.Try,) + ((ast.TryStar,) if getattr(ast, "TryStar", None) is not None else ())
CONDITIONALS = (ast.If, ast.IfExp, ast.While, ast.ExceptHandler, ast.BoolOp) + (
    (ast.Match,) if getattr(ast, "Match", None) is not None else ()
)
FSTRINGS = (ast.JoinedStr,) + ((ast.TemplateStr,) if getattr(ast, "TemplateStr", None) is not None else ())

# A walk context is a tuple: (block, scope, chain, fn, in_try, conditional, nested, in_fstring, in_if, in_false_if).
# scope: 0 module level, 1 directly in a test class, 2 anywhere else. in_if: inside an if statement since the module
# or the test class whose body holds the node. in_false_if: in the body of an if whose test is a literal falsy value,
# since the test function whose body holds the node (a helper nested in the test inherits it).
BLOCK, SCOPE, CHAIN, FN, TRY, COND, NESTED, FSTR, IF, FALSE = range(10)


def dotted(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        parts.reverse()
        return ".".join(parts)
    return None


def is_string(node):
    return isinstance(node, ast.Constant) and isinstance(node.value, (str, bytes))


def import_aliases(tree):
    """Local name to dotted name for the module's top-level imports, in order; a later binding replaces an earlier one."""
    aliases = {}
    for node in tree.body:
        if isinstance(node, ast.Import):
            for item in node.names:
                if item.asname:
                    aliases[item.asname] = item.name
                else:
                    first = item.name.split(".")[0]
                    aliases[first] = first
        elif isinstance(node, ast.ImportFrom):
            for item in node.names:
                if item.name == "*":
                    continue
                if node.level > 0 or node.module is None:
                    target = "." + item.name
                else:
                    target = node.module + "." + item.name
                aliases[item.asname or item.name] = target
    return aliases


def in_skip_namespace(target):
    """Whether a dotted target is pytest or unittest, or a name under one of them: only these can resolve to a skip form."""
    for root in ("pytest", "unittest"):
        if target == root or target.startswith(root + "."):
            return True
    return False


def alias_pairs(aliases):
    """The import_aliases entries TI03 can use, as [local, target] pairs in the dict's order: the target is pytest or
    unittest or a name under one, and the local name differs from it (an identity binding such as import pytest adds
    nothing: TI03 tries the literal spelling first). None when more than MAX_IMPORTS such pairs remain or a kept name
    or target is longer than MAX_NAME UTF-16 code units: the caller refuses the file as too-large, so no binding is ever
    dropped silently (CORE-356)."""
    pairs = []
    for local, target in aliases.items():
        if local == target or not in_skip_namespace(target):
            continue
        if utf16_length(local) > MAX_NAME or utf16_length(target) > MAX_NAME or len(pairs) >= MAX_IMPORTS:
            return None
        pairs.append([local, target])
    return pairs


def module_imports(tree):
    """The module names of every import and from-import statement anywhere in the module (ast.walk order), each once,
    at most MAX_IMPORTS; a name longer than MAX_NAME UTF-16 code units is left out. import a.b gives a.b; from a.b
    import c gives a.b and a.b.c; a relative import keeps its dots (from . import c gives .c); a star adds nothing."""
    names = []
    seen = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found = [item.name for item in node.names]
        elif isinstance(node, ast.ImportFrom):
            prefix = "." * (node.level or 0)
            members = [item.name for item in node.names if item.name != "*"]
            if node.module:
                found = [prefix + node.module] + [prefix + node.module + "." + member for member in members]
            else:
                found = [prefix + member for member in members]
        else:
            continue
        for name in found:
            if name in seen or utf16_length(name) > MAX_NAME:
                continue
            if len(names) >= MAX_IMPORTS:
                return names
            seen.add(name)
            names.append(name)
    return names


def canonical(name, table, aliases):
    """The table's own name for a dotted name: as written when it is in the table, else with its first segment resolved."""
    if name is None:
        return None
    if name in table:
        return name
    head, dot, rest = name.partition(".")
    target = aliases.get(head)
    if target is None:
        return None
    resolved = target + dot + rest
    return resolved if resolved in table else None


def decorator_modifiers(decorators, aliases):
    mods = []
    for decorator in decorators:
        call = decorator if isinstance(decorator, ast.Call) else None
        name = canonical(dotted(call.func if call is not None else decorator), DECORATOR_MODIFIERS, aliases)
        mod = DECORATOR_MODIFIERS.get(name)
        if mod is None:
            continue
        mods.append(mod)
        if name == "pytest.mark.xfail" and call is not None:
            first = call.args[0] if call.args else None
            conditional = first is not None and not isinstance(first, ast.Starred) and not is_string(first)
            if conditional or any(keyword.arg == "condition" for keyword in call.keywords):
                mods.append("skipIf")
    return mods


def pytestmark_modifiers(body, aliases):
    """The skip modifiers of the last pytestmark assignment directly in a module or class body: one mark, or a list or
    tuple of marks, each read as a decorator is; [] when there is none."""
    value = None
    for node in body:
        if isinstance(node, ast.Assign):
            if any(isinstance(target, ast.Name) and target.id == "pytestmark" for target in node.targets):
                value = node.value
        elif isinstance(node, ast.AnnAssign):
            if isinstance(node.target, ast.Name) and node.target.id == "pytestmark" and node.value is not None:
                value = node.value
    if value is None:
        return []
    marks = list(value.elts) if isinstance(value, (ast.List, ast.Tuple)) else [value]
    return [mod for mod in decorator_modifiers(marks, aliases) if mod in SKIP_MODIFIERS]


def empty_table(decorators, aliases):
    """Whether a parametrize decorator gives an empty list or tuple literal as its argument values (pytest then runs
    no case of the test: it skips it by default)."""
    for decorator in decorators:
        if not isinstance(decorator, ast.Call):
            continue
        if canonical(dotted(decorator.func), DECORATOR_MODIFIERS, aliases) != "pytest.mark.parametrize":
            continue
        values = decorator.args[1] if len(decorator.args) > 1 else None
        for keyword in decorator.keywords:
            if keyword.arg == "argvalues":
                values = keyword.value
        if isinstance(values, (ast.List, ast.Tuple)) and not values.elts:
            return True
    return False


# TI02's row rule. A pytest.param row is left out of the count when its marks= value holds one of these marks, written
# in full or through an import alias of pytest or pytest.mark, as such, called, or in a list or tuple. The table is
# narrower than DECORATOR_MODIFIERS on purpose: a bare name such as skip, skipIf or expectedFailure in marks= is a
# variable here, which is not followed, so that row counts.
PARAM_CALLS = ("pytest.param",)
ROW_SKIP_MARKS = ("pytest.mark.skip", "pytest.mark.skipif", "pytest.mark.xfail")
# The largest row count written. A product of several tables can grow without bound, while a file within the size
# cap holds far fewer tests than this, so the clamp never changes a comparison and keeps the value a small integer.
MAX_TABLE_ROWS = 1000000


def row_skipped(row, aliases):
    """Whether a table row is a pytest.param call whose marks= value holds a skip, skipif or xfail mark."""
    if not isinstance(row, ast.Call) or canonical(dotted(row.func), PARAM_CALLS, aliases) is None:
        return False
    for keyword in row.keywords:
        if keyword.arg != "marks":
            continue
        value = keyword.value
        marks = list(value.elts) if isinstance(value, (ast.List, ast.Tuple)) else [value]
        for mark in marks:
            target = mark.func if isinstance(mark, ast.Call) else mark
            if canonical(dotted(target), ROW_SKIP_MARKS, aliases) is not None:
                return True
    return False


def table_rows(decorators, aliases):
    """The product of the counted rows of the parametrize decorators on a def, clamped to MAX_TABLE_ROWS. None when
    the def has no parametrize decorator, when one is not called, when a table (the second positional argument or
    argvalues=) is not a list or tuple literal or holds a starred element, and when the product is 0."""
    product = None
    for decorator in decorators:
        call = decorator if isinstance(decorator, ast.Call) else None
        name = canonical(dotted(call.func if call is not None else decorator), DECORATOR_MODIFIERS, aliases)
        if name != "pytest.mark.parametrize":
            continue
        if call is None:
            return None
        values = call.args[1] if len(call.args) > 1 else None
        for keyword in call.keywords:
            if keyword.arg == "argvalues":
                values = keyword.value
        if not isinstance(values, (ast.List, ast.Tuple)):
            return None
        if any(isinstance(row, ast.Starred) for row in values.elts):
            return None
        rows = sum(1 for row in values.elts if not row_skipped(row, aliases))
        product = min((1 if product is None else product) * rows, MAX_TABLE_ROWS)
    if product is None or product < 1:
        return None
    return product


def is_false(node):
    return isinstance(node, ast.Constant) and not node.value


def is_falsy_literal(node):
    """None, False, the int 0 (not 0.0, b"" or 0j) and the empty str: the literals an if test counts as always false."""
    if not isinstance(node, ast.Constant):
        return False
    value = node.value
    if value is None or value is False:
        return True
    if type(value) is int:
        return value == 0
    return type(value) is str and value == ""


def removals(statements):
    """The defs and classes of one statement list that a later statement of the same list takes out of collection: a
    def or class of the same name (the name now binds the later one), a del of the name, or name.__test__ = a false
    constant. Maps id(node) to the line of the statement that takes it out."""
    removed = {}
    bound = {}
    for statement in statements:
        names = []
        if isinstance(statement, FUNCTIONS + (ast.ClassDef,)):
            names = [statement.name]
        elif isinstance(statement, ast.Delete):
            targets = list(statement.targets)
            while targets:
                target = targets.pop()
                if isinstance(target, (ast.Tuple, ast.List)):
                    targets.extend(target.elts)
                elif isinstance(target, ast.Name):
                    names.append(target.id)
        elif isinstance(statement, ast.Assign) and is_false(statement.value):
            for target in statement.targets:
                if isinstance(target, ast.Attribute) and target.attr == "__test__" and isinstance(target.value, ast.Name):
                    names.append(target.value.id)
        for name in names:
            node = bound.pop(name, None)
            if node is not None:
                removed[id(node)] = statement.lineno
        if isinstance(statement, FUNCTIONS + (ast.ClassDef,)):
            bound[statement.name] = statement
    return removed


def class_test_off(body):
    """The line of the last __test__ = ... assignment directly in a class body when it assigns a false constant."""
    line = None
    for statement in body:
        if isinstance(statement, ast.Assign):
            if any(isinstance(target, ast.Name) and target.id == "__test__" for target in statement.targets):
                line = statement.lineno if is_false(statement.value) else None
    return line


def allows_module_level(call):
    return any(
        keyword.arg == "allow_module_level" and isinstance(keyword.value, ast.Constant) and keyword.value.value
        for keyword in call.keywords
    )


def has_decorator(decorators, names, aliases):
    for decorator in decorators:
        name = dotted(decorator.func if isinstance(decorator, ast.Call) else decorator)
        if canonical(name, names, aliases) is not None:
            return True
    return False


def is_test_class(node):
    if node.name.startswith("Test"):
        return True
    for base in node.bases:
        name = dotted(base)
        if name is not None and name.split(".")[-1].endswith("TestCase"):
            return True
    return False


def block_kind(node, scope, aliases):
    """The block kind of a def at module level (scope 0) or in a test class (scope 1), else None."""
    name = node.name
    fixture = has_decorator(node.decorator_list, FIXTURES, aliases)
    if scope == 0:
        if fixture:
            return "hook"
        if name.startswith("test"):
            return "test"
        if name.startswith("setup_") or name.startswith("teardown_") or name in MODULE_HOOKS:
            return "hook"
        return None
    if fixture or name in CLASS_HOOKS:
        return "hook"
    if name.startswith("test"):
        return "test"
    return None


def assert_chain(test, aliases):
    if isinstance(test, ast.Compare):
        for operand in [test.left] + list(test.comparators):
            if isinstance(operand, ast.Call) and canonical(dotted(operand.func), APPROX, aliases) is not None:
                return "assert approx"
        if len(test.ops) == 1 and isinstance(test.ops[0], (ast.Is, ast.IsNot)):
            for operand in (test.left, test.comparators[0]):
                if isinstance(operand, ast.Constant) and operand.value is None:
                    return "assert is None" if isinstance(test.ops[0], ast.Is) else "assert is not None"
        return "assert " + " ".join([OPERATORS[type(op)] for op in test.ops])
    if isinstance(test, ast.Call) and isinstance(test.func, ast.Name) and test.func.id == "isinstance":
        return "assert isinstance"
    if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
        return "assert not"
    return "assert truthy"


def call_assertion(callee, node, aliases):
    raising = canonical(callee, RAISING_CALLEES, aliases)
    if raising is not None:
        return raising + "()"
    func = node.func
    if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name) and func.value.id == "self":
        if func.attr.startswith("assert") or func.attr == "fail":
            return "self." + func.attr + "()"
    return None


def mock_specifier(callee, node):
    args = node.args
    first = args[0] if args else None
    if first is not None and isinstance(first, ast.Starred):
        first = None
    if callee.endswith(".object") or (callee == "monkeypatch.setattr" and not (
        isinstance(first, ast.Constant) and isinstance(first.value, str)
    )):
        target = dotted(first) if first is not None else None
        second = args[1] if len(args) > 1 else None
        if (
            target is not None
            and isinstance(second, ast.Constant)
            and isinstance(second.value, str)
        ):
            return target + "." + second.value
        return None
    if isinstance(first, ast.Constant) and isinstance(first.value, str):
        return first.value
    return None


class Source:
    """Line starts and the byte-to-character conversion of ast columns, built once per file."""

    def __init__(self, text):
        self.text = text
        self.lines = text.split(LF)
        self.starts = []
        position = 0
        for line in self.lines:
            self.starts.append(position)
            position += len(line) + 1
        self.tables = {}

    def offset(self, lineno, col):
        index = lineno - 1
        line = self.lines[index]
        if line.isascii():
            return self.starts[index] + col
        table = self.tables.get(index)
        if table is None:
            table = []
            for i, ch in enumerate(line):
                code = ord(ch)
                size = 1 if code < 0x80 else 2 if code < 0x800 else 3 if code < 0x10000 else 4
                table.extend([i] * size)
            table.append(len(line))
            self.tables[index] = table
        return self.starts[index] + table[col]

    def start(self, node):
        return self.offset(node.lineno, node.col_offset)

    def end(self, node):
        return self.offset(node.end_lineno, node.end_col_offset)

    def at_sign(self, decorator):
        """The offset of a decorator's at-sign, which the decorator expression does not include."""
        start = self.start(decorator)
        at = start
        while at > 0 and self.text[at - 1] in " " + chr(9):
            at -= 1
        return at - 1 if at > 0 and self.text[at - 1] == "@" else start


def utf16_length(piece):
    if piece.isascii():
        return len(piece)
    return len(piece.encode("utf-16-le", "surrogatepass")) // 2


WHITESPACE = str.maketrans({9: 32, 10: 32, 11: 32, 12: 32})


def code_piece(piece, after_space):
    """A stretch outside literals: comments become one space and runs of ASCII whitespace collapse to one."""
    if "#" in piece:
        parts = []
        position = 0
        while True:
            hash_at = piece.find("#", position)
            if hash_at < 0:
                parts.append(piece[position:])
                break
            parts.append(piece[position:hash_at])
            parts.append(" ")
            line_end = piece.find(LF, hash_at)
            if line_end < 0:
                break
            position = line_end
        piece = "".join(parts)
    piece = piece.translate(WHITESPACE)
    while "  " in piece:
        piece = piece.replace("  ", " ")
    if after_space and piece.startswith(" "):
        piece = piece[1:]
    return piece


def normalize(text, ranges, points):
    """The text with comments out and whitespace collapsed outside literals; also where each point lands in it."""
    pieces = []
    length = 0
    after_space = False
    where = {}
    ordered = sorted(set(points))
    next_point = 0
    cursor = 0
    regions = []
    previous_end = 0
    for start, end in sorted(ranges):
        if start < previous_end or end <= start:
            continue
        if start > previous_end:
            regions.append((previous_end, start, False))
        regions.append((start, end, True))
        previous_end = end
    if previous_end < len(text):
        regions.append((previous_end, len(text), False))
    for start, end, literal in regions:
        cursor = start
        while True:
            while next_point < len(ordered) and ordered[next_point] <= cursor:
                where[ordered[next_point]] = length
                next_point += 1
            stop = end
            if next_point < len(ordered) and ordered[next_point] < end:
                stop = ordered[next_point]
            if stop > cursor:
                piece = text[cursor:stop]
                if literal:
                    after_space = False
                else:
                    piece = code_piece(piece, after_space)
                    if piece:
                        after_space = piece.endswith(" ")
                pieces.append(piece)
                length += utf16_length(piece)
                cursor = stop
            if cursor >= end:
                break
    while next_point < len(ordered):
        where[ordered[next_point]] = length
        next_point += 1
    return "".join(pieces), where


def deeper_than_cap(tree):
    """Whether any node of the tree sits deeper than MAX_DEPTH. Iterative: an explicit stack, never recursion."""
    stack = [(tree, 0)]
    while stack:
        node, depth = stack.pop()
        if depth > MAX_DEPTH:
            return True
        for child in ast.iter_child_nodes(node):
            stack.append((child, depth + 1))
    return False


def build(text):
    text = text.replace(CR + LF, LF).replace(CR, LF)
    if text.startswith(BOM):
        text = text[1:]
    tree = ast.parse(text, "<pharn-guard-python-index>")
    if deeper_than_cap(tree):
        return {"parsed": False, "reason": "too-deep"}
    source = Source(text)
    aliases = import_aliases(tree)
    pairs = alias_pairs(aliases)
    if pairs is None:
        return {"parsed": False, "reason": "too-large"}
    module_marks = pytestmark_modifiers(tree.body, aliases)

    blocks = []
    mocks = []
    assertions = []
    ranges = []
    awaited = set()
    removed = {}
    module_skips = []
    stack = [(tree, (None, 0, (), None, False, False, False, False, False, False))]
    while stack:
        node, ctx = stack.pop()
        kind_of = type(node)

        if kind_of in FUNCTIONS:
            block = ctx[BLOCK]
            scope = ctx[SCOPE]
            kind = block_kind(node, scope, aliases) if scope < 2 else None
            record = [None]
            for field in ("decorator_list", "args", "returns", "type_params"):
                value = getattr(node, field, None)
                if isinstance(value, list):
                    stack.extend((child, ctx) for child in value)
                elif value is not None:
                    stack.append((value, ctx))
            if kind is not None:
                entry = new_block(
                    source,
                    node,
                    kind,
                    ctx[CHAIN] + (node.name[:MAX_NAME],),
                    decorator_modifiers(node.decorator_list, aliases),
                )
                switch_off(entry, ctx, removed.get(id(node)))
                entry["empty_table"] = empty_table(node.decorator_list, aliases)
                entry["table_rows"] = table_rows(node.decorator_list, aliases)
                blocks.append(entry)
                inner = (entry, 2, ctx[CHAIN], record, False, False, False, ctx[FSTR], False, False)
            else:
                inner = (
                    block, 2, ctx[CHAIN], record, ctx[TRY], ctx[COND], block is not None, ctx[FSTR], False, ctx[FALSE]
                )
            stack.extend((child, inner) for child in node.body)
            continue

        if kind_of is ast.ClassDef:
            scope = ctx[SCOPE]
            for field in ("decorator_list", "bases", "keywords", "type_params"):
                stack.extend((child, ctx) for child in getattr(node, field, ()))
            if scope < 2 and is_test_class(node):
                chain = ctx[CHAIN] + (node.name[:MAX_NAME],)
                mods = decorator_modifiers(node.decorator_list, aliases) + pytestmark_modifiers(node.body, aliases)
                entry = new_block(source, node, "describe", chain, mods)
                switch_off(entry, ctx, removed.get(id(node)) or class_test_off(node.body))
                entry["empty_table"] = empty_table(node.decorator_list, aliases)
                entry["table_rows"] = None
                blocks.append(entry)
                removed.update(removals(node.body))
                inner = (entry, 1, chain, None, False, False, False, ctx[FSTR], False, False)
            else:
                block = ctx[BLOCK]
                inner = (
                    block, 2, ctx[CHAIN], None, ctx[TRY], ctx[COND], block is not None, ctx[FSTR], False, ctx[FALSE]
                )
            stack.extend((child, inner) for child in node.body)
            continue

        if ctx[SCOPE] < 2:
            # Module or test-class code: a def or class of a statement list here may be taken out by a later statement.
            for value in ast.iter_fields(node):
                statements = value[1]
                if isinstance(statements, list) and statements and isinstance(statements[0], ast.stmt):
                    removed.update(removals(statements))

        if kind_of is ast.Lambda:
            stack.append((node.args, ctx))
            inner = ctx[:NESTED] + (True,) + ctx[NESTED + 1:]
            stack.append((node.body, inner))
            continue

        if kind_of in TRIES and node.handlers:
            inside = ctx[:TRY] + (True,) + ctx[TRY + 1:]
            for field, value in ast.iter_fields(node):
                if isinstance(value, list):
                    use = inside if field == "body" else ctx
                    stack.extend((child, use) for child in value if isinstance(child, ast.AST))
            continue

        child_ctx = ctx
        if kind_of in CONDITIONALS:
            child_ctx = ctx[:COND] + (True,) + ctx[COND + 1:]
            if kind_of is ast.If:
                child_ctx = child_ctx[:IF] + (True,) + child_ctx[IF + 1:]
                in_false = ctx[FALSE] or is_falsy_literal(node.test)
                false_ctx = child_ctx[:FALSE] + (in_false,)
                stack.append((node.test, child_ctx))
                stack.extend((child, false_ctx) for child in node.body)
                stack.extend((child, child_ctx) for child in node.orelse)
                continue
        elif kind_of in FSTRINGS:
            if not ctx[FSTR]:
                ranges.append((source.start(node), source.end(node)))
            child_ctx = ctx[:FSTR] + (True,) + ctx[FSTR + 1:]
        elif kind_of is ast.Constant:
            if not ctx[FSTR] and isinstance(node.value, (str, bytes)):
                ranges.append((source.start(node), source.end(node)))
            continue
        elif kind_of is ast.Return:
            function = ctx[FN]
            if function is not None:
                end = (node.end_lineno, node.end_col_offset)
                if function[0] is None or end < function[0]:
                    function[0] = end
        elif kind_of is ast.Await:
            if isinstance(node.value, ast.Call):
                awaited.add(id(node.value))
        elif kind_of is ast.Assert:
            block = ctx[BLOCK]
            if block is not None:
                assertions.append((block, node.lineno, node.col_offset, assert_chain(node.test, aliases), False, ctx))
        elif kind_of is ast.Raise:
            block = ctx[BLOCK]
            if block is not None and block["kind"] != "describe" and not ctx[NESTED] and node.exc is not None:
                raised = node.exc.func if isinstance(node.exc, ast.Call) else node.exc
                if canonical(dotted(raised), SKIP_EXCEPTIONS, aliases) is not None:
                    block["mods"].append("skipIf" if ctx[COND] else "skip")
        elif kind_of is ast.Call:
            callee = dotted(node.func)
            block = ctx[BLOCK]
            if block is None and ctx[SCOPE] == 0 and not ctx[NESTED]:
                module_call = canonical(callee, MODULE_SKIPS, aliases)
                if module_call == "pytest.importorskip" or (module_call == "pytest.skip" and allows_module_level(node)):
                    module_skips.append(node.lineno)
            if callee in MOCK_CALLEES:
                mocks.append((node.lineno, node.col_offset, callee, mock_specifier(callee, node)))
            if block is not None and callee is not None:
                chain = call_assertion(callee, node, aliases)
                if chain is not None:
                    assertions.append((block, node.lineno, node.col_offset, chain, id(node) in awaited, ctx))
                elif block["kind"] != "describe" and not ctx[NESTED]:
                    body_call = canonical(callee, BODY_CALLS, aliases)
                    if body_call == "pytest.skip" or callee == "self.skipTest":
                        block["mods"].append("skipIf" if ctx[COND] else "skip")
                    elif body_call == "pytest.xfail":
                        block["mods"].append("fails")
                        if ctx[COND]:
                            block["mods"].append("skipIf")
        stack.extend((child, child_ctx) for child in ast.iter_child_nodes(node))

    if module_marks:
        for block in blocks:
            block["mods"].extend(module_marks)

    for block, line, col, chain, is_awaited, ctx in assertions:
        function = ctx[FN]
        early = function is not None and function[0] is not None and function[0] <= (line, col)
        block["assertions"].append((line, col, chain, is_awaited, ctx[TRY], early, ctx[FALSE]))

    blocks.sort(key=lambda b: (b["line"], b["col"]))
    mocks.sort(key=lambda m: (m[0], m[1]))
    if not blocks:
        normalized = ""
        where = {}
    else:
        points = []
        for block in blocks:
            points.append(block["body_start"])
            points.append(block["body_end"])
        normalized, where = normalize(text, ranges, points)
    module_skip = min(module_skips) if module_skips else None
    out_blocks = []
    for block in blocks:
        block["assertions"].sort(key=lambda a: (a[0], a[1]))
        out_blocks.append(switch_off_fields(block, module_skip, {
            "kind": block["kind"],
            "name": block["name"],
            "path": list(block["path"]),
            "line": block["line"],
            "endLine": block["end_line"],
            "modifiers": block["mods"],
            "bodyStart": where[block["body_start"]],
            "bodyEnd": where[block["body_end"]],
            "assertions": [
                dict(
                    {"chain": a[2], "line": a[0], "awaited": a[3], "inTryCatch": a[4], "afterEarlyReturn": a[5]},
                    **({"underFalseIf": True} if a[6] else {})
                )
                for a in block["assertions"]
            ],
        }))
    out = {
        "parsed": True,
        "normalized": normalized,
        "tests": out_blocks,
        "mocks": [{"callee": m[2], "specifier": m[3], "line": m[0]} for m in mocks],
    }
    imports = module_imports(tree)
    if imports:
        out["imports"] = imports
    if pairs:
        out["aliases"] = pairs
    return out


def switch_off(entry, ctx, removed_at):
    """Records on a new block whether it sits under an if, and the line of the statement that takes it out of
    collection (which makes it a skip)."""
    entry["guarded"] = ctx[IF]
    entry["removed_at"] = removed_at
    if removed_at is not None:
        entry["mods"].append("skip")


def switch_off_fields(block, module_skip, out):
    """The output block with the optional fields: written only when they hold, so a block without one is unchanged."""
    if block["guarded"]:
        out["guarded"] = "if"
    if block["empty_table"]:
        out["emptyTable"] = True
    if block["removed_at"] is not None:
        out["removedAt"] = block["removed_at"]
    if module_skip is not None:
        out["moduleSkip"] = module_skip
    rows = block["table_rows"]
    if rows is not None and rows >= 1 and block["kind"] == "test":
        out["tableRows"] = rows
    return out


def new_block(source, node, kind, path, mods):
    first = node.body[0]
    last = node.body[-1]
    body_start = source.start(first)
    if isinstance(first, FUNCTIONS + (ast.ClassDef,)):
        for decorator in first.decorator_list:
            body_start = min(body_start, source.at_sign(decorator))
    body_end = source.end(last)
    return {
        "kind": kind,
        "name": node.name[:MAX_NAME],
        "path": path,
        "line": node.lineno,
        "col": node.col_offset,
        "end_line": node.end_lineno,
        "mods": mods,
        "body_start": body_start,
        "body_end": body_end,
        "assertions": [],
    }


def refusal(error):
    if isinstance(error, RecursionError):
        return "too-deep"
    if isinstance(error, SyntaxError):
        message = str(error)
        if "too many nested parentheses" in message or "too many levels of indentation" in message:
            return "too-deep"
        return "syntax-error"
    if isinstance(error, ValueError):
        return "syntax-error"
    if isinstance(error, MemoryError):
        return "too-deep" if "too complex" in str(error) else "too-large"
    return "parser-threw"


def index_file(text):
    try:
        return build(text)
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        return {"parsed": False, "reason": refusal(error)}


def too_long(*names):
    """Whether any of the names is over MAX_NAME UTF-16 units. A name is refused, never cut by slicing."""
    for name in names:
        if name is not None and utf16_length(name) > MAX_NAME:
            return True
    return False


def definition_start(node, lines):
    """The first line of a def or class statement: the line of its first decorator's at-sign, else its own line. The
    decorator expression starts after the at-sign, which may sit on an earlier line (a backslash continuation or an
    opening parenthesis), so the start moves up to the nearest line that begins with an at-sign."""
    if not node.decorator_list:
        return node.lineno
    start = node.decorator_list[0].lineno
    while start > 1 and not lines[start - 1].lstrip().startswith("@"):
        start -= 1
    return start


def source_definitions(tree, lines):
    """The top-level def, async def and class statements and the members of every class body, in source order. A
    definition's line is its first decorator line, so a changed decorator is a change to the definition. A class entry
    also gives hasBases (a base, a keyword such as a metaclass, or a decorator on the class statement: the class may
    inherit or be replaced) and rebound (the names its body binds other than by a direct def or class, see
    scope_rebound). None when a name is over MAX_NAME UTF-16 units or a class list is past MAX_REBOUND."""
    defs = []
    stack = [(statement, None) for statement in reversed(tree.body)]
    while stack:
        node, parent = stack.pop()
        is_class = isinstance(node, ast.ClassDef)
        if not (is_class or isinstance(node, FUNCTIONS)):
            continue
        if too_long(node.name):
            return None
        position = len(defs)
        entry = {
            "name": node.name,
            "kind": "class" if is_class else "def",
            "line": definition_start(node, lines),
            "endLine": node.end_lineno,
            "parent": parent,
        }
        if is_class:
            names, class_star, class_attrs = scope_rebound(node.body, True, False)
            if names is None:
                return None
            entry["hasBases"] = bool(node.bases or node.keywords or node.decorator_list)
            entry["rebound"] = names
        defs.append(entry)
        if len(defs) > MAX_SOURCE_ENTRIES:
            return None
        if is_class:
            for member in reversed(node.body):
                stack.append((member, position))
    return defs


def source_bindings(tree):
    """The names the module's top-level import statements bind, in source order, and whether one is a top-level star
    import (scope_rebound finds the nested ones)."""
    binds = []
    star = False
    for node in tree.body:
        if isinstance(node, ast.Import):
            for item in node.names:
                if item.asname:
                    entry = {"name": item.asname, "level": 0, "module": item.name, "attr": None, "plain": False}
                else:
                    first = item.name.split(".")[0]
                    entry = {"name": first, "level": 0, "module": item.name, "attr": None, "plain": True}
                binds.append(entry)
        elif isinstance(node, ast.ImportFrom):
            level = node.level or 0
            module = node.module or ""
            for item in node.names:
                if item.name == "*":
                    star = True
                    continue
                binds.append({
                    "name": item.asname or item.name,
                    "level": level,
                    "module": module,
                    "attr": item.name,
                    "plain": False,
                })
        else:
            continue
        if len(binds) > MAX_SOURCE_ENTRIES:
            return None, star
    for entry in binds:
        if entry["level"] > MAX_NAME or too_long(entry["name"], entry["module"], entry["attr"]):
            return None, star
    return binds, star


BODY_FIELDS = ("body", "orelse", "finalbody", "handlers", "cases")


def target_names(target, names):
    """Adds the plain names an assignment, loop, with or del target binds, through tuple, list and starred unpacking."""
    stack = [target]
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Name):
            names[node.id] = None
        elif isinstance(node, (ast.Tuple, ast.List)):
            stack.extend(reversed(node.elts))
        elif isinstance(node, ast.Starred):
            stack.append(node.value)


def walrus_targets(node, names):
    """Adds the targets of every walrus in the expression fields of a statement (its body fields left out). A walrus
    inside a lambda is added too: a name reported as bound again that is not only makes the lookup report more."""
    for field, value in ast.iter_fields(node):
        if field in BODY_FIELDS:
            continue
        for child in value if isinstance(value, list) else [value]:
            if isinstance(child, ast.AST):
                for inner in ast.walk(child):
                    if isinstance(inner, ast.NamedExpr) and isinstance(inner.target, ast.Name):
                        names[inner.target.id] = None


def attr_paths(target, attrs):
    """Adds the dotted chain of every attribute target (A.b, A.b.c) whose innermost value is a plain name, through tuple,
    list and starred unpacking. A chain on a call or a subscript is not a path the lookup can name, and is left out."""
    stack = [target]
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Attribute):
            parts = []
            inner = node
            while isinstance(inner, ast.Attribute):
                parts.append(inner.attr)
                inner = inner.value
            if isinstance(inner, ast.Name):
                parts.append(inner.id)
                parts.reverse()
                attrs[".".join(parts)] = None
        elif isinstance(node, (ast.Tuple, ast.List)):
            stack.extend(reversed(node.elts))
        elif isinstance(node, ast.Starred):
            stack.append(node.value)


def bound_targets(target, names, attrs):
    """Adds what one assignment, loop, with or del target binds: its plain names, and, when attrs is a dict, its
    attribute paths."""
    target_names(target, names)
    if attrs is not None:
        attr_paths(target, attrs)


def global_names(tree, names):
    """Adds the names of every global statement of the tree, in a function, a method, a class body or the module, at any
    depth: a function that declares a name global can rebind it at module scope when it runs. One ast.walk, which is
    iterative and is reached only after the depth cap; the names come in its breadth-first order."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Global):
            for name in node.names:
                names[name] = None


def scope_rebound(statements, top_imports, collect_attrs):
    """The names a statement list binds other than by a direct def, async def or class, once each in source order, and
    whether a star import sits under an if, try, with, for or while. That is: assignment, loop, with, except and del
    targets, walrus targets, match captures, and every import, def and class nested under such a statement. The direct
    imports of the list are added too when top_imports is true (a class body: it has no binding table; the module's are
    its binds). An explicit stack walks the statements and their bodies; a def or class body is never entered. When
    collect_attrs is true the dotted attribute paths of the same targets are collected as well (a module-scope walk
    only). Returns (names, star, attrs): names is None when the names, or the attribute paths, are longer than
    MAX_REBOUND or one is over MAX_NAME UTF-16 units; attrs is None when collect_attrs is false."""
    names = {}
    attrs = {} if collect_attrs else None
    star = False
    stack = [(statement, False) for statement in reversed(statements)]
    while stack:
        node, nested = stack.pop()
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if nested or top_imports:
                for item in node.names:
                    if item.name == "*":
                        star = True
                    elif item.asname:
                        names[item.asname] = None
                    elif isinstance(node, ast.ImportFrom):
                        names[item.name] = None
                    else:
                        names[item.name.split(".")[0]] = None
        else:
            walrus_targets(node, names)
            if isinstance(node, FUNCTIONS + (ast.ClassDef,)):
                if nested:
                    names[node.name] = None
            else:
                if isinstance(node, ast.Assign):
                    for target in node.targets:
                        bound_targets(target, names, attrs)
                elif isinstance(node, (ast.AugAssign, ast.AnnAssign, ast.For, ast.AsyncFor)):
                    bound_targets(node.target, names, attrs)
                elif isinstance(node, (ast.With, ast.AsyncWith)):
                    for item in node.items:
                        if item.optional_vars is not None:
                            bound_targets(item.optional_vars, names, attrs)
                elif isinstance(node, ast.Delete):
                    for target in node.targets:
                        bound_targets(target, names, attrs)
                elif type(node).__name__ == "TypeAlias":
                    target_names(node.name, names)
                children = []
                for field in ("body", "orelse", "finalbody"):
                    value = getattr(node, field, None)
                    if isinstance(value, list):
                        children.extend(value)
                for handler in getattr(node, "handlers", None) or ():
                    if handler.name:
                        names[handler.name] = None
                    walrus_targets(handler, names)
                    children.extend(handler.body)
                for case in getattr(node, "cases", None) or ():
                    walrus_targets(case, names)
                    for inner in ast.walk(case.pattern):
                        kind = type(inner).__name__
                        if kind in ("MatchAs", "MatchStar") and inner.name:
                            names[inner.name] = None
                        elif kind == "MatchMapping" and inner.rest:
                            names[inner.rest] = None
                    children.extend(case.body)
                stack.extend((child, True) for child in reversed(children))
        if len(names) > MAX_REBOUND or (attrs is not None and len(attrs) > MAX_REBOUND):
            return None, star, None
    if too_long(*names) or (attrs is not None and too_long(*attrs)):
        return None, star, None
    return list(names), star, (list(attrs) if attrs is not None else None)


def source_build(text):
    text = text.replace(CR + LF, LF).replace(CR, LF)
    if text.startswith(BOM):
        text = text[1:]
    tree = ast.parse(text, "<pharn-guard-python-index>")
    if deeper_than_cap(tree):
        return {"parsed": False, "reason": "too-deep"}
    defs = source_definitions(tree, text.split(LF))
    binds, star = source_bindings(tree)
    names, nested_star, attrs = scope_rebound(tree.body, False, True)
    if defs is None or binds is None or names is None:
        return {"parsed": False, "reason": "too-large"}
    # A global statement anywhere declares a name the module may bind when a function runs: it joins the list.
    declared = dict.fromkeys(names)
    global_names(tree, declared)
    if len(declared) > MAX_REBOUND or too_long(*declared):
        return {"parsed": False, "reason": "too-large"}
    return {
        "parsed": True,
        "defs": defs,
        "binds": binds,
        "star": star or nested_star,
        "rebound": list(declared),
        "reboundAttrs": attrs,
    }


def source_entry(text):
    try:
        return source_build(text)
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        return {"parsed": False, "reason": refusal(error)}


def encode(entry):
    """One output entry as the bytes the script writes: compact JSON, UTF-8, an unpaired surrogate replaced."""
    return json.dumps(entry, ensure_ascii=False, separators=(",", ":")).encode("utf-8", "replace")


def refused_piece(item):
    return encode({"id": item["id"], "parsed": False, "reason": "too-large"})


def main():
    started = CLOCK()
    items = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    # Every size is the length in bytes of a piece encoded as it is written, and one byte for each separator.
    pieces = []
    total = 1
    later = 0
    for item in items:
        if item.get("source") is True:
            later += len(refused_piece(item)) + 1
    tripped = False
    for item in items:
        if item.get("source") is True:
            # The refusal of this item and of every later one stays reserved, so the output budget can be kept.
            later -= len(refused_piece(item)) + 1
            late = CLOCK() - started >= SOURCE_SECONDS
            if tripped or late:
                piece = refused_piece(item)
            else:
                entry = {"id": item["id"]}
                entry.update(source_entry(item["text"]))
                piece = encode(entry)
                if total + len(piece) + 1 + later > MAX_OUTPUT_BYTES:
                    tripped = True
                    piece = refused_piece(item)
        else:
            result = index_file(item["text"])
            entry = {"id": item["id"]}
            entry.update(result)
            piece = encode(entry)
        pieces.append(piece)
        total += len(piece) + 1
    data = b"[" + b",".join(pieces) + b"]"
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


main()
`;
