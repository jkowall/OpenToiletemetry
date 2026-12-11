/**
 * Synthetic probe input for the tests. Every id, value and sentence here is made up.
 * The PLANTED strings are distinctive on purpose: the privacy tests assert that none
 * of them can be found anywhere in a report.
 */
import type { RawIndex } from '../contracts/settings.ts'
import type { ThroneMetric, ThroneSession } from '../contracts/throne.ts'

export const PLANTED = {
  userId: 'user_5e1d77aa_synthetic',
  idA: 'sess_alpha_7f3a9c21',
  idB: 'sess_bravo_02c4e6d8',
  idC: 'sess_charlie_91b7a3f5',
  idD: 'sess_delta_6d0e2b4c',
  idE: 'sess_echo_c8a1f97e',
  volume: '287.53',
  symptom: 'bloating after dinner',
  insight: 'Your hydration looks steady compared with last week.',
  insightTitle: 'Nicely hydrated this morning',
  startA: '2026-11-03T07:15:22Z',
  firmware: '9.9.9-synthetic',
} as const

function m(series: string, value: string, timestamp: string): ThroneMetric {
  return { series, value, timestamp }
}

/** Device session, urination only, with flow. Ratio (V / Qavg) / active is about 0.99. */
const sessionA: ThroneSession = {
  id: PLANTED.idA,
  userId: PLANTED.userId,
  startTime: PLANTED.startA,
  endTime: '2026-11-03T07:16:40Z',
  created: '2026-11-03T07:17:00Z',
  updated: '2026-11-03T07:17:00Z',
  status: 'COMPLETED',
  type: 'THRONE_DEVICE',
  hasStool: false,
  hasUrination: true,
  tags: ['morning'],
  scores: { hydrationScore: 71 },
  insights: { title: PLANTED.insightTitle, hydration: PLANTED.insight },
  metrics: [
    m('urine.volume', PLANTED.volume, '2026-11-03T07:15:50Z'),
    m('urine.flow.avg', '14.21', '2026-11-03T07:15:50Z'),
    m('urine.flow.max', '23.47', '2026-11-03T07:15:50Z'),
    m('active-time.pee', '20500000', '2026-11-03T07:15:50Z'),
    m('urine.osmolality.max-estimate', '713.9', '2026-11-03T07:15:50Z'),
    m('urine.color.avg', '#E8D87A', '2026-11-03T07:15:50Z'),
    m('hydration', '71', '2026-11-03T07:16:40Z'),
  ],
}

/**
 * Device session with stool and urination: repeated series, no flow, an empty value, a
 * colour without '#', free-text and JSON user input, an unknown series and an unknown
 * top-level key. Updated well over an hour after it was created.
 */
const sessionB = {
  id: PLANTED.idB,
  userId: PLANTED.userId,
  startTime: '2026-11-04T06:02:11Z',
  endTime: '2026-11-04T06:09:03Z',
  created: '2026-11-04T06:10:00Z',
  updated: '2026-11-04T09:45:30Z',
  status: 'COMPLETED',
  type: 'THRONE_DEVICE',
  hasStool: true,
  hasUrination: true,
  tags: ['morning', 'coffee'],
  firmwareVersion: PLANTED.firmware,
  scores: { bristolStoolScale: 5, gutHealthScore: 77, bathroomHabitsScore: 3 },
  bathroomHabits: {
    numberOfEvacuations: '2',
    timeToFirstEvacuationS: 45.5,
    totalSessionTimeS: 412,
    totalTpWads: '3',
    wrapUpTimeS: null,
    score: 3,
  },
  insights: { title: 'A steady visit', gut_health: 'Gut score is close to your usual range today.' },
  metrics: [
    m('urine.volume', '151.07', '2026-11-04T06:02:40Z'),
    m('urine.volume', '96.42', '2026-11-04T06:07:10Z'),
    m('urine.osmolality.max-estimate', '', '2026-11-04T06:02:40Z'),
    m('urine.color.avg', 'e8d87a', '2026-11-04T06:02:40Z'),
    m('poo.volume', 'medium', '2026-11-04T06:03:30Z'),
    m('poo.volume', 'small', '2026-11-04T06:05:45Z'),
    m('poo.buoyancy', 'Sinking', '2026-11-04T06:03:30Z'),
    m('poo.diameter', 'medium', '2026-11-04T06:03:30Z'),
    m('poo.time-to-first-evacuation', '45.5', '2026-11-04T06:02:11Z'),
    m('bss', '4', '2026-11-04T06:03:30Z'),
    m('user-input.bss', '5', '2026-11-04T06:09:03Z'),
    m('user-input.symptoms', PLANTED.symptom, '2026-11-04T06:09:03Z'),
    m('user-input.stool-features', '["mucus-like","undigested"]', '2026-11-04T06:09:03Z'),
    m('active-time.poo', '135250000', '2026-11-04T06:03:30Z'),
    m('bathroom-habits.total-number-evacuations', '2', '2026-11-04T06:09:03Z'),
    m('bathroom-habits.time-to-first-evacuation-s', '45.5', '2026-11-04T06:09:03Z'),
    m('bathroom-habits.total-session-time-s', '410', '2026-11-04T06:09:03Z'),
    m('bathroom-habits.score', '3', '2026-11-04T06:09:03Z'),
    m('gut-health.score', '77', '2026-11-04T06:09:03Z'),
    m('device.calibration', '{"gain":1.5,"ok":true}', '2026-11-04T06:02:11Z'),
  ],
} as ThroneSession

