// Python values as used by xacro expressions, with Python's semantics for
// the operations xacro files rely on. Python's int is arbitrary precision
// and distinct from float ("${6/3}" prints "2.0", "${2*3}" prints "6"), so
// ints are BigInts and floats are numbers. str() of a float follows
// Python's repr (shortest round-trip digits, "1e-05", "2.0").
//
// Mapping: int -> bigint, float -> number, bool -> boolean, str -> string,
// None -> null, list -> Array, tuple -> PyTuple, dict -> PyDict,
// set and frozenset -> PySet, callables -> PyFunction, classes -> PyClass,
// namespaces -> objects with a `getAttr` method.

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

// What an expression may cost. Python goes on until the machine runs out of
// memory or the user out of patience; a page that opens a file from
// somewhere else must do neither, so every operation that can loop or grow
// a value is counted, and a value that would be too big is refused before
// it is built. Nothing a robot description needs comes near these numbers.
export const LIMITS = Object.freeze({
  /** steps one expression may take: an operation is one, an item of a list that is built is one, four characters of text are one */
  work: 10_000_000,
  /** steps one document may take, all its expressions together */
  document: 50_000_000,
  /** characters in one str */
  text: 5_000_000,
  /** items in one list, tuple, dict or set */
  items: 1_000_000,
  /** bits in one int (about 30,000 digits) */
  intBits: 100_000,
  /** digits of an int that is written as decimal text or read from it (Python's own limit since 3.11) */
  intDigits: 4300,
  /** lambda calls inside one another */
  calls: 200,
  /** levels of an expression's structure */
  nesting: 400,
  /** a list, tuple or dict inside another */
  values: 200,
  /** brackets inside one another in the text of an expression (Python's own limit) */
  brackets: 200,
  /** properties that wait for one another's value (the official xacro reaches 164) */
  lazy: 200,
  /** elements inside one another (the official xacro reaches 991) */
  elements: 1000,
  /** elements in the document that is built */
  size: 1_000_000,
  /** characters of attribute values and text in the document that is built */
  output: 50_000_000,
});

// What may still be spent. Outside an expression that is what the document
// has left; inside one it is the smaller of that and what one expression
// may take. Without a document there is no limit but the expression's.
let work = Infinity;
let granted = Infinity;
let pool = Infinity;
let inExpression = false;

/** Starts the count for a document, or ends it with Infinity. @param {number} n */
export function setWorkPool(n) {
  work = n;
  pool = n;
  inExpression = false;
}

/** The steps the document has left, between expressions. */
export const workLeft = () => work;

/** Starts the count for one expression, out of what the document has left. */
export function beginWork() {
  pool = work;
  granted = Math.min(LIMITS.work, pool);
  work = granted;
  inExpression = true;
}

/** Ends it: what the expression spent leaves the document's count. */
export function endWork() {
  work = pool - (granted - Math.max(work, 0));
  inExpression = false;
}

/** Counts `n` steps. @param {number} [n] */
export function spend(n = 1) {
  work -= n;
  if (work < 0)
    throw new PyError(
      "MemoryError",
      inExpression && granted === LIMITS.work
        ? `the expression does too much work (more than ${LIMITS.work} steps)`
        : `the document does too much work (more than ${LIMITS.document} steps)`,
    );
}

/** Refuses a str of `n` characters that is too long, and counts the work of building it. @param {number} n */
export function textLength(n) {
  if (!(n <= LIMITS.text))
    throw new PyError("MemoryError", `a string of more than ${LIMITS.text} characters`);
  spend(n >> 2);
  return n;
}

/** Refuses a list, tuple, dict or set that would hold `n` items. @param {number} n */
export function roomFor(n) {
  if (!(n <= LIMITS.items))
    throw new PyError(
      "MemoryError",
      `more than ${LIMITS.items} items in a list, tuple, dict or set`,
    );
}

/** The same, and counts the work of building it. @param {number} n */
export function itemCount(n) {
  roomFor(n);
  spend(n);
  return n;
}

const MAX_INT = 1n << BigInt(LIMITS.intBits);
const SMALL_INT = 1n << 64n;
/** 2**64, 2**128, 2**256 and so on, to past the biggest int there is. */
const SIZES = Array.from({ length: 12 }, (_, k) => 1n << BigInt(64 << k));
const MAX_DECIMAL = 10n ** BigInt(LIMITS.intDigits);

/**
 * Why half of a surrogate pair is refused: text is made of 16-bit units
 * here, where two halves side by side are one character. To Python they
 * stay two, so that len() and == would give something else.
 * @param {number} code
 */
export const surrogate = (code) =>
  new PyError(
    "ValueError",
    `a surrogate (U+${code.toString(16).toUpperCase()}) is not supported: two of them side by side are one character here, and two to Python`,
  );

/** About how many bits an int has; exact enough to count work by. @param {bigint} v */
export function intBits(v) {
  // The next power of two is near enough to count work by, and comparing
  // with it costs nothing, where writing the int out to measure it costs
  // more than most of what is done with it.
  for (let k = 0; k < SIZES.length; k++) if (v < SIZES[k] && v > -SIZES[k]) return 64 << k;
  return 64 << SIZES.length;
}

/** Refuses an int that is too big, and counts the memory of a big one. @param {bigint} v */
export function checkInt(v) {
  if (v < SMALL_INT && v > -SMALL_INT) return v;
  if (v >= MAX_INT || v <= -MAX_INT)
    throw new PyError("MemoryError", `an integer of more than ${LIMITS.intBits} bits`);
  spend(intBits(v) >> 6);
  return v;
}

/** Counts the work of multiplying, dividing or printing ints of these sizes. @param {number} bitsA @param {number} bitsB */
export function spendInt(bitsA, bitsB) {
  if (bitsA > 64 || bitsB > 64)
    spend((((bitsA >> 6) * (bitsB >> 6)) >> 4) + ((bitsA + bitsB) >> 8));
}

// What Python's str.split(), strip() and isspace() treat as whitespace. It is not
// JavaScript's \s, which leaves out \x1c-\x1f and \x85 and takes \ufeff.
/** @param {number} c a UTF-16 unit; every one of these characters is a single unit */
export const isSpaceCode = (c) =>
  (c >= 9 && c <= 13) ||
  (c >= 28 && c <= 32) ||
  c === 0x85 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000;

const DECIMAL_DIGIT = /^\p{Nd}$/u;

/**
 * The text of a number as Python's int() and float() read it: a digit of
 * any script is the digit 0 to 9 that it stands for, a space of any kind is
 * a space, and the spaces at both ends are gone. Python stops at the first
 * character that is neither, which is "?" here: the text is then no number.
 * @param {string} s
 */
export function numberText(s) {
  if (/^[\x21-\x7e]*$/.test(s)) return s;
  let t = s;
  if (/[^\x00-\x7f]/.test(s)) {
    t = "";
    for (const ch of s) {
      const c = /** @type {number} */ (ch.codePointAt(0));
      if (c < 128) t += ch;
      else if (c <= 0xffff && isSpaceCode(c)) t += " ";
      else if (DECIMAL_DIGIT.test(ch)) {
        // The digits of a script are ten characters in a row, 0 first.
        let first = c;
        while (DECIMAL_DIGIT.test(String.fromCodePoint(first - 1))) first--;
        t += (c - first) % 10;
      } else {
        t += "?";
        break;
      }
    }
  }
  // Of the ASCII characters, only these six are space to int() and float().
  return t.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, "");
}

/**
 * Python's int(text) in base 10, or null where Python raises ValueError:
 * digits with a sign before them, an underscore between two of them, and
 * no more than 4300 of them.
 * @param {string} s
 * @returns {bigint | null}
 */
export function scanInt(s) {
  const t = numberText(s);
  if (!/^[+-]?[0-9]+(?:_[0-9]+)*$/.test(t)) return null;
  const digits = t.replace(/[+_-]/g, "");
  if (digits.length > LIMITS.intDigits) return null;
  return BigInt(t[0] === "-" ? `-${digits}` : digits);
}

