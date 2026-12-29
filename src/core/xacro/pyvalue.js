// Python values as used by xacro expressions, with Python's semantics for
// the operations xacro files rely on. Python's int is arbitrary precision
// and distinct from float ("${6/3}" prints "2.0", "${2*3}" prints "6"), so
// ints are BigInts and floats are numbers. str() of a float follows
// Python's repr (shortest round-trip digits, "1e-05", "2.0").
//
// Mapping: int -> bigint, float -> number, bool -> boolean, str -> string,
// None -> null, list -> Array, tuple -> PyTuple, dict -> PyDict,
// callables -> PyFunction, namespaces -> objects with a `getAttr` method.

export class PyError extends Error {
  /**
   * @param {string} type Python exception class name, e.g. "TypeError"
   * @param {string} message
   */
  constructor(type, message) {
    super(`${type}: ${message}`);
    this.pyType = type;
    this.detail = message;
  }
}

export class PyTuple {
  /** @param {PyValue[]} items */
  constructor(items) {
    this.items = items;
  }
}

/** range(): iterates like a tuple, prints as "range(0, 3)". */
export class PyRange extends PyTuple {
  /**
   * @param {bigint} start
   * @param {bigint} stop
   * @param {bigint} step
   * @param {PyValue[]} items
   */
  constructor(start, stop, step, items) {
    super(items);
    this.start = start;
    this.stop = stop;
    this.step = step;
  }
}

/** A dict with Python key semantics for str, int, float and bool keys. */
export class PyDict {
  constructor() {
    /** @type {Map<string, [PyValue, PyValue]>} */
    this.map = new Map();
  }
  /**
   * @param {PyValue} k
   * @returns {string}
   */
  static keyOf(k) {
    if (typeof k === "string") return `s${k}`;
    if (typeof k === "bigint" || typeof k === "boolean") return `n${BigInt(k)}`;
    if (typeof k === "number") return Number.isInteger(k) ? `n${BigInt(k)}` : `f${k}`;
    if (k === null) return "None";
    if (k instanceof PyTuple) return `t(${k.items.map((x) => PyDict.keyOf(x)).join(",")})`;
    throw new PyError("TypeError", `unhashable type: '${typeName(k)}'`);
  }
  /** @param {PyValue} k @param {PyValue} v */
  set(k, v) {
    this.map.set(PyDict.keyOf(k), [k, v]);
  }
  /** @param {PyValue} k */
  has(k) {
    return this.map.has(PyDict.keyOf(k));
  }
  /** @param {PyValue} k @returns {PyValue | undefined} */
  get(k) {
    return this.map.get(PyDict.keyOf(k))?.[1];
  }
  keys() {
    return [...this.map.values()].map(([k]) => k);
  }
  values() {
    return [...this.map.values()].map(([, v]) => v);
  }
}

export class PyFunction {
  /**
   * @param {string} name
   * @param {(args: PyValue[], kwargs: Map<string, PyValue>) => PyValue} fn
   */
  constructor(name, fn) {
    this.name = name;
    this.fn = fn;
  }
}

/**
 * Anything with attributes (a module-like namespace, a dotified dict).
 * @typedef {{ getAttr(name: string): PyValue, pyName: string }} PyObject
 */

/**
 * @typedef {bigint | number | boolean | string | null | PyValue[] | PyTuple | PyDict
 *   | PyFunction | PyObject | import("./dom.js").XElement} PyValue
 */

/** @param {PyValue} v */
export function typeName(v) {
  if (v === null) return "NoneType";
  switch (typeof v) {
    case "bigint":
      return "int";
    case "number":
      return "float";
    case "boolean":
      return "bool";
    case "string":
      return "str";
  }
  if (Array.isArray(v)) return "list";
  if (v instanceof PyRange) return "range";
  if (v instanceof PyTuple) return "tuple";
  if (v instanceof PyDict) return "dict";
  if (v instanceof PyFunction) return "builtin_function_or_method";
  if ("getAttr" in v) return v.pyName;
  return "Element";
}

