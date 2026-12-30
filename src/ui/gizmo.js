// The builder's handles in the 3D view: arrows that move the selected
// joint's origin along its parent's axes, or rings that turn it about its
// own. The geometry of a drag is in src/core/builder/gizmo.js; this file
// draws the handles, follows the pointer and shows the links below the
// joint where they would be. The document changes once, when the pointer
// is let go: one drag is one edit, and Escape drops it.
//
// The handles keep their size on the screen and are drawn over the robot.
// They take a press before the camera's controls and the click selection
// see it, and nothing else of the view changes.

import * as THREE from "three";
import {
  AXIS_NAMES,
  STEPS,
  alongAxis,
  aroundAxis,
  dragLabel,
  handleFrame,
  metresPerPixel,
  moved,
  nearestStep,
  subtreeDelta,
  turned,
  wrapAngle,
} from "../core/builder/gizmo.js";
import { matrix4 } from "../core/scene.js";

/** @typedef {import("../../vendor/urdf-inspector/src/core/math.js").Vec3} Vec3 */
/** @typedef {import("../../vendor/urdf-inspector/src/core/math.js").Transform} Transform */
/** @typedef {import("../core/builder/document.js").Origin} Origin */
/** @typedef {import("../core/builder/gizmo.js").AxisIndex} AxisIndex */
/** @typedef {import("./view3d.js").RobotView} RobotView */
/** @typedef {"off" | "move" | "rotate"} GizmoMode */

/**
 * @typedef {object} GizmoTarget
 * @property {string} joint the joint whose origin the handles change
 * @property {Transform} parentWorld pose of its parent link in the root frame
 * @property {Origin} origin
 * @property {string[]} links the child link and every link below it
 */

/**
 * @typedef {object} GizmoHost
 * @property {() => boolean} enabled whether handles may be shown now (not while a simulation or a robot is shown)
 * @property {(text: string | null, origin: Origin | null) => void} onDrag what a drag has done so far and where it has the origin; null when it ends
 * @property {(joint: string, origin: Origin) => boolean} onCommit apply the edit; false when it was refused
 * @property {(text: string) => void} onRefuse a handle that cannot be dragged from here
 */

/**
 * @typedef {object} Drag
 * @property {number} pointer
 * @property {"move" | "rotate"} mode
 * @property {AxisIndex} k
 * @property {Origin} origin of the document
 * @property {Origin} next where the drag has it
 * @property {Vec3} point the joint frame's place when the drag began, root frame
 * @property {Vec3} axis of the handle, root frame
 * @property {number} start where along, or around, the axis the press was
 * @property {number} last the angle at the last pointer event (rotate)
 * @property {number} total the angle turned so far (rotate)
 * @property {Map<THREE.Object3D, THREE.Matrix4>} matrices what is below the joint, where the document has it
 */

/** x red, y green, z blue, as the frames are drawn. */
const COLORS = [0xe5484d, 0x2f9e63, 0x3b82f6];
const HOVER = 0xffb020;
/** Length of a handle on the screen, CSS pixels. */
const SIZE_PX = 86;
/** Radius of a ring, in handle lengths. */
const RING = 0.78;

const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

/** @param {number} color */
const paint = (color) =>
  new THREE.MeshBasicMaterial({
    color,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
    toneMapped: false,
  });

/** @param {GizmoTarget} t */
const numbers = (t) => [...t.origin.xyz, ...t.origin.rpy, ...t.parentWorld.R, ...t.parentWorld.p];

/**
 * Whether two targets are the same joint in the same place with the same links below it.
 * @param {GizmoTarget} a
 * @param {GizmoTarget} b
 */
function sameTarget(a, b) {
  if (a.joint !== b.joint || a.links.length !== b.links.length) return false;
  if (!a.links.every((l, i) => l === b.links[i])) return false;
  const nb = numbers(b);
  return numbers(a).every((v, i) => v === nb[i]);
}

