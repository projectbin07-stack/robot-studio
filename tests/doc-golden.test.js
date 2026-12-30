// Whole documents against the official xacro: tests/fixtures/doc/expected.json
// holds what the official xacro makes of every document of
// scripts/doc_golden.py, the text it writes or the type of the exception.
// Every document must give the same text here, to the byte, or fail where
// xacro fails, and for a reason of the same kind: what is no XML to expat
// is no XML here, and what expat reads is read here.
//
// tests/fixtures/doc/python313.json holds the documents that minidom writes
// in another way since Python 3.13: a double quote in text as it stands,
// and a tab or a line end in the value of an attribute as a reference.
// Robot Studio writes as Python does since then.
//
// tests/fixtures/doc/python312.json holds the documents that Python reads
// in another way since 3.12: a comprehension in $(eval ...) sees the
// arguments, where naming one was a NameError before. Robot Studio gives
// what Python gives since then.
//
// tests/fixtures/doc/declaration.json holds the documents whose XML
// declaration gives a version that is not "1." and digits: the newer
// releases of expat refuse them (2.8.5 and 2.9.0 do), the older ones took
// any value (2.6.0 to 2.8.1). Robot Studio refuses them.
//
// What Robot Studio refuses although the official xacro reads it is listed
// below with its reason, and the number of refusals is pinned.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memFs } from "./helpers.js";
import { expandXacro, serializeXml, XacroError } from "../src/core/xacro/index.js";

/** @param {string} name @returns {{ doc: string, out?: string, error?: string }[]} */
const read = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/doc/${name}`, import.meta.url), "utf8"));
const ANY_VERSION = read("expected.json");
const SINCE_312 = read("python312.json");
const SINCE_313 = read("python313.json");
const DECLARATION = read("declaration.json");
const CASES = [...ANY_VERSION, ...SINCE_312, ...SINCE_313, ...DECLARATION];

/**
 * What Robot Studio refuses although the official xacro reads it: the
 * reason as docs/xacro.md gives it, what the message says, and how many
 * documents of the fixture it covers.
 * @type {[string, RegExp, number][]}
 */
const REFUSALS = [
  [
    "a DOCTYPE with an internal subset, which may declare entities",
    /^XML parsing error: .*DOCTYPE with an internal subset is not supported$/,
    4,
  ],
  [
    "an entity that only an external DTD could declare, which expat leaves out without a word",
    /^XML parsing error: .*unknown entity &foo;$/,
    3,
  ],
  [
    "a set in braces, which only $(eval ...) can hold: its braces would end a ${...}",
    /^SyntaxError: set literals and set comprehensions are not supported in xacro expressions$/,
    3,
  ],
];

/** What Robot Studio says where xacro has no message of its own and minidom fails to write. */
const NOT_TEXT = /is not text but of type \w+: the official xacro stops on it/;

/** @param {string} doc */
function expand(doc) {
  const r = expandXacro("/pkg/main.xacro", memFs({ "/pkg/main.xacro": doc }));
  return serializeXml(r.root);
}

test("documents give what the official xacro gives for every case of the fixture", () => {
  /** @type {string[]} */
  const wrong = [];
  /** @type {Map<string, number>} */
  const refused = new Map();
  /** @type {Map<string, number>} */
  const kinds = new Map();
  /** @param {string} doc @param {string} there @param {string} here */
  const differ = (doc, there, here) =>
    wrong.push(`${JSON.stringify(doc)}\n    xacro: ${there}\n    here:  ${here}`);
  for (const c of CASES) {
    /** @type {string} */
    let got;
    try {
      got = expand(c.doc);
    } catch (e) {
      if (!(e instanceof XacroError)) throw e;
      const detail = e.detail.split("\n")[0];
      if (c.error === undefined) {
        const reason = REFUSALS.find(([, re]) => re.test(detail));
        if (reason) refused.set(reason[0], (refused.get(reason[0]) ?? 0) + 1);
        else differ(c.doc, JSON.stringify(c.out), detail);
        continue;
      }
      // No XML to both, or XML to both and an error of xacro's.
      const xml = detail.startsWith("XML parsing error: ");
      if (xml !== (c.error === "ExpatError")) differ(c.doc, c.error, detail);
      else if (c.error === "writer" && !NOT_TEXT.test(detail)) differ(c.doc, c.error, detail);
      else kinds.set(c.error, (kinds.get(c.error) ?? 0) + 1);
      continue;
    }
    if (c.error !== undefined) differ(c.doc, c.error, JSON.stringify(got));
    else if (got !== c.out) differ(c.doc, JSON.stringify(c.out), JSON.stringify(got));
    else kinds.set("same text", (kinds.get("same text") ?? 0) + 1);
  }
  assert.deepEqual(
    wrong,
    [],
    `${wrong.length} of ${CASES.length} differ:\n  ${wrong.join("\n  ")}`,
  );
  assert.deepEqual(
    Object.fromEntries(refused),
    Object.fromEntries(REFUSALS.map(([reason, , count]) => [reason, count])),
  );
  assert.equal(ANY_VERSION.length, 1860);
  assert.equal(SINCE_312.length, 11);
  assert.equal(SINCE_313.length, 14);
  assert.equal(DECLARATION.length, 51);
  assert.ok(DECLARATION.every((c) => c.error === "ExpatError"));
  // What the fixture is made of: the documents that expat does not read
  // are the largest part, and each of them is refused here as well.
  assert.equal(kinds.get("ExpatError"), 1206);
  const refusals = REFUSALS.reduce((n, [, , count]) => n + count, 0);
  assert.equal(refusals, 10);
  assert.equal(kinds.get("same text"), 592 + 10 + 14 - refusals);
  assert.equal(kinds.get("writer"), 7);
  const failing = CASES.filter((c) => c.error !== undefined).length;
  assert.equal(
    [...kinds].reduce((n, [k, v]) => (k === "same text" ? n : n + v), 0),
    failing,
  );
});
