import { describe, expect, it } from 'vitest'
import type { ThroneSession } from '../../contracts/throne.ts'
import { buildProbeModel } from '../model.ts'
import type { SessionView } from '../model.ts'
import { activeTimeRatios } from './answers.ts'
import { flowPairs } from './scores.ts'
import { calendarOf, tagSetLabel } from './sessions.ts'
import { countsAsNumbers, scoresOutOfRange, timestampCensus, voidPlacement } from './questions.ts'
import { buildProbeReport } from '../index.ts'
import { syntheticIndex, syntheticSessions } from '../test-fixtures.ts'

const DAY = 86_400_000
const T0 = '2026-11-03T07:00:00Z'
const T1 = '2026-11-03T07:01:00Z'

function views(metricsPerSession: { series: string; value: string; timestamp: string }[][]): SessionView[] {
  const sessions = metricsPerSession.map((metrics, i) => ({ id: `sess_unit_${i}`, metrics })) as unknown as ThroneSession[]
  return buildProbeModel({ sessions, index: null }).sessions
}

describe('calendarOf', () => {
  const at = (day: number, hour = 12): number => Date.UTC(2026, 0, 1) + day * DAY + hour * 3_600_000

  it('returns null without any start time', () => {
    expect(calendarOf([])).toBeNull()
  })

  it('counts UTC days, not sessions', () => {
    expect(calendarOf([at(0, 1), at(0, 23), at(1, 0)])).toEqual({
      firstMonth: '2026-01',
      lastMonth: '2026-01',
      daysSpanned: 2,
      daysWithSessions: 2,
      daysInMonthRange: 31,
      emptyRuns: 0,
    })
  })

  it('counts only gaps of 3 or more empty days', () => {
    // Days present: 0, 3 (2 empty between), 7 (3 empty), 8, 40 (31 empty).
    const calendar = calendarOf([at(40), at(0), at(8), at(3), at(7)])
    expect(calendar).toMatchObject({ daysSpanned: 41, daysWithSessions: 5, emptyRuns: 2, firstMonth: '2026-01', lastMonth: '2026-02' })
  })
})

describe('activeTimeRatios', () => {
  it('matches repeated rows by rank when the three series have equal counts', () => {
    const sample = activeTimeRatios(
      views([
        [
          // Listed out of order on purpose: rank is by timestamp.
          { series: 'urine.volume', value: '100', timestamp: T1 },
          { series: 'urine.volume', value: '300', timestamp: T0 },
          { series: 'urine.flow.avg', value: '15', timestamp: T0 },
          { series: 'urine.flow.avg', value: '10', timestamp: T1 },
          { series: 'active-time.pee', value: '20000000', timestamp: T0 },
          { series: 'active-time.pee', value: '5000000', timestamp: T1 },
        ],
      ]),
    )
    // First void: 300 / 15 / 20 = 1. Second void: 100 / 10 / 5 = 2.
    expect(sample.ratios).toEqual([1, 2])
    expect(sample).toMatchObject({ sessionsUsed: 1, ambiguous: 0, unusable: 0 })
  })

  it('skips sessions whose row counts differ, and rows that cannot be used', () => {
    const sample = activeTimeRatios(
      views([
        [
          { series: 'urine.volume', value: '100', timestamp: T0 },
          { series: 'urine.volume', value: '200', timestamp: T1 },
          { series: 'urine.flow.avg', value: '10', timestamp: T0 },
          { series: 'active-time.pee', value: '10000000', timestamp: T0 },
        ],
        [
          { series: 'urine.volume', value: '100', timestamp: T0 },
          { series: 'urine.flow.avg', value: '0', timestamp: T0 },
          { series: 'active-time.pee', value: '10000000', timestamp: T0 },
        ],
        [
          { series: 'urine.volume', value: '', timestamp: T0 },
          { series: 'urine.flow.avg', value: '10', timestamp: T0 },
          { series: 'active-time.pee', value: '10000000', timestamp: T0 },
        ],
        [{ series: 'urine.volume', value: '100', timestamp: T0 }],
      ]),
    )
    expect(sample).toEqual({ ratios: [], sessionsUsed: 0, sessionsSeen: 3, ambiguous: 1, unusable: 2 })
  })
})

