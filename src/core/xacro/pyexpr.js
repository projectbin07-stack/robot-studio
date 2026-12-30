// Tokenizer and parser for the subset of Python expressions that xacro
// files use inside ${...}. The result is a plain AST evaluated by
// pyeval.js; nothing is ever passed to eval() or Function().
//
// Grammar (precedence from low to high, after the Python reference,
// https://docs.python.org/3/reference/expressions.html):
//   exprlist   := test ("," test)* [","]                 tuple when a comma is present
//   test       := or_test ["if" or_test "else" test] | "lambda" [params] ":" test
//   or_test    := and_test ("or" and_test)*
//   and_test   := not_test ("and" not_test)*
//   not_test   := "not" not_test | comparison
//   comparison := bitor (compop bitor)*                   < > == != <= >= in, not in, is, is not
//   bitor      := bitxor ("|" bitxor)* ; bitxor := bitand ("^" bitand)* ; bitand := shift ("&" shift)*
//   shift      := arith (("<<" | ">>") arith)*
//   arith      := term (("+" | "-") term)*
//   term       := factor (("*" | "/" | "//" | "%") factor)*
//   factor     := ("+" | "-" | "~") factor | power
//   power      := primary ["**" factor]
//   primary    := atom (call | subscript | "." NAME)*
//   atom       := NAME | NUMBER | STRING+ | None | True | False
//               | "(" [exprlist] ")" | "[" [test ("," test)* [","]] "]" | "{" [dict items] "}"
//               | "[" test comp_for "]" | "(" test comp_for ")" | "{" test ":" test comp_for "}"
//   comp_for   := ("for" targets "in" or_test ("if" or_test)*)+
//   targets    := target ("," target)* [","] ; target := NAME | "(" targets ")" | "[" targets "]"
//   params     := NAME ["=" test] ("," NAME ["=" test])*
// A generator expression may also be the only argument of a call: sum(x for x in y).
// Everything else (walrus, starred arguments and parameters, set
// comprehensions, f-strings, bytes, complex numbers, ellipsis, statements)
// is rejected with a SyntaxError naming the construct.

import { LIMITS, PyError, checkInt, surrogate } from "./pyvalue.js";

/**
 * @typedef {{ t: "name" | "num" | "str" | "op" | "kw" | "end", v: string, pos: number, value?: import("./pyvalue.js").PyValue }} Token
 */

/**
 * @typedef {{ k: "const", v: import("./pyvalue.js").PyValue }
 *   | { k: "name", id: string }
 *   | { k: "tuple", items: Node[] }
 *   | { k: "list", items: Node[] }
 *   | { k: "dict", keys: Node[], values: Node[] }
 *   | { k: "attr", obj: Node, name: string }
 *   | { k: "sub", obj: Node, index: Node }
 *   | { k: "slice", obj: Node, lo: Node | null, hi: Node | null, step: Node | null }
 *   | { k: "call", fn: Node, args: Node[], kwargs: [string, Node][] }
 *   | { k: "unary", op: string, x: Node }
 *   | { k: "not", x: Node }
 *   | { k: "bin", op: string, a: Node, b: Node }
 *   | { k: "cmp", first: Node, rest: [string, Node][] }
 *   | { k: "bool", op: "and" | "or", items: Node[] }
 *   | { k: "if", test: Node, body: Node, orelse: Node }
 *   | { k: "comp", kind: "list" | "dict" | "gen", elt: Node, value: Node | null, clauses: CompClause[] }
 *   | { k: "lambda", params: { name: string, def: Node | null }[], body: Node }} Node
 */

/** What a comprehension's "for" binds: a name, or names to unpack into. @typedef {string | Target[]} Target */
/** @typedef {{ target: Target, iter: Node, ifs: Node[] }} CompClause */

