import { describe, expect, it } from 'vitest'
import { M } from '../contracts/metric-ids.ts'
import type { Settings } from '../contracts/settings.ts'
import { awakeInterval, gapFlags, isCoverageOk } from './days.ts'
import { DAY_TOTAL_IDS, OBSERVED_GAP } from './metrics/day.ts'
import { derive } from './index.ts'
import { effectiveSettings } from './settings.ts'
import { realCombined, realNeither, realPeeOnly } from './real-shape.ts'
import { UTC_SETTINGS, metric, rawSession } from './testing.ts'
import { addDays, inClockWindow, localDayOf, localHourOf, localMinuteOf, resolveWallTime, zonedTimeToUtc } from './time.ts'

const NY = 'America/New_York'
const OPTS = { generatedAt: '2026-12-09T00:00:00Z', demo: true }

describe('local day maths across DST (America/New_York)', () => {
  it('assigns local days around the spring-forward day 2026-03-08', () => {
    expect(localDayOf(Date.parse('2026-03-08T04:30:00Z'), NY)).toBe('2026-03-07') // 23:30 EST
    expect(localDayOf(Date.parse('2026-03-08T05:30:00Z'), NY)).toBe('2026-03-08') // 00:30 EST
    expect(localDayOf(Date.parse('2026-03-09T03:30:00Z'), NY)).toBe('2026-03-08') // 23:30 EDT
    expect(localDayOf(Date.parse('2026-03-09T04:30:00Z'), NY)).toBe('2026-03-09') // 00:30 EDT
    expect(localHourOf(Date.parse('2026-03-08T07:30:00Z'), NY)).toBeCloseTo(3.5, 10) // 03:30 EDT
  })

  it('assigns local days around the fall-back day 2026-11-01', () => {
    expect(localDayOf(Date.parse('2026-11-01T03:30:00Z'), NY)).toBe('2026-10-31') // 23:30 EDT
    expect(localDayOf(Date.parse('2026-11-01T04:30:00Z'), NY)).toBe('2026-11-01') // 00:30 EDT
    expect(localDayOf(Date.parse('2026-11-02T04:30:00Z'), NY)).toBe('2026-11-01') // 23:30 EST
    expect(localDayOf(Date.parse('2026-11-02T05:30:00Z'), NY)).toBe('2026-11-02') // 00:30 EST
  })

  it('converts local wall times to instants on DST days', () => {
    expect(new Date(zonedTimeToUtc('2026-03-08', 7 * 60, NY)).toISOString()).toBe('2026-03-08T11:00:00.000Z')
    expect(new Date(zonedTimeToUtc('2026-03-08', 23 * 60, NY)).toISOString()).toBe('2026-03-09T03:00:00.000Z')
    expect(new Date(zonedTimeToUtc('2026-03-07', 23 * 60, NY)).toISOString()).toBe('2026-03-08T04:00:00.000Z')
    expect(new Date(zonedTimeToUtc('2026-03-08', 3 * 60 + 30, NY)).toISOString()).toBe('2026-03-08T07:30:00.000Z')
    // 02:30 does not exist on 2026-03-08; resolves just after the jump
    expect(new Date(zonedTimeToUtc('2026-03-08', 2 * 60 + 30, NY)).toISOString()).toBe('2026-03-08T07:30:00.000Z')
    expect(new Date(zonedTimeToUtc('2026-11-01', 7 * 60, NY)).toISOString()).toBe('2026-11-01T12:00:00.000Z')
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('builds the day list in local days, with a DST day in the middle', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', startTime: '2026-03-07T15:00:00Z' }),
        rawSession({ id: 'b', startTime: '2026-03-09T03:30:00Z' }), // 23:30 EDT on the 8th
        rawSession({ id: 'c', startTime: '2026-03-09T04:30:00Z' }), // 00:30 EDT on the 9th
      ],
      { ...UTC_SETTINGS, timezone: NY },
      OPTS,
    )
    expect(ds.days.map((d) => [d.day, d.sessionCount])).toEqual([
      ['2026-03-07', 1],
      ['2026-03-08', 1],
      ['2026-03-09', 1],
    ])
  })
})

