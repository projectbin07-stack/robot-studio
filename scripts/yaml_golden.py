"""Generate the expected values of the YAML reader's tests with PyYAML.

Robot Studio reads the files of xacro.load_yaml() with its own YAML reader
(src/core/yaml.js). The official xacro reads them with PyYAML's safe_load,
so that is the reference: this script runs every case of
tests/fixtures/yaml/cases.txt through PyYAML (pinned in
scripts/requirements-golden.txt) and writes what it returns, with the type
of every value, to tests/fixtures/yaml/expected.json. tests/yaml.test.js
compares the reader with that file.

A case starts with a line "#### name"; a name starting with "error:" is one
PyYAML must reject. Cases whose every character matters (tabs, carriage
returns, a file without a last line break, characters that a text file
does not keep) are in tests/fixtures/yaml/exact.json instead, as pairs of
a name and the text. Tags such as !degrees are given the value
"<tag> <text>", which the test does as well, so the cases do not depend on
xacro's units.

Two more lists of documents have no names, and one line of the result each:

  probes.json   documents written while the reader was compared with
                PyYAML's scanner and constructors, and documents drawn at
                random from generators of tokens, of layouts and of tagged
                scalars. PyYAML's answers are in probes.expected.json.

  merges.json   documents with merge keys (<<). PyYAML 6.0.4 does not merge
                as the releases before it did, so there are two files of
                answers: merges.pyyaml-6.0.4.json, written and checked by
                6.0.4 and later, and merges.before-6.0.4.json, which an
                earlier release writes and checks, and nothing else (6.0.3
                wrote it: python -m pip install PyYAML==6.0.3 in an
                environment of its own). The reader gives what both give
                where they agree, and refuses the document where they do
                not.

A date or a time, which PyYAML makes an object of, is written as the text
that Python prints for it, which is what the reader gives.

Usage: python scripts/yaml_golden.py            (writes the files)
       python scripts/yaml_golden.py --check    (fails if one would change)
"""

from __future__ import annotations

import datetime
import json
import math
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DIR = ROOT / "tests" / "fixtures" / "yaml"
CASES = DIR / "cases.txt"
EXACT = DIR / "exact.json"
EXPECTED = DIR / "expected.json"
PROBES = DIR / "probes.json"
PROBES_EXPECTED = DIR / "probes.expected.json"
MERGES = DIR / "merges.json"
MERGES_NEW = DIR / "merges.pyyaml-6.0.4.json"
MERGES_OLD = DIR / "merges.before-6.0.4.json"
# PyYAML 6.0.4 merges mappings in another way than the releases before it.
NEW_MERGE = tuple(int(x) for x in yaml.__version__.split(".")[:3]) >= (6, 0, 4)
TAGS = ("!degrees", "!radians", "!meters", "!millimeters", "!foot", "!inches")


class Loader(yaml.SafeLoader):
    pass


def _tagged(tag: str):
    return lambda loader, node: f"{tag} {loader.construct_scalar(node)}"


for _tag in TAGS:
    Loader.add_constructor(_tag, _tagged(_tag))


def typed(v: object, inside: tuple[int, ...] = ()) -> dict:
    """A value with its type spelled out, so 1, 1.0, "1" and True stay apart."""
    if isinstance(v, (list, dict)):
        if id(v) in inside:
            raise TypeError("no encoding for a value that holds itself")
        inside = (*inside, id(v))
    if v is None:
        return {"t": "null"}
    if isinstance(v, bool):
        return {"t": "bool", "v": v}
    if isinstance(v, int):
        return {"t": "int", "v": str(v)}
    if isinstance(v, float):
        if math.isnan(v):
            return {"t": "float", "v": "nan"}
        if math.isinf(v):
            return {"t": "float", "v": "inf" if v > 0 else "-inf"}
        return {"t": "float", "v": repr(v)}
    if isinstance(v, str):
        return {"t": "str", "v": v}
    if isinstance(v, datetime.date):  # a datetime is one too
        return {"t": "date", "v": str(v)}
    if isinstance(v, list):
        return {"t": "seq", "v": [typed(x, inside) for x in v]}
    if isinstance(v, dict):
        return {"t": "map", "v": [[typed(k), typed(x, inside)] for k, x in v.items()]}
    raise TypeError(f"no encoding for {type(v).__name__}: {v!r}")


def cases() -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    name, lines = None, []
    for line in CASES.read_text(encoding="utf-8").split("\n"):
        if line.startswith("#### "):
            if name is not None:
                out.append((name, "\n".join(lines) + "\n"))
            name, lines = line[5:].strip(), []
        else:
            lines.append(line)
    if name is not None:
        out.append((name, "\n".join(lines).rstrip("\n") + "\n"))
    out.extend((name, text) for name, text in json.loads(EXACT.read_text(encoding="utf-8")))
    return out


def load(text: str) -> dict:
    """What PyYAML makes of a document: its value, or that it is rejected."""
    try:
        value = yaml.load(text, Loader=Loader)  # noqa: S506 - Loader is a SafeLoader
    except yaml.YAMLError as e:
        return {"error": True, "why": str(e)}
    except (ValueError, KeyError, IndexError, AttributeError, OverflowError, TypeError) as e:
        # What a constructor raises: int() or float() of what is no number,
        # a date that the calendar does not have, a bool that is no word.
        return {"error": True, "why": f"{type(e).__name__}: {e}"}
    return {"value": typed(value)}


def lines(path: Path) -> tuple[str, int]:
    """The answers for a list of documents, one line each, and how many."""
    rows = []
    for text in json.loads(path.read_text(encoding="utf-8")):
        answer = load(text)
        answer.pop("why", None)
        rows.append(json.dumps({"yaml": text, **answer}, ensure_ascii=False, separators=(",", ":")))
    return "[\n" + ",\n".join(rows) + "\n]\n", len(rows)


def main() -> int:
    result = []
    for name, text in cases():
        answer = load(text)
        if "error" in answer:
            if not name.startswith("error:"):
                print(f"{name}: PyYAML rejects this case: {answer['why']}", file=sys.stderr)
                return 1
            result.append({"name": name, "yaml": text, "error": True})
            continue
        if name.startswith("error:"):
            print(f"{name}: PyYAML accepts this case: {answer['value']!r}", file=sys.stderr)
            return 1
        result.append({"name": name, "yaml": text, **answer})
    if NEW_MERGE:
        files = [
            (EXPECTED, json.dumps(result, indent=2, ensure_ascii=False) + "\n", len(result)),
            (PROBES_EXPECTED, *lines(PROBES)),
            (MERGES_NEW, *lines(MERGES)),
        ]
        print(f"PyYAML {yaml.__version__}: {MERGES_OLD.name} is left to a release before 6.0.4")
    else:
        files = [(MERGES_OLD, *lines(MERGES))]
        print(f"PyYAML {yaml.__version__} merges as the releases before 6.0.4: only {MERGES_OLD.name}")
    check = "--check" in sys.argv[1:]
    for path, text, count in files:
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                print(f"{path.relative_to(ROOT).as_posix()} is out of date", file=sys.stderr)
                return 1
        else:
            path.write_text(text, encoding="utf-8", newline="\n")
        print(f"{path.name}: {count} cases {'match' if check else 'written'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
