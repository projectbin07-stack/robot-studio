// A link's inertial held against its shapes (src/core/inertiafit.js): a
// centre of mass outside them, and an inertia larger than a body inside
// them can have. A report has to be a proof, so most of this is about what
// must never be reported.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIT_CHECKS,
  REACH_MARGIN,
  SPREAD_MARGIN,
  fitCoverage,
  fitFindings,
  inertiaFit,
  shapeReach,
  unfitLinks,
} from "../src/core/inertiafit.js";
import { inertiaBox } from "../src/core/inertiabox.js";
import { EXAMPLES, exampleFs } from "../src/core/examples.js";
import { STUDIO_CHECKS, loadModel } from "../src/core/model.js";
import { generate } from "../src/core/builder/templates.js";
import { modelFromDoc } from "../src/core/builder/editor.js";
import {
  matrixToTensor,
  primitiveInertia,
  rotateTensor,
  tensorToMatrix,
} from "../vendor/urdf-inspector/src/core/inertia.js";
import {
  apply,
  dot,
  fromXyzRpy,
  mul3,
  mulVec,
  normalize,
  rpyToMatrix,
  transpose3,
} from "../vendor/urdf-inspector/src/core/math.js";

/** @typedef {import("../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../vendor/urdf-inspector/src/core/math.js").Mat3} Mat3 */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").Geometry} Geometry */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").InertiaTensor} InertiaTensor */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").Link} Link */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").Robot} Robot */
/** @typedef {import("../vendor/urdf-inspector/src/core/urdf.js").Shape} Shape */
/** @typedef {import("../src/core/inertiafit.js").Extent} Extent */
/** @typedef {import("../src/core/inertiafit.js").InertiaFit} InertiaFit */

const root = fileURLToPath(new URL("..", import.meta.url));
const read = {
  /** @param {string} u */
  text: async (u) => readFileSync(join(root, u), "utf8"),
  /** @param {string} u */
  bytes: async (u) => new Uint8Array(readFileSync(join(root, u))),
};

let seed = 20270101;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (/** @type {number} */ a, /** @type {number} */ b) => a + (b - a) * rnd();
/** @returns {Vec3} */
const turn = () => [between(-Math.PI, Math.PI), between(-1.5, 1.5), between(-Math.PI, Math.PI)];
/** @param {number} r @returns {Vec3} */
const place = (r) => [between(-r, r), between(-r, r), between(-r, r)];
/** @returns {Vec3} */
const direction = () => {
  for (;;) {
    const v = place(1);
    const n = Math.hypot(...v);
    if (n > 0.1 && n <= 1) return [v[0] / n, v[1] / n, v[2] / n];
  }
};

/** @param {number} a @param {number} b @param {number} eps @param {string} [what] */
const close = (a, b, eps, what = "") =>
  assert.ok(Math.abs(a - b) <= eps, `${what} ${a} is not ${b} within ${eps}`);

/**
 * @param {Geometry | null} geometry
 * @param {Vec3} [xyz]
 * @param {Vec3} [rpy]
 * @param {"visual" | "collision"} [kind]
 * @returns {Shape}
 */
const shape = (geometry, xyz = [0, 0, 0], rpy = [0, 0, 0], kind = "collision") => ({
  kind,
  name: "",
  origin: { xyz, rpy },
  geometry,
  material: null,
  path: `/robot/link[@name='l']/${kind}`,
});

/**
 * @param {object} o
 * @param {Shape[]} o.shapes
 * @param {number | null} [o.mass]
 * @param {InertiaTensor | null} [o.inertia]
 * @param {Vec3} [o.com]
 * @param {Vec3} [o.rpy]
 * @param {string} [o.name]
 * @returns {Link}
 */
const link = ({
  shapes,
  mass = 1,
  inertia = null,
  com = [0, 0, 0],
  rpy = [0, 0, 0],
  name = "l",
}) => ({
  name,
  path: `/robot/link[@name='${name}']`,
  line: 7,
  inertial: {
    origin: { xyz: com, rpy },
    mass,
    inertia,
    path: `/robot/link[@name='${name}']/inertial`,
  },
  visuals: shapes.filter((s) => s.kind === "visual"),
  collisions: shapes.filter((s) => s.kind === "collision"),
});

/** @param {Link[]} links @returns {Robot} */
const robotOf = (links) => /** @type {Robot} */ (/** @type {unknown} */ ({ links }));

/** @param {number} k @returns {InertiaTensor} */
const ball = (k) => ({ ixx: k, ixy: 0, ixz: 0, iyy: k, iyz: 0, izz: k });
/** @param {InertiaTensor} t @param {number} k @returns {InertiaTensor} */
const times = (t, k) => ({
  ixx: t.ixx * k,
  ixy: t.ixy * k,
  ixz: t.ixz * k,
  iyy: t.iyy * k,
  iyz: t.iyz * k,
  izz: t.izz * k,
});
/** @param {InertiaFit | null} f @returns {InertiaFit} */
const judged = (f) => {
  assert.ok(f, "the link can be judged");
  return f;
};
const QUIET = { outside: null, spread: null };
/**
 * The room that is left at each end of the shapes: a hundredth of the
 * diagonal of the box around them and the link's origin, along the link's
 * axes.
 * @param {{ shape: Shape, extent?: Extent | null }[]} shapes
 */
const roomOf = (shapes) =>
  REACH_MARGIN *
  Math.hypot(
    .../** @type {Vec3[]} */ ([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]).map((e) => {
      const r = shapes.map(
        (s) => /** @type {[number, number]} */ (shapeReach(s.shape, e, s.extent)),
      );
      return Math.max(0, ...r.map((x) => x[1])) - Math.min(0, ...r.map((x) => x[0]));
    }),
  );

/**
 * A random shape and, for a mesh, the box it is drawn in.
 * @param {number} size
 * @returns {{ shape: Shape, extent: Extent | null }}
 */
