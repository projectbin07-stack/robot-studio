#!/usr/bin/env node
// Load the page in a headless Chromium-based browser (Chrome in CI, Edge
// locally) over the DevTools protocol, wait until the model is ready,
// check what the page shows, collect console errors and optionally save a
// screenshot. WebGL is rendered by SwiftShader, so no GPU is needed.
//
//   node scripts/browser-smoke.mjs --url http://127.0.0.1:8000/ --expect-links 11 \
//     [--browser path] [--screenshot out.png] [--width 1440] [--height 900] [--mobile]
//     [--builder]           create a mecanum robot from the template through the UI,
//                           edit a parameter, undo it with Ctrl+Z, export URDF and the
//                           ROS 2 package, reload and check the autosave is restored
//     [--gizmo]             the builder's handles in the 3D view, with real mouse events:
//                           drag an arrow (the joint moves along its parent's axis, in
//                           steps, as one undoable edit; what the drag showed is what the
//                           edit gives), Shift, Escape, a click, a finger, an edit that
//                           arrives while a handle is held, the rings (a quarter turn
//                           checked against rotation matrices), a turned parent, the camera
//                           beside the handles, when no handles are shown, and an arrow
//                           that is held when a simulation begins
//     [--inertia]           the Inertia switch of the 3D view on the mecanum example: what
//                           it draws and says, that a box goes with its link, the Details
//                           row, the flag in the link; then in the builder, with real
//                           typing: the chassis's box is the chassis, a new mass keeps it,
//                           a new inertia does not, an inertia that no body has gives none
//     [--edit-model]        click "Edit the open model" (import as an editable robot)
//     [--template id]       create a robot from that template through the UI
//     [--gizmo-shots PREFIX] with --gizmo: save PREFIX-move.png and PREFIX-rotate.png, each
//                           taken while the handle is held
//     [--select-link name]  click a link in the tree before the screenshot
//     [--expect-unfit LIST]  with the Inertia switch on (ib=1 in the URL): the links whose
//                           boxes are red, by the findings that say why, as a comma
//                           separated list ("" for none): an inertial that no body inside
//                           the link's shapes has. With meshes, known only once they are
//                           loaded and measured
//     [--click selector]    then click what the selector matches (may be given more than once)
//     [--gpu]               render with the machine's GPU instead of SwiftShader
//     [--headed]            open a visible window (with --gpu: a normal browser frame rate)
//     [--sim]               open the simulation through the UI, drive the selected route
//                           (--sim-route, default demo; --sim-world, default office) for
//                           --sim-seconds of simulated time (default 12) at --sim-speed
//                           (default 2), then check the robot moved, the error measures
//                           filled in and the plots drew; reports fps and step time
//     [--sim-interact]      then strafe with the Q key, draw a box in the world editor,
//                           change a setting and download the recording
//     [--ros URL]           connect the ROS 2 panel to a rosbridge server (the fake one in
//                           CI), wait for scans, opt in to driving, hold W, release, blur;
//                           with --ros-log FILE (the fake server's log) check the Twists
//                           (--ros-keep-armed: leave driving armed, for a screenshot)
//     [--allow-local-network] turn off Chromium's Local Network Access check (a public
//                           https page connecting to a rosbridge server on localhost)
//     [--grant-local-network] grant the page's origin the Local Network Access permission
//                           through DevTools (what clicking "Allow" in the browser's prompt
//                           does), instead of turning the check off
//     [--replay FILE]       open a recording .zip in the ROS 2 panel, replay it, compare it
//                           with the simulator
//     [--axe]               run axe-core (vendored) on the page at the end, WCAG 2.1 A and AA
//                           rules; --axe-report FILE writes the violations as JSON;
//                           --axe-max N fails when more than N rules are violated (default 0)
//     [--theme light|dark]  force the colour scheme (prefers-color-scheme) before loading
//     [--tour]              first visit: the "Start here" panel is shown; run the guided
//                           example's four steps with the keyboard and check what each did
//                           (--shots PREFIX saves PREFIX-welcome.png and PREFIX-tour-N.png)
//     [--close-welcome]     close the "Start here" panel first (for screenshots of a panel)
//     [--keyboard]          operate the page with the keyboard only (real key events): tree
//                           (arrows, Enter), a joint slider (arrows), the view toolbar
//                           (Enter), the Simulate and ROS 2 panels (Enter, typing); checks
//                           that each focused control shows a focus outline
//
// Exit code 0 when the page reached "ready", showed the expected number of
// links, drew something with WebGL and logged no console errors; 75 when a check of a
// remote site failed because a resource could not be fetched at all (see smoke-exit.js),
// which the caller may retry; 1 for every other failure.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { EXIT_NETWORK, exitCodeFor } from "./smoke-exit.js";
import {
  axisAngle,
  mul3,
  rpyToMatrix,
  transpose3,
} from "../vendor/urdf-inspector/src/core/math.js";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:8000/" },
    browser: { type: "string" },
    screenshot: { type: "string" },
    width: { type: "string", default: "1440" },
    height: { type: "string", default: "900" },
    mobile: { type: "boolean", default: false },
    "expect-links": { type: "string" },
    "expect-summary": { type: "string" },
    "expect-unfit": { type: "string" },
    "user-data-dir": { type: "string" },
    upload: { type: "string" },
    builder: { type: "boolean", default: false },
    gizmo: { type: "boolean", default: false },
    "gizmo-shots": { type: "string" },
    inertia: { type: "boolean", default: false },
    click: { type: "string", multiple: true },
    "select-link": { type: "string" },
    template: { type: "string" },
    "edit-model": { type: "boolean", default: false },
    sim: { type: "boolean", default: false },
    gpu: { type: "boolean", default: false },
    headed: { type: "boolean", default: false },
    "sim-route": { type: "string", default: "demo" },
    "sim-world": { type: "string", default: "office" },
    "sim-seconds": { type: "string", default: "12" },
    "sim-speed": { type: "string", default: "2" },
    "sim-layers": { type: "string", default: "" },
    "sim-interact": { type: "boolean", default: false },
    ros: { type: "string" },
    "ros-log": { type: "string" },
    "ros-keep-armed": { type: "boolean", default: false },
    "allow-local-network": { type: "boolean", default: false },
    "grant-local-network": { type: "boolean", default: false },
    replay: { type: "string" },
    axe: { type: "boolean", default: false },
    keyboard: { type: "boolean", default: false },
    tour: { type: "boolean", default: false },
    shots: { type: "string" },
    "close-welcome": { type: "boolean", default: false },
    "axe-report": { type: "string" },
    "axe-max": { type: "string", default: "0" },
    "max-open-ms": { type: "string" },
    theme: { type: "string" },
    timeout: { type: "string", default: "60000" },
  },
});

const candidates = [
  values.browser,
  process.env.BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
].filter((x) => typeof x === "string" && x !== "");
const browser = candidates.find((c) => existsSync(/** @type {string} */ (c)));
if (!browser) {
  console.error("no Chrome, Chromium or Edge found; pass --browser");
  process.exit(3);
}

const ownProfile = !values["user-data-dir"];
const profile = values["user-data-dir"] ?? mkdtempSync(join(process.env.TMP ?? tmpdir(), "smoke-"));
const args = [
  ...(values.headed ? [] : ["--headless=new"]),
  ...(values.gpu
    ? ["--enable-gpu", "--use-angle=default"]
    : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]),
  "--ignore-gpu-blocklist",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--hide-scrollbars",
  // Without these, a headless window can be treated as hidden and get only a
  // few animation frames per second.
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--disable-background-timer-throttling",
  // Chromium blocks a public https page from reaching localhost / private addresses
  // (Local Network Access) unless the user allows it; for screenshots of the live site
  // connected to a local fake rosbridge server, turn that check off.
  ...(values["allow-local-network"] ? ["--disable-features=LocalNetworkAccessChecks"] : []),
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  ...(process.platform === "linux" ? ["--no-sandbox"] : []),
  "about:blank",
];
const proc = spawn(/** @type {string} */ (browser), args, { stdio: "ignore" });

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function devtoolsPort() {
  const file = join(profile, "DevToolsActivePort");
  for (let k = 0; k < 200; k++) {
    if (existsSync(file)) {
      const port = readFileSync(file, "utf8").split("\n")[0];
      if (port) return port;
    }
    await sleep(100);
  }
  throw new Error("the browser did not open a DevTools port");
}

