// A YAML reader for the files robot descriptions load with
// xacro.load_yaml(): joint limits, calibration, kinematics and controller
// parameters. It gives what PyYAML's safe_load gives (the YAML 1.1 rules the
// official xacro reads with), which tests/yaml.test.js checks against
// PyYAML's own output for every fixture.
//
// Supported: block and flow mappings and sequences, plain, quoted, literal
// (|) and folded (>) scalars, comments, anchors, aliases and merge keys
// (<<), the !!str !!int !!float !!bool !!null tags, and other tags through
// the `tag` option. Not supported, and reported with the line instead of
// being guessed: several documents in one file, explicit keys (?), quoted
// scalars that span lines, "key: value" pairs inside [ ], collections,
// aliases and dates as keys, and a merge on which PyYAML's releases do not
// agree (see Reader.mapping).
//
// Values: mapping -> Map, sequence -> Array, int -> bigint, float -> number,
// bool -> boolean, null -> null, anything else -> string. A date or a time,
// which PyYAML makes an object of, is the text that Python prints for that
// object.

import { LIMITS, numberText, scanFloat, scanInt } from "./xacro/pyvalue.js";

/** @typedef {null | boolean | bigint | number | string} YamlScalar */
/** @typedef {YamlScalar | YamlValue[] | Map<YamlScalar, YamlValue>} YamlValue */
/**
 * @typedef {object} YamlOptions
 * @property {(tag: string, text: string) => YamlValue} [tag] value of a scalar with an
 *   application tag such as `!degrees`; without it such a tag is an error
 */
/**
 * @typedef {object} Pair one "key: value" of a mapping
 * @property {string | number} id what PyYAML 6.0.4 knows the pair by when it merges: see Reader.pairId
 * @property {YamlScalar} key
 * @property {YamlValue} value
 */
/** @typedef {(message: string) => never} Fail */

/** Mappings and sequences inside one another; a value this deep has no use, and deeper would overflow the stack. */
const MAX_DEPTH = 200;

/** Python's limit for the digits of an int read from decimal text (3.11 and later). */
const MAX_INT_DIGITS = LIMITS.intDigits;

const TOO_BIG = `an integer of more than ${LIMITS.intBits} bits is not supported`;

export class YamlError extends Error {
  /** @param {string} message @param {number} line 1-based */
  constructor(message, line) {
    super(`line ${line}: ${message}`);
    this.line = line;
    this.detail = message;
  }
}

const NULLS = new Set(["", "~", "null", "Null", "NULL"]);
const TRUE = new Set(["yes", "Yes", "YES", "true", "True", "TRUE", "on", "On", "ON"]);
const FALSE = new Set(["no", "No", "NO", "false", "False", "FALSE", "off", "Off", "OFF"]);
/** What PyYAML makes a bool of, by the lower case of the text. */
const BOOLS = new Map([
  ["yes", true],
  ["no", false],
  ["true", true],
  ["false", false],
  ["on", true],
  ["off", false],
]);
// PyYAML's float pattern: a float needs a dot, and an exponent needs a sign,
// so "1e-3" and "1.5e3" are text while "1.0e-3" and "1.5e+3" are floats.
const FLOAT =
  /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const INT =
  /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;
// What is a date or a time to PyYAML among the scalars without a tag, and
// the parts that it reads one by.
const TIMESTAMP =
  /^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9]{1,2}(?::[0-9]{2})?))?)$/;
const TIMESTAMP_PARTS =
  /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:(?:[Tt]|[ \t]+)([0-9]{1,2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]*))?(?:[ \t]*(Z|([-+])([0-9]{1,2})(?::([0-9]{2}))?))?)?$/;

/**
 * The kind that PyYAML's resolver gives a scalar without a tag, by its text.
 * @param {string} text
 * @returns {"null" | "bool" | "float" | "int" | "timestamp" | "merge" | "value" | "yaml" | "str"}
 */
function classify(text) {
  // The $ of a Python pattern matches before a line break that ends the
  // text too, and a scalar that is not plain can end with one.
  const s = text.length > 1 && text.endsWith("\n") ? text.slice(0, -1) : text;
  if (NULLS.has(s)) return "null";
  if (TRUE.has(s) || FALSE.has(s)) return "bool";
  if (FLOAT.test(s)) return "float";
  if (INT.test(s)) return "int";
  if (TIMESTAMP.test(s)) return "timestamp";
  if (s === "<<") return "merge";
  if (s === "=") return "value";
  if (s === "!" || s === "&" || s === "*") return "yaml";
  return "str";
}

/**
 * Python's int(text, base) for the bases 2, 8 and 16, or null where it
 * raises ValueError.
 * @param {string} text
 * @param {2 | 8 | 16} base
 * @param {Fail} fail
 * @returns {bigint | null}
 */
function intOfBase(text, base, fail) {
  let t = numberText(text);
  const negative = t[0] === "-";
  if (t[0] === "-" || t[0] === "+") t = t.slice(1);
  const mark = base === 16 ? "0x" : base === 8 ? "0o" : "0b";
  // The mark of the base may stand before the digits, in either case.
  if (t.slice(0, 2).toLowerCase() === mark) t = t.slice(2);
  if (!(base === 16 ? /^[0-9a-fA-F]+$/ : base === 8 ? /^[0-7]+$/ : /^[01]+$/).test(t)) return null;
  if (t.length * (base === 16 ? 4 : base === 8 ? 3 : 1) > LIMITS.intBits) return fail(TOO_BIG);
  const n = BigInt(mark + t);
  return negative ? -n : n;
}

/**
 * PyYAML's construct_yaml_int: the text without its underscores and its
 * sign, read by Python's int() in the base that its start names. Undefined
 * where Python raises an error.
 * @param {string} text
 * @param {Fail} fail for what is not supported here
 * @returns {bigint | undefined}
 */
function constructInt(text, fail) {
  let v = text.replaceAll("_", "");
  const negative = v[0] === "-";
  if (v[0] === "-" || v[0] === "+") v = v.slice(1);
  if (v === "") return undefined;
  /** @type {bigint | null} */
  let n;
  if (v === "0") n = 0n;
  else if (v.startsWith("0b")) n = intOfBase(v.slice(2), 2, fail);
  else if (v.startsWith("0x")) n = intOfBase(v.slice(2), 16, fail);
  else if (v[0] === "0") n = intOfBase(v, 8, fail);
  else if (v.includes(":")) {
    // Base 60, as in 1:30:00. Each part is read by int().
    const parts = v.split(":");
    if (parts.length * 6 > LIMITS.intBits) return fail(TOO_BIG);
    n = 0n;
    for (const part of parts) {
      const digit = scanInt(part);
      if (digit === null) return undefined;
      n = n * 60n + digit;
    }
  } else n = scanInt(v);
  if (n === null) return undefined;
  return negative ? -n : n;
}