function anyShape(size) {
  const kind = rnd() < 0.5 ? "visual" : "collision";
  const xyz = place(size);
  const rpy = turn();
  const pick = rnd();
  if (pick < 0.3)
    return {
      shape: shape(
        { type: "box", size: [between(0.01, size), between(0.01, size), between(0.01, size)] },
        xyz,
        rpy,
        kind,
      ),
      extent: null,
    };
  if (pick < 0.5)
    return {
      shape: shape({ type: "sphere", radius: between(0.01, size / 2) }, xyz, rpy, kind),
      extent: null,
    };
  if (pick < 0.8)
    return {
      shape: shape(
        { type: "cylinder", radius: between(0.01, size / 2), length: between(0.01, size) },
        xyz,
        rpy,
        kind,
      ),
      extent: null,
    };
  const min = place(size);
  /** @type {Vec3} */
  const max = [
    min[0] + between(0, size),
    min[1] + between(0.01, size),
    min[2] + between(0.01, size),
  ];
  return {
    shape: shape({ type: "mesh", filename: "m.stl", scale: [0.001, 0.001, 0.001] }, xyz, rpy, kind),
    extent: { min, max },
  };
}

/**
 * A point of the link frame inside a shape; at the surface when asked.
 * @param {Shape} s
 * @param {Extent | null} extent
 * @param {boolean} [surface]
 * @returns {Vec3}
 */
function pointIn(s, extent, surface = false) {
  const g = s.geometry;
  assert.ok(g);
  /** @type {number[]} */
  let p;
  const edge = () => (rnd() < 0.5 ? -1 : 1);
  if (g.type === "box")
    p = [0, 1, 2].map((k) => ((surface ? edge() : between(-1, 1)) * g.size[k]) / 2);
  else if (g.type === "sphere") {
    const d = direction();
    const r = g.radius * (surface ? 1 : Math.cbrt(rnd()));
    p = [d[0] * r, d[1] * r, d[2] * r];
  } else if (g.type === "cylinder") {
    const a = between(0, 2 * Math.PI);
    const r = g.radius * (surface ? 1 : Math.sqrt(rnd()));
    p = [r * Math.cos(a), r * Math.sin(a), ((surface ? edge() : between(-1, 1)) * g.length) / 2];
  } else {
    assert.ok(extent);
    p = [0, 1, 2].map((k) =>
      surface
        ? edge() < 0
          ? extent.min[k]
          : extent.max[k]
        : between(extent.min[k], extent.max[k]),
    );
  }
  return apply(fromXyzRpy(s.origin.xyz, s.origin.rpy), [p[0], p[1], p[2]]);
}

/**
 * The mass, the centre of mass and the inertia about it (link frame) of point masses.
 * @param {{ p: Vec3, m: number }[]} points
 */
function bodyOf(points) {
  let mass = 0;
  /** @type {Vec3} */
  const com = [0, 0, 0];
  for (const { p, m } of points) {
    mass += m;
    for (const k of [0, 1, 2]) com[k] += m * p[k];
  }
  for (const k of [0, 1, 2]) com[k] /= mass;
  /** @type {Mat3} */
  const I = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const { p, m } of points) {
    const r = [p[0] - com[0], p[1] - com[1], p[2] - com[2]];
    const rr = r[0] ** 2 + r[1] ** 2 + r[2] ** 2;
    for (const a of [0, 1, 2])
      for (const b of [0, 1, 2]) I[3 * a + b] += m * ((a === b ? rr : 0) - r[a] * r[b]);
  }
  return { mass, com, I };
}

/** A tensor of the link frame in an inertial frame turned by rpy. @param {Mat3} I @param {Vec3} rpy */
const seenFrom = (I, rpy) => {
  const R = rpyToMatrix(rpy);
  return matrixToTensor(mul3(transpose3(R), mul3(I, R)));
};

/** How far a set of shapes reaches along e, by trying points on them. @param {{ shape: Shape, extent: Extent | null }[]} shapes @param {Vec3} e */
function reachByTrial(shapes, e) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of shapes)
    for (let n = 0; n < 400; n++) {
      const x = dot(pointIn(s.shape, s.extent, true), e);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  return [lo, hi];
}

test("how far a shape reaches: a box, a sphere, a cylinder and the box of a mesh, however they are turned", () => {
  // Known by hand.
  assert.deepEqual(
    shapeReach(shape({ type: "box", size: [0.4, 0.2, 0.1] }), [1, 0, 0]),
    [-0.2, 0.2],
  );
  assert.deepEqual(
    shapeReach(shape({ type: "sphere", radius: 0.3 }, [1, 2, 3]), [0, 0, 1]),
    [2.7, 3.3],
  );
  const cyl = shape({ type: "cylinder", radius: 0.1, length: 0.5 });
  assert.deepEqual(shapeReach(cyl, [0, 0, 1]), [-0.25, 0.25]);
  assert.deepEqual(shapeReach(cyl, [0, 1, 0]), [-0.1, 0.1]);
  // A cylinder laid on its side reaches its length along x.
  const laid = /** @type {[number, number]} */ (
    shapeReach(
      shape({ type: "cylinder", radius: 0.1, length: 0.5 }, [0, 0, 0], [0, Math.PI / 2, 0]),
      [1, 0, 0],
    )
  );
  close(laid[0], -0.25, 1e-12);
  close(laid[1], 0.25, 1e-12);
  // A mesh is the box it is drawn in; the scale of the URDF is in that box already.
  const mesh = shape({ type: "mesh", filename: "m.stl", scale: [0.001, 0.001, 0.001] }, [1, 0, 0]);
  const drawn = /** @type {[number, number]} */ (
    shapeReach(mesh, [1, 0, 0], { min: [-0.1, 0, 0], max: [0.3, 1, 1] })
  );
  close(drawn[0], 0.9, 1e-12);
  close(drawn[1], 1.3, 1e-12);
  assert.equal(shapeReach(mesh, [1, 0, 0]), null, "a mesh of which nothing is known");
  assert.equal(shapeReach(mesh, [1, 0, 0], null), null);

  // Any shape, any direction: no point of it is further out, and some are as far.
  for (let n = 0; n < 300; n++) {
    const s = anyShape(0.5);
    const e = direction();
    const r = shapeReach(s.shape, e, s.extent);
    assert.ok(r);
    const [lo, hi] = reachByTrial([s], e);
    assert.ok(
      lo >= r[0] - 1e-12 && hi <= r[1] + 1e-12,
      `${s.shape.geometry?.type}: a point is outside`,
    );
    const g = s.shape.geometry;
    // The corners of a box are found exactly; a round shape to the width of the trial.
    const eps = g?.type === "box" || g?.type === "mesh" ? 1e-9 : 0.03 * (r[1] - r[0]);
    close(lo, r[0], eps, `${g?.type} lo`);
    close(hi, r[1], eps, `${g?.type} hi`);
  }
});

