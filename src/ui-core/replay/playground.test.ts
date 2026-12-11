import { describe, expect, it } from 'vitest'
import { validateScript } from '../../script/index.ts'
import { FIXTURE_REGISTRY } from '../../script/index.ts'
import { compilePlayground } from './compile.ts'
import { describeEvents, isReplayable } from './describe.ts'
import {
  buildPlaygroundSession,
  changedInputs,
  INPUT_METRIC_IDS,
  typedInputIds,
  DEFAULT_INPUTS,
  LEAD_S,
  describeInputs,
  LIMITS,
  PLAYGROUND_SESSION_ID,
  playgroundSettings,
  sanitizeInputs,
} from './playground.ts'

describe('sanitizeInputs', () => {
  it('fills defaults, clamps ranges and keeps peak flow at or above average', () => {
    expect(sanitizeInputs({})).toEqual(DEFAULT_INPUTS)
    const s = sanitizeInputs({ urineMl: 5000, qAvgMlS: 20, qMaxMlS: 5, bristol: 9.4, paperWads: -2, dropHeightCm: Number.NaN })
    expect(s.urineMl).toBe(LIMITS.urineMl.max)
    expect(s.qMaxMlS).toBe(20)
    expect(s.bristol).toBe(7)
    expect(s.paperWads).toBe(0)
    expect(s.dropHeightCm).toBe(DEFAULT_INPUTS.dropHeightCm)
  })

  it('rejects unknown enum values', () => {
    const s = sanitizeInputs({ posture: 'squatting' as never, size: 'huge' as never, buoyancy: 'hovering' as never })
    expect(s.posture).toBe(DEFAULT_INPUTS.posture)
    expect(s.size).toBe(DEFAULT_INPUTS.size)
    expect(s.buoyancy).toBe(DEFAULT_INPUTS.buoyancy)
  })
})

describe('buildPlaygroundSession', () => {
  it('is deterministic and clearly synthetic', () => {
    const a = buildPlaygroundSession(DEFAULT_INPUTS)
    const b = buildPlaygroundSession({ ...DEFAULT_INPUTS })
    expect(a).toEqual(b)
    expect(a.id).toBe(PLAYGROUND_SESSION_ID)
    expect(a.start.startsWith('2000-01-01')).toBe(true)
    expect(a.tags).toContain('what-if')
  })

  it('maps the sliders onto the void and stool records', () => {
    const s = buildPlaygroundSession({ ...DEFAULT_INPUTS, urineMl: 400, qAvgMlS: 10, qMaxMlS: 20, bristol: 6, size: 'large', buoyancy: 'floating', paperWads: 3 })
    expect(s.voids).toHaveLength(1)
    const v = s.voids[0]!
    // only typed inputs are set; computed timings are left null (HON-08)
    expect([v.volumeMl, v.qAvgMlS, v.qMaxMlS, v.activeS, v.flowAvailable]).toEqual([400, 10, 20, null, true])
    expect(s.stool).toMatchObject({ bristol: 6, diameter: 'large', volume: 'large', buoyancy: 'floating', tpWads: 3 })
    expect(s.stool).toMatchObject({ evacuations: null, timeToFirstS: null, activeEvacuationS: null, wrapUpS: null })
    // the replay still draws the stool after the void has finished
    const c = compilePlayground({ ...DEFAULT_INPUTS, urineMl: 400, qAvgMlS: 10, qMaxMlS: 20 }, [])
    expect(c.ok).toBe(true)
    if (!c.ok) return
    const u = c.script.events.find((e) => e.kind === 'urine')!
    const st = c.script.events.find((e) => e.kind === 'stool')!
    expect(st.kind === 'stool' && u.kind === 'urine' && st.t0 >= u.t1).toBe(true)
  })

  it('never shows an untyped computed value as a made-up input (HON-08)', () => {
    const c = compilePlayground(DEFAULT_INPUTS, [])
    expect(c.ok).toBe(true)
    if (!c.ok) return
    const measured = c.script.hud.filter((h) => h.kind === 'measured').map((h) => h.id)
    // only readouts of slider inputs may carry the measured kind (shown as made-up input)
    const inputIds = new Set(Object.values(INPUT_METRIC_IDS).flat())
    for (const id of measured) expect(inputIds.has(id), id).toBe(true)
    const facts = describeEvents(c.script, { metrics: {} }).flatMap((i) => i.facts)
    expect(facts.some((f) => /Active evacuation/.test(f.label) && f.kind === 'measured')).toBe(false)
  })

  it('maps the inputs the user set to the readouts they drive', () => {
    expect([...typedInputIds(['urineMl', 'paperWads'])].sort()).toEqual(['stool.tp_wads', 'urine.volume'])
    expect(changedInputs(DEFAULT_INPUTS, { ...DEFAULT_INPUTS, bristol: 6, posture: 'standing' }).sort()).toEqual(['bristol', 'posture'])
  })

  it('drops the void at zero volume and the stool when unticked', () => {
    const s = buildPlaygroundSession({ ...DEFAULT_INPUTS, urineMl: 0, stool: false })
    expect(s.voids).toEqual([])
    expect(s.stool).toBeNull()
    expect(s.hasUrination).toBe(false)
    expect(s.hasStool).toBe(false)
  })

  it('uses project default settings, never the dataset body mass', () => {
    const st = playgroundSettings({ ...DEFAULT_INPUTS, posture: 'standing', dropHeightCm: 20 })
    expect(st.posture).toBe('standing')
    expect(st.dropHeightCm).toBe(20)
    expect(st.bodyMassKg).toBe(80)
  })

  it('describes the inputs in plain words', () => {
    expect(describeInputs({ ...DEFAULT_INPUTS, stool: false })).toMatch(/no stool/)
    expect(describeInputs({ ...DEFAULT_INPUTS, urineMl: 0 })).toMatch(/^no urine/)
  })
})

