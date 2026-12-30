// Dragging a joint's origin in the 3D view: the geometry of it, without
// three.js or the DOM (src/ui/gizmo.js draws the handles and follows the
// pointer).
//
// A joint's origin (xyz, rpy) places the joint frame in the parent link's
// frame. The move handles point along the parent's axes, so that one handle
// changes one number of xyz; the turn handles are the joint frame's own
// axes, so that a camera is tilted about its own axis wherever it points.
// What a drag writes lands on a step (1 mm and 1 degree, or 1 cm and 15
// degrees): a number someone would have typed.

import {
  add,
  axisAngle,
  column,
  compose,
  cross,
  dot,
  fromXyzRpy,
  invert,
  matrixToRpy,
  mul3,
  norm,
  normalize,
  rpyToMatrix,
  scale,
  sub,
} from "../../../vendor/urdf-inspector/src/core/math.js";

/** @typedef {import("../../../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../../../vendor/urdf-inspector/src/core/math.js").Transform} Transform */
/** @typedef {import("./document.js").Origin} Origin */
/** @typedef {{ origin: Vec3, dir: Vec3 }} Ray a pointer's line of sight; dir of any length */
/** @typedef {0 | 1 | 2} AxisIndex x, y or z */

export const AXIS_NAMES = Object.freeze(["x", "y", "z"]);

/** The steps a drag lands on: metres to move, radians to turn. */
export const STEPS = Object.freeze({
  move: Object.freeze({ fine: 0.001, coarse: 0.01 }),
  rotate: Object.freeze({ fine: Math.PI / 180, coarse: Math.PI / 12 }),
});

/**
 * A handle seen at less than this angle to the line of sight (sine) is not
 * dragged: the pointer then says almost nothing about where along it, or
 * how far around it, the drag is.
 */
export const MIN_SINE = 0.05;

/** A number without the noise of arithmetic: 6 decimals, and no negative zero. */
const clean = (/** @type {number} */ v) => Number(v.toFixed(6)) + 0;

/**
 * The multiple of a step nearest to a value.
 * @param {number} v
 * @param {number} step
 */
export const nearestStep = (v, step) => Math.round(v / step) * step + 0;

/**
 * The same, as it is written: to 6 decimals.
 * @param {number} v
 * @param {number} step
 */
export const onStep = (v, step) => clean(nearestStep(v, step));

/**
 * An angle brought into (-pi, pi].
 * @param {number} a
 */
export function wrapAngle(a) {
  const w = a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  return w <= -Math.PI ? w + 2 * Math.PI : w;
}

/**
 * Where the handles are, in the root frame: at the joint frame, the move
 * handles along the parent link's axes and the turn handles along the
 * joint frame's own.
 * @param {Transform} parentWorld pose of the parent link
 * @param {Origin} origin of the joint
 * @returns {{ position: Vec3, move: [Vec3, Vec3, Vec3], rotate: [Vec3, Vec3, Vec3] }}
 */
export function handleFrame(parentWorld, origin) {
  const frame = compose(parentWorld, fromXyzRpy(origin.xyz, origin.rpy));
  return {
    position: frame.p,
    move: [column(parentWorld.R, 0), column(parentWorld.R, 1), column(parentWorld.R, 2)],
    rotate: [column(frame.R, 0), column(frame.R, 1), column(frame.R, 2)],
  };
}

/**
 * Where along a line the pointer is: s of the point p + s u of the line that
 * is nearest to the ray. null when the line is seen end-on, and when the
 * line of sight comes nearest to it behind the eye: the pointer is then past
 * the point where the line vanishes on the screen, and follows nothing.
 * @param {Ray} ray
 * @param {Vec3} p a point of the line
 * @param {Vec3} u its direction (unit)
 * @returns {number | null}
 */
export function alongAxis(ray, p, u) {
  const d = ray.dir;
  const w = sub(p, ray.origin);
  const a = dot(u, u);
  const b = dot(u, d);
  const c = dot(d, d);
  const den = a * c - b * b; // a c sin^2 of the angle between them
  if (!(den > MIN_SINE * MIN_SINE * a * c)) return null;
  const uw = dot(u, w);
  const dw = dot(d, w);
  if (!(a * dw - b * uw > 0)) return null; // how far along the line of sight, times den
  return (b * dw - c * uw) / den;
}

/**
 * Two unit vectors that span the plane with normal n, the same two for the
 * same n: e1 x e2 = n.
 * @param {Vec3} n unit
 * @returns {[Vec3, Vec3]}
 */
export function planeBasis(n) {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  // The axis of the frame that n is furthest from.
  /** @type {Vec3} */
  const far = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const e1 = normalize(cross(far, n));
  return [e1, cross(n, e1)];
}

