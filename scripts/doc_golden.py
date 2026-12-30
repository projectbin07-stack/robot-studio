"""Generate what the official xacro makes of small documents.

The official xacro reads a file with expat and writes the result with
minidom. Robot Studio has a reader and a writer of its own
(src/core/xacro/dom.js and serialize.js), so the official xacro is the
reference for both: what a file must look like to be read at all, and what
stays in the output. This script gives every document below to the
official xacro, one file each, and writes the text that comes out, or the
type of the exception, to tests/fixtures/doc/expected.json. Where xacro
has processed a document and minidom then fails to write it, the type is
"writer": which exception that is depends on the version of Python.
tests/doc-golden.test.js expands the same documents and compares.

The documents are of three kinds: the XML itself (the declaration,
processing instructions, the DOCTYPE, namespaces, comments, CDATA, tags,
attributes, references, names in every script), what xacro takes for a
name or a value (macro parameters, xacro:attribute, xacro:element,
properties), and well-formed documents with one to three random changes,
most of which are no XML any more.

A file is opened as UTF-8 text, as xacro opens it where the locale is
UTF-8, whatever the locale of the machine this runs on.

minidom changed with Python 3.13: a double quote in text is written as it
stands, where it was &quot; before, and a tab or a line end in the value
of an attribute is written as a reference, where it stood as it was and
was read back as a space. Robot Studio writes as Python does since 3.13.
A document whose output holds one of the two goes to
tests/fixtures/doc/python313.json, which an older Python leaves as it is.

Python changed with 3.12 as well: a comprehension is compiled into the
expression that holds it (PEP 709), where it was a function of its own
before. In $(eval ...) the arguments are the local names that eval() is
given, which such a function did not see: a comprehension that names an
argument was a NameError, and gives its list since. Robot Studio gives
what Python gives since 3.12. Those documents are in
tests/fixtures/doc/python312.json, which an older Python leaves as it is.

expat changed as well. XML writes the version of a declaration as "1." and
digits, and the newer releases of expat check that: expat 2.8.5 and 2.9.0
refuse version="2.0" or version="", which 2.6.0 to 2.8.1 took, as they
took any value. Robot Studio refuses them, as XML says. A document whose
declaration gives another version goes to
tests/fixtures/doc/declaration.json, which an expat that takes any value
leaves as it is.

Usage: python scripts/doc_golden.py            (writes the files)
       python scripts/doc_golden.py --check    (fails if one would change)
"""

from __future__ import annotations

import io
import itertools
import json
import re
import shutil
import sys
import tempfile
import warnings
from contextlib import redirect_stderr
from pathlib import Path
from xml.dom import Node, minidom
from xml.parsers.expat import ExpatError

import xacro

ROOT = Path(__file__).resolve().parent.parent
EXPECTED = ROOT / "tests" / "fixtures" / "doc" / "expected.json"
EXPECTED_312 = ROOT / "tests" / "fixtures" / "doc" / "python312.json"
EXPECTED_313 = ROOT / "tests" / "fixtures" / "doc" / "python313.json"
EXPECTED_DECLARATION = ROOT / "tests" / "fixtures" / "doc" / "declaration.json"
MUTATIONS = 1000

NS = 'xmlns:xacro="http://www.ros.org/wiki/xacro"'
R = '<robot name="t" ' + NS + ">%s</robot>"
ARG_X = '<xacro:arg name="x" default="7"/><xacro:property name="p" value="3"/>'


def macro(params: str, call: str = "<xacro:m/>", body: str = '<b v="ok"/>') -> str:
    return R % f'<xacro:macro name="m" params="{params}">{body}</xacro:macro>{call}'


def attribute(name: str, value: str = "1") -> str:
    return R % f'<b><xacro:attribute name="{name}" value="{value}"/></b>'


def element(name: str) -> str:
    return R % f'<xacro:element xacro:name="{name}"/>'


def prop(name: str, use: str = "") -> str:
    return R % f'<xacro:property name="{name}" value="3"/>{use}'


