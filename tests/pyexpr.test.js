// The safe expression evaluator: Python semantics for what xacro files
// use, and rejection of everything outside the grammar.

import { test } from "node:test";
import assert from "node:assert/strict";
import { py } from "./helpers.js";
import { parseExpression, tokenize } from "../src/core/xacro/pyexpr.js";
import {
  PyDict,
  PyError,
  PyTuple,
  binary,
  fixedHalfEven,
  floatRepr,
  formatFloat,
  pyCompare,
  pyEq,
  pyRepr,
  strRepr,
  truthy,
  typeName,
  unary,
} from "../src/core/xacro/pyvalue.js";

test("float repr matches Python's shortest round-trip format", () => {
  const cases = /** @type {[number, string][]} */ ([
    [0.1, "0.1"],
    [2, "2.0"],
    [1 / 3, "0.3333333333333333"],
    [0.1 + 0.2, "0.30000000000000004"],
    [1e16, "1e+16"],
    [1e15, "1000000000000000.0"],
    [1e-5, "1e-05"],
    [1.5e-7, "1.5e-07"],
    [0.0001, "0.0001"],
    [-0.0, "-0.0"],
    [0, "0.0"],
    [123456789.123, "123456789.123"],
    [1.2345678901234568e17, "1.2345678901234568e+17"],
    [-2.5e-300, "-2.5e-300"],
    [Infinity, "inf"],
    [-Infinity, "-inf"],
    [NaN, "nan"],
  ]);
  for (const [x, s] of cases) assert.equal(floatRepr(x), s, String(x));
});

test("numbers: int/float distinction and Python division, modulo and power", () => {
  assert.equal(py("6/3"), "2.0");
  assert.equal(py("2*3"), "6");
  assert.equal(py("7//2"), "3");
  assert.equal(py("-7//2"), "-4");
  assert.equal(py("-7%3"), "2");
  assert.equal(py("7%-3"), "-2");
  assert.equal(py("7.5%-2"), "-0.5");
  assert.equal(py("-7.5//2"), "-4.0");
  assert.equal(py("2**10"), "1024");
  assert.equal(py("2**-1"), "0.5");
  assert.equal(py("-2**2"), "-4");
  assert.equal(py("2**3**2"), "512");
  assert.equal(py("2**100"), "1267650600228229401496703205376");
  assert.equal(py("True + 1"), "2");
  assert.equal(py("0x1f + 0o7 + 0b11"), "41");
  assert.equal(py("1_000 * 2"), "2000");
  assert.equal(py("5."), "5.0");
  assert.equal(py(".5"), "0.5");
  assert.equal(py("1e3"), "1000.0");
  assert.equal(py("~5"), "-6");
  assert.equal(py("+3"), "3");
  assert.equal(py("6 | 1, 6 & 3, 6 ^ 3, 1 << 4, 256 >> 2"), "(7, 2, 5, 16, 64)");
  assert.throws(() => py("1/0"), /ZeroDivisionError/);
  assert.throws(() => py("1//0"), /ZeroDivisionError/);
  assert.throws(() => py("1.0%0"), /ZeroDivisionError/);
  assert.throws(() => py("0**-1"), /ZeroDivisionError/);
  assert.throws(() => py("0.0**-1"), /ZeroDivisionError/);
  assert.throws(() => py("(-8)**0.5"), /ValueError/);
  assert.throws(() => py("10.0**400"), /OverflowError/);
  assert.throws(() => py("1 << -1"), /ValueError/);
  assert.throws(() => py("1 >> -1"), /ValueError/);
  assert.throws(() => py("~1.5"), /TypeError/);
  assert.throws(() => py("-'a'"), /TypeError/);
  assert.throws(() => py("'a' - 'b'"), /unsupported operand type\(s\) for -: 'str' and 'str'/);
  assert.throws(() => py("1.5 << 1"), /unsupported operand/);
});