describe('compilePlayground', () => {
  const corners = [
    DEFAULT_INPUTS,
    { ...DEFAULT_INPUTS, urineMl: 800, qAvgMlS: 2, qMaxMlS: 2, posture: 'standing' as const, stool: false },
    { ...DEFAULT_INPUTS, urineMl: 0, bristol: 1, size: 'small' as const, buoyancy: 'mixed' as const, paperWads: 6 },
    { ...DEFAULT_INPUTS, urineMl: 10, qAvgMlS: 30, qMaxMlS: 50, bristol: 7, size: 'large' as const, dropHeightCm: 8 },
  ]
  for (const inputs of corners) {
    it(`compiles a valid demo script for ${describeInputs(inputs)}`, () => {
      const out = compilePlayground(inputs, FIXTURE_REGISTRY)
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(validateScript(out.script)).toEqual([])
      expect(out.script.demo).toBe(true)
      expect(out.script.posture).toBe(inputs.posture)
      expect(out.script.dropHeightCm).toBe(inputs.dropHeightCm)
      expect(isReplayable(out.script)).toBe(true)
      const urine = out.script.events.filter((e) => e.kind === 'urine')
      expect(urine).toHaveLength(inputs.urineMl > 0 ? 1 : 0)
      expect(out.script.events.filter((e) => e.kind === 'stool').length > 0).toBe(inputs.stool)
    })
  }

  it('yields an empty replay when every input is off', () => {
    const out = compilePlayground({ urineMl: 0, stool: false }, FIXTURE_REGISTRY)
    expect(out.ok && isReplayable(out.script)).toBe(false)
  })
})

describe('fix2: playground inputs are marked made-up and the lead-in is drawn', () => {
  it('sets inputSource made-up on the compiled script', () => {
    const out = compilePlayground(DEFAULT_INPUTS, FIXTURE_REGISTRY)
    expect(out.ok && out.script.inputSource).toBe('made-up')
  })
  it('stamps the made-up void at the session start plus the lead-in, so its timing is delivered, not modeled', () => {
    const s = buildPlaygroundSession(DEFAULT_INPUTS)
    expect(Date.parse(s.voids[0]!.t!) - Date.parse(s.start)).toBe(LEAD_S * 1000)
    const out = compilePlayground(DEFAULT_INPUTS, FIXTURE_REGISTRY)
    if (!out.ok) throw new Error(out.error)
    const urine = out.script.events.find((e) => e.kind === 'urine')
    expect(urine && urine.kind === 'urine' && urine.timing).toBe('delivered')
    expect(out.script.hud.some((h) => h.id === 'hud.urine.timing')).toBe(false)
    // the urine starts LEAD_S of real time into the session
    const real = (t: number): number => {
      const tl = out.script.timeline
      for (let i = 1; i < tl.length; i++) {
        const a = tl[i - 1]!
        const b = tl[i]!
        if (t <= b.simT) return a.realT + ((t - a.simT) / (b.simT - a.simT || 1)) * (b.realT - a.realT)
      }
      return tl[tl.length - 1]!.realT
    }
    expect(real((urine as { t0: number }).t0)).toBeCloseTo(LEAD_S, 3)
  })
})
