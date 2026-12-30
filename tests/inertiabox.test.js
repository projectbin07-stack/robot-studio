// A link's inertia as a box (src/core/inertiabox.js): the solid box of
// uniform density with the same mass and the same moments about its centre.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inertiaBox, inertiaBoxText } from "../src/core/inertiabox.js";
import { inertiaBoxes, inertiaSummary } from "../src/core/scene.js";
import { EXAMPLES, exampleFs } from "../src/core/examples.js";
import { loadModel } from "../src/core/model.js";
import { generate } from "../src/core/builder/templates.js";
import { modelFromDoc } from "../src/core/builder/editor.js";
import {
  matrixToTensor,
  primitiveInertia,
  tensorToMatrix,
} from "../vendor/urdf-inspector/src/core/inertia.js";
import { mul3, rpyToMatrix, transpose3 } from "../vendor/urdf-inspector/src/core/math.js";

/** @typedef {import("../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../vendor/urdf-inspector/src/core/math.js").Mat3} Mat3 */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").InertiaTensor} InertiaTensor */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").Robot} Robot */
/** @typedef {import("../src/core/inertiabox.js").InertiaBox} InertiaBox */

const root = fileURLToPath(new URL("..", import.meta.url));
const read = {
  /** @param {string} u */
  text: async (u) => readFileSync(join(root, u), "utf8"),
  /** @param {string} u */
  bytes: async (u) => new Uint8Array(readFileSync(join(root, u))),
};

let seed = 20261231;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (/** @type {number} */ a, /** @type {number} */ b) => a + (b - a) * rnd();

/** @param {number[]} a @param {number[]} b @param {number} eps @param {string} [what] */
const closeAll = (a, b, eps, what = "") => {
  assert.equal(a.length, b.length, what);
  a.forEach((v, i) =>
    assert.ok(Math.abs(v - b[i]) <= eps, `${what}[${i}] ${v} is not ${b[i]} within ${eps}`),
  );
};
/** @param {InertiaBox | null} b @returns {InertiaBox} */
const some = (b) => {
  assert.ok(b, "a box");
  return b;
};
/** The inertia of a solid box of mass m with these sides, about its centre and along them. @param {number} m @param {Vec3} s @returns {Vec3} */
const boxMoments = (m, s) => [
  (m * (s[1] ** 2 + s[2] ** 2)) / 12,
  (m * (s[0] ** 2 + s[2] ** 2)) / 12,
  (m * (s[0] ** 2 + s[1] ** 2)) / 12,
];
/** A tensor with moments d about the columns of R. @param {Mat3} R @param {Vec3} d @returns {InertiaTensor} */
const turnedTensor = (R, d) =>
  matrixToTensor(mul3(mul3(R, [d[0], 0, 0, 0, d[1], 0, 0, 0, d[2]]), transpose3(R)));
/** @param {Mat3} R */
const det = (R) =>
  R[0] * (R[4] * R[8] - R[5] * R[7]) -
  R[1] * (R[3] * R[8] - R[5] * R[6]) +
  R[2] * (R[3] * R[7] - R[4] * R[6]);

