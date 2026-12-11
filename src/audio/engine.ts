/**
 * Live replay audio on the Web Audio API. All sound is synthesised; no files are loaded.
 *
 * The AudioContext is created (and resumed) only inside setEnabled(true), which the UI
 * must call from a user gesture to satisfy browser autoplay policy. The engine plays each
 * TickFx the player delivers and steers a looping noise "trickle" from snapshot.urineRate.
 * Seeks deliver no fx, and the trickle ramps to silence while the player is paused.
 */
import { makeRng } from '../contracts/emission.ts'
import type { Player, SimSnapshot, TickFx } from '../contracts/sim.ts'
import { DEFAULT_FLUSH_S, TRICKLE_FULL_RATE, scriptFlushS } from './dsp.ts'

export interface AudioEngine {
  attach(player: Player): () => void
  setEnabled(on: boolean): void
  setVolume(v: number): void
  destroy(): void
}

export interface AudioEngineOptions {
  /** Test seam: build the context. Defaults to `new AudioContext()`. */
  createContext?: () => AudioContext
}

const NOISE_SECONDS = 2
const MAX_FX_PER_FRAME = 12
const WATCHDOG_MS = 120
const RAMP_TC = 0.06
/**
 * A whoosh fades out on its own after twice the script's flush length (read from the
 * script like every solver does; DEFAULT_FLUSH_S when there is no script), even if its
 * flush-end never arrives.
 */
const WHOOSH_SAFETY_FACTOR = 2

/** Safety length of a whoosh for a player's script, seconds. */
export function maxWhooshS(script: Parameters<typeof scriptFlushS>[0] | null | undefined): number {
  let flushS = DEFAULT_FLUSH_S
  try {
    if (script != null) flushS = scriptFlushS(script)
  } catch {
    // a malformed script keeps the default
  }
  return WHOOSH_SAFETY_FACTOR * (Number.isFinite(flushS) && flushS > 0 ? flushS : DEFAULT_FLUSH_S)
}
/** Frames that jump further than this with no fx are treated as a seek. */
const SEEK_JUMP_TICKS = 120

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
}