test("strings, containers and comparisons behave like Python", () => {
  assert.equal(py("'a' + 'b'"), "ab");
  assert.equal(py("'ab' * 2"), "abab");
  assert.equal(py("2 * [1]"), "[1, 1]");
  assert.equal(py("(1,) * 2"), "(1, 1)");
  assert.equal(py("'robot'[1:3]"), "ob");
  assert.equal(py("'robot'[::-1]"), "tobor");
  assert.equal(py("[1, 2, 3, 4][1:]"), "[2, 3, 4]");
  assert.equal(py("(1, 2, 3)[-2:]"), "(2, 3)");
  assert.equal(py("'%.3f' % 1.23456"), "1.235");
  assert.equal(py("'%s-%d-%i-%r-%%' % ('a', 2.9, 3, 'q')"), "a-2-3-'q'-%");
  assert.equal(py("'%e' % 12345.678"), "1.234568e+04");
  assert.equal(py("'%g|%g|%g' % (0.0001, 1234567.0, 0.5)"), "0.0001|1.23457e+06|0.5");
  assert.throws(() => py("'%s %s' % ('a',)"), /not enough arguments/);
  assert.throws(() => py("'%s' % ('a', 'b')"), /not all arguments/);
  assert.throws(() => py("'%d' % 'x'"), /real number is required/);
  assert.equal(py("'{}_{}'.format('a', 2)"), "a_2");
  assert.equal(py("'{0}{1}{0}'.format('x', 'y')"), "xyx");
  assert.equal(py("'{n}'.format(n=3)"), "3");
  assert.equal(
    py("'{:.2f}|{:d}|{:g}|{:.1%}|{{}}'.format(2.675, 7, 0.5, 0.25)"),
    "2.67|7|0.5|25.0%|{}",
  );
  assert.equal(py("'{:x}|{:>6}|{!r}'.format(255, 'a', 'b')"), "ff|     a|'b'");
  assert.throws(() => py("'{:d}'.format(1.5)"), /Unknown format code/);
  assert.throws(() => py("'{}{}'.format(1)"), /out of range/);
  assert.equal(
    py("' a b '.strip() + '|' + 'xxa'.lstrip('x') + '|' + 'axx'.rstrip('x')"),
    "a b|a|a",
  );
  assert.equal(py("'a,b,,c'.split(',')"), "['a', 'b', '', 'c']");
  assert.equal(py("'a b c'.split(None, 1)"), "['a', 'b c']");
  assert.equal(py("'a,b,c'.split(',', 1)"), "['a', 'b,c']");
  assert.throws(() => py("'a'.split('')"), /empty separator/);
  assert.equal(py("'-'.join(['a', 'b'])"), "a-b");
  assert.equal(py("'aXbX'.replace('X', '_')"), "a_b_");
  assert.equal(py("'abc'.upper() + 'ABC'.lower()"), "ABCabc");
  assert.equal(py("('ab'.find('b'), 'abab'.count('ab'), 'ab'.endswith('b'))"), "(1, 2, True)");
  assert.throws(() => py("'a'.nosuch"), /has no attribute 'nosuch'/);
  assert.throws(() => py("'a'.startswith(1)"), /must be str/);
  assert.equal(py("[1, 'a', 2.0, None, True]"), "[1, 'a', 2.0, None, True]");
  assert.equal(py('["it\'s"]'), `["it's"]`);
  assert.equal(py("('a\\nb',)"), "('a\\nb',)");
  assert.equal(py("dict(a=1, b='x')"), "{'a': 1, 'b': 'x'}");
  assert.equal(py("{'k': 1, 2: (3,)}"), "{'k': 1, 2: (3,)}");
  assert.equal(py("dict([('a', 1)])['a']"), "1");
  assert.equal(py("dict(dict(a=1), b=2)"), "{'a': 1, 'b': 2}");
  assert.equal(py("dict(a=1).get('a'), dict(a=1).get('z')"), "(1, None)");
  assert.equal(py("list(dict(a=1, b=2).keys()) + list(dict(a=1).values())"), "['a', 'b', 1]");
  // keys(), values() and items() are views, as in Python 3: list() makes a list of one.
  assert.equal(py("dict(a=1).items()"), "dict_items([('a', 1)])");
  assert.equal(py("dict(a=1).keys(), dict(a=1).values()"), "(dict_keys(['a']), dict_values([1]))");
  assert.equal(py("[1, 2].index(2), [1, 1].count(1)"), "(1, 2)");
  assert.throws(() => py("[1].index(5)"), /is not in list/);
  assert.throws(() => py("dict(a=1)['b']"), /KeyError/);
  assert.throws(() => py("[1][3]"), /IndexError/);
  assert.throws(() => py("[1]['a']"), /indices must be integers/);
  assert.throws(() => py("5[0]"), /not subscriptable/);
  assert.throws(() => py("5[0:1]"), /not subscriptable/);
  assert.throws(() => py("[1][::0]"), /step cannot be zero/);
  assert.throws(() => py("dict([1])"), /TypeError|ValueError/);
  assert.throws(
    () => py("dict([(1, 2, 3)])"),
    /ValueError: dictionary update sequence element #0 has length 3; 2 is required/,
  );
  assert.throws(() => py("dict(1, 2)"), /at most 1/);
  assert.throws(() => py("{[1]: 2}"), /unhashable/);
  assert.equal(
    py("1 < 2 < 3, 1 < 3 < 2, 1 == 1.0, 'a' < 'b', [1, 2] < [1, 3], (1,) < (1, 2)"),
    "(True, False, True, True, True, True)",
  );
  assert.equal(
    py("2 >= 2, 3 > 2, 2 <= 1, 1 != 2, [1] == [1], (1, 2) == (1, 2), dict(a=1) == dict(a=1)"),
    "(True, True, False, True, True, True, True)",
  );
  assert.equal(
    py("'b' in 'abc', 2 in [1, 2], 'a' in dict(a=1), 3 not in (1, 2), None is None, 1 is not None"),
    "(True, True, True, True, True, True)",
  );
  assert.equal(py("float('nan') < 1, float('nan') > 1"), "(False, False)");
  assert.throws(() => py("1 < 'a'"), /'<' not supported between instances of 'int' and 'str'/);
  assert.throws(() => py("1 in 'a'"), /requires string/);
  assert.throws(() => py("1 in 5"), /not iterable/);
});