let exitCode = 1;
try {
  const port = await devtoolsPort();
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
  const pending = new Map();
  /** @type {string[]} */
  const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(msg.error.message));
      else p?.resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error")
      errors.push(
        `console.error: ${msg.params.args.map((/** @type {any} */ a) => a.value ?? a.description).join(" ")}`,
      );
    if (msg.method === "Runtime.exceptionThrown")
      errors.push(
        `exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`,
      );
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error")
      errors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`);
  };
  /**
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId]
   * @returns {Promise<any>}
   */
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  /** @param {string} m @param {object} [p] */
  const s = (m, p) => send(m, p, sessionId);
  await s("Page.enable");
  // The new tab must be in front: a hidden tab gets no animation frames.
  await s("Page.bringToFront");
  await s("Emulation.setFocusEmulationEnabled", { enabled: true });
  await s("Runtime.enable");
  await s("Log.enable");
  const width = Number(values.width);
  const height = Number(values.height);
  await s("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: values.mobile ? 2 : 1,
    mobile: values.mobile,
  });
  /** @type {string | null} */
  let granted = null;
  if (values["grant-local-network"]) {
    const origin = new URL(values.url).origin;
    // Chromium's permission names changed: "localNetworkAccess" until 144,
    // then "localNetwork" (private addresses) and "loopbackNetwork" (127.0.0.1).
    for (const names of [["loopbackNetwork", "localNetwork"], ["localNetworkAccess"]]) {
      try {
        await send("Browser.grantPermissions", { origin, permissions: names });
        granted = names.join("+");
        break;
      } catch {
        // try the older name
      }
    }
    // A browser without Local Network Access has nothing to grant (and nothing to block).
    if (granted === null) granted = "none (this browser has no local network permission)";
  }
  if (values.theme === "light" || values.theme === "dark")
    await s("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: values.theme }],
    });
  await s("Page.navigate", { url: values.url });

  /** @param {string} expr */
  const evaluate = async (expr) => {
    const r = await s("Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw new Error(
        `page evaluation failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
      );
    return r.result.value;
  };
  const deadline = Date.now() + Number(values.timeout);
  /** @type {number | null} */
  let openMs = null;
  let st = "";
  if (values.upload) {
    // Wait for the default example, then open the given file through the file input.
    while (Date.now() < deadline && (await evaluate("document.body?.dataset.state")) !== "ready")
      await sleep(250);
    await evaluate("document.body && (document.body.dataset.state = 'uploading')");
    const { root } = await s("DOM.getDocument");
    const { nodeId } = await s("DOM.querySelector", { nodeId: root.nodeId, selector: "#file" });
    // Open time: from handing the file to the page until the model and all its
    // meshes are shown (the page records performance.now() at "ready").
    const t0 = await evaluate("performance.now()");
    await s("DOM.setFileInputFiles", { nodeId, files: [resolve(values.upload)] });
    while (
      Date.now() < deadline &&
      (await evaluate("document.body?.dataset.state")) === "uploading"
    )
      await sleep(50);
    while (
      Date.now() < deadline &&
      !["ready", "error"].includes(await evaluate("document.body?.dataset.state"))
    )
      await sleep(50);
    openMs = Math.round(Number(await evaluate("document.body.dataset.readyAt")) - t0);
  }
  while (Date.now() < deadline) {
    st = await evaluate("document.body ? document.body.dataset.state : ''");
    if (st === "ready" || st === "error") break;
    await sleep(250);
  }
  /** @type {Record<string, unknown>} */
  const builder = {};
  /** @type {string[]} */
  const builderProblems = [];
  if (values.builder && st === "ready") {
    await runBuilder(s, evaluate, builder, builderProblems, profile, deadline);
  }
  /** @type {Record<string, unknown>} */
  const gizmo = {};
  if (values.gizmo && st === "ready") await runGizmo(s, evaluate, gizmo, builderProblems, deadline);
  /** @type {Record<string, unknown>} */
  const inertia = {};
  if (values.inertia && st === "ready")
    await runInertia(s, evaluate, inertia, builderProblems, deadline);
  if (values["edit-model"] && st === "ready") {
    await clickSelector(s, evaluate, "#btn-edit-model");
    while (Date.now() < deadline) {
      if (
        (await evaluate("document.body.classList.contains('editing')")) &&
        (await evaluate("document.body.dataset.state")) === "ready"
      )
        break;
      await sleep(100);
    }
    await sleep(500);
  }
  if (values.template && st === "ready") {
    // A new editing session starts at version 0, so also accept the switch to editing.
    const was = await evaluate(
      "[Number(document.body.dataset.version || 0), document.body.classList.contains('editing')]",
    );
    await evaluate(
      `(() => { const t = document.getElementById('template'); t.value = ${JSON.stringify(values.template)}; t.dispatchEvent(new Event('change')); })()`,
    );
    await clickSelector(s, evaluate, "#btn-create");
    while (Date.now() < deadline) {
      const [v, editing] = await evaluate(
        "[Number(document.body.dataset.version || 0), document.body.classList.contains('editing')]",
      );
      const changed = v !== was[0] || (editing && !was[1]);
      if (changed && (await evaluate("document.body.dataset.state")) === "ready") break;
      await sleep(100);
    }
  }
  /** @type {Record<string, unknown>} */
  const sim = {};
  /** @type {string[]} */
  const simProblems = [];
  if (values.sim && st === "ready") await runSim(s, evaluate, sim, simProblems, deadline);
  /** @type {Record<string, unknown>} */
  const ros = {};
  if (values.ros && st === "ready") await runRos(s, evaluate, ros, simProblems, deadline);
  if (values.replay && st === "ready") await runReplay(s, evaluate, ros, simProblems, deadline);
  /** @type {Record<string, unknown>} */
  const tour = {};
  if (values.tour && st === "ready") await runTour(s, evaluate, tour, simProblems, deadline);
  if (values["close-welcome"])
    await evaluate(
      "(() => { const b = document.getElementById('welcome-close'); if (b && !document.getElementById('welcome').hidden) b.click(); })()",
    );
  /** @type {Record<string, unknown>} */
  const kb = {};
  if (values.keyboard && st === "ready") await runKeyboard(s, evaluate, kb, simProblems, deadline);
  if (values["select-link"]) {
    await clickSelector(s, evaluate, `#tree .t-link[data-link="${values["select-link"]}"]`);
    await sleep(300);
  }
  for (const selector of values.click ?? []) {
    await clickSelector(s, evaluate, selector);
    await sleep(300);
  }
  await sleep(800); // let the last frame (textures, shadows) render
  const report = await evaluate(`(() => {
    const c = document.querySelector('#view canvas');
    let distinct = 0;
    if (c) {
      const t = document.createElement('canvas');
      t.width = 64; t.height = 64;
      const g = t.getContext('2d');
      g.drawImage(c, 0, 0, 64, 64);
      const d = g.getImageData(0, 0, 64, 64).data;
      const seen = new Set();
      for (let i = 0; i < d.length; i += 4) seen.add((d[i] >> 3) + ',' + (d[i+1] >> 3) + ',' + (d[i+2] >> 3));
      distinct = seen.size;
    }
    return {
      state: document.body.dataset.state,
      links: document.body.dataset.links,
      status: document.getElementById('status').textContent,
      summary: document.getElementById('summary').textContent,
      findings: document.querySelectorAll('#findings .finding').length,
      // An inertial that no body inside the link's shapes has: what is said, and what is drawn.
      unfit: [...document.querySelectorAll('#findings .finding')]
        .filter((f) => ['com-outside-shapes', 'inertia-exceeds-shapes'].includes(f.querySelector('code').textContent))
        .map((f) => f.querySelector('code').textContent + ': ' + f.querySelector('p').textContent),
      inertiaShown: document.body.dataset.inertia ? JSON.parse(document.body.dataset.inertia) : null,
      inertiaNote: document.getElementById('hint-inertia').hidden ? null : document.getElementById('hint-inertia').textContent,
      inertiaRow: (() => { const dt = [...document.querySelectorAll('#details dt')].find((e) => e.textContent === 'Inertia as a box'); return dt ? dt.nextElementSibling.textContent : null; })(),
      treeLinks: document.querySelectorAll('#tree .t-link').length,
      sliders: document.querySelectorAll('#joints input[type=range]').length,
      webglColours: distinct,
    };
  })()`);
  if (values.axe) report.axe = await runAxe(evaluate);
  if (openMs !== null) report.openMs = openMs;
  if (granted !== null) report.grantedPermissions = granted;
  report.browser = version.Browser;
  report.consoleErrors = errors;
  if (values.builder) report.builder = builder;
  if (values.gizmo) report.gizmo = gizmo;
  if (values.inertia) report.inertia = inertia;
  if (values.sim) report.sim = sim;
  if (values.ros || values.replay) report.ros = ros;
  if (values.keyboard) report.keyboard = kb;
  if (values.tour) report.tour = tour;
  if (values.screenshot) {
    // On a phone the 3D view is at the top of the page; scenarios may have scrolled away from it.
    if (values.mobile) await evaluate("window.scrollTo(0, 0)");
    const shot = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(values.screenshot, Buffer.from(shot.data, "base64"));
    report.screenshot = values.screenshot;
  }
  console.log(JSON.stringify(report, null, 2));
  const problems = [];
  if (report.state !== "ready") problems.push(`page state is '${report.state}', expected 'ready'`);
  if (values["expect-links"] && report.links !== values["expect-links"])
    problems.push(`page shows ${report.links} links, expected ${values["expect-links"]}`);
  if (values["expect-links"] && String(report.treeLinks) !== values["expect-links"])
    problems.push(`tree shows ${report.treeLinks} links, expected ${values["expect-links"]}`);
  if (values["expect-summary"] && !report.summary.includes(values["expect-summary"]))
    problems.push(`summary '${report.summary}' does not contain '${values["expect-summary"]}'`);
  if (values["expect-unfit"] !== undefined) {
    const want = values["expect-unfit"].split(",").filter(Boolean).sort();
    const said = /** @type {string[]} */ (report.unfit)
      .map((t) => / of link '([^']*)'/.exec(t)?.[1] ?? t)
      .sort();
    if (JSON.stringify([...new Set(said)]) !== JSON.stringify(want))
      problems.push(
        `the findings name ${said.join(", ") || "no link"} as unfit, expected ${want.join(", ") || "none"}`,
      );
    const shown = /** @type {{ boxes: number, unfit: number } | null} */ (report.inertiaShown);
    if (!shown) problems.push("--expect-unfit needs the Inertia switch on (ib=1)");
    else if (shown.unfit !== want.length)
      problems.push(`${shown.unfit} boxes are red, expected ${want.length}`);
    const note = String(report.inertiaNote ?? "");
    const sentence =
      want.length === 0
        ? null
        : want.length === 1
          ? "Red: 1 box that no body inside its link's shapes can have (see the findings)."
          : `Red: ${want.length} boxes that no body inside their links' shapes can have (see the findings).`;
    if (sentence ? !note.includes(sentence) : note.includes("Red:"))
      problems.push(
        `the sentence under the view is '${note}', expected ${sentence ? `'${sentence}' in it` : "no word of red boxes"}`,
      );
    // The details of the selected link say it too, of a box that is red.
    const picked = values["select-link"];
    const rowText = /** @type {string | null} */ (report.inertiaRow);
    const SAID = ", which no body inside the link's shapes has (see the findings)";
    if (picked && rowText !== null && rowText.endsWith(SAID) !== want.includes(picked))
      problems.push(`the details of ${picked} say '${rowText}' of its inertia box`);
    if (picked && want.includes(picked) && rowText === null)
      problems.push(`the details of ${picked} have no row on its inertia box`);
  }
  if (report.webglColours < 12)
    problems.push(`the 3D view looks blank (${report.webglColours} colours)`);
  if (errors.length > 0) problems.push(`${errors.length} console error(s)`);
  if (values["max-open-ms"] && !(openMs !== null && openMs <= Number(values["max-open-ms"])))
    problems.push(`open took ${openMs} ms, budget ${values["max-open-ms"]} ms`);
  if (values.axe) {
    const a = /** @type {{ violations: { id: string, nodes: number }[] }} */ (report.axe);
    if (a.violations.length > Number(values["axe-max"]))
      problems.push(
        `axe: ${a.violations.length} rule(s) violated (${a.violations.map((v) => `${v.id} x${v.nodes}`).join(", ")})`,
      );
  }
  problems.push(...builderProblems, ...simProblems);
  for (const p of problems) console.error(`FAIL: ${p}`);
  exitCode = exitCodeFor(values.url, problems, errors);
  if (exitCode === EXIT_NETWORK)
    console.error(
      "The network failed while the page was loading (exit 75): this check can be run again.",
    );
  ws.close();
} catch (e) {
  console.error(e);
} finally {
  proc.kill();
  if (process.platform === "win32") {
    // Edge on Windows hands over to a new browser process, so killing the one
    // we started leaves the browser, its renderers and its GPU process running
    // (a software-rendering GPU process keeps a core busy). End every process
    // started with this run's profile directory, and nothing else.
    const dir = profile.replace(/'/g, "''");
    spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${dir}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: "ignore" },
    );
  }
  await sleep(500);
  try {
    if (ownProfile) rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // the browser may still hold files on Windows; the folder is in TMP
  }
  process.exit(exitCode);
}

/**
 * Keyboard only: real key events through DevTools, focus checked after each.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runKeyboard(s, evaluate, out, problems, deadline) {
  /** @type {Record<string, [string, number]>} key -> [code, key code] */
  const KEYS = {
    ArrowDown: ["ArrowDown", 40],
    ArrowUp: ["ArrowUp", 38],
    ArrowRight: ["ArrowRight", 39],
    ArrowLeft: ["ArrowLeft", 37],
    Enter: ["Enter", 13],
    " ": ["Space", 32],
    Tab: ["Tab", 9],
    Home: ["Home", 36],
  };
  const key = async (/** @type {string} */ k) => {
    const [code, kc] = KEYS[k];
    await pressKey(s, k, code, kc, 0);
    await sleep(60);
  };
  /** What has the focus, and does it show an outline? */
  const focus = () =>
    evaluate(`(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return { what: "body", outline: false };
      const cs = getComputedStyle(e);
      const what = e.id ? "#" + e.id : e.tagName.toLowerCase() + (e.dataset.link ? "[" + e.dataset.link + "]" : e.dataset.joint ? "[" + e.dataset.joint + "]" : e.dataset.geometry ? "[" + e.dataset.geometry + "]" : "");
      let shown = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 1;
      // a visually hidden file input shows its focus on the label after it
      if (!shown && e.classList.contains("file-sr") && e.nextElementSibling)
        shown = getComputedStyle(e.nextElementSibling).outlineStyle !== "none";
      return { what, outline: shown };
    })()`);
  /** @param {string} label */
  const expectOutline = async (label) => {
    const f = await focus();
    if (!f.outline) problems.push(`keyboard: ${label}: ${f.what} has no visible focus outline`);
    return f;
  };
  // 1. The tree: one Tab stop, arrows move, Enter selects.
  await evaluate("document.activeElement && document.activeElement.blur()");
  await evaluate(`document.querySelector('#tree [role=treeitem][tabindex="0"]').focus()`);
  out.treeStops = await evaluate(`document.querySelectorAll('#tree [tabindex="0"]').length`);
  if (out.treeStops !== 1) problems.push(`keyboard: the tree has ${out.treeStops} Tab stops`);
  await key("ArrowDown");
  await key("ArrowDown");
  out.treeFocus = (await expectOutline("tree")).what;
  await key("Enter");
  await sleep(200);
  out.treeSelected = await evaluate(
    `(() => { const b = document.querySelector('#tree [aria-selected="true"]'); return b ? b.textContent : null; })()`,
  );
  if (!out.treeSelected) problems.push("keyboard: Enter in the tree selected nothing");
  out.details = await evaluate("document.getElementById('details-title').textContent");
  await key("ArrowLeft");
  out.treeParent = (await focus()).what;
  // 2. A joint slider.
  const hasSlider = await evaluate(
    "!!document.querySelector('#joints input[type=range]:not(:disabled)')",
  );
  if (hasSlider) {
    await evaluate("document.querySelector('#joints input[type=range]:not(:disabled)').focus()");
    const before = await evaluate(
      "document.querySelector('#joints input[type=range]:not(:disabled)').value",
    );
    // A slider already at its upper limit moves with ArrowLeft instead.
    const atMax = await evaluate(
      "(() => { const e = document.querySelector('#joints input[type=range]:not(:disabled)'); return Number(e.value) >= Number(e.max); })()",
    );
    for (let i = 0; i < 5; i++) await key(atMax ? "ArrowLeft" : "ArrowRight");
    await expectOutline("slider");
    const after = await evaluate(
      "document.querySelector('#joints input[type=range]:not(:disabled)').value",
    );
    out.slider = { before: Number(before), after: Number(after) };
    if (Number(after) === Number(before))
      problems.push("keyboard: the arrow keys did not move a joint slider");
  }
  // 3. The view toolbar.
  await evaluate("document.querySelector('[data-geometry=collision]').focus()");
  await key("Enter");
  await expectOutline("view toolbar");
  out.collisionPressed = await evaluate(
    "document.querySelector('[data-geometry=collision]').getAttribute('aria-pressed')",
  );
  if (out.collisionPressed !== "true")
    problems.push("keyboard: Enter on Collision did not switch the view");
  await evaluate("document.querySelector('[data-geometry=visual]').focus()");
  await key(" ");
  // 4. Tab from the toolbar reaches the next control (no keyboard trap).
  await key("Tab");
  out.afterToolbarTab = (await focus()).what;
  // 5. The Simulate panel: open it and start the simulation with Enter.
  await evaluate("document.querySelector('#p-sim > summary').focus()");
  await key("Enter");
  await expectOutline("Simulate summary");
  await key("Tab");
  out.simTab = (await expectOutline("Simulate panel")).what;
  if (out.simTab !== "#sim-open")
    problems.push(`keyboard: Tab after the Simulate summary reached ${out.simTab}`);
  await key("Enter");
  while (Date.now() < deadline && (await evaluate("document.body.dataset.sim")) !== "running")
    await sleep(200);
  out.sim = await evaluate("document.body.dataset.sim");
  if (out.sim !== "running")
    problems.push("keyboard: Enter on 'Simulate this robot' did not start it");
  await evaluate("document.getElementById('sim-close').focus()");
  await key("Enter");
  await sleep(500);
  out.afterSimClose = await evaluate(`(() => {
    const c = document.querySelector('#view canvas');
    const t = document.createElement('canvas'); t.width = 64; t.height = 64;
    const g = t.getContext('2d'); g.drawImage(c, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data; const seen = new Set();
    for (let i = 0; i < d.length; i += 4) seen.add((d[i] >> 3) + ',' + (d[i+1] >> 3) + ',' + (d[i+2] >> 3));
    return seen.size;
  })()`);
  // Closing the simulation brings the camera back to the model (it was left in the world).
  if (!(Number(out.afterSimClose) >= 12))
    problems.push(
      `keyboard: the 3D view is empty after closing the simulation (${out.afterSimClose} colours)`,
    );
  // 6. The ROS 2 panel: open it, type an address, reach Connect.
  await evaluate("document.querySelector('#p-ros > summary').focus()");
  await key("Enter");
  await key("Tab");
  const rosFocus = await expectOutline("ROS 2 panel");
  if (rosFocus.what !== "#ros-url")
    problems.push(`keyboard: Tab in the ROS 2 panel reached ${rosFocus.what}`);
  await s("Input.insertText", { text: "ws://127.0.0.1:1" });
  await key("Tab");
  out.rosTab = (await expectOutline("ROS 2 connect")).what;
  if (out.rosTab !== "#ros-connect")
    problems.push(`keyboard: Tab after the address reached ${out.rosTab}`);
  await evaluate("document.querySelector('#p-ros').open = false");
}

