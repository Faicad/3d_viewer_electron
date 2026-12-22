// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three-stdlib'
import {
  applyPoleTurnover,
  canonicalUp,
  detectPoleCrossing,
  POLE_THRESHOLD,
} from '../lib/polarTurnover'

/**
 * Guards against double-flip jitter: after crossing a pole the SAME drag
 * direction must NOT be detected as reaching the other pole on the next
 * frames. If it were, the camera would flip back and forth at the pole.
 *
 * After the flip the camera sits near phi = π (north flip) in the new basis.
 * The user keeps pushing with delta < 0, which DEcreases phi — away from π.
 * A 'south' flip requires delta > 0, so nothing re-triggers.
 */

function makeDom(): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: 800, configurable: true })
  return el
}

describe('turnover does not double-flip', () => {
  it('north flip then continued downward drag (delta < 0) does not re-trigger', () => {
    const dom = makeDom()
    document.body.appendChild(dom)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.copy(canonicalUp('y'))
    camera.position.set(0, 10, 0) // on the north pole (+Y)
    const controls = new OrbitControls(camera, dom)
    controls.target.set(0, 0, 0)
    controls.enableDamping = false
    controls.update() // makeSafe puts phi at 1e-6

    const delta = -0.02 // pushing toward / past the north pole
    const polar = controls.getPolarAngle()
    expect(polar).toBeLessThan(POLE_THRESHOLD)

    expect(applyPoleTurnover(camera, controls.target, polar, delta)).toBe('north')
    controls.update()

    // In the flipped basis the same position now reads near the SOUTH pole (phi ≈ π).
    const phiAfter = controls.getPolarAngle()
    expect(phiAfter).toBeGreaterThan(Math.PI - POLE_THRESHOLD)

    // The same delta (negative) no longer counts as pushing into the south pole.
    expect(detectPoleCrossing(phiAfter, delta)).toBeNull()

    // Continued drag decreases phi — away from π, down the far side.
    controls.setPolarAngle(phiAfter - 0.4)
    const phiMoved = controls.getPolarAngle()
    expect(phiMoved).toBeLessThan(phiAfter - 0.35)
    expect(detectPoleCrossing(phiMoved, delta)).toBeNull()
  })

  it('south flip then continued upward drag (delta > 0) does not re-trigger', () => {
    const dom = makeDom()
    document.body.appendChild(dom)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.copy(canonicalUp('y'))
    camera.position.set(0, -10, 0) // south pole (−Y)
    const controls = new OrbitControls(camera, dom)
    controls.target.set(0, 0, 0)
    controls.enableDamping = false
    controls.update()

    const delta = 0.02 // pushing toward / past the south pole
    const polar = controls.getPolarAngle()
    expect(polar).toBeGreaterThan(Math.PI - POLE_THRESHOLD)

    expect(applyPoleTurnover(camera, controls.target, polar, delta)).toBe('south')
    controls.update()

    // In the flipped basis the same position now reads near the NORTH pole.
    const phiAfter = controls.getPolarAngle()
    expect(phiAfter).toBeLessThan(POLE_THRESHOLD)

    // The same delta (positive) no longer counts as pushing into the north pole.
    expect(detectPoleCrossing(phiAfter, delta)).toBeNull()

    // Continued drag increases phi — away from 0, down the far side.
    controls.setPolarAngle(phiAfter + 0.4)
    const phiMoved = controls.getPolarAngle()
    expect(phiMoved).toBeGreaterThan(phiAfter + 0.35)
    expect(detectPoleCrossing(phiMoved, delta)).toBeNull()
  })
})
