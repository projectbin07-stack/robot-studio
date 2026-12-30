// A link's inertial held against its shapes: what a body inside the visual
// and collision shapes of a link can have, and what it cannot.
//
// If the mass of a link lies inside its shapes, then
//  - its centre of mass is inside their convex hull, and
//  - along any direction e the variance of the mass is at most
//    (hi - mu) (mu - lo), where the shapes reach from lo to hi along e and
//    mu is the centre of mass along e (the inequality of Bhatia and Davis:
//    the most is all of the mass at the two ends, balanced about mu).
// Twelve times that variance is the square of the inertia box's side along
// e (inertiabox.js), so in the box's terms: no side is longer than
// sqrt(12 (hi - mu) (mu - lo)). That is 1.73 times the shapes' reach when
// the centre of mass is in their middle, less when it is off the middle,
// and nothing when it is at their end.
//
// Both are held against a fixed set of directions. A direction that fails
// is a proof that no body inside the shapes has this inertial. Directions
// that pass prove nothing, so there is no "fits": a report, or silence.
// The numbers of a file are written with some digits and no more, so both
// leave room (REACH_MARGIN, SPREAD_MARGIN): what is reported is wrong by
// more than rounding.
// A mesh counts as its bounding box, which contains it, so a report stays a
// proof; a link with a mesh whose box is not known is passed over.

import {
  column,
  dot,
  fromXyzRpy,
  mulVec,
  normalize,
  sub,
  transpose3,
} from "../../vendor/urdf-inspector/src/core/math.js";
import { inertiaBox } from "./inertiabox.js";

/** @typedef {import("../../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../../vendor/urdf-inspector/src/core/math.js").Mat3} Mat3 */
/** @typedef {import("../../vendor/urdf-inspector/src/core/urdf.js").Link} Link */
/** @typedef {import("../../vendor/urdf-inspector/src/core/urdf.js").Robot} Robot */
/** @typedef {import("../../vendor/urdf-inspector/src/core/urdf.js").Shape} Shape */
/** @typedef {import("../../vendor/urdf-inspector/src/core/findings.js").Finding} Finding */

/**
 * A mesh's bounding box in the frame of its shape, as it is drawn (the
 * scale of the URDF applied).
 * @typedef {{ min: Vec3, max: Vec3 }} Extent
 */

/**
 * Room for moments that were written with few digits: a side of the box is
 * too long only when its square exceeds the most by more than this part of
 * the square of the box's longest side. Moments and a mass of three
 * significant digits move a side's square by less than a fiftieth of that.
 * The price: a box that is thick where its link is thin is passed over
 * until it is thicker by a fifth of its longest side or so.
 */
export const SPREAD_MARGIN = 0.05;

/**
 * Room for positions that were written with few digits, and for a centre
 * of mass that was put on the surface of its part: the shapes count as
 * larger at both ends, along every direction, by this part of the link's
 * size. That size is the diagonal of the box around the shapes and the
 * link's origin (the box along the link's axes). The origin is in it
 * because a number that is written with three digits is wrong by a part of
 * itself: a small part far from its link's origin is placed no better than
 * to a part of that distance. And what is small against that distance does
 * little to how the link moves about its joint.
 */
export const REACH_MARGIN = 0.01;

/** The findings of this module, for the catalogue of checks. */
export const FIT_CHECKS = {
  "com-outside-shapes": {
    group: "inertia",
    severity: "warning",
    title: "Centre of mass outside the link's shapes",
    why: "A body inside the link's visual and collision shapes has its centre of mass inside them (inside their convex hull; a mesh counts as its bounding box). An inertial origin that is outside by more than a hundredth of the link's size usually has a wrong sign, the frame of another link or the units of another file, or the mass is not where the shapes are. The simulated link then swings about a point where it has no material.",
  },
  "inertia-exceeds-shapes": {
    group: "inertia",
    severity: "warning",
    title: "Inertia larger than the link's shapes allow",
    why: "Along any direction a body's mass is spread no further than the body reaches: its inertia box (the solid box with the same mass and moments) is at most 1.73 times as long as the shapes, and less the nearer the centre of mass is to their end. A longer box means moments too large for the mass (grams for kilograms, millimetres for metres, placeholder values) or a centre of mass in the wrong place. The simulated link then turns more sluggishly than the part could. Room is left for rounded numbers: a hundredth of the link's size at each end, and a twentieth of the moments.",
  },
};

