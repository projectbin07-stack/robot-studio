// What a document from somewhere else cannot do to the page that opens it:
// reach JavaScript's own objects through a name, build a value too big to
// hold, nest deeper than the engine's stack goes, or keep the page busy
// for minutes. Every one of these ends in an error that says which limit
// was met. docs/xacro.md lists the limits next to the official xacro's own.

import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, expand, memFs, py } from "./helpers.js";
import { XacroError, expandXacro } from "../src/core/xacro/index.js";
import { LIMITS, PyError, hostError } from "../src/core/xacro/pyvalue.js";
import { parseYaml, YamlError } from "../src/core/yaml.js";

/** @param {() => unknown} fn @param {RegExp} re */
const fails = (fn, re) =>
  assert.throws(fn, (/** @type {unknown} */ e) => {
    assert.ok(e instanceof XacroError, String(e));
    assert.match(e.message, re);
    return true;
  });

/** @param {string} src @param {RegExp} re */
const refuses = (src, re) =>
  assert.throws(
    () => py(src),
    (/** @type {unknown} */ e) => e instanceof PyError && re.test(e.message),
    src,
  );

/** The steps a document takes. @param {string} body @param {Record<string, string>} [files] */
const steps = (body, files = {}) =>
  expandXacro("/pkg/main.xacro", memFs({ "/pkg/main.xacro": doc(body), ...files })).steps;

// The names that every JavaScript object answers to.
const INHERITED = [
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
];

test("no name in an expression reaches JavaScript's own objects", () => {
  const values = ["'x'", "[1]", "(1,)", "dict(a=1)", "(1)", "(1.5)", "True", "None", "len"];
  for (const name of INHERITED) {
    for (const v of values) refuses(`${v}.${name}`, /^AttributeError: .* has no attribute/);
    refuses(`python.set().${name}`, /^AttributeError: 'set' object has no attribute/);
    refuses(`python.range(1).${name}`, /^AttributeError: 'range' object has no attribute/);
    refuses(`dict(a=1).keys().${name}`, /^AttributeError: 'dict_keys' object has no attribute/);
    refuses(`python.int.${name}`, /^AttributeError: type object 'int' has no attribute/);
    refuses(`(lambda: 1).${name}`, /^AttributeError: 'function' object has no attribute/);
    refuses(`math.${name}`, /^NameError: name '\w+' is not defined \(in math\)/);
    refuses(`python.${name}`, /^NameError: name '\w+' is not defined \(in python\)/);
    refuses(name, /^NameError: name '\w+' is not defined/);
    refuses(`${name}()`, /^NameError/);
    refuses(`'x'.${name}()`, /^AttributeError/);
    refuses(`dict(${name}=1).${name}`, /^AttributeError: 'dict' object has no attribute/);
    assert.equal(py(`dict(${name}=1)['${name}']`), "1");
    assert.equal(py(`dict(a=1).get('${name}', 'none')`), "none");
    assert.equal(py(`'${name}' in dict(a=1), '${name}' in python.set(['a'])`), "(False, False)");
  }
  refuses("'x'.__proto__", /^XacroError: Use of invalid name\(s\): __proto__/);
  refuses("__proto__", /Use of invalid name/);
  // The name of a keyword argument is text, to xacro as well.
  assert.equal(py("dict(__proto__=1)"), "{'__proto__': 1}");
  assert.equal(py("dict(__proto__=1)['__proto__']"), "1");
  assert.equal(py("dict([('__proto__', 1)])"), "{'__proto__': 1}");
  assert.equal(py("dict([('__proto__', 1)]).get('__proto__')"), "1");
});

