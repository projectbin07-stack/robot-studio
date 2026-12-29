// "%" string formatting against Python: tests/fixtures/percent/expected.json
// holds what Python returns for 2,000 random formats and arguments (written
// by scripts/percent_golden.py). Every expression must give the same text
// here, or fail where Python raises, with the same exception type.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { py } from "./helpers.js";
import { PyError } from "../src/core/xacro/pyvalue.js";

/** @type {{ expr: string, value?: string, error?: string }[]} */
const CASES = JSON.parse(
  readFileSync(new URL("./fixtures/percent/expected.json", import.meta.url), "utf8"),
);

test("'%' formatting gives what Python gives for every case of the fixture", () => {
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
  assert.equal(values + errors, 2000);
  assert.ok(values > 1000 && errors > 300, `${values} values, ${errors} errors`);
});

test("'%' formatting: the forms a robot description uses", () => {
  assert.equal(py("'%s_link_%02d' % ('arm', 3)"), "arm_link_03");
  assert.equal(py("'%.4f %.4f %.4f' % (0.1, -0.25, 1)"), "0.1000 -0.2500 1.0000");
  assert.equal(py("'%6.2f|%-6.2f|%06.2f|%+.2f' % (pi, pi, pi, pi)"), "  3.14|3.14  |003.14|+3.14");
  assert.equal(py("'%5d|%-5d|%05d|% d' % (42, 42, 42, 42)"), "   42|42   |00042| 42");
  assert.equal(py("'%x %X %#x %o %#o' % (255, 255, 255, 8, 8)"), "ff FF 0xff 10 0o10");
  assert.equal(py("'%*d|%-*d|%.*f' % (5, 7, 5, 7, 2, pi)"), "    7|7    |3.14");
  assert.equal(py("'%(lower).2f..%(upper).2f' % dict(lower=-1.5708, upper=1.5708)"), "-1.57..1.57");
  assert.equal(py("'%d%%' % 50"), "50%");
  assert.equal(py("'%c%c' % (82, 'S')"), "RS");
  assert.equal(py("'%8s|%-8s|%.2s' % ('arm', 'arm', 'arm')"), "     arm|arm     |ar");
});

test("'%' formatting rounds the exact value of a float, ties to even", () => {
  assert.equal(py("'%.0f %.0f %.0f %.0f' % (0.5, 1.5, 2.5, 3.5)"), "0 2 2 4");
  assert.equal(py("'%.0e %.1e' % (2.5, 0.125)"), "2e+00 1.2e-01");
  assert.equal(py("'%.2f %.2f' % (1.005, 2.675)"), "1.00 2.67");
  assert.equal(py("'%.2f' % 1e22"), "10000000000000000000000.00");
  assert.equal(py("'%.17g %.20f' % (0.1, 0.1)"), "0.10000000000000001 0.10000000000000000555");
  assert.equal(py("'%f %e %g' % (-0.0, -0.0, -0.0)"), "-0.000000 -0.000000e+00 -0");
  assert.equal(
    py("'%g %g %g %#.3g' % (100000.0, 1000000.0, 0.00001, 100.0)"),
    "100000 1e+06 1e-05 100.",
  );
  assert.equal(py("'%.3e' % 5e-324"), "4.941e-324");
  assert.equal(
    py("'%f|%5.1f|%05f|%E' % (inf, -inf, inf, inf)", { inf: Infinity }),
    "inf| -inf|00inf|INF",
  );
  assert.equal(py("'%f %G' % (nan, nan)", { nan: NaN }), "nan NAN");
  assert.equal(py("round(2.675, 2)"), "2.67");
  assert.equal(py("round(1e22, 2)"), "1e+22");
});

test("'%' formatting fails like Python", () => {
  assert.throws(() => py("'%s %s' % ('a',)"), /TypeError: not enough arguments for format string/);
  assert.throws(() => py("'%s' % ('a', 'b')"), /TypeError: not all arguments converted/);
  assert.throws(() => py("'%d' % 'x'"), /TypeError: %d format: a real number is required, not str/);
  assert.throws(() => py("'%x' % 1.5"), /TypeError: %x format: an integer is required, not float/);
  assert.throws(() => py("'%f' % 'x'"), /TypeError: must be real number, not str/);
  assert.throws(() => py("'%(a)s' % 3"), /TypeError: format requires a mapping/);
  assert.throws(() => py("'%(b)s' % dict(a=1)"), /KeyError: 'b'/);
  assert.throws(() => py("'%(a' % dict(a=1)"), /ValueError: incomplete format key/);
  assert.throws(() => py("'%(a)s %s' % dict(a=1)"), /TypeError: not enough arguments/);
  assert.throws(() => py("'%5' % 1"), /ValueError: incomplete format/);
  assert.throws(
    () => py("'%y' % 1"),
    /ValueError: unsupported format character 'y' \(0x79\) at index 1/,
  );
  assert.throws(() => py("'%5%' % 1"), /ValueError: unsupported format character '%'/);
  assert.throws(() => py("'%*d' % (1.5, 2)"), /TypeError: \* wants int/);
  assert.throws(() => py("'%c' % 'ab'"), /TypeError: %c requires an int or a unicode character/);
  assert.throws(() => py("'%c' % -1"), /OverflowError: %c arg not in range/);
  assert.throws(
    () => py("'%d' % inf", { inf: Infinity }),
    /OverflowError: cannot convert float infinity/,
  );
  assert.throws(() => py("'%d' % nan", { nan: NaN }), /ValueError: cannot convert float NaN/);
  assert.throws(() => py("'%e' % (10 ** 400)"), /OverflowError: int too large to convert to float/);
  assert.throws(() => py("'%999999d' % 1"), /ValueError: the width or precision is too big/);
  // A dict or a list may be left unused; anything else may not.
  assert.equal(py("'plain' % dict(a=1)"), "plain");
  assert.equal(py("'plain' % [1, 2]"), "plain");
  assert.throws(() => py("'plain' % 3"), /not all arguments converted/);
  assert.throws(
    () => py("'%(a)s' % [1]"),
    /TypeError: list indices must be integers or slices, not str/,
  );
});
