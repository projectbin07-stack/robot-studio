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
// scalars that span lines, "key: value" pairs inside [ ], and collections
// as keys. Dates are left as text.
//
// Values: mapping -> Map, sequence -> Array, int -> bigint, float -> number,
// bool -> boolean, null -> null, anything else -> string.

/** @typedef {null | boolean | bigint | number | string} YamlScalar */
/** @typedef {YamlScalar | YamlValue[] | Map<YamlScalar, YamlValue>} YamlValue */
/**
 * @typedef {object} YamlOptions
 * @property {(tag: string, text: string) => YamlValue} [tag] value of a scalar with an
 *   application tag such as `!degrees`; without it such a tag is an error
 */

/** Mappings and sequences inside one another; a value this deep has no use, and deeper would overflow the stack. */
const MAX_DEPTH = 200;

/** Python's limit for the digits of an int read from decimal text (3.11 and later). */
const MAX_INT_DIGITS = 4300;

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
// PyYAML's float pattern: a float needs a dot, and an exponent needs a sign,
// so "1e-3" and "1.5e3" are text while "1.0e-3" and "1.5e+3" are floats.
const FLOAT =
  /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const INT =
  /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;

/**
 * The value of a plain (unquoted) scalar under YAML 1.1's rules.
 * @param {string} s
 * @returns {YamlScalar}
 */
