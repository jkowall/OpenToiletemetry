/**
 * Regression tests for the review findings derive-01 to derive-13. Each block names its
 * finding. Inputs follow the verifier repro scripts.
 */
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, MetricValue } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import { DEFAULT_SETTINGS } from '../contracts/settings.ts'
import type { ThroneMetric, ThroneSession } from '../contracts/throne.ts'
import { fitQmax } from './fit.ts'
import { REGISTRY, derive } from './index.ts'
import { normaliseHex, parseBuoyancy, parseSizeClass, parseTime, parseTimeWithReason } from './parse.ts'
import { UTC_SETTINGS, collectNumbers, metric, rawSession } from './testing.ts'
import { addDays, dayDiff, localDayOf, zonedTimeToUtc } from './time.ts'

const OPTS = { generatedAt: '2026-12-08T23:59:59Z', demo: true }
const T = '2026-12-01T10:00:00Z'

/** Every MetricValue in a dataset, with a path. */
function allValues(ds: DerivedDataset): Array<[string, MetricValue]> {
  const out: Array<[string, MetricValue]> = []
  const add = (p: string, rec: Record<string, MetricValue>): void => {
    for (const k of Object.keys(rec)) out.push([`${p}.${k}`, rec[k] as MetricValue])
  }
  for (const s of ds.sessions) {
    add(`session ${s.id}`, s.metrics)
    for (const v of s.voids) add(`void ${v.key}`, v.metrics)
  }
  for (const d of ds.days) add(`day ${d.day}`, d.metrics)
  add('lifetime', ds.lifetime)
  return out
}

function nullsHaveReasons(ds: DerivedDataset): void {
  for (const [path, mv] of allValues(ds)) {
    expect('v' in mv, `${path} has no v`).toBe(true)
    if (mv.v === null) expect(mv.reason, `${path} null without reason`).toBeTruthy()
  }
}

const iso = (ms: number): string => new Date(ms).toISOString()

describe('derive-01: series named like Object.prototype members', () => {
  const names = [...Object.getOwnPropertyNames(Object.prototype), '__proto__', 'prototype']

  it('every Object.prototype member name as a series name becomes an own rawSeries key', () => {
    for (const name of names) {
      const ds = derive(
        [rawSession({ id: 'a', metrics: [{ series: name, timestamp: T, value: '1' }] })],
        UTC_SETTINGS,
        OPTS,
      )
      expect(ds.sessions, name).toHaveLength(1)
      const raw = ds.sessions[0]!.rawSeries
      expect(Object.hasOwn(raw, name), name).toBe(true)
      expect(raw[name], name).toEqual([{ series: name, timestamp: T, value: '1' }])
      expect(Object.keys(raw), name).toEqual([name])
      // survives a JSON round trip as an ordinary key
      expect(JSON.parse(JSON.stringify(raw))[name], name).toEqual([{ series: name, timestamp: T, value: '1' }])
    }
  })

  it('every Object.prototype member name as a class value, tag, insight key and id never throws', () => {
    for (const name of names) {
      const sessions: ThroneSession[] = [
        rawSession({
          id: name,
          hasStool: true,
          hasUrination: true,
          tags: [name],
          insights: JSON.parse(`{${JSON.stringify(name)}: "x"}`),
          metrics: [
            metric('urine.volume', '200'),
            metric('urine.color.avg', name),
            metric('poo.volume', name),
            metric('poo.diameter', name),
            metric('poo.buoyancy', name),
            metric('bss', name),
            metric('user-input.poo-size', name),
          ],
        }),
      ]
      const ds = derive(sessions, { ...UTC_SETTINGS, excludedSessionIds: [] }, OPTS)
      expect(ds.sessions, name).toHaveLength(1)
      const s = ds.sessions[0]!
      expect(s.id).toBe(name)
      expect(s.tags).toEqual([name])
      expect(Object.hasOwn(s.insights, name), name).toBe(true)
      expect(s.stool!.volume).toBeNull()
      expect(s.stool!.diameter).toBeNull()
      expect(s.stool!.buoyancy).toBeNull()
      nullsHaveReasons(ds)
      expect(JSON.parse(JSON.stringify(ds))).toEqual(ds)
    }
  })
})

