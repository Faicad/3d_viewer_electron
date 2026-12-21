import { useThree } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'

/**
 * Enables free 360° up/down camera rotation by bypassing OrbitControls' polar
 * angle clamp near the poles.
 *
 * OrbitControls uses a spherical coordinate system where the polar angle φ is
 * limited to [0, π].  When the camera reaches a pole (φ ≈ 0 or φ ≈ π) the user
 * cannot rotate further vertically — the view "sticks" at top or bottom.
 *
 * This component installs a **capture-phase** `pointermove` listener on
 * `document` that fires *before* OrbitControls' own listener.  When the camera
 * is near a pole and the user is dragging vertically:
 *
 *   1. The event is consumed (`stopImmediatePropagation`) so OrbitControls
 *      doesn't clamp it.
 *   2. The vertical drag is applied as a quaternion rotation of the camera
 *      position around the target — no polar angle clamp involved.
 *   3. `camera.up` is flipped when the camera crosses the pole so the image
 *      doesn't mirror.
 *
 * When the camera is **not** near a pole, the listener does nothing and
 * OrbitControls handles the event normally — preserving horizontal rotation,
 * damping, zoom, and pan.
 *
 * **Limitation**: while the camera is in the polar region, horizontal drag is
 * also handled by this component (quaternion rotation around the world up axis)
 * rather than by OrbitControls.  This is necessary because
 * `stopImmediatePropagation` prevents OrbitControls from seeing the event at
 * all.  The horizontal rotation is equivalent but bypasses OrbitControls'
 * azimuth clamping (which is unrestricted by default, so behaviour is
 * identical).
 */

const POLE_THRESHOLD = 0.22 // ≈ 12.6° — width of the polar region

export default function PolarFlipController() {
  const { controls, camera, gl } = useThree()
  const isDraggingRef = useRef(false)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)

  // Reusable temporaries
  const _offset = new THREE.Vector3()
  const _up = new THREE.Vector3()
  const _quat = new THREE.Quaternion()
  const _right = new THREE.Vector3()
  const _viewDir = new THREE.Vector3()
  const _worldUp = new THREE.Vector3()

  useEffect(() => {
    const dom = gl.domElement

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      isDraggingRef.current = true
      lastPointerRef.current = { x: e.clientX, y: e.clientY }
    }

    const onPointerUp = () => {
      isDraggingRef.current = false
      lastPointerRef.current = null
    }

    const onPointerMoveCapture = (e: PointerEvent) => {
      if (!isDraggingRef.current) return

      const orbitControls = controls as OrbitControlsImpl | null
      if (!orbitControls || !orbitControls.enabled) return

      const last = lastPointerRef.current
      lastPointerRef.current = { x: e.clientX, y: e.clientY }
      if (!last) return

      const target = orbitControls.target
      const dx = e.clientX - last.x
      const dy = e.clientY - last.y

      // Compute current φ (same as OrbitControls does internally).
      _offset.copy(camera.position).sub(target)
      _up.set(0, 1, 0)
      _quat.setFromUnitVectors(camera.up, _up)
      _offset.applyQuaternion(_quat)
      const radius = _offset.length()
      if (radius < 1e-8) return
      const phi = Math.acos(THREE.MathUtils.clamp(_offset.y / radius, -1, 1))

      const nearPole = phi < POLE_THRESHOLD || phi > Math.PI - POLE_THRESHOLD
      if (!nearPole) return

      // We're in the polar region — intercept the event.
      e.stopImmediatePropagation()

      const angleY = 2 * Math.PI * dy / dom.clientHeight
      const angleX = 2 * Math.PI * dx / dom.clientHeight

      _viewDir.copy(camera.position).sub(target).normalize()

      // --- Vertical rotation (around camera's right axis) ---
      if (Math.abs(angleY) > 1e-6) {
        _right.crossVectors(_viewDir, camera.up)
        if (_right.lengthSq() < 1e-8) {
          _right.set(1, 0, 0)
        }
        _right.normalize()

        _offset.copy(camera.position).sub(target)
        const oldDotUp = _viewDir.dot(camera.up)
        _offset.applyAxisAngle(_right, angleY)
        const newViewDir = _offset.clone().normalize()
        const newDotUp = newViewDir.dot(camera.up)

        // Flip up when crossing the pole.
        if (oldDotUp > 0 !== newDotUp > 0) {
          camera.up.negate()
        }

        camera.position.copy(target).add(_offset)
      }

      // --- Horizontal rotation (around world up axis) ---
      if (Math.abs(angleX) > 1e-6) {
        _worldUp.copy(camera.up)
        _offset.copy(camera.position).sub(target)
        _offset.applyAxisAngle(_worldUp, angleX)
        camera.position.copy(target).add(_offset)
      }

      orbitControls.update()
    }

    dom.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    // Capture phase on document — fires before OrbitControls' bubble-phase listener.
    document.addEventListener('pointermove', onPointerMoveCapture, true)

    return () => {
      dom.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointermove', onPointerMoveCapture, true)
    }
  }, [controls, camera, gl])

  return null
}
