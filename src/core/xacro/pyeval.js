// Evaluator for the AST from pyexpr.js, plus the symbols xacro makes
// available to expressions. xacro 2.x (xacro/__init__.py,
// create_global_symbols) exposes: list dict map len str float int bool True
// False min max round directly; sorted and range directly with a
// deprecation warning; python.* with more builtins; every public name of
// Python's math module both directly and as math.*; and xacro.* helpers.
// This module implements the subset listed in docs/xacro.md; anything else
// raises a NameError, an AttributeError or a TypeError naming what is
// missing.
//
// Nothing here looks a name from a file up in a JavaScript object: names
// are keys of Maps, so "constructor" or "toString" is as unknown as any
// other name that was not defined.

import { parseExpression } from "./pyexpr.js";
import {
  DotDict,
  LIMITS,
  NAN_IDENTITY,
  PyClass,
  PyDict,
  PyError,
  PyFunction,
  PyRange,
  PySet,
  PySlice,
  PyTuple,
  PyView,
  SET_ORDER,
  YamlList,
  asSet,
  asciiRepr,
  beginWork,
  binary,
  checkInt,
  endWork,
  roundFloat,
  floatRepr,
  formatValue,
  hostError,
  intersectSets,
  isNumber,
  isSpaceCode,
  isSubset,
  intBits,
  itemCount,
  itemEq,
  numberText,
  pyCompare,
  pyEq,
  pyRepr,
  pyStr,
  resetWalks,
  roomFor,
  scanFloat,
  spend,
  textLength,
  toFloat,
  truthy,
  typeName,
  unary,
  viewHas,
} from "./pyvalue.js";

/** @typedef {import("./pyvalue.js").PyValue} PyValue */
/** @typedef {import("./pyexpr.js").Node} Node */

export { DotDict };

export const NOT_FOUND = Symbol("not found");

/**
 * Where names are looked up.
 * @typedef {{ lookup(name: string): PyValue | typeof NOT_FOUND }} Scope
 */

/**
 * python, math or xacro: a namespace whose names are a fixed map. In the
 * official xacro these are instances of its NameSpace class.
 */
export class PyModule {
  pyName = "NameSpace";
  /**
   * @param {string} name
   * @param {Map<string, PyValue>} members
   */
  constructor(name, members) {
    this.name = name;
    this.members = members;
  }
  /** @param {string} name @returns {PyValue} */
  getAttr(name) {
    const v = this.members.get(name);
    // A NameError, as xacro's NameSpace raises for a name it does not have.
    if (v === undefined)
      throw new PyError("NameError", `name '${name}' is not defined (in ${this.name})`);
    return v;
  }
}

/**
 * xacro's YamlListWrapper.wrap: a dict or a list taken out of YAML data
 * comes out as a copy whose dicts have their keys as attributes. The copy
 * is what the official xacro makes too, so a change made to it does not
 * reach the data it was taken from.
 * @param {PyValue} v
 * @returns {PyValue}
 */
export function yamlWrap(v) {
  if (v instanceof PyDict) {
    itemCount(v.map.size);
    const d = new DotDict();
    for (const [key, [k, x]] of v.map) d.map.set(key, [k, x]);
    return d;
  }
  if (Array.isArray(v)) {
    itemCount(v.length);
    return YamlList.from(v);
  }
  return v;
}

// Whether a string has characters beyond the basic plane, which take two
// places in a JavaScript string and one in Python. Asked again and again
// for the same string in a loop, so the last answer is kept.
let astralOf = "";
let astralIs = false;

/** @param {string} s */
function astral(s) {
  // The text asked about last is remembered. Telling that it is the same
  // one again reads both, unless they are one object: so the text that is
  // asked about is the one remembered, and a long text is counted.
  if (s.length > 2048) spend(s.length >> 11);
  if (s !== astralOf) astralIs = /[\ud800-\udfff]/.test(s);
  astralOf = s;
  return astralIs;
}

/** Python's len() of a str. @param {string} s */
function cpLength(s) {
  if (!astral(s)) return s.length;
  // Every character is looked at, to see whether it is one unit or two.
  spend(s.length >> 4);
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** A position in a JavaScript string as Python counts it. @param {string} s @param {number} at */
function cpIndex(s, at) {
  return at < 0 || !astral(s) ? at : cpLength(s.slice(0, at));
}

/**
 * Where the character at Python's position `k` starts in a JavaScript
 * string: the same number, unless a character before it takes two units.
 * @param {string} s @param {number} k
 */
function unitIndex(s, k) {
  if (!astral(s)) return Math.min(k, s.length);
  spend(k >> 5);
  let at = 0;
  for (let i = 0; i < k && at < s.length; i++)
    at += /** @type {number} */ (s.codePointAt(at)) > 0xffff ? 2 : 1;
  return at;
}

/**
 * The items of anything that can be walked over, as a new list.
 * @param {PyValue} v
 * @returns {PyValue[]}
 */
export function iterate(v) {
  if (v instanceof YamlList) {
    spend(v.length >> 2);
    return Array.from(v, yamlWrap);
  }
  if (Array.isArray(v)) {
    spend(v.length >> 2);
    return [...v];
  }
  if (v instanceof PyTuple) {
    spend(v.items.length >> 2);
    return [...v.items];
  }
  if (typeof v === "string") {
    itemCount(v.length);
    return [...v];
  }
  if (v instanceof PyDict) {
    spend(v.map.size >> 2);
    return v.keys();
  }
  if (v instanceof PyView) {
    spend(v.dict.map.size >> 2);
    return v.list();
  }
  if (v instanceof PySet) {
    // One item has no order to get wrong.
    if (v.map.size > 1) throw new PyError("TypeError", SET_ORDER);
    return v.members();
  }
  throw new PyError("TypeError", `'${typeName(v)}' object is not iterable`);
}

/**
 * The items for a use that cannot show their order: counting, testing,
 * sorting, filling a set.
 * @param {PyValue} v
 */
function members(v) {
  if (!(v instanceof PySet)) return iterate(v);
  spend(v.map.size >> 2);
  return v.members();
}

/**
 * Items one at a time, following a list that changes while it is walked,
 * as Python's iterators do: a comprehension that pops from its own list
 * sees the list shrink.
 * @param {PyValue} v
 * @returns {Generator<PyValue>}
 */
function* walk(v) {
  if (Array.isArray(v)) {
    const wrap = v instanceof YamlList;
    for (let i = 0; i < v.length; i++) yield wrap ? yamlWrap(v[i]) : v[i];
    return;
  }
  const sized =
    v instanceof PyView ? v.dict.map : v instanceof PyDict || v instanceof PySet ? v.map : null;
  if (sized === null) {
    yield* iterate(v);
    return;
  }
  const size = sized.size;
  const changed = () => {
    if (sized.size !== size)
      throw new PyError(
        "RuntimeError",
        `${v instanceof PySet ? "Set" : "dictionary"} changed size during iteration`,
      );
  };
  for (const item of iterate(v)) {
    changed();
    yield item;
  }
  changed();
}

/** Python float(str) parsing. @param {string} s */
function parseFloatStrict(s) {
  const v = scanFloat(s);
  if (v === null)
    throw new PyError("ValueError", `could not convert string to float: ${pyRepr(s)}`);
  return v;
}

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Python int(str, base). @param {string} s @param {number} base */
function parseIntStrict(s, base) {
  const bad = () =>
    new PyError("ValueError", `invalid literal for int() with base ${base}: ${pyRepr(s)}`);
  if (base !== 0 && (base < 2 || base > 36))
    throw new PyError("ValueError", "int() base must be >= 2 and <= 36, or 0");
  let t = numberText(s);
  const neg = t.startsWith("-");
  if (neg || t.startsWith("+")) t = t.slice(1);
  const prefix = /^0[xXoObB]/.exec(t)?.[0].toLowerCase();
  const prefixBase = prefix === "0x" ? 16 : prefix === "0o" ? 8 : prefix === "0b" ? 2 : 0;
  let b = base;
  if (base === 0) {
    b = prefixBase || 10;
    // Without a prefix, base 0 reads a decimal literal, which has no leading zero.
    if (!prefixBase && /^0[0-9_]/.test(t) && /[1-9]/.test(t)) throw bad();
  }
  if (prefixBase && prefixBase === b) {
    t = t.slice(2);
    if (t.startsWith("_")) t = t.slice(1);
  }
  // An underscore may stand between two digits, nowhere else.
  if (t === "" || /^_|_$|__/.test(t)) throw bad();
  t = t.replaceAll("_", "").toLowerCase();
  if (t.length * Math.log2(b) > LIMITS.intBits + 64)
    throw new PyError("MemoryError", `an integer of more than ${LIMITS.intBits} bits`);
  spend(t.length >> 2);
  let v = 0n;
  if (b === 10) {
    if (!/^[0-9]+$/.test(t)) throw bad();
    v = BigInt(t);
  } else {
    const big = BigInt(b);
    for (const ch of t) {
      const d = DIGITS.indexOf(ch);
      if (d < 0 || d >= b) throw bad();
      v = v * big + BigInt(d);
    }
  }
  return checkInt(neg ? -v : v);
}

const FLOAT_BITS = new DataView(new ArrayBuffer(8));
const SMALLEST_NORMAL = 2.2250738585072014e-308;

/**
 * The e of C's frexp(): x is f * 2**e with f from 0.5 up to 1.
 * @param {number} x a finite float above zero
 * @returns {number}
 */
function frexpExponent(x) {
  FLOAT_BITS.setFloat64(0, x);
  const biased = (FLOAT_BITS.getUint32(0) >>> 20) & 0x7ff;
  // A subnormal float is read after scaling it up by 2**54.
  return biased === 0 ? frexpExponent(x * 2 ** 54) - 54 : biased - 1022;
}

/**
 * x * y as the float nearest to it and what that float leaves out
 * (Dekker's product), exact while nothing overflows.
 * @param {number} x
 * @param {number} y
 * @returns {[number, number]}
 */
function exactProduct(x, y) {
  const p = x * y;
  const sx = 134217729 * x;
  const hx = sx - (sx - x);
  const lx = x - hx;
  const sy = 134217729 * y;
  const hy = sy - (sy - y);
  const ly = y - hy;
  return [p, hx * hy - p + hx * ly + lx * hy + lx * ly];
}

/**
 * The length of a vector as CPython's math.hypot() computes it
 * (vector_norm in Modules/mathmodule.c): the squares are added without
 * rounding error, and the root is corrected once, so that the result is
 * the same on every platform, which Math.hypot() does not promise.
 * @param {number[]} vec lengths that are not negative
 * @param {number} max the largest of them
 * @param {boolean} nan whether one of them is nan
 * @returns {number}
 */
function vectorNorm(vec, max, nan) {
  if (max === Infinity) return max;
  if (nan) return NaN;
  if (max === 0 || vec.length <= 1) return max;
  const e = frexpExponent(max);
  if (e < -1023)
    // 2**-e would overflow: bring the subnormal lengths up first.
    return (
      SMALLEST_NORMAL *
      vectorNorm(
        vec.map((x) => x / SMALLEST_NORMAL),
        max / SMALLEST_NORMAL,
        nan,
      )
    );
  const scale = 2 ** -e;
  let sum = 1;
  let frac1 = 0;
  let frac2 = 0;
  for (const v of vec) {
    const x = v * scale;
    const [hi, lo] = exactProduct(x, x);
    const s = sum + hi;
    frac2 += sum - s + hi;
    sum = s;
    frac1 += lo;
  }
  let h = Math.sqrt(sum - 1 + (frac1 + frac2));
  const [hi, lo] = exactProduct(-h, h);
  const s = sum + hi;
  frac2 += sum - s + hi;
  sum = s;
  frac1 += lo;
  h += (sum - 1 + (frac1 + frac2)) / (2 * h);
  return h / scale;
}

/** @param {PyValue} v @param {string} fn */
function asFloat(v, fn) {
  if (!isNumber(v))
    throw new PyError("TypeError", `${fn}() argument must be a real number, not '${typeName(v)}'`);
  return toFloat(v);
}

/** @param {PyValue | undefined} v @param {string} fn */
function asInt(v, fn) {
  if (typeof v === "boolean") return v ? 1n : 0n;
  if (typeof v === "bigint") return v;
  throw new PyError(
    "TypeError",
    `${fn}() argument must be an integer, not '${typeName(v ?? null)}'`,
  );
}

/**
 * A width, a count or a position: an int that fits Python's ssize_t.
 * @param {PyValue | undefined} v
 * @param {string} fn
 */
function asSize(v, fn) {
  const n = asInt(v, fn);
  if (n > 0x7fffffffffffffffn || n < -0x8000000000000000n)
    throw new PyError("OverflowError", "Python int too large to convert to C ssize_t");
  return Number(n);
}

/** @param {number} x */
function floatToInt(x) {
  if (Number.isNaN(x)) throw new PyError("ValueError", "cannot convert float NaN to integer");
  if (!Number.isFinite(x))
    throw new PyError("OverflowError", "cannot convert float infinity to integer");
  return BigInt(Math.trunc(x));
}

/**
 * Checks the number of arguments and puts the ones given by name in their
 * places.
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @param {string[]} named the name of each parameter that may be given by keyword, by position
 * @param {PyValue[]} args
 * @param {Map<string, PyValue>} kwargs
 * @returns {(PyValue | undefined)[]}
 */
function arrange(name, min, max, named, args, kwargs) {
  if (args.length > max)
    throw new PyError(
      "TypeError",
      `${name}() takes ${min === max ? min : `${min} to ${max}`} argument(s) (${args.length} given)`,
    );
  /** @type {(PyValue | undefined)[]} */
  const all = [...args];
  for (const [k, v] of kwargs) {
    const at = named.indexOf(k);
    if (at < 0 || k === "")
      throw new PyError(
        "TypeError",
        named.some((n) => n !== "")
          ? `${name}() got an unexpected keyword argument '${k}'`
          : `${name}() takes no keyword arguments`,
      );
    if (at < args.length)
      throw new PyError("TypeError", `${name}() got multiple values for argument '${k}'`);
    all[at] = v;
  }
  for (let i = 0; i < min; i++)
    if (all[i] === undefined)
      throw new PyError(
        "TypeError",
        `${name}() takes ${min === max ? min : `${min} to ${max}`} argument(s) (${args.length} given)`,
      );
  return all;
}

/**
 * A builtin function.
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @param {(...a: any[]) => PyValue} f
 * @param {string[]} [named]
 * @returns {PyFunction}
 */
export function fn(name, min, max, f, named = []) {
  return new PyFunction(name, (args, kwargs) => f(...arrange(name, min, max, named, args, kwargs)));
}

// Classes. There is one object for each, so that type(1) == int holds and
// isinstance() can compare by identity.
/** @type {Map<string, PyClass>} */
const classes = new Map();

/**
 * @param {string} name
 * @param {(args: PyValue[], kwargs: Map<string, PyValue>) => PyValue} construct
 */
function klass(name, construct) {
  const c = new PyClass(name, construct);
  classes.set(name, c);
  return c;
}

/** A class whose arguments are positional, with an optional few by name. */
const simpleClass = (
  /** @type {string} */ name,
  /** @type {number} */ min,
  /** @type {number} */ max,
  /** @type {(...a: any[]) => PyValue} */ f,
  /** @type {string[]} */ named = [],
) => klass(name, (args, kwargs) => f(...arrange(name, min, max, named, args, kwargs)));

// type(None)() is None.
klass("NoneType", (args, kwargs) => {
  if (args.length > 0 || kwargs.size > 0)
    throw new PyError("TypeError", "NoneType takes no arguments");
  return null;
});

/** The class of a value: type(v). @param {PyValue} v */
function classOf(v) {
  const name = typeName(v);
  return (
    classes.get(name) ??
    klass(name, () => {
      throw new PyError("TypeError", `cannot create '${name}' instances`);
    })
  );
}

/** What each class inherits from, where that can be seen. */
const BASES = new Map([
  ["bool", "int"],
  ["YamlDictWrapper", "dict"],
  ["YamlListWrapper", "list"],
]);

/** @param {PyClass} a @param {PyClass} b */
function isSubclass(a, b) {
  /** @type {PyClass | undefined} */
  let c = a;
  while (c) {
    if (c === b) return true;
    const base = BASES.get(c.name);
    c = base === undefined ? undefined : classes.get(base);
  }
  return false;
}

/**
 * isinstance() and issubclass(): the second argument is a class or a tuple
 * of them, tuples inside tuples included.
 * @param {PyValue} c the class of the value for isinstance(), anything for issubclass()
 * @param {PyValue} spec
 * @param {string} fname
 * @returns {boolean}
 */
function matchesClass(c, spec, fname) {
  if (spec instanceof PyTuple && !(spec instanceof PyRange))
    return spec.items.some((s) => matchesClass(c, s, fname));
  // An empty tuple holds nothing to be a subclass of, whatever is asked about.
  if (!(c instanceof PyClass)) throw new PyError("TypeError", "issubclass() arg 1 must be a class");
  if (!(spec instanceof PyClass))
    throw new PyError(
      "TypeError",
      fname === "isinstance"
        ? "isinstance() arg 2 must be a type, a tuple of types, or a union"
        : "issubclass() arg 2 must be a class, a tuple of classes, or a union",
    );
  return isSubclass(c, spec);
}

const HASH_PRIME = (1n << 61n) - 1n;
const U64 = (1n << 64n) - 1n;

/**
 * Python's hash() for the values whose hash is the same in every run and
 * every version: numbers, and tuples of them.
 * @param {PyValue} v
 * @returns {bigint}
 */
function pyHash(v) {
  /** @param {bigint} h */
  const signed = (h) => (h === -1n ? -2n : h);
  if (typeof v === "boolean") return v ? 1n : 0n;
  if (typeof v === "bigint") {
    const h = (v < 0n ? -v : v) % HASH_PRIME;
    return signed(v < 0n ? -h : h);
  }
  if (typeof v === "number") {
    if (Number.isNaN(v))
      throw new PyError("TypeError", "hash() of nan differs from one Python object to the next");
    if (!Number.isFinite(v)) return v > 0 ? 314159n : -314159n;
    if (v === 0) return 0n;
    // v = m * 2**e exactly; 2**61 is 1 modulo the prime, so 2**e is 2**(e mod 61).
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, Math.abs(v));
    const bits = view.getBigUint64(0);
    const biased = Number((bits >> 52n) & 0x7ffn);
    const m = biased === 0 ? bits & 0xfffffffffffffn : (bits & 0xfffffffffffffn) | (1n << 52n);
    const e = (biased === 0 ? -1074 : biased - 1075) % 61;
    const h = ((m % HASH_PRIME) * (1n << BigInt(e < 0 ? e + 61 : e))) % HASH_PRIME;
    return signed(v < 0 ? -h : h);
  }
  if (v instanceof PyTuple && !(v instanceof PyRange)) {
    // CPython's tuplehash (xxHash's rounds), the same since Python 3.8.
    spend(1 + v.items.length);
    let acc = 2870177450012600261n;
    for (const item of v.items) {
      acc = (acc + (pyHash(item) & U64) * 14029467366897019727n) & U64;
      acc = ((acc << 31n) | (acc >> 33n)) & U64;
      acc = (acc * 11400714785074694791n) & U64;
    }
    acc = (acc + (BigInt(v.items.length) ^ (2870177450012600261n ^ 3527539n))) & U64;
    if (acc === U64) return 1546275796n;
    return acc >= 1n << 63n ? acc - (1n << 64n) : acc;
  }
  if (
    Array.isArray(v) ||
    v instanceof PyDict ||
    (v instanceof PySet && !v.frozen) ||
    v instanceof PyView
  )
    throw new PyError("TypeError", `unhashable type: '${typeName(v)}'`);
  // A slice is a key since Python 3.12, if its three parts are.
  if (v instanceof PySlice) PyDict.keyOf(v);
  throw new PyError(
    "TypeError",
    `hash() of a ${typeName(v)} is not supported: it differs from one run of Python, or one version, to the next`,
  );
}

