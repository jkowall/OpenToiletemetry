import * as Plot from '@observablehq/plot'
import { sessionCell } from '../../lib/table.ts'
import { fmtHour } from '#source/ui-core/lib/format.ts'
import { baseOptions, X_LABEL_BELOW } from '#source/ui-core/lib/plots.ts'
import { sessionHref } from '#source/ui-core/lib/route.ts'
import { stoolHourCounts, stoolTimingSegments, TIMING_PHASES, type TimingSegment } from '#source/ui-core/lib/shape.ts'
import { median } from '#source/ui-core/lib/stats.ts'
import type { Palette } from '#source/ui-core/lib/theme.ts'
import type { Ledger } from './ledger.ts'
import { bristolAxis } from '../../lib/bristol-axis.ts'

type Frame = { width: number; palette: Palette }
type Bucket = Ledger['distribution'][number]
type Day = Ledger['calendar'][number]
type Paper = Ledger['papers'][number]

export function bristolWindow(ledger: Ledger, index: number) {
  const windows = Array.from({ length: Math.ceil(ledger.weeks.length / 8) }, (_, i) => {
    const stop = ledger.weeks.length - i * 8
    return ledger.weeks.slice(Math.max(0, stop - 8), stop)
  })
  const weeks = windows[index] ?? []
  const cells = ledger.calendar.filter(c => weeks.includes(c.week))
  const buckets = ledger.distribution.filter(c => weeks.includes(c.week))
  const weekLabels = new Map(ledger.distribution.map(d => [d.week, d.first]))
  const weekEnds = new Map(ledger.distribution.map(d => [d.week, d.last]))
  return {
    weeks, cells, buckets, weekLabels,
    labels: windows.map(w => weekLabels.get(w[0]!) + ' to ' + weekEnds.get(w.at(-1)!)),
    countsTable: buckets.map(c => [c.first, c.last, c.category, c.count ?? 'No classified stool recorded']),
    calendarTable: cells.map(c => [c.day, c.bristol === null ? c.reason : c.bristol + ' (' + c.kind + ')', c.count ?? c.countReason]),
  }
}

const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const countTip = (d: Bucket) => d.first + ' to ' + d.last + '\nType ' + d.category +
  '\n' + (d.count === null ? 'No classified stool recorded' : d.count + ' recorded sessions (derived)')
const dayTip = (d: Day) => d.day + '\n' + (d.bristol === null ? d.reason : 'Last classified type ' + d.bristol + ' (' + d.kind + ')') +
  (d.count === null ? '\n' + d.countReason : '\n' + d.count + ' recorded stool sessions (derived)')

export function bristolPlot({ width, palette: p }: Frame, window: ReturnType<typeof bristolWindow>, distribution: boolean) {
  const { weeks, weekLabels, buckets, cells } = window
  const step = width < 420 ? 2 : 1
  const domain = distribution ? [1, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6]
  const maxCount = buckets.reduce((m, d) => Math.max(m, d.count ?? 0), 1)
  const strong = (d: Bucket) => (d.count ?? 0) / maxCount >= .65
  return Plot.plot({
    ...baseOptions(p, width), height: 236, marginTop: 8, marginBottom: 36, marginLeft: 48, marginRight: 4,
    x: { type: 'band', domain: weeks, label: null, tickSize: 0, tickPadding: 9,
      tickFormat: w => weeks.indexOf(Number(w)) % step === 0 ? weekLabels.get(Number(w))?.slice(5) ?? '' : '' },
    y: { type: 'band', domain, label: null, tickSize: 0, tickFormat: v => distribution ? 'Type ' + v : weekday[Number(v)] ?? '' },
    color: { type: 'identity' },
    marks: distribution ? [
      Plot.cell(buckets, { x: 'week', y: 'category', fill: p.gap, rx: 2, title: countTip }),
      Plot.cell(buckets.filter(d => d.count), { x: 'week', y: 'category', fill: (d: Bucket) => strong(d) ? p.urine : p.seq[0], rx: 2, title: countTip }),
      Plot.text(buckets, { x: 'week', y: 'category', text: (d: Bucket) => d.count === null ? '×' : String(d.count),
        fill: (d: Bucket) => strong(d) ? p.surface : p.ink, title: countTip }),
    ] : [
      Plot.cell(cells, { x: 'week', y: 'weekday', fill: p.gap, rx: 2, title: dayTip }),
      Plot.cell(cells.filter(d => d.bristol !== null), { x: 'week', y: 'weekday', fill: p.urine, fillOpacity: .18, rx: 2, title: dayTip }),
      Plot.text(cells, { x: 'week', y: 'weekday', text: (d: Day) => d.bristol === null ? '×' : String(d.bristol),
        fill: p.ink, title: dayTip }),
    ],
  })
}

