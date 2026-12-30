// The YAML reader against PyYAML: tests/fixtures/yaml/expected.json holds
// what PyYAML's safe_load returns for every case of cases.txt (written by
// scripts/yaml_golden.py), and the reader must return the same values with
// the same types, and reject what PyYAML rejects.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseYaml, resolveScalar, YamlError } from "../src/core/yaml.js";

/** @typedef {import("../src/core/yaml.js").YamlValue} YamlValue */
/** @typedef {{ t: string, v?: unknown }} Typed */
/** @typedef {{ name: string, yaml: string, value?: Typed, error?: boolean }} Case */

/** @type {Case[]} */
const CASES = JSON.parse(
  readFileSync(new URL("./fixtures/yaml/expected.json", import.meta.url), "utf8"),
);

/** The reader's value in the encoding of expected.json. @param {YamlValue} v @returns {Typed} */
function typed(v) {
  if (v === null) return { t: "null" };
  if (typeof v === "boolean") return { t: "bool", v };
  if (typeof v === "bigint") return { t: "int", v: String(v) };
  if (typeof v === "number") {
    if (Number.isNaN(v)) return { t: "float", v: "nan" };
    if (!Number.isFinite(v)) return { t: "float", v: v > 0 ? "inf" : "-inf" };
    return { t: "float", v };
  }
  if (typeof v === "string") return { t: "str", v };
  if (Array.isArray(v)) return { t: "seq", v: v.map(typed) };
  return { t: "map", v: [...v].map(([k, x]) => [typed(k), typed(x)]) };
}

/** expected.json with float text turned into numbers. @param {Typed} e @returns {Typed} */
function expected(e) {
  if (e.t === "float" && !["nan", "inf", "-inf"].includes(String(e.v)))
    return { t: "float", v: Number(e.v) };
  if (e.t === "seq") return { t: "seq", v: /** @type {Typed[]} */ (e.v).map(expected) };
  if (e.t === "map")
    return {
      t: "map",
      v: /** @type {[Typed, Typed][]} */ (e.v).map(([k, x]) => [expected(k), expected(x)]),
    };
  return e;
}

/** @param {string} text */
const read = (text) => parseYaml(text, { tag: (tag, s) => `${tag} ${s}` });

test("the fixture has the cases this file expects", () => {
  assert.ok(CASES.length >= 40);
  assert.ok(CASES.filter((c) => c.error).length >= 10);
});

for (const c of CASES) {
  if (c.error)
    test(`rejected like PyYAML: ${c.name}`, () => {
      assert.throws(
        () => read(c.yaml),
        (/** @type {unknown} */ e) => e instanceof YamlError && /^line \d+: /.test(e.message),
      );
    });
  else
    test(`same value as PyYAML: ${c.name}`, () => {
      assert.deepEqual(typed(read(c.yaml)), expected(/** @type {Typed} */ (c.value)));
    });
}

test("line endings and a byte order mark do not change the result", () => {
  const text = "a: 1\nb:\n  - 2\n  - |\n    x\n    y\n";
  const want = typed(read(text));
  assert.deepEqual(typed(read(text.replace(/\n/g, "\r\n"))), want);
  assert.deepEqual(typed(read(text.replace(/\n/g, "\r"))), want);
  assert.deepEqual(typed(read(`\uFEFF${text}`)), want);
  // A file without a last line break reads the same, but for a block scalar
  // at its end: that has no line break to keep, to PyYAML as well.
  assert.deepEqual(typed(read("a: 1\nb:\n  - 2")), typed(read("a: 1\nb:\n  - 2\n")));
  assert.deepEqual(typed(read(text.trimEnd())), typed(read(text.replace("|\n", "|-\n"))));
});

test("errors name the line", () => {
  /** @param {string} text @param {number} line @param {RegExp} re */
  const at = (text, line, re) =>
    assert.throws(
      () => read(text),
      (/** @type {unknown} */ e) => {
        assert.ok(e instanceof YamlError, String(e));
        assert.equal(e.line, line, e.message);
        assert.match(e.detail, re);
        return true;
      },
    );
  at("a: 1\nb:\n\tc: 2\n", 3, /tab/);
  at("a:\n  b: 1\n c: 2\n", 3, /unexpected content|indentation/);
  at("a: 1\nb: *missing\n", 2, /alias \*missing has no anchor/);
  at("a: [1,\n  2\n", 1, /not closed/);
  at('a: 1\nb: "open\n', 2, /not closed on its line/);
  at("a: 1\nb: c: d\n", 2, /mapping values are not allowed/);
  at('a: "\\q"\n', 1, /unknown escape/);
  at('a: "\\x4"\n', 1, /hexadecimal/);
  at("a: |x\n", 1, /after \| or >/);
  at("a: 1\n<<: 3\n", 2, /merge key/);
  at("a: [1, , 2]\n", 1, /missing before a comma/);
  at("a: {b: 1, , c: 2}\n", 1, /missing before a comma/);
  at("a: {b: 1 c: 2}\n", 1, /expected , or }/);
  at("a: [1 2, [3] 4]\n", 1, /expected , or ]/);
  at("a: @x\n", 1, /cannot start with @/);
  at("a: *x y\n", 1, /after an alias/);
  at("a: &b *c\n", 1, /alias cannot have/);
  at("a: !!int abc\n", 1, /not a value for !!int/);
  at("a: !!null x\n", 1, /not a value for !!null/);
  at("a: !!binary aGk=\n", 1, /!!binary is not supported/);
  at("a: !!str [1]\n", 1, /cannot be used on a mapping or a sequence/);
  at("a: !!str\n  b: 1\n", 1, /cannot be used on a mapping or a sequence/);
  at("a: !!str\n  text\n", 1, /tag must be on the line/);
  at("&a b: 1\n", 1, /on a mapping key is not supported/);
});

