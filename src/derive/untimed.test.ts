/**
 * Photo and manual entries in the time totals (owner decision 2026-12-11). A record of type
 * APP_IMAGE or MANUAL was not timed by the device (its endTime repeats its startTime, F9):
 * its session.duration is null with a reason, never 0 s, and the day and lifetime time on
 * the toilet leave it out instead of treating it as an unknown duration. Synthetic data.
 */
import { describe, expect, it } from 'vitest'
import { NOT_TIMED_BY_DEVICE_REASON } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { derive } from './index.ts'
import { OBSERVED_GAP } from './metrics/day.ts'
import { UTC_SETTINGS, rawSession } from './testing.ts'

const OPTS = { generatedAt: '2026-12-09T00:00:00Z', demo: true }

/** A device visit on 2026-12-01 at hh:mm UTC lasting `s` seconds (end minus start). */
function visit(id: string, at: string, s: number, over: Partial<ThroneSession> = {}): ThroneSession {
  const start = `2026-12-01T${at}:00Z`
  return rawSession({ id, startTime: start, endTime: new Date(Date.parse(start) + s * 1000).toISOString(), ...over })
}

/** A record the device did not time: endTime equals startTime, as on the real account. */
function entry(id: string, at: string, type: string, over: Partial<ThroneSession> = {}): ThroneSession {
  const start = `2026-12-01T${at}:00Z`
  return rawSession({ id, type, startTime: start, endTime: start, hasStool: true, ...over })
}

const day = (sessions: ThroneSession[]) => derive(sessions, UTC_SETTINGS, OPTS).days.find((d) => d.day === '2026-12-01')!
const lifetime = (sessions: ThroneSession[]) => derive(sessions, UTC_SETTINGS, OPTS).lifetime[M.lifetimeSeatedTime]