/**
 * The links whose inertial, by these findings, no body inside their shapes has.
 * @param {{ id: string, target: { kind: string, name: string } }[]} findings
 * @returns {Set<string>}
 */
export const unfitLinks = (findings) =>
  new Set(
    findings
      .filter((f) => f.id in FIT_CHECKS && f.target.kind === "link")
      .map((f) => f.target.name),
  );

/**
 * @typedef {object} Reach
 * @property {Vec3} axis unit direction in the link frame
 * @property {number} lo where the shapes begin along the axis, metres from the link's origin
 * @property {number} hi where they end
 * @property {number} com the centre of mass along the axis
 */

/**
 * @typedef {object} InertiaFit
 * @property {(Reach & { by: number }) | null} outside the centre of mass is `by` metres outside the shapes along the axis
 * @property {(Reach & { side: number, most: number, margin: number }) | null} spread along the axis the
 *   inertia box is `side` long, and no body inside the shapes gives more than `most` when they are
 *   taken `margin` metres longer at both ends; null when the centre of mass is outside
 */

/** @type {Vec3[]} */
const AXES = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Directions tried besides the axes of the link, the shapes and the box: half a sphere, evenly. */
const SPHERE = (() => {
  /** @type {Vec3[]} */
  const out = [];
  const n = 48;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = (i + 0.5) / n; // the upper half: e and -e are one direction
    const r = Math.sqrt(1 - z * z);
    out.push([r * Math.cos(i * golden), r * Math.sin(i * golden), z]);
  }
  return out;
})();

/**
 * A shape ready to be measured: its frame and its half sizes.
 * @typedef {object} Solid
 * @property {Mat3} Rt the link frame's directions in the shape's frame
 * @property {Vec3} p the shape's origin in the link frame
 * @property {"box" | "sphere" | "cylinder"} type
 * @property {Vec3} half half sides of a box; [radius, radius, half length] of a cylinder; the radius of a sphere, three times
 * @property {Vec3} mid the centre in the shape's frame (not the origin for a mesh)
 */

/**
 * @param {Shape} shape
 * @param {Extent | null | undefined} extent of the mesh, when it is one
 * @returns {Solid | null} null for a shape of no known size
 */
function solid(shape, extent) {
  const g = shape.geometry;
  if (!g) return null;
  const t = fromXyzRpy(shape.origin.xyz, shape.origin.rpy);
  /** @type {Vec3} */
  let half;
  /** @type {Vec3} */
  let mid = [0, 0, 0];
  /** @type {Solid["type"]} */
  let type = "box";
  if (g.type === "box") half = [g.size[0] / 2, g.size[1] / 2, g.size[2] / 2];
  else if (g.type === "sphere") {
    type = "sphere";
    half = [g.radius, g.radius, g.radius];
  } else if (g.type === "cylinder") {
    type = "cylinder";
    half = [g.radius, g.radius, g.length / 2];
  } else if (g.type === "mesh" && extent) {
    const { min, max } = extent;
    half = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
    mid = [(max[0] + min[0]) / 2, (max[1] + min[1]) / 2, (max[2] + min[2]) / 2];
    // A sheet has no thickness; a mesh is still of known size.
    if (!half.every((v) => v >= 0)) return null;
  } else return null;
  const finite = [...half, ...mid, ...t.p, ...t.R].every(Number.isFinite);
  // A box, sphere or cylinder without a size is an error of its own.
  if (!finite || (g.type !== "mesh" && !half.every((v) => v > 0))) return null;
  return { Rt: transpose3(t.R), p: t.p, type, half, mid };
}

/**
 * How far a solid reaches along the unit direction e of the link frame.
 * @param {Solid} s
 * @param {Vec3} e
 * @returns {[number, number]}
 */
function span(s, e) {
  const d = mulVec(s.Rt, e);
  const c = dot(s.p, e) + dot(s.mid, d);
  const h =
    s.type === "sphere"
      ? s.half[0]
      : s.type === "cylinder"
        ? Math.abs(d[2]) * s.half[2] + s.half[0] * Math.hypot(d[0], d[1])
        : Math.abs(d[0]) * s.half[0] + Math.abs(d[1]) * s.half[1] + Math.abs(d[2]) * s.half[2];
  return [c - h, c + h];
}