test("what the reader does not support is refused, not guessed", () => {
  /** @param {string} text @param {RegExp} re */
  const refused = (text, re) => assert.throws(() => read(text), re);
  refused("a: 1\n---\nb: 2\n", /several documents/);
  refused("? a\n: b\n", /explicit keys/);
  refused("{? a : b}\n", /explicit keys/);
  refused('a: "one\n  two"\n', /span lines are not supported/);
  refused("a: [b: 1]\n", /inside \[ \] is not supported/);
  refused("a: {[1, 2]: x}\n", /cannot be a key/);
  refused("a: !custom [1]\n", /cannot be used on a mapping/);
  assert.throws(() => parseYaml("a: !degrees 90\n"), /unknown tag !degrees/);
  // Half of a surrogate pair: two side by side would be one character here,
  // and two to PyYAML, which takes them.
  refused(
    'a: "\\ud83d"\n',
    /\\ud83d is half of a character \(a surrogate\), which is not supported/,
  );
  refused('a: "\\ud83d\\ude00"\n', /half of a character/);
  refused('a: "\\U0000DFFF"\n', /half of a character/);
  assert.equal(
    /** @type {Map<string, string>} */ (read('a: "\\U0001F600\\uD7FF\\uE000"\n')).get("a"),
    "\u{1f600}\ud7ff\ue000",
  );
  // An escape beyond the last character stops PyYAML with an error of Python's.
  refused('a: "\\U00110000"\n', /line 1: \\U00110000 is beyond the last character, U\+10FFFF/);
  refused('a: "\\UFFFFFFFF"\n', /beyond the last character/);
  // The other line breaks of YAML: PyYAML ends a line at each of them.
  refused("a: 1\x85b: 2\n", /line 1: the line break U\+0085 is not supported/);
  refused("a: 1\nb: |\n  x\u2028  y\n", /line 3: the line break U\+2028 is not supported/);
  refused("a: 1\n\nb: 2\u2029", /line 3: the line break U\+2029 is not supported/);
  // Half of a surrogate pair written out, which no file read as UTF-8 holds.
  refused(
    "a: 1\nb: x\ud83dy\n",
    /line 2: unacceptable character #xd83d: special characters are not allowed/,
  );
  refused("a: 1\r\nb: 2\rc: \x07\n", /line 3: unacceptable character #x0007/);
});

test("resolveScalar follows YAML 1.1 as PyYAML implements it", () => {
  assert.equal(resolveScalar("12"), 12n);
  assert.equal(resolveScalar("-0x1f"), -31n);
  assert.equal(resolveScalar("010"), 8n);
  assert.equal(resolveScalar("1:30"), 90n);
  assert.equal(resolveScalar("123456789012345678901234567890"), 123456789012345678901234567890n);
  assert.equal(resolveScalar("1.5"), 1.5);
  assert.equal(resolveScalar("-1:30.5"), -90.5);
  assert.equal(resolveScalar("-.inf"), -Infinity);
  assert.ok(Number.isNaN(/** @type {number} */ (resolveScalar(".NaN"))));
  assert.equal(resolveScalar("1e3"), "1e3");
  assert.equal(resolveScalar("on"), true);
  assert.equal(resolveScalar("~"), null);
  assert.equal(resolveScalar("None"), "None");
});

test("merge keys: written keys win, then the later mapping, as in PyYAML; flow form too", () => {
  const v = /** @type {Map<string, YamlValue>} */ (
    read("a: &a {x: 1, y: 2}\nb: &b {y: 3, z: 4}\nc: {<<: [*a, *b], z: 5}\nd: {<<: *a}\n")
  );
  assert.deepEqual(
    [.../** @type {Map<string, YamlValue>} */ (v.get("c"))],
    [
      ["x", 1n],
      ["y", 3n],
      ["z", 5n],
    ],
  );
  assert.deepEqual(
    [.../** @type {Map<string, YamlValue>} */ (v.get("d"))],
    [
      ["x", 1n],
      ["y", 2n],
    ],
  );
  // A quoted "<<" is an ordinary key.
  const q = /** @type {Map<string, YamlValue>} */ (read('{"<<": 1}\n'));
  assert.equal(q.get("<<"), 1n);
});