test("logic returns operands, conditional expressions and truthiness", () => {
  assert.equal(py("0 and 5"), "0");
  assert.equal(py("0 or 5"), "5");
  assert.equal(py("3 and 4"), "4");
  assert.equal(py("'' or 'x'"), "x");
  assert.equal(py("not []"), "True");
  assert.equal(py("1 if 0 else 2 if 1 else 3"), "2");
  assert.equal(py("x if c else y", { x: 1n, y: 2n, c: false }), "2");
  for (const [v, t] of /** @type {[any, boolean][]} */ ([
    [0n, false],
    [0, false],
    ["", false],
    [[], false],
    [new PyTuple([]), false],
    [new PyDict(), false],
    [null, false],
    [1n, true],
    ["0", true],
    [[0n], true],
  ]))
    assert.equal(truthy(v), t);
});

test("builtins and math functions exposed by xacro", () => {
  assert.equal(
    py(
      "int(2.7), int(-2.7), int('42'), int(' -7 '), int('ff', 16), int('0b101', 2), int(True), int()",
    ),
    "(2, -2, 42, -7, 255, 5, 1, 0)",
  );
  assert.throws(() => py("int('1.5')"), /invalid literal/);
  assert.throws(() => py("int(float('inf'))"), /OverflowError/);
  assert.throws(() => py("int(float('nan'))"), /ValueError/);
  assert.throws(() => py("int(1.5, 10)"), /explicit base/);
  assert.equal(
    py("float('3'), float(2), float(' 1e-3 '), float('-inf'), float()"),
    "(3.0, 2.0, 0.001, -inf, 0.0)",
  );
  assert.throws(() => py("float('abc')"), /could not convert/);
  assert.equal(py("str(1.5) + str(7) + str() + str(None)"), "1.57None");
  assert.equal(py("bool('False'), bool(0), bool()"), "(True, False, False)");
  assert.equal(
    py("round(2.5), round(3.5), round(-2.5), round(0.5), round(1.4999)"),
    "(2, 4, -2, 0, 1)",
  );
  assert.equal(
    py("round(2.675, 2), round(0.125, 2), round(0.375, 2), round(1.0, 0)"),
    "(2.67, 0.12, 0.38, 1.0)",
  );
  assert.equal(
    py("round(7, 2), round(1250, -2), round(1350, -2), round(-1250, -2), round(1234.5, -2)"),
    "(7, 1200, 1400, -1200, 1200.0)",
  );
  assert.equal(py("round(True)"), "1");
  assert.throws(() => py("round('a')"), /__round__/);
  assert.equal(py("max(1, 2.5), min([3, 1, 2]), max('ab'), min(2, 1, 3)"), "(2.5, 1, 'b', 1)");
  assert.throws(() => py("max([])"), /empty/);
  assert.equal(py("len('héllo'), len([1, 2]), len(dict(a=1)), len((1,))"), "(5, 2, 1, 1)");
  assert.equal(py("list('ab'), list(), list((1, 2))"), "(['a', 'b'], [], [1, 2])");
  assert.equal(py("list(map(float, ['1', '2.5']))"), "[1.0, 2.5]");
  assert.equal(py("map(max, [1, 5], [4, 2])"), "[4, 5]");
  assert.throws(() => py("map(float)"), /at least two/);
  assert.equal(py("python.abs(-2), python.abs(-2.5), python.abs(True)"), "(2, 2.5, 1)");
  assert.throws(() => py("python.abs('a')"), /bad operand/);
  assert.equal(py("python.sum([1, 2.5]), python.sum([[1], [2]], [])"), "(3.5, [1, 2])");
  assert.equal(
    py("python.all([1, 0]), python.any([0, 1]), python.sorted([3, 1, 2])"),
    "(False, True, [1, 2, 3])",
  );
  assert.equal(
    py(
      "python.range(3), python.range(1, 6, 2), list(python.range(3, 0, -1)), len(python.range(4))",
    ),
    "(range(0, 3), range(1, 6, 2), [3, 2, 1], 4)",
  );
  assert.throws(() => py("python.range()"), /TypeError: range expected at least 1 argument, got 0/);
  assert.throws(() => py("python.range(1, 2, 3, 4)"), /TypeError: range expected at most 3/);
  assert.throws(() => py("python.range(1, 2, 0)"), /must not be zero/);
  assert.equal(py("list(python.zip([1, 2], 'ab')), python.zip()"), "([(1, 'a'), (2, 'b')], [])");
  assert.equal(
    py("python.enumerate('ab', 1), python.reversed([1, 2]), python.tuple([1]), python.tuple()"),
    "([(1, 'a'), (2, 'b')], [2, 1], (1,), ())",
  );
  assert.equal(
    py("python.ord('a'), python.repr('a'), python.divmod(7, -2), python.divmod(7.5, 2)"),
    "(97, \"'a'\", (-4, -1), (3.0, 1.5))",
  );
  assert.throws(() => py("python.ord('ab')"), /character/);
  assert.equal(
    py("pi, math.pi, e, tau"),
    "(3.141592653589793, 3.141592653589793, 2.718281828459045, 6.283185307179586)",
  );
  assert.equal(
    py("radians(90), degrees(pi), math.radians(180)"),
    "(1.5707963267948966, 180.0, 3.141592653589793)",
  );
  assert.equal(
    py("sqrt(2), floor(2.5), ceil(-2.5), trunc(-2.7), floor(3)"),
    "(1.4142135623730951, 2, -2, -2, 3)",
  );
  assert.equal(
    py("atan2(1, 1), hypot(3, 4), pow(2, 3), fabs(-3), fmod(-7, 3), copysign(3, -0.0)"),
    "(0.7853981633974483, 5.0, 8.0, 3.0, -1.0, -3.0)",
  );
  assert.equal(
    py("log(e), log10(1000), log(8, 2), log2(8), exp(0), cos(0), asin(1)"),
    "(1.0, 3.0, 3.0, 3.0, 1.0, 1.0, 1.5707963267948966)",
  );
  assert.equal(
    py("isclose(0.1 + 0.2, 0.3), isclose(1, 1.1, rel_tol=0.2), isclose(1, 1.1, abs_tol=0.01)"),
    "(True, True, False)",
  );
  assert.equal(
    py("factorial(5), gcd(12, 18), gcd(-4, 6), isnan(nan), isinf(inf), isfinite(1.0)"),
    "(120, 6, 2, True, True, True)",
  );
  assert.throws(() => py("sqrt(-1)"), /math domain error/);
  assert.throws(() => py("log(0)"), /math domain error/);
  assert.throws(() => py("pow(-8, 0.5)"), /math domain error/);
  assert.throws(() => py("fmod(1, 0)"), /math domain error/);
  assert.throws(() => py("factorial(-1)"), /negative/);
  assert.throws(() => py("sqrt('a')"), /must be a real number/);
  assert.throws(() => py("factorial(1.5)"), /must be an integer/);
  assert.throws(() => py("sin(1, 2)"), /takes 1 argument/);
  assert.throws(() => py("sin(x=1)"), /no keyword arguments/);
  // math, python and xacro are namespaces of xacro: a name they lack is a NameError.
  assert.throws(() => py("math.nosuch"), /NameError: name 'nosuch' is not defined \(in math\)/);
  assert.throws(() => py("python.eval"), /NameError: name 'eval' is not defined \(in python\)/);
  assert.throws(() => py("nosuch"), /NameError: name 'nosuch' is not defined/);
  assert.throws(() => py("1()"), /'int' object is not callable/);
});