/**
 * PyYAML's construct_yaml_float: the text in lower case without its
 * underscores and its sign, read by Python's float(). Undefined where Python
 * raises an error.
 * @param {string} text
 * @returns {number | undefined}
 */
function constructFloat(text) {
  let v = text.replaceAll("_", "").toLowerCase();
  const sign = v[0] === "-" ? -1 : 1;
  if (v[0] === "-" || v[0] === "+") v = v.slice(1);
  if (v === "") return undefined;
  if (v === ".inf") return sign * Infinity;
  if (v === ".nan") return NaN;
  if (v.includes(":")) {
    // Base 60, summed from the last part as PyYAML sums it, which is what
    // the last digit of the result depends on. 60 ** 174 is no float, and
    // Python stops there.
    const parts = v.split(":");
    if (parts.length > 174) return undefined;
    let value = 0;
    let base = 1n;
    for (let k = parts.length - 1; k >= 0; k--) {
      const digit = scanFloat(parts[k]);
      if (digit === null) return undefined;
      value += digit * Number(base);
      base *= 60n;
    }
    return sign * value;
  }
  const x = scanFloat(v);
  return x === null ? undefined : sign * x;
}

/** @param {number} n */
const two = (n) => String(n).padStart(2, "0");

/**
 * A date or a time as the text that Python prints for the object PyYAML
 * makes of it: 2001-12-14t21:59:43.10-05:00 is
 * "2001-12-14 21:59:43.100000-05:00".
 * @param {string} text
 * @param {Fail} fail
 * @returns {string}
 */
function timestampText(text, fail) {
  const m = /** @type {RegExpExecArray} */ (TIMESTAMP_PARTS.exec(text.replace(/\n$/, "")));
  /** @param {string} why @returns {never} */
  const bad = (why) => fail(`${JSON.stringify(text)} is a date to PyYAML, and ${why}`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 1) bad("there is no year 0");
  if (month < 1 || month > 12) bad("its month is not one of 1 to 12");
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day < 1 || day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1])
    bad("its month has no such day");
  const date = `${m[1]}-${two(month)}-${two(day)}`;
  if (m[4] === undefined) return date;
  const [hour, minute, second] = [Number(m[4]), Number(m[5]), Number(m[6])];
  if (hour > 23) bad("its hour is not one of 0 to 23");
  if (minute > 59) bad("its minute is not one of 0 to 59");
  if (second > 59) bad("its second is not one of 0 to 59");
  let out = `${date} ${two(hour)}:${two(minute)}:${two(second)}`;
  // Six digits of the fraction count, and one that is zero is not printed.
  const micro = (m[7] ?? "").slice(0, 6).padEnd(6, "0");
  if (Number(micro) !== 0) out += `.${micro}`;
  if (m[9] !== undefined) {
    const offset = Number(m[10]) * 60 + Number(m[11] ?? 0);
    if (offset >= 24 * 60) bad("its time zone is a day or more from UTC");
    out += `${m[9] === "-" && offset !== 0 ? "-" : "+"}${two(Math.floor(offset / 60))}:${two(offset % 60)}`;
  } else if (m[8] !== undefined) out += "+00:00";
  return out;
}

/**
 * The value of a scalar that has no tag and is not quoted, as PyYAML's
 * resolver and constructors make it.
 * @param {string} text
 * @param {boolean} asKey whether the scalar is the key of a mapping
 * @param {Fail} fail
 * @returns {YamlScalar}
 */
function resolved(text, asKey, fail) {
  const shown = JSON.stringify(text);
  const kind = classify(text);
  if (kind === "null") return null;
  if (kind === "bool") {
    const v = BOOLS.get(text.toLowerCase());
    // The pattern lets a line break follow the word, and the table of the
    // words does not.
    return v === undefined
      ? fail(`${shown} is a bool to PyYAML, which then cannot read it with the line break`)
      : v;
  }
  if (kind === "float") {
    const v = constructFloat(text);
    return v === undefined
      ? fail(`${shown} is a float to PyYAML, and Python's float() does not read it`)
      : v;
  }
  if (kind === "int") {
    const v = constructInt(text, fail);
    if (v !== undefined) return v;
    return fail(
      text.replace(/[^0-9]/g, "").length > MAX_INT_DIGITS
        ? `an integer of more than ${MAX_INT_DIGITS} digits, which Python does not read`
        : `${shown} is an int to PyYAML, and Python's int() does not read it`,
    );
  }
  if (kind === "timestamp") {
    if (asKey)
      return fail(
        `a date as a mapping key is not supported (${shown}): PyYAML makes a date object of it; a quoted one is text`,
      );
    return timestampText(text, fail);
  }
  // YAML 1.1 gives = and << a type of their own, which PyYAML's safe loader
  // does not construct. As a key, = is text to it.
  if (kind === "value" && asKey) return text;
  if (kind !== "str")
    return fail(`a plain ${text} is not text to PyYAML, which does not load it: quote it`);
  return text;
}

/**
 * The value of a plain (unquoted) scalar under YAML 1.1's rules, as PyYAML
 * applies them.
 * @param {string} s
 * @returns {YamlScalar}
 */
export function resolveScalar(s) {
  return resolved(s, false, (message) => {
    throw new YamlError(message, 1);
  });
}

/**
 * What tells two keys apart to a Python dict, which holds what PyYAML
 * reads: 1, 1.0 and True are one key there, and so are 0, -0.0 and False.
 * @param {YamlScalar} key
 */
function keyId(key) {
  if (key === null) return "n";
  if (typeof key === "string") return `s${key}`;
  if (typeof key === "boolean") return key ? "i1" : "i0";
  if (typeof key === "bigint") return `i${key.toString(16)}`;
  return Number.isInteger(key) ? `i${BigInt(key).toString(16)}` : `f${key}`;
}

/**
 * The mapping that a Python dict makes of pairs in their order: a key that
 * comes again keeps its place and the key first written, and takes the new
 * value.
 * @param {Iterable<{ key: YamlScalar, value: YamlValue }>} pairs
 * @returns {Map<YamlScalar, YamlValue>}
 */
