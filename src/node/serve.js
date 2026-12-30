// A small static file server for the page (ES modules do not load from
// file:// URLs). Used by `robot-studio studio` (the one-command local launch
// for connecting to a robot) and by scripts/serve.js (development). It
// listens on 127.0.0.1 only: nothing on the network can reach it.
//
// A page of any site that is open in the same browser can, though: it can
// send requests to 127.0.0.1, and a site whose name is made to resolve to
// 127.0.0.1 (DNS rebinding) can read the answers too. So the server answers
// only to its own names, and serves only what the page is made of: not the
// clone's .git folder, its package.json or whatever else lies next to it.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository (or installed package) root: index.html, src/, vendor/, examples/. */
export const PAGE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** @type {Record<string, string>} */
export const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".urdf": "application/xml; charset=utf-8",
  ".xacro": "application/xml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".stl": "model/stl",
  ".obj": "text/plain; charset=utf-8",
  ".dae": "model/vnd.collada+xml",
  ".jpg": "image/jpeg",
  ".zip": "application/zip",
  ".md": "text/markdown; charset=utf-8",
};

/**
 * What the page is made of: two files and four folders, the same that the
 * public site serves (.github/workflows/pages.yml).
 */
export const SERVED = Object.freeze([
  "index.html",
  "styles.css",
  "src/core/",
  "src/ui/",
  "vendor/",
  "examples/",
]);

/** One part of a served path: a plain name. Not "..", not a dot-file, no backslash, colon or space. */
const PART = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;
/** Names that Windows opens as devices in any folder, with any extension. */
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/**
 * Map a request path to a file of the page under root, or null for
 * anything else.
 * @param {string} root
 * @param {string} urlPath the request's pathname (percent-encoded)
 * @returns {string | null}
 */
export function resolveRequest(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded === "/") decoded = "/index.html";
  if (!decoded.startsWith("/")) return null;
  const parts = decoded.slice(1).split("/");
  if (!parts.every((s) => PART.test(s) && !s.endsWith(".") && !DEVICE.test(s))) return null;
  const rel = parts.join("/");
  if (!SERVED.some((s) => (s.endsWith("/") ? rel.startsWith(s) : rel === s))) return null;
  return join(root, ...parts);
}

/**
 * Whether a request's Host header is one of the server's own names. A page
 * of another site that reaches this server through a name of its own
 * (DNS rebinding) sends that name.
 * @param {unknown} host
 */
export function ownHost(host) {
  if (typeof host !== "string") return false;
  return ["127.0.0.1", "localhost", "[::1]"].includes(
    host.replace(/:[0-9]{1,5}$/, "").toLowerCase(),
  );
}

/** Sent with every answer. */
const HEADERS = Object.freeze({
  "cache-control": "no-cache",
  // A file is what its extension says, and only this server's own page embeds it.
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
});

/**
 * Start serving `root` on 127.0.0.1. With `port` 0 the system picks a free
 * port; with `tries` > 1 the next ports are tried when one is taken.
 * @param {{ root?: string, port?: number, tries?: number }} [opts]
 * @returns {Promise<{ server: import("node:http").Server, port: number, url: string }>}
 */
export async function startServer(opts = {}) {
  const root = opts.root ?? PAGE_ROOT;
  const server = createServer(async (req, res) => {
    if (!ownHost(req.headers.host)) {
      res
        .writeHead(403, HEADERS)
        .end("this server answers to 127.0.0.1 and localhost only, from this computer");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { ...HEADERS, allow: "GET, HEAD" }).end();
      return;
    }
    // The path is what comes before "?" or "#"; resolveRequest() refuses the rest.
    const path = resolveRequest(root, (req.url ?? "/").split(/[?#]/)[0]);
    let body = null;
    if (path !== null)
      try {
        body = await readFile(path);
      } catch {
        // not a file of the page
      }
    if (path === null || body === null) {
      res.writeHead(404, HEADERS).end("not found");
      return;
    }
    res.writeHead(200, {
      ...HEADERS,
      "content-type": TYPES[extname(path)] ?? "application/octet-stream",
      "content-length": body.length,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  });
  const first = opts.port ?? 8000;
  const tries = Math.max(1, opts.tries ?? 1);
  for (let k = 0; k < tries; k++) {
    const port = first === 0 ? 0 : first + k;
    const ok = await new Promise((done) => {
      const onError = (/** @type {NodeJS.ErrnoException} */ e) => {
        server.off("listening", onListening);
        if (e.code === "EADDRINUSE" && k + 1 < tries) done(false);
        else done(e);
      };
      const onListening = () => {
        server.off("error", onError);
        done(true);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });
    if (ok === true) {
      const addr = server.address();
      const p = typeof addr === "object" && addr ? addr.port : port;
      return { server, port: p, url: `http://127.0.0.1:${p}/` };
    }
    if (ok !== false) throw ok;
  }
  throw new Error(`ports ${first} to ${first + tries - 1} are all in use`);
}