test("a body inside the shapes is never reported: any shapes, any body, any frame of the inertial", (t) => {
  let links = 0;
  let withBox = 0;
  /** @type {Link[]} */
  const all = [];
  /** @type {Map<string, (kind: string, index: number) => Extent | null>} */
  const extents = new Map();
  for (let n = 0; n < 500; n++) {
    const shapes = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => anyShape(0.6));
    // Point masses inside the shapes: a few, many, or only at the surface
    // (the corners of a box are where a body is spread the most).
    const surface = rnd() < 0.3;
    const count = 1 + Math.floor(rnd() * (rnd() < 0.5 ? 4 : 40));
    const points = Array.from({ length: count }, () => {
      const s = shapes[Math.floor(rnd() * shapes.length)];
      return { p: pointIn(s.shape, s.extent, surface), m: between(0.01, 2) };
    });
    const body = bodyOf(points);
    const rpy = rnd() < 0.3 ? /** @type {Vec3} */ ([0, 0, 0]) : turn();
    const l = link({
      shapes: shapes.map((s) => s.shape),
      mass: body.mass,
      inertia: seenFrom(body.I, rpy),
      com: body.com,
      rpy,
      name: `l${n}`,
    });
    const visuals = shapes.filter((s) => s.shape.kind === "visual");
    const collisions = shapes.filter((s) => s.shape.kind === "collision");
    /** @param {string} kind @param {number} index */
    const extent = (kind, index) => (kind === "visual" ? visuals : collisions)[index].extent;
    const fit = judged(inertiaFit(l, extent));
    assert.deepEqual(fit, QUIET, `link ${n} of ${count} masses in ${shapes.length} shapes`);
    links++;
    if (inertiaBox(body.mass, l.inertial?.inertia ?? null)) withBox++;
    all.push(l);
    extents.set(l.name, extent);
  }
  assert.equal(links, 500);
  t.diagnostic(`${withBox} of the 500 bodies have an inertia box`);
  assert.ok(withBox > 300);
  assert.deepEqual(
    fitFindings(robotOf(all), { extent: (name, kind, index) => extents.get(name)?.(kind, index) }),
    [],
  );
});

test("a link as a file holds it, every number written with three digits: still not reported", () => {
  /** @param {number} v */
  const written = (v) => Number(v.toPrecision(3));
  /** @param {Vec3} v @returns {Vec3} */
  const written3 = (v) => [written(v[0]), written(v[1]), written(v[2])];
  let boxes = 0;
  for (let n = 0; n < 2000; n++) {
    const exact = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => anyShape(0.6));
    // A body of many masses, a third of them hollow: all of it at the surface.
    const surface = rnd() < 0.33;
    const points = Array.from({ length: 4 + Math.floor(rnd() * 40) }, () => {
      const s = exact[Math.floor(rnd() * exact.length)];
      return { p: pointIn(s.shape, s.extent, surface), m: between(0.1, 3) };
    });
    const body = bodyOf(points);
    const rpy = rnd() < 0.5 ? /** @type {Vec3} */ ([0, 0, 0]) : turn();
    const tensor = seenFrom(body.I, rpy);
    // What a file would hold of this link.
    const shapes = exact.map((s) => {
      const g = s.shape.geometry;
      assert.ok(g);
      /** @type {Geometry} */
      const geometry =
        g.type === "box"
          ? { type: "box", size: written3(g.size) }
          : g.type === "sphere"
            ? { type: "sphere", radius: written(g.radius) }
            : g.type === "cylinder"
              ? { type: "cylinder", radius: written(g.radius), length: written(g.length) }
              : g;
      return {
        shape: shape(
          geometry,
          written3(s.shape.origin.xyz),
          written3(s.shape.origin.rpy),
          s.shape.kind,
        ),
        extent: s.extent && { min: written3(s.extent.min), max: written3(s.extent.max) },
      };
    });
    const l = link({
      shapes: shapes.map((s) => s.shape),
      mass: written(body.mass),
      inertia: {
        ixx: written(tensor.ixx),
        ixy: written(tensor.ixy),
        ixz: written(tensor.ixz),
        iyy: written(tensor.iyy),
        iyz: written(tensor.iyz),
        izz: written(tensor.izz),
      },
      com: written3(body.com),
      rpy: written3(rpy),
    });
    const visuals = shapes.filter((s) => s.shape.kind === "visual");
    const collisions = shapes.filter((s) => s.shape.kind === "collision");
    const fit = judged(
      inertiaFit(l, (kind, index) => (kind === "visual" ? visuals : collisions)[index].extent),
    );
    assert.deepEqual(fit, QUIET, `link ${n}`);
    if (inertiaBox(l.inertial?.mass ?? null, l.inertial?.inertia ?? null)) boxes++;
  }
  assert.ok(boxes > 1900, `${boxes} of the 2000 have an inertia box`);
});