function dict(pairs) {
  /** @type {Map<YamlScalar, YamlValue>} */
  const map = new Map();
  /** @type {Map<string, YamlScalar>} */
  const first = new Map();
  for (const { key, value } of pairs) {
    const id = keyId(key);
    if (first.has(id)) map.set(/** @type {YamlScalar} */ (first.get(id)), value);
    else {
      first.set(id, key);
      map.set(key, value);
    }
  }
  return map;
}

/**
 * Whether two values are the same one, or print the same.
 * @param {YamlValue} a
 * @param {YamlValue} b
 * @param {{ left: number }} budget the values that may still be looked at
 * @returns {boolean}
 */
function sameValue(a, b, budget) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++)
      if (--budget.left < 0 || !sameValue(a[k], b[k], budget)) return false;
    return true;
  }
  if (Array.isArray(b) || a.size !== b.size) return false;
  const other = b.entries();
  for (const [key, value] of a) {
    const [key2, value2] = /** @type {[YamlScalar, YamlValue]} */ (other.next().value);
    if (--budget.left < 0 || !Object.is(key, key2) || !sameValue(value, value2, budget))
      return false;
  }
  return true;
}

const ESCAPES = /** @type {Record<string, string>} */ ({
  0: "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\x85",
  _: "\xa0",
  L: "\u2028",
  P: "\u2029",
});
const HEX_ESCAPES = /** @type {Record<string, number>} */ ({ x: 2, u: 4, U: 8 });

// The white space of YAML's structure is the space. PyYAML takes a tab for
// white space only inside a quoted scalar, a block scalar and a comment, and
// a no-break space, or any other space of Unicode, is a character like a
// letter: it belongs to the text it stands in.
const TAB =
  "a tab outside a quoted scalar, a block scalar and a comment: PyYAML takes a tab for white space nowhere else";

/** s without the spaces at its start. @param {string} s */
function dropSpaces(s) {
  let b = 0;
  while (s[b] === " ") b++;
  return b === 0 ? s : s.slice(b);
}

/** s without the spaces at its end. @param {string} s */
function dropEndSpaces(s) {
  let e = s.length;
  while (e > 0 && s[e - 1] === " ") e--;
  return e === s.length ? s : s.slice(0, e);
}

/**
 * Where the text ends that a comment follows: a # that starts the text or
 * follows a space. -1 without a comment. The text stands outside a quoted
 * scalar.
 * @param {string} s
 */
const commentAt = (s) => (s[0] === "#" ? 0 : s.indexOf(" #"));

/** @param {string} body */
const isDash = (body) => body === "-" || body.startsWith("- ");

/** The --- or ... that starts or ends a document, at the start of a line. @param {string} body @param {string} mark */
const isMarker = (body, mark) => body === mark || body.startsWith(`${mark} `);

/** The name of an anchor, as PyYAML reads one. */
const ANCHOR = /^[0-9A-Za-z_-]+$/;

/**
 * Folds the lines of a > scalar: a line break between two lines of text is
 * a space, an empty line is a line break, and breaks next to more indented
 * lines are kept.
 * @param {string[]} lines
 */
function fold(lines) {
  let out = "";
  /** @type {string | null} */
  let prev = null;
  let k = 0;
  while (k < lines.length) {
    let blanks = 0;
    while (k < lines.length && lines[k] === "") {
      blanks++;
      k++;
    }
    if (k >= lines.length) break;
    const cur = lines[k++];
    if (prev === null) out += "\n".repeat(blanks);
    else if (/^[ \t]/.test(prev) || /^[ \t]/.test(cur)) out += "\n".repeat(blanks + 1);
    else out += blanks === 0 ? " " : "\n".repeat(blanks);
    out += cur;
    prev = cur;
  }
  return out;
}

