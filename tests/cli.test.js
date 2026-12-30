// The command-line interface, run in-process through main() and once as a
// real process.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, main } from "../src/cli.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const MECANUM = join(root, "examples/studio_mecanum/urdf/studio_mecanum.urdf.xacro");
const TB3 = join(
  root,
  "examples/third_party/turtlebot3_description/urdf/turtlebot3_burger.urdf.xacro",
);

/** @param {string[]} argv */
function cli(argv) {
  let out = "";
  let err = "";
  /** @type {Record<string, any>} */
  const written = {};
  const code = main(argv, {
    out: (t) => (out += t),
    err: (t) => (err += t),
    writeFile: (p, d) => (written[p] = d),
    exists: (p) => existsSync(p),
  });
  return {
    code,
    get out() {
      return out;
    },
    get err() {
      return err;
    },
    written,
  };
}

test("help, version and usage errors", () => {
  assert.match(cli(["--help"]).out, /robot-studio xacro <in\.xacro>/);
  assert.equal(cli(["--help"]).code, EXIT.ok);
  assert.match(cli(["--version"]).out, /^\d+\.\d+\.\d+\n$/);
  assert.equal(cli([]).code, EXIT.usage);
  assert.equal(cli(["frobnicate", "x"]).code, EXIT.usage);
  assert.match(cli(["frobnicate", "x"]).err, /unknown command 'frobnicate'/);
  assert.equal(cli(["xacro"]).code, EXIT.usage);
  assert.equal(cli(["xacro", MECANUM, "extra"]).code, EXIT.usage);
  assert.equal(cli(["xacro", MECANUM, "--nope"]).code, EXIT.usage);
  assert.equal(cli(["xacro", MECANUM, "--arg", "noequals"]).code, EXIT.usage);
  const missing = cli(["check", join(root, "nope.xacro")]);
  assert.equal(missing.code, EXIT.usage);
  assert.match(missing.err, /cannot read file/);
});

test("xacro expands with --arg and name:= arguments and writes -o", () => {
  const r = cli(["xacro", MECANUM, "--arg", "use_lidar=false", "use_camera:=false"]);
  assert.equal(r.code, EXIT.ok, r.err);
  assert.match(r.out, /^<\?xml version="1.0" \?>/);
  assert.doesNotMatch(r.out, /lidar_link/);
  assert.doesNotMatch(r.out, /camera_link/);
  const full = cli(["xacro", MECANUM]);
  assert.match(full.out, /<link name="lidar_link">/);
  const o = cli(["xacro", MECANUM, "-o", "out.urdf"]);
  assert.match(o.written["out.urdf"], /<robot name="studio_mecanum">/);
  assert.match(o.err, /wrote out\.urdf/);
});

