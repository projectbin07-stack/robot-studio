// str.format() against Python: tests/fixtures/format/expected.json holds
// what Python returns for 4,000 random templates and arguments (written by
// scripts/format_golden.py). Every expression must give the same text here,
// or fail where Python raises, with the same exception type.
//
// An expression in ${...} cannot hold a replacement field, because the
// first "}" ends it: the template comes from a property or from YAML.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expand, py } from "./helpers.js";
import { PyError } from "../src/core/xacro/pyvalue.js";

/** @type {{ expr: string, value?: string, error?: string }[]} */
const CASES = JSON.parse(
  readFileSync(new URL("./fixtures/format/expected.json", import.meta.url), "utf8"),
);

/** @param {string} src @param {RegExp} re */
const refuses = (src, re) =>
  assert.throws(
    () => py(src),
    (/** @type {unknown} */ e) => e instanceof PyError && re.test(e.message),
    src,
  );

test("str.format() gives what Python gives for every case of the fixture", () => {
  let values = 0;
  let errors = 0;
  for (const c of CASES) {
    if (c.error === undefined) {
      assert.equal(py(c.expr), c.value, c.expr);
      values++;
    } else {
      assert.throws(
        () => py(c.expr),
        (e) => e instanceof PyError && e.message.startsWith(`${c.error}: `),
        `${c.expr} must raise ${c.error}`,
      );
      errors++;
    }
  }
  assert.equal(values, 2375);
  assert.equal(errors, 1625);
});

test("str.format(): a template in a property, as a xacro file can write it", () => {
  const out = expand(
    `<xacro:property name="link" value="{}_link_{:02d}"/>
     <xacro:property name="pose" value="{x:.3f} {y:.3f} {z:.3f}"/>
     <xacro:property name="row" value="{0:&lt;8}|{1:&gt;8}|{2:^8}|"/>
     <a name="\${link.format('arm', 3)}" xyz="\${pose.format(x=0.1, y=-0.25, z=1)}"
        row="\${row.format('left', 'right', 'mid')}"/>`,
  );
  assert.match(out, /name="arm_link_03"/);
  assert.match(out, /xyz="0\.100 -0\.250 1\.000"/);
  assert.match(out, /row="left {4}\| {3}right\| {2}mid {3}\|"/);
});

test("str.format(): a template and its values from a YAML file", () => {
  const files = {
    "/pkg/names.yaml": [
      'joint: "{side}_{part}_joint"',
      'limit: "{0[lower]:+.2f} .. {0[upper]:+.2f} ({0[effort]:d} Nm)"',
      'title: "{name!r:>12}|{count:03d}|{ratio:.1%}"',
      "limits: {lower: -1.5708, upper: 1.5708, effort: 40}",
      "",
    ].join("\n"),
  };
  const out = expand(
    `<xacro:property name="n" value="\${xacro.load_yaml('names.yaml')}"/>
     <a joint="\${n.joint.format(side='left', part='wheel')}"
        limit="\${n.limit.format(n.limits)}"
        map="\${n.joint.format_map(dict(side='rear', part='caster'))}"
        title="\${n.title.format(name='arm', count=7, ratio=0.125)}"/>`,
    { files },
  );
  assert.match(out, /joint="left_wheel_joint"/);
  assert.match(out, /limit="-1\.57 \.\. \+1\.57 \(40 Nm\)"/);
  assert.match(out, /map="rear_caster_joint"/);
  assert.match(out, /title=" {7}'arm'\|007\|12\.5%"/);
});

