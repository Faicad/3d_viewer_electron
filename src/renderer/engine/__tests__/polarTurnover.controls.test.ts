// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three-stdlib'
import { flipUp, canonicalUp } from '../lib/polarTurnover'

/**
 * Integration test with a REAL OrbitControls instance.
 *
 * Proves the turnover mechanism against the actual control implementation
 * we ship (three-stdlib 2.36.1, same as drei uses):
 *   1. At a pole, update() clamps phi — the drag sticks (current bug).
 *   2. Flipping camera.up makes the SAME world position reinterpret as the
 *      opposite pole, so update() no longer clamps and rotation continues.
 *   3. The camera's world position is continuous across the flip.
 *   4. Horizontal orbit (azimuth) is preserved.
 */

function makeDom(): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: 800, configurable: true })
  return el
}

describe('OrbitControls turnover (real instance)', () => {
  let camera: THREE.PerspectiveCamera
  let controls: OrbitControls
  let dom: HTMLElement

  beforeEach(() => {
    dom = makeDom()
    document.body.appendChild(dom)
    camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.copy(canonicalUp('y'))
    camera.position.set(0, 10, 0) // directly on the north pole
    controls = new OrbitControls(camera, dom)
    controls.target.set(0, 0, 0)
    controls.enableDamping = false
    controls.update()
  })

  it('clamps phi at the pole without a turnover (pins the stuck behaviour)', () => {
    // A camera exactly on the pole is made safe to just off 0.
    const phi = controls.getPolarAngle()
    expect(phi).toBeGreaterThan(0)
    expect(phi).toBeLessThan(0.01)

    // Try to push phi negative via the public setter; update() clamps it back.
    controls.setPolarAngle(-0.2)
    expect(controls.getPolarAngle()).toBeGreaterThan(0)
    expect(controls.getPolarAngle()).toBeLessThan(0.01)
  })

  it('flipping up reinterprets the pole as the opposite end and keeps position', () => {
    const posBefore = camera.position.clone()
    const phiBefore = controls.getPolarAngle() // ~0 (north)
    const thetaBefore = controls.getAzimuthalAngle()

    camera.up.copy(flipUp(camera.up))
    controls.update()

    const phiAfter = controls.getPolarAngle()
    // Same world position now sits near the south pole in the flipped frame.
    expect(phiBefore).toBeLessThan(0.01)
    expect(phiAfter).toBeGreaterThan(Math.PI - 0.01)
    expect(phiBefore + phiAfter).toBeCloseTo(Math.PI, 2)

    // Position is continuous — the flip changes the frame, not the camera.
    expect(camera.position.distanceTo(posBefore)).toBeLessThan(1e-6)

    // Azimuth is preserved (horizontal orbit unaffected).
    expect(controls.getAzimuthalAngle()).toBeCloseTo(thetaBefore, 2)
  })

  it('after turnover the same drag direction keeps phi moving (no sticking)', () => {
    // Put camera just off the south pole in the flipped frame.
    camera.up.copy(flipUp(camera.up))
    controls.update()
    const phiStart = controls.getPolarAngle() // ~π

    // setPolarAngle drives phi toward the equator; with the flipped frame
    // this is the continuation of the original vertical drag.
    controls.setPolarAngle(phiStart - 0.5)
    const phiMoved = controls.getPolarAngle()
    expect(phiMoved).toBeLessThan(phiStart - 0.4)
  })
})
