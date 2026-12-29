"""Generate the expected results of "%" string formatting with Python.

An expression in a xacro file formats text with Python's "%" operator
('%s_link_%02d' % (prefix, i)); the official xacro evaluates it with
Python itself. Robot Studio has its own implementation
(percentFormat in src/core/xacro/pyvalue.js), so Python is the reference:
this script makes random formats and arguments from a fixed seed and
writes what Python returns for each, or the type of the exception it
raises, to tests/fixtures/percent/expected.json.
tests/percent-format.test.js evaluates the same expressions and compares.

Usage: python scripts/percent_golden.py            (writes expected.json)
       python scripts/percent_golden.py --check    (fails if it would change)
       python scripts/percent_golden.py --fuzz N SEED   (prints N other cases as JSON)
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPECTED = ROOT / "tests" / "fixtures" / "percent" / "expected.json"
COUNT = 2000
SEED = 20261229

rnd = random.Random(SEED)

FLOATS = [0.0, -0.0, 0.5, 1.5, 2.5, 0.125, 0.375, 1e22, 1e-7, 123456789.0, 5e-324,
          1.7976931348623157e308, 0.1, 0.15, 0.25, 1.005, 2.675, 99.995, 999999.5, 9.5,
          0.0001, 0.00001, 123456.0, 1234567.0, 1e16, 1e15, 0.3, 1 / 3, 2 / 3, 1e100, 1e-100,
          0.05, 0.045, 1.45, 8.5, 9.995, 0.999999, 99999.95, 4.35, 1e21, 1e20, 3.0, 100.0]
STRS = ["", "a", "ab", "hello world", "é", "中文", "😀", "it's", 'say "hi"', "50%", "x y"]


def rand_float():
    r = rnd.random()
    if r < 0.4:
        v = rnd.choice(FLOATS)
        return -v if rnd.random() < 0.3 else v
    if r < 0.7:
        return rnd.uniform(-1000, 1000)
    if r < 0.85:
        return rnd.uniform(-1, 1) * 10 ** rnd.randint(-30, 30)
    return float(rnd.randint(-10**6, 10**6)) / rnd.choice([1, 2, 4, 8, 10, 16, 100, 1000])


def rand_int():
    r = rnd.random()
    if r < 0.5:
        return rnd.randint(-300, 300)
    if r < 0.8:
        return rnd.randint(-10**9, 10**9)
    return rnd.randint(-10**30, 10**30)


def rand_arg(conv):
    r = rnd.random()
    if conv in "diu":
        return rand_int() if r < 0.6 else rand_float() if r < 0.85 else rnd.choice([True, False, "x", None])
    if conv in "oxX":
        return rand_int() if r < 0.85 else rnd.choice([True, 1.5, "x", None])
    if conv in "eEfFgG":
        return rand_float() if r < 0.75 else rand_int() if r < 0.93 else rnd.choice([True, "x", None])
    if conv == "c":
        return rnd.choice([65, 97, 0x4E2D, 0x1F600, "a", "é", "ab", "", 1.5, -1, 0x110000, True])
    return rnd.choice([rand_int(), rand_float(), rnd.choice(STRS), None, True, [1, "a", 2.5],
                       (1, 2), {"a": 1}, [], rnd.choice(STRS)])


def rand_spec(keys):
    conv = rnd.choice("dddiiuoxXeEfffFgggGcsssra%")
    flags = "".join(rnd.sample("-+ #0", rnd.choice([0, 0, 0, 1, 1, 2, 3])))
    width = rnd.choice(["", "", "", "1", "5", "8", "12", "20", "*"])
    prec = rnd.choice(["", "", "", ".", ".0", ".1", ".2", ".3", ".6", ".10", ".17", ".25", ".*"])
    length = rnd.choice(["", "", "", "", "l", "h", "L"])
    key = ""
    if keys is not None:
        key = "(%s)" % rnd.choice(keys)
        width = width.replace("*", "4")
        prec = prec.replace("*", "2")
    return key, flags, width, prec, length, conv


def case():
    keyed = rnd.random() < 0.12
    keys = ["a", "b", "long name", "k(1)"] if keyed else None
    n = rnd.choice([1, 1, 1, 2, 3])
    fmt = ""
    args = []
    for _ in range(n):
        fmt += rnd.choice(["", "", "x=", "[", " ", "100%% ", "é"])
        key, flags, width, prec, length, conv = rand_spec(keys)
        fmt += "%" + key + flags + width + prec + length + conv
        if not keyed:
            if width == "*":
                args.append(rnd.choice([0, 3, 9, -7, 15]) if rnd.random() < 0.95 else 1.5)
            if prec == ".*":
                args.append(rnd.choice([0, 1, 2, 5, 12, -1]))
            if conv != "%" or flags or width or prec or length:
                args.append(rand_arg(conv))
        fmt += rnd.choice(["", "", "|", " end"])
    r = rnd.random()
    if keyed:
        arg = {k: rand_arg(rnd.choice("dfsx")) for k in keys if rnd.random() < 0.9}
    elif r < 0.04 and args:
        args.pop()  # too few
        arg = tuple(args)
    elif r < 0.08:
        args.append(1)  # too many
        arg = tuple(args)
    elif len(args) == 1 and r < 0.5 and not isinstance(args[0], tuple):
        arg = args[0]
    else:
        arg = tuple(args)
    if rnd.random() < 0.01:
        fmt += rnd.choice(["%", "%y", "%(a", "%5"])
    return fmt, arg


def cases(count: int) -> list[dict[str, str]]:
    out = []
    for _ in range(count):
        fmt, arg = case()
        expr = "%r %% %r" % (fmt, arg)
        try:
            out.append({"expr": expr, "value": fmt % arg})
        except Exception as exc:  # noqa: BLE001
            out.append({"expr": expr, "error": type(exc).__name__})
    return out


def main() -> int:
    global rnd
    if len(sys.argv) > 1 and sys.argv[1] == "--fuzz":
        rnd = random.Random(int(sys.argv[3]))
        json.dump(cases(int(sys.argv[2])), sys.stdout)
        return 0
    lines = ",\n".join(json.dumps(c, sort_keys=True) for c in cases(COUNT))
    text = f"[\n{lines}\n]\n"
    if len(sys.argv) > 1 and sys.argv[1] == "--check":
        if EXPECTED.read_text(encoding="utf-8") != text:
            print(f"{EXPECTED} is out of date: run python scripts/percent_golden.py")
            return 1
        print(f"{EXPECTED.name}: {COUNT} cases, up to date")
        return 0
    EXPECTED.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {COUNT} cases to {EXPECTED}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