test("xacro errors exit 2 with file and line", () => {
  const tmp = mkdtempSync(join(process.env.TMP ?? tmpdir(), "cli-"));
  try {
    const f = join(tmp, "bad.xacro");
    writeFileSync(
      f,
      '<robot xmlns:xacro="http://www.ros.org/wiki/xacro" name="b">\n  <link name="${nope}"/>\n</robot>\n',
    );
    const r = cli(["xacro", f]);
    assert.equal(r.code, EXIT.errors);
    assert.match(r.err, /bad\.xacro:2: NameError: name 'nope' is not defined/);
    const c = cli(["check", f]);
    assert.equal(c.code, EXIT.errors);
    assert.match(c.out, /ERROR xacro-error/);
    const w = join(tmp, "warn.xacro");
    writeFileSync(
      w,
      '<robot xmlns:xacro="http://www.ros.org/wiki/xacro" name="w"><xacro:property name="p" value="1" odd="2"/><link name="a"/></robot>',
    );
    const wr = cli(["xacro", w]);
    assert.equal(wr.code, EXIT.ok);
    assert.match(wr.err, /warning: xacro:property: unknown attribute\(s\): odd/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("check reports findings with files, honours --strict and --json, finds packages", () => {
  const r = cli(["check", MECANUM]);
  assert.equal(r.code, EXIT.ok, r.out);
  assert.match(r.out, /robot 'studio_mecanum': 11 links, 10 joints/);
  assert.match(r.out, /meshes: 2 of 2 found/);
  // Meshes are found and not measured: which inertials that leaves unchecked is said.
  assert.match(
    r.out,
    /\n {2}inertia against shapes: 6 link\(s\) checked, 2 with a mesh not checked \(the page measures meshes\)\n/,
  );
  assert.match(r.out, /0 error\(s\), 0 warning\(s\), 1 note\(s\)/);
  assert.match(r.out, /INFO  wheel-base-summary  \(.*mecanum_wheel\.xacro:\d+\)/);
  const tb = cli(["check", TB3, "--strict"]);
  assert.equal(tb.code, EXIT.warnings);
  const j = cli(["check", TB3, "--json"]);
  const report = JSON.parse(j.out);
  assert.equal(report.tool, "robot-studio");
  assert.equal(report.xacro, true);
  assert.equal(report.files.length, 3);
  assert.equal(report.summary.links, 7);
  assert.equal(report.meshes.length, 4);
  assert.deepEqual(report.inertiaAgainstShapes, {
    judged: ["caster_back_link"],
    unmeasured: ["base_link", "wheel_left_link", "wheel_right_link", "base_scan"],
  });
  assert.deepEqual(
    report.findings
      .filter((/** @type {{ id: string }} */ f) => f.id === "inertia-exceeds-shapes")
      .map((/** @type {{ target: { name: string } }} */ f) => f.target.name),
    ["caster_back_link"],
  );
  // A robot without meshes has nothing left unchecked, and no line about it.
  const rr = cli([
    "check",
    join(
      root,
      "examples/third_party/ros2_control_demos/example_1/description/urdf/rrbot.urdf.xacro",
    ),
  ]);
  assert.doesNotMatch(rr.out, /inertia against shapes/);
  assert.ok(
    report.findings.every((/** @type {{ file: string }} */ f) => typeof f.file === "string"),
  );
  // Without discovery of its package, $(find) fails: give it explicitly.
  const plain = cli([
    "check",
    join(root, "tests/corpus/features/includes.xacro"),
    "--package",
    `demo_parts=${join(root, "tests/corpus/features/pkgs/demo_parts")}`,
  ]);
  assert.match(plain.out, /mesh-missing/);
  assert.equal(plain.code, EXIT.errors, "the feature fixture is not a complete robot");
});

test("the installed bin runs as a process with the same exit codes", () => {
  const bin = join(root, "bin/robot-studio.js");
  const out = execFileSync(process.execPath, [bin, "xacro", MECANUM, "use_camera:=false"], {
    encoding: "utf8",
  });
  assert.match(out, /<robot name="studio_mecanum">/);
  const bad = spawnSync(process.execPath, [bin, "check", join(root, "missing.urdf")], {
    encoding: "utf8",
  });
  assert.equal(bad.status, EXIT.usage);
  const cmp = spawnSync(process.execPath, [bin, "xacro", TB3], { encoding: "utf8" });
  const golden = readFileSync(join(root, "tests/corpus/golden/turtlebot3-burger.urdf"), "utf8");
  assert.equal(cmp.stdout, golden, "the CLI prints exactly what the official xacro prints");
  // A file that cannot be written is a file error said in one line, not a stack trace.
  const dir = mkdtempSync(join(tmpdir(), "robot-studio-cli-"));
  try {
    for (const argv of [
      ["new", "mecanum", "-o", join(dir, "no", "such", "folder", "robot.urdf")],
      ["new", "mecanum", "-f", "package", "-o", join(dir, "no", "such", "folder", "robot.zip")],
      ["xacro", MECANUM, "-o", dir], // a folder where a file is to be written
    ]) {
      const r = spawnSync(process.execPath, [bin, ...argv], { encoding: "utf8" });
      assert.equal(r.status, EXIT.usage, argv.join(" "));
      const lines = r.stderr.trimEnd().split("\n");
      assert.match(lines[lines.length - 1], /^robot-studio: E[A-Z]+: /, r.stderr);
      assert.doesNotMatch(r.stderr, /^\s+at /m, "no stack trace");
    }
    const ok = spawnSync(process.execPath, [bin, "new", "mecanum", "-o", join(dir, "robot.urdf")], {
      encoding: "utf8",
    });
    assert.equal(ok.status, EXIT.ok, ok.stderr);
    assert.match(readFileSync(join(dir, "robot.urdf"), "utf8"), /<robot name="/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("new, export and templates: builder exports from the command line", async () => {
  const list = cli(["templates"]);
  assert.equal(list.code, EXIT.ok);
  assert.match(list.out, /^mecanum: Four-wheel mecanum base/m);
  assert.match(list.out, /wheel_radius\s+0.04\s+Wheel radius \(m\)/);
  assert.match(list.out, /lidar_xyz\s+0.06,0,0.07/);

  const urdf = cli([
    "new",
    "mecanum",
    "--set",
    "wheel_radius=0.05",
    "--set",
    "camera=true",
    "--set",
    "lidar_xyz=0.1,0,0.08",
  ]);
  assert.equal(urdf.code, EXIT.ok, urdf.err);
  assert.match(urdf.out, /<cylinder length="0.035" radius="0.05"\/>/);
  assert.match(urdf.out, /<link name="camera_link">/);
  assert.match(urdf.out, /<origin rpy="0 0 0" xyz="0.1 0 0.08"\/>/);
  const x = cli(["new", "arm", "--set", "dof=2", "--format", "xacro", "-o", "arm.urdf.xacro"]);
  assert.equal(x.code, EXIT.ok);
  assert.match(x.written["arm.urdf.xacro"], /<xacro:property name="dof" value="2"\/>/);
  const toml = cli(["new", "mecanum", "-f", "toml"]);
  assert.match(toml.out, /^half_width = 0.125 /m);
  const noToml = cli(["new", "diff", "-f", "toml"]);
  assert.equal(noToml.code, EXIT.errors);
  assert.match(noToml.err, /differential base/);
  assert.equal(cli(["new", "mecanum", "--set", "wheel_radius=-1"]).code, EXIT.usage);
  assert.match(cli(["new", "mecanum", "--set", "track=,"]).err, /track must be/);
  assert.equal(cli(["new", "hexapod"]).code, EXIT.usage);
  assert.equal(cli(["new"]).code, EXIT.usage);
  assert.equal(cli(["new", "arm", "x"]).code, EXIT.usage);
  assert.equal(cli(["new", "arm", "-f", "sdf"]).code, EXIT.usage);
  assert.equal(cli(["new", "arm", "-f", "package"]).code, EXIT.usage);

  const pkg = cli(["new", "diff", "--set", "name=my_diff", "-f", "package", "-o", "p.zip"]);
  assert.equal(await pkg.code, EXIT.ok);
  assert.ok(pkg.written["p.zip"] instanceof Uint8Array);
  assert.match(pkg.err, /package my_diff_description/);

  // export: an opened model (xacro expanded) as URDF and as a package with its meshes.
  const e = cli(["export", MECANUM, "use_camera:=false"]);
  assert.equal(e.code, EXIT.ok, e.err);
  assert.match(e.out, /^<!-- Generated by Robot Studio/m);
  assert.ok(!e.out.includes("camera_link"));
  const ep = cli(["export", MECANUM, "-f", "package", "-o", "m.zip"]);
  assert.equal(await ep.code, EXIT.ok, ep.err);
  const { listZip } = await import("../src/core/zip.js");
  const names = listZip(ep.written["m.zip"]).map((z) => z.name);
  assert.ok(names.includes("studio_mecanum_description/meshes/lidar.stl"), names.join(" "));
  const ex = cli(["export", TB3, "-f", "xacro"]);
  assert.match(ex.err, /not parametrised/);
  const broken = cli(["export", join(root, "tests/corpus/features/errors/circular.xacro")]);
  assert.equal(broken.code, EXIT.errors);
  const notRobot = cli(["export", join(root, "package.json")]);
  assert.equal(notRobot.code, EXIT.errors);
});

test("the bin writes a package zip as a real process", () => {
  const dir = mkdtempSync(join(process.env.TMP ?? tmpdir(), "rs-cli-"));
  try {
    const zip = join(dir, "pkg.zip");
    const r = spawnSync(
      process.execPath,
      [join(root, "bin/robot-studio.js"), "new", "mecanum", "-f", "package", "-o", zip],
      { encoding: "utf8" },
    );
    assert.equal(r.status, EXIT.ok, r.stderr);
    assert.ok(readFileSync(zip).length > 5000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