test("str.format(): numbers, as Python writes them", () => {
  assert.equal(
    py("'{:d} {:5d}|{:<5d}|{:05d}|{:+d}|{: d}'.format(42, 42, 42, 42, 42, 42)"),
    "42    42|42   |00042|+42| 42",
  );
  assert.equal(
    py("'{:x} {:X} {:#x} {:o} {:#o} {:b} {:#b}'.format(255, 255, 255, 8, 8, 5, 5)"),
    "ff FF 0xff 10 0o10 101 0b101",
  );
  assert.equal(
    py("'{:,} {:_} {:_x} {:010,} {:08,}'.format(1234567, 1234567, 65535, 1234, 1234)"),
    "1,234,567 1_234_567 ffff 00,001,234 0,001,234",
  );
  assert.equal(py("'{:c}{:c}{:3c}|'.format(82, 83, 33)"), "RS  !|");
  assert.equal(
    py(
      "'{:f} {:.2f} {:8.3f}|{:<8.3f}|{:+.1e} {:g} {:.3g}'.format(1.5, 2.675, pi, pi, 12345.678, 1e-7, 1234.5)",
    ),
    "1.500000 2.67    3.142|3.142   |+1.2e+04 1e-07 1.23e+03",
  );
  assert.equal(
    py("'{:.1%} {:%} {:,.2f} {:012,.1f}'.format(0.125, 1, 1234567.891, 1234.5)"),
    "12.5% 100.000000% 1,234,567.89 00,001,234.5",
  );
  // No type: a float is written as repr() writes it, and with a precision as
  // "g" with at least one digit after the point.
  assert.equal(
    py("'{} {:8}|{:.3} {:.3} {:.3} {:.1}'.format(1.5, 1.5, 12.0, 123.0, 1234.5, 5.0)"),
    "1.5      1.5|12.0 1.23e+02 1.23e+03 5e+00",
  );
  assert.equal(py("'{:.2f} {:5} {} {:d}'.format(True, True, True, False)"), "1.00     1 True 0");
  assert.equal(py("'{:z.1f} {:.1f} {:z.0%}'.format(-0.01, -0.01, -0.001)"), "0.0 -0.0 0%");
  assert.equal(
    py("'{:f}|{:8}|{:08.1f}|{:E} {:F}'.format(inf, -inf, inf, inf, nan)"),
    "inf|    -inf|00000inf|INF NAN",
  );
  // "n" goes by the locale, and Python starts in the "C" locale.
  assert.equal(py("'{:n} {:n} {:.3n}'.format(1234567, 1234.5, 1234.5)"), "1234567 1234.5 1.23e+03");
});

test("str.format(): text, conversions, items and attributes", () => {
  assert.equal(
    py("'{:8}|{:>8}|{:^8}|{:*^9}|{:.2}|{:6.1}|'.format('arm', 'arm', 'arm', 'arm', 'arm', 'arm')"),
    "arm     |     arm|  arm   |***arm***|ar|a     |",
  );
  assert.equal(py("'{!r} {!s} {!a} {!r:>7}'.format('a', 'b', 'é', 'c')"), "'a' b '\\xe9'     'c'");
  assert.equal(
    py("'{0[1]} {0[0]} {1[k]} {1[7]} {2.real} {2.imag}'.format([1, 2], {'k': 'v', 7: 's'}, 3)"),
    "2 1 v s 3 0",
  );
  assert.equal(
    py("'{:{}} {:{w}.{p}f}|{:{fill}^{w}}'.format(5, 4, 3.14159, 'x', w=8, p=2, fill='*')"),
    "   5     3.14|***x****",
  );
  assert.equal(py("'{0}{1}{0}'.format('a', 'b')"), "aba");
  assert.equal(py("'{{}} {{{}}} {}}}'.format(1, 2)"), "{} {1} 2}");
  assert.equal(py("'{}{}'.format(None, [1, 'a'])"), "None[1, 'a']");
  assert.equal(py("'{a} {b}'.format_map({'a': 1, 'b': [2]})"), "1 [2]");
  // A character beyond the basic plane is one character of a width and of a fill.
  assert.equal(
    py("'{:\u{1F600}^5}|{:4}|{:.1}'.format('a', '\u{1F600}', '\u{1F600}b')"),
    "\u{1F600}\u{1F600}a\u{1F600}\u{1F600}|\u{1F600}   |\u{1F600}",
  );
});

