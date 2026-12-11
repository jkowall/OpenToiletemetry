import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { derive } from '../../../src/derive/index.ts'
import {
  realAppImage, realCombined, realNeither, realPeeOnly, realStoolOnly, realUnknownType,
} from '../../../src/derive/real-shape.ts'
import { UTC_SETTINGS } from '../../../src/derive/testing.ts'
import { NO_FLOW_WITH_STOOL } from '../../lib/coverage.ts'
import {
  latestReadouts, NO_STOOL_OBSERVATION, observation, sessionDuration, sessionSourceLabel, sessionStamp, sessionType,
  stoolLengthLabel, stoolObservation, userEntries, voidFlowNote,
} from './records.ts'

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

  it('a derived photo entry reads "duration not measured" with the not-timed reason, never 0 s', () => {
    const derived = derive([realAppImage()], UTC_SETTINGS, { generatedAt: '2026-12-09T00:00:00Z', demo: true })
    const session = validateDataset(JSON.parse(JSON.stringify(derived))).sessions[0]!
    expect(session.durationS).toBeNull()
    expect(sessionDuration(session)).toEqual({
      seconds: null,
      text: 'duration not measured',
      kind: null,
      reason: 'not timed by the device (photo or manual entry)',
    })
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

/** Real-shape sessions (synthetic values, real API shape) through derive and the UI validator. */
function realDataset() {
  const at = (h: number) => Date.parse(`2026-12-01T${String(h).padStart(2, '0')}:00:00Z`)
  const derived = derive([
    realPeeOnly({ id: 'pee', startMs: at(7) }),
    realPeeOnly({ id: 'pee-avg-only', startMs: at(8), avgOnly: true }),
    realCombined({ id: 'combined', startMs: at(9), evacuations: 3 }),
    realStoolOnly({ id: 'stool', startMs: at(10) }),
    realNeither({ id: 'neither', startMs: at(11) }),
    realAppImage({ id: 'photo', startMs: at(12) }),
    realUnknownType({ id: 'unknown', startMs: at(13) }),
  ], UTC_SETTINGS, { generatedAt: '2026-12-09T12:00:00Z', demo: true })
  const ds = validateDataset(JSON.parse(JSON.stringify(derived)))
  return (id: string) => ds.sessions.find(s => s.id === id)!
}

describe('real-shape sessions in the session views (H1, H3, H6, H8)', () => {
  const byId = realDataset()
  const urineIds = [M.urineVolume, M.urineFlowAvg, M.urineFlowMax, M.urineExitVelocityPeak, M.urineExitVelocityMean]

  it('H1: a pee-only visit with a zero active-time.poo row has no stool observation', () => {
    const s = byId('pee')
    expect(stoolObservation(s)).toBeNull()
    expect(sessionType(s)).toBe('Urination')
    expect(latestReadouts(s).map(r => r.id)).toEqual([M.urineVolume, M.urineFlowMax, M.urineExitVelocityPeak])
    expect(voidFlowNote(s, s.voids[0]!)).toBe('Flow measurements are usable for this void.')
  })

  it('H1: a visit with neither activity shows no stool observation and no readouts', () => {
    const s = byId('neither')
    expect(s.voids).toHaveLength(0)
    expect(stoolObservation(s)).toBeNull()
    expect(latestReadouts(s)).toEqual([])
    expect(sessionType(s)).toBe('Session')
  })

  it('H1: a StoolRecord that holds only timing is not shown as a stool observation', () => {
    const [timingOnly] = validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{
      id: 'timing-only', type: 'THRONE_DEVICE', hasStool: false, stool: { activeS: 30, wrapUpS: 12, tpWads: 2 },
    }] }).sessions
    expect(stoolObservation(timingOnly!)).toBeNull()
    expect(latestReadouts(timingOnly!)).toEqual([])
    expect(NO_STOOL_OBSERVATION).toBe('No stool observation recorded in this session.')
    // RecordDetail gates its Stool record panel on the same helper and shows the note otherwise.
    const detail = readFileSync(new URL('./RecordDetail.svelte', import.meta.url), 'utf8')
    expect(detail).toContain('stoolObservation(session)')
    expect(detail).toContain('{NO_STOOL_OBSERVATION}')
    expect(detail).not.toMatch(/\{#if session\.stool\}/)
  })

  it('H8: a stool-only visit leads with the Bristol readout', () => {
    const s = byId('stool')
    expect(s.voids).toHaveLength(0)
    expect(latestReadouts(s)[0]?.id).toBe(M.stoolBristol)
    expect(sessionType(s)).toBe('Bowel movement')
  })

  it('H8: a combined visit shows the stool readouts, not three unavailable urine values', () => {
    const s = byId('combined')
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.volumeMl).toBeNull()
    const readouts = latestReadouts(s)
    expect(readouts[0]?.id).toBe(M.stoolBristol)
    expect(readouts.some(r => urineIds.includes(r.id as never))).toBe(false)
    // the osmolality estimate the combined visit does carry is shown
    expect(readouts.find(r => r.id === M.urineOsmolality)?.value?.v).toBe(610)
    expect(sessionType(s)).toBe('Combined session')
  })

  it('shows the user own entries on a visit that is not a stool session', () => {
    const pee = byId('pee')
    const s = {
      ...pee,
      stool: { ...(pee.stool ?? {}), bristol: null, volume: null, diameter: null, buoyancy: null, userFeatures: ['synthetic feature'], userSymptoms: ['synthetic note', ' '] } as NonNullable<typeof pee.stool>,
    }
    expect(stoolObservation(s)).toBeNull()
    expect(userEntries(s)).toEqual(['synthetic feature', 'synthetic note'])
    expect(userEntries({ stool: null })).toEqual([])
  })

  it('H8: a combined void says the device does not report flow or volume, instead of looking broken', () => {
    const s = byId('combined')
    expect(voidFlowNote(s, s.voids[0]!)).toBe(NO_FLOW_WITH_STOOL)
    expect(NO_FLOW_WITH_STOOL).toBe('The device does not report flow or volume for urination in sessions with stool.')
    // a pee-only void without flow keeps the plain wording: the cause is not the stool there
    const noFlow = { ...byId('pee').voids[0]!, flowAvailable: false, avgFlowAvailable: false, qAvgMlS: null, qMaxMlS: null }
    expect(voidFlowNote(byId('pee'), noFlow)).toBe('The record has no usable pair of average and peak flow measurements.')
  })

  it('H8: a void in a stool session says the same without the hasUrination flag, as the overview and flow lab count it', () => {
    // a void can exist without hasUrination (a positive active-time.pee, a colour or an
    // osmolality row); isStoolSession alone decides, as in stoolFreeFlowCoverage and flowStudy
    const s = { ...byId('combined'), hasUrination: false }
    expect(voidFlowNote(s, s.voids[0]!)).toBe(NO_FLOW_WITH_STOOL)
  })

  it('H8: a supplied but rejected reading in a stool session is not called a device omission', () => {
    const s = byId('combined')
    const v = s.voids[0]!
    const rejected = { ...v, metrics: { ...v.metrics, [M.urineVolume]: { v: null, reason: 'urine.volume value is negative' } } }
    expect(voidFlowNote(s, rejected)).toBe('The record has no usable pair of average and peak flow measurements.')
    // absent rows (derive's "not present" reasons) keep the device-omission note
    expect(voidFlowNote(s, v)).toBe(NO_FLOW_WITH_STOOL)
  })

  it('H3: an average without a peak is shown as Average flow, measured', () => {
    const s = byId('pee-avg-only')
    const v = s.voids[0]!
    expect(v.flowAvailable).toBe(false)
    expect(v.avgFlowAvailable).toBe(true)
    const readouts = latestReadouts(s)
    expect(readouts.map(r => r.id)).toEqual([M.urineVolume, M.urineFlowAvg, M.urineExitVelocityMean])
    expect(readouts[1]).toMatchObject({ label: 'Average flow', kind: 'measured', value: { v: 14 } })
    expect(voidFlowNote(s, v)).toBe('Peak flow was not reported; average flow is usable.')
    // a peak the device sent but derive rejected is unusable, not unreported
    const rejected = { ...v, metrics: { ...v.metrics, [M.urineFlowMax]: { v: null, reason: 'urine.flow.max value is negative' } } }
    expect(voidFlowNote(s, rejected)).toBe('Peak flow is not usable; average flow is usable.')
  })

  it('H6: photo and unrecognised records name their source without echoing the raw type', () => {
    expect(sessionType(byId('photo'))).toBe('Bowel movement (photo entry)')
    const unknown = sessionType(byId('unknown'))
    expect(unknown).toMatch(/\(unrecognised record type\)$/)
    expect(unknown).not.toContain('SOMETHING_NEW')
    expect(sessionSourceLabel('THRONE_DEVICE')).toBeNull()
    expect(sessionSourceLabel('throne_device')).toBeNull()
    expect(sessionSourceLabel('app_image')).toBe('photo entry')
    expect(sessionSourceLabel('MANUAL')).toBe('manual entry')
    expect(sessionSourceLabel(undefined)).toBe('unrecognised record type')
  })
})

describe('stool length label (C1)', () => {
  it('names a multi-evacuation length as all evacuations combined', () => {
    expect(stoolLengthLabel({ bristol: 4, evacuations: 3 })).toBe('Stool length, all evacuations combined')
    expect(stoolLengthLabel({ bristol: 4, evacuations: 1 })).toBe('Stool length')
    expect(stoolLengthLabel({ bristol: 4, evacuations: null })).toBe('Stool length')
    expect(stoolLengthLabel({ bristol: 4 })).toBe('Stool length')
    expect(stoolLengthLabel({ bristol: 1, evacuations: 3 })).toBe('Stool length, all pieces combined')
  })

  it('uses the label in the latest readouts', () => {
    const s = realDataset()('combined')
    expect(latestReadouts(s).find(r => r.id === M.stoolLength)?.label).toBe('Stool length, all evacuations combined')
  })
})
