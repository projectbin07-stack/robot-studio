// The estimators, built from the vendored lidar-slam-lab modules: wheel
// odometry (dead reckoning), odometry corrected by scan-to-map matching
// with the occupancy grid built from that estimate, and Monte Carlo
// localisation on the known floor plan.
//
// The estimators track the robot's drive frame (the wheel centroid, its
// centre of rotation); the LiDAR sits wherever the URDF puts it. Since
// lidar-slam-lab 0.2.0 a scan carries its sensor's pose in the tracked frame
// (`origin`), and the grid, scan matching and MCL cast its beams from there,
// so free-space rays start at the LiDAR. (Up to Robot Studio 0.4 the scans
// were re-expressed from the drive frame's origin instead, because 0.1.0 had
// no mount pose.) MCL samples its motion with lidar-slam-lab's "omni" model
// by default: rot1-trans-rot2 reads a mecanum strafe or backward driving as
// half or quarter turns (settings estimators.mclOmni). With the LiDAR at the
// origin, the "odometry" model and recovery on, the call sequence is exactly
// lidar-slam-lab's sim.js step(), which the tests check number for number.

import { applyOdometryDelta } from "../../../vendor/lidar-slam-lab/src/motion.js";
import {
  createGrid,
  traceLine,
  worldToCell,
  occupiedMask,
} from "../../../vendor/lidar-slam-lab/src/grid.js";
import { sensorPose } from "../../../vendor/lidar-slam-lab/src/lidar.js";
import { likelihoodField } from "../../../vendor/lidar-slam-lab/src/distance.js";
import { DEFAULT_MATCH, matchScan } from "../../../vendor/lidar-slam-lab/src/scanmatch.js";
import { positionError, rasterizeWalls } from "../../../vendor/lidar-slam-lab/src/metrics.js";
import {
  createParticleFilter,
  estimate,
  initializeAround,
  initializeUniform,
  predict,
  resampleIfNeeded,
  updateWeights,
} from "../../../vendor/lidar-slam-lab/src/mcl.js";
import { MCL_FIELD_SIGMA } from "../../../vendor/lidar-slam-lab/src/sim.js";
import { createRng } from "../../../vendor/lidar-slam-lab/src/rng.js";
import { normalizeAngle } from "../../../vendor/lidar-slam-lab/src/geometry.js";

/** @typedef {import("./se2.js").Pose2} Pose2 */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/geometry.js").Segment} Segment */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/lidar.js").Scan} Scan */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/grid.js").OccupancyGrid} OccupancyGrid */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/distance.js").LikelihoodField} LikelihoodField */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/scanmatch.js").MatchResult} MatchResult */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/scanmatch.js").MatchOptions} MatchOptions */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/mcl.js").ParticleFilter} ParticleFilter */
/** @typedef {import("../../../vendor/lidar-slam-lab/src/motion.js").OdometryDelta} OdometryDelta */

/**
 * @typedef {object} EstimatorSettings
 * @property {number} seed
 * @property {boolean} scanMatching
 * @property {number} particles MCL particle count, 0 = off
 * @property {boolean} mclGlobal start MCL spread over the whole map
 * @property {boolean} [mclOmni] MCL motion model "omni" (default true) instead of rot1-trans-rot2
 * @property {boolean} [mclRecovery] augmented MCL's random particles when the fit
 *   drops (default false: off while tracking, as in ROS AMCL's defaults)
 * @property {number} resolution grid cell size, m
 * @property {number} fieldSigma likelihood-field fall-off for matching, m
 * @property {number} fieldOccupiedThreshold log-odds above which a cell is an obstacle for matching
 * @property {MatchOptions} match
 * @property {number} clearance m, for MCL's free space
 */

/** lidar-slam-lab's defaults (sim.js defaultSettings) for the estimator part. */
export const DEFAULT_ESTIMATORS = Object.freeze({
  scanMatching: true,
  particles: 300,
  mclGlobal: false,
  mclOmni: true,
  mclRecovery: false,
  resolution: 0.05,
  fieldSigma: 0.1,
  fieldOccupiedThreshold: 0.5,
});