test("the most a body can have is reached and not passed: all of the mass at the two ends", () => {
  const sides = /** @type {Vec3} */ ([0.4, 0.1, 0.05]);
  const [lx, ly, lz] = sides;
  const box = shape({ type: "box", size: sides });
  const room = roomOf([{ shape: box }]);
  close(room, REACH_MARGIN * Math.hypot(lx, ly, lz), 1e-15);
  for (const [m1, m2] of [
    [1, 1],
    [3, 1],
    [1, 9],
  ]) {
    // Two thin plates on the faces x = -lx/2 and x = +lx/2 of a box.
    const mass = m1 + m2;
    const mu = ((m2 - m1) * lx) / 2 / mass;
    const vx = (lx / 2 - mu) * (mu + lx / 2); // the equality of Bhatia and Davis
    close(vx, (m1 * (-lx / 2 - mu) ** 2 + m2 * (lx / 2 - mu) ** 2) / mass, 1e-15);
    /** @type {InertiaTensor} */
    const tensor = {
      ixx: (mass * (ly ** 2 + lz ** 2)) / 12,
      iyy: mass * (vx + lz ** 2 / 12),
      izz: mass * (vx + ly ** 2 / 12),
      ixy: 0,
      ixz: 0,
      iyz: 0,
    };
    const at = (/** @type {number} */ k) =>
      judged(inertiaFit(link({ shapes: [box], mass, inertia: times(tensor, k), com: [mu, 0, 0] })));
    assert.deepEqual(at(1), QUIET, "the body itself");
    // What is reported is past the most with both margins: the box longer by
    // the room at each end, and a twentieth of the longest side squared.
    const most2 = 12 * (lx / 2 + room - mu) * (mu + lx / 2 + room);
    const edge = most2 / (12 * vx) / (1 - SPREAD_MARGIN);
    assert.ok(edge > 1.05 && edge < 1.2, `reported from ${edge} times the body's inertia`);
    assert.deepEqual(at(edge * 0.998), QUIET, "within the margins");
    const over = at(edge * 1.002);
    assert.equal(over.outside, null);
    assert.ok(over.spread, `${m1}:${m2} past the margins`);
    assert.deepEqual(over.spread.axis, [1, 0, 0]);
    close(over.spread.lo, -lx / 2, 1e-15);
    close(over.spread.hi, lx / 2, 1e-15);
    close(over.spread.com, mu, 1e-15);
    close(over.spread.margin, room, 1e-15);
    close(over.spread.most, Math.sqrt(most2), 1e-12, "the most");
    close(over.spread.side, Math.sqrt(12 * vx * edge * 1.002), 1e-12, "the side");
  }
  // With the centre of mass in the middle, the most is 1.73 times the reach
  // (and the room). An inertia of 1 kg m² for 1 kg is a cube of 2.45 m: too
  // long everywhere, and the thinnest side shows it most.
  const wide = judged(inertiaFit(link({ shapes: [box], inertia: ball(1) }))).spread;
  assert.ok(wide);
  assert.deepEqual(wide.axis, [0, 0, 1]);
  close(wide.side, Math.sqrt(6), 1e-12);
  close(wide.most, Math.sqrt(3) * (lz + 2 * room), 1e-12);
});

test("the inertia of a solid, made larger: reported from where no body of that shape reaches", () => {
  const edge = 1 / (1 - SPREAD_MARGIN);
  /** @type {[Geometry, (room: number) => number, string, number][]} */
  const cases = [
    // A solid box has a third of the most, a disc a quarter, a ball a fifth
    // (and the shapes count as longer by the room at each end). The last
    // number is what that comes to for the shape at the link's origin.
    [
      { type: "box", size: [0.3, 0.2, 0.06] },
      (room) => 3 * (1 + (2 * room) / 0.3) ** 2,
      "box",
      3.31,
    ],
    [
      { type: "cylinder", radius: 0.1, length: 0.02 },
      (room) => 4 * (1 + room / 0.1) ** 2,
      "disc",
      4.45,
    ],
    [{ type: "sphere", radius: 0.1 }, (room) => 5 * (1 + room / 0.1) ** 2, "ball", 5.63],
    // A rod is a box along its length.
    [
      { type: "cylinder", radius: 0.01, length: 0.4 },
      (room) => 3 * (1 + (2 * room) / 0.4) ** 2,
      "rod",
      3.29,
    ],
  ];
  for (const [g, most, what, atOrigin] of cases) {
    const solid = primitiveInertia(g, 2);
    assert.ok(solid);
    /** @type {[Vec3, Vec3][]} */
    const poses = [
      [
        [0, 0, 0],
        [0, 0, 0],
      ],
      [place(0.05), turn()],
      // Far from the link's origin there is more room: that distance is
      // part of the link's size.
      [place(1), turn()],
    ];
    for (const [n, [xyz, rpy]] of poses.entries()) {
      const frame = turn();
      const s = shape(g, xyz, rpy);
      const limit = most(roomOf([{ shape: s }])) * edge;
      if (n === 0) close(limit, atOrigin, 0.006, `a ${what} at the origin is reported from`);
      assert.ok(limit > 3.2 && limit < 30, `${what}: from ${limit} times the solid's inertia`);
      /** @type {(k: number) => InertiaFit} */
      const at = (k) =>
        judged(
          inertiaFit(
            link({
              shapes: [s],
              mass: 2,
              inertia: times(rotateTensor(solid, rpy, frame), k),
              com: xyz,
              rpy: frame,
            }),
          ),
        );
      assert.deepEqual(at(1), QUIET, `a solid ${what}`);
      assert.deepEqual(at(limit * 0.998), QUIET, `a ${what} ${limit * 0.998} times the solid`);
      const over = at(limit * 1.002);
      assert.ok(over.spread && !over.outside, `a ${what} ${limit * 1.002} times the solid`);
      // What is reported holds: the side is longer than the most.
      const r = over.spread;
      assert.ok(r.side > r.most);
      close(r.most, Math.sqrt(12 * (r.hi + r.margin - r.com) * (r.com - r.lo + r.margin)), 1e-9);
    }
  }
});

