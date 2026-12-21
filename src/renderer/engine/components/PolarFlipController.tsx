import { useThree } from '@react-three/fiber'
import { useFrame } from '@react-three/fiber'
import { useRef, useEffect } from 'react'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'

/**
 * Enables free 360° vertical camera rotation by detecting when OrbitControls
 * reaches a pole (polar angle ≈ 0 or π) and seamlessly flipping through it.
 *
 * ## How it works
 *
 * OrbitControls clamps the polar angle φ to `[0, π]`.  When the camera
 * reaches φ ≈ 0 (top) or φ ≈ π (bottom), it "sticks" — the user cannot
 * rotate further vertically.
 *
 * This component uses a `useFrame` hook to monitor the polar angle every
 * frame.  When it detects that:
 *   - The polar angle is very close to a pole (within `POLE_EPS`),
 *   - AND the camera is still being dragged (pointer is down),
 *
 * it performs a **pole flip**:
 *   1. Flip `camera.up` (negate it) so the image stays right-side-up.
 *   2. Reflect the camera position through the horizontal plane (perp to
 *      the world up axis, passing through the orbit target).  This maps
 *      φ from ~0 to ~π (or vice versa) without any visible jump — the
 *      camera ends up on the opposite side of the target at the same
 *      distance, looking at the target from "underneath".
 *   3. The combination of (flipped up + reflected position) makes the
 *      next drag in the same direction continue smoothly past the pole.
 *
 * The user perceives continuous 360° vertical rotation.  Horizontal
 * rotation, zoom, pan, and damping all continue to work via OrbitControls.
 *
 * ## Why useFrame instead of patching update()?
 *
 * Patching `update()` is fragile because OrbitControls recalculates
 * spherical from the camera position every frame, so we can't easily
 * inject a "phi beyond π" value.  Using `useFrame` to detect crossings
 * and adjust position + up *after* update() runs is simpler and more
 * robust.
 */

const POLE_EPS = 0.12 // ≈ 7° — close enough to the pole to trigger a flip

export default function PolarFlipController() {
  const { controls, camera } = useThree()
  const isPatchedRef = useRef(false)
  const isPointerDownRef = useRef(false)
  const prevPolarRef = useRef<number | null>(null)
  const worldUpRef = useRef(new THREE.Vector3(0, 1, 0))

  // Track pointer state to know when the user is actively dragging.
  useEffect(() => {
    const orbitControls = controls as OrbitControlsImpl | null
    if (!orbitControls) return

    const dom = orbitControls.domElement
    if (!dom) return

    const onDown = () => { isPointerDownRef.current = true }
    const onUp = () => { isPointerDownRef.current = false }

    dom.addEventListener('pointerdown', onDown)
    window.addEventListener('pointerup', onUp)

    return () => {
      dom.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onUp)
    }
  }, [controls])

  // Detect the world up axis from the scene/camera config.
  useEffect(() => {
    const upY = Math.abs(camera.up.y)
    const upZ = Math.abs(camera.up.z)
    worldUpRef.current.set(0, upY > upZ ? 1 : 0, upY > upZ ? 0 : 1)
  }, [camera])

  useFrame(() => {
    const orbitControls = controls as OrbitControlsImpl | null
    if (!orbitControls || !orbitControls.enabled) return

    const polar = orbitControls.getPolarAngle()
    const prevPolar = prevPolarRef.current

    // Only attempt a flip while the user is actively dragging.
    if (!isPointerDownRef.current) {
      prevPolarRef.current = polar
      return
    }

    if (prevPolar === null) {
      prevPolarRef.current = polar
      return
    }

    // Detect if we're at a pole and the user is pushing further into it.
    // "Pushing further" means: polar is decreasing toward 0, or increasing
    // toward π.  We check the trend from the previous frame.
    const atNorthPole = polar < POLE_EPS
    const atSouthPole = polar > Math.PI - POLE_EPS
    const pushingIntoPole =
      (atNorthPole && polar <= prevPolar) ||
      (atSouthPole && polar >= prevPolar)

    if (pushingIntoPole) {
      const worldUp = worldUpRef.current
      const target = orbitControls.target

      // 1. Flip camera.up
      camera.up.negate()

      // 2. Reflect camera position through the horizontal plane
      //    (perpendicular to worldUp, passing through target).
      //    offset' = offset - 2 * (offset · worldUp) * worldUp
      const offset = camera.position.clone().sub(target)
      const dot = offset.dot(worldUp)
      offset.addScaledVector(worldUp, -2 * dot)
      camera.position.copy(target).add(offset)

      // 3. Sync OrbitControls' internal state by calling update().
      //    OrbitControls will recompute spherical from the new position.
      orbitControls.update()
    }

    prevPolarRef.current = polar
  })

  // Reset state when controls change
  useEffect(() => {
    isPatchedRef.current = true
    prevPolarRef.current = null
  }, [controls])

  return null
}
