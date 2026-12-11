import { describe, expect, it } from 'vitest'
import type { DerivedDataset, MetricValue } from '../contracts/derived.ts'
import { ALL_METRIC_IDS, M } from '../contracts/metric-ids.ts'
import { toDatasetSettings, type Settings } from '../contracts/settings.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { REGISTRY, derive } from './index.ts'
import { realCombined, realNeither, realPeeOnly, realShapeSet, realStoolOnly } from './real-shape.ts'
import { UTC_SETTINGS, collectNumbers, generateHostileSessions, generateSessions, metric, rawSession } from './testing.ts'
import { addDays } from './time.ts'

const OPTS = { generatedAt: '2026-12-09T12:00:00Z', demo: true }

/** Every MetricValue in a dataset, with a path for error messages. */
function allValues(ds: DerivedDataset): Array<[string, MetricValue]> {
  const out: Array<[string, MetricValue]> = []
  const add = (prefix: string, rec: Record<string, MetricValue>): void => {
    for (const [k, v] of Object.entries(rec)) out.push([`${prefix}.${k}`, v])
  }
  for (const s of ds.sessions) {
    add(`session ${s.id}`, s.metrics)
    for (const v of s.voids) add(`void ${v.key}`, v.metrics)
  }
  for (const d of ds.days) add(`day ${d.day}`, d.metrics)
  add('lifetime', ds.lifetime)
  if (ds.qmaxFit) out.push(['qmaxFit.qmaxAt300', ds.qmaxFit.qmaxAt300])
  return out
}

function assertHonest(ds: DerivedDataset): void {
  for (const [path, n] of collectNumbers(ds)) {
    if (!Number.isFinite(n)) throw new Error(`non-finite number at ${path}: ${n}`)
  }
  for (const [path, mv] of allValues(ds)) {
    if (mv.v === null && !(typeof mv.reason === 'string' && mv.reason.length > 0)) {
      throw new Error(`null without reason at ${path}`)
    }
    if ((mv.lo === undefined) !== (mv.hi === undefined)) throw new Error(`unpaired band at ${path}`)
    if (mv.lo !== undefined && mv.hi !== undefined && mv.lo > mv.hi) throw new Error(`lo > hi at ${path}`)
  }
  // a stringify round trip must be lossless (no NaN/Infinity turned into null)
  expect(JSON.parse(JSON.stringify(ds))).toEqual(ds)
}

describe('registry', () => {
  it('contains exactly ALL_METRIC_IDS', () => {
    expect(REGISTRY.map((d) => d.id)).toEqual([...ALL_METRIC_IDS])
    expect(new Set(REGISTRY.map((d) => d.id)).size).toBe(REGISTRY.length)
  })

  it('holds the honesty rules', () => {
    for (const d of REGISTRY) {
      expect(d.label, d.id).toBeTruthy()
      expect(d.unit, d.id).toBeTruthy()
      expect(d.description, d.id).toBeTruthy()
      expect(d.formula, d.id).toBeTruthy()
      expect(d.guard, d.id).toBeTruthy()
      expect(d.inputs.length, d.id).toBeGreaterThan(0)
      if (d.kind === 'modeled') expect(d.trendable, `${d.id} modeled must not trend`).toBe(false)
      if (d.valueType === 'class') expect(d.trendable, `${d.id} class must not trend`).toBe(false)
      expect(d.description + d.label, d.id).not.toMatch(/—|abnormal/i)
    }
  })

  it('carries the citations the spec names', () => {
    const cite = (id: string): string => REGISTRY.find((d) => d.id === id)?.citation?.text ?? ''
    // math-25: the DOI in the registry is the ICS terminology report (Abrams et al. 2002),
    // not Good Urodynamic Practices; the name now matches the DOI
    expect(cite(M.urineFlowTime)).toMatch(/Abrams et al\. 2002.*standardisation of terminology/)
    expect(cite(M.urineQmaxResidualZ)).toMatch(/Bray/)
    expect(cite(M.dayQmaxAt300)).toMatch(/Bray/)
    expect(cite(M.urineExitVelocityPeak)).toMatch(/Yang et al. 2014/)
    // HON-09: Hu is the last author of the 2017 paper, so the short form is "Yang et al."
    expect(cite(M.stoolExtrusionSpeed)).toMatch(/^Yang et al\. 2017, Soft Matter/)
    expect(cite(M.stoolMassBand)).toMatch(/Rose/)
    expect(cite(M.stoolBuoyancy)).toMatch(/Levitt/)
  })

  it('has trendable flags matching the spec table', () => {
    const notTrended = REGISTRY.filter((d) => d.scope !== 'lifetime' && !d.trendable).map((d) => d.id)
    expect(notTrended.sort()).toEqual(
      [
        M.urineFlowAvg,
        M.urineFlowMax,
        M.urineFitEligible,
        M.urineExitVelocityPeak,
        M.urineExitVelocityMean,
        M.stoolBuoyancy,
        M.stoolDiameterClass,
        M.stoolVolumeClass,
        M.stoolTimeToFirstZ,
        M.stoolMassBand,
        M.stoolExtrusionSpeed,
        M.stoolLength,
      ].sort(),
    )
  })
})

