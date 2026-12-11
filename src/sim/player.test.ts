import { describe, expect, it } from 'vitest'
import { TICKS_PER_SECOND, tickForFrame, tickForTime, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { RenderOptions, SimSnapshot, Skin, TickFx } from '../contracts/sim.ts'
import { collectFx } from './collect-fx.ts'
import { FIXTURE_SCRIPTS } from './fixtures.ts'
import { createKinematicSolver } from './kinematic.ts'
import { createPlayerEngine, type PlayerEngine } from './player-core.ts'
import { createPlayer, fitCanvas } from './player.ts'

const SEATED4 = FIXTURE_SCRIPTS[1]!
const LIQUID = FIXTURE_SCRIPTS[3]!

const nullSkin: Skin = { id: 'null', name: 'Null', draw: () => {} }

interface Harness {
  player: PlayerEngine
  solver: ReturnType<typeof createKinematicSolver>
  draws: { tick: number; opts: RenderOptions }[]
  advance(ms: number): void
  /** run queued frame callbacks once */
  flush(): void
  pending(): number
}

function harness(script: FlushScript, render?: Partial<RenderOptions>): Harness {
  let clock = 1000
  let queue: { id: number; cb: () => void }[] = []
  let nextId = 1
  const draws: Harness['draws'] = []
  const solver = createKinematicSolver()
  const player = createPlayerEngine({
    script,
    solver,
    skin: nullSkin,
    render,
    now: () => clock,
    schedule: (cb) => {
      const id = nextId++
      queue.push({ id, cb })
      return id
    },
    cancel: (h) => {
      queue = queue.filter((q) => q.id !== h)
    },
    draw: (_skin, snap, _g, _s, opts) => draws.push({ tick: snap.tick, opts }),
  })
  return {
    player,
    solver,
    draws,
    advance: (ms) => {
      clock += ms
    },
    flush: () => {
      const run = queue
      queue = []
      for (const q of run) q.cb()
    },
    pending: () => queue.length,
  }
}

function directHash(script: FlushScript, tick: number): string {
  const s = createKinematicSolver()
  s.reset(script)
  for (let k = 0; k < tick; k++) s.step()
  return s.hash()
}

describe('player engine', () => {
  it('starts at tick 0, paused, and reports duration', () => {
    const h = harness(SEATED4)
    expect(h.player.time).toBe(0)
    expect(h.player.playing).toBe(false)
    expect(h.player.durationS).toBe(SEATED4.durationS)
    expect(h.player.script).toBe(SEATED4)
    expect(h.draws).toHaveLength(1)
  })

  it('renderFrame(n, fps) lands exactly on tickForFrame, in any order, and always burns labels', () => {
    const h = harness(SEATED4, { burnLabels: false, hud: false })
    for (const [n, fps] of [
      [0, 30],
      [300, 30],
      [17, 30],
      [1000, 30],
      [99999, 30],
      [450, 24],
      [3, 60],
    ] as const) {
      const snap = h.player.renderFrame(n, fps)
      const want = tickForFrame(n, fps, SEATED4.durationS)
      expect(snap.tick).toBe(want)
      expect(h.player.time).toBeCloseTo(want / TICKS_PER_SECOND, 9)
      const last = h.draws[h.draws.length - 1]!
      expect(last.tick).toBe(want)
      expect(last.opts.burnLabels).toBe(true)
      expect(last.opts.hud).toBe(false)
    }
    // the interactive options were not changed by exporting
    h.player.seek(1)
    expect(h.draws[h.draws.length - 1]!.opts.burnLabels).toBe(false)
  })

  it('renderFrame gives the same state as a direct run', () => {
    const h = harness(SEATED4)
    h.player.renderFrame(900, 30) // tick 3600
    h.player.renderFrame(240, 30) // backwards to tick 960
    expect(h.solver.hash()).toBe(directHash(SEATED4, 960))
  })

  it('seek backwards and forwards gives the same hash as a direct run', () => {
    const h = harness(SEATED4)
    const targets = [30, 10, 30.4, 0.5, 44.9, 44.9, 12.3]
    for (const t of targets) {
      h.player.seek(t)
      const tick = tickForTime(t, SEATED4.durationS)
      expect(h.player.tick).toBe(tick)
      expect(h.solver.hash()).toBe(directHash(SEATED4, tick))
    }
  })

  it('takes checkpoints every sim second and seeks silently', () => {
    const h = harness(SEATED4)
    const frames: TickFx[][] = []
    h.player.onFrame((_s, fx) => frames.push(fx))
    h.player.seek(20)
    expect(h.player.checkpointTicks()).toEqual(Array.from({ length: 21 }, (_, k) => k * TICKS_PER_SECOND))
    h.player.seek(5)
    h.player.seek(19)
    expect(frames).toHaveLength(3)
    for (const fx of frames) expect(fx).toEqual([])
  })

  it('onFrame receives every fx exactly once during playback, in order', () => {
    for (const script of [SEATED4, LIQUID]) {
      const expected = collectFx(createKinematicSolver(), script)
      const h = harness(script)
      const got: TickFx[] = []
      const ticks: number[] = []
      h.player.onFrame((snap: SimSnapshot, fx) => {
        got.push(...fx.map((f) => ({ ...f })))
        ticks.push(snap.tick)
      })
      h.player.play()
      expect(h.player.playing).toBe(true)
      // irregular frame intervals, including long stalls
      const intervals = [16.7, 16.6, 33.3, 8, 250, 16.7, 1000, 16.7]
      let i = 0
      while (h.player.playing) {
        h.advance(intervals[i++ % intervals.length]!)
        h.flush()
        if (i > 100000) throw new Error('playback did not finish')
      }
      expect(h.player.tick).toBe(totalTicks(script.durationS))
      expect(got).toEqual(expected)
      expect(got.some((f) => f.type === 'plop')).toBe(true)
      // frames are monotonic during playback
      for (let k = 1; k < ticks.length; k++) expect(ticks[k]!).toBeGreaterThanOrEqual(ticks[k - 1]!)
    }
  })

  it('pause stops scheduling; play resumes from the same time; play at the end restarts', () => {
    const h = harness(LIQUID)
    h.player.play()
    h.advance(500)
    h.flush()
    const t = h.player.time
    expect(t).toBeCloseTo(0.5, 2)
    h.player.pause()
    expect(h.pending()).toBe(0)
    h.advance(5000)
    h.flush()
    expect(h.player.time).toBe(t)
    h.player.play()
    h.advance(100)
    h.flush()
    expect(h.player.time).toBeCloseTo(t + 0.1, 2)
    h.player.seek(LIQUID.durationS)
    h.player.pause()
    h.player.play()
    expect(h.player.time).toBe(0)
  })

  it('seek while playing re-anchors the clock', () => {
    const h = harness(SEATED4)
    h.player.play()
    h.advance(1000)
    h.flush()
    h.player.seek(30)
    h.advance(1000)
    h.flush()
    expect(h.player.time).toBeCloseTo(31, 2)
  })

  it('setSkin and setOptions redraw; unsubscribe and destroy stop callbacks', () => {
    const h = harness(SEATED4)
    let calls = 0
    const off = h.player.onFrame(() => calls++)
    const before = h.draws.length
    h.player.setOptions({ hud: false })
    h.player.setSkin(nullSkin)
    expect(h.draws.length).toBe(before + 2)
    expect(h.draws[h.draws.length - 1]!.opts.hud).toBe(false)
    expect(calls).toBe(2)
    off()
    h.player.seek(3)
    expect(calls).toBe(2)
    h.player.onFrame(() => calls++)
    h.player.play()
    h.player.destroy()
    expect(h.pending()).toBe(0)
    h.player.seek(4)
    expect(calls).toBe(2)
  })
})

describe('canvas player', () => {
  function fakeCanvas(clientWidth: number, clientHeight: number) {
    const calls: string[] = []
    const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => calls.push(String(k))), set: () => true })
    const canvas = { clientWidth, clientHeight, width: 300, height: 150, getContext: () => ctx }
    return { canvas: canvas as unknown as HTMLCanvasElement, calls }
  }

  it('fits the backing store to CSS size times devicePixelRatio when laid out', () => {
    const g = globalThis as { devicePixelRatio?: number }
    const prev = g.devicePixelRatio
    g.devicePixelRatio = 2
    try {
      const { canvas } = fakeCanvas(400, 225)
      expect(fitCanvas(canvas)).toEqual({ width: 400, height: 225, dpr: 2 })
      expect(canvas.width).toBe(800)
      expect(canvas.height).toBe(450)
      const detached = fakeCanvas(0, 0).canvas
      expect(fitCanvas(detached)).toEqual({ width: 300, height: 150, dpr: 1 })
    } finally {
      g.devicePixelRatio = prev
    }
  })

  it('creates a working player on a canvas without requestAnimationFrame', () => {
    const { canvas } = fakeCanvas(0, 0)
    let drawn = 0
    const skin: Skin = { id: 'count', name: 'Count', draw: () => drawn++ }
    const player = createPlayer(canvas, SEATED4, { solver: createKinematicSolver(), skin })
    expect(drawn).toBe(1)
    const snap = player.renderFrame(30, 30)
    expect(snap.tick).toBe(120)
    expect(drawn).toBe(2)
    player.play()
    player.destroy()
  })
})