/**
 * A function of math that takes one float. No result that is not finite
 * comes of a finite argument: one that grows without end overflows, and
 * the others (atanh at 1, log1p at -1) are outside their domain there.
 * @param {string} name @param {(x: number) => number} f @param {boolean} [grows]
 */
const mathFloat = (name, f, grows = false) =>
  fn(name, 1, 1, (x) => {
    const v = asFloat(x, name);
    const r = f(v);
    if (Number.isNaN(r) && !Number.isNaN(v)) throw new PyError("ValueError", "math domain error");
    if (!Number.isFinite(r) && Number.isFinite(v))
      throw grows
        ? new PyError("OverflowError", "math range error")
        : new PyError("ValueError", "math domain error");
    return r;
  });

/** @param {string} name @param {(x: number) => number} f */
const mathToInt = (name, f) =>
  fn(name, 1, 1, (x) =>
    typeof x === "bigint"
      ? x
      : typeof x === "boolean"
        ? x
          ? 1n
          : 0n
        : floatToInt(f(asFloat(x, name))),
  );

/**
 * A logarithm of a number that may be an int beyond the floats, which
 * Python's math.log takes all the same.
 * @param {PyValue} x
 * @param {string} name
 * @param {(v: number) => number} f
 * @param {number} perBit the logarithm of 2
 */
function logOf(x, name, f, perBit) {
  if (typeof x === "bigint" && (x >= 1n << 1000n || x <= -(1n << 1000n))) {
    if (x < 0n) throw new PyError("ValueError", "math domain error");
    spend(intBits(x) >> 7);
    const shift = x.toString(2).length - 60;
    return f(Number(x >> BigInt(shift))) + shift * perBit;
  }
  const v = asFloat(x, name);
  if (v <= 0) throw new PyError("ValueError", "math domain error");
  return f(v);
}

/**
 * min() and max().
 * @param {PyValue[]} args
 * @param {"min" | "max"} name
 * @param {Map<string, PyValue>} kwargs
 */
function minMax(args, name, kwargs) {
  for (const k of kwargs.keys())
    if (k !== "key" && k !== "default")
      throw new PyError("TypeError", `${name}() got an unexpected keyword argument '${k}'`);
  const key = kwargs.get("key") ?? null;
  if (args.length === 0)
    throw new PyError("TypeError", `${name} expected at least 1 argument, got 0`);
  if (args.length > 1 && kwargs.has("default"))
    throw new PyError(
      "TypeError",
      `Cannot specify a default for ${name}() with multiple positional arguments`,
    );
  // Which of two items with the same key comes out depends on their order.
  if (args.length === 1 && key !== null && args[0] instanceof PySet && args[0].map.size > 1)
    throw new PyError("TypeError", SET_ORDER);
  /** @param {PyValue} x */
  const keyOf = (x) => (key === null ? x : callValue(key, [x]));
  const items = args.length === 1 ? members(args[0]) : args;
  if (items.length === 0) {
    const dflt = kwargs.get("default");
    if (dflt !== undefined) return dflt;
    throw new PyError("ValueError", `${name}() iterable argument is empty`);
  }
  spend(items.length >> 1);
  let best = items[0];
  let bestKey = keyOf(best);
  for (let i = 1; i < items.length; i++) {
    const k = keyOf(items[i]);
    const c = pyCompare(k, bestKey, name === "min" ? "<" : ">");
    if (name === "min" ? c < 0 : c > 0) [best, bestKey] = [items[i], k];
  }
  // Of a set, the answer must be before every other item, or it would
  // depend on the order: nan and sets are not before or after everything.
  if (args.length === 1 && args[0] instanceof PySet)
    for (const v of items)
      if (v !== best) {
        const c = pyCompare(best, v, name === "min" ? "<" : ">");
        if (!(name === "min" ? c < 0 : c > 0)) throw new PyError("TypeError", SET_ORDER);
      }
  return best;
}

/**
 * Python round().
 * @param {PyValue} x
 * @param {PyValue} [nd]
 * @returns {PyValue}
 */
function pyRound(x, nd) {
  if (!isNumber(x))
    throw new PyError("TypeError", `type ${typeName(x)} doesn't define __round__ method`);
  if (nd === undefined || nd === null) {
    if (typeof x !== "number") return asInt(x, "round");
    if (!Number.isFinite(x)) floatToInt(x);
    const f = Math.floor(x);
    const diff = x - f;
    const r = diff > 0.5 || (diff === 0.5 && f % 2 !== 0) ? f + 1 : f;
    return BigInt(r);
  }
  const places = asInt(nd, "round");
  if (typeof x !== "number") {
    const v = asInt(x, "round");
    if (places >= 0n) return v;
    // Nothing this evaluator holds has more digits than that.
    if (-places > BigInt(LIMITS.intBits)) return 0n;
    const m = 10n ** -places;
    const q = v / m;
    const r = v - q * m;
    const half = m / 2n;
    const absR = r < 0n ? -r : r;
    let qq = q;
    if (absR > half || (absR === half && q % 2n !== 0n)) qq += v < 0n ? -1n : 1n;
    return qq * m;
  }
  if (!Number.isFinite(x)) return x;
  // CPython's two bounds: no float has a digit after the 323rd place, and
  // none is as big as half of 10 to the 309th.
  if (places > 323n) return x;
  if (places < -308n) return x < 0 || Object.is(x, -0) ? -0 : 0;
  // The float is written out exactly, to round the digits as Python does.
  spend(24);
  return roundFloat(x, Number(places));
}

/** @param {PyValue[]} args */
function pyRange(args) {
  const ints = args.map((a) => asInt(a, "range"));
  const [start, stop, step] =
    ints.length === 1 ? [0n, ints[0], 1n] : [ints[0], ints[1], ints[2] ?? 1n];
  if (step === 0n) throw new PyError("ValueError", "range() arg 3 must not be zero");
  const span = step > 0n ? stop - start : start - stop;
  const size =
    span <= 0n ? 0n : (span + (step > 0n ? step : -step) - 1n) / (step > 0n ? step : -step);
  if (size > BigInt(LIMITS.items))
    throw new PyError("MemoryError", `a range of more than ${LIMITS.items} numbers`);
  itemCount(Number(size));
  /** @type {PyValue[]} */
  const out = [];
  for (let v = start; step > 0n ? v < stop : v > stop; v += step) out.push(v);
  return new PyRange(start, stop, step, out);
}

/**
 * Call a callable value.
 * @param {PyValue} f
 * @param {PyValue[]} args
 * @param {Map<string, PyValue>} [kwargs]
 */
export function callValue(f, args, kwargs = new Map()) {
  if (!(f instanceof PyFunction))
    throw new PyError("TypeError", `'${typeName(f)}' object is not callable`);
  // Called for each item of something, as a key is: each call is a step.
  spend();
  return f.fn(args, kwargs);
}

const NO_ORDER =
  "sorting values that have no order among them (a nan, or sets of which neither holds the other) is not supported: what comes out depends on which pairs a sort compares, and so on the version of Python";

/**
 * sorted(), and list.sort() on a copy.
 * @param {PyValue[]} items in an order that may be shown
 * @param {PyValue} key
 * @param {boolean} reverse
 */
function sortItems(items, key, reverse) {
  spend(items.length * (1 + (Math.log2(items.length + 1) | 0)));
  const keyed = items.map((v) => ({ v, k: key === null ? v : callValue(key, [v]) }));
  // Array.prototype.sort is stable, like Python's; reverse keeps the order of equal items.
  keyed.sort((p, q) => {
    const c = reverse ? pyCompare(q.k, p.k, "<") : pyCompare(p.k, q.k, "<");
    // A nan is neither before nor after anything, and of two sets neither
    // may hold the other. Where such a value ends up depends on which pairs
    // a sort compares: on the version of Python, and here on the browser.
    if (Number.isNaN(c)) throw new PyError("ValueError", NO_ORDER);
    return c;
  });
  return keyed;
}

/** Whether an int fits the 64 bits that CPython adds ints in. @param {bigint} v */
const fitsLong = (v) => v >= -(1n << 63n) && v < 1n << 63n;

/**
 * sum(), as CPython adds since 3.12: ints as ints, and from the first float
 * on with the rounding of each addition of two floats kept and added at the
 * end (Neumaier's sum), so that ten times 0.1 is 1.0. An int among the
 * floats is added as it is, and anything else ends the count of rounding.
 * Before 3.12 Python added one by one, which differs in the last digits.
 * @param {PyValue[]} items
 * @param {PyValue} start
 * @returns {PyValue}
 */
