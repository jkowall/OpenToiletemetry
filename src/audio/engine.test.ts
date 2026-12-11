import { describe, expect, it, vi } from 'vitest'
import { createAudioEngine } from './engine.ts'
import type { Player, SimSnapshot, TickFx } from '../contracts/sim.ts'

/** Minimal recording stand-in for AudioContext: any node, any param, nothing audible. */
function makeFakeContext() {
  const log = { nodes: [] as string[], started: 0, stopped: 0, closed: false, resumed: 0 }
  /** every node created, in order, so tests can inspect params and stop() calls */
  const objects: Record<string, any>[] = []
  const makeParam = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  })
  const makeNode = (kind: string) => {
    log.nodes.push(kind)
    const params = new Map<string, ReturnType<typeof makeParam>>()
    const node: Record<string, unknown> = {
      buffer: null,
      loop: false,
      type: '',
      onended: null,
      connect: (n: unknown) => n,
      disconnect: vi.fn(),
      start: () => void log.started++,
      stops: [] as unknown[],
      stop: (...args: unknown[]) => {
        log.stopped++
        ;(node.stops as unknown[]).push(args[0])
      },
    }
    const proxy = new Proxy(node, {
      get(t, k: string) {
        if (k in t) return t[k]
        if (!params.has(k)) params.set(k, makeParam())
        return params.get(k)
      },
      set(t, k: string, v) {
        t[k] = v
        return true
      },
    })
    objects.push(proxy)
    return proxy
  }
  const ctx = {
    sampleRate: 8000,
    currentTime: 1,
    state: 'suspended',
    destination: {},
    createGain: () => makeNode('gain'),
    createBiquadFilter: () => makeNode('filter'),
    createOscillator: () => makeNode('osc'),
    createBufferSource: () => makeNode('src'),
    createBuffer: (_c: number, len: number) => ({ getChannelData: () => new Float32Array(len) }),
    resume: async () => void log.resumed++,
    close: async () => void (log.closed = true),
  }
  return { ctx: ctx as unknown as AudioContext, log, raw: ctx, objects }
}

function makeFakePlayer() {
  let cb: ((s: SimSnapshot, fx: TickFx[]) => void) | null = null
  const player = {
    playing: true,
    onFrame(f: (s: SimSnapshot, fx: TickFx[]) => void) {
      cb = f
      return () => void (cb = null)
    },
  }
  let tick = 0
  const emit = (urineRate: number, fx: TickFx[] = [], atTick = (tick += 2)) => {
    tick = atTick
    cb?.({ urineRate, tick } as SimSnapshot, fx)
  }
  return { player: player as unknown as Player, raw: player, emit, subscribed: () => cb !== null }
}

const plop: TickFx = { type: 'plop', tick: 1, x: 0, y: 0, strength: 0.8 }
const fxOf = (type: TickFx['type']): TickFx => ({ type, tick: 1, x: 0, y: 0, strength: 0.8 })
/** build() creates master gain, trickle filter, trickle gain, then the looping noise source */
const TRICKLE_GAIN = 2
/** The looping whoosh source is the only looping source created after build(). */
const whooshes = (objects: Record<string, any>[]) => objects.slice(4).filter((o) => o.loop === true)
const lastTarget = (node: Record<string, any>) => node.gain.setTargetAtTime.mock.calls.at(-1)?.[0]