def documents() -> list[str]:
    docs: list[str] = []

    # --- the document as a whole: what may stand before and after the root
    docs += [
        R % "<v/>",
        '<?xml version="1.0"?>\n' + R % "<v/>",
        '<?xml version="1.0"?>\n<!-- before -->\n' + R % "<v/>" + "\n<!-- after -->\n",
        R % "<v/>" + "<!-- after 1 --><!-- after 2 -->",
        "<?pi before?>" + R % "<v><?pi data?></v>" + "<?pi after?>",
        R % "<v><?pi?></v><?q   spaced  data ?>",
        R % '<xacro:macro name="m"><w><?pi in macro ${1+1}?></w></xacro:macro><xacro:m/>',
        R % '<xacro:property name="b"><?pi blk?><z/></xacro:property><xacro:insert_block name="b"/>',
        R % "<?pi top?><v/><?pi end?>",
        R % "<v/>" + "<w/>",
        R % "<v/>" + "text",
        "text" + R % "<v/>",
        R % "<v/>" + "\n\n",
        "",
        "   ",
        '<?xml version="1.0"?>',
        "\ufeff" + R % "<v/>",
        '\ufeff<?xml version="1.0"?>' + R % "<v/>",
        R % "<v>\ufeff</v>",
        R % "<v/>" + "<!-- ok --> <!-- ok2 -->\n",
        R % "<v/>" + "\n\n<?p q?>\n<!-- c -->\n<?r?>\n",
        R % "<v/>" + "<![CDATA[a]]>",
        "<![CDATA[a]]>" + R % "<v/>",
        "<!-- a -- b -->" + R % "<v/>",
        R % "<v/>" + "<!-- a -- b -->",
    ]

    # --- the XML declaration
    versions = [
        'version="1.0"', "version='1.0'", 'version="1.1"', 'version="2.0"', 'version=""',
        'version="a_b-c.d"', 'version="1 0"', 'version = "1.0"', 'version\n=\n"1.0"',
        'VERSION="1.0"', 'version="1.0', "version=1.0", 'version="1.0" version="1.0"',
        'version="\u00e9"',
        # "1." and digits is a version to every expat; another one only to the older ones.
        'version="1.2"', 'version="1.9"', 'version="1.10"', 'version="1.00"', "version='1.01'",
        'version="1."', 'version="1"', 'version="1.a"', 'version="1.0a"', 'version="1.0.0"',
        'version="01.0"', 'version="0.9"', 'version="2"', 'version="10"', 'version="11.0"',
        'version="a"', 'version="1_0"', 'version="1-0"', 'version="-1.0"', 'version=".1"',
        'version="1.0."', "version='2.0'", 'version = "2.0"', 'version="1.\u0663"',
        'version="2.0" encoding="UTF-8"', 'version="2.0" standalone="yes"',
    ]  # fmt: skip
    encodings = [
        "", ' encoding="UTF-8"', " encoding='utf-8'", ' encoding=""', ' encoding="8bit"',
        ' encoding="a b"', ' encoding="_x"', ' encoding = "x"', 'encoding="UTF-8"',
        ' Encoding="UTF-8"', ' encoding="latin-1"', ' encoding="ISO-8859-1"',
        ' encoding="UTF-16"', ' encoding="US-ASCII"', ' encoding="nonsense"',
    ]  # fmt: skip
    standalones = [
        "", ' standalone="yes"', ' standalone="no"', " standalone='yes'", ' standalone="YES"',
        ' standalone=""', ' standalone="yes" ', ' standalone="yes" x', 'standalone="yes"',
        ' standalone="yes" encoding="UTF-8"', ' standalone="maybe"', ' foo="bar"',
    ]  # fmt: skip
    for v in versions:
        docs.append("<?xml " + v + "?>" + R % "<v/>")
    for e, s in itertools.product(encodings, standalones):
        docs.append('<?xml version="1.0"' + e + s + "?>" + R % '<v a="\u00e9"/>')
    for pre in [
        '<?xml  version="1.0"?>', '<?xml\tversion="1.0"?>', '<?xml\nversion="1.0"?>',
        '<?xmlversion="1.0"?>', '<?xml version="1.0" ?>', '<?xml version="1.0"\n?>',
        '<?xml version="1.0"? >', '<?xml version="1.0">', "<?xml ?>", "<?xml?>", "<?xml version?>",
        "<?xml =?>", '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>',
        '<?xml standalone="yes"?>', '<?xml encoding="UTF-8"?>',
        '<?xml encoding="UTF-8" version="1.0"?>', '<?xml version="1.0"?>\n\n',
        '<?xml version="1.0"?><!-- c -->', '<!-- c --><?xml version="1.0"?>',
        '<?xml version="1.0"?><?xml-stylesheet href="a.xsl"?>', '<?xml-stylesheet href="a.xsl"?>',
        '<?xml\u00a0version="1.0"?>', '<?xml version="1.0"\u00a0?>', '<?XML version="1.0"?>',
        ' <?xml version="1.0"?>', '\n<?xml version="1.0"?>',
        '<?xml version="1.0"?><?xml version="1.0"?>',
    ]:  # fmt: skip
        docs.append(pre + R % "<v/>")
    docs.append(R % '<v/><?xml version="1.0"?>')

    # --- processing instructions, inside the root, before it and after it
    for pi in [
        "<?a?>", "<?a ?>", "<?a  ?>", "<?a b?>", "<?a  b  c  ?>", "<?a\nb?>", "<?a\tb?>", "<?a?b?>",
        "<?a b?c?>", "<?a ??>", "<?a?>?>", "<? a?>", "<??>", "<?1a?>", "<?a:b c?>", "<?:a?>",
        "<?a.b-c_d e?>", "<?\u00e9 x?>", "<?a \u00e9 & < > ' ]]> -- ?>", "<?a <b/>?>", "<?a",
        "<?a b", "<?a ?", '<?xml-model href="x" type="application/xml"?>', "<?xMl?>", "<?XML x?>",
        "<?xmL?>", "<?Xml a?>", "<?xml x?>", "<?xmla?>", "<?xmlfoo a?>", "<?axml?>", "<?_xml?>",
        "<?a ${1+1} $(arg q)?>", "<?a\u00a0b?>",
    ]:  # fmt: skip
        docs.append(R % ("<v>" + pi + "</v>"))
        docs.append(pi + R % "<v/>")
        docs.append(R % "<v/>" + pi)
    docs += [
        R % "<v>a<?p q?>b</v>",
        R % "<v><?p q?><?r s?></v>",
        R % "<v><?p q?>  <w/></v>",
        R % "<v>  <?p q?>  </v>",
        R % '<!-- c --><?p q?><xacro:property name="x" value="1"/><v a="${x}"/>',
        R % '<?p q?><!-- c --><xacro:property name="x" value="1"/><v a="${x}"/>',
        R % '<xacro:macro name="m" params="*b"><xacro:insert_block name="b"/></xacro:macro><xacro:m><?p q?><c/></xacro:m>',
        R % '<xacro:macro name="m" params="**b"><xacro:insert_block name="b"/></xacro:macro><xacro:m><c><?p q?><d/></c></xacro:m>',
        R % '<xacro:if value="1"><?p q?><c/></xacro:if>',
        R % '<xacro:unless value="1"><?p q?><c/></xacro:unless>',
        R % "<!-- xacro:eval-comments --><?p q?><!-- ${1+1} --><c/>",
        R % "<!-- xacro:eval-comments --><!-- ${1+1} --><?p q?><!-- ${1+1} --><c/><!-- ${1+1} -->",
    ]

    # --- the DOCTYPE
    for d in [
        "<!DOCTYPE robot>", "<!DOCTYPE  robot  >", "<!DOCTYPE\nrobot\n>", "<!DOCTYPErobot>",
        "<!DOCTYPE>", "<!DOCTYPE >", "<!DOCTYPE other>", "<!DOCTYPE a:b>", "<!DOCTYPE a:b:c>",
        "<!DOCTYPE 1a>", "<!doctype robot>", '<!DOCTYPE robot SYSTEM "a.dtd">',
        "<!DOCTYPE robot SYSTEM 'a.dtd'>", '<!DOCTYPE robot SYSTEM "a\'b.dtd">',
        "<!DOCTYPE robot SYSTEM>", "<!DOCTYPE robot SYSTEM a.dtd>", '<!DOCTYPE robot SYSTEM"a.dtd">',
        '<!DOCTYPE robot SYSTEM "a.dtd" >', '<!DOCTYPE robot SYSTEM "">',
        '<!DOCTYPE robot system "a.dtd">', '<!DOCTYPE robot PUBLIC "p" "s">',
        "<!DOCTYPE robot PUBLIC 'p' 's'>", '<!DOCTYPE robot PUBLIC "p">',
        '<!DOCTYPE robot PUBLIC "p""s">', '<!DOCTYPE robot PUBLIC "  a   b  " "s">',
        '<!DOCTYPE robot PUBLIC "a\nb" "s">', '<!DOCTYPE robot PUBLIC "a\tb" "s">',
        '<!DOCTYPE robot PUBLIC "a{b" "s">', '<!DOCTYPE robot PUBLIC "\u00e9" "s">',
        '<!DOCTYPE robot PUBLIC "" "s">', '<!DOCTYPE robot PUBLIC "" "">',
        '<!DOCTYPE robot PUBLIC "-//W3C//DTD X 1.0//EN" "http://x/y.dtd">',
        '<!DOCTYPE robot PUBLIC "p" "s" "t">', "<!DOCTYPE robot foo>",
        '<!DOCTYPE robot SYSTEM "a" [ ]>', "<!DOCTYPE robot [ <!ELEMENT robot ANY> ]>",
        "<!DOCTYPE robot []>", "<!DOCTYPE robot><!DOCTYPE robot>", "<!-- c --><!DOCTYPE robot>",
        "<!DOCTYPE robot><!-- c -->", "<?p q?><!DOCTYPE robot><?r s?>",
        '<!DOCTYPE robot SYSTEM "a&amp;b">', '<!DOCTYPE robot SYSTEM "a>b">',
        '<!DOCTYPE robot SYSTEM "a<b">', '<?xml version="1.0"?>\n<!DOCTYPE robot>\n<!-- c -->\n',
    ]:  # fmt: skip
        docs.append(d + R % "<v/>")
    docs += [
        R % "<v/>" + "<!DOCTYPE robot>",
        R % "<!DOCTYPE robot><v/>",
        '<!DOCTYPE robot [<!ENTITY foo "bar">]>' + R % '<v a="&foo;">&foo;</v>',
        '<!DOCTYPE robot SYSTEM "a.dtd">' + R % "<v>&foo;</v>",
        '<!DOCTYPE robot SYSTEM "a.dtd">' + R % '<v a="&foo;"/>',
        '<?xml version="1.0" standalone="yes"?><!DOCTYPE robot SYSTEM "a.dtd">' + R % "<v>&foo;</v>",
        '<!DOCTYPE robot PUBLIC "p" "s">' + R % "<v>&foo;</v>",
        "<!DOCTYPE robot>" + R % "<v>&foo;</v>",
    ]

    # --- namespaces: what binds a prefix, and what a prefix may stand for
    for a in [
        'xmlns:a="urn a"', 'xmlns:a=" urn"', 'xmlns:a="urn\tb"', 'xmlns:a="urn&#32;b"',
        'xmlns="urn a"', 'xmlns="http://www.w3.org/XML/1998/namespace"',
        'xmlns="http://www.w3.org/2000/xmlns/"',
        'xmlns:xml="http://www.w3.org/XML/1998/namespace "',
        'xmlns:a="http://www.w3.org/XML/1998/namespac"',
        'xmlns:a="http://www.w3.org/XML/1998/namespace/"',
        'xmlns:a="HTTP://www.w3.org/XML/1998/namespace"', 'xmlns:a="x" a:b="1"',
        'xmlns:a="x" a:b="1" a:b="2"', 'xmlns:a="x" xmlns:b="x" a:c="1" b:c="2"',
        'xmlns:a="x" xmlns:b="X" a:c="1" b:c="2"', 'xmlns:a="x" xmlns:a="x"', 'xmlns:xacro="other"',
        'xmlns:XML="x"', 'xmlns:Xml="x" Xml:a="1"', 'XMLNS:a="x"', 'xmlns:a="x" xmlns:b="x b" ',
        'a:b="1" xmlns:a="x"', 'xml:a="1"', 'xml:space="x"', 'xmlns:a="x" xml:id="1" a:id="2"',
        'xmlns:a="x" xmlns="x" a:c="1" c="2"', 'xmlns:="x"', 'xmlns:1a="x"',
        'xmlns:a.b="x" a.b:c="1"', 'xmlns:a-b="x" a-b:c="1"', 'xmlns:\u00e9="x" \u00e9:c="1"',
        'xmlns:a="&amp;" a:b="1"', 'xmlns:a="x&#x20;y"', 'xmlns:a="\u00a0"', 'xmlns:a=""',
        'xmlns=""', 'xmlns:xml="http://www.w3.org/XML/1998/namespace" xml:lang="en"',
        'xmlns:xml="urn:x"', 'xmlns:xmlns="urn:x"', 'xmlns:q="http://www.w3.org/XML/1998/namespace"',
        'xmlns:q="http://www.w3.org/2000/xmlns/"', 'xmlns:foo="urn:f" foo:a="1" a="2"',
        'xmlns:q="urn:q" xmlns:r="urn:r" q:a="1" r:a="2"',
    ]:  # fmt: skip
        docs.append(R % ("<v " + a + "/>"))
    docs += [
        '<robot name="t"><xacro:property name="p" value="1"/><b c="${p}"/></robot>',
        '<robot name="t"><foo:b/></robot>',
        '<robot name="t"><b foo:c="1"/></robot>',
        '<robot name="t" xmlns:foo="urn:f"><foo:b foo:c="1"/></robot>',
        '<robot name="t"><b xmlns:foo="urn:f"><foo:c/></b><foo:d/></robot>',
        '<robot name="t"><b xmlns:foo="urn:f"><foo:c/></b></robot>',
        R % '<v xmlns="urn:d"><w/></v>',
        R % '<v xml:lang="en" xml:space="preserve"> x </v>',
        R % '<a:v xmlns:a="x"><a:w/></a:v>',
        R % '<a:v xmlns:a="x"/><a:w/>',
        R % '<v xmlns:a="x"><w><a:x a:y="1"/></w></v>',
        R % '<v xmlns:a="x"><w xmlns:a="y"><a:x/></w><a:z/></v>',
        R % '<v><a:w xmlns:a="x"></a:w></v>',
        R % '<a:v xmlns:a="x"></b:v>',
        R % '<a:v xmlns:a="x" xmlns:b="x"></b:v>',
        "<xacro:robot name=\"t\" " + NS + "><v/></xacro:robot>",
        '<a:robot xmlns:a="x" ' + NS + "><a:v/></a:robot>",
        '<robot name="t"><v xmlns:xacro="http://www.ros.org/wiki/xacro"><xacro:property name="p" value="1"/><w a="${p}"/></v></robot>',
        '<robot name="t" xmlns:xacro="http://www.ros.org/wiki/xacro" xmlns:x="http://www.ros.org/wiki/xacro"><x:property name="p" value="1"/><w a="${p}"/></robot>',
        '<robot name="t" xmlns:xacro="urn:other"><xacro:property name="p" value="1"/><w a="${p}"/></robot>',
        '<robot name="t" xmlns:xacro="http://ros.org/wiki/xacro"><xacro:property name="p" value="1"/><w a="${p}"/></robot>',
        '<robot name="t" xmlns:xacro="http://www.ros.org/wiki/xacro" xmlns="urn:d"><xacro:property name="p" value="1"/><w a="${p}"/></robot>',
        R % '<xacro:element xacro:name="a:b" xmlns:a="x"/>',
        R % '<xacro:element xacro:name="a:b"/>',
        R % '<v><xacro:attribute name="a:b" value="1"/></v>',
        R % '<v><xacro:attribute name="xmlns:a" value="x"/></v>',
    ]

    # --- comments, CDATA sections and the text between them
    for c in [
        "<!---->", "<!-- -->", "<!-- - -->", "<!-- a-b -->", "<!-- a - b -->", "<!-- a--b -->",
        "<!-- a- -->", "<!-- a -- -->", "<!----->", "<!--- a -->", "<!-- a --->", "<!-->", "<!--->",
        "<!-- a ->", "<!- a -->", "<!-- a", "<!-- <b/> &amp; & -->", "<!-- ]]> -->",
        "<!-- \u00e9 -->", "<!--a--><!--b-->", "<!-- a -- >", "<!-- ${1+1} -->", "<!-- c -->",
        "<![CDATA[]]>", "<![CDATA[a]]>", "<![CDATA[ ]]>", "<![CDATA[]]]>", "<![CDATA[]]]]>",
        "<![CDATA[]]>]]>", "<![CDATA[a]]><![CDATA[b]]>", "<![CDATA[]]><![CDATA[]]>",
        "x<![CDATA[]]>y", "x<![CDATA[a]]>y", "<![CDATA[a]]>y<![CDATA[b]]>", "<![CDATA[<![CDATA[a]]>",
        "<![CDATA[a]]", "<![cdata[a]]>", "<![CDATA [a]]>", "<![CDATA[&amp;&#65;<b>]]>",
        "<![CDATA[\n]]>", " <![CDATA[a]]> ", "<![CDATA[a]]>\n<![CDATA[b]]>",
        "<w/><![CDATA[a]]><w/>", "<![CDATA[x ${1+1} <y>]]>", "<![CDATA[a]]>]]>", "]]>", "]]", "]>",
        "a]]>", "a]]>b", "]]&gt;", "]]\n>", "] ]>", "]]]>", ">", "&gt;]]", "a > b",
    ]:  # fmt: skip
        docs.append(R % ("<v>" + c + "</v>"))

    # --- tags, attributes and references
    for t in [
        '<v a="1"\u00a0b="2"/>', "<v\u00a0/>", '<v\u2003a="1"/>', '<v\u00a0a="1"/>', '<v a = "1"/>',
        '<v a\n=\n"1"/>', '<v a="1" />', '<v a="1"\n/>', '<v a="1"/ >', '<v a="1" / >', '<v a=""/>',
        "<v a=''/>", '<v a="\'"/>', '<v a="&#x41;&#65;&#x1F600;"/>', '<v a="&#x0;"/>',
        '<v a="&#0;"/>', '<v a="&#;"/>', '<v a="&#x;"/>', '<v a="&#65"/>', '<v a="&#00065;"/>',
        '<v a="&#x00000041;"/>', '<v a="&#1114111;"/>', '<v a="&#1114112;"/>',
        '<v a="&#x110000;"/>', '<v a="&#xD800;"/>', '<v a="&#xFFFE;"/>', '<v a="&#xFFFD;"/>',
        '<v a="&#x85;"/>', '<v a="&#x7F;"/>', '<v a="&#x1;"/>', '<v a="&LT;"/>', '<v a="&lt"/>',
        '<v a="& lt;"/>', '<v a="&amp;lt;"/>', '<v a="&#38;lt;"/>', '<v a="&#38;#38;"/>',
        '<v a="&unknown;"/>', '<v a="&lt;&gt;&amp;&quot;&apos;&#65;&#x42;"/>', '<v a=">"/>',
        '<v a="]]>"/>', '<v a="--"/>', '<v a="<!-- -->"/>', '<v a="<"/>', "<v/ >", "<v//>",
        "<v></v><v/>", "<v></ v>", "<v></v\n>", "<v></v >", "<v>< /v>", "<V></v>", "<v></w>", "<v>",
        "</v>", '<v a="1" a="1"/>', '<v a="1" a="2"/>', '<v A="1" a="1"/>', "<V/><v/>",
        "<v a='1' b = \"2\"  c\n=\n'3'/>", '<v a="1"b="2"/>', "<v a=1/>", "<v a/>", "<v />",
        "< v/>", "<v / >", '<v\ta="1"\n/>', '<v a="a\nb\tc"/>', "<v>a\r\nb\rc</v>", "<v>&</v>",
        "<v>&amp</v>", "<v>a&#10;b&#13;c</v>", '<v a="\ufffe"/>', '<v a="\x7f\x80\x9f"/>',
        '<v a="\u2028\u0085"/>', "<v>&gt; &lt; &amp;</v>", "<v>  lead and trail  </v>",
        "<v>\n  multi\n  line\n</v>", "<v> </v>", "<v>\n</v>", "<v><w/> tail</v>",
        "<v>head <w/></v>", "<v>a<!--c-->b</v>", "<v><!--c--></v>", "<v><!--c--><!--d--></v>",
        "<v>\u00e9\u00a0\u2028\ufffd</v>", '<v a="\u00e9\u00a0\u2028\ufffd"/>',
        "<v>\U0001f600</v>", "<v>a\tb</v>", "<v>a 'b' c</v>", "<v>a&#9;b&#10;c&#13;d</v>",
        "<v><!-- a 'b' & <c> --></v>", "<v><![CDATA[a 'b' & <c>]]></v>",
    ]:  # fmt: skip
        docs.append(R % t)

    # --- names: which characters start one, which go on with one, and the colon
    for t in [
        "<v.w/>", "<v-w/>", "<.v/>", "<-v/>", "<_v/>", "<v_/>", "<v:w/>", "<1v/>", '<v 1a="1"/>',
        '<v-w.x_y a-b.c_d="1"/>', '<a:b:c xmlns:a="urn:a"/>', '<v a:b:c="1" xmlns:a="urn:a"/>',
        "<:v/>", '<v :a="1"/>', "<v: />", '<v a:="1"/>', "<xmlns:v/>", "<v\u00b7/>", "<\u00b7v/>",
        "<gr\u00f6\u00dfe/>", "<\u2118/>", "<x\u0661/>", "<\u0661/>", '<\u540d\u524d \u540d="1"/>',
        "<v\U0001f600/>", "<\U00010000/>", '<v a\u00d7="1"/>', "<\u00d7/>", "<a\u00d7/>",
        "<a\u00f7/>", "<\u00c0/>", "<a\u0300/>", "<\u0300a/>", "<a\u30fb/>", "<a\u0e46/>",
        "<\u3007/>", "<\u4e00\u9fa5/>", "<\u9fa6/>", "<a\u9fa6/>", "<\uac00\ud7a3/>", "<\u1100/>",
        "<\u2160/>", "<a\u2160/>", "<\u0559/>", "<\u06e5/>", "<a\u06dd/>", "<a\u20dd/>",
        "<a\u0387/>", "<\u0387/>", "<a\ufeff/>", "<a\u200b/>", "<a\u00aa/>", "<\u00aa/>",
        "<a\u00b5/>", "<\u00b5/>", "<a\u00ba/>", "<\u0132/>", "<\u01c4/>", "<\u1e00/>", "<\u212a/>",
        "<\u2126/>", "<\u212e/>", "<\u3041/>", "<\u30a1/>", "<\u3105/>",
    ]:  # fmt: skip
        docs.append(R % t)

    # --- the parameters of a macro
    a_ = '<b v="${a}"/>'
    ab = '<b v="${a}${b}"/>'
    docs += [
        macro(""), macro(" "), macro("  "), macro("\t"), macro("&#10;"),
        macro("a ", '<xacro:m a="1"/>'), macro(" a", '<xacro:m a="1"/>'),
        macro("a  b", '<xacro:m a="1" b="2"/>'), macro("a:=1 ", body=a_),
        macro("a:=1  b:=2  ", body=ab), macro("a:=", body=a_), macro("a:= ", body=a_),
        macro("a:=", '<xacro:m a="7"/>', a_), macro("a:= b", '<xacro:m b="2"/>', ab),
        macro("a=", body=a_), macro("a=1", body=a_), macro("a = 1", body=a_),
        macro("a := 1", body=a_), macro("a: =1", body=a_), macro("a:=^", body=a_),
        macro("a:=^|", body=a_), macro("a:=^|5", body=a_), macro("a:=^| 5", body=a_),
        macro("*a", "<xacro:m><c/></xacro:m>", '<xacro:insert_block name="a"/>'),
        macro("**a", "<xacro:m><c><d/></c></xacro:m>", '<xacro:insert_block name="a"/>'),
        macro("* a", "<xacro:m><c/></xacro:m>"), macro("a:=${1+1}", body=a_),
        macro("a:='x y'", body=a_), macro("a:='x y' b", '<xacro:m b="1"/>', a_),
        macro("a:=1 a:=2", body=a_), macro("a a", '<xacro:m a="1"/>', a_),
        macro("a:=$(arg q)", body=a_), macro(":=1"), macro("=1"), macro("a:=:=1", body=a_),
        macro("a:==1", body=a_), macro("a:b"), macro("a:b", '<xacro:m a:b="1" xmlns:a="urn:a"/>'),
        macro("1a"), macro("a.b"), macro("a-b", '<xacro:m a-b="1"/>', '<b v="${1}"/>'),
        macro("gr\u00f6\u00dfe", '<xacro:m gr\u00f6\u00dfe="2"/>', '<b v="${gr\u00f6\u00dfe}"/>'),
        macro("__a", '<xacro:m __a="1"/>', '<b v="1"/>'),
        macro("lambda", '<xacro:m lambda="1"/>', '<b v="1"/>'),
        macro("True", '<xacro:m True="1"/>', '<b v="${True}"/>'),
        macro("\u00e9", "<xacro:m \u00e9=\"4\"/>", '<b v="${\u00e9}"/>'),
        R % '<xacro:macro name="gr\u00f6\u00dfe"><b/></xacro:macro><xacro:gr\u00f6\u00dfe/>',
        R % '<xacro:macro name="m-1"><b/></xacro:macro><xacro:m-1/>',
        R % '<xacro:macro name="1m"><b/></xacro:macro>',
    ]  # fmt: skip

    # --- xacro:attribute and xacro:element: a name and a value are what the expression gives
    docs += [
        attribute(n)
        for n in [
            "a", "", " ", "${1 > 2}", "${1 > 0}", "${0}", "${1}", "${None}", "${()}", "${[]}",
            "${[1]}", "${(1,)}", "${''}", "${'a'}", "${1.5}", "${0.0}", "${lambda: 1}", "${math}",
            "a b", "1a", "a:b", "xmlns", "<", "a&quot;b", "\u00e9",
        ]  # fmt: skip
    ]
    docs += [
        attribute("a", v)
        for v in [
            "${1}", "${1.5}", "${True}", "${False}", "${None}", "${0}", "${0.0}", "${[]}",
            "${[1, 2]}", "${dict()}", "${dict(a=1)}", "${'x'}", "${''}", "", "${1} m",
            "${lambda: 1}", "${math.pi}", "${str(math.pi)}", "${1 > 2}", "${()}",
        ]  # fmt: skip
    ]
    docs += [
        attribute("xmlns:q", "urn:q"),
        R % '<b a="1"><xacro:attribute name="a" value="2"/></b>',
        R % '<b><xacro:attribute name="a" value="1"/><xacro:attribute name="a" value="2"/></b>',
        R % '<xacro:attribute name="a" value="2"/>',
        R % '<b><xacro:attribute name="a"/></b>',
        R % '<b><xacro:attribute value="a"/></b>',
        R % '<b><xacro:attribute name="a" value="1" x="2"/></b>',
        R % '<b><xacro:attribute name="a" value="1">text<c/></xacro:attribute></b>',
    ]
    docs += [
        element(n)
        for n in ["a", "", "${1}", "${0}", "${None}", "${[1]}", "${[]}", "a b", "1a", "${True}",
                  "${1 > 2}", "${1.5}", "${lambda: 1}", "${'a'}"]  # fmt: skip
    ]
    docs += [
        R % '<xacro:element xacro:name="xacro:if" value="1"><c/></xacro:element>',
        R % '<xacro:element name="a"/>',
        R % '<xacro:element xacro:name="a" b="${1+1}"><c/></xacro:element>',
    ]

    # --- the names of properties and of arguments
    docs += [
        prop("gr\u00f6\u00dfe", '<b v="${gr\u00f6\u00dfe * 2}"/>'),
        prop("\u03c0", '<b v="${\u03c0}"/>'),
        prop("\u540d\u524d", '<b v="${\u540d\u524d}"/>'),
        prop("\uff58", '<b v="${x}"/>'),
        prop("\ufb01", '<b v="${fi}"/>'),
        prop("x\u00b7", '<b v="${x\u00b7}"/>'),
        prop("\u00b7x"),
        prop("a b"),
        prop(" a", '<b v="${a}"/>'),
        prop("a ", '<b v="${a}"/>'),
        prop("a#"),
        prop("(a)", '<b v="${a}"/>'),
        prop("a\u00a0"),
        prop("match", '<b v="${match}"/>'),
        prop("type", '<b v="${type}"/>'),
        prop("_", '<b v="${_}"/>'),
        prop("print", '<b v="${print}"/>'),
        prop("None"),
        prop("True"),
        prop("async", '<b v="${1}"/>'),
        prop("await", '<b v="${1}"/>'),
        prop("${1}"),
        prop("${'a'}", '<b v="${a}"/>'),
        prop("1"),
        prop(""),
        prop("a.b"),
        prop("\u00aa", '<b v="${\u00aa}"/>'),
        prop("\u00aa", '<b v="${a}"/>'),
        R % '<xacro:arg name="gr\u00f6\u00dfe" default="2"/><b v="$(arg gr\u00f6\u00dfe)"/>',
        R % '<xacro:arg name="a b" default="2"/><b v="$(arg a b)"/>',
    ]

    # --- $(eval ...): Python's eval() skips the spaces and the tabs in front, and no more
    docs += [
        R % ('<b v="$(eval ' + e + ')"/>')
        for e in [
            "1 + 1", " 1 + 1", "   1 + 1  ", "&#9;1 + 1", "1 + 1&#9;", "&#10;1 + 1", "&#10; 1 + 1",
            "1 + 1&#10;", "1 +&#10;1", "(1 +&#10;1)", "1 + 1 # two", "\u00a01 + 1", "1 + 1\u00a0",
            "'a' + 'b'", "gr\u00f6\u00dfe", "", " ",
        ]  # fmt: skip
    ]

    # --- $(eval ...): the arguments by their names, and what a comprehension sees of them
    docs += [
        R % (ARG_X + '<b v="$(eval ' + e + ')"/>')
        for e in [
            "x", "x * 2", "p", "x + p", "[v for v in [x, 2]]", "[x for x in [1, 2]]", "[x for x in [x]]",
            "[[x for x in [x, 2]] for x in [x]]", "x if x else [x for v in [1]]", "{1: x}", "{}", "[{}]",
            "{v: v for v in [1, 2]}", "[v * p for v in [1, 2]]",
            "{1}", "{x}", "{v for v in [1]}", "arg('x')", "[arg('x') for v in [1]]", "len('abc')",
            "true and True", "pi", "__import__('os')", "1 if true else 2",
        ]  # fmt: skip
    ]

    # --- what the writer does with a quote, a tab and a line end
    docs += [
        R % '<v>a "b" c</v>',
        R % "<v>a &quot;b&quot; &apos;c&apos;</v>",
        R % '<v>x<w/>a "b" c</v>',
        R % '<v a="&quot;" b=\'"\' c="\'"/>',
        R % '<v><!-- a "b" & <c> --></v>',
        R % '<v><![CDATA[a "b" & <c>]]></v>',
        R % '<v>${"x"}</v>',
        R % "<v>${'\"'}</v>",
        R % '<v a="a&#10;b&#9;c&#13;d"/>',
        R % '<v a="&gt; &lt; &amp; \' &#9; &#10; &#13;"/>',
        R % '<v a="&#9;&#10;&#13;"/>',
        R % '<v xmlns:a="urn&#9;b"/>',
        attribute("a", "x&#10;y"),
        R % "<v a=\"${'%c' % 9}\"/>",
        R % "<v>${'%c' % 34}</v>",
        R % "<?p a \"b\"?><v a='\"'>\"</v>",
    ]

    # --- well-formed documents with one to three random changes
    seeds = [
        '<?xml version="1.0"?>\n<!-- c -->\n<robot name="t" ' + NS + '>\n  <xacro:property name="p" value="2"/>\n  <a b="${p}" c=\'x\'>text &amp; more<![CDATA[raw]]><!-- in --><?pi d?></a>\n</robot>\n',
        "<robot " + NS + ' xmlns:g="urn:g"><g:a g:b="1" c="2"><d/></g:a><e>&lt;&#65;&#x42;</e></robot>',
        '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE robot><robot name="r"><link name="l"/><!--x--></robot><!--end-->',
        '<?xml version="1.0" standalone="yes"?>\n<!DOCTYPE robot PUBLIC "-//a//b" "c.dtd">\n<?style x?>\n<robot xml:lang="en" '
        + NS
        + '>\n  <xacro:macro name="m" params="k:=1 *blk">\n    <j n="${k}"><xacro:insert_block name="blk"/></j>\n  </xacro:macro>\n  <xacro:m k="2"><o p=\'q\'/></xacro:m>\n</robot>\n<?end?>\n',
    ]
    alphabet = list("<>/?!-[]=\"'&;:# \n\taxl1") + [
        "<!--", "-->", "<![CDATA[", "]]>", "<?", "?>", "xmlns", "xml", "&amp;", "&#", "<!DOCTYPE",
        ' xmlns:a="x"', "a:", "\u00e9", "\u00a0",
    ]  # fmt: skip
    state = 20261230

    def below(n: int) -> int:
        # A generator of its own: the same numbers on every Python.
        nonlocal state
        state = (state * 6364136223846793005 + 1442695040888963407) % 2**64
        return (state >> 33) % n

    for _ in range(MUTATIONS):
        s = seeds[below(len(seeds))]
        for _ in range([1, 1, 1, 2, 3][below(5)]):
            k = below(len(s) + 1)
            op = below(10)
            if op < 4:
                s = s[:k] + alphabet[below(len(alphabet))] + s[k:]
            elif op < 7:
                s = s[:k] + s[k + [1, 1, 2, 5][below(4)] :]
            elif op < 9:
                s = s[:k] + alphabet[below(len(alphabet))] + s[k + 1 :]
            else:
                j = below(len(s) + 1)
                a, b = min(k, j), max(k, j)
                s = s[:a] + s[b : min(len(s), b + (b - a))] + s[a:]
        docs.append(s)

    seen: set[str] = set()
    unique = []
    for d in docs:
        if d not in seen:
            seen.add(d)
            unique.append(d)
    return unique