function sumItems(items, start) {
  /** @type {PyValue} */
  let acc = start;
  let i = 0;
  if (typeof acc === "bigint" && fitsLong(acc)) {
    let ints = acc;
    for (;;) {
      if (i === items.length) return ints;
      const item = items[i++];
      if (typeof item === "bigint" || typeof item === "boolean") {
        const next = ints + BigInt(item);
        if (fitsLong(BigInt(item)) && fitsLong(next)) {
          ints = next;
          continue;
        }
      }
      acc = binary("+", ints, item);
      break;
    }
  }
  if (typeof acc === "number") {
    let total = acc;
    let lost = 0;
    /** The rounding that was kept, unless the sum has left the finite numbers. */
    const whole = () => (lost !== 0 && Number.isFinite(lost) ? total + lost : total);
    for (;;) {
      if (i === items.length) return whole();
      const item = items[i++];
      if (typeof item === "number") {
        const t = total + item;
        lost += Math.abs(total) >= Math.abs(item) ? total - t + item : item - t + total;
        total = t;
      } else if ((typeof item === "bigint" || typeof item === "boolean") && fitsLong(BigInt(item)))
        total += Number(item);
      else {
        acc = binary("+", whole(), item);
        break;
      }
    }
  }
  for (; i < items.length; i++) acc = binary("+", acc, items[i]);
  return acc;
}

/** dict(), and dict.update(): pairs from a dict or from anything that gives pairs. @param {PyDict} d @param {PyValue} src */
function fillDict(d, src) {
  if (src instanceof PyDict) {
    spend(src.map.size);
    for (const [k, v] of [...src.map.values()]) d.set(k, v);
    return;
  }
  let i = 0;
  for (const pair of iterate(src)) {
    if (
      typeof pair === "bigint" ||
      typeof pair === "number" ||
      typeof pair === "boolean" ||
      pair === null
    )
      throw new PyError(
        "TypeError",
        `cannot convert dictionary update sequence element #${i} to a sequence`,
      );
    const kv = iterate(pair);
    if (kv.length !== 2)
      throw new PyError(
        "ValueError",
        `dictionary update sequence element #${i} has length ${kv.length}; 2 is required`,
      );
    d.set(kv[0], kv[1]);
    i++;
  }
}

/** set(x) and frozenset(x). @param {boolean} frozen @param {PyValue} [src] */
function makeSet(frozen, src) {
  const s = new PySet(frozen);
  if (src !== undefined) for (const v of members(src)) s.add(v);
  return s;
}

// The names of the python namespace. Classes first: each is one object for
// the whole program.
/** @type {Map<string, PyValue>} */
const PYTHON = new Map();

simpleClass(
  "int",
  0,
  2,
  (x, base) => {
    if (x === undefined) {
      if (base !== undefined) throw new PyError("TypeError", "int() missing string argument");
      return 0n;
    }
    if (base !== undefined) {
      // The base is looked at first, and one beyond any int is only out of range.
      const b = asInt(base, "int");
      if ((b !== 0n && b < 2n) || b > 36n)
        throw new PyError("ValueError", "int() base must be >= 2 and <= 36, or 0");
      if (typeof x !== "string")
        throw new PyError("TypeError", "int() can't convert non-string with explicit base");
      return parseIntStrict(x, Number(b));
    }
    if (typeof x === "string") return parseIntStrict(x, 10);
    if (typeof x === "number") return floatToInt(x);
    if (typeof x === "bigint" || typeof x === "boolean") return asInt(x, "int");
    throw new PyError(
      "TypeError",
      `int() argument must be a string, a bytes-like object or a real number, not '${typeName(x)}'`,
    );
  },
  ["", "base"],
);
simpleClass("float", 0, 1, (x) => {
  if (x === undefined) return 0;
  if (typeof x === "string") return parseFloatStrict(x);
  if (!isNumber(x))
    throw new PyError(
      "TypeError",
      `float() argument must be a string or a real number, not '${typeName(x)}'`,
    );
  return toFloat(x);
});
simpleClass(
  "str",
  0,
  3,
  (x, encoding, errors) => {
    for (const [what, v] of /** @type {[string, PyValue | undefined][]} */ ([
      ["encoding", encoding],
      ["errors", errors],
    ]))
      if (v !== undefined && typeof v !== "string")
        throw new PyError("TypeError", `str() argument '${what}' must be str, not ${typeName(v)}`);
    if (x === undefined) return "";
    if (encoding === undefined && errors === undefined) return pyStr(x);
    // An encoding is for bytes, which an expression cannot make.
    throw new PyError(
      "TypeError",
      typeof x === "string"
        ? "decoding str is not supported"
        : `decoding to str: need a bytes-like object, ${typeName(x)} found`,
    );
  },
  ["object", "encoding", "errors"],
);
simpleClass("bool", 0, 1, (x) => (x === undefined ? false : truthy(x)));
simpleClass("list", 0, 1, (x) => (x === undefined ? [] : iterate(x)));
simpleClass("tuple", 0, 1, (x) =>
  x === undefined
    ? new PyTuple([])
    : x instanceof PyTuple && !(x instanceof PyRange)
      ? x
      : new PyTuple(iterate(x)),
);
klass("dict", (args, kwargs) => {
  if (args.length > 1)
    throw new PyError("TypeError", `dict expected at most 1 argument, got ${args.length}`);
  const d = new PyDict();
  if (args.length === 1) fillDict(d, args[0]);
  for (const [k, v] of kwargs) d.set(k, v);
  return d;
});
simpleClass("set", 0, 1, (x) => makeSet(false, x));
simpleClass("frozenset", 0, 1, (x) => (x instanceof PySet && x.frozen ? x : makeSet(true, x)));
klass("range", (args, kwargs) => {
  if (kwargs.size > 0) throw new PyError("TypeError", "range() takes no keyword arguments");
  if (args.length < 1 || args.length > 3)
    throw new PyError(
      "TypeError",
      `range expected ${args.length < 1 ? "at least 1" : "at most 3"} argument${args.length < 1 ? "" : "s"}, got ${args.length}`,
    );
  return pyRange(args);
});
simpleClass("slice", 1, 3, (a, b, c) =>
  b === undefined ? new PySlice(null, a, null) : new PySlice(a, b, c ?? null),
);
klass("type", (args, kwargs) => {
  if (kwargs.size === 0 && args.length === 1) return classOf(args[0]);
  if (args.length === 3)
    throw new PyError(
      "TypeError",
      "type() with three arguments, which makes a class, is not supported",
    );
  throw new PyError("TypeError", "type() takes 1 or 3 arguments");
});
// map, filter, zip, enumerate and reversed are evaluated at once and give
// a list, where Python gives an iterator that computes as it is read.
klass("map", (args, kwargs) => {
  if (kwargs.size > 0) throw new PyError("TypeError", "map() takes no keyword arguments");
  if (args.length < 2) throw new PyError("TypeError", "map() must have at least two arguments.");
  /** @type {PyValue[]} */
  const out = [];
  if (args.length === 2) {
    for (const item of walk(args[1])) {
      spend();
      out.push(callValue(args[0], [item]));
    }
    return out;
  }
  const lists = args.slice(1).map(iterate);
  const n = Math.min(...lists.map((l) => l.length));
  for (let k = 0; k < n; k++) {
    spend();
    out.push(
      callValue(
        args[0],
        lists.map((l) => l[k]),
      ),
    );
  }
  return out;
});
simpleClass("filter", 2, 2, (f, it) => {
  /** @type {PyValue[]} */
  const out = [];
  for (const item of walk(it)) {
    spend();
    if (truthy(f === null ? item : callValue(f, [item]))) out.push(item);
  }
  return out;
});
klass("zip", (args, kwargs) => {
  for (const k of kwargs.keys())
    if (k !== "strict")
      throw new PyError("TypeError", `zip() got an unexpected keyword argument '${k}'`);
  const strict = truthy(kwargs.get("strict") ?? false);
  const lists = args.map(iterate);
  const n = lists.length === 0 ? 0 : Math.min(...lists.map((l) => l.length));
  spend(n);
  if (strict) {
    // Python finds out at the first argument that ends: the ones after it
    // are too long if it is the first, and it is too short if it is not.
    const ended = lists.findIndex((l) => l.length === n);
    const at = ended > 0 ? ended : lists.findIndex((l) => l.length > n);
    if (at > 0)
      throw new PyError(
        "ValueError",
        `zip() argument ${at + 1} is ${ended > 0 ? "shorter" : "longer"} than argument${at === 1 ? " " : "s 1-"}${at}`,
      );
  }
  return Array.from({ length: n }, (_, k) => new PyTuple(lists.map((l) => l[k])));
});
simpleClass(
  "enumerate",
  1,
  2,
  (x, start) => {
    const s = start === undefined ? 0n : asInt(start, "enumerate");
    const items = iterate(x);
    spend(items.length);
    return items.map((v, k) => new PyTuple([s + BigInt(k), v]));
  },
  ["iterable", "start"],
);
simpleClass("reversed", 1, 1, (x) => {
  if (
    x instanceof PySet ||
    (!Array.isArray(x) &&
      !(x instanceof PyTuple) &&
      typeof x !== "string" &&
      !(x instanceof PyDict) &&
      !(x instanceof PyView))
  )
    throw new PyError("TypeError", `'${typeName(x)}' object is not reversible`);
  // reversed() reads a list out of YAML without xacro's wrapper: its items come out bare.
  if (x instanceof YamlList) {
    spend(x.length >> 2);
    return [...x].reverse();
  }
  return iterate(x).reverse();
});
klass("complex", () => {
  throw new PyError("TypeError", "complex numbers are not supported");
});
// NoneType is the class of None, and a name of no namespace: type(None) gives it.
for (const [name, c] of classes) if (name !== "NoneType") PYTHON.set(name, c);
// The class of a dotified dict is what xacro.dotify is.
const YAML_DICT = klass("YamlDictWrapper", (args, kwargs) => {
  const d = new DotDict();
  if (args.length > 1)
    throw new PyError("TypeError", `dict expected at most 1 argument, got ${args.length}`);
  if (args.length === 1) fillDict(d, args[0]);
  for (const [k, v] of kwargs) d.set(k, v);
  return d;
});
export { YAML_DICT };

PYTHON.set("True", true);
PYTHON.set("False", false);
PYTHON.set(
  "len",
  fn("len", 1, 1, (x) => {
    if (typeof x === "string") return BigInt(cpLength(x));
    if (Array.isArray(x)) return BigInt(x.length);
    if (x instanceof PyTuple) return BigInt(x.items.length);
    if (x instanceof PyDict || x instanceof PySet) return BigInt(x.map.size);
    if (x instanceof PyView) return BigInt(x.dict.map.size);
    throw new PyError("TypeError", `object of type '${typeName(x)}' has no len()`);
  }),
);
PYTHON.set("min", new PyFunction("min", (args, kwargs) => minMax(args, "min", kwargs)));
PYTHON.set("max", new PyFunction("max", (args, kwargs) => minMax(args, "max", kwargs)));
PYTHON.set("round", fn("round", 1, 2, pyRound, ["number", "ndigits"]));
PYTHON.set(
  "sorted",
  new PyFunction("sorted", (args, kwargs) => {
    if (args.length !== 1)
      throw new PyError("TypeError", `sorted expected 1 argument, got ${args.length}`);
    for (const k of kwargs.keys())
      if (k !== "key" && k !== "reverse")
        throw new PyError("TypeError", `'${k}' is an invalid keyword argument for sort()`);
    const key = kwargs.get("key") ?? null;
    const reverse = truthy(kwargs.get("reverse") ?? false);
    const src = args[0];
    const unordered = src instanceof PySet && src.map.size > 1;
    // With a key, items of a set that share one would come out in the set's order.
    if (unordered && key !== null) throw new PyError("TypeError", SET_ORDER);
    const keyed = sortItems(members(src), key, reverse);
    if (unordered)
      for (let i = 1; i < keyed.length; i++)
        if (!(pyCompare(keyed[i - 1].k, keyed[i].k, "<") * (reverse ? -1 : 1) < 0))
          throw new PyError("TypeError", SET_ORDER);
    return keyed.map((e) => e.v);
  }),
);
PYTHON.set(
  "abs",
  fn("abs", 1, 1, (x) => {
    if (!isNumber(x))
      throw new PyError("TypeError", `bad operand type for abs(): '${typeName(x)}'`);
    const v = typeof x === "boolean" ? (x ? 1n : 0n) : x;
    return typeof v === "bigint" ? (v < 0n ? checkInt(-v) : v) : Math.abs(v);
  }),
);
PYTHON.set(
  "all",
  fn("all", 1, 1, (x) => members(x).every(truthy)),
);
PYTHON.set(
  "any",
  fn("any", 1, 1, (x) => members(x).some(truthy)),
);
PYTHON.set(
  "sum",
  fn(
    "sum",
    1,
    2,
    (x, start) => {
      if (typeof start === "string")
        throw new PyError("TypeError", "sum() can't sum strings [use ''.join(seq) instead]");
      // Adding floats in another order rounds differently.
      if (
        x instanceof PySet &&
        x.map.size > 1 &&
        !x.members().every((v) => typeof v === "bigint" || typeof v === "boolean")
      )
        throw new PyError("TypeError", SET_ORDER);
      const items = members(x);
      spend(items.length);
      return sumItems(items, start === undefined ? 0n : start);
    },
    ["", "start"],
  ),
);
PYTHON.set(
  "ord",
  fn("ord", 1, 1, (x) => {
    if (typeof x !== "string")
      throw new PyError("TypeError", `ord() expected string of length 1, but ${typeName(x)} found`);
    if (cpLength(x) !== 1)
      throw new PyError(
        "TypeError",
        `ord() expected a character, but string of length ${cpLength(x)} found`,
      );
    return BigInt(/** @type {number} */ (x.codePointAt(0)));
  }),
);
PYTHON.set(
  "repr",
  fn("repr", 1, 1, (x) => pyRepr(x)),
);
PYTHON.set(
  "divmod",
  fn("divmod", 2, 2, (x, y) => new PyTuple([binary("//", x, y), binary("%", x, y)])),
);
PYTHON.set(
  "isinstance",
  fn("isinstance", 2, 2, (x, spec) => matchesClass(classOf(x), spec, "isinstance")),
);
PYTHON.set(
  "issubclass",
  fn("issubclass", 2, 2, (c, spec) => matchesClass(c, spec, "issubclass")),
);
PYTHON.set(
  "hash",
  fn("hash", 1, 1, (x) => pyHash(x)),
);
PYTHON.set(
  "vars",
  new PyFunction("vars", () => {
    throw new PyError("TypeError", "vars() is not supported");
  }),
);

