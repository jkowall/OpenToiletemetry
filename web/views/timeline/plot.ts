import * as Plot from '@observablehq/plot'
import { fmtDay, fmtHour } from '#source/ui-core/lib/format.ts'
import { addHatch, baseOptions, HATCH_ID } from '#source/ui-core/lib/plots.ts'
import { sessionHref } from '#source/ui-core/lib/route.ts'
import type { Palette } from '#source/ui-core/lib/theme.ts'
import { coverageNote, kindLabels, type TraceDay, type TraceSpan } from './trace.ts'
import { COVERAGE_GAP, COVERAGE_NOT_MET } from '../../lib/coverage.ts'

export function tracePlot(rows: TraceDay[], spans: TraceSpan[], hour: number, { width, palette: p }: { width: number; palette: Palette }) {
  const kinds = Object.keys(kindLabels)
  const visible = spans.filter(s => s.hour !== null)
  const start = hour < 0 ? 0 : hour
  const end = hour < 0 ? 24 : hour + 1
  const starts = visible.filter(s => s.hour! >= start && s.hour! < end)
  const target = { href: (s: TraceSpan) => sessionHref(s.id), target: '_self', title: 'label', ariaLabel: 'label' } as const
  const partial = rows.filter(d => d.coverage === COVERAGE_NOT_MET)
  const gaps = rows.filter(d => d.coverage === COVERAGE_GAP)
  const narrow = width < 550
  const ticks = hour < 0
    ? (narrow ? [0, 6, 12, 18, 24] : [0, 3, 6, 9, 12, 15, 18, 21, 24])
    : [start, start + .25, start + .5, start + .75, end]
  return addHatch(Plot.plot({
    ...baseOptions(p, width), ariaLabel: 'Session traces by local date and hour', marginTop: 32, marginBottom: 12, marginLeft: narrow ? 52 : 95, marginRight: hour < 0 ? 16 : 24,
    height: 44 + Math.max(4, rows.length) * 25,
    x: { domain: [start, end], ticks,
      tickFormat: (h: number) => hour < 0 ? String(h).padStart(2, '0') + 'h' : h === 24 ? '24:00' : fmtHour(h), axis: 'top', label: null, grid: true },
    y: { domain: rows.map(d => d.day), type: 'band', label: null, tickSize: 0, tickFormat: d => narrow ? String(d).match(/^\d{4}-/) ? String(d).slice(5) : 'Undated' : fmtDay(String(d)) },
    color: { domain: kinds, range: [p.urine, p.stool, p.both, p.inkSoft] },
    symbol: { domain: kinds, range: ['circle', 'square', 'diamond', 'cross'] },
    marks: [
      Plot.barX(gaps, { x1: start, x2: end, y: 'day', fill: p.gap, title: coverageNote }),
      Plot.barX(partial, { x1: start, x2: end, y: 'day', fill: `url(#${HATCH_ID})`, fillOpacity: 0.70, title: coverageNote }),
      Plot.ruleY(rows, { y: 'day', stroke: p.grid, strokeOpacity: .55 }),
      Plot.ruleY(rows.filter(r => r.epoch), { y: 'day', stroke: p.warn, strokeDasharray: '3 4', title: () => 'Records updated late' }),
      Plot.text(gaps, { x: (start + end) / 2, y: 'day', text: () => 'Observed gap', fill: p.inkSoft, stroke: p.gap, strokeWidth: 5, title: coverageNote }),
      Plot.ruleY(visible.filter(s => s.end !== null), { y: 'day', x1: (s: TraceSpan) => Math.max(start, s.hour!), x2: (s: TraceSpan) => Math.min(end, s.end!), stroke: 'kind', strokeWidth: 5, ...target }),
      Plot.dot(starts, { x: 'hour', y: 'day', r: 4.2, symbol: 'kind', fill: 'kind', stroke: p.surface, strokeWidth: 1, ...target }),
      Plot.dot(starts.filter(s => s.late), { x: 'hour', y: 'day', r: 7.2, stroke: p.warn, strokeWidth: 1.5, fill: 'none', ...target }),
    ],
  }), p)
}