test("a centre of mass at the end of its shapes, and one outside them", () => {
  // The leg of the URDF tutorial's robot: a box of 0.6 m that hangs below
  // the link's origin, and an inertial left at the origin.
  /** @type {Geometry} */
  const legBox = { type: "box", size: [0.6, 0.1, 0.2] };
  /** @type {Vec3} */
  const down = [0, Math.PI / 2, 0];
  const hangs = shape(legBox, [0, 0, -0.3], down);
  const room = roomOf([{ shape: hangs }]);
  close(room, REACH_MARGIN * Math.hypot(0.2, 0.1, 0.6), 1e-12);
  // The tutorial's own numbers, 10 kg with 0.001 kg m², are a lump of 2.4 cm
  // at the hip. Odd, and a body can be like that: nothing is reported.
  assert.deepEqual(inertiaFit(link({ shapes: [hangs], mass: 10, inertia: ball(1e-3) })), QUIET);
  // The inertia of the solid leg, left at the link's origin: no body that
  // is 0.6 m long has its centre of mass at its end.
  const solidLeg = rotateTensor(
    /** @type {InertiaTensor} */ (primitiveInertia(legBox, 10)),
    down,
    [0, 0, 0],
  );
  const atEnd = judged(inertiaFit(link({ shapes: [hangs], mass: 10, inertia: solidLeg })));
  assert.equal(atEnd.outside, null);
  assert.ok(atEnd.spread);
  assert.deepEqual(atEnd.spread.axis, [0, 0, 1]);
  close(atEnd.spread.lo, -0.6, 1e-9);
  close(atEnd.spread.hi, 0, 1e-9);
  assert.equal(atEnd.spread.com, 0);
  close(atEnd.spread.side, 0.6, 1e-9);
  close(atEnd.spread.most, Math.sqrt(12 * room * (0.6 + room)), 1e-9, "a third of the leg");
  assert.ok(atEnd.spread.most > 0.2 && atEnd.spread.most < 0.22);
  // In the middle of the leg it is the leg's.
  assert.deepEqual(
    inertiaFit(link({ shapes: [hangs], mass: 10, inertia: solidLeg, com: [0, 0, -0.3] })),
    QUIET,
  );

  // Outside: one report, of the centre of mass.
  const cube = shape({ type: "box", size: [0.1, 0.1, 0.1] });
  const out = judged(inertiaFit(link({ shapes: [cube], inertia: ball(1), com: [0, 0, 0.17] })));
  assert.equal(out.spread, null, "nothing to hold the spread against");
  assert.ok(out.outside);
  assert.deepEqual(out.outside.axis, [0, 0, 1]);
  close(out.outside.by, 0.12, 1e-12);
  close(out.outside.lo, -0.05, 1e-15);
  close(out.outside.hi, 0.05, 1e-15);
  assert.equal(out.outside.com, 0.17);
  // The same without a tensor, and with one that no body has.
  for (const inertia of [null, ball(-1), { ...ball(1), izz: 5 }])
    assert.ok(inertiaFit(link({ shapes: [cube], inertia, com: [0, 0, -0.17] }))?.outside);
  assert.deepEqual(inertiaFit(link({ shapes: [cube], inertia: null })), QUIET, "inside, no tensor");

  // A hair outside is within the room: a hundredth of the cube's diagonal.
  const edge = roomOf([{ shape: cube }]);
  close(edge, REACH_MARGIN * 0.1 * Math.sqrt(3), 1e-15);
  assert.ok(edge > 0.0009 && edge < 0.002);
  // A plate that lies on the cube's top face: thin where the shapes end.
  const plate = primitiveInertia({ type: "box", size: [0.05, 0.05, 0.005] }, 1);
  const hair = (/** @type {number} */ z) =>
    judged(inertiaFit(link({ shapes: [cube], inertia: plate, com: [0, 0, z] })));
  assert.deepEqual(hair(0.05), QUIET, "on the face");
  assert.deepEqual(hair(0.0509), QUIET, "a hair above it");
  assert.ok(hair(0.052).outside, "above it by more than the room");
  // So near the end the mass cannot be spread far along z. A lump of a
  // centimetre is, as the plate is, something a body can be; the cube's own
  // inertia is not.
  const near = (/** @type {number} */ size) =>
    judged(
      inertiaFit(
        link({
          shapes: [cube],
          inertia: primitiveInertia({ type: "box", size: [size, size, size] }, 1),
          com: [0, 0, 0.0509],
        }),
      ),
    );
  assert.deepEqual(near(0.01), QUIET);
  const own = near(0.1);
  assert.equal(own.outside, null);
  assert.ok(own.spread);
  assert.deepEqual(own.spread.axis, [0, 0, 1]);
  close(own.spread.side, 0.1, 1e-12);
  close(own.spread.most, Math.sqrt(12 * (0.05 + edge - 0.0509) * (0.0509 + 0.05 + edge)), 1e-12);
  assert.ok(own.spread.most > 0.03 && own.spread.most < 0.035);

  // Outside past a corner, where no axis of the link shows it: found along
  // the line from the middle of the shapes.
  const corner = judged(
    inertiaFit(
      link({
        shapes: [shape({ type: "sphere", radius: 0.05 }, [0, 0, 0], [0, 0, 0], "visual")],
        inertia: null,
        com: [0.04, 0.04, 0.04],
      }),
    ),
  );
  assert.ok(corner.outside);
  close(corner.outside.by, 0.04 * Math.sqrt(3) - 0.05, 1e-12);
  corner.outside.axis.forEach((v) => close(v, 1 / Math.sqrt(3), 1e-12));
});

test("between the axes: shapes that lie askew are measured askew", () => {
  // Two balls a long way apart along the diagonal of the link: along x, y
  // and z they reach 1.1 m, and across the diagonal only 0.1 m.
  const shapes = [
    shape({ type: "sphere", radius: 0.05 }),
    shape({ type: "sphere", radius: 0.05 }, [1, 1, 1]),
  ];
  const l = link({ shapes, inertia: ball(0.24), com: [0.5, 0.5, 0.5] }); // a cube of 1.2 m
  const fit = judged(inertiaFit(l));
  assert.equal(fit.outside, null);
  assert.ok(fit.spread);
  const { axis, lo, hi, side, most } = fit.spread;
  close(side, 1.2, 1e-12);
  assert.ok(most < 0.5, `across the diagonal the most is ${most}`);
  assert.ok(Math.abs(dot(axis, normalize([1, 1, 1]))) < 0.2, "a direction across the diagonal");
  assert.ok(
    axis.every((v) => Math.abs(v) < 0.99),
    "not an axis of the link",
  );
  const [tlo, thi] = reachByTrial(
    shapes.map((s) => ({ shape: s, extent: null })),
    axis,
  );
  assert.ok(tlo >= lo - 1e-12 && thi <= hi + 1e-12);
  // Along the axes alone nothing is wrong: 1.2 m is less than 1.73 x 1.1 m.
  for (const e of /** @type {Vec3[]} */ ([
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ])) {
    const r = shapes.map((s) => /** @type {[number, number]} */ (shapeReach(s, e)));
    const reach = Math.max(...r.map((x) => x[1])) - Math.min(...r.map((x) => x[0]));
    close(reach, 1.1, 1e-12);
    assert.ok(1.2 < Math.sqrt(3) * reach);
  }
  // A tensor that lies along the diagonal as the shapes do is one a body can have.
  const along = bodyOf([
    { p: [0, 0, 0], m: 1 },
    { p: [1, 1, 1], m: 1 },
    { p: [0.03, 0, 0], m: 0.2 },
    { p: [1, 1, 0.97], m: 0.2 },
    { p: [0, -0.03, 0], m: 0.2 },
    { p: [1, 1.03, 1], m: 0.2 },
  ]);
  assert.deepEqual(
    inertiaFit(
      link({ shapes, mass: along.mass, inertia: matrixToTensor(along.I), com: along.com }),
    ),
    QUIET,
  );
});