describe('flowPairs', () => {
  it('pairs average with peak by rank and counts the impossible ones', () => {
    const result = flowPairs(
      views([
        [
          { series: 'urine.flow.avg', value: '10', timestamp: T0 },
          { series: 'urine.flow.avg', value: '30', timestamp: T1 },
          { series: 'urine.flow.max', value: '25', timestamp: T1 },
          { series: 'urine.flow.max', value: '18', timestamp: T0 },
        ],
        [
          { series: 'urine.flow.avg', value: '12', timestamp: T0 },
          { series: 'urine.flow.max', value: '12', timestamp: T0 },
        ],
      ]),
    )
    // (10, 18) fine, (30, 25) impossible, (12, 12) fine: equal is not greater.
    expect(result).toEqual({ pairs: 3, avgAboveMax: 1, ambiguousSessions: 0, unusable: 0, sessions: 2 })
  })

  it('does not guess when counts differ or a value is not numeric', () => {
    const result = flowPairs(
      views([
        [
          { series: 'urine.flow.avg', value: '10', timestamp: T0 },
          { series: 'urine.flow.avg', value: '11', timestamp: T1 },
          { series: 'urine.flow.max', value: '20', timestamp: T0 },
        ],
        [
          { series: 'urine.flow.avg', value: 'n/a', timestamp: T0 },
          { series: 'urine.flow.max', value: '20', timestamp: T0 },
        ],
        [{ series: 'urine.flow.max', value: '20', timestamp: T0 }],
      ]),
    )
    expect(result).toEqual({ pairs: 0, avgAboveMax: 0, ambiguousSessions: 1, unusable: 1, sessions: 1 })
  })
})

describe('tagSetLabel', () => {
  it('names only the allowed tags and folds the rest together', () => {
    const named = new Set(['coffee', 'morning'])
    expect(tagSetLabel([], named)).toBe('(no tags)')
    expect(tagSetLabel(['coffee', 'morning'], named)).toBe('`coffee` + `morning`')
    expect(tagSetLabel(['coffee', 'rare-one', 'rare-two'], named)).toBe('`coffee` + (other tags)')
    expect(tagSetLabel(['rare-one'], named)).toBe('(other tags)')
  })
})