test("the solids whose inertia is known: a box is itself, a cylinder and a sphere are these boxes", () => {
  // A box is its own inertia box, the longest side first, whatever the order of its sides.
  for (const size of /** @type {Vec3[]} */ ([
    [0.3, 0.2, 0.1],
    [0.1, 0.3, 0.2],
    [0.2, 0.1, 0.3],
  ])) {
    const t = /** @type {InertiaTensor} */ (primitiveInertia({ type: "box", size }, 2.5));
    const b = some(inertiaBox(2.5, t));
    closeAll(b.size, [0.3, 0.2, 0.1], 1e-12, String(size));
    // Each side lies along the axis of the box that has that length.
    for (const k of [0, 1, 2]) {
      const along = [b.R[k], b.R[3 + k], b.R[6 + k]].map(Math.abs);
      assert.equal(
        along.findIndex((v) => Math.abs(v - 1) < 1e-12),
        size.findIndex((v) => Math.abs(v - b.size[k]) < 1e-12),
        `${size} side ${k}`,
      );
    }
    assert.ok(Math.abs(det(b.R) - 1) < 1e-12);
  }
  // A solid cylinder (URDF: along z): a square of side sqrt(3) r, as long as the cylinder.
  for (const [r, h] of [
    [0.05, 0.04],
    [0.02, 0.5],
  ]) {
    const t = /** @type {InertiaTensor} */ (
      primitiveInertia({ type: "cylinder", radius: r, length: h }, 0.7)
    );
    const b = some(inertiaBox(0.7, t));
    closeAll(
      [...b.size].sort((x, y) => x - y),
      [Math.sqrt(3) * r, Math.sqrt(3) * r, h].sort((x, y) => x - y),
      1e-12,
    );
    // The side of length h is along z.
    const kz = b.size.findIndex((s) => Math.abs(s - h) < 1e-12);
    closeAll([b.R[kz], b.R[3 + kz], Math.abs(b.R[6 + kz])], [0, 0, 1], 1e-12);
  }
  // A solid sphere: a cube of side sqrt(12 / 5) r.
  const s = some(
    inertiaBox(
      3,
      /** @type {InertiaTensor} */ (primitiveInertia({ type: "sphere", radius: 0.1 }, 3)),
    ),
  );
  closeAll(
    s.size,
    [1, 1, 1].map(() => Math.sqrt(12 / 5) * 0.1),
    1e-12,
  );
  // Twice the mass with the same moments: a box smaller by sqrt(2).
  const t = { ixx: 0.01, ixy: 0, ixz: 0, iyy: 0.02, iyz: 0, izz: 0.025 };
  closeAll(
    some(inertiaBox(2, t)).size,
    some(inertiaBox(1, t)).size.map((v) => v / Math.SQRT2),
    1e-12,
  );
});