/** Manual entry a month later: stool only, user input only, every row at the start time. */
const sessionC: ThroneSession = {
  id: PLANTED.idC,
  userId: PLANTED.userId,
  startTime: '2026-12-10T21:30:00Z',
  endTime: '2026-12-10T21:30:00Z',
  created: '2026-12-10T21:31:00Z',
  updated: '2026-12-10T21:31:00Z',
  status: 'COMPLETED',
  type: 'MANUAL',
  hasStool: true,
  hasUrination: false,
  scores: { bristolStoolScale: 3 },
  metrics: [
    m('user-input.bss', '3', '2026-12-10T21:30:00Z'),
    m('user-input.poo-size', 'large', '2026-12-10T21:30:00Z'),
  ],
}

/** Image session with average flow above peak flow, and a ratio of about 1.27. */
const sessionD = {
  id: PLANTED.idD,
  userId: PLANTED.userId,
  startTime: '2026-12-11T12:00:00.250Z',
  endTime: '2026-12-11T12:00:45.750Z',
  created: '2026-12-11T12:01:00Z',
  status: 'PROCESSING',
  type: 'APP_IMAGE',
  hasStool: false,
  hasUrination: true,
  tags: [],
  metrics: [
    m('urine.volume', '310.4', '2026-12-11T12:00:00.250Z'),
    m('urine.flow.avg', '30.5', '2026-12-11T12:00:00.250Z'),
    m('urine.flow.max', '22.25', '2026-12-11T12:00:00.250Z'),
    m('active-time.pee', '8000000', '2026-12-11T12:00:00.250Z'),
  ],
} as unknown as ThroneSession

/** Almost nothing is present or well typed. */
const sessionE = {
  id: PLANTED.idE,
  type: 42,
  hasStool: 'yes',
  metrics: 'unavailable',
  scores: null,
  tags: 'morning',
} as unknown as ThroneSession

export function syntheticSessions(): ThroneSession[] {
  return structuredClone([sessionA, sessionB, sessionC, sessionD, sessionE])
}

function summaryOf(session: ThroneSession, updated: string | undefined): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    id: session.id,
    userId: session.userId,
    startTime: session.startTime,
    endTime: session.endTime,
    created: session.created,
    status: session.status,
    type: session.type,
    hasStool: session.hasStool,
    hasUrination: session.hasUrination,
  }
  if (updated !== undefined) summary['updated'] = updated
  return summary
}

export function syntheticIndex(): RawIndex {
  const hash = (digit: string): string => digit.repeat(64)
  return {
    schemaVersion: 1,
    userId: PLANTED.userId,
    syncedAt: '2026-12-12T08:00:00Z',
    sessions: {
      [PLANTED.idA]: {
        summary: summaryOf(sessionA, sessionA.updated),
        versions: [{ hash: hash('a'), updated: sessionA.updated, fetchedAt: '2026-12-12T07:59:01Z' }],
      },
      [PLANTED.idB]: {
        // The list summary was seen before the body changed.
        summary: summaryOf(sessionB, '2026-11-04T06:10:00Z'),
        versions: [
          { hash: hash('b'), updated: '2026-11-04T06:10:00Z', fetchedAt: '2026-11-04T08:00:00Z' },
          { hash: hash('c'), updated: sessionB.updated, fetchedAt: '2026-12-12T07:59:02Z' },
        ],
      },
      [PLANTED.idC]: {
        summary: summaryOf(sessionC, undefined),
        versions: [{ hash: hash('d'), updated: sessionC.updated, fetchedAt: '2026-12-12T07:59:03Z' }],
      },
      [PLANTED.idD]: {
        // Same instant as the stored version, written with a different precision.
        summary: summaryOf(sessionD, '2026-12-11T12:01:00.000Z'),
        versions: [{ hash: hash('e'), updated: '2026-12-11T12:01:00Z', fetchedAt: '2026-12-12T07:59:04Z' }],
        missingSince: '2026-12-12T08:00:00Z',
      },
    },
  }
}

/**
 * The synthetic sessions repeated `times` times, each copy with its own made-up ids, so
 * a test can reach the minimum counts the report needs before it names a value or
 * prints a quartile (see kanon.ts).
 */
export function replicatedSessions(times: number): ThroneSession[] {
  const out: ThroneSession[] = []
  for (let copy = 0; copy < times; copy += 1) {
    for (const session of syntheticSessions()) {
      const clone = session as unknown as Record<string, unknown>
      if (typeof clone['id'] === 'string') clone['id'] = `${clone['id']}_copy${copy}`
      out.push(session)
    }
  }
  return out
}

/** The synthetic index with its entries repeated `times` times under the ids of replicatedSessions. */
export function replicatedIndex(times: number): RawIndex {
  const base = syntheticIndex()
  const sessions: RawIndex['sessions'] = {}
  for (let copy = 0; copy < times; copy += 1) {
    for (const [id, entry] of Object.entries(base.sessions)) {
      const clone = structuredClone(entry)
      const summary = clone.summary as Record<string, unknown> | undefined
      if (summary !== undefined && typeof summary['id'] === 'string') summary['id'] = `${summary['id']}_copy${copy}`
      sessions[`${id}_copy${copy}`] = clone
    }
  }
  return { ...base, sessions }
}
