import { describe, expect, it } from 'vitest'
import type { VoidRecord } from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import { URETHRA_ALPHA, exitAreaMm2 } from '../../contracts/models.ts'
import { normaliseSession } from '../index.ts'
import { UTC_SETTINGS, metric, rawSession } from '../testing.ts'

/** One void with the given series values (strings as on the wire). */
function oneVoid(values: { volume?: string; avg?: string; max?: string; activeMicros?: string; color?: string }, bodyMassKg = 80): VoidRecord {
  const metrics = []
  if (values.volume !== undefined) metrics.push(metric('urine.volume', values.volume))
  if (values.avg !== undefined) metrics.push(metric('urine.flow.avg', values.avg))
  if (values.max !== undefined) metrics.push(metric('urine.flow.max', values.max))
  if (values.activeMicros !== undefined) metrics.push(metric('active-time.pee', values.activeMicros))
  if (values.color !== undefined) metrics.push(metric('urine.color.avg', values.color))
  const s = normaliseSession(rawSession({ hasUrination: true, metrics }), { ...UTC_SETTINGS, bodyMassKg })
  expect(s).not.toBeNull()
  expect(s!.voids).toHaveLength(1)
  return s!.voids[0]!
}

describe('void metrics: worked numbers', () => {
  const base = { volume: '300', avg: '15', max: '25' }

  it('V=300, Qavg=15, Qmax=25 gives flow time 20 s and shape factor 0.6', () => {
    const v = oneVoid(base)
    expect(v.flowAvailable).toBe(true)
    expect(v.metrics[M.urineFlowTime]).toEqual({ v: 20 })
    expect(v.metrics[M.urineShapeFactor]!.v).toBeCloseTo(0.6, 12)
    expect(v.metrics[M.urineVolume]).toEqual({ v: 300, src: 'urine.volume' })
    expect(v.metrics[M.urineFitEligible]).toEqual({ v: 1 })
  })

  it('intermittency: active 25 s gives 0.2', () => {
    const v = oneVoid({ ...base, activeMicros: '25000000' })
    expect(v.activeS).toBe(25)
    expect(v.metrics[M.urineIntermittency]!.v).toBeCloseTo(0.2, 12)
  })

  it('intermittency: active 19.5 s is clipped to 0', () => {
    const v = oneVoid({ ...base, activeMicros: '19500000' })
    expect(v.metrics[M.urineIntermittency]).toEqual({ v: 0 })
  })

  it('intermittency: active 15 s is null with a reason', () => {
    const v = oneVoid({ ...base, activeMicros: '15000000' })
    expect(v.metrics[M.urineIntermittency]).toEqual({ v: null, reason: 'flow time exceeds active time' })
  })

  it('exit velocity at 80 kg uses exitAreaMm2 (about 19.2 mm2): peak about 1.30 m/s with an alpha band', () => {
    expect(exitAreaMm2(80)).toBeCloseTo(19.18, 1)
    const v = oneVoid(base)
    const peak = v.metrics[M.urineExitVelocityPeak]!
    expect(peak.v as number).toBeCloseTo(1.303, 2)
    expect(peak.lo).toBeCloseTo(25 / exitAreaMm2(80, URETHRA_ALPHA.hi), 10)
    expect(peak.hi).toBeCloseTo(25 / exitAreaMm2(80, URETHRA_ALPHA.lo), 10)
    expect(peak.lo!).toBeLessThan(peak.v as number)
    expect(peak.hi!).toBeGreaterThan(peak.v as number)
    const mean = v.metrics[M.urineExitVelocityMean]!
    expect(mean.v as number).toBeCloseTo(15 / exitAreaMm2(80), 10)
  })

  it('a non-positive or non-finite body mass falls back to the default before the model sees it', () => {
    // effectiveSettings replaces invalid bodyMassKg with DEFAULT_SETTINGS.bodyMassKg (80)
    const ref = oneVoid(base).metrics[M.urineExitVelocityPeak]!
    for (const mass of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(oneVoid(base, mass).metrics[M.urineExitVelocityPeak], String(mass)).toEqual(ref)
    }
  })

  it('flow is unavailable when avg > max, avg is 0, or a value is empty', () => {
    for (const vals of [
      { volume: '300', avg: '30', max: '25' },
      { volume: '300', avg: '0', max: '25' },
      { volume: '300', avg: '', max: '25' },
    ]) {
      const v = oneVoid(vals)
      expect(v.flowAvailable).toBe(false)
      expect(v.metrics[M.urineFlowTime]!.v).toBeNull()
      expect(v.metrics[M.urineShapeFactor]!.reason).toMatch(/flow not available/)
      expect(v.metrics[M.urineExitVelocityPeak]!.v).toBeNull()
      expect(v.metrics[M.urineFitEligible]).toEqual({ v: 0 })
    }
    expect(oneVoid({ volume: '300', avg: '', max: '25' }).qAvgMlS).toBeNull()
  })

  describe('average flow without a peak (F2: about 18% of real flow voids)', () => {
    const avgOnly = { volume: '300', avg: '15', activeMicros: '22000000' }

    it('keeps the measured average: flow time 20 s, intermittency about 0.0909, a mean exit speed', () => {
      const v = oneVoid(avgOnly)
      expect(v.qAvgMlS).toBe(15)
      expect(v.qMaxMlS).toBeNull()
      expect(v.avgFlowAvailable).toBe(true)
      expect(v.flowAvailable).toBe(false)
      expect(v.metrics[M.urineFlowAvg]).toMatchObject({ v: 15 })
      expect(v.metrics[M.urineFlowTime]).toEqual({ v: 20 })
      expect(v.metrics[M.urineIntermittency]!.v as number).toBeCloseTo(1 - 20 / 22, 12)
      expect(v.metrics[M.urineIntermittency]!.v as number).toBeCloseTo(0.0909, 4)
      const mean = v.metrics[M.urineExitVelocityMean]!
      expect(mean.v as number).toBeCloseTo(15 / exitAreaMm2(80), 10)
      expect(mean.lo!).toBeLessThan(mean.v as number)
      expect(mean.hi!).toBeGreaterThan(mean.v as number)
    })

    it('the peak-dependent metrics stay null and say the peak is missing, not that the average is unusable', () => {
      const v = oneVoid(avgOnly)
      for (const id of [M.urineShapeFactor, M.urineExitVelocityPeak]) {
        expect(v.metrics[id]!.v, id).toBeNull()
        expect(v.metrics[id]!.reason, id).toMatch(/^urine\.flow\.max not present/)
      }
      expect(v.metrics[M.urineFlowMax]!.v).toBeNull()
      expect(v.metrics[M.urineFitEligible]).toEqual({ v: 0 })
    })

    it('a present peak below the average contradicts it: neither flag, and the average metrics say why', () => {
      const v = oneVoid({ ...avgOnly, max: '10' })
      expect(v.avgFlowAvailable).toBe(false)
      expect(v.flowAvailable).toBe(false)
      for (const id of [M.urineFlowTime, M.urineIntermittency, M.urineExitVelocityMean]) {
        expect(v.metrics[id]!.v, id).toBeNull()
        expect(v.metrics[id]!.reason, id).toMatch(/^average flow not available/)
      }
      expect(v.metrics[M.urineShapeFactor]!.reason).toMatch(/^flow not available/)
    })

    it('a zero or missing average is not available either way', () => {
      for (const vals of [{ volume: '300', avg: '0' }, { volume: '300' }, { volume: '300', max: '25' }]) {
        const v = oneVoid(vals)
        expect(v.avgFlowAvailable, JSON.stringify(vals)).toBe(false)
        expect(v.metrics[M.urineFlowTime]!.reason).toMatch(/^average flow not available/)
      }
    })

    it('an ambiguous peak (row count mismatch) keeps the average and says why the peak is missing', () => {
      const s = normaliseSession(
        rawSession({
          hasUrination: true,
          metrics: [
            metric('urine.volume', '300'),
            metric('urine.flow.avg', '15'),
            metric('urine.flow.max', '25'),
            metric('urine.flow.max', '26'),
          ],
        }),
        UTC_SETTINGS,
      )!
      const v = s.voids[0]!
      expect([v.flowAvailable, v.avgFlowAvailable]).toEqual([false, true])
      expect(v.metrics[M.urineFlowTime]).toEqual({ v: 20 })
      expect(v.metrics[M.urineShapeFactor]!.reason).toBe(
        '2 urine.flow.max rows for 1 voids: ambiguous, not matched (the average flow alone does not give the peak)',
      )
    })

    it('the pair implies the average flag', () => {
      const v = oneVoid({ volume: '300', avg: '15', max: '25' })
      expect(v.flowAvailable).toBe(true)
      expect(v.avgFlowAvailable).toBe(true)
    })
  })

  it('flow time needs V > 0', () => {
    const v = oneVoid({ volume: '0', avg: '15', max: '25' })
    expect(v.metrics[M.urineFlowTime]).toEqual({ v: null, reason: 'urine.volume is not greater than 0' })
  })

  it('fit eligibility needs at least 150 mL', () => {
    expect(oneVoid({ volume: '149.9', avg: '10', max: '20' }).metrics[M.urineFitEligible]).toEqual({ v: 0 })
    expect(oneVoid({ volume: '150', avg: '10', max: '20' }).metrics[M.urineFitEligible]).toEqual({ v: 1 })
  })

  it('b* comes from the colour and the residual z waits for the dataset', () => {
    const v = oneVoid({ ...base, color: 'E8D87A' })
    expect(v.colorHex).toBe('#e8d87a')
    expect(v.metrics[M.urineColorBStar]!.v as number).toBeGreaterThan(40)
    expect(v.metrics[M.urineQmaxResidualZ]!.v).toBeNull()
    expect(v.metrics[M.urineQmaxResidualZ]!.reason).toMatch(/dataset/)
    expect(oneVoid({ ...base, color: 'yellowish' }).metrics[M.urineColorBStar]!.reason).toMatch(/urine.color.avg/)
  })
})
