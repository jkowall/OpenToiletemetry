import { getEventListeners } from 'node:events'
import { Box3, Mesh, Vector3, type Group, type PerspectiveCamera, type Vector2, type WebGLRenderTarget } from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { createKinematicSolver, FIXTURE_SCRIPTS } from '../../src/sim/index.ts'
import { createRecordingContext } from '../../src/skins/clay/recording-context.ts'
import { createStage3D } from '../stage/index.ts'
import { fixtureBounds, guardOrbit, guardZoom } from '../stage/camera.ts'
import { bowlProfile } from '../stage/profile.ts'
import { openReplay } from './runtime.ts'
import { bindCamera } from './camera-controls.ts'

// Keep the real stage facade and its dispose path. Only the GPU driver, audio
// driver and player are doubles, so observer/listener lifetime is exercised.
const hooks = vi.hoisted(() => ({
  disposeRenderer: vi.fn(), loseContext: vi.fn(), destroyAudio: vi.fn(), attach: vi.fn(), setEnabled: vi.fn(),
  initRenderer: vi.fn(), sizeRenderer: vi.fn(), mount: vi.fn(), stopFrame: vi.fn(), destroyPlayer: vi.fn(), redraw: vi.fn(), renderScene: vi.fn(),
}))
vi.mock('three', async importActual => ({
  ...await importActual<typeof import('three')>(),
  WebGLRenderer: class {
    constructor() { hooks.initRenderer() }
    width = 1
    height = 1
    target: WebGLRenderTarget | null = null
    extensions = { has: () => false }
    setClearAlpha() {}
    setSize(w: number, h: number) { this.width = w; this.height = h; hooks.sizeRenderer(w, h) }
    getDrawingBufferSize(v: Vector2) { return v.set(this.width, this.height) }
    getRenderTarget() { return this.target }
    setRenderTarget(target: WebGLRenderTarget | null) { this.target = target }
    render = hooks.renderScene
    dispose = hooks.disposeRenderer
    forceContextLoss = hooks.loseContext
  },
}))
vi.mock('../../src/audio/index.ts', async importActual => ({
  ...await importActual<typeof import('../../src/audio/index.ts')>(),
  createAudioEngine: () => ({ destroy: hooks.destroyAudio, attach: hooks.attach, setEnabled: hooks.setEnabled }),
}))
vi.mock('../lib/replay-player.ts', () => ({ mountPlayer: hooks.mount }))