// What PyYAML's reader refuses anywhere in a document: control characters
// and the code points that are no character, half a surrogate pair among
// them ("special characters are not allowed").
const UNACCEPTABLE = /[^\x09\x0A\x0D\x20-\x7E\x85\xA0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
// Line breaks to YAML that are not line breaks to most that write a file.
const RARE_BREAK = /[\x85\u2028\u2029]/;

/** The line of a position, counted from 1. @param {string} text @param {number} index */
const lineAt = (text, index) => text.slice(0, index).split(/\r\n?|\n/).length;

class Reader {
  /** @param {string} text @param {YamlOptions} opts */
  constructor(text, opts) {
    const bad = UNACCEPTABLE.exec(text);
    if (bad) {
      const code = /** @type {number} */ (bad[0].codePointAt(0));
      throw new YamlError(
        `unacceptable character #x${code.toString(16).padStart(4, "0")}: special characters are not allowed`,
        lineAt(text, bad.index),
      );
    }
    const rare = RARE_BREAK.exec(text);
    if (rare)
      throw new YamlError(
        `the line break U+${rare[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} is not supported: end the line with a line feed`,
        lineAt(text, rare.index),
      );
    // A carriage return alone ends a line too.
    this.lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
    // The line break that ends the last line does not start another one.
    /** whether the last line ends without a line break, which a block scalar keeps count of */
    this.open = true;
    if (this.lines.length > 1 && this.lines[this.lines.length - 1] === "") {
      this.lines.pop();
      this.open = false;
    }
    this.i = 0;
    this.opts = opts;
    this.started = false;
    /** whether a ... has ended the document */
    this.ended = false;
    /** @type {Map<string, YamlValue>} */
    this.anchors = new Map();
    /** what a merge takes from each mapping: see mapping() @type {WeakMap<Map<YamlScalar, YamlValue>, Pair[]>} */
    this.views = new WeakMap();
    /** the keys given an identity so far: see pairId() */
    this.ids = 0;
    /** mappings and sequences inside one another at the moment */
    this.depth = 0;
  }

  /** One level deeper into the document; the functions here call themselves for each. */
  deeper() {
    if (++this.depth > MAX_DEPTH)
      this.fail(`mappings and sequences are nested more than ${MAX_DEPTH} levels deep`);
  }

  /**
   * @param {string} message
   * @param {number} [line] 0-based
   * @returns {never}
   */
  fail(message, line = this.i) {
    throw new YamlError(message, Math.min(line, this.lines.length - 1) + 1);
  }

  /**
   * The next line that has content, which `this.i` then points at; null at
   * the end of the document.
   * @returns {{ indent: number, body: string } | null}
   */
  next() {
    for (; this.i < this.lines.length; this.i++) {
      const raw = this.lines[this.i];
      const body = dropSpaces(raw);
      if (body === "" || body[0] === "#") continue;
      // A tab is no indentation, and a line with nothing but white space is
      // not empty to PyYAML when a tab is part of it.
      if (body[0] === "\t")
        this.fail(/^[ \t]*$/.test(body) ? TAB : "a tab cannot be used for indentation");
      const indent = raw.length - body.length;
      if (indent === 0 && this.started) {
        if (isMarker(body, "...")) {
          if (this.cut(body.slice(3)) !== "") this.fail("unexpected text after ...");
          this.ended = true;
          continue;
        }
        if (isMarker(body, "---")) this.fail("several documents in one file are not supported");
      }
      // After the ... that ends the document only comments may follow.
      if (this.ended) this.fail("several documents in one file are not supported");
      return { indent, body };
    }
    return null;
  }

  /**
   * A line that starts with %, as PyYAML reads one: %YAML with a version
   * 1.x, or a name of its own, whose line is skipped.
   * @param {string} body
   * @param {boolean} version whether a %YAML has been read
   * @returns {boolean} the same, after this line
   */
  directive(body, version) {
    const m = /^%([0-9A-Za-z_-]+)(?: |$)/.exec(body);
    if (!m)
      return this.fail(
        "a % at the start of a line starts a directive: a name of letters, digits, - and _, then a space",
      );
    if (m[1] === "TAG") this.fail("the %TAG directive is not supported");
    if (m[1] !== "YAML") return version;
    const v = /^ *([0-9]+)\.([0-9]+)(?: +(?:#.*)?)?$/.exec(body.slice(m[0].length));
    if (!v || v[1].length > MAX_INT_DIGITS || v[2].length > MAX_INT_DIGITS)
      return this.fail("%YAML needs a version, as in %YAML 1.1");
    if (version) this.fail("%YAML stands twice");
    if (!/^0*1$/.test(v[1])) this.fail("%YAML: only a version 1.x is read");
    return true;
  }

  /** Reads the directives and the --- that opens the document. */
  start() {
    let directives = 0;
    let version = false;
    for (;;) {
      const ln = this.next();
      if (ln && ln.indent === 0 && ln.body[0] === "%") {
        version = this.directive(ln.body, version);
        directives++;
        this.i++;
        continue;
      }
      if (directives > 0 && !(ln && ln.indent === 0 && isMarker(ln.body, "---")))
        this.fail("a --- must follow the lines that start with %");
      if (ln && ln.indent === 0 && isMarker(ln.body, "...")) this.fail("a ... before any document");
      if (ln && ln.indent === 0 && isMarker(ln.body, "---")) {
        const rest = dropSpaces(ln.body.slice(3));
        if (rest === "" || rest[0] === "#") this.i++;
        else {
          // What follows on the line is a value, but PyYAML lets no mapping
          // and no sequence start there.
          if (isDash(rest) || this.splitKey(rest))
            this.fail("a mapping or a sequence cannot start on the line of ---");
          this.lines[this.i] = `    ${rest}`;
        }
      }
      this.started = true;
      return;
    }
  }

  /**
   * Text that stands outside a quoted scalar, without its comment and the
   * spaces before it. A tab in it is an error, as it is to PyYAML.
   * @param {string} s
   * @param {number} [line] 0-based
   */
  cut(s, line) {
    const c = commentAt(s);
    const kept = c < 0 ? s : s.slice(0, c);
    if (kept.includes("\t")) this.fail(TAB, line);
    return dropEndSpaces(kept);
  }

  /**
   * A quoted scalar starting at s[start].
   * @param {string} s
   * @param {number} start
   * @returns {{ value: string, end: number }} end is the index after the closing quote
   */
  quoted(s, start) {
    const q = s[start];
    let out = "";
    for (let j = start + 1; j < s.length; j++) {
      const c = s[j];
      if (c === "\n") break;
      if (q === "'") {
        if (c !== "'") out += c;
        else if (s[j + 1] === "'") {
          out += "'";
          j++;
        } else return { value: out, end: j + 1 };
      } else if (c === '"') return { value: out, end: j + 1 };
      else if (c !== "\\") out += c;
      else {
        const e = s[++j];
        if (e === undefined) break;
        const digits = HEX_ESCAPES[e];
        if (digits !== undefined) {
          const hex = s.slice(j + 1, j + 1 + digits);
          if (!new RegExp(`^[0-9a-fA-F]{${digits}}$`).test(hex))
            this.fail(`\\${e} needs ${digits} hexadecimal digits`);
          const code = parseInt(hex, 16);
          if (code > 0x10ffff) this.fail(`\\${e}${hex} is beyond the last character, U+10FFFF`);
          // Two of them side by side would be one character here, and two to PyYAML.
          if (code >= 0xd800 && code <= 0xdfff)
            this.fail(`\\${e}${hex} is half of a character (a surrogate), which is not supported`);
          out += String.fromCodePoint(code);
          j += digits;
        } else if (e in ESCAPES) out += ESCAPES[e];
        else this.fail(`unknown escape \\${e} in a double-quoted scalar`);
      }
    }
    return this.fail(
      "a quoted scalar is not closed on its line (quoted scalars that span lines are not supported)",
    );
  }

  /**
   * Splits "key: rest". Null when the text is not a mapping entry.
   * @param {string} body
   * @returns {{ text: string, plain: boolean, rest: string } | null}
   */
  splitKey(body) {
    const c = body[0];
    if (c === '"' || c === "'") {
      const q = this.quoted(body, 0);
      const m = /^[ \t]*:(?:[ \t]+|$)/.exec(body.slice(q.end));
      if (!m) return null;
      if (m[0].includes("\t")) this.fail(TAB);
      return { text: q.value, plain: false, rest: body.slice(q.end + m[0].length) };
    }
    // A comment, a flow collection and a sequence entry are no key.
    if (c === "#" || c === "[" || c === "{" || isDash(body)) return null;
    if (c === "&" || c === "!") {
      // An anchor or a tag stands before a value, which value() reads, or
      // before a key, which it would then belong to.
      const rest = body.replace(/^(?:[&!][^ \t]*(?: +|$))+/, "");
      if (rest !== body) {
        if (rest === "" || !this.splitKey(rest)) return null;
        this.fail("an anchor, alias or tag on a mapping key is not supported");
      }
    }
    if (c === "?" && (body.length === 1 || body[1] === " " || body[1] === "\t"))
      this.fail("explicit keys (?) are not supported");
    for (let j = 0; j < body.length; j++) {
      const ch = body[j];
      if (ch === "#" && j > 0 && body[j - 1] === " ") return null;
      if (ch === ":" && (j + 1 === body.length || body[j + 1] === " " || body[j + 1] === "\t")) {
        let k = j + 1;
        while (body[k] === " " || body[k] === "\t") k++;
        if (body.slice(0, k).includes("\t")) this.fail(TAB);
        // No plain scalar starts with one of these, so no key does.
        if (/^[,\]}@`%|>]/.test(body)) this.fail(`a mapping key cannot start with ${c}`);
        return { text: dropEndSpaces(body.slice(0, j)), plain: true, rest: body.slice(k) };
      }
    }
    return null;
  }

  /**
   * The value of a scalar with its tag applied, as PyYAML's constructors
   * make it.
   * @param {string} text
   * @param {boolean} plain false for quoted and block scalars, which are text
   * @param {string | null} tag
   * @param {number} line
   * @param {boolean} [asKey] whether the scalar is the key of a mapping
   * @returns {YamlValue}
   */
  scalar(text, plain, tag, line, asKey = false) {
    /** @type {Fail} */
    const fail = (message) => this.fail(message, line);
    if (tag === null && !plain) return text;
    // PyYAML resolves a scalar tagged with a bare "!" like a plain one,
    // whatever its style.
    if (tag === null || tag === "!") return resolved(text, asKey, fail);
    if (tag === "!!str") return text;
    if (tag === "!!null") return null;
    if (tag === "!!bool" || tag === "!!int" || tag === "!!float") {
      const v =
        tag === "!!bool"
          ? BOOLS.get(text.toLowerCase())
          : tag === "!!int"
            ? constructInt(text, fail)
            : constructFloat(text);
      if (v === undefined) return fail(`${JSON.stringify(text)} is not a value for ${tag}`);
      // Each nan that Python's float() makes is a key of its own to a dict.
      if (asKey && typeof v === "number" && Number.isNaN(v))
        return fail("a nan with a tag as a mapping key is not supported");
      return v;
    }
    if (tag.startsWith("!!")) return fail(`the tag ${tag} is not supported`);
    if (tag.startsWith("!<")) return fail("a tag written out between < and > is not supported");
    if (!this.opts.tag) return fail(`unknown tag ${tag}`);
    return this.opts.tag(tag, text);
  }

  /**
   * Checks the tag of a collection: none, a bare "!", or the standard one
   * of its kind.
   * @param {string | null} tag
   * @param {YamlValue} v the mapping or the sequence
   * @param {number} line
   */
  collectionTag(tag, v, line) {
    if (tag === null || tag === "!") return;
    if (tag !== "!!map" && tag !== "!!seq")
      this.fail(`the tag ${tag} cannot be used on a mapping or a sequence`, line);
    if (tag !== (v instanceof Map ? "!!map" : "!!seq"))
      this.fail(
        `the tag ${tag} cannot be used on a ${tag === "!!map" ? "sequence" : "mapping"}`,
        line,
      );
  }

  /**
   * The name of an anchor or of an alias, which PyYAML makes of ASCII
   * letters, digits, - and _ only.
   * @param {string} name
   * @param {number} line
   */
  anchorName(name, line) {
    if (!ANCHOR.test(name))
      this.fail(
        `${JSON.stringify(name)} is not the name of an anchor: one is made of the letters a to z, digits, - and _`,
        line,
      );
    return name;
  }

  /**
   * Gives a value its anchor. PyYAML takes a name once only.
   * @param {string} name
   * @param {YamlValue} value
   * @param {number} line
   */
  anchor(name, value, line) {
    if (this.anchors.has(name)) this.fail(`the anchor &${name} stands twice`, line);
    this.anchors.set(name, value);
  }

  /**
   * @param {string} name
   * @param {number} line
   * @returns {YamlValue}
   */
  alias(name, line) {
    const v = this.anchors.get(name);
    if (v === undefined) this.fail(`the alias *${name} has no anchor before it`, line);
    return /** @type {YamlValue} */ (v);
  }

  /**
   * What PyYAML 6.0.4 knows a pair by when it merges: the str object of its
   * key. Every key that is written has one of its own, but CPython keeps a
   * single object for the empty str and for each character below U+0100, so
   * that all keys of one such character are one to it.
   * @param {string} text the text of the key
   * @returns {string | number}
   */
  pairId(text) {
    return text.length === 0 || (text.length === 1 && text.charCodeAt(0) < 256) ? text : ++this.ids;
  }

  /**
   * A pair of a mapping, as it is written.
   * @param {string} text the text of the key
   * @param {YamlScalar} key
   * @param {YamlValue} value
   * @param {number} line
   * @returns {Pair}
   */
  pair(text, key, value, line) {
    // A Map keeps no -0.0 apart from 0.0, and Python prints the two apart.
    if (Object.is(key, -0)) this.fail("-0.0 as a mapping key is not supported", line);
    return { id: this.pairId(text), key, value };
  }

  /**
   * The pairs that a merge takes from a mapping, for PyYAML 6.0.4.
   * @param {Map<YamlScalar, YamlValue>} map
   * @returns {Pair[]}
   */
  view(map) {
    return this.views.get(map) ?? [...map].map(([key, value]) => ({ id: ++this.ids, key, value }));
  }

  /**
   * The mapping of the pairs written in it and of the mappings that its
   * merge keys (<<) name.
   *
   * A key that the mapping writes itself wins. For the others PyYAML's
   * releases differ. Up to 6.0.3 the pairs of a merged mapping replace
   * those of the mappings merged before it, but a list of mappings is taken
   * from its end, so that the first one of a list wins. 6.0.4 takes a list
   * from its start, and takes each pair once, by the identity that pairId()
   * describes: the same pair that comes by two ways, as meant, but also any
   * two keys of one character. There the pair that comes first wins, even
   * against the key that a merged mapping wrote itself to replace one that
   * it had merged.
   *
   * Both are worked out here. Where they give the same keys and values, the
   * mapping is that of 6.0.4, whose order the keys have; where they do not,
   * the merge is refused.
   * @param {Pair[]} own the pairs written in the mapping
   * @param {{ value: YamlValue, line: number }[]} merges the values of its << keys
   * @returns {Map<YamlScalar, YamlValue>}
   */
  mapping(own, merges) {
    let pairs = own;
    /** @type {Map<YamlScalar, YamlValue> | null} */
    let before = null;
    if (merges.length > 0) {
      const seen = new Set();
      /** @type {Pair[]} */
      const merged = [];
      /** @type {{ key: YamlScalar, value: YamlValue }[]} */
      const old = [];
      for (const { value, line } of merges) {
        /** @type {Map<YamlScalar, YamlValue>[]} */
        const sources = [];
        for (const src of Array.isArray(value) ? value : [value]) {
          if (!(src instanceof Map))
            return this.fail("a merge key (<<) needs a mapping or a list of mappings", line);
          sources.push(src);
          for (const pair of this.view(src))
            if (!seen.has(pair.id)) {
              seen.add(pair.id);
              merged.push(pair);
            }
        }
        for (let k = sources.length - 1; k >= 0; k--)
          for (const [key, v] of sources[k]) old.push({ key, value: v });
      }
      pairs = merged.concat(own);
      before = dict(old.concat(own));
    }
    const map = dict(pairs);
    if (before) this.sameMerge(map, before, merges[0].line);
    // What a later merge takes from this mapping: the first pair of each
    // identity. Only the keys of one character can come twice.
    let view = pairs;
    if (pairs.some((pair) => typeof pair.id === "string")) {
      const seen = new Set();
      view = [];
      for (const pair of pairs)
        if (!seen.has(pair.id)) {
          seen.add(pair.id);
          view.push(pair);
        }
    }
    this.views.set(map, view);
    return map;
  }

  /**
   * Refuses a merge that PyYAML 6.0.4 and the releases before it do not
   * read alike.
   * @param {Map<YamlScalar, YamlValue>} now what 6.0.4 makes of it
   * @param {Map<YamlScalar, YamlValue>} before what 6.0.3 and earlier make of it
   * @param {number} line
   */
  sameMerge(now, before, line) {
    /** @param {YamlScalar} key @returns {never} */
    const differs = (key) =>
      this.fail(
        `PyYAML 6.0.4 and the releases before it do not give the key ${
          typeof key === "string" ? JSON.stringify(key) : String(key)
        } the same value in this merge (<<): write the key in this mapping itself`,
        line,
      );
    /** @type {Map<string, [YamlScalar, YamlValue]>} */
    const old = new Map();
    for (const entry of before) old.set(keyId(entry[0]), entry);
    const budget = { left: 10000 };
    for (const [key, value] of now) {
      const entry = old.get(keyId(key));
      if (!entry || !Object.is(key, entry[0]) || !sameValue(value, entry[1], budget)) differs(key);
      old.delete(keyId(key));
    }
    for (const [key] of old.values()) differs(key);
  }

  /**
   * A node whose text starts at column `indent` of the current line.
   * @param {number} indent
   * @param {string} body the line from that column
   * @param {number} parent indentation of the enclosing node, -1 at the top
   * @returns {YamlValue}
   */
  block(indent, body, parent) {
    this.deeper();
    const v = this.node(indent, body, parent);
    this.depth--;
    return v;
  }

  /**
   * @param {number} indent
   * @param {string} body
   * @param {number} parent
   * @returns {YamlValue}
   */
  node(indent, body, parent) {
    if (isDash(body)) return this.seq(indent);
    if (this.splitKey(body)) return this.map(indent);
    this.i++;
    return this.value(body, parent, false);
  }

  /** @param {number} n indentation of the keys @returns {YamlValue} */
  map(n) {
    /** @type {Pair[]} */
    const own = [];
    /** @type {{ value: YamlValue, line: number }[]} */
    const merges = [];
    for (;;) {
      const ln = this.next();
      if (!ln || ln.indent < n) break;
      if (ln.indent > n) this.fail("unexpected indentation");
      const k = this.splitKey(ln.body);
      if (!k)
        return this.fail(
          isDash(ln.body)
            ? "a sequence item where a mapping key was expected"
            : "expected a 'key: value' pair",
        );
      if (k.plain && /^[&*!]/.test(k.text))
        this.fail("an anchor, alias or tag on a mapping key is not supported");
      if (k.plain && k.text === "") this.fail("a mapping key is missing before the colon");
      const line = this.i++;
      const value = this.value(k.rest, n, true);
      if (k.plain && k.text === "<<") merges.push({ value, line });
      else {
        const key = k.plain ? resolved(k.text, true, (m) => this.fail(m, line)) : k.text;
        own.push(this.pair(k.text, key, value, line));
      }
    }
    return this.mapping(own, merges);
  }

  /** @param {number} n column of the dashes @returns {YamlValue} */
  seq(n) {
    /** @type {YamlValue[]} */
    const out = [];
    for (;;) {
      const ln = this.next();
      if (!ln || ln.indent < n) break;
      if (ln.indent > n) this.fail("unexpected indentation");
      if (!isDash(ln.body)) break;
      const item = dropSpaces(ln.body.slice(1));
      if (item[0] === "\t") this.fail(TAB);
      const col = n + (ln.body.length - item.length);
      if (item !== "" && (isDash(item) || this.splitKey(item))) {
        // "- key: value" and "- - x" open a block at the item's own column.
        this.lines[this.i] = " ".repeat(col) + item;
        out.push(this.block(col, item, n));
      } else {
        this.i++;
        out.push(this.value(item, n, false));
      }
    }
    return out;
  }

  /**
   * The value that starts with `text`, the rest of a line already read;
   * it may continue on the following lines.
   * @param {string} text
   * @param {number} parent indentation of the key or dash it belongs to
   * @param {boolean} sameIndentSeq a mapping value may be a sequence whose dashes sit under the key
   * @returns {YamlValue}
   */
  value(text, parent, sameIndentSeq) {
    const line = this.i - 1;
    /** @type {string | null} */
    let anchor = null;
    /** @type {string | null} */
    let tag = null;
    let t = text;
    for (;;) {
      const m = /^([&!])([^ \t]*)([ \t]+|$)/.exec(t);
      if (!m) break;
      if (m[3].includes("\t")) this.fail(TAB, line);
      if ((m[1] === "&" ? anchor : tag) !== null)
        this.fail("a value has one anchor and one tag at most", line);
      if (m[1] === "&") anchor = this.anchorName(m[2], line);
      else tag = `!${m[2]}`;
      t = t.slice(m[0].length);
    }
    if (t[0] === "#") t = "";
    /** @type {YamlValue} */
    let v;
    if (t === "") {
      const ln = this.next();
      const nested =
        ln && (ln.indent > parent || (sameIndentSeq && ln.indent === parent && isDash(ln.body)));
      if (ln && nested) {
        // The anchor and the tag of this line belong to what the next line
        // starts, which can bring no second one, and no alias.
        if (
          (anchor !== null && ln.body[0] === "&") ||
          (tag !== null && ln.body[0] === "!") ||
          ((anchor !== null || tag !== null) && ln.body[0] === "*")
        )
          this.fail("a value has one anchor and one tag at most, and an alias has none");
        v = this.block(ln.indent, ln.body, parent);
        if (v instanceof Map || Array.isArray(v)) this.collectionTag(tag, v, line);
        else if (tag !== null) this.fail("a tag must be on the line of its scalar", line);
      } else v = this.scalar("", true, tag, line);
    } else if (t[0] === "*") {
      const name = this.cut(t.slice(1), line);
      if (name.includes(" ")) this.fail("unexpected text after an alias", line);
      this.anchorName(name, line);
      if (anchor !== null || tag !== null)
        this.fail("an alias cannot have an anchor or a tag", line);
      return this.alias(name, line);
    } else if (t[0] === "|" || t[0] === ">") {
      v = this.scalar(this.blockScalar(t, parent, line), false, tag, line);
    } else if (t[0] === "[" || t[0] === "{") {
      v = this.flow(t, line);
      this.collectionTag(tag, v, line);
    } else if (t[0] === '"' || t[0] === "'") {
      const q = this.quoted(t, 0);
      if (dropSpaces(this.cut(t.slice(q.end), line)) !== "")
        this.fail("unexpected text after the closing quote", line);
      v = this.scalar(q.value, false, tag, line);
    } else {
      v = this.scalar(this.plain(t, parent, line), true, tag, line);
    }
    if (anchor !== null) this.anchor(anchor, v, line);
    return v;
  }

  /**
   * A plain scalar, with the more indented lines that continue it.
   * @param {string} first
   * @param {number} parent
   * @param {number} line
   */
  plain(first, parent, line) {
    let s = this.cut(first, line);
    if (/^[@`%,\]}]/.test(s)) this.fail(`a plain scalar cannot start with ${s[0]}`, line);
    if (isDash(s)) this.fail("a sequence item cannot start on the line of its key", line);
    if (isMarker(s, "?")) this.fail("explicit keys (?) are not supported", line);
    if (/:( |$)/.test(s)) this.fail("mapping values are not allowed here", line);
    // A comment ends the scalar: what the next line holds does not continue it.
    let open = commentAt(first) < 0;
    while (open) {
      // Lines with nothing or spaces on them are line breaks of the text.
      let j = this.i;
      while (j < this.lines.length && dropSpaces(this.lines[j]) === "") j++;
      if (j >= this.lines.length) break;
      const raw = this.lines[j];
      const body = dropSpaces(raw);
      const indent = raw.length - body.length;
      if (indent <= parent || body[0] === "#") break;
      if (indent === 0 && (isMarker(body, "---") || isMarker(body, "..."))) break;
      if (body[0] === "\t") this.fail(TAB, j);
      const more = this.cut(body, j);
      if (/:( |$)/.test(more)) this.fail("mapping values are not allowed here", j);
      // One line break between two lines is a space; more are line breaks, one fewer.
      s += (j === this.i ? " " : "\n".repeat(j - this.i)) + more;
      open = commentAt(body) < 0;
      this.i = j + 1;
    }
    return s;
  }

  /**
   * A literal (|) or folded (>) scalar; `this.i` is on its first line.
   * @param {string} header
   * @param {number} parent
   * @param {number} line
   */
  blockScalar(header, parent, line) {
    // After the indicators only spaces and, after a space, a comment.
    const m = /^([|>])(?:([1-9])([+-])?|([+-])([1-9])?)?(?: +(?:#.*)?)?$/.exec(header);
    if (!m) return this.fail("unexpected text after | or >", line);
    const chomp = m[3] ?? m[4] ?? "";
    const digit = m[2] ?? m[5];
    let indent = digit === undefined ? -1 : Math.max(parent, 0) + Number(digit);
    /** @type {string[]} */
    const lines = [];
    // The longest line of spaces before the first line of text: PyYAML takes
    // it into the indentation that it finds.
    let leading = 0;
    for (; this.i < this.lines.length; this.i++) {
      const raw = this.lines[this.i];
      // Indentation is made of spaces: a tab after it belongs to the text.
      const own = /** @type {RegExpExecArray} */ (/^ */.exec(raw))[0].length;
      // An empty line: nothing, or spaces no further than the indentation.
      // Spaces beyond it are text, as is a tab.
      if (own === raw.length && (indent < 0 || own <= indent)) {
        if (indent < 0) leading = Math.max(leading, own);
        lines.push("");
        continue;
      }
      if (indent < 0) indent = Math.max(parent + 1, 1, leading, own);
      if (own < indent) break;
      lines.push(raw.slice(indent));
    }
    let trailing = 0;
    while (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
      trailing++;
    }
    // The line breaks after the text: one for its last line and one for each
    // empty line, less the one that a file without a last line break lacks.
    let breaks = lines.length > 0 ? trailing + 1 : trailing;
    if (this.open && this.i >= this.lines.length && breaks > 0) breaks--;
    const text = m[1] === "|" ? lines.join("\n") : fold(lines);
    if (chomp === "-") return text;
    if (chomp === "+") return text + "\n".repeat(breaks);
    return lines.length > 0 && breaks > 0 ? `${text}\n` : text;
  }

  /**
   * A flow collection, [ ] or { }, which may run over several lines.
   * @param {string} first the text from the opening bracket
   * @param {number} line
   * @returns {YamlValue}
   */
  flow(first, line) {
    let buf = first;
    let p = 0;
    /** The line of the place that is read, for a message. */
    const here = () => {
      let n = line;
      for (let k = buf.indexOf("\n"); k >= 0 && k < p; k = buf.indexOf("\n", k + 1)) n++;
      return n;
    };
    // Between two tokens: spaces, line breaks and comments. A # there starts
    // a comment whatever stands before it.
    const ws = () => {
      for (;;) {
        while (p < buf.length && (buf[p] === " " || buf[p] === "\n")) p++;
        if (buf[p] === "\t") this.fail(TAB, here());
        if (buf[p] === "#") {
          while (p < buf.length && buf[p] !== "\n") p++;
          continue;
        }
        if (p < buf.length) return;
        if (this.i >= this.lines.length) this.fail("a [ or { is not closed", line);
        // The mark of a document's start or end is one inside brackets too.
        if (/^(?:---|\.\.\.)(?:[ \t]|$)/.test(this.lines[this.i]))
          this.fail("a --- or ... at the start of a line inside [ ] or { }");
        buf += `\n${this.lines[this.i++]}`;
      }
    };
    const stop = /[ \t\n,[\]{}]/;
    /** The text of the scalar that flowItem() read last, which a key has its identity by. */
    let scalarText = "";
    /** @param {boolean} [asKey] @returns {YamlValue} */
    const item = (asKey) => {
      this.deeper();
      const v = flowItem(asKey === true);
      this.depth--;
      return v;
    };
    /** @param {boolean} asKey whether the item is the key of an entry of { } @returns {YamlValue} */
    const flowItem = (asKey) => {
      ws();
      const at = this.i - 1;
      /** @type {string | null} */
      let anchor = null;
      /** @type {string | null} */
      let tag = null;
      while (buf[p] === "&" || buf[p] === "!") {
        const from = p++;
        while (p < buf.length && !stop.test(buf[p])) p++;
        if ((buf[from] === "&" ? anchor : tag) !== null)
          this.fail("a value has one anchor and one tag at most", at);
        if (buf[from] === "&") anchor = this.anchorName(buf.slice(from + 1, p), at);
        else {
          // PyYAML takes , [ and ] into the tag, and stops at nothing but a space.
          if (p < buf.length && buf[p] !== " " && buf[p] !== "\n")
            this.fail("a tag inside [ ] or { } must be followed by a space", at);
          tag = buf.slice(from, p);
        }
        ws();
      }
      const c = buf[p];
      /** @type {YamlValue} */
      let v;
      if (c === "[") {
        p++;
        /** @type {YamlValue[]} */
        const arr = [];
        for (;;) {
          ws();
          if (buf[p] === "]") break;
          if (buf[p] === ",") this.fail("an item is missing before a comma", at);
          arr.push(item());
          ws();
          if (buf[p] === ",") p++;
          else if (buf[p] === ":")
            this.fail("a 'key: value' pair inside [ ] is not supported; write [{key: value}]", at);
          else if (buf[p] !== "]") this.fail("expected , or ] in a flow sequence", at);
        }
        p++;
        this.collectionTag(tag, arr, at);
        v = arr;
      } else if (c === "{") {
        p++;
        /** @type {Pair[]} */
        const own = [];
        /** @type {{ value: YamlValue, line: number }[]} */
        const merges = [];
        for (;;) {
          ws();
          if (buf[p] === "}") break;
          if (buf[p] === ",") this.fail("an entry is missing before a comma", at);
          if (buf[p] === "*") this.fail("an alias as a mapping key is not supported", at);
          const mergeKey = buf.startsWith("<<", p) && /[ \t\n:]/.test(buf[p + 2] ?? "");
          scalarText = "";
          const key = mergeKey ? ((p += 2), "<<") : item(true);
          if (key instanceof Map || Array.isArray(key))
            return this.fail("a mapping or a sequence cannot be a key", at);
          const keyText = scalarText;
          const keyEnd = p;
          ws();
          /** @type {YamlValue} */
          let value = null;
          if (buf[p] === ":") {
            // PyYAML takes a key only with its colon on the same line.
            if (buf.slice(keyEnd, p).includes("\n"))
              this.fail("the : of a key must stand on the line of the key", here());
            p++;
            ws();
            if (buf[p] !== "," && buf[p] !== "}") value = item();
            ws();
          }
          if (mergeKey) merges.push({ value, line: at });
          else own.push(this.pair(keyText, key, value, at));
          if (buf[p] === ",") p++;
          else if (buf[p] !== "}") this.fail("expected , or } in a flow mapping", at);
        }
        p++;
        v = this.mapping(own, merges);
        this.collectionTag(tag, v, at);
      } else if (c === '"' || c === "'") {
        const q = this.quoted(buf, p);
        p = q.end;
        scalarText = q.value;
        v = this.scalar(q.value, false, tag, at, asKey);
      } else if (c === "*") {
        const from = ++p;
        while (p < buf.length && !stop.test(buf[p])) p++;
        if (anchor !== null || tag !== null)
          this.fail("an alias cannot have an anchor or a tag", at);
        return this.alias(this.anchorName(buf.slice(from, p), at), at);
      } else {
        const from = p;
        // Inside [ ] and { } PyYAML reads a ? as the mark of a key wherever
        // it stands, and a : or a "- " that starts an item as a mark too.
        if (c === "?") this.fail("explicit keys (?) are not supported", at);
        if (c === "@" || c === "`" || c === "%" || c === "|" || c === ">")
          this.fail(`a plain scalar cannot start with ${c}`, at);
        if (c === ":") this.fail("a : cannot start an item inside [ ] or { }", at);
        if (c === "-" && /[ \t\n]/.test(buf[p + 1] ?? "\n"))
          this.fail("a sequence entry (- ) cannot stand inside [ ] or { }", at);
        while (p < buf.length) {
          const ch = buf[p];
          if (ch === "," || ch === "[" || ch === "]" || ch === "{" || ch === "}" || ch === "\n")
            break;
          if (ch === ":" && (p + 1 >= buf.length || stop.test(buf[p + 1]))) break;
          if (ch === "#" && buf[p - 1] === " ") break;
          if (ch === "\t") this.fail(TAB, here());
          if (ch === "?")
            this.fail(
              "a ? inside [ ] or { } is not supported outside a quoted scalar: PyYAML reads it as the mark of a key",
              at,
            );
          p++;
        }
        const text = dropEndSpaces(buf.slice(from, p));
        scalarText = text;
        v = this.scalar(text, true, tag, at, asKey);
      }
      if (anchor !== null) this.anchor(anchor, v, at);
      return v;
    };
    const v = item();
    // The closing bracket is on the last line that was read.
    if (dropSpaces(this.cut(buf.slice(p), this.i - 1)) !== "")
      this.fail("unexpected text after a closing ] or }", this.i - 1);
    return v;
  }
}

/**
 * Reads one YAML document.
 * @param {string} text
 * @param {YamlOptions} [opts]
 * @returns {YamlValue} null for an empty document
 */
export function parseYaml(text, opts = {}) {
  const r = new Reader(text, opts);
  r.start();
  const ln = r.next();
  if (!ln) return null;
  const v = r.block(ln.indent, ln.body, -1);
  if (r.next()) r.fail("unexpected content after the end of the document");
  return v;
}
