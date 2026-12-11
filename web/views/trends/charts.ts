import * as Plot from '@observablehq/plot'
import type { Palette } from '#source/ui-core/lib/theme.ts'
import { baseOptions, distributionCells, NO_VALUE_CLASS, TREND_LINE_CLASS, type DistributionCell } from '#source/ui-core/lib/plots.ts'
import { dayReading, rangeText, trendNumber, type DailyPoint } from './series.ts'
import { bristolAxis } from '../../lib/bristol-axis.ts'

type Frame = { width: number; palette: Palette }
const dayMs = 86_400_000

function axes({ width, palette }: Frame, points: DailyPoint[]) {
  const first = points[0]?.date
  const last = points.at(-1)?.date
  return {
    ...baseOptions(palette, width, { timeX: true }),
    marginLeft: width < 400 ? 43 : 60, marginRight: 20,
    x: { type: 'utc' as const, ...(first && last ? { domain: [first, new Date(+last + dayMs)] } : {}), label: null, ticks: Math.max(2, Math.floor(width / 110)) },
  }
}

export function dailyPlot(frame: Frame, points: DailyPoint[], title: string, unit: string, ordinal: boolean,
  layout?: { height: number; axisLabel: string }): Element {
  const { palette: p, width } = frame
  const present = points.filter(d => d.value !== null)
  const mixed = new Set(present.map(d => d.kind)).size > 1
  const missing = points.filter(d => d.value === null)
  const floor = points.reduce((min, d) => Math.min(min, d.value ?? Infinity, d.lo ?? Infinity), Infinity)
  const epochs = points.filter(d => d.lateUpdates !== null)
  return Plot.plot({
    ...axes(frame, points), ariaLabel: title, height: layout?.height ?? (width < 480 ? 255 : 318),
    y: ordinal ? { ...bristolAxis([.7, 7.3], 'Bristol type'), grid: true } :
      { label: (layout?.axisLabel ?? unit) || null, nice: true, grid: true, ticks: 5 },
    marks: [
      ...(ordinal ? [
        Plot.ruleX(points, { x: 'date', y1: 'lo', y2: 'hi', stroke: p.derived, strokeOpacity: .75, className: 'observed-category-range' }),
      ] : [
        Plot.areaY(points, { x: 'date', y1: 'lo', y2: 'hi', fill: p.derived, fillOpacity: .15, className: 'personal-band' }),
        Plot.lineY(points, { x: 'date', y: 'median', stroke: p.derived, strokeDasharray: '4 3', strokeWidth: 1.8, className: 'rolling-median' }),
        Plot.lineY(points, { x: 'date', y: 'value', stroke: p.urine, strokeWidth: 1.5, className: TREND_LINE_CLASS }),
      ]),
      ...(['measured', 'derived'] as const).map(kind => Plot.dot(present.filter(d => d.kind === kind), {
        x: 'date', y: 'value', symbol: mixed && kind === 'measured' ? 'square' : 'circle',
        fill: mixed ? p[kind] : p.urine, stroke: p.surface, strokeWidth: .8, r: mixed || ordinal || points.length < 40 ? 3.5 : 2.2,
      })),
      Plot.dot(missing, { x: 'date', frameAnchor: 'bottom', dy: -4, symbol: 'times', r: 3, stroke: p.inkSoft, className: NO_VALUE_CLASS }),
      Plot.ruleX(epochs, { x: 'date', stroke: p.inkSoft, strokeDasharray: '2 4' }),
      Plot.dot(epochs, { x: 'date', frameAnchor: 'top', symbol: 'diamond', r: 4, fill: p.inkSoft }),
      Plot.tip(points, Plot.pointerX({
        x: 'date', y: (d: DailyPoint) => d.value ?? (Number.isFinite(floor) ? floor : 0),
        lineWidth: width < 500 ? 22 : 32, fill: p.surface, stroke: p.grid,
        title: (d: DailyPoint) => [
          d.day, dayReading(d, unit),
          ordinal ? rangeText(d, true) + ' (derived)' :
            d.median === null ? d.baselineReason : 'Prior median ' + trendNumber(d.median, unit, true) + ' ' + unit + ' (derived)',
          d.lateUpdates === null ? '' : d.lateUpdates + ' sessions updated late (derived)',
        ].filter(Boolean).join('\n'),
      })),
    ],
  })
}

export function distributionPlot(frame: Frame, points: DailyPoint[]): Element {
  const cells = distributionCells(points)
  const { palette: p } = frame
  return Plot.plot({
    ...axes(frame, points), ariaLabel: 'Prior window observations by Bristol type', height: 201, marginTop: 18,
    y: { ...bristolAxis([7.5, .5], 'Type'), grid: true },
    color: { type: 'linear', domain: [0, 1], range: p.seq },
    marks: [
      Plot.rect(cells, {
        x1: 'date', x2: (d: DistributionCell) => +d.date + dayMs,
        y1: (d: DistributionCell) => d.category - .45, y2: (d: DistributionCell) => d.category + .45,
        fill: (d: DistributionCell) => d.count / d.total, className: 'distribution-cells',
      }),
      Plot.tip(cells, Plot.pointer({
        x: (d: DistributionCell) => +d.date + dayMs / 2, y: 'category', fill: p.surface, stroke: p.grid,
        title: (d: DistributionCell) => d.day + '\nType ' + d.category + ' · ' + d.count + ' of ' + d.total + ' observations (derived)',
      })),
    ],
  })
}
