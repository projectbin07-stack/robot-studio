// The one-command local launch: a 127.0.0.1-only static server for the page.
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { studioCommand, studioUrl } from "../src/studiocli.js";
import { PAGE_ROOT, SERVED, ownHost, resolveRequest, startServer } from "../src/node/serve.js";
import { main } from "../src/cli.js";

/** Raw GET (no client-side path normalisation). @param {string} url @param {string} path */
const get = (url, path) =>
  new Promise((done, fail) => {
    const u = new URL(url);
    const req = request({ host: u.hostname, port: u.port, path, method: "GET" }, (res) => {
      /** @type {Buffer[]} */
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () =>
        done({
          status: res.statusCode,
          type: String(res.headers["content-type"]),
          body: Buffer.concat(parts).toString("utf8"),
        }),
      );
    });
    req.on("error", fail);
    req.end();
  });

test("studio URL: the page, with the rosbridge address checked and encoded", () => {
  assert.deepEqual(studioUrl("http://127.0.0.1:8000/", undefined), {
    ok: true,
    url: "http://127.0.0.1:8000/",
  });
  const r = studioUrl("http://127.0.0.1:8000/", "192.168.1.20");
  assert.ok(r.ok && r.url === "http://127.0.0.1:8000/?ros=ws%3A%2F%2F192.168.1.20%3A9090%2F");
  const bad = studioUrl("http://127.0.0.1:8000/", "http://robot");
  assert.ok(!bad.ok && /--ros: only ws/.test(bad.reason));
});

/**
 * A request with a Host header and a method of the test's choosing.
 * @param {string} url
 * @param {string} path
 * @param {{ host?: string, method?: string }} [o]
 * @returns {Promise<{ status: number, headers: import("node:http").IncomingHttpHeaders, body: string }>}
 */
