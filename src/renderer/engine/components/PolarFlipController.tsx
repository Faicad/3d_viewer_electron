import { useThree, useFrame } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { applyPoleTurnover } from '../lib/polarTurnover'

/**
 * Enables continuous 360° vertical camera rotation ("turnover"), matching
 * the approach used by mature viewers (e.g. Verge3D's `enableTurnover`).
 *
 * HOW this works (verified in the real app — see ../lib/polarTurnover.ts):
 *   OrbitControls clamps phi into [1e-6, π − 1e-6] and re-derives its basis
 *   from `camera.up` on every `update()`. So we let the camera physically
 *   reach a pole, and ONLY THEN flip `camera.up` and mirror the position's
 *   tiny perpendicular offset across the pole axis. The next `update()` reads
 *   the same physical point in the flipped basis (phi' = π − phi,
 *   theta' = theta + π); the 180° lookAt roll from the flipped up cancels the
 *   roll of crossing the meridian, so the orientation is continuous and the
 *   continued drag descends the opposite side of the pole.
 *
 *   Flipping while still away from the pole snaps the whole view 180° in one
 *   frame and reverses the drag direction (bounces back down the same side);
 *   that was the bug in the previous implementation.
 *
 *   This runs in the default useFrame priority (after the OrbitControls
 *   update at -1) and does NOT call update() itself: an extra update() in the
 *   flip frame would apply the damping delta a second time.
 */

export default function PolarFlipController() {
  const { controls, camera } = useThree()

  const controlsRef = useRef<OrbitControlsImpl | null>(null)

  // Pointer tracking — only used to know the *direction* the user is still
  // pushing at the pole. We never move the camera ourselves.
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

    applyPoleTurnover(
      camera,
      orbitControls.target,
      orbitControls.getPolarAngle(),
      delta,
    )
  })

  return null
}
