/**
 * The frame loop shared by every format. It is the only place frames are rendered, and it
 * always does so through Player.renderFrame, which burns the disclaimer and DEMO
 * watermark into the pixels. It reports progress, honours an AbortSignal and yields to
 * the event loop so the page stays responsive.
 */
import type { ExportRequest } from '../contracts/export.ts'
import type { FramePlan } from './plan.ts'

/** Error raised when the caller aborts. Its name is "AbortError", like fetch and friends. */
export function abortError(): Error {
  const message = 'Export cancelled'
  return typeof DOMException === 'function' ? new DOMException(message, 'AbortError') : Object.assign(new Error(message), { name: 'AbortError' })
}

export function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError'
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError()
}

/** Give the event loop a turn. Uses scheduler.yield when the browser has it. */
export function defaultYield(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (sched?.yield) return sched.yield()
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Yields only when `sliceMs` of work has piled up since the last yield. */
export function makeYielder(
  sliceMs = 12,
  now: () => number = () => performance.now(),
  yieldFn: () => Promise<void> = defaultYield,
): () => Promise<void> {
  let last = now()
  return async () => {
    if (now() - last < sliceMs) return
    await yieldFn()
    last = now()
  }
}

export interface FrameLoopOptions {
  /** called after the frame has been drawn on req.canvas; i is 0-based within the plan, n the frame index */
  onFrame: (i: number, n: number) => void | Promise<void>
  /** override for tests */
  yielder?: () => Promise<void>
}

/**
 * Render every planned frame in order. Checks the abort signal before each frame and
 * again after the consumer ran, so an abort never starts another renderFrame call.
 */
export async function runFrameLoop(
  req: Pick<ExportRequest, 'player' | 'fps' | 'signal' | 'onProgress'>,
  plan: FramePlan,
  opts: FrameLoopOptions,
): Promise<void> {
  const yielder = opts.yielder ?? makeYielder()
  for (let i = 0; i < plan.frames; i++) {
    throwIfAborted(req.signal)
    const n = plan.first + i
    req.player.renderFrame(n, req.fps)
    await opts.onFrame(i, n)
    req.onProgress?.(i + 1, plan.frames)
    await yielder()
  }
  throwIfAborted(req.signal)
}