describe('createAudioEngine', () => {
  it('creates no AudioContext until setEnabled(true)', () => {
    const f = makeFakeContext()
    const create = vi.fn(() => f.ctx)
    const engine = createAudioEngine({ createContext: create })
    const p = makeFakePlayer()
    engine.attach(p.player)
    p.emit(10, [plop])
    expect(create).not.toHaveBeenCalled()
    engine.setEnabled(true)
    expect(create).toHaveBeenCalledTimes(1)
    expect(f.log.resumed).toBe(1)
    engine.destroy()
  })

  it('plays fx and steers the trickle while playing', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    engine.attach(p.player)
    engine.setEnabled(true)
    const nodesBefore = f.log.nodes.length
    p.emit(12, [plop])
    expect(f.log.nodes.length).toBeGreaterThan(nodesBefore)
    engine.destroy()
  })

  it('stays silent and ramps the trickle to zero when paused', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    engine.attach(p.player)
    engine.setEnabled(true)
    p.emit(12)
    p.raw.playing = false
    const before = f.log.nodes.length
    p.emit(12, [plop])
    expect(f.log.nodes.length).toBe(before)
    engine.destroy()
  })

  it('ramps the trickle gain to zero when paused, and follows the rate while playing', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    engine.attach(p.player)
    engine.setEnabled(true)
    const trickle = f.objects[TRICKLE_GAIN]!
    p.emit(20)
    expect(lastTarget(trickle)).toBeGreaterThan(0.3)
    p.raw.playing = false
    p.emit(20)
    expect(lastTarget(trickle)).toBe(0)
    engine.destroy()
  })

  it('never drops a flush edge when a frame carries a backlog of fx', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    engine.attach(p.player)
    engine.setEnabled(true)
    const backlog = [fxOf('flush-start'), ...Array.from({ length: 40 }, () => fxOf('stream-hit'))]
    p.emit(0, backlog)
    expect(whooshes(f.objects)).toHaveLength(1)
    engine.destroy()
  })

  it('bounds the whoosh even if flush-end never arrives, and stops it on a seek', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    engine.attach(p.player)
    engine.setEnabled(true)
    p.emit(0, [fxOf('flush-start')], 600)
    const [w] = whooshes(f.objects)
    expect(w).toBeDefined()
    expect(w!.stops).toHaveLength(1) // safety stop scheduled at start
    expect(w!.stops[0] as number).toBeGreaterThan(f.raw.currentTime)
    p.emit(0, [], 610) // ordinary frame: keeps going
    expect(w!.stops).toHaveLength(1)
    p.emit(0, [], 100) // seek backwards while playing: silent frame, earlier tick
    expect(w!.stops).toHaveLength(2)
    expect(w!.stops[1] as number).toBeLessThan(w!.stops[0] as number)
    engine.destroy()
  })

  it('bounds the whoosh by the flush length of the player script', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    // 10 s after the FlushEvent: an 8 s flush (flushWindowTicks), so the safety stop is at 16 s
    ;(p.raw as Record<string, unknown>).script = { durationS: 20, events: [{ kind: 'flush', t: 10 }] }
    engine.attach(p.player)
    engine.setEnabled(true)
    p.emit(0, [fxOf('flush-start')], 1201)
    const [w] = whooshes(f.objects)
    expect(w!.stops[0] as number).toBeCloseTo(f.raw.currentTime + 16 + 0.02, 9)
    engine.destroy()
    // without a script: twice the compiled 5 s flush
    const g = makeFakeContext()
    const engine2 = createAudioEngine({ createContext: () => g.ctx })
    const q = makeFakePlayer()
    engine2.attach(q.player)
    engine2.setEnabled(true)
    q.emit(0, [fxOf('flush-start')], 600)
    expect(whooshes(g.objects)[0]!.stops[0] as number).toBeCloseTo(g.raw.currentTime + 10 + 0.02, 9)
    engine2.destroy()
  })

  it('stays disabled and silent when the browser refuses an AudioContext', () => {
    const engine = createAudioEngine({
      createContext: () => {
        throw new Error('NotAllowedError')
      },
    })
    const p = makeFakePlayer()
    engine.attach(p.player)
    expect(() => engine.setEnabled(true)).not.toThrow()
    expect(() => p.emit(10, [plop])).not.toThrow()
    engine.destroy()
  })

  it('plays nothing while disabled', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    engine.attach(p.player)
    engine.setEnabled(true)
    engine.setEnabled(false)
    const before = f.log.nodes.length
    p.emit(12, [plop])
    expect(f.log.nodes.length).toBe(before)
    engine.destroy()
  })

  it('detaches on the returned unsubscribe and releases everything on destroy', () => {
    const f = makeFakeContext()
    const engine = createAudioEngine({ createContext: () => f.ctx })
    const p = makeFakePlayer()
    const off = engine.attach(p.player)
    engine.setEnabled(true)
    off()
    expect(p.subscribed()).toBe(false)
    const p2 = makeFakePlayer()
    engine.attach(p2.player)
    engine.destroy()
    expect(p2.subscribed()).toBe(false)
    expect(f.log.stopped).toBeGreaterThan(0)
    expect(f.log.closed).toBe(true)
    engine.setEnabled(true) // no-op after destroy
    expect(() => engine.destroy()).not.toThrow()
  })

  it('does not throw without Web Audio available', () => {
    const engine = createAudioEngine()
    expect(() => engine.setEnabled(true)).not.toThrow()
    expect(() => engine.setVolume(2)).not.toThrow()
    engine.destroy()
  })
})