/** The math module. @type {Map<string, PyValue>} */
const MATH = new Map();
MATH.set("pi", Math.PI);
MATH.set("e", Math.E);
MATH.set("tau", 2 * Math.PI);
MATH.set("inf", Infinity);
MATH.set("nan", NaN);
for (const [name, f] of /** @type {[string, (x: number) => number][]} */ ([
  ["sin", Math.sin],
  ["cos", Math.cos],
  ["tan", Math.tan],
  ["asin", Math.asin],
  ["acos", Math.acos],
  ["atan", Math.atan],
  ["sinh", Math.sinh],
  ["cosh", Math.cosh],
  ["tanh", Math.tanh],
  ["asinh", Math.asinh],
  ["acosh", Math.acosh],
  ["atanh", Math.atanh],
  ["sqrt", Math.sqrt],
  ["cbrt", Math.cbrt],
  ["exp", Math.exp],
  ["expm1", Math.expm1],
  ["log1p", Math.log1p],
  ["fabs", Math.abs],
]))
  MATH.set(name, mathFloat(name, f, ["sinh", "cosh", "exp", "expm1"].includes(name)));
// These two multiply and check nothing: a big angle is inf.
MATH.set(
  "degrees",
  fn("degrees", 1, 1, (x) => asFloat(x, "degrees") * (180 / Math.PI)),
);
MATH.set(
  "radians",
  fn("radians", 1, 1, (x) => asFloat(x, "radians") * (Math.PI / 180)),
);
MATH.set("floor", mathToInt("floor", Math.floor));
MATH.set("ceil", mathToInt("ceil", Math.ceil));
MATH.set("trunc", mathToInt("trunc", Math.trunc));
MATH.set(
  "log",
  fn("log", 1, 2, (x, base) => {
    const v = logOf(x, "log", Math.log, Math.LN2);
    if (base === undefined) return v;
    const d = logOf(base, "log", Math.log, Math.LN2);
    if (d === 0) throw new PyError("ZeroDivisionError", "float division by zero");
    return v / d;
  }),
);
MATH.set(
  "log2",
  fn("log2", 1, 1, (x) => logOf(x, "log2", Math.log2, 1)),
);
MATH.set(
  "log10",
  fn("log10", 1, 1, (x) => logOf(x, "log10", Math.log10, Math.log10(2))),
);
MATH.set(
  "pow",
  fn("pow", 2, 2, (x, y) => {
    const a = asFloat(x, "pow");
    const c = asFloat(y, "pow");
    // As math_pow_impl in CPython's Modules/mathmodule.c: what is not
    // finite is settled here, where C99 and JavaScript do not agree
    // (1 ** nan and (-1) ** inf are 1 in C).
    if (!Number.isFinite(a) || !Number.isFinite(c)) {
      if (Number.isNaN(a)) return c === 0 ? 1 : a;
      if (Number.isNaN(c)) return a === 1 ? 1 : c;
      if (!Number.isFinite(a)) {
        const odd = Number.isFinite(c) && Math.abs(c) % 2 === 1;
        if (c > 0) return odd ? a : Infinity;
        if (c === 0) return 1;
        return odd && a < 0 ? -0 : 0;
      }
      const size = Math.abs(a);
      if (size === 1) return 1;
      return c > 0 === size > 1 ? Infinity : 0;
    }
    if (a === 0 && c < 0) throw new PyError("ValueError", "math domain error");
    if (a < 0 && !Number.isInteger(c)) throw new PyError("ValueError", "math domain error");
    const r = a ** c;
    if (!Number.isFinite(r)) throw new PyError("OverflowError", "math range error");
    return r;
  }),
);
MATH.set(
  "atan2",
  fn("atan2", 2, 2, (y, x) => Math.atan2(asFloat(y, "atan2"), asFloat(x, "atan2"))),
);
MATH.set(
  "hypot",
  new PyFunction("hypot", (args, kwargs) => {
    if (kwargs.size > 0) throw new PyError("TypeError", "hypot() takes no keyword arguments");
    spend(args.length);
    let max = 0;
    let nan = false;
    const lengths = args.map((a) => {
      const x = Math.abs(asFloat(a, "hypot"));
      if (Number.isNaN(x)) nan = true;
      if (x > max) max = x;
      return x;
    });
    return vectorNorm(lengths, max, nan);
  }),
);
MATH.set(
  "fmod",
  fn("fmod", 2, 2, (x, y) => {
    const a = asFloat(x, "fmod");
    const d = asFloat(y, "fmod");
    // C's fmod(), which JavaScript's % is: nan from numbers is outside its domain.
    const r = a % d;
    if (Number.isNaN(r) && !Number.isNaN(a) && !Number.isNaN(d))
      throw new PyError("ValueError", "math domain error");
    return r;
  }),
);
MATH.set(
  "copysign",
  fn("copysign", 2, 2, (x, y) => {
    const a = Math.abs(asFloat(x, "copysign"));
    const s = asFloat(y, "copysign");
    return s < 0 || Object.is(s, -0) ? -a : a;
  }),
);
MATH.set(
  "isnan",
  fn("isnan", 1, 1, (x) => Number.isNaN(asFloat(x, "isnan"))),
);
MATH.set(
  "isinf",
  fn("isinf", 1, 1, (x) => Math.abs(asFloat(x, "isinf")) === Infinity),
);
MATH.set(
  "isfinite",
  fn("isfinite", 1, 1, (x) => Number.isFinite(asFloat(x, "isfinite"))),
);
MATH.set(
  "isclose",
  new PyFunction("isclose", (args, kw) => {
    if (args.length > 2)
      throw new PyError(
        "TypeError",
        `isclose() takes exactly 2 positional arguments (${args.length} given)`,
      );
    for (const k of kw.keys())
      if (k !== "a" && k !== "b" && k !== "rel_tol" && k !== "abs_tol")
        throw new PyError("TypeError", `isclose() got an unexpected keyword argument '${k}'`);
    // The two numbers may be given by name as well.
    const both = ["a", "b"].map((name, at) => {
      const named = kw.get(name);
      if (at < args.length) {
        if (named !== undefined)
          throw new PyError(
            "TypeError",
            `argument for isclose() given by name ('${name}') and position (${at + 1})`,
          );
        return args[at];
      }
      if (named === undefined)
        throw new PyError(
          "TypeError",
          `isclose() missing required argument '${name}' (pos ${at + 1})`,
        );
      return named;
    });
    const [a, c] = both.map((v) => asFloat(v, "isclose"));
    const rel = kw.has("rel_tol")
      ? asFloat(/** @type {PyValue} */ (kw.get("rel_tol")), "isclose")
      : 1e-9;
    const abs = kw.has("abs_tol")
      ? asFloat(/** @type {PyValue} */ (kw.get("abs_tol")), "isclose")
      : 0;
    if (rel < 0 || abs < 0) throw new PyError("ValueError", "tolerances must be non-negative");
    if (a === c) return true;
    if (!Number.isFinite(a) || !Number.isFinite(c)) return false;
    return Math.abs(a - c) <= Math.max(rel * Math.max(Math.abs(a), Math.abs(c)), abs);
  }),
);
MATH.set(
  "factorial",
  fn("factorial", 1, 1, (x) => {
    const n = asInt(x, "factorial");
    if (n < 0n) throw new PyError("ValueError", "factorial() not defined for negative values");
    let r = 1n;
    for (let k = 2n; k <= n; k++) {
      spend(4);
      r = checkInt(r * k);
    }
    return r;
  }),
);
MATH.set(
  "gcd",
  new PyFunction("gcd", (args, kwargs) => {
    if (kwargs.size > 0) throw new PyError("TypeError", "math.gcd() takes no keyword arguments");
    let g = 0n;
    for (const a of args) {
      let x = asInt(a, "gcd");
      if (x < 0n) x = -x;
      let y = g;
      // Each step divides one by the other, which takes longer for big ones.
      const size = 1 + (Math.max(intBits(x), intBits(y)) >> 6);
      while (y) {
        spend(size);
        [x, y] = [y, x % y];
      }
      g = x;
    }
    return g;
  }),
);

/**
 * The builtins and the math module as xacro exposes them.
 * @param {{ warn: (msg: string) => void }} hooks
 * @returns {{ builtins: Map<string, PyValue>, math: PyModule, python: PyModule }}
 */
export function makeBuiltins(hooks) {
  /** @type {Map<string, PyValue>} */
  const b = new Map();
  for (const name of [
    "list",
    "dict",
    "map",
    "len",
    "str",
    "float",
    "int",
    "bool",
    "True",
    "False",
    "min",
    "max",
    "round",
  ])
    b.set(name, /** @type {PyValue} */ (PYTHON.get(name)));
  const python = new PyModule("python", new Map(PYTHON));
  const math = new PyModule("math", new Map(MATH));
  for (const [k, v] of MATH) b.set(k, v);
  b.set("math", math);
  b.set("python", python);
  // sorted and range came late to xacro: used without "python." they warn.
  for (const name of ["sorted", "range"]) {
    const f = /** @type {PyFunction} */ (PYTHON.get(name));
    b.set(
      name,
      new PyFunction(name, (args, kw) => {
        hooks.warn(`Using ${name}() directly is deprecated. Use python.${name}() instead.`);
        return f.fn(args, kw);
      }),
    );
  }
  return { builtins: b, math, python };
}

// Methods. Each type has a Map from the method's name to how it is called:
// a name that is not in the Map does not exist, whatever JavaScript's own
// objects may have under that name.

/**
 * @typedef {object} Method
 * @property {number} min
 * @property {number} max
 * @property {string[]} named parameters that may be given by keyword, by position
 * @property {boolean} free whether it takes the arguments as they come
 * @property {(self: any, args: any[], kwargs: Map<string, PyValue>) => PyValue} run
 */

/** @typedef {Map<string, Method>} Methods */

/** @type {Record<string, Methods>} */
const METHODS = {
  str: new Map(),
  list: new Map(),
  tuple: new Map(),
  dict: new Map(),
  set: new Map(),
  frozenset: new Map(),
  int: new Map(),
  float: new Map(),
  view: new Map(),
};

/**
 * @param {Methods | Methods[]} of
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @param {(self: any, ...args: any[]) => PyValue} run
 * @param {string[]} [named]
 */
function def(of, name, min, max, run, named = []) {
  for (const m of [of].flat())
    m.set(name, { min, max, named, free: false, run: (self, args) => run(self, ...args) });
}

/**
 * A method that takes its arguments as they come.
 * @param {Methods | Methods[]} of
 * @param {string} name
 * @param {(self: any, args: PyValue[], kwargs: Map<string, PyValue>) => PyValue} run
 */
function defFree(of, name, run) {
  for (const m of [of].flat()) m.set(name, { min: 0, max: Infinity, named: [], free: true, run });
}

/**
 * @param {string} name
 * @param {Method} m
 * @param {PyValue} self
 * @param {PyValue[]} args
 * @param {Map<string, PyValue>} kwargs
 */
function invoke(name, m, self, args, kwargs) {
  if (typeof self === "string") spend(self.length >> 5);
  if (m.free) return m.run(self, args, kwargs);
  return m.run(self, arrange(name, m.min, m.max, m.named, args, kwargs), kwargs);
}

/** The methods a value has. @param {PyValue} v @returns {Methods | undefined} */
function methodsOf(v) {
  if (typeof v === "string") return METHODS.str;
  if (typeof v === "bigint" || typeof v === "boolean") return METHODS.int;
  if (typeof v === "number") return METHODS.float;
  if (Array.isArray(v)) return METHODS.list;
  if (v instanceof PyTuple) return METHODS.tuple;
  if (v instanceof PyDict) return METHODS.dict;
  if (v instanceof PySet) return v.frozen ? METHODS.frozenset : METHODS.set;
  // The values of a dict are no set, and have no method at all.
  if (v instanceof PyView) return v.kind === "dict_values" ? undefined : METHODS.view;
  return undefined;
}

/** Attributes that are values, not methods. @param {PyValue} v @param {string} name @returns {PyValue | undefined} */
function dataAttr(v, name) {
  if (v instanceof PySlice || v instanceof PyRange) {
    if (name === "start") return v.start;
    if (name === "stop") return v.stop;
    if (name === "step") return v.step;
  }
  if (typeof v === "bigint" || typeof v === "boolean") {
    const i = typeof v === "boolean" ? (v ? 1n : 0n) : v;
    if (name === "real" || name === "numerator") return i;
    if (name === "imag") return 0n;
    if (name === "denominator") return 1n;
  }
  if (typeof v === "number") {
    if (name === "real") return v;
    if (name === "imag") return 0;
  }
  return undefined;
}

/**
 * obj.name for a value that is not a namespace.
 * @param {PyValue} obj
 * @param {string} name
 * @returns {PyValue}
 */
function method(obj, name) {
  const m = methodsOf(obj)?.get(name);
  if (m)
    return new PyFunction(name, (args, kwargs) => invoke(name, m, obj, args, kwargs)).ofValue(
      typeName(obj),
    );
  const v = dataAttr(obj, name);
  if (v !== undefined) return v;
  throw new PyError("AttributeError", `'${typeName(obj)}' object has no attribute '${name}'`);
}

/**
 * dict.fromkeys(): a dict with these keys, each with the same value.
 * @param {PyValue} keys @param {PyValue} [value]
 */
function fromKeys(keys, value) {
  const d = new PyDict();
  for (const k of iterate(keys)) d.set(k, value ?? null);
  return d;
}

/** The methods that were taken from their classes. @type {Map<string, PyFunction>} */
const classMethods = new Map();

/**
 * A method taken from its class, as in map(str.strip, names): the value it
 * works on is its first argument.
 * @param {PyClass} c
 * @param {string} name
 * @returns {PyValue}
 */
function classAttr(c, name) {
  if (c.name === "dict" && name === "fromkeys") return fn("fromkeys", 1, 2, fromKeys);
  const m = Object.hasOwn(METHODS, c.name) ? METHODS[c.name].get(name) : undefined;
  if (!m) throw new PyError("AttributeError", `type object '${c.name}' has no attribute '${name}'`);
  // One object for each, so that str.upper is str.upper, as in Python.
  const known = classMethods.get(`${c.name}.${name}`);
  if (known) return known;
  const method = new PyFunction(
    name,
    (args, kwargs) => {
      if (args.length === 0)
        throw new PyError("TypeError", `unbound method ${c.name}.${name}() needs an argument`);
      if (!isSubclass(classOf(args[0]), c))
        throw new PyError(
          "TypeError",
          `descriptor '${name}' for '${c.name}' objects doesn't apply to a '${typeName(args[0])}' object`,
        );
      return invoke(name, m, args[0], args.slice(1), kwargs);
    },
    `<method '${name}' of '${c.name}' objects>`,
  );
  classMethods.set(`${c.name}.${name}`, method);
  return method;
}