export function resolveScalar(s) {
  if (NULLS.has(s)) return null;
  if (TRUE.has(s)) return true;
  if (FALSE.has(s)) return false;
  if (INT.test(s)) {
    const negative = s[0] === "-";
    const body = s.replace(/^[-+]/, "").replace(/_/g, "");
    /** @type {bigint} */
    let n;
    if (body.includes(":")) n = body.split(":").reduce((acc, part) => acc * 60n + BigInt(part), 0n);
    else if (/^0[bx]/.test(body)) n = BigInt(body);
    else if (body.length > 1 && body[0] === "0") n = BigInt(`0o${body.slice(1)}`);
    else n = BigInt(body);
    return negative ? -n : n;
  }
  if (FLOAT.test(s)) {
    const negative = s[0] === "-";
    const body = s.replace(/^[-+]/, "").replace(/_/g, "").toLowerCase();
    /** @type {number} */
    let x;
    if (body === ".inf") x = Infinity;
    else if (body === ".nan") x = NaN;
    else if (body.includes(":"))
      x = body.split(":").reduce((acc, part) => acc * 60 + Number(part), 0);
    else x = Number(body);
    return negative ? -x : x;
  }
  return s;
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

/** Text before a comment: a # that starts the text or follows a space. @param {string} s */
function cutComment(s) {
  if (s[0] === "#") return "";
  const m = /\s#/.exec(s);
  return (m ? s.slice(0, m.index) : s).trimEnd();
}

/** @param {string} body */
const isDash = (body) => body === "-" || body.startsWith("- ");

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
    /** @type {Map<string, YamlValue>} */
    this.anchors = new Map();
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
      const body = raw.trimStart();
      if (body === "" || body[0] === "#") continue;
      const indent = raw.length - body.length;
      if (raw.slice(0, indent).includes("\t")) this.fail("a tab cannot be used for indentation");
      if (indent === 0 && this.started) {
        if (body === "..." || body.startsWith("... ")) {
          this.i = this.lines.length;
          return null;
        }
        if (body === "---" || body.startsWith("--- "))
          this.fail("several documents in one file are not supported");
      }
      return { indent, body };
    }
    return null;
  }

  /** Skips %directives and the --- that opens the document. */
  start() {
    for (;;) {
      const ln = this.next();
      if (ln && ln.indent === 0 && ln.body[0] === "%") {
        this.i++;
        continue;
      }
      if (ln && ln.indent === 0 && (ln.body === "---" || ln.body.startsWith("--- "))) {
        const rest = cutComment(ln.body.slice(3).trimStart());
        if (rest === "") this.i++;
        else this.lines[this.i] = `    ${rest}`;
      }
      this.started = true;
      return;
    }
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
      const m = /^\s*:(?:\s+|$)/.exec(body.slice(q.end));
      return m ? { text: q.value, plain: false, rest: body.slice(q.end + m[0].length) } : null;
    }
    if (c === "[" || c === "{") return null;
    if (c === "?" && (body.length === 1 || body[1] === " "))
      this.fail("explicit keys (?) are not supported");
    for (let j = 0; j < body.length; j++) {
      const ch = body[j];
      if (ch === "#" && j > 0 && /\s/.test(body[j - 1])) return null;
      if (ch === ":" && (j + 1 === body.length || /\s/.test(body[j + 1])))
        return {
          text: body.slice(0, j).trimEnd(),
          plain: true,
          rest: body.slice(j + 1).trimStart(),
        };
    }
    return null;
  }

  /**
   * The value of a scalar with its tag applied.
   * @param {string} text
   * @param {boolean} plain false for quoted and block scalars, which are text
   * @param {string | null} tag
   * @param {number} line
   * @returns {YamlValue}
   */
  scalar(text, plain, tag, line) {
    // PyYAML resolves a scalar tagged with a bare "!" like an untagged one.
    if (tag === null || tag === "!") return plain ? this.resolve(text, line) : text;
    if (tag === "!!str") return text;
    if (tag === "!!int" || tag === "!!float" || tag === "!!bool" || tag === "!!null") {
      const v = this.resolve(text, line);
      const want = { "!!int": "bigint", "!!float": "number", "!!bool": "boolean", "!!null": "" }[
        tag
      ];
      if (tag === "!!float" && typeof v === "bigint") return Number(v);
      if (tag === "!!null" ? v !== null : typeof v !== want)
        this.fail(`${JSON.stringify(text)} is not a value for ${tag}`, line);
      return v;
    }
    if (tag.startsWith("!!")) this.fail(`the tag ${tag} is not supported`, line);
    if (!this.opts.tag) this.fail(`unknown tag ${tag}`, line);
    return this.opts.tag(tag, text);
  }

  /**
   * resolveScalar(), but a decimal int with more digits than Python's int()
   * reads is an error here as it is there.
   * @param {string} text
   * @param {number} line
   */
  resolve(text, line) {
    if (
      text.length > MAX_INT_DIGITS &&
      /^[-+]?[1-9][0-9_]*$/.test(text) &&
      text.replace(/[-+_]/g, "").length > MAX_INT_DIGITS
    )
      this.fail(
        `an integer of more than ${MAX_INT_DIGITS} digits, which Python does not read`,
        line,
      );
    return resolveScalar(text);
  }

  /**
   * Checks the tag of a collection, which only the standard ones may carry.
   * @param {string | null} tag
   * @param {number} line
   */
  collectionTag(tag, line) {
    if (tag !== null && tag !== "!!map" && tag !== "!!seq")
      this.fail(`the tag ${tag} cannot be used on a mapping or a sequence`, line);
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
   * A mapping with its merge keys (<<) applied: the keys written in the
   * mapping win; among merged mappings PyYAML lets a later one replace an
   * earlier one's value (YAML 1.1 says the opposite), and so does this.
   * @param {Map<YamlScalar, YamlValue>} own
   * @param {{ value: YamlValue, line: number }[]} merges
   * @returns {Map<YamlScalar, YamlValue>}
   */
  merged(own, merges) {
    if (merges.length === 0) return own;
    /** @type {Map<YamlScalar, YamlValue>} */
    const out = new Map();
    for (const { value, line } of merges) {
      const sources = Array.isArray(value) ? value : [value];
      for (const src of sources) {
        if (!(src instanceof Map))
          this.fail("a merge key (<<) needs a mapping or a list of mappings", line);
        else for (const [k, v] of src) out.set(k, v);
      }
    }
    for (const [k, v] of own) out.set(k, v);
    return out;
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
    /** @type {Map<YamlScalar, YamlValue>} */
    const own = new Map();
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
      else own.set(k.plain ? resolveScalar(k.text) : k.text, value);
    }
    return this.merged(own, merges);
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
      const item = ln.body.slice(1).trimStart();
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
      const m = /^([&!])(\S*)(?:\s+|$)/.exec(t);
      if (!m) break;
      if (m[1] === "&") anchor = m[2];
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
        v = this.block(ln.indent, ln.body, parent);
        if (v instanceof Map || Array.isArray(v)) this.collectionTag(tag, line);
        else if (tag !== null) this.fail("a tag must be on the line of its scalar", line);
      } else v = this.scalar("", true, tag, line);
    } else if (t[0] === "*") {
      const name = cutComment(t.slice(1));
      if (/\s/.test(name) || name === "") this.fail("unexpected text after an alias", line);
      if (anchor !== null || tag !== null)
        this.fail("an alias cannot have an anchor or a tag", line);
      return this.alias(name, line);
    } else if (t[0] === "|" || t[0] === ">") {
      v = this.scalar(this.blockScalar(t, parent, line), false, tag, line);
    } else if (t[0] === "[" || t[0] === "{") {
      v = this.flow(t, line);
      this.collectionTag(tag, line);
    } else if (t[0] === '"' || t[0] === "'") {
      const q = this.quoted(t, 0);
      if (cutComment(t.slice(q.end).trimStart()) !== "")
        this.fail("unexpected text after the closing quote", line);
      v = this.scalar(q.value, false, tag, line);
    } else {
      v = this.scalar(this.plain(t, parent, line), true, tag, line);
    }
    if (anchor !== null) this.anchors.set(anchor, v);
    return v;
  }

  /**
   * A plain scalar, with the more indented lines that continue it.
   * @param {string} first
   * @param {number} parent
   * @param {number} line
   */
  plain(first, parent, line) {
    let s = cutComment(first);
    if (/^[@`%]/.test(s)) this.fail(`a plain scalar cannot start with ${s[0]}`, line);
    if (isDash(s)) this.fail("a sequence item cannot start on the line of its key", line);
    if (/:(\s|$)/.test(s)) this.fail("mapping values are not allowed here", line);
    for (;;) {
      const ln = this.next();
      if (!ln || ln.indent <= parent) break;
      const more = cutComment(ln.body);
      if (/:(\s|$)/.test(more)) this.fail("mapping values are not allowed here");
      s += ` ${more}`;
      this.i++;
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
    const m = /^([|>])(?:([1-9])([+-])?|([+-])([1-9])?)?\s*(?:#.*)?$/.exec(header);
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
    const ws = () => {
      for (;;) {
        while (p < buf.length && /\s/.test(buf[p])) p++;
        if (buf[p] === "#" && (p === 0 || /\s/.test(buf[p - 1]))) {
          while (p < buf.length && buf[p] !== "\n") p++;
          continue;
        }
        if (p < buf.length) return;
        if (this.i >= this.lines.length) this.fail("a [ or { is not closed", line);
        buf += `\n${this.lines[this.i++]}`;
      }
    };
    const stop = /[\s,[\]{}]/;
    /** @returns {YamlValue} */
    const item = () => {
      this.deeper();
      const v = flowItem();
      this.depth--;
      return v;
    };
    /** @returns {YamlValue} */
    const flowItem = () => {
      ws();
      const at = this.i - 1;
      /** @type {string | null} */
      let anchor = null;
      /** @type {string | null} */
      let tag = null;
      while (buf[p] === "&" || buf[p] === "!") {
        const from = p++;
        while (p < buf.length && !stop.test(buf[p])) p++;
        if (buf[from] === "&") anchor = buf.slice(from + 1, p);
        else tag = buf.slice(from, p);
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
        this.collectionTag(tag, at);
        v = arr;
      } else if (c === "{") {
        p++;
        /** @type {Map<YamlScalar, YamlValue>} */
        const own = new Map();
        /** @type {{ value: YamlValue, line: number }[]} */
        const merges = [];
        for (;;) {
          ws();
          if (buf[p] === "}") break;
          if (buf[p] === ",") this.fail("an entry is missing before a comma", at);
          const plainKey = buf[p] !== '"' && buf[p] !== "'";
          const mergeKey = buf.startsWith("<<", p) && /[\s:]/.test(buf[p + 2] ?? "");
          const key = mergeKey ? ((p += 2), "<<") : item();
          if (key instanceof Map || Array.isArray(key))
            return this.fail("a mapping or a sequence cannot be a key", at);
          ws();
          /** @type {YamlValue} */
          let value = null;
          if (buf[p] === ":") {
            p++;
            ws();
            if (buf[p] !== "," && buf[p] !== "}") value = item();
            ws();
          }
          if (mergeKey && plainKey) merges.push({ value, line: at });
          else own.set(key, value);
          if (buf[p] === ",") p++;
          else if (buf[p] !== "}") this.fail("expected , or } in a flow mapping", at);
        }
        p++;
        this.collectionTag(tag, at);
        v = this.merged(own, merges);
      } else if (c === '"' || c === "'") {
        const q = this.quoted(buf, p);
        p = q.end;
        v = this.scalar(q.value, false, tag, at);
      } else if (c === "*") {
        const from = ++p;
        while (p < buf.length && !stop.test(buf[p])) p++;
        return this.alias(buf.slice(from, p), at);
      } else {
        const from = p;
        if (c === "?" && /[\s,[\]{}]/.test(buf[p + 1] ?? " "))
          this.fail("explicit keys (?) are not supported", at);
        while (p < buf.length) {
          const ch = buf[p];
          if (ch === "," || ch === "[" || ch === "]" || ch === "{" || ch === "}" || ch === "\n")
            break;
          if (ch === ":" && (p + 1 >= buf.length || /[\s,[\]{}]/.test(buf[p + 1]))) break;
          if (ch === "#" && /\s/.test(buf[p - 1] ?? " ")) break;
          p++;
        }
        v = this.scalar(buf.slice(from, p).trim(), true, tag, at);
      }
      if (anchor !== null) this.anchors.set(anchor, v);
      return v;
    };
    const v = item();
    const nl = buf.indexOf("\n", p);
    const rest = nl < 0 ? buf.slice(p) : buf.slice(p, nl);
    if (cutComment(rest.trimStart()) !== "" || (nl >= 0 && buf.slice(nl).trim() !== ""))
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