describe('derive', () => {
  it('writes settings equal to toDatasetSettings (no excluded ids, no endpoint)', () => {
    const settings: Settings = {
      ...UTC_SETTINGS,
      timezone: 'Europe/Berlin',
      excludedSessionIds: ['guest-1'],
      otlpEndpoint: 'http://localhost:4318/v1/metrics',
    }
    const ds = derive([], settings, OPTS)
    expect(ds.settings).toEqual(toDatasetSettings(settings))
    expect(JSON.stringify(ds)).not.toMatch(/guest-1|4318|excluded|otlp/)
    expect(ds).toMatchObject({ schemaVersion: 1, generatedAt: OPTS.generatedAt, demo: true, sessions: [], days: [] })
    expect(ds.coverage).toEqual({ firstDay: null, lastDay: null, daysWithSessions: 0, daysTotal: 0, flowCoverage: null, avgFlowCoverage: null })
    expect(ds.qmaxFit).toBeNull()
    expect(ds.lifetime[M.lifetimeStoolLength]!.v).toBeNull()
    assertHonest(ds)
  })

  it('drops excluded ids and orders sessions by (start, id)', () => {
    const ds = derive(
      [
        rawSession({ id: 'b', startTime: '2026-12-01T10:00:00Z' }),
        rawSession({ id: 'guest', startTime: '2026-12-01T09:00:00Z' }),
        rawSession({ id: 'a', startTime: '2026-12-01T10:00:00Z' }),
        rawSession({ id: 'c', startTime: '2026-12-01T08:00:00Z' }),
        rawSession({ id: 'bad', startTime: 'yesterday-ish' }),
      ],
      { ...UTC_SETTINGS, excludedSessionIds: ['guest'] },
      OPTS,
    )
    expect(ds.sessions.map((s) => s.id)).toEqual(['c', 'a', 'b'])
  })

  it('keeps one record per id: the latest update', () => {
    const ds = derive(
      [
        rawSession({ id: 'x', updated: '2026-12-01T12:00:00Z', scores: { gutHealthScore: 50 } }),
        rawSession({ id: 'x', updated: '2026-12-01T10:00:00Z', scores: { gutHealthScore: 10 } }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions).toHaveLength(1)
    expect(ds.sessions[0]!.scores.gutHealthScore).toBe(50)
  })

  it('is deterministic and does not depend on input order', () => {
    for (const raw of [generateSessions(300, 11), generateHostileSessions(300, 11)]) {
      const a = derive(raw, UTC_SETTINGS, OPTS)
      const b = derive([...raw].reverse(), UTC_SETTINGS, OPTS)
      expect(JSON.stringify(b)).toBe(JSON.stringify(a))
    }
  })

  it('does not mutate its inputs', () => {
    const raw = generateSessions(200, 5)
    const settings: Settings = { ...UTC_SETTINGS, excludedSessionIds: ['sess-gen-000001'] }
    const before = structuredClone({ raw, settings })
    derive(raw, settings, OPTS)
    expect({ raw, settings }).toEqual(before)
  })

  it('emits an epoch only when 3 late updates share a local day', () => {
    const late = (id: string, updated: string): ThroneSession =>
      rawSession({ id, startTime: '2026-11-01T10:00:00Z', created: '2026-11-01T10:05:00Z', updated })
    const raw = [
        late('e1', '2026-11-20T15:00:00Z'),
        late('e2', '2026-11-20T16:00:00Z'),
        late('e3', '2026-11-21T03:00:00Z'), // 22:00 on the 20th in New York
        late('e4', '2026-11-22T15:00:00Z'),
        late('e5', '2026-11-22T16:00:00Z'),
        rawSession({ id: 'ok', startTime: '2026-11-01T10:00:00Z', created: '2026-11-01T10:05:00Z', updated: '2026-11-01T10:30:00Z' }),
    ]
    const ds = derive(raw, { ...UTC_SETTINGS, timezone: 'America/New_York' }, OPTS)
    expect(ds.epochs).toEqual([{ day: '2026-11-20', sessionsAffected: 3 }])
    expect(ds.sessions.filter((s) => s.lateUpdate)).toHaveLength(5)
    // in UTC the third update falls on the 21st, so no day reaches 3
    expect(derive(raw, UTC_SETTINGS, OPTS).epochs).toEqual([])
  })

  it('fills the dataset fit and the per-void residual z', () => {
    const sessions: ThroneSession[] = []
    for (let k = 0; k < 30; k++) {
      const vol = 160 + k * 10
      const qmax = (0.18 * Math.sqrt(vol) + 1.6 + (k % 2 === 0 ? 0.05 : -0.05)) ** 2
      const t = `${addDays('2026-10-01', k)}T09:00:00Z`
      sessions.push(
        rawSession({
          id: `v${k}`,
          startTime: t,
          hasUrination: true,
          metrics: [metric('urine.volume', String(vol), t), metric('urine.flow.avg', '8', t), metric('urine.flow.max', qmax.toFixed(4), t)],
        }),
      )
    }
    sessions.push(rawSession({ id: 'small', startTime: '2026-11-15T09:00:00Z', hasUrination: true, metrics: [metric('urine.volume', '100'), metric('urine.flow.avg', '5'), metric('urine.flow.max', '9')] }))
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    expect(ds.qmaxFit).not.toBeNull()
    expect(ds.qmaxFit!.n).toBe(30)
    expect(ds.qmaxFit!.b1).toBeCloseTo(0.18, 1)
    expect(ds.qmaxFit!.qmaxAt300.v).not.toBeNull()
    const z0 = ds.sessions[0]!.voids[0]!.metrics[M.urineQmaxResidualZ]!
    expect(z0.v as number).toBeGreaterThan(0)
    const small = ds.sessions.find((s) => s.id === 'small')!.voids[0]!
    expect(small.metrics[M.urineQmaxResidualZ]!.reason).toMatch(/not eligible/)
    // the 90-day day fit appears once 21 eligible voids are in the window
    expect(ds.days[19]!.metrics[M.dayQmaxAt300]!.reason).toMatch(/n=20/)
    expect(ds.days[20]!.metrics[M.dayQmaxAt300]!.v).not.toBeNull()
    expect(ds.coverage.flowCoverage).toBe(1)
    assertHonest(ds)
  })

  it('residual z explains a missing dataset fit', () => {
    const ds = derive(
      [rawSession({ hasUrination: true, metrics: [metric('urine.volume', '300'), metric('urine.flow.avg', '15'), metric('urine.flow.max', '25')] })],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions[0]!.voids[0]!.metrics[M.urineQmaxResidualZ]!.reason).toMatch(/fewer than 21 eligible voids/)
  })

  it('computes rolling stool metrics once 10 stools are in the 28-day window', () => {
    const sessions: ThroneSession[] = []
    const types = ['1', '2', '3', '4', '4', '4', '5', '6', '7', '4', '4']
    types.forEach((bss, k) => {
      const t = `${addDays('2026-06-01', k)}T${String(6 + (k % 3)).padStart(2, '0')}:00:00Z`
      sessions.push(rawSession({ id: `p${k}`, startTime: t, hasStool: true, metrics: [metric('bss', bss, t), metric('poo.buoyancy', k < 3 ? 'floating' : 'sinking', t)] }))
    })
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    const d8 = ds.days[8]!.metrics
    expect(d8[M.rollingShareHard]!.reason).toMatch(/n=9/)
    const d9 = ds.days[9]!.metrics
    expect(d9[M.rollingShareHard]).toEqual({ v: 0.2 })
    expect(d9[M.rollingShareLoose]).toEqual({ v: 0.2 })
    expect(d9[M.rollingFloaterRate]).toEqual({ v: 0.3 })
    // types: 1,2,3,5,6,7 once and 4 four times
    const p = [1, 1, 1, 1, 1, 1, 4].map((c) => c / 10)
    expect(d9[M.rollingBristolEntropy]!.v as number).toBeCloseTo(-p.reduce((h, x) => h + x * Math.log2(x), 0), 12)
    // hours 6, 7, 8 cycle: counts 4, 3, 3
    const q = [0.4, 0.3, 0.3]
    expect(d9[M.rollingHourEntropy]!.v as number).toBeCloseTo(-q.reduce((h, x) => h + x * Math.log2(x), 0), 12)
    // 9 daily gaps of 24 h plus or minus an hour; enough gaps from day 8 on
    expect(ds.days[7]!.metrics[M.rollingIntervalCv]!.reason).toMatch(/n=7/)
    expect(ds.days[8]!.metrics[M.rollingIntervalCv]!.v as number).toBeGreaterThan(0)
    expect(ds.days[9]!.metrics[M.dayStoolCount]).toEqual({ v: 1 })
    expect(ds.lifetime[M.lifetimeStoolCount]).toEqual({ v: 11 })
  })

  it('drops stool gaps that span an observed gap from the interval CV', () => {
    const sessions: ThroneSession[] = []
    for (let k = 0; k < 9; k++) {
      const t = `${addDays('2026-06-01', k)}T08:00:00Z`
      sessions.push(rawSession({ id: `q${k}`, startTime: t, hasStool: true }))
    }
    // three empty days, then one more stool
    sessions.push(rawSession({ id: 'q9', startTime: '2026-06-13T08:00:00Z', hasStool: true }))
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    const last = ds.days[ds.days.length - 1]!
    expect(ds.days.filter((d) => d.inGap).map((d) => d.day)).toEqual(['2026-06-10', '2026-06-11', '2026-06-12'])
    // 8 regular gaps kept, the one across the gap dropped: CV of eight 24 h gaps is 0
    expect(last.metrics[M.rollingIntervalCv]).toEqual({ v: 0 })
  })

  it('sums lifetime totals', () => {
    const ds = derive(
      [
        rawSession({ id: 'l1', hasUrination: true, bathroomHabits: { totalSessionTimeS: 1800 }, metrics: [metric('urine.volume', '400')] }),
        rawSession({
          id: 'l2',
          startTime: '2026-12-01T12:00:00Z',
          hasStool: true,
          bathroomHabits: { totalSessionTimeS: 1800, totalTpWads: '3' },
          // release-M1: a modeled length needs a known Bristol type 1 to 5
          metrics: [metric('bss', '4'), metric('poo.volume', 'medium'), metric('poo.diameter', 'medium'), metric('poo.buoyancy', 'sinking')],
        }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.lifetime[M.lifetimeUrineVolume]).toEqual({ v: 0.4 })
    expect(ds.lifetime[M.lifetimeVoidCount]).toEqual({ v: 1 })
    expect(ds.lifetime[M.lifetimeTpWads]).toEqual({ v: 3 })
    expect(ds.lifetime[M.lifetimeSeatedTime]).toEqual({ v: 1 })
    const len = ds.lifetime[M.lifetimeStoolLength]!
    expect(len.v as number).toBeCloseTo(0.1888, 3)
    expect(len.lo!).toBeLessThan(len.v as number)
  })

  it('lifetime totals built from incomplete inputs are labelled subtotals ("k of n" in src)', () => {
    const stool = (id: string, startTime: string, extra: Record<string, unknown> = {}) =>
      rawSession({
        id,
        startTime,
        hasStool: true,
        metrics: [metric('bss', '4'), metric('poo.volume', 'medium'), metric('poo.diameter', 'medium'), metric('poo.buoyancy', 'sinking')],
        ...extra,
      })
    const ds = derive(
      [
        rawSession({ id: 'v1', startTime: '2026-12-01T08:00:00Z', hasUrination: true, metrics: [metric('urine.volume', '400', '2026-12-01T08:00:00Z')] }),
        // a void without a volume
        rawSession({ id: 'v2', startTime: '2026-12-01T09:00:00Z', hasUrination: true, metrics: [metric('urine.flow.avg', '10', '2026-12-01T09:00:00Z')] }),
        stool('s1', '2026-12-01T10:00:00Z', { bathroomHabits: { totalTpWads: '3' } }),
        // a stool session without a paper count and without the classes a modeled length needs
        rawSession({ id: 's2', startTime: '2026-12-01T11:00:00Z', hasStool: true, metrics: [metric('poo.buoyancy', 'floating')] }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions.flatMap((s) => s.voids)).toHaveLength(2)
    expect(ds.lifetime[M.lifetimeUrineVolume]).toEqual({ v: 0.4, src: '1 of 2 voids have a volume' })
    expect(ds.lifetime[M.lifetimeTpWads]).toEqual({ v: 3, src: '1 of 2 stool sessions have a toilet paper count' })
    const len = ds.lifetime[M.lifetimeStoolLength]!
    expect(len.src).toBe('1 of 2 stool sessions have a modeled stool length')
    // complete inputs: no src, no subtotal label
    expect(ds.lifetime[M.lifetimeVoidCount]).toEqual({ v: 2 })
    expect(ds.lifetime[M.lifetimeStoolCount]).toEqual({ v: 2 })
    // nobody reads the lifetime volume as everything voided
    const label = ds.registry.find((d) => d.id === M.lifetimeUrineVolume)!.label
    expect(label).toMatch(/captured/)
  })

  it('survives garbage input and keeps every number finite', () => {
    const garbage = [
      null,
      7,
      'session',
      {},
      { id: 'g1' },
      { id: 'g2', startTime: '2026-12-01T10:00:00Z', endTime: 'never', metrics: 'lots' },
      { id: 'g3', startTime: '2026-12-01T11:00:00Z', metrics: [{ series: 'urine.volume', value: '1e308', timestamp: 'x' }, { series: 'urine.volume', value: '1e308' }, { series: 'urine.flow.avg', value: '1e-320' }, { series: 'urine.flow.avg', value: '1e-320' }, { series: 'urine.flow.max', value: '1e308' }, { series: 'urine.flow.max', value: '1e308' }] },
      { id: 'g4', startTime: '2026-12-02T10:00:00Z', scores: [], bathroomHabits: { totalSessionTimeS: -5, numberOfEvacuations: 3.5 } },
    ] as unknown as ThroneSession[]
    const ds = derive(garbage, { ...UTC_SETTINGS, timezone: 'Not/AZone', sleepWindow: { start: '25:00', end: 'x' } }, OPTS)
    expect(ds.sessions.map((s) => s.id)).toEqual(['g2', 'g3', 'g4'])
    expect(ds.settings.timezone).toBe('UTC')
    expect(ds.settings.sleepWindow).toEqual({ start: '23:00', end: '07:00' })
    assertHonest(ds)
  })

  it.each([
    ['real-shaped', generateSessions],
    ['hostile', generateHostileSessions],
  ] as const)('handles 6000 %s generated sessions quickly with an honest, finite output', (_label, generate) => {
    const raw = generate(6000, 42)
    // the generated history runs into 2027; generatedAt must not precede it, or the
    // plausibility bound (start <= generatedAt + 2 days) drops the later sessions
    const lastStart = Math.max(...raw.map((r) => Date.parse(r.startTime)))
    const opts = { ...OPTS, generatedAt: new Date(lastStart + 86_400_000).toISOString() }
    const t0 = performance.now()
    const ds = derive(raw, { ...UTC_SETTINGS, timezone: 'America/New_York' }, opts)
    const elapsed = performance.now() - t0
    expect(elapsed).toBeLessThan(3000)
    expect(ds.sessions).toHaveLength(6000)
    expect(ds.days.length).toBeGreaterThan(300)
    expect(ds.qmaxFit).not.toBeNull()
    expect(ds.days.some((d) => d.coverageOk)).toBe(true)
    expect(ds.days.some((d) => d.inGap)).toBe(true)
    for (const id of Object.keys(ds.baselines)) expect(ds.baselines[id]).toHaveLength(ds.days.length)
    assertHonest(ds)
  })
})

describe('real-shaped sessions: zero activity rows (F5, F11) and stool active time (W1)', () => {
  const at = (iso: string) => Date.parse(iso)

  it('the lifetime and day void counts equal the number of real voids', () => {
    const ds = derive(
      [
        realPeeOnly({ id: 'p1', startMs: at('2026-12-01T08:00:00Z') }),
        realNeither({ id: 'n1', startMs: at('2026-12-01T09:00:00Z') }),
        realStoolOnly({ id: 's1', startMs: at('2026-12-01T10:00:00Z') }),
        realCombined({ id: 'c1', startMs: at('2026-12-01T12:00:00Z') }),
        realPeeOnly({ id: 'p2', startMs: at('2026-12-01T15:00:00Z') }),
        realNeither({ id: 'n2', startMs: at('2026-12-01T18:00:00Z') }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    // p1, p2 and the combined visit's one volume-less void; the neither and stool-only
    // sessions used to add three more
    expect(ds.sessions.reduce((n, s) => n + s.voids.length, 0)).toBe(3)
    expect(ds.days[0]!.voidCount).toBe(3)
    expect(ds.lifetime[M.lifetimeVoidCount]!.v).toBe(3)
    expect(ds.days[0]!.stoolCount).toBe(2)
    expect(ds.lifetime[M.lifetimeStoolCount]!.v).toBe(2)
    expect(ds.sessions.filter((s) => s.stool !== null).map((s) => s.id)).toEqual(['s1', 'c1'])
  })

  it('3 pee-only sessions do not drag the daily stool active time to 0', () => {
    const day = (d: number) => `2026-11-${String(d).padStart(2, '0')}`
    const sessions: ThroneSession[] = []
    for (let d = 1; d <= 9; d++) {
      for (const h of [8, 12, 16]) sessions.push(realPeeOnly({ id: `p-${d}-${h}`, startMs: at(`${day(d)}T${String(h).padStart(2, '0')}:00:00Z`) }))
      sessions.push(
        realStoolOnly({ id: `s-${d}`, startMs: at(`${day(d)}T10:00:00Z`), activePooS: 40, over: { hasUrination: false } }),
      )
    }
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    const series = ds.baselines[M.stoolActiveTime]!
    // every day: the stool session's 40 s, not the median of [0, 0, 0, 40]
    expect(series.filter((p) => p.value !== null).map((p) => p.value)).toEqual(Array(9).fill(40))
    const last = series[series.length - 1]!
    expect(last.median).toBe(40)
    for (const s of ds.sessions) {
      if (s.id.startsWith('p-')) expect(s.metrics[M.stoolActiveTime]).toEqual({ v: null, reason: 'no stool in this session' })
    }
  })

  it('3 real pee-only visits in a day give a void b* each and a day b* median (H2)', () => {
    const ds = derive(
      [
        realPeeOnly({ id: 'p1', startMs: at('2026-12-01T08:00:00Z'), colourRows: 300 }),
        realPeeOnly({ id: 'p2', startMs: at('2026-12-01T12:00:00Z'), colourRows: 120 }),
        realCombined({ id: 'c1', startMs: at('2026-12-01T16:00:00Z'), colourRows: 200 }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    const bs = ds.sessions.map((s) => s.voids[0]!.metrics[M.urineColorBStar]!.v)
    for (const b of bs) expect(typeof b).toBe('number')
    for (const s of ds.sessions) expect(s.voids[0]!.colorHex).toMatch(/^#[0-9a-f]{6}$/)
    const day = ds.days[0]!.metrics[M.dayColorBStarMedian]!
    expect(day.v).toBeCloseTo([...(bs as number[])].sort((x, y) => x - y)[1]!, 12)
  })

  it('one of every real shape derives without NaN and with no phantom record', () => {
    const ds = derive(realShapeSet(), UTC_SETTINGS, OPTS)
    for (const [path, x] of collectNumbers(ds)) expect(Number.isFinite(x), path).toBe(true)
    const byId = new Map(ds.sessions.map((s) => [s.id, s]))
    for (const id of ['real-shape-pee-1', 'real-shape-pee-avgonly-1', 'real-shape-pee-dense-1']) {
      expect(byId.get(id)!.stool, id).toBeNull()
      expect(byId.get(id)!.voids, id).toHaveLength(1)
    }
    for (const id of ['real-shape-neither-1', 'real-shape-unknown-1']) {
      expect(byId.get(id)!.stool, id).toBeNull()
      expect(byId.get(id)!.voids, id).toEqual([])
    }
    for (const id of ['real-shape-stool-1', 'real-shape-stool-nullhabits-1', 'real-shape-photo-1']) {
      expect(byId.get(id)!.voids, id).toEqual([])
      expect(byId.get(id)!.stool!.userFeatures, id).toEqual([])
    }
  })
})