function environment(autoplay = false) {
  const signal = new AbortController()
  const canvas = new EventTarget() as HTMLCanvasElement
  const glCanvas = Object.assign(new EventTarget(), { getContext: vi.fn(() => ({})) })
  const doc = Object.assign(new EventTarget(), { hidden: false, createElement: () => glCanvas })
  const window = new EventTarget()
  const motion = Object.assign(new EventTarget(), { matches: false })
  const resizeDisconnect = vi.fn(), intersectionDisconnect = vi.fn()
  let intersect!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', window)
  vi.stubGlobal('matchMedia', () => motion)
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe() {}
    disconnect = intersectionDisconnect
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect = resizeDisconnect })
  const player = {
    time: 0, playing: false, play() { this.playing = true }, pause() { this.playing = false },
    seek(t: number) { this.time = t }, destroy: hooks.destroyPlayer,
    setOptions: hooks.redraw, onFrame: () => hooks.stopFrame,
  }
  hooks.mount.mockReturnValue({ player, setRate: vi.fn() })
  const open = () => openReplay({ canvas, script: FIXTURE_SCRIPTS[0]!, kind: 'kinematic',
    signal: signal.signal, initialTime: 0, autoplay, onFrame: vi.fn(), onContext: vi.fn(), onFailure: vi.fn(),
    onManualCamera: vi.fn(), onQuality: vi.fn(), onPending: vi.fn() })
  return { open, player, signal, glCanvas, canvas, doc, window, motion, resizeDisconnect, intersectionDisconnect,
    visible: (value: boolean) => intersect([{ isIntersecting: value }]) }
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('keeps the frozen export view independent while reusing the mount context', () => {
  const env = environment(), stage = createStage3D()!
  const solver = createKinematicSolver(), script = FIXTURE_SCRIPTS[1]!
  solver.reset(script)
  const ctx = Object.assign(createRecordingContext().ctx, { canvas: env.canvas, drawImage() {} })
  const frame = solver.snapshot(), view = { width: 720, height: 400, dpr: 1 }
  const opts = { hud: false, burnLabels: false }
  try {
    stage.setCutaway(0)
    stage.setQuality('low')
    stage.setCamera('trap')
    expect(stage.getCutaway()).toBeGreaterThanOrEqual(.85)
    stage.draw(ctx, view, frame, solver.geometry, script, opts)
    expect(hooks.sizeRenderer).toHaveBeenLastCalledWith(view.width, view.height)
    const exporter = stage.capture('trap')
    stage.setCamera('top')
    stage.setCutaway(0)
    stage.draw(ctx, view, frame, solver.geometry, script, opts)
    const livePose = stage.getCamera()
    exporter.draw(ctx, { ...view, width: 400 }, frame, solver.geometry, script, opts)
    expect(stage.getCutaway()).toBe(0)
    expect(stage.getCamera()).toEqual(livePose)
    const square = { ...view, width: 400 }
    stage.setCamera('hero')
    stage.draw(ctx, square, frame, solver.geometry, script, opts)
    const eye = () => hooks.renderScene.mock.lastCall![1].position.toArray()
    const squareEye = eye()
    stage.capture('hero').draw(ctx, square, frame, solver.geometry, script, opts)
    expect(eye()).toEqual(squareEye)
    expect(env.glCanvas.getContext).toHaveBeenCalledTimes(1)
  } finally { stage.dispose() }
})

it('fits the fixture after opposite drags and preserves intentional zoom on resize', () => {
  const env = environment(), stage = createStage3D()!
  const canvas = Object.assign(env.canvas, { focus() {}, setPointerCapture() {}, clientHeight: 450 })
  const solver = createKinematicSolver(), script = FIXTURE_SCRIPTS[1]!
  solver.reset(script)
  const ctx = Object.assign(createRecordingContext().ctx, { canvas, drawImage() {} })
  const view = { width: 800, height: 450, dpr: 1 }
  const draw = () => stage.draw(ctx, view, solver.snapshot(), solver.geometry, script, { hud: false, burnLabels: false })
  const controls = bindCamera(canvas, stage, draw, () => {})
  const point = new Vector3()
  function extent() {
    const [scene, camera] = hooks.renderScene.mock.lastCall! as [Group, PerspectiveCamera]
    const fixture = scene.getObjectByName('Cistern')!.parent!
    const pivot = new Box3().setFromObject(fixture, true).getCenter(new Vector3())
    expect(new Vector3().copy(stage.getCamera().target).distanceTo(pivot)).toBeLessThan(1e-6)
    let max = 0
    for (const part of fixture.children) {
      if (!part.visible) continue
      const xyz = (part as Mesh).geometry.getAttribute('position')
      for (let i = 0; i < xyz.count; i++) {
        point.fromBufferAttribute(xyz, i).applyMatrix4(part.matrixWorld).project(camera)
        max = Math.max(max, Math.abs(point.x), Math.abs(point.y))
      }
    }
    return max
  }
  try {
    draw()
    for (const dx of [300, -300]) {
      controls.preset('hero', true)
      const pointer = { pointerId: 1, clientX: 400, clientY: 225, button: 0, buttons: 1 }
      canvas.dispatchEvent(Object.assign(new Event('pointerdown'), pointer))
      canvas.dispatchEvent(Object.assign(new Event('pointermove'), { ...pointer, clientX: 400 + dx, clientY: 305 }))
      canvas.dispatchEvent(Object.assign(new Event('pointerup'), pointer))
      expect(extent()).toBeCloseTo(.90, 6)
      const fitted = stage.getCamera()
      canvas.dispatchEvent(Object.assign(new Event('keydown'), { key: '+' }))
      expect(extent()).toBeGreaterThan(.99)
      expect(stage.getCamera().distance).toBeCloseTo(fitted.distance * .9, 8)
    }
    view.width = 340
    draw()
    expect(extent()).toBeGreaterThan(.99)
    expect(extent()).toBeLessThan(1.10)
  } finally { controls.destroy(); stage.dispose() }
})