/**
 * @typedef {object} Estimators
 * @property {EstimatorSettings} settings
 * @property {Pose2} mount LiDAR scan origin in the tracked frame (planar)
 * @property {Pose2} odom dead reckoning (world frame)
 * @property {Pose2} est odometry + scan matching
 * @property {Pose2 | null} mcl
 * @property {number} mclSpread
 * @property {OccupancyGrid} grid built from the estimate
 * @property {LikelihoodField | null} field
 * @property {ParticleFilter | null} pf
 * @property {MatchResult | null} lastMatch
 * @property {number} scansIntegrated
 * @property {number} matchAttempts
 * @property {number} matchAccepted
 * @property {number} samples error samples (one per scan)
 * @property {number} sumSqOdom
 * @property {number} sumSqEst
 * @property {number} sumSqMcl
 * @property {number} maxOdom
 * @property {number} maxEst
 * @property {number} maxMcl
 */

/** Most particles a filter is made with (the settings allow as many). */
export const MAX_PARTICLES = 5000;

/**
 * The longest range a scan is taken to hold, m. No 2D LiDAR reaches as far;
 * a scan that says more is read up to here (src/core/ros).
 */
export const MAX_SCAN_RANGE = 1000;

/**
 * integrateScan() of lidar-slam-lab for a scan that may hold any range, any
 * angle and any pose: the same values in the same cells, in bounded time.
 *
 * lidar-slam-lab walks every cell from the sensor to the end of a ray and
 * leaves alone the cells outside the grid. A ray far longer than the grid so
 * changes nothing more and costs time in proportion to its length (one scan
 * of 180 rays of 1,000 km took 24 s), and a ray whose end is no number,
 * which a range or an angle that is none gives, is walked without end.
 *
 * Here a ray is walked with the same steps and no further than the grid: it
 * moves one way along each axis, so once it is past the grid on the side it
 * moves to, it does not come back. A ray takes at most the steps from the
 * sensor to the far side of the grid, whatever its range. Left out are
 *
 * - a ray whose end is not a finite cell: no return;
 * - a ray too short to reach the grid from where the sensor is, which
 *   changes no cell;
 * - a scan taken more than MAX_SCAN_RANGE from the grid, which changes no
 *   cell with ranges within that limit, or taken from no place at all.
 *
 * @param {OccupancyGrid} grid
 * @param {Pose2} pose
 * @param {Scan} scan
 */
export function integrateWithinGrid(grid, pose, scan) {
  const s = sensorPose(scan, pose);
  const res = grid.resolution;
  const { width, height, logOdds } = grid;
  const { hit, miss, min, max } = grid.params;
  const x1 = grid.originX + width * res;
  const y1 = grid.originY + height * res;
  // From the sensor to the grid: 0 inside it. A cell that a ray of length r
  // passes has every point within r and two cells of the sensor.
  const near = Math.hypot(
    Math.max(grid.originX - s.x, 0, s.x - x1),
    Math.max(grid.originY - s.y, 0, s.y - y1),
  );
  const slack = 2 * res;
  if (!(near <= MAX_SCAN_RANGE + slack) || !Number.isFinite(s.theta)) return;
  const [i0, j0] = worldToCell(grid, s.x, s.y);
  for (let b = 0; b < scan.ranges.length; b++) {
    const r = scan.ranges[b];
    if (Number.isNaN(r) || Math.abs(r) + slack < near) continue;
    const a = s.theta + scan.angles[b];
    const [i1, j1] = worldToCell(grid, s.x + r * Math.cos(a), s.y + r * Math.sin(a));
    if (!Number.isFinite(i1) || !Number.isFinite(j1)) continue;
    const up = i0 < i1; // as traceLine() steps: towards more, or towards less
    const right = j0 < j1;
    traceLine(i0, j0, i1, j1, (i, j) => {
      if ((up ? i >= width : i < 0) || (right ? j >= height : j < 0)) return false;
      if (i >= 0 && j >= 0 && i < width && j < height) {
        const k = j * width + i;
        const delta = i === i1 && j === j1 ? hit : miss;
        logOdds[k] = Math.max(min, Math.min(max, logOdds[k] + delta));
      }
      return true;
    });
  }
}

