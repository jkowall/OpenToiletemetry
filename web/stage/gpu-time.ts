import type { StageQuality } from '../../src/contracts/stage3d.ts'

/** Render scheduling can be slow for unrelated reasons. Sample completion of
 * this context's commands without making the main thread wait for the GPU. */
export function gpuTiming(gl: WebGL2RenderingContext) {
  const info = gl.getExtension?.('WEBGL_debug_renderer_info')
  const software = info && /swiftshader|llvmpipe/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))
  const initial: StageQuality = software ? 'low' : 'high'
  let ext = gl.getExtension?.('EXT_disjoint_timer_query_webgl2')
  let query: WebGLQuery | null = null, fence: WebGLSync | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let elapsed: number | undefined
  let start = 0

  function clear() {
    if (query) gl.deleteQuery(query)
    if (fence) gl.deleteSync(fence)
    clearTimeout(timer)
    query = fence = null
    elapsed = undefined
  }
  function pollFence() {
    if (!fence) return
    const status = gl.clientWaitSync(fence, 0, 0)
    if (status === gl.TIMEOUT_EXPIRED) {
      timer = setTimeout(pollFence, 1)
      return
    }
    if (status !== gl.WAIT_FAILED) elapsed = performance.now() - start
    gl.deleteSync(fence)
    fence = null
  }
  return {
    initial,
    render(draw: () => void) {
      if (ext && query) {
        if (gl.getParameter(ext.GPU_DISJOINT_EXT)) clear()
        else if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
          elapsed = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6
          gl.deleteQuery(query)
          query = null
        }
      }
      if (query || fence) return draw()
      if (ext) {
        query = gl.createQuery()
        if (query) {
          gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
          try { draw() } finally { gl.endQuery(ext.TIME_ELAPSED_EXT) }
          return
        }
      }
      if (!gl.fenceSync) return draw()
      start = performance.now()
      draw()
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      if (fence) {
        gl.flush()
        timer = setTimeout(pollFence, 0)
      }
    },
    take() { const sample = elapsed; elapsed = undefined; return sample },
    clear,
    restore() { ext = gl.getExtension?.('EXT_disjoint_timer_query_webgl2') },
  }
}