const KEYWORDS = new Set([
  "and",
  "or",
  "not",
  "in",
  "is",
  "if",
  "else",
  "None",
  "True",
  "False",
  // Python keywords that are valid Python but not part of this subset:
  "lambda",
  "for",
  "async",
  "await",
  "yield",
  "import",
  "from",
  "def",
  "class",
  "return",
  "del",
  "global",
  "nonlocal",
  "pass",
  "raise",
  "try",
  "except",
  "finally",
  "while",
  "with",
  "as",
  "assert",
  "break",
  "continue",
  "elif",
]);

const OPERATORS = [
  "**",
  "//",
  "<<",
  ">>",
  "<=",
  ">=",
  "==",
  "!=",
  ":=",
  "->",
  "+",
  "-",
  "*",
  "/",
  "%",
  "@",
  "&",
  "|",
  "^",
  "~",
  "<",
  ">",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  ",",
  ":",
  ".",
  ";",
  "=",
];

/**
 * @param {string} msg
 * @returns {never}
 */
function syntax(msg) {
  throw new PyError("SyntaxError", msg);
}

/**
 * Decode the body of a non-raw string literal.
 * @param {string} body
 */
function unescape(body) {
  return body.replace(
    /\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[0-7]{1,3}|N\{[^}]*\}|.|\n)/g,
    (m, e) => {
      /** @type {Record<string, string>} */
      const simple = {
        "\\": "\\",
        "'": "'",
        '"': '"',
        n: "\n",
        t: "\t",
        r: "\r",
        a: "\x07",
        b: "\b",
        f: "\f",
        v: "\v",
        "\n": "",
      };
      if (e in simple) return simple[e];
      if (e[0] === "x" || e[0] === "u" || e[0] === "U") {
        // Too few digits behind it: the pattern above took the letter alone.
        if (e.length === 1)
          syntax(
            `(unicode error) 'unicodeescape' codec can't decode ${m}: truncated \\${e}${"X".repeat(e === "x" ? 2 : e === "u" ? 4 : 8)} escape`,
          );
        const code = parseInt(e.slice(1), 16);
        if (code > 0x10ffff)
          syntax(
            `(unicode error) 'unicodeescape' codec can't decode ${m}: illegal Unicode character`,
          );
        if (code >= 0xd800 && code <= 0xdfff) throw surrogate(code);
        return String.fromCodePoint(code);
      }
      if (/^[0-7]/.test(e)) return String.fromCodePoint(parseInt(e, 8));
      if (e[0] === "N") syntax("\\N{...} escapes are not supported");
      return m;
    },
  );
}

// A name as Python reads one: letters of any script, and what may follow
// them. Python takes every character outside ASCII for part of a name
// first and tells the ones that are not afterwards.
const NAME_RUN = /^[A-Za-z0-9_\u0080-\u{10ffff}]+/u;
const NAME = /^[\p{XID_Start}_]\p{XID_Continue}*$/u;
const NOT_PRINTABLE = /^[\p{C}\p{Z}]$/u;

/**
 * The name a run of characters is, or the SyntaxError Python has for the
 * first character that no name holds.
 * @param {string} run
 * @returns {string}
 */
function nameOf(run) {
  if (!NAME.test(run)) {
    const chars = [...run];
    const at = chars.findIndex(
      (ch, k) => !(k === 0 ? /^[\p{XID_Start}_]$/u : /^\p{XID_Continue}$/u).test(ch),
    );
    const ch = chars[at];
    const code = `U+${/** @type {number} */ (ch.codePointAt(0)).toString(16).toUpperCase().padStart(4, "0")}`;
    syntax(
      NOT_PRINTABLE.test(ch)
        ? `invalid non-printable character ${code}`
        : `invalid character '${ch}' (${code})`,
    );
  }
  // Two spellings of one name are one name to Python: it reads them in NFKC.
  const name = run.normalize("NFKC");
  if (name !== run && KEYWORDS.has(name))
    syntax(`a name that is the keyword '${name}' in another spelling is not supported`);
  return name;
}

/**
 * @param {string} input
 * @returns {Token[]}
 */
