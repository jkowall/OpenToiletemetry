import { describe, expect, it } from 'vitest'
import { fnv1a32, startTick, totalTicks } from '../contracts/emission.ts'
import type { FlushScript, ScriptEvent } from '../contracts/script.ts'
import { FluidKind, type SimSnapshot } from '../contracts/sim.ts'
import { collectFx } from './collect-fx.ts'
import { makeStoolEvent, makeUrineEvent, FIXTURE_DISCLAIMER } from './fixtures.ts'
import { FLUSH_S, OUTRO_S } from '../script/constants.ts'
import { flushWindowTicks } from '../script/tail.ts'
import { CLEAR_WATER_HEX, createKinematicSolver } from './kinematic.ts'
import { FIXTURE_SCRIPTS } from './index.ts'
import { validateScript } from './validate.ts'
import { MAX_PARTICLES } from './particles.ts'

const [STANDING, SEATED4, PELLETS, LIQUID] = FIXTURE_SCRIPTS as [FlushScript, FlushScript, FlushScript, FlushScript]

function runHashes(script: FlushScript, every = 1): string[] {
  const s = createKinematicSolver()
  s.reset(script)
  const out = [s.hash()]
  const n = totalTicks(script.durationS)
  for (let k = 1; k <= n; k++) {
    s.step()
    if (k % every === 0) out.push(s.hash())
  }
  return out
}

function flushTick(script: FlushScript): number {
  const ev = script.events.find((e) => e.kind === 'flush')!
  return startTick(ev)
}

/** a synthetic script built from the fixture helpers, for presets not in FIXTURE_SCRIPTS */
function customScript(id: string, events: ScriptEvent[], posture: 'standing' | 'seated' = 'seated'): FlushScript {
  const flushT = Math.ceil(Math.max(...events.map((e) => ('t1' in e ? e.t1 : 't' in e ? e.t : 0)))) + 3
  const durationS = flushT + FLUSH_S + OUTRO_S
  return {
    version: 1,
    sessionId: id,
    seed: fnv1a32(id),
    posture,
    dropHeightCm: 18,
    durationS,
    realDurationS: flushT,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: flushT, realT: flushT },
      { simT: durationS, realT: flushT },
    ],
    events: [...events, { kind: 'flush', t: flushT }],
    hud: [],
    disclaimer: FIXTURE_DISCLAIMER,
    demo: true,
  }
}

function assertFinite(snap: SimSnapshot): void {
  const f = snap.fluid
  for (let i = 0; i < f.count; i++) {
    for (const arr of [f.x, f.y, f.vx, f.vy, f.r]) {
      if (!Number.isFinite(arr[i]!)) throw new Error(`non-finite fluid value at tick ${snap.tick}, particle ${i}`)
    }
  }
  for (const b of snap.bodies) {
    for (let i = 0; i < b.segments; i++) {
      if (![b.x[i]!, b.y[i]!, b.r[i]!].every(Number.isFinite)) throw new Error(`non-finite body ${b.id} at tick ${snap.tick}`)
    }
    if (!Number.isFinite(b.submerged)) throw new Error('non-finite submerged')
  }
  for (const p of snap.paper) {
    if (![p.x, p.y, p.angle, p.soaked].every(Number.isFinite)) throw new Error(`non-finite paper at tick ${snap.tick}`)
  }
  const bw = snap.bowl
  if (![bw.waterLevel, bw.turbidity, bw.flush, snap.urineRate, snap.t].every(Number.isFinite)) {
    throw new Error(`non-finite bowl state at tick ${snap.tick}`)
  }
  for (const fx of snap.fx) if (![fx.x, fx.y, fx.strength].every(Number.isFinite)) throw new Error('non-finite fx')
}

describe('fixtures', () => {
  it('provides the four required scripts', () => {
    expect(FIXTURE_SCRIPTS).toHaveLength(4)
    const u = STANDING.events.find((e) => e.kind === 'urine')!
    expect(STANDING.posture).toBe('standing')
    expect(u.kind === 'urine' && u.volumeMl).toBe(420)
    expect(u.kind === 'urine' && u.t1 - u.t0).toBeCloseTo(28, 1)
    const stools = SEATED4.events.filter((e) => e.kind === 'stool')
    expect(stools.map((e) => e.kind === 'stool' && e.bristol)).toEqual([4, 4])
    expect(SEATED4.events.filter((e) => e.kind === 'paper')).toHaveLength(3)
    expect(SEATED4.events.some((e) => e.kind === 'urine' && e.volumeMl === 250)).toBe(true)
    expect(PELLETS.events.some((e) => e.kind === 'stool' && e.preset === 'pellets')).toBe(true)
    expect(LIQUID.events.some((e) => e.kind === 'stool' && e.preset === 'liquid' && e.bristol === 7)).toBe(true)
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s satisfies every script invariant', (_id, script) => {
    expect(validateScript(script)).toEqual([])
  })
})

