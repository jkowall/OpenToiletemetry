import * as Plot from '@observablehq/plot'
import { MIN_VALID_VOID_ML } from '../../../src/contracts/models.ts'
import { voidParam, type FlowModel, type FlowRow, type FlowVoid } from '#source/ui-core/lib/flowcurve.ts'
import { fmtHour, fmtNumber } from '#source/ui-core/lib/format.ts'
import { baseOptions, X_LABEL_BELOW } from '#source/ui-core/lib/plots.ts'
import { sessionHref } from '#source/ui-core/lib/route.ts'
import type { FlowPoint } from '#source/ui-core/lib/shape.ts'
import type { Bin } from '#source/ui-core/lib/stats.ts'
import type { Palette } from '#source/ui-core/lib/theme.ts'
import type { FlowStudy } from './study.ts'

type Frame = { width: number; palette: Palette }
const format = (x: number | null) => fmtNumber(x, 2)
export const voidStamp = (v: FlowVoid) => `${v.day} ${fmtHour(v.hour)} · void ${v.index + 1}`
export const voidHref = (v: FlowVoid) => '#/flow?void=' + encodeURIComponent(voidParam(v))

function options({ width, palette }: Frame, height: number) {
  const base = baseOptions(palette, width, { xLabel: true })
  return { ...base, style: { ...base.style, '--plot-background': palette.surface }, height, marginLeft: 42, marginRight: 16 }
}

export function scatterPlot(frame: Frame, study: FlowStudy, field: string) {
  const { palette: p, width } = frame
  const peak = field === 'peak'
  const marks: Plot.Markish[] = [Plot.ruleX([MIN_VALID_VOID_ML], { stroke: p.inkSoft, strokeDasharray: '3,4' })]
  if (peak && study.fit) {
    marks.push(
      Plot.areaY(study.band, { x: 'v', y1: 'lo', y2: 'hi', fill: p.derived, fillOpacity: .15 }),
      Plot.lineY(study.curve, { x: 'v', y: 'q', stroke: p.derived, strokeWidth: 2.5 }),
    )
  }
  const coordinates = { x: 'v', y: peak ? 'q' : 'avg' }
  const label = (d: FlowPoint) => `Measured volume ${format(d.v)} mL\nMeasured peak ${format(d.q)} mL/s\nMeasured average ${format(d.avg)} mL/s\nFit eligibility (derived) ${d.eligible ? 'yes' : 'no'}`
  for (const eligible of [true, false]) {
    marks.push(Plot.dot(study.points.filter(d => d.eligible === eligible), {
      ...coordinates, symbol: eligible ? 'circle' : 'times', r: eligible ? 2.7 : 3.4,
      stroke: p.measured, strokeOpacity: eligible ? .55 : .9, strokeWidth: eligible ? .5 : 1.2,
      fill: eligible ? p.measured : 'none', fillOpacity: .48, href: (d: FlowPoint) => sessionHref(d.sessionId),
      target: '_self', title: label,
    }))
  }
  if (peak && study.reference.v !== null && Number.isFinite(study.reference.lo) && Number.isFinite(study.reference.hi) && study.reference.lo! <= study.reference.hi!) {
    marks.push(Plot.ruleX([300], { y1: study.reference.lo, y2: study.reference.hi, stroke: p.derived, strokeWidth: 5 }))
  }
  marks.push(Plot.tip(study.points, Plot.pointer({ ...coordinates, title: label })))
  return Plot.plot({
    ...options(frame, 305), x: { label: 'Voided volume (mL)', ...X_LABEL_BELOW, zero: true, grid: true, ticks: width < 440 ? 4 : 7 },
    y: { label: (peak ? 'Peak' : 'Average') + ' flow (mL/s)', zero: true, grid: true, ticks: 5 }, marks,
  })
}

export function shapePlot(frame: Frame, bins: Bin[]) {
  const label = (d: Bin) => `Ratio ${d.x0.toFixed(2)} to ${d.x1.toFixed(2)} (derived)\n${d.count} voids (derived)`
  return Plot.plot({
    ...options(frame, 210), x: { label: 'Average / peak flow', ...X_LABEL_BELOW, domain: [0, 1], ticks: 5 },
    y: { label: 'Voids', grid: true, ticks: 4 },
    marks: [Plot.rectY(bins, { x1: 'x0', x2: 'x1', y: 'count', insetLeft: 1, insetRight: 1, fill: frame.palette.derived, title: label }),
      Plot.ruleY([0], { stroke: frame.palette.grid })],
  })
}

export function curvePlot(frame: Frame, m: FlowModel) {
  const p = frame.palette
  return Plot.plot({
    ...options(frame, 295), x: { label: 'Flow time (s)', ...X_LABEL_BELOW, domain: [0, m.durationS], ticks: frame.width < 400 ? 4 : 7 },
    y: { label: 'Flow (mL/s)', grid: true, zero: true, ticks: 5 },
    marks: [
      Plot.areaY(m.rows, { x: 't', y1: 'lo', y2: 'hi', fill: p.modeled, fillOpacity: .19 }),
      Plot.ruleY([m.void.qMaxMlS], { stroke: p.measured, strokeDasharray: '8 4' }),
      Plot.ruleY([m.void.qAvgMlS], { stroke: p.measured, strokeDasharray: '2 4' }),
      Plot.lineY(m.rows, { x: 't', y: 'q', stroke: p.modeled, strokeWidth: 2.5 }),
      Plot.tip(m.rows, Plot.pointerX({ x: 't', y: 'q', title: (r: FlowRow) =>
        `Modeled time ${format(r.t)} s\nModeled flow ${format(r.q)} mL/s\nModeled range ${format(r.lo)} to ${format(r.hi)} mL/s` })),
    ],
  })
}

export function recentPlot(frame: Frame, recent: FlowVoid[]) {
  const narrow = frame.width < 490
  const p = frame.palette
  const byKey = new Map(recent.map(v => [voidParam(v), v]))
  const title = (v: FlowVoid) => `${voidStamp(v)}\nMeasured average ${format(v.qAvgMlS)} mL/s\nMeasured peak ${format(v.qMaxMlS)} mL/s\nOpen reconstruction`
  const y = (v: FlowVoid) => voidParam(v)
  return Plot.plot({
    ...options(frame, 92 + recent.length * 23), marginLeft: narrow ? 84 : 124,
    x: { label: 'Flow (mL/s)', ...X_LABEL_BELOW, zero: true, grid: true, ticks: narrow ? 4 : 7 },
    y: { label: null, domain: recent.map(y), tickSize: 0, tickFormat: (key: string) => {
      const v = byKey.get(key)!
      return v.day.slice(5) + ' ' + fmtHour(v.hour)
    } },
    marks: [
      Plot.ruleY(recent, { y, x1: 'qAvgMlS', x2: 'qMaxMlS', stroke: p.measured, strokeWidth: 1.3, title, href: voidHref }),
      Plot.dot(recent, { y, x: 'qAvgMlS', symbol: 'circle', r: 3.7, fill: p.surface, stroke: p.measured, title, href: voidHref }),
      Plot.dot(recent, { y, x: 'qMaxMlS', symbol: 'diamond', r: 3.9, fill: p.measured, title, href: voidHref }),
    ],
  })
}