/**
 * Save a screenshot of the page as it is now.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {string} file
 */
async function shot(s, file) {
  await sleep(600);
  const r = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(file, Buffer.from(r.data, "base64"));
}

/**
 * The first-run panel and the guided example, with the keyboard.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runTour(s, evaluate, out, problems, deadline) {
  const enter = () => pressKey(s, "Enter", "Enter", 13, 0);
  out.welcome = await evaluate("document.body.dataset.welcome");
  if (out.welcome !== "open") {
    problems.push(`tour: the Start here panel is '${out.welcome}' on a first visit`);
    return;
  }
  out.cards = await evaluate(
    "[...document.querySelectorAll('#welcome .wcard h3')].map((h) => h.textContent)",
  );
  if (values.shots) await shot(s, `${values.shots}-welcome.png`);
  await evaluate("document.getElementById('welcome-start').focus()");
  await enter();
  /** @type {Record<string, unknown>[]} */
  const steps = [];
  for (let k = 1; k <= 4; k++) {
    while (
      Date.now() < deadline &&
      ((await evaluate("document.body.dataset.tourStep")) !== String(k) ||
        (await evaluate("document.getElementById('tour-status').textContent")) !== "")
    )
      await sleep(150);
    await sleep(k === 3 ? 4000 : 500); // let the simulation drive a little before the picture
    const d = await evaluate(`({
      title: document.getElementById('tour-title').textContent,
      editing: document.body.classList.contains('editing'),
      sim: document.body.dataset.sim ?? null,
      rosOpen: document.getElementById('p-ros').open,
      focus: document.activeElement && (document.activeElement.id || document.activeElement.getAttribute('role')),
      links: document.body.dataset.links,
    })`);
    steps.push(d);
    if (values.shots) await shot(s, `${values.shots}-tour-${k}.png`);
    if (k < 4) {
      await evaluate("document.getElementById('tour-next').focus()");
      await enter();
    }
  }
  out.steps = steps;
  const [a, b, c, d] = /** @type {any[]} */ (steps);
  if (!a || a.links !== "11") problems.push(`tour step 1: example not open (${a?.links} links)`);
  if (!b || !b.editing || b.links !== "10")
    problems.push("tour step 2: no robot from the template");
  if (!c || c.sim !== "running") problems.push(`tour step 3: simulation '${c?.sim}'`);
  if (!d || !d.rosOpen || d.sim === "running")
    problems.push("tour step 4: the ROS 2 panel is not open or the simulation still runs");
  await evaluate("document.getElementById('tour-next').focus()");
  await enter();
  await sleep(200);
  out.afterFinish = await evaluate("document.body.dataset.welcome");
  if (out.afterFinish !== "closed") problems.push("tour: Finish did not close the panel");
}

/**
 * Inject the vendored axe-core and run the WCAG 2.1 A/AA rules on the page.
 * @param {(expr: string) => Promise<any>} evaluate
 */
async function runAxe(evaluate) {
  const src = readFileSync(new URL("../vendor/axe-core/axe.min.js", import.meta.url), "utf8");
  await evaluate(`${src};\nundefined`);
  const r = await evaluate(`axe.run(document, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    resultTypes: ["violations"],
  }).then((r) => ({
    version: axe.version,
    passes: r.passes.length,
    incomplete: r.incomplete.length,
    violations: r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 8).map((n) => n.target.join(" ") + (n.failureSummary ? " :: " + n.failureSummary.split(String.fromCharCode(10)).slice(1, 2).join(" ").trim() : "")),
    })),
  }))`);
  if (values["axe-report"]) writeFileSync(values["axe-report"], JSON.stringify(r, null, 2));
  return {
    version: r.version,
    violations: r.violations.map((/** @type {any} */ v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes,
    })),
    nodes: r.violations.reduce((/** @type {number} */ a, /** @type {any} */ v) => a + v.nodes, 0),
  };
}

/**
 * The live robot: connect, wait for data, drive with the keyboard through the
 * dead-man switch, release, then lose focus.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runRos(s, evaluate, out, problems, deadline) {
  const ds = () => evaluate("({ ...document.body.dataset })");
  await evaluate("document.getElementById('p-ros').open = true");
  await evaluate(
    `(() => { const i = document.getElementById('ros-url'); i.value = ${JSON.stringify(values.ros)}; })()`,
  );
  out.beforeClick = (await ds()).ros ?? "not connected";
  await clickSelector(s, evaluate, "#ros-connect");
  while (Date.now() < deadline) {
    const d = await ds();
    if (d.ros === "open" && Number(d.rosScans ?? 0) >= 5) break;
    await sleep(200);
  }
  let d = await ds();
  out.connected = d.ros;
  out.scans = Number(d.rosScans ?? 0);
  if (d.ros !== "open") problems.push(`ROS: connection state '${d.ros}'`);
  if (Number(out.scans) < 5) problems.push(`ROS: only ${out.scans} scans shown`);
  out.badge = await evaluate("document.getElementById('hud-badge').textContent");
  if (!String(out.badge).includes("LIVE")) problems.push(`ROS: HUD badge '${out.badge}'`);
  out.topics = await evaluate("document.getElementById('ros-topics').innerText");
  // Arming without the confirmation does nothing.
  await clickSelector(s, evaluate, "#ros-arm");
  d = await ds();
  if (d.rosDrive !== "disarmed")
    problems.push(`ROS: armed without the confirmation (${d.rosDrive})`);
  await evaluate("document.getElementById('ros-drive-confirm').checked = true");
  await clickSelector(s, evaluate, "#ros-arm");
  await sleep(200);
  d = await ds();
  out.armed = d.rosDrive;
  if (d.rosDrive !== "armed") problems.push(`ROS: not armed after the opt-in (${d.rosDrive})`);
  out.banner = await evaluate("document.getElementById('drive-banner').innerText");
  await evaluate("document.activeElement && document.activeElement.blur()");
  const key = { key: "w", code: "KeyW", windowsVirtualKeyCode: 87, nativeVirtualKeyCode: 87 };
  await s("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
  for (let i = 0; i < 8; i++) {
    await s("Input.dispatchKeyEvent", { type: "rawKeyDown", autoRepeat: true, ...key });
    await sleep(100);
  }
  out.whileHeld = (await ds()).rosDrive;
  out.bannerDriving = await evaluate("document.getElementById('drive-banner').innerText");
  await s("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  await sleep(400);
  d = await ds();
  out.afterRelease = d.rosDrive;
  out.sent = Number(d.rosSent);
  if (out.whileHeld !== "driving") problems.push(`ROS: holding W did not drive (${out.whileHeld})`);
  if (d.rosDrive !== "armed") problems.push(`ROS: still '${d.rosDrive}' after the release`);
  // Hold again, then the window loses focus.
  await s("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
  await sleep(300);
  await evaluate("window.dispatchEvent(new Event('blur'))");
  await sleep(300);
  out.afterBlur = (await ds()).rosDrive;
  if (out.afterBlur !== "armed") problems.push(`ROS: not stopped after blur (${out.afterBlur})`);
  await s("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  if (!values["ros-keep-armed"]) await clickSelector(s, evaluate, "#ros-disarm");
  await sleep(300);
  out.afterStop = (await ds()).rosDrive;
  if (values["ros-log"]) {
    const log = readFileSync(values["ros-log"], "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));
    const tw = log.filter((e) => e.op === "publish" && e.topic === "/cmd_vel");
    const moves = tw.filter((e) => e.msg.linear.x > 0);
    const zeros = tw.filter((e) => e.msg.linear.x === 0 && e.msg.angular.z === 0);
    out.cmdVel = {
      messages: tw.length,
      moving: moves.length,
      zero: zeros.length,
      maxVx: Math.max(0, ...moves.map((e) => e.msg.linear.x)),
    };
    // Gaps from the last moving command to the next zero (release, then blur), in ms on the server.
    /** @type {number[]} */
    const stops = [];
    for (let i = 1; i < tw.length; i++)
      if (tw[i].msg.linear.x === 0 && tw[i - 1].msg.linear.x > 0)
        stops.push(Number((tw[i].t - tw[i - 1].t).toFixed(1)));
    out.stopGapsMs = stops;
    if (!log.some((e) => e.op === "advertise" && e.topic === "/cmd_vel"))
      problems.push("ROS: /cmd_vel never advertised");
    if (moves.length < 3)
      problems.push(`ROS: only ${moves.length} moving Twists reached the server`);
    if (stops.length < 2)
      problems.push(`ROS: ${stops.length} stop(s) after moving Twists, expected 2 (release, blur)`);
    if (tw.length && tw[tw.length - 1].msg.linear.x !== 0)
      problems.push("ROS: the last Twist was not zero");
    const firstMove = log.findIndex((e) => e.op === "publish" && e.topic === "/cmd_vel");
    const armedAt = log.findIndex((e) => e.op === "advertise" && e.topic === "/cmd_vel");
    if (firstMove >= 0 && firstMove < armedAt) problems.push("ROS: a Twist before the opt-in");
  }
}

/**
 * A recording replayed in the ROS 2 panel and compared with the simulator.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runReplay(s, evaluate, out, problems, deadline) {
  await evaluate("document.getElementById('p-ros').open = true");
  const { root } = await s("DOM.getDocument");
  const { nodeId } = await s("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: "#ros-replay-file",
  });
  await s("DOM.setFileInputFiles", {
    nodeId,
    files: [resolve(/** @type {string} */ (values.replay))],
  });
  await evaluate("document.getElementById('ros-replay-speed').value = '4'");
  while (
    Date.now() < deadline &&
    Number((await evaluate("document.body.dataset.replayT")) ?? 0) < 6
  )
    await sleep(200);
  out.replayT = Number(await evaluate("document.body.dataset.replayT"));
  out.replayScans = Number(await evaluate("document.body.dataset.replayScans"));
  out.badge = await evaluate("document.getElementById('hud-badge').textContent");
  out.hud = await evaluate("document.getElementById('sim-hud').innerText");
  if (!(Number(out.replayT) >= 6)) problems.push(`replay: only ${out.replayT} s replayed`);
  if (!String(out.badge).startsWith("Replay")) problems.push(`replay: HUD badge '${out.badge}'`);
  await clickSelector(s, evaluate, "#ros-compare");
  while (Date.now() < deadline && !(await evaluate("document.body.dataset.compareRows")))
    await sleep(200);
  out.compareRows = Number(await evaluate("document.body.dataset.compareRows"));
  out.compareNote = await evaluate("document.getElementById('ros-replay-note').textContent");
  out.compare = await evaluate("document.getElementById('ros-compare-out').innerText");
  if (!(Number(out.compareRows) >= 6))
    problems.push(`replay: comparison has ${out.compareRows} rows`);
}

