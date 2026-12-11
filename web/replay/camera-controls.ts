import type { CameraPose, CameraPreset, Stage3D } from '../../src/contracts/stage3d.ts'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
type Point = { x: number; y: number }

export function blendPose(a: CameraPose, b: CameraPose, fraction: number): CameraPose {
  const k = clamp(fraction, 0, 1)
  const smooth = k * k * (3 - 2 * k)
  const mix = (from: number, to: number) => from + (to - from) * smooth
  const arc = Math.atan2(Math.sin(b.azimuth - a.azimuth), Math.cos(b.azimuth - a.azimuth))
  return {
    distance: mix(a.distance, b.distance), elevation: mix(a.elevation, b.elevation),
    azimuth: a.azimuth + arc * smooth, fovDeg: mix(a.fovDeg, b.fovDeg),
    target: { x: mix(a.target.x, b.target.x), y: mix(a.target.y, b.target.y), z: mix(a.target.z, b.target.z) },
  }
}

type OrbitStage = Pick<Stage3D, 'getCamera' | 'setCamera'> & {
  getOrbitTarget?(): CameraPose['target'] | undefined
  setOrbitCamera?(pose: CameraPose, distanceScale?: number): void
}

export function bindCamera(canvas: HTMLCanvasElement, stage: OrbitStage, redraw: () => void, onManual: () => void) {
  let raf = 0
  let named: CameraPreset | null = 'hero'
  let lastPreset: CameraPreset = 'hero'
  let orbitScale = 1
  const points = new Map<number, Point>()
  function cancelTween() { cancelAnimationFrame(raf); raf = 0 }
  function stop() {
    if (!raf || !named) return
    cancelTween()
    stage.setCamera(named)
    redraw()
  }
  function preset(view: CameraPreset, reduced: boolean) {
    cancelTween()
    const origin = stage.getCamera()
    stage.setCamera(view)
    lastPreset = named = view
    orbitScale = 1
    if (reduced) { redraw(); return }
    const pose = stage.getCamera()
    stage.setCamera(origin)
    redraw()
    const start = performance.now()
    function frame(now: number) {
      const t = Math.min(1, (now - start) / 320)
      stage.setCamera(t >= 1 ? view : blendPose(origin, pose, t))
      redraw()
      raf = t < 1 ? requestAnimationFrame(frame) : 0
    }
    raf = requestAnimationFrame(frame)
  }
  function move(dx: number, dy: number, zoom: number, pan: boolean) {
    const pose = stage.getCamera()
    const fittedDistance = pose.distance / orbitScale
    cancelTween()
    if (pan) {
      const s = 2 * pose.distance * Math.tan(pose.fovDeg * Math.PI / 360) / Math.max(canvas.clientHeight, 1)
      const sin = Math.sin(pose.azimuth), cos = Math.cos(pose.azimuth)
      const depth = Math.sin(pose.elevation) * dy
      pose.target.x = clamp(pose.target.x - (cos * dx + sin * depth) * s, -20, 20)
      pose.target.z = clamp(pose.target.z + (sin * dx - cos * depth) * s, -20, 20)
      pose.target.y = clamp(pose.target.y + Math.cos(pose.elevation) * dy * s, -22, 55)
    } else if (dx || dy) {
      pose.target = stage.getOrbitTarget?.() ?? pose.target
      pose.azimuth -= dx * 0.008
      pose.elevation = clamp(pose.elevation + dy * 0.006, -0.16, Math.PI / 2)
    }
    named = null
    orbitScale = clamp(orbitScale * zoom, .5, 1.8)
    // A dolly stays on the current sightline. Recentring on the fixture
    // bounding box here also refits the camera and cancels the first zoom.
    pose.distance = fittedDistance * orbitScale
    if (stage.setOrbitCamera) stage.setOrbitCamera(pose, dx || dy ? orbitScale : undefined)
    else stage.setCamera(pose)
    onManual()
    redraw()
  }
  function down(e: PointerEvent) {
    if (e.button > 2 || points.size >= 2) return
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(e.pointerId)
    points.set(e.pointerId, { x: e.clientX, y: e.clientY })
  }
  function drag(e: PointerEvent) {
    const prev = points.get(e.pointerId)
    if (!prev) return
    const other = [...points].find(([id]) => id !== e.pointerId)?.[1]
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y
    if (other) {
      const before = Math.hypot(prev.x - other.x, prev.y - other.y)
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y)
      move(dx / 2, dy / 2, before > 2 && after > 2 ? before / after : 1, true)
    } else move(dx, dy, 1, e.shiftKey || !!(e.buttons & 6))
    prev.x = e.clientX
    prev.y = e.clientY
  }
  function up(e: PointerEvent) { points.delete(e.pointerId) }
  function wheel(e: WheelEvent) {
    // Only capture scrolling after the viewer has engaged with the stage.
    if (document.activeElement !== canvas) return
    e.preventDefault()
    move(0, 0, Math.exp(clamp(e.deltaY, -250, 250) * 0.0018), false)
  }
  function reset() {
    preset(lastPreset, true)
    canvas.dispatchEvent(new CustomEvent('camerapresetreset', { bubbles: true, detail: lastPreset }))
  }
  function keys(e: KeyboardEvent) {
    if (e.metaKey || e.altKey || e.ctrlKey) return
    const key = e.key.toLowerCase()
    if (key === 'r') { e.preventDefault(); reset(); return }
    if (!['w','a','s','d','+','=','-'].includes(key)) return
    e.preventDefault()
    move(key === 'a' ? 12 : key === 'd' ? -12 : 0, key === 'w' ? 12 : key === 's' ? -12 : 0,
      key === '+' || key === '=' ? 0.9 : key === '-' ? 1.1 : 1, e.shiftKey)
  }
  const events = new AbortController()
  const options = { signal: events.signal }
  canvas.addEventListener('pointerdown', down, options)
  canvas.addEventListener('pointermove', drag, options)
  canvas.addEventListener('lostpointercapture', up, options)
  canvas.addEventListener('pointercancel', up, options)
  canvas.addEventListener('pointerup', up, options)
  canvas.addEventListener('contextmenu', e => e.preventDefault(), options)
  canvas.addEventListener('dblclick', reset, options)
  canvas.addEventListener('wheel', wheel, { ...options, passive: false })
  canvas.addEventListener('keydown', keys, options)
  return { preset, stop, get current() { return named ?? stage.getCamera() }, destroy() { cancelTween(); points.clear(); events.abort() } }
}
