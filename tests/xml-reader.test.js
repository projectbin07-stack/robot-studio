// The document reader and writer: what is XML to expat, the reader of the
// official xacro, and what a message says where a file is none.
// tests/doc-golden.test.js holds the reader against the official xacro on
// 1,875 documents; here are the messages, the positions and the tree.

import { test } from "node:test";
import assert from "node:assert/strict";
import { memFs } from "./helpers.js";
import {
  expandXacro,
  parseDocument,
  serializeXml,
  XmlSyntaxError,
} from "../src/core/xacro/index.js";

const XACRO = 'xmlns:xacro="http://www.ros.org/wiki/xacro"';

/** @param {string} src @param {RegExp} re */
const refused = (src, re) =>
  assert.throws(
    () => parseDocument(src, "f.xml"),
    (/** @type {unknown} */ e) => {
      assert.ok(e instanceof XmlSyntaxError, `${JSON.stringify(src)}: ${String(e)}`);
      assert.match(e.detail, re, JSON.stringify(src));
      return true;
    },
  );

/** The text that expanding a document writes. @param {string} src */
const written = (src) => serializeXml(expandXacro("/a.xacro", memFs({ "/a.xacro": src })).root);

test("names: one colon at most, and the characters that XML 1.0 gives a name", () => {
  for (const name of [
    "a",
    "_a",
    "a-b.c_d",
    "a1",
    "gr\u00f6\u00dfe",
    "\u540d\u524d",
    "a\u00b7", // a middle dot goes on with a name
    "x\u0661", // and so does a digit of another script
    "\u3007", // the ideographic zero starts one
    "\u2126", // the ohm sign, a letter of its own to XML
    "\u212e", // the estimated sign, which XML lists and Unicode calls a symbol
  ])
    assert.equal(parseDocument(`<${name} ${name}="1"/>`).name, name);
  for (const src of [
    "<1a/>",
    "<-a/>",
    "<.a/>",
    "<\u00b7a/>",
    "<\u0661/>",
    "<\u00d7/>", // the multiplication sign, in the middle of the Latin letters
    "<\u2118/>", // a letter to Python, none to XML 1.0
    "<\u{10000}/>", // nothing beyond the basic plane
    "<:a/>",
  ])
    refused(src, /expected a name/);
  for (const src of ["<a\u00d7/>", "<a\u{1f600}/>", "<a\u200b/>", '<a b\u00f7="1"/>'])
    refused(src, /expected whitespace, '>' or '\/>' in <a>|has no value/);
  refused("<a:/>", /expected a name after the ':'/);
  refused('<a b:="1"/>', /expected a name after the ':'/);
  refused('<a:b:c xmlns:a="urn:a"/>', /a second ':' in a name/);
  refused('<v a:b:c="1" xmlns:a="urn:a"/>', /a second ':' in a name/);
  // White space is a space, a tab or a line end: a no-break space parts nothing.
  refused('<a\u00a0b="1"/>', /expected whitespace, '>' or '\/>' in <a>/);
  refused('<a b="1"\u00a0c="2"/>', /expected whitespace, '>' or '\/>' in <a>/);
  refused("<a></a x>", /expected '>' after <\/a/);
  assert.deepEqual(parseDocument("<a\tb\n=\n'1'\n/>").attrs, { b: "1" });
});

