import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  detectPoleCrossing,
  flipUp,
  canonicalUp,
  reflectAcrossPole,
  applyPoleTurnover,
  POLE_THRESHOLD,
  MIN_DRAG,
} from './polarTurnover'

/**
 * Regression tests for continuous 360° vertical orbit (turnover).
 *
 * Real-app findings that these tests pin:
 *   WRONG (previous implementation): `camera.up` was flipped when polar was
 *   merely < 0.3 rad (~17°) from the pole, while the camera was still on the
 *   same side. `lookAt()` with the negated up then rotates the whole view by
 *   exactly 180° in a single frame (the visible "jump"), and the continued
 *   drag slides back down the same meridian (bounce) instead of passing over
 *   the pole.
 *   CORRECT: let the camera reach the pole (makeSafe clamps phi to 1e-6),
 *   then flip up AND mirror the position across the pole axis. Orientation
 *   is continuous (sub-1e-5 rad) and the drag continues over the pole.
 */

/** OrbitControls' Spherical.makeSafe() epsilon (three r184). */
const MAKE_SAFE_EPS = 1e-6

function lookAtQuat(position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
  cam.up.copy(up)
  cam.position.copy(position)
  cam.lookAt(target)
  cam.updateMatrixWorld(true)
  return cam.quaternion.clone()
}

function quatAngle(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)
  return 2 * Math.acos(Math.min(1, dot))
}

/** World position near the north pole (up = +Y), polar angle `phi`, azimuth 0. */
function nearNorthPole(phi: number, radius = 10): THREE.Vector3 {
  return new THREE.Vector3(0, radius * Math.cos(phi), radius * Math.sin(phi))
}

describe('polarTurnover — detectPoleCrossing', () => {
  it('does nothing for a mid-orbit drag', () => {
    expect(detectPoleCrossing(Math.PI / 2, 0.05)).toBeNull()
    expect(detectPoleCrossing(Math.PI / 2, -0.05)).toBeNull()
  })

  it('ignores negligible drag (prevents jitter at the pole)', () => {
    expect(detectPoleCrossing(MAKE_SAFE_EPS, MIN_DRAG / 2)).toBeNull()
    expect(detectPoleCrossing(Math.PI - MAKE_SAFE_EPS, -(MIN_DRAG / 2))).toBeNull()
  })

  it('detects pushing past the NORTH pole only AT the pole (makeSafe 1e-6)', () => {
    expect(detectPoleCrossing(MAKE_SAFE_EPS, -0.02)).toBe('north')
    expect(detectPoleCrossing(POLE_THRESHOLD / 2, -0.02)).toBe('north')
  })

  it('detects pushing past the SOUTH pole only AT the pole', () => {
    expect(detectPoleCrossing(Math.PI - MAKE_SAFE_EPS, 0.02)).toBe('south')
    expect(detectPoleCrossing(Math.PI - POLE_THRESHOLD / 2, 0.02)).toBe('south')
  })

  it('pins the WRONG early trigger: 17° off the pole (0.3 rad) must NOT flip', () => {
    // The old POLE_THRESHOLD = 0.3 fired here — 17° before the pole — and
    // snapping up at that point rotates the view 180° (see quaternion test).
    expect(detectPoleCrossing(0.3, -0.02)).toBeNull()
    expect(detectPoleCrossing(0.1, -0.02)).toBeNull()
    expect(detectPoleCrossing(0.01, -0.02)).toBeNull()
    expect(detectPoleCrossing(Math.PI - 0.3, 0.02)).toBeNull()
  })

  it('does NOT flip when dragging back away from a pole', () => {
    expect(detectPoleCrossing(MAKE_SAFE_EPS, 0.02)).toBeNull()
    expect(detectPoleCrossing(Math.PI - MAKE_SAFE_EPS, -0.02)).toBeNull()
  })
})

describe('polarTurnover — flipUp', () => {
  it('negates the up vector and leaves the canonical axis untouched', () => {
    const y = canonicalUp('y')
    const flipped = flipUp(y)
    expect(flipped.y).toBe(-1)
    expect(y.y).toBe(1) // input not mutated

    const z = canonicalUp('z')
    expect(flipUp(z).z).toBe(-1)
    expect(z.z).toBe(1)
  })
})