/**
 * How far one shape reaches along a direction of the link frame.
 * @param {Shape} shape
 * @param {Vec3} e unit direction
 * @param {Extent | null} [extent] of the mesh, when it is one
 * @returns {[number, number] | null} [lo, hi] in metres from the link's origin; null for a shape of no known size
 */
export function shapeReach(shape, e, extent) {
  const s = solid(shape, extent);
  return s ? span(s, e) : null;
}

/** The same direction with its largest part positive: e and -e are one. @param {Vec3} e @returns {Vec3} */
function upright(e) {
  const k = [0, 1, 2].reduce((a, b) => (Math.abs(e[b]) > Math.abs(e[a]) ? b : a), 0);
  return e[k] < 0 ? [-e[0] + 0, -e[1] + 0, -e[2] + 0] : e;
}

/**
 * A link's inertial against its shapes, or null when nothing can be said:
 * no inertial with a mass, no shapes, or a shape of no known size.
 * @param {Link} link
 * @param {(kind: "visual" | "collision", index: number) => Extent | null | undefined} [extent] of the link's meshes
 * @returns {InertiaFit | null}
 */
export function inertiaFit(link, extent) {
  const i = link.inertial;
  if (!i || i.mass === null || !(i.mass > 0) || !Number.isFinite(i.mass)) return null;
  /** @type {Solid[]} */
  const solids = [];
  for (const kind of /** @type {const} */ (["visual", "collision"])) {
    const list = kind === "visual" ? link.visuals : link.collisions;
    for (let k = 0; k < list.length; k++) {
      const s = solid(list[k], list[k].geometry?.type === "mesh" ? extent?.(kind, k) : null);
      if (!s) return null;
      solids.push(s);
    }
  }
  if (solids.length === 0) return null;
  const frame = fromXyzRpy(i.origin.xyz, i.origin.rpy);
  if (![...frame.p, ...frame.R].every(Number.isFinite)) return null;
  const box = inertiaBox(i.mass, i.inertia);

  // The directions, in three sets: the axes of the link; the axes of the
  // shapes and of the inertia box, and the line from the middle of the
  // shapes to the centre of mass (where it is outside, it is most outside
  // about there); half a sphere of others. Any direction that fails is a
  // proof, so the report is taken from the plainest set that has one.
  /** @type {Vec3[]} */
  const own = [];
  for (const s of solids) for (const k of [0, 1, 2]) own.push(upright(column(transpose3(s.Rt), k)));
  if (box)
    for (const k of [0, 1, 2]) own.push(upright(normalize(mulVec(frame.R, column(box.R, k)))));
  /** @param {Vec3} e @returns {Reach} */
  const reach = (e) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of solids) {
      const r = span(s, e);
      lo = Math.min(lo, r[0]);
      hi = Math.max(hi, r[1]);
    }
    return { axis: e, lo, hi, com: dot(frame.p, e) };
  };
  const plain = AXES.map(reach);
  const away = sub(frame.p, /** @type {Vec3} */ (plain.map((r) => (r.lo + r.hi) / 2)));
  if (Math.hypot(...away) > 1e-12) own.push(upright(normalize(away)));
  const sets = [plain, own.map(reach), SPHERE.map(reach)];
  const margin =
    REACH_MARGIN * Math.hypot(...plain.map((r) => Math.max(r.hi, 0) - Math.min(r.lo, 0)));

  /** @type {InertiaFit["outside"]} */
  let outside = null;
  /** @type {InertiaFit["spread"]} */
  let spread = null;
  const longest2 = box ? box.size[0] ** 2 : 0;
  for (const set of sets) {
    /** @type {InertiaFit["outside"]} */
    let out = null;
    /** @type {InertiaFit["spread"]} */
    let wide = null;
    let worst = 1;
    for (const r of set) {
      const by = Math.max(r.lo - r.com, r.com - r.hi);
      if (by > margin) {
        // No body inside the shapes has this centre of mass, whatever its spread.
        // Of two directions that say much the same, the first stays.
        if (!out || by > out.by * 1.02) out = { ...r, by };
        continue;
      }
      if (!box) continue;
      const d = mulVec(transpose3(frame.R), r.axis);
      let side2 = 0;
      for (const k of [0, 1, 2]) side2 += (box.size[k] * dot(column(box.R, k), d)) ** 2;
      const most2 = 12 * (r.hi + margin - r.com) * (r.com - r.lo + margin);
      const over = side2 / (most2 + SPREAD_MARGIN * longest2);
      if (over > 1 && (!wide || over > worst * 1.02)) {
        worst = over;
        wide = { ...r, side: Math.sqrt(side2), most: Math.sqrt(most2), margin };
      }
    }
    outside ??= out;
    spread ??= wide;
  }
  // A centre of mass outside the shapes leaves nothing to hold the spread
  // against: one report says it.
  return { outside, spread: outside ? null : spread };
}