test("namespaces: a prefix is declared where it is used, as expat demands", () => {
  // The one a xacro file trips over: the declaration left out.
  assert.throws(
    () => parseDocument('<robot>\n  <xacro:property name="p" value="1"/>\n</robot>', "f.xml"),
    (/** @type {unknown} */ e) =>
      e instanceof XmlSyntaxError &&
      e.line === 2 &&
      e.col === 3 &&
      e.detail ===
        'unbound prefix: no xmlns:xacro="..." declares the prefix xacro (a xacro file has xmlns:xacro="http://www.ros.org/wiki/xacro" on its root element)',
  );
  refused("<a><foo:b/></a>", /^unbound prefix: no xmlns:foo="\.\.\." declares the prefix foo$/);
  refused('<a><b foo:c="1"/></a>', /^unbound prefix: .* the prefix foo$/);
  // A declaration holds for the element and for what is inside it, and no further.
  refused('<a><b xmlns:foo="urn:f"><foo:c/></b><foo:d/></a>', /unbound prefix/);
  refused('<a:v xmlns:a="x"></b:v>', /<\/b:v> does not match <a:v>/);
  const el = parseDocument(
    '<a><b xmlns:foo="urn:f" foo:k="1"><foo:c/><d xmlns:foo="urn:g"><foo:e/></d><foo:f/></b></a>',
  );
  assert.equal(el.children.length, 1);
  // An attribute is one by its namespace and its name, whatever the prefix.
  refused(
    '<a xmlns:q="urn:q" xmlns:r="urn:q" q:k="1" r:k="2"/>',
    /duplicate attribute r:k on <a>: another prefix of the same namespace has it/,
  );
  assert.deepEqual(
    Object.keys(parseDocument('<a xmlns:q="urn:q" xmlns:r="urn:r" q:k="1" r:k="2" k="3"/>').attrs),
    ["xmlns:q", "xmlns:r", "q:k", "r:k", "k"],
  );
  // What the two reserved prefixes and their namespaces allow.
  refused('<a xmlns:b=""/>', /xmlns:b="" takes the prefix away, which XML 1\.0 does not allow/);
  refused('<a xmlns:xmlns="urn:x"/>', /the prefix xmlns cannot be declared/);
  refused('<a xmlns:xml="urn:x"/>', /the prefix xml cannot stand for another namespace/);
  refused(
    '<a xmlns:q="http://www.w3.org/XML/1998/namespace"/>',
    /the namespace http:\/\/www\.w3\.org\/XML\/1998\/namespace belongs to the prefix xml/,
  );
  refused('<a xmlns="http://www.w3.org/XML/1998/namespace"/>', /belongs to the prefix xml/);
  refused(
    '<a xmlns:q="http://www.w3.org/2000/xmlns/"/>',
    /the namespace http:\/\/www\.w3\.org\/2000\/xmlns\/ cannot be bound to a prefix/,
  );
  // expat parts a namespace from a name with a space, and so takes none inside one.
  refused('<a xmlns:b="urn b"/>', /a space in the namespace of xmlns:b \(syntax error\)/);
  refused('<a xmlns="urn b"/>', /a space in the namespace of xmlns/);
  refused('<a xmlns:b="urn\tb"/>', /a space in the namespace of xmlns:b/);
  refused('<a xmlns:b="urn&#32;b"/>', /a space in the namespace of xmlns:b/);
  for (const ok of [
    '<a xml:lang="en" xml:space="preserve"/>',
    '<a xmlns:xml="http://www.w3.org/XML/1998/namespace" xml:lang="en"/>',
    '<a xmlns=""/>',
    // A tab that a reference gives stays one: a tab written out is a space by then.
    '<a xmlns:b="urn&#9;b" b:c="1"/>',
    '<a xmlns:XML="x" XML:b="1"/>',
    '<a b:c="1" xmlns:b="x"/>',
  ])
    assert.equal(parseDocument(ok).name, "a");
});

test("the XML declaration: at the very start, and in the form expat takes", () => {
  for (const ok of [
    '<?xml version="1.0"?>',
    "<?xml version='1.0' ?>",
    '<?xml\n version = "1.0"\n?>',
    // The version is "1." and digits; which one changes nothing.
    '<?xml version="1.1"?>',
    '<?xml version="1.10"?>',
    '<?xml version="1.00"?>',
    '<?xml version="1.0" encoding="UTF-8"?>',
    // What it names changes nothing: the text is read already, as xacro is handed it.
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<?xml version="1.0" encoding="nonsense"?>',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<?xml version="1.0" standalone="no" ?>',
    '\ufeff<?xml version="1.0"?>',
  ])
    assert.equal(parseDocument(`${ok}<a/>`).name, "a", ok);
  for (const bad of [
    "<?xml?>",
    "<?xml ?>",
    '<?xml encoding="UTF-8"?>',
    '<?xml version="1.0"encoding="UTF-8"?>',
    '<?xml version="1.0" encoding="8bit"?>',
    '<?xml version="1.0" encoding=""?>',
    '<?xml version="1.0" standalone="maybe"?>',
    '<?xml version="1.0" standalone="yes" encoding="UTF-8"?>',
    '<?xml version="1.0" standalone="yes" x?>',
    '<?xml version="1.0" foo="bar"?>',
    '<?xml version="1 0"?>',
    "<?xml version=1.0?>",
    '<?xml VERSION="1.0"?>',
    // Another version is no declaration, as XML says and as the newer releases of expat check.
    '<?xml version="2.0"?>',
    '<?xml version=""?>',
    '<?xml version="1"?>',
    '<?xml version="1."?>',
    '<?xml version="1.0a"?>',
    '<?xml version="1.0.0"?>',
    '<?xml version="01.0"?>',
    '<?xml version="10"?>',
    '<?xml version="a_b-c.d"?>',
    '<?xml version="1.\u0663"?>',
    '<?xml version="2.0" encoding="UTF-8"?>',
  ])
    refused(`${bad}<a/>`, /^XML declaration not well-formed$/);
  refused('<?xml version="1.0"<a/>', /unterminated XML declaration/);
  for (const late of [' <?xml version="1.0"?><a/>', '\n<?xml version="1.0"?><a/>'])
    refused(late, /an XML declaration that is not at the start of the file/);
  refused('<!-- c --><?xml version="1.0"?><a/>', /not at the start of the file/);
  refused('<a/><?xml version="1.0"?>', /not at the start of the file/);
  refused('<a><?xml version="1.0"?></a>', /not at the start of the file/);
  refused(
    '<?XML version="1.0"?><a/>',
    /<\?XML is not allowed: the name belongs to the XML declaration/,
  );
  refused("<a><?xMl?></a>", /<\?xMl is not allowed/);
});