/**
 * str.split() and str.rsplit() without a separator: runs of whitespace
 * separate, and at most `limit` splits are made (all of them when negative).
 * @param {string} s
 * @param {number} limit
 * @param {boolean} fromRight
 */
function splitWhitespace(s, limit, fromRight) {
  /** @type {number[]} */
  const starts = [];
  /** @type {number[]} */
  const ends = [];
  const n = s.length;
  spend(n >> 3);
  let i = 0;
  while (i < n) {
    while (i < n && isSpaceCode(s.charCodeAt(i))) i++;
    if (i >= n) break;
    starts.push(i);
    while (i < n && !isSpaceCode(s.charCodeAt(i))) i++;
    ends.push(i);
    if (starts.length > LIMITS.items) itemCount(starts.length);
  }
  const count = starts.length;
  if (limit < 0 || count <= limit) return starts.map((a, k) => s.slice(a, ends[k]));
  if (!fromRight) {
    // The rest keeps its own spacing, up to the end of the string.
    const head = starts.slice(0, limit).map((a, k) => s.slice(a, ends[k]));
    return [...head, s.slice(starts[limit])];
  }
  const first = count - limit;
  const tail = starts.slice(first).map((a, k) => s.slice(a, ends[first + k]));
  return [s.slice(0, ends[first - 1]), ...tail];
}

/**
 * The parts of a string between occurrences of a separator, refused when
 * there would be too many.
 * @param {string} s
 * @param {string} sep
 */
function splitBy(s, sep) {
  const parts = s.split(sep, LIMITS.items + 1);
  itemCount(parts.length);
  return parts;
}

/** How often `a` occurs in `s`, without overlap. @param {string} s @param {string} a */
function occurrences(s, a) {
  let n = 0;
  for (let at = s.indexOf(a); at >= 0; at = s.indexOf(a, at + a.length)) n++;
  spend(n >> 2);
  return n;
}

/**
 * str.replace with a count (all when negative). An empty `a` matches
 * between every two characters, as in Python.
 * @param {string} s @param {string} a @param {string} b @param {number} n
 */
function replaceCount(s, a, b, n) {
  let out = "";
  let done = 0;
  if (a === "") {
    const chars = [...s];
    const times = n < 0 ? chars.length + 1 : Math.min(n, chars.length + 1);
    textLength(s.length + times * b.length);
    for (let i = 0; i <= chars.length; i++) {
      if (done < times) {
        out += b;
        done++;
      }
      if (i < chars.length) out += chars[i];
    }
    return out;
  }
  if (b.length > a.length) {
    const times = occurrences(s, a);
    textLength(s.length + (n < 0 ? times : Math.min(n, times)) * (b.length - a.length));
  }
  let from = 0;
  for (;;) {
    const at = s.indexOf(a, from);
    if (at < 0 || (n >= 0 && done >= n)) break;
    out += s.slice(from, at) + b;
    from = at + a.length;
    done++;
  }
  spend(done >> 1);
  return out + s.slice(from);
}

/** @param {string} s @param {PyValue | undefined} chars @param {boolean} left @param {boolean} right */
function stripChars(s, chars, left, right) {
  let a = 0;
  let z = s.length;
  if (chars === undefined || chars === null) {
    if (left) while (a < z && isSpaceCode(s.charCodeAt(a))) a++;
    if (right) while (z > a && isSpaceCode(s.charCodeAt(z - 1))) z--;
    return s.slice(a, z);
  }
  if (typeof chars !== "string")
    throw new PyError("TypeError", `strip arg must be None or str, not ${typeName(chars)}`);
  spend(chars.length >> 5);
  // By character, not by half of one: a set of them answers at once.
  const set = new Set(chars);
  if (left)
    for (;;) {
      if (a >= z) break;
      const ch = String.fromCodePoint(/** @type {number} */ (s.codePointAt(a)));
      if (a + ch.length > z || !set.has(ch)) break;
      a += ch.length;
    }
  if (right)
    for (;;) {
      if (z <= a) break;
      const low = s.charCodeAt(z - 1);
      const high = z - 2 >= a ? s.charCodeAt(z - 2) : 0;
      const pair = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
      const ch = pair ? s.slice(z - 2, z) : s[z - 1];
      if (!set.has(ch)) break;
      z -= ch.length;
    }
  // Each character that went was looked up.
  spend((s.length - (z - a)) >> 3);
  return s.slice(a, z);
}

/**
 * The digits of a field's number or of an index, or -1 when it is a name.
 * @param {string} text
 */
function fieldNumber(text) {
  if (!/^[0-9]+$/.test(text)) {
    // Python reads the digits of every script as a number here.
    if (/^\p{Nd}+$/u.test(text))
      throw new PyError(
        "ValueError",
        `str.format(): a number that is not written with 0 to 9 ('${text}') is not supported`,
      );
    return -1;
  }
  if (text.length > 15) throw new PyError("ValueError", "Too many decimal digits in format string");
  return Number(text);
}

/**
 * str.format() and str.format_map(), as CPython reads a template: "{}",
 * "{0}" and "{name}", an attribute or an item of the argument ("{0.real}",
 * "{0[1]}", "{limits[upper]}"), a conversion ("!r", "!s", "!a"), and a
 * format spec, which may hold fields of its own ("{:{width}.{digits}f}").
 * @param {string} template
 * @param {PyValue[] | null} args null for format_map(), which has no positions
 * @param {(name: string) => PyValue} named the value of a name, or its KeyError
 */
function strFormat(template, args, named) {
  // Fields are numbered by themselves or by the template, never both.
  let next = 0;
  let numbering = "";

  /** The value a field names. @param {string} field */
  const fieldValue = (field) => {
    let end = 0;
    while (end < field.length && field[end] !== "." && field[end] !== "[") end++;
    const first = field.slice(0, end);
    const index = fieldNumber(first);
    /** @type {PyValue} */
    let obj;
    if (first === "" || index >= 0) {
      const mode = first === "" ? "automatic field numbering" : "manual field specification";
      if (numbering === "") numbering = mode;
      else if (numbering !== mode)
        throw new PyError("ValueError", `cannot switch from ${numbering} to ${mode}`);
      const at = first === "" ? next++ : index;
      if (args === null)
        throw new PyError("ValueError", "Format string contains positional fields");
      if (at >= args.length)
        throw new PyError(
          "IndexError",
          `Replacement index ${at} out of range for positional args tuple`,
        );
      obj = args[at];
    } else obj = named(first);
    for (let p = end; p < field.length;) {
      const c = field[p++];
      if (c === ".") {
        let q = p;
        while (q < field.length && field[q] !== "." && field[q] !== "[") q++;
        if (q === p) throw new PyError("ValueError", "Empty attribute in format string");
        obj = attribute(obj, field.slice(p, q));
        p = q;
      } else if (c === "[") {
        const q = field.indexOf("]", p);
        if (q < 0) throw new PyError("ValueError", "Missing ']' in format string");
        if (q === p) throw new PyError("ValueError", "Empty attribute in format string");
        // An item is asked for by number when the key is one, and by text if not.
        const key = field.slice(p, q);
        const number = fieldNumber(key);
        obj = subscript(obj, number >= 0 ? BigInt(number) : key);
        p = q + 1;
      } else
        throw new PyError("ValueError", "Only '.' or '[' may follow ']' in format field specifier");
    }
    return obj;
  };

  /** @param {string} text @param {number} depth @returns {string} */
  const build = (text, depth) => {
    if (depth <= 0) throw new PyError("ValueError", "Max string recursion exceeded");
    spend(text.length >> 4);
    const n = text.length;
    let out = "";
    /** @param {string} piece */
    const add = (piece) => {
      // The work is in each piece; the limit is on all of them together.
      textLength(piece.length);
      out += piece;
      if (out.length > LIMITS.text) textLength(out.length);
    };
    for (let i = 0; ;) {
      const open = text.indexOf("{", i);
      const close = text.indexOf("}", i);
      const at = open < 0 ? close : close < 0 ? open : Math.min(open, close);
      if (at < 0) {
        add(text.slice(i));
        return out;
      }
      const brace = text[at];
      if (text[at + 1] === brace) {
        // "{{" and "}}" are one brace of text.
        add(text.slice(i, at + 1));
        i = at + 2;
        continue;
      }
      if (brace === "}") throw new PyError("ValueError", "Single '}' encountered in format string");
      if (at + 1 >= n) throw new PyError("ValueError", "Single '{' encountered in format string");
      add(text.slice(i, at));
      spend();
      // The name of the field ends at "!", ":" or "}"; what is in [ ] is part of it.
      let k = at + 1;
      for (; k < n; k++) {
        const c = text[k];
        if (c === "{") throw new PyError("ValueError", "unexpected '{' in field name");
        if (c === "[") {
          const e = text.indexOf("]", k + 1);
          k = e < 0 ? n : e;
        } else if (c === "}" || c === ":" || c === "!") break;
      }
      if (k >= n) throw new PyError("ValueError", "expected '}' before end of string");
      const field = text.slice(at + 1, k);
      let conversion = "";
      let spec = "";
      let nested = false;
      let p = k + 1;
      if (text[k] !== "}") {
        let closed = false;
        if (text[k] === "!") {
          if (p >= n)
            throw new PyError("ValueError", "end of string while looking for conversion specifier");
          conversion = String.fromCodePoint(/** @type {number} */ (text.codePointAt(p)));
          p += conversion.length;
          if (p < n) {
            const after = text[p++];
            if (after === "}") closed = true;
            else if (after !== ":")
              throw new PyError("ValueError", "expected ':' after conversion specifier");
          }
        }
        if (!closed) {
          const start = p;
          for (let depthOfBraces = 1; p < n; p++) {
            if (text[p] === "{") {
              nested = true;
              depthOfBraces++;
            } else if (text[p] === "}" && --depthOfBraces === 0) break;
          }
          if (p >= n) throw new PyError("ValueError", "unmatched '{' in format spec");
          spec = text.slice(start, p);
          p++;
        }
      }
      /** @type {PyValue} */
      let value = fieldValue(field);
      if (conversion === "r") value = pyRepr(value);
      else if (conversion === "s") value = pyStr(value);
      else if (conversion === "a") value = asciiRepr(value);
      else if (conversion !== "")
        throw new PyError("ValueError", `Unknown conversion specifier ${conversion}`);
      // The fields of a spec are filled in after the value is found.
      add(formatValue(value, nested ? build(spec, depth - 1) : spec));
      i = p;
    }
  };
  return build(template, 2);
}

