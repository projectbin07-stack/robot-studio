#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { main } from "../src/cli.js";
import { printable } from "../src/core/printable.js";

/**
 * A terminal is shown control characters, it is not sent them (names from a
 * model or a recording are printed as they are); a file or a pipe gets the
 * text unchanged.
 * @param {NodeJS.WriteStream} stream
 */
const writer = (stream) => (/** @type {string} */ text) =>
  void stream.write(stream.isTTY ? printable(text) : text);

try {
  process.exitCode = await main(process.argv.slice(2), {
    out: writer(process.stdout),
    err: writer(process.stderr),
    writeFile: (path, data) => writeFileSync(path, data),
    readText: (path) => readFileSync(path, "utf8"),
    mkdir: (path) => mkdirSync(path, { recursive: true }),
    now: () => performance.now(),
    exists: (path) => {
      try {
        readFileSync(path);
        return true;
      } catch {
        return false;
      }
    },
  });
} catch (e) {
  // A file that cannot be written, or a folder that cannot be made, is said
  // in one line with the exit code of a file error (3). Anything else is a
  // defect of Robot Studio and is shown as one.
  if (!(e instanceof Error) || !("syscall" in e)) throw e;
  writer(process.stderr)(`robot-studio: ${e.message}\n`);
  process.exitCode = 3;
}