describe('coverage predicate', () => {
  const s = effectiveSettings({ ...UTC_SETTINGS, sleepWindow: { start: '23:00', end: '07:00' } })
  const at = (hhmm: string, day = '2026-12-01'): number => Date.parse(`${day}T${hhmm}:00Z`)

  it('is true when 3+ voids leave no awake gap over 6 h', () => {
    expect(isCoverageOk('2026-12-01', [at('08:00'), at('13:00'), at('18:00')], s, false)).toBe(true)
    // gaps of exactly 6 h are allowed; the 03:00 void counts toward the 3 but sits outside the awake window
    expect(isCoverageOk('2026-12-01', [at('13:00'), at('19:00'), at('03:00')], s, false)).toBe(true)
    expect(isCoverageOk('2026-12-01', [at('13:00'), at('19:00'), at('20:00')], s, false)).toBe(true)
  })

  it('is false with fewer than 3 voids, with a gap over 6 h, and on the last day', () => {
    expect(isCoverageOk('2026-12-01', [at('09:00'), at('14:00')], s, false)).toBe(false)
    expect(isCoverageOk('2026-12-01', [at('08:00'), at('09:00'), at('16:00')], s, false)).toBe(false) // 9 -> 16
    expect(isCoverageOk('2026-12-01', [at('08:00'), at('09:00'), at('10:00')], s, false)).toBe(false) // 10 -> 23
    expect(isCoverageOk('2026-12-01', [at('12:59'), at('13:00'), at('18:00')], s, false)).toBe(true)
    expect(isCoverageOk('2026-12-01', [at('13:01'), at('14:00'), at('18:00')], s, false)).toBe(false) // 7 -> 13:01
    expect(isCoverageOk('2026-12-01', [at('08:00'), at('13:00'), at('18:00')], s, true)).toBe(false)
  })

  it('handles a non-wrapping sleep window (awake runs into the next day)', () => {
    const late = effectiveSettings({ ...UTC_SETTINGS, sleepWindow: { start: '01:00', end: '09:00' } })
    expect(
      isCoverageOk('2026-12-01', [at('10:00'), at('15:00'), at('20:00'), at('00:30', '2026-12-02')], late, false),
    ).toBe(true)
    expect(isCoverageOk('2026-12-01', [at('10:00'), at('15:00'), at('18:00')], late, false)).toBe(false)
  })

  it('measures awake gaps in real hours on a DST day', () => {
    const ny = effectiveSettings({ ...UTC_SETTINGS, timezone: NY })
    // 2026-03-08 awake window is 11:00Z to 03:00Z(+1): 16 real hours
    const v = ['2026-03-08T17:00:00Z', '2026-03-08T22:00:00Z', '2026-03-09T02:00:00Z'].map(Date.parse)
    expect(isCoverageOk('2026-03-08', v, ny, false)).toBe(true)
    // 6 h 1 min after the 07:00 EDT window start; a fixed EST offset (12:00Z start) would accept it
    const tight = ['2026-03-08T17:01:00Z', '2026-03-08T22:00:00Z', '2026-03-09T02:00:00Z'].map(Date.parse)
    expect(isCoverageOk('2026-03-08', tight, ny, false)).toBe(false)
  })

  it('flags runs of 2+ empty days as inGap', () => {
    expect(gapFlags([false, true, false, true, true, false, true, true, true, false])).toEqual([
      false, false, false, true, true, false, true, true, true, false,
    ])
  })

  it('days inside an observed gap have null totals and counts; days with sessions keep true zeros', () => {
    const at = (id: string, iso: string, extra = {}) => rawSession({ id, startTime: iso, ...extra })
    const sessions = [
      // 12-01: one session, no stool, no voids: true zeros for the stool and void counts
      at('a', '2026-12-01T09:00:00Z'),
      // 12-02 empty alone: not an observed gap (a run of 1), so its zeros stay
      at('b', '2026-12-03T09:00:00Z'),
      // 12-04 and 12-05 empty: an observed gap
      at('c', '2026-12-06T09:00:00Z'),
    ]
    const ds = derive(sessions, UTC_SETTINGS satisfies Settings, OPTS)
    expect(ds.days.map((d) => [d.day, d.inGap])).toEqual([
      ['2026-12-01', false],
      ['2026-12-02', false],
      ['2026-12-03', false],
      ['2026-12-04', true],
      ['2026-12-05', true],
      ['2026-12-06', false],
    ])
    expect(DAY_TOTAL_IDS).toEqual(
      expect.arrayContaining([M.daySessionCount, M.daySeatedTime, M.dayStoolCount, M.dayUrineVolume, M.dayVoidCount, M.dayNightVoidCount]),
    )
    for (const day of ds.days) {
      for (const id of DAY_TOTAL_IDS) {
        const value = day.metrics[id]!
        if (day.inGap) {
          expect(value, `${day.day} ${id}`).toEqual({ v: null, reason: OBSERVED_GAP })
        } else {
          expect(value.reason, `${day.day} ${id}`).not.toBe(OBSERVED_GAP)
        }
      }
    }
    expect(OBSERVED_GAP).toBe('no sessions recorded (observed gap)')
    expect(ds.days[0]!.metrics[M.daySessionCount]).toEqual({ v: 1 })
    expect(ds.days[0]!.metrics[M.dayStoolCount]).toEqual({ v: 0 })
    expect(ds.days[1]!.metrics[M.daySessionCount]).toEqual({ v: 0 })
    expect(ds.days[1]!.metrics[M.daySeatedTime]).toEqual({ v: 0 })
  })

  it('wires coverage into day metrics and never covers the last day', () => {
    const sessions = []
    for (const day of ['2026-12-01', '2026-12-02']) {
      for (const hh of ['08', '13', '18']) {
        sessions.push(
          rawSession({
            id: `${day}-${hh}`,
            startTime: `${day}T${hh}:00:00Z`,
            hasUrination: true,
            metrics: [metric('urine.volume', '250', `${day}T${hh}:00:00Z`)],
          }),
        )
      }
    }
    sessions.push(rawSession({ id: 'gap-end', startTime: '2026-12-05T12:00:00Z' }))
    const ds = derive(sessions, UTC_SETTINGS satisfies Settings, OPTS)
    expect(ds.days.map((d) => [d.day, d.coverageOk, d.inGap])).toEqual([
      ['2026-12-01', true, false],
      ['2026-12-02', true, false],
      ['2026-12-03', false, true],
      ['2026-12-04', false, true],
      ['2026-12-05', false, false],
    ])
    const d1 = ds.days[0]!
    expect(d1.metrics[M.dayUrineVolume]).toEqual({ v: 750 })
    expect(d1.metrics[M.dayVoidCount]).toEqual({ v: 3 })
    expect(d1.metrics[M.dayMedianInterval]).toEqual({ v: 5 })
    expect(d1.metrics[M.dayNightVoidCount]).toEqual({ v: 0 })
    // 2026-12-03 is inside an observed gap: no sessions is not zero use
    expect(ds.days[2]!.metrics[M.dayUrineVolume]).toEqual({ v: null, reason: OBSERVED_GAP })
    expect(ds.days[2]!.metrics[M.daySessionCount]).toEqual({ v: null, reason: OBSERVED_GAP })
    expect(ds.coverage).toEqual({
      firstDay: '2026-12-01',
      lastDay: '2026-12-05',
      daysWithSessions: 3,
      daysTotal: 5,
      flowCoverage: 0,
      avgFlowCoverage: 0,
    })
  })
})