/**
 * Python's float(text), or null where Python raises ValueError.
 * @param {string} s
 * @returns {number | null}
 */
export function scanFloat(s) {
  let t = numberText(s);
  if (t.includes("_")) {
    // An underscore stands between two digits, nowhere else.
    if (!/^(?:[^_]|(?<=[0-9])_(?=[0-9]))*$/.test(t)) return null;
    t = t.replaceAll("_", "");
  }
  if (/^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i.test(t)) return Number(t);
  const m = /^([+-]?)(?:inf|infinity|(nan))$/i.exec(t);
  if (m) return m[2] ? NaN : m[1] === "-" ? -Infinity : Infinity;
  return null;
}

/**
 * An int as decimal text. Python refuses more than 4300 digits, which is
 * also what keeps the conversion quick.
 * @param {bigint} v
 */
export function intText(v) {
  if (v >= MAX_DECIMAL || v <= -MAX_DECIMAL)
    throw new PyError(
      "ValueError",
      `Exceeds the limit (${LIMITS.intDigits} digits) for integer string conversion; use sys.set_int_max_str_digits() to increase the limit`,
    );
  // Writing an int in decimal takes time with the square of its size.
  if (v >= SMALL_INT || v <= -SMALL_INT) spend(((intBits(v) >> 6) ** 2) >> 5);
  return v.toString();
}

/**
 * What a failure of the JavaScript engine itself is in Python's words: too
 * deep, or too big. Anything else comes back as it is.
 * @param {unknown} e
 */
export function hostError(e) {
  if (!(e instanceof Error) || e instanceof PyError) return e;
  if (e instanceof RangeError || e.name === "InternalError")
    return /stack|recursion/i.test(e.message)
      ? new PyError("RecursionError", "maximum recursion depth exceeded")
      : new PyError("MemoryError", "a value too big to build");
  return e;
}

// Values inside values: how deep a walk over them is at the moment.
let deep = 0;

/**
 * Runs `f` one level further into a value.
 * @template T
 * @param {string} what for the message, as Python words it ("in comparison")
 * @param {() => T} f
 * @returns {T}
 */