test("processing instructions are kept where they stand, and written as minidom writes them", () => {
  const el = parseDocument("<?a b?><r><?p  q  r ?><?s?>t<?xml-model href='x'?></r><?end?>");
  assert.deepEqual(el.prolog, [{ type: "pi", target: "a", data: "b" }]);
  assert.deepEqual(el.children, [
    { type: "pi", target: "p", data: "q  r " },
    { type: "pi", target: "s", data: "" },
    { type: "text", value: "t" },
    { type: "pi", target: "xml-model", data: "href='x'" },
  ]);
  assert.deepEqual(el.epilog, [{ type: "pi", target: "end", data: "" }]);
  // xacro does not look inside one: an expression in it stays as it is.
  assert.equal(
    written(
      `<?a b?><robot ${XACRO}><xacro:property name="n" value="2"/><v><?p \${n} $(arg q)?></v><?s?></robot><?end?>`,
    ),
    '<?xml version="1.0" ?>\n<?a b?>\n<robot>\n  <v>\n    <?p ${n} $(arg q)?>\n  </v>\n  <?s ?>\n</robot>\n<?end ?>\n',
  );
  // One travels with the block or the macro body that holds it.
  assert.match(
    written(
      `<robot ${XACRO}><xacro:macro name="m" params="*blk"><w><?in macro?><xacro:insert_block name="blk"/></w></xacro:macro><xacro:m><c><?in block?></c></xacro:m></robot>`,
    ),
    /<w>\n {4}<\?in macro\?>\n {4}<c>\n {6}<\?in block\?>\n {4}<\/c>\n {2}<\/w>/,
  );
  refused("<a><? b?></a>", /expected the target of a processing instruction/);
  refused("<a><??></a>", /expected the target of a processing instruction/);
  refused("<a><?b:c d?></a>", /expected white space or '\?>' after <\?b/);
  refused("<a><?b c</a>", /unterminated processing instruction/);
});