export function tokenize(input) {
  // A line may end in \r\n or \r: Python reads all three as \n, in a string too.
  const src = input.replace(/\r\n?/g, "\n");
  /** @type {Token[]} */
  const out = [];
  let i = 0;
  let brackets = 0;
  // An expression is one line, which brackets and a backslash at the end
  // of a line may carry over several. After it only blank lines and
  // comments may follow, and nothing on a later line may be indented.
  let begun = false;
  let ended = false;
  let lineStart = true;
  let indented = false;
  /**
   * Something other than a comment stands at `i`, outside brackets. True
   * when it is indented on a line after the expression's own: Python's
   * parser meets the end of that line first, so an expression that is not
   * complete there is the error, and only a complete one leaves the indent
   * to complain about. The parser below decides; nothing after it is read.
   */
  const onLine = () => {
    if (lineStart && indented) {
      if (out.length === 0) throw new PyError("IndentationError", "unexpected indent");
      out.push({ t: "end", v: "indent", pos: i });
      return true;
    }
    lineStart = false;
    return false;
  };
  while (i < src.length) {
    const c = src[i];
    // These three are all the white space there is between tokens.
    if (c === " " || c === "\t" || c === "\f") {
      if (lineStart) indented = true;
      i++;
      continue;
    }
    if (c === "\n") {
      i++;
      if (brackets > 0) continue;
      if (begun) ended = true;
      begun = false;
      lineStart = true;
      indented = false;
      continue;
    }
    if (c === "#") {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (c === "\\") {
      // An indented backslash indents what follows it. One at the very start
      // of a line leaves that to the white space of the line it joins.
      if (brackets === 0 && indented && onLine()) return out;
      if (i + 1 >= src.length) syntax("unexpected EOF while parsing");
      if (src[i + 1] !== "\n") syntax("unexpected character after line continuation character");
      i += 2;
      if (i >= src.length) syntax("unexpected EOF while parsing");
      continue;
    }
    if (brackets === 0) {
      if (onLine()) return out;
      if (ended) syntax("invalid syntax");
      begun = true;
    }
    const strStart = /^([rRuUbBfF]{0,2})(['"])/.exec(src.slice(i, i + 3));
    if (strStart && (strStart[1] === "" || /^[A-Za-z]+$/.test(strStart[1]))) {
      const prefix = strStart[1].toLowerCase();
      if (prefix.includes("f")) syntax("f-strings are not supported");
      if (prefix.includes("b")) syntax("bytes literals are not supported");
      if (prefix.length === 2 && prefix !== "ur" && prefix !== "ru")
        syntax(`bad string prefix ${prefix}`);
      const q = strStart[2];
      const start = i;
      i += strStart[0].length;
      if (src.startsWith(q + q, i)) syntax("triple-quoted strings are not supported");
      let body = "";
      for (;;) {
        if (i >= src.length || src[i] === "\n") syntax("unterminated string literal");
        if (src[i] === "\\") {
          body += src.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (src[i] === q) break;
        body += src[i++];
      }
      i++;
      const raw = prefix.includes("r");
      out.push({
        t: "str",
        v: src.slice(start, i),
        pos: start,
        value: raw ? body : unescape(body),
      });
      continue;
    }
    const numM =
      /^(0[xX](?:_?[0-9A-Fa-f])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+|(?:\d(?:_?\d)*\.(?:\d(?:_?\d)*)?|\.\d(?:_?\d)*|\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?)([jJ]?)/.exec(
        src.slice(i),
      );
    if (numM && /[0-9.]/.test(c) && !(c === "." && !/\d/.test(src[i + 1] ?? ""))) {
      if (numM[2]) syntax("complex numbers are not supported");
      const text = numM[1].replace(/_/g, "");
      if (/[A-Za-z0-9_]/.test(src[i + numM[0].length] ?? ""))
        syntax(`invalid number '${src.slice(i).split(/\s/)[0]}'`);
      /** @type {import("./pyvalue.js").PyValue} */
      let value;
      if (/^0[xXoObB]/.test(text)) {
        if (text.length > LIMITS.intBits)
          throw new PyError("MemoryError", `an integer of more than ${LIMITS.intBits} bits`);
        value = checkInt(BigInt(text));
      } else if (/^\d+$/.test(text)) {
        if (/^0+[1-9]/.test(text))
          syntax("leading zeros in decimal integer literals are not permitted");
        // Python's own limit, since 3.11.
        if (text.length > LIMITS.intDigits)
          syntax(
            `Exceeds the limit (${LIMITS.intDigits} digits) for integer string conversion: value has ${text.length} digits`,
          );
        value = BigInt(text);
      } else value = Number(text);
      out.push({ t: "num", v: numM[1], pos: i, value });
      i += numM[0].length;
      continue;
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(c)) {
      const run = /** @type {RegExpExecArray} */ (NAME_RUN.exec(src.slice(i)))[0];
      const w = nameOf(run);
      out.push({ t: KEYWORDS.has(w) ? "kw" : "name", v: w, pos: i });
      i += run.length;
      continue;
    }
    if (src.startsWith("...", i)) syntax("'...' is not supported");
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op === undefined) throw new PyError("SyntaxError", `unexpected character '${c}'`);
    // Python's tokenizer counts brackets and stops at the same number.
    if (op === "(" || op === "[" || op === "{") {
      if (++brackets > LIMITS.brackets) syntax("too many nested parentheses");
    } else if (op === ")" || op === "]" || op === "}") brackets = Math.max(0, brackets - 1);
    out.push({ t: "op", v: op, pos: i });
    i += op.length;
  }
  out.push({ t: "end", v: "", pos: src.length });
  return out;
}

/** Constructs named when rejected. */
const REJECTED = new Map([
  ["for", "for loops outside a comprehension"],
  ["async", "async comprehensions"],
  ["await", "await expressions"],
  ["yield", "yield expressions"],
  [":=", "assignment expressions (:=)"],
  ["@", "uses of the @ operator"],
  [";", "statements"],
  ["=", "assignments"],
  ["*", "starred items"],
  ["**", "starred items"],
]);

/**
 * Parse an expression.
 * @param {string} src
 * @returns {Node}
 */
export function parseExpression(src) {
  const toks = tokenize(src);
  let p = 0;
  // The functions below call themselves for what is nested: "not not x",
  // "- - x", "a if b else c if d else e", "lambda: lambda: 0", and every
  // bracket. Python's compiler gives up on deep nesting too.
  let depth = 0;
  const deeper = () => {
    if (++depth > LIMITS.nesting)
      throw new PyError("RecursionError", "maximum recursion depth exceeded during compilation");
  };
  /** Names that start with two underscores, which xacro refuses. @type {Set<string>} */
  const invalid = new Set();
  /** @param {string} name */
  const named = (name) => {
    if (name.startsWith("__")) invalid.add(name);
    return name;
  };
  const peek = () => toks[p];
  /** @param {string} v */
  const isOp = (v) => toks[p].t === "op" && toks[p].v === v;
  /** @param {string} v */
  const isKw = (v) => toks[p].t === "kw" && toks[p].v === v;
  /** @param {Token} t @returns {never} */
  const unexpected = (t) => {
    const why = t.t === "kw" || t.t === "op" ? REJECTED.get(t.v) : undefined;
    if (why) syntax(`${why} are not supported in xacro expressions`);
    if (t.t === "kw" && !["and", "or", "not", "in", "is", "if", "else"].includes(t.v))
      syntax(`'${t.v}' is not supported in xacro expressions`);
    throw new PyError(
      "SyntaxError",
      t.t === "end" ? "unexpected end of expression" : `unexpected '${t.v}' at offset ${t.pos}`,
    );
  };
  /** @param {string} v */
  const expectOp = (v) => {
    if (!isOp(v)) unexpected(peek());
    p++;
  };

  /** @returns {Node} */
  const exprlist = () => {
    const first = test();
    if (!isOp(",")) return first;
    const items = [first];
    while (isOp(",")) {
      p++;
      if (atEndOfList()) break;
      items.push(test());
    }
    return { k: "tuple", items };
  };
  const atEndOfList = () => peek().t === "end" || isOp(")") || isOp("]") || isOp("}");

  /** @returns {Node} */
  const test = () => {
    deeper();
    const node = testBody();
    depth--;
    return node;
  };
  /** @returns {Node} */
  const testBody = () => {
    if (isKw("lambda")) {
      p++;
      /** @type {{ name: string, def: Node | null }[]} */
      const params = [];
      // A set, and no search through the list: a lambda may have many parameters.
      /** @type {Set<string>} */
      const seen = new Set();
      let defaults = false;
      while (!isOp(":")) {
        if (isOp("*") || isOp("**"))
          syntax("starred parameters are not supported in xacro expressions");
        if (isOp("/"))
          syntax(
            "positional-only parameters (a '/' among those of a lambda) are not supported in xacro expressions",
          );
        const t = peek();
        if (t.t !== "name") unexpected(t);
        p++;
        /** @type {Node | null} */
        let def = null;
        if (isOp("=")) {
          p++;
          def = test();
          defaults = true;
        } else if (defaults) syntax("non-default argument follows default argument");
        if (seen.has(t.v)) syntax(`duplicate argument '${t.v}' in function definition`);
        seen.add(t.v);
        params.push({ name: named(t.v), def });
        if (!isOp(",")) break;
        p++;
      }
      expectOp(":");
      return { k: "lambda", params, body: test() };
    }
    const body = orTest();
    if (isKw("if")) {
      p++;
      const cond = orTest();
      if (!isKw("else")) syntax("expected 'else' in conditional expression");
      p++;
      const orelse = test();
      return { k: "if", test: cond, body, orelse };
    }
    return body;
  };
  /** @param {string | null} close the bracket that ends the list @returns {Target} */
  const targets = (close) => {
    /** @returns {Target} */
    const one = () => {
      if (isOp("(") || isOp("[")) {
        const end = isOp("(") ? ")" : "]";
        p++;
        const inner = targets(end);
        expectOp(end);
        return inner;
      }
      if (isOp("*")) syntax("starred items are not supported in xacro expressions");
      const t = peek();
      if (t.t !== "name") unexpected(t);
      p++;
      // Python takes an item or an attribute here and assigns to it.
      if (isOp("[") || isOp("."))
        syntax(
          "a comprehension that assigns to an item or an attribute is not supported in xacro expressions: its 'for' can only name variables",
        );
      return named(t.v);
    };
    const first = one();
    if (!isOp(",")) return first;
    const items = [first];
    while (isOp(",")) {
      p++;
      if (isKw("in") || (close !== null && isOp(close))) break;
      items.push(one());
    }
    return items;
  };
  /** The "for ... in ... if ..." clauses after a comprehension's element. @returns {CompClause[]} */
  const compClauses = () => {
    /** @type {CompClause[]} */
    const clauses = [];
    while (isKw("for")) {
      p++;
      const target = targets(null);
      if (!isKw("in")) syntax("expected 'in' after the names of a comprehension's 'for'");
      p++;
      const iter = orTest();
      /** @type {Node[]} */
      const ifs = [];
      while (isKw("if")) {
        p++;
        ifs.push(orTest());
      }
      clauses.push({ target, iter, ifs });
    }
    if (isKw("async")) unexpected(peek());
    return clauses;
  };
  /** @returns {Node} */
  const orTest = () => {
    const items = [andTest()];
    while (isKw("or")) {
      p++;
      items.push(andTest());
    }
    return items.length === 1 ? items[0] : { k: "bool", op: "or", items };
  };
  /** @returns {Node} */
  const andTest = () => {
    const items = [notTest()];
    while (isKw("and")) {
      p++;
      items.push(notTest());
    }
    return items.length === 1 ? items[0] : { k: "bool", op: "and", items };
  };
  /** @returns {Node} */
  const notTest = () => {
    if (isKw("not")) {
      p++;
      deeper();
      const x = notTest();
      depth--;
      return { k: "not", x };
    }
    return comparison();
  };
  /** @returns {Node} */
  const comparison = () => {
    const first = bitor();
    /** @type {[string, Node][]} */
    const rest = [];
    for (;;) {
      const t = peek();
      let op = null;
      if (t.t === "op" && ["<", ">", "==", "!=", "<=", ">="].includes(t.v)) {
        op = t.v;
        p++;
      } else if (isKw("in")) {
        op = "in";
        p++;
      } else if (isKw("not") && toks[p + 1].t === "kw" && toks[p + 1].v === "in") {
        op = "not in";
        p += 2;
      } else if (isKw("is")) {
        p++;
        if (isKw("not")) {
          p++;
          op = "is not";
        } else op = "is";
      }
      if (op === null) break;
      rest.push([op, bitor()]);
    }
    return rest.length === 0 ? first : { k: "cmp", first, rest };
  };
  /**
   * @param {string[]} ops
   * @param {() => Node} next
   * @returns {() => Node}
   */
  const leftAssoc = (ops, next) => () => {
    let a = next();
    while (peek().t === "op" && ops.includes(peek().v)) {
      const op = toks[p++].v;
      a = { k: "bin", op, a, b: next() };
    }
    if (isOp("@")) unexpected(peek());
    return a;
  };
  /** @returns {Node} */
  const factor = () => {
    if (isOp("-") || isOp("+") || isOp("~")) {
      const op = toks[p++].v;
      deeper();
      const x = factor();
      depth--;
      return { k: "unary", op, x };
    }
    return power();
  };
  const term = leftAssoc(["*", "/", "//", "%"], factor);
  const arith = leftAssoc(["+", "-"], term);
  const shift = leftAssoc(["<<", ">>"], arith);
  const bitand = leftAssoc(["&"], shift);
  const bitxor = leftAssoc(["^"], bitand);
  const bitor = leftAssoc(["|"], bitxor);

  /** @returns {Node} */
  const power = () => {
    const base = primary();
    if (isOp("**")) {
      p++;
      deeper();
      const b = factor();
      depth--;
      return { k: "bin", op: "**", a: base, b };
    }
    return base;
  };
  /** @returns {Node} */
  const primary = () => {
    let x = atom();
    for (;;) {
      if (isOp("(")) {
        p++;
        /** @type {Node[]} */
        const args = [];
        /** @type {[string, Node][]} */
        const kwargs = [];
        /** @type {Set<string>} */
        const given = new Set();
        while (!isOp(")")) {
          if (isOp("*") || isOp("**"))
            syntax("starred arguments are not supported in xacro expressions");
          if (peek().t === "name" && toks[p + 1].t === "op" && toks[p + 1].v === "=") {
            const name = toks[p].v;
            p += 2;
            if (given.has(name)) syntax(`keyword argument repeated: ${name}`);
            given.add(name);
            kwargs.push([name, test()]);
          } else {
            if (kwargs.length > 0) syntax("positional argument follows keyword argument");
            const arg = test();
            if (isKw("for")) {
              if (args.length > 0)
                syntax(
                  "a generator expression must be in parentheses unless it is the only argument",
                );
              args.push({ k: "comp", kind: "gen", elt: arg, value: null, clauses: compClauses() });
              if (!isOp(")"))
                syntax(
                  "a generator expression must be in parentheses unless it is the only argument",
                );
              break;
            }
            args.push(arg);
          }
          if (!isOp(",")) break;
          p++;
        }
        expectOp(")");
        x = { k: "call", fn: x, args, kwargs };
      } else if (isOp("[")) {
        p++;
        /** @type {(Node | null)[]} */
        const parts = [null];
        let colons = 0;
        while (!isOp("]")) {
          if (isOp(":")) {
            p++;
            colons++;
            if (colons > 2) unexpected(toks[p - 1]);
            parts.push(null);
            continue;
          }
          if (parts[parts.length - 1] !== null) unexpected(peek());
          parts[parts.length - 1] = colons === 0 ? exprlist() : test();
        }
        expectOp("]");
        if (colons === 0) {
          if (parts[0] === null) syntax("empty subscript");
          x = { k: "sub", obj: x, index: /** @type {Node} */ (parts[0]) };
        } else
          x = { k: "slice", obj: x, lo: parts[0], hi: parts[1] ?? null, step: parts[2] ?? null };
      } else if (isOp(".")) {
        p++;
        const t = peek();
        if (t.t !== "name") unexpected(t);
        p++;
        x = { k: "attr", obj: x, name: named(t.v) };
      } else return x;
    }
  };
  /** @returns {Node} */
  const atom = () => {
    const t = peek();
    if (t.t === "num") {
      p++;
      return { k: "const", v: /** @type {import("./pyvalue.js").PyValue} */ (t.value) };
    }
    if (t.t === "str") {
      let s = "";
      while (peek().t === "str") s += /** @type {string} */ (toks[p++].value);
      return { k: "const", v: s };
    }
    if (t.t === "name") {
      p++;
      return { k: "name", id: named(t.v) };
    }
    if (t.t === "kw") {
      if (t.v === "None" || t.v === "True" || t.v === "False") {
        p++;
        return { k: "const", v: t.v === "None" ? null : t.v === "True" };
      }
      return unexpected(t);
    }
    if (isOp("(")) {
      p++;
      if (isOp(")")) {
        p++;
        return { k: "tuple", items: [] };
      }
      const first = test();
      if (isKw("for")) {
        const clauses = compClauses();
        expectOp(")");
        return { k: "comp", kind: "gen", elt: first, value: null, clauses };
      }
      if (isOp(")")) {
        p++;
        return first;
      }
      /** @type {Node[]} */
      const items = [first];
      while (isOp(",")) {
        p++;
        if (isOp(")")) break;
        items.push(test());
      }
      expectOp(")");
      return { k: "tuple", items };
    }
    if (isOp("[")) {
      p++;
      /** @type {Node[]} */
      const items = [];
      while (!isOp("]")) {
        items.push(test());
        if (isKw("for")) {
          if (items.length > 1) unexpected(peek());
          const clauses = compClauses();
          expectOp("]");
          return { k: "comp", kind: "list", elt: items[0], value: null, clauses };
        }
        if (!isOp(",")) break;
        p++;
      }
      expectOp("]");
      return { k: "list", items };
    }
    if (isOp("{")) {
      p++;
      /** @type {Node[]} */
      const keys = [];
      /** @type {Node[]} */
      const values = [];
      while (!isOp("}")) {
        if (isOp("**")) syntax("dict unpacking is not supported in xacro expressions");
        keys.push(test());
        if (!isOp(":"))
          syntax("set literals and set comprehensions are not supported in xacro expressions");
        p++;
        values.push(test());
        if (isKw("for")) {
          if (keys.length > 1) unexpected(peek());
          const clauses = compClauses();
          expectOp("}");
          return { k: "comp", kind: "dict", elt: keys[0], value: values[0], clauses };
        }
        if (!isOp(",")) break;
        p++;
      }
      expectOp("}");
      return { k: "dict", keys, values };
    }
    return unexpected(t);
  };

  if (toks[0].t === "end") syntax("empty expression");
  const tree = exprlist();
  if (peek().t !== "end") unexpected(peek());
  // What follows a complete expression on a line of its own, indented.
  if (peek().v === "indent") throw new PyError("IndentationError", "unexpected indent");
  // As xacro's safe_eval: the expression is refused whether or not the name
  // would be reached. (xacro looks at the names of the outermost code only,
  // so it lets one inside a lambda through; this does not.)
  if (invalid.size > 0)
    throw new PyError("XacroError", `Use of invalid name(s): ${[...invalid].join(", ")}`);
  return tree;
}