/**
 * How far around an axis the pointer is: the angle, from the first vector of
 * planeBasis(n) towards the second, of the point where the ray meets the
 * plane through c with normal n. null when the plane is seen edge-on, lies
 * behind the ray, or the pointer is on the axis itself.
 * @param {Ray} ray
 * @param {Vec3} c a point of the axis
 * @param {Vec3} n its direction (unit)
 * @returns {number | null}
 */
export function aroundAxis(ray, c, n) {
  const dn = dot(ray.dir, n);
  if (!(Math.abs(dn) > MIN_SINE * norm(ray.dir))) return null;
  const t = dot(sub(c, ray.origin), n) / dn;
  if (!(t > 0)) return null;
  const v = sub(add(ray.origin, scale(ray.dir, t)), c);
  if (!(norm(v) > 1e-9 * (1 + norm(c)))) return null;
  const [e1, e2] = planeBasis(n);
  return Math.atan2(dot(v, e2), dot(v, e1));
}

/**
 * The origin moved along one axis of the parent's frame, onto a step. Less
 * than half a step is no move: a handle that is pressed and let go changes
 * nothing, whatever the number was.
 * @param {Origin} origin
 * @param {AxisIndex} k
 * @param {number} delta metres along the axis
 * @param {number} step
 * @returns {Origin}
 */
export function moved(origin, k, delta, step) {
  /** @type {Vec3} */
  const xyz = [origin.xyz[0], origin.xyz[1], origin.xyz[2]];
  if (nearestStep(delta, step) !== 0) xyz[k] = onStep(origin.xyz[k] + delta, step);
  return { xyz, rpy: [origin.rpy[0], origin.rpy[1], origin.rpy[2]] };
}

/**
 * The origin turned about one of the joint frame's own axes by a multiple
 * of the step. Of roll, pitch and yaw, what the turn leaves as it was stays
 * the number it was (a turn about the frame's x changes the roll alone).
 * @param {Origin} origin
 * @param {AxisIndex} k
 * @param {number} angle rad, by the right-hand rule
 * @param {number} step
 * @returns {Origin}
 */
export function turned(origin, k, angle, step) {
  /** @type {Vec3} */
  const xyz = [origin.xyz[0], origin.xyz[1], origin.xyz[2]];
  /** @type {Vec3} */
  const rpy = [origin.rpy[0], origin.rpy[1], origin.rpy[2]];
  const a = nearestStep(angle, step);
  if (a === 0) return { xyz, rpy };
  /** @type {Vec3} */
  const e = [0, 0, 0];
  e[k] = 1;
  const next = matrixToRpy(mul3(rpyToMatrix(origin.rpy), axisAngle(e, a)));
  for (let i = 0; i < 3; i++)
    if (Math.abs(wrapAngle(next[i] - origin.rpy[i])) > 1e-9) rpy[i] = clean(next[i]);
  return { xyz, rpy };
}

/**
 * What a change of the joint's origin does to everything below the joint,
 * in the root frame: new pose = delta x old pose, for every link of the
 * subtree and whatever the positions of the joints.
 * @param {Transform} parentWorld pose of the parent link
 * @param {Origin} origin before
 * @param {Origin} next after
 * @returns {Transform}
 */
export function subtreeDelta(parentWorld, origin, next) {
  const before = compose(parentWorld, fromXyzRpy(origin.xyz, origin.rpy));
  const after = compose(parentWorld, fromXyzRpy(next.xyz, next.rpy));
  return compose(after, invert(before));
}

/**
 * Metres that one pixel covers at a distance from a perspective camera.
 * @param {number} distance m
 * @param {number} fovDeg vertical field of view
 * @param {number} heightPx of the viewport
 */
export const metresPerPixel = (distance, fovDeg, heightPx) =>
  (2 * distance * Math.tan((fovDeg * Math.PI) / 360)) / Math.max(1, heightPx);

/**
 * What a drag has done so far, in words: "x 0.125 m (+0.025)" for a move,
 * "about y +15 deg: rpy 0 0.261799 0" for a turn.
 * @param {"move" | "rotate"} mode
 * @param {AxisIndex} k
 * @param {Origin} origin before
 * @param {Origin} next now
 * @param {number} [angle] rad turned (rotate): the multiple of the step
 */
export function dragLabel(mode, k, origin, next, angle = 0) {
  const n = (/** @type {number} */ v) => String(clean(v));
  if (mode === "move") {
    const d = clean(next.xyz[k] - origin.xyz[k]);
    return `${AXIS_NAMES[k]} ${n(next.xyz[k])} m (${d >= 0 ? "+" : ""}${n(d)})`;
  }
  const deg = clean((angle * 180) / Math.PI);
  return `about ${AXIS_NAMES[k]} ${deg >= 0 ? "+" : ""}${n(deg)} deg: rpy ${next.rpy.map(n).join(" ")}`;
}