describe('derive-02: class tokens never resolve to inherited members', () => {
  it('parseSizeClass and parseBuoyancy return null for prototype names', () => {
    for (const t of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(parseSizeClass(t), t).toBeNull()
      expect(parseBuoyancy(t), t).toBeNull()
    }
  })

  it('poo.volume constructor and poo.diameter __proto__ give nulls with reasons, no throw', () => {
    const a = derive(
      [rawSession({ hasStool: true, metrics: [metric('poo.volume', 'constructor')] })],
      UTC_SETTINGS,
      OPTS,
    )
    expect(a.sessions[0]!.metrics[M.stoolVolumeClass]).toEqual({
      v: null,
      reason: 'poo.volume value is not a recognised class',
    })
    const b = derive(
      [rawSession({ hasStool: true, metrics: [metric('poo.diameter', '__proto__'), metric('poo.volume', 'medium')] })],
      UTC_SETTINGS,
      OPTS,
    )
    expect(b.sessions[0]!.metrics[M.stoolDiameterClass]!.v).toBeNull()
    nullsHaveReasons(b)
  })

  it('buoyancy constructor is null with a reason and never counts as floating', () => {
    const sessions = Array.from({ length: 10 }, (_, k) =>
      rawSession({
        id: `b${k}`,
        startTime: iso(Date.parse('2026-12-01T06:00:00Z') + k * 3_600_000),
        hasStool: true,
        metrics: [metric('poo.buoyancy', 'constructor'), metric('poo.volume', 'medium'), metric('poo.diameter', 'medium')],
      }),
    )
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    for (const s of ds.sessions) {
      expect(s.metrics[M.stoolBuoyancy]).toEqual({ v: null, reason: 'poo.buoyancy value is not a recognised class' })
    }
    const day = ds.days.find((d) => d.day === '2026-12-01')!
    expect(day.metrics[M.rollingFloaterRate]!.v).toBeNull()
    nullsHaveReasons(ds)
  })
})