test("the DOCTYPE is kept and written as minidom writes it; an internal subset is refused", () => {
  /** @type {[string, object, string][]} */
  const forms = [
    [
      "<!DOCTYPE robot>",
      { type: "doctype", name: "robot", publicId: "", systemId: "" },
      "<!DOCTYPE robot>\n",
    ],
    [
      '<!DOCTYPE\nrobot\nSYSTEM "a.dtd" >',
      { type: "doctype", name: "robot", publicId: "", systemId: "a.dtd" },
      "<!DOCTYPE robot\n  SYSTEM 'a.dtd'>\n",
    ],
    [
      "<!DOCTYPE robot PUBLIC '  -//a//b \n c  ' 'd.dtd'>",
      { type: "doctype", name: "robot", publicId: "-//a//b c", systemId: "d.dtd" },
      "<!DOCTYPE robot\n  PUBLIC '-//a//b c'\n  'd.dtd'>\n",
    ],
    [
      '<!DOCTYPE robot PUBLIC "" "s">',
      { type: "doctype", name: "robot", publicId: "", systemId: "s" },
      "<!DOCTYPE robot\n  SYSTEM 's'>\n",
    ],
    // The reader of the official xacro hands the name on without its prefix.
    [
      "<!DOCTYPE a:b>",
      { type: "doctype", name: "b", publicId: "", systemId: "" },
      "<!DOCTYPE b>\n",
    ],
  ];
  for (const [src, node, text] of forms) {
    const el = parseDocument(`<!-- c -->${src}<?p?><robot/>`);
    assert.deepEqual(el.prolog, [
      { type: "comment", value: " c " },
      node,
      { type: "pi", target: "p", data: "" },
    ]);
    assert.equal(serializeXml(el), `<?xml version="1.0" ?>\n<!-- c -->\n${text}<?p ?>\n<robot/>\n`);
  }
  refused("<!DOCTYPE robot [<!ENTITY x 'y'>]><robot/>", /DOCTYPE with an internal subset/);
  refused('<!DOCTYPE robot SYSTEM "a" []><robot/>', /DOCTYPE with an internal subset/);
  refused("<!DOCTYPErobot><robot/>", /expected white space after <!DOCTYPE/);
  refused("<!DOCTYPE ><robot/>", /expected a name/);
  refused("<!DOCTYPE robot foo><robot/>", /expected '>' at the end of the DOCTYPE/);
  refused("<!DOCTYPE robot SYSTEM a.dtd><robot/>", /expected the system identifier/);
  refused('<!DOCTYPE robot SYSTEM"a.dtd"><robot/>', /expected white space after SYSTEM/);
  refused('<!DOCTYPE robot SYSTEM "a.dtd><robot/>', /unterminated system identifier/);
  refused('<!DOCTYPE robot PUBLIC"p" "s"><robot/>', /expected white space after PUBLIC/);
  refused('<!DOCTYPE robot PUBLIC "p"><robot/>', /expected white space after the public/);
  refused('<!DOCTYPE robot PUBLIC "p""s"><robot/>', /expected white space after the public/);
  refused('<!DOCTYPE robot PUBLIC "a{b" "s"><robot/>', /a public identifier does not allow/);
  refused('<!DOCTYPE robot PUBLIC "p" "s" "t"><robot/>', /expected '>' at the end/);
  refused("<!DOCTYPE robot><!DOCTYPE robot><robot/>", /a second DOCTYPE/);
  refused("<robot/><!DOCTYPE robot>", /content after the root element/);
  refused("<robot><!DOCTYPE robot></robot>", /expected a name/);
  refused("<!doctype robot><robot/>", /expected a name/);
  // An entity that a DTD would declare is unknown here, with or without a DOCTYPE.
  refused('<!DOCTYPE robot SYSTEM "a.dtd"><robot>&foo;</robot>', /unknown entity &foo;/);
});

test("comments, CDATA sections and what stands after the root", () => {
  refused("<a><!-- a -- b --></a>", /'--' inside a comment/);
  refused("<a><!-- a ---></a>", /'--' inside a comment/);
  refused("<!-- a -- b --><a/>", /'--' inside a comment/);
  refused("<a/><!-- a -- b -->", /'--' inside a comment/);
  refused("<a><!--></a>", /unterminated comment|'--' inside a comment/);
  assert.deepEqual(parseDocument("<a><!----><!-- - --><!--a-b--></a>").children, [
    { type: "comment", value: "" },
    { type: "comment", value: " - " },
    { type: "comment", value: "a-b" },
  ]);
  // The end of a CDATA section may not stand in text.
  refused("<a>]]></a>", /'\]\]>' in text \(write \]\]&gt;\)/);
  assert.throws(
    () => parseDocument("<a>\n  x ]]> y</a>", "f.xml"),
    (/** @type {unknown} */ e) => e instanceof XmlSyntaxError && e.line === 2 && e.col === 5,
  );
  assert.deepEqual(parseDocument("<a>]]&gt;]] ]> <![CDATA[]]]]><![CDATA[>]]></a>").children, [
    { type: "text", value: "]]>]] ]> " },
    { type: "cdata", value: "]]" },
    { type: "cdata", value: ">" },
  ]);
  // An empty section leaves nothing, and the text on its two sides is one text.
  assert.deepEqual(parseDocument("<a>x<![CDATA[]]>y</a>").children, [
    { type: "text", value: "xy" },
  ]);
  assert.deepEqual(parseDocument("<a><![CDATA[]]></a>").children, []);
  refused("<a/><![CDATA[x]]>", /content after the root element/);
  refused("<a/>x", /content after the root element/);
  refused("<a/><b/>", /content after the root element/);
  const el = parseDocument("<a/>\n<!-- one -->\n<?two?> <!-- three -->\n");
  assert.deepEqual(el.epilog, [
    { type: "comment", value: " one " },
    { type: "pi", target: "two", data: "" },
    { type: "comment", value: " three " },
  ]);
  assert.equal(
    serializeXml(el),
    '<?xml version="1.0" ?>\n<a/>\n<!-- one -->\n<?two ?>\n<!-- three -->\n',
  );
  assert.equal(parseDocument("<a/>").epilog, undefined);
  assert.equal(parseDocument("<a/>").prolog, undefined);
});