describe('photo and manual entries are not visits with a duration', () => {
  it('a day with device visits plus a photo entry sums only the device visits', () => {
    // by hand: 95 s + 125 s + 40 s = 260 s; the photo entry at 12:00 adds nothing (before
    // the change it added a derived 0 s, which read "no timing" as zero seconds)
    const sessions = [visit('v1', '08:00', 95), visit('v2', '10:00', 125), entry('p1', '12:00', 'APP_IMAGE'), visit('v3', '18:00', 40)]
    const d = day(sessions)
    expect(d.sessionCount).toBe(4)
    expect(d.metrics[M.daySeatedTime]).toEqual({
      v: 260,
      src: '3 of 4 records are visits with a duration; 1 photo or manual entry is left out',
    })
    // the entry itself still counts as a session and as a stool session
    expect(d.metrics[M.daySessionCount]).toEqual({ v: 4 })
    expect(d.metrics[M.dayStoolCount]).toEqual({ v: 1 })
    // lifetime: 260 s / 3600 = 0.07222... h, with the same text
    expect(lifetime(sessions)).toEqual({
      v: 260 / 3600,
      src: '3 of 4 records are visits with a duration; 1 photo or manual entry is left out',
    })
  })

  it('a manual entry is left out the same way, and two entries are counted in the text', () => {
    // by hand: 60 s + 30 s = 90 s; 90 / 3600 = 0.025 h
    const sessions = [visit('v1', '08:00', 60), entry('m1', '09:00', 'MANUAL'), entry('p1', '11:00', 'app_image'), visit('v2', '20:00', 30)]
    expect(day(sessions).metrics[M.daySeatedTime]).toEqual({
      v: 90,
      src: '2 of 4 records are visits with a duration; 2 photo or manual entries are left out',
    })
    expect(lifetime(sessions)).toEqual({
      v: 0.025,
      src: '2 of 4 records are visits with a duration; 2 photo or manual entries are left out',
    })
  })

  it('a device visit of unknown duration plus a photo entry keeps the day and lifetime unavailable', () => {
    const sessions = [visit('v1', '08:00', 95), visit('v2', '10:00', 0, { endTime: 'not a time' }), entry('p1', '12:00', 'APP_IMAGE')]
    const d = day(sessions)
    expect(d.metrics[M.daySeatedTime]).toEqual({
      v: null,
      reason: '1 of 2 sessions have no known duration; 1 photo or manual entry left out (not timed by the device)',
    })
    expect(lifetime(sessions)).toEqual({
      v: null,
      reason: '1 of 2 sessions have no known duration; 1 photo or manual entry left out (not timed by the device)',
    })
  })

  it('a day whose only record is a photo entry is unavailable, not 0 s', () => {
    const sessions = [entry('p1', '12:00', 'APP_IMAGE')]
    expect(day(sessions).metrics[M.daySeatedTime]).toEqual({
      v: null,
      reason: 'no visits timed by the device this day; 1 photo or manual entry left out (not timed by the device)',
    })
    expect(lifetime(sessions)).toEqual({
      v: null,
      reason: 'no visits timed by the device; 1 photo or manual entry left out (not timed by the device)',
    })
  })

  it('a photo entry with a vendor total is a timed visit and counts', () => {
    // by hand: 95 s + 70 s (the vendor total of the photo entry) = 165 s
    const sessions = [visit('v1', '08:00', 95), entry('p1', '12:00', 'APP_IMAGE', { bathroomHabits: { totalSessionTimeS: 70 } })]
    expect(day(sessions).metrics[M.daySeatedTime]).toEqual({ v: 165 })
    expect(lifetime(sessions)).toEqual({ v: 165 / 3600 })
  })

  it('an unrecognised type with an end after its start keeps end minus start and counts', () => {
    // by hand: 95 s + 45 s = 140 s
    const sessions = [visit('v1', '08:00', 95), visit('u1', '12:00', 45, { type: 'SOMETHING_NEW' })]
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    expect(ds.sessions.find((s) => s.id === 'u1')!.metrics[M.sessionDuration]).toEqual({ v: 45, kind: 'derived', src: 'endTime-startTime' })
    expect(day(sessions).metrics[M.daySeatedTime]).toEqual({ v: 140 })
    expect(lifetime(sessions)).toEqual({ v: 140 / 3600 })
  })

  it('a photo entry never reaches the session-duration baseline or the dwell ratio as 0', () => {
    // one device visit of 100 s and one photo entry on the same day: the daily median of
    // session.duration is 100 (the median of {100}), not 50 (the median of {0, 100})
    const sessions = [visit('v1', '08:00', 100), entry('p1', '12:00', 'APP_IMAGE')]
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    const k = ds.days.findIndex((d) => d.day === '2026-12-01')
    expect(ds.baselines[M.sessionDuration]![k]!.value).toBe(100)
    const photo = ds.sessions.find((s) => s.id === 'p1')!
    expect(photo.durationS).toBeNull()
    expect(photo.metrics[M.sessionDuration]).toEqual({ v: null, reason: NOT_TIMED_BY_DEVICE_REASON })
    expect(photo.metrics[M.dwellRatio]).toEqual({ v: null, reason: NOT_TIMED_BY_DEVICE_REASON })
  })

  it('day totals inside an observed gap are unchanged', () => {
    // 2026-12-01 (visit), 12-02 and 12-03 empty (an observed gap), 12-04 (photo + visit)
    const sessions = [
      visit('v1', '08:00', 60),
      rawSession({ id: 'v2', startTime: '2026-12-04T08:00:00Z', endTime: '2026-12-04T08:01:30Z' }),
      rawSession({ id: 'p1', type: 'APP_IMAGE', startTime: '2026-12-04T09:00:00Z', endTime: '2026-12-04T09:00:00Z', hasStool: true }),
    ]
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    const byDay = new Map(ds.days.map((d) => [d.day, d]))
    expect(byDay.get('2026-12-02')!.metrics[M.daySeatedTime]).toEqual({ v: null, reason: OBSERVED_GAP })
    expect(byDay.get('2026-12-03')!.metrics[M.daySeatedTime]).toEqual({ v: null, reason: OBSERVED_GAP })
    expect(byDay.get('2026-12-04')!.metrics[M.daySeatedTime]).toEqual({
      v: 90,
      src: '1 of 2 records are visits with a duration; 1 photo or manual entry is left out',
    })
  })
})