test("any box, turned any way: the box comes back, and its inertia is the tensor", () => {
  for (let i = 0; i < 400; i++) {
    const m = between(0.01, 50);
    /** @type {Vec3} */
    const sides = [between(0.01, 2), between(0.01, 2), between(0.01, 2)];
    const R = rpyToMatrix([between(-3, 3), between(-1.5, 1.5), between(-3, 3)]);
    const tensor = turnedTensor(R, boxMoments(m, sides));
    const b = some(inertiaBox(m, tensor));
    const sorted = [...sides].sort((x, y) => y - x);
    closeAll(b.size, sorted, 1e-9, `case ${i} sides`);
    assert.ok(b.size[0] >= b.size[1] && b.size[1] >= b.size[2]);
    // R is a rotation: its columns are unit, at right angles, and right-handed.
    closeAll(mul3(transpose3(b.R), b.R), [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-9, `case ${i} R^T R`);
    assert.ok(Math.abs(det(b.R) - 1) < 1e-9, `case ${i} det`);
    // The moments are ascending, about the columns of R, and R with them is the tensor.
    assert.ok(b.principal[0] <= b.principal[1] && b.principal[1] <= b.principal[2]);
    const scale = Math.max(...b.principal);
    closeAll(
      tensorToMatrix(turnedTensor(b.R, b.principal)),
      tensorToMatrix(tensor),
      1e-9 * scale,
      `case ${i} tensor`,
    );
    // The box that is drawn has the inertia that was given.
    closeAll(boxMoments(m, b.size), b.principal, 1e-9 * scale, `case ${i} moments of the box`);
  }
});

test("any body: each side squared is twelve times how far its mass is spread along that side", () => {
  // A body as point masses anywhere. Its tensor about its centre of mass is summed here from
  // the points; the box is then compared with the points themselves, not with the tensor.
  let widest = 0;
  for (let n = 0; n < 300; n++) {
    const count = 2 + Math.floor(rnd() * 30);
    /** @type {{ m: number, p: Vec3 }[]} */
    const points = [];
    const spread = [between(0.01, 1), between(0.01, 1), between(0.01, 1)];
    for (let i = 0; i < count; i++)
      points.push({
        m: between(0.01, 5),
        p: [
          between(-1, 1) * spread[0] + 3,
          between(-1, 1) * spread[1] - 2,
          between(-1, 1) * spread[2] + 0.5,
        ],
      });
    const mass = points.reduce((a, q) => a + q.m, 0);
    const com = [0, 1, 2].map((k) => points.reduce((a, q) => a + q.m * q.p[k], 0) / mass);
    const t = { ixx: 0, ixy: 0, ixz: 0, iyy: 0, iyz: 0, izz: 0 };
    for (const q of points) {
      const [x, y, z] = [q.p[0] - com[0], q.p[1] - com[1], q.p[2] - com[2]];
      t.ixx += q.m * (y * y + z * z);
      t.iyy += q.m * (x * x + z * z);
      t.izz += q.m * (x * x + y * y);
      t.ixy -= q.m * x * y;
      t.ixz -= q.m * x * z;
      t.iyz -= q.m * y * z;
    }
    const b = inertiaBox(mass, t);
    if (count < 4 && !b) continue; // two or three points lie on a line or in a plane
    const box = some(b);
    for (const k of [0, 1, 2]) {
      const axis = [box.R[k], box.R[3 + k], box.R[6 + k]];
      const along = points.map(
        (q) =>
          (q.p[0] - com[0]) * axis[0] + (q.p[1] - com[1]) * axis[1] + (q.p[2] - com[2]) * axis[2],
      );
      const variance = points.reduce((a, q, i) => a + q.m * along[i] ** 2, 0) / mass;
      assert.ok(
        Math.abs(box.size[k] ** 2 - 12 * variance) < 1e-9 * Math.max(1, box.size[k] ** 2),
        `body ${n} side ${k}: ${box.size[k] ** 2} is not ${12 * variance}`,
      );
      // So no body is more than sqrt(3) times shorter than its box: that is all its mass
      // at its two ends. A box longer than that belongs to no body of the link's size.
      const extent = Math.max(...along) - Math.min(...along);
      // (To a micrometre: the sides of a body that is flat come out of differences of moments.)
      assert.ok(
        box.size[k] <= Math.sqrt(3) * extent + 1e-6,
        `body ${n} of ${count} points, side ${k}: ${box.size[k]} m for an extent of ${extent} m`,
      );
      if (extent > 1e-3) widest = Math.max(widest, box.size[k] / extent);
    }
  }
  // Two masses of 1 kg, 1 m apart (and a little thick, for a line has no box): all the mass
  // at the two ends. The box is sqrt(3) times as long as they are apart.
  const two = some(
    inertiaBox(2, { ixx: 1e-9, ixy: 0, ixz: 0, iyy: 2 * 0.25, iyz: 0, izz: 2 * 0.25 }),
  );
  assert.ok(Math.abs(two.size[0] - Math.sqrt(3)) < 1e-8, String(two.size[0]));
  assert.ok(widest > 1.2 && widest <= Math.sqrt(3) + 1e-6, String(widest));
});

test("no box where there is no body: no mass, a tensor that is not one, moments that no body has", () => {
  const good = { ixx: 0.01, ixy: 0, ixz: 0, iyy: 0.02, iyz: 0, izz: 0.025 };
  assert.ok(inertiaBox(1, good));
  for (const mass of [null, 0, -1, NaN, Infinity]) assert.equal(inertiaBox(mass, good), null);
  assert.equal(inertiaBox(1, null), null);
  assert.equal(inertiaBox(1, { ...good, ixy: NaN }), null);
  assert.equal(inertiaBox(1, { ...good, izz: Infinity }), null);
  // A mass so near to nothing that the length is past the largest number: none. One that is
  // only very small has a box, of a size that is a number.
  assert.equal(inertiaBox(1e-320, good), null);
  assert.equal(inertiaBoxText(1e-320, good), "none: no body has this inertia");
  assert.ok(some(inertiaBox(1e-300, good)).size.every((v) => Number.isFinite(v) && v > 1e140));
  // Not positive definite: a moment of zero, a negative one, a product larger than the moments.
  assert.equal(inertiaBox(1, { ...good, ixx: 0 }), null);
  assert.equal(inertiaBox(1, { ...good, iyy: -0.02 }), null);
  assert.equal(inertiaBox(1, { ...good, ixy: 0.05 }), null);
  assert.equal(inertiaBox(1, { ixx: 0, ixy: 0, ixz: 0, iyy: 0, iyz: 0, izz: 0 }), null);
  // One moment more than the other two together.
  assert.equal(inertiaBox(1, { ixx: 1, ixy: 0, ixz: 0, iyy: 1, iyz: 0, izz: 3 }), null);
  // At equality the body is flat: a plate, as a box without thickness.
  const plate = some(inertiaBox(12, { ixx: 1, ixy: 0, ixz: 0, iyy: 4, iyz: 0, izz: 5 }));
  closeAll(plate.size, [2, 1, 0], 1e-12);
  // Moments written with six digits may miss equality by their last digit: still a plate.
  const rounded = some(
    inertiaBox(1, { ixx: 0.333333, ixy: 0, ixz: 0, iyy: 0.333333, iyz: 0, izz: 0.666667 }),
  );
  assert.equal(rounded.size[2], 0);
  // In words, for the panels.
  assert.equal(inertiaBoxText(2.5, boxTensor([0.3, 0.2, 0.06], 2.5)), "0.3 × 0.2 × 0.06 m");
  assert.equal(
    inertiaBoxText(0.005, { ixx: 0.001, ixy: 0, ixz: 0, iyy: 0.001, iyz: 0, izz: 0.001 }),
    "1.095 × 1.095 × 1.095 m",
  );
  assert.equal(inertiaBoxText(1, null), "none: no inertia given");
  assert.equal(inertiaBoxText(null, good), "none: no mass");
  assert.equal(inertiaBoxText(0, good), "none: no mass");
  assert.equal(
    inertiaBoxText(1, { ixx: 1, ixy: 0, ixz: 0, iyy: 1, iyz: 0, izz: 3 }),
    "none: no body has this inertia",
  );
});

/** @param {Vec3} size @param {number} m @returns {InertiaTensor} */
function boxTensor(size, m) {
  return /** @type {InertiaTensor} */ (primitiveInertia({ type: "box", size }, m));
}

test("the boxes of a robot: at each link's centre of mass, along its principal axes", async () => {
  // A template robot's inertias are computed from its shapes: the chassis, a box, is its own box.
  const doc = generate("mecanum", {});
  const robot = /** @type {Robot} */ (modelFromDoc(doc).report?.robot);
  const boxes = inertiaBoxes(robot);
  const withInertial = robot.links.filter((l) => l.inertial);
  assert.equal(boxes.length, withInertial.length);
  assert.ok(boxes.length >= 6);
  const base = /** @type {import("../vendor/urdf-inspector/src/core/urdf.js").Link} */ (
    robot.links.find((l) => l.name === "base_link")
  );
  const chassis = /** @type {{ type: "box", size: Vec3 }} */ (base.collisions[0].geometry);
  assert.equal(chassis.type, "box");
  const baseBox = /** @type {import("../src/core/scene.js").DrawInertia} */ (
    boxes.find((b) => b.link === "base_link")
  );
  closeAll(
    baseBox.size,
    [...chassis.size].sort((a, b) => b - a),
    1e-9,
  );
  // Where it is: the inertial origin, turned onto the principal axes. The box's own sides,
  // taken along the link's axes, are the chassis.
  const m = baseBox.local;
  const io = /** @type {NonNullable<typeof base.inertial>} */ (base.inertial).origin;
  closeAll(m.slice(12, 15), io.xyz, 1e-12);
  closeAll([m[3], m[7], m[11], m[15]], [0, 0, 0, 1], 0);
  const co = base.collisions[0].origin;
  closeAll(io.xyz, co.xyz, 1e-12);
  const Rc = rpyToMatrix(co.rpy);
  for (const a of [0, 1, 2]) {
    // How far the box reaches along axis a of the chassis: the chassis's own side.
    const axis = [Rc[a], Rc[3 + a], Rc[6 + a]];
    let extent = 0;
    for (const k of [0, 1, 2]) {
      const side = [m[4 * k], m[4 * k + 1], m[4 * k + 2]];
      extent +=
        Math.abs(side[0] * axis[0] + side[1] * axis[1] + side[2] * axis[2]) * baseBox.size[k];
    }
    assert.ok(Math.abs(extent - chassis.size[a]) < 1e-9, `axis ${a}: ${extent}`);
  }
  // A wheel, a cylinder about the joint's axis: a square of sqrt(3) r, as wide as the wheel.
  const wheel = /** @type {import("../src/core/scene.js").DrawInertia} */ (
    boxes.find((b) => b.link === "front_left_wheel")
  );
  assert.ok(Math.abs(wheel.size[0] - wheel.size[1]) < 1e-9);
  assert.ok(wheel.size[2] < wheel.size[0]);

  const sum = inertiaSummary(robot);
  assert.equal(sum.boxes, boxes.length);
  assert.equal(sum.links, robot.links.length);
  assert.equal(sum.without, 0);
  assert.equal(sum.largest?.link, "base_link");
  assert.match(
    sum.text,
    new RegExp(
      `^Purple boxes: the inertia of ${boxes.length} of ${robot.links.length} links, each as the solid box with the same mass and moments\\. The largest is base_link's, [0-9.]+ m long\\.$`,
    ),
  );
});

test("every bundled example: its boxes, and what the largest one says", async () => {
  /** @type {Record<string, { links: number, boxes: number, without: number, largest: string, length: number }>} */
  const got = {};
  for (const e of EXAMPLES) {
    const m = loadModel(await exampleFs(e, read), e.entry);
    const robot = /** @type {Robot} */ (m.report?.robot);
    assert.ok(robot, e.id);
    const s = inertiaSummary(robot);
    got[e.id] = {
      links: s.links,
      boxes: s.boxes,
      without: s.without,
      largest: s.largest?.link ?? "",
      length: Number((s.largest?.length ?? 0).toFixed(4)),
    };
    for (const b of inertiaBoxes(robot)) {
      assert.ok(
        b.size.every((v) => Number.isFinite(v) && v >= 0),
        `${e.id} ${b.link}`,
      );
      assert.ok(b.local.every(Number.isFinite), `${e.id} ${b.link}`);
    }
  }
  assert.deepEqual(got, {
    // Written for Robot Studio: every box is its link.
    mecanum: { links: 11, boxes: 8, without: 0, largest: "base_link", length: 0.3 },
    // ROBOTIS's file as it is: the caster's 5 g with 0.001 kg m² is a cube of more than a
    // metre on a robot of 14 cm (the checks say the same in numbers).
    turtlebot3: { links: 7, boxes: 5, without: 0, largest: "caster_back_link", length: 1.0954 },
    // The URDF tutorial gives every link 0.001 kg m²: 35 cm cubes for the gripper's 50 g parts.
    r2d2: { links: 16, boxes: 16, without: 0, largest: "gripper_pole", length: 0.3464 },
    rrbot: { links: 5, boxes: 3, without: 0, largest: "base_link", length: 2 },
  });
});

test("a robot without inertials, and one whose inertia no body has: said, not drawn", () => {
  const doc = generate("diff", {});
  const robot = /** @type {Robot} */ (modelFromDoc(doc).report?.robot);
  /** @type {Robot} */
  const bare = { ...robot, links: robot.links.map((l) => ({ ...l, inertial: null })) };
  assert.deepEqual(inertiaBoxes(bare), []);
  assert.equal(inertiaSummary(bare).text, "No link has an inertial: there is no inertia to draw.");
  const first = robot.links.findIndex((l) => l.inertial);
  /** @type {Robot} */
  const one = {
    ...robot,
    links: robot.links.map((l, i) =>
      i === first && l.inertial
        ? {
            ...l,
            inertial: {
              ...l.inertial,
              inertia: { ixx: 1, ixy: 0, ixz: 0, iyy: 1, iyz: 0, izz: 3 },
            },
          }
        : l,
    ),
  };
  const s = inertiaSummary(one);
  assert.equal(s.without, 1);
  assert.equal(s.boxes, robot.links.filter((l) => l.inertial).length - 1);
  assert.match(
    s.text,
    / 1 inertial gives no box: no mass, no inertia, or an inertia that no body has \(see the findings\)\.$/,
  );
  /** @type {Robot} */
  const none = {
    ...robot,
    links: robot.links.map((l) =>
      l.inertial ? { ...l, inertial: { ...l.inertial, mass: 0 } } : l,
    ),
  };
  assert.match(
    inertiaSummary(none).text,
    /^None of the \d+ inertials gives a box: no mass, no inertia, or an inertia that no body has \(see the findings\)\.$/,
  );
  // One inertial and two, in the words for one and for two.
  let seen = 0;
  /** @type {Robot} */
  const two = {
    ...robot,
    links: robot.links.map((l) =>
      l.inertial && seen++ < 2 ? { ...l, inertial: { ...l.inertial, inertia: null } } : l,
    ),
  };
  assert.match(inertiaSummary(two).text, / 2 inertials give no box: no mass, no inertia, or /);
  /** @type {Robot} */
  const single = {
    ...robot,
    links: robot.links.map((l, i) =>
      i === first && l.inertial
        ? { ...l, inertial: { ...l.inertial, mass: null } }
        : { ...l, inertial: null },
    ),
  };
  assert.match(inertiaSummary(single).text, /^None of the 1 inertial gives a box: no mass, /);
});
