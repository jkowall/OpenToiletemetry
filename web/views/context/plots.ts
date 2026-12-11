import * as Plot from '@observablehq/plot'
import type { Palette } from '#source/ui-core/lib/theme.ts'
import { baseOptions } from '#source/ui-core/lib/plots.ts'
import type { SignalRow } from './series.ts'

export type PlotSize = { width: number; palette: Palette }

export function signalPlot({ width, palette }: PlotSize, rows: SignalRow[], field: 'toilet' | 'context', unit: string, tooltip: (row: SignalRow) => string): Element {
  const toilet = field === 'toilet'
  const stroke = toilet ? palette.urine : palette.derived
  const available = rows.filter(row => row[field] !== null)
  const enough = (row: SignalRow) => !toilet || row.coverageOk
  // A partial file may omit whole daily rows. Break the line across those dates too.
  let segment = 0
  const line = rows.map((row, i) => {
    if (i > 0 && Number(row.date) - Number(rows[i - 1]!.date) > 86_400_000) segment++
    return { date: row.date, value: enough(row) ? row[field] : null, segment }
  })
  const first = rows[0]!.date, last = rows[rows.length - 1]!.date
  const domain = [+first === +last ? new Date(+first - 43_200_000) : first, +first === +last ? new Date(+last + 43_200_000) : last]
  return Plot.plot({
    ...baseOptions(palette, width, { timeX: true }),
    height: 204, marginLeft: 44, marginRight: 16,
    x: { type: 'utc', domain, label: null, ticks: Math.max(2, Math.floor(width / 100)) },
    y: { label: unit || null, grid: true, ticks: 4, nice: true },
    marks: [
      Plot.lineY(line, { x: 'date', y: 'value', z: 'segment', stroke, strokeWidth: 1.4 }),
      Plot.dot(available.filter(enough), { x: 'date', y: field, fill: stroke, r: 2.3, title: tooltip }),
      Plot.dot(available.filter(row => !enough(row)), { x: 'date', y: field, stroke: palette.inkSoft, symbol: 'cross', r: 3, title: tooltip }),
    ],
  })
}

export function pairedPlot({ width, palette }: PlotSize, rows: SignalRow[], xUnit: string, yUnit: string, tooltip: (row: SignalRow) => string): Element {
  return Plot.plot({
    ...baseOptions(palette, width), height: 225, marginLeft: 44,
    x: { grid: true, label: xUnit || null, ticks: Math.max(2, Math.floor(width / 100)), nice: true },
    y: { grid: true, label: yUnit || null, ticks: 4, nice: true },
    marks: [Plot.dot(rows, { x: 'context', y: 'toilet', fill: palette.urine, fillOpacity: .72, r: 4, stroke: palette.surface, title: tooltip })],
  })
}