describe('wall times and the awake interval on DST days', () => {
  const iso = (ms: number): string => new Date(ms).toISOString()

  it('classifies wall times as unique, repeated or skipped', () => {
    expect(resolveWallTime('2026-06-01', 7 * 60, NY)).toEqual({ kind: 'unique', t: Date.parse('2026-06-01T11:00:00Z') })
    // 2026-03-08: 02:00 to 03:00 does not exist; the clock changes at 07:00Z
    for (const minutes of [120, 135, 150, 179]) {
      const w = resolveWallTime('2026-03-08', minutes, NY)
      expect(w.kind, String(minutes)).toBe('skipped')
      if (w.kind === 'skipped') {
        expect(iso(w.transition), String(minutes)).toBe('2026-03-08T07:00:00.000Z')
        expect(w.shifted, String(minutes)).toBe(zonedTimeToUtc('2026-03-08', minutes, NY))
      }
    }
    expect(resolveWallTime('2026-03-08', 119, NY).kind).toBe('unique')
    expect(resolveWallTime('2026-03-08', 180, NY)).toEqual({ kind: 'unique', t: Date.parse('2026-03-08T07:00:00Z') })
    // 2026-11-01: 01:00 to 02:00 happens twice
    expect(resolveWallTime('2026-11-01', 90, NY)).toEqual({
      kind: 'repeated',
      first: Date.parse('2026-11-01T05:30:00Z'),
      second: Date.parse('2026-11-01T06:30:00Z'),
    })
    expect(resolveWallTime('2026-11-01', 120, NY)).toEqual({ kind: 'unique', t: Date.parse('2026-11-01T07:00:00Z') })
    // a 30-minute shift: Lord Howe skips 02:00 to 02:30 on 2026-10-04 (15:30Z on the 3rd)
    const lh = resolveWallTime('2026-10-04', 135, 'Australia/Lord_Howe')
    expect(lh.kind).toBe('skipped')
    if (lh.kind === 'skipped') expect(iso(lh.transition)).toBe('2026-10-03T15:30:00.000Z')
  })

  it('a skipped boundary is the clock change; a repeated sleep end is its later occurrence, a repeated sleep start its earlier one', () => {
    const settings = (start: string, end: string) =>
      effectiveSettings({ ...UTC_SETTINGS, timezone: NY, sleepWindow: { start, end } })
    // sleep end in the gap
    expect(iso(awakeInterval('2026-03-08', settings('23:00', '02:30')).start)).toBe('2026-03-08T07:00:00.000Z')
    // sleep start in the gap (a window that does not wrap: the interval ends on the next day)
    expect(iso(awakeInterval('2026-03-07', settings('02:30', '10:00')).end)).toBe('2026-03-08T07:00:00.000Z')
    // sleep end repeated: the second 01:30 (EST)
    expect(iso(awakeInterval('2026-11-01', settings('23:00', '01:30')).start)).toBe('2026-11-01T06:30:00.000Z')
    // sleep start repeated: the first 01:30 (EDT)
    expect(iso(awakeInterval('2026-10-31', settings('01:30', '09:00')).end)).toBe('2026-11-01T05:30:00.000Z')
    // an ordinary day is untouched
    expect(awakeInterval('2026-06-01', settings('23:00', '07:00'))).toEqual({
      start: Date.parse('2026-06-01T11:00:00Z'),
      end: Date.parse('2026-06-02T03:00:00Z'),
    })
  })

  it('the awake interval never contains an instant the night flag calls night', () => {
    const cases: Array<[string, string, string]> = [
      ['2026-03-08', '23:00', '02:30'],
      ['2026-03-07', '02:30', '10:00'],
      ['2026-11-01', '23:00', '01:30'],
      ['2026-10-31', '01:30', '09:00'],
      ['2026-11-01', '23:00', '07:00'],
      ['2026-03-08', '22:15', '06:45'],
    ]
    for (const [day, start, end] of cases) {
      const s = effectiveSettings({ ...UTC_SETTINGS, timezone: NY, sleepWindow: { start, end } })
      const awake = awakeInterval(day, s)
      expect(awake.end, `${day} ${start}-${end}`).toBeGreaterThan(awake.start)
      // every minute strictly inside the interval is outside the sleep window by wall clock
      for (let t = awake.start; t < awake.end; t += 60_000) {
        const night = inClockWindow(localMinuteOf(t, NY), s.sleepStartMin, s.sleepEndMin)
        if (night) throw new Error(`${day} ${start}-${end}: ${iso(t)} is inside the awake interval but flagged night`)
      }
      // and the minute just before the start is night
      expect(inClockWindow(localMinuteOf(awake.start - 60_000, NY), s.sleepStartMin, s.sleepEndMin), `${day} before start`).toBe(true)
    }
  })
})