describe('wire-format questions (f) to (k)', () => {
  const at = (iso: string): string => iso
  /** One session from 10:00:00 to 10:02:00 with voids at the given times and active seconds. */
  function session(id: string, voids: [string, number][], end = '2026-07-01T10:02:00Z'): Record<string, unknown> {
    return {
      id,
      startTime: '2026-07-01T10:00:00Z',
      endTime: end,
      hasUrination: true,
      metrics: [
        ...voids.map(([t]) => ({ series: 'urine.volume', value: '100', timestamp: at(t) })),
        ...voids.map(([t, s]) => ({ series: 'active-time.pee', value: String(s * 1e6), timestamp: at(t) })),
      ],
    }
  }

  it('(f) classifies each void as fitting only as start, only as end, both or neither', () => {
    const sessions = [
      // starts at 10:00:00 and lasts 30 s: as the end it would begin before the session
      session('s_start', [['2026-07-01T10:00:00Z', 30]]),
      // stamped at the session end: as the start it would run past the end
      session('s_end', [['2026-07-01T10:02:00Z', 30]]),
      // in the middle: both readings fit
      session('s_both', [['2026-07-01T10:01:00Z', 10]]),
      // two voids 5 s apart, each 20 s long: they overlap whichever way they are read
      session('s_neither', [['2026-07-01T10:01:00Z', 20], ['2026-07-01T10:01:05Z', 20]]),
    ]
    const p = voidPlacement(buildProbeModel({ sessions, index: null } as never).sessions)
    expect(p).toEqual({ onlyStart: 1, onlyEnd: 1, both: 1, neither: 2, unchecked: 0, uncheckedSessions: 0, sessions: 4 })
  })

  it('(f) counts a void with no matching active time as unchecked', () => {
    const s = session('s_x', [['2026-07-01T10:00:00Z', 30]])
    ;(s['metrics'] as unknown[]).pop()
    expect(voidPlacement(buildProbeModel({ sessions: [s], index: null } as never).sessions).unchecked).toBe(1)
  })

  it('(g, k) counts sub-millisecond and zone-less timestamps without printing them', () => {
    const sessions = Array.from({ length: 5 }, (_, i) => ({
      id: `s_ts_${i}`,
      startTime: '2026-07-01T10:00:00.123456Z',
      endTime: '2026-07-01T10:02:00',
      metrics: [{ series: 'urine.volume', value: '1', timestamp: '2026-07-01T10:00:01+02:00' }],
    }))
    const model = buildProbeModel({ sessions, index: null } as never)
    expect(timestampCensus(model.sessions)).toMatchObject({ readable: 15, subMs: 5, zoneless: 5, sessionReadable: 10 })
    const text = buildProbeReport({ sessions, index: null } as never)
    expect(text).toContain('**(g) Do timestamps carry sub-millisecond digits?** 5 of 15 readable timestamps have more than 3 fractional digits (session fields 5 of 10, metric rows 0 of 5). Interpretation: yes:')
    expect(text).toContain('**(k) Do zone-less timestamps occur (no Z and no offset)?** 5 of 15 readable timestamps (session fields 5 of 10, metric rows 0 of 5). Interpretation: yes:')
    expect(text).not.toContain('123456')
  })

  it('(i) counts vendor scores outside their documented ranges, never printing the value', () => {
    const sessions = [
      { id: 's1', scores: { gutHealthScore: 125, bathroomHabitsScore: 5, bristolStoolScale: 8 }, metrics: [{ series: 'bss', value: '9', timestamp: 'x' }] },
      { id: 's2', scores: { gutHealthScore: 50, bathroomHabitsScore: 3, bristolStoolScale: 4 } },
    ]
    const rows = scoresOutOfRange(buildProbeModel({ sessions, index: null } as never).sessions)
    expect(rows.find((r) => r.label === 'scores.gutHealthScore')).toEqual({ label: 'scores.gutHealthScore', numeric: 2, outside: 1, sessions: 2 })
    expect(rows.find((r) => r.label === 'bss')).toEqual({ label: 'bss', numeric: 1, outside: 1, sessions: 1 })
    // Two sessions: no count is printed, since "1 of 1" says whether one visit's score was in range.
    const two = buildProbeReport({ sessions, index: null } as never)
    expect(two).toContain('No score source is carried by 5 or more sessions. Carried by fewer than 5 sessions, counts n < 5 sessions: not shown: `scores.gutHealthScore`, `scores.bathroomHabitsScore`, `scores.bristolStoolScale`, `bss`.')
    expect(two).not.toMatch(/\*\*\(i\)[^\n]* \d+ of \d+/)
    // Five sessions: the three score fields are counted; bss (1 session) is only named and
    // is left out of the totals, so its counts cannot be recovered by subtraction.
    const five = [...sessions, ...[3, 4, 5].map((k) => ({ ...sessions[1], id: `s${k}` }))]
    const text = buildProbeReport({ sessions: five, index: null } as never)
    expect(text).toContain('3 of 15 numeric values (`scores.gutHealthScore` 1 of 5, `scores.bathroomHabitsScore` 1 of 5, `scores.bristolStoolScale` 1 of 5). Carried by fewer than 5 sessions, counts n < 5 sessions: not shown: `bss`. Interpretation: yes:')
    expect(text).not.toContain('125')
  })

  it('(j) counts counts sent as JSON numbers', () => {
    const sessions = [
      { id: 's1', bathroomHabits: { numberOfEvacuations: 2, totalTpWads: '3' }, metrics: [{ series: 'bss', value: 4, timestamp: 'x' }, { series: 'urine.volume', value: '1', timestamp: 'x' }] },
    ]
    expect(countsAsNumbers(buildProbeModel({ sessions, index: null } as never).sessions)).toEqual({
      fieldsNumber: 1, fieldsTotal: 2, rowsNumber: 1, rowsTotal: 1, anyRowNumber: 1, anyRowTotal: 2,
    })
    // One session with rows: metric row counts are that visit's own counts, so not shown.
    expect(buildProbeReport({ sessions, index: null } as never)).toContain(
      '**(j) Does any count arrive as a JSON number instead of a string?** `bathroomHabits` count fields: 1 of 2; metric rows: n < 5 sessions: not shown. Interpretation: yes:',
    )
    const five = [...sessions, ...[2, 3, 4, 5].map((k) => ({ id: `s${k}`, metrics: [{ series: 'urine.volume', value: '1', timestamp: 'x' }] }))]
    expect(buildProbeReport({ sessions: five, index: null } as never)).toContain(
      '`bathroomHabits` count fields: 1 of 2; count series rows: 1 of 1; any metric row value: 1 of 6. Interpretation: yes:',
    )
  })

  it('(h) answers from the raw index, and says when there is none', () => {
    expect(buildProbeReport({ sessions: syntheticSessions(), index: null })).toContain('**(h) Do list summaries carry `updated`?** Not answerable: no raw index was supplied.')
    expect(buildProbeReport({ sessions: syntheticSessions(), index: syntheticIndex() })).toContain('**(h) Do list summaries carry `updated`?** 3 of 4 list summaries. Interpretation: only sometimes')
  })
})

