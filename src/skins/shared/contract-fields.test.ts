/**
 * The contract fields the skins read since the second review round:
 *  - FlushScript.inputSource ('made-up' means typed-in inputs; the session id is only a
 *    deprecated fallback),
 *  - SimSnapshot.particlePool (the particle count is only a fallback),
 *  - UrineEvent.timing (anything but 'delivered' is modeled timing),
 *  - an unknown real session length (the real clock reads "not measured").
 */
import { describe, expect, it } from 'vitest'
import type { FlushScript, HudItem, UrineEvent } from '../../contracts/script.ts'
import { FluidKind, type SceneGeometry, type SimSnapshot, type Skin } from '../../contracts/sim.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver } from '../../sim/index.ts'
import { skin as blueprint } from '../blueprint/index.ts'
import { titleBlockRows } from '../blueprint/layers/panel.ts'
import { skin as clay } from '../clay/index.ts'
import { clockReadout } from '../clay/overlay.ts'
import { skin as cutaway } from '../cutaway/index.ts'
import {
  DENSE_POOL_MIN_PARTICLES,
  HUD_SESSION_CLOCK,
  HUD_URINE_TIMING,
  PLAYGROUND_SESSION_ID,
  hasParticlePool,
  hudWithProvenance,
  inputsAreMadeUp,
  isPooledParticle,
  poolLevel,
  poolSurface,
  realClockMeasured,
} from './scene-info.ts'

const SKINS: Skin[] = [cutaway, blueprint, clay]

interface FillRec {
  /** bounding box of the path that was filled, screen px */
  box: [number, number, number, number]
  arcs: number
}

/** A Canvas 2D stand-in that records text and, per fill(), the filled path's extent. */
function recorder(): { ctx: CanvasRenderingContext2D; texts: string[]; fills: FillRec[] } {
  const texts: string[] = []
  const fills: FillRec[] = []
  const props: Record<string, unknown> = { font: '10px sans-serif', globalAlpha: 1 }
  const gradient = { addColorStop: () => {} }
  let path: { x: number; y: number }[] = []
  let arcs = 0
  // transforms are tracked only as translate/scale/setTransform offsets; rotation is
  // ignored, which is enough to compare two renders of the same scene
  let tf = { a: 1, d: 1, e: 0, f: 0 }
  const stack: (typeof tf)[] = []
  const pt = (x: number, y: number) => path.push({ x: tf.a * x + tf.e, y: tf.d * y + tf.f })
  const methods: Record<string, (...a: number[]) => unknown> = {
    measureText: (text: unknown) => {
      const size = parseFloat(/([\d.]+)px/.exec(String(props.font))?.[1] ?? '10')
      return { width: String(text).length * size * 0.56 }
    },
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createPattern: () => null,
    getTransform: () => ({ a: tf.a, b: 0, c: 0, d: tf.d, e: tf.e, f: tf.f }),
    save: () => {
      stack.push({ ...tf })
    },
    restore: () => {
      tf = stack.pop() ?? tf
    },
    setTransform: (a: number, _b: number, _c: number, d: number, e: number, f: number) => {
      tf = { a, d, e, f }
    },
    translate: (x: number, y: number) => {
      tf = { ...tf, e: tf.e + tf.a * x, f: tf.f + tf.d * y }
    },
    scale: (x: number, y: number) => {
      tf = { ...tf, a: tf.a * x, d: tf.d * y }
    },
    beginPath: () => {
      path = []
      arcs = 0
    },
    moveTo: (x: number, y: number) => pt(x, y),
    lineTo: (x: number, y: number) => pt(x, y),
    quadraticCurveTo: (_cx: number, _cy: number, x: number, y: number) => pt(x, y),
    bezierCurveTo: (_a: number, _b: number, _c: number, _d: number, x: number, y: number) => pt(x, y),
    arc: (x: number, y: number, r: number) => {
      arcs++
      pt(x - r, y - r)
      pt(x + r, y + r)
    },
    ellipse: (x: number, y: number, rx: number, ry: number) => {
      pt(x - rx, y - ry)
      pt(x + rx, y + ry)
    },
    rect: (x: number, y: number, w: number, h: number) => {
      pt(x, y)
      pt(x + w, y + h)
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      fills.push({ box: [tf.a * x + tf.e, tf.d * y + tf.f, tf.a * (x + w) + tf.e, tf.d * (y + h) + tf.f], arcs: 0 })
    },
    fill: () => {
      if (path.length === 0) return
      const xs = path.map((p) => p.x)
      const ys = path.map((p) => p.y)
      fills.push({ box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], arcs })
    },
  }
  const ctx = new Proxy(
    {},
    {
      get(_t, key: string) {
        if (key in props) return props[key]
        if (key === 'fillText' || key === 'strokeText') return (t: unknown) => texts.push(String(t))
        return (...args: number[]) => methods[key]?.(...args)
      },
      set(_t, key: string, value) {
        props[key] = value
        return true
      },
    },
  ) as unknown as CanvasRenderingContext2D
  return { ctx, texts, fills }
}

