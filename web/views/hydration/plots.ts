import * as Plot from '@observablehq/plot'
import type { UpdateEpoch } from '../../../src/contracts/derived.ts'
import { fmtHour, fmtNumber, OSMOLALITY_UNIT_HEDGED } from '#source/ui-core/lib/format.ts'
import { baseOptions, X_LABEL_BELOW } from '#source/ui-core/lib/plots.ts'
import { sessionHref } from '#source/ui-core/lib/route.ts'
import type { TrendPoint } from '#source/ui-core/lib/shape.ts'
import type { Palette } from '#source/ui-core/lib/theme.ts'
import { dailyPlot } from '../trends/charts.ts'
import { cell, type Signal, type blockMedians, type colourSamples, type countSeries, type opticalReadings } from './hydration.ts'

type Frame = { width: number; palette: Palette }
type Count = ReturnType<typeof countSeries>[number]
type Sample = ReturnType<typeof colourSamples>[number]
type Reading = ReturnType<typeof opticalReadings>[number]

function dateAxis(width: number): Plot.ScaleOptions {
  return { type: 'utc', label: null, ticks: Math.max(2, Math.floor(width / 100)) }
}

export function plotSignal(frame: Frame, signal: Signal, points: TrendPoint[], epochs: UpdateEpoch[]) {
  const affected = new Map(epochs.map(e => [e.day, e.sessionsAffected]))
  const daily = points.map(p => ({
    ...p, kind: 'derived' as const, dailyMedian: signal.control !== 'Volume', windowDays: p.n,
    baselineReason: p.median !== null ? null : p.n < 7 ? 'Fewer than seven preceding days with a value.' : 'No usable baseline supplied.',
    lateUpdates: affected.get(p.day) ?? null,
  }))
  return dailyPlot(frame, daily, signal.title, signal.unit, false, { height: 245, axisLabel: signal.axis })
}

export function plotCounts({width, palette}: Frame, counts: Count[]) {
  const split = counts.filter(d => d.awake !== null)
  return Plot.plot({
    ...baseOptions(palette, width, { timeX: true }),
    ariaLabel: 'Voids by day and night', height: 210, marginLeft: 40,
    x: dateAxis(width), y: { label: 'Recorded voids', grid: true, ticks: 4, zero: true },
    marks: [
      Plot.rectY(counts.filter(d => d.total !== null), { x1: 'date', x2: 'end', y2: 'total', inset: 0.4, stroke: palette.inkSoft, fill: 'none' }),
      Plot.rectY(split, { x1: 'date', x2: 'end', y2: 'awake', fill: palette.urine, inset: 0.6 }),
      Plot.rectY(split, { x1: 'date', x2: 'end', y1: 'awake', y2: 'total', fill: palette.inkSoft, inset: 0.6 }),
      Plot.dot(counts.filter(d => d.total === null), { x: 'date', frameAnchor: 'bottom', dy: -5, symbol: 'times', stroke: palette.inkSoft, r: 3 }),
      Plot.tip(counts, Plot.pointerX({ x: 'date', y: (d: Count) => d.total ?? 0,
        title: (d: Count) => d.total === null ? `${d.day}\n${d.totalReason}` :
          `${d.day}\nTotal (derived)  ${d.total}\nDay (derived)  ${cell(d.awake, d.splitReason)}\nNight (derived)  ${cell(d.night, d.splitReason)}` })),
    ],
  })
}

export function plotColours({width, palette}: Frame, swatches: Sample[], counts: Count[]) {
  const first = counts[0]?.date
  const last = counts.at(-1)?.end
  const sample = (d: Sample) => `${d.day} · ${fmtHour(d.hour)}\n${d.hex} (measured)\nOpen session`
  const maxRank = swatches.reduce((n, d) => Math.max(n, d.rank), 1)
  return Plot.plot({
    ...baseOptions(palette, width, { timeX: true }),
    ariaLabel: 'Void colour ribbon', height: 215, marginLeft: 38,
    x: { ...dateAxis(width), ...(first && last ? { domain: [first, last] } : {}) },
    y: { label: 'Sample order within day', domain: [0.5, maxRank + 0.5], ticks: Math.min(5, maxRank), tickFormat: n => Number.isInteger(n) ? String(n) : '' },
    color: { type: 'identity' },
    marks: [Plot.rect(swatches, {
      x1: 'date', x2: 'end', y1: (d: Sample) => d.rank - 0.49, y2: (d: Sample) => d.rank + 0.49,
      fill: 'hex', inset: width / Math.max(counts.length, 1) < 5 ? 0.15 : 1,
      href: (d: Sample) => sessionHref(d.sessionId), target: '_self', ariaLabel: sample, title: sample,
    })],
  })
}

export function plotOptical({width, palette}: Frame, readings: Reading[], bins: ReturnType<typeof blockMedians>) {
  const dots = (kind: 'measured' | 'derived') => Plot.dot(readings.filter(d => d.value !== null && d.kind === kind), {
    x: 'hour', y: 'value', r: 3, fill: palette[kind], symbol: kind === 'measured' ? 'circle' : 'square',
    opacity: 0.72, href: (d: Reading) => sessionHref(d.sessionId), target: '_self',
    title: (d: Reading) => `${d.day} · ${fmtHour(d.hour)}\n${fmtNumber(d.value, 1)} (${OSMOLALITY_UNIT_HEDGED}) · ${d.kind}`,
  })
  return Plot.plot({
    ...baseOptions(palette, width, { xLabel: true }), ariaLabel: 'Osmolality by time of day', height: 255, marginLeft: 43,
    x: { domain: [0, 24], ticks: width < 550 ? [0, 6, 12, 18, 24] : [0, 3, 6, 9, 12, 15, 18, 21, 24],
      tickFormat: (h: number) => h === 24 ? '24:00' : fmtHour(h), label: 'Local hour', ...X_LABEL_BELOW },
    y: { label: 'Optical estimate', grid: true, ticks: 5 },
    marks: [
      dots('measured'), dots('derived'),
      Plot.ruleY(bins.filter(b => b.value !== null), { x1: 'start', x2: 'end', y: 'value',
        stroke: palette.urine, strokeWidth: 2.3,
        title: b => `${b.label}\nMedian (derived)  ${fmtNumber(b.value, 1)} (${OSMOLALITY_UNIT_HEDGED})\nVoids (derived)  ${b.n}` }),
    ],
  })
}
