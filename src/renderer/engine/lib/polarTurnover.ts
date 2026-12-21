import * as THREE from 'three'

/**
 * Continuous 360° vertical orbit ("turnover"), the same technique mature
 * viewers use (e.g. Verge3D's `enableTurnover`).
 *
 * OrbitControls stores the camera position as spherical coordinates
 * (radius, phi, theta) relative to `camera.up`, and clamps phi to [0, π].
 * At a pole (phi≈0 or phi≈π) the drag cannot continue because:
 *   - `lookAt()` builds the camera basis from `cross(forward, up)`, which
 *     degenerates as forward becomes parallel to up;
 *   - `update()` clamps phi and calls `spherical.makeSafe()`.
 *
 * The fix is NOT to fight the clamp by writing camera.position ourselves
 * (that is what kept failing — `update()` overwrites it every frame).
 * Instead, when the user keeps dragging past a pole, we flip `camera.up`.
 * OrbitControls then recomputes its quaternion basis from the new up on its
 * next `update()` and resumes orbiting normally, with the same position and
 * the same horizontal (azimuth) behaviour. Visually the model turns over the
 * top — the physical consequence of a real 360° rotation.
 *
 * This module holds the pure math so it can be tested in isolation.
 */

/** How close to a pole (radians) before a turnover is armed. ~17°. */
export const POLE_THRESHOLD = 0.3

/** Minimum vertical drag (radians/frame) that counts as "still pushing past pole". */
export const MIN_DRAG = 1e-4

export type UpAxis = 'y' | 'z'

/**
 * Decide whether a turnover should happen this frame.
 *
 * @param polar          current OrbitControls polar angle in [0, π]
 * @param verticalDelta  signed vertical drag, in the same convention as
 *                       OrbitControls `rotateUp`: positive = camera moves
 *                       toward the south pole (phi increases), negative =
 *                       toward the north pole (phi decreases)
 * @returns 'north' | 'south' | null — which pole was crossed
 */
export function detectPoleCrossing(
  polar: number,
  verticalDelta: number,
): 'north' | 'south' | null {
  if (Math.abs(verticalDelta) < MIN_DRAG) return null

  // Pushing further DOWN past the south pole (phi wants to exceed π).
  if (polar > Math.PI - POLE_THRESHOLD && verticalDelta > 0) return 'south'
  // Pushing further UP past the north pole (phi wants to go below 0).
  if (polar < POLE_THRESHOLD && verticalDelta < 0) return 'north'
  return null
}

/**
 * Flip the up vector to the opposite canonical axis. OrbitControls derives
 * its spherical frame from `camera.up` every `update()`, so this is the only
 * state we need to change — position and target stay untouched.
 */
export function flipUp(up: THREE.Vector3): THREE.Vector3 {
  return up.clone().negate()
}

/**
 * Canonical up vector for an axis. Z-up viewers (Bambu/Prusa style) keep the
 * model upright around +Z instead of +Y.
 */
export function canonicalUp(axis: UpAxis): THREE.Vector3 {
  return axis === 'z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0)
}

/**
 * Pull a camera position that sits exactly on a pole slightly off-axis.
 * `lookAt()` cannot determine a stable orientation when forward ∥ up, so a
 * tiny epsilon offset keeps the basis well-defined. This is the same idea as
 * OrbitControls' `Spherical.makeSafe()`, applied to the starting position.
 */
export function nudgeOffPole(
  position: THREE.Vector3,
  target: THREE.Vector3,
  up: THREE.Vector3,
  epsilon = 1e-4,
): THREE.Vector3 {
  const offset = position.clone().sub(target)
  const radius = offset.length()
  if (radius < 1e-9) return position.clone()

  const dir = offset.divideScalar(radius)
  const parallel = Math.abs(dir.dot(up))
  if (parallel < 1 - 1e-6) return position.clone() // not on a pole

  // Pick any axis perpendicular to up, nudge toward it.
  const helper = Math.abs(up.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
  const tangent = new THREE.Vector3().crossVectors(up, helper).normalize()
  const nudged = dir.addScaledVector(tangent, epsilon).normalize()
  return target.clone().addScaledVector(nudged, radius)
}
