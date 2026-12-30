// What a file from someone else must not be able to do. A model, a
// recording, an archive or a link may be written to do harm: each test here
// gives Robot Studio such an input and checks what comes out of it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { main } from "../src/cli.js";
import { generate } from "../src/core/builder/templates.js";
import { modelFromDoc } from "../src/core/builder/editor.js";
import { simRobot } from "../src/core/sim/robot.js";
import { bundledWorld } from "../src/core/sim/world.js";
import { clampSetting, normalizeSettings, setSetting } from "../src/core/sim/settings.js";
import { MAX_SIM_SECONDS, createSim, lidarModel, step } from "../src/core/sim/sim.js";
import { createRoute } from "../src/core/sim/routes.js";
import { recordingFiles } from "../src/core/sim/record.js";
import {
  DEFAULT_ESTIMATORS,
  MAX_PARTICLES,
  MAX_SCAN_RANGE,
  createEstimators,
  integrateWithinGrid,
} from "../src/core/sim/estimators.js";
import { DEFAULT_MATCH } from "../vendor/lidar-slam-lab/src/scanmatch.js";
import { createGrid, integrateScan } from "../vendor/lidar-slam-lab/src/grid.js";
import * as M from "../src/core/ros/msgs.js";
import {
  MAX_NAME,
  MAX_SCAN_ANGLE,
  MAX_TIME_S,
  RecordingError,
  parseCsv,
  parseRecording,
  parseScans,
} from "../src/core/ros/recording.js";
import { bagFrames, recordingToBag } from "../src/core/ros/bag.js";
import { ReplaySession } from "../src/core/ros/replay.js";
import { compareRecordings, runSchedule, scheduleOf } from "../src/core/ros/compare.js";
import { printable } from "../src/core/printable.js";
import { VirtualFs } from "../src/core/vfs.js";
import { listZip } from "../src/core/zip.js";
import { isSafeEntryPath, writeZip } from "../src/core/zipwrite.js";
import { parseDocument } from "../src/core/xacro/dom.js";
import { importUrdf } from "../src/core/builder/urdf.js";
import {
  MESH_EXTENSIONS,
  buildPackage,
  packageStem,
  packageZip,
  safeFileName,
  yamlScalar,
} from "../src/core/builder/export.js";
import { parseYaml } from "../src/core/yaml.js";

/** @typedef {import("../src/core/builder/document.js").RobotDoc} RobotDoc */