test("anything outside the grammar is rejected, never executed", () => {
  const rejected = [
    ["x for x in [1]", /for loops outside a comprehension/],
    ["[x async for x in [1]]", /async/],
    ["{x for x in [1]}", /set literals and set comprehensions/],
    ["[x, y for x in [1]]", /for loops outside a comprehension/],
    ["{1: 2, 3: 4 for x in [1]}", /for loops outside a comprehension/],
    ["sum(x for x in [1], 2)", /generator expression must be in parentheses/],
    ["sum(1, x for x in [1])", /generator expression must be in parentheses/],
    ["[x for x 1]", /expected 'in'/],
    ["[x for x [1]]", /a comprehension that assigns to an item or an attribute is not supported/],
    ["[0 for x[0] in [1]]", /a comprehension that assigns to an item or an attribute/],
    ["[0 for (a, b.c) in [1]]", /its 'for' can only name variables/],
    ["[a for *a, b in [[1, 2]]]", /starred items are not supported/],
    ["[a for (b, *a) in [[1, 2]]]", /starred items are not supported/],
    [
      "lambda x, /: x",
      /positional-only parameters \(a '\/' among those of a lambda\) are not supported/,
    ],
    ["lambda /: 1", /positional-only parameters/],
    ["[x for 1 in [1]]", /unexpected '1'/],
    ["lambda *a: a", /starred parameters/],
    ["lambda **k: k", /starred parameters/],
    ["lambda a=1, b: a", /non-default argument follows default/],
    ["lambda a, a: a", /duplicate argument 'a'/],
    ["lambda a b: a", /unexpected 'b'/],
    ["[__x for __x in [1]]", /invalid name/],
    ["(lambda __q: 1)(1)", /invalid name/],
    ["(y := 1)", /assignment expressions/],
    ["__import__('os')", /invalid name/],
    ["().__class__", /invalid name/],
    // A name with one underscore is only a name that a str does not have.
    ["'a'._private", /AttributeError: 'str' object has no attribute '_private'/],
    ["f'{1}'", /f-strings/],
    ["b'x'", /bytes/],
    ["1j", /complex/],
    ["...", /'\.\.\.'/],
    ["'''x'''", /triple-quoted/],
    ["import os", /'import' is not supported/],
    ["yield 1", /yield/],
    ["await x", /await/],
    ["x = 1", /assignment/],
    ["a; b", /statements/],
    ["a @ b", /@ operator/],
    ["f(*a)", /starred/],
    ["f(**a)", /starred/],
    ["{**a}", /dict unpacking/],
    ["{1, 2}", /set literals/],
    ["'unterminated", /unterminated string/],
    ["007", /leading zeros/],
    ["1abc", /invalid number/],
    ["1 +", /unexpected end/],
    ["", /empty expression/],
    ["f(a=1, 2)", /positional argument follows keyword/],
    ["a[]", /empty subscript/],
    ["a[1:2:3:4]", /unexpected/],
    ["a.1", /unexpected/],
    ["1 if 2", /expected 'else'/],
    ["$x", /unexpected character/],
    ["rb'x'", /bytes/],
    ["xu'a'", /unexpected/],
    ["'\\N{DASH}'", /\\N/],
    ["def", /'def' is not supported/],
    ["(1, 2", /unexpected end/],
  ];
  for (const [src, re] of /** @type {[string, RegExp][]} */ (rejected)) {
    assert.throws(
      () => py(src),
      (/** @type {unknown} */ e) => e instanceof PyError && re.test(e.message),
      src,
    );
  }
});