def documents_312() -> list[str]:
    """Documents that Python reads in another way since 3.12 (see the top of this file)."""
    return [
        R % (ARG_X + '<b v="$(eval ' + e + ')"/>')
        for e in [
            "[v * x for v in [1, 2]]", "[x for v in [1, 2]]", "[v for v in [1, 2] if v != x]",
            "[[x for w in [1]] for v in [1, 2]]", "[v for v in [1, 2] for w in [x]]",
            "[w for v in [1, 2] for w in [v * x]]", "[v for v in [1, 2] if x]", "{v: x for v in [1, 2]}",
            "{v: w for v in [1, 2] for w in [x]}", "[{v: x} for v in [1, 2]]",
            "[v for v in 'ab' if v not in x]",
        ]  # fmt: skip
    ]


VERSION_OF = re.compile("\ufeff?<\\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:\"([^\"]*)\"|'([^']*)')")


def other_version(text: str) -> bool:
    """True where the XML declaration gives a version that is not "1." and digits."""
    m = VERSION_OF.match(text)
    if m is None:
        return False
    return re.fullmatch("1\\.[0-9]+", m.group(1) if m.group(1) is not None else m.group(2)) is None


def expat_checks_version() -> bool:
    """True where this Python's expat checks the version of an XML declaration (2.8.5 does, 2.8.1 not)."""
    try:
        minidom.parseString('<?xml version="2.0"?><r/>')
    except ExpatError:
        return True
    return False


