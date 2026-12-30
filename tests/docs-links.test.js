// Every relative link in the project's Markdown leads somewhere: to a file
// of the repository and, where it names a heading, to a heading of that
// file, as GitHub makes anchors of headings. The release notes are the
// changelog's entry with these links made absolute, so a link that is
// wrong here is wrong on the release page too.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** Folders whose Markdown is not this project's own, or is not kept. */
const SKIP = new Set(["node_modules", ".git", "vendor", "third_party", "coverage"]);

/**
 * The Markdown files below a folder, as paths from the root of the repository.
 * @param {string} dir "" for the root
 * @returns {string[]}
 */
function pages(dir = "") {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(`${ROOT}${dir}`, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) out.push(...pages(`${dir}${entry.name}/`));
    } else if (entry.name.endsWith(".md")) out.push(`${dir}${entry.name}`);
  }
  return out.sort();
}

/**
 * The text of a page without its code blocks and code spans: what is written there is
 * shown as it is, and is no link and no heading.
 * @param {string} text
 */
function prose(text) {
  let fence = false;
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence;
        return "";
      }
      return fence ? "" : line;
    })
    .join("\n");
}

/**
 * The anchor GitHub gives a heading: lower case, without punctuation other than hyphens
 * and underscores, spaces as hyphens.
 * @param {string} heading its text as written
 */
const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");

/**
 * The anchors of a page: one a heading, a second heading of the same text with -1, and so on.
 * @param {string} text
 * @returns {Set<string>}
 */
function anchors(text) {
  /** @type {Set<string>} */
  const set = new Set();
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const line of prose(text).split("\n")) {
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const s = slug(m[1]);
    const n = seen.get(s) ?? 0;
    seen.set(s, n + 1);
    set.add(n === 0 ? s : `${s}-${n}`);
  }
  return set;
}

/**
 * The targets of the links and pictures of a page that lead into the repository.
 * @param {string} text
 * @returns {string[]}
 */
function relativeLinks(text) {
  const shown = prose(text).replace(/`[^`\n]*`/g, "");
  /** @type {string[]} */
  const out = [];
  for (const m of shown.matchAll(/\[(?:[^\][]|\[[^\]]*\])*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g))
    if (!/^[a-z][a-z0-9+.-]*:/i.test(m[1])) out.push(m[1]);
  return out;
}

/**
 * What is wrong with a link written in a page, or null.
 * @param {string} page path from the root of the repository
 * @param {string} target as written
 * @returns {string | null}
 */
function broken(page, target) {
  const at = target.indexOf("#");
  const file = at < 0 ? target : target.slice(0, at);
  const hash = at < 0 ? "" : target.slice(at + 1);
  const root = resolve(ROOT);
  const to = resolve(
    dirname(`${ROOT}${page}`),
    file === "" ? (page.split("/").pop() ?? "") : decodeURI(file),
  );
  if (to !== root && !to.startsWith(root + sep)) return "leaves the repository";
  if (!existsSync(to)) return "no such file";
  if (hash === "") return null;
  if (!statSync(to).isFile() || !to.endsWith(".md")) return "a heading of what is not a page";
  return anchors(readFileSync(to, "utf8")).has(hash) ? null : "no such heading";
}

test("headings become anchors as GitHub makes them", () => {
  assert.equal(slug("Handles in the 3D view"), "handles-in-the-3d-view");
  assert.equal(
    slug("Driving: cmd_vel and the dead-man switch"),
    "driving-cmd_vel-and-the-dead-man-switch",
  );
  assert.equal(slug("Not supported (honest list)"), "not-supported-honest-list");
  assert.equal(slug("`--set` and [links](x.md)"), "--set-and-links");
  assert.equal(slug("[1.7.0] - 2026-12-30"), "170---2026-12-30");
  const a = anchors(
    ["# One", "text", "## Two ##", "```", "# not a heading", "```", "## Two", "### Two"].join("\n"),
  );
  assert.deepEqual([...a], ["one", "two", "two-1", "two-2"]);
});

test("links are found where they are links: not in code, not to other sites", () => {
  const text = [
    'See [the builder](docs/builder.md#editing) and ![a picture](img/a.png "title").',
    "Not `[code](nowhere.md)`, not <https://example.org>, not [a site](https://example.org/x.md).",
    "```",
    "[in a block](nowhere.md)",
    "```",
    "[A [nested] text](#here) and [mail](mailto:someone@example.org).",
  ].join("\n");
  assert.deepEqual(relativeLinks(text), ["docs/builder.md#editing", "img/a.png", "#here"]);
});

test("every relative link of the documentation leads to a file, and to a heading where it names one", (t) => {
  const all = pages();
  for (const must of ["README.md", "CHANGELOG.md", "docs/builder.md", "docs/xacro.md"])
    assert.ok(all.includes(must), `${must} is not among the pages`);
  /** @type {string[]} */
  const problems = [];
  let links = 0;
  for (const page of all)
    for (const target of relativeLinks(readFileSync(`${ROOT}${page}`, "utf8"))) {
      links++;
      const why = broken(page, target);
      if (why !== null) problems.push(`${page}: ${target}: ${why}`);
    }
  t.diagnostic(`${links} relative links in ${all.length} pages`);
  assert.deepEqual(problems, []);
  // The check has something to check, and finds what is wrong when something is.
  assert.ok(links > 150, `${links} links`);
  assert.equal(broken("README.md", "docs/builder.md#no-such-heading-here"), "no such heading");
  assert.equal(broken("README.md", "docs/no-such-page.md"), "no such file");
  assert.equal(broken("docs/builder.md", "#handles-in-the-3d-view"), null);
  assert.equal(
    broken("docs/builder.md", "img/builder-handles-move-light.png#x"),
    "a heading of what is not a page",
  );
  assert.equal(broken("README.md", "../outside.md"), "leaves the repository");
  assert.equal(broken("docs/README.md", "../README.md"), null);
  assert.equal(broken("docs/README.md", ".."), null);
});
