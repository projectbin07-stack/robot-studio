// The geometry of dragging a joint's origin in the 3D view
// (src/core/builder/gizmo.js): where along a handle the pointer is, how far
// around one, what a drag writes, and what it does to the links below.

/** @typedef {import("../src/core/builder/gizmo.js").Ray} Ray */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AXIS_NAMES,
  MIN_SINE,
  STEPS,
  alongAxis,
  aroundAxis,
  dragLabel,
  handleFrame,
  metresPerPixel,
  moved,
  nearestStep,
  onStep,
  planeBasis,
  subtreeDelta,
  turned,
  wrapAngle,
} from "../src/core/builder/gizmo.js";
import { Editor, modelFromDoc } from "../src/core/builder/editor.js";
import { subtree } from "../src/core/builder/document.js";
import { generate } from "../src/core/builder/templates.js";
import { forwardKinematics, jointFrames } from "../vendor/urdf-inspector/src/core/fk.js";
import {
  add,
  axisAngle,
  column,
  compose,
  cross,
  dot,
  mul3,
  norm,
  normalize,
  rpyToMatrix,
  scale,
  sub,
} from "../vendor/urdf-inspector/src/core/math.js";

/** @typedef {import("../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../vendor/urdf-inspector/src/core/math.js").Transform} Transform */
/** @typedef {import("../src/core/builder/gizmo.js").AxisIndex} AxisIndex */

