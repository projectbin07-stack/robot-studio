// The exit code of the browser check: a network failure on the live site can be retried,
// everything else is a failure.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXIT_FAILED,
  EXIT_NETWORK,
  EXIT_OK,
  exitCodeFor,
  networkFailed,
} from "../scripts/smoke-exit.js";

const LIVE = "https://projectbin07-stack.github.io/robot-studio/?theme=light";
const NET =
  "log: Failed to load resource: net::ERR_CERT_VERIFIER_CHANGED https://projectbin07-stack.github.io/robot-studio/styles.css";
const NOT_FOUND =
  "log: Failed to load resource: the server responded with a status of 404 () https://projectbin07-stack.github.io/robot-studio/styles.css";

test("browser check exit code: no problems is success", () => {
  assert.equal(exitCodeFor(LIVE, [], []), EXIT_OK);
  // An error that broke nothing the check looks at is still reported by the caller as a problem.
  assert.equal(exitCodeFor(LIVE, [], [NET]), EXIT_OK);
});

test("browser check exit code: a fetch that never reached the live site can be retried", () => {
  assert.equal(exitCodeFor(LIVE, ["1 console error(s)"], [NET]), EXIT_NETWORK);
  assert.equal(
    exitCodeFor(
      LIVE,
      ["the 3D view looks blank (1 colours)", "2 console error(s)"],
      ["exception: x", NET],
    ),
    EXIT_NETWORK,
  );
});

test("browser check exit code: faults of the page or the site are failures", () => {
  assert.equal(exitCodeFor(LIVE, ["1 console error(s)"], [NOT_FOUND]), EXIT_FAILED);
  assert.equal(
    exitCodeFor(LIVE, ["1 console error(s)"], ["exception: TypeError: x is undefined"]),
    EXIT_FAILED,
  );
  assert.equal(exitCodeFor(LIVE, ["page shows 9 links, expected 10"], []), EXIT_FAILED);
  // Against a local server nothing is the network's fault.
  const local =
    "log: Failed to load resource: net::ERR_CONNECTION_REFUSED http://127.0.0.1:8000/styles.css";
  for (const url of ["http://127.0.0.1:8000/", "http://localhost:8000/?theme=dark"]) {
    assert.equal(networkFailed(url, [local]), false);
    assert.equal(exitCodeFor(url, ["1 console error(s)"], [local]), EXIT_FAILED);
  }
});
