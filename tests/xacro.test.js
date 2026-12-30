// xacro features on in-memory files: everything the golden corpus cannot
// show (error locations, traces, file-system behaviour, warnings) plus a
// direct check of each directive.

import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, expand, memFs } from "./helpers.js";
import {
  XacroError,
  expandXacro,
  looksLikeXacro,
  parseDocument,
  parseMacroArg,
  serializeXml,
  toXmlElement,
  XmlSyntaxError,
} from "../src/core/xacro/index.js";
import { cloneNode } from "../src/core/xacro/dom.js";
import { evalLiteral } from "../src/core/xacro/table.js";

/** @param {() => unknown} fn @param {RegExp} re */
const fails = (fn, re) =>
  assert.throws(fn, (/** @type {unknown} */ e) => {
    assert.ok(e instanceof XacroError, String(e));
    assert.match(e.message, re);
    return true;
  });

test("properties: values, lazy evaluation and literals", () => {
  const out = expand(`
  <xacro:property name="a" value="\${b * 2}"/>
  <xacro:property name="b" value="0.5"/>
  <xacro:property name="s" value="'x y'"/>
  <x a="\${a}" s="\${s}" t="\${1 if True else 0}"/>`);
  assert.match(out, /<x a="1.0" s="x y" t="1"\/>/);
  assert.equal(evalLiteral("3"), 3n);
  assert.equal(evalLiteral(" 2.5 "), 2.5);
  assert.equal(evalLiteral("-inf"), -Infinity);
  assert.ok(Number.isNaN(/** @type {number} */ (evalLiteral("nan"))));
  assert.equal(evalLiteral("True"), true);
  assert.equal(evalLiteral("1_0"), "1_0");
  assert.equal(evalLiteral("'q'"), "q");
  assert.equal(evalLiteral("abc"), "abc");
});

test("block properties, block parameters and insert_block", () => {
  const out = expand(`
  <xacro:property name="blk"><a/><b/></xacro:property>
  <xacro:macro name="m" params="*one **many"><wrap><xacro:insert_block name="one"/><xacro:insert_block name="many"/></wrap></xacro:macro>
  <xacro:insert_block name="blk"/>
  <xacro:m><first k="1"/><second><c/><d/></second></xacro:m>`);
  assert.match(out, /<a\/>\s*<b\/>\s*<wrap>\s*<first k="1"\/>\s*<c\/>\s*<d\/>\s*<\/wrap>/);
});

test("errors carry file:line and the macro trace", () => {
  const fs = memFs({
    "/p/main.xacro": doc(`  <xacro:include filename="lib.xacro"/>\n  <xacro:outer/>`),
    "/p/lib.xacro": doc(
      `  <xacro:macro name="outer"><xacro:inner/></xacro:macro>\n  <xacro:macro name="inner">\n    <bad v="\${undefined_thing}"/>\n  </xacro:macro>`,
    ),
  });
  try {
    expandXacro("/p/main.xacro", fs);
    assert.fail("expected an error");
  } catch (e) {
    assert.ok(e instanceof XacroError);
    assert.equal(e.file, "/p/lib.xacro");
    assert.equal(e.line, 5);
    assert.match(e.message, /^\/p\/lib\.xacro:5: NameError: name 'undefined_thing' is not defined/);
    assert.match(e.message, /when instantiating macro: inner \(\/p\/lib\.xacro:3\)/);
    assert.match(e.message, /when instantiating macro: outer \(\/p\/main\.xacro:4\)/);
  }
  fails(
    () => expand(`  <x v="\${1 +}"/>`),
    /main\.xacro:3: SyntaxError: unexpected end of expression\nwhen evaluating expression '1 \+'/,
  );
});

test("macro call errors", () => {
  const m = `<xacro:macro name="m" params="a *b"><xacro:insert_block name="b"/></xacro:macro>`;
  fails(() => expand(`${m}<xacro:m a="1" c="2"><x/></xacro:m>`), /Invalid parameter "c"/);
  fails(() => expand(`${m}<xacro:m a="1"/>`), /Not enough blocks/);
  fails(() => expand(`${m}<xacro:m a="1"><x/><y/></xacro:m>`), /Unused block "y"/);
  fails(() => expand(`${m}<xacro:m><x/></xacro:m>`), /Undefined parameters \[a\]/);
  fails(() => expand(`<xacro:nope/>`), /unknown macro name: xacro:nope/);
  fails(() => expand(`<xacro:ns.nope/>`), /unknown macro name: xacro:ns\.nope/);
  fails(() => expand(`<xacro:macro name="a.b"/>`), /must not contain '\.'/);
  fails(() => expand(`<xacro:macro name="call"/>`), /Invalid use of macro name 'call'/);
  fails(() => expand(`<xacro:call/>`), /missing attribute 'macro'/);
  fails(() => expand(`<xacro:call macro=""/>`), /missing the 'macro' attribute/);
  fails(
    () => expand(`<xacro:macro name="f" params="x:=^"><y v="\${x}"/></xacro:macro><xacro:f/>`),
    /Undefined property to forward: x/,
  );
  fails(() => expand(`<xacro:insert_block name="nothing"/>`), /Undefined block "nothing"/);
  fails(
    () => expand(`<xacro:property name="p" value="1"/><xacro:property name="*p" value="2"/>`),
    /valid python identifiers/,
  );
  fails(
    () =>
      expand(
        `<xacro:macro name="m" params="*b"><xacro:insert_block name="b"/></xacro:macro><xacro:property name="q" value="1"/><xacro:insert_block name="q"/>`,
      ),
    /Undefined block/,
  );
});

