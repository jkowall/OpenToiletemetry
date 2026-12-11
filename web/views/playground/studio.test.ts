import { afterEach, expect, it, vi } from 'vitest'
import type { Stage3D } from '../../../src/contracts/stage3d.ts'
import { compilePlayground } from '#source/ui-core/replay/compile.ts'
import { openStudio } from './studio.ts'

const createStage = vi.hoisted(() => vi.fn<() => Stage3D>())
vi.mock('../../stage/index.ts', () => ({ createStage3D: createStage }))
vi.mock('#source/ui-core/replay/skins.ts', () => ({
  resolveSkin: (id: string) => ({ id, name: id, draw: vi.fn() }),
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('keeps a custom camera through concurrent edits, captures it for export, and releases the shared surface', async () => {
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect = disconnect })
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => ({}), clientWidth: 320, clientHeight: 200,
  }) as unknown as HTMLCanvasElement
  const stage = () => ({
    id: 'test', name: 'test', contextLost: false,
    capture: vi.fn(), draw: vi.fn<Stage3D['draw']>(), dispose: vi.fn(), setCamera: vi.fn<Stage3D['setCamera']>(),
    getCamera: () => ({ target: { x: 1, y: 2, z: 3 }, azimuth: .28, elevation: .2, distance: 70, fovDeg: 38 }),
    setCutaway: vi.fn(), getCutaway: () => .4, setQuality: vi.fn(), getQuality: () => 'low' as const,
  })
  const screen = stage()
  screen.capture.mockReturnValue({ id: 'frozen' })
  createStage.mockReturnValueOnce(screen)
  const inputs = (urineMl: number) => {
    const result = compilePlayground({ urineMl }, [])
    if (!result.ok) throw new Error(result.error)
    return result.script
  }
  const frame = vi.fn(), manualCamera = vi.fn()
  const life = new AbortController()
  const studio = await openStudio(canvas, { frame, manualCamera, context: vi.fn(), error: vi.fn() }, life.signal)
  await studio.load(inputs(300), 'kinematic', 1)
  canvas.dispatchEvent(Object.assign(new Event('keydown'), { key: 'd' }))
  expect(manualCamera).toHaveBeenCalledOnce()
  expect(screen.setCamera).toHaveBeenCalledOnce()
  screen.draw.mockClear()
  const latest = inputs(420)
  await Promise.all([studio.load(inputs(320), 'kinematic', 1), studio.load(latest, 'kinematic', 2)])
  expect(screen.draw.mock.calls.length).toBeGreaterThan(0)
  expect(screen.draw.mock.calls.every(call => call[4] === latest)).toBe(true)
  expect(frame).toHaveBeenLastCalledWith(2, false)
  expect(createStage).toHaveBeenCalledTimes(1)
  expect(screen.setCamera).toHaveBeenCalledOnce()
  studio.setPresentation('blueprint')
  expect(studio.exportSkin().skin.id).toBe('blueprint')
  studio.setPresentation('stage3d')
  expect(screen.setCamera).toHaveBeenLastCalledWith(screen.getCamera())
  const exported = studio.exportSkin()
  expect(screen.capture).toHaveBeenCalledWith(screen.getCamera())
  expect(exported.skin.id).toBe('frozen')
  exported.dispose()
  life.abort()
  studio.dispose()
  expect(disconnect).toHaveBeenCalledOnce()
  expect(screen.dispose).toHaveBeenCalledOnce()
  expect(createStage).toHaveBeenCalledTimes(1)
  await expect(studio.load(latest, 'kinematic', 0)).rejects.toMatchObject({ name: 'AbortError' })
})