{
  const S = METHODS.str;
  /** @param {PyValue} v */
  const str = (v) => {
    if (typeof v !== "string") throw new PyError("TypeError", `must be str, not ${typeName(v)}`);
    return v;
  };
  /** @param {PyValue | undefined} v */
  const fill = (v) => {
    if (v === undefined) return " ";
    if (cpLength(str(v)) !== 1)
      throw new PyError("TypeError", "The fill character must be exactly one character long");
    return str(v);
  };
  /**
   * Case rules and character classes beyond ASCII need Unicode tables this
   * evaluator does not carry: such text is refused, not guessed.
   * @param {string} s
   * @param {string} what
   */
  const ascii = (s, what) => {
    if (/[^\x00-\x7f]/.test(s))
      throw new PyError("ValueError", `str.${what}() of text that is not ASCII is not supported`);
    return s;
  };
  /** @param {string} what @param {(s: string) => boolean} test */
  const is = (what, test) => def(S, what, 0, 0, (/** @type {string} */ s) => test(ascii(s, what)));
  /** A str or a tuple of str, as startswith and endswith take. @param {PyValue} v */
  const affixes = (v) => {
    if (v instanceof PyTuple && !(v instanceof PyRange)) return v.items.map(str);
    if (typeof v !== "string")
      throw new PyError("TypeError", `first arg must be str or a tuple of str, not ${typeName(v)}`);
    return [v];
  };
  /** @param {string} s @param {number} at */
  const found = (s, at) => {
    if (at < 0) throw new PyError("ValueError", "substring not found");
    return BigInt(cpIndex(s, at));
  };
  /**
   * The part of a string that find(), count(), startswith() and their kind
   * look at: Python's start and end, which count characters, and where
   * those are in the string here.
   * @param {string} s
   * @param {PyValue | undefined} start
   * @param {PyValue | undefined} end
   */
  const span = (s, start, end) => {
    const n = cpLength(s);
    /** @param {PyValue | undefined} v @param {number} dflt */
    const bound = (v, dflt) => {
      if (v === undefined || v === null) return dflt;
      if (typeof v !== "bigint" && typeof v !== "boolean")
        throw new PyError(
          "TypeError",
          "slice indices must be integers or None or have an __index__ method",
        );
      let k = BigInt(v);
      if (k < 0n) k += BigInt(n);
      // A start beyond the end stays beyond it: nothing is found from there.
      return k < 0n ? 0 : k > BigInt(n) ? n + 1 : Number(k);
    };
    const from = bound(start, 0);
    const to = Math.min(bound(end, n), n);
    return { from, to, a: unitIndex(s, from), z: unitIndex(s, to) };
  };
  /**
   * Where `p` is in the part of `s` from `start` to `end`, from the left or
   * from the right; -1 when it is not there.
   * @param {string} s @param {PyValue} p @param {PyValue | undefined} start
   * @param {PyValue | undefined} end @param {boolean} last
   */
  const search = (s, p, start, end, last) => {
    const sub = str(p);
    if (start === undefined && end === undefined) return last ? s.lastIndexOf(sub) : s.indexOf(sub);
    const { from, to, a, z } = span(s, start, end);
    if (to - from < cpLength(sub)) return -1;
    const at = last ? s.lastIndexOf(sub, z - sub.length) : s.indexOf(sub, a);
    return at >= a && at + sub.length <= z ? at : -1;
  };
  /**
   * startswith() and endswith(): whether one of the affixes is at that end
   * of the part of `s` from `start` to `end`.
   * @param {string} s @param {PyValue} p @param {PyValue | undefined} start
   * @param {PyValue | undefined} end @param {boolean} atEnd
   */
  const tail = (s, p, start, end, atEnd) => {
    const all = affixes(p);
    if (start === undefined && end === undefined)
      return all.some((x) => (atEnd ? s.endsWith(x) : s.startsWith(x)));
    const { from, to, a, z } = span(s, start, end);
    return all.some(
      (x) => to - cpLength(x) >= from && (atEnd ? s.endsWith(x, z) : s.startsWith(x, a)),
    );
  };
  /** A padded string of `width` characters at least. @param {string} s @param {number} width */
  const padding = (s, width) => {
    const pad = Math.max(0, width - cpLength(s));
    textLength(s.length + pad * 2);
    return pad;
  };

  def(S, "upper", 0, 0, (/** @type {string} */ s) => s.toUpperCase());
  def(S, "lower", 0, 0, (/** @type {string} */ s) => s.toLowerCase());
  def(S, "capitalize", 0, 0, (/** @type {string} */ s) => {
    ascii(s, "capitalize");
    return s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase();
  });
  // These two change letter by letter, which takes its time on a long text.
  def(S, "title", 0, 0, (/** @type {string} */ s) => {
    spend(s.length);
    return ascii(s, "title")
      .toLowerCase()
      .replace(/(^|[^a-z])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  });
  def(S, "swapcase", 0, 0, (/** @type {string} */ s) => {
    spend(s.length);
    return ascii(s, "swapcase").replace(/[A-Za-z]/g, (c) =>
      c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(),
    );
  });
  def(S, "casefold", 0, 0, (/** @type {string} */ s) => ascii(s, "casefold").toLowerCase());
  def(S, "zfill", 1, 1, (/** @type {string} */ s, w) => {
    const sign = s[0] === "+" || s[0] === "-" ? s[0] : "";
    return sign + "0".repeat(padding(s, asSize(w, "zfill"))) + s.slice(sign.length);
  });
  def(S, "rjust", 1, 2, (/** @type {string} */ s, w, f) => {
    const pad = padding(s, asSize(w, "rjust"));
    return fill(f).repeat(pad) + s;
  });
  def(S, "ljust", 1, 2, (/** @type {string} */ s, w, f) => {
    const pad = padding(s, asSize(w, "ljust"));
    return s + fill(f).repeat(pad);
  });
  def(S, "center", 1, 2, (/** @type {string} */ s, w, f) => {
    const width = asSize(w, "center");
    const pad = padding(s, width);
    // CPython puts the odd character on the left when the width is odd.
    const left = Math.floor(pad / 2) + (pad & width & 1);
    return fill(f).repeat(left) + s + fill(f).repeat(pad - left);
  });
  def(S, "isascii", 0, 0, (/** @type {string} */ s) => !/[^\x00-\x7f]/.test(s));
  is("isdigit", (s) => /^[0-9]+$/.test(s));
  is("isdecimal", (s) => /^[0-9]+$/.test(s));
  is("isnumeric", (s) => /^[0-9]+$/.test(s));
  is("isalpha", (s) => /^[A-Za-z]+$/.test(s));
  is("isalnum", (s) => /^[A-Za-z0-9]+$/.test(s));
  is("isspace", (s) => /^[\t-\r\x1c-\x20]+$/.test(s));
  is("isprintable", (s) => /^[\x20-\x7e]*$/.test(s));
  // Two tests each, so that a long string is read twice and not once for every letter.
  is("isupper", (s) => /[A-Z]/.test(s) && !/[a-z]/.test(s));
  is("islower", (s) => /[a-z]/.test(s) && !/[A-Z]/.test(s));
  is("isidentifier", (s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s));
  def(S, "istitle", 0, 0, (/** @type {string} */ s) => {
    let cased = false;
    let any = false;
    for (const c of ascii(s, "istitle")) {
      const upper = c >= "A" && c <= "Z";
      const lower = c >= "a" && c <= "z";
      if ((upper && cased) || (lower && !cased)) return false;
      cased = upper || lower;
      any = any || upper;
    }
    return any;
  });
  def(S, "removeprefix", 1, 1, (/** @type {string} */ s, p) =>
    s.startsWith(str(p)) ? s.slice(str(p).length) : s,
  );
  def(S, "removesuffix", 1, 1, (/** @type {string} */ s, p) =>
    str(p) !== "" && s.endsWith(str(p)) ? s.slice(0, -str(p).length) : s,
  );
  def(
    S,
    "expandtabs",
    0,
    1,
    (/** @type {string} */ s, n) => {
      const tab = n === undefined ? 8 : asSize(n, "expandtabs");
      if (tab > 0) textLength(s.length + occurrences(s, "\t") * tab);
      let out = "";
      let col = 0;
      for (const c of s) {
        if (c === "\t") {
          const pad = tab > 0 ? tab - (col % tab) : 0;
          out += " ".repeat(pad);
          col += pad;
        } else {
          out += c;
          col = c === "\n" || c === "\r" ? 0 : col + 1;
        }
      }
      return out;
    },
    ["tabsize"],
  );
  def(
    S,
    "splitlines",
    0,
    1,
    (/** @type {string} */ s, keep) => {
      const out = [];
      const re = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/g;
      let from = 0;
      for (const m of s.matchAll(re)) {
        const end = /** @type {number} */ (m.index) + m[0].length;
        out.push(s.slice(from, keep !== undefined && truthy(keep) ? end : m.index));
        if (out.length > LIMITS.items) roomFor(out.length);
        from = end;
      }
      if (from < s.length) out.push(s.slice(from));
      spend(out.length);
      return out;
    },
    ["keepends"],
  );
  def(S, "partition", 1, 1, (/** @type {string} */ s, sep) => {
    if (str(sep) === "") throw new PyError("ValueError", "empty separator");
    const at = s.indexOf(sep);
    return new PyTuple(at < 0 ? [s, "", ""] : [s.slice(0, at), sep, s.slice(at + sep.length)]);
  });
  def(S, "rpartition", 1, 1, (/** @type {string} */ s, sep) => {
    if (str(sep) === "") throw new PyError("ValueError", "empty separator");
    const at = s.lastIndexOf(sep);
    return new PyTuple(at < 0 ? ["", "", s] : [s.slice(0, at), sep, s.slice(at + sep.length)]);
  });
  def(
    S,
    "rsplit",
    0,
    2,
    (/** @type {string} */ s, sep, max) => {
      const limit = max === undefined ? -1 : asSize(max, "rsplit");
      if (sep === undefined || sep === null) return splitWhitespace(s, limit, true);
      if (str(sep) === "") throw new PyError("ValueError", "empty separator");
      const parts = splitBy(s, sep);
      if (limit < 0 || parts.length <= limit + 1) return parts;
      const keep = parts.length - limit;
      return [parts.slice(0, keep).join(sep), ...parts.slice(keep)];
    },
    ["sep", "maxsplit"],
  );
  def(
    S,
    "split",
    0,
    2,
    (/** @type {string} */ s, sep, max) => {
      const limit = max === undefined ? -1 : asSize(max, "split");
      if (sep === undefined || sep === null) return splitWhitespace(s, limit, false);
      if (str(sep) === "") throw new PyError("ValueError", "empty separator");
      const parts = splitBy(s, sep);
      if (limit < 0 || parts.length <= limit + 1) return parts;
      return [...parts.slice(0, limit), parts.slice(limit).join(sep)];
    },
    ["sep", "maxsplit"],
  );
  def(S, "rfind", 1, 3, (/** @type {string} */ s, p, a, z) =>
    BigInt(cpIndex(s, search(s, p, a, z, true))),
  );
  def(S, "find", 1, 3, (/** @type {string} */ s, p, a, z) =>
    BigInt(cpIndex(s, search(s, p, a, z, false))),
  );
  def(S, "index", 1, 3, (/** @type {string} */ s, p, a, z) => found(s, search(s, p, a, z, false)));
  def(S, "rindex", 1, 3, (/** @type {string} */ s, p, a, z) => found(s, search(s, p, a, z, true)));
  def(S, "strip", 0, 1, (/** @type {string} */ s, c) => stripChars(s, c, true, true));
  def(S, "lstrip", 0, 1, (/** @type {string} */ s, c) => stripChars(s, c, true, false));
  def(S, "rstrip", 0, 1, (/** @type {string} */ s, c) => stripChars(s, c, false, true));
  def(S, "join", 1, 1, (/** @type {string} */ s, it) => {
    const items = iterate(it);
    let total = Math.max(0, items.length - 1) * s.length;
    items.forEach((x, i) => {
      if (typeof x !== "string")
        throw new PyError(
          "TypeError",
          `sequence item ${i}: expected str instance, ${typeName(x)} found`,
        );
      total += x.length;
    });
    textLength(total);
    return items.join(s);
  });
  def(S, "replace", 2, 3, (/** @type {string} */ s, a, c, n) =>
    replaceCount(s, str(a), str(c), n === undefined ? -1 : asSize(n, "replace")),
  );
  def(S, "startswith", 1, 3, (/** @type {string} */ s, p, a, z) => tail(s, p, a, z, false));
  def(S, "endswith", 1, 3, (/** @type {string} */ s, p, a, z) => tail(s, p, a, z, true));
  def(S, "count", 1, 3, (/** @type {string} */ s, p, start, end) => {
    const sub = str(p);
    if (start === undefined && end === undefined)
      return BigInt(sub === "" ? cpLength(s) + 1 : occurrences(s, sub));
    const { from, to, a, z } = span(s, start, end);
    if (to - from < cpLength(sub)) return 0n;
    return BigInt(sub === "" ? to - from + 1 : occurrences(s.slice(a, z), sub));
  });
  defFree(S, "format", (s, args, kw) =>
    strFormat(s, args, (name) => {
      const v = kw.get(name);
      if (v === undefined) throw new PyError("KeyError", pyRepr(name));
      return v;
    }),
  );
  // The names of the fields are keys of the one argument, a dict as a rule.
  def(S, "format_map", 1, 1, (/** @type {string} */ s, mapping) =>
    strFormat(s, null, (name) => subscript(mapping, name)),
  );
}

{
  /**
   * A position for insert() and for the bounds of index(): negative counts
   * from the end, and anything beyond an end is that end.
   * @param {PyValue | undefined} v @param {number} n @param {number} dflt
   */
  const clamp = (v, n, dflt) => {
    if (v === undefined) return dflt;
    let k = asInt(v, "index");
    if (k < 0n) k += BigInt(n);
    return k < 0n ? 0 : k > BigInt(n) ? n : Number(k);
  };
  /** @param {string} what @param {(self: any) => PyValue[]} items */
  const sequence = (what, items) => {
    const of = METHODS[what];
    def(of, "index", 1, 3, (self, x, start, stop) => {
      const all = items(self);
      const from = clamp(start, all.length, 0);
      const to = clamp(stop, all.length, all.length);
      spend((to - from) >> 1);
      for (let k = from; k < to; k++) if (itemEq(all[k], x)) return BigInt(k);
      throw new PyError(
        "ValueError",
        what === "list" ? `${pyRepr(x)} is not in list` : "tuple.index(x): x not in tuple",
      );
    });
    def(of, "count", 1, 1, (self, x) => {
      const all = items(self);
      spend(all.length >> 1);
      return BigInt(all.filter((v) => itemEq(v, x)).length);
    });
  };
  sequence("list", (self) => self);
  sequence("tuple", (self) => self.items);

  const L = METHODS.list;
  def(L, "append", 1, 1, (/** @type {PyValue[]} */ self, x) => {
    itemCount(self.length + 1);
    self.push(x);
    return null;
  });
  def(L, "extend", 1, 1, (/** @type {PyValue[]} */ self, it) => {
    const items = iterate(it);
    itemCount(self.length + items.length);
    for (const x of items) self.push(x);
    return null;
  });
  def(L, "insert", 2, 2, (/** @type {PyValue[]} */ self, i, x) => {
    const at = asSize(i, "insert");
    itemCount(self.length + 1);
    self.splice(clamp(BigInt(at), self.length, 0), 0, x);
    return null;
  });
  def(L, "pop", 0, 1, (/** @type {PyValue[]} */ self, i) => {
    let k = i === undefined ? -1n : BigInt(asSize(i, "pop"));
    if (self.length === 0) throw new PyError("IndexError", "pop from empty list");
    if (k < 0n) k += BigInt(self.length);
    if (k < 0n || k >= BigInt(self.length))
      throw new PyError("IndexError", "pop index out of range");
    spend((self.length - Number(k)) >> 3);
    return self.splice(Number(k), 1)[0];
  });
  def(L, "remove", 1, 1, (/** @type {PyValue[]} */ self, x) => {
    spend(self.length >> 1);
    const k = self.findIndex((v) => itemEq(v, x));
    if (k < 0) throw new PyError("ValueError", "list.remove(x): x not in list");
    self.splice(k, 1);
    return null;
  });
  def(L, "clear", 0, 0, (/** @type {PyValue[]} */ self) => {
    self.length = 0;
    return null;
  });
  def(L, "reverse", 0, 0, (/** @type {PyValue[]} */ self) => {
    spend(self.length >> 2);
    self.reverse();
    return null;
  });
  def(L, "copy", 0, 0, (/** @type {PyValue[]} */ self) => {
    spend(self.length >> 2);
    return [...self];
  });
  def(
    L,
    "sort",
    0,
    0,
    (/** @type {PyValue[]} */ self, key, reverse) => {
      const sorted = sortItems([...self], key ?? null, reverse !== undefined && truthy(reverse));
      for (let k = 0; k < sorted.length; k++) self[k] = sorted[k].v;
      self.length = sorted.length;
      return null;
    },
    ["key", "reverse"],
  );
}

{
  const D = METHODS.dict;
  def(D, "get", 1, 2, (/** @type {PyDict} */ self, k, d) =>
    self.has(k) ? (self.get(k) ?? null) : d === undefined ? null : d,
  );
  def(D, "keys", 0, 0, (/** @type {PyDict} */ self) => new PyView("dict_keys", self));
  def(D, "values", 0, 0, (/** @type {PyDict} */ self) => new PyView("dict_values", self));
  def(D, "items", 0, 0, (/** @type {PyDict} */ self) => new PyView("dict_items", self));
  def(D, "pop", 1, 2, (/** @type {PyDict} */ self, k, d) => {
    // An empty dict has nothing to look for: Python does not hash the key.
    if (self.map.size === 0 || !self.has(k)) {
      if (d === undefined) throw new PyError("KeyError", pyRepr(k));
      return d;
    }
    const v = self.get(k) ?? null;
    self.delete(k);
    return v;
  });
  // A method of the class, which Python lets a dict call as well.
  def(D, "fromkeys", 1, 2, (_self, keys, value) => fromKeys(keys, value));
  def(D, "popitem", 0, 0, (/** @type {PyDict} */ self) => {
    // The last key is found by walking to it.
    spend(self.map.size >> 4);
    /** @type {string | undefined} */
    let last;
    for (const key of self.map.keys()) last = key;
    if (last === undefined) throw new PyError("KeyError", "'popitem(): dictionary is empty'");
    const [k, v] = /** @type {[PyValue, PyValue]} */ (self.map.get(last));
    self.map.delete(last);
    return new PyTuple([k, v]);
  });
  def(D, "setdefault", 1, 2, (/** @type {PyDict} */ self, k, d) => {
    if (!self.has(k)) self.set(k, d ?? null);
    return self.get(k) ?? null;
  });
  defFree(D, "update", (/** @type {PyDict} */ self, args, kwargs) => {
    if (args.length > 1)
      throw new PyError("TypeError", `update expected at most 1 argument, got ${args.length}`);
    if (args.length === 1) fillDict(self, args[0]);
    for (const [k, v] of kwargs) self.set(k, v);
    return null;
  });
  def(D, "clear", 0, 0, (/** @type {PyDict} */ self) => {
    self.map.clear();
    return null;
  });
  def(D, "copy", 0, 0, (/** @type {PyDict} */ self) => {
    const d = new PyDict();
    fillDict(d, self);
    return d;
  });

  def(METHODS.view, "isdisjoint", 1, 1, (/** @type {PyView} */ self, other) => {
    // Python walks the other one, or this one when the other is a longer set
    // or view: which is walked decides whether an item must be hashed.
    if (other instanceof PySet && other.map.size > self.dict.map.size)
      return self.list().every((v) => !other.has(v));
    if (other instanceof PyView && other.kind !== "dict_values")
      if (other.dict.map.size > self.dict.map.size)
        return self.list().every((v) => !viewHas(other, v));
    return members(other).every((v) => !viewHas(self, v));
  });
}

{
  const both = [METHODS.set, METHODS.frozenset];
  const M = METHODS.set;
  /** A set with the items of something walkable. @param {PyValue} v */
  const setOf = (v) => (v instanceof PySet ? v : makeSet(false, v));
  /** A new set of the kind `self` is, with these items. @param {PySet} self @param {Iterable<PyValue>} items */
  const like = (self, items) => {
    const s = new PySet(self.frozen);
    for (const v of items) s.add(v);
    return s;
  };
  /** @param {PySet} self @param {PyValue[]} others */
  const union = (self, others) => {
    const s = like(self, self.members());
    for (const o of others) for (const v of members(o)) s.add(v);
    return s;
  };
  /** @param {PySet} self @param {PyValue[]} others */
  const intersection = (self, others) => {
    let result = self;
    for (const o of others) {
      if (o instanceof PySet) result = intersectSets(result, o);
      else {
        // Of two equal items, such as 1 and True, the one walked over is kept.
        // Python stops walking once it has as many items as the set holds:
        // what comes after is not looked at, so it need not be hashable.
        const out = new PySet(self.frozen);
        for (const v of members(o)) {
          if (!result.map.has(PyDict.keyOf(v))) continue;
          out.add(v);
          if (out.map.size >= result.map.size) break;
        }
        result = out;
      }
    }
    return result === self ? like(self, self.members()) : result;
  };
  /** @param {PySet} self @param {PyValue[]} others */
  const difference = (self, others) => {
    const sets = others.map(setOf);
    spend(self.map.size);
    return like(
      self,
      self.members().filter((v) => !sets.some((o) => o.has(v))),
    );
  };
  /** @param {PySet} self @param {PyValue} other */
  const symmetric = (self, other) => {
    const o = setOf(other);
    spend(self.map.size + o.map.size);
    return like(self, [
      ...self.members().filter((v) => !o.has(v)),
      ...o.members().filter((v) => !self.has(v)),
    ]);
  };
  /** Puts the items of `from` in the place of those of `self`. @param {PySet} self @param {PySet} from */
  const become = (self, from) => {
    const items = from.members();
    self.map.clear();
    for (const v of items) self.add(v);
    return null;
  };
  /**
   * A method that takes any number of things to walk, and none by name.
   * @param {Methods | Methods[]} of
   * @param {string} name
   * @param {(self: PySet, others: PyValue[]) => PyValue} run
   */
  const several = (of, name, run) =>
    defFree(of, name, (self, others, kwargs) => {
      if (kwargs.size > 0)
        throw new PyError("TypeError", `${typeName(self)}.${name}() takes no keyword arguments`);
      return run(self, others);
    });
  several(both, "union", union);
  several(both, "intersection", intersection);
  several(both, "difference", difference);
  def(both, "symmetric_difference", 1, 1, (self, o) => symmetric(self, o));
  def(both, "issubset", 1, 1, (/** @type {PySet} */ self, o) =>
    // Of something that is not a set, Python (3.12 and later) keeps what the
    // two share and counts it, which stops as soon as nothing is missing.
    o instanceof PySet ? isSubset(self, o) : intersection(self, [o]).map.size === self.map.size,
  );
  def(both, "issuperset", 1, 1, (/** @type {PySet} */ self, o) =>
    // Of something that is not a set, Python (3.11 and later) looks the items
    // up one by one and stops at the first that is missing.
    o instanceof PySet ? isSubset(o, self) : members(o).every((v) => self.map.has(PyDict.keyOf(v))),
  );
  def(both, "isdisjoint", 1, 1, (/** @type {PySet} */ self, o) =>
    members(o).every((v) => !self.map.has(PyDict.keyOf(v))),
  );
  def(both, "copy", 0, 0, (/** @type {PySet} */ self) =>
    self.frozen ? self : like(self, self.members()),
  );
  def(M, "add", 1, 1, (/** @type {PySet} */ self, x) => {
    self.add(x);
    return null;
  });
  def(M, "discard", 1, 1, (/** @type {PySet} */ self, x) => {
    self.delete(x);
    return null;
  });
  def(M, "remove", 1, 1, (/** @type {PySet} */ self, x) => {
    if (!self.delete(x)) throw new PyError("KeyError", pyRepr(x));
    return null;
  });
  def(M, "pop", 0, 0, (/** @type {PySet} */ self) => {
    if (self.map.size === 0) throw new PyError("KeyError", "'pop from an empty set'");
    // Which item comes out of a set of several is its order.
    if (self.map.size > 1) throw new PyError("TypeError", SET_ORDER);
    const [v] = self.members();
    self.map.clear();
    return v;
  });
  def(M, "clear", 0, 0, (/** @type {PySet} */ self) => {
    self.map.clear();
    return null;
  });
  several(M, "update", (self, others) => become(self, union(self, others)));
  several(M, "intersection_update", (self, others) => become(self, intersection(self, others)));
  several(M, "difference_update", (self, others) => become(self, difference(self, others)));
  def(M, "symmetric_difference_update", 1, 1, (self, o) => become(self, symmetric(self, o)));
}

{
  def(METHODS.int, "bit_length", 0, 0, (/** @type {bigint | boolean} */ self) => {
    const v = BigInt(self);
    spend(intBits(v) >> 7);
    return BigInt(v === 0n ? 0 : (v < 0n ? -v : v).toString(2).length);
  });
  def(METHODS.int, "conjugate", 0, 0, (/** @type {bigint | boolean} */ self) => BigInt(self));
  // Since Python 3.12, so that an int answers what a float does.
  def(METHODS.int, "is_integer", 0, 0, () => true);
  def(METHODS.float, "conjugate", 0, 0, (/** @type {number} */ self) => self);
  def(METHODS.float, "is_integer", 0, 0, (/** @type {number} */ self) => Number.isInteger(self));
}

/** @param {string} name */
function checkName(name) {
  if (name.startsWith("__")) throw new PyError("XacroError", `Use of invalid name(s): ${name}`);
}

// How deep the evaluator is: in the tree of one expression, in lambda
// calls, and in expressions that need one another's value.
let level = 0;
let calls = 0;
let nesting = 0;

/** Whether a value can be walked over. @param {PyValue} v */
const isIterable = (v) =>
  typeof v === "string" ||
  Array.isArray(v) ||
  v instanceof PyTuple ||
  v instanceof PyDict ||
  v instanceof PySet ||
  v instanceof PyView;

/**
 * The names that the "for" clauses of a comprehension bind. Found once for
 * a node: a comprehension inside a loop runs again and again.
 * @type {WeakMap<Node, Set<string>>}
 */
const OWN_NAMES = new WeakMap();

/** @param {Extract<Node, { k: "comp" }>} node */
function ownNames(node) {
  let own = OWN_NAMES.get(node);
  if (own === undefined) {
    own = new Set();
    /** @type {import("./pyexpr.js").Target[]} */
    const todo = node.clauses.map((c) => c.target);
    for (let t = todo.pop(); t !== undefined; t = todo.pop()) {
      if (typeof t === "string") own.add(t);
      else for (const part of t) todo.push(part);
    }
    OWN_NAMES.set(node, own);
  }
  return own;
}

/**
 * Binds a comprehension's names to one item, unpacking like Python.
 * @param {import("./pyexpr.js").Target} target
 * @param {PyValue} item
 * @param {Map<string, PyValue>} vars
 */
function bind(target, item, vars) {
  if (typeof target === "string") {
    checkName(target);
    vars.set(target, item);
    return;
  }
  if (!isIterable(item))
    throw new PyError("TypeError", `cannot unpack non-iterable ${typeName(item)} object`);
  const items = iterate(item);
  if (items.length < target.length)
    throw new PyError(
      "ValueError",
      `not enough values to unpack (expected ${target.length}, got ${items.length})`,
    );
  if (items.length > target.length)
    throw new PyError("ValueError", `too many values to unpack (expected ${target.length})`);
  // Each name bound is work, of which a loop may do much while it counts one step.
  spend(target.length >> 1);
  target.forEach((t, i) => bind(t, items[i], vars));
}

/** @typedef {Extract<Node, { k: "attr" | "sub" | "slice" | "call" }>} Postfix */

/** @param {Node} n @returns {n is Postfix} */
const isPostfix = (n) => n.k === "attr" || n.k === "sub" || n.k === "slice" || n.k === "call";

/**
 * Evaluate an expression AST.
 * @param {Node} node
 * @param {Scope} scope
 * @returns {PyValue}
 */
export function evaluate(node, scope) {
  if (node.k === "const") {
    // A constant is little work, but a list of a hundred thousand of them
    // that a loop builds again and again is much: four make a step.
    spend(0.25);
    return node.v;
  }
  spend();
  if (level >= LIMITS.nesting)
    throw new PyError("RecursionError", "maximum recursion depth exceeded");
  level++;
  try {
    switch (node.k) {
      case "name": {
        checkName(node.id);
        // To find a name is to compare it, which takes as long as the name is.
        if (node.id.length > 2047) spend(node.id.length >> 11);
        const v = scope.lookup(node.id);
        if (v === NOT_FOUND) throw new PyError("NameError", `name '${node.id}' is not defined`);
        return v;
      }
      case "tuple":
        return new PyTuple(node.items.map((x) => evaluate(x, scope)));
      case "list":
        return node.items.map((x) => evaluate(x, scope));
      case "dict": {
        const d = new PyDict();
        node.keys.forEach((k, i) => d.set(evaluate(k, scope), evaluate(node.values[i], scope)));
        return d;
      }
      case "comp":
        return comprehension(node, scope);
      case "lambda":
        return lambda(node, scope);
      case "attr":
      case "sub":
      case "slice":
      case "call": {
        // a.b[0](x) leans to the left: go down to where it starts and take
        // each step on the way back, so that a long chain is not a deep one.
        /** @type {Postfix[]} */
        const chain = [];
        /** @type {Node} */
        let n = node;
        while (isPostfix(n)) {
          chain.push(n);
          n = n.k === "call" ? n.fn : n.obj;
        }
        let v = evaluate(n, scope);
        for (let i = chain.length - 1; i >= 0; i--) {
          if (i > 0) spend();
          v = postfix(chain[i], v, scope);
        }
        return v;
      }
      case "unary":
        return unary(node.op, evaluate(node.x, scope));
      case "not":
        return !truthy(evaluate(node.x, scope));
      case "bin": {
        if (node.a.k !== "bin")
          return binary(node.op, evaluate(node.a, scope), evaluate(node.b, scope));
        // a + b + c + ... leans to the left in the same way.
        /** @type {Extract<Node, { k: "bin" }>[]} */
        const chain = [];
        /** @type {Node} */
        let n = node;
        while (n.k === "bin") {
          chain.push(n);
          n = n.a;
        }
        let v = evaluate(n, scope);
        for (let i = chain.length - 1; i >= 0; i--) {
          if (i > 0) spend();
          v = binary(chain[i].op, v, evaluate(chain[i].b, scope));
        }
        return v;
      }
      case "bool": {
        let v = evaluate(node.items[0], scope);
        for (let i = 1; i < node.items.length; i++) {
          if (node.op === "and" ? !truthy(v) : truthy(v)) return v;
          v = evaluate(node.items[i], scope);
        }
        return v;
      }
      case "if": {
        // "a if p else b if q else c" is a chain to the right.
        /** @type {Node} */
        let n = node;
        while (n.k === "if") {
          spend();
          n = truthy(evaluate(n.test, scope)) ? n.body : n.orelse;
        }
        return evaluate(n, scope);
      }
      case "cmp": {
        let left = evaluate(node.first, scope);
        for (const [op, n] of node.rest) {
          const right = evaluate(n, scope);
          if (!compare(op, left, right)) return false;
          left = right;
        }
        return true;
      }
    }
  } finally {
    level--;
  }
}

/**
 * @param {Extract<Node, { k: "comp" }>} node
 * @param {Scope} scope
 * @returns {PyValue}
 */
function comprehension(node, scope) {
  // One scope for the whole comprehension; the first iterable is
  // evaluated outside it, as in Python.
  /** @type {Map<string, PyValue>} */
  const vars = new Map();
  // Every name a "for" binds belongs to the comprehension from its start:
  // read before it has a value, it is not the name of the same spelling outside.
  const own = ownNames(node);
  /** @type {Scope} */
  const inner = {
    lookup: (name) => {
      const v = vars.get(name);
      if (v !== undefined) return v;
      if (own.has(name))
        throw new PyError(
          "UnboundLocalError",
          `cannot access local variable '${name}' where it is not associated with a value`,
        );
      return scope.lookup(name);
    },
  };
  /** @type {PyValue[]} */
  const out = [];
  const d = new PyDict();
  /** @param {number} i */
  const run = (i) => {
    if (i === node.clauses.length) {
      if (node.kind === "dict")
        d.set(evaluate(node.elt, inner), evaluate(/** @type {Node} */ (node.value), inner));
      else {
        roomFor(out.length + 1);
        out.push(evaluate(node.elt, inner));
      }
      return;
    }
    const c = node.clauses[i];
    for (const item of walk(evaluate(c.iter, i === 0 ? scope : inner))) {
      spend();
      bind(c.target, item, vars);
      if (c.ifs.every((cond) => truthy(evaluate(cond, inner)))) run(i + 1);
    }
  };
  run(0);
  // A generator expression is evaluated at once and given as a list.
  return node.kind === "dict" ? d : out;
}

/**
 * @param {Extract<Node, { k: "lambda" }>} node
 * @param {Scope} scope
 * @returns {PyValue}
 */
function lambda(node, scope) {
  const params = node.params.map((q) => {
    checkName(q.name);
    return { name: q.name, def: q.def === null ? undefined : evaluate(q.def, scope) };
  });
  // A set, and no search through the list: a lambda may have many parameters.
  const known = new Set(params.map((q) => q.name));
  return new PyFunction("<lambda>", (args, kwargs) => {
    if (args.length > params.length)
      throw new PyError(
        "TypeError",
        `<lambda>() takes ${params.length} positional argument${params.length === 1 ? "" : "s"} but ${args.length} ${args.length === 1 ? "was" : "were"} given`,
      );
    /** @type {Map<string, PyValue>} */
    const vars = new Map();
    args.forEach((a, i) => vars.set(params[i].name, a));
    for (const [k, v] of kwargs) {
      if (!known.has(k))
        throw new PyError("TypeError", `<lambda>() got an unexpected keyword argument '${k}'`);
      if (vars.has(k))
        throw new PyError("TypeError", `<lambda>() got multiple values for argument '${k}'`);
      vars.set(k, v);
    }
    const missing = [];
    for (const q of params) {
      if (vars.has(q.name)) continue;
      if (q.def === undefined) missing.push(`'${q.name}'`);
      else vars.set(q.name, q.def);
    }
    if (missing.length > 0)
      throw new PyError(
        "TypeError",
        `<lambda>() missing ${missing.length} required positional argument${missing.length === 1 ? "" : "s"}: ${missing.join(" and ")}`,
      );
    // A call is a step, and so is every second parameter it has bound.
    spend(1 + (params.length >> 1));
    if (calls >= LIMITS.calls)
      throw new PyError("RecursionError", "maximum recursion depth exceeded");
    // The body is a tree of its own: its depth is counted from the start.
    const outer = level;
    level = 0;
    calls++;
    try {
      return evaluate(node.body, {
        lookup: (name) => {
          const v = vars.get(name);
          return v === undefined ? scope.lookup(name) : v;
        },
      });
    } finally {
      calls--;
      level = outer;
    }
  });
}

/**
 * obj.name
 * @param {PyValue} obj
 * @param {string} name
 * @returns {PyValue}
 */
function attribute(obj, name) {
  checkName(name);
  if (obj instanceof DotDict) {
    // A method of dict comes before a key of that name, as in Python.
    const m = METHODS.dict.get(name);
    if (m)
      return new PyFunction(name, (args, kwargs) => invoke(name, m, obj, args, kwargs)).ofValue(
        typeName(obj),
      );
    const entry = obj.map.get(PyDict.keyOf(name));
    if (!entry) throw new PyError("AttributeError", `The yaml dictionary has no key '${name}'`);
    return yamlWrap(entry[1]);
  }
  if (obj instanceof PyClass) return classAttr(obj, name);
  if (obj instanceof PyModule || (obj !== null && typeof obj === "object" && "getAttr" in obj))
    return /** @type {import("./pyvalue.js").PyObject} */ (obj).getAttr(name);
  return method(obj, name);
}

/**
 * One step of a.b, a[i], a[i:j] or a(x), with `a` already evaluated.
 * @param {Postfix} node
 * @param {PyValue} obj
 * @param {Scope} scope
 * @returns {PyValue}
 */
function postfix(node, obj, scope) {
  switch (node.k) {
    case "attr":
      return attribute(obj, node.name);
    case "sub":
      return subscript(obj, evaluate(node.index, scope));
    case "slice": {
      /** @param {Node | null} n */
      const part = (n) => (n === null ? null : evaluate(n, scope));
      const lo = part(node.lo);
      const hi = part(node.hi);
      // A slice of a sequence, and to a dict a key like any other (since Python 3.12).
      return subscript(obj, new PySlice(lo, hi, part(node.step)));
    }
    case "call": {
      const args = node.args.map((a) => evaluate(a, scope));
      /** @type {Map<string, PyValue>} */
      const kwargs = new Map();
      for (const [k, v] of node.kwargs) {
        if (k.length > 2047) spend(k.length >> 11);
        kwargs.set(k, evaluate(v, scope));
      }
      return callValue(obj, args, kwargs);
    }
  }
}

/**
 * `a is b`. Numbers and text are one object when they are equal, which
 * holds for what CPython keeps once (small ints, constants, names); other
 * values are one object when they are.
 * @param {PyValue} a
 * @param {PyValue} b
 */
function same(a, b) {
  // Python goes by whether two nans are one object, which is not known here.
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b))
    throw new PyError("TypeError", NAN_IDENTITY);
  // There is one empty tuple in all of Python.
  if (isEmptyTuple(a) && isEmptyTuple(b)) return true;
  return a === b;
}