/** Shortest repr of a float, as Python prints it. @param {number} x */
export function floatRepr(x) {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const [mant, expS] = x.toExponential().split("e");
  const exp = Number(expS);
  const neg = mant.startsWith("-");
  const digits = mant.replace("-", "").replace(".", "");
  let s;
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    s = `${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  } else if (exp >= 0) {
    s =
      digits.length <= exp + 1
        ? `${digits}${"0".repeat(exp + 1 - digits.length)}.0`
        : `${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
  } else s = `0.${"0".repeat(-exp - 1)}${digits}`;
  return neg ? `-${s}` : s;
}

const NOT_PRINTABLE = /[\p{Zs}\p{Zl}\p{Zp}\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/u;

/** Python repr() of a str. @param {string} s */
export function strRepr(s) {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const c = /** @type {number} */ (ch.codePointAt(0));
    if (ch === "\\") out += "\\\\";
    else if (ch === q) out += `\\${q}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c < 0x20 || c === 0x7f) out += `\\x${c.toString(16).padStart(2, "0")}`;
    else if (c > 0x7f && NOT_PRINTABLE.test(ch)) {
      // Python escapes what str.isprintable() rejects: separators other than the
      // space, and control, format, surrogate, private and unassigned characters.
      if (c < 0x100) out += `\\x${c.toString(16).padStart(2, "0")}`;
      else if (c < 0x10000) out += `\\u${c.toString(16).padStart(4, "0")}`;
      else out += `\\U${c.toString(16).padStart(8, "0")}`;
    } else out += ch;
  }
  return out + q;
}

/** Python repr(). @param {PyValue} v @returns {string} */
export function pyRepr(v) {
  return typeof v === "string" ? strRepr(v) : pyStr(v, pyRepr);
}

/**
 * Python str().
 * @param {PyValue} v
 * @param {(v: PyValue) => string} [inner] how list items are shown (repr)
 * @returns {string}
 */
export function pyStr(v, inner = pyRepr) {
  if (v === null) return "None";
  switch (typeof v) {
    case "string":
      return v;
    case "bigint":
      return v.toString();
    case "number":
      return floatRepr(v);
    case "boolean":
      return v ? "True" : "False";
  }
  if (Array.isArray(v)) return `[${v.map(inner).join(", ")}]`;
  if (v instanceof PyRange)
    return `range(${v.start}, ${v.stop}${v.step === 1n ? "" : `, ${v.step}`})`;
  if (v instanceof PyTuple)
    return v.items.length === 1 ? `(${inner(v.items[0])},)` : `(${v.items.map(inner).join(", ")})`;
  if (v instanceof PyDict)
    return `{${[...v.map.values()].map(([k, x]) => `${inner(k)}: ${inner(x)}`).join(", ")}}`;
  if (v instanceof PyFunction) return `<built-in function ${v.name}>`;
  if ("getAttr" in v) return `<${v.pyName}>`;
  return `<DOM Element: ${v.name}>`;
}

/** Python truthiness. @param {PyValue} v */
export function truthy(v) {
  if (v === null) return false;
  switch (typeof v) {
    case "boolean":
      return v;
    case "bigint":
      return v !== 0n;
    case "number":
      return v !== 0;
    case "string":
      return v.length > 0;
  }
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof PyTuple) return v.items.length > 0;
  if (v instanceof PyDict) return v.map.size > 0;
  return true;
}

/** @param {PyValue} v @returns {v is bigint | number | boolean} */
export const isNumber = (v) =>
  typeof v === "bigint" || typeof v === "number" || typeof v === "boolean";

/** bool and int as bigint, float unchanged. @param {bigint | number | boolean} v */
const num = (v) => (typeof v === "boolean" ? (v ? 1n : 0n) : v);

/** @param {bigint | number | boolean} v */
export const toFloat = (v) => Number(num(v));

/** Python ==. @param {PyValue} a @param {PyValue} b @returns {boolean} */
export function pyEq(a, b) {
  if (isNumber(a) && isNumber(b)) {
    const x = num(a);
    const y = num(b);
    if (typeof x === "bigint" && typeof y === "bigint") return x === y;
    return Number(x) === Number(y);
  }
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (a === null || b === null) return a === b;
  const la = Array.isArray(a) ? a : null;
  const lb = Array.isArray(b) ? b : null;
  if (la && lb) return la.length === lb.length && la.every((x, k) => pyEq(x, lb[k]));
  if (a instanceof PyTuple && b instanceof PyTuple)
    return a.items.length === b.items.length && a.items.every((x, k) => pyEq(x, b.items[k]));
  if (a instanceof PyDict && b instanceof PyDict)
    return (
      a.map.size === b.map.size &&
      [...a.map.entries()].every(([k, [, v]]) => b.map.has(k) && pyEq(v, b.map.get(k)?.[1] ?? null))
    );
  return a === b;
}

/**
 * Python ordering: -1, 0 or 1; TypeError for unorderable types.
 * @param {PyValue} a
 * @param {PyValue} b
 * @param {string} op for the error message
 * @returns {number}
 */
export function pyCompare(a, b, op) {
  if (isNumber(a) && isNumber(b)) {
    const x = num(a);
    const y = num(b);
    if (typeof x === "bigint" && typeof y === "bigint") return x < y ? -1 : x > y ? 1 : 0;
    const fx = Number(x);
    const fy = Number(y);
    if (Number.isNaN(fx) || Number.isNaN(fy)) return NaN;
    return fx < fy ? -1 : fx > fy ? 1 : 0;
  }
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  const seqA = Array.isArray(a) ? a : a instanceof PyTuple ? a.items : null;
  const seqB = Array.isArray(b) ? b : b instanceof PyTuple ? b.items : null;
  if (seqA && seqB && Array.isArray(a) === Array.isArray(b)) {
    for (let k = 0; k < Math.min(seqA.length, seqB.length); k++)
      if (!pyEq(seqA[k], seqB[k])) return pyCompare(seqA[k], seqB[k], op);
    return Math.sign(seqA.length - seqB.length);
  }
  throw new PyError(
    "TypeError",
    `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`,
  );
}

/** @param {string} op @param {PyValue} a @param {PyValue} b @returns {never} */
const unsupported = (op, a, b) => {
  throw new PyError(
    "TypeError",
    `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`,
  );
};

/** Python float floor division and modulo (Objects/floatobject.c). @param {number} a @param {number} b */
function floatDivmod(a, b) {
  if (b === 0) throw new PyError("ZeroDivisionError", "division by zero");
  let mod = a % b;
  let div = (a - mod) / b;
  if (mod) {
    if (b < 0 !== mod < 0) {
      mod += b;
      div -= 1;
    }
  } else mod = b < 0 ? -0 : 0;
  let floordiv;
  if (div) {
    floordiv = Math.floor(div);
    if (div - floordiv > 0.5) floordiv += 1;
  } else floordiv = a / b < 0 ? -0 : 0;
  return { div: floordiv, mod };
}

/** @param {bigint} a @param {bigint} b */
function intDivmod(a, b) {
  if (b === 0n) throw new PyError("ZeroDivisionError", "division by zero");
  let q = a / b;
  let r = a % b;
  if (r !== 0n && r < 0n !== b < 0n) {
    q -= 1n;
    r += b;
  }
  return { div: q, mod: r };
}

/**
 * Binary arithmetic with Python semantics.
 * @param {string} op one of + - * / // % ** << >> & | ^
 * @param {PyValue} a
 * @param {PyValue} b
 * @returns {PyValue}
 */
export function binary(op, a, b) {
  if (isNumber(a) && isNumber(b)) {
    const x = num(a);
    const y = num(b);
    if (typeof x === "bigint" && typeof y === "bigint") {
      switch (op) {
        case "+":
          return x + y;
        case "-":
          return x - y;
        case "*":
          return x * y;
        case "/":
          if (y === 0n) throw new PyError("ZeroDivisionError", "division by zero");
          return Number(x) / Number(y);
        case "//":
          return intDivmod(x, y).div;
        case "%":
          return intDivmod(x, y).mod;
        case "**":
          if (y >= 0n) return x ** y;
          if (x === 0n) throw new PyError("ZeroDivisionError", "zero to a negative power");
          return Number(x) ** Number(y);
        case "<<":
          if (y < 0n) throw new PyError("ValueError", "negative shift count");
          return x << y;
        case ">>":
          if (y < 0n) throw new PyError("ValueError", "negative shift count");
          return x >> y;
        case "&":
          return x & y;
        case "|":
          return x | y;
        case "^":
          return x ^ y;
      }
    }
    const fx = Number(x);
    const fy = Number(y);
    switch (op) {
      case "+":
        return fx + fy;
      case "-":
        return fx - fy;
      case "*":
        return fx * fy;
      case "/":
        if (fy === 0) throw new PyError("ZeroDivisionError", "division by zero");
        return fx / fy;
      case "//":
        return floatDivmod(fx, fy).div;
      case "%":
        return floatDivmod(fx, fy).mod;
      case "**": {
        if (fx === 0 && fy < 0) throw new PyError("ZeroDivisionError", "zero to a negative power");
        if (fx < 0 && !Number.isInteger(fy))
          throw new PyError("ValueError", "complex results are not supported");
        const r = fx ** fy;
        if (!Number.isFinite(r) && Number.isFinite(fx) && Number.isFinite(fy))
          throw new PyError("OverflowError", "(34, 'Numerical result out of range')");
        return r;
      }
    }
    return unsupported(op, a, b);
  }
  if (op === "+") {
    if (typeof a === "string" && typeof b === "string") return a + b;
    if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
    if (a instanceof PyTuple && b instanceof PyTuple) return new PyTuple([...a.items, ...b.items]);
  }
  if (op === "*") {
    const rep = (/** @type {PyValue} */ s, /** @type {PyValue} */ k) => {
      if (typeof k !== "bigint" && typeof k !== "boolean") return undefined;
      const times = Math.max(0, Number(num(k)));
      if (typeof s === "string") return s.repeat(times);
      if (Array.isArray(s)) return Array.from({ length: times }, () => s).flat(1);
      if (s instanceof PyTuple)
        return new PyTuple(Array.from({ length: times }, () => s.items).flat(1));
      return undefined;
    };
    const r = rep(a, b) ?? rep(b, a);
    if (r !== undefined) return r;
  }
  if (op === "%" && typeof a === "string") return percentFormat(a, b);
  return unsupported(op, a, b);
}

/**
 * Unary operators.
 * @param {string} op "-", "+" or "~"
 * @param {PyValue} a
 * @returns {PyValue}
 */
export function unary(op, a) {
  if (!isNumber(a))
    throw new PyError("TypeError", `bad operand type for unary ${op}: '${typeName(a)}'`);
  const x = num(a);
  if (op === "-") return typeof x === "bigint" ? -x : -x;
  if (op === "+") return x;
  if (typeof x !== "bigint")
    throw new PyError("TypeError", `bad operand type for unary ~: '${typeName(a)}'`);
  return ~x;
}

/**
 * The exact decimal digits of a positive finite double, which always has a
 * finite decimal expansion: x = 0.DIGITS x 10^point.
 * @param {number} x
 * @returns {{ digits: string, point: number }}
 */
function exactDecimal(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const biased = Number((bits >> 52n) & 0x7ffn);
  let m = bits & 0xfffffffffffffn;
  let e = -1074;
  if (biased !== 0) {
    m |= 1n << 52n;
    e = biased - 1075;
  }
  if (e >= 0) {
    const s = (m << BigInt(e)).toString();
    return { digits: s, point: s.length };
  }
  const s = (m * 5n ** BigInt(-e)).toString();
  return { digits: s, point: s.length + e };
}

/**
 * Keep the first `n` digits, rounding half to even on what is dropped.
 * `carry` means the kept digits rolled over: the value is 1 followed by them.
 * @param {string} digits
 * @param {number} n
 */
function roundDigits(digits, n) {
  const kept = digits.slice(0, n).padEnd(n, "0");
  const rest = digits.slice(n);
  const first = rest[0] ?? "0";
  const odd = n > 0 && Number(kept[n - 1]) % 2 === 1;
  const up = first > "5" || (first === "5" && (/[1-9]/.test(rest.slice(1)) || odd));
  if (!up) return { digits: kept, carry: false };
  const arr = kept.split("");
  let k = n - 1;
  while (k >= 0 && arr[k] === "9") arr[k--] = "0";
  if (k < 0) return { digits: arr.join(""), carry: true };
  arr[k] = String(Number(arr[k]) + 1);
  return { digits: arr.join(""), carry: false };
}

/**
 * Round the exact decimal value of a double to `nd` fractional digits,
 * ties to even, as Python's round(x, n) and format(x, ".nf") do.
 * @param {number} x
 * @param {number} nd
 * @returns {string}
 */
export function fixedHalfEven(x, nd) {
  if (!Number.isFinite(x)) return floatRepr(x);
  const neg = x < 0 || Object.is(x, -0);
  let d = "0".repeat(nd + 1);
  if (x !== 0) {
    let { digits, point } = exactDecimal(Math.abs(x));
    if (point < 1) {
      digits = "0".repeat(1 - point) + digits;
      point = 1;
    }
    const r = roundDigits(digits, point + nd);
    d = (r.carry ? "1" : "") + r.digits;
  }
  const whole = d.length - nd;
  const s = nd > 0 ? `${d.slice(0, whole)}.${d.slice(whole)}` : d;
  return neg ? `-${s}` : s;
}

/**
 * The first p + 1 significant digits of a positive finite double, rounded
 * half to even, and its decimal exponent.
 * @param {number} x
 * @param {number} p
 */
function sciDigits(x, p) {
  const { digits, point } = exactDecimal(x);
  const r = roundDigits(digits, p + 1);
  return r.carry ? { d: `1${"0".repeat(p)}`, exp: point } : { d: r.digits, exp: point - 1 };
}

/** @param {number} exp */
const expText = (exp) => `e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;

/**
 * Format with a precision and a type letter f, e or g, as Python's "%"
 * does. `alt` is the "#" flag: always a decimal point, and trailing zeros
 * kept for g.
 * @param {number} x
 * @param {number} p
 * @param {string} type
 * @param {boolean} [alt]
 */
export function formatFloat(x, p, type, alt = false) {
  if (!Number.isFinite(x)) return floatRepr(x);
  if (type === "f") return fixedHalfEven(x, p) + (alt && p === 0 ? "." : "");
  const sign = x < 0 || Object.is(x, -0) ? "-" : "";
  const ax = Math.abs(x);
  if (type === "e") {
    const { d, exp } = ax === 0 ? { d: "0".repeat(p + 1), exp: 0 } : sciDigits(ax, p);
    return `${sign}${d[0]}${p > 0 ? `.${d.slice(1)}` : alt ? "." : ""}${expText(exp)}`;
  }
  // g: Python's general format
  const P = p === 0 ? 1 : p;
  const { d, exp } = ax === 0 ? { d: "0".repeat(P), exp: 0 } : sciDigits(ax, P - 1);
  let mant;
  let tail = "";
  if (exp < -4 || exp >= P) {
    mant = `${d[0]}.${d.slice(1)}`;
    tail = expText(exp);
  } else if (exp >= 0) mant = `${d.slice(0, exp + 1)}.${d.slice(exp + 1)}`;
  else mant = `0.${"0".repeat(-exp - 1)}${d}`;
  if (!alt) mant = mant.replace(/0+$/, "").replace(/\.$/, "");
  return sign + mant + tail;
}

/** Python ascii(): repr() with every non-ASCII character escaped. @param {PyValue} v */
function asciiRepr(v) {
  let out = "";
  for (const ch of pyRepr(v)) {
    const c = /** @type {number} */ (ch.codePointAt(0));
    if (c < 0x80) out += ch;
    else if (c < 0x100) out += `\\x${c.toString(16).padStart(2, "0")}`;
    else if (c < 0x10000) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += `\\U${c.toString(16).padStart(8, "0")}`;
  }
  return out;
}

/**
 * Old-style "%" string formatting, the only formatting an expression in a
 * xacro file can use (a "}" ends the expression, which rules out
 * str.format fields). Follows CPython: %(key)s, the flags "-+ #0", a width
 * and a precision (digits or "*"), and the conversions d i u o x X e E f F
 * g G c s r a and %%.
 * @param {string} fmt
 * @param {PyValue} arg
 */
function percentFormat(fmt, arg) {
  const args = arg instanceof PyTuple ? arg.items : [arg];
  // CPython treats anything with item access, other than a tuple or a str,
  // as a mapping: it may be used by key, and may be left unused.
  const mapping = arg instanceof PyDict || Array.isArray(arg) ? arg : null;
  let k = 0;
  // Once a value has been taken by key, none is left to take by position.
  let keyed = false;
  const next = () => {
    if (keyed || k >= args.length)
      throw new PyError("TypeError", "not enough arguments for format string");
    return args[k++];
  };
  /** A "*" width or precision. */
  const star = () => {
    const v = next();
    if (typeof v !== "bigint" && typeof v !== "boolean")
      throw new PyError("TypeError", "* wants int");
    return Number(v);
  };
  let out = "";
  let i = 0;
  while (i < fmt.length) {
    const pct = fmt.indexOf("%", i);
    if (pct < 0) {
      out += fmt.slice(i);
      break;
    }
    out += fmt.slice(i, pct);
    i = pct + 1;
    if (fmt[i] === "%") {
      out += "%";
      i++;
      continue;
    }
    /** @type {PyValue | undefined} */
    let v;
    if (fmt[i] === "(") {
      let depth = 1;
      let j = i + 1;
      for (; j < fmt.length && depth > 0; j++) {
        if (fmt[j] === "(") depth++;
        else if (fmt[j] === ")") depth--;
      }
      if (mapping === null) throw new PyError("TypeError", "format requires a mapping");
      if (depth > 0) throw new PyError("ValueError", "incomplete format key");
      if (!(mapping instanceof PyDict))
        throw new PyError("TypeError", "list indices must be integers or slices, not str");
      const key = fmt.slice(i + 1, j - 1);
      v = mapping.get(key);
      if (v === undefined) throw new PyError("KeyError", strRepr(key));
      keyed = true;
      i = j;
    }
    let left = false;
    let plus = false;
    let blank = false;
    let alt = false;
    let zero = false;
    for (; i < fmt.length && "-+ #0".includes(fmt[i]); i++) {
      if (fmt[i] === "-") left = true;
      else if (fmt[i] === "+") plus = true;
      else if (fmt[i] === " ") blank = true;
      else if (fmt[i] === "#") alt = true;
      else zero = true;
    }
    let width = 0;
    if (fmt[i] === "*") {
      width = star();
      if (width < 0) {
        left = true;
        width = -width;
      }
      i++;
    } else {
      const m = /^\d*/.exec(fmt.slice(i));
      const digits = m ? m[0] : "";
      width = Number(digits || 0);
      i += digits.length;
    }
    /** @type {number | null} */
    let prec = null;
    if (fmt[i] === ".") {
      i++;
      if (fmt[i] === "*") {
        prec = Math.max(0, star());
        i++;
      } else {
        const m = /^\d*/.exec(fmt.slice(i));
        const digits = m ? m[0] : "";
        prec = Number(digits || 0);
        i += digits.length;
      }
    }
    if (width > 100_000 || (prec ?? 0) > 100_000)
      throw new PyError("ValueError", "the width or precision is too big");
    if (i < fmt.length && "hlL".includes(fmt[i])) i++;
    if (i >= fmt.length) throw new PyError("ValueError", "incomplete format");
    const c = fmt[i++];
    if (v === undefined) v = next();
    const lower = c.toLowerCase();
    let sign = "";
    let prefix = "";
    let body;
    let numeric = true;
    if (c === "s" || c === "r" || c === "a") {
      body = c === "s" ? pyStr(v) : c === "r" ? pyRepr(v) : asciiRepr(v);
      if (prec !== null) body = [...body].slice(0, prec).join("");
      numeric = false;
    } else if (c === "c") {
      if (typeof v === "string") {
        if ([...v].length !== 1)
          throw new PyError(
            "TypeError",
            `%c requires an int or a unicode character, not a string of length ${[...v].length}`,
          );
        body = v;
      } else if (typeof v === "bigint" || typeof v === "boolean") {
        const n = BigInt(v);
        if (n < 0n || n > 0x10ffffn)
          throw new PyError("OverflowError", "%c arg not in range(0x110000)");
        body = String.fromCodePoint(Number(n));
      } else
        throw new PyError(
          "TypeError",
          `%c requires an int or a unicode character, not ${typeName(v)}`,
        );
      numeric = false;
    } else if ("diu".includes(c) || "oxX".includes(c)) {
      /** @type {bigint} */
      let n;
      if (typeof v === "bigint" || typeof v === "boolean") n = BigInt(v);
      else if (typeof v === "number" && "diu".includes(c)) {
        if (Number.isNaN(v)) throw new PyError("ValueError", "cannot convert float NaN to integer");
        if (!Number.isFinite(v))
          throw new PyError("OverflowError", "cannot convert float infinity to integer");
        n = BigInt(Math.trunc(v));
      } else if ("diu".includes(c))
        throw new PyError(
          "TypeError",
          `%${c} format: a real number is required, not ${typeName(v)}`,
        );
      else
        throw new PyError("TypeError", `%${c} format: an integer is required, not ${typeName(v)}`);
      if (n < 0n) sign = "-";
      const abs = n < 0n ? -n : n;
      body = abs.toString(lower === "x" ? 16 : lower === "o" ? 8 : 10);
      if (c === "X") body = body.toUpperCase();
      if (prec !== null) body = body.padStart(prec, "0");
      if (alt && lower !== "d" && lower !== "i" && lower !== "u") prefix = `0${c}`;
    } else if ("efg".includes(lower)) {
      if (!isNumber(v)) throw new PyError("TypeError", `must be real number, not ${typeName(v)}`);
      const x = toFloat(v);
      if (typeof v === "bigint" && !Number.isFinite(x))
        throw new PyError("OverflowError", "int too large to convert to float");
      body = formatFloat(x, prec ?? 6, lower, alt);
      if (body.startsWith("-")) {
        sign = "-";
        body = body.slice(1);
      }
      if (c !== lower) body = body.toUpperCase();
    } else {
      const code = /** @type {number} */ (c.codePointAt(0)).toString(16);
      throw new PyError(
        "ValueError",
        `unsupported format character '${c}' (0x${code}) at index ${i - 1}`,
      );
    }
    if (numeric && sign === "") sign = plus ? "+" : blank ? " " : "";
    const pad = Math.max(0, width - [...sign, ...prefix, ...body].length);
    if (left) out += sign + prefix + body + " ".repeat(pad);
    else if (numeric && zero) out += sign + prefix + "0".repeat(pad) + body;
    else out += " ".repeat(pad) + sign + prefix + body;
  }
  if (k < args.length && mapping === null)
    throw new PyError("TypeError", "not all arguments converted during string formatting");
  return out;
}
