import { describe, expect, it } from 'vitest'
import { fnv1a32, realTimeAt } from '../contracts/emission.ts'
import { BRISTOL_PRESET } from '../contracts/models.ts'
import type { FlushScript, ScriptEvent } from '../contracts/script.ts'
import { FIXTURE_SCRIPTS } from './index.ts'

const KIND_ORDER = ['caption', 'urine', 'stool', 'paper', 'flush']

function startOf(ev: ScriptEvent): number {
  return ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t0
}

function check(script: FlushScript): void {
  expect(script.version).toBe(1)
  expect(script.seed).toBe(fnv1a32(script.sessionId))
  expect(script.demo).toBe(true)
  expect(script.disclaimer.length).toBeGreaterThan(0)
  expect(script.dropHeightCm).toBeGreaterThan(0)

  // events sorted by start, ties by kind
  for (let k = 1; k < script.events.length; k++) {
    const a = script.events[k - 1]!
    const b = script.events[k]!
    const ta = startOf(a)
    const tb = startOf(b)
    expect(tb).toBeGreaterThanOrEqual(ta)
    if (ta === tb) expect(KIND_ORDER.indexOf(b.kind)).toBeGreaterThanOrEqual(KIND_ORDER.indexOf(a.kind))
  }

  // exactly one flush, and nothing starts after it
  const flushes = script.events.filter((e) => e.kind === 'flush')
  expect(flushes).toHaveLength(1)
  const flush = flushes[0]!
  if (flush.kind !== 'flush') throw new Error('unreachable')
  for (const ev of script.events) expect(startOf(ev)).toBeLessThanOrEqual(flush.t)
  expect(script.durationS).toBeGreaterThan(flush.t)

  // timeline: (0, 0) first, (durationS, realDurationS) last, strictly increasing sim time
  const tl = script.timeline
  expect(tl[0]).toEqual({ simT: 0, realT: 0 })
  expect(tl[tl.length - 1]).toEqual({ simT: script.durationS, realT: script.realDurationS })
  for (let k = 1; k < tl.length; k++) {
    expect(tl[k]!.simT).toBeGreaterThan(tl[k - 1]!.simT)
    expect(tl[k]!.realT).toBeGreaterThanOrEqual(tl[k - 1]!.realT)
  }
  expect(realTimeAt(script, flush.t)).toBeCloseTo(script.realDurationS, 9)

  let evacuation = 0
  for (const ev of script.events) {
    if (ev.kind === 'urine') {
      expect(ev.volumeMl).toBeGreaterThan(0)
      expect(ev.t1).toBeGreaterThan(ev.t0)
      const c = ev.curve
      expect(c.length).toBeGreaterThanOrEqual(3)
      expect(c[0]).toEqual({ t: ev.t0, q: 0 })
      expect(c[c.length - 1]).toEqual({ t: ev.t1, q: 0 })
      let integral = 0
      for (let k = 1; k < c.length; k++) {
        expect(c[k]!.t).toBeGreaterThan(c[k - 1]!.t)
        expect(c[k]!.q).toBeGreaterThanOrEqual(0)
        integral += 0.5 * (c[k]!.q + c[k - 1]!.q) * (c[k]!.t - c[k - 1]!.t)
      }
      expect(Math.abs(integral - ev.volumeMl) / ev.volumeMl).toBeLessThan(0.01)
      expect(ev.exitAreaMm2).toBeGreaterThan(0)
      expect(ev.colorHex).toMatch(/^#[0-9a-f]{6}$/i)
      // slope 1 across the event
      expect(realTimeAt(script, ev.t1) - realTimeAt(script, ev.t0)).toBeCloseTo(ev.t1 - ev.t0, 9)
    } else if (ev.kind === 'stool') {
      expect(ev.evacuationIndex).toBe(evacuation++)
      expect(ev.preset).toBe(BRISTOL_PRESET[ev.bristol])
      expect(ev.t1).toBeCloseTo(ev.t0 + ev.lengthCm / ev.extrusionSpeedCmS, 9)
      expect(ev.t1 - ev.t0).toBeLessThanOrEqual(20)
      expect(ev.pieces).toBeGreaterThanOrEqual(1)
      if (ev.pieces > 1) expect(ev.preset).toBe('pellets')
      expect(ev.pieceDensity).toHaveLength(ev.pieces)
      for (const rho of ev.pieceDensity) expect(rho).toBeGreaterThan(0)
      expect(realTimeAt(script, ev.t1) - realTimeAt(script, ev.t0)).toBeCloseTo(ev.t1 - ev.t0, 9)
    }
  }

  for (const item of script.hud) {
    expect(['measured', 'derived', 'modeled']).toContain(item.kind)
    expect(item.label.length).toBeGreaterThan(0)
  }
}

describe('MPM fixture scripts', () => {
  it('exports two or three scripts with distinct synthetic session ids', () => {
    expect(FIXTURE_SCRIPTS.length).toBeGreaterThanOrEqual(2)
    expect(FIXTURE_SCRIPTS.length).toBeLessThanOrEqual(3)
    const ids = FIXTURE_SCRIPTS.map((s) => s.sessionId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id.startsWith('mpm-fixture-')).toBe(true)
  })

  for (const script of FIXTURE_SCRIPTS) {
    it(`${script.sessionId} satisfies the script invariants`, () => {
      check(script)
    })
  }

  it('covers a stream into the pool and a stool material', () => {
    const kinds = FIXTURE_SCRIPTS.map((s) => new Set(s.events.map((e) => e.kind)))
    expect(kinds.some((k) => k.has('urine'))).toBe(true)
    expect(kinds.some((k) => k.has('stool'))).toBe(true)
    expect(FIXTURE_SCRIPTS.some((s) => s.posture === 'standing')).toBe(true)
    expect(FIXTURE_SCRIPTS.some((s) => s.posture === 'seated')).toBe(true)
  })

  it('uses wellness wording only and no em dashes', () => {
    const text = JSON.stringify(FIXTURE_SCRIPTS)
    expect(text.includes(String.fromCharCode(0x2014))).toBe(false)
    expect(/abnormal|diagnos|disease/i.test(text)).toBe(false)
    expect(/thr_pat_/.test(text)).toBe(false)
  })
})