it('checks clearance along the clamped orbit when a panned rear view is opened', () => {
  const env = environment(), stage = createStage3D()!
  const solver = createKinematicSolver(), script = FIXTURE_SCRIPTS[1]!
  solver.reset(script)
  try {
    const ctx = Object.assign(createRecordingContext().ctx, { canvas: env.canvas, drawImage() {} })
    stage.draw(ctx, { width: 720, height: 400, dpr: 1 }, solver.snapshot(), solver.geometry, script, { hud: false, burnLabels: false })
    const requested = { ...stage.getCamera(), azimuth: 2, elevation: 0, distance: 1, target: { x: -20, y: -22, z: -20 } }
    const bounds = fixtureBounds(bowlProfile(solver.geometry))
    const safe = guardZoom(guardOrbit(requested, 1), bounds)
    stage.setCamera(requested)
    expect(stage.getCamera()).toEqual(safe)
    stage.setCutaway(0)
    stage.setCamera(requested)
    stage.setCutaway(1)
    expect(stage.getCamera()).toEqual(safe)
  } finally { stage.dispose() }
})

it('disconnects listeners, audio and player before releasing the only GL context on abort', async () => {
  const env = environment()
  const runtime = await env.open()
  expect(runtime.renderer).toBe('3d')
  const exported = runtime.exportSkin()
  expect(env.glCanvas.getContext).toHaveBeenCalledTimes(1)
  env.visible(true)
  runtime.setSound(true)
  runtime.play()
  const registrations: [EventTarget, string][] = [
    [env.canvas, 'stagecontextchange'], [env.canvas, 'keydown'], [env.window, 'resize'],
    [env.doc, 'visibilitychange'], [env.motion, 'change'], [env.glCanvas, 'webglcontextlost'],
  ]
  for (const [target, name] of registrations) expect(getEventListeners(target, name)).toHaveLength(1)
  env.signal.abort()
  env.signal.abort()
  for (const [target, name] of registrations) expect(getEventListeners(target, name)).toHaveLength(0)
  for (const release of [env.resizeDisconnect, env.intersectionDisconnect, hooks.stopFrame, hooks.destroyAudio,
    hooks.destroyPlayer, hooks.disposeRenderer, hooks.loseContext]) expect(release).toHaveBeenCalledTimes(1)
  expect(hooks.stopFrame).toHaveBeenCalledBefore(hooks.destroyPlayer)
  expect(hooks.destroyAudio).toHaveBeenCalledBefore(hooks.destroyPlayer)
  expect(hooks.destroyPlayer).toHaveBeenCalledBefore(hooks.disposeRenderer)
  expect(hooks.disposeRenderer).toHaveBeenCalledBefore(hooks.loseContext)
  expect(() => runtime.exportSkin()).toThrow()
  const script = FIXTURE_SCRIPTS[0]!, solver = createKinematicSolver()
  solver.reset(script)
  expect(() => exported.skin.draw(createRecordingContext().ctx, { width: 640, height: 360, dpr: 1 },
    solver.snapshot(), solver.geometry, script, { hud: true, burnLabels: true })).toThrow('graphics context')
  exported.dispose()
  expect(hooks.loseContext).toHaveBeenCalledTimes(1)
})