function kinematicAt(script: FlushScript, f: number): { snap: SimSnapshot; geometry: SceneGeometry } {
  const s = createKinematicSolver()
  s.reset(script)
  const target = Math.round(script.durationS * f * 120)
  for (let i = 0; i < target; i++) s.step()
  return { snap: structuredClone(s.snapshot()), geometry: s.geometry }
}

/** A snapshot whose bowl water is n resting particles well below `level`. */
function poolSnapshot(n: number, level: number, particlePool: boolean | undefined, urineSrc = -1): SimSnapshot {
  const mk = () => new Float32Array(n)
  const fluid = { count: n, x: mk(), y: mk(), vx: mk(), vy: mk(), r: mk(), kind: new Uint8Array(n), src: new Int16Array(n) }
  for (let i = 0; i < n; i++) {
    fluid.x[i] = -6 + (i % 40) * 0.3
    fluid.y[i] = -4 - Math.floor(i / 40) * 0.3
    fluid.r[i] = 0.2
    const urine = urineSrc >= 0 && i % 9 === 0
    fluid.kind[i] = urine ? FluidKind.urine : FluidKind.water
    fluid.src[i] = urine ? urineSrc : -1
  }
  const snap: SimSnapshot = {
    t: 5,
    tick: 600,
    fluid,
    bodies: [],
    paper: [],
    bowl: { waterLevel: level, tintHex: '#d8e6a0', turbidity: 0.1, flush: 0 },
    urineRate: 0,
    fx: [],
  }
  if (particlePool !== undefined) snap.particlePool = particlePool
  return snap
}

const VIEW = { width: 1280, height: 720, dpr: 1 }
const OPTS = { hud: false, burnLabels: false }

describe('FlushScript.inputSource', () => {
  it('decides made-up inputs; the session id is only the fallback when the field is absent', () => {
    expect(inputsAreMadeUp({ sessionId: 'SE-abc', inputSource: 'made-up' })).toBe(true)
    expect(inputsAreMadeUp({ sessionId: PLAYGROUND_SESSION_ID, inputSource: 'device' })).toBe(false)
    expect(inputsAreMadeUp({ sessionId: 'SE-abc', inputSource: 'device' })).toBe(false)
    expect(inputsAreMadeUp({ sessionId: PLAYGROUND_SESSION_ID })).toBe(true)
    expect(inputsAreMadeUp({ sessionId: 'SE-abc' })).toBe(false)
  })

  it.each(SKINS.map((s) => [s.id, s] as const))('%s labels inputs as made up from the field, under any session id', (_id, skin) => {
    const base = FIXTURE_SCRIPTS[1]!
    const { snap, geometry } = kinematicAt(base, 0.5)
    const madeUp: FlushScript = { ...base, sessionId: 'what-if-7', inputSource: 'made-up' }
    const device: FlushScript = { ...base, sessionId: PLAYGROUND_SESSION_ID, inputSource: 'device' }
    for (const v of [{ width: 390, height: 390 }, { width: 1280, height: 720 }]) {
      const a = recorder()
      skin.draw(a.ctx, { ...v, dpr: 1 }, snap, geometry, madeUp, { hud: true, burnLabels: true })
      const joined = a.texts.join(' ').toLowerCase()
      expect(joined).not.toMatch(/(?<!not )\bmeasured\b/)
      expect(a.texts).not.toContain('MEA')
      expect(a.texts).not.toContain('[M]')
      expect(joined).toMatch(/made-up|\binp\b|\[i\]/)
      // 'device' wins over the deprecated playground id
      const b = recorder()
      skin.draw(b.ctx, { ...v, dpr: 1 }, snap, geometry, device, { hud: true, burnLabels: true })
      expect(b.texts.join(' ').toLowerCase()).not.toMatch(/made-up|\binp\b|\[i\]/)
    }
  })
})