function nested(what, f) {
  if (deep >= LIMITS.values)
    throw new PyError(
      "RecursionError",
      `maximum recursion depth exceeded${what ? ` ${what}` : ""}`,
    );
  deep++;
  try {
    return f();
  } finally {
    deep--;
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

/** slice(start, stop, step), as python.slice() makes it. */
export class PySlice {
  /** @param {PyValue} start @param {PyValue} stop @param {PyValue} step */
  constructor(start, stop, step) {
    this.start = start;
    this.stop = stop;
    this.step = step;
  }
}

const identities = new WeakMap();
let nextIdentity = 1;

/** A number that stands for one object, for values that are keys by identity. @param {object} o */
function identity(o) {
  let id = identities.get(o);
  if (id === undefined) {
    id = nextIdentity++;
    identities.set(o, id);
  }
  return id;
}

/** A dict with Python key semantics: 1, 1.0 and True are one key. */
export class PyDict {
  constructor() {
    /** @type {Map<string, [PyValue, PyValue]>} */
    this.map = new Map();
  }
  /**
   * The text that stands for a key: equal keys give equal text, and no
   * others do.
   * @param {PyValue} k
   * @returns {string}
   */
  static keyOf(k) {
    // A key is looked at each time it is used: a step, and for long text more.
    if (typeof k === "string") {
      spend(1 + (k.length >> 6));
      return `s${k}`;
    }
    return PyDict.keyPart(k);
  }
  /**
   * A key as part of a tuple's or a frozenset's key: text carries its
   * length, so that ('a,b',) and ('a', 'b') stay apart.
   * @param {PyValue} k
   * @returns {string}
   */
  static keyPart(k) {
    if (typeof k === "string") {
      spend(1 + (k.length >> 4));
      return `s${k.length}:${k}`;
    }
    spend();
    if (typeof k === "bigint" || typeof k === "boolean") return PyDict.intKey(BigInt(k));
    if (typeof k === "number") {
      if (Number.isNaN(k)) throw new PyError("TypeError", NAN_IDENTITY);
      return Number.isInteger(k) ? PyDict.intKey(BigInt(k)) : `f${k}`;
    }
    if (k === null) return "None";
    if (k instanceof PyRange) {
      const n = k.items.length;
      return `r${n},${n > 0 ? k.start : ""},${n > 1 ? k.step : ""}`;
    }
    if (k instanceof PyTuple) {
      spend(1 + (k.items.length >> 2));
      return nested("", () => `t(${k.items.map((x) => PyDict.keyPart(x)).join(",")})`);
    }
    if (k instanceof PySet && k.frozen) return PyDict.frozenKey(k);
    // A slice is a key since Python 3.12, by its three parts.
    if (k instanceof PySlice)
      return nested(
        "",
        () => `l(${PyDict.keyPart(k.start)},${PyDict.keyPart(k.stop)},${PyDict.keyPart(k.step)})`,
      );
    // A function or a class is a key as the object it is. The namespaces
    // (math, python, xacro and those of includes) are dicts to xacro.
    if (k instanceof PyFunction) {
      if (k.bound) throw new PyError("TypeError", BOUND_IDENTITY);
      return `o${identity(k)}`;
    }
    throw new PyError("TypeError", `unhashable type: '${typeName(k)}'`);
  }
  /**
   * The key of an int, which 1, 1.0 and True share. In hexadecimal: a big
   * int is written in decimal in time with the square of its size.
   * @param {bigint} v
   */
  static intKey(v) {
    if (v >= SMALL_INT || v <= -SMALL_INT) spend(intBits(v) >> 8);
    return `n${v.toString(16)}`;
  }
  /**
   * The key of a frozenset: the same for the same items in any order.
   * @param {PySet} s
   */
  static frozenKey(s) {
    spend(1 + (s.map.size >> 2));
    return `z{${s
      .members()
      .map((x) => PyDict.keyPart(x))
      .sort()
      .join(",")}}`;
  }
  /** @param {PyValue} k @param {PyValue} v */
  set(k, v) {
    const key = PyDict.keyOf(k);
    const old = this.map.get(key);
    // Python keeps the key that was there first.
    if (old) old[1] = v;
    else {
      roomFor(this.map.size + 1);
      spend(2);
      this.map.set(key, [k, v]);
    }
  }
  /** @param {PyValue} k */
  has(k) {
    return this.map.has(PyDict.keyOf(k));
  }
  /** @param {PyValue} k @returns {PyValue | undefined} */
  get(k) {
    return this.map.get(PyDict.keyOf(k))?.[1];
  }
  /** @param {PyValue} k */
  delete(k) {
    return this.map.delete(PyDict.keyOf(k));
  }
  keys() {
    return [...this.map.values()].map(([k]) => k);
  }
  values() {
    return [...this.map.values()].map(([, v]) => v);
  }
}

/**
 * A dict whose keys are also attributes: what xacro.load_yaml() gives for a
 * mapping and what xacro.dotify() makes (xacro's YamlDictWrapper).
 */
export class DotDict extends PyDict {}

/**
 * A list out of a YAML file (xacro's YamlListWrapper): its dicts come out
 * with their keys as attributes.
 */
export class YamlList extends Array {
  // map(), filter() and slice() give plain lists.
  static get [Symbol.species]() {
    return Array;
  }
}

/** A set or, when frozen, a frozenset. Its items have no order a file may rely on. */
export class PySet {
  /** @param {boolean} frozen */
  constructor(frozen) {
    this.frozen = frozen;
    /** @type {Map<string, PyValue>} */
    this.map = new Map();
  }
  /** @param {PyValue} v */
  add(v) {
    const key = PyDict.keyOf(v);
    if (this.map.has(key)) return;
    roomFor(this.map.size + 1);
    spend(2);
    this.map.set(key, v);
  }
  /**
   * The key to look an item up by: a set, which cannot be an item itself,
   * is looked up as the frozenset of its items, as Python does.
   * @param {PyValue} v
   */
  static lookupKey(v) {
    return v instanceof PySet && !v.frozen ? PyDict.frozenKey(v) : PyDict.keyOf(v);
  }
  /** @param {PyValue} v */
  has(v) {
    return this.map.has(PySet.lookupKey(v));
  }
  /** @param {PyValue} v */
  delete(v) {
    return this.map.delete(PySet.lookupKey(v));
  }
  /** The items, in an order that must not reach a result. */
  members() {
    return [...this.map.values()];
  }
}

/** d.keys(), d.values() or d.items(): a view that follows its dict. */
export class PyView {
  /** @param {"dict_keys" | "dict_values" | "dict_items"} kind @param {PyDict} dict */
  constructor(kind, dict) {
    this.kind = kind;
    this.dict = dict;
  }
  /** @returns {PyValue[]} */
  list() {
    if (this.kind === "dict_keys") return this.dict.keys();
    if (this.kind === "dict_values") return this.dict.values();
    return [...this.dict.map.values()].map(([k, v]) => new PyTuple([k, v]));
  }
}

export class PyFunction {
  /**
   * @param {string} name
   * @param {(args: PyValue[], kwargs: Map<string, PyValue>) => PyValue} fn
   * @param {string} [text] what str() gives, when it is not "<built-in function name>"
   */
  constructor(name, fn, text) {
    this.name = name;
    this.fn = fn;
    this.text = text;
    /** a method of one value, as 'a'.upper is: see BOUND_IDENTITY */
    this.bound = false;
  }
  /**
   * Marks a method of one value, which prints as Python prints it, less
   * the address.
   * @param {string} type the type of the value
   */
  ofValue(type) {
    this.bound = true;
    this.text = `<built-in method ${this.name} of ${type} object>`;
    return this;
  }
}

/** A class such as int or list: called to make a value, compared by identity, printed as <class 'int'>. */
export class PyClass extends PyFunction {}

/**
 * Anything with attributes (a module-like namespace, a dotified dict).
 * @typedef {{ getAttr(name: string): PyValue, pyName: string }} PyObject
 */

/**
 * @typedef {bigint | number | boolean | string | null | PyValue[] | PyTuple | PyDict | PySet
 *   | PySlice | PyView | PyFunction | PyObject | import("./dom.js").XElement} PyValue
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
  if (v instanceof YamlList) return "YamlListWrapper";
  if (Array.isArray(v)) return "list";
  if (v instanceof PyRange) return "range";
  if (v instanceof PyTuple) return "tuple";
  if (v instanceof DotDict) return "YamlDictWrapper";
  if (v instanceof PyDict) return "dict";
  if (v instanceof PySet) return v.frozen ? "frozenset" : "set";
  if (v instanceof PySlice) return "slice";
  if (v instanceof PyView) return v.kind;
  if (v instanceof PyClass) return "type";
  if (v instanceof PyFunction)
    return v.name === "<lambda>" ? "function" : "builtin_function_or_method";
  if ("getAttr" in v) return v.pyName;
  return "Element";
}

/** Shortest repr of a float, as Python prints it. @param {number} x */
export function floatRepr(x) {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  // Where neither language uses an exponent, JavaScript writes the same
  // digits, and only leaves the ".0" off a whole number.
  const size = Math.abs(x);
  if (size >= 1e-4 && size < 1e16) {
    const s = String(x);
    return Number.isInteger(x) ? `${s}.0` : s;
  }
  // The rest Python writes with an exponent of two digits at least; the
  // digits are the same. It is rare, and slower.
  spend(8);
  const [mant, exp] = x.toExponential().split("e");
  return `${mant}e${exp[0]}${exp.slice(1).padStart(2, "0")}`;
}

const NOT_PRINTABLE = /[\p{Zs}\p{Zl}\p{Zp}\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/u;
const NOT_ASCII = /[^\0-\x7f]/;

/** Python repr() of a str. @param {string} s */
export function strRepr(s) {
  textLength(s.length);
  // Each character that is not ASCII is looked up, to see whether it prints.
  if (NOT_ASCII.test(s)) spend(s.length);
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

/** The lists, tuples, dicts and sets being printed, to show one inside itself as Python does. */
const printing = new Set();

/** Forgets what a failed walk over a value left behind. */
export function resetWalks() {
  printing.clear();
  deep = 0;
}

/**
 * The items of a container between its brackets, or Python's "..." when
 * the container is inside itself.
 * @param {object} v
 * @param {number} count how many items it has
 * @param {string} open
 * @param {string} close
 * @param {() => string} body
 */
function bracketed(v, count, open, close, body) {
  if (printing.has(v)) return `${open}...${close}`;
  spend(1 + count);
  printing.add(v);
  try {
    const s = nested("while getting the repr of an object", () => `${open}${body()}${close}`);
    textLength(s.length);
    return s;
  } finally {
    printing.delete(v);
  }
}

/** The message for a use of a set that would show the order of its items. */
export const SET_ORDER =
  "the order of a set's items is not defined here: sort them first, as in python.sorted(s)";

/**
 * The message for a namespace where its text is wanted. In xacro math,
 * python, xacro and the namespace of an include are dicts, which print
 * every name they hold.
 */
const NAMESPACE_TEXT =
  "a namespace (math, python, xacro or that of an include) as text is not supported: " +
  "xacro prints every name it holds, as a dict";

/** str() of a class, as Python prints it. */
const CLASS_NAMES = new Map([
  ["YamlDictWrapper", "xacro.YamlDictWrapper"],
  ["YamlListWrapper", "xacro.YamlListWrapper"],
  ["NameSpace", "xacro.NameSpace"],
  ["Element", "xml.dom.minidom.Element"],
]);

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
      return intText(v);
    case "number":
      return floatRepr(v);
    case "boolean":
      return v ? "True" : "False";
  }
  if (Array.isArray(v)) return bracketed(v, v.length, "[", "]", () => v.map(inner).join(", "));
  if (v instanceof PyRange)
    return `range(${v.start}, ${v.stop}${v.step === 1n ? "" : `, ${v.step}`})`;
  if (v instanceof PyTuple)
    return bracketed(v, v.items.length, "(", ")", () =>
      v.items.length === 1 ? `${inner(v.items[0])},` : v.items.map(inner).join(", "),
    );
  if (v instanceof PyDict)
    return bracketed(v, v.map.size, "{", "}", () =>
      [...v.map.values()].map(([k, x]) => `${inner(k)}: ${inner(x)}`).join(", "),
    );
  if (v instanceof PySet) {
    // One item has no order to get wrong; more would be shown in the order
    // of Python's hash table, which this evaluator does not have.
    if (v.map.size > 1) throw new PyError("TypeError", SET_ORDER);
    if (v.map.size === 0) return v.frozen ? "frozenset()" : "set()";
    const items = bracketed(v, 1, "{", "}", () => v.members().map(inner).join(", "));
    return v.frozen ? `frozenset(${items})` : items;
  }
  if (v instanceof PySlice) return `slice(${inner(v.start)}, ${inner(v.stop)}, ${inner(v.step)})`;
  if (v instanceof PyView) return `${v.kind}(${pyStr(v.list(), inner)})`;
  if (v instanceof PyClass) return `<class '${CLASS_NAMES.get(v.name) ?? v.name}'>`;
  if (v instanceof PyFunction)
    return (
      v.text ?? (v.name === "<lambda>" ? "<function <lambda>>" : `<built-in function ${v.name}>`)
    );
  if ("getAttr" in v) throw new PyError("TypeError", NAMESPACE_TEXT);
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
  if (v instanceof PySet) return v.map.size > 0;
  if (v instanceof PyView) return v.dict.map.size > 0;
  return true;
}

/** @param {PyValue} v @returns {v is bigint | number | boolean} */
export const isNumber = (v) =>
  typeof v === "bigint" || typeof v === "number" || typeof v === "boolean";

/** bool and int as bigint, float unchanged. @param {bigint | number | boolean} v */
const num = (v) => (typeof v === "boolean" ? (v ? 1n : 0n) : v);

/** A number as a float; an int beyond the floats is Python's OverflowError. @param {bigint | number | boolean} v */
export const toFloat = (v) => floatOf(num(v));

/** A set, or the keys or items of a dict taken as one. @param {PyValue} v @returns {PySet | null} */
export function asSet(v) {
  if (v instanceof PySet) return v;
  if (v instanceof PyView && v.kind !== "dict_values") {
    const s = new PySet(false);
    for (const x of v.list()) s.add(x);
    return s;
  }
  return null;
}

/** Whether every item of `a` is in `b`. @param {PySet} a @param {PySet} b */
export function isSubset(a, b) {
  spend(1 + a.map.size);
  if (a.map.size > b.map.size) return false;
  for (const k of a.map.keys()) if (!b.map.has(k)) return false;
  return true;
}

/** The message for a use that Python decides by whether two nans are one object. */
export const NAN_IDENTITY =
  "nan as an item to compare, a key of a dict or an item of a set is not supported: " +
  "Python takes two of them for the same only when they are one object";

// The same for a method of a value, such as 'a'.upper: two of them are
// equal to Python when they belong to one object.
const BOUND_IDENTITY =
  "a method of a value as an item to compare, a key of a dict or an item of a set is not supported: Python takes two of them for the same when they belong to one object";

/**
 * == of two items of lists, tuples or dicts, and of an item with what is
 * looked for. Python first asks whether the two are one object, which
 * matters for nan alone, the one value that is not equal to itself. One
 * nan cannot be told from another here.
 * @param {PyValue} a
 * @param {PyValue} b
 */
export function itemEq(a, b) {
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b))
    throw new PyError("TypeError", NAN_IDENTITY);
  return pyEq(a, b);
}

