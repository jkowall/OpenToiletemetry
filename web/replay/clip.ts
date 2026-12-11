import type { ScriptEvent } from '../../src/contracts/script.ts'

export type ClipLength = 3 | 10 | 'whole'

export function clipRange(length: ClipLength, at: number, duration: number, events?: readonly ScriptEvent[]):
  { t0: number; t1: number; note?: string } {
  if (length === 'whole') return { t0: 0, t1: duration }
  const windowAt = (t: number) => {
    const t0 = Math.max(0, Math.min(duration - length, t - length / 2))
    return { t0, t1: Math.min(duration, t0 + length) }
  }
  const requested = windowAt(at)
  if (!events) return requested
  // Prefer the cursor's window when it includes a release. Otherwise centre
  // the clip on the nearest active interval, skipping captions and flow pauses.
  const spans: { start: number; end: number }[] = []
  for (const event of events) {
    if (event.kind === 'stool') spans.push({ start: event.t0, end: event.t1 })
    if (event.kind === 'paper' || event.kind === 'flush') spans.push({ start: event.t, end: event.t + .5 })
    if (event.kind === 'urine') for (let i = 1; i < event.curve.length; i++) {
      const a = event.curve[i - 1]!, b = event.curve[i]!
      if (a.q > 0 || b.q > 0) spans.push({ start: a.t, end: b.t })
    }
  }
  if (!spans.length) return { ...requested, note: 'This clip has no modeled motion.' }
  if (spans.some(s => Math.min(s.end, requested.t1) - Math.max(s.start, requested.t0) > 1 / 15)) return requested
  let nearest = at, distance = Infinity
  for (const span of spans) {
    const middle = (span.start + span.end) / 2
    if (Math.abs(middle - at) < distance) {
      nearest = middle
      distance = Math.abs(middle - at)
    }
  }
  return windowAt(nearest)
}