const ask = (url, path, o = {}) =>
  new Promise((done, fail) => {
    const u = new URL(url);
    const req = request(
      {
        host: u.hostname,
        port: u.port,
        path,
        method: o.method ?? "GET",
        headers: o.host === undefined ? {} : { host: o.host },
      },
      (res) => {
        /** @type {Buffer[]} */
        const parts = [];
        res.on("data", (c) => parts.push(c));
        res.on("end", () =>
          done({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(parts).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", fail);
    req.end();
  });

/** Paths that are not files of the page, whatever lies there on the disk. */
const NOT_SERVED = [
  "/.git/HEAD",
  "/.git/config",
  "/.github/workflows/ci.yml",
  "/.gitignore",
  "/package.json",
  "/package-lock.json",
  "/node_modules/three/package.json",
  "/README.md",
  "/docs/ros2.md",
  "/tests/studio.test.js",
  "/bin/robot-studio.js",
  "/scripts/serve.js",
  "/src/cli.js",
  "/src/node/serve.js",
  "/src",
  "/src/core",
  "/src/core/",
  "/vendor/",
  "/SRC/core/version.js",
  // ".." in every spelling, also when what it would reach is a file of the page.
  "/src/core/../cli.js",
  "/src/core/../core/version.js",
  "/src/core/%2e%2e/cli.js",
  "/src/core/..%2fcli.js",
  "/src/core/..%5c..%5cpackage.json",
  "/%2e%2e/%2e%2e/secret",
  "/src/%2e%2e/%2e%2e/%2e%2e/x",
  "/vendor/.hidden",
  "/examples/.git/config",
  // Names that are a file of the page to Windows only.
  "/src/core/version.js.",
  "/src/core/version.js%20",
  "/src/core/version.js::$DATA",
  "/src/core\\version.js",
  "/src/core//version.js",
  "/src/core/version.js/",
  "/src/core/CON",
  "/src/core/nul.js",
  "/vendor/COM1",
  "/examples/aux.urdf",
  "//evil.example/index.html",
  "/index.html%00.js",
  "/a%00b",
  "/%E0%A4%A",
  "index.html",
  "",
];

test("only the files of the page are served", () => {
  assert.deepEqual(SERVED, [
    "index.html",
    "styles.css",
    "src/core/",
    "src/ui/",
    "vendor/",
    "examples/",
  ]);
  assert.equal(resolveRequest(PAGE_ROOT, "/"), join(PAGE_ROOT, "index.html"));
  assert.equal(resolveRequest(PAGE_ROOT, "/index.html"), join(PAGE_ROOT, "index.html"));
  assert.equal(resolveRequest(PAGE_ROOT, "/styles.css"), join(PAGE_ROOT, "styles.css"));
  assert.equal(
    resolveRequest(PAGE_ROOT, "/src/core/ros/url.js"),
    join(PAGE_ROOT, "src", "core", "ros", "url.js"),
  );
  assert.equal(
    resolveRequest(PAGE_ROOT, "/vendor/three/build/three.module.js"),
    join(PAGE_ROOT, "vendor", "three", "build", "three.module.js"),
  );
  assert.equal(
    resolveRequest(PAGE_ROOT, "/examples/studio_mecanum/package.xml"),
    join(PAGE_ROOT, "examples", "studio_mecanum", "package.xml"),
  );
  assert.equal(
    resolveRequest(PAGE_ROOT, "/src/ui/a%2Db.js"),
    join(PAGE_ROOT, "src", "ui", "a-b.js"),
  );
  for (const path of NOT_SERVED) assert.equal(resolveRequest(PAGE_ROOT, path), null, path);
  // The server's own names, with or without a port; a name that only starts or ends like one is another site.
  for (const host of [
    "127.0.0.1",
    "127.0.0.1:8000",
    "localhost",
    "localhost:65535",
    "LOCALHOST:8000",
    "[::1]",
    "[::1]:8000",
  ])
    assert.equal(ownHost(host), true, host);
  for (const host of [
    "evil.example",
    "evil.example:8000",
    "127.0.0.1.evil.example",
    "localhost.evil.example:8000",
    "evil-localhost",
    "127.0.0.1:8000:8000",
    "127.0.0.1:999999",
    "127.0.0.1 ",
    "127.0.0.2",
    "0.0.0.0",
    "::1",
    "",
    undefined,
    null,
    ["127.0.0.1"],
  ])
    assert.equal(ownHost(host), false, String(host));
});

test("the server answers to its own names only, with the page's files only", async () => {
  const { server, url, port } = await startServer({ port: 0 });
  try {
    for (const path of [
      "/",
      "/index.html",
      "/styles.css",
      "/src/core/version.js",
      "/?ros=ws%3A%2F%2Fx#y",
    ]) {
      const r = await ask(url, path);
      assert.equal(r.status, 200, path);
      assert.equal(r.headers["x-content-type-options"], "nosniff");
      assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
      assert.equal(r.headers["access-control-allow-origin"], undefined);
      assert.equal(Number(r.headers["content-length"]), Buffer.byteLength(r.body));
    }
    for (const path of NOT_SERVED.filter((p) => p.startsWith("/") && !p.includes("\\"))) {
      const r = await ask(url, path);
      assert.equal(r.status, 404, path);
      assert.equal(r.body, "not found", path);
      assert.equal(r.headers["x-content-type-options"], "nosniff");
    }
    // Another site's page that reaches this server by a name of its own (DNS rebinding).
    for (const host of [
      "evil.example",
      `evil.example:${port}`,
      `127.0.0.1.evil.example:${port}`,
      `localhost.evil.example:${port}`,
    ]) {
      for (const path of ["/", "/src/core/version.js", "/.git/config"]) {
        const r = await ask(url, path, { host });
        assert.equal(r.status, 403, `${host} ${path}`);
        assert.doesNotMatch(r.body, /<html|export/);
      }
    }
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, "LocalHost"])
      assert.equal((await ask(url, "/styles.css", { host })).status, 200, host);
    // Reading only.
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
      const r = await ask(url, "/index.html", { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.allow, "GET, HEAD");
    }
    const head = await ask(url, "/styles.css", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
    assert.ok(Number(head.headers["content-length"]) > 100);
    // A request line that is no path does not stop the server.
    for (const target of ["http://[", "*", "/%", "/\u0000", "//", "/" + "a/".repeat(5000)]) {
      const answer = await new Promise((done) => {
        const s = connect(port, "127.0.0.1", () =>
          s.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`),
        );
        let text = "";
        s.on("data", (c) => (text += c));
        s.on("close", () => done(text));
        s.on("error", () => done(text));
      });
      assert.match(String(answer), /^HTTP\/1\.1 (400|404) /, target.slice(0, 20));
    }
    assert.equal((await ask(url, "/")).status, 200, "the server still answers");
  } finally {
    await new Promise((d) => server.close(() => d(null)));
  }
});

test("studio serves the page on 127.0.0.1 and opens it with the address filled in", async () => {
  /** @type {string[]} */
  const opened = [];
  let out = "";
  const r = await studioCommand(
    ["--port", "0", "--ros", "ws://10.0.0.5:9090"],
    {
      out: (t) => (out += t),
      err: () => {},
    },
    { open: (u) => opened.push(u) },
  );
  assert.ok(typeof r === "object");
  if (typeof r !== "object") return;
  try {
    assert.match(r.url, /^http:\/\/127\.0\.0\.1:\d+\/\?ros=ws%3A%2F%2F10\.0\.0\.5%3A9090%2F$/);
    assert.deepEqual(opened, [r.url]);
    assert.match(out, /Robot Studio is served at http:\/\/127\.0\.0\.1/);
    const page = /** @type {any} */ (await get(r.url, "/"));
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.match(page.body, /<title>Robot Studio<\/title>/);
    const js = /** @type {any} */ (await get(r.url, "/src/core/ros/url.js"));
    assert.equal(js.status, 200);
    assert.match(js.type, /text\/javascript/);
    assert.equal(
      /** @type {any} */ (await get(r.url, "/%2e%2e/%2e%2e/nothing-here.txt")).status,
      404,
    );
    assert.equal(/** @type {any} */ (await get(r.url, "/no-such-file.js")).status, 404);
  } finally {
    await r.close();
  }
});

test("studio: a taken port moves to the next one; usage errors", async () => {
  const a = await startServer({ port: 0 });
  const b = await startServer({ port: a.port, tries: 3 });
  try {
    assert.notEqual(a.port, b.port);
    await assert.rejects(startServer({ port: a.port, tries: 1 }), /EADDRINUSE/);
  } finally {
    await new Promise((d) => a.server.close(() => d(null)));
    await new Promise((d) => b.server.close(() => d(null)));
  }
  let err = "";
  const io = { out: () => {}, err: (/** @type {string} */ t) => (err += t) };
  assert.equal(await studioCommand(["--port", "70000"], io), 3);
  assert.equal(await studioCommand(["--ros", "ftp://x"], io), 3);
  assert.match(err, /--port must be/);
  assert.match(err, /--ros: only ws/);
  let help = "";
  assert.equal(await studioCommand(["--help"], { out: (t) => (help += t), err: () => {} }), 0);
  assert.match(help, /serve Robot Studio from this computer/);
  // Through the main CLI: a usage error is exit code 3.
  const code = await main(["studio", "--port", "x"], {
    out: () => {},
    err: () => {},
    writeFile: () => {},
    exists: () => false,
  });
  assert.equal(code, 3);
});
