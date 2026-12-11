import { describe, expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { latestReadouts, observation, sessionDuration, sessionStamp } from './records.ts'

describe('session readouts', () => {
  it('preserves a reason and the explicit null even when an older record contains a raw value', () => {
    const unavailable = { v: null, reason: 'Device value outside the documented range' }
    expect(observation(unavailable, 14)).toEqual(unavailable)
    expect(observation(undefined, -2)).toMatchObject({ v: null })
    expect(observation(undefined, 0)).toEqual({ v: 0, kind: 'measured' })
  })

  it('shows the unknown duration and preserves the engine explanation separately', () => {
    const reason = 'The session end was not recorded.'
    const session = validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{
      id: 'missing-duration', metrics: { [M.sessionDuration]: { v: null, reason } },
    }] }).sessions[0]!
    expect(sessionDuration(session)).toEqual({ seconds: null, text: 'duration not measured', kind: null, reason })
  })

  it('shows one specific void with its reported modeled range', () => {
    const s = validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{
      id: 'synthetic', voids: [
        { volumeMl: 44, metrics: { [M.urineExitVelocityPeak]: { v: 1, lo: .5, hi: 2 } } },
        { volumeMl: 90 },
      ],
    }] }).sessions[0]!
    const readouts = latestReadouts(s)
    expect(readouts[0]?.value?.v).toBe(44)
    expect(readouts[2]).toMatchObject({ kind: 'modeled', value: { v: 1, lo: .5, hi: 2 } })
  })

  it('does not display the validator midnight default for records without a start time', () => {
    const [undated, dated, noClock] = validateDataset({ schemaVersion: 1, registry: [], days: [],
      sessions: [{ id: 'undated' }, { id: 'dated', localDay: '2026-01-20' }, { id: 'no-clock', start: '2026-01-20' }],
    }).sessions
    expect(sessionStamp(undated!, 'UTC')).toBe('Recording time unavailable')
    expect(sessionStamp(dated!, 'UTC')).toBe('Tue 20 Jan')
    expect(sessionStamp(noClock!, 'America/New_York')).toBe('Tue 20 Jan')
  })

  it('retains a withheld Bristol type on the summary', () => {
    const s = validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{
      id: 'synthetic', stool: { bristol: 8 }, metrics: { [M.stoolBristol]: { v: null, reason: 'Outside source range' } },
    }] }).sessions[0]!
    expect(latestReadouts(s)[0]?.value?.v).toBeNull()
  })
})