/** @param {PyValue} v */
const isEmptyTuple = (v) => v instanceof PyTuple && !(v instanceof PyRange) && v.items.length === 0;

/**
 * @param {string} op
 * @param {PyValue} a
 * @param {PyValue} b
 */
function compare(op, a, b) {
  switch (op) {
    case "==":
      return pyEq(a, b);
    case "!=":
      return !pyEq(a, b);
    case "in":
    case "not in": {
      let r;
      if (typeof b === "string") {
        if (typeof a !== "string")
          throw new PyError(
            "TypeError",
            `'in <string>' requires string as left operand, not ${typeName(a)}`,
          );
        spend(b.length >> 5);
        r = b.includes(a);
      } else if (b instanceof PyDict || b instanceof PySet) r = b.has(a);
      else if (b instanceof PyView && b.kind !== "dict_values") r = viewHas(b, a);
      else {
        const items = Array.isArray(b)
          ? b
          : b instanceof PyTuple
            ? b.items
            : b instanceof PyView
              ? b.list()
              : null;
        if (items === null)
          throw new PyError("TypeError", `argument of type '${typeName(b)}' is not iterable`);
        spend(items.length >> 1);
        r = items.some((x) => itemEq(x, a));
      }
      return op === "in" ? r : !r;
    }
    case "is":
      return same(a, b);
    case "is not":
      return !same(a, b);
  }
  const sa = asSet(a);
  const sb = asSet(b);
  if (sa && sb) {
    // Sets are ordered by which holds the other, and two may hold neither.
    if (op === "<") return sa.map.size < sb.map.size && isSubset(sa, sb);
    if (op === "<=") return isSubset(sa, sb);
    if (op === ">") return sb.map.size < sa.map.size && isSubset(sb, sa);
    return isSubset(sb, sa);
  }
  const c = pyCompare(a, b, op);
  if (Number.isNaN(c)) return false;
  return op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
}