it('aborting while dependencies load leaves no context, player or observer', async () => {
  const env = environment(true)
  const opening = env.open()
  env.signal.abort()
  await expect(opening).rejects.toThrow()
  expect(env.glCanvas.getContext).not.toHaveBeenCalled()
  expect(hooks.mount).not.toHaveBeenCalled()
})

it('releases the GL context if the player cannot acquire its 2D surface', async () => {
  const env = environment()
  hooks.mount.mockImplementationOnce(() => { throw new Error('No drawing surface') })
  await expect(env.open()).rejects.toThrow('No drawing surface')
  expect(hooks.disposeRenderer).toHaveBeenCalledTimes(1)
  expect(hooks.loseContext).toHaveBeenCalledTimes(1)
})

it('loses a partially initialized graphics context before mounting the fallback', async () => {
  const env = environment()
  env.glCanvas.getContext.mockReturnValue({ getExtension: () => ({ loseContext: hooks.loseContext }) })
  hooks.initRenderer.mockImplementationOnce(() => { throw new Error('GPU initialization failed') })
  try {
    expect((await env.open()).renderer).toBe('2d')
    expect(hooks.loseContext).toHaveBeenCalledTimes(1)
    expect(hooks.loseContext.mock.invocationCallOrder[0]).toBeLessThan(hooks.mount.mock.invocationCallOrder[0]!)
  } finally { env.signal.abort() }
})

it.each([true, false])('pauses while out of view, observes both visibility signals and respects explicit pause (autoplay %s)', async autoplay => {
  const env = environment(autoplay)
  try {
    const runtime = await env.open()
    expect(env.player.playing).toBe(false)
    env.visible(true)
    expect(env.player.playing).toBe(autoplay)
    runtime.play()
    env.visible(false)
    expect(env.player.playing).toBe(false)
    env.doc.hidden = true
    env.doc.dispatchEvent(new Event('visibilitychange'))
    env.visible(true)
    expect(env.player.playing).toBe(false)
    env.doc.hidden = false
    env.doc.dispatchEvent(new Event('visibilitychange'))
    expect(env.player.playing).toBe(true)
    env.visible(false)
    runtime.pause()
    hooks.redraw.mockClear()
    env.window.dispatchEvent(new Event('resize'))
    expect(hooks.redraw).not.toHaveBeenCalled()
    env.visible(true)
    expect(env.player.playing).toBe(false)
    expect(hooks.redraw).toHaveBeenCalledOnce()
  } finally { env.signal.abort() }
})

it('redraws the latest camera and cut on a paused offscreen canvas', async () => {
  const env = environment()
  env.motion.matches = true
  let flush!: FrameRequestCallback
  const schedule = vi.fn((callback: FrameRequestCallback) => { flush = callback; return 1 })
  vi.stubGlobal('requestAnimationFrame', schedule)
  try {
    const runtime = await env.open()
    env.visible(false)
    for (const view of ['top', 'hero'] as const) runtime.setCamera(view)
    runtime.setCutaway(0)
    expect(schedule).toHaveBeenCalledTimes(1)
    flush(0)
    expect(hooks.redraw).toHaveBeenCalledOnce()
    expect(env.player.playing).toBe(false)
    runtime.setCutaway(1)
    env.signal.abort()
    flush(1)
    expect(hooks.redraw).toHaveBeenCalledOnce()
  } finally { env.signal.abort() }
})

it('preserves playback intent across a seek and stops at the end', async () => {
  const env = environment()
  try {
    const runtime = await env.open()
    env.visible(true)
    runtime.play()
    await runtime.seek(2)
    expect(env.player.playing).toBe(true)
    await runtime.seek(FIXTURE_SCRIPTS[0]!.durationS)
    expect(env.player.playing).toBe(false)
    await runtime.seek(1)
    expect(env.player.playing).toBe(false)
  } finally { env.signal.abort() }
})
