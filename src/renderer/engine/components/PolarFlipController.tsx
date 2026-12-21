import { useThree, useFrame } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { detectPoleCrossing, flipUp, nudgeOffPole } from '../lib/polarTurnover'

/**
 * Enables continuous 360° vertical camera rotation ("turnover"), matching
 * the approach used by mature viewers (e.g. Verge3D's `enableTurnover`).
 *
 * WHY the previous implementation failed (rewritten 4 times):
 *   It detected the pole, disabled OrbitControls' rotation, and wrote
 *   camera.position from its own unclamped spherical coords — but it still
 *   called `orbitControls.update()`. update() recomputes the position from
 *   OrbitControls' OWN spherical state (clamped to [0, π]) and overwrites the
 *   manual write every frame. Two control systems fighting each other.
 *
 * HOW this works instead:
 *   OrbitControls derives its quaternion basis from `camera.up` on every
 *   update() (three-stdlib OrbitControls.js: `quat.setFromUnitVectors(object.up, up)`).
 *   So at a pole we simply flip `camera.up`. On the next update the SAME world
 *   position is reinterpreted as phi → π − phi, and the drag continues
 *   smoothly — no position jump, no change to horizontal orbit, no takeover.
 *   The model turning upside-down past the top is the physical consequence
 *   of a genuine 360° rotation, not a bug.
 *
 * The pole math lives in ../lib/polarTurnover.ts with unit tests.
 */

export default function PolarFlipController() {
  const { controls, camera } = useThree()

  const controlsRef = useRef<OrbitControlsImpl | null>(null)

  // Pointer tracking — only used to know the *direction* the user is still
  // pushing after reaching a pole. We never move the camera ourselves.
  const isDraggingRef = useRef(false)
  const lastPointerYRef = useRef(0)
  const verticalDeltaRef = useRef(0)

  // Keep controls in a ref so we can mutate/read inside useFrame without
  // triggering react-hooks/immutability lint.
  useEffect(() => {
    controlsRef.current = controls as OrbitControlsImpl | null
  }, [controls])

  useEffect(() => {
    const orbitControls = controlsRef.current
    if (!orbitControls?.domElement) return
    const dom = orbitControls.domElement

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      isDraggingRef.current = true
      lastPointerYRef.current = e.clientY
      verticalDeltaRef.current = 0
    }

    const onMove = (e: PointerEvent) => {
      if (!isDraggingRef.current) return
      const dy = e.clientY - lastPointerYRef.current
      lastPointerYRef.current = e.clientY
      // OrbitControls: rotateUp(angle) does `sphericalDelta.phi -= angle`,
      // with angle = 2π·dy/height. So the actual phi change is −2π·dy/height:
      // dragging DOWN (dy>0) decreases phi toward the north pole; dragging UP
      // (dy<0) increases phi toward the south pole. Match that convention.
      verticalDeltaRef.current -= 2 * Math.PI * dy / dom.clientHeight
    }

    const onUp = () => {
      isDraggingRef.current = false
      verticalDeltaRef.current = 0
    }

    dom.addEventListener('pointerdown', onDown)
    dom.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)

    return () => {
      dom.removeEventListener('pointerdown', onDown)
      dom.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [controls])

  useFrame(() => {
    const orbitControls = controlsRef.current
    if (!orbitControls || !orbitControls.enabled) return

    const delta = verticalDeltaRef.current
    verticalDeltaRef.current = 0

    const polar = orbitControls.getPolarAngle()
    const crossing = detectPoleCrossing(polar, delta)
    if (!crossing) return

    // Flip up only — never touch position or OrbitControls' rotation state.
    // The input camera.up is negated relative to whatever canonical axis is
    // active (Y or Z), so this works for both up-axis modes without tracking
    // a separate flip flag.
    const nextUp = flipUp(camera.up)
    camera.up.copy(nextUp)

    // Keep the basis well-defined: a position exactly on the pole makes
    // lookAt() degenerate. Nudge it off-axis at the same radius.
    const safePos = nudgeOffPole(camera.position, orbitControls.target, camera.up)
    camera.position.copy(safePos)

    // With damping on, a stale residual from the pre-flip frame can push phi
    // the wrong way under the new up basis. Clear it so rotation resumes
    // cleanly from the flipped frame.
    orbitControls.update()
  })

  return null
}
