import { expect, it, vi } from 'vitest'
import { gpuTiming } from './gpu-time.ts'

it.each(['ANGLE SwiftShader Device', 'Mesa llvmpipe', 'Apple M2'])('chooses the initial tier from %s', renderer => {
  const timing = gpuTiming({
    getExtension: (name: string) => name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 1 } : null,
    getParameter: () => renderer,
  } as unknown as WebGL2RenderingContext)
  expect(timing.initial).toBe(renderer === 'Apple M2' ? 'high' : 'low')
})

it('reads completed GPU time once, discards disjoint queries and frees pending resources', () => {
  let available = false, disjoint = false
  const gl = {
    getExtension: (name: string) => name.startsWith('EXT_') ? { GPU_DISJOINT_EXT: 2, TIME_ELAPSED_EXT: 3 } : null,
    createQuery: vi.fn(() => ({})), beginQuery: vi.fn(), endQuery: vi.fn(), deleteQuery: vi.fn(),
    getParameter: () => disjoint, QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 0,
    getQueryParameter: (_: object, key: number) => key === 1 ? available : 34_000_000,
  }
  const timing = gpuTiming(gl as unknown as WebGL2RenderingContext), draw = vi.fn()
  timing.render(draw)
  timing.render(draw)
  expect(gl.createQuery).toHaveBeenCalledTimes(1)
  expect(timing.take()).toBeUndefined()
  available = true
  timing.render(draw)
  expect(timing.take()).toBe(34)
  expect(timing.take()).toBeUndefined()
  disjoint = true
  timing.render(draw)
  expect(timing.take()).toBeUndefined()
  timing.clear()
  expect(draw).toHaveBeenCalledTimes(4)
  expect(gl.deleteQuery).toHaveBeenCalledTimes(3)
})

it('polls fences asynchronously when timers are unavailable and cancels on disposal', () => {
  vi.useFakeTimers()
  try {
    const gl = { getExtension: () => null, fenceSync: vi.fn(() => ({})), flush: vi.fn(),
      TIMEOUT_EXPIRED: 1, WAIT_FAILED: 2, clientWaitSync: vi.fn().mockReturnValueOnce(1).mockReturnValue(3), deleteSync: vi.fn() }
    const timing = gpuTiming(gl as unknown as WebGL2RenderingContext)
    timing.render(() => {})
    expect(gl.clientWaitSync).not.toHaveBeenCalled()
    vi.advanceTimersByTime(3)
    expect(timing.take()).toBeGreaterThanOrEqual(1)
    expect(gl.deleteSync).toHaveBeenCalledOnce()
    timing.render(() => {})
    timing.clear()
    expect(gl.deleteSync).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