def writer_changed(node: Node) -> bool:
    """True where minidom writes the tree in another way since Python 3.13."""
    if node.nodeType == Node.TEXT_NODE:
        return '"' in node.data
    if node.nodeType == Node.ELEMENT_NODE:
        for i in range(node.attributes.length):
            # xacro:attribute sets what its expression gives, which may be no text.
            value = node.attributes.item(i).value
            if isinstance(value, str) and any(c in value for c in "\t\n\r"):
                return True
    return any(writer_changed(c) for c in node.childNodes)


def expand(text: str, path: Path) -> tuple[dict[str, str], bool]:
    """What the official xacro makes of a file with this text, and whether the writer matters."""
    path.write_bytes(text.encode("utf-8"))
    xacro.all_includes = []
    try:
        with redirect_stderr(io.StringIO()), warnings.catch_warnings():
            warnings.simplefilter("ignore")
            xacro.init_stacks(path.as_posix())
            # As xacro opens a file where the locale is UTF-8.
            with open(path, encoding="utf-8") as f:
                doc = xacro.parse(f)
            xacro.process_doc(doc, mappings={}, verbosity=1)
    except KeyboardInterrupt:
        raise
    except BaseException as exc:  # noqa: BLE001
        # eval_text() wraps what an expression raises to add where it happened.
        inner = getattr(exc, "exc", None) or exc
        return {"doc": text, "error": type(inner).__name__}, False
    try:
        out = doc.toprettyxml(indent="  ")
    except (AttributeError, TypeError):
        # A value that is not text is in the tree by now, and minidom cannot
        # write it: an AttributeError before Python 3.13, a TypeError since.
        return {"doc": text, "error": "writer"}, False
    return {"doc": text, "out": out}, writer_changed(doc)


