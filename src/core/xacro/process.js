// xacro processing: properties, args, macros, blocks, conditionals,
// includes, xacro:element / xacro:attribute and ${} / $() evaluation, in
// document order ("in-order" processing, the only mode of xacro 2.x).
//
// Written from the xacro documentation (https://github.com/ros/xacro/wiki,
// http://wiki.ros.org/xacro) and checked against the behaviour of the
// official implementation (xacro 2.1.1 on PyPI, xacro/__init__.py and
// substitution_args.py): the golden tests in tests/corpus compare this
// module's output with the official tool's output for every input.

import { dirname, globToRegExp, isAbsolute, join, normalize } from "../paths.js";
import {
  cloneNode,
  elementChildren,
  nodeCount,
  parseDocument,
  setAttr,
  XmlSyntaxError,
} from "./dom.js";
import {
  NOT_FOUND,
  PyModule,
  YAML_DICT,
  callValue,
  evalExpression,
  fn,
  iterate,
  makeBuiltins,
  yamlWrap,
} from "./pyeval.js";
import {
  LIMITS,
  PyDict,
  PyError,
  PyFunction,
  hostError,
  itemCount,
  pyRepr,
  pyStr,
  scanFloat,
  scanInt,
  setWorkPool,
  workLeft,
  spend,
  textLength,
  truthy,
  typeName,
} from "./pyvalue.js";
import { NameSpace, Table } from "./table.js";
import { parseYaml, YamlError } from "../yaml.js";

/** xacro's ConstructUnits: the factor to radians or metres for each YAML tag. */
const YAML_UNITS = /** @type {Record<string, number>} */ ({
  "!radians": 1.0,
  "!degrees": Math.PI / 180.0,
  "!meters": 1.0,
  "!millimeters": 0.001,
  "!foot": 0.3048,
  "!inches": 0.0254,
});

/** @typedef {import("./dom.js").XElement} XElement */
/** @typedef {import("./dom.js").XNode} XNode */
/** @typedef {import("./pyvalue.js").PyValue} PyValue */

/**
 * Files the processor can read. Paths use forward slashes.
 * @typedef {object} XacroFs
 * @property {(path: string) => string | null} readText null when the file does not exist
 * @property {(name: string) => string | null} findPackage directory of a package, null if unknown
 * @property {() => string[]} [listFiles] every file path, for glob includes
 */

/**
 * @typedef {object} XacroOptions
 * @property {Record<string, string>} [args] values for xacro:arg, like name:=value on the command line
 * @property {Record<string, string>} [env] environment for $(env) and $(optenv); empty by default
 * @property {string} [cwd] what $(cwd) returns
 */

/**
 * @typedef {object} XacroMessage
 * @property {"warning" | "message"} level
 * @property {string} text
 * @property {string} file
 * @property {number} line
 */

/**
 * @typedef {object} XacroResult
 * @property {XElement} root the expanded document element
 * @property {XacroMessage[]} messages warnings and xacro.message() output
 * @property {string[]} files every file read, entry first
 * @property {Record<string, string>} args final argument values (defaults included)
 * @property {number} steps the work the expansion took, of the LIMITS.document steps a document may take
 */

/** @typedef {{ name: string, file: string, line: number }} Frame */

export class XacroError extends Error {
  /**
   * @param {string} message
   * @param {string} file
   * @param {number} line
   * @param {string[]} trace "when instantiating macro ..." / "included from ..." lines
   */
  constructor(message, file, line, trace = []) {
    super(`${file}${line ? `:${line}` : ""}: ${message}${trace.map((t) => `\n  ${t}`).join("")}`);
    this.detail = message;
    this.file = file;
    this.line = line;
    this.trace = trace;
  }
}

/**
 * @typedef {object} Macro
 * @property {XElement} body the xacro:macro element
 * @property {string} name
 * @property {string[]} params in order, block params with their * or ** prefix
 * @property {Map<string, [string | null, string | null]>} defaults param -> [forward name, default text]
 * @property {number} size nodes in the body, which every call copies
 */

/**
 * Adds `nodes` to `out` one by one: an array has room for any number, the
 * arguments of a call (out.push(...nodes)) for about a hundred thousand.
 * @param {XNode[]} out
 * @param {XNode[]} nodes
 */
function append(out, nodes) {
  for (const n of nodes) out.push(n);
}

/**
 * A long trace keeps its two ends: where the error is, and where it started.
 * @param {string[]} trace
 */
function shorten(trace) {
  if (trace.length <= 24) return trace;
  return [...trace.slice(0, 12), `... ${trace.length - 20} more ...`, ...trace.slice(-8)];
}

const DEFAULT_VALUE = String.raw`\$\{.*?\}|\$\(.*?\)|(?:'.*?'|".*?"|[^\s'"]+)+|`;
const RE_MACRO_ARG = new RegExp(
  String.raw`^\s*([^\s:=]+?)\s*:?=\s*(\^\|?)?(` + DEFAULT_VALUE + String.raw`)(?:\s+|$)(.*)`,
);

/**
 * Parse the first parameter of a macro's params attribute, as xacro's
 * parse_macro_arg: "name", "name:=default", "name:=^", "name:=^|default".
 * @param {string} s
 * @returns {[string, [string | null, string | null] | null, string]}
 */
export function parseMacroArg(s) {
  const m = RE_MACRO_ARG.exec(s);
  if (m) {
    const [, param, forward, dflt, rest] = m;
    return [param, [forward ? param : null, dflt ? dflt : null], rest];
  }
  const parts = s.trimStart().split(/\s+/);
  const first = parts[0];
  const rest = s.trimStart().slice(first.length).trimStart();
  return [first, null, rest];
}

const PY_KEYWORDS = new Set(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);