test("white space, lines and comments are read as Python's tokenizer reads them", () => {
  // One line, which brackets and a backslash at its end carry over more.
  assert.equal(py("(1 +\n 1)"), "2");
  assert.equal(py("[1,\n\n 2]"), "[1, 2]");
  assert.equal(py("1 + \\\n   1"), "2");
  assert.equal(py("'a' \\\n 'b'"), "ab");
  assert.equal(py("'a\\\nb'"), "ab");
  assert.throws(() => py("1 +\n1"), /SyntaxError/);
  assert.throws(() => py("1\n+ 1"), /SyntaxError: invalid syntax/);
  assert.throws(() => py("1 + \\ \n1"), /unexpected character after line continuation/);
  assert.throws(() => py("1 \\"), /unexpected EOF/);
  // A comment runs to the end of its line, and a line of nothing else is no line.
  assert.equal(py("1 + 1 # two"), "2");
  assert.equal(py("# what it is\n1 + 1\n# and what it was"), "2");
  assert.equal(py("[1, # one\n 2]"), "[1, 2]");
  assert.equal(py("'#' # not a comment in a string"), "#");
  assert.throws(() => py("1 # one\n+ 1"), /SyntaxError: invalid syntax/);
  // After a first line that is a comment the expression may not be indented.
  assert.throws(() => py("# c\n 1"), /IndentationError: unexpected indent/);
  assert.throws(() => py("# c\n\\\n 1"), /IndentationError: unexpected indent/);
  assert.equal(py("# c\n\\\n1"), "1");
  // An indented line after the expression's own: Python's parser meets the
  // end of the first line before the indent, so an expression that is not
  // complete there is a SyntaxError, and a complete one an IndentationError.
  assert.throws(() => py("1\n 2"), /IndentationError: unexpected indent/);
  assert.throws(() => py("1,\n 2"), /IndentationError: unexpected indent/);
  assert.throws(() => py("[1,\n 2]\n 3"), /IndentationError: unexpected indent/);
  assert.throws(() => py("1\n \\\n2"), /IndentationError: unexpected indent/);
  assert.throws(() => py("1 +\n 2"), /SyntaxError: /);
  assert.throws(() => py("not\n 1"), /SyntaxError: /);
  assert.throws(() => py("1 if\n 1 else 2"), /SyntaxError: /);
  assert.throws(() => py("1 +\n \\\n2"), /SyntaxError: /);
  // What stands on the indented line is not read: its own errors are not reported.
  assert.throws(() => py("1\n 'a"), /IndentationError: unexpected indent/);
  assert.throws(() => py("1\n $"), /IndentationError: unexpected indent/);
  // \r\n and \r end a line as \n does, in a string too.
  assert.equal(py("(1 +\r\n 1)"), "2");
  assert.equal(py("1 + \\\r\n1"), "2");
  assert.throws(() => py("'a\rb'"), /unterminated string literal/);
  // White space is a space, a tab or a form feed. xacro strips the two ends
  // of an expression with str.strip(), which knows more of it.
  assert.equal(py("1\t+\f1"), "2");
  assert.equal(py("\u00a0\u2003 1 + 1 \u2028\u0085"), "2");
  assert.throws(() => py("1 +\u00a01"), /SyntaxError: invalid non-printable character U\+00A0/);
  assert.throws(() => py("1 +\u20031"), /invalid non-printable character U\+2003/);
  assert.throws(() => py("1 +\u20281"), /invalid non-printable character U\+2028/);
  // A byte order mark is no white space to Python, at the ends either.
  assert.throws(() => py("\ufeff1 + 1"), /invalid non-printable character U\+FEFF/);
  assert.throws(() => py("1 \u00d7 2"), /SyntaxError: invalid character '\u00d7' \(U\+00D7\)/);
});

