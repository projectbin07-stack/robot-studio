"""Generate the expected results of str and tuple methods with Python.

The official xacro evaluates an expression with Python, so every method of
a str works there. Robot Studio implements the methods itself (method() in
src/core/xacro/pyeval.js), so Python is the reference: this script calls
each method on a fixed set of strings and arguments and writes what Python
returns, or the type of the exception it raises, to
tests/fixtures/strmethods/expected.json. tests/str-methods.test.js
evaluates the same expressions and compares.

Usage: python scripts/str_golden.py            (writes expected.json)
       python scripts/str_golden.py --check    (fails if it would change)
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPECTED = ROOT / "tests" / "fixtures" / "strmethods" / "expected.json"

STRINGS = [
    "", "a", "arm_link", "Arm Link 2", "  padded  ", "a_b_c", "aaa", "MiXeD", "42", "-7", "+7",
    "3.14", "a\tb\tc", "line1\nline2\r\nline3\n", "they're here", "ABC", "x1y", " ", "\t\n",
    "tab\there", "_private", "a b  c ", " a b c", "Ab Cd", "ab cd", "AB_CD", "a\x1cb", "left_wheel_joint",
    "caf\u00e9", "\u4e2d\u6587", "\u00df", "\U0001f600x", "\u0661\u0662\u0663", "a\u00a0b", "x\u2028y",
]  # fmt: skip

CALLS = [
    ".upper()", ".lower()", ".capitalize()", ".title()", ".swapcase()", ".casefold()",
    ".zfill(0)", ".zfill(5)", ".zfill(12)", ".rjust(8)", ".rjust(8, '0')", ".rjust(2)",
    ".ljust(8)", ".ljust(8, '.')", ".center(8)", ".center(9)", ".center(9, '*')", ".center(4, '*')",
    ".split()", ".split(None, 1)", ".split(None, 2)", ".split('_')", ".split('_', 1)", ".split(' ')",
    ".rsplit()", ".rsplit(None, 1)", ".rsplit(None, 2)", ".rsplit('_')", ".rsplit('_', 1)",
    ".rsplit(' ', 2)", ".splitlines()", ".splitlines(True)", ".partition('_')", ".partition(' ')",
    ".rpartition('_')", ".rpartition(' ')", ".replace('a', 'X')", ".replace('a', 'X', 1)",
    ".replace('a', 'X', 0)", ".replace('a', 'X', -1)", ".replace('', '-')", ".replace('', '-', 2)",
    ".replace('_', '')", ".startswith('a')", ".startswith(('x', 'a', ' '))", ".startswith(())",
    ".endswith('c')", ".endswith(('k', 'c', '2'))", ".find('a')", ".find('_')", ".find('')",
    ".rfind('a')", ".rfind('_')", ".index('a')", ".index('x')", ".rindex('_')", ".count('a')",
    ".count('')", ".count('_')", ".isdigit()", ".isdecimal()", ".isnumeric()", ".isalpha()",
    ".isalnum()", ".isspace()", ".isupper()", ".islower()", ".istitle()", ".isidentifier()",
    ".isascii()", ".removeprefix('a')", ".removeprefix('arm_')", ".removeprefix('')",
    ".removesuffix('c')", ".removesuffix('_link')", ".removesuffix('')", ".expandtabs()",
    ".expandtabs(4)", ".expandtabs(0)", ".strip()", ".lstrip()", ".rstrip()", ".strip('a ')",
    ".lstrip('a')", ".rstrip('c ')", ".zfill('x')", ".rjust(8, 'ab')", ".partition('')",
    ".rpartition('')", ".rsplit('')", ".center()", ".find(1)", ".startswith(1)", ".endswith((1,))",
    ".replace('a')", ".nosuchmethod()",
]  # fmt: skip

OTHERS = [
    "(1, 2, 1).count(1)", "(1, 2, 3).index(2)", "(1, 2, 3).index(9)", "(1.0, True, 1).count(1)",
    "('a', 'b').index('b')", "().count(1)", "(1, 2).nosuchmethod()", "'-'.join(('a', 'b'))",
    "'%s' % 'arm'.capitalize()", "'link_' + '7'.zfill(3)", "'a,b;c'.replace(';', ',').split(',')",
    "'left_wheel_joint'.rsplit('_', 1)[0]", "'left_wheel_joint'.partition('_')[2]",
    "'base'.center(10, '=') + '|'", "'Arm'.swapcase().title()",
]  # fmt: skip


# The part of a string that a search looks at: start and end count
# characters, also where one of them takes two UTF-16 units.
WINDOW_STRINGS = ["", "a", "abcabc", "aXaXa", "aaaa", "\U0001f600a\U0001f600ab"]
WINDOW_NEEDLES = ["a", "", "ab", "\U0001f600"]
WINDOW_BOUNDS = [
    "1", "-1", "0, 0", "1, 3", "3, 1", "None, 2", "2, None", "-3, -1", "100", "0, 100",
    "True, False", "6, 6", "7", "-10**30, 10**30",
]  # fmt: skip
WINDOW_OTHERS = [
    ".find('a', 'x')", ".find('a', 1.0)", ".find('a', 1, 2, 3)", ".count('a', [1])",
    ".endswith('a', None, 1.5)", ".startswith(('b', 'a'), 1)", ".endswith(('a', ''), 0, -1)",
    ".startswith((), 1)", ".find(1, 2)", ".startswith(1, 2)", ".count('', 10**30)",
]  # fmt: skip


def window_calls() -> list[str]:
    out = []
    for needle in WINDOW_NEEDLES:
        for bounds in WINDOW_BOUNDS:
            for method in ("find", "rfind", "count", "startswith", "endswith"):
                out.append(f".{method}({needle!r}, {bounds})")
        for bounds in ("1", "0, 0", "-3, None"):
            for method in ("index", "rindex"):
                out.append(f".{method}({needle!r}, {bounds})")
    return out + WINDOW_OTHERS


def cases() -> list[dict[str, str]]:
    out = []
    window = [repr(s) + call for s in WINDOW_STRINGS for call in window_calls()]
    for expr in [repr(s) + call for s in STRINGS for call in CALLS] + OTHERS + window:
        try:
            out.append({"expr": expr, "value": str(eval(expr, {"__builtins__": {}}, {}))})
        except Exception as exc:  # noqa: BLE001
            out.append({"expr": expr, "error": type(exc).__name__})
    return out


def main() -> int:
    found = cases()
    lines = ",\n".join(json.dumps(c, sort_keys=True) for c in found)
    text = f"[\n{lines}\n]\n"
    if len(sys.argv) > 1 and sys.argv[1] == "--check":
        if EXPECTED.read_text(encoding="utf-8") != text:
            print(f"{EXPECTED} is out of date: run python scripts/str_golden.py")
            return 1
        print(f"{EXPECTED.name}: {len(found)} cases, up to date")
        return 0
    EXPECTED.parent.mkdir(parents=True, exist_ok=True)
    EXPECTED.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {len(found)} cases to {EXPECTED}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