/**
 * A name Python takes for an identifier and reads as it is written:
 * letters of any script, and none that Python would turn into another
 * (it reads names in NFKC, and xacro wants the name it gets back to be
 * the one it gave).
 * @param {PyValue} name
 */
const isValidName = (name) =>
  typeof name === "string" &&
  /^[\p{XID_Start}_]\p{XID_Continue}*$/u.test(name) &&
  name.normalize("NFKC") === name &&
  !PY_KEYWORDS.has(name);

/**
 * The message for a name or a value that an expression gave as something
 * other than text, where xacro wants text: it takes the value as it is and
 * stops on it later, with an error of Python's and none of its own.
 * @param {string} what
 * @param {PyValue} v
 */
const notText = (what, v) =>
  `${what} is not text but of type ${typeName(v)}: the official xacro stops on it ` +
  "(a Python error, and no message of its own). Make it text, as in ${str(...)}";

const LEXER = /** @type {const} */ ([
  ["DOLLAR_DOLLAR_BRACE", /^\$\$+(\{|\()/],
  ["EXPR", /^\$\{[^}]*\}/],
  ["EXTENSION", /^\$\([^)]*\)/],
  ["TEXT", /^(?:[^$]+|\$[^{($]+|\$$)/],
]);

/**
 * The separators of xacro.tokenize() as the set of characters that the
 * official xacro makes of them: it puts them between [ and ] of a regular
 * expression as they are, so "a-f" is a range and a leading "^" turns the
 * set around. Python and JavaScript read such a set alike, but for a
 * leading "]" and for what follows a backslash.
 * @param {string} sep
 */
function separatorClass(sep) {
  // In Python a "]" that comes first, or first after "^", is one of the characters.
  const [, negated, bracket, rest] = /** @type {RegExpExecArray} */ (/^(\^?)(\]?)(.*)$/s.exec(sep));
  if (bracket === "" && rest === "")
    throw new PyError("ValueError", "xacro.tokenize(): no separator is given");
  // After a backslash, or a "]" further on, the two languages part ways.
  if (rest.includes("\\") || rest.includes("]"))
    throw new PyError(
      "ValueError",
      "xacro.tokenize(): a backslash or a ']' among the separators is not supported",
    );
  try {
    return new RegExp(`[${negated}${bracket && "\\]"}${rest}]`, "u");
  } catch {
    throw new PyError("ValueError", `xacro.tokenize(): bad character range in '${sep}'`);
  }
}

/**
 * Python's convert_value(value, "auto") used by $(eval).
 * @param {string} value
 * @returns {PyValue}
 */
function convertAuto(value) {
  // Python's float() for a value with a dot and its int() for any other;
  // what neither reads stays text.
  const number = value.includes(".") ? scanFloat(value) : scanInt(value);
  if (number !== null) return number;
  const l = value.toLowerCase();
  if (l === "true" || l === "false") return l === "true";
  return value;
}

class Processor {
  /**
   * @param {XacroFs} fs
   * @param {XacroOptions} opts
   */
  constructor(fs, opts) {
    this.fs = fs;
    // Maps, not objects: a name out of a file must find what was put there
    // and nothing else, whatever JavaScript's objects have under that name.
    /** @type {Map<string, string>} */
    this.args = new Map(Object.entries(opts.args ?? {}));
    /** @type {Map<string, string>} */
    this.env = new Map(Object.entries(opts.env ?? {}));
    this.cwd = opts.cwd ?? "/";
    /** levels of elements, macro calls and includes being processed */
    this.depth = 0;
    /** elements the document has so far */
    this.elements = 0;
    /** characters of attribute values and text the document has so far */
    this.chars = 0;
    /** @type {XacroMessage[]} */
    this.messages = [];
    /** @type {string[]} */
    this.files = [];
    /** @type {string[]} */
    this.fileStack = [];
    /** @type {Frame[]} */
    this.macroStack = [];
    /** @type {XElement | null} element being processed, for error locations */
    this.at = null;
    const hooks = {
      /** @param {string} text @param {Table} table */
      evalText: (text, table) => this.evalText(text, table),
      /** @param {string} msg */
      warn: (msg) => this.warn(msg),
    };
    const { builtins } = makeBuiltins(hooks);
    this.addXacroModule(builtins);
    this.globals = builtins;
    this.hooks = hooks;
  }

  /** @param {Map<string, PyValue>} b */
  addXacroModule(b) {
    /** @type {Map<string, PyValue>} */
    const x = new Map();
    /** @param {"warning" | "message"} level */
    // What is given by name (color, alt_text, print_location) only changes
    // how the official prints the message: it is taken and not used.
    const say = (level) =>
      new PyFunction(level, (args) => {
        if (args.length === 0)
          throw new PyError("TypeError", "message() missing 1 required positional argument: 'msg'");
        this.emit(level, args.map((a) => pyStr(a)).join(" "));
        return "";
      });
    x.set("message", say("message"));
    x.set("warning", say("warning"));
    x.set("error", say("warning"));
    x.set(
      "print_location",
      fn("print_location", 0, 0, () => ""),
    );
    x.set(
      "fatal",
      new PyFunction("fatal", (args, kwargs) => {
        for (const k of kwargs.keys())
          throw new PyError("TypeError", `fatal() got an unexpected keyword argument '${k}'`);
        throw new PyError("XacroError", args.map((a) => pyStr(a)).join(" "));
      }),
    );
    /** @param {string} what @param {PyValue} v */
    const text = (what, v) => {
      if (typeof v !== "string")
        throw new PyError("TypeError", `${what} must be a str, not '${typeName(v)}'`);
      return v;
    };
    x.set(
      "arg",
      fn(
        "arg",
        1,
        1,
        (name) => {
          // The arguments are a dict there: a name that is not text is not a key.
          const value = typeof name === "string" ? this.args.get(name) : undefined;
          if (value === undefined) throw new PyError("KeyError", pyRepr(name));
          return value;
        },
        ["name"],
      ),
    );
    x.set(
      "tokenize",
      fn(
        "tokenize",
        1,
        3,
        (s, sep = ",; ", skipEmpty = true) => {
          if (typeof s !== "string")
            throw new PyError(
              "TypeError",
              `expected string or bytes-like object, got '${typeName(s)}'`,
            );
          spend(s.length >> 6);
          const parts = s.split(separatorClass(pyStr(sep)), LIMITS.items + 1);
          itemCount(parts.length);
          return truthy(skipEmpty) ? parts.filter((p) => p !== "") : parts;
        },
        ["s", "sep", "skip_empty"],
      ),
    );
    const absFilename = fn(
      "abs_filename",
      1,
      1,
      (spec) => this.absPath(text("the file name", spec)),
      ["filename_spec"],
    );
    // xacro.dotify is the class of the dicts that load_yaml gives.
    const dotify = YAML_DICT;
    const loadYaml = fn("load_yaml", 1, 1, (file) => this.loadYaml(text("the file name", file)), [
      "filename",
    ]);
    x.set("abs_filename", absFilename);
    x.set("dotify", dotify);
    x.set("load_yaml", loadYaml);
    b.set("xacro", new PyModule("xacro", x));
    /** @param {string} name @param {PyFunction} f */
    const deprecated = (name, f) =>
      new PyFunction(name, (args, kw) => {
        this.warn(`Using ${name}() directly is deprecated. Use xacro.${name}() instead.`);
        return callValue(f, args, kw);
      });
    b.set("load_yaml", deprecated("load_yaml", loadYaml));
    b.set("abs_filename", deprecated("abs_filename", absFilename));
    b.set("dotify", deprecated("dotify", dotify));
  }

  /**
   * xacro.load_yaml(): the file's value. A mapping is a dict whose keys are
   * also attributes (`cfg.limits.upper`), as xacro's YamlDictWrapper; the
   * mappings and lists inside it are plain, and are wrapped when they are
   * taken out.
   * @param {string} spec
   * @returns {PyValue}
   */
  loadYaml(spec) {
    const file = this.absPath(spec);
    const text = this.fs.readText(file);
    if (text === null)
      throw new PyError("XacroError", `load_yaml: no such file: ${file} (written as '${spec}')`);
    if (!this.files.includes(file)) this.files.push(file);
    spend(text.length);
    // One value for each mapping and list, however often an alias repeats
    // it: PyYAML shares them too, and a copy for each use could be huge.
    /** @type {Map<object, PyValue>} */
    const seen = new Map();
    /** @param {import("../yaml.js").YamlValue} v @returns {PyValue} */
    const toPy = (v) => {
      if (v === null || typeof v !== "object") return v;
      const done = seen.get(v);
      if (done !== undefined) return done;
      if (Array.isArray(v)) {
        /** @type {PyValue[]} */
        const list = [];
        seen.set(v, list);
        for (const x of v) list.push(toPy(x));
        return list;
      }
      const d = new PyDict();
      seen.set(v, d);
      for (const [k, x] of v) d.set(k, toPy(x));
      return d;
    };
    try {
      return yamlWrap(toPy(parseYaml(text, { tag: (tag, s) => this.yamlUnit(tag, s) })));
    } catch (e) {
      if (e instanceof YamlError)
        throw new PyError("XacroError", `cannot read ${file}: ${e.message}`);
      throw e;
    }
  }

  /**
   * A scalar with one of xacro's unit tags: the text is an expression
   * (`!degrees 45*2`, `!radians pi/2`) and the result is in radians or metres.
   * @param {string} tag
   * @param {string} text
   * @returns {number}
   */
  yamlUnit(tag, text) {
    const factor = YAML_UNITS[tag];
    if (factor === undefined)
      throw new PyError(
        "XacroError",
        `unknown YAML tag ${tag} (xacro knows ${Object.keys(YAML_UNITS).join(", ")})`,
      );
    const float = /** @type {PyValue} */ (this.globals.get("float"));
    const value = evalExpression(text, new Table(null, this.globals, this.hooks));
    return /** @type {number} */ (callValue(float, [value])) * factor;
  }

  /** @param {string} text */
  warn(text) {
    this.emit("warning", text);
  }

  /** @param {"warning" | "message"} level @param {string} text */
  emit(level, text) {
    this.messages.push({
      level,
      text,
      file: this.at?.file ?? this.currentFile(),
      line: this.at?.line ?? 0,
    });
  }

  currentFile() {
    return this.fileStack[this.fileStack.length - 1] ?? "";
  }

  /** @param {string} spec */
  absPath(spec) {
    return normalize(isAbsolute(spec) ? spec : join(dirname(this.currentFile()), spec));
  }

  /**
   * An error at the element being processed, with the macro and include trace.
   * @param {string} message
   * @param {XElement | null} [el]
   */
  error(message, el = this.at) {
    /** @type {string[]} */
    const trace = [];
    for (const m of [...this.macroStack].reverse())
      trace.push(`when instantiating macro: ${m.name} (${m.file}:${m.line})`);
    const files = [...this.fileStack].reverse();
    for (const f of files.slice(1)) trace.push(`included from: ${f}`);
    return new XacroError(message, el?.file ?? this.currentFile(), el?.line ?? 0, shorten(trace));
  }

  /**
   * Goes `levels` deeper into elements, macro calls and includes. The
   * official xacro stops where Python's stack of 1000 calls ends, which is
   * 991 elements or 247 macro calls inside one another; this counts in
   * the same way, an element as one and a macro call or an include as
   * three more.
   * @param {number} levels
   */
  enter(levels) {
    this.depth += levels;
    if (this.depth > LIMITS.elements)
      throw this.error(
        `maximum recursion depth exceeded: elements, macro calls and includes are nested more than ${LIMITS.elements} levels deep`,
      );
  }

  /**
   * Counts what the document grows by.
   * @param {number} elements
   * @param {number} chars of attribute values and text
   */
  grow(elements, chars) {
    this.elements += elements;
    this.chars += chars;
    if (this.elements > LIMITS.size)
      throw this.error(
        `the document grows too big: more than ${LIMITS.size} elements are expanded (a macro call, a condition and a block count too)`,
      );
    if (this.chars > LIMITS.output)
      throw this.error(
        `the document grows too big: more than ${LIMITS.output} characters of attribute values and text`,
      );
  }

  /**
   * Evaluate ${...} and $(...) in a string. A string that is exactly one
   * expression keeps the expression's type; otherwise the parts are joined
   * as text.
   * @param {string} text
   * @param {Table} symbols
   * @returns {PyValue}
   */
  evalText(text, symbols) {
    // Most text has nothing to evaluate.
    if (!text.includes("$")) return text;
    spend(4);
    /** @type {PyValue[]} */
    const results = [];
    let s = text;
    while (s.length > 0) {
      let matched = false;
      for (const [kind, re] of LEXER) {
        const m = re.exec(s);
        if (!m) continue;
        const tok = m[0];
        s = s.slice(tok.length);
        matched = true;
        if (kind === "EXPR") results.push(this.evalExpr(tok.slice(2, -1), symbols));
        else if (kind === "EXTENSION")
          results.push(this.evalExtension(`$(${pyStr(this.evalText(tok.slice(2, -1), symbols))})`));
        else if (kind === "TEXT") results.push(tok);
        else results.push(tok.slice(1));
        break;
      }
      if (!matched) throw this.error(`invalid expression: ${s}`);
    }
    if (results.length === 1) return results[0];
    const parts = results.map((r) => pyStr(r));
    textLength(parts.reduce((n, part) => n + part.length, 0));
    return parts.join("");
  }

  /**
   * @param {string} src
   * @param {Table} symbols
   */
  evalExpr(src, symbols) {
    const inner = this.evalText(src, symbols);
    try {
      return evalExpression(pyStr(inner), symbols);
    } catch (e) {
      if (e instanceof PyError) {
        const msg = e.pyType === "XacroError" ? e.detail : e.message;
        throw this.error(`${msg}\nwhen evaluating expression '${src}'`);
      }
      throw e;
    }
  }

  /**
   * $(arg x), $(find pkg), $(env V), $(optenv V default), $(dirname),
   * $(cwd) and $(eval expr), as substitution_args.resolve_args.
   * @param {string} s the full "$(...)" text
   * @returns {string}
   */
  evalExtension(s) {
    if (s === "$(cwd)") return this.cwd;
    if (s.startsWith("$(eval ") && s.endsWith(")")) return this.evalSubstitution(s.slice(7, -1));
    let resolved = this.resolveCommands(s, ["env", "optenv", "dirname", "arg", "find"]);
    resolved = this.resolveCommands(resolved, ["find"]);
    return resolved;
  }

  /**
   * @param {string} argStr
   * @param {string[]} commands which commands to apply in this pass
   */
  resolveCommands(argStr, commands) {
    let resolved = argStr;
    for (const a of collectArgs(argStr, (m) => this.error(m))) {
      const parts = a.split(" ").filter((x) => x !== "");
      const [command, ...args] = parts;
      const valid = ["find", "env", "optenv", "dirname", "arg"];
      if (!valid.includes(command))
        throw this.error(
          `Unknown substitution command [${a}]. Valid commands are ['find', 'env', 'optenv', 'dirname', 'arg']`,
        );
      if (!commands.includes(command)) continue;
      const value = this.substitute(command, args, a);
      resolved = resolved.split(`$(${a})`).join(value);
    }
    return resolved;
  }

  /**
   * @param {string} command
   * @param {string[]} args
   * @param {string} whole
   * @returns {string}
   */
  substitute(command, args, whole) {
    switch (command) {
      case "arg": {
        if (args.length === 0)
          throw this.error(`$(arg var) must specify a variable name [${whole}]`);
        if (args.length > 1) throw this.error(`$(arg var) may only specify one arg [${whole}]`);
        const value = this.args.get(args[0]);
        if (value === undefined) throw this.error(`Undefined substitution argument ${args[0]}`);
        return value;
      }
      case "find": {
        if (args.length !== 1)
          throw this.error(`$(find pkg) accepts exactly one argument [${whole}]`);
        const dir = this.fs.findPackage(args[0]);
        if (dir === null)
          throw this.error(
            `package '${args[0]}' not found (add its folder, with its package.xml, to the files you load)`,
          );
        return dir;
      }
      case "env": {
        if (args.length !== 1)
          throw this.error(`$(env var) command only accepts one argument [${whole}]`);
        const v = this.env.get(args[0]);
        if (v === undefined) throw this.error(`environment variable ${args[0]} is not set`);
        return v;
      }
      case "optenv": {
        if (args.length === 0)
          throw this.error(`$(optenv var) must specify an environment variable [${whole}]`);
        return this.env.get(args[0]) ?? args.slice(1).join(" ");
      }
      default:
        // dirname
        return dirname(this.currentFile());
    }
  }

  /** @param {string} expr */
  evalSubstitution(expr) {
    if (expr.includes("__"))
      throw this.error("$(eval ...) may not contain double underscore expressions");
    /** @type {Map<string, PyValue>} */
    const functions = new Map();
    functions.set(
      "arg",
      new PyFunction("arg", (args) => {
        const name = pyStr(args[0] ?? null);
        const value = this.args.get(name);
        if (value === undefined)
          throw new PyError("XacroError", `Undefined substitution argument ${name}`);
        return convertAuto(value);
      }),
    );
    functions.set("dirname", new PyFunction("dirname", () => dirname(this.currentFile())));
    for (const [k, v] of [
      ["true", true],
      ["false", false],
      ["True", true],
      ["False", false],
    ])
      functions.set(/** @type {string} */ (k), /** @type {boolean} */ (v));
    functions.set(
      "env",
      new PyFunction("env", (args) => {
        const v = this.env.get(pyStr(args[0] ?? null));
        if (v === undefined)
          throw new PyError(
            "XacroError",
            `environment variable ${pyStr(args[0] ?? null)} is not set`,
          );
        return v;
      }),
    );
    functions.set(
      "optenv",
      new PyFunction(
        "optenv",
        (args) => this.env.get(pyStr(args[0] ?? null)) ?? pyStr(args[1] ?? ""),
      ),
    );
    functions.set(
      "find",
      new PyFunction("find", (args) => {
        const dir = this.fs.findPackage(pyStr(args[0] ?? null));
        if (dir === null)
          throw new PyError("XacroError", `package '${pyStr(args[0] ?? null)}' not found`);
        return dir;
      }),
    );
    const math = /** @type {PyModule} */ (this.globals.get("math"));
    const python = /** @type {PyModule} */ (this.globals.get("python"));
    const scope = {
      /** @param {string} name */
      lookup: (name) => {
        const f = functions.get(name) ?? math.members.get(name);
        if (f !== undefined) return f;
        const given = this.args.get(name);
        if (given !== undefined) return convertAuto(given);
        const b = python.members.get(name);
        return b === undefined ? NOT_FOUND : b;
      },
    };
    try {
      return pyStr(evalExpression(expr, scope, false));
    } catch (e) {
      if (e instanceof PyError)
        throw this.error(
          `${e.pyType === "XacroError" ? e.detail : e.message}\nwhen evaluating $(eval ${expr})`,
        );
      throw e;
    }
  }

  /**
   * Required and optional attributes; warns about unknown ones.
   * @param {XElement} el
   * @param {string[]} required
   * @param {string[]} optional
   * @returns {(string | null)[]}
   */
  checkAttrs(el, required, optional) {
    /** @type {(string | null)[]} */
    const out = [];
    for (const r of required) {
      const v = el.attrs[r];
      if (v === undefined) throw this.error(`${el.name}: missing attribute '${r}'`, el);
      out.push(v);
    }
    for (const o of optional) out.push(el.attrs[o] ?? null);
    const allowed = [...required, ...optional];
    const extra = Object.keys(el.attrs).filter(
      (a) => !allowed.includes(a) && !a.startsWith("xmlns:"),
    );
    if (extra.length > 0) this.warn(`${el.name}: unknown attribute(s): ${extra.join(", ")}`);
    return out;
  }

  /**
   * xacro's get_boolean_value.
   * @param {PyValue} value
   * @param {string | null} condition
   */
  boolean(value, condition) {
    if (typeof value === "string") {
      if (value === "true" || value === "True") return true;
      if (value === "false" || value === "False") return false;
      // bool(int(value)), as far as Python's int() reads the text.
      const n = scanInt(value);
      if (n !== null) return n !== 0n;
    } else return truthy(value);
    throw this.error(
      `Xacro conditional "${condition}" evaluated to "${pyStr(value)}", which is not a boolean expression.`,
    );
  }

  /**
   * Remove the comments directly before the directive that is being
   * processed (xacro drops the comments that document a directive). They
   * are the last of `out`, the nodes of its parent that are done.
   * @param {XNode[]} out
   */
  removePreviousComments(out) {
    let k = out.length - 1;
    while (k >= 0) {
      const n = out[k];
      if (
        n.type === "text" &&
        n.value.length > 0 &&
        /^\s+$/.test(n.value) &&
        n.value.split("\n").length <= 2
      )
        k--;
      const p = k >= 0 ? out[k] : null;
      if (p && p.type === "comment") {
        out.splice(k, 1);
        k--;
      } else break;
    }
  }

  /**
   * Copy xmlns:* declarations to `target`.
   * @param {XElement} target
   * @param {Record<string, string>} attrs
   */
  importNamespaces(target, attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (!k.startsWith("xmlns:")) continue;
      const old = target.attrs[k];
      if (old !== undefined && old !== v)
        this.warn(
          `inconsistent namespace redefinitions for ${k}:\n old: ${old}\n new: ${v} (${this.currentFile()})`,
        );
      else target.attrs[k] = v;
    }
  }

  /**
   * Evaluate an element in place: attributes, then children in order.
   * @param {XElement} node
   * @param {Table} macros
   * @param {Table} symbols
   */
  evalAll(node, macros, symbols) {
    this.at = node;
    this.enter(1);
    this.grow(1, 0);
    const names = Object.keys(node.attrs);
    spend(4 + 2 * names.length + node.children.length);
    for (const name of names) {
      if (name.startsWith("xacro:")) delete node.attrs[name];
      else {
        const value = pyStr(this.evalText(node.attrs[name], symbols));
        this.grow(0, value.length);
        node.attrs[name] = value;
      }
    }
    delete node.attrs["xmlns:xacro"];
    // The children that are done are gathered in a list of their own: taking
    // a directive out of the list it stands in, or putting what it makes in
    // its place, would move every node after it, once for each directive.
    /** @type {XNode[]} */
    const out = [];
    let evalComments = false;
    for (const c of node.children) {
      if (c.type === "element") {
        evalComments = false;
        this.at = c;
        this.processElement(node, out, c, macros, symbols);
        this.at = node;
      } else if (c.type === "text") {
        this.at = node;
        c.value = pyStr(this.evalText(c.value, symbols));
        this.grow(0, c.value.length);
        if (c.value.trim()) evalComments = false;
        out.push(c);
      } else if (c.type === "cdata") {
        this.grow(0, c.value.length);
        out.push(c);
      } else if (c.type === "pi") {
        // A processing instruction is left as it is, ${...} in it and all.
        this.grow(0, c.data.length);
        out.push(c);
      } else if (c.value.includes("xacro:eval-comments")) {
        evalComments = !c.value.includes("xacro:eval-comments:off");
      } else {
        if (evalComments) c.value = pyStr(this.evalText(c.value, symbols));
        this.grow(0, c.value.length);
        out.push(c);
      }
    }
    node.children = out;
    this.depth--;
  }

  /**
   * Processes one child element: what it leaves in the document is added
   * to `out`.
   * @param {XElement} parent
   * @param {XNode[]} out the children of `parent` that are done
   * @param {XElement} el
   * @param {Table} macros
   * @param {Table} symbols
   */
  processElement(parent, out, el, macros, symbols) {
    spend(4);
    switch (el.name) {
      case "xacro:insert_block": {
        const [name] = /** @type {string[]} */ (this.checkAttrs(el, ["name"], []));
        let block;
        let contentOnly;
        if (symbols.has(`**${name}`)) {
          block = symbols.lookup(`**${name}`);
          contentOnly = true;
        } else if (symbols.has(`*${name}`)) {
          block = symbols.lookup(`*${name}`);
          contentOnly = false;
        } else throw this.error(`Undefined block "${name}"`);
        if (
          block === null ||
          typeof block !== "object" ||
          !("type" in block) ||
          block.type !== "element"
        )
          throw this.error(`"${name}" is not a block`);
        spend(2 * nodeCount(block));
        const copy = cloneNode(block);
        this.evalAll(copy, macros, symbols);
        if (contentOnly) append(out, copy.children);
        else out.push(copy);
        return;
      }
      case "xacro:include":
        this.processInclude(parent, out, el, macros, symbols);
        return;
      case "xacro:property":
        this.removePreviousComments(out);
        this.grabProperty(el, symbols);
        return;
      case "xacro:macro":
        this.removePreviousComments(out);
        this.grabMacro(el, macros);
        return;
      case "xacro:arg": {
        const [name, dflt] = /** @type {string[]} */ (this.checkAttrs(el, ["name", "default"], []));
        if (!this.args.has(name)) this.args.set(name, pyStr(this.evalText(dflt, symbols)));
        this.removePreviousComments(out);
        return;
      }
      case "xacro:element": {
        const raw = el.attrs["xacro:name"];
        if (raw === undefined) throw this.error("xacro:element: missing attribute 'xacro:name'");
        const name = this.evalText(raw, symbols);
        // Whatever Python takes for false is no name; whatever else is not text stops xacro.
        if (!truthy(name)) throw this.error("xacro:element: empty name");
        if (typeof name !== "string") throw this.error(notText("xacro:element: the name", name));
        delete el.attrs["xacro:name"];
        el.name = name;
        // It is processed again under its new name.
        this.processElement(parent, out, el, macros, symbols);
        return;
      }
      case "xacro:attribute": {
        const raw = /** @type {string[]} */ (this.checkAttrs(el, ["name", "value"], []));
        const [name, given] = raw.map((a) => this.evalText(a, symbols));
        if (!truthy(name)) throw this.error("xacro:attribute: empty name");
        if (typeof name !== "string") throw this.error(notText("xacro:attribute: the name", name));
        // xacro keeps the value as the expression gave it, and Python's
        // writer has its own way with what is not text: nothing is written
        // for what it takes for false (0, None, an empty list), and it
        // stops on anything else.
        let value = "";
        if (typeof given === "string") value = given;
        else if (truthy(given))
          throw this.error(notText(`xacro:attribute: the value of '${name}'`, given));
        this.grow(0, value.length);
        setAttr(parent.attrs, name, value);
        return;
      }
      case "xacro:if":
      case "xacro:unless": {
        this.removePreviousComments(out);
        const [cond] = /** @type {string[]} */ (this.checkAttrs(el, ["value"], []));
        let keep = this.boolean(this.evalText(cond, symbols), cond);
        if (el.name === "xacro:unless") keep = !keep;
        if (!keep) return;
        this.evalAll(el, macros, symbols);
        append(out, el.children);
        return;
      }
    }
    if (this.macroCall(parent, out, el, macros, symbols)) return;
    this.evalAll(el, macros, symbols);
    out.push(el);
  }

  /**
   * @param {XElement} el
   * @param {Table} table
   */
  grabProperty(el, table) {
    const [rawName, value0, dflt, remove, scope, lazy] = this.checkAttrs(
      el,
      ["name"],
      ["value", "default", "remove", "scope", "lazy_eval"],
    );
    const name = this.evalText(/** @type {string} */ (rawName), table);
    if (!isValidName(name))
      throw this.error(`Property names must be valid python identifiers: ${pyStr(name)}`);
    const key = /** @type {string} */ (name);
    if (key.startsWith("__"))
      throw this.error(`Property names must not start with double underscore:${key}`);
    const removeFlag = this.boolean(this.evalText(remove ?? "false", table), remove);
    if ([value0 !== null, dflt !== null, removeFlag].filter(Boolean).length > 1)
      throw this.error(
        `Property attributes default, value, and remove are mutually exclusive: ${key}`,
      );
    if (removeFlag && table.has(key)) {
      table.remove(key);
      return;
    }
    /** @type {PyValue} */
    let value = value0;
    if (dflt !== null) {
      if (scope !== null)
        this.warn(`${key}: default property value can only be defined on local scope`);
      if (table.has(key)) return;
      value = dflt;
    }
    let target = key;
    if (value === null) {
      target = `**${key}`;
      value = el;
    }
    let lazyEval = this.boolean(this.evalText(lazy ?? "true", table), lazy);
    let targetTable = table;
    if (scope === "global") {
      targetTable = table.top();
      lazyEval = false;
    } else if (scope === "parent") {
      if (!table.parent) throw this.error(`${key}: no parent scope at global scope`);
      let t = table.parent;
      lazyEval = false;
      if (!(table instanceof NameSpace)) while (t instanceof NameSpace && t.parent) t = t.parent;
      targetTable = t;
    }
    if (!lazyEval && typeof value === "string") value = this.evalText(value, table);
    targetTable.set(target, value, lazyEval);
  }

  /**
   * @param {XElement} el
   * @param {Table} macros
   */
  grabMacro(el, macros) {
    const [rawName, rawParams] = this.checkAttrs(el, ["name"], ["params"]);
    let name = /** @type {string} */ (rawName);
    if (name === "call") throw this.error("Invalid use of macro name 'call'");
    if (name.includes("."))
      throw this.error(`macro names must not contain '.' (reserved for namespaces): ${name}`);
    if (name.startsWith("xacro:")) {
      this.warn(`macro names must not contain prefix 'xacro:': ${name}`);
      name = name.slice(6);
    }
    /** @type {Macro} */
    const macro = { body: el, name, params: [], defaults: new Map(), size: nodeCount(el) };
    let params = rawParams ?? "";
    // xacro reads parameters for as long as any text is left, and finds none in white space.
    if (params !== "" && params.trim() === "")
      throw this.error(
        `xacro:macro ${name}: params holds white space and no parameter: the official xacro stops on it ` +
          "(IndexError: list index out of range). Leave params out",
      );
    while (params.trim() !== "") {
      const [param, value, rest] = parseMacroArg(params);
      macro.params.push(param);
      if (value !== null) macro.defaults.set(param, value);
      params = rest;
    }
    macros.set(name, /** @type {PyValue} */ (/** @type {unknown} */ (macro)), false);
  }

  /**
   * @param {string} fullname
   * @param {Table} macros
   * @param {Table} symbols
   * @returns {[Table, Table, Macro] | null}
   */
  resolveMacro(fullname, macros, symbols) {
    const direct = macros.lookup(fullname);
    if (direct !== NOT_FOUND)
      return [macros, symbols, /** @type {Macro} */ (/** @type {unknown} */ (direct))];
    const parts = fullname.split(".");
    const name = /** @type {string} */ (parts.pop());
    if (parts.length === 0) return null;
    let m = macros;
    let s = symbols;
    for (const ns of parts) {
      const nm = m.lookup(ns);
      const nsym = s.lookup(ns);
      if (!(nm instanceof Table) || !(nsym instanceof Table)) return null;
      m = nm;
      s = nsym;
    }
    const found = m.lookup(name);
    return found === NOT_FOUND
      ? null
      : [m, s, /** @type {Macro} */ (/** @type {unknown} */ (found))];
  }

  /**
   * Expand a macro call: what its body makes is added to `out`. False when
   * el is not a macro call.
   * @param {XElement} parent
   * @param {XNode[]} out the children of `parent` that are done
   * @param {XElement} node
   * @param {Table} macros
   * @param {Table} symbols
   * @returns {boolean}
   */
  macroCall(parent, out, node, macros, symbols) {
    if (node.name === "xacro:call") {
      const raw = node.attrs.macro;
      if (raw === undefined) throw this.error("xacro:call: missing attribute 'macro'");
      if (!raw) throw this.error("xacro:call is missing the 'macro' attribute");
      const name = pyStr(this.evalText(raw, symbols));
      delete node.attrs.macro;
      node.name = `xacro:${name}`;
    } else if (!node.name.startsWith("xacro:")) return false;

    const fullname = node.name.slice(6);
    const resolved = this.resolveMacro(fullname, macros, symbols);
    if (!resolved) throw this.error(`unknown macro name: ${node.name}`);
    const [scopedMacros, scopedSymbols, m] = resolved;
    spend(16 + 2 * m.size + 4 * m.params.length);
    const body = cloneNode(m.body);
    this.macroStack.push({ name: fullname, file: node.file, line: node.line });
    this.enter(2);

    const ss = new Table(scopedSymbols, this.globals, this.hooks);
    const sm = new Table(scopedMacros, scopedMacros.globals, this.hooks);
    const params = [...m.params];
    for (const [name, value] of Object.entries(node.attrs)) {
      const k = params.indexOf(name);
      if (k < 0) throw this.error(`Invalid parameter "${name}" of macro ${fullname}`, node);
      params.splice(k, 1);
      ss.set(name, this.evalText(value, symbols), false);
      node.attrs[name] = "";
    }
    this.evalAll(node, macros, symbols);
    this.at = node;

    const blocks = elementChildren(node);
    let b = 0;
    for (const param of [...params]) {
      if (param[0] !== "*") continue;
      if (b >= blocks.length) throw this.error(`Not enough blocks for macro ${fullname}`, node);
      params.splice(params.indexOf(param), 1);
      ss.set(param, blocks[b++], true);
    }
    if (b < blocks.length)
      throw this.error(`Unused block "${blocks[b].name}" in call of macro ${fullname}`, node);

    for (const param of [...params]) {
      if (param[0] === "*") continue;
      const d = m.defaults.get(param);
      if (!d) continue;
      const [forward, dflt] = d;
      // "a:=" with nothing behind it gives no default, as in xacro.
      if (forward === null && dflt === null) continue;
      ss.set(param, this.defaultArg(forward, dflt, symbols), false);
      params.splice(params.indexOf(param), 1);
    }
    if (params.length > 0)
      throw this.error(
        `Undefined parameters [${params.join(",")}] in call of macro ${fullname}`,
        node,
      );

    this.evalAll(body, sm, ss);
    this.at = node;
    this.removePreviousComments(out);
    this.importNamespaces(parent, body.attrs);
    append(out, body.children);
    this.depth -= 2;
    this.macroStack.pop();
    return true;
  }

  /**
   * @param {string | null} forward
   * @param {string | null} dflt
   * @param {Table} symbols the caller's scope
   */
  defaultArg(forward, dflt, symbols) {
    if (forward === null) return this.evalText(/** @type {string} */ (dflt), symbols);
    const v = symbols.lookup(forward);
    if (v !== NOT_FOUND) return v;
    if (dflt !== null) return this.evalText(dflt, symbols);
    throw this.error(`Undefined property to forward: ${forward}`);
  }

  /**
   * @param {XElement} parent
   * @param {XNode[]} out the children of `parent` that are done
   * @param {XElement} el
   * @param {Table} macros
   * @param {Table} symbols
   */
  processInclude(parent, out, el, macros, symbols) {
    const [spec, nsSpec, optional] = this.checkAttrs(el, ["filename"], ["ns", "optional"]);
    let nsMacros = macros;
    let nsSymbols = symbols;
    if (nsSpec) {
      const ns = pyStr(this.evalText(nsSpec, symbols));
      nsMacros = new NameSpace(null, new Map(), this.hooks);
      nsSymbols = new NameSpace(symbols, this.globals, this.hooks);
      macros.set(ns, /** @type {PyValue} */ (/** @type {unknown} */ (nsMacros)), false);
      symbols.set(ns, /** @type {PyValue} */ (/** @type {unknown} */ (nsSymbols)), false);
    }
    const isOptional = optional === null ? false : this.boolean(optional, optional);
    if (elementChildren(el).length > 0)
      this.warn("Child elements of a <xacro:include> tag are ignored");

    const filename = this.absPath(pyStr(this.evalText(/** @type {string} */ (spec), symbols)));
    let files = [filename];
    if (/[*[?]/.test(filename)) {
      const re = globToRegExp(filename);
      files = (this.fs.listFiles?.() ?? []).filter((f) => re.test(f)).sort();
      if (files.length === 0)
        this.warn(`Include tag's filename spec "${filename}" matched no files.`);
    }
    /** @type {XNode[]} */
    const included = [];
    for (const f of files) {
      const text = this.fs.readText(f);
      if (text === null) {
        if (isOptional) continue;
        throw this.error(`No such file or directory: ${f}`, el);
      }
      this.files.push(f);
      this.fileStack.push(f);
      this.enter(2);
      spend(text.length);
      let root;
      try {
        root = parseDocument(text, f);
      } catch (e) {
        if (e instanceof XmlSyntaxError) throw this.error(`XML parsing error: ${e.message}`, el);
        throw e;
      }
      this.evalAll(root, nsMacros, nsSymbols);
      append(included, root.children);
      this.importNamespaces(parent, root.attrs);
      this.depth -= 2;
      this.fileStack.pop();
      this.at = el;
    }
    this.removePreviousComments(out);
    append(out, included);
  }

  /**
   * Expands the document. Whatever goes wrong comes out as a XacroError:
   * also what an expression did not get to report itself, and the engine's
   * own "too deep" and "too big".
   * @param {string} entry
   */
  run(entry) {
    setWorkPool(LIMITS.document);
    try {
      return this.expand(entry);
    } catch (e) {
      const err = hostError(e);
      if (err instanceof PyError)
        throw this.error(err.pyType === "XacroError" ? err.detail : err.message);
      throw err;
    } finally {
      setWorkPool(Infinity);
    }
  }

  /** @param {string} entry */
  expand(entry) {
    const text = this.fs.readText(entry);
    if (text === null) throw new XacroError(`No such file or directory: ${entry}`, entry, 0);
    this.files.push(entry);
    this.fileStack.push(entry);
    spend(text.length);
    let root;
    try {
      root = parseDocument(text, entry);
    } catch (e) {
      if (e instanceof XmlSyntaxError)
        throw new XacroError(`XML parsing error: ${e.detail}`, e.file, e.line);
      throw e;
    }
    const macros = new Table(null, new Map(), this.hooks);
    const symbols = new Table(null, this.globals, this.hooks);
    const target = root.attrs["xacro:targetNamespace"];
    if (target) {
      delete root.attrs["xacro:targetNamespace"];
      root.attrs.xmlns = target;
    }
    this.evalAll(root, macros, symbols);
    /** @type {XacroResult} */
    const result = {
      root,
      messages: this.messages,
      files: this.files,
      args: Object.fromEntries(this.args),
      // A constant in an expression is a part of a step.
      steps: Math.ceil(LIMITS.document - workLeft()),
    };
    return result;
  }
}

/**
 * substitution_args._collect_args: the $(...) groups in a string.
 * @param {string} s
 * @param {(msg: string) => Error} fail
 */
function collectArgs(s, fail) {
  /** @type {string[]} */
  const args = [];
  let buf = "";
  let state = 0; // 0 out, 1 dollar, 2 left paren, 3 in
  for (const c of s) {
    if (c === "$") {
      if (state === 0) state = 1;
      else if (state !== 1)
        throw fail(`Dollar signs "$" cannot be inside of substitution args [${s}]`);
    } else if (c === "(") {
      if (state === 1) state = 2;
      else if (state !== 0) throw fail(`Invalid left parenthesis "(" in substitution args [${s}]`);
    } else if (c === ")") {
      if (state === 3) {
        args.push(buf);
        buf = "";
      }
      state = 0;
    } else if (state === 1) state = 0;
    else if (state === 2) state = 3;
    if (state === 3) buf += c;
  }
  return args;
}

/**
 * Expand a xacro document.
 * @param {string} entry path of the top-level file in `fs`
 * @param {XacroFs} fs
 * @param {XacroOptions} [opts]
 * @returns {XacroResult}
 * @throws {XacroError} with file:line and the macro/include trace
 */
export function expandXacro(entry, fs, opts = {}) {
  return new Processor(fs, opts).run(normalize(entry));
}

export { iterate };
