// The box that a link's <inertial> stands for: the solid box of uniform
// density that has the same mass and the same moments about its centre.
// Gazebo's inertia view draws it. It makes a tensor that is wrong
// visible at a glance: a box far larger than the link, a plate where a
// wheel should be, a box that leans where the link does not.
//
// For principal moments I1 <= I2 <= I3 about axes e1, e2, e3 and mass m,
// the sides along those axes are
//   a^2 = 6 (I2 + I3 - I1) / m,  b^2 = 6 (I1 + I3 - I2) / m,  c^2 = 6 (I1 + I2 - I3) / m
// (from Ixx = m (b^2 + c^2) / 12 and its two companions): the longest side
// is along the axis of the smallest moment. No box, and no body, has
// moments of which one exceeds the sum of the other two.

import { cross, dot, symEigen } from "../../vendor/urdf-inspector/src/core/math.js";
import { inertiaValidity, tensorToMatrix } from "../../vendor/urdf-inspector/src/core/inertia.js";

/** @typedef {import("../../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../../vendor/urdf-inspector/src/core/math.js").Mat3} Mat3 */
/** @typedef {import("../../vendor/urdf-inspector/src/core/urdf.js").InertiaTensor} InertiaTensor */
/** @typedef {import("../../vendor/urdf-inspector/src/core/urdf.js").Robot} Robot */

/**
 * @typedef {object} InertiaBox
 * @property {Vec3} size sides in metres along the principal axes, the longest first
 * @property {Mat3} R the principal axes as columns in the frame of the tensor: a rotation
 * @property {Vec3} principal the principal moments in kg m^2, ascending: principal[k] is about column k of R
 */

/**
 * The box of uniform density with this mass and this inertia about its
 * centre, or null where there is none: no mass, a tensor that is not
 * positive definite, or one whose principal moments break the triangle
 * inequality (the checks say which).
 * @param {number | null} mass kg
 * @param {InertiaTensor | null} tensor about the centre of mass
 * @returns {InertiaBox | null}
 */
export function inertiaBox(mass, tensor) {
  if (mass === null || tensor === null || !(mass > 0) || !Number.isFinite(mass)) return null;
  if (!Object.values(tensor).every(Number.isFinite)) return null;
  const valid = inertiaValidity(tensor);
  if (!valid.positiveDefinite || !valid.triangle) return null;
  const { values, vectors } = symEigen(tensorToMatrix(tensor));
  const [i1, i2, i3] = values;
  /** @type {Vec3} */
  const size = [
    Math.sqrt((6 * Math.max(0, i2 + i3 - i1)) / mass),
    Math.sqrt((6 * Math.max(0, i1 + i3 - i2)) / mass),
    // At equality (a plate, or moments written with few digits) the box is flat.
    Math.sqrt((6 * Math.max(0, i1 + i2 - i3)) / mass),
  ];
  if (!size.every(Number.isFinite)) return null; // a mass too near to nothing for a length
  const [e1, e2] = vectors;
  // A right-handed frame: the third axis is the first two's.
  const e3 = dot(cross(e1, e2), vectors[2]) < 0 ? scale3(vectors[2], -1) : vectors[2];
  return {
    size,
    R: [e1[0], e2[0], e3[0], e1[1], e2[1], e3[1], e1[2], e2[2], e3[2]],
    principal: values,
  };
}

/** @param {Vec3} v @param {number} s @returns {Vec3} */
const scale3 = (v, s) => [v[0] * s, v[1] * s, v[2] * s];

/**
 * The box in words, for a panel: "0.3 × 0.2 × 0.06 m", or why there is none.
 * @param {number | null} mass
 * @param {InertiaTensor | null} tensor
 */
export function inertiaBoxText(mass, tensor) {
  if (tensor === null) return "none: no inertia given";
  if (mass === null || !(mass > 0)) return "none: no mass";
  const box = inertiaBox(mass, tensor);
  if (!box) return "none: no body has this inertia";
  return `${box.size.map((v) => String(Number(v.toPrecision(4)))).join(" × ")} m`;
}