/**
 * Click the centre of the element matching a selector with real mouse events.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {string} selector
 */
async function clickSelector(s, evaluate, selector) {
  const r = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"])
    await s("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
}

/**
 * Type into a text field like a user: click it, select its text, type, press Enter.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {string} selector
 * @param {string} text
 */
async function typeInto(s, evaluate, selector, text) {
  await clickSelector(s, evaluate, selector);
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
  await s("Input.insertText", { text });
  await pressKey(s, "Enter", "Enter", 13, 0);
}

/**
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {string} key
 * @param {string} code
 * @param {number} keyCode
 * @param {number} modifiers 2 = Ctrl
 */
async function pressKey(s, key, code, keyCode, modifiers) {
  const base = {
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers,
  };
  await s("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
  if (key === "Enter") await s("Input.dispatchKeyEvent", { type: "char", text: "\r", ...base });
  await s("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/**
 * The simulation scenario: open it through the UI, pick world and route,
 * drive, and read what the page reports.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runSim(s, evaluate, out, problems, deadline) {
  await clickSelector(s, evaluate, "#p-sim > summary");
  await clickSelector(s, evaluate, "#sim-open");
  const choose = (/** @type {string} */ id, /** @type {string} */ value) =>
    evaluate(
      `(() => { const e = document.getElementById(${JSON.stringify(id)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change')); return e.value; })()`,
    );
  if (
    (await choose("sim-world", /** @type {string} */ (values["sim-world"]))) !== values["sim-world"]
  )
    problems.push(`no world '${values["sim-world"]}'`);
  await choose("sim-route", /** @type {string} */ (values["sim-route"]));
  await choose("sim-speed", /** @type {string} */ (values["sim-speed"]));
  for (const l of /** @type {string} */ (values["sim-layers"]).split(",").filter(Boolean)) {
    const [name, on] = l.split("=");
    await evaluate(
      `(() => { const e = document.querySelector('[data-layer="${name}"]'); e.checked = ${on !== "0"}; e.dispatchEvent(new Event('change')); })()`,
    );
  }
  const target = Number(values["sim-seconds"]);
  const t0 = Date.now();
  let t = 0;
  while (Date.now() < deadline) {
    t = Number((await evaluate("document.body.dataset.simT")) ?? 0);
    if (t >= target) break;
    await sleep(250);
  }
  const wall = (Date.now() - t0) / 1000;
  out.renderer = await evaluate(`(() => {
    const g = document.querySelector('#view canvas').getContext('webgl2');
    const x = g && g.getExtension('WEBGL_debug_renderer_info');
    return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'unknown';
  })()`);
  const d = await evaluate("({ ...document.body.dataset })");
  out.state = d.sim;
  out.simulatedSeconds = Number(d.simT);
  out.wallSeconds = Number(wall.toFixed(1));
  out.distance = Number(d.simDistance);
  out.fps = Number(d.simFps);
  out.stepMs = Number(d.simStepMs);
  out.frameMs = Number(d.simFrameMs);
  out.errors = d.simErrors ? JSON.parse(d.simErrors) : null;
  out.hud = await evaluate("document.getElementById('sim-hud').innerText");
  out.note = await evaluate("document.getElementById('sim-note').textContent");
  out.plotPixels = await evaluate(`(() => {
    const c = document.getElementById('plot-errors');
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  })()`);
  out.url = await evaluate("location.search");
  if (d.sim !== "running") problems.push(`simulation state is '${d.sim}'`);
  if (!(Number(out.simulatedSeconds) >= target))
    problems.push(`only ${out.simulatedSeconds} s simulated`);
  if (!(Number(out.distance) > 1)) problems.push(`the robot moved only ${out.distance} m`);
  const e = /** @type {any} */ (out.errors);
  if (
    !e ||
    !["odom", "est", "mcl", "odomRms", "estRms", "mclRms"].every((k) => Number.isFinite(e[k]))
  )
    problems.push("the error measures did not fill in");
  if (!(Number(out.plotPixels) > 200)) problems.push("the error plot is empty");
  if (!String(out.url).includes("sim=1")) problems.push("the URL does not record the simulation");
  if (values["sim-interact"]) await interact(s, evaluate, out, problems);
}

/**
 * Teleop, world editing, a setting and the recording, through the UI.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 */
async function interact(s, evaluate, out, problems) {
  // 1. Hold Q (strafe left on a mecanum base) for 1.5 s with the focus on the page.
  await evaluate("document.activeElement && document.activeElement.blur()");
  const pose = () =>
    evaluate("(() => { const t = document.getElementById('hud-time').textContent; return t; })()");
  const before = Number(await evaluate("document.body.dataset.simDistance"));
  const key = { key: "q", code: "KeyQ", windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 };
  await s("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
  await sleep(700);
  out.teleopHud = await pose();
  await sleep(800);
  await s("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  const after = Number(await evaluate("document.body.dataset.simDistance"));
  out.teleopDistance = Number((after - before).toFixed(3));
  if (!String(out.teleopHud).includes("manual")) problems.push("holding Q did not take over");
  if (!(after > before)) problems.push("the robot did not move while Q was held");

  // 2. Draw a box in the world editor.
  await clickSelector(s, evaluate, "#sim-world-editor > summary");
  await clickSelector(s, evaluate, '[data-tool="box"]');
  const r = await evaluate(`(() => {
    const c = document.getElementById('world-canvas');
    c.scrollIntoView({ block: 'center' });
    const b = c.getBoundingClientRect();
    return { x: b.left, y: b.top, w: b.width, h: b.height };
  })()`);
  const at = (/** @type {number} */ fx, /** @type {number} */ fy) => ({
    x: r.x + r.w * fx,
    y: r.y + r.h * fy,
  });
  const a = at(0.3, 0.3);
  const b = at(0.42, 0.45);
  await s("Input.dispatchMouseEvent", {
    type: "mousePressed",
    ...a,
    button: "left",
    clickCount: 1,
  });
  await s("Input.dispatchMouseEvent", { type: "mouseMoved", ...b, button: "left" });
  await s("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...b,
    button: "left",
    clickCount: 1,
  });
  await sleep(500);
  out.worldAfterEdit = await evaluate("document.getElementById('sim-world').value");
  out.urlAfterEdit = await evaluate("location.search");
  if (out.worldAfterEdit !== "custom") problems.push("drawing a box did not edit the world");
  if (!/[?&]w=[^&]*~/.test(decodeURIComponent(String(out.urlAfterEdit))))
    problems.push("the edited world is not in the URL");

  // 3. Change a setting: 90 LiDAR beams.
  await clickSelector(s, evaluate, "#sim-settings > summary");
  await evaluate(`(() => {
    const e = document.getElementById('sf-lidar.beams');
    e.value = '90';
    e.dispatchEvent(new Event('change'));
  })()`);
  await sleep(500);
  out.noteAfterSetting = await evaluate("document.getElementById('sim-note').textContent");
  if (!String(out.noteAfterSetting).includes("90 beams"))
    problems.push("the LiDAR setting did not apply");

  // 4. Download the recording.
  await clickSelector(s, evaluate, "#sim-download");
  await sleep(500);
  out.download = await evaluate("document.body.dataset.lastExport");
  if (!String(out.download).endsWith("-simulation.zip")) problems.push("no recording download");
}

/**
 * The builder scenario: template -> edit -> undo -> export -> reload.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {string} profile
 * @param {number} deadline
 */
async function runBuilder(s, evaluate, out, problems, profile, deadline) {
  const version = () => evaluate("Number(document.body.dataset.version || 0)");
  /** @param {number} after */
  const waitVersion = async (after) => {
    while (Date.now() < deadline) {
      if ((await version()) > after && (await evaluate("document.body.dataset.state")) === "ready")
        return;
      await sleep(100);
    }
    throw new Error("the builder did not update");
  };
  const urdf = () => evaluate("document.getElementById('urdf').textContent");
  const downloads = join(profile, "downloads");
  await s("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads }).catch(
    () => {},
  );

  // 1. New robot from the mecanum template.
  await evaluate(
    "(() => { const t = document.getElementById('template'); t.value = 'mecanum'; t.dispatchEvent(new Event('change')); })()",
  );
  await clickSelector(s, evaluate, "#btn-create");
  await waitVersion(-1);
  const a = await urdf();
  out.created = {
    links: await evaluate("document.body.dataset.links"),
    summary: await evaluate("document.getElementById('summary').textContent"),
  };
  if (!/0 error\(s\), 0 warning\(s\)/.test(String(/** @type {any} */ (out.created).summary)))
    problems.push(`template robot is not clean: ${/** @type {any} */ (out.created).summary}`);
  if (!a.includes('<cylinder length="0.035" radius="0.04"/>'))
    problems.push("template URDF lacks the 0.04 m wheels");

  // 2. Edit one parameter in the template form.
  let v = await version();
  await typeInto(s, evaluate, '[data-param="wheel_radius"]', "0.05");
  await waitVersion(v);
  const b = await urdf();
  out.editMs = Number(await evaluate("document.body.dataset.editMs"));
  out.undoTitle = await evaluate("document.getElementById('btn-undo').title");
  if (b === a || !b.includes('<cylinder length="0.035" radius="0.05"/>'))
    problems.push("editing wheel_radius did not change the URDF");

  // 3. Undo with the keyboard shortcut (focus outside the form fields).
  await evaluate("document.activeElement && document.activeElement.blur()");
  v = await version();
  await pressKey(s, "z", "KeyZ", 90, 2);
  await waitVersion(v);
  const c = await urdf();
  out.undoRestored = c === a;
  if (c !== a) problems.push("Ctrl+Z did not restore the URDF");
  if ((await evaluate("document.querySelector('[data-param=\"wheel_radius\"]').value")) !== "0.04")
    problems.push("the form does not show the undone value");

  // 4. Select a wheel in the tree and edit its joint origin in the properties panel.
  await clickSelector(s, evaluate, '#tree .t-link[data-link="front_left_wheel"]');
  await sleep(200);
  v = await version();
  await typeInto(s, evaluate, '[data-key="joint.xyz.0"]', "0.11");
  await waitVersion(v);
  out.propertyEdit = (await urdf()).includes('xyz="0.11 0.125 0"');
  if (!out.propertyEdit)
    problems.push("editing the joint origin in the properties panel had no effect");
  out.findingsAfterEdit = await evaluate("document.getElementById('summary').textContent");
  v = await version();
  await pressKey(s, "z", "KeyZ", 90, 2);
  await waitVersion(v);

  // 5. Export the URDF and the ROS 2 package.
  for (const [btn, name] of [
    ["#btn-export-urdf", "mecanum_bot.urdf"],
    ["#btn-export-package", "mecanum_bot_description.zip"],
  ]) {
    await clickSelector(s, evaluate, btn);
    const t0 = Date.now();
    while (Date.now() - t0 < 5000 && (await evaluate("document.body.dataset.lastExport")) !== name)
      await sleep(100);
    if ((await evaluate("document.body.dataset.lastExport")) !== name)
      problems.push(`export ${name} did not happen`);
    const file = join(downloads, name);
    const t1 = Date.now();
    while (Date.now() - t1 < 5000 && !existsSync(file)) await sleep(100);
    if (existsSync(file)) {
      const bytes = readFileSync(file);
      /** @type {any} */ (out)[name] = bytes.length;
      if (name.endsWith(".urdf") && bytes.toString("utf8") !== a)
        problems.push("the downloaded URDF differs from the shown one");
      if (name.endsWith(".zip") && bytes.readUInt32LE(0) !== 0x04034b50)
        problems.push("the package is not a zip");
    } else /** @type {any} */ (out)[name] = "not saved by this browser (export ran)";
  }
  out.exportNote = await evaluate("document.getElementById('export-note').textContent");

  // 6. Reload: the robot comes back from this browser's storage.
  const url = await evaluate("location.origin + location.pathname + '?s=builder'");
  await s("Page.navigate", { url });
  await sleep(500);
  while (Date.now() < deadline && (await evaluate("document.body.dataset.state")) !== "ready")
    await sleep(150);
  const d = await urdf();
  out.restoredAfterReload = d === a;
  if (d !== a) problems.push("the autosaved robot was not restored after a reload");
}

/**
 * Keep what the 3D view shows now under a name.
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {string} name
 */
function viewSnap(evaluate, name) {
  return evaluate(`(() => {
      const c = document.querySelector('#view canvas');
      const t = document.createElement('canvas');
      t.width = c.width; t.height = c.height;
      const g = t.getContext('2d');
      g.drawImage(c, 0, 0);
      (window.__snaps ??= {})[${JSON.stringify(name)}] = g.getImageData(0, 0, t.width, t.height).data;
    })()`);
}

/**
 * How many pixels of two kept views are not the same colour exactly.
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {string} a
 * @param {string} b
 * @returns {Promise<number>}
 */
function viewDiffer(evaluate, a, b) {
  return evaluate(`(() => {
      const x = window.__snaps[${JSON.stringify(a)}], y = window.__snaps[${JSON.stringify(b)}];
      if (x.length !== y.length) return x.length / 4;
      let n = 0;
      for (let i = 0; i < x.length; i += 4)
        if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2] || x[i + 3] !== y[i + 3]) n++;
      return n;
    })()`);
}

/** @param {(expr: string) => Promise<any>} evaluate @returns {Promise<number>} */
function viewPixels(evaluate) {
  return evaluate(
    "(() => { const c = document.querySelector('#view canvas'); return c.width * c.height; })()",
  );
}

/**
 * The inertia scenario: the Inertia switch of the 3D view, on the mecanum
 * example that the page opens with, then on the mecanum template in the
 * builder. What is drawn is read from what the page reports of its scene and
 * from the pixels of the view; what an edit gave, from the properties panel.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runInertia(s, evaluate, out, problems, deadline) {
  /** @typedef {{ checked: boolean, shown: { boxes: number, selected: string | null, shortened: number, unfit: number } | null, note: string | null, link: string | null }} Said */
  /** What the page says of the switch. @returns {Promise<Said>} */
  const said = async () => {
    const r = await evaluate(`(() => {
      const note = document.getElementById('hint-inertia');
      return {
        checked: document.getElementById('opt-inertia').checked,
        shown: document.body.dataset.inertia ?? null,
        note: note.hidden ? null : note.textContent,
        link: new URLSearchParams(location.search).get('ib'),
      };
    })()`);
    return { ...r, shown: r.shown === null ? null : JSON.parse(r.shown) };
  };
  const flip = async () => {
    await clickSelector(s, evaluate, "#opt-inertia");
    await sleep(250);
  };
  /** @param {string} selector */
  const pick = async (selector) => {
    await clickSelector(s, evaluate, selector);
    await sleep(300);
  };
  /** @param {unknown} a @param {unknown} b */
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const total = await viewPixels(evaluate);
  // The first-run panel lies over the 3D view: close it as a visitor would.
  await evaluate(
    "(() => { const b = document.getElementById('welcome-close'); if (b && !document.getElementById('welcome').hidden) b.click(); })()",
  );
  const NOTE =
    "Purple boxes: the inertia of 8 of 11 links, each as the solid box with the same mass and moments. The largest is base_link's, 0.3 m long.";

  // 0. A link with ib=1 opens with the boxes drawn; any other, without them.
  const opened = await said();
  out.opened = opened;
  if (opened.link === "1") {
    if (
      !opened.checked ||
      !same(opened.shown, { boxes: 8, selected: null, shortened: 0, unfit: 0 }) ||
      opened.note !== NOTE
    )
      problems.push(
        `opened from a link with the boxes on, the page says ${JSON.stringify(opened)}`,
      );
    await flip();
  }
  const off = await said();
  if (off.checked || off.shown !== null || off.note !== null || off.link !== null)
    problems.push(`with the Inertia switch off the page says ${JSON.stringify(off)}`);
  await viewSnap(evaluate, "off0");

  // 1. Switched on: eight boxes, a sentence that says what they are, the flag in the link.
  await flip();
  const on = await said();
  out.on = on;
  if (
    !on.checked ||
    !same(on.shown, { boxes: 8, selected: null, shortened: 0, unfit: 0 }) ||
    on.link !== "1"
  )
    problems.push(`with the Inertia switch on the page says ${JSON.stringify(on)}`);
  if (on.note !== NOTE) problems.push(`the note on the boxes is '${on.note}'`);
  await viewSnap(evaluate, "on0");
  const covered = await viewDiffer(evaluate, "off0", "on0");
  // Off and on again: the same picture, pixel for pixel (so that the counts below mean something).
  await flip();
  await viewSnap(evaluate, "off0b");
  await flip();
  await viewSnap(evaluate, "on0b");
  const again = [
    await viewDiffer(evaluate, "off0", "off0b"),
    await viewDiffer(evaluate, "on0", "on0b"),
  ];
  out.picture = { pixels: total, changedByTheBoxes: covered, offAndOnAgain: again };
  if (!(covered > total / 100))
    problems.push(`the boxes changed ${covered} of ${total} pixels of the view`);
  if (!same(again, [0, 0]))
    problems.push(`off and on again, the view differs in ${JSON.stringify(again)} pixels`);

  // 2. A box goes with its link: turn a wheel by an eighth of a turn. The pixels that the
  // switch changes are where the boxes are; they are not the same pixels as before.
  /** @param {string} joint @param {number} value */
  const setJoint = (joint, value) =>
    evaluate(`(() => {
      const i = document.querySelector('#joints input[type=range][aria-label="${joint}"]');
      i.value = String(${value});
      i.dispatchEvent(new Event('input', { bubbles: true }));
      return Number(i.value);
    })()`);
  /** Pixels that the boxes cover in one pair of pictures and not in the other. @param {string[]} n */
  const maskDiffers = (n) =>
    evaluate(`(() => {
      const [a, b, c, d] = ${JSON.stringify(n)}.map((k) => window.__snaps[k]);
      const differs = (x, y, i) => x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2];
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (differs(a, b, i) !== differs(c, d, i)) n++;
      return n;
    })()`);
  const wheel = "front_left_wheel_joint";
  const turned = await setJoint(wheel, Math.PI / 4);
  await sleep(250);
  await viewSnap(evaluate, "on1");
  await flip();
  await viewSnap(evaluate, "off1");
  await flip();
  const wheelTurned = await viewDiffer(evaluate, "off0", "off1");
  const boxMoved = await maskDiffers(["off0", "on0", "off1", "on1"]);
  const boxStill = await maskDiffers(["off0", "on0", "off0b", "on0b"]);
  await setJoint(wheel, 0);
  await sleep(250);
  await viewSnap(evaluate, "on2");
  const back = await viewDiffer(evaluate, "on0", "on2");
  out.follows = {
    joint: wheel,
    rad: turned,
    pixelsOfTheWheelThatChanged: wheelTurned,
    pixelsWhereTheBoxesMoved: boxMoved,
    withoutTurning: boxStill,
    pixelsOffAfterTurningBack: back,
  };
  if (!(Math.abs(turned - Math.PI / 4) < 0.02)) problems.push(`the wheel was set to ${turned} rad`);
  if (!(wheelTurned > 20)) problems.push("turning the wheel did not change the view");
  if (!(boxMoved > 20))
    problems.push(
      `the wheel's inertia box did not turn with the wheel (${boxMoved} pixels of the boxes moved)`,
    );
  if (boxStill !== 0) problems.push(`with no joint moved, ${boxStill} pixels of the boxes moved`);
  if (back !== 0) problems.push(`turned back, the view differs in ${back} pixels`);

  // 3. The selected link's box in the colour of the selection, and its size in the details.
  const row = () =>
    evaluate(
      "(() => { const dt = [...document.querySelectorAll('#details dt')].find((e) => e.textContent === 'Inertia as a box'); return dt ? dt.nextElementSibling.textContent : null; })()",
    );
  await pick('#tree .t-link[data-link="base_link"]');
  const withInertia = { shown: (await said()).shown, row: await row() };
  await pick('#tree .t-link[data-link="base_footprint"]');
  const without = { shown: (await said()).shown, row: await row() };
  out.selected = { base_link: withInertia, base_footprint: without };
  if (
    !same(withInertia, {
      shown: { boxes: 8, selected: "base_link", shortened: 0, unfit: 0 },
      row: "0.3 × 0.2 × 0.06 m",
    })
  )
    problems.push(`with base_link selected the page says ${JSON.stringify(withInertia)}`);
  if (!same(without, { shown: { boxes: 8, selected: null, shortened: 0, unfit: 0 }, row: null }))
    problems.push(
      `with a link that has no inertial selected the page says ${JSON.stringify(without)}`,
    );

  // 4. In the builder. The switch stays on for the new robot.
  const version = () => evaluate("Number(document.body.dataset.version || 0)");
  /** @param {number} after */
  const waitVersion = async (after) => {
    while (Date.now() < deadline) {
      if ((await version()) > after && (await evaluate("document.body.dataset.state")) === "ready")
        return;
      await sleep(50);
    }
    throw new Error("the builder did not update");
  };
  /** A number typed into a field of the properties panel. @param {string} key @param {number} value */
  const type = async (key, value) => {
    const v = await version();
    await typeInto(s, evaluate, `[data-key="${key}"]`, String(value));
    await waitVersion(v);
    await sleep(150);
  };
  /** @param {string} key */
  const field = (key) =>
    evaluate(`Number(document.querySelector('[data-key="${key}"]')?.value ?? NaN)`);
  const boxText = () =>
    evaluate("document.querySelector('[data-key=\"inertial.box\"]')?.textContent ?? null");
  /** The sides in a text like "0.3 × 0.2 × 0.06 m". @param {string | null} t */
  const sides = (t) =>
    t === null || !t.endsWith(" m") ? [] : t.slice(0, -2).split(" × ").map(Number);
  await evaluate(
    "(() => { const t = document.getElementById('template'); t.value = 'mecanum'; t.dispatchEvent(new Event('change')); })()",
  );
  await clickSelector(s, evaluate, "#btn-create");
  await waitVersion(-1);
  await sleep(300);
  // What the exported URDF holds: the links with an inertial, and the chassis.
  const inUrdf = await evaluate(`(() => {
    const d = new DOMParser().parseFromString(document.getElementById('urdf').textContent, 'application/xml');
    const links = [...d.querySelectorAll('link')];
    const base = links.find((l) => l.getAttribute('name') === 'base_link');
    const box = base && base.querySelector('collision box');
    return {
      links: links.length,
      inertials: links.filter((l) => l.querySelector('inertial')).length,
      chassis: box ? box.getAttribute('size').trim().split(/\\s+/).map(Number) : null,
    };
  })()`);
  const built = await said();
  await pick('#tree .t-link[data-link="base_link"]');
  const t0 = await boxText();
  const chassis = /** @type {number[]} */ (inUrdf.chassis ?? []);
  const wanted = `${[...chassis]
    .sort((a, b) => b - a)
    .map((v) => String(Number(v.toPrecision(4))))
    .join(" × ")} m`;
  out.built = { ...inUrdf, shown: built.shown, note: built.note, box: t0 };
  if (!(inUrdf.inertials >= 6) || built.shown?.boxes !== inUrdf.inertials)
    problems.push(
      `the template robot has ${inUrdf.inertials} inertials and the view draws ${built.shown?.boxes} boxes`,
    );
  if (chassis.length !== 3 || t0 !== wanted)
    problems.push(`the chassis is ${JSON.stringify(chassis)} and its inertia box is '${t0}'`);
  if ((await said()).shown?.selected !== "base_link")
    problems.push("the selected link's box is not in the colour of the selection");

  // A new mass: the same body, heavier. The tensor scales, the box stays, and so does the view.
  await viewSnap(evaluate, "b0");
  const mass = await field("inertial.mass");
  const izz = await field("inertial.izz");
  await type("inertial.mass", mass * 2);
  await viewSnap(evaluate, "b1");
  const heavier = {
    mass: [mass, await field("inertial.mass")],
    izz: [izz, await field("inertial.izz")],
    box: await boxText(),
    pixelsChanged: await viewDiffer(evaluate, "b0", "b1"),
  };
  out.heavier = heavier;
  if (
    !(Math.abs(heavier.mass[1] - 2 * mass) < 1e-9) ||
    !(Math.abs(heavier.izz[1] / izz - 2) < 1e-4) ||
    heavier.box !== t0 ||
    heavier.pixelsChanged !== 0
  )
    problems.push(`twice the mass gave ${JSON.stringify(heavier)}`);

  // A larger moment about z with the same mass: no longer the chassis, a flatter box.
  await type("inertial.izz", heavier.izz[1] * 1.04);
  await viewSnap(evaluate, "b2");
  const flatter = { box: await boxText(), pixelsChanged: await viewDiffer(evaluate, "b1", "b2") };
  out.flatter = flatter;
  const [f0, f1] = [sides(t0), sides(flatter.box)];
  if (
    f1.length !== 3 ||
    !(f1[2] < f0[2] * 0.9) ||
    !(f1[0] > f0[0]) ||
    !(flatter.pixelsChanged > 20) ||
    (await said()).shown?.boxes !== inUrdf.inertials
  )
    problems.push(`a moment about z larger by 4 % gave ${JSON.stringify(flatter)}`);

  // A moment that is more than the other two together: no body has it, and no box is drawn.
  await type("inertial.izz", heavier.izz[1] * 100);
  const none = { box: await boxText(), ...(await said()) };
  out.none = { box: none.box, shown: none.shown, note: none.note };
  if (
    none.box !== "none: no body has this inertia" ||
    !same(none.shown, { boxes: inUrdf.inertials - 1, selected: null, shortened: 0, unfit: 0 }) ||
    !String(none.note).endsWith(
      " 1 inertial gives no box: no mass, no inertia, or an inertia that no body has (see the findings).",
    )
  )
    problems.push(`an inertia that no body has gave ${JSON.stringify(out.none)}`);

  // Moments of 1e200 kg m²: a cube of 1e100 m, which is no size for a graphics card. It is
  // drawn as long as the view reaches (the view is inside it, and tinted all over), the
  // numbers stay what they are, and the page logs no error (checked at the end of the run).
  for (const k of ["izz", "iyy", "ixx"]) await type(`inertial.${k}`, 1e200);
  await viewSnap(evaluate, "b4");
  const giant = { box: await boxText(), ...(await said()) };
  const tinted = await viewDiffer(evaluate, "b1", "b4");
  out.giant = { box: giant.box, shown: giant.shown, note: giant.note, pixelsTinted: tinted };
  if (
    !/^1e\+100 × 1e\+100 × 1e\+100 m$/.test(String(giant.box)) ||
    // No body inside the chassis has it either: the box is the selected one, with red edges.
    !same(giant.shown, {
      boxes: inUrdf.inertials,
      selected: "base_link",
      shortened: 1,
      unfit: 1,
    }) ||
    !/ The largest is base_link's, 1e\+100 m long\. Red: 1 box that no body inside its link's shapes can have \(see the findings\)\. 1 box is longer than the view reaches and is drawn [0-9.]+ m long\.$/.test(
      String(giant.note),
    ) ||
    !(tinted > total * 0.95)
  )
    problems.push(`a cube of 1e100 m gave ${JSON.stringify(out.giant)}`);

  // From the geometry again: the chassis, at its doubled mass, and the picture it had.
  const v = await version();
  await clickSelector(s, evaluate, '[data-action="compute-inertia"]');
  await waitVersion(v);
  await sleep(150);
  await viewSnap(evaluate, "b3");
  const computed = {
    box: await boxText(),
    mass: await field("inertial.mass"),
    shown: (await said()).shown,
    pixelsOff: await viewDiffer(evaluate, "b1", "b3"),
  };
  out.computed = computed;
  if (
    computed.box !== t0 ||
    !(Math.abs(computed.mass - 2 * mass) < 1e-9) ||
    !same(computed.shown, {
      boxes: inUrdf.inertials,
      selected: "base_link",
      shortened: 0,
      unfit: 0,
    }) ||
    computed.pixelsOff !== 0
  )
    problems.push(`computed from the geometry again: ${JSON.stringify(computed)}`);

  // 5. An inertia that is a body's, and not a body's of this size: every moment four times
  // the chassis's is a box twice as long, and no body inside the chassis is spread that far
  // (1.73 times its length at the most, and a little room for rounded numbers). The finding
  // says so, the sentence counts it, and the box is red.
  const RED = " Red: 1 box that no body inside its link's shapes can have (see the findings).";
  /** The findings on a link's inertial against its shapes, as the page lists them. */
  const unfitSaid = () =>
    evaluate(`[...document.querySelectorAll('#findings .finding')]
      .filter((f) => ['com-outside-shapes', 'inertia-exceeds-shapes'].includes(f.querySelector('code').textContent))
      .map((f) => f.querySelector('code').textContent + ': ' + f.querySelector('p').textContent)`);
  /** Pixels of a picture that are redder than anything the robot or the purple boxes are. @param {string} name */
  const reddish = (name) =>
    evaluate(`(() => {
      const a = window.__snaps[${JSON.stringify(name)}];
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (a[i] - a[i + 1] > 25 && a[i] - a[i + 2] > 20) n++;
      return n;
    })()`);
  const fits = { unfit: await unfitSaid(), note: (await said()).note };
  await pick('#tree .t-link[data-link="base_footprint"]');
  await viewSnap(evaluate, "p0");
  await pick('#tree .t-link[data-link="base_link"]');
  const solid = {
    ixx: await field("inertial.ixx"),
    iyy: await field("inertial.iyy"),
    izz: await field("inertial.izz"),
  };
  for (const k of /** @type {const} */ (["izz", "iyy", "ixx"]))
    await type(`inertial.${k}`, solid[k] * 4);
  const large = { box: await boxText(), ...(await said()), unfit: await unfitSaid() };
  await pick('#tree .t-link[data-link="base_footprint"]');
  await viewSnap(evaluate, "r0");
  const unselected = (await said()).shown;
  const red = [await reddish("p0"), await reddish("r0")];
  const long = [...chassis].sort((a, b) => b - a);
  const num = (/** @type {number} */ v) => String(Number(v.toPrecision(4)));
  // The room that is left for rounded numbers: a hundredth of the chassis's diagonal, at each end.
  const room = 0.01 * Math.hypot(...chassis);
  const proof =
    "inertia-exceeds-shapes: inertia of link 'base_link' is more than a body inside the link's shapes can have: " +
    `along the link's x axis they reach ${num(-long[0] / 2)} to ${num(long[0] / 2)} m from the centre of mass, ` +
    `so the inertia box can be at most ${num(Math.sqrt(3) * (long[0] + 2 * room))} m long there ` +
    `(with ${num(room)} m allowed at each end), and it is ${num(2 * long[0])} m`;
  out.tooLarge = {
    before: fits,
    box: large.box,
    shown: large.shown,
    note: large.note,
    unfit: large.unfit,
    unselected,
    reddishPixels: red,
  };
  if (fits.unfit.length !== 0 || String(fits.note).includes("Red:"))
    problems.push(`the chassis's own inertia is reported: ${JSON.stringify(fits)}`);
  if (
    large.box !== `${long.map((v) => num(2 * v)).join(" × ")} m` ||
    !same(large.shown, {
      boxes: inUrdf.inertials,
      selected: "base_link",
      shortened: 0,
      unfit: 1,
    }) ||
    !String(large.note).endsWith(RED) ||
    !same(large.unfit, [proof]) ||
    !same(unselected, { boxes: inUrdf.inertials, selected: null, shortened: 0, unfit: 1 }) ||
    !(red[1] - red[0] > 1000)
  )
    problems.push(
      `four times the chassis's inertia gave ${JSON.stringify(out.tooLarge)}, expected the finding '${proof}'`,
    );
  await pick('#tree .t-link[data-link="base_link"]');
  // From the geometry once more: nothing is reported, and nothing is red.
  const v5 = await version();
  await clickSelector(s, evaluate, '[data-action="compute-inertia"]');
  await waitVersion(v5);
  await sleep(150);
  await pick('#tree .t-link[data-link="base_footprint"]');
  await viewSnap(evaluate, "p1");
  const mended = {
    unfit: await unfitSaid(),
    shown: (await said()).shown,
    note: (await said()).note,
    pixelsOff: await viewDiffer(evaluate, "p0", "p1"),
  };
  out.mended = mended;
  if (
    mended.unfit.length !== 0 ||
    !same(mended.shown, { boxes: inUrdf.inertials, selected: null, shortened: 0, unfit: 0 }) ||
    String(mended.note).includes("Red:") ||
    mended.pixelsOff !== 0
  )
    problems.push(`computed from the geometry once more: ${JSON.stringify(mended)}`);
}

/**
 * The handles scenario: the arrows and rings on the selected link of a
 * template robot, with real mouse events. What a drag wrote is read from the
 * URDF that the page shows; where a handle is, from what the page reports.
 * @param {(m: string, p?: object) => Promise<any>} s
 * @param {(expr: string) => Promise<any>} evaluate
 * @param {Record<string, unknown>} out
 * @param {string[]} problems
 * @param {number} deadline
 */
async function runGizmo(s, evaluate, out, problems, deadline) {
  /** @typedef {[number, number]} Px */
  /** @typedef {{ joint: string, mode: string, hover: string | null, dragging: boolean, at: Px, handles: Px[][] }} Handles */
  const AXES = ["x", "y", "z"];
  const SHIFT = 8;
  const version = () => evaluate("Number(document.body.dataset.version || 0)");
  /** @param {number} after */
  const waitVersion = async (after) => {
    while (Date.now() < deadline) {
      if ((await version()) > after && (await evaluate("document.body.dataset.state")) === "ready")
        return;
      await sleep(50);
    }
    throw new Error("the builder did not update");
  };
  const urdf = () => evaluate("document.getElementById('urdf').textContent");
  /** What the page says of its handles, their places in pixels of the page. @returns {Promise<Handles | null>} */
  const handles = async () => {
    const t = await evaluate("document.body.dataset.handles ?? null");
    if (t === null) return null;
    /** @type {Handles} */
    const g = JSON.parse(t);
    const [left, top] = await evaluate(
      "(() => { const b = document.querySelector('#view canvas').getBoundingClientRect(); return [b.left, b.top]; })()",
    );
    /** @param {Px} p @returns {Px} */
    const inPage = (p) => [Math.round(p[0] + left), Math.round(p[1] + top)];
    return { ...g, at: inPage(g.at), handles: g.handles.map((list) => list.map(inPage)) };
  };
  /** @returns {Promise<Handles>} */
  const shown = async () => {
    const g = await handles();
    if (!g) throw new Error("no handles are shown");
    return g;
  };
  /**
   * @param {string} joint
   * @returns {Promise<{ xyz: number[], rpy: number[] }>}
   */
  const originOf = (joint) =>
    evaluate(`(() => {
      const d = new DOMParser().parseFromString(document.getElementById('urdf').textContent, 'application/xml');
      const j = [...d.querySelectorAll('joint')].find((e) => e.getAttribute('name') === ${JSON.stringify(joint)});
      const o = j && [...j.children].find((e) => e.tagName === 'origin');
      const nums = (a) => ((o && o.getAttribute(a)) || '0 0 0').trim().split(/\\s+/).map(Number);
      return { xyz: nums('xyz'), rpy: nums('rpy') };
    })()`);
  const status = () => evaluate("document.getElementById('edit-status').textContent");
  const selected = () =>
    evaluate(
      "(() => { const e = document.querySelector('#tree button.selected'); return e ? (e.dataset.link ?? e.dataset.joint) : null; })()",
    );
  /** @param {string} name a field of the properties panel */
  const field = (name) =>
    evaluate(`Number(document.querySelector('[data-key="${name}"]')?.value ?? NaN)`);
  /**
   * @param {string} type
   * @param {Px} p
   * @param {object} more
   */
  const mouse = (type, p, more) =>
    s("Input.dispatchMouseEvent", { type, x: p[0], y: p[1], ...more });
  /** @param {Px} p */
  const hoverAt = (p) => mouse("mouseMoved", p, { button: "none", buttons: 0 });
  /** @param {Px} p @param {number} [modifiers] */
  const press = (p, modifiers = 0) =>
    mouse("mousePressed", p, { button: "left", buttons: 1, clickCount: 1, modifiers });
  /** @param {Px} p @param {number} [modifiers] */
  const release = (p, modifiers = 0) =>
    mouse("mouseReleased", p, { button: "left", buttons: 0, clickCount: 1, modifiers });
  /**
   * Move the held pointer from a to b in steps, as a hand does.
   * @param {Px} a
   * @param {Px} b
   * @param {number} [modifiers]
   */
  const dragTo = async (a, b, modifiers = 0) => {
    const n = 8;
    for (let i = 1; i <= n; i++)
      await mouse("mouseMoved", [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n], {
        button: "left",
        buttons: 1,
        modifiers,
      });
  };
  /** A point of the canvas with no robot and no handle under it. @returns {Promise<Px>} */
  const emptySpot = () =>
    evaluate(
      "(() => { const b = document.querySelector('#view canvas').getBoundingClientRect(); return [Math.round(b.left + 30), Math.round(b.top + b.height * 0.62)]; })()",
    );
  /** Keep what the 3D view shows now under a name. @param {string} name */
  const snap = (name) => viewSnap(evaluate, name);
  /** How many pixels of two kept views are not the same colour exactly. @param {string} a @param {string} b */
  const differ = (a, b) => viewDiffer(evaluate, a, b);
  const pixels = () => viewPixels(evaluate);
  /** @param {string} selector */
  const pick = async (selector) => {
    await clickSelector(s, evaluate, selector);
    await sleep(150);
  };
  /** @param {Px} a @param {Px} b */
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  /** @param {unknown} a @param {unknown} b */
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  /** @param {number} v @param {number} step */
  const onStep = (v, step) => Math.abs(v / step - Math.round(v / step)) < 1e-6;

  // 0. A mecanum robot from the template, a wheel selected in the tree. The first-run
  // panel lies over the 3D view: close it as a visitor would.
  await evaluate(
    "(() => { const b = document.getElementById('welcome-close'); if (b && !document.getElementById('welcome').hidden) b.click(); })()",
  );
  await evaluate(
    "(() => { const t = document.getElementById('template'); t.value = 'mecanum'; t.dispatchEvent(new Event('change')); })()",
  );
  await clickSelector(s, evaluate, "#btn-create");
  await waitVersion(-1);
  out.footer = await evaluate(
    "document.querySelector('footer').textContent.replace(/\\s+/g, ' ').trim().slice(0, 24)",
  );
  const title = await evaluate("document.title");
  if (!String(out.footer).startsWith(`${title} ·`))
    problems.push(`the footer starts '${out.footer}', the title is '${title}'`);
  if ((await handles()) !== null) problems.push("handles are shown with nothing selected");
  await pick('#tree .t-link[data-link="front_left_wheel"]');
  const joint = "front_left_wheel_joint";
  const urdf0 = await urdf();
  const o0 = await originOf(joint);
  await hoverAt(await emptySpot());
  const g0 = await shown();
  out.first = { joint: g0.joint, mode: g0.mode, at: g0.at, handles: g0.handles.length };
  if (g0.joint !== joint || g0.mode !== "move" || g0.handles.length !== 3)
    problems.push(`the handles are ${JSON.stringify(out.first)}`);
  // Of Move, Rotate and No handles, Move is the pressed one, and nothing else is a pressed button.
  const pressed = await evaluate(
    "[...document.querySelectorAll('[aria-pressed]')].filter((e) => !e.matches('.seg button, #view-toolbar button')).map((e) => e.tagName).join() + '|' + [...document.querySelectorAll('button[data-gizmo]')].map((b) => b.dataset.gizmo + '=' + b.getAttribute('aria-pressed')).join()",
  );
  out.pressed = pressed;
  if (!String(pressed).endsWith("|move=true,rotate=false,off=false"))
    problems.push(`the buttons for the handles are ${pressed}`);
  if (await evaluate("document.body.hasAttribute('aria-pressed')"))
    problems.push("the page itself is marked as a pressed button");
  await snap("rest");

  // 1. The pointer over an arrow, and off it.
  /** @type {(string | null)[]} */
  const hovers = [];
  for (const k of [0, 1, 2]) {
    await hoverAt(g0.handles[k][0]);
    hovers.push((await shown()).hover);
  }
  await hoverAt(await emptySpot());
  hovers.push((await shown()).hover);
  out.hover = hovers;
  if (!same(hovers, ["x", "y", "z", null]))
    problems.push(`the pointer over the three arrows and off them gave ${JSON.stringify(hovers)}`);

  // 2. Drag the x arrow 60 pixels towards its tip.
  const from = g0.handles[0][0];
  const len = apart(from, g0.at);
  /** @type {Px} */
  const to = [
    Math.round(from[0] + ((from[0] - g0.at[0]) / len) * 60),
    Math.round(from[1] + ((from[1] - g0.at[1]) / len) * 60),
  ];
  let v = await version();
  await hoverAt(from);
  await press(from);
  await dragTo(from, to);
  const mid = await shown();
  const midStatus = await status();
  const midField = await field("joint.xyz.0");
  await snap("dragging");
  if (values["gizmo-shots"]) await shot(s, `${values["gizmo-shots"]}-move.png`);
  if (!mid.dragging) problems.push("pressing an arrow did not start a drag");
  if (!new RegExp(`^${joint}: x [0-9.]+ m \\(\\+[0-9.]+\\)$`).test(String(midStatus)))
    problems.push(`while dragging, the edit bar says '${midStatus}'`);
  if ((await urdf()) !== urdf0 || (await version()) !== v)
    problems.push("the robot was edited before the arrow was let go");
  if (!String(midStatus).includes(` x ${midField} m `))
    problems.push(`while dragging, the x field shows ${midField} and the edit bar '${midStatus}'`);
  await release(to);
  await waitVersion(v);
  const o1 = await originOf(joint);
  await hoverAt(to);
  const g1 = await shown();
  await snap("dropped");
  out.move = {
    from,
    to,
    statusWhileDragging: midStatus,
    x: [o0.xyz[0], o1.xyz[0]],
    handleAfter: g1.handles[0][0],
    pixelsOff: Number(apart(g1.handles[0][0], to).toFixed(1)),
    pixels: await pixels(),
    pixelsMovedByTheDrag: await differ("rest", "dragging"),
    pixelsBetweenDragAndResult: await differ("dragging", "dropped"),
    undo: await evaluate("document.getElementById('btn-undo').title"),
    field: await field("joint.xyz.0"),
    versions: [v, await version()],
  };
  const mv = /** @type {any} */ (out.move);
  if (!(o1.xyz[0] > o0.xyz[0] + 0.01) || !onStep(o1.xyz[0], 0.001))
    problems.push(`dragging the x arrow gave x ${o0.xyz[0]} -> ${o1.xyz[0]}`);
  if (!same([o1.xyz[1], o1.xyz[2], o1.rpy], [o0.xyz[1], o0.xyz[2], o0.rpy]))
    problems.push(`dragging the x arrow changed more than x: ${JSON.stringify(o1)}`);
  if (mv.versions[1] !== v + 1) problems.push("one drag was not one edit");
  if (!String(mv.undo).includes(`move ${joint}`))
    problems.push(`after a drag the undo button says '${mv.undo}'`);
  if (mv.field !== o1.xyz[0])
    problems.push(`the properties panel shows x ${mv.field}, the URDF ${o1.xyz[0]}`);
  if (!(mv.pixelsOff <= 6))
    problems.push(`the arrow ended ${mv.pixelsOff} px from where the pointer let it go`);
  if (!(mv.pixelsMovedByTheDrag > mv.pixels / 300))
    problems.push("the wheel did not follow the arrow while it was dragged");
  if (mv.pixelsBetweenDragAndResult !== 0)
    problems.push(
      `what the drag showed differs from the edited robot in ${mv.pixelsBetweenDragAndResult} pixels of ${mv.pixels}`,
    );
  if ((await selected()) !== "front_left_wheel")
    problems.push("letting go of an arrow changed the selection");

  // 3. Undo brings the robot back, and the camera never moved; redo brings the edit back.
  await evaluate("document.activeElement && document.activeElement.blur()");
  await pressKey(s, "z", "KeyZ", 90, 2);
  await waitVersion(v + 1);
  await hoverAt(await emptySpot());
  const g2 = await shown();
  out.undo = { restored: (await urdf()) === urdf0, sameHandles: same(g2.handles, g0.handles) };
  if ((await urdf()) !== urdf0) problems.push("Ctrl+Z after a drag did not restore the URDF");
  if (!same([g2.at, g2.handles], [g0.at, g0.handles]))
    problems.push("the camera moved while an arrow was dragged");
  await snap("undone");
  out.pixelsChangedAfterUndo = await differ("rest", "undone");
  if (out.pixelsChangedAfterUndo !== 0) problems.push("after undo the view is not as it was");
  await pressKey(s, "y", "KeyY", 89, 2);
  await waitVersion(v + 2);
  if (!same(await originOf(joint), o1)) problems.push("Ctrl+Y did not bring the drag back");
  await pressKey(s, "z", "KeyZ", 90, 2);
  await waitVersion(v + 3);

  // 4. With Shift: steps of 1 cm.
  v = await version();
  await hoverAt(from);
  await press(from, SHIFT);
  await dragTo(from, to, SHIFT);
  await release(to, SHIFT);
  await waitVersion(v);
  const o2 = await originOf(joint);
  out.coarse = { x: o2.xyz[0] };
  if (!onStep(o2.xyz[0], 0.01) || Math.abs(o2.xyz[0] - o1.xyz[0]) > 0.0051)
    problems.push(`with Shift the x arrow gave ${o2.xyz[0]} (without: ${o1.xyz[0]})`);
  await pressKey(s, "z", "KeyZ", 90, 2);
  await waitVersion(v + 1);

  // 5. Escape drops a drag; a press that is let go where it was changes nothing.
  v = await version();
  await hoverAt(from);
  await press(from);
  await dragTo(from, to);
  await pressKey(s, "Escape", "Escape", 27, 0);
  const afterEscape = await shown();
  const fieldAfterEscape = await field("joint.xyz.0");
  await release(to);
  await sleep(200);
  await hoverAt(from);
  await press(from);
  await release(from);
  await sleep(200);
  await hoverAt(await emptySpot());
  await snap("escaped");
  out.escape = {
    dragging: afterEscape.dragging,
    unchanged: (await urdf()) === urdf0 && (await version()) === v,
    pixelsChanged: await differ("rest", "escaped"),
    selected: await selected(),
  };
  const esc = /** @type {any} */ (out.escape);
  if (esc.dragging) problems.push("Escape did not end the drag");
  if (fieldAfterEscape !== o0.xyz[0])
    problems.push(`after Escape the x field shows ${fieldAfterEscape}, the robot has ${o0.xyz[0]}`);
  if (!esc.unchanged) problems.push("a dropped drag or a click on an arrow edited the robot");
  if (esc.pixelsChanged !== 0) problems.push("after Escape the wheel is not where it was");
  if (esc.selected !== "front_left_wheel")
    problems.push(`a click on an arrow changed the selection to ${esc.selected}`);

  // 5b. A finger takes the same arrow 14 pixels beside its line, where the mouse misses it.
  /** @type {Px} */
  const beside = [
    Math.round(from[0] - ((from[1] - g0.at[1]) / len) * 14),
    Math.round(from[1] + ((from[0] - g0.at[0]) / len) * 14),
  ];
  await hoverAt(beside);
  const mouseBeside = (await shown()).hover;
  /** @param {string} type @param {Px | null} p */
  const touch = (type, p) =>
    s("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1], id: 1 }] : [] });
  v = await version();
  await touch("touchStart", beside);
  for (let i = 1; i <= 8; i++)
    await touch("touchMove", [
      beside[0] + ((to[0] - from[0]) * i) / 8,
      beside[1] + ((to[1] - from[1]) * i) / 8,
    ]);
  const touching = await shown();
  await touch("touchEnd", null);
  await sleep(300);
  const o3 = await originOf(joint);
  out.touch = {
    mouseBeside,
    dragging: touching.dragging,
    x: o3.xyz[0],
    edits: (await version()) - v,
  };
  const tc = /** @type {any} */ (out.touch);
  if (mouseBeside !== null) problems.push("the mouse takes an arrow from 14 px beside it");
  if (!tc.dragging || tc.edits !== 1 || !(Math.abs(o3.xyz[0] - o1.xyz[0]) <= 0.004))
    problems.push(`a finger on the x arrow gave ${JSON.stringify(out.touch)}`);
  if (tc.edits > 0) {
    v = await version();
    await pressKey(s, "z", "KeyZ", 90, 2);
    await waitVersion(v);
  }
  await hoverAt(await emptySpot());

  // 5c. A number typed into a field and not entered yet is entered when an arrow is
  // taken, and the drag is the edit after it.
  /** @param {string} link */
  const massOf = (link) =>
    evaluate(`(() => {
      const d = new DOMParser().parseFromString(document.getElementById('urdf').textContent, 'application/xml');
      const l = [...d.querySelectorAll('link')].find((e) => e.getAttribute('name') === ${JSON.stringify(link)});
      const m = l && l.querySelector('inertial > mass');
      return m ? Number(m.getAttribute('value')) : null;
    })()`);
  const massField = '[data-key="inertial.mass"]';
  await clickSelector(s, evaluate, massField);
  await evaluate(`document.querySelector('${massField}').select()`);
  await s("Input.insertText", { text: "0.25" });
  v = await version();
  await hoverAt(from);
  await press(from);
  await dragTo(from, to);
  await release(to);
  await waitVersion(v + 1);
  out.typedThenDragged = {
    mass: await massOf("front_left_wheel"),
    x: (await originOf(joint)).xyz[0],
    edits: (await version()) - v,
  };
  if (!same(out.typedThenDragged, { mass: 0.25, x: o1.xyz[0], edits: 2 }))
    problems.push(`a typed mass and then a drag gave ${JSON.stringify(out.typedThenDragged)}`);
  await evaluate("document.activeElement && document.activeElement.blur()");
  for (const n of [0, 1]) {
    await pressKey(s, "z", "KeyZ", 90, 2);
    await waitVersion(v + 2 + n);
  }
  if ((await urdf()) !== urdf0) problems.push("two undos did not bring the robot back");

  // 5d. An edit from elsewhere while an arrow is held draws the view again: the drag goes on.
  /** @type {Px} */
  const half = [Math.round((from[0] + to[0]) / 2), Math.round((from[1] + to[1]) / 2)];
  v = await version();
  await hoverAt(from);
  await press(from);
  await dragTo(from, half);
  await evaluate(
    `(() => { const e = document.querySelector('${massField}'); e.value = '0.3'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`,
  );
  await waitVersion(v);
  const held = await shown();
  await dragTo(half, to);
  await snap("dragging again");
  await release(to);
  await waitVersion(v + 1);
  await hoverAt(to);
  await snap("dropped again");
  out.editWhileDragging = {
    dragging: held.dragging,
    mass: await massOf("front_left_wheel"),
    x: (await originOf(joint)).xyz[0],
    edits: (await version()) - v,
    pixelsBetweenDragAndResult: await differ("dragging again", "dropped again"),
  };
  const ew = /** @type {any} */ (out.editWhileDragging);
  if (!ew.dragging || ew.mass !== 0.3 || ew.x !== o1.xyz[0] || ew.edits !== 2)
    problems.push(`an edit while an arrow was held gave ${JSON.stringify(ew)}`);
  if (ew.pixelsBetweenDragAndResult !== 0)
    problems.push(
      "after the view was drawn again, the drag no longer showed the wheel where it put it",
    );
  for (const n of [0, 1]) {
    await pressKey(s, "z", "KeyZ", 90, 2);
    await waitVersion(v + 2 + n);
  }
  if ((await urdf()) !== urdf0) problems.push("two undos did not bring the robot back");

  // 5e. Escape, then the pointer is let go where the view last saw a press: that is no click.
  await hoverAt(to);
  await press(to);
  await dragTo(to, [to[0] + 12, to[1]]);
  await release([to[0] + 12, to[1]]);
  await sleep(150);
  const turnedView = await shown();
  v = await version();
  await hoverAt(turnedView.handles[0][0]);
  await press(turnedView.handles[0][0]);
  await dragTo(turnedView.handles[0][0], to);
  await pressKey(s, "Escape", "Escape", 27, 0);
  await release(to);
  await sleep(200);
  out.escapeThenRelease = { selected: await selected(), edits: (await version()) - v };
  if (!same(out.escapeThenRelease, { selected: "front_left_wheel", edits: 0 }))
    problems.push(`letting go after Escape gave ${JSON.stringify(out.escapeThenRelease)}`);
  await hoverAt(await emptySpot());

  // 6. Rings: a quarter turn of the LiDAR about its own z.
  await pick('[data-gizmo="rotate"]');
  await pick('#tree .t-link[data-link="lidar_link"]');
  let ringShot = false;
  /**
   * Take a ring where the page says it is nearest, turn it a quarter and let go.
   * @param {number} k
   * @param {number} sense +1 or -1
   * @param {number} [modifiers]
   */
  const quarterTurn = async (k, sense, modifiers = 0) => {
    const g = await shown();
    const ring = g.handles[k];
    for (let n = 0; n < 4; n++) {
      // A point of the ring that no other ring is drawn over.
      await hoverAt(ring[n]);
      if ((await shown()).hover !== AXES[k]) continue;
      const end = ring[(n + sense + 4) % 4];
      await press(ring[n], modifiers);
      await dragTo(ring[n], end, modifiers);
      const text = await status();
      if (values["gizmo-shots"] && !ringShot) {
        ringShot = true;
        await shot(s, `${values["gizmo-shots"]}-rotate.png`);
      }
      await release(end, modifiers);
      return text;
    }
    throw new Error(`no free point on the ${AXES[k]} ring`);
  };
  /**
   * The whole degrees by which b is a turned about its own axis k, or null.
   * @param {number[]} a rpy before
   * @param {number[]} b rpy after
   * @param {number} k
   */
  const turnBetween = (a, b, k) => {
    const D = mul3(
      transpose3(rpyToMatrix(/** @type {any} */ (a))),
      rpyToMatrix(/** @type {any} */ (b)),
    );
    /** @type {[number, number, number]} */
    const e = [0, 0, 0];
    e[k] = 1;
    for (let deg = -180; deg <= 180; deg++) {
      const T = axisAngle(e, (deg * Math.PI) / 180);
      if (T.every((t, i) => Math.abs(t - D[i]) < 5e-6)) return deg;
    }
    return null;
  };
  const lidar = "lidar_joint";
  const l0 = await originOf(lidar);
  v = await version();
  const ringStatus = await quarterTurn(2, +1);
  await waitVersion(v);
  const l1 = await originOf(lidar);
  out.turn = {
    statusWhileDragging: ringStatus,
    rpy: [l0.rpy, l1.rpy],
    degrees: turnBetween(l0.rpy, l1.rpy, 2),
    undo: await evaluate("document.getElementById('btn-undo').title"),
  };
  const tn = /** @type {any} */ (out.turn);
  // Whole degrees, and a quarter turn as near as the pixels of its two ends allow: the ring
  // is seen at a slant, where a pixel is a degree or two (with Shift, below, it is exact).
  if (!(tn.degrees !== null && Math.abs(tn.degrees - 90) <= 6))
    problems.push(`a quarter turn of the z ring turned the joint by ${tn.degrees} degrees`);
  if (!same(l1.xyz, l0.xyz) || l1.rpy[0] !== l0.rpy[0] || l1.rpy[1] !== l0.rpy[1])
    problems.push(`turning about z changed more than the yaw: ${JSON.stringify(l1)}`);
  if (!/^lidar_joint: about z \+[0-9.]+ deg: rpy /.test(String(ringStatus)))
    problems.push(`while turning, the edit bar says '${ringStatus}'`);
  if (!String(tn.undo).includes("turn lidar_joint"))
    problems.push(`after a turn the undo button says '${tn.undo}'`);
  // With Shift, back: steps of 15 degrees, so exactly the quarter turn.
  v = await version();
  await quarterTurn(2, -1, SHIFT);
  await waitVersion(v);
  const l2 = await originOf(lidar);
  out.turnBack = { rpy: l2.rpy, degrees: turnBetween(l1.rpy, l2.rpy, 2) };
  if (/** @type {any} */ (out.turnBack).degrees !== -90)
    problems.push(`with Shift a quarter turn back gave ${JSON.stringify(out.turnBack)}`);

  // 7. A frame that is turned already: the camera's optical frame, about its own axes.
  await pick('#tree .t-link[data-link="depth_camera_optical_frame"]');
  const optical = (await shown()).joint;
  const c0 = await originOf(optical);
  /** @type {(number | null)[]} */
  const turns = [];
  let before = c0;
  for (const k of [0, 1, 2]) {
    v = await version();
    await quarterTurn(k, +1, SHIFT);
    await waitVersion(v);
    const now = await originOf(optical);
    turns.push(turnBetween(before.rpy, now.rpy, k));
    if (!same(now.xyz, c0.xyz)) problems.push("a ring moved the joint as well as turning it");
    before = now;
  }
  out.opticalFrame = { joint: optical, rpy: [c0.rpy, before.rpy], degrees: turns };
  if (!same(turns, [90, 90, 90]))
    problems.push(`quarter turns of the optical frame about x, y, z gave ${JSON.stringify(turns)}`);

  // 8. Arrows of a child whose parent is turned: along the parent's axes, not the world's.
  await pick('#tree .t-link[data-link="depth_camera_link"]');
  v = await version();
  await quarterTurn(2, +1, SHIFT); // the camera now looks along the robot's y
  await waitVersion(v);
  await pick('[data-gizmo="move"]');
  await pick('#tree .t-link[data-link="depth_camera_optical_frame"]');
  const p0 = await originOf(optical);
  const gp = await shown();
  const pFrom = gp.handles[0][0];
  const pLen = apart(pFrom, gp.at);
  /** @type {Px} */
  const pTo = [
    Math.round(pFrom[0] + ((pFrom[0] - gp.at[0]) / pLen) * 50),
    Math.round(pFrom[1] + ((pFrom[1] - gp.at[1]) / pLen) * 50),
  ];
  v = await version();
  await hoverAt(pFrom);
  await press(pFrom);
  await dragTo(pFrom, pTo);
  await release(pTo);
  await waitVersion(v);
  const p1 = await originOf(optical);
  await hoverAt(pTo);
  const gq = await shown();
  out.turnedParent = {
    xyz: [p0.xyz, p1.xyz],
    pixelsOff: Number(apart(gq.handles[0][0], pTo).toFixed(1)),
  };
  if (
    !(p1.xyz[0] > p0.xyz[0]) ||
    p1.xyz[1] !== p0.xyz[1] ||
    p1.xyz[2] !== p0.xyz[2] ||
    !same(p1.rpy, p0.rpy)
  )
    problems.push(`under a turned parent the x arrow gave ${JSON.stringify(out.turnedParent)}`);
  if (!(/** @type {any} */ (out.turnedParent).pixelsOff <= 6))
    problems.push("under a turned parent the arrow did not follow the pointer");

  // 9. Elsewhere in the view the camera turns as before, and the handles go with it.
  const gc = await shown();
  const spot = await emptySpot();
  v = await version();
  await hoverAt(spot);
  await press(spot);
  await dragTo(spot, [spot[0] + 90, spot[1] - 30]);
  await release([spot[0] + 90, spot[1] - 30]);
  await sleep(200);
  const gd = await shown();
  await hoverAt(gd.handles[1][0]);
  out.camera = {
    moved: !same(gd.at, gc.at),
    edited: (await version()) !== v,
    selected: await selected(),
    hoverAfter: (await shown()).hover,
  };
  const cam = /** @type {any} */ (out.camera);
  if (!cam.moved) problems.push("dragging beside the robot did not turn the camera");
  if (cam.edited) problems.push("turning the camera edited the robot");
  if (cam.selected !== "depth_camera_optical_frame")
    problems.push("turning the camera changed the selection");
  if (cam.hoverAfter !== "y")
    problems.push("after the camera turned, the y arrow is not under the pointer");

  // 10. No handles: when switched off, on the root link, and while a world is shown.
  /** @type {Record<string, boolean>} */
  const present = {};
  await pick('[data-gizmo="off"]');
  present.off = (await handles()) !== null;
  await pick('[data-gizmo="move"]');
  present.moveAgain = (await handles()) !== null;
  await pick('#tree .t-link[data-link="base_footprint"]');
  present.rootLink = (await handles()) !== null;
  await pick('#tree [data-joint="lidar_joint"]');
  present.jointSelected = (await handles())?.joint === "lidar_joint";
  await clickSelector(s, evaluate, "#p-sim > summary");
  await clickSelector(s, evaluate, "#sim-open");
  while (Date.now() < deadline && (await evaluate("document.body.dataset.sim")) !== "running")
    await sleep(100);
  await sleep(300);
  present.simulating = (await handles()) !== null;
  await clickSelector(s, evaluate, "#sim-close");
  while (Date.now() < deadline && (await evaluate("document.body.dataset.sim")) !== undefined)
    await sleep(100);
  await sleep(300);
  present.afterSimulation = (await handles())?.joint === "lidar_joint";
  out.present = present;
  if (
    !same(present, {
      off: false,
      moveAgain: true,
      rootLink: false,
      jointSelected: true,
      simulating: false,
      afterSimulation: true,
    })
  )
    problems.push(`handles shown: ${JSON.stringify(present)}`);

  // 11. An arrow that is held when a simulation begins: it is let go of, the robot is where
  // it was, and the release that follows edits nothing.
  const gs = await shown();
  const urdfS = await urdf();
  const vS = await version();
  const fromS = gs.handles[0][0];
  const lenS = apart(fromS, gs.at);
  /** @type {Px} */
  const toS = [
    Math.round(fromS[0] + ((fromS[0] - gs.at[0]) / lenS) * 40),
    Math.round(fromS[1] + ((fromS[1] - gs.at[1]) / lenS) * 40),
  ];
  await hoverAt(fromS);
  await press(fromS);
  await dragTo(fromS, toS);
  const heldS = (await shown()).dragging;
  await evaluate("document.getElementById('sim-open').click()");
  while (Date.now() < deadline && (await evaluate("document.body.dataset.sim")) !== "running")
    await sleep(100);
  await sleep(300);
  const shownInSim = (await handles()) !== null;
  await release(toS);
  await sleep(200);
  await clickSelector(s, evaluate, "#sim-close");
  while (Date.now() < deadline && (await evaluate("document.body.dataset.sim")) !== undefined)
    await sleep(100);
  await sleep(300);
  await hoverAt(await emptySpot());
  const afterS = await handles();
  const editsS = (await version()) - vS;
  const unchangedS = (await urdf()) === urdfS;
  // The arrow can be taken again (the simulation has left the camera elsewhere).
  const gt = await shown();
  const fromT = gt.handles[0][0];
  const lenT = apart(fromT, gt.at);
  /** @type {Px} */
  const toT = [
    Math.round(fromT[0] + ((fromT[0] - gt.at[0]) / lenT) * 40),
    Math.round(fromT[1] + ((fromT[1] - gt.at[1]) / lenT) * 40),
  ];
  const xS = (await originOf("lidar_joint")).xyz[0];
  await hoverAt(fromT);
  const hoverT = (await shown()).hover;
  await press(fromT);
  await dragTo(fromT, toT);
  await release(toT);
  await waitVersion(vS);
  const xT = (await originOf("lidar_joint")).xyz[0];
  const editsT = (await version()) - vS;
  await pressKey(s, "z", "KeyZ", 90, 2);
  await waitVersion(vS + editsT);
  out.heldIntoSimulation = {
    dragging: heldS,
    handlesInSimulation: shownInSim,
    edits: editsS,
    unchanged: unchangedS,
    draggingAfter: afterS?.dragging ?? null,
    thenHover: hoverT,
    thenDragged: xT > xS,
    thenEdits: editsT,
    undone: (await urdf()) === urdfS,
  };
  if (
    !same(out.heldIntoSimulation, {
      dragging: true,
      handlesInSimulation: false,
      edits: 0,
      unchanged: true,
      draggingAfter: false,
      thenHover: "x",
      thenDragged: true,
      thenEdits: 1,
      undone: true,
    })
  )
    problems.push(
      `an arrow held when a simulation began: ${JSON.stringify(out.heldIntoSimulation)}`,
    );
  await pick('#tree .t-link[data-link="front_left_wheel"]');
}
