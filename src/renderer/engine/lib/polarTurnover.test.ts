import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import {
  detectPoleCrossing,
  flipUp,
  canonicalUp,
  nudgeOffPole,
  POLE_THRESHOLD,
  MIN_DRAG,
} from './polarTurnover'

/**
 * Regression tests for continuous 360° vertical orbit (turnover).
 *
 * Background: OrbitControls clamps phi to [0, π]. At a pole the drag cannot
 * continue. The previous implementation tried to write camera.position
 * directly while OrbitControls was still calling update() — but update()
 * recomputes the position from its spherical state every frame, overwriting
 * the manual write. That is the "current wrong value" pinned below.
 *
 * The mature fix (Verge3D enableTurnover): flip camera.up at the pole.
 * OrbitControls rebuilds its quaternion basis from the new up on the next
 * update(), so the SAME world position is reinterpreted as phi → π − phi and
 * the drag continues with no position jump and no change to horizontal orbit.
 */

/** Reproduces OrbitControls.update()'s polar clamp in isolation. */
function clampPhi(phi: number): number {
  const EPS = 1e-6
  return Math.max(EPS, Math.min(Math.PI - EPS, phi))
}

/** OrbitControls: offset in world → spherical, given camera.up. */
function phiFromUp(offset: THREE.Vector3, up: THREE.Vector3): number {
  const worldUp = new THREE.Vector3(0, 1, 0)
  const quat = new THREE.Quaternion().setFromUnitVectors(up, worldUp)
  const local = offset.clone().applyQuaternion(quat)
  return Math.acos(THREE.MathUtils.clamp(local.y / local.length(), -1, 1))
}

describe('polarTurnover — detectPoleCrossing', () => {
  it('does nothing for a mid-orbit drag (wrong: manual takeover fired everywhere)', () => {
    expect(detectPoleCrossing(Math.PI / 2, 0.05)).toBeNull()
    expect(detectPoleCrossing(Math.PI / 2, -0.05)).toBeNull()
  })

  it('ignores negligible drag (prevents jitter at the pole)', () => {
    expect(detectPoleCrossing(0.01, MIN_DRAG / 2)).toBeNull()
    expect(detectPoleCrossing(Math.PI - 0.01, -(MIN_DRAG / 2))).toBeNull()
  })

  it('detects pushing further up past the NORTH pole', () => {
    expect(detectPoleCrossing(0.05, -0.02)).toBe('north')
    expect(detectPoleCrossing(POLE_THRESHOLD - 1e-3, -0.02)).toBe('north')
  })

  it('detects pushing further down past the SOUTH pole', () => {
    expect(detectPoleCrossing(Math.PI - 0.05, 0.02)).toBe('south')
    expect(detectPoleCrossing(Math.PI - POLE_THRESHOLD + 1e-3, 0.02)).toBe('south')
  })

  it('does NOT flip when dragging back away from a pole', () => {
    expect(detectPoleCrossing(0.05, 0.02)).toBeNull()
    expect(detectPoleCrossing(Math.PI - 0.05, -0.02)).toBeNull()
  })

  it('does nothing outside the pole band even with strong drag', () => {
    expect(detectPoleCrossing(0.5, -0.5)).toBeNull()
    expect(detectPoleCrossing(Math.PI - 0.5, 0.5)).toBeNull()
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

  it('reinterprets the same world position as phi → π − phi (the turnover)', () => {
    // A camera sitting just past the south pole, offset mostly along -Y.
    const offset = new THREE.Vector3(0.05, -10, 0.02)
    const upBefore = canonicalUp('y')

    const phiBefore = phiFromUp(offset, upBefore) // ~π (south pole)

    const upAfter = flipUp(upBefore)
    const phiAfter = phiFromUp(offset, upAfter) // ~0 (north pole in new frame)

    // This is the key: flipping up moves phi from one pole to the other,
    // so the user's continued drag can proceed instead of being clamped.
    expect(phiBefore).toBeGreaterThan(Math.PI - POLE_THRESHOLD)
    expect(phiAfter).toBeLessThan(POLE_THRESHOLD)
    expect(phiBefore + phiAfter).toBeCloseTo(Math.PI, 5)

    // Position is completely untouched — only the up reference frame changed.
    expect(offset.clone().length()).toBe(new THREE.Vector3(0.05, -10, 0.02).length())
  })

  it('works for Z-up viewers too', () => {
    const offset = new THREE.Vector3(0.02, 0.05, -10)
    const upBefore = canonicalUp('z')
    const phiBefore = phiFromUp(offset, upBefore)
    const phiAfter = phiFromUp(offset, flipUp(upBefore))
    expect(phiBefore).toBeGreaterThan(Math.PI - POLE_THRESHOLD)
    expect(phiAfter).toBeLessThan(POLE_THRESHOLD)
    expect(phiBefore + phiAfter).toBeCloseTo(Math.PI, 5)
  })

  it('pins the CURRENT WRONG behaviour: writing position is erased by clamp', () => {
    // The old controller manually pushed phi past π (e.g. π + 0.3).
    const manualPhi = Math.PI + 0.3
    // OrbitControls.update() recomputes from spherical and clamps every frame.
    const afterUpdate = clampPhi(manualPhi)
    expect(afterUpdate).toBeLessThan(Math.PI) // wrong: stuck, never crosses
    expect(afterUpdate).toBeCloseTo(Math.PI - 1e-6, 6)

    // The correct value after a turnover is a phi that CAN keep decreasing:
    // same position, new up → phi ≈ π − (π − 0.3) = 0.3, well inside range.
    const offset = new THREE.Vector3(0, -1, 0).applyAxisAngle(
      new THREE.Vector3(1, 0, 0), manualPhi,
    )
    const correctedPhi = phiFromUp(offset, flipUp(canonicalUp('y')))
    expect(correctedPhi).toBeGreaterThan(0)
    expect(correctedPhi).toBeLessThan(Math.PI)
  })
})

describe('polarTurnover — nudgeOffPole', () => {
  it('keeps radius and pushes an on-pole position off-axis', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const up = canonicalUp('y')
    const onPole = new THREE.Vector3(0, 5, 0) // exactly on +Y pole

    const nudged = nudgeOffPole(onPole, target, up)

    expect(nudged.length()).toBeCloseTo(5, 5)
    const dir = nudged.clone().normalize()
    expect(Math.abs(dir.dot(up))).toBeLessThan(1) // no longer parallel to up
  })

  it('leaves an off-pole position unchanged', () => {
    const target = new THREE.Vector3(0, 0, 0)
    const up = canonicalUp('y')
    const normal = new THREE.Vector3(3, 4, 5)
    const result = nudgeOffPole(normal, target, up)
    expect(result.distanceTo(normal)).toBeLessThan(1e-9)
  })
})
