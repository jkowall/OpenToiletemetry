import type { DerivedDataset, DerivedSession, MetricDef, MetricValue, StoolRecord } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { effectiveKind, localClock, parseDay } from '#source/ui-core/lib/format.ts'
import { bristolCalendar, registryIndex, stoolSessions, TIMING_PHASES, type TimingPhase } from '#source/ui-core/lib/shape.ts'
import { observation } from '../session/records.ts'
import { readableReason } from '../../lib/reason.ts'

const emptyStool: StoolRecord = {
  bristol: null, bristolSource: null, buoyancy: null, diameter: null, volume: null, activeS: null,
  evacuations: null, timeToFirstS: null, activeEvacuationS: null, wrapUpS: null, tpWads: null, userFeatures: [], userSymptoms: [],
}
const categories = [1, 2, 3, 4, 5, 6, 7]
const phases: Record<TimingPhase, { id: string; field: keyof StoolRecord }> = {
  'Time to first': { id: M.stoolTimeToFirst, field: 'timeToFirstS' },
  'Active evacuation': { id: M.stoolActiveEvacuationTime, field: 'activeEvacuationS' },
  'Wrap-up': { id: M.stoolWrapUpTime, field: 'wrapUpS' },
}
const classFields = [
  { id: M.stoolDiameterClass, field: 'diameter', label: 'Diameter' },
  { id: M.stoolVolumeClass, field: 'volume', label: 'Volume' },
  { id: M.stoolBuoyancy, field: 'buoyancy', label: 'Buoyancy' },
] as const

/** An explicit guard or modeled override takes precedence over the summary field. */
function recorded(s: DerivedSession, defs: Map<string, MetricDef>, id: string, field: keyof StoolRecord): MetricValue {
  const mv = observation(s.metrics[id], s.stool?.[field])
  const kind = effectiveKind(defs.get(id) ?? { kind: 'measured' }, mv)
  if (kind === 'modeled') return { v: null, reason: 'No observed value for this field.' }
  if (mv.v === null) return mv
  return { ...mv, kind }
}

function reading(s: DerivedSession, defs: Map<string, MetricDef>, id: string, field: keyof StoolRecord, valid: (n: number) => boolean): MetricValue {
  const mv = recorded(s, defs, id, field)
  return mv.v === null || (typeof mv.v === 'number' && valid(mv.v)) ? mv : { v: null, reason: 'Outside the recorded scale.' }
}

/** Narrow the legacy chart inputs to observed values before using the chart shapers. */
export function ledgerData(ds: DerivedDataset) {
  const defs = registryIndex(ds.registry)
  const sessions = stoolSessions(ds)
  const records = sessions.map(session => {
    const type = reading(session, defs, M.stoolBristol, 'bristol', n => categories.includes(n))
    const paper = reading(session, defs, M.stoolTpWads, 'tpWads', n => Number.isInteger(n) && n >= 0)
    const timings = TIMING_PHASES.map(phase => {
      const { id, field } = phases[phase]
      return { phase, mv: reading(session, defs, id, field, n => n >= 0) }
    })
    const clock = typeof session.start === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/i.test(session.start)
      ? localClock(session.start, ds.settings.timezone) : null
    return { session, type, paper, timings, clock }
  })
  const byDay = new Map<string, typeof records>()
  const shaped = records.map(record => {
    const { session, type, paper, timings } = record
    const list = byDay.get(session.localDay) ?? []
    list.push(record)
    byDay.set(session.localDay, list)
    const st = session.stool ?? emptyStool
    const seconds = (i: number) => typeof timings[i]?.mv.v === 'number' ? Number(timings[i]?.mv.v) : null
    return { ...session, localHour: record.clock?.hour ?? session.localHour, hasStool: true, stool: { ...st, bristol: typeof type.v === 'number' ? type.v : null,
      tpWads: typeof paper.v === 'number' ? paper.v : null, timeToFirstS: seconds(0), activeEvacuationS: seconds(1), wrapUpS: seconds(2) } }
  })
  const validDays = ds.days.filter(d => parseDay(d.day))
  const windows = { ...ds, sessions: shaped, days: validDays }
  const days = new Map(validDays.map(d => [d.day, d]))
  const calendar = bristolCalendar(windows).map(c => {
    const entry = days.get(c.day)!
    const list = byDay.get(c.day) ?? []
    const last = list.findLast(r => r.type.v !== null)
    const total = entry.metrics[M.dayStoolCount]
    const nonObserved = effectiveKind(defs.get(M.dayStoolCount), total) === 'modeled'
    const count = entry.inGap || nonObserved || total?.v === null ? null : typeof total?.v === 'number' ? total.v : list.length
    const countReason = total?.reason ?? (entry.inGap ? 'No sessions recorded (observed gap)' : 'No observed day total.')
    const reason = entry.inGap ? entry.metrics[M.dayStoolCount]?.reason ?? 'No sessions recorded (observed gap)' :
      list.at(-1)?.type.reason ?? 'No Bristol type recorded on this day.'
    return { ...c, count, countReason, inGap: entry.inGap, bristol: entry.inGap ? null : c.bristol, kind: last?.type.kind, reason }
  })
  const weekCells = new Map<number, typeof calendar>()
  for (const cell of calendar) {
    const cells = weekCells.get(cell.week) ?? []
    cells.push(cell)
    weekCells.set(cell.week, cells)
  }
  const weeks = [...weekCells.keys()]
  const distribution = [...weekCells].flatMap(([week, cells]) => {
    const types = cells.flatMap(c => c.inGap ? [] : (byDay.get(c.day) ?? []).map(r => r.type.v)).filter(v => typeof v === 'number')
    return categories.map(category => ({ week, first: cells[0]!.day, last: cells.at(-1)!.day, category,
      count: types.length ? types.filter(v => v === category).length : null }))
  })
  // Preserve per-reading provenance when the same numeric pair occurs along different production paths.
  const wadCounts = new Map<string, { bristol: number; wads: number; count: number; typeKinds: Set<string>; paperKinds: Set<string> }>()
  for (const { type, paper } of records) {
    if (typeof type.v !== 'number' || typeof paper.v !== 'number') continue
    const key = type.v + '/' + paper.v
    const bucket = wadCounts.get(key) ?? { bristol: type.v, wads: paper.v, count: 0, typeKinds: new Set(), paperKinds: new Set() }
    bucket.typeKinds.add(type.kind!)
    bucket.paperKinds.add(paper.kind!)
    bucket.count++
    wadCounts.set(key, bucket)
  }
  const papers = [...wadCounts.values()].map(({ typeKinds, paperKinds, ...point }) => ({
    ...point, typeKind: [...typeKinds].join(' and '), paperKind: [...paperKinds].join(' and '),
  }))
  const classes = classFields.flatMap(({ id, field, label }) => {
    const counts = new Map<string, number>()
    for (const s of sessions) {
      const mv = recorded(s, defs, id, field)
      const category = typeof mv.v === 'string' && mv.v.trim() ? mv.v : readableReason(mv.reason ?? null) ?? 'Class unavailable'
      counts.set(category, (counts.get(category) ?? 0) + 1)
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([category, n]) => [label, category, n])
  })
  return { records, windows, calendar, weeks, distribution, papers, classes }
}
export type Ledger = ReturnType<typeof ledgerData>
