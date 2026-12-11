import * as T from 'three'
import type { SceneGeometry, Skin } from '../../src/contracts/sim.ts'
import type { CameraPose, CameraPreset, Stage3D, Stage3DOptions, StageQuality } from '../../src/contracts/stage3d.ts'
import { cameraForScene, copyPose, fixtureBounds, guardOrbit, guardZoom, orbitDistance, placeCamera } from './camera.ts'
import { presetCutaway } from '../replay/cutaway.ts'
import { gpuTiming } from './gpu-time.ts'
import { createLabels } from './labels.ts'
import { createMatter } from './matter.ts'
import { createCeramics } from './porcelain.ts'
import { BASE_BELOW_DRAIN_CM, bowlProfile, type ProfileRing } from './profile.ts'
import { installStudio } from './studio.ts'
import { createPool } from './water.ts'
import { BowlContacts } from './bowl-contacts.ts'

const tiers = {
  high: { segments: 96, dpr: 2, edge: 2304 },
  medium: { segments: 64, dpr: 1, edge: 1400 },
  low: { segments: 32, dpr: 1, edge: Infinity },
} as const

interface StudioStage extends Stage3D {
  getOrbitTarget(): CameraPose['target'] | undefined
  setOrbitCamera(view: CameraPose, distanceScale?: number): void
  initialQuality: StageQuality
  takeGpuTime(): number | undefined
  /** Frozen camera, section and quality for exports using this mount's GPU context. */
  capture(view: CameraPreset | CameraPose): Skin
}

