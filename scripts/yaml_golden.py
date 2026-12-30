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

Usage: python scripts/yaml_golden.py            (writes expected.json)
       python scripts/yaml_golden.py --check    (fails if it would change)
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
CASES = ROOT / "tests" / "fixtures" / "yaml" / "cases.txt"
EXACT = ROOT / "tests" / "fixtures" / "yaml" / "exact.json"
EXPECTED = ROOT / "tests" / "fixtures" / "yaml" / "expected.json"
TAGS = ("!degrees", "!radians", "!meters", "!millimeters", "!foot", "!inches")


class Loader(yaml.SafeLoader):
    pass


def _tagged(tag: str):
    return lambda loader, node: f"{tag} {loader.construct_scalar(node)}"


for _tag in TAGS:
    Loader.add_constructor(_tag, _tagged(_tag))


def typed(v: object) -> dict:
    """A value with its type spelled out, so 1, 1.0, "1" and True stay apart."""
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
    if isinstance(v, list):
        return {"t": "seq", "v": [typed(x) for x in v]}
    if isinstance(v, dict):
        return {"t": "map", "v": [[typed(k), typed(x)] for k, x in v.items()]}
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


def main() -> int:
    result = []
    for name, text in cases():
        try:
            value = yaml.load(text, Loader=Loader)  # noqa: S506 - Loader is a SafeLoader
        except yaml.YAMLError as e:
            if not name.startswith("error:"):
                print(f"{name}: PyYAML rejects this case: {e}", file=sys.stderr)
                return 1
            result.append({"name": name, "yaml": text, "error": True})
            continue
        if name.startswith("error:"):
            print(f"{name}: PyYAML accepts this case: {value!r}", file=sys.stderr)
            return 1
        result.append({"name": name, "yaml": text, "value": typed(value)})
    text = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    if "--check" in sys.argv[1:]:
        if EXPECTED.read_text(encoding="utf-8") != text:
            print("tests/fixtures/yaml/expected.json is out of date", file=sys.stderr)
            return 1
        print(f"{len(result)} cases match")
        return 0
    EXPECTED.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {len(result)} cases")
    return 0


if __name__ == "__main__":
    sys.exit(main())
