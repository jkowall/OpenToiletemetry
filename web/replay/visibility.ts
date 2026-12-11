/** Playback requires both a visible document and a stage in the viewport. */
export function observeReplayVisibility(canvas: HTMLCanvasElement, signal: AbortSignal, change: (visible: boolean) => void): void {
  signal.throwIfAborted()
  let intersects = false
  let previous: boolean | undefined
  function publish() {
    const visible = intersects && !document.hidden
    if (!signal.aborted && visible !== previous) {
      previous = visible
      change(visible)
    }
  }
  const observer = new IntersectionObserver(entries => {
    const last = entries.at(-1)
    if (!last) return
    intersects = last.isIntersecting
    publish()
  })
  signal.addEventListener('abort', () => observer.disconnect(), { once: true })
  document.addEventListener('visibilitychange', publish, { signal })
  observer.observe(canvas)
}