test("macro parameter parsing follows xacro's grammar", () => {
  assert.deepEqual(parseMacroArg("a b"), ["a", null, "b"]);
  assert.deepEqual(parseMacroArg("a:=1 b"), ["a", [null, "1"], "b"]);
  assert.deepEqual(parseMacroArg("a=1"), ["a", [null, "1"], ""]);
  assert.deepEqual(parseMacroArg("a:=^ b"), ["a", ["a", null], "b"]);
  assert.deepEqual(parseMacroArg("a:=^|2.5"), ["a", ["a", "2.5"], ""]);
  assert.deepEqual(parseMacroArg("a:='x y' z"), ["a", [null, "'x y'"], "z"]);
  assert.deepEqual(parseMacroArg("a:=${1 + 2} z"), ["a", [null, "${1 + 2}"], "z"]);
  assert.deepEqual(parseMacroArg("  *blk"), ["*blk", null, ""]);
});

test("dynamic and namespaced macro calls", () => {
  const out = expand(
    `<xacro:include filename="lib.xacro" ns="lib"/>
  <xacro:lib.part n="1"/>
  <xacro:property name="which" value="lib.part"/>
  <xacro:call macro="\${which}" n="2"/>
  <v s="\${lib.size}"/>`,
    {
      files: {
        "/pkg/lib.xacro": doc(
          `<xacro:property name="size" value="3"/><xacro:macro name="part" params="n"><part n="\${n}" s="\${size}"/></xacro:macro>`,
        ),
      },
    },
  );
  assert.match(out, /<part n="1" s="3"\/>\s*<part n="2" s="3"\/>\s*<v s="3"\/>/);
});

test("property scopes and removal", () => {
  fails(() => expand(`<xacro:property name="x" value="1" scope="parent"/>`), /no parent scope/);
  fails(() => expand(`<xacro:property name="x" value="1" default="2"/>`), /mutually exclusive/);
  fails(() => expand(`<xacro:property name="__x" value="1"/>`), /double underscore/);
  fails(() => expand(`<xacro:property name="if" value="1"/>`), /valid python identifiers/);
  fails(() => expand(`<xacro:property value="1"/>`), /missing attribute 'name'/);
  const out = expand(
    `<xacro:property name="g" value="1"/><xacro:property name="g" remove="true"/><xacro:property name="g" default="2"/><x g="\${g}"/>`,
  );
  assert.match(out, /<x g="2"\/>/);
  fails(
    () =>
      expand(
        `<xacro:property name="a" value="\${b}"/><xacro:property name="b" value="\${a}"/><x v="\${a}"/>`,
      ),
    /circular variable definition: a -> b -> a/,
  );
});

test("conditionals accept only boolean-like values", () => {
  assert.match(
    expand(
      `<xacro:if value="1"><a/></xacro:if><xacro:unless value="True"><b/></xacro:unless><xacro:if value=" 2 "><c/></xacro:if>`,
    ),
    /<a\/>\s*<c\/>/,
  );
  fails(
    () => expand(`<xacro:if value="maybe"><a/></xacro:if>`),
    /Xacro conditional "maybe" evaluated to "maybe", which is not a boolean expression/,
  );
  fails(() => expand(`<xacro:if value="1.0"><a/></xacro:if>`), /not a boolean expression/);
  fails(() => expand(`<xacro:if><a/></xacro:if>`), /missing attribute 'value'/);
});