test("the plainest direction that shows it is the one reported", () => {
  // A post turned by an eighth of a turn about z: across, it reaches 0.1 m
  // along its own sides, and its diagonal, 0.141 m, along the link's x and y.
  const turned = shape({ type: "box", size: [0.1, 0.1, 0.3] }, [0, 0, 0], [0, 0, Math.PI / 4]);
  const room = roomOf([{ shape: turned }]);
  close(room, REACH_MARGIN * Math.hypot(0.1 * Math.SQRT2, 0.1 * Math.SQRT2, 0.3), 1e-12);
  /** The inertia of a cube of side s and mass 1. @param {number} s */
  const cubeOf = (s) => ball(s ** 2 / 6);
  /** The side from which a cube is reported where the post reaches w. @param {number} w */
  const from = (w) => Math.sqrt((3 * (w + 2 * room) ** 2) / (1 - SPREAD_MARGIN));
  // Too long for the post's sides, not for its diagonal: said along a side.
  assert.ok(0.2 > from(0.1) && 0.2 < from(0.1 * Math.SQRT2));
  const side = judged(inertiaFit(link({ shapes: [turned], inertia: cubeOf(0.2) }))).spread;
  assert.ok(side);
  close(Math.abs(side.axis[0]), Math.SQRT1_2, 1e-12);
  close(Math.abs(side.axis[1]), Math.SQRT1_2, 1e-12);
  close(side.axis[2], 0, 1e-12);
  close(side.most, Math.sqrt(3) * (0.1 + 2 * room), 1e-12);
  // Too long for the diagonal as well: said along an axis of the link, which
  // is easier to read, though the sides show it more.
  assert.ok(0.3 > from(0.1 * Math.SQRT2) && 0.3 < from(0.3));
  const axis = judged(inertiaFit(link({ shapes: [turned], inertia: cubeOf(0.3) }))).spread;
  assert.ok(axis);
  assert.deepEqual(axis.axis, [1, 0, 0]);
  close(axis.most, Math.sqrt(3) * (0.1 * Math.SQRT2 + 2 * room), 1e-12);
  close(axis.side, 0.3, 1e-12);
  // The same for a centre of mass: outside past a face of the turned post,
  // inside along the link's axes.
  const past = judged(
    inertiaFit(link({ shapes: [turned], inertia: null, com: [0.05, 0.05, 0] })),
  ).outside;
  assert.ok(past);
  close(past.by, 0.05 * Math.SQRT2 - 0.05, 1e-12);
  close(Math.abs(past.axis[0]), Math.SQRT1_2, 1e-12);
  const far = judged(inertiaFit(link({ shapes: [turned], inertia: null, com: [0.2, 0.01, 0] })));
  assert.deepEqual(far.outside?.axis, [1, 0, 0]);
  close(far.outside?.by ?? NaN, 0.2 - 0.05 * Math.SQRT2, 1e-12);
});

test("every report can be checked by hand: the reach, the centre of mass and the spread", (t) => {
  let outside = 0;
  let spread = 0;
  let quiet = 0;
  for (let n = 0; n < 600; n++) {
    const shapes = Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => anyShape(0.4));
    const points = Array.from({ length: 2 + Math.floor(rnd() * 10) }, () => {
      const s = shapes[Math.floor(rnd() * shapes.length)];
      return { p: pointIn(s.shape, s.extent), m: between(0.1, 1) };
    });
    const body = bodyOf(points);
    // A body of the shapes, with its inertia made larger or smaller and its
    // centre of mass moved: some of these a body can have, most it cannot.
    const k = Math.exp(between(-1, 4));
    const shift = rnd() < 0.5 ? /** @type {Vec3} */ ([0, 0, 0]) : place(rnd() < 0.5 ? 0.05 : 0.6);
    const com = /** @type {Vec3} */ (body.com.map((v, a) => v + shift[a]));
    const rpy = turn();
    const tensor = times(seenFrom(body.I, rpy), k);
    const l = link({
      shapes: shapes.map((s) => s.shape),
      mass: body.mass,
      inertia: tensor,
      com,
      rpy,
    });
    const visuals = shapes.filter((s) => s.shape.kind === "visual");
    const collisions = shapes.filter((s) => s.shape.kind === "collision");
    const fit = judged(
      inertiaFit(l, (kind, index) => (kind === "visual" ? visuals : collisions)[index].extent),
    );
    for (const r of [fit.outside, fit.spread]) {
      if (!r) continue;
      close(Math.hypot(...r.axis), 1, 1e-12, "a unit direction");
      const [lo, hi] = reachByTrial(shapes, r.axis);
      assert.ok(lo >= r.lo - 1e-12 && hi <= r.hi + 1e-12, "the shapes reach no further than said");
      close(r.com, dot(com, r.axis), 1e-12, "the centre of mass along it");
    }
    const room = roomOf(shapes);
    if (fit.outside) {
      outside++;
      const o = fit.outside;
      assert.equal(fit.spread, null);
      assert.ok(o.by > room, "outside by more than the room");
      close(o.by, Math.max(o.lo - o.com, o.com - o.hi), 1e-12);
    } else if (fit.spread) {
      spread++;
      const s = fit.spread;
      // The variance of the mass along the axis, from the tensor in the link frame.
      const R = rpyToMatrix(rpy);
      const I = mul3(R, mul3(tensorToMatrix(tensor), transpose3(R)));
      const variance = ((I[0] + I[4] + I[8]) / 2 - dot(s.axis, mulVec(I, s.axis))) / body.mass;
      close(s.side ** 2, 12 * variance, 1e-9 * Math.max(1, s.side ** 2), "the side");
      close(s.margin, room, 1e-12, "the room");
      const most2 = 12 * (s.hi + room - s.com) * (s.com - s.lo + room);
      close(s.most ** 2, most2, 1e-9 * Math.max(1, most2), "the most");
      assert.ok(s.side ** 2 > most2, "longer than a body allows");
    } else quiet++;
  }
  t.diagnostic(
    `${outside} centres of mass outside, ${spread} inertias too large, ${quiet} not reported`,
  );
  assert.ok(outside > 100 && spread > 100 && quiet > 30);
});