/** Detached WebGL2 stage. The supplied Skin canvas only ever acquires a 2D context. */
export function createStage3D(opts: Stage3DOptions = {}): StudioStage | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  let renderer: T.WebGLRenderer
  let context: WebGL2RenderingContext | null = null
  try {
    // Probe explicitly: expected lack of WebGL2 should not generate a Three console error.
    context = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'low-power', stencil: false })
    if (!context) return null
    renderer = new T.WebGLRenderer({ canvas, context, alpha: false, antialias: true })
  } catch {
    context?.getExtension('WEBGL_lose_context')?.loseContext()
    return null
  }

  const timing = gpuTiming(context)
  renderer.localClippingEnabled = true
  renderer.setClearAlpha(1)
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.02
  const scene = new T.Scene()
  const studio = installStudio(scene)
  const contacts = new BowlContacts()
  const ceramics = createCeramics(contacts)
  const pool = createPool()
  const matter = createMatter(contacts)
  scene.add(ceramics.group, pool.mesh, matter.group)
  const camera = new T.PerspectiveCamera(34, 1, 1, 1500)
  let bounds: T.Box3 | undefined
  const pivot = new T.Vector3()
  let lastCut = -1
  let lastQuality: StageQuality | null = null
  const maxDpr = Number.isFinite(opts.maxDpr) ? Math.max(.25, Math.min(2, opts.maxDpr!)) : 2
  let lastGeometry: SceneGeometry | undefined
  let rings: ProfileRing[] = []
  let lost = false, disposed = false
  let visibleCanvas: HTMLCanvasElement | undefined
  let oldW = 0, oldH = 0

  function contextLost(e: Event): void {
    e.preventDefault()
    timing.clear()
    lost = true
    visibleCanvas?.dispatchEvent(new Event('stagecontextchange'))
  }
  function contextRestored(): void {
    timing.restore()
    lost = false
    oldW = oldH = 0
    visibleCanvas?.dispatchEvent(new Event('stagecontextchange'))
  }
  canvas.addEventListener('webglcontextlost', contextLost)
  canvas.addEventListener('webglcontextrestored', contextRestored)

  function createView(initial: CameraPreset | CameraPose, quality: StageQuality, cut: number, forExport: boolean): Omit<Stage3D, 'dispose' | 'contextLost'> & Pick<StudioStage, 'getOrbitTarget' | 'setOrbitCamera'> {
    cut = presetCutaway(typeof initial === 'string' ? initial : null, cut)
    const labels = createLabels('3d')
    let aspect = 1, bottomInset = 0
    let fittedGeometry: SceneGeometry | undefined
    let fittedCut = -1, fittedQuality: StageQuality | undefined
    let preset = typeof initial === 'string' ? initial : null
    let orbitScale: number | undefined
    let pose = typeof initial === 'string' ? cameraForScene(initial) : copyPose(constrain(initial))

    function constrain(candidate: CameraPose) {
      const orbit = guardOrbit(candidate, cut)
      return bounds ? guardZoom(orbit, bounds) : orbit
    }

    function setPreset(name: CameraPreset) {
      preset = name
      pose = cameraForScene(name, lastGeometry, aspect, ceramics.group, bottomInset, cut)
    }

    function setOrbitCamera(view: CameraPose, distanceScale?: number) {
      preset = null
      orbitScale = distanceScale
      pose = guardOrbit(copyPose(view), cut)
      if (ceramics.group.children.length) {
        const fitted = orbitDistance(pose, ceramics.group, aspect, bottomInset)
        if (distanceScale !== undefined) pose.distance = fitted * distanceScale
        if (bounds) pose = guardZoom(pose, bounds)
        // Preserve a wheel-selected distance relative to this sightline on resize.
        orbitScale = pose.distance / fitted
      }
    }

    return {
      id: 'stage3d',
      name: 'Porcelain studio',
      getCamera() { return copyPose(pose) },
      getOrbitTarget() {
        return bounds ? { x: pivot.x, y: pivot.y, z: pivot.z } : undefined
      },
      setOrbitCamera,
      setCamera(view: CameraPreset | CameraPose) {
        orbitScale = undefined
        if (typeof view === 'string') {
          cut = presetCutaway(view, cut)
          setPreset(view)
          fittedGeometry = undefined
        } else { preset = null; pose = copyPose(constrain(view)) }
      },
      setCutaway(n: number) {
        if (!Number.isFinite(n)) return
        cut = presetCutaway(preset, n)
        if (!preset) pose = constrain(pose)
      },
      getCutaway() { return cut },
      setQuality(q: StageQuality) { quality = q },
      getQuality() { return quality },
      draw(ctx, view, snap, geometry, script, options) {
        if (forExport && (lost || disposed)) throw new Error('The export lost its graphics context.')
        if (disposed) return
        if (ctx.canvas.isConnected) visibleCanvas = ctx.canvas
        const w = Math.max(1, view.width), h = Math.max(1, view.height)
        ctx.save()
        try {
          ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0)
          ctx.globalAlpha = 1
          if (options.burnLabels) labels.prepare(ctx, w, h, script, snap.t, options.hud, view.dpr)
          const sw = options.burnLabels ? labels.width : w
          const sh = options.burnLabels ? labels.height : h
          const inset = options.burnLabels ? labels.captionInset / sh : 0
          if (lost) {
            ctx.fillStyle = '#131b20'; ctx.fillRect(0, 0, w, h)
            ctx.fillStyle = '#e8f1ee'; ctx.font = '14px system-ui'; ctx.textAlign = 'center'
            ctx.fillText('Restoring the 3D view', sw / 2, sh / 2)
          } else {
            const tier = tiers[quality]
            const ratio = Math.max(1, Math.min(view.dpr, forExport ? 1 : maxDpr, tier.dpr, tier.edge / Math.max(sw, sh)))
            const width = Math.max(1, Math.round(sw * ratio)), height = Math.max(1, Math.round(sh * ratio))
            if (width !== oldW || height !== oldH) {
              renderer.setSize(width, height, false)
              oldW = width; oldH = height
            }
            const changed = lastGeometry !== geometry
            if (changed) {
              lastGeometry = geometry
              rings = bowlProfile(geometry)
              bounds = fixtureBounds(rings)
              studio.floor.position.y = rings[0]!.y - BASE_BELOW_DRAIN_CM - .005
            }
            const rebuild = changed || lastQuality !== quality
            if (rebuild) {
              ceramics.update(geometry, rings, cut, tier.segments)
              lastQuality = quality
            } else if (lastCut !== cut) {
              ceramics.setCut(cut)
            }
            if (rebuild || lastCut !== cut) new T.Box3().setFromObject(ceramics.group, true).getCenter(pivot)
            if (fittedGeometry !== geometry || fittedQuality !== quality || fittedCut !== cut || aspect !== sw / sh || inset !== bottomInset) {
              aspect = sw / sh
              bottomInset = inset
              if (preset) setPreset(preset)
              else if (orbitScale !== undefined) setOrbitCamera(pose, orbitScale)
              else if (fittedGeometry !== geometry) pose = constrain(pose)
              fittedGeometry = geometry
              fittedQuality = quality
              fittedCut = cut
            }
            if (lastCut !== cut) studio.setCut(cut)
            lastCut = cut
            const particles = pool.update(snap, rings, cut, script, geometry)
            placeCamera(camera, pose, aspect)
            // Spend depth precision at fixture scale so close ceramic joints
            // resolve consistently on implementations with a 16-bit depth buffer.
            camera.near = Math.min(pose.distance * .18, Math.max(.35, bounds!.distanceToPoint(camera.position) * .5))
            camera.far = pose.distance + 480
            camera.updateProjectionMatrix()
            camera.layers.set(0)
            camera.layers.enable(1)
            matter.update(snap, script, geometry, quality, particles, cut, rings, pool.level, camera, sh)
            const draw = () => pool.render(renderer, scene, camera, quality, matter.jetOptics)
            if (forExport) draw()
            else timing.render(draw)
            ctx.imageSmoothingEnabled = true
            ctx.drawImage(canvas, 0, 0, sw, sh)
          }
          if (options.burnLabels) labels.paint(ctx, w, h, script.demo)
        } finally { ctx.restore() }
      },
    }
  }

  const live = createView('hero', opts.quality ?? timing.initial, 1, false)
  return {
    ...live, initialQuality: timing.initial, takeGpuTime: timing.take,
    get contextLost() { return lost },
    capture(view) {
      if (lost || disposed) throw new Error('The graphics context is unavailable.')
      return createView(view, live.getQuality(), live.getCutaway(), true)
    },
    dispose() {
      if (disposed) return
      disposed = true
      canvas.removeEventListener('webglcontextlost', contextLost)
      canvas.removeEventListener('webglcontextrestored', contextRestored)
      visibleCanvas = undefined
      ceramics.dispose(); matter.dispose(); pool.dispose(); studio.dispose()
      scene.clear()
      timing.clear()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.width = canvas.height = 1
    },
  }
}