test("no name in a document reaches them either", () => {
  for (const name of INHERITED) {
    fails(() => expand(`<a v="$(arg ${name})"/>`), /Undefined substitution argument/);
    assert.match(expand(`<a v="$(arg ${name})"/>`, { args: { [name]: "given" } }), /v="given"/);
    assert.match(
      expand(`<xacro:arg name="${name}" default="dflt"/><a v="$(arg ${name})"/>`),
      /v="dflt"/,
    );
    fails(() => expand(`<a v="\${xacro.arg('${name}')}"/>`), /KeyError: '\w+'/);
    fails(() => expand(`<a v="$(eval ${name})"/>`), /NameError: name '\w+' is not defined/);
    fails(() => expand(`<a v="$(env ${name})"/>`), /environment variable \w+ is not set/);
    assert.match(expand(`<a v="$(env ${name})"/>`, { env: { [name]: "set" } }), /v="set"/);
    assert.match(expand(`<a v="$(optenv ${name} dflt)"/>`), /v="dflt"/);
    fails(() => expand(`<a v="$(find ${name})"/>`), /package '\w+' not found/);
    fails(() => expand(`<a v="$(${name} x)"/>`), /Unknown substitution command/);
    fails(() => expand(`<a v="\${${name}}"/>`), /NameError: name '\w+' is not defined/);
    assert.match(
      expand(`<xacro:property name="${name}" value="7"/><a v="\${${name} + 1}"/>`),
      /v="8"/,
    );
    fails(() => expand(`<xacro:${name}/>`), /unknown macro name: xacro:\w+/);
    assert.match(
      expand(
        `<xacro:macro name="${name}" params="${name}"><b v="\${${name}}"/></xacro:macro><xacro:${name} ${name}="5"/>`,
      ),
      /<b v="5"\/>/,
    );
    fails(
      () => expand(`<xacro:macro name="m" params="${name}"><b/></xacro:macro><xacro:m/>`),
      /Undefined parameters \[\w+\] in call of macro m/,
    );
    fails(() => expand(`<xacro:insert_block name="${name}"/>`), /Undefined block "\w+"/);
    assert.match(expand(`<a ${name}="1"/>`), new RegExp(`<a ${name}="1"/>`));
    assert.match(
      expand(`<a><xacro:attribute name="${name}" value="z"/></a>`),
      new RegExp(`<a ${name}="z"/>`),
    );
    assert.match(
      expand(`<xacro:element xacro:name="${name}" k="1"/>`),
      new RegExp(`<${name} k="1"/>`),
    );
    fails(() => expand(`<a v="&${name};"/>`), /XML parsing error: unknown entity &\w+;/);
    const yaml = { files: { "/pkg/y.yaml": `${name}: 2\nother: !${name} 1\n` } };
    fails(
      () => expand(`<a v="\${xacro.load_yaml('y.yaml')}"/>`, yaml),
      /unknown YAML tag !\w+ \(xacro knows !radians/,
    );
    const keys = { files: { "/pkg/y.yaml": `${name}: 2\n` } };
    const load = `<xacro:property name="y" value="\${xacro.load_yaml('y.yaml')}"/>`;
    assert.match(expand(`${load}<a v="\${y.${name}} \${y['${name}']}"/>`, keys), /v="2 2"/);
    fails(
      () => expand(`${load}<a v="\${y.${name}}"/>`, { files: { "/pkg/y.yaml": "k: 1\n" } }),
      /AttributeError: The yaml dictionary has no key '\w+'/,
    );
  }
});

test("__proto__ is a name like any other, and nothing is changed by it", () => {
  assert.match(expand(`<a __proto__="1" b="2"/>`), /<a __proto__="1" b="2"\/>/);
  assert.match(
    expand(`<a><xacro:attribute name="__proto__" value="z"/></a>`),
    /<a __proto__="z"\/>/,
  );
  assert.match(expand(`<xacro:element xacro:name="__proto__" k="1"/>`), /<__proto__ k="1"\/>/);
  const yaml = { files: { "/pkg/y.yaml": "__proto__: {polluted: yes}\nb: 2\n" } };
  assert.match(
    expand(`<a v="\${xacro.load_yaml('y.yaml')}"/>`, yaml),
    /v="\{'__proto__': \{'polluted': True\}, 'b': 2\}"/,
  );
  // An argument of that name is kept as a value of its own.
  const fs = memFs({
    "/pkg/main.xacro": doc(`<xacro:arg name="__proto__" default="p"/><a v="$(arg __proto__)"/>`),
  });
  const r = expandXacro("/pkg/main.xacro", fs);
  assert.ok(Object.hasOwn(r.args, "__proto__"));
  assert.equal(Object.getOwnPropertyDescriptor(r.args, "__proto__")?.value, "p");
  const given = expandXacro("/pkg/main.xacro", fs, { args: JSON.parse('{"__proto__": "q"}') });
  assert.equal(Object.getOwnPropertyDescriptor(given.args, "__proto__")?.value, "q");
  // Names with two underscores are xacro's to refuse, as the official does.
  fails(() => expand(`<a v="\${__proto__}"/>`), /Use of invalid name\(s\): __proto__/);
  fails(() => expand(`<a v="$(eval __proto__)"/>`), /may not contain double underscore/);
  // Nothing above left a trace on the objects every other object inherits from.
  assert.deepEqual(Object.keys(Object.prototype), []);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), [
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
  ]);
  assert.equal(/** @type {Record<string, unknown>} */ ({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
});

test("a value too big to hold is refused before it is built", () => {
  const text = /^MemoryError: a string of more than 5000000 characters/;
  const items = /^MemoryError: more than 1000000 items in a list, tuple, dict or set/;
  const bits = /^MemoryError: an integer of more than 100000 bits/;
  const work = /^MemoryError: the expression does too much work \(more than 10000000 steps\)/;
  /** @type {[string, RegExp][]} */
  const cases = [
    ["'x'.zfill(5 * 10**8)", text],
    ["'x'.rjust(10**12)", text],
    ["'x'.ljust(10**9, '*')", text],
    ["'x'.center(10**12)", text],
    ["'\\t\\t\\t'.expandtabs(10**9)", text],
    ["('a' * 100000).replace('a', 'b' * 100000)", text],
    ["('a' * 1000000).replace('', 'bbbbbbbbbb')", text],
    ["('x' * 100000).join(['a'] * 100000)", text],
    ["'ab' * 10**12", text],
    ["'ab' * 2500001", text],
    ["('a' * 3000000) + ('b' * 3000000)", text],
    ["'%s%s' % ('a' * 3000000, 'b' * 3000000)", text],
    ["python.str(['abcdefghij' * 100] * 6000)", text],
    ["[0] * 10**8", items],
    ["(0,) * 10**7", items],
    ["[0] * 1000001", items],
    ["python.list(python.range(600000)) + python.list(python.range(600000))", items],
    ["[0 for a in range(1000) for b in range(1000) for c in range(1000)]", items],
    ["python.range(10**9)", /^MemoryError: a range of more than 1000000 numbers/],
    ["'%*d' % (10**9, 1)", /^ValueError: the width or precision is too big/],
    ["'%100001d' % 1", /^ValueError: the width or precision is too big/],
    ["'%.100001f' % 1.5", /^ValueError: the width or precision is too big/],
    ["10 ** 10 ** 6", bits],
    ["2 ** 100000", bits],
    ["1 << 10**9", bits],
    ["(2 ** 60000) * (2 ** 60000)", bits],
    ["math.factorial(10**7)", bits],
    ["python.int('9' * 1000000)", bits],
    ["python.int('f' * 30000, 16)", bits],
    ["python.str(10 ** 5000)", /^ValueError: Exceeds the limit \(4300 digits\)/],
    ["'%d' % 10 ** 5000", /^ValueError: Exceeds the limit \(4300 digits\)/],
    ["python.int('9' * 4301)", /^ValueError: Exceeds the limit \(4300 digits\)/],
    ["python.sorted(python.range(1000000), key=lambda v: -v)", work],
    ["[('a' * 100000).find('b') for i in python.range(4000)]", work],
    ["[0 for a in range(100000) for b in range(100000) if b < 0]", work],
  ];
  for (const [src, re] of cases) refuses(src, re);
  // What is just inside each limit is built.
  assert.equal(py("python.len('ab' * 2500000)"), "5000000");
  assert.equal(py("python.len([0] * 1000000)"), "1000000");
  assert.equal(py("python.len(python.range(1000000))"), "1000000");
  assert.equal(py("(2 ** 99999).bit_length()"), "100000");
  assert.equal(py("python.len(python.str(10 ** 4299))"), "4300");
  assert.equal(py("python.len('%100000d' % 1)"), "100000");
  // The tokens of xacro.tokenize are a list like any other.
  fails(
    () => expand(`<a v="\${python.len(xacro.tokenize('a,' * 1200000))}"/>`),
    /MemoryError: more than 1000000 items/,
  );
});

test("an expression nests as deep as Python lets it, and no deeper", () => {
  const nest = (/** @type {number} */ n) => `${"(".repeat(n)}1${")".repeat(n)}`;
  assert.equal(py(nest(200)), "1");
  refuses(nest(201), /^SyntaxError: too many nested parentheses/);
  refuses(`${"[".repeat(201)}${"]".repeat(201)}`, /^SyntaxError: too many nested parentheses/);
  refuses(nest(100000), /^SyntaxError: too many nested parentheses/);
  assert.equal(py(`${"-".repeat(398)}1`), "1");
  refuses(`${"-".repeat(5000)}1`, /^RecursionError: maximum recursion depth exceeded/);
  refuses(`${"not ".repeat(5000)}1`, /^RecursionError: maximum recursion depth exceeded/);
  refuses(`${"1 if 0 else ".repeat(5000)}2`, /^RecursionError: maximum recursion depth exceeded/);
  refuses(`${"lambda: ".repeat(5000)}1`, /^RecursionError: maximum recursion depth exceeded/);
  // A chain is not a nest: these are as long as they like.
  assert.equal(py(Array.from({ length: 50000 }, () => "1").join("+")), "50000");
  assert.equal(py(`'x'${".strip()".repeat(20000)}`), "x");
  assert.equal(py(`[[0]]${"[0]".repeat(2)}`), "0");
  // A lambda that calls itself goes 199 calls deep.
  const down = (/** @type {number} */ n) =>
    `(lambda f, n: f(f, n))(lambda f, n: 0 if n == 0 else 1 + f(f, n - 1), ${n})`;
  assert.equal(py(down(190)), "190");
  refuses(down(250), /^RecursionError: maximum recursion depth exceeded/);
  refuses("(lambda f: f(f))(lambda f: f(f))", /^RecursionError: maximum recursion depth exceeded/);
  refuses(
    "(lambda f: f(f))(lambda f: python.max([1], key=lambda v: f(f)))",
    /^RecursionError: maximum recursion depth exceeded/,
  );
  // A list inside a list inside a list: 200 of them print, compare and hash.
  const wrap = (/** @type {number} */ n) =>
    `(lambda a: [[a.append([a.pop()]) for i in python.range(${n})], a][1])([[]])`;
  assert.equal(py(`python.len(python.str(${wrap(150)}))`), String(2 * 152));
  refuses(`python.str(${wrap(250)})`, /^RecursionError: maximum recursion depth exceeded/);
  refuses(`${wrap(250)} == ${wrap(250)}`, /^RecursionError: maximum recursion depth exceeded/);
  assert.equal(py(`${wrap(150)} == ${wrap(150)}`), "True");
});

test("a document nests as deep as the official xacro lets it, and no deeper", () => {
  const deep =
    /maximum recursion depth exceeded: elements, macro calls and includes are nested more than 1000 levels deep/;
  // A macro that calls itself, as the loop of the documentation does.
  const count = (/** @type {number} */ n) =>
    `<xacro:macro name="m" params="n"><xacro:if value="\${n > 0}"><xacro:m n="\${n - 1}"/></xacro:if><x n="\${n}"/></xacro:macro><xacro:m n="${n}"/>`;
  assert.equal(expand(count(240)).match(/<x /g)?.length, 241);
  fails(() => expand(count(260)), deep);
  const e = /** @type {XacroError} */ (
    (() => {
      try {
        expand(`<xacro:macro name="m"><xacro:m/></xacro:macro><xacro:m/>`);
      } catch (err) {
        return err;
      }
      return null;
    })()
  );
  assert.ok(e instanceof XacroError);
  assert.match(e.message, deep);
  // The trace of hundreds of calls is shortened to its two ends.
  assert.equal(e.trace.length, 21);
  assert.match(e.trace[12], /^\.\.\. \d+ more \.\.\.$/);
  assert.match(e.trace[0], /^when instantiating macro: m /);
  fails(
    () =>
      expand(
        `<xacro:macro name="a"><xacro:b/></xacro:macro><xacro:macro name="b"><xacro:a/></xacro:macro><xacro:a/>`,
      ),
    deep,
  );
  // A file that includes itself.
  fails(() => expand(`<xacro:include filename="main.xacro"/>`), deep);
  // Elements in elements: 999 inside the robot element.
  const nested = (/** @type {number} */ n) => "<g>".repeat(n) + "<a/>" + "</g>".repeat(n);
  assert.match(expand(nested(998)), /<a\/>/);
  fails(
    () => expand(nested(1000)),
    /XML parsing error: elements are nested more than 1000 levels deep/,
  );
  fails(() => expand(nested(50000)), /elements are nested more than 1000 levels deep/);
  const ifs = (/** @type {number} */ n) =>
    `<xacro:if value="1">`.repeat(n) + "<a/>" + "</xacro:if>".repeat(n);
  assert.match(expand(ifs(900)), /<a\/>/);
  // Properties that wait for one another's value: the official gets to 164.
  const chain = (/** @type {number} */ n) =>
    Array.from(
      { length: n },
      (_, i) => `<xacro:property name="p${i}" value="\${p${i + 1} + 1}"/>`,
    ).join("") + `<xacro:property name="p${n}" value="0"/><a v="\${p0}"/>`;
  assert.match(expand(chain(190)), /v="190"/);
  fails(
    () => expand(chain(250)),
    /RecursionError: maximum recursion depth exceeded: more than 200 properties wait for one another's value/,
  );
  fails(() => expand(chain(5000)), /more than 200 properties wait/);
  // All of it at once stays inside the engine's stack.
  assert.match(
    expand(chain(150).replace(/<a v=.*$/, "") + nested(900).replace("<a/>", `<a v="\${p0}"/>`)),
    /v="150"/,
  );
});

test("a document that grows without end is stopped", () => {
  // A block that is inserted twice, in itself, 25 times over.
  fails(
    () =>
      expand(
        `<xacro:macro name="twice" params="*b"><g><xacro:insert_block name="b"/><xacro:insert_block name="b"/></g></xacro:macro>${"<xacro:twice>".repeat(25)}<leaf/>${"</xacro:twice>".repeat(25)}`,
      ),
    /the document grows too big: more than 1000000 elements are expanded/,
  );
  // Eleven values of five million characters.
  fails(
    () => expand(`<a v="\${'x' * 5000000}"/>`.repeat(11)),
    /the document grows too big: more than 50000000 characters of attribute values and text/,
  );
  // A file of a million characters, included sixty times.
  fails(
    () =>
      expand(`<xacro:include filename="big.xacro"/>`.repeat(60), {
        files: {
          "/pkg/big.xacro": `<robot xmlns:xacro="http://www.ros.org/wiki/xacro"><!--${"x".repeat(1000000)}--></robot>`,
        },
      }),
    /MemoryError: the document does too much work \(more than 50000000 steps\)/,
  );
  // The same file of data, loaded sixty times.
  fails(
    () =>
      expand(`<a v="\${python.len(xacro.load_yaml('big.yaml'))}"/>`.repeat(60), {
        files: { "/pkg/big.yaml": `a: "${"x".repeat(1000000)}"\n` },
      }),
    /MemoryError: the document does too much work \(more than 50000000 steps\)/,
  );
  // One expression may take a fifth of that.
  fails(
    () => expand(`<a v="\${python.len(python.sorted(python.range(900000), key=lambda v: -v))}"/>`),
    /MemoryError: the expression does too much work \(more than 10000000 steps\)/,
  );
  // The count starts again with each document.
  assert.match(expand(`<a v="\${python.len([0 for i in python.range(1000)])}"/>`), /v="1000"/);
});

test("the steps a document took are part of the result", () => {
  const small = steps(`<a v="\${1 + 1}"/>`);
  assert.ok(small > 0 && small < 500, String(small));
  const more = steps(`<a v="\${python.len([i for i in python.range(1000)])}"/>`);
  assert.ok(more > small + 2000 && more < small + 6000, String(more));
  // The same document takes the same steps.
  assert.equal(steps(`<a v="\${1 + 1}"/>`), small);
  assert.ok(more < LIMITS.document / 1000);
});

test("many siblings take time in proportion to their number", () => {
  // Each of these was taken out of its parent's list, which moved every
  // node after it: 60,000 of them moved 60,000 nodes each.
  const n = 60000;
  const out = expand(
    `<xacro:macro name="none"></xacro:macro>` +
      `<xacro:if value="0"><b/></xacro:if>`.repeat(n) +
      `<xacro:property name="p" value="1"/>`.repeat(n) +
      `<xacro:none/>`.repeat(n) +
      `<!-- c --><xacro:arg name="q" default="1"/>`.repeat(n) +
      `<a v="\${p}"/>`,
  );
  assert.equal(out, `<robot name="t">\n  <a v="1"/>\n</robot>\n`);
  // One macro that leaves 150,000 children: more than a call takes arguments.
  const many = expandXacro(
    "/pkg/main.xacro",
    memFs({
      "/pkg/main.xacro": doc(
        `<xacro:macro name="many">${"<c/>".repeat(150000)}</xacro:macro><xacro:many/><last/>`,
      ),
      "/pkg/inc.xacro": doc("<c/>".repeat(150000)),
    }),
  ).root.children.filter((c) => c.type === "element");
  assert.equal(many.length, 150001);
  assert.equal(many[150000].type === "element" && many[150000].name, "last");
  const included = expandXacro(
    "/pkg/main.xacro",
    memFs({
      "/pkg/main.xacro": doc(`<xacro:include filename="inc.xacro"/><last/>`),
      "/pkg/inc.xacro": doc("<c/>".repeat(150000)),
    }),
  ).root.children.filter((c) => c.type === "element");
  assert.equal(included.length, 150001);
});

test("work that takes time is counted, whatever does it", () => {
  // Each of these took almost no steps while taking milliseconds, so that a
  // loop of them could run for minutes inside the limit. The steps are
  // counted here, not the time, which differs from machine to machine.
  const base = steps(`<a v="\${1}"/>`);
  /** @param {string} setup @param {string} expr */
  const cost = (setup, expr) => {
    const escaped = expr.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    return steps(`${setup}<a v="\${${escaped}}"/>`) - steps(`${setup}<a v="\${1}"/>`);
  };
  const D = `<xacro:property name="D" value="\${dict([(i, i) for i in python.range(20000)])}"/><b v="\${python.len(D)}"/>`;
  const S = `<xacro:property name="S" value="\${'ab' * 100000}"/><xacro:property name="T" value="\${'ab' * 100000}"/><b v="\${python.len(S) + python.len(T)}"/>`;
  const B = `<xacro:property name="B" value="\${3 ** 50000}"/><xacro:property name="C" value="\${3 ** 9000}"/><b v="\${B > C}"/>`;
  const G = `<xacro:property name="G" value="\${'a\u{1F600}' * 50000}"/><b v="\${python.len(G)}"/>`;
  const L = `<xacro:property name="L" value="\${python.list(python.range(20000))}"/><xacro:property name="U" value="\${python.set(L)}"/><xacro:property name="V" value="\${python.set(L)}"/><b v="\${python.len(L) + python.len(U) + python.len(V)}"/>`;
  assert.ok(base < 200);
  // dict.update() and dict.copy() from a dict of 20,000 items, and its last item
  assert.ok(cost(D, "python.len((lambda d: [d.update(D), d][1])(dict()))") > 70000);
  assert.ok(cost(D, "python.len(D.copy())") > 70000);
  assert.ok(cost(D, "D == D.copy()") > 100000);
  assert.ok(cost(D, "D.copy().popitem()[0]") - cost(D, "python.len(D.copy())") > 1000);
  // a list of 20,000 items paired, numbered, searched for its biggest, and given to a function
  assert.ok(cost(L, "python.len(python.zip(L, L))") > 27000);
  assert.ok(cost(L, "python.len(python.enumerate(L))") > 22000);
  assert.ok(cost(L, "python.max(L)") > 13000);
  assert.ok(cost(L, "python.max(L, key=python.abs)") > 31000);
  assert.ok(cost(L, "python.len(python.list(python.map(python.abs, L)))") > 40000);
  // two sets of 20,000 items compared and combined
  assert.ok(cost(L, "U == V") > 18000);
  assert.ok(cost(L, "U <= V") > 18000);
  assert.ok(cost(L, "python.len(U ^ V)") > 36000);
  assert.ok(cost(L, "python.len(U - V)") > 22000);
  assert.ok(cost(L, "python.len(U.difference(V))") > 36000);
  assert.ok(cost(L, "python.len(U.symmetric_difference(V))") > 72000);
  // an int of 4,294 digits written in decimal
  assert.ok(cost(B, "python.len(python.str(C))") > 1000);
  assert.ok(cost(B, "python.len('%d' % C)") > 1000);
  // big ints as keys, in division, in gcd, measured and taken the logarithm of
  assert.ok(cost(B, "python.len(dict([(B, 1)]))") > 300);
  assert.ok(cost(B, "(B // 7) > 0") > 300);
  assert.ok(cost(B, "(B % 7) > 0") > 300);
  assert.ok(cost(B, "math.gcd(B, 3 ** 49999 + 2) > 0") > 100000);
  assert.ok(cost(B, "B.bit_length() > 0") > 500);
  assert.ok(cost(B, "math.log(B) > 0") > 500);
  assert.ok(cost(B, "(B | C) > 0") > 1000);
  assert.ok(cost(B, "(-B) < 0") > 1000);
  assert.ok(cost(B, "python.abs(-B) > 0") > 1000);
  // a text of 200,000 characters: each look at it, each use as a key, each comparison with its equal
  assert.ok(cost(S, "S[5]") > 90);
  assert.ok(cost(S, "python.len(S[5:50])") > 90);
  assert.ok(cost(S, "python.len(S)") > 90);
  assert.ok(cost(S, "S == T") > 700);
  assert.ok(cost(S, "S in [T]") > 700);
  assert.ok(cost(S, "python.len(dict([(S, 1)]))") > 3000);
  assert.ok(cost(S, "dict([(S, 1)]).get(T)") > 6000);
  assert.ok(cost(S, "python.len(python.set([(S, 1)]))") > 12000);
  // every replacement, every occurrence counted, every line split off, every character stripped
  assert.ok(cost(S, "python.len(S.replace('a', 'x'))") > 50000);
  assert.ok(cost(S, "S.count('a')") > 25000);
  assert.ok(cost(S, "python.len(S.replace('b', '\\n').splitlines())") > 150000);
  assert.ok(cost(S, "python.len(S.strip('ab'))") > 25000);
  // put in order with its equal, split at whitespace it does not have, changed letter by letter
  assert.ok(cost(S, "S < T") > 700);
  assert.ok(cost(S, "python.max(S, T) == S") > 1400);
  assert.ok(cost(S, "python.len(S.split())") > 28000);
  assert.ok(cost(S, "python.len(S.title())") > 200000);
  assert.ok(cost(S, "python.len(S.swapcase())") > 200000);
  // text with characters beyond the basic plane is walked to be measured
  assert.ok(cost(G, "python.len(G)") > 9000);
  // cutting off the first characters of a long text does not read the rest
  assert.ok(cost(G, "python.len('%.5s' % G)") < 200);
  assert.equal(
    expand(`${G}<a v="\${'%.3s|%5.1s|%c' % (G, G, G[1])}"/>`).match(/<a v="[^"]*"/)?.[0],
    '<a v="a\u{1F600}a|    a|\u{1F600}"',
  );
  // xacro.tokenize() reads all of its text
  /** @param {number} n */
  const tokens = (n) => steps(`<a v="\${python.len(xacro.tokenize('abcdefghij' * ${n}))}"/>`);
  assert.ok(tokens(20000) - tokens(1) > 48000);
  // a float printed with an exponent, rounded to places, written out in full
  assert.ok(cost("", "python.round(1.23456789e-300, 305) > 0") > 24);
  assert.ok(cost("", "python.len('%.3f' % 1.5e-300)") > 100);
  // reading an expression, a file of xacro and a file of data
  assert.ok(cost("", `python.len([${"1,".repeat(5000)}])`) > 25000);
  assert.ok(
    steps(`<xacro:include filename="i.xacro"/>`, {
      "/pkg/i.xacro": doc("<!-- x -->".repeat(10000)),
    }) > 100000,
  );
  assert.ok(
    steps(`<a v="\${python.len(xacro.load_yaml('y.yaml'))}"/>`, {
      "/pkg/y.yaml": `a: "${"x".repeat(100000)}"\n`,
    }) > 100000,
  );
  // each element, attribute, condition, macro call and block
  assert.ok(steps("<a/>".repeat(1000)) - base > 8000);
  assert.ok(steps(`<a b="1" c="2" d="3"/>`.repeat(1000)) - steps("<a/>".repeat(1000)) > 6000);
  assert.ok(steps(`<xacro:if value="0"><b/></xacro:if>`.repeat(1000)) - base > 4000);
  assert.ok(
    steps(
      `<xacro:macro name="m" params="a b"><c/></xacro:macro>${`<xacro:m a="1" b="2"/>`.repeat(1000)}`,
    ) -
      base >
      40000,
  );
});

test("what is wide is counted by its width", () => {
  // A list of a hundred thousand constants, a lambda with fifty thousand
  // parameters, a name of a million characters: each was one step, or none,
  // however long it took, so that a loop of them ran for seconds inside the
  // limit. The steps of one more turn of a loop are counted here.
  /** @param {(turns: number) => string} make */
  const perTurn = (make) => {
    /** @param {number} turns */
    const of = (turns) =>
      steps(`<a v="\${${make(turns).replace(/&/g, "&amp;").replace(/</g, "&lt;")}}"/>`);
    return (of(101) - of(1)) / 100;
  };
  /** @param {number} n @returns {string[]} */
  const names = (n) => Array.from({ length: n }, (_, i) => `a${i}`);
  const ones = "1,".repeat(1000);
  const plain = perTurn((k) => `python.len([[1] for i in python.range(${k})])`);
  assert.ok(plain < 5, String(plain));
  // a thousand constants in a list, a tuple, the arguments of a call and a chain
  assert.ok(perTurn((k) => `python.len([[${ones}] for i in python.range(${k})])`) > 240);
  assert.ok(perTurn((k) => `python.len([(${ones}) for i in python.range(${k})])`) > 240);
  assert.ok(perTurn((k) => `python.len([python.max(${ones}) for i in python.range(${k})])`) > 700);
  assert.ok(
    perTurn((k) => `python.len([${"1 and ".repeat(1000)}1 for i in python.range(${k})])`) > 240,
  );
  assert.ok(
    perTurn((k) => `python.len([${"1 <= ".repeat(1000)}1 for i in python.range(${k})])`) > 240,
  );
  // a lambda with a thousand parameters: each call binds every one of them
  const defaults = names(1000)
    .map((n) => `${n}=0`)
    .join(",");
  assert.ok(
    perTurn((k) => `python.len([(lambda ${defaults}: 1)() for i in python.range(${k})])`) > 700,
  );
  assert.ok(
    perTurn(
      (k) => `python.len([(lambda ${names(1000)}: 1)(${ones}) for i in python.range(${k})])`,
    ) > 700,
  );
  // a thousand names that each turn of a comprehension unpacks into
  assert.ok(
    perTurn((k) => `python.len([0 for (${names(1000)}) in [python.range(1000)] * ${k}])`) > 700,
  );
  // a name of a hundred thousand characters, looked up and given by name
  const long = "n".repeat(100000);
  assert.ok(
    perTurn((k) => `python.len((lambda ${long}: [${long} for i in python.range(${k})])(1))`) > 45,
  );
  assert.ok(
    perTurn(
      (k) =>
        `python.len((lambda f: [f(${long}=1) for i in python.range(${k})])(lambda ${long}: 1))`,
    ) > 45,
  );
  // The steps of a document are a whole number, whatever fractions made them up.
  assert.ok(Number.isInteger(steps(`<a v="\${[1, 2, 3]}"/>`)));
  assert.ok(steps(`<a v="\${[1, 2, 3]}"/>`) > steps(`<a v="\${1}"/>`));
  // So a loop over something wide meets the limit, where it ran on before.
  refuses(
    `[(lambda ${names(20000)
      .map((n) => `${n}=0`)
      .join(",")}: 1)() for i in python.range(100000)]`,
    /MemoryError: the expression does too much work/,
  );
});

test("an expression with many parameters or arguments by name is read in one pass", () => {
  // Each new parameter of a lambda, and each argument given by name, was
  // looked for among all those before it: 100,000 of them took half a
  // minute to read, which no limit counted. What they are checked for is
  // still found, at the far end as well.
  /** @param {number} n @returns {string[]} */
  const names = (n) => Array.from({ length: n }, (_, i) => `a${i}`);
  const wide = names(40000);
  const started = performance.now();
  assert.equal(py(`(lambda ${wide.map((n) => `${n}=0`).join(",")}: a39999)()`), "0");
  assert.equal(py(`python.len(dict(${wide.map((n) => `${n}=1`).join(",")}))`), "40000");
  assert.equal(
    py(`(lambda ${wide.join(",")}: a0 + a39999)(${wide.map((n) => `${n}=1`).join(",")})`),
    "2",
  );
  refuses(`lambda ${wide.join(",")}, a0: 1`, /duplicate argument 'a0' in function definition/);
  refuses(`lambda ${wide.map((n) => `${n}=0`).join(",")}, z: 1`, /non-default argument follows/);
  refuses(`dict(${wide.map((n) => `${n}=1`).join(",")}, a0=2)`, /keyword argument repeated: a0/);
  refuses(
    `(lambda ${wide.join(",")}: 1)(${wide.map((n) => `${n}=1`).join(",")}, zz=1)`,
    /got an unexpected keyword argument 'zz'/,
  );
  // Seven expressions of some half a megabyte each: about a second where
  // each is read once, and most of a minute where each name is looked for in a list.
  const took = performance.now() - started;
  assert.ok(took < 20000, `${Math.round(took)} ms`);
});

test("the engine's own 'too deep' and 'too big' become errors of the document", () => {
  const deep = hostError(new RangeError("Maximum call stack size exceeded"));
  assert.ok(deep instanceof PyError);
  assert.equal(deep.message, "RecursionError: maximum recursion depth exceeded");
  // Firefox says it in its own words, and with its own class of error.
  const firefox = new Error("too much recursion");
  firefox.name = "InternalError";
  assert.match(String(/** @type {PyError} */ (hostError(firefox)).message), /^RecursionError/);
  const big = hostError(new RangeError("Invalid string length"));
  assert.ok(big instanceof PyError);
  assert.equal(big.message, "MemoryError: a value too big to build");
  assert.match(
    String(/** @type {PyError} */ (hostError(new RangeError("Invalid array length"))).message),
    /^MemoryError/,
  );
  // Anything else is not the document's doing, and stays what it is.
  const bug = new TypeError("x is not a function");
  assert.equal(hostError(bug), bug);
  const own = new PyError("ValueError", "bad");
  assert.equal(hostError(own), own);
  assert.equal(hostError("text"), "text");
  assert.equal(hostError(null), null);
});

test("YAML: depth, digits and aliases have limits too", () => {
  const deep = (/** @type {number} */ n) => `a: ${"[".repeat(n)}1${"]".repeat(n)}\n`;
  assert.ok(parseYaml(deep(150)) instanceof Map);
  assert.throws(
    () => parseYaml(deep(250)),
    (/** @type {unknown} */ e) =>
      e instanceof YamlError && /nested more than 200 levels deep/.test(e.message),
  );
  assert.throws(
    () => parseYaml(deep(100000)),
    (/** @type {unknown} */ e) => e instanceof YamlError && /nested more than 200/.test(e.message),
  );
  const mapping = /** @type {Map<string, unknown>} */ (parseYaml(`a: ${"9".repeat(4300)}\n`));
  assert.equal(typeof mapping.get("a"), "bigint");
  assert.throws(
    () => parseYaml(`a: ${"9".repeat(4301)}\n`),
    (/** @type {unknown} */ e) =>
      e instanceof YamlError &&
      /line 1: an integer of more than 4300 digits, which Python does not read/.test(e.message),
  );
  assert.throws(() => parseYaml(`a: -${"9".repeat(4301)}\n`), /more than 4300 digits/);
  assert.throws(() => parseYaml(`a: 1_${"9".repeat(4301)}\n`), /more than 4300 digits/);
  // A number written with a point or an exponent is a float of any length.
  assert.equal(
    /** @type {Map<string, unknown>} */ (parseYaml(`a: ${"9".repeat(5000)}.5\n`)).get("a"),
    Infinity,
  );
  // Ten lists of ten aliases, each of the list before: ten thousand million
  // leaves if each alias were a copy. They are one list each, as in PyYAML.
  const names = "abcdefghij";
  const laughs = `a: &a [${Array.from({ length: 10 }, () => "x").join(", ")}]\n${[...names]
    .slice(1)
    .map((n, i) => `${n}: &${n} [${Array.from({ length: 10 }, () => `*${names[i]}`).join(", ")}]\n`)
    .join("")}`;
  const yaml = { files: { "/pkg/y.yaml": laughs } };
  const load = `<xacro:property name="y" value="\${xacro.load_yaml('y.yaml')}"/>`;
  assert.match(
    expand(
      `${load}<a v="\${python.len(y.j)} \${python.len(y.j[0][0][0])} \${y.j[9][9][9][9][9][9][9][9][9][9]}"/>`,
      yaml,
    ),
    /v="10 10 x"/,
  );
  // Writing all of it out is refused, where Python would run out of memory.
  fails(() => expand(`${load}<a v="\${y.j}"/>`, yaml), /MemoryError|RecursionError/);
});