export function timingSeries(ledger: Ledger) {
  const timed = stoolTimingSegments(ledger.windows, 30)
  const records = new Map(ledger.records.map(r => [r.session.id, r]))
  const withClock = new Set(ledger.records.filter(r => r.clock).map(r => r.session.id))
  const captured = new Map(timed.map(s => [s.sessionId, withClock.has(s.sessionId) ? s.label :
    (records.get(s.sessionId)?.session.localDay || 'Date unavailable') + ' · time unavailable']))
  const ids = [...captured.keys()].reverse()
  const phaseRows = ids.flatMap(id => (records.get(id)?.timings ?? []).map(({ phase, mv }) =>
    [captured.get(id)!, phase, mv.v === null ? mv.reason ?? 'Time unavailable' : mv.v + ' s (' + mv.kind + ')', sessionCell(id)]))
  const completeMedian = median(ids.map(id => {
    const parts = records.get(id)?.timings.map(t => t.mv.v)
    return parts?.every(v => typeof v === 'number') ? parts.reduce((sum, v) => sum + v, 0) : null
  }))
  const hours = stoolHourCounts({ ...ledger.windows, sessions: ledger.windows.sessions.filter(s => withClock.has(s.id)) })
  const peak = hours.reduce((a, b) => b.count > a.count ? b : a)
  const papers = ledger.papers
  return {
    timed, ids, records, withClock, captured, phaseRows, completeMedian, hours, peak, papers,
    hourRows: hours.map(h => [fmtHour(h.hour), h.count]),
    paperRows: papers.map(p => [p.bristol + ' (' + p.typeKind + ')', p.wads + ' (' + p.paperKind + ')', p.count]),
    phaseHeight: ids.length * 18 + 82,
  }
}

type Timing = ReturnType<typeof timingSeries>

export function hourPlot({ width, palette: p }: Frame, hours: Timing['hours']) {
  return Plot.plot({
    ...baseOptions(p, width, { xLabel: true }), height: 205, marginLeft: 38, marginRight: 12,
    x: { type: 'band', domain: hours.map(h => h.hour), tickFormat: h => Number(h) % 6 === 0 ? fmtHour(Number(h)) : '',
      label: 'Local start hour', ...X_LABEL_BELOW },
    y: { label: 'Recorded sessions', grid: true, ticks: 4 },
    marks: [Plot.barY(hours, { x: 'hour', y: 'count', fill: p.urine, rx: 2,
      title: (h: Timing['peak']) => fmtHour(h.hour) + ' to ' + fmtHour(h.hour + 1) + '\n' + h.count + ' recorded sessions (derived)' }),
      Plot.ruleY([0], { stroke: p.grid })],
  })
}

export function paperPlot({ width, palette: p }: Frame, papers: Paper[]) {
  return Plot.plot({
    ...baseOptions(p, width, { xLabel: true }), height: 205, marginLeft: 38, marginRight: 16,
    x: { ...bristolAxis([.5, 7.5], 'Recorded Bristol type'), ...X_LABEL_BELOW },
    y: { label: 'Reported paper uses', grid: true, inset: 12, zero: true, ticks: 4, tickFormat: d => Number.isInteger(d) ? String(d) : '' },
    r: { range: [3, 12] },
    marks: [Plot.dot(papers, { x: 'bristol', y: 'wads', r: 'count', fill: p.urine, fillOpacity: .6, stroke: p.urine,
      title: (d: Paper) => 'Recorded type ' + d.bristol + ' (' + d.typeKind + ') · ' + d.wads + ' paper uses (' + d.paperKind + ')\n' + d.count + ' sessions (derived)' })],
  })
}

export function phasePlot({ width, palette: p }: Frame, series: Timing) {
  const { timed, ids, captured, withClock, records, phaseHeight } = series
  const shortLabel = (id: string) => {
    if (!withClock.has(id)) return 'Time unavailable'
    const label = captured.get(id) ?? ''
    return width < 430 ? label.slice(5, 10) : label.slice(5)
  }
  return Plot.plot({
    ...baseOptions(p, width, { xLabel: true }), height: phaseHeight, marginLeft: width < 430 ? 72 : 125, marginRight: 16,
    x: { label: 'Recorded phase time (s)', ...X_LABEL_BELOW, grid: true },
    y: { domain: ids, label: null, tickSize: 0, tickFormat: s => shortLabel(String(s)) },
    color: { domain: [...TIMING_PHASES], range: [p.inkSoft, p.urine, p.derived] },
    marks: [Plot.barX(timed, { x: 'seconds', y: 'sessionId', fill: 'phase', insetRight: .5, order: [...TIMING_PHASES],
      href: (s: TimingSegment) => sessionHref(s.sessionId), target: '_self',
      title: (s: TimingSegment) => captured.get(s.sessionId) + '\n' + s.phase + ' · ' + s.seconds + ' s (' +
        records.get(s.sessionId)?.timings.find(t => t.phase === s.phase)?.mv.kind + ')' })],
  })
}
