// A small XML document model for xacro processing. Unlike the vendored
// urdf-inspector reader (vendor/urdf-inspector/src/core/xml.js), which
// merges character data per element and drops comments, xacro needs the
// children in document order with text and comments kept as separate
// nodes: blocks, conditionals and macro bodies move mixed content around,
// and comments survive into the output. See docs/decisions.md.
//
// Takes for well-formed what expat does, the reader of the official xacro:
// a file that xacro refuses on a robot is refused here, with the same
// rules for names, prefixes and their declarations, comments, the XML
// declaration, character references and the five predefined entities.
// Line ends and white space in attribute values are normalised as XML
// says. The one thing expat reads and this does not is a DOCTYPE with an
// internal subset, which may declare entities of its own.
//
// A plain URDF is another matter: it goes to readers that check less (a
// comment with "--" inside, a prefix that nothing declares, a declaration
// behind a comment), and hand-written files rely on that. For those there
// is a lenient way of reading, which takes what this reader took before it
// followed expat. See loadModel in src/core/model.js.

import { LIMITS } from "./pyvalue.js";
import { NAME_CHAR_RANGES, NAME_START_RANGES } from "./xmlnames.js";

/**
 * @typedef {object} XText
 * @property {"text"} type
 * @property {string} value
 */
/**
 * CDATA sections stay separate: xacro does not evaluate them.
 * @typedef {object} XCData
 * @property {"cdata"} type
 * @property {string} value
 */
/**
 * @typedef {object} XComment
 * @property {"comment"} type
 * @property {string} value
 */
/**
 * A processing instruction, <?target data?>: xacro leaves it as it is.
 * @typedef {object} XPi
 * @property {"pi"} type
 * @property {string} target
 * @property {string} data
 */
/**
 * <!DOCTYPE name PUBLIC "publicId" "systemId">, before the document element.
 * @typedef {object} XDoctype
 * @property {"doctype"} type
 * @property {string} name
 * @property {string} publicId empty when there is none
 * @property {string} systemId empty when there is none
 */
/**
 * @typedef {object} XElement
 * @property {"element"} type
 * @property {string} name tag name including any prefix
 * @property {Record<string, string>} attrs in document order
 * @property {XNode[]} children
 * @property {string} file source file the element was read from
 * @property {number} line 1-based line of the start tag
 * @property {(XComment | XPi | XDoctype)[]} [prolog] what stands before the document element (root only)
 * @property {(XComment | XPi)[]} [epilog] what stands after it (root only)
 */
/** @typedef {XElement | XText | XCData | XComment | XPi} XNode */

export class XmlSyntaxError extends Error {
  /**
   * @param {string} message
   * @param {string} file
   * @param {number} line
   * @param {number} col
   */
  constructor(message, file, line, col) {
    super(`${file}:${line}:${col}: ${message}`);
    this.file = file;
    this.line = line;
    this.col = col;
    this.detail = message;
  }
}

/**
 * One byte for each code point of the basic plane: 1 where it is in one of
 * the ranges.
 * @param {string} ranges
 */
function table(ranges) {
  const map = new Uint8Array(0x10000);
  for (const r of ranges.split(",")) {
    const [a, b = a] = r.split("-");
    map.fill(1, parseInt(a, 16), parseInt(b, 16) + 1);
  }
  return map;
}
const NAME_START = table(NAME_START_RANGES);
const NAME_CHAR = table(NAME_CHAR_RANGES);
// The lenient way: any letter beyond ASCII, and a colon wherever it stands.
const LENIENT_START = /[A-Za-z_:\u00c0-\uffff]/;
const LENIENT_CHAR = /[A-Za-z0-9_:.\-\u00b7\u00c0-\uffff]/;

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";

const ENTITIES = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);

// What XML does not allow in a document: most control characters, the two
// code points that are no character, and half of a surrogate pair. expat,
// which the official xacro reads with, refuses each of them, written out
// ("not well-formed") or as a reference ("reference to invalid character
// number"). Kept, one would make the result a file that no XML reader takes.
const NOT_XML = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|\p{Cs}/u;