/**
 * @param {{ width: number, height: number, x0?: number, y0?: number }} area map size (m) and
 *   its lower-left corner (default 0, 0: the simulated world)
 * @param {readonly Segment[]} knownWalls the floor plan MCL localises on (walls the LiDAR sees)
 * @param {Pose2} start true start pose of the tracked frame (defines the map frame)
 * @param {Pose2} mount LiDAR scan origin in the tracked frame
 * @param {EstimatorSettings} settings
 * @returns {Estimators}
 */
export function createEstimators(area, knownWalls, start, mount, settings) {
  const n = settings.particles;
  if (!(Number.isInteger(n) && n >= 0 && n <= MAX_PARTICLES))
    throw new RangeError(`the number of particles must be an integer from 0 to ${MAX_PARTICLES}`);
  const margin = 2;
  const grid = createGrid(
    area.width + 2 * margin,
    area.height + 2 * margin,
    settings.resolution,
    (area.x0 ?? 0) - margin,
    (area.y0 ?? 0) - margin,
  );
  /** @type {Estimators} */
  const e = {
    settings,
    mount,
    odom: { ...start },
    est: { ...start },
    mcl: null,
    mclSpread: NaN,
    grid,
    field: null,
    pf: null,
    lastMatch: null,
    scansIntegrated: 0,
    matchAttempts: 0,
    matchAccepted: 0,
    samples: 0,
    sumSqOdom: 0,
    sumSqEst: 0,
    sumSqMcl: 0,
    maxOdom: 0,
    maxEst: 0,
    maxMcl: 0,
  };
  if (settings.particles > 0) {
    const known = likelihoodField(rasterizeWalls(grid, knownWalls), grid, MCL_FIELD_SIGMA);
    const space = {
      width: area.width,
      height: area.height,
      walls: knownWalls,
      clearance: settings.clearance,
    };
    const pf = createParticleFilter(
      settings.particles,
      known,
      createRng(settings.seed ^ 0x85ebca6b),
      {
        motionModel: (settings.mclOmni ?? true) ? "omni" : "odometry",
        ...((settings.mclRecovery ?? false) ? {} : { maxInjection: 0 }),
      },
      space,
    );
    if (settings.mclGlobal) initializeUniform(pf);
    else initializeAround(pf, start, 0.1, 0.05);
    e.pf = pf;
    const est = estimate(pf);
    e.mcl = est.pose;
    e.mclSpread = est.spread;
  }
  return e;
}

/**
 * The scan with its sensor's pose in the tracked frame as its origin (angles
 * stay in the sensor frame). A scan from a LiDAR at the origin is returned
 * unchanged, so lidar-slam-lab computes exactly what its own loop does.
 * @param {Scan} scan
 * @param {Pose2} mount
 * @returns {Scan}
 */
export function mountedScan(scan, mount) {
  if (mount.x === 0 && mount.y === 0 && mount.theta === 0) return scan;
  return { ...scan, origin: { x: mount.x, y: mount.y, theta: mount.theta } };
}

/**
 * Integrate the first scan at the start pose (lidar-slam-lab's initialScan).
 * @param {Estimators} e
 * @param {Scan} scan as the LiDAR took it
 */
export function firstScan(e, scan) {
  integrateWithinGrid(e.grid, e.est, mountedScan(scan, e.mount));
  e.scansIntegrated++;
  e.field = null;
}