test("what cannot be judged is passed over: no mass, no shapes, a shape of no known size", () => {
  const cube = shape({ type: "box", size: [0.1, 0.1, 0.1] });
  const big = ball(100);
  assert.ok(inertiaFit(link({ shapes: [cube], inertia: big }))?.spread, "the link that is judged");
  // No inertial, or none with a mass.
  assert.equal(inertiaFit({ ...link({ shapes: [cube] }), inertial: null }), null);
  for (const mass of [null, 0, -1, NaN, Infinity])
    assert.equal(inertiaFit(link({ shapes: [cube], inertia: big, mass })), null, `mass ${mass}`);
  // No shapes.
  assert.equal(inertiaFit(link({ shapes: [], inertia: big })), null);
  // One shape of no known size is enough: the others may not be all of the link.
  const mesh = shape(
    { type: "mesh", filename: "package://p/m.stl", scale: [1, 1, 1] },
    [0, 0, 0],
    [0, 0, 0],
    "visual",
  );
  /** @type {(Geometry | null)[]} */
  const unknown = [
    null,
    { type: "unknown", tag: "capsule" },
    { type: "box", size: [0.1, 0, 0.1] },
    { type: "box", size: [0.1, -0.1, 0.1] },
    { type: "box", size: [0.1, NaN, 0.1] },
    { type: "sphere", radius: 0 },
    { type: "cylinder", radius: 0.1, length: 0 },
    { type: "cylinder", radius: Infinity, length: 1 },
  ];
  for (const g of unknown)
    assert.equal(
      inertiaFit(link({ shapes: [cube, shape(g)], inertia: big })),
      null,
      JSON.stringify(g),
    );
  assert.equal(
    inertiaFit(link({ shapes: [cube, mesh], inertia: big })),
    null,
    "a mesh not measured",
  );
  assert.equal(
    inertiaFit(link({ shapes: [cube, mesh], inertia: big }), () => undefined),
    null,
  );
  assert.equal(
    inertiaFit(link({ shapes: [mesh], inertia: big }), () => ({
      min: [0, 0, 0],
      max: [1, NaN, 1],
    })),
    null,
  );
  assert.equal(
    inertiaFit(link({ shapes: [mesh], inertia: big }), () => ({ min: [0, 2, 0], max: [1, 1, 1] })),
    null,
    "a box turned inside out",
  );
  // A frame that is no frame.
  assert.equal(
    inertiaFit(link({ shapes: [shape({ type: "sphere", radius: 1 }, [NaN, 0, 0])], inertia: big })),
    null,
  );
  assert.equal(inertiaFit(link({ shapes: [cube], inertia: big, com: [0, Infinity, 0] })), null);
  assert.equal(inertiaFit(link({ shapes: [cube], inertia: big, rpy: [NaN, 0, 0] })), null);

  // With its box, the mesh is judged: a sheet (no thickness) included.
  const sheet = { min: /** @type {Vec3} */ ([-1, -1, 0]), max: /** @type {Vec3} */ ([1, 1, 0]) };
  const onSheet = link({
    shapes: [mesh],
    inertia: primitiveInertia({ type: "box", size: [2, 2, 0.001] }, 1),
  });
  assert.deepEqual(
    inertiaFit(onSheet, () => sheet),
    QUIET,
  );
  const above = link({ shapes: [mesh], inertia: big, com: [0, 0, 0.5] });
  assert.ok(inertiaFit(above, () => sheet)?.outside);

  // Who cannot measure meshes can say what it has not looked at: the links
  // that only wait for the size of a mesh, not the ones that nobody judges.
  assert.deepEqual(
    fitCoverage(
      robotOf([
        link({ shapes: [cube], name: "plain" }),
        link({ shapes: [cube, mesh], name: "meshed" }),
        link({ shapes: [mesh], name: "only a mesh" }),
        link({ shapes: [mesh], mass: 0, name: "no mass" }),
        link({ shapes: [], name: "no shapes" }),
        link({ shapes: [mesh, shape({ type: "sphere", radius: 0 })], name: "no size" }),
        { ...link({ shapes: [mesh], name: "no inertial" }), inertial: null },
        link({ shapes: [cube], inertia: big, name: "judged and reported" }),
      ]),
    ),
    { judged: ["plain", "judged and reported"], unmeasured: ["meshed", "only a mesh"] },
  );
});