/** Python ==. @param {PyValue} a @param {PyValue} b @returns {boolean} */
export function pyEq(a, b) {
  if (isNumber(a) && isNumber(b)) return compareNumbers(num(a), num(b)) === 0;
  if (typeof a === "string" || typeof b === "string") {
    // Two long texts of one length are read to where they differ.
    if (typeof a === "string" && typeof b === "string" && a.length === b.length)
      spend(a.length >> 8);
    return a === b;
  }
  if (a === null || b === null) return a === b;
  if (a === b) return true;
  if (a instanceof PyFunction && b instanceof PyFunction && a.bound && b.bound)
    throw new PyError("TypeError", BOUND_IDENTITY);
  const la = Array.isArray(a) ? a : null;
  const lb = Array.isArray(b) ? b : null;
  if (la && lb) {
    if (la.length !== lb.length) return false;
    spend(1 + (la.length >> 2));
    return nested("in comparison", () => la.every((x, k) => itemEq(x, lb[k])));
  }
  if (a instanceof PyRange || b instanceof PyRange) {
    if (!(a instanceof PyRange && b instanceof PyRange)) return false;
    const n = a.items.length;
    return (
      n === b.items.length && (n === 0 || (a.start === b.start && (n === 1 || a.step === b.step)))
    );
  }
  if (a instanceof PyTuple && b instanceof PyTuple) {
    if (a.items.length !== b.items.length) return false;
    spend(1 + (a.items.length >> 2));
    return nested("in comparison", () => a.items.every((x, k) => itemEq(x, b.items[k])));
  }
  if (a instanceof PyDict && b instanceof PyDict) {
    if (a.map.size !== b.map.size) return false;
    spend(1 + 2 * a.map.size);
    return nested("in comparison", () =>
      [...a.map.entries()].every(
        ([k, [, v]]) => b.map.has(k) && itemEq(v, b.map.get(k)?.[1] ?? null),
      ),
    );
  }
  if (a instanceof PySlice && b instanceof PySlice)
    return itemEq(a.start, b.start) && itemEq(a.stop, b.stop) && itemEq(a.step, b.step);
  // Two views of values are never equal, not even one to itself.
  if (
    (a instanceof PyView && a.kind === "dict_values") ||
    (b instanceof PyView && b.kind === "dict_values")
  )
    return false;
  const sa = asSet(a);
  const sb = asSet(b);
  if (sa && sb) return sa.map.size === sb.map.size && isSubset(sa, sb);
  return false;
}

/**
 * Python ordering: -1, 0 or 1; TypeError for unorderable types. Sets are
 * ordered by inclusion, so 0 also stands for "neither holds the other".
 * @param {PyValue} a
 * @param {PyValue} b
 * @param {string} op for the error message
 * @returns {number}
 */
export function pyCompare(a, b, op) {
  if (isNumber(a) && isNumber(b)) return compareNumbers(num(a), num(b));
  if (typeof a === "string" && typeof b === "string") {
    // Text that is equal is read to its end to find that out.
    spend(Math.min(a.length, b.length) >> 8);
    if (a === b) return 0;
    spend(Math.min(a.length, b.length) >> 5);
    return codePointOrder(a, b);
  }
  const seqA = Array.isArray(a)
    ? a
    : a instanceof PyTuple && !(a instanceof PyRange)
      ? a.items
      : null;
  const seqB = Array.isArray(b)
    ? b
    : b instanceof PyTuple && !(b instanceof PyRange)
      ? b.items
      : null;
  if (seqA && seqB && Array.isArray(a) === Array.isArray(b)) {
    spend(1 + (Math.min(seqA.length, seqB.length) >> 2));
    return nested("in comparison", () => {
      for (let k = 0; k < Math.min(seqA.length, seqB.length); k++)
        if (!itemEq(seqA[k], seqB[k])) return pyCompare(seqA[k], seqB[k], op);
      return Math.sign(seqA.length - seqB.length);
    });
  }
  if (a instanceof PySlice && b instanceof PySlice) {
    // As the tuples of their three parts, and one slice is not before itself.
    if (a === b) return 0;
    const pa = [a.start, a.stop, a.step];
    const pb = [b.start, b.stop, b.step];
    return nested("in comparison", () => {
      for (let k = 0; k < 3; k++) if (!itemEq(pa[k], pb[k])) return pyCompare(pa[k], pb[k], op);
      return 0;
    });
  }
  const sa = asSet(a);
  const sb = asSet(b);
  if (sa && sb) {
    // Sets are ordered by which holds the other. Two that hold neither are
    // not before, after or the same: NaN, which is none of the three.
    if (sa.map.size === sb.map.size) return isSubset(sa, sb) ? 0 : NaN;
    if (sa.map.size < sb.map.size) return isSubset(sa, sb) ? -1 : NaN;
    return isSubset(sb, sa) ? 1 : NaN;
  }
  throw new PyError(
    "TypeError",
    `'${op}' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`,
  );
}

/**
 * The first `n` characters of a string, as Python counts them: a
 * character beyond the basic plane is two units here.
 * @param {string} s @param {number} n
 */
function firstChars(s, n) {
  if (n >= s.length) return s;
  spend(n >> 5);
  let at = 0;
  for (let i = 0; i < n && at < s.length; i++)
    at += /** @type {number} */ (s.codePointAt(at)) > 0xffff ? 2 : 1;
  return s.slice(0, at);
}

/**
 * Order of two different strings by code point, as Python compares text.
 * JavaScript's < goes by UTF-16 unit, which puts a character beyond the
 * basic plane before U+E000 to U+FFFF.
 * @param {string} a
 * @param {string} b
 */
function codePointOrder(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === n) return a.length < b.length ? -1 : 1;
  // The first half of a pair that both strings have belongs to what differs.
  const before = i > 0 ? a.charCodeAt(i - 1) : 0;
  const from = before >= 0xd800 && before <= 0xdbff ? i - 1 : i;
  const x = /** @type {number} */ (a.codePointAt(from));
  const y = /** @type {number} */ (b.codePointAt(from));
  if (x !== y) return x < y ? -1 : 1;
  return /** @type {number} */ (a.codePointAt(i)) < /** @type {number} */ (b.codePointAt(i))
    ? -1
    : 1;
}