describe('zero-valued activity rows are not voids (F5, F11)', () => {
  const at = (iso: string) => Date.parse(iso)
  const pee = (id: string, iso: string) => realPeeOnly({ id, startMs: at(iso), volumeMl: 250 })
  const neither = (id: string, iso: string) => realNeither({ id, startMs: at(iso) })
  // a session on the next day, so the day under test is not the last day (never covered)
  const next = rawSession({ id: 'next-day', startTime: '2026-12-02T12:00:00Z' })

  it('3 real voids plus 2 zero-only sessions: 3 voids, not covered, no void count', () => {
    const ds = derive(
      [
        pee('p09', '2026-12-01T09:00:00Z'),
        neither('n11', '2026-12-01T11:00:00Z'),
        pee('p13', '2026-12-01T13:00:00Z'),
        neither('n16', '2026-12-01T16:00:00Z'),
        pee('p20', '2026-12-01T20:00:00Z'),
        next,
      ],
      UTC_SETTINGS,
      OPTS,
    )
    const d = ds.days[0]!
    expect(d.sessionCount).toBe(5)
    expect(d.voidCount).toBe(3)
    expect(d.stoolCount).toBe(0)
    // the 7 h gap from 13:00 to 20:00 stands: the zero-only sessions used to close it
    expect(d.coverageOk).toBe(false)
    expect(d.metrics[M.dayVoidCount]!.v).toBeNull()
    expect(d.metrics[M.dayVoidCount]!.reason).toBeTruthy()
  })

  it('4 measured voids plus a zero-only session: void count 4 and a day volume', () => {
    const ds = derive(
      [
        pee('p08', '2026-12-01T08:00:00Z'),
        pee('p12', '2026-12-01T12:00:00Z'),
        neither('n14', '2026-12-01T14:00:00Z'),
        pee('p16', '2026-12-01T16:00:00Z'),
        pee('p20', '2026-12-01T20:00:00Z'),
        next,
      ],
      UTC_SETTINGS,
      OPTS,
    )
    const d = ds.days[0]!
    expect(d.voidCount).toBe(4)
    expect(d.coverageOk).toBe(true)
    expect(d.metrics[M.dayVoidCount]).toEqual({ v: 4 })
    // a phantom void with no volume used to make this null ("1 of 5 voids have no volume")
    expect(d.metrics[M.dayUrineVolume]).toEqual({ v: 1000 })
  })
})