describe('zone-less timestamps are unusable (R-02)', () => {
  const zoneless = (n: number): ThroneSession[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `s_zl_${i}`,
      hasUrination: true,
      startTime: i === 0 ? '2026-07-01T10:00:00' : '2026-07-01T10:00:00Z',
      endTime: '2026-07-01T10:05:00Z',
      metrics: [
        { series: 'urine.volume', value: '200', timestamp: '2026-07-01T10:01:00' },
        { series: 'urine.volume', value: '200', timestamp: '2026-07-01T10:02:00Z' },
        { series: 'active-time.pee', value: '1000000', timestamp: '2026-07-01T10:01:00' },
        { series: 'active-time.pee', value: '1000000', timestamp: '2026-07-01T10:02:00Z' },
      ],
    })) as unknown as ThroneSession[]

  it('never reads a zone-less timestamp as UTC when placing or ordering rows', () => {
    const model = buildProbeModel({ sessions: zoneless(6), index: null })
    expect(model.sessions[0]?.startMs).toBeNull()
    expect(model.sessions[1]?.rows[0]?.tsMs).toBeNull()
    expect(model.sessions[1]?.rows[1]?.tsMs).not.toBeNull()
    const text = buildProbeReport({ sessions: zoneless(6), index: null })
    // 12 urine.volume rows: 6 zone-less rows unplaced, session 0's other row unplaced (start unusable).
    const placement = text.slice(text.indexOf('## 6. '), text.indexOf('### Timestamp formats'))
    const volume = placement.split('\n').find((l) => l.startsWith('| `urine.volume` | 12 |'))
    expect(volume).toBe('| `urine.volume` | 12 | 0.0% | 0.0% | 41.7% | 0.0% | 0.0% | 58.3% |')
    expect(text).toContain('Zone-less timestamps are unusable under the contract and are excluded from every placement and ordering statistic in this report. Excluded: metric row timestamps 12; session times (startTime, endTime, created, updated, deletedAt) 1.')
    expect(text).toContain('- Sessions without a readable startTime: 1 (1 of them zone-less)')
  })

  it('says how many were excluded even when none are', () => {
    const sessions = zoneless(5).map((s) => JSON.parse(JSON.stringify(s).replace(/(T10:0\d:00)"/g, '$1Z"')) as ThroneSession)
    const text = buildProbeReport({ sessions, index: null })
    expect(text).toContain('excluded from every placement and ordering statistic in this report. Excluded: metric row timestamps 0; session times (startTime, endTime, created, updated, deletedAt) 0.')
  })
})