/**
 * One estimator update with a new scan. `measured` is the tracked frame's
 * motion since the previous scan as odometry reports it.
 * @param {Estimators} e
 * @param {OdometryDelta} measured
 * @param {Scan} raw scan as the LiDAR took it
 * @param {Pose2} truth true pose of the tracked frame, for the error measures only
 */
export function updateEstimators(e, measured, raw, truth) {
  const s = e.settings;
  const scan = mountedScan(raw, e.mount);
  e.odom = applyOdometryDelta(e.odom, measured);
  const guess = applyOdometryDelta(e.est, measured);
  if (e.pf !== null) {
    predict(e.pf, measured);
    updateWeights(e.pf, scan);
    // Before resampling, as lidar-slam-lab 0.2.1's sim.js does.
    const est = estimate(e.pf);
    resampleIfNeeded(e.pf);
    e.mcl = est.pose;
    e.mclSpread = est.spread;
  }
  if (s.scanMatching && e.scansIntegrated > 0) {
    if (e.field === null) e.field = buildField(e);
    const r = matchScan(e.field, scan, guess, s.match);
    e.lastMatch = r;
    e.matchAttempts++;
    if (r.accepted) e.matchAccepted++;
    e.est = r.pose;
  } else {
    e.lastMatch = null;
    e.est = guess;
  }
  integrateWithinGrid(e.grid, e.est, scan);
  e.scansIntegrated++;
  e.field = null;
  record(e, truth);
}

/**
 * Accumulate the error measures against the truth.
 * @param {Estimators} e
 * @param {Pose2} truth
 */
function record(e, truth) {
  const eo = positionError(truth, e.odom);
  const ee = positionError(truth, e.est);
  e.sumSqOdom += eo * eo;
  e.sumSqEst += ee * ee;
  e.maxOdom = Math.max(e.maxOdom, eo);
  e.maxEst = Math.max(e.maxEst, ee);
  if (e.mcl) {
    const em = positionError(truth, e.mcl);
    e.sumSqMcl += em * em;
    e.maxMcl = Math.max(e.maxMcl, em);
  }
  e.samples++;
}

/**
 * @param {Estimators} e
 * @returns {LikelihoodField}
 */
function buildField(e) {
  const mask = occupiedMask(e.grid, e.settings.fieldOccupiedThreshold);
  return likelihoodField(mask, e.grid, e.settings.fieldSigma);
}

/**
 * @typedef {object} EstimatorErrors
 * @property {number} odom current position error of wheel odometry, m
 * @property {number} est of odometry + scan matching
 * @property {number} mcl of MCL (NaN when off)
 * @property {number} odomHeading rad
 * @property {number} estHeading
 * @property {number} mclHeading
 * @property {number} odomRms over every scan so far
 * @property {number} estRms
 * @property {number} mclRms
 * @property {number} acceptRate fraction of scan matches accepted (NaN before the first)
 */

/**
 * Current and RMS errors against a true base pose.
 * @param {Estimators} e
 * @param {Pose2} truth
 * @returns {EstimatorErrors}
 */
export function errors(e, truth) {
  const n = Math.max(1, e.samples);
  const head = (/** @type {Pose2 | null} */ p) =>
    p ? Math.abs(normalizeAngle(truth.theta - p.theta)) : NaN;
  return {
    odom: positionError(truth, e.odom),
    est: positionError(truth, e.est),
    mcl: e.mcl ? positionError(truth, e.mcl) : NaN,
    odomHeading: head(e.odom),
    estHeading: head(e.est),
    mclHeading: head(e.mcl),
    odomRms: Math.sqrt(e.sumSqOdom / n),
    estRms: Math.sqrt(e.sumSqEst / n),
    mclRms: e.pf ? Math.sqrt(e.sumSqMcl / n) : NaN,
    acceptRate: e.matchAttempts === 0 ? NaN : e.matchAccepted / e.matchAttempts,
  };
}

export { DEFAULT_MATCH };
