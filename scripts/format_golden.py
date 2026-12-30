"""Generate the expected results of str.format() with Python.

A xacro file cannot write a replacement field inside ${...}, because the
first "}" ends the expression, but a template may come from a property or
from a YAML file: <xacro:property name="tpl" value="{}_link_{:02d}"/> and
then ${tpl.format(prefix, i)}. The official xacro formats it with Python
itself. Robot Studio has its own implementation (strFormat in
src/core/xacro/pyeval.js and formatValue in src/core/xacro/pyvalue.js), so
Python is the reference: this script makes random templates and arguments
from a fixed seed and writes what Python returns for each, or the type of
the exception it raises, to tests/fixtures/format/expected.json.
tests/str-format.test.js evaluates the same expressions and compares.

Usage: python scripts/format_golden.py            (writes expected.json)
       python scripts/format_golden.py --check    (fails if it would change)
       python scripts/format_golden.py --fuzz N SEED   (prints N other cases as JSON)
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPECTED = ROOT / "tests" / "fixtures" / "format" / "expected.json"
COUNT = 4000
SEED = 20261230

rnd = random.Random(SEED)

INF = float("inf")
NAN = float("nan")
NAMES = {"__builtins__": {}, "inf": INF, "nan": NAN}

FLOATS = [0.0, -0.0, 0.5, 1.5, 2.5, 0.125, 0.375, 1e22, 1e-7, 123456789.0, 5e-324,
          1.7976931348623157e308, 0.1, 0.15, 0.25, 1.005, 2.675, 99.995, 999999.5, 9.5,
          0.0001, 0.00001, 123456.0, 1234567.0, 1e16, 1e15, 0.3, 1 / 3, 2 / 3, 1e100, 1e-100,
          0.05, 0.045, 1.45, 8.5, 9.995, 0.999999, 99999.95, 4.35, 1e21, 1e20, 3.0, 100.0,
          12.0, 123.0, 1234.5, 0.001, -0.001, 0.0004, 12345678.9, 1e6, 1e5, 999.5, 0.5e-4]  # fmt: skip
STRS = ["", "a", "ab", "arm_link", "hello world", "é", "中文", "😀", "a😀b", "it's", 'say "hi"',
        "50%", "x y", "tab\there", "{}", "}{"]  # fmt: skip
FILL_ALIGN = ["", "", "", "", "", "<", ">", "^", "=", "*<", "*>", "*^", "*=", "0=", "0<", "0>",
              "0^", "x^", " >", "é^", "😀>", "+<", "#>", "-^", "_=", ",>", ".<", "z^"]  # fmt: skip
WIDTHS = ["", "", "", "1", "3", "6", "9", "12", "17", "25"]
PRECISIONS = ["", "", "", ".0", ".1", ".2", ".3", ".6", ".10", ".17"]
INT_TYPES = ["", "d", "d", "d", "b", "o", "x", "X", "c", "n"]
FLOAT_TYPES = ["", "", "e", "E", "f", "f", "F", "g", "g", "G", "%", "n"]
ANY_TYPES = list("bcdeEfFgGnosxX%") + ["y", "é", "?"]


def rand_float():
    r = rnd.random()
    if r < 0.4:
        v = rnd.choice(FLOATS)
        return -v if rnd.random() < 0.3 else v
    if r < 0.65:
        return rnd.uniform(-1000, 1000)
    if r < 0.8:
        return rnd.uniform(-1, 1) * 10 ** rnd.randint(-30, 30)
    if r < 0.93:
        return float(rnd.randint(-10**7, 10**7)) / rnd.choice([1, 2, 4, 8, 10, 16, 100, 1000])
    return rnd.choice([INF, -INF, NAN])


def rand_int():
    r = rnd.random()
    if r < 0.45:
        return rnd.randint(-300, 300)
    if r < 0.8:
        return rnd.randint(-10**9, 10**9)
    if r < 0.93:
        return rnd.randint(-10**30, 10**30)
    return rnd.choice([True, False, 0, 10**400])


def rand_value(kind):
    if kind == "int":
        return rand_int()
    if kind == "char":
        return rnd.choice([65, 97, 0x4E2D, 0x1F600, 0xE9, 48, -1, 0x110000, 10**20, True])
    if kind == "float":
        return rand_float()
    if kind == "str":
        return rnd.choice(STRS)
    return rnd.choice([None, [1, "a", 2.5], (1, 2), {"a": 1}, [], (), {}, [None, True]])


def valid_spec(kind):
    """A format spec that suits a value of this kind."""
    if kind == "other":
        return ""
    aligns = FILL_ALIGN if kind != "str" else [f for f in FILL_ALIGN if not f.endswith("=")]
    spec = rnd.choice(aligns)
    type_ = (rnd.choice(["", "s"]) if kind == "str" else "c" if kind == "char"
             else rnd.choice(INT_TYPES + FLOAT_TYPES[2:6]) if kind == "int" else rnd.choice(FLOAT_TYPES))  # fmt: skip
    real = kind == "float" or type_ in tuple("eEfFgG%")
    if kind in ("int", "float") and type_ != "c":
        spec += rnd.choice(["", "", "", "+", "-", " "])
        spec += "z" if real and rnd.random() < 0.15 else ""
        spec += rnd.choice(["", "", "", "#"])
    spec += rnd.choice(["", "", "", "0"])
    spec += rnd.choice(WIDTHS)
    if type_ in tuple("boxX"):
        spec += rnd.choice(["", "", "_"])
    elif kind in ("int", "float") and type_ not in ("c", "n"):
        spec += rnd.choice(["", "", "", ",", "_"])
    if real or kind == "str":
        spec += rnd.choice(PRECISIONS)
    return spec + type_


def rand_spec(kind):
    """A format spec: four times in five one that suits the value, or else anything."""
    if rnd.random() < 0.8:
        return valid_spec(kind)
    spec = rnd.choice(FILL_ALIGN)
    spec += rnd.choice(["", "", "", "", "+", "-", " "])
    spec += rnd.choice(["", "", "", "", "", "", "z"])
    spec += rnd.choice(["", "", "", "#"])
    spec += rnd.choice(["", "", "", "0"])
    spec += rnd.choice(WIDTHS)
    spec += rnd.choice(["", "", "", "", ",", "_"]) if rnd.random() < 0.95 else rnd.choice([",_", "_,", ",,", "__"])
    spec += rnd.choice(PRECISIONS) if rnd.random() < 0.95 else rnd.choice([".", ".25", ".x"])
    r = rnd.random()
    if r < 0.15:
        spec += rnd.choice(ANY_TYPES)
    elif kind in ("int", "char"):
        spec += "c" if kind == "char" and r < 0.8 else rnd.choice(INT_TYPES + FLOAT_TYPES[2:5])
    elif kind == "float":
        spec += rnd.choice(FLOAT_TYPES)
    elif kind == "str":
        spec += rnd.choice(["", "", "s", "s"])
    if rnd.random() < 0.03:
        spec += rnd.choice(["d", "5", " ", "<"])
    return spec


def simple_spec(kind):
    """The specs a robot description is likely to use."""
    if kind == "int":
        return rnd.choice(["", "d", "02d", "03d", "5d", "<5d", "x", "#x", "04x", ",", "+d"])
    if kind == "float":
        return rnd.choice(["", ".2f", ".3f", ".4f", "8.3f", "+.2e", ".6g", "g", ".1%", "08.3f", ",.2f"])
    if kind == "str":
        return rnd.choice(["", "s", ">8", "<8", "^8", "*^9", ".2", "8.3"])
    return ""


def case():
    """A template, its positional arguments and its keyword arguments."""
    args = []
    kwargs = {}
    template = ""
    style = rnd.choice(["auto", "auto", "auto", "manual", "named", "mixed"])
    for _ in range(rnd.choice([1, 1, 1, 2, 2, 3])):
        template += rnd.choice(["", "", "x=", "[", " ", "{{", "}}", "é", "100% ", "a{{b}}c "])
        kind = rnd.choice(["int", "int", "int", "char", "float", "float", "float", "str", "str", "other"])
        value = rand_value(kind)
        r = rnd.random()
        spec = simple_spec(kind) if r < 0.25 else "" if r < 0.3 else rand_spec(kind)
        # where the value is: in a list, a dict, or by itself
        suffix = ""
        r = rnd.random()
        if r < 0.05:
            value, suffix = [value, 0], "[0]"
        elif r < 0.09:
            value, suffix = {"k": value}, "[k]"
        elif r < 0.11:
            value, suffix = {7: value}, "[7]"
        elif r < 0.13 and kind in ("int", "float"):
            suffix = rnd.choice([".real", ".imag", ".numerator", ".denominator"])
        elif r < 0.15:
            suffix = rnd.choice([".nosuch", "[0]", "[k]", "[9]", "[-1]", ".", "[]", "[0", "[0]x", "[0][0]"])
        how = style if style != "mixed" else rnd.choice(["auto", "manual", "named"])
        if how == "named":
            name = rnd.choice(["a", "b", "name", "long name", "k2"])
            kwargs[name] = value
        else:
            name = "" if how == "auto" else str(len(args))
            args.append(value)
        conversion = rnd.choice(["", "", "", "", "", "", "", "!r", "!s", "!a"])
        if conversion and rnd.random() < 0.5:
            spec = simple_spec("str") if rnd.random() < 0.8 else spec
        if rnd.random() < 0.01:
            conversion = rnd.choice(["!x", "!", "!rr", "!r "])
        # a width or a precision that is a field of its own
        if spec and rnd.random() < 0.08:
            digits = "".join(ch for ch in spec if ch.isdigit())
            if digits and how != "named":
                nested = "{}" if how == "auto" else "{%d}" % len(args)
                args.append(rnd.choice([int(digits[:2]), 5, 12, "x", 2.5]))
                spec = spec.replace(digits[:2], nested, 1)
            elif digits:
                kwargs["w"] = rnd.choice([int(digits[:2]), 7])
                spec = spec.replace(digits[:2], "{w}", 1)
        template += "{" + name + suffix + conversion + (":" + spec if spec or rnd.random() < 0.05 else "") + "}"
        template += rnd.choice(["", "", "|", " end"])
    r = rnd.random()
    if r < 0.03 and args:
        args.pop()  # too few
    elif r < 0.05:
        args.append(1)  # too many, which is not an error
    elif r < 0.07 and kwargs:
        kwargs.pop(next(iter(kwargs)))
    if rnd.random() < 0.015:
        template += rnd.choice(["{", "}", "{0", "{:", "{a!", "{!r", "{:{}", "{:{:{}}}", "{0.}"])
    return template, args, kwargs


def huge_width(template, args) -> bool:
    """Whether a field inside a spec could take a big number for its width.

    Python then builds a text of that many characters, where Robot Studio
    stops at 100,000: a limit, which tests/xacro-limits.test.js covers.
    """
    fields = template.replace("{{", "").replace("}}", "")
    depth = 0
    nested = False
    for ch in fields:
        if ch == "{":
            depth += 1
            nested = nested or depth > 1
        elif ch == "}":
            depth = max(0, depth - 1)
    return nested and any(isinstance(a, int) and abs(a) > 100_000 for a in args)


def cases(count: int) -> list[dict[str, str]]:
    out = []
    while len(out) < count:
        template, args, kwargs = case()
        if huge_width(template, args):
            continue
        if not args and kwargs and rnd.random() < 0.3:
            expr = "%r.format_map(%r)" % (template, kwargs)
        else:
            parts = [repr(a) for a in args] + ["%s=%r" % (k, v) for k, v in kwargs.items() if k.isidentifier()]
            expr = "%r.format(%s)" % (template, ", ".join(parts))
        try:
            out.append({"expr": expr, "value": eval(expr, dict(NAMES))})  # noqa: S307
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
            print(f"{EXPECTED} is out of date: run python scripts/format_golden.py")
            return 1
        print(f"{EXPECTED.name}: {COUNT} cases, up to date")
        return 0
    EXPECTED.parent.mkdir(parents=True, exist_ok=True)
    EXPECTED.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {COUNT} cases to {EXPECTED}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