test("substitution args: $(arg), $(eval), $(env), $(optenv), $(dirname), $(cwd), $(find)", () => {
  const out = expand(
    `<xacro:arg name="w" default="0.5"/><xacro:arg name="flag" default="true"/><xacro:arg name="n" default="3"/>
  <v arg="$(arg w)" eval="$(eval w * 2)" evb="$(eval flag and True)" evn="$(eval n + 1)" evs="$(eval 'a' + name)"
     env="$(env HOME_X)" opt="$(optenv NOPE default words)" opt2="$(optenv HOME_X)" dir="$(dirname)" cwd="$(cwd)"
     find="$(find pkg)/x" mixed="a$(arg w)b" dollar="$$(arg w)" pi="$(eval pi)"/>`,
    {
      args: { name: "bc" },
      env: { HOME_X: "/home/x" },
      files: { "/pkg/package.xml": "<package><name>pkg</name></package>" },
    },
  );
  assert.match(out, /arg="0.5"/);
  assert.match(out, /eval="1.0"/);
  assert.match(out, /evb="True"/);
  assert.match(out, /evn="4"/);
  assert.match(out, /evs="abc"/);
  assert.match(out, /env="\/home\/x"/);
  assert.match(out, /opt="default words"/);
  assert.match(out, /opt2="\/home\/x"/);
  assert.match(out, /dir="\/pkg"/);
  assert.match(out, /cwd="\/"/);
  assert.match(out, /find="\/pkg\/x"/);
  assert.match(out, /mixed="a0.5b"/);
  assert.match(out, /dollar="\$\(arg w\)"/);
  assert.match(out, /pi="3.141592653589793"/);
  fails(() => expand(`<v a="$(arg nope)"/>`), /Undefined substitution argument nope/);
  fails(() => expand(`<v a="$(arg)"/>`), /must specify a variable name/);
  fails(() => expand(`<v a="$(arg a b)"/>`), /may only specify one arg/);
  fails(() => expand(`<v a="$(env NOPE)"/>`), /environment variable NOPE is not set/);
  fails(() => expand(`<v a="$(env)"/>`), /only accepts one argument/);
  fails(() => expand(`<v a="$(optenv)"/>`), /must specify an environment variable/);
  fails(() => expand(`<v a="$(find nopkg)"/>`), /package 'nopkg' not found/);
  fails(() => expand(`<v a="$(find)"/>`), /exactly one argument/);
  fails(() => expand(`<v a="$(bogus x)"/>`), /Unknown substitution command \[bogus x\]/);
  fails(
    () => expand(`<v a="$(arg $x)"/>`),
    /Dollar signs "\$" cannot be inside of substitution args \[\$\(arg \$x\)\]/,
  );
  fails(
    () => expand(`<v a="$(arg (x)"/>`),
    /Invalid left parenthesis "\(" in substitution args \[\$\(arg \(x\)\]/,
  );
  // $(...) ends at the first ")", so that no call can be written in $(eval ...).
  fails(
    () => expand(`<v a="$(eval len('ab'))"/>`),
    /SyntaxError.*\nwhen evaluating \$\(eval len\('ab'\)/,
  );
  assert.match(
    expand(
      `<v a="$(eval arg)" b="$(eval env)" c="$(eval find)" d="$(eval optenv)" e="$(eval dirname)" f="$(eval sin)"/>`,
    ),
    /a="&lt;built-in function arg&gt;" b="&lt;built-in function env&gt;" c="&lt;built-in function find&gt;" d="&lt;built-in function optenv&gt;" e="&lt;built-in function dirname&gt;" f="&lt;built-in function sin&gt;"/,
  );
  fails(() => expand(`<v a="$(eval math)"/>`), /NameError: name 'math' is not defined/);
  fails(() => expand(`<v a="$(eval __import__)"/>`), /double underscore/);
  fails(() => expand(`<v a="$(eval nope + 1)"/>`), /name 'nope' is not defined/);
  fails(() => expand(`<v a="\${x"/>`), /invalid expression: \$\{x/);
  fails(() => expand(`<xacro:arg name="a"/>`), /missing attribute 'default'/);
});

test("$(eval) helper functions read args with automatic types", () => {
  const out = expand(
    `<xacro:arg name="x" default="2"/><v a="$(eval x * 2.5)" b="$(eval true)" c="$(eval x == 2)"/>`,
  );
  assert.match(out, /a="5.0" b="True" c="True"/);
});

test("xacro.* helpers and deprecated direct calls", () => {
  const fs = memFs({
    "/p/main.xacro": doc(`<xacro:arg name="a" default="7"/>
  <v arg="\${xacro.arg('a')}" tok="\${xacro.tokenize('a b,c')}" tok2="\${xacro.tokenize('a;;b', ';', False)}" abs="\${xacro.abs_filename('m.stl')}"
     dot="\${xacro.dotify(dict(k=1)).k}" dotget="\${xacro.dotify(dict(k=1)).get('k')}" msg="\${xacro.message('hello', 1)}" warn="\${xacro.warning('careful')}"
     loc="\${xacro.print_location()}" srt="\${sorted([2, 1])}" rng="\${range(2)}" dep="\${abs_filename('q')}"/>`),
  });
  const r = expandXacro("/p/main.xacro", fs);
  const out = serializeXml(r.root);
  assert.match(out, /arg="7"/);
  assert.match(out, /tok="\['a', 'b', 'c'\]"/);
  assert.match(out, /tok2="\['a', '', 'b'\]"/);
  assert.match(out, /abs="\/p\/m.stl"/);
  assert.match(out, /dot="1" dotget="1"/);
  assert.match(out, /msg=""/);
  assert.match(out, /srt="\[1, 2\]"/);
  assert.match(out, /rng="range\(0, 2\)"/);
  assert.match(out, /dep="\/p\/q"/);
  const texts = r.messages.map((m) => `${m.level}:${m.text}`);
  assert.ok(texts.includes("message:hello 1"));
  assert.ok(texts.includes("warning:careful"));
  assert.ok(texts.some((t) => /Using sorted\(\) directly is deprecated/.test(t)));
  assert.ok(texts.some((t) => /Using abs_filename\(\) directly is deprecated/.test(t)));
  fails(() => expand(`<v a="\${xacro.fatal('stop', 1)}"/>`), /stop 1/);
  fails(() => expand(`<v a="\${xacro.arg('zz')}"/>`), /KeyError/);
  // xacro.dotify is the class of the dicts that load_yaml gives: it takes what dict() takes.
  fails(() => expand(`<v a="\${xacro.dotify(1)}"/>`), /TypeError: 'int' object is not iterable/);
  fails(
    () => expand(`<v a="\${xacro.dotify(dict(k=1)).z}"/>`),
    /AttributeError: The yaml dictionary has no key 'z'/,
  );
  fails(
    () => expand(`<v a="\${xacro.dotify(dict(k=1))['z']}"/>`),
    /AttributeError: The yaml dictionary has no key 'z'/,
  );
});

test("xacro.load_yaml: values, dotted access, unit tags and the files read", () => {
  const files = {
    "/p/urdf/main.xacro":
      doc(`<xacro:property name="c" value="\${xacro.load_yaml('../config/arm.yaml')}"/>
  <xacro:property name="d" value="\${load_yaml('/p/config/arm.yaml')}"/>
  <v name="\${c.name}" n="\${c.joints[1].limit.upper}" deg="\${c.joints[0].limit.upper}" len="\${c.reach}"
     same="\${c == d}" list="\${c.joints[1].axis}" key="\${c['spaced key']}" has="\${'reach' in c}"
     type="\${c.count * 2} \${c.ratio * 2} \${c.enabled} \${c.nothing} \${c.text * 2}" true_key="\${c[1]}"
     twice="\${xacro.load_yaml('../config/arm.yaml').name}" items="\${len(c.joints[0].items())}"/>`),
    "/p/config/arm.yaml": `name: arm
count: 3
ratio: 1.5
enabled: on
nothing: ~
text: "7"
reach: !millimeters 850
spaced key: ok
1: one
yes: both
joints:
  - name: a
    limit: {lower: !degrees -90, upper: !degrees 45*2}
  - name: b
    axis: [0, 0, 1]
    limit:
      lower: !radians -pi/2
      upper: !radians pi / 2
`,
  };
  const r = expandXacro("/p/urdf/main.xacro", memFs(files));
  const out = serializeXml(r.root);
  for (const attr of [
    'name="arm"',
    'n="1.5707963267948966"',
    'deg="1.5707963267948966"',
    'len="0.85"',
    'same="True"',
    'list="[0, 0, 1]"',
    'key="ok"',
    'has="True"',
  ])
    assert.ok(out.includes(` ${attr}`), `${attr} in ${out}`);
  assert.match(out, /type="6 3.0 True None 77"/);
  // In Python True == 1, so the later key "yes" replaces the value of the key 1.
  assert.match(out, /true_key="both"/);
  assert.match(out, /items="2"/);
  assert.match(out, /twice="arm"/);
  // The file is listed once among the files the model was read from.
  assert.deepEqual(r.files, ["/p/urdf/main.xacro", "/p/config/arm.yaml"]);
  assert.ok(r.messages.some((m) => /Using load_yaml\(\) directly is deprecated/.test(m.text)));
});

test("xacro.load_yaml: errors say which file and why", () => {
  /** @param {string} yaml @param {string} expr */
  const load = (yaml, expr = "c") =>
    serializeXml(
      expandXacro(
        "/p/main.xacro",
        memFs({
          "/p/main.xacro": doc(
            `<xacro:property name="c" value="\${xacro.load_yaml('c.yaml')}"/><v a="\${${expr}}"/>`,
          ),
          "/p/c.yaml": yaml,
        }),
      ).root,
    );
  assert.match(load("a: 1\n", "c.a"), /a="1"/);
  assert.match(load("", "c"), /a="None"/);
  assert.match(load("- 1\n- x\n", "c[1]"), /a="x"/);
  fails(() => load("a: 1\n", "c.b"), /AttributeError: The yaml dictionary has no key 'b'/);
  fails(() => load("a: [1,\n"), /cannot read \/p\/c.yaml: line 1: a \[ or \{ is not closed/);
  fails(() => load("a: 1\n---\nb: 2\n"), /c.yaml: line 2: several documents/);
  fails(
    () => load("a: !gallons 3\n"),
    /unknown YAML tag !gallons \(xacro knows !radians, !degrees/,
  );
  fails(() => load("a: !degrees ninety\n"), /ninety/);
  // The text of a unit tag is an expression: x is a name, "'x'" a string.
  fails(() => load("a: !degrees 'x'\n"), /name 'x' is not defined/);
  fails(() => load("a: !degrees \"'x'\"\n"), /could not convert string to float/);
  fails(
    () => expand(`<v a="\${xacro.load_yaml('missing.yaml')}"/>`),
    /load_yaml: no such file: .*missing.yaml \(written as 'missing.yaml'\)/,
  );
});

test("warnings: unknown attributes, redefined globals, include children", () => {
  const fs = memFs({
    "/p/main.xacro":
      doc(`<xacro:property name="pi" value="3" bogus="1"/><xacro:include filename="i.xacro"><child/></xacro:include>
  <xacro:macro name="xacro:old"><o/></xacro:macro><xacro:old/><xacro:property name="d" default="1" scope="global"/>`),
    "/p/i.xacro": doc(""),
  });
  const r = expandXacro("/p/main.xacro", fs);
  const texts = r.messages.map((m) => m.text);
  assert.ok(texts.some((t) => /xacro:property: unknown attribute\(s\): bogus/.test(t)));
  assert.ok(texts.some((t) => /redefining global symbol: pi/.test(t)));
  assert.ok(texts.some((t) => /Child elements of a <xacro:include> tag are ignored/.test(t)));
  assert.ok(texts.some((t) => /must not contain prefix 'xacro:'/.test(t)));
  assert.ok(texts.some((t) => /default property value can only be defined on local scope/.test(t)));
  assert.deepEqual(r.files, ["/p/main.xacro", "/p/i.xacro"]);
});

test("a namespace that an included file declares otherwise is kept, with a warning", () => {
  const fs = memFs({
    "/p/main.xacro": `<robot name="t" xmlns:xacro="http://www.ros.org/wiki/xacro" xmlns:foo="urn:one" xmlns:same="urn:same"><xacro:include filename="i.xacro"/><a/></robot>`,
    "/p/i.xacro": `<robot xmlns:xacro="http://www.ros.org/wiki/xacro" xmlns:foo="urn:two" xmlns:bar="urn:bar" xmlns:same="urn:same"><b/></robot>`,
  });
  const r = expandXacro("/p/main.xacro", fs);
  // The official xacro 2.1.1 writes the same element and the same warning.
  assert.equal(
    serializeXml(r.root).replace(/\n\s*/g, ""),
    `<?xml version="1.0" ?><robot name="t" xmlns:bar="urn:bar" xmlns:foo="urn:one" xmlns:same="urn:same"><b/><a/></robot>`,
  );
  assert.deepEqual(
    r.messages.map((m) => [m.level, m.text]),
    [
      [
        "warning",
        "inconsistent namespace redefinitions for xmlns:foo:\n old: urn:one\n new: urn:two (/p/i.xacro)",
      ],
    ],
  );
});

test("xacro.tokenize: the separators are a set of characters, as the official reads them", () => {
  /** @param {string} args */
  const tok = (args) => expand(`<a v="\${xacro.tokenize(${args})}"/>`).match(/v="([^"]*)"/)?.[1];
  assert.equal(tok("'a b,c;d'"), "['a', 'b', 'c', 'd']");
  assert.equal(tok("'a,,b', ','"), "['a', 'b']");
  assert.equal(tok("'a,,b', ',', False"), "['a', '', 'b']");
  assert.equal(tok("'a1b22c', '0-9'"), "['a', 'b', 'c']");
  assert.equal(tok("'a-b', '-'"), "['a', 'b']");
  // A "]" that comes first, and a "^" that does: the set of every other character.
  assert.equal(tok("'a]b', ']'"), "['a', 'b']");
  assert.equal(tok("'a^b', '^^'"), "['^']");
  assert.equal(tok("'a b', '^ '"), "[' ']");
  // The official stops at these with the error of Python's re module.
  /** @param {string} args @param {RegExp} re */
  const fails = (args, re) =>
    assert.throws(
      () => tok(args),
      (/** @type {unknown} */ e) => e instanceof XacroError && re.test(e.message),
      args,
    );
  fails("'a-b', 'z-a'", /ValueError: xacro\.tokenize\(\): bad character range in 'z-a'/);
  fails("'ab', ''", /ValueError: xacro\.tokenize\(\): no separator is given/);
  fails("'ab', '^'", /ValueError: xacro\.tokenize\(\): no separator is given/);
  fails(
    "'ab', 'a]'",
    /ValueError: xacro\.tokenize\(\): a backslash or a '\]' among the separators/,
  );
  fails("5", /TypeError: expected string or bytes-like object, got 'int'/);
});

test("includes: relative, $(find), glob, optional, missing and malformed files", () => {
  const files = {
    "/ws/robot/package.xml": "<package><name>robot</name></package>",
    "/ws/robot/urdf/main.xacro": doc(
      `<xacro:include filename="$(find parts)/urdf/*.xacro"/><xacro:include filename="sub/inc.xacro"/><xacro:include filename="nope.xacro" optional="true"/><r a="\${pa}" b="\${pb}" c="\${inc}"/>`,
    ),
    "/ws/robot/urdf/sub/inc.xacro": doc(`<xacro:property name="inc" value="\${pa}!"/>`),
    "/ws/parts/package.xml": "<package><name>parts</name></package>",
    "/ws/parts/urdf/b.xacro": doc(`<xacro:property name="pb" value="\${pa}B"/>`),
    "/ws/parts/urdf/a.xacro": doc(`<xacro:property name="pa" value="A"/>`),
  };
  const out = serializeXml(expandXacro("/ws/robot/urdf/main.xacro", memFs(files)).root);
  assert.match(out, /<r a="A" b="AB" c="A!"\/>/);
  const r = expandXacro("/ws/robot/urdf/main.xacro", memFs(files));
  assert.ok(r.messages.length === 0);
  fails(
    () => expand(`<xacro:include filename="missing.xacro"/>`),
    /No such file or directory: \/pkg\/missing\.xacro/,
  );
  fails(
    () =>
      expand(`<xacro:include filename="bad.xacro"/>`, {
        files: { "/pkg/bad.xacro": "<robot><a></robot>" },
      }),
    /XML parsing error: .*bad\.xacro:1:.*does not match/,
  );
  const warned = expandXacro(
    "/m.xacro",
    memFs({ "/m.xacro": doc(`<xacro:include filename="none/*.xacro"/>`) }),
  );
  assert.ok(warned.messages.some((m) => /matched no files/.test(m.text)));
});

test("install-layout fallback for $(find) into a package's share folder", () => {
  const fs = memFs({
    "/demo/package.xml": "<package><name>demo</name></package>",
    "/demo/description/urdf/robot.xacro": doc(
      `<xacro:include filename="$(find demo)/parts/p.xacro"/><xacro:p/>`,
    ),
    "/demo/description/parts/p.xacro": doc(`<xacro:macro name="p"><p/></xacro:macro>`),
  });
  const out = serializeXml(expandXacro("/demo/description/urdf/robot.xacro", fs).root);
  assert.match(out, /<p\/>/);
  assert.equal(fs.notes.length, 1);
  assert.match(fs.notes[0].message, /using \/demo\/description\/parts\/p\.xacro/);
});

test("xacro:element, xacro:attribute, targetNamespace, comments and text", () => {
  const out = expand(`<xacro:property name="n" value="2"/>
  <!-- documents the property, removed with it -->
  <xacro:property name="m" value="1"/>
  <!-- kept -->
  <xacro:element xacro:name="tag\${n}" a="1"><xacro:attribute name="b" value="\${str(n * 2)}"/><![CDATA[\${raw}]]></xacro:element>
  <!-- xacro:eval-comments -->
  <!-- n=\${n} -->
  <t>n is \${n}</t>`);
  assert.doesNotMatch(out, /documents the property/);
  assert.match(out, /<!-- kept -->/);
  assert.match(out, /<tag2 a="1" b="4">\n<!\[CDATA\[\$\{raw\}\]\]>/);
  assert.match(out, /<!-- n=2 -->/);
  assert.doesNotMatch(out, /eval-comments/);
  assert.match(out, /<t>n is 2<\/t>/);
  fails(() => expand(`<xacro:element a="1"/>`), /missing attribute 'xacro:name'/);
  fails(() => expand(`<xacro:element xacro:name=""/>`), /empty name/);
  fails(() => expand(`<xacro:attribute name="" value="1"/>`), /empty name/);
  // xacro takes a name and a value as the expression gives them. What
  // Python takes for false is no name, and anything else that is not text
  // stops the official xacro with an error of Python's.
  for (const name of ["${0}", "${None}", "${[]}", "${()}", "${0.0}", "${1 > 2}", "${''}"]) {
    fails(() => expand(`<a><xacro:attribute name="${name}" value="1"/></a>`), /empty name/);
    fails(() => expand(`<xacro:element xacro:name="${name}"/>`), /xacro:element: empty name/);
  }
  for (const [name, type] of [
    ["${1}", "int"],
    ["${1 > 0}", "bool"],
    ["${1.5}", "float"],
    ["${[1]}", "list"],
    ["${lambda: 1}", "function"],
  ]) {
    fails(
      () => expand(`<a><xacro:attribute name="${name}" value="1"/></a>`),
      new RegExp(
        `xacro:attribute: the name is not text but of type ${type}: the official xacro stops`,
      ),
    );
    fails(
      () => expand(`<xacro:element xacro:name="${name}"/>`),
      new RegExp(`xacro:element: the name is not text but of type ${type}`),
    );
  }
  // A value that is not text: nothing is written for what is false, and the rest is an error.
  for (const value of ["${0}", "${None}", "${[]}", "${1 > 2}", "${0.0}", ""])
    assert.match(expand(`<a><xacro:attribute name="k" value="${value}"/></a>`), /<a k=""\/>/);
  for (const value of ["${1}", "${1.5}", "${True}", "${[1, 2]}", "${math.pi}", "${lambda: 1}"])
    fails(
      () => expand(`<a><xacro:attribute name="k" value="${value}"/></a>`),
      /xacro:attribute: the value of 'k' is not text but of type \w+: the official xacro stops on it .* Make it text, as in \$\{str\(\.\.\.\)\}/,
    );
  assert.match(expand(`<a><xacro:attribute name="k" value="\${1} m"/></a>`), /<a k="1 m"\/>/);
  assert.match(expand(`<a><xacro:attribute name="k" value="\${str(1.5)}"/></a>`), /<a k="1.5"\/>/);
  const ns = expandXacro(
    "/a.xacro",
    memFs({
      "/a.xacro": `<robot xmlns:xacro="http://www.ros.org/wiki/xacro" xacro:targetNamespace="urn:x" xmlns:extra="urn:e"/>`,
    }),
  );
  assert.deepEqual(ns.root.attrs, { "xmlns:extra": "urn:e", xmlns: "urn:x" });
});

test("macro parameters, names in any script and the white space of $(eval ...)", () => {
  /** @param {string} params @param {string} [call] */
  const m = (params, call = "<xacro:m/>") =>
    expand(`<xacro:macro name="m" params="${params}"><b v="\${a}"/></xacro:macro>${call}`);
  // "a:=" with nothing behind it is no default: the parameter must be given.
  fails(() => m("a:="), /Undefined parameters \[a\] in call of macro m/);
  fails(() => m("a:= "), /Undefined parameters \[a\] in call of macro m/);
  assert.match(m("a:=", `<xacro:m a="7"/>`), /<b v="7"\/>/);
  assert.match(m("a:==1"), /<b v="=1"\/>/);
  assert.match(m("a:=1 a:=2"), /<b v="2"\/>/);
  assert.match(m(" a ", `<xacro:m a="1"/>`), /<b v="1"\/>/);
  // White space and nothing else: the official xacro stops on it with an error of Python's.
  for (const params of [" ", "   ", "&#9;", "&#10;"])
    fails(
      () => m(params),
      /xacro:macro m: params holds white space and no parameter: the official xacro stops on it \(IndexError: list index out of range\)\. Leave params out/,
    );
  assert.match(expand(`<xacro:macro name="m" params=""><b/></xacro:macro><xacro:m/>`), /<b\/>/);

  // A property, a parameter and an argument have a name in any script.
  /** @param {string} name */
  const p = (name) => expand(`<xacro:property name="${name}" value="3"/><b v="\${${name} * 2}"/>`);
  for (const name of ["gr\u00f6\u00dfe", "\u03c0", "\u540d\u524d", "x\u00b7", "_", "match"])
    assert.match(p(name), /<b v="6"\/>/, name);
  assert.match(
    expand(
      `<xacro:macro name="m" params="\u00e9"><b v="\${\u00e9}"/></xacro:macro><xacro:m \u00e9="4"/>`,
    ),
    /<b v="4"\/>/,
  );
  assert.match(
    expand(`<xacro:arg name="gr\u00f6\u00dfe" default="2"/><b v="$(arg gr\u00f6\u00dfe)"/>`),
    /<b v="2"\/>/,
  );
  // Python reads a name in NFKC, so one that it would read as another is none:
  // a full-width x, a ligature, the feminine ordinal. Nor is a keyword.
  for (const name of ["\uff58", "\ufb01", "\u00aa", "\u00b7x", "a b", " a", "a\u00a0", "None"])
    fails(
      () => expand(`<xacro:property name="${name}" value="3"/>`),
      /Property names must be valid python identifiers/,
    );
  for (const name of ["async", "await", "lambda", "True"])
    fails(
      () => expand(`<xacro:property name="${name}" value="3"/>`),
      /Property names must be valid python identifiers/,
    );

  // $(eval ...) goes to Python's eval(), which skips the spaces and the tabs
  // in front and nothing else. ${...} is stripped as str.strip() does it.
  assert.match(expand(`<b v="$(eval    1 + 1  )"/>`), /<b v="2"\/>/);
  assert.match(expand(`<b v="$(eval &#9;1 + 1&#9;)"/>`), /<b v="2"\/>/);
  assert.match(expand(`<b v="$(eval &#10;1 + 1&#10;)"/>`), /<b v="2"\/>/);
  assert.match(expand(`<b v="$(eval 1 + 1 # two)"/>`), /<b v="2"\/>/);
  fails(() => expand(`<b v="$(eval &#10; 1 + 1)"/>`), /IndentationError: unexpected indent/);
  fails(() => expand(`<b v="$(eval 1 +&#10;1)"/>`), /SyntaxError: invalid syntax/);
  fails(
    () => expand(`<b v="$(eval \u00a01 + 1)"/>`),
    /SyntaxError: invalid non-printable character U\+00A0/,
  );
  assert.match(expand(`<b v="\${\u00a0 1 + 1 \u2003}"/>`), /<b v="2"\/>/);
  assert.match(expand(`<b v="\${&#10; 1 + 1&#10;}"/>`), /<b v="2"\/>/);
  fails(() => expand(`<b v="\${1 +\u00a01}"/>`), /invalid non-printable character U\+00A0/);
});

test("serialisation follows xacro's pretty printer, conversion keeps lines and files", () => {
  const fs = memFs({
    "/a.xacro": `<?xml version="1.0"?>\n<!-- head -->\n<robot name="r" b="2" a="&quot;1&quot;">\n  <link name="l">text &amp; &lt;</link>\n  <x>  </x>\n  <y>a<z/>b</y>\n</robot>`,
  });
  const r = expandXacro("/a.xacro", fs);
  assert.equal(
    serializeXml(r.root),
    `<?xml version="1.0" ?>\n<!-- head -->\n<robot a="&quot;1&quot;" b="2" name="r">\n  <link name="l">text &amp; &lt;</link>\n  <x>  </x>\n  <y>\n    a\n    <z/>\n    b\n  </y>\n</robot>\n`,
  );
  const root = toXmlElement(r.root);
  assert.equal(root.children[0].line, 4);
  assert.equal(root.children[0].text, "text & <");
  assert.equal(root.children[0].source, "/a.xacro");
});

test("the document reader: syntax errors with positions, normalisation, entities", () => {
  assert.throws(
    () => parseDocument("<a>\n  <b>\n</a>", "f.xml"),
    (/** @type {unknown} */ e) =>
      e instanceof XmlSyntaxError && e.line === 3 && /does not match <b>/.test(e.message),
  );
  for (const [src, re] of /** @type {[string, RegExp][]} */ ([
    ["", /no root element/],
    ["<a></a><b/>", /content after the root element/],
    ["<a b=1/>", /must be quoted/],
    ["<a b/>", /has no value/],
    ['<a b="1" b="2"/>', /duplicate attribute/],
    ['<a b="<"/>', /'<' inside the value/],
    ['<a b="x/>', /unterminated value/],
    ["<a>&bogus;</a>", /unknown entity/],
    ["<a>&#xFFFFFFF;</a>", /bad character reference/],
    ["<a>&#x110000;</a>", /bad character reference &#x110000;$/],
    // What XML does not allow, as expat refuses it: written out, or referred to.
    ["<a>x\x01y</a>", /a character that XML does not allow \(U\+0001\)/],
    ['<a v="\x00"/>', /a character that XML does not allow \(U\+0000\)/],
    ["<a><!-- \x0b --></a>", /a character that XML does not allow \(U\+000B\)/],
    ["<a>\x0c</a>", /a character that XML does not allow \(U\+000C\)/],
    ["<a>\x1f</a>", /a character that XML does not allow \(U\+001F\)/],
    ["<a>\ufffe</a>", /a character that XML does not allow \(U\+FFFE\)/],
    ["<a>\uffff</a>", /a character that XML does not allow \(U\+FFFF\)/],
    ["<a>\ud83d</a>", /a character that XML does not allow \(U\+D83D\)/],
    ["<a>\ude00x</a>", /a character that XML does not allow \(U\+DE00\)/],
    ["<a>&#x1;</a>", /bad character reference &#x1;: XML does not allow that character/],
    ["<a>&#0;</a>", /bad character reference &#0;: XML does not allow/],
    ['<a v="&#xB;"/>', /bad character reference &#xB;: XML does not allow/],
    ["<a>&#xD83D;&#xDE00;</a>", /bad character reference &#xD83D;: XML does not allow/],
    ["<a>&#xFFFE;</a>", /bad character reference &#xFFFE;: XML does not allow/],
    ["<a>&#65535;</a>", /bad character reference &#65535;: XML does not allow/],
    ["<a>a & b</a>", /bare '&'/],
    ["<a><!-- x </a>", /unterminated comment/],
    ["<a><![CDATA[x</a>", /unterminated CDATA/],
    ["<a>", /is not closed/],
    ['<a x="1"y="2"/>', /expected whitespace/],
    ["<!DOCTYPE a [<!ENTITY x 'y'>]><a/>", /internal subset/],
    ["<1a/>", /expected a name/],
    ["<a></a >x", /content after/],
  ]))
    assert.throws(() => parseDocument(src), re, src);
  const el = parseDocument(
    '﻿<?xml version="1.0"?>\r\n<!DOCTYPE robot>\r\n<a v="x\ty\nz" w="&#65;&#x42;&lt;"><?pi skip?>t&gt;</a>\r\n<!-- trailing -->',
  );
  assert.deepEqual(el.attrs, { v: "x y z", w: "AB<" });
  assert.deepEqual(el.children, [
    { type: "pi", target: "pi", data: "skip" },
    { type: "text", value: "t>" },
  ]);
  assert.deepEqual(el.prolog, [{ type: "doctype", name: "robot", publicId: "", systemId: "" }]);
  assert.deepEqual(el.epilog, [{ type: "comment", value: " trailing " }]);
  const copy = cloneNode(el);
  copy.attrs.v = "changed";
  assert.equal(el.attrs.v, "x y z");
  // The line and the column of a character that XML does not allow.
  assert.throws(
    () => parseDocument("<a>\n  <b/>\n  x\x01\n</a>", "f.xml"),
    (/** @type {unknown} */ e) => e instanceof XmlSyntaxError && e.line === 3 && e.col === 4,
  );
  // Next to each of them, what XML does allow: expat takes these too.
  const edge = parseDocument(
    '<a v="&#x9;&#xA;&#xD;&#x20;&#x7F;&#x85;&#xD7FF;&#xE000;&#xFFFD;&#x10000;&#x10FFFF;">\x7f\x85\ud7ff\ue000\ufffd\ufeff\u{1f600}\u{10ffff}</a>',
  );
  assert.equal(edge.attrs.v, "\t\n\r \x7f\x85\ud7ff\ue000\ufffd\u{10000}\u{10ffff}");
  assert.deepEqual(edge.children, [
    { type: "text", value: "\x7f\x85\ud7ff\ue000\ufffd\ufeff\u{1f600}\u{10ffff}" },
  ]);
});

test("looksLikeXacro tells plain URDF from xacro", () => {
  assert.equal(looksLikeXacro('<robot name="r"><link name="a"/></robot>'), false);
  assert.equal(looksLikeXacro('<robot xmlns:xacro="http://www.ros.org/wiki/xacro"/>'), true);
  assert.equal(looksLikeXacro('<robot><link name="${n}"/></robot>'), true);
  assert.equal(looksLikeXacro("<robot><xacro:if value='1'/></robot>"), true);
});

test("a missing entry file and a malformed entry file are reported", () => {
  fails(() => expandXacro("/nope.xacro", memFs({})), /No such file or directory: \/nope\.xacro/);
  fails(
    () => expandXacro("/bad.xacro", memFs({ "/bad.xacro": "<robot>" })),
    /bad\.xacro:1: XML parsing error/,
  );
});

test("xacro.load_yaml reads from the browser's file system, through $(find)", async () => {
  const { VirtualFs } = await import("../src/core/vfs.js");
  const fs = new VirtualFs();
  fs.addText("/arm_description/package.xml", "<package><name>arm_description</name></package>");
  fs.addText("/arm_description/config/limits.yaml", "elbow: {upper: !degrees 180, effort: 28.0}\n");
  fs.addText(
    "/arm_description/urdf/arm.urdf.xacro",
    doc(`<xacro:property name="l" value="\${xacro.load_yaml('$(find arm_description)/config/limits.yaml')}"/>
  <limit upper="\${l.elbow.upper}" effort="\${l.elbow.effort}"/>`),
  );
  fs.setPackage("arm_description", "/arm_description");
  const r = expandXacro("/arm_description/urdf/arm.urdf.xacro", fs);
  assert.match(serializeXml(r.root), /<limit effort="28.0" upper="3.141592653589793"\/>/);
  assert.ok(r.files.includes("/arm_description/config/limits.yaml"));
});