/**
 * An int against a float, exactly: Python does not round the int first, so
 * 2**53 + 1 is not equal to 2.0**53. -1, 0, 1, or NaN against nan.
 * @param {bigint} i
 * @param {number} f
 */
function compareIntFloat(i, f) {
  if (Number.isNaN(f)) return NaN;
  if (f === Infinity) return -1;
  if (f === -Infinity) return 1;
  const whole = Math.trunc(f);
  const w = BigInt(whole);
  if (i !== w) return i < w ? -1 : 1;
  return f > whole ? -1 : f < whole ? 1 : 0;
}

/**
 * Two numbers in order: -1, 0, 1, or NaN when one is nan.
 * @param {bigint | number} x
 * @param {bigint | number} y
 */
function compareNumbers(x, y) {
  if (typeof x === "bigint") {
    if (typeof y === "bigint") return x < y ? -1 : x > y ? 1 : 0;
    return compareIntFloat(x, y);
  }
  if (typeof y === "bigint") {
    const c = compareIntFloat(y, x);
    return c === 0 ? 0 : -c;
  }
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** An int as a float, or Python's OverflowError when it is beyond the floats. @param {bigint | number} v */
function floatOf(v) {
  if (typeof v === "number") return v;
  const f = Number(v);
  if (!Number.isFinite(f)) throw new PyError("OverflowError", "int too large to convert to float");
  return f;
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
  // nan is "not zero" here, as it is in C: it stays nan to the end.
  if (mod !== 0) {
    if (b < 0 !== mod < 0) {
      mod += b;
      div -= 1;
    }
  } else mod = b < 0 ? -0 : 0;
  let floordiv;
  if (div !== 0) {
    floordiv = Math.floor(div);
    if (div - floordiv > 0.5) floordiv += 1;
  } else {
    // A zero takes the sign of the true quotient, which may itself be -0.0.
    const quotient = a / b;
    floordiv = quotient < 0 || Object.is(quotient, -0) ? -0 : 0;
  }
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

const EXACT_FLOAT = 1n << 53n;

/**
 * int / int, rounded once to the nearest float as Python does, also when
 * the ints themselves are beyond the floats.
 * @param {bigint} x
 * @param {bigint} y
 */
function intTrueDiv(x, y) {
  if (y === 0n) throw new PyError("ZeroDivisionError", "division by zero");
  if (x <= EXACT_FLOAT && x >= -EXACT_FLOAT && y <= EXACT_FLOAT && y >= -EXACT_FLOAT)
    return Number(x) / Number(y);
  const negative = x < 0n !== y < 0n;
  const a = x < 0n ? -x : x;
  const b = y < 0n ? -y : y;
  if (a === 0n) return negative ? -0 : 0;
  // A quotient of 60 bits or more, with a last bit that says whether anything
  // was left over, rounds to the same float as the exact quotient.
  spendInt(intBits(a), intBits(b));
  const shift = Math.max(0, bitLength(b) - bitLength(a) + 72);
  spendInt(intBits(a) + shift, intBits(b));
  const scaled = a << BigInt(shift);
  let q = scaled / b;
  if (scaled % b !== 0n) q |= 1n;
  let f;
  if (bitLength(q) - 1 - shift < -1022) {
    // Below the normal floats the result is a whole number of 2**-1074:
    // q is rounded to that once, not to 53 bits first.
    const drop = BigInt(shift - 1074);
    const rest = q & ((1n << drop) - 1n);
    const half = 1n << (drop - 1n);
    let n = q >> drop;
    if (rest > half || (rest === half && (n & 1n) === 1n)) n += 1n;
    f = Number(n) * 5e-324;
  } else {
    f = Number(q);
    if (!Number.isFinite(f))
      throw new PyError("OverflowError", "integer division result too large for a float");
    for (let left = shift; left > 0; left -= 1000) f *= 2 ** -Math.min(left, 1000);
  }
  return negative ? -f : f;
}

/**
 * float ** float as CPython's float_pow (Objects/floatobject.c) has it: the
 * cases with nan, an infinity, a zero or a negative base are settled first,
 * so that they are the same on every platform, and 1 to any power is 1.
 * JavaScript's own ** makes nan of 1 ** nan and of (-1) ** inf.
 * @param {number} x
 * @param {number} y
 */
function floatPow(x, y) {
  if (y === 0) return 1;
  if (Number.isNaN(x)) return x;
  if (Number.isNaN(y)) return x === 1 ? 1 : y;
  if (!Number.isFinite(y)) {
    const size = Math.abs(x);
    if (size === 1) return 1;
    return y > 0 === size > 1 ? Infinity : 0;
  }
  const odd = Math.abs(y) % 2 === 1;
  if (!Number.isFinite(x)) {
    if (y > 0) return odd ? x : Infinity;
    return odd && x < 0 ? -0 : 0;
  }
  if (x === 0) {
    if (y < 0) throw new PyError("ZeroDivisionError", "0.0 cannot be raised to a negative power");
    return odd ? x : 0;
  }
  let base = x;
  if (x < 0) {
    if (!Number.isInteger(y)) throw new PyError("ValueError", "complex results are not supported");
    base = -x;
  }
  if (base === 1) return x < 0 && odd ? -1 : 1;
  const r = base ** y;
  if (!Number.isFinite(r))
    throw new PyError("OverflowError", "(34, 'Numerical result out of range')");
  return x < 0 && odd ? -r : r;
}

/** The exact number of bits of an int's size. @param {bigint} v */
function bitLength(v) {
  const a = v < 0n ? -v : v;
  return a === 0n ? 0 : a.toString(2).length;
}

/** int ** int for an exponent that is not negative. @param {bigint} x @param {bigint} y */
function intPow(x, y) {
  if (y === 0n || x === 1n) return 1n;
  if (x === 0n) return 0n;
  if (x === -1n) return y % 2n === 0n ? 1n : -1n;
  // Every doubling of |x| adds a bit for each step of y.
  const bits = bitLength(x);
  if (y > BigInt(LIMITS.intBits) || (bits - 1) * Number(y) >= LIMITS.intBits)
    throw new PyError("MemoryError", `an integer of more than ${LIMITS.intBits} bits`);
  spendInt(bits * Number(y), bits * Number(y));
  return checkInt(x ** y);
}

/** How many times a str, list or tuple is repeated. @param {bigint | boolean} k */
function repeatCount(k) {
  const n = BigInt(k);
  if (n > 0x7fffffffffffffffn || n < -0x8000000000000000n)
    throw new PyError("OverflowError", "cannot fit 'int' into an index-sized integer");
  return n <= 0n ? 0 : Number(n);
}

/**
 * `items` repeated `times` times.
 * @param {PyValue[]} items
 * @param {number} times
 */
function repeated(items, times) {
  if (items.length === 0 || times === 0) return [];
  itemCount(items.length * times);
  /** @type {PyValue[]} */
  const out = [];
  for (let k = 0; k < times; k++) for (const x of items) out.push(x);
  return out;
}

/**
 * The items of a list, tuple, str, dict or view of one; null for anything else.
 * @param {PyValue} v
 * @returns {PyValue[] | null}
 */
function looseItems(v) {
  if (Array.isArray(v)) return v;
  if (v instanceof PyTuple) return v.items;
  if (typeof v === "string") return [...v];
  if (v instanceof PyDict) return v.keys();
  if (v instanceof PyView) return v.list();
  return null;
}

/** A set of such items, or of a set's; null for anything else. @param {PyValue} v */
function looseSet(v) {
  if (v instanceof PySet) return v;
  const items = looseItems(v);
  if (items === null) return null;
  const s = new PySet(false);
  for (const x of items) s.add(x);
  return s;
}

/** Whether v is the keys or the items of a dict, which act as a set. @param {PyValue} v @returns {v is PyView} */
const isSetView = (v) => v instanceof PyView && v.kind !== "dict_values";

/**
 * `item in view` for the keys or the items of a dict. An item of
 * d.items() is a tuple of a key that the dict has and a value equal to
 * the one it holds, so the values need not be hashable.
 * @param {PyView} view
 * @param {PyValue} item
 */
export function viewHas(view, item) {
  if (view.kind === "dict_keys") return view.dict.has(item);
  if (!(item instanceof PyTuple) || item instanceof PyRange || item.items.length !== 2)
    return false;
  const entry = view.dict.map.get(PyDict.keyOf(item.items[0]));
  return entry !== undefined && itemEq(entry[1], item.items[1]);
}

/**
 * The items that two sets share. Of two equal items, such as 1 and True,
 * Python keeps the one of the set it walks over, which is the smaller of
 * the two, and the second when they are as big; the result is of the kind
 * of the first.
 * @param {PySet} a
 * @param {PySet} b
 */
export function intersectSets(a, b) {
  spend(1 + ((a.map.size + b.map.size) >> 2));
  const out = new PySet(a.frozen);
  const [walked, other] = b.map.size > a.map.size ? [a, b] : [b, a];
  for (const [k, v] of walked.map) if (other.map.has(k)) out.add(v);
  return out;
}

/**
 * a & b where one of them is the keys or the items of a dict
 * (_PyDictView_Intersect in CPython's Objects/dictobject.c).
 * @param {PyValue} a
 * @param {PyValue} b
 */
function viewIntersection(a, b) {
  let [view, other] = isSetView(a) ? [a, b] : [/** @type {PyView} */ (b), a];
  const out = new PySet(false);
  // A set that is no smaller looks the view's items up, and those are kept.
  if (other instanceof PySet && !other.frozen && view.dict.map.size <= other.map.size) {
    spend(1 + (view.dict.map.size >> 2));
    for (const v of view.list()) if (other.map.has(PyDict.keyOf(v))) out.add(v);
    return out;
  }
  // Of two views the smaller is walked over; anything else is.
  if (isSetView(other) && other.dict.map.size > view.dict.map.size) [view, other] = [other, view];
  const walked = other instanceof PySet ? other.members() : looseItems(other);
  if (walked === null) return undefined;
  spend(1 + (walked.length >> 2));
  for (const v of walked) if (viewHas(view, v)) out.add(v);
  return out;
}

/**
 * The operators of sets, also for the keys and items of a dict.
 * @param {string} op
 * @param {PyValue} a
 * @param {PyValue} b
 * @returns {PySet | undefined}
 */
function setOperator(op, a, b) {
  if (!"|&-^".includes(op)) return undefined;
  const sets = a instanceof PySet && b instanceof PySet;
  // The keys and the items of a dict combine with anything that has items.
  if (!sets && !isSetView(a) && !isSetView(b)) return undefined;
  if (op === "&") return sets ? intersectSets(a, b) : viewIntersection(a, b);
  const sa = isSetView(a) ? asSet(a) : looseSet(a);
  const sb = isSetView(b) ? asSet(b) : looseSet(b);
  if (!sa || !sb) return undefined;
  // Every item of the first is looked up in the second, and for ^ the other way too.
  spend(1 + sa.map.size + (op === "^" ? sb.map.size : sb.map.size >> 2));
  // Two sets give one of the kind of the first; a view always gives a set.
  const out = new PySet(sets && a.frozen);
  if (op === "|") {
    // Of two equal items the first stays.
    for (const v of sa.map.values()) out.add(v);
    for (const v of sb.map.values()) out.add(v);
  } else {
    for (const [k, v] of sa.map) if (!sb.map.has(k)) out.add(v);
    if (op === "^") for (const [k, v] of sb.map) if (!sa.map.has(k)) out.add(v);
  }
  return out;
}

/**
 * Binary arithmetic with Python semantics.
 * @param {string} op one of + - * / // % ** << >> & | ^
 * @param {PyValue} a
 * @param {PyValue} b
 * @returns {PyValue}
 */
export function binary(op, a, b) {
  if (typeof a === "boolean" && typeof b === "boolean") {
    if (op === "&") return a && b;
    if (op === "|") return a || b;
    if (op === "^") return a !== b;
  }
  if (isNumber(a) && isNumber(b)) {
    const x = num(a);
    const y = num(b);
    if (typeof x === "bigint" && typeof y === "bigint") {
      const small = x < SMALL_INT && x > -SMALL_INT && y < SMALL_INT && y > -SMALL_INT;
      switch (op) {
        case "+":
          return small ? x + y : checkInt(x + y);
        case "-":
          return small ? x - y : checkInt(x - y);
        case "*":
          if (small) return x * y;
          spendInt(intBits(x), intBits(y));
          return checkInt(x * y);
        case "/":
          return intTrueDiv(x, y);
        case "//":
          if (!small) spendInt(intBits(x), intBits(y));
          return intDivmod(x, y).div;
        case "%":
          if (!small) spendInt(intBits(x), intBits(y));
          return intDivmod(x, y).mod;
        case "**":
          // An int to a negative power is the power of two floats.
          return y >= 0n ? intPow(x, y) : floatPow(floatOf(x), floatOf(y));
        case "<<":
          if (y < 0n) throw new PyError("ValueError", "negative shift count");
          if (x === 0n) return 0n;
          if (y > BigInt(LIMITS.intBits))
            throw new PyError("MemoryError", `an integer of more than ${LIMITS.intBits} bits`);
          return checkInt(x << y);
        case ">>":
          if (y < 0n) throw new PyError("ValueError", "negative shift count");
          if (y > BigInt(LIMITS.intBits)) return x < 0n ? -1n : 0n;
          return small ? x >> y : checkInt(x >> y);
        case "&":
          return small ? x & y : checkInt(x & y);
        case "|":
          return small ? x | y : checkInt(x | y);
        case "^":
          return small ? x ^ y : checkInt(x ^ y);
      }
    }
    // No float goes with these, whatever the int beside it.
    if (op === "<<" || op === ">>" || op === "&" || op === "|" || op === "^")
      return unsupported(op, a, b);
    const fx = floatOf(x);
    const fy = floatOf(y);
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
      case "**":
        return floatPow(fx, fy);
    }
    return unsupported(op, a, b);
  }
  if (op === "+") {
    if (typeof a === "string" && typeof b === "string") {
      textLength(a.length + b.length);
      return a + b;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      itemCount(a.length + b.length);
      return [...a, ...b];
    }
    if (isPlainTuple(a) && isPlainTuple(b)) {
      itemCount(a.items.length + b.items.length);
      return new PyTuple([...a.items, ...b.items]);
    }
  }
  if (op === "*") {
    const rep = (/** @type {PyValue} */ s, /** @type {PyValue} */ k) => {
      if (typeof k !== "bigint" && typeof k !== "boolean") return undefined;
      if (typeof s === "string") {
        const times = repeatCount(k);
        if (s.length === 0 || times === 0) return "";
        textLength(s.length * times);
        return s.repeat(times);
      }
      if (Array.isArray(s)) return repeated(s, repeatCount(k));
      if (isPlainTuple(s)) return new PyTuple(repeated(s.items, repeatCount(k)));
      return undefined;
    };
    const r = rep(a, b) ?? rep(b, a);
    if (r !== undefined) return r;
  }
  if (op === "%" && typeof a === "string") return percentFormat(a, b);
  if (op === "|" && a instanceof PyDict && b instanceof PyDict) {
    const d = new PyDict();
    for (const [k, v] of [...a.map.values(), ...b.map.values()]) d.set(k, v);
    return d;
  }
  return setOperator(op, a, b) ?? unsupported(op, a, b);
}

/** A tuple that is not a range. @param {PyValue} v @returns {v is PyTuple} */
const isPlainTuple = (v) => v instanceof PyTuple && !(v instanceof PyRange);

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
  if (op === "-") return typeof x === "bigint" ? checkInt(-x) : -x;
  if (op === "+") return x;
  if (typeof x !== "bigint")
    throw new PyError("TypeError", `bad operand type for unary ~: '${typeName(a)}'`);
  return checkInt(~x);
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
  // A float far from 1 has hundreds of digits.
  spend(4 + (Math.abs(e) >> 3));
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
 * Python's round(x, n) of a finite float, for any n: the float nearest to
 * its exact decimal value rounded to n places, ties to even. A negative n
 * rounds to tens, hundreds and so on, and what does not fit a float is
 * the error Python has for it.
 * @param {number} x
 * @param {number} n
 * @returns {number}
 */
export function roundFloat(x, n) {
  if (x === 0 || !Number.isFinite(x)) return x;
  const neg = x < 0;
  const { digits, point } = exactDecimal(Math.abs(x));
  // x is 0.DIGITS x 10^point, and point + n of those digits are kept.
  const keep = point + n;
  let size = 0;
  if (keep >= 0) {
    const r = roundDigits(digits, keep);
    size = Number(`${(r.carry ? "1" : "") + r.digits || "0"}e${-n}`);
    if (size === Infinity)
      throw new PyError("OverflowError", "rounded value too large to represent");
  }
  return neg ? -size : size;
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
 * kept for g. `dot0` is g as format() uses it for a float with a precision
 * and no type: at least one digit after the point, and an exponent one
 * digit sooner.
 * @param {number} x
 * @param {number} p
 * @param {string} type
 * @param {boolean} [alt]
 * @param {boolean} [dot0]
 */
export function formatFloat(x, p, type, alt = false, dot0 = false) {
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
  if (exp < -4 || exp >= (dot0 ? P - 1 : P)) {
    mant = `${d[0]}.${d.slice(1)}`;
    tail = expText(exp);
  } else if (exp >= 0) mant = `${d.slice(0, exp + 1)}.${d.slice(exp + 1)}`;
  else mant = `0.${"0".repeat(-exp - 1)}${d}`;
  if (!alt) mant = mant.replace(/0+$/, "").replace(/\.$/, "");
  if (dot0 && tail === "" && !mant.includes(".")) mant += ".0";
  return sign + mant + tail;
}

/** Python ascii(): repr() with every non-ASCII character escaped. @param {PyValue} v */
export function asciiRepr(v) {
  const text = pyRepr(v);
  if (!NOT_ASCII.test(text)) return text;
  spend(text.length);
  let out = "";
  for (const ch of text) {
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
  const args = arg instanceof PyTuple && !(arg instanceof PyRange) ? arg.items : [arg];
  // CPython treats anything with item access, other than a tuple or a str,
  // as a mapping: it may be used by key, and may be left unused. A range
  // is one of them, and so one argument and not a tuple of them.
  const mapping =
    arg instanceof PyDict || Array.isArray(arg) || arg instanceof PyRange ? arg : null;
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
    // One step for each conversion, so that a long format string counts.
    spend();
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
        throw new PyError(
          "TypeError",
          `${Array.isArray(mapping) ? "list" : "range"} indices must be integers or slices, not str`,
        );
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
      if (prec !== null) body = firstChars(body, prec);
      numeric = false;
    } else if (c === "c") {
      if (typeof v === "string") {
        if (firstChars(v, 1) !== v || v === "")
          throw new PyError(
            "TypeError",
            `%c requires an int or a unicode character, not a string of length ${[...v].length}`,
          );
        body = v;
      } else if (typeof v === "bigint" || typeof v === "boolean") {
        const n = BigInt(v);
        if (n < 0n || n > 0x10ffffn)
          throw new PyError("OverflowError", "%c arg not in range(0x110000)");
        if (n >= 0xd800n && n <= 0xdfffn) throw surrogate(Number(n));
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
      body = lower === "x" ? abs.toString(16) : lower === "o" ? abs.toString(8) : intText(abs);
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
    // A character takes two units at most: text of twice the width or more
    // needs no padding, and is not walked to find that out.
    const whole = sign + prefix + body;
    const pad = whole.length >= 2 * width ? 0 : Math.max(0, width - [...whole].length);
    // The work is in each piece; the limit is on all of them together.
    textLength(pad + sign.length + prefix.length + body.length);
    if (out.length + pad + body.length > LIMITS.text) textLength(out.length + pad + body.length);
    if (left) out += sign + prefix + body + " ".repeat(pad);
    else if (numeric && zero) out += sign + prefix + "0".repeat(pad) + body;
    else out += " ".repeat(pad) + sign + prefix + body;
  }
  if (k < args.length && mapping === null)
    throw new PyError("TypeError", "not all arguments converted during string formatting");
  return out;
}

/**
 * The parts of a format spec. `width` and `precision` are -1 when not
 * given; `group` is how many digits stand between two separators.
 * @typedef {{ fill: string, align: string, sign: string, z: boolean, alt: boolean,
 *   width: number, sep: string, group: number, precision: number, type: string }} FormatSpec
 */

/**
 * Reads a format spec as CPython does:
 * [[fill]align][sign][z][#][0][width][grouping][.precision][type]
 * @param {string} spec
 * @param {string} defaultType what no type means: "s", "d" or "" (a float)
 * @param {string} defaultAlign
 * @returns {FormatSpec}
 */
function parseFormatSpec(spec, defaultType, defaultAlign) {
  // A fill character beyond the basic plane is one character, not two.
  const c = [...spec];
  let pos = 0;
  let fill = " ";
  let align = defaultAlign;
  let fillGiven = false;
  let alignGiven = false;
  if (c.length >= 2 && "<>=^".includes(c[1])) {
    fill = c[0];
    align = c[1];
    fillGiven = true;
    alignGiven = true;
    pos = 2;
  } else if (c.length >= 1 && "<>=^".includes(c[0])) {
    align = c[0];
    alignGiven = true;
    pos = 1;
  }
  let sign = "";
  if (pos < c.length && "+- ".includes(c[pos])) sign = c[pos++];
  let z = false;
  if (c[pos] === "z") {
    z = true;
    pos++;
  }
  let alt = false;
  if (c[pos] === "#") {
    alt = true;
    pos++;
  }
  if (!fillGiven && c[pos] === "0") {
    fill = "0";
    // Zeros go between the sign and the digits of a number, and after text.
    if (!alignGiven && defaultAlign === ">") align = "=";
    pos++;
  }
  /** The digits here as a number, or -1 when there are none. */
  const integer = () => {
    let digits = "";
    while (pos < c.length && c[pos] >= "0" && c[pos] <= "9") digits += c[pos++];
    // Python reads the digits of every script; only these are read here.
    if (pos < c.length && /^\p{Nd}$/u.test(c[pos]))
      throw new PyError(
        "ValueError",
        `a digit that is not one of 0 to 9 in the format spec '${spec}' is not supported`,
      );
    if (digits === "") return -1;
    if (digits.length > 19 || BigInt(digits) > 0x7fffffffffffffffn)
      throw new PyError("ValueError", "Too many decimal digits in format string");
    return Number(digits);
  };
  const width = integer();
  if (width > 100_000) throw new PyError("ValueError", "the width or precision is too big");
  let sep = "";
  if (c[pos] === ",") {
    sep = ",";
    pos++;
  }
  if (c[pos] === "_") {
    if (sep !== "") throw new PyError("ValueError", "Cannot specify both ',' and '_'.");
    sep = "_";
    pos++;
  }
  if (c[pos] === "," && sep === "_")
    throw new PyError("ValueError", "Cannot specify both ',' and '_'.");
  let precision = -1;
  if (c[pos] === ".") {
    pos++;
    precision = integer();
    if (precision < 0) throw new PyError("ValueError", "Format specifier missing precision");
    // Of text, a precision is the most characters to keep: any number will do.
    if (precision > 100_000 && defaultType !== "s")
      throw new PyError("ValueError", "the width or precision is too big");
  }
  if (c.length - pos > 1) throw new PyError("ValueError", `Invalid format specifier '${spec}'`);
  const type = pos < c.length ? c[pos] : defaultType;
  let group = 0;
  if (sep !== "") {
    if (type === "" || "defgEGF%".includes(type)) group = 3;
    // Binary, octal and hexadecimal digits are grouped by four, with "_" only.
    else if ("boxX".includes(type) && sep === "_") group = 4;
    else throw new PyError("ValueError", `Cannot specify '${sep}' with '${type}'.`);
  }
  return { fill, align, sign, z, alt, width, sep, group, precision, type };
}

/** @param {string} type @param {PyValue} v */
const unknownFormatCode = (type, v) =>
  new PyError("ValueError", `Unknown format code '${type}' for object of type '${typeName(v)}'`);

/**
 * The digits of a number with a separator between groups, filled with
 * zeros up to a width, as CPython's _PyUnicode_InsertThousandsGrouping
 * does: the zeros are grouped too, and no group starts with a separator.
 * @param {string} digits
 * @param {number} minWidth
 * @param {number} group 0 for no grouping
 * @param {string} sep
 */
function groupDigits(digits, minWidth, group, sep) {
  let min = Math.max(0, minWidth);
  let remaining = digits.length;
  if (group === 0) return digits.padStart(Math.max(remaining, min, 1), "0");
  spend(Math.max(remaining, min) >> 2);
  /** @type {string[]} */
  const parts = [];
  for (;;) {
    const len = Math.min(group, Math.max(remaining, min, 1));
    const chars = Math.min(remaining, len);
    parts.push("0".repeat(len - chars) + digits.slice(remaining - chars, remaining));
    remaining -= chars;
    min -= len;
    if (remaining <= 0 && min <= 0) break;
    min -= sep.length;
  }
  return parts.reverse().join(sep);
}

/**
 * Lays a number out in its width: padding, sign, prefix, padding after the
 * sign, grouped digits, decimal point, the rest, padding.
 * @param {FormatSpec} f
 * @param {boolean} negative
 * @param {string} prefix "0x" and the like
 * @param {string} digits the digits before the decimal point
 * @param {string} decimal "." or nothing
 * @param {string} rest what follows: decimals, an exponent, "%", or "inf"
 * @param {number} [restWidth] the characters of `rest`, when not its length
 */
function numberLayout(f, negative, prefix, digits, decimal, rest, restWidth = rest.length) {
  const sign = negative ? "-" : f.sign === "+" || f.sign === " " ? f.sign : "";
  const fixed = sign.length + prefix.length + decimal.length + restWidth;
  const min = f.fill === "0" && f.align === "=" ? f.width - fixed : 0;
  // "inf", "nan" and a character have no digits to group or to fill up.
  const grouped = digits === "" ? "" : groupDigits(digits, min, f.group, f.sep);
  const pad = Math.max(0, f.width - fixed - grouped.length);
  let left = 0;
  let inner = 0;
  let right = 0;
  if (f.align === "<") right = pad;
  else if (f.align === "^") {
    left = pad >> 1;
    right = pad - left;
  } else if (f.align === "=") inner = pad;
  else left = pad;
  textLength(fixed + grouped.length + pad * f.fill.length);
  return (
    f.fill.repeat(left) +
    sign +
    prefix +
    f.fill.repeat(inner) +
    grouped +
    decimal +
    rest +
    f.fill.repeat(right)
  );
}

/** format() of a str. @param {string} s @param {FormatSpec} f */
function formatText(s, f) {
  if (f.type !== "s") throw unknownFormatCode(f.type, s);
  if (f.sign !== "")
    throw new PyError(
      "ValueError",
      `${f.sign === " " ? "Space" : "Sign"} not allowed in string format specifier`,
    );
  if (f.z)
    throw new PyError(
      "ValueError",
      "Negative zero coercion (z) not allowed in string format specifier",
    );
  if (f.alt)
    throw new PyError("ValueError", "Alternate form (#) not allowed in string format specifier");
  if (f.align === "=")
    throw new PyError("ValueError", "'=' alignment not allowed in string format specifier");
  const body = f.precision >= 0 ? firstChars(s, f.precision) : s;
  // A character takes two units at most: text of twice the width needs no padding.
  const pad =
    f.width < 0 || body.length >= 2 * f.width ? 0 : Math.max(0, f.width - [...body].length);
  const left = f.align === ">" ? pad : f.align === "^" ? pad >> 1 : 0;
  textLength(body.length + pad * f.fill.length);
  return f.fill.repeat(left) + body + f.fill.repeat(pad - left);
}

/** format() of an int with one of the types b c d o x X n. @param {bigint} n @param {FormatSpec} f */
function formatInteger(n, f) {
  if (f.precision >= 0)
    throw new PyError("ValueError", "Precision not allowed in integer format specifier");
  if (f.z)
    throw new PyError(
      "ValueError",
      "Negative zero coercion (z) not allowed in integer format specifier",
    );
  if (f.type === "c") {
    if (f.sign !== "")
      throw new PyError("ValueError", "Sign not allowed with integer format specifier 'c'");
    if (f.alt)
      throw new PyError(
        "ValueError",
        "Alternate form (#) not allowed with integer format specifier 'c'",
      );
    if (n < 0n || n > 0x10ffffn)
      throw new PyError("OverflowError", "%c arg not in range(0x110000)");
    if (n >= 0xd800n && n <= 0xdfffn) throw surrogate(Number(n));
    return numberLayout(f, false, "", "", "", String.fromCodePoint(Number(n)), 1);
  }
  const abs = n < 0n ? -n : n;
  // "n" goes by the locale, and Python starts in the "C" locale: no separators.
  const base = f.type === "b" ? 2 : f.type === "o" ? 8 : f.type === "d" || f.type === "n" ? 10 : 16;
  let digits = base === 10 ? intText(abs) : abs.toString(base);
  if (f.type === "X") digits = digits.toUpperCase();
  return numberLayout(f, n < 0n, f.alt && base !== 10 ? `0${f.type}` : "", digits, "", "");
}

/** format() of a float, or of an int with a type of floats. @param {number} x @param {FormatSpec} f */
function formatReal(x, f) {
  const percent = f.type === "%";
  // "n" is "g" as the locale writes it, and Python starts in the "C" locale.
  const type = percent ? "f" : f.type === "n" ? "g" : f.type;
  const value = percent ? x * 100 : x;
  let body;
  if (type === "") {
    if (f.precision >= 0) body = formatFloat(value, f.precision, "g", f.alt, true);
    else {
      // No type and no precision is repr(); "#" keeps a point before an exponent.
      body = floatRepr(value);
      if (f.alt && Number.isFinite(value) && !body.includes(".")) body = body.replace("e", ".e");
    }
  } else {
    const lower = type.toLowerCase();
    body = formatFloat(value, f.precision < 0 ? 6 : f.precision, lower, f.alt);
    if (type !== lower) body = body.toUpperCase();
  }
  if (percent) body += "%";
  let negative = body.startsWith("-");
  if (negative) body = body.slice(1);
  // "z": what rounds to zero is written without a minus sign.
  if (f.z && negative && /^[0.]*(?:e[+-]\d+)?%?$/i.test(body)) negative = false;
  const m = /** @type {RegExpExecArray} */ (/^(\d*)(\.?)(.*)$/s.exec(body));
  return numberLayout(f, negative, "", m[1], m[2], m[3]);
}

/**
 * Python's format(value, spec): what str.format() does with each field.
 * @param {PyValue} v
 * @param {string} spec
 * @returns {string}
 */
export function formatValue(v, spec) {
  if (spec === "") return pyStr(v);
  if (typeof v === "string") return formatText(v, parseFormatSpec(spec, "s", "<"));
  if (typeof v === "bigint" || typeof v === "boolean") {
    const f = parseFormatSpec(spec, "d", ">");
    if ("bcdoxXn".includes(f.type)) return formatInteger(BigInt(v), f);
    if (!"eEfFgG%".includes(f.type)) throw unknownFormatCode(f.type, v);
    const x = toFloat(v);
    if (!Number.isFinite(x))
      throw new PyError("OverflowError", "int too large to convert to float");
    return formatReal(x, f);
  }
  if (typeof v === "number") {
    const f = parseFormatSpec(spec, "", ">");
    if (!"eEfFgGn%".includes(f.type)) throw unknownFormatCode(f.type, v);
    return formatReal(v, f);
  }
  throw new PyError("TypeError", `unsupported format string passed to ${typeName(v)}.__format__`);
}