test("names are Python's identifiers, in any script and read in NFKC", () => {
  assert.equal(py("(lambda gr\u00f6\u00dfe: gr\u00f6\u00dfe + 1)(2)"), "3");
  assert.equal(py("[\u540d\u524d * 2 for \u540d\u524d in [1, 2]]"), "[2, 4]");
  assert.equal(py("\u03c0 * 2", { "\u03c0": 3n }), "6");
  // Two spellings of one name: the full-width x is x, the ligature is "fi".
  assert.equal(py("(lambda \uff58: x)(7)"), "7");
  assert.equal(py("python.dict(\ufb01=1) == python.dict(fi=1)"), "True");
  assert.equal(py("(lambda a\u0301: \u00e1)(1)"), "1");
  // A middle dot or a digit of another script may follow a letter, not start a name.
  assert.equal(py("(lambda a\u00b7b, x\u0661: a\u00b7b + x\u0661)(1, 2)"), "3");
  assert.throws(() => py("(lambda \u00b7a: 1)(1)"), /SyntaxError: invalid character '\u00b7'/);
  assert.throws(() => py("\u0661x"), /SyntaxError: invalid character '\u0661'/);
  assert.throws(() => py("\u00bd"), /SyntaxError: invalid character '\u00bd' \(U\+00BD\)/);
  assert.throws(() => py("1 + \u{1f600}"), /invalid character '\u{1f600}' \(U\+1F600\)/u);
  assert.throws(() => py("\u00e9"), /NameError: name '\u00e9' is not defined/);
  assert.throws(() => py("'x'.\u00fcpper()"), /AttributeError/);
  // The underscores of another script are underscores once read: still refused.
  assert.throws(() => py("''._\uff3fclass__"), /invalid name/);
  // A keyword in another spelling is no keyword to Python's parser, and what
  // it makes of the name changed with 3.13: refused.
  assert.throws(() => py("\uff34rue"), /the keyword 'True' in another spelling is not supported/);
});

test("tokenizer and parser details", () => {
  assert.deepEqual(
    tokenize("a.b(1, 'x')").map((t) => t.v),
    ["a", ".", "b", "(", "1", ",", "'x'", ")", ""],
  );
  assert.equal(py("'a' 'b' \"c\""), "abc");
  assert.equal(py("r'a\\nb'"), "a\\nb");
  assert.equal(py("u'x' + R'y'"), "xy");
  assert.equal(py("'\\x41\\u0042\\101\\t|\\q'"), "ABA\t|\\q");
  assert.equal(py("()"), "()");
  assert.equal(py("[1, 2,]"), "[1, 2]");
  assert.equal(py("1, 2,"), "(1, 2)");
  assert.equal(py("(1, 2,)"), "(1, 2)");
  assert.equal(py("{}"), "{}");
  assert.equal(py("[1, 2][-1:][0]"), "2");
  assert.equal(py("not 1 == 2"), "True");
  assert.equal(py("1 + 2 * 3 - 4 / 2"), "5.0");
  assert.equal(parseExpression("a if b else c").k, "if");
});