test("str.format(): what Python rejects is rejected with the same type", () => {
  refuses("'{'.format()", /^ValueError: Single '\{' encountered in format string/);
  refuses("'}'.format()", /^ValueError: Single '\}' encountered in format string/);
  refuses("'{0'.format(1)", /^ValueError: expected '\}' before end of string/);
  refuses(
    "'{} {0}'.format(1)",
    /^ValueError: cannot switch from automatic field numbering to manual/,
  );
  refuses(
    "'{0} {}'.format(1)",
    /^ValueError: cannot switch from manual field specification to automatic/,
  );
  refuses(
    "'{}{}'.format(1)",
    /^IndexError: Replacement index 1 out of range for positional args tuple/,
  );
  refuses("'{a}'.format(b=1)", /^KeyError: 'a'/);
  refuses("'{}'.format_map({})", /^ValueError: Format string contains positional fields/);
  refuses("'{a}'.format_map([1])", /^TypeError: list indices must be integers/);
  refuses("'{!x}'.format(1)", /^ValueError: Unknown conversion specifier x/);
  refuses("'{0.}'.format(1)", /^ValueError: Empty attribute in format string/);
  refuses("'{0[}'.format(1)", /^ValueError: (Missing '\]'|expected '\}')/);
  refuses("'{0[0]x}'.format([1])", /^ValueError: Only '\.' or '\[' may follow '\]'/);
  refuses("'{0.nosuch}'.format(1)", /^AttributeError: 'int' object has no attribute 'nosuch'/);
  refuses("'{0[5]}'.format([1])", /^IndexError: list index out of range/);
  refuses("'{0[k]}'.format({})", /^KeyError: 'k'/);
  refuses("'{:d}'.format(1.5)", /^ValueError: Unknown format code 'd' for object of type 'float'/);
  refuses("'{:d}'.format('a')", /^ValueError: Unknown format code 'd' for object of type 'str'/);
  refuses("'{:.2}'.format(5)", /^ValueError: Precision not allowed in integer format specifier/);
  refuses("'{:+}'.format('a')", /^ValueError: Sign not allowed in string format specifier/);
  refuses(
    "'{:=5}'.format('a')",
    /^ValueError: '=' alignment not allowed in string format specifier/,
  );
  refuses("'{:,}'.format('a')", /^ValueError: Cannot specify ',' with 's'\./);
  refuses("'{:,x}'.format(1)", /^ValueError: Cannot specify ',' with 'x'\./);
  refuses("'{:,_}'.format(1)", /^ValueError: Cannot specify both ',' and '_'\./);
  refuses("'{:.}'.format(1.5)", /^ValueError: Format specifier missing precision/);
  refuses(
    "'{:5}'.format(None)",
    /^TypeError: unsupported format string passed to NoneType\.__format__/,
  );
  refuses("'{:5}'.format([1])", /^TypeError: unsupported format string passed to list\.__format__/);
  refuses("'{:c}'.format(-1)", /^OverflowError: %c arg not in range\(0x110000\)/);
  refuses("'{:.2f}'.format(10 ** 400)", /^OverflowError: int too large to convert to float/);
  refuses("'{:{:{}}}'.format(1, 2, 3)", /^ValueError: Max string recursion exceeded/);
});

test("str.format(): what is not carried is refused, and limits hold", () => {
  // Python goes by which names an expression holds, and does not look into a
  // template: there '{0.__class__}' gives the class. Here it is refused.
  refuses("'{0.__class__}'.format(1)", /^XacroError: Use of invalid name\(s\): __class__/);
  refuses("'{0.__class__.__mro__}'.format(1)", /^XacroError: Use of invalid name/);
  refuses("'{0.constructor}'.format(1)", /^AttributeError: 'int' object has no attribute/);
  refuses("'{0.toString}'.format('x')", /^AttributeError: 'str' object has no attribute/);
  refuses("'{0[constructor]}'.format({'a': 1})", /^KeyError: 'constructor'/);
  refuses("'{constructor}'.format(a=1)", /^KeyError: 'constructor'/);
  refuses("'{__proto__}'.format_map({'a': 1})", /^KeyError: '__proto__'/);
  // Half of a surrogate pair, and digits of other scripts.
  refuses("'{:c}'.format(0xd800)", /^ValueError: a surrogate \(U\+D800\) is not supported/);
  refuses("'{:\u0663}'.format(1)", /^ValueError: a digit that is not one of 0 to 9/);
  refuses(
    "'{\u0660}'.format(1)",
    /^ValueError: str\.format\(\): a number that is not written with 0 to 9/,
  );
  // A width is 100,000 characters at most, and the whole text five million.
  refuses("'{:100001}'.format(1)", /^ValueError: the width or precision is too big/);
  refuses("'{:.100001f}'.format(1.5)", /^ValueError: the width or precision is too big/);
  refuses("'{:{}}'.format(1, 10 ** 9)", /^ValueError: the width or precision is too big/);
  refuses(
    "('{0:100000}' * 60).format(1)",
    /^MemoryError: a string of more than 5000000 characters/,
  );
  refuses(
    "'{:99999999999999999999}'.format(1)",
    /^ValueError: Too many decimal digits in format string/,
  );
  assert.equal(py("python.len('{:100000}'.format(1))"), "100000");
  // Of text, a precision is how much to keep: it may be any number.
  assert.equal(py("'{:.999999999}'.format('abc')"), "abc");
  // A function is written without the address Python adds.
  assert.equal(
    py("'{0.upper} {1}'.format('a', python.len)"),
    "<built-in method upper of str object> <built-in function len>",
  );
});
