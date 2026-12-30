// One version number: the module that the page and the command line read,
// package.json and its lock file, and the newest entry of the changelog. The
// page takes it from the module: its footer said "Robot Studio 1.0", written
// by hand, from 1.0.0 until 1.6.0.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VERSION } from "../src/core/version.js";

const root = new URL("../", import.meta.url);
const read = (/** @type {string} */ name) => readFileSync(new URL(name, root), "utf8");

test("one version number: the module, package.json, the lock file, the changelog", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.parse(read("package.json")).version, VERSION);
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[""].version, VERSION);
  const newest = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/m.exec(read("CHANGELOG.md"));
  assert.equal(newest?.[1], VERSION);
});

test("the page shows the version of the module: none is written into it by hand", () => {
  const html = read("index.html");
  assert.match(html, /Robot Studio <span id="version"><\/span>/);
  assert.doesNotMatch(html, /Robot Studio v?\d/);
  const app = read("src/ui/app.js");
  assert.match(app, /\$\("version"\)\.textContent = VERSION;/);
  assert.match(app, /document\.title = `Robot Studio \$\{VERSION\}`;/);
});
