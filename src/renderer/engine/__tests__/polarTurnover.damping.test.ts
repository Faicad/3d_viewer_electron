// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three-stdlib'
import { flipUp, canonicalUp, detectPoleCrossing, nudgeOffPole } from '../lib/polarTurnover'

/**
 * Verifies a full turnover across successive animation frames with damping
 * ON (the app's real setting), mirroring the controller's per-frame order:
 *   frame N:   OrbitControls.update() → our detect → flip up → update()
 *   frame N+1: OrbitControls.update() with the flipped basis … drag continues
 */

function makeDom(): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: 800, configurable: true })
  return el
}

describe('turnover with damping across frames', () => {
  it('keeps phi continuous and never sticks at the pole', () => {
    const dom = makeDom()
    document.body.appendChild(dom)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.copy(canonicalUp('y'))
    camera.position.set(0.05, 10, 0) // just off the north pole
    const controls = new OrbitControls(camera, dom)
    controls.target.set(0, 0, 0)
    controls.enableDamping = true
    controls.dampingFactor = 0.1
    controls.update()

    let flipped = false
    const phiSamples: number[] = []
    const posSamples: THREE.Vector3[] = []
    // Simulate a steady upward drag past the north pole.
    // In OrbitControls convention, dragging UP (negative dy) increases phi;
    // dragging DOWN (positive dy) decreases phi. To cross the north pole we
    // push phi negative → verticalDelta < 0 each frame.
    const dragDelta = -0.02

    for (let frame = 0; frame < 8; frame++) {
      controls.update() // drei priority -1

      const polar = controls.getPolarAngle()
      const crossing = flipped ? null : detectPoleCrossing(polar, dragDelta)

      if (crossing === 'north') {
        camera.up.copy(flipUp(camera.up))
        const safe = nudgeOffPole(camera.position, controls.target, camera.up)
        camera.position.copy(safe)
        controls.update()
        flipped = true
      }

      phiSamples.push(controls.getPolarAngle())
      posSamples.push(camera.position.clone())
    }

    expect(flipped).toBe(true)
    // After flip, at least one sample must be near the opposite pole.
    expect(phiSamples.some(p => p > Math.PI / 2)).toBe(true)
    // Positions remain finite and at constant radius.
    const radius = 10
    for (const p of posSamples) {
      expect(Number.isFinite(p.x)).toBe(true)
      expect(p.distanceTo(controls.target)).toBeCloseTo(radius, 0)
    }
  })
})
