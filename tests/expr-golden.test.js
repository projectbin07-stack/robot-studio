// Expressions against the official xacro: tests/fixtures/expr/expected.json
// holds what xacro's own eval_text() makes of every expression of
// scripts/expr_golden.py, as the text it would write, or the type of the
// exception. Every expression must give the same text here, or fail where
// xacro fails with the same type of exception. What Robot Studio refuses
// on purpose is listed below with its reason, and the number of refusals
// is pinned so that a new one cannot appear unnoticed.
//
// tests/fixtures/expr/python312.json holds the expressions whose result
// Python changed in 3.12 (sum() of floats, a slice as a key,
// int.is_integer(), issubset() of what is not a set): Robot Studio gives
// what Python gives since then. tests/fixtures/expr/python312-313.json
// holds the sums with an int among the floats, which 3.14 changed once
// more: Robot Studio gives what 3.12 and 3.13 give.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memFs } from "./helpers.js";
import { expandXacro, XacroError } from "../src/core/xacro/index.js";

/** @param {string} name @returns {{ expr: string, value?: string, error?: string }[]} */
const read = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/expr/${name}`, import.meta.url), "utf8"));
const ANY_VERSION = read("expected.json");
const SINCE_312 = read("python312.json");
const IN_312_313 = read("python312-313.json");
const CASES = [...ANY_VERSION, ...SINCE_312, ...IN_312_313];

/**
 * What Robot Studio refuses although the official xacro evaluates it: the
 * reason as docs/xacro.md gives it, what the message says, and how many
 * cases of the fixture it covers.
 * @type {[string, RegExp, number][]}
 */
const REFUSALS = [
  ["the order of a set's items", /the order of a set's items is not defined here/, 9],
  ["complex numbers", /complex (numbers|results) are not supported/, 4],
  [
    "hash() of a value that Python hashes differently from run to run",
    /hash\(\) of a \w+ is not supported/,
    5,
  ],
  ["vars()", /vars\(\) is not supported/, 1],
  ["type() making a class", /type\(\) with three arguments/, 1],
  [
    "starred parameters, arguments and items",
    /starred (parameters|arguments|items) are not supported/,
    8,
  ],
  [
    "positional-only parameters",
    /^SyntaxError: positional-only parameters \(a '\/' among those of a lambda\) are not supported/,
    3,
  ],
  [
    "a comprehension that assigns to an item or an attribute",
    /^SyntaxError: a comprehension that assigns to an item or an attribute is not supported/,
    3,
  ],
  [
    "a number with a keyword right behind it, which Python reads with a warning",
    /^SyntaxError: invalid number '[0-9a-fox._]+(if|else|or|and|in|is|not|for)'/,
    15,
  ],
  [
    "the dict that a view of a dict belongs to",
    /^AttributeError: 'dict_(keys|values|items)' object has no attribute 'mapping'/,
    2,
  ],
  [
    "f-strings, bytes and triple-quoted strings",
    /(f-strings|bytes literals|triple-quoted strings) are not supported/,
    3,
  ],
  ["the ellipsis", /'\.\.\.' is not supported/, 1],
  ["assignment expressions", /assignment expressions \(:=\) are not supported/, 1],
  ["nan where Python goes by which object it is", /^TypeError: nan as an item to compare/, 12],
  [
    "a method of a value where Python goes by which object it belongs to",
    /^TypeError: a method of a value as an item to compare/,
    6,
  ],
  [
    "half of a surrogate pair, which is a character of its own to Python",
    /^ValueError: a surrogate \(U\+D[89A-F][0-9A-F]{2}\) is not supported/,
    24,
  ],
  [
    "sorting values that have no order among them",
    /^ValueError: sorting values that have no order among them/,
    3,
  ],
  [
    "xacro.tokenize() with a backslash or a ']' among the separators",
    /^ValueError: xacro\.tokenize\(\): a backslash or a '\]' among the separators is not supported/,
    4,
  ],
  [
    "a namespace as text, which is a dict of every name it holds in xacro",
    /^TypeError: a namespace \(math, python, xacro or that of an include\) as text is not supported/,
    5,
  ],
];

/** The exception that the official xacro raises, as Robot Studio names it. @param {string} type */
const named = (type) => (type === "XacroException" ? "" : `${type}: `);

/**
 * ${expr} as the value of an attribute, through the whole of expandXacro.
 * @param {string} expr
 */
function evaluate(expr) {
  // A line break or a tab is written as a reference: as it stands, the value
  // of an attribute would hold a space for it.
  const escaped = expr
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/[\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
  const fs = memFs({
    "/pkg/main.xacro": `<robot name="t" xmlns:xacro="http://www.ros.org/wiki/xacro"><v a="\${${escaped}}"/></robot>`,
  });
  const root = expandXacro("/pkg/main.xacro", fs).root;
  const v = root.children.find((c) => c.type === "element");
  assert.ok(v && v.type === "element");
  return v.attrs.a;
}

test("expressions give what the official xacro gives for every case of the fixture", () => {
  /** @type {string[]} */
  const wrong = [];
  /** @type {Map<string, string[]>} */
  const refused = new Map();
  let same = 0;
  for (const c of CASES) {
    /** @type {string} */
    let got;
    try {
      got = evaluate(c.expr);
    } catch (e) {
      if (!(e instanceof XacroError)) throw e;
      if (c.error !== undefined) {
        if (e.detail.startsWith(named(c.error))) same++;
        else wrong.push(`${c.expr}\n    xacro: ${c.error}\n    here:  ${e.detail.split("\n")[0]}`);
        continue;
      }
      const reason = REFUSALS.find(([, re]) => re.test(e.detail));
      if (reason) refused.set(reason[0], [...(refused.get(reason[0]) ?? []), c.expr]);
      else wrong.push(`${c.expr}\n    xacro: ${c.value}\n    here:  ${e.detail.split("\n")[0]}`);
      continue;
    }
    if (c.error !== undefined) wrong.push(`${c.expr}\n    xacro: ${c.error}\n    here:  ${got}`);
    else if (got !== c.value) wrong.push(`${c.expr}\n    xacro: ${c.value}\n    here:  ${got}`);
    else same++;
  }
  assert.deepEqual(
    wrong,
    [],
    `${wrong.length} of ${CASES.length} differ:\n  ${wrong.join("\n  ")}`,
  );
  const counts = Object.fromEntries([...refused].map(([reason, list]) => [reason, list.length]));
  assert.deepEqual(
    counts,
    Object.fromEntries(REFUSALS.map(([reason, , count]) => [reason, count])),
  );
  const refusals = REFUSALS.reduce((n, [, , count]) => n + count, 0);
  assert.equal(refusals, 110);
  assert.equal(same, CASES.length - refusals);
  assert.equal(ANY_VERSION.length, 2332);
  assert.equal(SINCE_312.length, 102);
  assert.equal(IN_312_313.length, 25);
});