describe('kinematic solver', () => {
  it('has the contract identity', () => {
    const s = createKinematicSolver()
    expect(s.id).toBe('kinematic')
    expect(s.revision).toBeGreaterThanOrEqual(1)
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s: two fresh runs give identical hash sequences', (_id, script) => {
    const a = runHashes(script, 3)
    const b = runHashes(script, 3)
    expect(a.length).toBeGreaterThan(100)
    expect(b).toEqual(a)
    // and the state actually changes over time
    expect(new Set(a).size).toBeGreaterThan(50)
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s: save/restore reproduces the same hash, repeatedly', (_id, script) => {
    const n = totalTicks(script.durationS)
    const a = Math.floor(n * 0.35)
    const b = Math.floor(n * 0.8)
    const s = createKinematicSolver()
    s.reset(script)
    for (let k = 0; k < a; k++) s.step()
    const cp = s.save()
    const hashAtA = s.hash()
    for (let k = a; k < b; k++) s.step()
    const direct = s.hash()
    for (let round = 0; round < 2; round++) {
      s.restore(cp)
      expect(s.hash()).toBe(hashAtA)
      for (let k = a; k < b; k++) s.step()
      expect(s.hash()).toBe(direct)
    }
    // a different solver instance restores the same checkpoint to the same state
    const other = createKinematicSolver()
    other.reset(script)
    other.restore(cp)
    expect(other.hash()).toBe(hashAtA)
  })

  it('snapshot.tick and t follow the tick rule', () => {
    const s = createKinematicSolver()
    s.reset(STANDING)
    for (let k = 0; k < 240; k++) s.step()
    const snap = s.snapshot()
    expect(snap.tick).toBe(240)
    expect(snap.t).toBeCloseTo(2, 9)
  })

  it.each([
    [STANDING.sessionId, STANDING],
    [SEATED4.sessionId, SEATED4],
  ] as const)('%s: urine volume is conserved', (_id, script) => {
    const s = createKinematicSolver()
    s.reset(script)
    const idx = script.events.findIndex((e) => e.kind === 'urine')
    const ev = script.events[idx]!
    if (ev.kind !== 'urine') throw new Error('fixture has no urine')
    const n = totalTicks(script.durationS)
    for (let k = 1; k <= n; k++) {
      s.step()
      if (k % 97 === 0) {
        const acc = s.account(idx)
        expect(acc.absorbedMl + acc.airborneMl).toBeCloseTo(acc.emittedMl, 6)
      }
      if (k === startTick(ev) + 600) {
        // mid-void: something is in the air
        expect(s.account(idx).airborneMl).toBeGreaterThan(0)
      }
    }
    const acc = s.account(idx)
    expect(Math.abs(acc.emittedMl - ev.volumeMl) / ev.volumeMl).toBeLessThan(0.02)
    expect(acc.absorbedMl + acc.airborneMl).toBeCloseTo(acc.emittedMl, 6)
  })

  it('liquid stool volume is conserved too', () => {
    const s = createKinematicSolver()
    s.reset(LIQUID)
    const idx = LIQUID.events.findIndex((e) => e.kind === 'stool')
    for (let k = 0; k < totalTicks(LIQUID.durationS); k++) s.step()
    const acc = s.account(idx)
    expect(acc.emittedMl).toBeCloseTo(150, 6)
    expect(acc.absorbedMl).toBeCloseTo(150, 6)
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s: no NaN or Infinity in any snapshot', (_id, script) => {
    const s = createKinematicSolver()
    s.reset(script)
    assertFinite(s.snapshot())
    for (let k = 0; k < totalTicks(script.durationS); k++) {
      s.step()
      assertFinite(s.snapshot())
    }
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s: the flush leaves a clean bowl', (_id, script) => {
    const s = createKinematicSolver()
    s.reset(script)
    const ft = flushTick(script)
    // the flush window is the script's own: from the FlushEvent to durationS minus the outro
    const end = ft + flushWindowTicks(script).lengthTicks
    let sawFlushStart = -1
    let sawFlushEnd = -1
    let peakFlush = 0
    let hadContent = false
    for (let k = 1; k <= totalTicks(script.durationS); k++) {
      s.step()
      const snap = s.snapshot()
      if (k === ft) hadContent = snap.bodies.length + snap.paper.length > 0 || snap.bowl.waterLevel > 0.01
      for (const fx of snap.fx) {
        if (fx.type === 'flush-start') sawFlushStart = k
        if (fx.type === 'flush-end') sawFlushEnd = k
      }
      peakFlush = Math.max(peakFlush, snap.bowl.flush)
      if (k >= end) {
        expect(snap.fluid.count).toBe(0)
        expect(snap.bodies).toHaveLength(0)
        expect(snap.paper).toHaveLength(0)
        expect(snap.bowl.waterLevel).toBe(0)
        expect(snap.bowl.turbidity).toBe(0)
        expect(snap.bowl.tintHex).toBe(CLEAR_WATER_HEX)
        expect(snap.bowl.flush).toBe(0)
      }
    }
    expect(hadContent).toBe(true)
    expect(sawFlushStart).toBe(ft + 1)
    expect(sawFlushEnd).toBe(end)
    expect(peakFlush).toBeGreaterThan(0.9)
  })

  it.each(FIXTURE_SCRIPTS.map((s) => [s.sessionId, s] as const))('%s: every stool event raises at least one plop', (_id, script) => {
    const fx = collectFx(createKinematicSolver(), script)
    const starts = script.events.map((e) => startTick(e))
    script.events.forEach((ev, i) => {
      if (ev.kind !== 'stool') return
      // window: from this event's start to the next stool event or the flush
      const next = script.events.findIndex((e, j) => j > i && (e.kind === 'stool' || e.kind === 'flush'))
      const hi = next >= 0 ? starts[next]! : Infinity
      const plops = fx.filter((f) => f.type === 'plop' && f.tick > starts[i]! && f.tick <= hi)
      expect(plops.length, `event ${i}`).toBeGreaterThanOrEqual(1)
      if (ev.preset === 'pellets') expect(plops.length).toBeGreaterThanOrEqual(ev.pieces)
    })
  })

  it('fluid.src maps urine particles to their event and everything else to -1', () => {
    for (const script of [STANDING, SEATED4]) {
      const idx = script.events.findIndex((e) => e.kind === 'urine')
      const s = createKinematicSolver()
      s.reset(script)
      let urineSeen = 0
      let splashSeen = 0
      for (let k = 0; k < totalTicks(script.durationS); k++) {
        s.step()
        if (k % 50 !== 0) continue
        const f = s.snapshot().fluid
        for (let i = 0; i < f.count; i++) {
          if (f.kind[i] === FluidKind.urine) {
            expect(f.src[i]).toBe(idx)
            urineSeen++
          } else if (f.kind[i] === FluidKind.splash || f.kind[i] === FluidKind.water) {
            expect(f.src[i]).toBe(-1)
            splashSeen++
          }
        }
      }
      expect(urineSeen).toBeGreaterThan(100)
      expect(splashSeen).toBeGreaterThan(0)
    }
    // liquid stool carries its stool event index
    const s = createKinematicSolver()
    s.reset(LIQUID)
    const idx = LIQUID.events.findIndex((e) => e.kind === 'stool')
    for (let k = 0; k < startTick(LIQUID.events[idx]!) + 10; k++) s.step()
    const f = s.snapshot().fluid
    let liquid = 0
    for (let i = 0; i < f.count; i++) {
      if (f.kind[i] === FluidKind.liquidStool) {
        expect(f.src[i]).toBe(idx)
        liquid++
      }
    }
    expect(liquid).toBeGreaterThan(0)
  })

  it('runs a 45 s script (5400 ticks) within the step and particle bounds, and in under 5 s', () => {
    const s = createKinematicSolver()
    s.reset(SEATED4)
    expect(totalTicks(SEATED4.durationS)).toBeGreaterThanOrEqual(5400)
    // Wall-clock time is only checked against a generous ceiling (slow runners); the
    // machine-independent bounds are the step count and the peak particle count.
    let ms = 0
    let peak = 0
    let steps = 0
    for (let k = 0; k < 5400; k++) {
      const t0 = performance.now()
      s.step()
      ms += performance.now() - t0
      steps++
      peak = Math.max(peak, s.snapshot().fluid.count)
    }
    expect(steps).toBe(5400)
    expect(s.snapshot().tick).toBe(5400)
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThanOrEqual(MAX_PARTICLES)
    expect(ms).toBeLessThan(5000)
  })

  it('geometry follows the contract and the posture', () => {
    const s = createKinematicSolver()
    s.reset(STANDING)
    const g = s.geometry
    expect(g.rimY).toBe(STANDING.dropHeightCm)
    expect(g.bowlOutline[0]!.y).toBeCloseTo(g.rimY, 6)
    expect(g.bowlOutline[g.bowlOutline.length - 1]!.y).toBeCloseTo(g.rimY, 6)
    expect(Math.min(...g.bowlOutline.map((p) => p.y))).toBeLessThan(0)
    expect(g.urineOrigin.x).toBeLessThan(g.bowlOutline[0]!.x)
    expect(g.urineOrigin.y).toBeGreaterThan(g.rimY + 20)
    expect(g.stoolOrigin.y).toBeLessThan(g.rimY)
    expect(g.stoolOrigin.x).toBeGreaterThan(0)
    for (const p of [g.urineOrigin, g.stoolOrigin, ...g.bowlOutline]) {
      expect(p.x).toBeGreaterThanOrEqual(g.bounds.minX)
      expect(p.x).toBeLessThanOrEqual(g.bounds.maxX)
      expect(p.y).toBeGreaterThanOrEqual(g.bounds.minY)
      expect(p.y).toBeLessThanOrEqual(g.bounds.maxY)
    }
    s.reset(SEATED4)
    expect(s.geometry.urineOrigin.y).toBeLessThan(s.geometry.rimY)
    expect(s.geometry.urineOrigin.x).toBeLessThan(0)
  })

  it('a typical standing stream arcs into the water; a weak one falls short onto the front', () => {
    const half = createKinematicSolver()
    half.reset(STANDING)
    const w = half.geometry.waterHalfWidth
    const urine = STANDING.events.find((e) => e.kind === 'urine')!
    if (urine.kind !== 'urine') throw new Error('no urine')
    const hits = collectFx(createKinematicSolver(), STANDING).filter((f) => f.type === 'stream-hit')
    // while the modeled flow is at or above 15 mL/s, the stream lands in the open water
    const strong = hits.filter((f) => {
      const t = f.tick / 120
      const q = urine.curve.reduce((acc, pt, i, arr) => {
        const nx = arr[i + 1]
        return nx && t >= pt.t && t <= nx.t ? pt.q + ((nx.q - pt.q) * (t - pt.t)) / (nx.t - pt.t) : acc
      }, 0)
      return q >= 15
    })
    expect(strong.length).toBeGreaterThan(20)
    for (const f of strong) expect(Math.abs(f.x)).toBeLessThan(w)

    const weak = customScript('fixture-weak-stream', [makeUrineEvent({ t0: 1, volumeMl: 40, qAvg: 4 })], 'standing')
    const weakHits = collectFx(createKinematicSolver(), weak).filter((f) => f.type === 'stream-hit')
    expect(weakHits.length).toBeGreaterThan(0)
    // it ran down the front slope: every hit is at the front edge of the water
    for (const f of weakHits) expect(f.x).toBeLessThan(-w + 1.5)
  })

  it('a log longer than the drop docks: it reaches the water while still attached', () => {
    const s = createKinematicSolver()
    s.reset(SEATED4)
    let docked = false
    let releasedLater = false
    for (let k = 0; k < totalTicks(SEATED4.durationS); k++) {
      s.step()
      const snap = s.snapshot()
      for (const b of snap.bodies) {
        if (b.attached && b.y[0]! < snap.bowl.waterLevel) docked = true
        if (docked && !b.attached && b.eventIndex === 2) releasedLater = true
      }
    }
    expect(docked).toBe(true)
    expect(releasedLater).toBe(true)
  })

  it('presets differ: soft blobs and mushy break into several bodies, pellets are single circles', () => {
    const blobs = customScript('fixture-bristol5', [makeStoolEvent({ t0: 1, bristol: 5, lengthCm: 14 })])
    const mushy = customScript('fixture-bristol6', [makeStoolEvent({ t0: 1, bristol: 6, lengthCm: 12 })])
    const lumpy = customScript('fixture-bristol2', [makeStoolEvent({ t0: 1, bristol: 2, lengthCm: 9 })])
    const maxBodies = (script: FlushScript) => {
      const s = createKinematicSolver()
      s.reset(script)
      let most = 0
      let maxSeg = 0
      let radii = new Set<number>()
      for (let k = 0; k < flushTick(script); k++) {
        s.step()
        const snap = s.snapshot()
        most = Math.max(most, snap.bodies.length)
        for (const b of snap.bodies) {
          maxSeg = Math.max(maxSeg, b.segments)
          radii = new Set([...radii, ...Array.from(b.r.slice(0, b.segments), (r) => Math.round(r * 100))])
        }
      }
      return { most, maxSeg, radii: radii.size }
    }
    for (const sc of [blobs, mushy, lumpy]) expect(validateScript(sc)).toEqual([])
    const b = maxBodies(blobs)
    const m = maxBodies(mushy)
    const l = maxBodies(lumpy)
    const p = maxBodies(PELLETS)
    expect(b.most).toBeGreaterThanOrEqual(3)
    expect(m.most).toBeGreaterThan(b.most)
    expect(l.most).toBe(1)
    expect(l.radii).toBeGreaterThan(3)
    expect(p.most).toBe(7)
    expect(p.maxSeg).toBe(1)
    for (const sc of [blobs, mushy, lumpy]) {
      const plops = collectFx(createKinematicSolver(), sc).filter((f) => f.type === 'plop')
      expect(plops.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('paper flutters down, lands, soaks and sinks', () => {
    const s = createKinematicSolver()
    s.reset(SEATED4)
    const fx = collectFx(createKinematicSolver(), SEATED4).filter((f) => f.type === 'paper-drop')
    expect(fx).toHaveLength(3)
    const ft = flushTick(SEATED4)
    let firstSoak = 0
    for (let k = 0; k < ft; k++) {
      s.step()
      const p = s.snapshot().paper[0]
      if (p) firstSoak = p.soaked
    }
    expect(firstSoak).toBeGreaterThan(0.5)
  })

  it('the bowl rises with absorbed volume and takes on the void colour', () => {
    const s = createKinematicSolver()
    s.reset(STANDING)
    const ft = flushTick(STANDING)
    for (let k = 0; k < ft - 1; k++) s.step()
    const snap = s.snapshot()
    expect(snap.bowl.waterLevel).toBeGreaterThan(1)
    expect(snap.bowl.tintHex).not.toBe(CLEAR_WATER_HEX)
  })

  it('tolerates malformed scripts without throwing', () => {
    const s = createKinematicSolver()
    const broken = {
      ...STANDING,
      dropHeightCm: Number.NaN,
      seed: Number.NaN,
      events: [
        { kind: 'mystery', t: 1 } as unknown as ScriptEvent,
        { ...makeUrineEvent({ t0: 0.5, volumeMl: 10, qAvg: 10 }), exitAreaMm2: Number.NaN, colorHex: 'nope' },
        { ...makeStoolEvent({ t0: 1, bristol: 4, lengthCm: 0.0 }), t1: 1, extrusionSpeedCmS: 0 },
        { kind: 'flush', t: 2 },
      ],
    } as FlushScript
    s.reset(broken)
    for (let k = 0; k < totalTicks(broken.durationS); k++) {
      s.step()
      assertFinite(s.snapshot())
    }
    expect(s.snapshot().bodies).toHaveLength(0)
  })
})

describe('SimSnapshot.particlePool (analytic pool)', () => {
  it('is absent from every kinematic snapshot', () => {
    const s = createKinematicSolver()
    for (const script of FIXTURE_SCRIPTS) {
      s.reset(script)
      expect('particlePool' in s.snapshot()).toBe(false)
      for (let k = 0; k < 600; k++) s.step()
      expect(s.snapshot().particlePool).toBeUndefined()
    }
  })

  it('hash(), save() and restore() are unaffected by the optional field', () => {
    const script = FIXTURE_SCRIPTS[FIXTURE_SCRIPTS.length - 1]!
    const a = createKinematicSolver()
    a.reset(script)
    for (let k = 0; k < 900; k++) a.step()
    const saved = a.save()
    const hash = a.hash()
    // A consumer that decorates the snapshot (borrowed view) changes nothing in the state.
    const snap = a.snapshot() as SimSnapshot & { particlePool?: boolean }
    snap.particlePool = true
    expect(a.hash()).toBe(hash)
    expect(JSON.stringify(saved)).not.toMatch(/particlePool/)
    expect(a.snapshot().particlePool).toBeUndefined()
    const b = createKinematicSolver()
    b.reset(script)
    b.restore(saved)
    expect(b.hash()).toBe(hash)
    expect(b.snapshot().particlePool).toBeUndefined()
    for (let k = 0; k < 300; k++) {
      a.step()
      b.step()
    }
    expect(b.hash()).toBe(a.hash())
  })
})