export class OriginGizmo {
  /**
   * @param {RobotView} view
   * @param {GizmoHost} host
   */
  constructor(view, host) {
    this.view = view;
    this.host = host;
    /** @type {GizmoMode} */
    this.mode = "move";
    /** @type {GizmoTarget | null} */
    this.target = null;
    /** The handle under the pointer. @type {AxisIndex | null} */
    this.hover = null;
    /** A drag in progress. @type {Drag | null} */
    this.drag = null;
    /**
     * The pointer of a drag that ended before it was let go (Escape): what it
     * does until then is nobody's, so that its release selects nothing.
     * @type {number | null}
     */
    this.held = null;
    this.raycaster = new THREE.Raycaster();

    this.group = new THREE.Group();
    this.group.visible = false;
    this.group.renderOrder = 20;
    /** @type {THREE.Group[]} */
    this.arrows = [];
    /** @type {THREE.Group[]} */
    this.rings = [];
    /** Thick, unseen shapes that a press is tested against. @type {THREE.Mesh[]} */
    this.pickArrows = [];
    /** @type {THREE.Mesh[]} */
    this.pickRings = [];
    /** Thicker ones for a finger, which covers what it points at. @type {THREE.Mesh[]} */
    this.touchArrows = [];
    /** @type {THREE.Mesh[]} */
    this.touchRings = [];
    /** One material an axis, for its arrow and its ring. @type {THREE.MeshBasicMaterial[]} */
    this.paints = COLORS.map((c) => paint(c));
    const unseen = new THREE.MeshBasicMaterial({ visible: false });
    for (const k of [0, 1, 2]) {
      const mat = this.paints[k];
      // An arrow along +y of its group: a shaft that leaves the middle free, and a tip.
      const arrow = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.66, 12), mat);
      shaft.position.y = 0.47;
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.2, 16), mat);
      tip.position.y = 0.9;
      const pickA = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.9, 8), unseen);
      pickA.position.y = 0.57;
      const touchA = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.8, 8), unseen);
      touchA.position.y = 0.7;
      arrow.add(shaft, tip, pickA, touchA);
      // A ring about +z of its group.
      const ring = new THREE.Group();
      const band = new THREE.Mesh(new THREE.TorusGeometry(RING, 0.013, 8, 72), mat);
      const pickR = new THREE.Mesh(new THREE.TorusGeometry(RING, 0.075, 6, 48), unseen);
      const touchR = new THREE.Mesh(new THREE.TorusGeometry(RING, 0.17, 6, 48), unseen);
      ring.add(band, pickR, touchR);
      for (const o of [pickA, touchA, pickR, touchR]) o.userData.axis = k;
      // Drawn after everything else that is see-through, the joint markers included.
      for (const o of [arrow, ring, shaft, tip, band]) o.renderOrder = 20;
      this.arrows.push(arrow);
      this.rings.push(ring);
      this.pickArrows.push(pickA);
      this.pickRings.push(pickR);
      this.touchArrows.push(touchA);
      this.touchRings.push(touchR);
      this.group.add(arrow, ring);
    }
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), paint(0x8f98a3));
    dot.renderOrder = 21;
    this.group.add(dot);
    view.overlay.add(this.group);
    view.beforeRender.push(() => this.layout());

    // On the element around the canvas, before the canvas's own listeners
    // (the camera's controls, the click selection) are reached.
    const el = view.host;
    const opts = { capture: true };
    el.addEventListener("pointerdown", (e) => this.onDown(e), opts);
    el.addEventListener("pointermove", (e) => this.onMove(e), opts);
    el.addEventListener("pointerup", (e) => this.onUp(e, true), opts);
    el.addEventListener("pointercancel", (e) => this.onUp(e, false), opts);
    // A drag whose pointer went elsewhere without a release (another window took it).
    el.addEventListener(
      "lostpointercapture",
      (e) => {
        if (this.drag && e.pointerId === this.drag.pointer) this.finish(false);
      },
      opts,
    );
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.drag) {
        e.preventDefault();
        this.finish(false);
      }
    });
  }

  /** @param {GizmoMode} mode */
  setMode(mode) {
    if (this.drag) this.finish(false);
    this.mode = mode;
    this.hover = null;
    this.repaint();
    this.view.render();
  }

  /**
   * The joint the handles belong to, or null for none. A drag goes on when
   * it is the same joint in the same place, and is dropped otherwise.
   * @param {GizmoTarget | null} target
   * @param {boolean} [posed] the view has just put its links where the document has them
   * @param {boolean} [render] false when the caller draws the view next
   */
  setTarget(target, posed = false, render = true) {
    const d = this.drag;
    if (d && target && this.target && sameTarget(target, this.target)) {
      this.target = target;
      if (posed) {
        // Drawn again from the same document (meshes arrived, another joint was posed):
        // what is below the joint goes back to where the drag has it.
        d.matrices = this.capture(target);
        this.preview();
      }
    } else {
      // Where the view has not put the links back itself, the drag does.
      if (d) this.finish(false, !posed);
      this.target = target;
      if (this.hover !== null) {
        this.hover = null;
        this.repaint();
      }
    }
    if (render) this.view.render();
  }

  /** Whether handles are shown and can be dragged. */
  get active() {
    return this.mode !== "off" && this.target !== null && this.host.enabled();
  }

  /** The origin the handles show: of the drag, or of the document. */
  get shown() {
    return this.drag ? this.drag.next : /** @type {GizmoTarget} */ (this.target).origin;
  }

  /** Place, turn and size the handles. Runs before every frame of the view. */
  layout() {
    const on = this.active;
    this.group.visible = on;
    // Not "gizmo": the buttons that choose the handles are [data-gizmo].
    const data = document.body.dataset;
    if (!on) {
      if (data.handles !== undefined) delete data.handles;
      return;
    }
    const t = /** @type {GizmoTarget} */ (this.target);
    const h = handleFrame(t.parentWorld, this.shown);
    // The renderer does this too, but after this function has measured with the camera.
    this.view.camera.updateMatrixWorld();
    this.group.position.set(...h.position);
    for (const k of [0, 1, 2]) {
      this.arrows[k].visible = this.mode === "move";
      this.rings[k].visible = this.mode === "rotate";
      this.arrows[k].quaternion.setFromUnitVectors(Y, new THREE.Vector3(...h.move[k]));
      this.rings[k].quaternion.setFromUnitVectors(Z, new THREE.Vector3(...h.rotate[k]));
    }
    // The same size on the screen wherever the camera is.
    this.view.overlay.updateWorldMatrix(true, false);
    const world = new THREE.Vector3(...h.position).applyMatrix4(this.view.overlay.matrixWorld);
    const canvas = this.view.renderer.domElement;
    const scale =
      SIZE_PX *
      metresPerPixel(
        world.distanceTo(this.view.camera.position),
        this.view.camera.fov,
        canvas.clientHeight,
      );
    this.group.scale.setScalar(scale);
    this.group.updateMatrixWorld(true);

    // For tests: where the joint is in the view and where a pointer can take each handle
    // (CSS pixels from the top left corner of the canvas). A ring gives four points a
    // quarter turn apart, counted the way the joint turns for a positive angle, the
    // nearest to the camera first.
    /** @param {Vec3} p in the root frame */
    const onScreen = (p) => {
      const v = new THREE.Vector3(...p).applyMatrix4(this.view.overlay.matrixWorld);
      const depth = v.distanceTo(this.view.camera.position);
      v.project(this.view.camera);
      return {
        x: Math.round(((v.x + 1) / 2) * canvas.clientWidth),
        y: Math.round(((1 - v.y) / 2) * canvas.clientHeight),
        depth,
      };
    };
    /** @param {Vec3} a @param {number} s @returns {Vec3} */
    const out = (a, s) => [
      h.position[0] + a[0] * s * scale,
      h.position[1] + a[1] * s * scale,
      h.position[2] + a[2] * s * scale,
    ];
    const handles = [0, 1, 2].map((k) => {
      if (this.mode === "move") return [onScreen(out(h.move[k], 0.6))];
      // On a ring, the points furthest from the other two rings.
      const i = h.rotate[(k + 1) % 3];
      const j = h.rotate[(k + 2) % 3];
      const r = RING / Math.SQRT2;
      const around = [
        [1, 1],
        [-1, 1],
        [-1, -1],
        [1, -1],
      ].map(([a, b]) =>
        onScreen(out([i[0] * a + j[0] * b, i[1] * a + j[1] * b, i[2] * a + j[2] * b], r)),
      );
      const first = around.indexOf(around.reduce((p, q) => (q.depth < p.depth ? q : p)));
      return [...around.slice(first), ...around.slice(0, first)];
    });
    const at = onScreen(h.position);
    const text = JSON.stringify({
      joint: t.joint,
      mode: this.mode,
      hover: this.hover === null ? null : AXIS_NAMES[this.hover],
      dragging: this.drag !== null,
      at: [at.x, at.y],
      handles: handles.map((list) => list.map((p) => [p.x, p.y])),
    });
    if (data.handles !== text) data.handles = text;
  }

  /**
   * The pointer's line of sight in the root frame of the model.
   * @param {PointerEvent} e
   */
  ray(e) {
    const rect = this.view.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.view.camera);
    const inv = new THREE.Matrix4().copy(this.view.overlay.matrixWorld).invert();
    const o = this.raycaster.ray.origin.clone().applyMatrix4(inv);
    const d = this.raycaster.ray.direction.clone().transformDirection(inv);
    return {
      origin: /** @type {Vec3} */ ([o.x, o.y, o.z]),
      dir: /** @type {Vec3} */ ([d.x, d.y, d.z]),
    };
  }

  /**
   * The handle under the pointer, or null.
   * @param {PointerEvent} e
   * @returns {AxisIndex | null}
   */
  handleAt(e) {
    if (!this.active || e.target !== this.view.renderer.domElement) return null;
    this.ray(e);
    const touch = e.pointerType === "touch";
    const shapes =
      this.mode === "move"
        ? touch
          ? this.touchArrows
          : this.pickArrows
        : touch
          ? this.touchRings
          : this.pickRings;
    const hit = this.raycaster.intersectObjects(shapes, false)[0];
    return hit ? /** @type {AxisIndex} */ (hit.object.userData.axis) : null;
  }

  /** @param {AxisIndex | null} k */
  setHover(k) {
    if (this.hover === k) return;
    this.hover = k;
    this.repaint();
    this.view.render();
  }

  /** The handle under the pointer in its own colour, and the pointer as a hand over it. */
  repaint() {
    for (const i of [0, 1, 2]) this.paints[i].color.setHex(i === this.hover ? HOVER : COLORS[i]);
    this.view.renderer.domElement.style.cursor =
      this.hover === null ? "" : this.drag ? "grabbing" : "grab";
  }

  /**
   * What is below the joint in the view (links, their frames and inertia
   * boxes, the markers of their joints), each with the matrix it has now.
   * @param {GizmoTarget} t
   */
  capture(t) {
    const below = new Set(t.links);
    /** @type {Map<THREE.Object3D, THREE.Matrix4>} */
    const matrices = new Map();
    for (const name of t.links) {
      const g = this.view.linkGroups.get(name);
      if (g) matrices.set(g, g.matrix.clone());
    }
    for (const g of [...this.view.frameHelpers, ...this.view.inertiaHelpers])
      if (below.has(g.userData.link)) matrices.set(g, g.matrix.clone());
    for (const g of this.view.jointHelpers) {
      const child = this.view.tree?.joints.get(g.userData.joint)?.child;
      if (child !== undefined && below.has(child)) matrices.set(g, g.matrix.clone());
    }
    return matrices;
  }

  /** Show what is below the joint where the drag has it. */
  preview() {
    const d = this.drag;
    const t = this.target;
    if (!d || !t) return;
    const delta = new THREE.Matrix4().fromArray(
      matrix4(subtreeDelta(t.parentWorld, d.origin, d.next)),
    );
    for (const [g, m] of d.matrices) g.matrix.multiplyMatrices(delta, m);
  }

  /** @param {PointerEvent} e */
  onDown(e) {
    // One drag at a time: a second finger does nothing, and selects nothing.
    if (this.drag) return void e.stopPropagation();
    if (this.held === e.pointerId) this.held = null;
    // The first finger or the mouse's left button: a second finger is the camera's (a pinch).
    if (!e.isPrimary || e.button !== 0 || this.handleAt(e) === null) return;
    // The press is the handle's: the camera does not turn and nothing is selected.
    e.stopPropagation();
    e.preventDefault();
    // What was being typed in a field is entered first, as a click anywhere else does.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const k = this.handleAt(e);
    const t = this.target;
    if (k === null || !t) return; // that entry took the joint away
    const mode = /** @type {"move" | "rotate"} */ (this.mode);
    const h = handleFrame(t.parentWorld, t.origin);
    const axis = mode === "move" ? h.move[k] : h.rotate[k];
    const ray = this.ray(e);
    const start =
      mode === "move" ? alongAxis(ray, h.position, axis) : aroundAxis(ray, h.position, axis);
    if (start === null) {
      this.host.onRefuse(
        mode === "move"
          ? "This arrow points at you: turn the view a little to drag it."
          : "This ring is seen from its edge: turn the view a little to drag it.",
      );
      return;
    }
    this.drag = {
      pointer: e.pointerId,
      mode,
      k,
      origin: t.origin,
      next: t.origin,
      point: h.position,
      axis,
      start,
      last: start,
      total: 0,
      matrices: this.capture(t),
    };
    this.view.controls.enabled = false;
    try {
      this.view.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that is gone already: the drag ends with its pointerup or pointercancel.
    }
    this.hover = k;
    this.repaint();
    this.host.onDrag(dragLabel(mode, k, t.origin, t.origin), t.origin);
    this.view.render();
  }

  /** @param {PointerEvent} e */
  onMove(e) {
    if (this.held === e.pointerId) {
      if (e.buttons !== 0) return void e.stopPropagation();
      this.held = null; // it was let go where no release was seen
    }
    const d = this.drag;
    if (!d) {
      // Not while a button is down: the camera is being turned.
      if (e.buttons === 0) this.setHover(this.handleAt(e));
      return;
    }
    e.stopPropagation();
    if (e.pointerId !== d.pointer) return;
    const ray = this.ray(e);
    const coarse = e.shiftKey;
    let turnedBy = 0;
    if (d.mode === "move") {
      const s = alongAxis(ray, d.point, d.axis);
      if (s === null) return;
      d.next = moved(d.origin, d.k, s - d.start, coarse ? STEPS.move.coarse : STEPS.move.fine);
    } else {
      const a = aroundAxis(ray, d.point, d.axis);
      if (a === null) return;
      // Turn by turn, so that a drag can go round more than once.
      d.total += wrapAngle(a - d.last);
      d.last = a;
      const step = coarse ? STEPS.rotate.coarse : STEPS.rotate.fine;
      d.next = turned(d.origin, d.k, d.total, step);
      turnedBy = nearestStep(d.total, step);
    }
    this.preview();
    this.host.onDrag(dragLabel(d.mode, d.k, d.origin, d.next, turnedBy), d.next);
    this.view.render();
  }

  /**
   * @param {PointerEvent} e
   * @param {boolean} commit false when the pointer was taken away (pointercancel)
   */
  onUp(e, commit) {
    if (this.held === e.pointerId) {
      // The release of a drag that Escape ended: it selects nothing either.
      this.held = null;
      return void e.stopPropagation();
    }
    if (!this.drag) return;
    // The release is the handle's too: it selects nothing.
    e.stopPropagation();
    if (e.pointerId === this.drag.pointer) this.finish(commit, true, true);
  }

  /**
   * End the drag: write the origin, or put everything back.
   * @param {boolean} commit
   * @param {boolean} [restore] put the links back where they were (not when the view has done so)
   * @param {boolean} [released] the pointer was let go; otherwise what it does until then is ignored
   */
  finish(commit, restore = true, released = false) {
    const d = this.drag;
    const t = this.target;
    if (!d) return;
    this.drag = null;
    this.held = released ? null : d.pointer;
    this.view.controls.enabled = true;
    try {
      this.view.renderer.domElement.releasePointerCapture(d.pointer);
    } catch {
      // released already
    }
    // Nothing is written where the handles are no longer shown (a simulation has begun).
    const changed =
      commit &&
      this.active &&
      (d.next.xyz.some((v, i) => v !== d.origin.xyz[i]) ||
        d.next.rpy.some((v, i) => v !== d.origin.rpy[i]));
    this.host.onDrag(null, null);
    this.hover = null;
    this.repaint();
    let done = false;
    try {
      // The view is drawn from the edited document, and the handles with it.
      done = changed && t !== null && this.host.onCommit(t.joint, d.next);
    } finally {
      if (!done) {
        if (restore) for (const [g, m] of d.matrices) g.matrix.copy(m);
        this.view.render();
      }
    }
  }
}
