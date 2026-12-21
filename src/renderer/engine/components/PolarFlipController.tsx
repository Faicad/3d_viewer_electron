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
 * This component detects when the user is stuck at a pole and takes over
 * with an unclamped spherical coordinate system, allowing continuous
 * rotation past the pole.  Once away from the pole, OrbitControls resumes.
 */

const POLE_THRESHOLD = 0.3 // ≈ 17°

export default function PolarFlipController() {
  const { controls, camera } = useThree()

  // Store controls in a ref so we can mutate its properties inside
  // useFrame/useEffect without triggering react-hooks/immutability lint.
  const controlsRef = useRef<OrbitControlsImpl | null>(null)

  // Pointer tracking
  const isDraggingRef = useRef(false)
  const lastPointerYRef = useRef(0)
  const verticalDeltaRef = useRef(0)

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

  // Sync controls to ref whenever it changes.
  useEffect(() => {
    controlsRef.current = controls as OrbitControlsImpl | null
  }, [controls])

  // Detect the world up axis.
  useEffect(() => {
    const upY = Math.abs(camera.up.y)
    const upZ = Math.abs(camera.up.z)
    worldUpRef.current.set(0, upY > upZ ? 1 : 0, upY > upZ ? 0 : 1)
    isUpFlippedRef.current = false
  }, [camera])

  // Track pointer state and vertical movement.
  useEffect(() => {
    const orbitControls = controlsRef.current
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
      verticalDeltaRef.current += -2 * Math.PI * dy / dom.clientHeight
    }

    const onUp = () => {
      isDraggingRef.current = false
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

    const polar = orbitControls.getPolarAngle()
    const azimuth = orbitControls.getAzimuthalAngle()
    const target = orbitControls.target
    const worldUp = worldUpRef.current

    const nearNorthPole = polar < POLE_THRESHOLD
    const nearSouthPole = polar > Math.PI - POLE_THRESHOLD
    const nearPole = nearNorthPole || nearSouthPole

    const deltaPhi = verticalDeltaRef.current
    verticalDeltaRef.current = 0

    // Enter manual mode when near a pole and the user is dragging.
    if (!inManualModeRef.current && isDraggingRef.current && nearPole && Math.abs(deltaPhi) > 0.0001) {
      inManualModeRef.current = true
      manualPhiRef.current = polar
      manualThetaRef.current = azimuth
      radiusRef.current = camera.position.distanceTo(target)
      isUpFlippedRef.current = camera.up.dot(worldUp) < 0
      orbitControls.enableRotate = false
    }

    if (inManualModeRef.current) {
      manualPhiRef.current += deltaPhi

      const phi = manualPhiRef.current
      const theta = manualThetaRef.current
      const r = radiusRef.current

      // Flip camera.up when cos(phi) changes sign to prevent mirroring.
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
    const orbitControls = controlsRef.current
    if (orbitControls) orbitControls.enableRotate = true
  }, [controls])

  return null
}