/**
 * Which links can be held against their shapes, and which could be if the
 * size of their meshes were known: what a caller that cannot measure
 * meshes has not looked at.
 * @param {Robot} robot
 * @returns {{ judged: string[], unmeasured: string[] }} names of links
 */
export function fitCoverage(robot) {
  /** @type {Extent} */
  const some = { min: [0, 0, 0], max: [0, 0, 0] };
  const judged = [];
  const unmeasured = [];
  for (const link of robot.links) {
    if (inertiaFit(link)) judged.push(link.name);
    else if (inertiaFit(link, () => some)) unmeasured.push(link.name);
  }
  return { judged, unmeasured };
}

/** A length for a message: four digits, and nothing for the dust of a sine. @param {number} v */
const len = (v) => String(Number((Math.abs(v) < 1e-9 ? 0 : v).toPrecision(4)));

/** A direction of the link frame in words. @param {Vec3} e */
function along(e) {
  const k = e.findIndex((v) => Math.abs(v) > 1 - 1e-9);
  if (k >= 0) return `the link's ${"xyz"[k]} axis`;
  return `(${e.map((v) => String(Number(v.toFixed(3)) + 0)).join(", ")}) of the link frame`;
}

/**
 * The findings for a robot: a centre of mass outside the link's shapes
 * (com-outside-shapes) and an inertia larger than they allow
 * (inertia-exceeds-shapes).
 * @param {Robot} robot
 * @param {object} [opts]
 * @param {(link: string, kind: "visual" | "collision", index: number) => Extent | null | undefined} [opts.extent]
 *   the bounding boxes of meshes; without it links with meshes are passed over
 * @param {(link: Link) => boolean} [opts.only] the links to look at (all)
 * @returns {Finding[]}
 */
export function fitFindings(robot, opts = {}) {
  /** @type {Finding[]} */
  const out = [];
  for (const link of robot.links) {
    if (opts.only && !opts.only(link)) continue;
    const fit = inertiaFit(link, (kind, index) => opts.extent?.(link.name, kind, index));
    if (!fit || !link.inertial) continue;
    const target = /** @type {const} */ ({ kind: "link", name: link.name });
    const o = fit.outside;
    if (o)
      out.push({
        id: "com-outside-shapes",
        severity: "warning",
        message:
          `centre of mass of link '${link.name}' is ${len(o.by)} m outside the link's shapes: ` +
          `along ${along(o.axis)} they reach ${len(o.lo)} to ${len(o.hi)} m and it is at ${len(o.com)} m`,
        path: link.inertial.path,
        target,
        line: link.line,
        data: { axis: o.axis, lo: o.lo, hi: o.hi, com: o.com, by: o.by },
      });
    const s = fit.spread;
    if (s)
      out.push({
        id: "inertia-exceeds-shapes",
        severity: "warning",
        message:
          `inertia of link '${link.name}' is more than a body inside the link's shapes can have: ` +
          `along ${along(s.axis)} they reach ${len(s.lo - s.com)} to ${len(s.hi - s.com)} m from the centre of mass, ` +
          `so the inertia box can be at most ${len(s.most)} m long there (with ${len(s.margin)} m allowed at each end), ` +
          `and it is ${len(s.side)} m`,
        path: `${link.inertial.path}/inertia`,
        target,
        line: link.line,
        data: {
          axis: s.axis,
          lo: s.lo,
          hi: s.hi,
          com: s.com,
          side: s.side,
          most: s.most,
          margin: s.margin,
        },
      });
  }
  return out;
}