describe('daily volume with combined visits names the cause (F1, H8)', () => {
  const at = (iso: string) => Date.parse(iso)
  const pee = (id: string, iso: string) => realPeeOnly({ id, startMs: at(iso), volumeMl: 300 })
  const combined = (id: string, iso: string) => realCombined({ id, startMs: at(iso) })
  const next = rawSession({ id: 'next-day', startTime: '2026-12-02T12:00:00Z' })

  it('3 pee voids of 300 mL plus 1 combined visit: null, and the reason names the visit with stool', () => {
    const ds = derive(
      [pee('p08', '2026-12-01T08:00:00Z'), combined('c12', '2026-12-01T12:00:00Z'), pee('p16', '2026-12-01T16:00:00Z'), pee('p20', '2026-12-01T20:00:00Z'), next],
      UTC_SETTINGS,
      OPTS,
    )
    const d = ds.days[0]!
    expect(d.voidCount).toBe(4)
    expect(d.coverageOk).toBe(true)
    // complete or absent: never the 900 mL partial sum
    expect(d.metrics[M.dayUrineVolume]).toEqual({
      v: null,
      reason: '1 of 4 voids is in a session with stool (the device reports no volume there)',
    })
    // the combined visit's own void says the same, instead of a bare "not present"
    const c = ds.sessions.find((x) => x.id === 'c12')!
    expect(c.voids[0]!.metrics[M.urineVolume]).toEqual({
      v: null,
      reason: 'urine.volume not present: the device does not report volume when stool is present',
    })
  })

  it('splits the reason when voids lack a volume for both causes', () => {
    const noVolume = rawSession({
      id: 'x14',
      startTime: '2026-12-01T14:00:00Z',
      endTime: '2026-12-01T14:01:00Z',
      hasUrination: true,
      metrics: [metric('urine.volume', '-5', '2026-12-01T14:00:00Z')],
    })
    const ds = derive(
      [
        pee('p08', '2026-12-01T08:00:00Z'),
        combined('c10', '2026-12-01T10:00:00Z'),
        combined('c12', '2026-12-01T12:00:00Z'),
        noVolume,
        pee('p18', '2026-12-01T18:00:00Z'),
        next,
      ],
      UTC_SETTINGS,
      OPTS,
    )
    const d = ds.days[0]!
    expect(d.coverageOk).toBe(true)
    expect(d.metrics[M.dayUrineVolume]).toEqual({
      v: null,
      reason: '2 of 5 voids are in sessions with stool (the device reports no volume there); 1 of 5 voids have no volume',
    })
  })

  it('a combined visit with a supplied but rejected volume is not called a device omission', () => {
    const rejected = combined('c12', '2026-12-01T12:00:00Z')
    rejected.metrics = [...(rejected.metrics ?? []), metric('urine.volume', '-5', '2026-12-01T12:00:00Z')]
    const ds = derive(
      [pee('p08', '2026-12-01T08:00:00Z'), rejected, pee('p16', '2026-12-01T16:00:00Z'), pee('p20', '2026-12-01T20:00:00Z'), next],
      UTC_SETTINGS,
      OPTS,
    )
    const c = ds.sessions.find((x) => x.id === 'c12')!
    expect(c.voids[0]!.metrics[M.urineVolume]!.v).toBeNull()
    expect(c.voids[0]!.metrics[M.urineVolume]!.reason).not.toContain('does not report')
    expect(ds.days[0]!.metrics[M.dayUrineVolume]).toEqual({ v: null, reason: '1 of 4 voids have no volume' })
  })

  it('a void without volume in a pee-only session keeps the plain reason', () => {
    const ds = derive(
      [
        pee('p08', '2026-12-01T08:00:00Z'),
        rawSession({ id: 'u12', startTime: '2026-12-01T12:00:00Z', hasUrination: true, metrics: [] }),
        pee('p16', '2026-12-01T16:00:00Z'),
        pee('p20', '2026-12-01T20:00:00Z'),
        next,
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.days[0]!.metrics[M.dayUrineVolume]).toEqual({ v: null, reason: '1 of 4 voids have no volume' })
    expect(ds.sessions.find((x) => x.id === 'u12')!.voids[0]!.metrics[M.urineVolume]).toEqual({ v: null, reason: 'urine.volume not present' })
  })
})