describe('derive-03: parseTime accepts RFC 3339 with an explicit zone only', () => {
  it('accepts Z, offsets, lowercase t/z and fractional seconds', () => {
    expect(parseTime('2026-12-01T10:00:00Z')).toBe(Date.UTC(2026, 11, 1, 10))
    expect(parseTime('2026-12-01t10:00:00z')).toBe(Date.UTC(2026, 11, 1, 10))
    expect(parseTime('2026-12-01T10:00:00.5Z')).toBe(Date.UTC(2026, 11, 1, 10, 0, 0, 500))
    expect(parseTime('2026-12-01T10:00:00.123456789Z')).toBe(Date.UTC(2026, 11, 1, 10, 0, 0, 123))
    expect(parseTime('2026-12-01T15:30:00+05:30')).toBe(Date.UTC(2026, 11, 1, 10))
    expect(parseTime('2026-12-01T05:00:00-05:00')).toBe(Date.UTC(2026, 11, 1, 10))
    expect(parseTime(' 2026-12-01T10:00:00Z ')).toBe(Date.UTC(2026, 11, 1, 10))
    expect(parseTime('2016-12-31T23:59:60Z')).toBe(Date.UTC(2016, 11, 31, 23, 59, 59, 999))
    expect(parseTime('2024-02-29T00:00:00Z')).toBe(Date.UTC(2024, 1, 29))
  })

  it('rejects zone-less, legacy and out-of-range forms with a reason', () => {
    for (const bad of [
      '2026-12-01T23:30:00',
      '2026-12-01 23:30:00',
      '2026-12-01',
      'Dec 1, 2026 23:30',
      '1',
      'session 12',
      '2026-13-01T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-12-01T24:00:00Z',
      '2026-12-01T10:60:00Z',
      '2026-12-01T10:00:00+24:00',
      '2026-12-01T10:00Z',
      '',
    ]) {
      const r = parseTimeWithReason(bad)
      expect(r.value, bad).toBeNull()
      expect(r.reason, bad).toBeTruthy()
    }
    for (const bad of [null, undefined, 12, {}]) expect(parseTime(bad)).toBeNull()
  })

  it('drops sessions whose startTime is zone-less or garbage; zone-less metric rows are not timed', () => {
    const ds = derive(
      [
        rawSession({ id: 'zoneless', startTime: '2026-12-01T23:30:00', endTime: '2026-12-01T23:35:00' }),
        rawSession({ id: 'garbage', startTime: 'session 12', endTime: 'session 12' }),
        rawSession({
          id: 'ok',
          hasUrination: true,
          metrics: [metric('urine.volume', '200', '2026-12-01T10:00:30')],
        }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions.map((s) => s.id)).toEqual(['ok'])
    expect(ds.sessions[0]!.voids[0]!.t).toBeNull()
    expect(ds.days.map((d) => d.day)).toEqual(['2026-12-01'])
  })
})

describe('derive-04: day table bounded to the plausible session span', () => {
  it('drops sessions before 2015-01-01 or after generatedAt + 2 days', () => {
    const ds = derive(
      [
        rawSession({ id: 'epoch', startTime: '1970-01-01T00:00:00Z' }),
        rawSession({ id: 'y9999', startTime: '9999-12-31T00:00:00Z' }),
        rawSession({ id: 'y50', startTime: '0050-06-01T00:00:00Z' }),
        rawSession({ id: 'early', startTime: '2014-12-31T23:59:59Z' }),
        rawSession({ id: 'future', startTime: '2026-12-11T00:00:00Z' }),
        rawSession({ id: 'edge-future', startTime: '2026-12-10T23:59:59Z' }),
        rawSession({ id: 'edge-early', startTime: '2015-01-01T00:00:00Z' }),
        rawSession({ id: 'ok', startTime: T }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions.map((s) => s.id)).toEqual(['edge-early', 'ok', 'edge-future'])
    expect(ds.days[0]!.day).toBe('2015-01-01')
    expect(ds.days[ds.days.length - 1]!.day).toBe('2026-12-10')
    for (const s of ds.sessions) expect(ds.days.some((d) => d.day === s.localDay)).toBe(true)
  })

  it('an outlier next to a normal history does not explode the day table', () => {
    const ds = derive(
      [rawSession({ id: 'outlier', startTime: '1970-01-01T00:00:00Z' }), rawSession({ id: 'a', startTime: T })],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.days).toHaveLength(1)
  })

  it('an unparseable generatedAt still bounds the span (at 2100-01-01)', () => {
    const ds = derive(
      [rawSession({ id: 'y9999', startTime: '9999-12-31T00:00:00Z' }), rawSession({ id: 'a', startTime: T })],
      UTC_SETTINGS,
      { generatedAt: 'not a time', demo: true },
    )
    expect(ds.sessions.map((s) => s.id)).toEqual(['a'])
  })

  it('calendar arithmetic keeps years below 100 literal', () => {
    expect(addDays('0050-01-01', 1)).toBe('0050-01-02')
    expect(dayDiff('0099-12-31', '0100-01-01')).toBe(1)
    expect(localDayOf(parseTime('0050-06-01T12:00:00Z')!, 'UTC')).toBe('0050-06-01')
  })
})

describe('derive-05: duplicate ids', () => {
  const A = rawSession({
    id: 'dup',
    updated: '2026-12-01T10:00:00Z',
    hasUrination: true,
    metrics: [metric('urine.volume', '111')],
  })

  it('a newer tombstone suppresses an older live version, in either order', () => {
    const C = { ...A, updated: '2026-12-02T10:00:00Z', deletedAt: '2026-12-02T10:00:00Z' }
    expect(derive([A, C], UTC_SETTINGS, OPTS).sessions).toHaveLength(0)
    expect(derive([C, A], UTC_SETTINGS, OPTS).sessions).toHaveLength(0)
  })

  it('an older tombstone does not suppress a newer live version', () => {
    const old = { ...A, updated: '2026-11-30T10:00:00Z', deletedAt: '2026-11-30T10:00:00Z' }
    expect(derive([old, A], UTC_SETTINGS, OPTS).sessions).toHaveLength(1)
  })

  it('equal updated: the result does not depend on input order', () => {
    const B = { ...A, metrics: [metric('urine.volume', '222')] }
    const ab = derive([A, B], UTC_SETTINGS, OPTS)
    const ba = derive([B, A], UTC_SETTINGS, OPTS)
    expect(JSON.stringify(ab)).toBe(JSON.stringify(ba))
    // both unparseable updated values: same rule
    const A2 = { ...A, updated: 'junk' }
    const B2 = { ...B, updated: '' }
    expect(JSON.stringify(derive([A2, B2], UTC_SETTINGS, OPTS))).toBe(JSON.stringify(derive([B2, A2], UTC_SETTINGS, OPTS)))
  })

  it('a parseable updated beats an unparseable one', () => {
    const B = { ...A, updated: 'junk', metrics: [metric('urine.volume', '222')] }
    expect(derive([A, B], UTC_SETTINGS, OPTS).sessions[0]!.voids[0]!.volumeMl).toBe(111)
    expect(derive([B, A], UTC_SETTINGS, OPTS).sessions[0]!.voids[0]!.volumeMl).toBe(111)
  })
})

describe('derive-06: night flag uses integer minutes', () => {
  it('every HH:MM boundary of the sleep window is classified exactly', () => {
    for (let min = 0; min < 1440; min++) {
      const hh = String(Math.floor(min / 60)).padStart(2, '0')
      const mm = String(min % 60).padStart(2, '0')
      const clock = `${hh}:${mm}`
      const other = (min + 720) % 1440
      const otherClock = `${String(Math.floor(other / 60)).padStart(2, '0')}:${String(other % 60).padStart(2, '0')}`
      const start = `2026-12-01T${clock}:00Z`
      const asEnd = derive([rawSession({ id: 'e', startTime: start })], { ...UTC_SETTINGS, sleepWindow: { start: otherClock, end: clock } }, OPTS)
      expect(asEnd.sessions[0]!.night, `end ${clock}`).toBe(false)
      const asStart = derive([rawSession({ id: 's', startTime: start })], { ...UTC_SETTINGS, sleepWindow: { start: clock, end: otherClock } }, OPTS)
      expect(asStart.sessions[0]!.night, `start ${clock}`).toBe(true)
    }
  })

  it('the reported cases: 08:10 with window [23:00, 08:10) and 01:40 with [01:40, 07:00)', () => {
    const a = derive([rawSession({ startTime: '2026-12-01T08:10:00Z' })], { ...UTC_SETTINGS, sleepWindow: { start: '23:00', end: '08:10' } }, OPTS)
    expect(a.sessions[0]!.night).toBe(false)
    const b = derive([rawSession({ startTime: '2026-12-01T01:40:00Z' })], { ...UTC_SETTINGS, sleepWindow: { start: '01:40', end: '07:00' } }, OPTS)
    expect(b.sessions[0]!.night).toBe(true)
  })
})

describe('derive-07: residual z with a numerically exact fit', () => {
  it('two distinct (V, Qmax) pairs: residual SD is zero and every z is null with a reason', () => {
    const sessions = Array.from({ length: 24 }, (_, k) =>
      rawSession({
        id: `f${String(k).padStart(2, '0')}`,
        startTime: iso(Date.parse('2026-11-20T08:00:00Z') + k * 3_600_000),
        hasUrination: true,
        metrics: [
          metric('urine.volume', k % 2 === 0 ? '200' : '400'),
          metric('urine.flow.max', k % 2 === 0 ? '16' : '25'),
          metric('urine.flow.avg', '8'),
        ],
      }),
    )
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    expect(ds.qmaxFit).not.toBeNull()
    expect(ds.qmaxFit!.residualSd).toBe(0)
    for (const s of ds.sessions) {
      expect(s.voids[0]!.metrics[M.urineQmaxResidualZ]).toEqual({ v: null, reason: 'personal fit residual SD is zero' })
    }
    nullsHaveReasons(ds)
  })

  it('a genuinely noisy fit keeps a positive residual SD', () => {
    const pts = Array.from({ length: 30 }, (_, k) => ({ volumeMl: 100 + k * 10, qMaxMlS: 10 + (k % 3) }))
    const f = fitQmax(pts)
    expect(f.fit!.residualSd).toBeGreaterThan(0.01)
  })
})

describe('derive-08: invalid body mass and drop height fall back to defaults', () => {
  it('NaN, Infinity, zero and negative values never reach dataset.settings', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1, '80' as never]) {
      const ds = derive([rawSession()], { ...DEFAULT_SETTINGS, bodyMassKg: bad, dropHeightCm: bad }, OPTS)
      expect(ds.settings.bodyMassKg, String(bad)).toBe(DEFAULT_SETTINGS.bodyMassKg)
      expect(ds.settings.dropHeightCm, String(bad)).toBe(DEFAULT_SETTINGS.dropHeightCm)
    }
    const ok = derive([rawSession()], { ...DEFAULT_SETTINGS, bodyMassKg: 62.5, dropHeightCm: 14 }, OPTS)
    expect(ok.settings.bodyMassKg).toBe(62.5)
    expect(ok.settings.dropHeightCm).toBe(14)
  })
})

describe('derive-09: huge days do not overflow the stack', () => {
  it('130,000 voids in one session: max_void is computed', () => {
    const base = Date.parse(T)
    const metrics: ThroneMetric[] = []
    for (let k = 0; k < 130_000; k++) metrics.push({ series: 'urine.volume', timestamp: iso(base + k), value: k === 777 ? '250' : '200' })
    const ds = derive(
      [
        rawSession({ id: 'big', hasUrination: true, metrics }),
        rawSession({ id: 'next', startTime: '2026-12-02T10:00:00Z' }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.days[0]!.metrics[M.dayMaxVoid]).toEqual({ v: 250 })
  }, 30_000)
})

describe('derive-10: hex colours follow METRIC_SPEC exactly', () => {
  it('accepts #rrggbb, rrggbb and #rgb in any case; bare rgb is null', () => {
    expect(normaliseHex('#ABC')).toBe('#aabbcc')
    expect(normaliseHex('e8d87a')).toBe('#e8d87a')
    expect(normaliseHex('#E8D87A')).toBe('#e8d87a')
    for (const bad of ['abc', '123', 'fed', 'ABC', '#abcd', 'abcd', '##abc', '#e8d87', 'rgb(1,2,3)']) {
      expect(normaliseHex(bad), bad).toBeNull()
    }
  })

  it('a bare 3-digit colour gives a null b* with a reason', () => {
    const ds = derive(
      [rawSession({ hasUrination: true, metrics: [metric('urine.volume', '200'), metric('urine.color.avg', '123')] })],
      UTC_SETTINGS,
      OPTS,
    )
    const v = ds.sessions[0]!.voids[0]!
    expect(v.colorHex).toBeNull()
    expect(v.metrics[M.urineColorBStar]!.v).toBeNull()
    expect(v.metrics[M.urineColorBStar]!.reason).toBeTruthy()
  })
})

describe('derive-11: negative physical quantities are not measurements', () => {
  it('a negative volume is null with a reason and excluded from day and lifetime totals', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', startTime: '2026-12-01T09:00:00Z', hasUrination: true, metrics: [metric('urine.volume', '-500', '2026-12-01T09:00:00Z')] }),
        rawSession({ id: 'b', startTime: '2026-12-01T13:00:00Z', hasUrination: true, metrics: [metric('urine.volume', '100', '2026-12-01T13:00:00Z')] }),
        rawSession({ id: 'c', startTime: '2026-12-01T18:00:00Z', hasUrination: true, metrics: [metric('urine.volume', '100', '2026-12-01T18:00:00Z')] }),
        rawSession({ id: 'd', startTime: '2026-12-02T09:00:00Z' }),
      ],
      { ...UTC_SETTINGS, sleepWindow: { start: '23:00', end: '07:00' } },
      OPTS,
    )
    const neg = ds.sessions[0]!.voids[0]!
    expect(neg.volumeMl).toBeNull()
    expect(neg.metrics[M.urineVolume]).toEqual({ v: null, reason: 'urine.volume value is negative' })
    expect(ds.days[0]!.metrics[M.dayMaxVoid]).toEqual({ v: 100 })
    expect(ds.lifetime[M.lifetimeUrineVolume]!.v).toBeCloseTo(0.2, 12)
    const dayVol = ds.days[0]!.metrics[M.dayUrineVolume]!
    if (dayVol.v !== null) expect(dayVol.v).toBeGreaterThanOrEqual(0)
  })

  it('negative flow and osmolality are null with a reason', () => {
    const ds = derive(
      [
        rawSession({
          hasUrination: true,
          metrics: [
            metric('urine.volume', '300'),
            metric('urine.flow.avg', '-5'),
            metric('urine.flow.max', '-9'),
            metric('urine.osmolality.max-estimate', '-400'),
            metric('active-time.pee', '-1'),
          ],
        }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    const v = ds.sessions[0]!.voids[0]!
    expect([v.qAvgMlS, v.qMaxMlS, v.osmolality, v.activeS]).toEqual([null, null, null, null])
    expect(v.flowAvailable).toBe(false)
    expect(v.metrics[M.urineFlowAvg]).toEqual({ v: null, reason: 'urine.flow.avg value is negative' })
    expect(v.metrics[M.urineOsmolality]).toEqual({ v: null, reason: 'urine.osmolality.max-estimate value is negative' })
  })
})

describe('derive-12: dataset.registry is isolated from the module registry', () => {
  it('mutating a returned citation does not leak into later results', () => {
    const d = derive([], UTC_SETTINGS, OPTS)
    const k = d.registry.findIndex((x) => x.citation !== undefined)
    expect(k).toBeGreaterThanOrEqual(0)
    const original = d.registry[k]!.citation!.text
    d.registry[k]!.citation!.text = 'MUTATED'
    d.registry[k]!.inputs.push('MUTATED')
    expect(derive([], UTC_SETTINGS, OPTS).registry[k]!.citation!.text).toBe(original)
    expect(derive([], UTC_SETTINGS, OPTS).registry[k]!.inputs).not.toContain('MUTATED')
    expect(REGISTRY[k]!.citation!.text).toBe(original)
  })

  it('the module registry and its citations are frozen', () => {
    for (const def of REGISTRY) {
      expect(Object.isFrozen(def)).toBe(true)
      expect(Object.isFrozen(def.inputs)).toBe(true)
      if (def.citation) expect(Object.isFrozen(def.citation)).toBe(true)
    }
  })
})

describe('derive-13: wall times on DST days (Temporal compatible disambiguation)', () => {
  const at = (day: string, min: number, tz: string): string => iso(zonedTimeToUtc(day, min, tz))

  it('America/New_York spring-forward 2026-03-08: skipped times shift forward by the gap', () => {
    const NY = 'America/New_York'
    expect(at('2026-03-08', 60, NY)).toBe('2026-03-08T06:00:00.000Z') // 01:00 EST
    expect(at('2026-03-08', 120, NY)).toBe('2026-03-08T07:00:00.000Z') // 02:00 -> 03:00 EDT
    expect(at('2026-03-08', 135, NY)).toBe('2026-03-08T07:15:00.000Z') // 02:15 -> 03:15 EDT
    expect(at('2026-03-08', 150, NY)).toBe('2026-03-08T07:30:00.000Z') // 02:30 -> 03:30 EDT
    expect(at('2026-03-08', 165, NY)).toBe('2026-03-08T07:45:00.000Z') // 02:45 -> 03:45 EDT
    expect(at('2026-03-08', 180, NY)).toBe('2026-03-08T07:00:00.000Z') // 03:00 EDT
  })

  it('America/New_York fall-back 2026-11-01: a repeated time maps to the earlier instant', () => {
    const NY = 'America/New_York'
    expect(at('2026-11-01', 90, NY)).toBe('2026-11-01T05:30:00.000Z') // 01:30 EDT, not EST
    expect(at('2026-11-01', 120, NY)).toBe('2026-11-01T07:00:00.000Z') // 02:00 EST
  })

  it('Australia/Lord_Howe (30-minute DST shift): gap and overlap', () => {
    const LH = 'Australia/Lord_Howe'
    // 2026-10-04 02:00 +10:30 jumps to 02:30 +11:00
    expect(at('2026-10-04', 105, LH)).toBe('2026-10-03T15:15:00.000Z') // 01:45 +10:30
    expect(at('2026-10-04', 120, LH)).toBe('2026-10-03T15:30:00.000Z') // 02:00 -> 02:30 +11
    expect(at('2026-10-04', 135, LH)).toBe('2026-10-03T15:45:00.000Z') // 02:15 -> 02:45 +11
    expect(at('2026-10-04', 150, LH)).toBe('2026-10-03T15:30:00.000Z') // 02:30 +11
    // 2026-04-05 02:00 +11:00 falls back to 01:30 +10:30; 01:45 happens twice
    expect(at('2026-04-05', 105, LH)).toBe('2026-04-04T14:45:00.000Z') // earlier: 01:45 +11
    expect(at('2026-04-05', 120, LH)).toBe('2026-04-04T15:30:00.000Z') // 02:00 +10:30
  })

  it('Australia/Adelaide (+09:30, 1-hour DST) and Asia/Kolkata (+05:30, no DST)', () => {
    expect(at('2026-10-04', 150, 'Australia/Adelaide')).toBe('2026-10-03T17:00:00.000Z') // 02:30 -> 03:30 +10:30
    expect(at('2026-10-04', 90, 'Australia/Adelaide')).toBe('2026-10-03T16:00:00.000Z') // 01:30 +09:30
    expect(at('2026-12-01', 0, 'Asia/Kolkata')).toBe('2026-11-30T18:30:00.000Z')
    expect(at('2026-12-01', 7 * 60, 'Asia/Kolkata')).toBe('2026-12-01T01:30:00.000Z')
  })
})

describe('no non-finite numbers from adversarial input', () => {
  it('the adversarial cases above produce finite JSON-safe output', () => {
    const ds = derive(
      [
        rawSession({ id: 'x', hasUrination: true, metrics: [metric('urine.volume', '-0'), metric('urine.flow.max', '1e308'), metric('urine.flow.avg', '1e308')] }),
        rawSession({ id: 'y', startTime: '2026-12-01T10:00:00.999999Z', hasStool: true, metrics: [metric('poo.buoyancy', 'valueOf')] }),
      ],
      { ...UTC_SETTINGS, bodyMassKg: Number.NaN },
      OPTS,
    )
    for (const [path, n] of collectNumbers(ds)) expect(Number.isFinite(n), path).toBe(true)
    nullsHaveReasons(ds)
  })
})
