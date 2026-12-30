#!/usr/bin/env python3
"""Write, or check, the characters of an XML name as expat takes them.

The official xacro reads its files with expat, which follows the name
rules of XML 1.0 before its fifth edition: a list of letters, digits and
marks of Unicode 2.0, and nothing outside the basic plane. The xacro
reader of Robot Studio has to refuse the names expat refuses, so the list
is asked of expat itself, one character at a time, and written to
src/core/xacro/xmlnames.js as ranges of code points.

    python scripts/xml_names.py           write the file
    python scripts/xml_names.py --check   exit 1 if the file differs

A colon is left out: in a name it separates a prefix, and the reader has
its own rule for it. The tables are the same in every expat tried
(2.6.0, 2.7.0 and 2.8.1).
"""

from __future__ import annotations

import sys
from pathlib import Path
from xml.parsers import expat

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / "src" / "core" / "xacro" / "xmlnames.js"


def well_formed(doc: str) -> bool:
    parser = expat.ParserCreate(namespace_separator=" ")
    try:
        parser.Parse(doc.encode("utf-8"), True)
    except expat.ExpatError:
        return False
    return True


def ranges(codes: list[int]) -> str:
    out: list[list[int]] = []
    for c in codes:
        if out and out[-1][1] == c - 1:
            out[-1][1] = c
        else:
            out.append([c, c])
    return ",".join(f"{a:x}" if a == b else f"{a:x}-{b:x}" for a, b in out)


def tables() -> tuple[str, str]:
    start: list[int] = []
    inside: list[int] = []
    for c in range(0x21, 0x10000):
        if 0xD800 <= c <= 0xDFFF or c in (0xFFFE, 0xFFFF):
            continue
        ch = chr(c)
        if ch in "<>&'\"/=?!:":
            continue
        if well_formed(f"<{ch}/>"):
            start.append(c)
        if well_formed(f"<a{ch}/>"):
            inside.append(c)
    # Nothing beyond the basic plane is in a name: a sample of it says so.
    sample = [*range(0x10000, 0x10400), *range(0x1D400, 0x1D800), *range(0x20000, 0x20100), 0x1F600, 0x10FFFD]
    beyond = [c for c in sample if well_formed(f"<{chr(c)}/>") or well_formed(f"<a{chr(c)}/>")]
    if beyond:
        raise SystemExit(f"expat takes characters beyond the basic plane in a name: {beyond[:5]}")
    return ranges(start), ranges(inside)


def render(start: str, inside: str) -> str:
    return (
        "// The characters of an XML name as expat, the reader of the official xacro,\n"
        "// takes them: the letters, digits and marks that XML 1.0 listed before its\n"
        "// fifth edition, and nothing beyond the basic plane. Ranges of code points\n"
        "// in hexadecimal, without the colon. Written by scripts/xml_names.py, which\n"
        "// asks expat about every character; do not edit by hand.\n"
        "\n"
        "/** What a name may start with. */\n"
        "export const NAME_START_RANGES =\n"
        f'  "{start}";\n'
        "\n"
        "/** What may follow. */\n"
        "export const NAME_CHAR_RANGES =\n"
        f'  "{inside}";\n'
    )


def main() -> int:
    text = render(*tables())
    if "--check" in sys.argv:
        old = TARGET.read_text(encoding="utf-8") if TARGET.exists() else ""
        if old != text:
            print(f"{TARGET.relative_to(ROOT).as_posix()} differs from what {expat.EXPAT_VERSION} takes")
            return 1
        print(f"{TARGET.relative_to(ROOT).as_posix()}: as {expat.EXPAT_VERSION} takes names")
        return 0
    TARGET.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {TARGET.relative_to(ROOT).as_posix()} from {expat.EXPAT_VERSION}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