export function createAudioEngine(options: AudioEngineOptions = {}): AudioEngine {
  let ctx: AudioContext | null = null
  let master: GainNode | null = null
  let noiseBuf: AudioBuffer | null = null
  let trickleGain: GainNode | null = null
  let trickleFilter: BiquadFilterNode | null = null
  let whoosh: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode } | null = null
  const voices = new Set<AudioScheduledSourceNode>()
  const players = new Map<Player, () => void>()
  let enabled = false
  let volume = 0.7
  let destroyed = false
  let lastHitTime = -Infinity
  let watchdog: ReturnType<typeof setInterval> | null = null
  /** true once the trickle and whoosh have been told to go quiet; avoids re-scheduling every poll */
  let silenced = true
  const lastTick = new Map<Player, number>()

  const makeContext = (): AudioContext | null => {
    try {
      if (options.createContext) return options.createContext()
      const g = globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
      const Ctor = g.AudioContext ?? g.webkitAudioContext
      return Ctor ? new Ctor() : null
    } catch {
      // the browser refused (too many contexts, blocked by policy, ...): stay silent
      return null
    }
  }

  function build(c: AudioContext): void {
    master = c.createGain()
    master.gain.value = volume
    master.connect(c.destination)

    const len = Math.floor(c.sampleRate * NOISE_SECONDS)
    noiseBuf = c.createBuffer(1, len, c.sampleRate)
    const data = noiseBuf.getChannelData(0)
    const rng = makeRng(0x7011e7)
    for (let i = 0; i < len; i++) data[i] = rng.next() * 2 - 1

    trickleFilter = c.createBiquadFilter()
    trickleFilter.type = 'lowpass'
    trickleFilter.frequency.value = 400
    trickleGain = c.createGain()
    trickleGain.gain.value = 0
    const src = c.createBufferSource()
    src.buffer = noiseBuf
    src.loop = true
    src.connect(trickleFilter)
    trickleFilter.connect(trickleGain)
    trickleGain.connect(master)
    src.start()
    voices.add(src)
  }

  function ensureContext(): boolean {
    if (ctx) return true
    const c = makeContext()
    if (!c) return false
    ctx = c
    build(c)
    return true
  }

  function setTrickle(rate: number, active: boolean): void {
    if (!ctx || !trickleGain || !trickleFilter) return
    const norm = active ? clamp01(rate / TRICKLE_FULL_RATE) : 0
    const now = ctx.currentTime
    trickleGain.gain.setTargetAtTime(0.5 * Math.pow(norm, 0.6), now, RAMP_TC)
    trickleFilter.frequency.setTargetAtTime(350 + 4200 * norm, now, RAMP_TC)
  }

  function oneShot(node: AudioScheduledSourceNode, stopAt: number): void {
    voices.add(node)
    node.onended = () => {
      voices.delete(node)
      node.disconnect()
    }
    node.stop(stopAt)
  }

  function bloop(strength: number, amp: number, pitch: number, delay = 0): void {
    if (!ctx || !master) return
    const s = clamp01(strength)
    const t0 = ctx.currentTime + delay
    const len = 0.09 + 0.16 * s
    const f0 = pitch * (1.15 - 0.45 * s)
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(f0, t0)
    osc.frequency.linearRampToValueAtTime(f0 * 1.5, t0 + len * 0.6)
    osc.frequency.linearRampToValueAtTime(f0 * 1.7, t0 + len)
    const peak = amp * (0.25 + 0.75 * s)
    g.gain.setValueAtTime(0, t0)
    g.gain.linearRampToValueAtTime(peak, t0 + 0.004)
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + len)
    osc.connect(g)
    g.connect(master)
    osc.start(t0)
    oneShot(osc, t0 + len + 0.02)
  }

  function noiseBurst(
    kind: BiquadFilterType,
    freq: number,
    q: number,
    peak: number,
    len: number,
    delay = 0,
  ): void {
    if (!ctx || !master || !noiseBuf) return
    const t0 = ctx.currentTime + delay
    const src = ctx.createBufferSource()
    src.buffer = noiseBuf
    const f = ctx.createBiquadFilter()
    f.type = kind
    f.frequency.value = freq
    f.Q.value = q
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, t0)
    g.gain.linearRampToValueAtTime(peak, t0 + 0.003)
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + len)
    src.connect(f)
    f.connect(g)
    g.connect(master)
    // vary the start offset so repeated bursts do not sound identical
    src.start(t0, (t0 * 0.37) % (NOISE_SECONDS - len - 0.01))
    oneShot(src, t0 + len + 0.02)
  }

  function startWhoosh(strength: number, maxS: number): void {
    if (!ctx || !master || !noiseBuf) return
    const MAX_WHOOSH_S = Math.max(1.5, maxS)
    stopWhoosh(0.1)
    const t0 = ctx.currentTime
    const src = ctx.createBufferSource()
    src.buffer = noiseBuf
    src.loop = true
    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.Q.value = 0.8
    filter.frequency.setValueAtTime(350, t0)
    filter.frequency.linearRampToValueAtTime(1400, t0 + 1.6)
    filter.frequency.linearRampToValueAtTime(500, t0 + 4)
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, t0)
    gain.gain.linearRampToValueAtTime(0.5 * (0.6 + 0.4 * clamp01(strength)), t0 + 0.8)
    // safety net: a lost flush-end (dropped frame, seek) must not leave the whoosh looping
    gain.gain.setValueAtTime(0.5 * (0.6 + 0.4 * clamp01(strength)), t0 + MAX_WHOOSH_S - 1)
    gain.gain.linearRampToValueAtTime(0, t0 + MAX_WHOOSH_S)
    src.connect(filter)
    filter.connect(gain)
    gain.connect(master)
    src.start(t0)
    src.stop(t0 + MAX_WHOOSH_S + 0.02)
    src.onended = () => {
      voices.delete(src)
      src.disconnect()
      if (whoosh?.src === src) whoosh = null
    }
    whoosh = { src, gain, filter }
    voices.add(src)
  }

  function stopWhoosh(release: number): void {
    if (!ctx || !whoosh) return
    const { src, gain } = whoosh
    whoosh = null
    const now = ctx.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(gain.gain.value, now)
    gain.gain.linearRampToValueAtTime(0, now + release)
    try {
      src.stop(now + release + 0.02)
    } catch {
      // some implementations reject a second stop(); the safety stop still applies
    }
  }

  function playFx(e: TickFx, whooshS: number): void {
    if (!ctx) return
    switch (e.type) {
      case 'plop':
        bloop(e.strength, 0.5, 210)
        noiseBurst('lowpass', 500, 0.7, 0.2 * (0.3 + 0.7 * clamp01(e.strength)), 0.05)
        break
      case 'splash':
        noiseBurst('bandpass', 1800, 0.7, 0.3 * (0.2 + 0.8 * clamp01(e.strength)), 0.12)
        break
      case 'stream-hit':
        if (ctx.currentTime - lastHitTime >= 0.045) {
          lastHitTime = ctx.currentTime
          noiseBurst('bandpass', 2600, 1.2, 0.08 * (0.2 + 0.8 * clamp01(e.strength)), 0.04)
        }
        break
      case 'paper-drop':
        for (let k = 0; k < 5; k++) {
          noiseBurst('highpass', 3500, 0.5, 0.12 * (0.5 + 0.5 * clamp01(e.strength)), 0.05, k * 0.06)
        }
        break
      case 'flush-start':
        startWhoosh(e.strength, whooshS)
        break
      case 'flush-end':
        stopWhoosh(0.7)
        for (let n = 0; n < 7; n++) {
          bloop(0.55 - n * 0.06, 0.4 * (1 - n * 0.1), 160 + ((n * 37) % 100) - n * 8, 0.1 + n * 0.11)
        }
        noiseBurst('bandpass', 700, 0.9, 0.2, 0.25, 0.95)
        break
      default:
        break
    }
  }

  function silence(): void {
    if (silenced) return
    silenced = true
    setTrickle(0, false)
    stopWhoosh(0.15)
  }

  function isFlush(e: TickFx): boolean {
    return e.type === 'flush-start' || e.type === 'flush-end'
  }

  function onFrame(player: Player, snap: SimSnapshot, fx: readonly TickFx[]): void {
    const tick = Number.isFinite(snap.tick) ? snap.tick : 0
    const prev = lastTick.get(player)
    lastTick.set(player, tick)
    if (!enabled || !ctx) return
    if (!player.playing) {
      silence()
      return
    }
    const list = Array.isArray(fx) ? fx : []
    // seek() delivers no fx; a backward or large forward jump means the flush in flight no longer applies
    if (prev !== undefined && list.length === 0 && (tick < prev || tick - prev > SEEK_JUMP_TICKS)) {
      stopWhoosh(0.15)
    }
    silenced = false
    setTrickle(snap.urineRate, true)
    // after a stall a frame can carry many fx: keep the most recent few, but never drop a flush edge
    const keepFrom = list.length - MAX_FX_PER_FRAME
    let whooshS: number | null = null
    list.forEach((e, i) => {
      if (e == null || !(i >= keepFrom || isFlush(e))) return
      if (e.type === 'flush-start' && whooshS === null) whooshS = maxWhooshS(player.script)
      playFx(e, whooshS ?? maxWhooshS(null))
    })
  }

  function startWatchdog(): void {
    if (watchdog !== null || typeof setInterval === 'undefined') return
    // onFrame may not fire while paused, so poll the play state to let the trickle fade out
    watchdog = setInterval(() => {
      if (!enabled) return
      for (const p of players.keys()) if (p.playing) return
      silence()
    }, WATCHDOG_MS)
  }

  function stopWatchdog(): void {
    if (watchdog !== null) clearInterval(watchdog)
    watchdog = null
  }

  return {
    attach(player) {
      if (destroyed) return () => {}
      players.get(player)?.()
      const off = player.onFrame((snap, fx) => onFrame(player, snap, fx))
      const detach = () => {
        off()
        players.delete(player)
        lastTick.delete(player)
        if (players.size === 0) stopWatchdog()
        silence()
      }
      players.set(player, detach)
      startWatchdog()
      return detach
    },

    setEnabled(on) {
      if (destroyed) return
      enabled = on
      if (on) {
        if (!ensureContext() || !ctx) {
          enabled = false
          return
        }
        if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
        master?.gain.setTargetAtTime(volume, ctx.currentTime, 0.02)
      } else {
        silence()
        if (ctx && master) master.gain.setTargetAtTime(0, ctx.currentTime, 0.02)
      }
    },

    setVolume(v) {
      volume = clamp01(v)
      if (ctx && master && enabled) master.gain.setTargetAtTime(volume, ctx.currentTime, 0.02)
    },

    destroy() {
      if (destroyed) return
      destroyed = true
      enabled = false
      stopWatchdog()
      for (const detach of [...players.values()]) detach()
      players.clear()
      for (const v of voices) {
        try {
          v.onended = null
          v.stop()
          v.disconnect()
        } catch {
          // a source that never started or already stopped is fine
        }
      }
      voices.clear()
      whoosh = null
      try {
        master?.disconnect()
      } catch {
        // already disconnected
      }
      const c = ctx
      ctx = null
      master = trickleGain = null
      trickleFilter = null
      noiseBuf = null
      if (c && c.state !== 'closed') void c.close().catch(() => {})
    },
  }
}