test("value helpers", () => {
  assert.equal(strRepr("it's"), `"it's"`);
  assert.equal(strRepr(`a'b"c`), `'a\\'b"c'`);
  assert.equal(strRepr("\u0001\r\\"), "'\\x01\\r\\\\'");
  assert.equal(pyRepr(new PyTuple(["a"])), "('a',)");
  assert.equal(typeName(new PyDict()), "dict");
  assert.equal(pyEq(1n, 1.0), true);
  assert.equal(pyEq(true, 1n), true);
  assert.equal(pyEq("1", 1n), false);
  assert.equal(pyEq(null, null), true);
  assert.equal(pyEq([1n], new PyTuple([1n])), false);
  assert.equal(pyCompare(2n, 10n, "<"), -1);
  assert.equal(pyCompare(true, 0.5, "<"), 1);
  assert.equal(fixedHalfEven(0.125, 2), "0.12");
  assert.equal(fixedHalfEven(-0.001, 2), "-0.00");
  assert.equal(fixedHalfEven(9.995, 2), "9.99");
  assert.equal(fixedHalfEven(9.9951, 2), "10.00");
  assert.equal(fixedHalfEven(Infinity, 2), "inf");
  assert.equal(formatFloat(0, 3, "g"), "0");
  assert.equal(binary("+", new PyTuple([1n]), new PyTuple([2n])) instanceof PyTuple, true);
  assert.equal(unary("-", true), -1n);
  assert.equal(unary("-", 1.5), -1.5);
});

test("comprehensions: lists, dicts, generators, filters, nesting and unpacking", () => {
  const cases = /** @type {[string, string][]} */ ([
    ["[x * 2 for x in [1, 2, 3]]", "[2, 4, 6]"],
    ["[x for x in range(6) if x % 2 if x > 1]", "[3, 5]"],
    ["[(x, y) for x in [1, 2] for y in 'ab']", "[(1, 'a'), (1, 'b'), (2, 'a'), (2, 'b')]"],
    ["[y for x in [[1, 2], [3]] for y in x]", "[1, 2, 3]"],
    ["[a + b for a, b in [(1, 2), (3, 4)]]", "[3, 7]"],
    ["[a + b + c for a, (b, c) in [(1, (2, 3))]]", "[6]"],
    ["[a + b for (a, b) in [[1, 2]]]", "[3]"],
    ["[a + b for [a, b] in [[1, 2]]]", "[3]"],
    ["[a for a, in [(1,), (2,)]]", "[1, 2]"],
    ["[k + v for k, v in dict(a='x').items()]", "['ax']"],
    ["[c for c in 'ab']", "['a', 'b']"],
    ["[[j for j in range(i)] for i in range(3)]", "[[], [0], [0, 1]]"],
    ["{k: v * 2 for k, v in [('a', 1), ('b', 2)]}", "{'a': 2, 'b': 4}"],
    ["{x: x for x in [1, 1, 2]}", "{1: 1, 2: 2}"],
    ["(x for x in [1, 2])", "[1, 2]"],
    ["list(x + 1 for x in (1, 2))", "[2, 3]"],
    ["' '.join(str(x) for x in [1, 2.5])", "1 2.5"],
    ["max(x * x for x in [-3, 2])", "9"],
    ["[x if x else None for x in [0, 1]]", "[None, 1]"],
    // The first iterable is evaluated outside the comprehension, the rest inside.
    ["[x for x in [[1, 2]] for x in x]", "[1, 2]"],
    ["[x for x in []]", "[]"],
  ]);
  for (const [src, want] of cases) assert.equal(py(src), want, src);
  // Names of the enclosing scope are visible; the loop names do not leak.
  assert.equal(py("[x * k for x in xs]", { k: 3n, xs: [1n, 2n] }), "[3, 6]");
  assert.throws(() => py("[x for x in [1]] + [x]"), /name 'x' is not defined/);
  assert.throws(() => py("[a for a, b in [1]]"), /cannot unpack non-iterable int object/);
  assert.throws(
    () => py("[a for a, b in [(1,)]]"),
    /not enough values to unpack \(expected 2, got 1\)/,
  );
  assert.throws(() => py("[a for a, b in ['abc']]"), /too many values to unpack \(expected 2\)/);
  assert.throws(() => py("[x for x in 5]"), /'int' object is not iterable/);
});