/** @param {string} s as the value of an XML attribute */
const attr = (s) =>
  s.replace(/[&<"\n\t]/g, (c) => `&#${/** @type {number} */ (c.codePointAt(0))};`);

/**
 * A robot of one link, with any name.
 * @param {string} robot
 * @param {string} [link]
 * @param {string} [body] inside the link
 * @param {string} [entry]
 * @returns {RobotDoc}
 */
function robotNamed(robot, link = "base_link", body = "", entry = undefined) {
  const r = importUrdf(
    `<robot name="${attr(robot)}"><link name="${attr(link)}">${body}</link></robot>`,
    { entry },
  );
  assert.ok(r.doc, r.notes.join("; "));
  return r.doc;
}

/** Robot names that are written to break out of a file name, a Python string or a path. */
const HOSTILE_NAMES = [
  'r"+str(print("INJECTED-CODE-RAN"))[:0]+"',
  "../../../../tmp/x",
  "..",
  ".bashrc",
  "/etc/cron.d/x",
  "C:\\Windows\\x",
  'a\nimport os\nos.system("echo x")\n#',
  "a\\",
  'a"""b',
  "a'b",
  "a b",
  "a`b`",
  "a<b>&c",
  "a\u0001\u001b[31mb",
  "größe",
  "x".repeat(300),
  "",
];

test("exported package: no name of the model leaves the package or reaches the launch file as code", async () => {
  for (const name of HOSTILE_NAMES) {
    const doc = robotNamed(name || "robot");
    const shown = JSON.stringify(name);
    const p = await buildPackage(doc);
    // Every path stays inside the package's folder, whatever unpacks it.
    for (const f of p.files) {
      assert.ok(isSafeEntryPath(f.path), `${shown}: ${f.path}`);
      assert.ok(f.path.startsWith(`${p.name}/`), `${shown}: ${f.path}`);
    }
    // A package name as REP 144 asks, and short enough to be a folder anywhere.
    assert.match(p.name, /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/, shown);
    assert.ok(p.name.length <= 80 + "_description".length, shown);
    assert.equal(p.name, `${packageStem(doc.name)}_description`);
    const urdf = p.files.filter((f) => /\/urdf\//.test(f.path)).map((f) => f.path);
    assert.equal(urdf.length, 1, shown);
    const stem = urdf[0].slice(`${p.name}/urdf/`.length, -".urdf".length);
    assert.match(stem, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/, shown);
    // The launch file names that file, and nothing of the name stands outside the string.
    const text = (/** @type {string} */ s) => String(p.files.find((f) => f.path.endsWith(s))?.data);
    const launch = text("display.launch.py");
    assert.ok(
      launch.includes(
        `    share = get_package_share_directory("${p.name}")\n` +
          `    with open(os.path.join(share, "urdf", "${stem}.urdf"), encoding="utf-8") as f:\n`,
      ),
      shown,
    );
    // The same launch file as for any robot, but for those two names.
    const plain = String(
      (await buildPackage(robotNamed("plain"))).files.find((f) =>
        f.path.endsWith("display.launch.py"),
      )?.data,
    );
    assert.equal(
      launch,
      plain.replaceAll("plain_description", p.name).replace('"plain.urdf"', `"${stem}.urdf"`),
      shown,
    );
    // package.xml is XML, with the name as text.
    assert.equal(parseDocument(text("package.xml")).name, "package", shown);
    // The README keeps the name inside its code span.
    const line = text("README.md").split("\n")[2];
    assert.match(line, /^Robot description of `[^`\n]*`, generated by$/, shown);
    // The archive is written, and its names are the same paths.
    const z = await packageZip(doc);
    assert.deepEqual(
      listZip(z.zip).map((e) => e.name),
      p.files.map((f) => f.path),
    );
    // A name that is not a file name is said to have been changed.
    if (stem !== doc.name)
      assert.ok(
        p.notes.some((n) => /is not a file name/.test(n)),
        shown,
      );
  }
});

test("exported package: the model CI builds with colcon and loads with ros2 launch", async () => {
  // scripts/ros2_package_check.sh looks for this package by its name, and fails
  // if loading its launch file prints the word that the robot's name would print.
  const urdf = readFileSync(new URL("fixtures/hostile_names.urdf", import.meta.url), "utf8");
  assert.match(urdf, /<robot name='r"\+str\(print\("INJ"\+"ECTED"\)\)\[:0\]\+"'>/);
  const r = importUrdf(urdf, {});
  assert.ok(r.doc, r.notes.join("; "));
  const p = await buildPackage(r.doc);
  assert.equal(p.name, "r_str_print_inj_ected_0_description");
  const text = (/** @type {string} */ s) => String(p.files.find((f) => f.path.endsWith(s))?.data);
  // The name is in no file as code: the launch file has it in a file name only.
  assert.ok(!text("display.launch.py").includes("print("));
  assert.ok(text("display.launch.py").includes('"r__str_print__INJ___ECTED_____0___.urdf"'));
  assert.ok(text("display.rviz").includes('    Fixed Frame: "base: [link] #1, {a: b}"\n'));
  // The URDF keeps every name as it was.
  const back = importUrdf(text(".urdf"), {});
  assert.equal(back.doc?.name, 'r"+str(print("INJ"+"ECTED"))[:0]+"');
  assert.deepEqual(
    back.doc?.links.map((l) => l.name),
    ["base: [link] #1, {a: b}", "'top' \"link\""],
  );
  assert.deepEqual(
    back.doc?.joints.map((j) => j.name),
    ["turn: !!python/object 'x'"],
  );
});

test("exported package: a robot with an ordinary name gets the files it had", async () => {
  for (const [name, pkg] of [
    ["mecanum_bot", "mecanum_bot_description"],
    ["R2-D2", "r2_d2_description"],
    ["arm.v2", "arm_v2_description"],
    ["robot1", "robot1_description"],
    ["_x", "x_description"],
    ["studio_mecanum", "studio_mecanum_description"],
  ]) {
    const p = await buildPackage(robotNamed(name));
    assert.equal(p.name, pkg);
    assert.ok(p.files.some((f) => f.path === `${pkg}/urdf/${name}.urdf`));
    assert.ok(!p.notes.some((n) => /is not a file name/.test(n)));
  }
  // The package's name from the robot's: one "_" where other characters stood, none
  // at either end, a letter first, 80 characters at most.
  for (const [name, stem] of [
    ["my--robot", "my_robot"],
    ["a__b", "a_b"],
    ["trailing_", "trailing"],
    ["größe", "gr_e"],
    ["2wd bot", "wd_bot"],
    ["__", "robot"],
    ["42", "robot"],
    ["", "robot"],
    ["x".repeat(300), "x".repeat(80)],
    [`${"ab_".repeat(26)}__c`, "ab_".repeat(26) + "c"],
    [`${"a".repeat(79)}_b`, "a".repeat(79)],
    ['r"+str(print("INJ"+"ECTED"))[:0]+"', "r_str_print_inj_ected_0"],
  ])
    assert.equal(packageStem(name), stem, name);
  // A package name that is given is taken as it is, or refused.
  assert.equal((await buildPackage(robotNamed("r"), { packageName: "my__pkg" })).name, "my__pkg");
  await assert.rejects(
    buildPackage(robotNamed("r"), { packageName: "My Pkg" }),
    /not a valid ROS package name/,
  );
});

test("exported package: a link's name is a string in the RViz configuration, whatever it holds", async () => {
  /** @param {string} link */
  const fixedFrame = async (link) => {
    const p = await buildPackage(robotNamed("r", link));
    const lines = String(p.files.find((f) => f.path.endsWith("display.rviz"))?.data).split("\n");
    const at = lines.findIndex((l) => l.startsWith("    Fixed Frame: "));
    assert.ok(at >= 0);
    // The configuration has as many lines as for any robot: the name added none.
    assert.equal(lines.length, 33, link);
    return lines[at].slice("    Fixed Frame: ".length);
  };
  assert.equal(await fixedFrame("base_link"), "base_link");
  assert.equal(await fixedFrame("robot/base-link.1"), "robot/base-link.1");
  assert.equal(await fixedFrame("base: [x]\nEvil: 1"), '"base: [x]\\nEvil: 1"');
  assert.equal(await fixedFrame("a # b"), '"a # b"');
  assert.equal(await fixedFrame("*anchor"), '"*anchor"');
  assert.equal(await fixedFrame('a"b'), '"a\\"b"');
  // A word that YAML reads as something other than a string is a link's name here.
  for (const word of ["true", "False", "null", "NULL", "Yes", "NO", "on", "Off", "y", "N"])
    assert.equal(await fixedFrame(word), `"${word}"`, word);
  assert.equal(await fixedFrame("truex"), "truex");
  assert.equal(await fixedFrame("nullable/frame"), "nullable/frame");

  // Read back by a YAML reader (the one behind xacro.load_yaml, which follows
  // PyYAML), a name is the string it was: no word is a boolean or a null, no
  // character ends the scalar, and none is one that a reader refuses or folds.
  /** @param {string} name */
  const readBack = (name) =>
    /** @type {Map<string, unknown>} */ (parseYaml(`k: ${yamlScalar(name)}\n`)).get("k");
  const words = [
    ..."true false null yes no on off y n ~ 1 1.5 1e3 0x1F 0o17 .inf .nan 2001-01-01 1:30 <<".split(
      " ",
    ),
    "",
    " ",
    " a ",
    "a b",
    "a: b",
    "- a",
    "? a",
    "a #b",
    "#a",
    "&a",
    "*a",
    "!a",
    "|",
    ">",
    "%a",
    "@a",
    "`a",
    "[a]",
    "{a: b}",
    "a,b",
    "'a'",
    '"a"',
    "a\\b",
    "a\\",
    "a\tb",
    "a\nb",
    "a\rb",
    "a\r\nb",
    "a\u0000b",
    "a\u001bb",
    "a\u007fb",
    "a\u0085b",
    "a\u009bb",
    "a\u00a0b",
    "a\u2028b",
    "a\u2029b",
    "\ufeffa",
    "a\ufffeb",
    "a\uffffb",
    "\\\u2028",
    "é",
    "机器人",
    "a\u{1f600}b",
  ];
  for (const w of words)
    for (const s of [w, w.toUpperCase(), `${w}x`, `x${w}`])
      assert.equal(readBack(s), s, JSON.stringify(s));
  // And 2,000 names made of the characters that matter to YAML.
  let seed = 4242;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const alphabet = [
    ..."abN01_-./:#,[]{}&*!|>'\"%@`~?<= \\",
    "\t",
    "\n",
    "\r",
    "\u0000",
    "\u001b",
    "\u007f",
    "\u0085",
    "\u009b",
    "\u2028",
    "\u2029",
    "\ufeff",
    "\uffff",
    "é",
    "\u{1f600}",
  ];
  for (let i = 0; i < 2000; i++) {
    let s = "";
    for (let n = 1 + Math.floor(rnd() * 6); n > 0; n--)
      s += alphabet[Math.floor(rnd() * alphabet.length)];
    assert.equal(readBack(s), s, JSON.stringify(s));
  }
  // In the file of a package, too.
  for (const link of ["null", "Yes", "a\u2028b", "a\u0085b", "a\u007fb", "off"]) {
    const p = await buildPackage(robotNamed("r", link));
    const text = String(p.files.find((f) => f.path.endsWith("display.rviz"))?.data);
    const config = /** @type {Map<string, any>} */ (parseYaml(text));
    assert.equal(
      config.get("Visualization Manager").get("Global Options").get("Fixed Frame"),
      link,
      JSON.stringify(link),
    );
  }
});

test("exported package: only mesh files are copied, under names that are file names", async () => {
  const fs = new VirtualFs();
  const bytes = (/** @type {string} */ s) => async () => new TextEncoder().encode(s);
  fs.addText("/ws/bot/urdf/bot.urdf", "<robot/>");
  fs.addLazy("/ws/bot/meshes/body.stl", bytes("solid body"));
  fs.addLazy("/ws/bot/meshes/Wheel.DAE", bytes("<COLLADA/>"));
  fs.addLazy("/ws/bot/meshes/my part (1).obj", bytes("o part"));
  fs.addLazy("/ws/secret/id_rsa", bytes("SECRET-CONTENT-1"));
  fs.addLazy("/ws/secret/.env", bytes("SECRET-CONTENT-2"));
  fs.addLazy("/ws/secret/notes.txt", bytes("SECRET-CONTENT-3"));
  fs.addLazy("/ws/other/part.stl", bytes("solid other"));
  const mesh = (/** @type {string} */ f) =>
    `<visual><geometry><mesh filename="${attr(f)}"/></geometry></visual>`;
  const doc = robotNamed(
    "bot",
    "base_link",
    [
      "../meshes/body.stl",
      "../meshes/Wheel.DAE",
      "../meshes/my part (1).obj",
      "../../secret/id_rsa",
      "../../secret/.env",
      "file:///ws/secret/notes.txt",
      "../../other/part.stl",
    ]
      .map(mesh)
      .join(""),
    "/ws/bot/urdf/bot.urdf",
  );
  const p = await buildPackage(doc, { meshFs: fs });
  assert.deepEqual(
    p.files.filter((f) => f.path.includes("/meshes/")).map((f) => f.path),
    [
      "bot_description/meshes/Wheel.DAE",
      "bot_description/meshes/body.stl",
      "bot_description/meshes/my_part__1_.obj",
      "bot_description/meshes/part.stl",
    ],
  );
  // Nothing of the other files is in the package.
  const all = p.files
    .map((f) => (typeof f.data === "string" ? f.data : new TextDecoder().decode(f.data)))
    .join("\n");
  assert.ok(!all.includes("SECRET-CONTENT"));
  assert.ok(all.includes("solid other"));
  // Each one is named with the reason, and the URDF still refers to it.
  const refused = p.notes.filter((n) => /was not copied/.test(n));
  assert.equal(refused.length, 3);
  assert.match(refused[0], /'\.\.\/\.\.\/secret\/id_rsa'.*a file without an extension/);
  assert.match(refused[1], /'\.\.\/\.\.\/secret\/\.env'.*a \.env file/);
  assert.match(refused[2], /notes\.txt'.*a \.txt file: only \.stl, \.dae, \.obj/);
  const urdf = String(p.files.find((f) => f.path.endsWith("bot.urdf"))?.data);
  assert.match(urdf, /filename="\.\.\/\.\.\/secret\/id_rsa"/);
  assert.match(urdf, /filename="package:\/\/bot_description\/meshes\/my_part__1_\.obj"/);
  // A mesh from outside the robot's own folders is copied, and said to be.
  const outside = p.notes.filter((n) => /copied from outside/.test(n));
  assert.equal(outside.length, 1);
  assert.match(
    outside[0],
    /^1 mesh file\(s\) were copied from outside \/ws\/bot, .*: \/ws\/other\/part\.stl\./,
  );
  assert.deepEqual(MESH_EXTENSIONS, [".stl", ".dae", ".obj", ".glb", ".gltf", ".ply"]);
});

test("file names from a model's names", () => {
  assert.equal(safeFileName("studio_mecanum", "robot"), "studio_mecanum");
  assert.equal(safeFileName("a b/c", "robot"), "a_b_c");
  assert.equal(safeFileName("../x", "robot"), "_x");
  assert.equal(safeFileName("...", "robot"), "robot");
  assert.equal(safeFileName("", "robot"), "robot");
  assert.equal(safeFileName("___", "robot"), "robot");
  assert.equal(safeFileName(".hidden", "robot"), "hidden");
  assert.equal(safeFileName("größe", "robot"), "gr__e");
  assert.equal(safeFileName("日本", "robot"), "robot");
  // A long name keeps its extension.
  const long = safeFileName(`${"m".repeat(200)}.stl`, "mesh.stl");
  assert.equal(long.length, 100);
  assert.ok(long.endsWith(".stl"));
  assert.equal(safeFileName("x".repeat(200), "robot").length, 100);
});

test("zip writer: a path that would leave the folder it is unpacked into is refused", () => {
  for (const path of [
    "../x",
    "a/../../x",
    "a/..",
    "/etc/passwd",
    "C:/x",
    "c:x",
    "a\\..\\x",
    "a//b",
    "a/./b",
    "a/",
    "",
    "a\nb",
    "a\u0000b",
  ]) {
    assert.equal(isSafeEntryPath(path), false, JSON.stringify(path));
    assert.throws(() => writeZip([{ path, data: "x" }]), /not a path for an archive/);
  }
  for (const path of ["a", "a/b.txt", "a/b c/ü.bin", "a/.hidden", "a/b..c", "..a/b"])
    assert.equal(isSafeEntryPath(path), true, path);
});

// ---------------------------------------------------------------- settings

test("simulation settings: a key that every object has is no setting, from a link, a file or --set", async () => {
  const before = Object.getOwnPropertyNames(Object.prototype).sort();
  const toString = Object.prototype.toString;
  for (const text of [
    '{"toString": {"x": 1}}',
    '{"valueOf": 5}',
    '{"constructor": {"prototype": {"polluted": true}}}',
    '{"__proto__": {"polluted": true}}',
    '{"hasOwnProperty": true}',
    '{"lidar": {"__proto__": {"beams": 9}}}',
    '{"lidar": {"constructor": 1}}',
    '{"drive": {"pid": {"toString": 2}}}',
  ]) {
    assert.throws(
      () => normalizeSettings(JSON.parse(text)),
      (e) => e instanceof RangeError && /^unknown simulation setting '/.test(e.message),
      text,
    );
  }
  assert.equal(Object.prototype.toString, toString);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  // A dotted key is followed through fields of its own only, and then checked like the rest.
  for (const key of [
    "constructor.prototype.polluted",
    "__proto__.polluted",
    "lidar.__proto__.polluted",
    "toString.x",
    "lidar.constructor.prototype.polluted",
  ]) {
    /** @type {Record<string, any>} */
    const given = {};
    setSetting(given, key, true);
    assert.equal(/** @type {any} */ ({}).polluted, undefined, key);
    assert.equal(/** @type {any} */ (Object).polluted, undefined, key);
    assert.throws(() => normalizeSettings(given), /unknown simulation setting/, key);
  }
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
  /** @type {Record<string, any>} */
  const good = {};
  setSetting(good, "lidar.beams", 90);
  setSetting(good, "lidar.maxRange", 6);
  setSetting(good, "seed", 7);
  assert.deepEqual(good, { lidar: { beams: 90, maxRange: 6 }, seed: 7 });
  const s = normalizeSettings(good);
  assert.deepEqual([s.lidar.beams, s.lidar.maxRange, s.seed], [90, 6, 7]);
  // The command line.
  /** @param {string[]} argv */
  const cli = async (argv) => {
    let out = "";
    let err = "";
    const code = await main(argv, {
      out: (t) => (out += t),
      err: (t) => (err += t),
      writeFile: () => {},
      exists: () => false,
      readText: () => "",
      mkdir: () => {},
      now: () => 0,
    });
    return { code, out, err };
  };
  for (const [set, re] of /** @type {[string, RegExp][]} */ ([
    ["constructor.prototype.polluted=true", /unknown simulation setting 'constructor'/],
    [
      "lidar.constructor.prototype.polluted=true",
      /unknown simulation setting 'lidar\.constructor'/,
    ],
    ["toString=1", /unknown simulation setting 'toString'/],
    ["__proto__.polluted=1", /--set expects key=value/],
  ])) {
    const r = await cli(["sim", "mecanum", "--seconds", "0.1", "--set", set]);
    assert.notEqual(r.code, 0, set);
    assert.match(r.err, re, set);
  }
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  const ok = await cli(["sim", "mecanum", "--seconds", "0.1", "--set", "lidar.beams=90"]);
  assert.equal(ok.code, 0, ok.err);
  const long = await cli(["sim", "mecanum", "--seconds", String(MAX_SIM_SECONDS + 1)]);
  assert.notEqual(long.code, 0);
  assert.match(long.err, /--seconds must be in \(0, 3600\]/);
});

test("a LiDAR described in the model stays within what the settings allow", () => {
  const world = /** @type {import("../src/core/sim/world.js").SimWorld} */ (bundledWorld("lab"));
  const settings = normalizeSettings({}).lidar;
  /** @param {Record<string, unknown>} gazebo */
  const model = (gazebo) =>
    lidarModel(
      /** @type {any} */ ({
        kind: "lidar2d",
        link: "laser",
        planar: { x: 0, y: 0, theta: 0 },
        height: 0.2,
        gazebo: { type: "gpu_ray", name: "l", ...gazebo },
      }),
      settings,
      world,
    );
  // What a model may ask for is what a user may set, no more.
  const greedy = model({
    samples: 1e9,
    rangeMin: -5,
    rangeMax: 1e300,
    rangeNoise: 50,
    updateRate: 1e6,
  });
  assert.deepEqual(
    [greedy.config.beams, greedy.config.maxRange, greedy.minRange, greedy.config.rangeNoise],
    [
      clampSetting("lidar.beams", Infinity),
      clampSetting("lidar.maxRange", Infinity),
      0,
      clampSetting("lidar.rangeNoise", Infinity),
    ],
  );
  assert.deepEqual(
    [greedy.config.beams, greedy.config.maxRange, greedy.config.rangeNoise, greedy.rateHz],
    [2000, 60, 1, 50],
  );
  assert.match(
    greedy.source,
    /^URDF <gazebo> tag \(limited to what the settings allow: beams 2000, minimum range 0, maximum range 60, range noise 1, rate 50\)$/,
  );
  // A model within the limits is taken as it is, and says so.
  const plain = model({
    samples: 360,
    rangeMin: 0.12,
    rangeMax: 3.5,
    rangeNoise: 0.01,
    updateRate: 5,
  });
  assert.deepEqual(
    [
      plain.config.beams,
      plain.config.maxRange,
      plain.minRange,
      plain.config.rangeNoise,
      plain.rateHz,
    ],
    [360, 3.5, 0.12, 0.01, 5],
  );
  assert.equal(plain.source, "URDF <gazebo> tag");
  // 360.4 samples are 360 beams: rounded, not limited.
  assert.equal(model({ samples: 360.4 }).source, "URDF <gazebo> tag");
  assert.equal(model({ samples: 360.4 }).config.beams, 360);
  // Values that are no numbers are left out; a range the wrong way round falls back to the settings'.
  const odd = model({ samples: NaN, rangeMax: Infinity, updateRate: NaN, rangeNoise: -Infinity });
  assert.deepEqual(
    [odd.config.beams, odd.config.maxRange, odd.config.rangeNoise, odd.rateHz],
    [settings.beams, settings.maxRange, settings.rangeNoise, settings.rateHz],
  );
  const swapped = model({ rangeMin: 5, rangeMax: 0.5 });
  assert.deepEqual(
    [swapped.minRange, swapped.config.maxRange],
    [settings.minRange, settings.maxRange],
  );
  assert.match(swapped.source, /range of the settings/);
  assert.equal(clampSetting("lidar.beams", 7.6), 8);
  assert.equal(clampSetting("lidar.maxRange", 0.1), 0.5);
});

// ------------------------------------------------------------------- scans

test("a scan with any range, angle or pose is taken into the map as before, in bounded time", () => {
  const grid = () => createGrid(10, 10, 0.05, -5, -5);
  const angles = Float64Array.from({ length: 180 }, (_, i) => (i * 2 * Math.PI) / 180);
  const pose = { x: 0.3, y: -0.2, theta: 0.4 };
  /** @param {number[] | Float64Array} ranges */
  const scan = (ranges) => ({ angles, ranges: Float64Array.from(ranges), maxRange: 8 });
  const short = scan(Array.from({ length: 180 }, (_, i) => (i % 7 === 0 ? NaN : 1 + (i % 5))));
  /**
   * In how many cells two maps differ. (Not deepEqual: where two maps of 40,000 cells
   * differ, describing how takes more memory than the test has.)
   * @param {{ logOdds: Float32Array }} g1
   * @param {{ logOdds: Float32Array }} g2
   */
  const differing = (g1, g2) =>
    g1.logOdds.reduce((n, v, k) => n + (v === g2.logOdds[k] ? 0 : 1), 0);
  const a = grid();
  integrateWithinGrid(a, pose, short);
  assert.ok(a.logOdds.some((v) => v > 0) && a.logOdds.some((v) => v < 0));
  // Whatever lidar-slam-lab's own integrateScan() finishes on, this gives cell for cell:
  // rays inside the grid, across it, far beyond it, backwards, from a sensor inside,
  // outside, on the edge, far away, and from one mounted off the robot's centre.
  let seed = 12345;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (/** @type {number[]} */ list) => list[Math.floor(rnd() * list.length)];
  let touched = 0;
  let untouched = 0;
  for (let n = 0; n < 400; n++) {
    const where = pick([1, 1, 1, 4.99, 5, 5.01, 8, 30, 300, 900]);
    const p = {
      x: (rnd() * 2 - 1) * where,
      y: (rnd() * 2 - 1) * where,
      theta: (rnd() * 2 - 1) * 7,
    };
    const longest = pick([2, 8, 20, 60, 400, MAX_SCAN_RANGE]);
    const beams = 1 + Math.floor(rnd() * 24);
    /** @type {import("../vendor/lidar-slam-lab/src/lidar.js").Scan} */
    const sc = {
      angles: Float64Array.from({ length: beams }, () => (rnd() * 2 - 1) * 7),
      ranges: Float64Array.from({ length: beams }, () => {
        const k = rnd();
        if (k < 0.08) return NaN;
        if (k < 0.14) return -rnd() * longest;
        if (k < 0.2) return 0;
        return rnd() * longest;
      }),
      maxRange: longest,
    };
    if (rnd() < 0.3) sc.origin = { x: rnd() - 0.5, y: rnd() - 0.5, theta: rnd() * 6 };
    const here = grid();
    const there = grid();
    // Some cells are at a limit already, where a value is held.
    if (rnd() < 0.3) {
      const v = pick([here.params.min, here.params.max, 3.9]);
      here.logOdds.fill(v);
      there.logOdds.fill(v);
    }
    const start = Float32Array.from(here.logOdds);
    integrateWithinGrid(here, p, sc);
    integrateScan(there, p, sc);
    assert.equal(differing(here, there), 0, `case ${n}: ${JSON.stringify(p)}`);
    if (here.logOdds.some((v, k) => v !== start[k])) touched++;
    else untouched++;
  }
  assert.ok(
    touched > 150 && untouched > 30,
    `${touched} scans changed the map, ${untouched} did not`,
  );
  // Rays far beyond anything: no hit, the cells along them free, and a time
  // that does not grow with the range (1,000 km took 24 s before). Where the
  // end of a ray is beyond what a number holds, it ends nowhere: no return.
  for (const [far, ends] of /** @type {[number, boolean][]} */ ([
    [1e4, true],
    [1e6, true],
    [1e12, true],
    [1e300, true],
    [Number.MAX_VALUE, false],
    [Infinity, false],
  ])) {
    for (const sign of [1, -1]) {
      const g = grid();
      const t0 = performance.now();
      integrateWithinGrid(g, pose, scan(new Array(180).fill(sign * far)));
      const ms = performance.now() - t0;
      assert.ok(ms < 2000, `${sign * far} m: ${ms} ms`);
      assert.ok(!g.logOdds.some((v) => v > 0), `${sign * far} m: a hit inside the grid`);
      const free = g.logOdds.filter((v) => v < 0).length;
      if (ends) assert.ok(free > 5000, `${sign * far} m: ${free} free cells`);
      else assert.equal(free, 0, `${sign * far} m`);
    }
  }
  // As far away as a sensor is taken from, and with as many beams as a scan may
  // have at the longest range: the steps to the grid and across it, no more.
  const many = 2000;
  const wide = {
    angles: Float64Array.from({ length: many }, (_, i) => (i * 2 * Math.PI) / many),
    ranges: new Float64Array(many).fill(Number.MAX_VALUE),
    maxRange: 8,
  };
  const t1 = performance.now();
  const farGrid = grid();
  integrateWithinGrid(farGrid, { x: -5 - MAX_SCAN_RANGE, y: 0, theta: 0 }, wide);
  assert.ok(performance.now() - t1 < 10000, `${performance.now() - t1} ms`);
  // An angle that is no number is no return for its beam (its ray was walked without end).
  const none = [NaN, Infinity, -Infinity];
  const noAngle = {
    angles: Float64Array.from(angles, (v, i) => (i % 3 === 0 ? none[(i / 3) % 3] : v)),
    ranges: Float64Array.from({ length: 180 }, () => 2),
    maxRange: 8,
  };
  const withNaN = grid();
  integrateWithinGrid(withNaN, pose, noAngle);
  const same = grid();
  integrateScan(same, pose, {
    ...noAngle,
    ranges: Float64Array.from(noAngle.ranges, (r, i) => (i % 3 === 0 ? NaN : r)),
  });
  assert.equal(differing(withNaN, same), 0);
  assert.ok(withNaN.logOdds.some((v) => v > 0));
  // A scan from nowhere, or from too far outside the grid, changes nothing.
  for (const p of [
    { x: NaN, y: 0, theta: 0 },
    { x: 0, y: Infinity, theta: 0 },
    { x: 0, y: 0, theta: NaN },
    { x: 0, y: 0, theta: Infinity },
    { x: 1e300, y: 0, theta: 0 },
    { x: -5 - MAX_SCAN_RANGE - 1, y: 0, theta: 0 },
  ]) {
    const g = grid();
    integrateWithinGrid(g, p, scan(new Array(180).fill(1e9)));
    assert.ok(
      g.logOdds.every((v) => v === 0),
      JSON.stringify(p),
    );
  }
  // Just inside that distance it is taken.
  const edge = grid();
  const at = { x: -5 - MAX_SCAN_RANGE + 1, y: 0, theta: 0 };
  integrateWithinGrid(edge, at, scan(new Array(180).fill(1e9)));
  assert.ok(edge.logOdds.some((v) => v < 0));
});

test("scan messages and recorded scans: range_max, angles and times have limits", () => {
  const h = { stamp: { sec: 1, nanosec: 0 }, frame_id: "laser" };
  const msg = (/** @type {Record<string, unknown>} */ o) => ({
    header: h,
    angle_min: 0,
    angle_increment: 0.1,
    range_min: 0.1,
    range_max: 8,
    ranges: [1, 5, 2000, 1e300],
    ...o,
  });
  // Drivers that give the largest number there is as range_max: read as the limit.
  for (const rmax of [1e300, Number.MAX_VALUE, 5000]) {
    const s = M.laserScan(msg({ range_max: rmax }));
    assert.equal(s.range_max, MAX_SCAN_RANGE);
    assert.equal(M.LIMITS.range, MAX_SCAN_RANGE);
    assert.deepEqual(
      Array.from(s.ranges, (v) => (Number.isNaN(v) ? null : v)),
      [1, 5, null, null],
    );
  }
  assert.equal(M.laserScan(msg({ range_max: 30 })).range_max, 30);
  for (const bad of [
    { angle_increment: 1e307 },
    { angle_increment: -1e307 },
    { angle_min: 1e300 },
    { angle_min: -1001 },
    { angle_increment: 1000.5 },
  ])
    assert.throws(() => M.laserScan(msg(bad)), /angle_min \/ angle_increment beyond 1000 rad/);
  assert.equal(M.laserScan(msg({ angle_min: -1000, angle_increment: -1000 })).angle_min, -1000);
  // The same for a recording's scans.
  const head = (/** @type {Record<string, unknown>} */ o) =>
    JSON.stringify({
      header: {
        frame_id: "laser",
        angle_min: 0,
        angle_increment: 0.1,
        range_min: 0.1,
        range_max: 8,
        scan_time: 0.1,
        mount: { x: 0, y: 0, z: 0.1, yaw: 0 },
        ...o,
      },
    });
  const row = JSON.stringify({ t: 0, ranges: [1, 5, 2000, null] });
  const far = parseScans(`${head({ range_max: 1e300 })}\n${row}\n`);
  assert.equal(far.header.range_max, MAX_SCAN_RANGE);
  assert.deepEqual(
    Array.from(far.items[0].ranges, (v) => (Number.isNaN(v) ? null : v)),
    [1, 5, null, null],
  );
  for (const [o, re] of /** @type {[Record<string, unknown>, RegExp][]} */ ([
    [{ angle_increment: 1e307 }, /angle_increment beyond 1000 rad/],
    [{ angle_min: -1e9 }, /angle_min beyond 1000 rad/],
    [{ frame_id: "f".repeat(MAX_NAME + 1) }, /frame_id longer than 256 characters/],
  ]))
    assert.throws(
      () => parseScans(`${head(o)}\n${row}\n`),
      (e) => e instanceof RecordingError && re.test(e.message),
    );
  assert.equal(MAX_SCAN_ANGLE, M.LIMITS.angle);
  assert.equal(parseScans(`${head({ frame_id: "f".repeat(MAX_NAME) })}\n${row}\n`).items.length, 1);
  for (const t of [-1, 1e300, MAX_TIME_S + 1])
    assert.throws(
      () => parseScans(`${head({})}\n${JSON.stringify({ t, ranges: [1] })}\n`),
      /line 2: "t" is not a time/,
    );
  assert.equal(
    parseScans(`${head({})}\n${JSON.stringify({ t: MAX_TIME_S, ranges: [1] })}\n`).items[0].t,
    1e10,
  );
});

// --------------------------------------------------------------- recordings

/** A short simulated recording, as its files. */
function recorded() {
  const doc = generate("mecanum", {});
  const model = modelFromDoc(doc);
  const r = simRobot(model, doc);
  assert.ok(r.ok);
  const world = /** @type {import("../src/core/sim/world.js").SimWorld} */ (bundledWorld("lab"));
  const sim = createSim(r.robot, world, normalizeSettings({}), { log: true });
  const route = createRoute("square", r.robot, world);
  for (let k = 0; k < 150; k++) step(sim, route.next(sim.drive, sim.t).twist);
  const files = recordingFiles(sim, { route: "square", input: "mecanum", worldId: world.id });
  /** @type {Record<string, string>} */
  const text = {};
  for (const [name, data] of Object.entries(files)) if (typeof data === "string") text[name] = data;
  return { files: text, model, doc };
}

test("recording tables: times are times, names have a length, and a header cannot make memory", () => {
  const csv = (/** @type {string} */ body) =>
    parseCsv(`t,x\n${body}`, "f.csv", ["t"], { time: "t" });
  assert.deepEqual(Array.from(csv("0,1\n0.5,2\n").col.t), [0, 0.5]);
  for (const cell of ["nan", "inf", "-inf", "-1", "-0.001", "1e300", String(MAX_TIME_S * 1.01), ""])
    assert.throws(
      () => csv(`0,1\n${cell},2\n`),
      (e) =>
        e instanceof RecordingError &&
        e.message === "f.csv line 3: t is not a time (a number from 0 to 10000000000)",
      cell,
    );
  assert.equal(csv(`${MAX_TIME_S},1\n`).col.t[0], MAX_TIME_S);
  // Microseconds, as the firmware's wheel telemetry counts.
  const us = (/** @type {string} */ v) =>
    parseCsv(`t_us,a\n${v},1\n`, "w.csv", ["t_us"], { time: "t_us", scale: 1e6 });
  assert.equal(us("1e16").col.t_us[0], 1e16);
  assert.throws(() => us("1.1e16"), /t_us is not a time \(a number from 0 to 10000000000000000\)/);
  // Other columns may hold anything a measurement holds.
  assert.deepEqual(
    Array.from(csv("0,nan\n1,inf\n2,-1e300\n").col.x, (v) => (Number.isNaN(v) ? null : v)),
    [null, Infinity, -1e300],
  );
  // Without the option, a table is read as before.
  assert.equal(parseCsv("t,x\n-5,1\n", "f.csv", ["t"]).col.t[0], -5);
  // A header of 100,000 names over 100,000 lines of one value asked for 80 GB
  // (8 bytes for every column and row) before the first line was read and refused.
  const wide = Array.from({ length: 100000 }, (_, i) => `c${i}`).join(",");
  const t0 = performance.now();
  assert.throws(
    () => parseCsv(`${wide}\n${"0\n".repeat(100000)}`, "imu.csv"),
    (e) =>
      e instanceof RecordingError &&
      e.message === "imu.csv: 100000 columns in the header, and lines too short to hold them",
  );
  assert.ok(performance.now() - t0 < 5000);
  // Where the lines hold their columns, the same header is a table.
  const full = parseCsv(`${wide}\n${new Array(100000).fill("1").join(",")}\n`, "wide.csv");
  assert.equal(full.rows, 1);
  assert.equal(full.col.c99999[0], 1);
  // A column may be called what every object has.
  const odd = parseCsv("t,constructor,__proto__,toString\n0,1,2,3\n", "odd.csv");
  assert.deepEqual(
    ["constructor", "__proto__", "toString"].map((c) => odd.col[c][0]),
    [1, 2, 3],
  );
  assert.equal(odd.col.valueOf, undefined);
  assert.equal(/** @type {any} */ ({}).t, undefined);
  assert.throws(
    () => parseCsv(`t,${"n".repeat(MAX_NAME + 1)}\n0,1\n`, "f.csv"),
    /a column name longer than 256 characters/,
  );
  assert.equal(parseCsv(`t,${"n".repeat(MAX_NAME)}\n0,1\n`, "f.csv").rows, 1);
});

test("a recording's summary cannot break the bag export or raise the work of a replay", () => {
  const { files, model, doc } = recorded();
  const base = JSON.parse(files["summary.json"]);
  /** @param {(s: any) => void} change */
  const withSummary = (change) => {
    const s = structuredClone(base);
    change(s);
    return parseRecording({ ...files, "summary.json": JSON.stringify(s) });
  };
  const plain = parseRecording(files);
  const bag = recordingToBag(plain, { name: "b", library: "test" });
  assert.ok(bag.messages > 100);
  assert.ok(bagFrames(plain).statics.length > 0);
  // Fixed joints of a summary: all of them as the format says, or the export says which is not.
  for (const [change, re] of /** @type {[(s: any) => void, RegExp][]} */ ([
    [(s) => (s.robot.static_transforms = 5), /static_transforms must be a list of at most 512/],
    [
      (s) => (s.robot.static_transforms = new Array(513).fill(s.robot.static_transforms[0])),
      /at most 512/,
    ],
    [(s) => (s.robot.static_transforms = [5]), /static_transforms\[0\] needs a parent/],
    [(s) => (s.robot.static_transforms[0].xyz = ["a", null, 1e300]), /static_transforms\[0\]/],
    [(s) => (s.robot.static_transforms[0].rpy = [0, 0]), /static_transforms\[0\]/],
    [(s) => (s.robot.static_transforms[0].rpy = [0, 0, Infinity]), /static_transforms\[0\]/],
    [(s) => (s.robot.static_transforms[0].child = ""), /static_transforms\[0\]/],
    [(s) => (s.robot.static_transforms[0].parent = "p".repeat(257)), /static_transforms\[0\]/],
    [(s) => (s.robot.static_transforms[1] = null), /static_transforms\[1\]/],
    [(s) => (s.robot.base_frame = "b".repeat(1e6)), /robot\.base_frame must be a name of 1 to 256/],
    [(s) => (s.robot.root_frame = ""), /robot\.root_frame must be a name of 1 to 256/],
    [
      (s) => (s.sensors = { ...s.sensors, imu: { frame_id: "i".repeat(257) } }),
      /sensors\.imu\.frame_id must be a name/,
    ],
  ])) {
    const rec = withSummary(change);
    assert.throws(
      () => recordingToBag(rec, { name: "b", library: "test" }),
      (e) =>
        e instanceof RecordingError && re.test(e.message) && /^summary\.json: /.test(e.message),
      String(re),
    );
    // The replay and the comparison do not use them.
    assert.ok(new ReplaySession(rec).events.length > 0);
  }
  // Without them, the bag has no /tf_static and is a bag all the same.
  for (const change of /** @type {((s: any) => void)[]} */ ([
    (s) => delete s.robot.static_transforms,
    (s) => (s.robot.static_transforms = null),
    (s) => (s.robot = 5),
    (s) => (s.robot = null),
    (s) => delete s.robot,
  ])) {
    const rec = withSummary(change);
    assert.deepEqual(bagFrames(rec).statics, []);
    assert.ok(recordingToBag(rec, { name: "b", library: "test" }).messages > 100);
  }
  assert.equal(
    bagFrames(withSummary((s) => (s.robot.base_frame = "b".repeat(256)))).baseFrame.length,
    256,
  );
  // The number of particles a summary names is work for every scan: taken within the
  // limit of the settings, and the default with a note otherwise.
  for (const particles of [1e9, MAX_PARTICLES + 1, -1, 2.5, "500", null, {}, [300]]) {
    const s = new ReplaySession(
      withSummary((x) => (x.settings_changed = { estimators: { particles } })),
    );
    s.runToEnd();
    assert.equal(
      s.track.est?.pf?.count ?? s.track.est?.settings.particles,
      DEFAULT_ESTIMATORS.particles,
    );
    assert.ok(
      s.results().notes.some((n) => /number of particles is not an integer from 0 to 5000/.test(n)),
      JSON.stringify(particles),
    );
  }
  for (const particles of [0, 40, MAX_PARTICLES]) {
    const s = new ReplaySession(
      withSummary((x) => (x.settings_changed = { estimators: { particles } })),
    );
    assert.equal(
      s.results().notes.some((n) => /particles/.test(n)),
      false,
    );
  }
  const few = new ReplaySession(
    withSummary((x) => (x.settings_changed = { estimators: { particles: 40 } })),
  );
  few.runToEnd();
  assert.equal(few.track.est?.settings.particles, 40);
  for (const particles of [MAX_PARTICLES + 1, -1, 1.5, NaN])
    assert.throws(() => new ReplaySession(plain, { particles }), /integer from 0 to 5000/);
  for (const estimators of [5, null, "x", []])
    assert.ok(
      new ReplaySession(withSummary((x) => (x.settings_changed = { estimators }))).events.length >
        0,
    );
  assert.throws(
    () =>
      createEstimators(
        { width: 4, height: 4 },
        [],
        { x: 1, y: 1, theta: 0 },
        { x: 0, y: 0, theta: 0 },
        {
          ...DEFAULT_ESTIMATORS,
          seed: 1,
          match: { ...DEFAULT_MATCH },
          clearance: 0.2,
          particles: MAX_PARTICLES + 1,
        },
      ),
    /number of particles must be an integer from 0 to 5000/,
  );
  // A recorded joint may be called what every object has: a joint like any other.
  const head = files["joint_states.csv"].split("\n")[0];
  const renamed = parseRecording({
    ...files,
    "joint_states.csv": files["joint_states.csv"].replace(
      head,
      head
        .replace("pos:front_left_wheel_joint", "pos:__proto__")
        .replace("pos:front_right_wheel_joint", "pos:constructor")
        .replace("pos:rear_left_wheel_joint", "pos:toString"),
    ),
  });
  const named = new ReplaySession(renamed);
  for (const name of ["constructor", "toString", "valueOf", "__proto__"])
    assert.equal(named.track.q[name], undefined, name);
  named.runToEnd();
  const q = named.frame().q;
  assert.deepEqual(Object.keys(q), [
    "__proto__",
    "constructor",
    "toString",
    "rear_right_wheel_joint",
  ]);
  assert.ok(Object.values(q).every((v) => typeof v === "number" && Number.isFinite(v) && v !== 0));
  assert.equal(typeof {}.toString, "function");
  // The length of the commands a recording gives is simulated up to the limit of the simulator.
  const sched = scheduleOf(plain);
  assert.ok(sched.t.length > 100);
  const cmp = compareRecordings(
    plain,
    parseRecording(runSchedule({ model, doc }, sched, plain).files),
  );
  assert.ok(cmp.fields.length > 0);
  const long = { t: [...sched.t, MAX_SIM_SECONDS + 1], twist: [...sched.twist, sched.twist[0]] };
  assert.throws(
    () => runSchedule({ model, doc }, long, plain),
    /the recording's commands run to 3601 s: at most 3600 s are simulated/,
  );
  // Columns that the comparison reads are all there, or that part is left out with a note.
  const noWheels = parseRecording({
    ...files,
    "wheel_state.csv": files["wheel_state.csv"].replace("velocity_fr", "other"),
  });
  const c2 = compareRecordings(noWheels, plain);
  assert.equal(
    c2.fields.some((f) => f.field.startsWith("wheel_state.")),
    false,
  );
  // The joint velocities stand in for the wheel telemetry, and the result says so
  // (1.5.0 stopped here with a TypeError).
  assert.equal(c2.wheelSource, "joint_states");
  assert.equal(c2.fields.filter((f) => f.field.startsWith("joint_states.")).length, 4);
  assert.ok(c2.notes.some((n) => /wheel_state\.csv lacks some of its columns/.test(n)));
  assert.equal(cmp.wheelSource, "wheel_state");
  assert.equal(
    cmp.notes.some((n) => /lacks some/.test(n)),
    false,
  );
  // Without wheel telemetry and without joint states, nothing of the wheels is compared.
  const { "wheel_state.csv": _w, "joint_states.csv": _j, ...rest } = files;
  const bare = compareRecordings(parseRecording(rest), plain);
  assert.equal(bare.wheelSource, null);
  assert.ok(bare.notes.some((n) => /wheel speeds not compared/.test(n)));
  const noCmd = parseRecording({
    ...files,
    "trajectory.csv": files["trajectory.csv"].replace("cmd_vy", "other"),
  });
  assert.equal(scheduleOf(noCmd).t.length, 0);
});

// ---------------------------------------------------------------- terminal

test("what the command line writes to a terminal: control characters are shown, not sent", () => {
  // Ordinary text is written as it is, in any script.
  for (const text of [
    "",
    "wrote out/robot.urdf\n",
    "a\tb\n",
    "lines\r\nfrom a Windows file\r\n",
    "größe, 机器人, робот, 🤖 and a\u0301 combining accent\n",
    "  ERROR xacro-error  (a.xacro:4)\n      XML parsing error\n",
  ])
    assert.equal(printable(text), text);
  // Sequences a terminal obeys, from a name in a model, a recording or a folder.
  assert.equal(printable("link '\u001b[2J\u001b[H'"), "link '\\x1b[2J\\x1b[H'");
  assert.equal(printable("\u001b]0;title\u0007"), "\\x1b]0;title\\x07");
  assert.equal(printable("\u009b31mred"), "\\x9b31mred", "a C1 control opens a sequence too");
  assert.equal(printable("ok\rfail"), "ok\\x0dfail", "a line is not written over");
  assert.equal(printable("a\r\r\nb"), "a\\x0d\r\nb");
  assert.equal(printable("a\u0000b\u0008c\u007fd"), "a\\x00b\\x08c\\x7fd");
  assert.equal(printable("form\u000cfeed\u000b"), "form\\x0cfeed\\x0b");
  // Characters that turn the order of text around, which make one name read as another.
  assert.equal(printable("gpj.\u202eexe"), "gpj.\\u202eexe");
  assert.equal(printable("\u2066a\u2069"), "\\u2066a\\u2069");
  // No character a terminal acts on is left, whatever the text.
  let all = "";
  for (let c = 0; c < 0x3000; c++) all += String.fromCharCode(c);
  const shown = printable(all);
  for (const ch of shown) {
    const c = ch.charCodeAt(0);
    const control = (c < 0x20 && c !== 9 && c !== 10) || (c >= 0x7f && c <= 0x9f);
    const bidi = (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    assert.ok(!control && !bidi, `U+${c.toString(16)}`);
  }
  assert.ok(shown.includes("\t") && shown.includes("\n") && shown.includes("\u200b"));
});
