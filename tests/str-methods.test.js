// str and tuple methods against Python: tests/fixtures/strmethods/expected.json
// holds what Python returns for every method on a fixed set of strings and
// arguments (written by scripts/str_golden.py). Every expression must give
// the same text here, or fail where Python raises, with the same exception
// type. The one exception is documented: case rules and character classes
// of text that is not ASCII are refused, never guessed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { py } from "./helpers.js";
import { PyError } from "../src/core/xacro/pyvalue.js";

/** @type {{ expr: string, value?: string, error?: string }[]} */
const CASES = JSON.parse(
  readFileSync(new URL("./fixtures/strmethods/expected.json", import.meta.url), "utf8"),
);

test("str and tuple methods give what Python gives for every case of the fixture", () => {
  let same = 0;
  /** @type {string[]} */
  const refused = [];
  for (const c of CASES) {
    if (c.error !== undefined) {
      assert.throws(
        () => py(c.expr),
        (e) => e instanceof PyError && e.message.startsWith(`${c.error}: `),
        `${c.expr} must raise ${c.error}`,
      );
      same++;
      continue;
    }
    try {
      assert.equal(py(c.expr), c.value, c.expr);
      same++;
    } catch (e) {
      if (!(e instanceof PyError) || !e.message.includes("is not supported")) throw e;
      refused.push(c.expr);
    }
  }
  assert.equal(same + refused.length, CASES.length);
  // Refusals are only ever for text that is not ASCII, and their number is
  // pinned so that a new one cannot appear unnoticed.
  for (const expr of refused) assert.match(expr, /[^\x00-\x7f]|\\x[89a-f]|\\u|\\U/, expr);
  assert.equal(refused.length, 98);
  assert.equal(same, 3277);
});

test("str methods: the forms a robot description uses", () => {
  assert.equal(py("'link_' + str(7).zfill(3)"), "link_007");
  assert.equal(py("'left_wheel_joint'.rsplit('_', 1)"), "['left_wheel', 'joint']");
  assert.equal(py("'left_wheel_joint'.partition('_')"), "('left', '_', 'wheel_joint')");
  assert.equal(py("'left_wheel_joint'.removesuffix('_joint').removeprefix('left_')"), "wheel");
  assert.equal(py("'arm'.capitalize() + ' ' + 'tool link'.title()"), "Arm Tool Link");
  assert.equal(py("'12'.isdigit() and not 'x2'.isdigit()"), "True");
  assert.equal(py("'camera_link'.startswith(('lidar', 'camera'))"), "True");
  assert.equal(py("'a-b-c'.replace('-', '_', 1)"), "a_b-c");
  assert.equal(
    py("'x'.center(5, '*') + '|' + 'x'.rjust(3) + '|' + 'x'.ljust(3) + '|'"),
    "**x**|  x|x  |",
  );
  assert.equal(py("('x', 'y', 'x').count('x') + ('x', 'y').index('y')"), "3");
});

test("str methods: what is refused, and repr of text that does not print", () => {
  assert.throws(
    () => py("'é'.capitalize()"),
    /ValueError: str.capitalize\(\) of text that is not ASCII/,
  );
  assert.throws(
    () => py("'١٢'.isdigit()"),
    /ValueError: str.isdigit\(\) of text that is not ASCII/,
  );
  assert.equal(py("'é'.isascii()"), "False");
  assert.equal(py("'é'.upper() + 'É'.lower()"), "Éé");
  assert.throws(() => py("'abc'.index('z')"), /ValueError: substring not found/);
  assert.throws(() => py("'abc'.partition('')"), /ValueError: empty separator/);
  assert.throws(
    () => py("'abc'.rjust(5, 'xy')"),
    /TypeError: The fill character must be exactly one/,
  );
  assert.throws(
    () => py("'abc'.startswith(1)"),
    /TypeError: first arg must be str or a tuple of str/,
  );
  assert.throws(() => py("(1, 2).index(3)"), /ValueError: tuple.index\(x\): x not in tuple/);
  assert.equal(
    py("['a\\xa0b', 'x\\u2028y', 'tab\\t', 'é']"),
    "['a\\xa0b', 'x\\u2028y', 'tab\\t', 'é']",
  );
});