test("lambda: arguments, defaults, closures, and as a key", () => {
  const cases = /** @type {[string, string][]} */ ([
    ["(lambda: 1)()", "1"],
    ["(lambda a: a * 2)(4)", "8"],
    ["(lambda a, b=2, c=3: a + b + c)(1)", "6"],
    ["(lambda a, b=2, c=3: a + b + c)(1, c=10)", "13"],
    ["(lambda a, b: a - b)(b=1, a=5)", "4"],
    ["(lambda a,: a)(1)", "1"],
    ["(lambda f: f(f(3)))(lambda q: q + 1)", "5"],
    ["(lambda a: lambda b: a + b)(1)(2)", "3"],
    ["[f(1) for f in [lambda q, n=n: q * n for n in [2, 3]]]", "[2, 3]"],
    ["sorted([3, 1, 2], key=lambda q: -q)", "[3, 2, 1]"],
    ["sorted(['bb', 'a', 'ccc'], key=len, reverse=True)", "['ccc', 'bb', 'a']"],
    // Sorting is stable in both directions, as in Python.
    [
      "sorted([(1, 'a'), (0, 'b'), (1, 'c')], key=lambda p: p[0])",
      "[(0, 'b'), (1, 'a'), (1, 'c')]",
    ],
    [
      "sorted([(1, 'a'), (0, 'b'), (1, 'c')], key=lambda p: p[0], reverse=True)",
      "[(1, 'a'), (1, 'c'), (0, 'b')]",
    ],
    ["sorted([2, 3, 1], reverse=1)", "[3, 2, 1]"],
    ["max([(1, 'a'), (3, 'b'), (2, 'c')], key=lambda p: p[0])", "(3, 'b')"],
    ["min('bb', 'a', 'ccc', key=len)", "a"],
    ["max([1, -5, 3], key=python.abs)", "-5"],
    ["list(map(lambda a, b: a + b, [1, 2], [10, 20]))", "[11, 22]"],
    ["(lambda q: 'big' if q > 2 else 'small')(1)", "small"],
  ]);
  for (const [src, want] of cases) assert.equal(py(src), want, src);
  assert.equal(py("(lambda q: q * k)(2)", { k: 5n }), "10");
  // A default is evaluated once, where the lambda is written.
  assert.equal(py("(lambda a=k: a)()", { k: 5n }), "5");
  const errors = /** @type {[string, RegExp][]} */ ([
    ["(lambda a: a)()", /<lambda>\(\) missing 1 required positional argument: 'a'/],
    ["(lambda a, b: a)()", /missing 2 required positional arguments: 'a' and 'b'/],
    ["(lambda a: a)(1, 2)", /takes 1 positional argument but 2 were given/],
    ["(lambda a, b: a)(1, 2, 3)", /takes 2 positional arguments but 3 were given/],
    ["(lambda: 1)(1)", /takes 0 positional arguments but 1 was given/],
    ["(lambda a: a)(b=1)", /unexpected keyword argument 'b'/],
    ["(lambda a: a)(1, a=2)", /multiple values for argument 'a'/],
    ["sorted([1], cmp=1)", /'cmp' is an invalid keyword argument for sort\(\)/],
    ["sorted([1], [2])", /sorted expected 1 argument, got 2/],
    ["max([1], nosuch=0)", /unexpected keyword argument 'nosuch'/],
    [
      "max(1, 2, default=0)",
      /Cannot specify a default for max\(\) with multiple positional arguments/,
    ],
    ["sorted([1, 'a'])", /'<' not supported between instances/],
    // Where a sort puts what has no order depends on the pairs it compares,
    // which differ from one version of Python to the next.
    ["sorted([3.0, nan, 1.0])", /ValueError: sorting values that have no order among them/],
    ["sorted([1, 2], key=lambda v: nan)", /sorting values that have no order among them/],
    ["sorted([(1, nan), (1, 2.0)])", /sorting values that have no order among them/],
    ["(lambda a: a.sort())([2.0, nan, 1.0])", /sorting values that have no order among them/],
    ["sorted([python.set([1]), python.set([2])])", /sorting values that have no order among them/],
    ["sorted([1, 2], key=3)", /'int' object is not callable/],
  ]);
  for (const [src, re] of errors) assert.throws(() => py(src), re, src);
});

test("an expression cannot hang or overflow the page", () => {
  // Endless recursion stops as Python's does.
  assert.throws(
    () => py("(lambda f: f(f))(lambda f: f(f))"),
    /RecursionError: maximum recursion depth/,
  );
  // A comprehension over a product of ranges stops at the size of a list,
  assert.throws(
    () => py("[0 for a in range(100000) for b in range(100000)]"),
    /MemoryError: more than 1000000 items in a list, tuple, dict or set/,
  );
  // and one that keeps nothing stops at the work limit.
  assert.throws(
    () => py("[0 for a in range(100000) for b in range(100000) if b < 0]"),
    /MemoryError: the expression does too much work \(more than 10000000 steps\)/,
  );
  // The count starts again with each expression: after the failure above
  // (which left nothing to spend) an ordinary comprehension still works.
  assert.equal(py("len([0 for a in range(100) for b in range(100)])"), "10000");
});
