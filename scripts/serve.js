// Minimal static file server for local development (ES modules do not load
// from file:// URLs). Serves the page's files (index.html, styles.css,
// src/core, src/ui, vendor, examples: what GitHub Pages serves in
// production) on http://127.0.0.1:8000 (PORT=... to change), and nothing
// else of the repository.
// To use the page with a robot, `robot-studio studio` does the same and opens
// the browser (docs/ros2.md).

import { startServer } from "../src/node/serve.js";

const { url } = await startServer({ port: Number(process.env.PORT ?? 8000) });
console.log(`serving ${url}`);