def main() -> int:
    check = len(sys.argv) > 1 and sys.argv[1] == "--check"
    tmp = Path(tempfile.mkdtemp(prefix="doc_golden_"))
    try:
        found = [expand(d, tmp / "main.xacro") for d in documents()]
        found_312 = [expand(d, tmp / "main.xacro") for d in documents_312()]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    assert not any(changed for _, changed in found_312)
    declared = [(c, changed) for c, changed in found if other_version(c["doc"])]
    found = [(c, changed) for c, changed in found if not other_version(c["doc"])]
    files = [(EXPECTED, [c for c, changed in found if not changed])]
    if expat_checks_version():
        assert not any(changed for _, changed in declared)
        files.append((EXPECTED_DECLARATION, [c for c, _ in declared]))
    else:
        print(f"{EXPECTED_DECLARATION.name}: left as it is, an expat that checks the version writes it")
    if sys.version_info >= (3, 12):
        files.append((EXPECTED_312, [c for c, _ in found_312]))
    else:
        print(f"{EXPECTED_312.name}: left as it is, Python 3.12 or later writes it")
    if sys.version_info >= (3, 13):
        files.append((EXPECTED_313, [c for c, changed in found if changed]))
    else:
        print(f"{EXPECTED_313.name}: left as it is, Python 3.13 or later writes it")
    status = 0
    for path, cases in files:
        lines = ",\n".join(json.dumps(c, sort_keys=True) for c in cases)
        text = f"[\n{lines}\n]\n"
        if not check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
            print(f"wrote {len(cases)} cases to {path.as_posix()}")
        elif not path.exists() or path.read_text(encoding="utf-8") != text:
            was = {}
            if path.exists():
                was = {c["doc"]: c for c in json.loads(path.read_text(encoding="utf-8"))}
            for c in cases:
                if was.get(c["doc"]) != c:
                    print(f"  {c['doc']!r}\n    file: {was.get(c['doc'])}\n    now:  {c}")
            print(f"{path.as_posix()} is out of date: run python scripts/doc_golden.py")
            status = 1
        else:
            print(f"{path.name}: {len(cases)} cases, up to date")
    return status


if __name__ == "__main__":
    sys.exit(main())