/** A character as U+0001. @param {string} ch */
const codeOf = (ch) =>
  `U+${/** @type {number} */ (ch.codePointAt(0)).toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * Sets an attribute. A plain assignment would lose the one name that
 * JavaScript keeps for itself, "__proto__", which XML is free to use.
 * @param {Record<string, string>} attrs
 * @param {string} name
 * @param {string} value
 */
export function setAttr(attrs, name, value) {
  Object.defineProperty(attrs, name, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * Parse a document and return its root element.
 * @param {string} input
 * @param {string} [file] name used in error messages and stored on elements
 * @param {{ lenient?: boolean }} [opts] lenient: take what a reader that
 *   checks less takes (see the top of this file); processing instructions
 *   and the DOCTYPE are then left out, as they were
 * @returns {XElement}
 */
export function parseDocument(input, file = "<string>", opts = {}) {
  const lenient = opts.lenient === true;
  const src = input.replace(/\r\n?/g, "\n");
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  let lineStart = 0;
  const n = src.length;

  /** @param {string} msg @returns {never} */
  const fail = (msg) => {
    throw new XmlSyntaxError(msg, file, line, i - lineStart + 1);
  };
  /** @param {number} to */
  const advance = (to) => {
    for (; i < to; i++)
      if (src.charCodeAt(i) === 10) {
        line++;
        lineStart = i + 1;
      }
  };
  const bad = NOT_XML.exec(src);
  if (bad) {
    advance(bad.index);
    fail(`a character that XML does not allow (${codeOf(bad[0])})`);
  }
  /** @param {string} s */
  const at = (s) => src.startsWith(s, i);
  /** @param {string} end @param {string} what */
  const until = (end, what) => {
    const j = src.indexOf(end, i);
    if (j < 0) fail(`unterminated ${what}`);
    const body = src.slice(i, j);
    advance(j + end.length);
    return body;
  };
  // White space is a space, a tab or a line end: no other character that
  // looks like one parts a name from the next.
  /** @param {number} k */
  const isSpace = (k) => {
    const c = src.charCodeAt(k);
    return c === 32 || c === 10 || c === 9 || (lenient && k < n && /\s/.test(src[k]));
  };
  /** Skips white space; true when there was some. */
  const skipSpace = () => {
    const from = i;
    while (i < n && isSpace(i)) advance(i + 1);
    return i > from;
  };
  /** A name without a colon. @param {string} what */
  const readPart = (what) => {
    if (NAME_START[src.charCodeAt(i)] !== 1) fail(`expected ${what}`);
    const s = i++;
    while (NAME_CHAR[src.charCodeAt(i)] === 1) i++;
    return src.slice(s, i);
  };
  /**
   * The name of an element or of an attribute. A colon parts a prefix
   * from the rest: there is one at most, with a name on each side of it.
   */
  const readName = () => {
    const s = i;
    if (lenient) {
      if (i >= n || !LENIENT_START.test(src[i])) fail("expected a name");
      while (i < n && LENIENT_CHAR.test(src[i])) i++;
      return src.slice(s, i);
    }
    readPart("a name");
    if (src[i] === ":") {
      i++;
      readPart("a name after the ':'");
      if (src[i] === ":") fail("a second ':' in a name");
    }
    return src.slice(s, i);
  };
  /** @param {string} raw */
  const decode = (raw) =>
    raw.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);|&/g, (m, ent) => {
      if (ent === undefined) fail("bare '&' (write &amp;)");
      if (ent[0] === "#") {
        const code = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
        if (!Number.isFinite(code) || code > 0x10ffff) fail(`bad character reference ${m}`);
        const ch = String.fromCodePoint(code);
        if (NOT_XML.test(ch))
          fail(`bad character reference ${m}: XML does not allow that character`);
        return ch;
      }
      const v = ENTITIES.get(ent);
      if (v === undefined) fail(`unknown entity ${m}`);
      return /** @type {string} */ (v);
    });

  /** A comment, from its "<!--" on. Two hyphens end it, and so none stand inside it. */
  const readComment = () => {
    advance(i + 4);
    if (lenient) return until("-->", "comment");
    const end = src.indexOf("--", i);
    if (end < 0) fail("unterminated comment");
    const body = src.slice(i, end);
    advance(end);
    if (src[end + 2] !== ">") fail("'--' inside a comment");
    advance(end + 3);
    return body;
  };

  /** A processing instruction, from its "<?" on, or null where it is left out. @returns {XPi | null} */
  const readPi = () => {
    advance(i + 2);
    if (lenient) {
      until("?>", "processing instruction");
      return null;
    }
    const target = readPart("the target of a processing instruction");
    // The three letters belong to the XML declaration, however they are written.
    if (target.toLowerCase() === "xml")
      fail(
        target === "xml"
          ? "an XML declaration that is not at the start of the file"
          : `<?${target} is not allowed: the name belongs to the XML declaration`,
      );
    let data = "";
    if (at("?>")) advance(i + 2);
    else {
      if (!skipSpace()) fail(`expected white space or '?>' after <?${target}`);
      data = until("?>", "processing instruction");
    }
    return { type: "pi", target, data };
  };

  /**
   * The XML declaration, from its "<?xml" on, as expat checks one: a
   * version, then an encoding or none, then standalone or none, each a
   * name, "=" and a quoted value of letters, digits, ".", "-" and "_".
   * The version is "1." and digits, as XML writes it and as the newer
   * releases of expat check it (2.8.5 and 2.9.0 refuse another, 2.6.0 to
   * 2.8.1 took any value).
   * What it says changes nothing: the text is read already, and xacro,
   * which is handed its files as text as well, does not look at it either.
   */
  const readDeclaration = () => {
    advance(i + 5);
    const body = until("?>", "XML declaration");
    const wrong = "XML declaration not well-formed";
    let p = 0;
    const space = () => body[p] === " " || body[p] === "\n" || body[p] === "\t";
    /** One name="value", or null where the declaration ends. @returns {[string, string] | null} */
    const pseudo = () => {
      if (p === body.length) return null;
      if (!space()) fail(wrong);
      while (space()) p++;
      if (p === body.length) return null;
      const m =
        /^([\x21-\x3c\x3e-\x7f]+)[ \n\t]*=[ \n\t]*(?:"([A-Za-z0-9._-]*)"|'([A-Za-z0-9._-]*)')/.exec(
          body.slice(p),
        );
      if (!m) return fail(wrong);
      p += m[0].length;
      return [m[1], m[2] ?? m[3]];
    };
    let a = pseudo();
    if (a === null || a[0] !== "version" || !/^1\.[0-9]+$/.test(a[1])) fail(wrong);
    a = pseudo();
    if (a !== null && a[0] === "encoding") {
      if (!/^[A-Za-z]/.test(a[1])) fail(wrong);
      a = pseudo();
    }
    if (a !== null) {
      if (a[0] !== "standalone" || (a[1] !== "yes" && a[1] !== "no")) fail(wrong);
      while (space()) p++;
      if (p !== body.length) fail(wrong);
    }
  };

  /** A DOCTYPE, from its "<!DOCTYPE" on, or null where it is left out. @returns {XDoctype | null} */
  const readDoctype = () => {
    if (lenient) {
      const gt = src.indexOf(">", i);
      const br = src.indexOf("[", i);
      if (br >= 0 && (gt < 0 || br < gt)) fail("DOCTYPE with an internal subset is not supported");
      until(">", "DOCTYPE");
      return null;
    }
    advance(i + 9);
    if (!skipSpace()) fail("expected white space after <!DOCTYPE");
    // A prefix is read and dropped, as the reader of the official xacro hands the name on.
    const name = readName().replace(/^.*:/, "");
    /** @param {string} what */
    const literal = (what) => {
      const q = src[i];
      if (q !== '"' && q !== "'") fail(`expected the ${what} of the DOCTYPE, in quotes`);
      const end = src.indexOf(q, i + 1);
      if (end < 0) fail(`unterminated ${what} of the DOCTYPE`);
      const value = src.slice(i + 1, end);
      advance(end + 1);
      return value;
    };
    let publicId = "";
    let systemId = "";
    if (skipSpace() && (at("SYSTEM") || at("PUBLIC"))) {
      const isPublic = at("PUBLIC");
      advance(i + 6);
      if (isPublic) {
        if (!skipSpace()) fail("expected white space after PUBLIC");
        const raw = literal("public identifier");
        if (/[^-'()+,./:=?;!*#@$_% \na-zA-Z0-9]/.test(raw))
          fail("a character that a public identifier does not allow");
        // As a reader hands it on: one space for each run of white space, and none at the ends.
        publicId = raw.replace(/[ \n]+/g, " ").replace(/^ | $/g, "");
      }
      if (!skipSpace())
        fail(`expected white space after ${isPublic ? "the public identifier" : "SYSTEM"}`);
      systemId = literal("system identifier");
      skipSpace();
    }
    if (src[i] === "[") fail("DOCTYPE with an internal subset is not supported");
    if (src[i] !== ">") fail("expected '>' at the end of the DOCTYPE");
    advance(i + 1);
    return { type: "doctype", name, publicId, systemId };
  };

  // The prefixes that are bound where the reader stands, each with the
  // namespaces it has stood for, the innermost last. "xml" always is.
  /** @type {Map<string, string[]>} */
  const bindings = new Map([["xml", [XML_NAMESPACE]]]);

  /**
   * Takes in the namespaces an element declares, and holds its name and
   * the names of its attributes against what is bound, as a reader that
   * knows namespaces does. Gives the prefixes the element has bound.
   * @param {XElement} el
   * @param {(msg: string) => never} failAt
   */
  const bind = (el, failAt) => {
    /** @type {string[]} */
    const declared = [];
    const names = Object.keys(el.attrs);
    for (const key of names) {
      if (key !== "xmlns" && !key.startsWith("xmlns:")) continue;
      const prefix = key === "xmlns" ? null : key.slice(6);
      const uri = el.attrs[key];
      if (prefix !== null && uri === "")
        failAt(`xmlns:${prefix}="" takes the prefix away, which XML 1.0 does not allow`);
      if (prefix === "xmlns") failAt("the prefix xmlns cannot be declared");
      if ((prefix === "xml") !== (uri === XML_NAMESPACE))
        failAt(
          prefix === "xml"
            ? "the prefix xml cannot stand for another namespace than its own"
            : `the namespace ${XML_NAMESPACE} belongs to the prefix xml`,
        );
      if (uri === XMLNS_NAMESPACE)
        failAt(`the namespace ${XMLNS_NAMESPACE} cannot be bound to a prefix`);
      // The reader of the official xacro parts a namespace from a name with a space.
      if (uri.includes(" ")) failAt(`a space in the namespace of ${key} (syntax error)`);
      if (prefix === null) continue;
      let stack = bindings.get(prefix);
      if (stack === undefined) bindings.set(prefix, (stack = []));
      stack.push(uri);
      declared.push(prefix);
    }
    /** @param {string} prefix */
    const namespaceOf = (prefix) => {
      const stack = bindings.get(prefix);
      if (stack === undefined || stack.length === 0)
        failAt(
          `unbound prefix: no xmlns:${prefix}="..." declares the prefix ${prefix}` +
            (prefix === "xacro"
              ? ' (a xacro file has xmlns:xacro="http://www.ros.org/wiki/xacro" on its root element)'
              : ""),
        );
      return /** @type {string[]} */ (stack)[/** @type {string[]} */ (stack).length - 1];
    };
    const colon = el.name.indexOf(":");
    if (colon > 0) namespaceOf(el.name.slice(0, colon));
    /** @type {Set<string>} */
    const seen = new Set();
    for (const key of names) {
      const c = key.indexOf(":");
      if (c < 0 || key.startsWith("xmlns:")) continue;
      const expanded = `${namespaceOf(key.slice(0, c))} ${key.slice(c + 1)}`;
      if (seen.has(expanded))
        failAt(
          `duplicate attribute ${key} on <${el.name}>: another prefix of the same namespace has it`,
        );
      seen.add(expanded);
    }
    return declared;
  };

  let depth = 0;
  /** @returns {XElement} */
  const readElement = () => {
    const elLine = line;
    const elCol = i - lineStart + 1;
    // What is read here is walked by functions that call themselves.
    if (++depth > LIMITS.elements)
      fail(`elements are nested more than ${LIMITS.elements} levels deep`);
    advance(i + 1);
    const name = readName();
    /** @type {Record<string, string>} */
    const attrs = {};
    /** @type {XElement} */
    const el = { type: "element", name, attrs, children: [], file, line: elLine };
    let empty = false;
    for (;;) {
      const spaced = skipSpace();
      if (at("/>")) {
        advance(i + 2);
        empty = true;
        break;
      }
      if (at(">")) {
        advance(i + 1);
        break;
      }
      if (!spaced) fail(`expected whitespace, '>' or '/>' in <${name}>`);
      const key = readName();
      skipSpace();
      if (src[i] !== "=") fail(`attribute ${key} has no value`);
      advance(i + 1);
      skipSpace();
      const q = src[i];
      if (q !== '"' && q !== "'") fail(`attribute ${key} value must be quoted`);
      const end = src.indexOf(q, i + 1);
      if (end < 0) fail(`unterminated value of attribute ${key}`);
      const raw = src.slice(i + 1, end);
      if (raw.includes("<")) fail(`'<' inside the value of attribute ${key}`);
      if (Object.hasOwn(attrs, key)) fail(`duplicate attribute ${key} on <${name}>`);
      setAttr(attrs, key, decode(raw.replace(/[\t\n]/g, " ")));
      advance(end + 1);
    }
    const declared = lenient
      ? []
      : bind(el, (msg) => {
          throw new XmlSyntaxError(msg, file, elLine, elCol);
        });
    if (!empty) readContent(el);
    for (const prefix of declared) /** @type {string[]} */ (bindings.get(prefix)).pop();
    depth--;
    return el;
  };
  /** What stands between the two tags of an element. @param {XElement} el */
  const readContent = (el) => {
    const kids = el.children;
    /** @param {string} t */
    const pushText = (t) => {
      const last = kids[kids.length - 1];
      if (last && last.type === "text") last.value += t;
      else kids.push({ type: "text", value: t });
    };
    for (;;) {
      if (i >= n) fail(`<${el.name}> (line ${el.line}) is not closed`);
      if (at("</")) {
        advance(i + 2);
        const close = readName();
        if (close !== el.name) fail(`</${close}> does not match <${el.name}> from line ${el.line}`);
        skipSpace();
        if (src[i] !== ">") fail(`expected '>' after </${close}`);
        advance(i + 1);
        return;
      }
      if (at("<!--")) kids.push({ type: "comment", value: readComment() });
      else if (at("<![CDATA[")) {
        advance(i + 9);
        const value = until("]]>", "CDATA section");
        // An empty one leaves nothing behind, in expat and so in xacro.
        if (value !== "") kids.push({ type: "cdata", value });
      } else if (at("<?")) {
        const pi = readPi();
        if (pi) kids.push(pi);
      } else if (src[i] === "<") kids.push(readElement());
      else {
        let end = src.indexOf("<", i);
        if (end < 0) end = n;
        const raw = src.slice(i, end);
        const stray = lenient ? -1 : raw.indexOf("]]>");
        if (stray >= 0) {
          advance(i + stray);
          fail("']]>' in text (write ]]&gt;)");
        }
        advance(end);
        pushText(decode(raw));
      }
    }
  };

  // The declaration is one only at the very start, with white space or its end behind the name.
  if (!lenient && at("<?xml") && (isSpace(i + 5) || src.startsWith("?>", i + 5))) readDeclaration();
  /** @type {(XComment | XPi | XDoctype)[]} */
  const prolog = [];
  let doctype = false;
  for (;;) {
    skipSpace();
    if (at("<!--")) prolog.push({ type: "comment", value: readComment() });
    else if (at("<?")) {
      const pi = readPi();
      if (pi) prolog.push(pi);
    } else if (at("<!DOCTYPE")) {
      if (doctype && !lenient) fail("a second DOCTYPE");
      doctype = true;
      const node = readDoctype();
      if (node) prolog.push(node);
    } else break;
  }
  if (i >= n || src[i] !== "<") fail("no root element");
  const root = readElement();
  if (prolog.length > 0) root.prolog = prolog;
  /** @type {(XComment | XPi)[]} */
  const epilog = [];
  for (;;) {
    skipSpace();
    // The lenient way leaves out what stands after the root, as it did.
    if (at("<!--")) {
      const value = readComment();
      if (!lenient) epilog.push({ type: "comment", value });
    } else if (at("<?")) {
      const pi = readPi();
      if (pi) epilog.push(pi);
    } else break;
  }
  if (i < n) fail("content after the root element");
  if (epilog.length > 0) root.epilog = epilog;
  return root;
}

/**
 * Deep copy of a node (macro bodies and blocks are cloned before use).
 * @template {XNode} T
 * @param {T} node
 * @returns {T}
 */
export function cloneNode(node) {
  if (node.type !== "element") return /** @type {T} */ ({ ...node });
  return /** @type {T} */ ({
    ...node,
    attrs: { ...node.attrs },
    children: node.children.map((c) => cloneNode(c)),
  });
}

/**
 * How many nodes a copy of this one takes.
 * @param {XNode} node
 * @returns {number}
 */
export function nodeCount(node) {
  if (node.type !== "element") return 1;
  let n = 1 + Object.keys(node.attrs).length;
  for (const c of node.children) n += nodeCount(c);
  return n;
}

/**
 * Element children only.
 * @param {XElement} el
 * @returns {XElement[]}
 */
export const elementChildren = (el) =>
  /** @type {XElement[]} */ (el.children.filter((c) => c.type === "element"));
