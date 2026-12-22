// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three-stdlib'
import { applyPoleTurnover } from '../lib/polarTurnover'

/**
 * Full-pipeline turnover test with a REAL OrbitControls instance, real
 * pointer events and damping ON (the app's actual settings).
 *
 * Frame order mirrors the app:
 *   pointermove → OrbitControls.rotateUp + update()
 *   frame:  OrbitControls.update() (drei priority -1)
 *        →  applyPoleTurnover()     (controller, default priority)
 *
 * Pins the real-app bugs that the previous implementation had:
 *   - old: camera.up flipped at phi ≈ 0.3 rad → the camera orientation jumped
 *     by π (180°, full-image snap) in a single frame, then the drag bounced
 *     back down the same meridian (never reaching the back side).
 *   - now: the camera physically reaches the pole first, then flips up and
 *     mirrors across the pole axis. Orientation stays continuous, radius
 *     stays constant, and the camera continues OVER the pole to the far side.
 */

function makeDom(): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: 800, configurable: true })
  // jsdom lacks pointer capture APIs used by OrbitControls on pointerup.
  ;(el as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {}
  ;(el as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {}
  document.body.appendChild(el)
  return el
}

function firePointer(el: HTMLElement, type: string, clientY: number, clientX = 400, button = 0): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: 'mouse' })
  Object.defineProperty(event, 'isPrimary', { value: true })
  el.dispatchEvent(event)
}

function quatAngle(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)
  return 2 * Math.acos(Math.min(1, dot))
}

const doms: HTMLElement[] = []
afterEach(() => {
  doms.splice(0).forEach((d) => d.remove())
})

describe('turnover with damping across frames (real OrbitControls)', () => {
  it('crosses the north pole and continues to the back side with no orientation jump', () => {
    const dom = makeDom()
    doms.push(dom)

    const RADIUS = 10
    const target = new THREE.Vector3(0, 0, 0)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
    camera.up.set(0, 1, 0) // canonical Y-up (app default for GLTF)
    // Start at phi = 45° on the front side (+Z), theta = 0.
    camera.position.set(0, RADIUS * Math.cos(Math.PI / 4), RADIUS * Math.sin(Math.PI / 4))

    const controls = new OrbitControls(camera, dom)
    controls.target.copy(target)
    controls.enableDamping = true
    controls.dampingFactor = 0.05 // three-stdlib default, used by the app
    controls.update()

    const rect = { height: dom.clientHeight }

    // Real drag: pointer down, then move down (dy > 0 → phi decreases → north pole).
    let clientY = 200
    firePointer(dom, 'pointerdown', clientY, 400, 0)

    const frames: Array<{
      quat: THREE.Quaternion
      pos: THREE.Vector3
      upY: number
      polar: number
      radius: number
    }> = []
    let verticalDelta = 0 // what PolarFlipController accumulates from pointermove

    const record = () => {
      frames.push({
        quat: camera.quaternion.clone(),
        pos: camera.position.clone(),
        upY: camera.up.y,
        polar: controls.getPolarAngle(),
        radius: camera.position.distanceTo(controls.target),
      })
    }
    record()

    const FRAME_DY = 4 // px per frame
    let flipFrame = -1
    let polarBeforeFlip = -1
    for (let frame = 0; frame < 115; frame++) {
      clientY += FRAME_DY
      firePointer(dom, 'pointermove', clientY, 400, 0)
      // Same arithmetic as PolarFlipController's pointermove listener.
      verticalDelta -= (2 * Math.PI * FRAME_DY) / rect.height

      // drei OrbitControls useFrame (priority -1)
      controls.update()
      // PolarFlipController useFrame (default priority)
      const polarNow = controls.getPolarAngle()
      const crossing = applyPoleTurnover(
        camera,
        controls.target,
        polarNow,
        verticalDelta,
      )
      verticalDelta = 0

      record()
      if (crossing && flipFrame === -1) {
        flipFrame = frames.length - 1
        polarBeforeFlip = polarNow
      }
    }
    firePointer(dom, 'pointerup', clientY, 400, 0)

    // A real turnover happened exactly once while pushing through the north pole.
    expect(flipFrame).toBeGreaterThan(0)

    // The camera reached the pole first (makeSafe epsilon), NOT 17° early.
    expect(polarBeforeFlip).toBeLessThan(1e-4)
    expect(polarBeforeFlip).toBeGreaterThan(0)
    // After the flip the same position reads as the far end (phi ≈ π) on the
    // next OrbitControls.update() (the controller deliberately does not call
    // update() itself — doing so double-applied the damped delta).
    expect(frames[flipFrame + 1].polar).toBeGreaterThan(Math.PI - 0.06)

    // Orientation continuity: no 180° snap. The old buggy behaviour gave a
    // per-frame quaternion delta of π at the flip; here every frame stays
    // within a normal drag step.
    const quatSteps: number[] = []
    const posSteps: number[] = []
    for (let i = 1; i < frames.length; i++) {
      quatSteps.push(quatAngle(frames[i - 1].quat, frames[i].quat))
      posSteps.push(frames[i].pos.distanceTo(frames[i - 1].pos))
    }
    const maxQuatStep = Math.max(...quatSteps)
    expect(maxQuatStep).toBeLessThan(0.15) // wrong would be ≈ π (3.14)
    expect(quatSteps[flipFrame - 1]).toBeLessThan(0.15)

    // No position jump at the flip frame either.
    const maxPosStep = Math.max(...posSteps)
    expect(maxPosStep).toBeLessThan(0.6) // radius 10 × ~0.03 rad per frame
    expect(posSteps[flipFrame - 1]).toBeLessThan(0.6)

    // Radius is constant on every frame (object apparent size does not change).
    for (const f of frames) {
      expect(f.radius).toBeCloseTo(RADIUS, 6)
    }

    // Camera actually passed OVER the pole to the back side: world z starts
    // positive (front), goes to negative z after the flip and keeps going,
    // and the camera descends past the equator on the back side (y < target y).
    expect(frames[0].pos.z).toBeGreaterThan(0)
    const zAfterFlip = frames[flipFrame].pos.z
    expect(zAfterFlip).toBeLessThan(0)
    // Passed the back equator (z = −RADIUS) and came down below the target.
    expect(Math.min(...frames.map((f) => f.pos.z))).toBeLessThan(-RADIUS * 0.95)
    expect(frames[frames.length - 1].pos.y).toBeLessThan(0)

    // Up flipped exactly once → no double-flip jitter.
    const flipCount = frames.filter((f, i) => i > 0 && Math.sign(f.upY) !== Math.sign(frames[i - 1].upY)).length
    expect(flipCount).toBe(1)
  })
})