describe('polarTurnover — reflectAcrossPole', () => {
  it('keeps radius and axial component, mirrors the perpendicular offset', () => {
    const target = new THREE.Vector3(0, 0, 1.347)
    const up = canonicalUp('y')
    // A camera at phi≈0.3 rad, on the +Z side of the north pole.
    const pos = target.clone().add(nearNorthPole(0.3))
    const mirrored = reflectAcrossPole(pos, target, up)

    // Same radius from target (object keeps the same apparent size).
    expect(mirrored.distanceTo(target)).toBeCloseTo(pos.distanceTo(target), 6)
    // Same axial height along the pole axis.
    expect(mirrored.y).toBeCloseTo(pos.y, 6)
    // Perpendicular offset flips side: z → −z.
    expect(mirrored.z).toBeCloseTo(2 * target.z - pos.z, 6)
  })

  it('leaves a position exactly on the pole unchanged', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const up = canonicalUp('y')
    const onPole = new THREE.Vector3(0, 10, 0)
    expect(reflectAcrossPole(onPole, target, up).distanceTo(onPole)).toBeLessThan(1e-12)
  })

  it('moves the makeSafe sliver to the opposite side (setup for theta → theta + π)', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const up = canonicalUp('y')
    // Right after OrbitControls clamps the camera to the north pole.
    const atPole = nearNorthPole(MAKE_SAFE_EPS)
    expect(atPole.z).toBeGreaterThan(0)

    const mirrored = reflectAcrossPole(atPole, target, up)
    expect(mirrored.z).toBeLessThan(0)
    // The mirror distance is microscopic (sub-pixel): 2·r·sin(1e-6).
    expect(mirrored.distanceTo(atPole)).toBeCloseTo(2 * 10 * MAKE_SAFE_EPS, 9)
  })
})

describe('polarTurnover — orientation continuity (the jump pin)', () => {
  it('WRONG: flipping up away from the pole (0.3 rad) jumps the view by 180°', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const up = canonicalUp('y')
    const pos = nearNorthPole(0.3, 10)

    const before = lookAtQuat(pos, target, up)
    // Old behaviour: flip up while still on the same side (no crossing).
    const afterOld = lookAtQuat(pos, target, flipUp(up))

    // This is the visible jump: the entire view snaps 180° in one frame.
    expect(quatAngle(before, afterOld)).toBeCloseTo(Math.PI, 5)
  })

  it('CORRECT: flipping up at the pole with mirrored position keeps orientation continuous', () => {
    const target = new THREE.Vector3(0, 0, 1.347)
    const up = canonicalUp('y')
    const posBefore = target.clone().add(nearNorthPole(MAKE_SAFE_EPS))
    const before = lookAtQuat(posBefore, target, up)

    // Cross the pole: up flips AND the position moves to the far side.
    const posAfter = reflectAcrossPole(posBefore, target, up)
    const after = lookAtQuat(posAfter, target, flipUp(up))

    // Continuity: the angle equals the physical motion across the pole (2ε),
    // NOT 180°. Wrong value would be π.
    expect(quatAngle(before, after)).toBeLessThan(1e-4)
    expect(quatAngle(before, after)).toBeCloseTo(2 * MAKE_SAFE_EPS, 6)
  })

  it('CORRECT: without the position mirror, flipping up at the pole would give a 180° roll', () => {
    // Proves the mirror is required: same up flip, same position → π jump.
    const target = new THREE.Vector3(0, 0, 0)
    const up = canonicalUp('y')
    const pos = nearNorthPole(MAKE_SAFE_EPS, 10)
    const before = lookAtQuat(pos, target, up)
    const afterNoMirror = lookAtQuat(pos, target, flipUp(up))
    expect(quatAngle(before, afterNoMirror)).toBeCloseTo(Math.PI, 5)
  })
})

describe('polarTurnover — applyPoleTurnover', () => {
  it('does nothing (no flip, no move) when not at a pole', () => {
    const camera = {
      up: canonicalUp('y'),
      position: nearNorthPole(0.3, 10),
    }
    const posBefore = camera.position.clone()
    expect(applyPoleTurnover(camera, new THREE.Vector3(0, 0, 0), 0.3, -0.02)).toBeNull()
    expect(camera.up.y).toBe(1)
    expect(camera.position.distanceTo(posBefore)).toBe(0)
  })

  it('at the pole: flips up, mirrors the sliver, keeps radius', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const camera = {
      up: canonicalUp('y'),
      position: nearNorthPole(MAKE_SAFE_EPS, 10),
    }
    const radiusBefore = camera.position.distanceTo(target)
    const zBefore = camera.position.z

    expect(applyPoleTurnover(camera, target, MAKE_SAFE_EPS, -0.02)).toBe('north')

    expect(camera.up.y).toBe(-1)
    expect(camera.position.distanceTo(target)).toBeCloseTo(radiusBefore, 9)
    expect(camera.position.z).toBeCloseTo(-zBefore, 12)
  })

  it('works for Z-up viewers too', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const upBefore = canonicalUp('z')
    // near north pole (+Z) with polar = makeSafe eps: offset mostly +Z, tiny +Y
    const camera = {
      up: upBefore.clone(),
      position: new THREE.Vector3(0, 10 * MAKE_SAFE_EPS, 10 * Math.cos(MAKE_SAFE_EPS)),
    }
    const radiusBefore = camera.position.distanceTo(target)

    expect(applyPoleTurnover(camera, target, MAKE_SAFE_EPS, -0.02)).toBe('north')
    expect(camera.up.z).toBe(-1)
    expect(camera.position.distanceTo(target)).toBeCloseTo(radiusBefore, 9)
    expect(camera.position.y).toBeLessThan(0) // sliver mirrored to the far side
  })
})