test("the findings: one for a centre of mass outside, one for an inertia that is too large", () => {
  const cube = shape({ type: "box", size: [0.1, 0.1, 0.1] });
  const links = [
    link({ shapes: [cube], inertia: ball(100), name: "heavy" }),
    link({ shapes: [cube], inertia: ball(1e-4), com: [0, 0.25, 0], name: "beside" }),
    link({
      shapes: [cube],
      inertia: primitiveInertia({ type: "box", size: [0.1, 0.1, 0.1] }, 1),
      name: "good",
    }),
    link({
      shapes: [
        shape(
          { type: "mesh", filename: "m.stl", scale: [1, 1, 1] },
          [0, 0, 0],
          [0, 0, 0],
          "visual",
        ),
      ],
      inertia: ball(1),
      name: "meshed",
    }),
    { ...link({ shapes: [cube], name: "frame" }), inertial: null },
    link({
      shapes: [
        shape({ type: "sphere", radius: 0.05 }),
        shape({ type: "sphere", radius: 0.05 }, [1, 1, 1]),
      ],
      inertia: ball(0.24),
      com: [0.5, 0.5, 0.5],
      name: "askew",
    }),
  ];
  const found = fitFindings(robotOf(links));
  assert.deepEqual(
    found.map((f) => [f.id, f.target.name]),
    [
      ["inertia-exceeds-shapes", "heavy"],
      ["com-outside-shapes", "beside"],
      ["inertia-exceeds-shapes", "askew"],
    ],
  );
  const [heavy, beside, askew] = found;
  assert.equal(
    heavy.message,
    "inertia of link 'heavy' is more than a body inside the link's shapes can have: " +
      "along the link's x axis they reach -0.05 to 0.05 m from the centre of mass, " +
      "so the inertia box can be at most 0.1792 m long there (with 0.001732 m allowed at each end), " +
      "and it is 24.49 m",
  );
  assert.equal(heavy.severity, "warning");
  assert.equal(heavy.path, "/robot/link[@name='heavy']/inertial/inertia");
  assert.deepEqual(heavy.target, { kind: "link", name: "heavy" });
  assert.equal(heavy.line, 7);
  assert.deepEqual(Object.keys(heavy.data ?? {}).sort(), [
    "axis",
    "com",
    "hi",
    "lo",
    "margin",
    "most",
    "side",
  ]);
  assert.equal(
    beside.message,
    "centre of mass of link 'beside' is 0.2 m outside the link's shapes: " +
      "along the link's y axis they reach -0.05 to 0.05 m and it is at 0.25 m",
  );
  assert.equal(beside.path, "/robot/link[@name='beside']/inertial");
  assert.deepEqual(Object.keys(beside.data ?? {}).sort(), ["axis", "by", "com", "hi", "lo"]);
  assert.match(
    askew.message,
    /^inertia of link 'askew' .* along \(-?0\.\d+, -?0\.\d+, -?0\.\d+\) of the link frame they reach -0\.\d+ to 0\.\d+ m from the centre of mass, so the inertia box can be at most 0\.\d+ m long there \(with 0\.01905 m allowed at each end\), and it is 1\.2 m$/,
  );

  // With the boxes of the meshes, the links that have one are judged too;
  // "only" keeps a caller to the links it has not seen yet.
  const extent = () => ({
    min: /** @type {Vec3} */ ([-0.1, -0.1, -0.1]),
    max: /** @type {Vec3} */ ([0.1, 0.1, 0.1]),
  });
  assert.deepEqual(
    fitFindings(robotOf(links), { extent }).map((f) => f.target.name),
    ["heavy", "beside", "meshed", "askew"],
  );
  /** @type {string[]} */
  const asked = [];
  const meshed = fitFindings(robotOf(links), {
    extent: (name, kind, index) => {
      asked.push(`${name}|${kind}|${index}`);
      return extent();
    },
    only: (l) => l.visuals.some((s) => s.geometry?.type === "mesh"),
  });
  assert.deepEqual(
    meshed.map((f) => f.target.name),
    ["meshed"],
  );
  assert.deepEqual(asked, ["meshed|visual|0"]);
  // The dust of a sine is not a length: "0", not "6.1e-17".
  /** @type {Geometry} */
  const legBox = { type: "box", size: [0.6, 0.1, 0.2] };
  const leg = link({
    shapes: [shape(legBox, [0, 0, -0.3], [0, Math.PI / 2, 0])],
    mass: 10,
    inertia: rotateTensor(
      /** @type {InertiaTensor} */ (primitiveInertia(legBox, 10)),
      [0, Math.PI / 2, 0],
      [0, 0, 0],
    ),
    name: "leg",
  });
  assert.equal(
    fitFindings(robotOf([leg]))[0].message,
    "inertia of link 'leg' is more than a body inside the link's shapes can have: " +
      "along the link's z axis they reach -0.6 to 0 m from the centre of mass, " +
      "so the inertia box can be at most 0.2159 m long there (with 0.006403 m allowed at each end), " +
      "and it is 0.6 m",
  );

  // The links that the findings name: what the view paints red.
  assert.deepEqual([...unfitLinks(found)].sort(), ["askew", "beside", "heavy"]);
  assert.deepEqual(
    [
      ...unfitLinks([
        ...found,
        { id: "inertia-not-pd", target: { kind: "link", name: "other" } },
        { id: "com-outside-shapes", target: { kind: "joint", name: "not a link" } },
      ]),
    ].sort(),
    ["askew", "beside", "heavy"],
  );
  assert.equal(unfitLinks([]).size, 0);

  // The catalogue has both, as warnings of the inertia group.
  assert.deepEqual(Object.keys(FIT_CHECKS), ["com-outside-shapes", "inertia-exceeds-shapes"]);
  for (const id of Object.keys(FIT_CHECKS)) {
    const c =
      /** @type {Record<string, { group: string, severity: string, title: string, why: string }>} */ (
        STUDIO_CHECKS
      )[id];
    assert.ok(c, `${id} is in the catalogue of the studio's checks`);
    assert.equal(c.group, "inertia");
    assert.equal(c.severity, "warning");
    assert.ok(c.title.length > 10 && c.why.length > 100);
  }
});

test("every bundled example and template: what is reported, and that a new robot is clean", async () => {
  /** @type {Record<string, string[]>} */
  const expected = {
    mecanum: [],
    turtlebot3: ["inertia-exceeds-shapes caster_back_link"],
    // The gripper's pole: 50 g with the inertia of a cube of 35 cm. (Its
    // other parts have meshes, and wait for the view to measure them.)
    r2d2: ["inertia-exceeds-shapes gripper_pole"],
    rrbot: [],
  };
  assert.deepEqual(EXAMPLES.map((e) => e.id).sort(), Object.keys(expected).sort());
  for (const e of EXAMPLES) {
    const m = loadModel(await exampleFs(e, read), e.entry);
    const mine = m.findings.filter((f) => f.id in FIT_CHECKS);
    assert.deepEqual(
      mine.map((f) => `${f.id} ${f.target.name}`),
      expected[e.id],
      e.id,
    );
    for (const f of mine) {
      assert.equal(f.severity, "warning");
      assert.ok(f.file.length > 0 && m.files.includes(f.file), `${f.id}: from ${f.file}`);
      assert.ok(f.line > 0);
    }
    // Sorted with the others: no warning after a note.
    const rank = { error: 0, warning: 1, info: 2 };
    for (let k = 1; k < m.findings.length; k++)
      assert.ok(rank[m.findings[k - 1].severity] <= rank[m.findings[k].severity]);
  }
  // TurtleBot3's caster: 5 g with the inertia of a cube of 1.1 m, in a box of 3 cm.
  const burger = EXAMPLES.filter((e) => e.id === "turtlebot3")[0];
  const caster = loadModel(await exampleFs(burger, read), burger.entry).findings.filter(
    (f) => f.id === "inertia-exceeds-shapes",
  )[0];
  assert.equal(
    caster.message,
    "inertia of link 'caster_back_link' is more than a body inside the link's shapes can have: " +
      "along the link's y axis they reach -0.0035 to 0.0055 m from the centre of mass, " +
      "so the inertia box can be at most 0.01652 m long there (with 0.0003716 m allowed at each end), " +
      "and it is 1.095 m",
  );
  // What the builder makes is what a body has.
  for (const t of ["mecanum", "diff", "arm"]) {
    const m = modelFromDoc(generate(t, {}));
    assert.deepEqual(
      m.findings.filter((f) => f.id in FIT_CHECKS),
      [],
      `template ${t}`,
    );
    assert.ok(m.report?.robot);
    assert.deepEqual(fitFindings(m.report.robot), []);
  }
});
