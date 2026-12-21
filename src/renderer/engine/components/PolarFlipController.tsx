import { useThree, useFrame } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'

/**
 * Enables free 360° vertical camera rotation.
 *
 * OrbitControls clamps the polar angle φ to `[0, π]`.  When the camera
 * reaches a pole (φ ≈ 0 or π), it sticks — the user cannot rotate
 * further vertically.
 *
 * ## Solution
 *
 * This component listens to `pointermove` on the canvas (bubble phase,
 * after OrbitControls) to track the user's vertical drag delta.  When
 * the camera is near a pole and the user is still dragging vertically,
 * it takes over with its own unclamped φ that can go beyond `[0, π]`.
 *
 * The unclamped φ is used to compute the camera position via the
 * standard spherical-to-cartesian formula.  When φ crosses 0 or π,
 * sin(φ) naturally changes sign (camera moves to the opposite
 * horizontal side) and `camera.up` is flipped to prevent mirroring.
 *
 * Once the camera is away from the pole, OrbitControls resumes normal
 * operation.
 *
 * ## Why this approach works (verified by unit tests)
 *
 * - `sin(φ)` changing sign at pole crossings is the CORRECT behavior:
 *   it places the camera on the opposite side, which is what continuous
 *   360° rotation requires.
 * - `camera.up` must be flipped on each crossing to prevent image
 *   mirroring (verified by testing camera right-vector orientation).
 * - OrbitControls' `acos`-based φ recomputation would normally fight
 *   this, but once we set the camera position and call `update()`,
 *   OrbitControls accepts the new position and only clamps the
 *   *delta* going forward — which we handle by staying in manual mode
 *   until we're clear of the pole.
 */

const POLE_THRESHOLD = 0.3 // ≈ 17° — when to enter/exit manual mode

export default function PolarFlipController() {
  const { controls, camera } = useThree()

  // Pointer tracking
  const isDraggingRef = useRef(false)
  const lastPointerYRef = useRef(0)
  const verticalDeltaRef = useRef(0) // accumulated vertical drag since last frame

  // Manual mode state
  const inManualModeRef = useRef(false)
  const manualPhiRef = useRef(0)
  const manualThetaRef = useRef(0)
  const radiusRef = useRef(0)
  const isUpFlippedRef = useRef(false)
  const worldUpRef = useRef(new THREE.Vector3(0, 1, 0))

  // Reusable temporaries
  const _offset = new THREE.Vector3()
  const _quat = new THREE.Quaternion()
  const _quatInverse = new THREE.Quaternion()
  const _yUp = new THREE.Vector3(0, 1, 0)

  // Detect the world up axis.
  useEffect(() => {
    const upY = Math.abs(camera.up.y)
    const upZ = Math.abs(camera.up.z)
    worldUpRef.current.set(0, upY > upZ ? 1 : 0, upY > upZ ? 0 : 1)
    isUpFlippedRef.current = false
  }, [camera])

  // Track pointer state and vertical movement.
  useEffect(() => {
    const orbitControls = controls as OrbitControlsImpl | null
    if (!orbitControls?.domElement) return
    const dom = orbitControls.domElement

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      isDraggingRef.current = true
      lastPointerYRef.current = e.clientY
    }

    const onMove = (e: PointerEvent) => {
      if (!isDraggingRef.current) return
      const dy = e.clientY - lastPointerYRef.current
      lastPointerYRef.current = e.clientY
      // Accumulate vertical delta.  Positive dy = drag down = phi increases
      // (same convention as OrbitControls: rotateUp uses -dy).
      // OrbitControls: rotateUp(2π * dy / clientHeight)
      // So deltaPhi = -2π * dy / clientHeight
      verticalDeltaRef.current += -2 * Math.PI * dy / dom.clientHeight
    }

    const onUp = () => {
      isDraggingRef.current = false
      // Don't exit manual mode immediately — let useFrame decide based on polar angle.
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
    const orbitControls = controls as OrbitControlsImpl | null
    if (!orbitControls || !orbitControls.enabled) return

    const polar = orbitControls.getPolarAngle()
    const azimuth = orbitControls.getAzimuthalAngle()
    const target = orbitControls.target
    const worldUp = worldUpRef.current

    const nearNorthPole = polar < POLE_THRESHOLD
    const nearSouthPole = polar > Math.PI - POLE_THRESHOLD
    const nearPole = nearNorthPole || nearSouthPole

    // Read and reset the accumulated vertical delta from pointer events.
    const deltaPhi = verticalDeltaRef.current
    verticalDeltaRef.current = 0

    // Enter manual mode when near a pole and the user is dragging.
    if (!inManualModeRef.current && isDraggingRef.current && nearPole && Math.abs(deltaPhi) > 0.0001) {
      inManualModeRef.current = true
      manualPhiRef.current = polar
      manualThetaRef.current = azimuth
      radiusRef.current = camera.position.distanceTo(target)
      isUpFlippedRef.current = camera.up.dot(worldUp) < 0
      // Disable OrbitControls rotation so it doesn't fight with our manual rotation.
      // Zoom and pan are unaffected.
      orbitControls.enableRotate = false
    }

    if (inManualModeRef.current) {
      // Apply the user's drag to our unclamped phi.
      manualPhiRef.current += deltaPhi

      const phi = manualPhiRef.current
      const theta = manualThetaRef.current
      const r = radiusRef.current

      // Flip camera.up when cos(phi) changes sign (camera crosses the
      // equator in Y-up space).  This prevents image mirroring.
      // cos(phi) > 0 → camera above → up = worldUp
      // cos(phi) < 0 → camera below → up = -worldUp
      const shouldBeFlipped = Math.cos(phi) < 0

      if (shouldBeFlipped !== isUpFlippedRef.current) {
        isUpFlippedRef.current = shouldBeFlipped
        camera.up.copy(worldUp).multiplyScalar(shouldBeFlipped ? -1 : 1)
      }

      // Compute offset in Y-up space from unclamped spherical coords.
      const sinPhi = Math.sin(phi)
      _offset.set(
        r * sinPhi * Math.sin(theta),
        r * Math.cos(phi),
        r * sinPhi * Math.cos(theta),
      )

      // Transform from Y-up space to world space.
      _quat.setFromUnitVectors(camera.up, _yUp)
      _quatInverse.copy(_quat).invert()
      _offset.applyQuaternion(_quatInverse)

      camera.position.copy(target).add(_offset)
      camera.lookAt(target)
      orbitControls.update()

      // Exit manual mode if we're safely away from both poles.
      const newPolar = orbitControls.getPolarAngle()
      if (!isDraggingRef.current || (newPolar > POLE_THRESHOLD && newPolar < Math.PI - POLE_THRESHOLD)) {
        inManualModeRef.current = false
        orbitControls.enableRotate = true
      }
    }
  })

  // Reset on controls change.
  useEffect(() => {
    inManualModeRef.current = false
    const orbitControls = controls as OrbitControlsImpl | null
    if (orbitControls) orbitControls.enableRotate = true
  }, [controls])

  return null
}
