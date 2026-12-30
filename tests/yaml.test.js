// The YAML reader against PyYAML: tests/fixtures/yaml/expected.json holds
// what PyYAML's safe_load returns for every case of cases.txt (written by
// scripts/yaml_golden.py), and the reader must return the same values with
// the same types, and reject what PyYAML rejects. probes.expected.json holds
// the same for a few thousand documents without a name, and the two
// merges.*.json files what PyYAML 6.0.4 and a release before it make of
// documents with merge keys, which they do not read alike.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseYaml, resolveScalar, YamlError } from "../src/core/yaml.js";

/** @typedef {import("../src/core/yaml.js").YamlValue} YamlValue */
/** @typedef {{ t: string, v?: unknown }} Typed */
/** @typedef {{ name: string, yaml: string, value?: Typed, error?: boolean }} Case */
/** @typedef {{ yaml: string, value?: Typed, error?: boolean }} Probe */

/** @param {string} name */
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/yaml/${name}`, import.meta.url), "utf8"));

/** @type {Case[]} */
const CASES = fixture("expected.json");
/** @type {Probe[]} */
const PROBES = fixture("probes.expected.json");
/** What PyYAML 6.0.4 makes of the documents of merges.json. @type {Probe[]} */
const MERGES_NEW = fixture("merges.pyyaml-6.0.4.json");
/** What a release before 6.0.4 makes of them. @type {Probe[]} */
const MERGES_OLD = fixture("merges.before-6.0.4.json");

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

/**
 * expected.json with float text turned into numbers, and a date into the
 * text that Python prints for it, which is what the reader gives for one.
 * @param {Typed} e
 * @returns {Typed}
 */
function expected(e) {
  if (e.t === "float" && !["nan", "inf", "-inf"].includes(String(e.v)))
    return { t: "float", v: Number(e.v) };
  if (e.t === "date") return { t: "str", v: e.v };
  if (e.t === "seq") return { t: "seq", v: /** @type {Typed[]} */ (e.v).map(expected) };
  if (e.t === "map")
    return {
      t: "map",
      v: /** @type {[Typed, Typed][]} */ (e.v).map(([k, x]) => [expected(k), expected(x)]),
    };
  return e;
}

const UNITS = new Set(["!degrees", "!radians", "!meters", "!millimeters", "!foot", "!inches"]);

/** The reader with the tags that scripts/yaml_golden.py gives PyYAML. @param {string} text */
const read = (text) =>
  parseYaml(text, {
    tag: (tag, s) => {
      if (!UNITS.has(tag)) throw new YamlError(`unknown tag ${tag}`, 1);
      return `${tag} ${s}`;
    },
  });

/** @param {unknown} e */
const isYamlError = (e) => e instanceof YamlError && /^line \d+: /.test(e.message);

test("the fixture has the cases this file expects", () => {
  assert.ok(CASES.length >= 40);
  assert.ok(CASES.filter((c) => c.error).length >= 10);
});

for (const c of CASES) {
  if (c.error)
    test(`rejected like PyYAML: ${c.name}`, () => {
      assert.throws(() => read(c.yaml), isYamlError);
    });
  else
    test(`same value as PyYAML: ${c.name}`, () => {
      assert.deepEqual(typed(read(c.yaml)), expected(/** @type {Typed} */ (c.value)));
    });
}

test("the probe documents are read as PyYAML reads them, and rejected where it rejects", () => {
  let accepted = 0;
  for (const c of PROBES) {
    const shown = JSON.stringify(c.yaml);
    if (c.error) assert.throws(() => read(c.yaml), isYamlError, `PyYAML rejects ${shown}`);
    else {
      accepted++;
      assert.deepEqual(typed(read(c.yaml)), expected(/** @type {Typed} */ (c.value)), shown);
    }
  }
  assert.equal(PROBES.length, 2230);
  assert.equal(accepted, 945);
});

/** A value with the keys of its mappings in one order. @param {Typed} e @returns {Typed} */
function unordered(e) {
  if (e.t === "seq") return { t: "seq", v: /** @type {Typed[]} */ (e.v).map(unordered) };
  if (e.t !== "map") return e;
  const pairs = /** @type {[Typed, Typed][]} */ (e.v).map(
    ([k, x]) => /** @type {[string, Typed, Typed]} */ ([JSON.stringify(k), k, unordered(x)]),
  );
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { t: "map", v: pairs.map(([, k, x]) => [k, x]) };
}

test("a merge is read as PyYAML 6.0.4 and the releases before it both read it, or refused", () => {
  // The releases differ in which of two merged mappings wins a key, and 6.0.4
  // loses the key of one character that a merged mapping wrote itself to
  // replace one that it had merged. Where they give the same keys and
  // values, the reader gives those, in the order of 6.0.4; where they do
  // not, it refuses the document.
  assert.equal(MERGES_NEW.length, MERGES_OLD.length);
  const count = { same: 0, refused: 0, rejected: 0 };
  MERGES_NEW.forEach((now, k) => {
    const before = MERGES_OLD[k];
    const shown = JSON.stringify(now.yaml);
    assert.equal(before.yaml, now.yaml);
    assert.equal(before.error, now.error, `one release rejects ${shown}`);
    if (now.error) {
      count.rejected++;
      assert.throws(() => read(now.yaml), isYamlError, shown);
      return;
    }
    const [a, b] = [/** @type {Typed} */ (now.value), /** @type {Typed} */ (before.value)];
    if (JSON.stringify(unordered(a)) === JSON.stringify(unordered(b))) {
      count.same++;
      assert.deepEqual(typed(read(now.yaml)), expected(a), shown);
    } else {
      count.refused++;
      assert.throws(
        () => read(now.yaml),
        /^Error: line \d+: PyYAML 6\.0\.4 and the releases before it do not give the key .+ the same value in this merge \(<<\): write the key in this mapping itself$/,
        shown,
      );
    }
  });
  assert.deepEqual(count, { same: 171, refused: 36, rejected: 6 });
});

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
  at("a: !!bool x\n", 1, /not a value for !!bool/);
  at("a: !!float 0x1F\n", 1, /not a value for !!float/);
  at("a: !!map [1]\n", 1, /the tag !!map cannot be used on a sequence/);
  at("a: !!seq {b: 1}\n", 1, /the tag !!seq cannot be used on a mapping/);
  at("a: 1\nb: 0b_\n", 2, /"0b_" is an int to PyYAML, and Python's int\(\) does not read it/);
  at("a: 2001-02-30\n", 1, /"2001-02-30" is a date to PyYAML, and its month has no such day/);
  at("a: 2001-12-14 24:00:00\n", 1, /its hour is not one of 0 to 23/);
  at('a: ! ".inf\\n"\n', 1, /is a float to PyYAML, and Python's float\(\) does not read it/);
  at('a: ! "true\\n"\n', 1, /is a bool to PyYAML, which then cannot read it with the line break/);
  at("a: 1\nb: [&x 1, &y *x]\n", 2, /alias cannot have/);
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

test("merge keys: the keys written in a mapping win over those it merges; flow form too", () => {
  const v = /** @type {Map<string, YamlValue>} */ (
    read("a: &a {x: 1, y: 2}\nb: &b {z: 4}\nc: {<<: [*a, *b], z: 5}\nd: {y: 0, <<: *a}\n")
  );
  assert.deepEqual(
    [.../** @type {Map<string, YamlValue>} */ (v.get("c"))],
    [
      ["x", 1n],
      ["y", 2n],
      ["z", 5n],
    ],
  );
  assert.deepEqual(
    [.../** @type {Map<string, YamlValue>} */ (v.get("d"))],
    [
      ["x", 1n],
      ["y", 0n],
    ],
  );
  // A quoted "<<" is an ordinary key.
  const q = /** @type {Map<string, YamlValue>} */ (read('{"<<": 1}\n'));
  assert.equal(q.get("<<"), 1n);
});

test("a merge that PyYAML's releases read differently is refused, with the key and the line", () => {
  /** @param {string} text @param {number} line @param {string} key */
  const refused = (text, line, key) =>
    assert.throws(
      () => read(text),
      (/** @type {unknown} */ e) => {
        assert.ok(e instanceof YamlError, String(e));
        assert.equal(
          e.message,
          `line ${line}: PyYAML 6.0.4 and the releases before it do not give the key ${key} the same value in this merge (<<): write the key in this mapping itself`,
        );
        return true;
      },
    );
  // Two merged mappings with one key: the first of a list won up to 6.0.3,
  // and the last wins in 6.0.4.
  refused("a: &a {type: 1}\nb: &b {type: 2}\nc:\n  <<: [*a, *b]\n", 4, '"type"');
  // A key of one character replaced in a mapping that is merged again:
  // 6.0.4 takes the value that was replaced.
  const chain = "base: &base {x: 1, y: 2}\nderived: &d\n  <<: *base\n  x: 10\nc:\n  <<: *d\n";
  refused(chain, 6, '"x"');
  // With a longer key the releases agree, and so does the reader.
  const long = /** @type {Map<string, Map<string, YamlValue>>} */ (
    read(chain.replaceAll("x", "xx").replaceAll("y", "yy"))
  );
  assert.deepEqual(
    [...(long.get("c") ?? [])],
    [
      ["xx", 10n],
      ["yy", 2n],
    ],
  );
  // Writing the key in the mapping itself settles it for every release.
  const settled = /** @type {Map<string, Map<string, YamlValue>>} */ (read(`${chain}  x: 10\n`));
  assert.equal(settled.get("c")?.get("x"), 10n);
  // Keys that are one key to Python, of two types.
  refused("c: {<<: [{1: p}, {1.0: p}]}\n", 1, "1");
  // The same value in both is no difference.
  assert.equal(
    /** @type {Map<string, Map<string, YamlValue>>} */ (
      read("a: &a {type: 1}\nb: &b {type: 1}\nc:\n  <<: [*a, *b]\n")
    )
      .get("c")
      ?.get("type"),
    1n,
  );
  // A merge inside a mapping that is only merged itself is refused too,
  // though the document would come out the same for every release.
  refused("m: &m {x: 1}\nn: &n\n  <<: *m\n  x: 2\n<<: [*m, {<<: *n}]\n", 5, '"x"');
});

test("keys follow Python's dict: 1, 1.0 and True are one key, the first written stays", () => {
  const v = /** @type {Map<unknown, YamlValue>} */ (read("1: a\ntrue: b\n1.0: c\n'1': d\n"));
  assert.deepEqual(
    [...v],
    [
      [1n, "c"],
      ["1", "d"],
    ],
  );
  assert.deepEqual(
    [.../** @type {Map<unknown, YamlValue>} */ (read("{0.0: a, false: b, 0: c}\n"))],
    [[0, "c"]],
  );
  assert.deepEqual(
    [.../** @type {Map<unknown, YamlValue>} */ (read("{.nan: a, .NaN: b}\n"))],
    [[NaN, "b"]],
  );
  assert.throws(() => read("-0.0: a\n"), /line 1: -0\.0 as a mapping key is not supported/);
  assert.throws(() => read("{!!float nan: a}\n"), /a nan with a tag as a mapping key/);
  assert.throws(() => read("2001-01-01: a\n"), /line 1: a date as a mapping key is not supported/);
  assert.throws(() => read("a: &k x\nb: {*k : 1}\n"), /line 2: an alias as a mapping key/);
});

test("tags are applied as PyYAML's constructors apply them", () => {
  /** @param {string} text */
  const a = (text) => /** @type {Map<string, YamlValue>} */ (read(`a: ${text}\n`)).get("a");
  // A bare "!" leaves the value to be resolved, whatever its quotes.
  assert.equal(a('! "1"'), 1n);
  assert.equal(a("! '~'"), null);
  assert.equal(a("! |\n  0x1F"), 31n);
  assert.deepEqual(a("! [1]"), [1n]);
  // int() and float() of Python read the text of !!int and !!float.
  assert.equal(a("!!int 0o17"), 15n);
  assert.equal(a("!!int '- 5'"), -5n);
  assert.equal(a("!!int ١٢"), 12n);
  assert.equal(a("!!int 1:-5"), 55n);
  assert.equal(a("!!float 017"), 17);
  assert.equal(a("!!float 1e3"), 1000);
  assert.equal(a("!!float -inf"), -Infinity);
  assert.ok(Object.is(a("!!float -0"), -0));
  assert.equal(a("!!bool TrUe"), true);
  assert.equal(a("!!null x"), null);
  assert.equal(a("!!str 2001-01-01"), "2001-01-01");
  // A date or a time is the text that Python prints for the object.
  assert.equal(a("2001-01-01"), "2001-01-01");
  assert.equal(a("2001-12-14t21:59:43.10-05:00"), "2001-12-14 21:59:43.100000-05:00");
  assert.equal(a("2001-12-14 1:02:03Z"), "2001-12-14 01:02:03+00:00");
  assert.equal(a("2001-1-1"), "2001-1-1");
  assert.equal(resolveScalar("2001-12-14 21:59:43.5 +5:30"), "2001-12-14 21:59:43.500000+05:30");
  assert.throws(() => resolveScalar("0000-01-01"), /^Error: line 1: .*there is no year 0/);
});