test("the lenient way reads what this reader took before it followed expat", () => {
  /** @param {string} src */
  const lenient = (src) => parseDocument(src, "f.xml", { lenient: true });
  // Each of these is refused by default.
  for (const src of [
    "<a><!-- a -- b --></a>",
    "<a><b:c/></a>",
    '<a b:c="1"/>',
    '<!-- c --><?xml version="1.0"?><a/>',
    "<?xml?><a/>",
    "<a>]]></a>",
    "<a:b:c/>",
    "<a><?1 x?></a>",
    "<!DOCTYPE a b c><a/>",
    "<!DOCTYPE a><!DOCTYPE a><a/>",
    '<a xmlns:b=""/>',
    '<a\u00a0b="1"/>',
    "<a\u00d7/>",
  ]) {
    assert.throws(() => parseDocument(src), XmlSyntaxError, src);
    assert.equal(lenient(src).type, "element", src);
  }
  assert.deepEqual(lenient("<a><!-- a -- b --->x]]>y<?p q?></a>").children, [
    { type: "comment", value: " a -- b -" },
    { type: "text", value: "x]]>y" },
  ]);
  // Processing instructions, the DOCTYPE and what stands after the root are left out, as they were.
  const el = lenient("<!-- c --><?p?><!DOCTYPE a SYSTEM 'x'><a/><!-- d --><?q?>");
  assert.deepEqual(el.prolog, [{ type: "comment", value: " c " }]);
  assert.equal(el.epilog, undefined);
  // What was an error stays one.
  /** @type {[string, RegExp][]} */
  const still = [
    ["<a><b></a>", /does not match/],
    ["<a>", /is not closed/],
    ['<a b="1" b="2"/>', /duplicate attribute/],
    ["<a>&nope;</a>", /unknown entity/],
    ["<a><!-- x</a>", /unterminated comment/],
    ["<a><?p x</a>", /unterminated processing instruction/],
    ["<!DOCTYPE a [<!ENTITY x 'y'>]><a/>", /internal subset/],
    ["<!DOCTYPE a<a/>", /no root element/],
    ["<!DOCTYPE a", /unterminated DOCTYPE/],
    ["<a/><b/>", /content after the root element/],
    ["<a>\x01</a>", /a character that XML does not allow/],
    ["<1a/>", /expected a name/],
    ["", /no root element/],
  ];
  for (const [src, re] of still)
    assert.throws(
      () => lenient(src),
      (/** @type {unknown} */ e) => e instanceof XmlSyntaxError && re.test(e.detail),
      src,
    );
});

test("a xacro file without the xacro namespace is no XML, with a message that says what to add", () => {
  assert.throws(
    () => written('<robot name="r">\n  <xacro:property name="p" value="1"/>\n</robot>'),
    /^Error: \/a\.xacro:2: XML parsing error: unbound prefix: no xmlns:xacro="\.\.\." declares the prefix xacro \(a xacro file has xmlns:xacro="http:\/\/www\.ros\.org\/wiki\/xacro" on its root element\)$/,
  );
  // Declared on an element inside, it holds from there on down.
  assert.equal(
    written(
      `<robot name="r"><g ${XACRO}><xacro:property name="p" value="1"/><w a="\${p}"/></g></robot>`,
    ),
    '<?xml version="1.0" ?>\n<robot name="r">\n  <g>\n    <w a="1"/>\n  </g>\n</robot>\n',
  );
});