/**
 * Where a slice starts, how it steps and how many items it takes from a
 * sequence of `n`, as CPython's PySlice_AdjustIndices works it out.
 * @param {PySlice} sl
 * @param {number} n
 */
function sliceIndices(sl, n) {
  /** @param {PyValue} v */
  const part = (v) => {
    if (v === null) return null;
    if (typeof v === "bigint") return v;
    if (typeof v === "boolean") return v ? 1n : 0n;
    throw new PyError(
      "TypeError",
      "slice indices must be integers or None or have an __index__ method",
    );
  };
  const size = BigInt(n);
  const step = part(sl.step) ?? 1n;
  if (step === 0n) throw new PyError("ValueError", "slice step cannot be zero");
  const lo = part(sl.start);
  const hi = part(sl.stop);
  /** @param {bigint} v @param {bigint} low @param {bigint} high */
  const clamp = (v, low, high) => {
    const w = v < 0n ? v + size : v;
    return w < low ? low : w > high ? high : w;
  };
  const up = step > 0n;
  const start =
    lo === null ? (up ? 0n : size - 1n) : clamp(lo, up ? 0n : -1n, up ? size : size - 1n);
  const stop = hi === null ? (up ? size : -1n) : clamp(hi, up ? 0n : -1n, up ? size : size - 1n);
  const span = up ? stop - start : start - stop;
  const stride = up ? step : -step;
  const count = span <= 0n ? 0 : Number((span - 1n) / stride + 1n);
  // A step beyond the sequence takes one item at most.
  const far = BigInt(n + 1);
  const by = step > far ? n + 1 : step < -far ? -(n + 1) : Number(step);
  return { start: Number(start), stop: Number(stop), step: by, exactStep: step, count };
}

/**
 * obj[slice]
 * @param {PyValue} obj
 * @param {PySlice} sl
 * @returns {PyValue}
 */
function sliceOf(obj, sl) {
  if (typeof obj === "string") {
    if (!astral(obj)) {
      const { start, step, count } = sliceIndices(sl, obj.length);
      textLength(count);
      if (step === 1) return obj.slice(start, start + count);
      let out = "";
      for (let k = 0, at = start; k < count; k++, at += step) out += obj[at];
      return out;
    }
    const chars = iterate(obj);
    const { start, step, count } = sliceIndices(sl, chars.length);
    let out = "";
    for (let k = 0, at = start; k < count; k++, at += step) out += chars[at];
    return out;
  }
  const seq = Array.isArray(obj) ? obj : obj instanceof PyTuple ? obj.items : null;
  if (seq === null)
    throw new PyError("TypeError", `'${typeName(obj)}' object is not subscriptable`);
  const { start, stop, step, exactStep, count } = sliceIndices(sl, seq.length);
  itemCount(count);
  /** @type {PyValue[]} */
  const out = [];
  for (let k = 0, at = start; k < count; k++, at += step) out.push(seq[at]);
  if (obj instanceof PyRange)
    return new PyRange(
      obj.start + BigInt(start) * obj.step,
      obj.start + BigInt(stop) * obj.step,
      obj.step * exactStep,
      out,
    );
  // The whole of a tuple is that tuple, as in Python; a list is copied.
  if (obj instanceof PyTuple) return count === seq.length && step === 1 ? obj : new PyTuple(out);
  // A slice of a list out of YAML is one too: its dicts keep their attributes.
  return obj instanceof YamlList ? YamlList.from(out) : out;
}

/** @param {PyValue} obj @param {PyValue} idx @returns {PyValue} */
function subscript(obj, idx) {
  if (obj instanceof DotDict) {
    const entry = obj.map.get(PyDict.keyOf(idx));
    // xacro's wrapper answers a missing key as it answers a missing attribute.
    if (!entry)
      throw new PyError("AttributeError", `The yaml dictionary has no key '${pyStr(idx)}'`);
    return yamlWrap(entry[1]);
  }
  if (obj instanceof PyDict) {
    const v = obj.get(idx);
    if (v === undefined) throw new PyError("KeyError", pyRepr(idx));
    return v;
  }
  if (idx instanceof PySlice) return sliceOf(obj, idx);
  const text = typeof obj === "string";
  const seq = Array.isArray(obj) ? obj : obj instanceof PyTuple ? obj.items : null;
  if (!text && seq === null)
    throw new PyError("TypeError", `'${typeName(obj)}' object is not subscriptable`);
  if (typeof idx !== "bigint" && typeof idx !== "boolean")
    throw new PyError(
      "TypeError",
      `${typeName(obj)} indices must be integers, not ${typeName(idx)}`,
    );
  const n = text ? cpLength(obj) : /** @type {PyValue[]} */ (seq).length;
  let k = BigInt(idx);
  if (k < 0n) k += BigInt(n);
  if (k < 0n || k >= BigInt(n))
    throw new PyError("IndexError", `${typeName(obj)} index out of range`);
  if (text) return astral(obj) ? iterate(obj)[Number(k)] : obj[Number(k)];
  const item = /** @type {PyValue[]} */ (seq)[Number(k)];
  return obj instanceof YamlList ? yamlWrap(item) : item;
}

/**
 * A text without the white space at its two ends, as Python's str.strip()
 * knows white space: xacro strips an expression with it before reading it.
 * @param {string} s
 */
function pyStrip(s) {
  let a = 0;
  let z = s.length;
  while (a < z && isSpaceCode(s.charCodeAt(a))) a++;
  while (z > a && isSpaceCode(s.charCodeAt(z - 1))) z--;
  return s.slice(a, z);
}

/**
 * Parse and evaluate an expression string.
 * @param {string} src
 * @param {Scope} scope
 * @param {boolean} [strip] false for $(eval ...), which is read as it stands
 */
export const evalExpression = (src, scope, strip = true) => {
  const top = nesting === 0;
  if (top) {
    resetWalks();
    beginWork();
  } else if (nesting >= LIMITS.lazy)
    throw new PyError(
      "RecursionError",
      `maximum recursion depth exceeded: more than ${LIMITS.lazy} properties wait for one another's value`,
    );
  const outerLevel = level;
  const outerCalls = calls;
  level = 0;
  if (top) calls = 0;
  nesting++;
  try {
    // Reading an expression takes about as long as two steps for each character.
    spend(8 + 2 * src.length);
    // Python's eval(), which $(eval ...) is given to, skips the spaces and tabs in front.
    return evaluate(parseExpression(strip ? pyStrip(src) : src.replace(/^[ \t]+/, "")), scope);
  } catch (e) {
    // The engine's own "too deep" and "too big" are errors of the expression.
    throw top ? hostError(e) : e;
  } finally {
    nesting--;
    level = outerLevel;
    calls = outerCalls;
    if (top) endWork();
  }
};

export { floatRepr };