let seed = 20261230;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (/** @type {number} */ a, /** @type {number} */ b) => a + (b - a) * rnd();
/** @returns {Vec3} */
const vec = (r = 2) => [between(-r, r), between(-r, r), between(-r, r)];
/** @returns {Vec3} */
const unit = () => {
  for (;;) {
    const v = vec(1);
    if (norm(v) > 0.2) return normalize(v);
  }
};
/** @param {number} a @param {number} b @param {number} [eps] @param {string} [what] */
const close = (a, b, eps = 1e-9, what = "") =>
  assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b} within ${eps}`);
/** @param {number[]} a @param {number[]} b @param {number} [eps] @param {string} [what] */
const closeAll = (a, b, eps = 1e-9, what = "") => {
  assert.equal(a.length, b.length, what);
  a.forEach((v, i) => close(v, b[i], eps, `${what}[${i}]`));
};
/** The kinematic tree of what an editor holds. @param {Editor} ed */
const treeOf = (ed) => {
  const tree = ed.model.report?.context?.tree;
  assert.ok(tree);
  return tree;
};
/** Distance from a point to a line o + r d. @param {Vec3} x @param {Vec3} o @param {Vec3} d */
const toLine = (x, o, d) => norm(cross(sub(x, o), normalize(d)));

test("steps and angles: the nearest step, as it is written, and angles in (-pi, pi]", () => {
  assert.equal(nearestStep(0.12349, 0.001), 0.123);
  assert.equal(onStep(0.1235, 0.01), 0.12);
  assert.equal(onStep(0.30000000000000004, 0.001), 0.3);
  // No negative zero: it would be written "-0".
  assert.ok(Object.is(onStep(-0.0004, 0.001), 0));
  assert.ok(Object.is(nearestStep(-0.0004, 0.001), 0));
  assert.equal(onStep(Math.PI / 2 + 0.004, STEPS.rotate.fine), 1.570796);
  assert.equal(onStep(0.27, STEPS.rotate.coarse), 0.261799);
  close(wrapAngle(3 * Math.PI), Math.PI);
  close(wrapAngle(-Math.PI), Math.PI);
  close(wrapAngle(Math.PI), Math.PI);
  close(wrapAngle(-3.5 * Math.PI), 0.5 * Math.PI);
  close(wrapAngle(0.25), 0.25);
  close(wrapAngle(2 * Math.PI + 0.25), 0.25);
  for (let i = 0; i < 200; i++) {
    const a = between(-50, 50);
    const w = wrapAngle(a);
    assert.ok(w > -Math.PI && w <= Math.PI, String(a));
    close(Math.sin(w), Math.sin(a), 1e-9);
    close(Math.cos(w), Math.cos(a), 1e-9);
  }
  assert.deepEqual([...AXIS_NAMES], ["x", "y", "z"]);
  assert.ok(STEPS.move.fine < STEPS.move.coarse && STEPS.rotate.fine < STEPS.rotate.coarse);
});

test("along a handle: the point of the line nearest to the pointer's ray", () => {
  // A ray in the plane x = 2 is nearest to the x axis at x = 2.
  close(
    /** @type {number} */ (
      alongAxis({ origin: [2, 5, 3], dir: [0, -1, -0.6] }, [0, 0, 0], [1, 0, 0])
    ),
    2,
  );
  // The same for a line that does not pass through the origin, and any length of the ray's direction.
  close(
    /** @type {number} */ (
      alongAxis({ origin: [2, 5, 3], dir: [0, -7, -1] }, [-1, 1, 1], [1, 0, 0])
    ),
    3,
  );
  // Whatever the line and the ray: no other point of the line is nearer to the ray.
  for (let i = 0; i < 300; i++) {
    const p = vec();
    const u = unit();
    const ray = { origin: vec(5), dir: scale(unit(), between(0.1, 10)) };
    const s = alongAxis(ray, p, u);
    const sine = norm(cross(u, normalize(ray.dir)));
    const behind = alongAxis({ origin: ray.origin, dir: scale(ray.dir, -1) }, p, u);
    if (s === null) {
      // Seen end-on, or the line of sight comes nearest to the line behind the eye:
      // then looking the other way finds the point.
      if (sine > MIN_SINE + 1e-12) assert.notEqual(behind, null, `case ${i}`);
      else assert.equal(behind, null);
      continue;
    }
    assert.ok(sine > MIN_SINE - 1e-12);
    assert.equal(behind, null, `case ${i}: in front of the eye and behind it`);
    const at = (/** @type {number} */ x) => toLine(add(p, scale(u, x)), ray.origin, ray.dir);
    const here = at(s);
    assert.ok(here <= at(s + 1e-3) + 1e-12 && here <= at(s - 1e-3) + 1e-12, `case ${i}`);
    // The point of the line of sight that is nearest to it lies ahead.
    assert.ok(dot(sub(add(p, scale(u, s)), ray.origin), ray.dir) > 0, `case ${i}`);
    // Where the pointer is on the line itself, that is the point.
    const t = between(-3, 3);
    const eye = add(add(p, scale(u, t)), scale(ray.dir, -between(1, 4)));
    const back = alongAxis({ origin: eye, dir: ray.dir }, p, u);
    assert.ok(back !== null);
    close(back, t, 1e-7, `case ${i}`);
  }
  // Seen end-on, or nearly, the pointer says nothing about where along the line it is.
  assert.equal(alongAxis({ origin: [0, 0, 5], dir: [0, 0, -1] }, [0, 0, 0], [0, 0, 1]), null);
  assert.equal(alongAxis({ origin: [1, 1, 5], dir: [0, 0, 3] }, [0, 0, 0], [0, 0, 1]), null);
  const nearly = Math.asin(MIN_SINE * 0.9);
  assert.equal(
    alongAxis(
      { origin: [-1, 0, 5], dir: [Math.sin(nearly), 0, -Math.cos(nearly)] },
      [0, 0, 0],
      [0, 0, 1],
    ),
    null,
  );
  const enough = Math.asin(MIN_SINE * 1.1);
  /** @type {Ray} */
  const slanted = { origin: [-1, 0, 5], dir: [Math.sin(enough), 0, -Math.cos(enough)] };
  close(
    /** @type {number} */ (alongAxis(slanted, [0, 0, 0], [0, 0, 1])),
    5 - Math.cos(enough) / Math.sin(enough),
    1e-9,
  );
  // Past the point where the line vanishes on the screen, the line of sight is nearest
  // to it behind the eye: an arrow that is dragged there stays where it was.
  /** @type {Ray} */
  const away = { origin: [0, -5, 1], dir: [1, -0.2, 0.5] };
  assert.equal(alongAxis(away, [0, 0, 0], [1, 0, 0]), null);
  assert.notEqual(
    alongAxis({ origin: away.origin, dir: [1, 0.2, -0.5] }, [0, 0, 0], [1, 0, 0]),
    null,
  );
  // From an eye on the line itself there is no way along it to follow.
  assert.equal(alongAxis({ origin: [3, 0, 0], dir: [0, 1, 1] }, [0, 0, 0], [1, 0, 0]), null);
});

test("around a handle: the angle of the pointer in the plane across the axis, right-handed", () => {
  for (let i = 0; i < 200; i++) {
    const n = unit();
    const [e1, e2] = planeBasis(n);
    close(norm(e1), 1);
    close(norm(e2), 1);
    close(dot(e1, e2), 0);
    close(dot(e1, n), 0);
    closeAll(cross(e1, e2), n, 1e-9);
    // The same two for the same axis.
    assert.deepEqual(planeBasis([n[0], n[1], n[2]]), [e1, e2]);
    // A pointer at angle a around the axis, seen from any side that is not edge-on.
    const c = vec();
    const a = between(-Math.PI, Math.PI);
    const r = between(0.05, 3);
    const on = add(c, add(scale(e1, r * Math.cos(a)), scale(e2, r * Math.sin(a))));
    let dir = unit();
    if (Math.abs(dot(dir, n)) < 0.2) dir = normalize(add(dir, n));
    const got = aroundAxis({ origin: sub(on, scale(dir, between(0.5, 6))), dir }, c, n);
    assert.ok(got !== null, `case ${i}`);
    close(wrapAngle(got - a), 0, 1e-7, `case ${i}`);
  }
  // Each axis of the frame gets a basis, the smallest component deciding.
  for (const n of /** @type {Vec3[]} */ ([
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ])) {
    const [e1, e2] = planeBasis(n);
    closeAll(cross(e1, e2), n);
  }
  // Turning the pointer by the right-hand rule about z increases the angle.
  const down = (/** @type {number} */ a) =>
    /** @type {number} */ (
      aroundAxis(
        { origin: [2 * Math.cos(a), 2 * Math.sin(a), 5], dir: [0, 0, -1] },
        [0, 0, 0],
        [0, 0, 1],
      )
    );
  close(wrapAngle(down(0.4) - down(0.1)), 0.3, 1e-9);
  close(wrapAngle(down(-3) - down(3)), wrapAngle(-6), 1e-9);
  // Edge-on, behind the pointer, or on the axis itself: no angle.
  assert.equal(aroundAxis({ origin: [5, 0, 0], dir: [-1, 0, 0] }, [0, 0, 0], [0, 0, 1]), null);
  assert.equal(
    aroundAxis({ origin: [5, 0, 0], dir: [-1, 0, MIN_SINE * 0.5] }, [0, 0, 0], [0, 0, 1]),
    null,
  );
  assert.equal(aroundAxis({ origin: [1, 1, 5], dir: [0, 0, 1] }, [0, 0, 0], [0, 0, 1]), null);
  assert.equal(aroundAxis({ origin: [0, 0, 5], dir: [0, 0, -1] }, [0, 0, 0], [0, 0, 1]), null);
  assert.equal(aroundAxis({ origin: [3, 4, 5], dir: [0, 0, -1] }, [3, 4, 0], [0, 0, 1]), null);
});

test("a move changes one number of xyz and lands on a step", () => {
  /** @type {import("../src/core/builder/document.js").Origin} */
  const o = { xyz: [0.1234, -0.05, 0.3], rpy: [0.1, 0.2, 0.3] };
  const m = moved(o, 0, 0.0251, STEPS.move.fine);
  assert.deepEqual(m, { xyz: [0.149, -0.05, 0.3], rpy: [0.1, 0.2, 0.3] });
  assert.deepEqual(moved(o, 1, 0.0251, STEPS.move.coarse).xyz, [0.1234, -0.02, 0.3]);
  assert.deepEqual(moved(o, 2, -0.3004, STEPS.move.fine).xyz, [0.1234, -0.05, 0]);
  assert.ok(Object.is(moved(o, 2, -0.3004, STEPS.move.fine).xyz[2], 0));
  // The result is a new origin: what it was made from is as it was.
  assert.deepEqual(o, { xyz: [0.1234, -0.05, 0.3], rpy: [0.1, 0.2, 0.3] });
  assert.notEqual(m.xyz, o.xyz);
  assert.notEqual(m.rpy, o.rpy);
  // Less than half a step is no move: a handle that is pressed and let go changes nothing,
  // though the number is not on a step.
  for (const d of [0, 0.0004, -0.0004, 1e-9])
    assert.deepEqual(moved(o, 0, d, STEPS.move.fine), o, String(d));
  assert.deepEqual(moved(o, 0, 0.004, STEPS.move.coarse), o);
  // From there on it is the step nearest to where the pointer is.
  assert.deepEqual(moved(o, 0, 0.0006, STEPS.move.fine).xyz, [0.124, -0.05, 0.3]);
  assert.deepEqual(moved(o, 0, -0.0006, STEPS.move.fine).xyz, [0.123, -0.05, 0.3]);
});

test("a turn is about the joint frame's own axis, by a multiple of the step", () => {
  for (let i = 0; i < 300; i++) {
    /** @type {import("../src/core/builder/document.js").Origin} */
    const o = {
      xyz: vec(),
      rpy: [between(-3, 3), between(-1.4, 1.4), between(-3, 3)],
    };
    const k = /** @type {AxisIndex} */ (Math.floor(rnd() * 3));
    const angle = between(-4, 4);
    const step = rnd() < 0.5 ? STEPS.rotate.fine : STEPS.rotate.coarse;
    const t = turned(o, k, angle, step);
    const a = nearestStep(angle, step);
    close(a / step, Math.round(angle / step), 1e-9);
    /** @type {Vec3} */
    const e = [0, 0, 0];
    e[k] = 1;
    // The rotation is the old one followed by the turn about the frame's own axis.
    closeAll(rpyToMatrix(t.rpy), mul3(rpyToMatrix(o.rpy), axisAngle(e, a)), 2e-6, `case ${i}`);
    assert.deepEqual(t.xyz, o.xyz);
    assert.notEqual(t.xyz, o.xyz);
    // Written to 6 decimals.
    for (const v of t.rpy)
      assert.ok(v === o.rpy[t.rpy.indexOf(v)] || v === Number(v.toFixed(6)), String(v));
    if (k === 0) {
      // About the frame's x, the roll alone changes; pitch and yaw are the numbers they were.
      assert.equal(t.rpy[1], o.rpy[1]);
      assert.equal(t.rpy[2], o.rpy[2]);
      if (a !== 0) close(wrapAngle(t.rpy[0] - o.rpy[0] - a), 0, 1e-6);
    }
  }
  /** @type {import("../src/core/builder/document.js").Origin} */
  const o = { xyz: [1, 2, 3], rpy: [0, 0, 0] };
  assert.deepEqual(turned(o, 2, Math.PI / 2, STEPS.rotate.coarse).rpy, [0, 0, 1.570796]);
  assert.deepEqual(turned(o, 1, 0.27, STEPS.rotate.coarse).rpy, [0, 0.261799, 0]);
  assert.deepEqual(turned(o, 0, -0.018, STEPS.rotate.fine).rpy, [-0.017453, 0, 0]);
  // Less than half a step: nothing turns, and the numbers stay as they were.
  const exact = {
    xyz: /** @type {Vec3} */ ([1, 2, 3]),
    rpy: /** @type {Vec3} */ ([0.1, 0.2, 0.3]),
  };
  const same = turned(exact, 1, 0.008, STEPS.rotate.fine);
  assert.deepEqual(same, exact);
  assert.notEqual(same.rpy, exact.rpy);
  // A value typed with more digits than a drag writes is kept where the turn does not change it.
  const typed = {
    xyz: /** @type {Vec3} */ ([0, 0, 0]),
    rpy: /** @type {Vec3} */ ([0, 0.123456789, 1.5707963267948966]),
  };
  const rolled = turned(typed, 0, Math.PI / 12, STEPS.rotate.coarse);
  assert.deepEqual(rolled.rpy, [0.261799, 0.123456789, 1.5707963267948966]);
  // A frame that points straight up or down (a camera that looks at the floor), where roll
  // and yaw are one angle between them: the turn is still the turn, in whatever numbers.
  for (const pitch of [Math.PI / 2, -Math.PI / 2, 1.570796, -1.570796, 1.5708, Math.PI / 2 - 1e-9])
    for (const roll of [0, 0.3, -2])
      for (const yaw of [0, 1.1, -0.7])
        for (const k of /** @type {AxisIndex[]} */ ([0, 1, 2]))
          for (const deg of [1, 15, 37, -90, 180]) {
            const from = {
              xyz: /** @type {Vec3} */ ([0, 0, 0]),
              rpy: /** @type {Vec3} */ ([roll, pitch, yaw]),
            };
            const a = nearestStep((deg * Math.PI) / 180, STEPS.rotate.fine);
            /** @type {Vec3} */
            const e = [0, 0, 0];
            e[k] = 1;
            closeAll(
              rpyToMatrix(turned(from, k, a, STEPS.rotate.fine).rpy),
              mul3(rpyToMatrix(from.rpy), axisAngle(e, a)),
              2e-6,
              `rpy ${from.rpy} about ${AXIS_NAMES[k]} by ${deg} deg`,
            );
          }
  // Straight down and turned about its own x: the pitch is the number it was.
  assert.deepEqual(
    turned({ xyz: [0, 0, 0], rpy: [0, Math.PI / 2, 0] }, 0, Math.PI / 12, STEPS.rotate.coarse).rpy,
    [0, Math.PI / 2, -0.261799],
  );
});

test("handles and what moves: against forward kinematics of the edited robot", () => {
  const doc = generate("arm", { dof: 4, camera: true });
  const ed = new Editor(doc);
  const tree = treeOf(ed);
  const movable = [...tree.joints.values()].filter((j) => j.type === "revolute");
  assert.ok(movable.length >= 4);
  for (let round = 0; round < 40; round++) {
    /** @type {Record<string, number>} */
    const q = {};
    for (const j of movable) q[j.name] = between(-1.5, 1.5);
    const joint = doc.joints[Math.floor(rnd() * doc.joints.length)];
    const before = forwardKinematics(tree, q);
    const parentWorld = /** @type {Transform} */ (before.get(joint.parent));

    // The handles sit at the joint frame; they move along the parent's axes and turn about the frame's own.
    const h = handleFrame(parentWorld, joint.origin);
    const frame = /** @type {Transform} */ (jointFrames(tree, q, before).get(joint.name));
    closeAll(h.position, frame.p, 1e-12);
    for (const k of [0, 1, 2]) {
      closeAll(h.move[k], column(parentWorld.R, k), 1e-12);
      closeAll(h.rotate[k], column(frame.R, k), 1e-12);
      close(norm(h.move[k]), 1, 1e-9);
    }

    // A drag: a move or a turn of the origin.
    const k = /** @type {AxisIndex} */ (Math.floor(rnd() * 3));
    const next =
      rnd() < 0.5
        ? moved(joint.origin, k, between(-0.3, 0.3), STEPS.move.fine)
        : turned(joint.origin, k, between(-2, 2), STEPS.rotate.fine);
    const delta = subtreeDelta(parentWorld, joint.origin, next);

    // The same edit through the builder, and forward kinematics of the result.
    const edited = new Editor(doc);
    edited.apply({ type: "setOrigin", target: { kind: "joint", name: joint.name }, origin: next });
    const after = forwardKinematics(treeOf(edited), q);
    const below = new Set(subtree(doc, joint.child));
    assert.ok(below.has(joint.child) && !below.has(joint.parent));
    for (const [name, pose] of before) {
      const now = /** @type {Transform} */ (after.get(name));
      const expected = below.has(name) ? compose(delta, pose) : pose;
      closeAll(now.p, expected.p, 1e-9, `${joint.name} -> ${name} position`);
      closeAll(now.R, expected.R, 1e-9, `${joint.name} -> ${name} rotation`);
    }
  }
  // Nothing changed: nothing moves.
  const j = doc.joints[1];
  const still = subtreeDelta(
    /** @type {Transform} */ (forwardKinematics(tree, {}).get(j.parent)),
    j.origin,
    j.origin,
  );
  closeAll(still.p, [0, 0, 0], 1e-12);
  closeAll(still.R, [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-12);
  assert.ok(modelFromDoc(doc).report);
});

test("a whole drag: the pointer follows a handle and the number follows the pointer", () => {
  // The parent link is turned and away from the root; the camera looks from a corner.
  /** @type {Transform} */
  const parentWorld = { R: rpyToMatrix([0.3, -0.2, 1.1]), p: [0.4, -0.2, 0.25] };
  /** @type {import("../src/core/builder/document.js").Origin} */
  const origin = { xyz: [0.1, 0.05, 0.02], rpy: [0.2, 0.1, -0.4] };
  const eye = /** @type {Vec3} */ ([1.5, -1.8, 1.2]);
  const h = handleFrame(parentWorld, origin);
  /** A pointer's ray through a point of the scene. @param {Vec3} x */
  const through = (x) => ({ origin: eye, dir: sub(x, eye) });

  for (const k of /** @type {AxisIndex[]} */ ([0, 1, 2])) {
    // Move: grab the handle 9 cm from the frame, let go 3.7 cm further along it.
    const s0 = /** @type {number} */ (
      alongAxis(through(add(h.position, scale(h.move[k], 0.09))), h.position, h.move[k])
    );
    const s1 = /** @type {number} */ (
      alongAxis(through(add(h.position, scale(h.move[k], 0.127))), h.position, h.move[k])
    );
    close(s1 - s0, 0.037, 1e-9);
    const m = moved(origin, k, s1 - s0, STEPS.move.fine);
    close(m.xyz[k], onStep(origin.xyz[k] + 0.037, 0.001), 1e-12);
    // The joint frame went that far along the parent's axis, in the root frame.
    const d = subtreeDelta(parentWorld, origin, m);
    closeAll(
      sub(handleFrame(parentWorld, m).position, h.position),
      scale(h.move[k], m.xyz[k] - origin.xyz[k]),
      1e-9,
    );
    closeAll(d.R, [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-9);
    assert.equal(
      dragLabel("move", k, origin, m),
      `${AXIS_NAMES[k]} ${m.xyz[k]} m (+${onStep(m.xyz[k] - origin.xyz[k], 1e-6)})`,
    );

    // Turn: the pointer goes 40 degrees around the frame's own axis.
    const n = h.rotate[k];
    const [e1, e2] = planeBasis(n);
    const ring = (/** @type {number} */ a) =>
      add(h.position, add(scale(e1, 0.1 * Math.cos(a)), scale(e2, 0.1 * Math.sin(a))));
    const a0 = /** @type {number} */ (aroundAxis(through(ring(0.5)), h.position, n));
    const a1 = /** @type {number} */ (
      aroundAxis(through(ring(0.5 + (40 * Math.PI) / 180)), h.position, n)
    );
    const turn = wrapAngle(a1 - a0);
    close(turn, (40 * Math.PI) / 180, 1e-9);
    const t = turned(origin, k, turn, STEPS.rotate.fine);
    // The frame's own axis stays where it was, and the frame turned about it.
    const after = handleFrame(parentWorld, t);
    closeAll(after.rotate[k], n, 1e-6);
    closeAll(after.position, h.position, 1e-12);
    const other = /** @type {AxisIndex} */ ((k + 1) % 3);
    close(
      Math.acos(Math.max(-1, Math.min(1, dot(after.rotate[other], h.rotate[other])))),
      (40 * Math.PI) / 180,
      1e-5,
    );
    // By the right-hand rule: the next axis of the frame turns towards the one after it.
    assert.ok(dot(cross(h.rotate[other], after.rotate[other]), n) > 0);
    assert.match(
      dragLabel("rotate", k, origin, t, nearestStep(turn, STEPS.rotate.fine)),
      new RegExp(`^about ${AXIS_NAMES[k]} \\+40 deg: rpy `),
    );
  }
  assert.equal(
    dragLabel("move", 1, origin, moved(origin, 1, -0.2, STEPS.move.coarse)),
    "y -0.15 m (-0.2)",
  );
  assert.equal(
    dragLabel(
      "rotate",
      2,
      { xyz: [0, 0, 0], rpy: [0, 0, 0] },
      { xyz: [0, 0, 0], rpy: [0, 0, -0.261799] },
      -Math.PI / 12,
    ),
    "about z -15 deg: rpy 0 0 -0.261799",
  );
});

test("the handles keep their size on the screen: metres that a pixel covers", () => {
  // At 1 m with a 90 degree field of view, the view is 2 m high.
  close(metresPerPixel(1, 90, 1000), 0.002, 1e-12);
  close(metresPerPixel(3, 90, 1000), 0.006, 1e-12);
  close(metresPerPixel(2, 40, 900), (4 * Math.tan((20 * Math.PI) / 180)) / 900, 1e-15);
  // A view that has no height yet does not divide by zero.
  assert.ok(Number.isFinite(metresPerPixel(1, 40, 0)));
});
