// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three-stdlib'
import { flipUp, canonicalUp, detectPoleCrossing, nudgeOffPole, POLE_THRESHOLD } from '../lib/polarTurnover'

/**
 * Guards against double-flip jitter: after flipping at a pole, the SAME drag
 * direction must NOT be detected as a crossing again on the following frames.
 * If it were, the camera would flip back and forth every frame at the pole.
 *
 * Key fact: after flipping up, the same world position reads as phi ≈ π−φ.
 * The user's continuing drag now moves phi AWAY from the new pole, so
 * detectPoleCrossing (which requires |phi−pole| < threshold AND pushing
 * further into the pole) must return null.
 */

function makeDom(): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: 800, configurable: true })
  return el
}

describe('turnover does not double-flip', () => {
  it('no repeated crossing while continuing the drag after a north flip', () => {
    const dom = makeDom()
    document.body.appendChild(dom)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.copy(canonicalUp('y'))
    camera.position.set(0.05, 10, 0)
    const controls = new OrbitControls(camera, dom)
    controls.target.set(0, 0, 0)
    controls.enableDamping = false
    controls.update()

    // North crossing with an upward push (delta < 0).
    const delta = -0.02
    expect(detectPoleCrossing(controls.getPolarAngle(), delta)).toBe('north')

    camera.up.copy(flipUp(camera.up))
    camera.position.copy(nudgeOffPole(camera.position, controls.target, camera.up))
    controls.update()

    // Now near the south pole in the flipped frame. The continuing push is
    // still toward decreasing phi — moving away from the south pole.
    const phiAfter = controls.getPolarAngle()
    expect(phiAfter).toBeGreaterThan(Math.PI - POLE_THRESHOLD)
    expect(detectPoleCrossing(phiAfter, delta)).toBeNull()

    // Simulate the drag continuing: phi decreases away from the pole.
    controls.setPolarAngle(phiAfter - 0.4)
    const phiMoved = controls.getPolarAngle()
    expect(phiMoved).toBeLessThan(phiAfter)
    expect(detectPoleCrossing(phiMoved, delta)).toBeNull()
  })

  it('south flip then continuing drag does not re-trigger', () => {
    const dom = makeDom()
    document.body.appendChild(dom)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.copy(canonicalUp('y'))
    camera.position.set(0.05, -10, 0) // south pole
    const controls = new OrbitControls(camera, dom)
    controls.target.set(0, 0, 0)
    controls.enableDamping = false
    controls.update()

    // South crossing with a downward push (delta > 0 increases phi).
    const delta = 0.02
    expect(controls.getPolarAngle()).toBeGreaterThan(Math.PI - POLE_THRESHOLD)
    expect(detectPoleCrossing(controls.getPolarAngle(), delta)).toBe('south')

    camera.up.copy(flipUp(camera.up))
    camera.position.copy(nudgeOffPole(camera.position, controls.target, camera.up))
    controls.update()

    const phiAfter = controls.getPolarAngle()
    expect(phiAfter).toBeLessThan(POLE_THRESHOLD)
    // Continuing downward push (delta > 0) increases phi away from north pole.
    expect(detectPoleCrossing(phiAfter, delta)).toBeNull()
  })
})
