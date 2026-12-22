import * as THREE from 'three'

/**
 * Continuous 360° vertical orbit ("turnover"), the same technique mature
 * viewers use (e.g. Verge3D's `enableTurnover`).
 *
 * OrbitControls stores the camera position as spherical coordinates
 * (radius, phi, theta) relative to `camera.up`, clamps phi to [0, π] and
 * `makeSafe()` pulls it to [1e-6, π − 1e-6]. At a pole phi is clamped and the
 * camera sticks — the vertical drag cannot continue.
 *
 * What does NOT work (verified against OrbitControls and in the real app):
 *   - Writing camera.position by hand: update() recomputes the position from
 *     its own spherical state every frame and overwrites the write.
 *   - Flipping camera.up while still far from the pole: `lookAt()` with the
 *     negated up rotates the whole view 180° around the view axis in a single
 *     frame — the scene snaps upside down — and the continued drag then
 *     retraces the same meridian instead of passing over the pole.
 *
 * What works (verified in the real app): let the camera physically reach the
 * pole first (phi → makeSafe EPS ≈ 1e-6). Only then flip `camera.up` AND
 * mirror the camera position's tiny perpendicular offset to the other side of
 * the pole axis. The next update() reads the same physical point in the
 * flipped basis (phi' = π − phi, theta' = theta + π); the 180° lookAt roll
 * from the flipped up exactly cancels the roll that crossing the meridian
 * would otherwise produce, so the orientation stays continuous and the
 * continued drag descends the opposite side of the pole: a real 360° orbit.
 */

/**
 * How close to a pole (radians) before a turnover is armed. OrbitControls'
 * `Spherical.makeSafe()` clamps phi to 1e-6, so this band is reachable while
 * being only ~0.006° wide — invisible on screen. Anything larger (e.g. 0.3
 * rad ≈ 17°) flips while the view is still well-defined and snaps the image.
 */
export const POLE_THRESHOLD = 1e-4

/** Minimum vertical drag (radians/frame) that counts as "still pushing past pole". */
export const MIN_DRAG = 1e-4

export type UpAxis = 'y' | 'z'

/**
 * Decide whether a turnover should happen this frame.
 *
 * @param polar          current OrbitControls polar angle in [0, π]
 * @param verticalDelta  signed vertical drag, in the same convention as
 *                       OrbitControls `rotateUp`: negative = pushes toward the
 *                       north pole (phi decreases), positive = toward the
 *                       south pole (phi increases)
 * @returns 'north' | 'south' | null — which pole was reached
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
 * Mirror the camera position across the pole axis (the line through `target`
 * along `up`). Only the perpendicular offset (at the pole this is the ~1e-6
 * makeSafe sliver) changes side; the axial part and the radius are identical,
 * so the camera keeps the same distance and the same apparent size.
 *
 * Without this mirror, after flipping up the same physical position reads as
 * the OTHER end of the same meridian (theta unchanged), and the continued
 * drag slides back down the side it came from. With it, theta becomes
 * theta + π — the side past the pole.
 */
export function reflectAcrossPole(
  position: THREE.Vector3,
  target: THREE.Vector3,
  up: THREE.Vector3,
): THREE.Vector3 {
  const axis = up.clone().normalize()
  const offset = position.clone().sub(target)
  const axial = axis.multiplyScalar(offset.dot(axis))
  const perpendicular = offset.clone().sub(axial)
  return target.clone().add(axial).sub(perpendicular)
}

/**
 * Apply one frame of turnover, called right after OrbitControls.update().
 * Returns which pole was reached, or null when nothing happened.
 */
export function applyPoleTurnover(
  camera: { up: THREE.Vector3; position: THREE.Vector3 },
  target: THREE.Vector3,
  polar: number,
  verticalDelta: number,
): 'north' | 'south' | null {
  const crossing = detectPoleCrossing(polar, verticalDelta)
  if (!crossing) return null

  camera.up.copy(flipUp(camera.up))
  camera.position.copy(reflectAcrossPole(camera.position, target, camera.up))
  return crossing
}