describe('SimSnapshot.particlePool', () => {
  it('decides the pool; the particle count is only the fallback when the field is absent', () => {
    expect(hasParticlePool(poolSnapshot(0, 2, true))).toBe(true)
    expect(hasParticlePool(poolSnapshot(3000, 2, false))).toBe(false)
    expect(hasParticlePool(poolSnapshot(3000, 2, undefined))).toBe(true)
    expect(hasParticlePool(poolSnapshot(DENSE_POOL_MIN_PARTICLES - 1, 2, undefined))).toBe(false)
  })

  it('counts water and settled urine as pooled, the stream and splash as airborne', () => {
    expect(isPooledParticle(FluidKind.water, 30, 0)).toBe(true)
    expect(isPooledParticle(FluidKind.urine, 0.2, 0)).toBe(true)
    expect(isPooledParticle(FluidKind.urine, 3, 0)).toBe(false)
    expect(isPooledParticle(FluidKind.splash, -2, 0)).toBe(false)
    expect(isPooledParticle(FluidKind.liquidStool, Number.NaN, 0)).toBe(false)
  })

  it('separates pooled from airborne at the particle surface when it is above waterLevel', () => {
    const snap = poolSnapshot(400, -20, true)
    // water particles span y -4 .. -6.7, far above the reported level
    expect(poolLevel(snap)).toBeGreaterThan(-4.5)
    expect(poolLevel(poolSnapshot(400, 3, true))).toBe(3)
  })

  it('traces the top edge of a body as one run per separate body', () => {
    const f = { x: new Float32Array([0, 1, 2, 20, 21]), y: new Float32Array([0, 0.5, 0, 0, 0]), r: new Float32Array(5).fill(0.5) }
    const map = { x: (c: number) => c * 10, y: (c: number) => -c * 10, len: (c: number) => c * 10 }
    const runs = poolSurface(f, [0, 1, 2, 3, 4], map, 1, 1, 2)
    expect(runs).toHaveLength(2)
    const top = Math.min(...runs[0]!.map((p) => p.y))
    expect(top).toBeCloseTo(-10, 0)
  })

  it.each(SKINS.map((s) => [s.id, s] as const))(
    '%s draws no flat fill at waterLevel over a particle pool, and the particles as one body',
    (_id, skin) => {
      const geometry = kinematicAt(FIXTURE_SCRIPTS[0]!, 0).geometry
      const script = FIXTURE_SCRIPTS[0]!
      const urineSrc = script.events.findIndex((e) => e.kind === 'urine')
      const boxesAt = (level: number, pool: boolean | undefined, n = 600) => {
        const rec = recorder()
        skin.draw(rec.ctx, VIEW, poolSnapshot(n, level, pool, urineSrc), geometry, script, OPTS)
        return rec.fills
      }
      const key = (f: FillRec) => f.box.map((v) => v.toFixed(1)).join(',')
      // the pooled body: the fill with the most circles in it
      const body = (fills: FillRec[]) => fills.reduce((m, f) => (f.arcs > m.arcs ? f : m))
      // A fill that moves with waterLevel and covers the pooled body is a flat fill at the
      // level (level annotations beside the bowl, such as a WL marker, may move). Control: without a pool
      // (particlePool false) such a fill exists, so the check can see one.
      const flatFills = (a: FillRec[], b: FillRec[]) => {
        const kb = new Set(b.map(key))
        const r = body(a).box
        const area = (r[2] - r[0]) * (r[3] - r[1])
        const overlap = (f: FillRec) =>
          Math.max(0, Math.min(f.box[2], r[2]) - Math.max(f.box[0], r[0])) * Math.max(0, Math.min(f.box[3], r[3]) - Math.max(f.box[1], r[1]))
        return a.filter((f) => !kb.has(key(f)) && overlap(f) >= area * 0.5)
      }
      expect(flatFills(boxesAt(1, false), boxesAt(-1, false)).length).toBeGreaterThan(0)
      expect(flatFills(boxesAt(1, true), boxesAt(-1, true))).toEqual([])
      // every water particle is in one fill (the pooled body), and the number of fills
      // does not grow with the number of pooled particles
      const water = poolSnapshot(600, 1, true, urineSrc).fluid.kind.filter((k) => k === FluidKind.water).length
      expect(body(boxesAt(1, true)).arcs).toBeGreaterThanOrEqual(water)
      expect(boxesAt(1, true, 1200).length).toBe(boxesAt(1, true, 600).length)
    },
  )
})

describe('UrineEvent.timing', () => {
  const urineIdx = FIXTURE_SCRIPTS[0]!.events.findIndex((e) => e.kind === 'urine')
  function withTiming(timing: UrineEvent['timing'], hud: HudItem[]): FlushScript {
    const base = FIXTURE_SCRIPTS[0]!
    const events = base.events.map((e, i) => (i === urineIdx ? { ...(e as UrineEvent), timing } : e))
    return { ...base, events, hud: [...base.hud.filter((h) => h.id !== HUD_URINE_TIMING), ...hud] }
  }

  it('shows a modeled timing row once, forcing the kind when the script says otherwise', () => {
    const ev = FIXTURE_SCRIPTS[0]!.events[urineIdx] as UrineEvent
    const emitted: HudItem = { id: HUD_URINE_TIMING, label: 'Void timing', value: 'placed to fit the session', unit: '', kind: 'measured', t0: ev.t0, t1: ev.t1 }
    const a = hudWithProvenance(withTiming('fitted', [emitted])).filter((h) => h.id === HUD_URINE_TIMING)
    expect(a).toHaveLength(1)
    expect(a[0]!.kind).toBe('modeled')
    // an older script without the row gets one modeled row for the event's window
    const b = hudWithProvenance(withTiming('none', [])).filter((h) => h.id === HUD_URINE_TIMING)
    expect(b).toEqual([expect.objectContaining({ kind: 'modeled', t0: ev.t0, t1: ev.t1 })])
    // delivered timing adds nothing
    expect(hudWithProvenance(withTiming('delivered', [])).some((h) => h.id === HUD_URINE_TIMING)).toBe(false)
    expect(hudWithProvenance(withTiming(undefined, [])).some((h) => h.id === HUD_URINE_TIMING)).toBe(false)
  })

  it.each(SKINS.map((s) => [s.id, s] as const))('%s shows the stream timing as modeled in the readout', (_id, skin) => {
    const ev = FIXTURE_SCRIPTS[0]!.events[urineIdx] as UrineEvent
    const script = withTiming('as-end', [
      { id: HUD_URINE_TIMING, label: 'Void timing', value: 'timestamp read as the end of the void', unit: '', kind: 'measured', t0: ev.t0, t1: ev.t1 },
    ])
    const s = createKinematicSolver()
    s.reset(script)
    const target = Math.round(((ev.t0 + ev.t1) / 2) * 120)
    for (let i = 0; i < target; i++) s.step()
    const rec = recorder()
    skin.draw(rec.ctx, VIEW, s.snapshot(), s.geometry, script, { hud: true, burnLabels: true })
    const at = rec.texts.findIndex((t) => /void timing/i.test(t))
    expect(at, rec.texts.join(' | ')).toBeGreaterThanOrEqual(0)
    expect(rec.texts.filter((t) => /void timing/i.test(t))).toHaveLength(1)
    // the provenance drawn for that row is the modeled one, in each skin's own wording
    const near = rec.texts.slice(Math.max(0, at - 2), at + 3).join(' ')
    expect(near).toMatch(/MOD|\[~\]|MODELED/)
    expect(rec.texts.slice(Math.max(0, at - 1), at + 1).join(' ')).not.toMatch(/\bMEA\b|\[M\]|\bMEASURED\b/)
  })
})

describe('unknown real session length', () => {
  function unknownClock(): FlushScript {
    const base = FIXTURE_SCRIPTS[0]!
    return {
      ...base,
      hud: [
        ...base.hud,
        {
          id: HUD_SESSION_CLOCK,
          label: 'Session clock',
          value: 'not measured (session length unknown; real time shown covers the events only)',
          unit: '',
          kind: 'modeled',
        },
      ],
    }
  }

  it('is detected from the clock row or a missing real duration', () => {
    expect(realClockMeasured(FIXTURE_SCRIPTS[0]!)).toBe(true)
    expect(realClockMeasured(unknownClock())).toBe(false)
    expect(realClockMeasured({ hud: [], realDurationS: Number.NaN })).toBe(false)
    expect(realClockMeasured({ hud: [], realDurationS: null as never })).toBe(false)
  })

  it('reads "not measured" on every clock card, never 0:00 or NaN', () => {
    const script = unknownClock()
    expect(clockReadout(script, 3).real).toBe('not measured')
    const rows = titleBlockRows(script, 3)
    expect(rows.find((r) => r.label === 'REAL T')?.value).toBe('NOT MEASURED')
    const nan: FlushScript = { ...FIXTURE_SCRIPTS[0]!, realDurationS: Number.NaN, timeline: [{ simT: 0, realT: Number.NaN }] }
    for (const skin of SKINS) {
      for (const s of [script, nan]) {
        const { snap, geometry } = kinematicAt(FIXTURE_SCRIPTS[0]!, 0.3)
        for (const v of [{ width: 390, height: 390 }, { width: 1280, height: 720 }]) {
          const rec = recorder()
          // HUD off: the words must come from the clock card, not from a readout row
          skin.draw(rec.ctx, { ...v, dpr: 1 }, snap, geometry, s, { hud: false, burnLabels: true })
          const joined = rec.texts.join(' | ')
          expect(joined, `${skin.id} ${v.width}`).toMatch(/not measured/i)
          expect(joined, `${skin.id} ${v.width}`).not.toMatch(/NaN/)
          // the real clock never shows a zero time in place of the unknown length
          expect(joined, `${skin.id} ${v.width}`).not.toMatch(/real\s*(t\s*)?:?\s*0?0:00(\.0)?\b/i)
        }
      }
    }
  })
})
