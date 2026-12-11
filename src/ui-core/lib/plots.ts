/** Shared Observable Plot helpers: base options, hatch patterns, and the trend-line mark set. */
import * as Plot from '@observablehq/plot'
import type { UpdateEpoch } from '../../contracts/derived.ts'
import { fmtNumber, parseDay } from './format.ts'
import type { TrendPoint } from './shape.ts'
import type { Palette } from './theme.ts'

export const HATCH_ID = 'otm-hatch'

/** Which axes a chart draws, so the shared margins leave room for their labels. */
export interface AxisLayout {
  /** the x axis has a title, drawn centred BELOW the tick labels (use X_LABEL_BELOW) */
  xLabel?: boolean
  /** the x axis is a time axis whose ticks can take two lines (day, then month or year) */
  timeX?: boolean
}

export interface BaseOptions {
  width: number
  style: Record<string, string>
  marginTop: number
  marginRight: number
  marginBottom: number
}

/** Room above the frame for the y-axis title, so it never touches the top tick label. */
export const MARGIN_TOP = 30
/** Room right of the frame for the last x tick label (for example "16,000" or "00:00"). */
export const MARGIN_RIGHT = 28
/** Bottom margin: one line of ticks, two lines (time axes), or ticks plus a title below them. */
export function marginBottomFor(axes: AxisLayout = {}): number {
  return axes.xLabel ? 48 : axes.timeX ? 42 : 32
}

/**
 * x-axis title options that place the title centred under the tick labels instead of
 * at the right end of the axis, where it ran into the last tick. Pair with
 * baseOptions(..., { xLabel: true }) so the margin is tall enough.
 */
export const X_LABEL_BELOW = { labelAnchor: 'center', labelOffset: 38 } as const

/**
 * Options every chart shares: responsive width, transparent surface, theme ink, and
 * margins that leave room for axis titles and multi-line tick labels (the source of the
 * label collisions and clipped year lines this module used to produce). A view can still
 * override any margin it needs.
 */
export function baseOptions(p: Palette, width: number, axes: AxisLayout = {}): BaseOptions {
  return {
    width,
    style: { background: 'transparent', color: p.ink, fontSize: '12px', overflow: 'visible' },
    marginTop: MARGIN_TOP,
    marginRight: MARGIN_RIGHT,
    marginBottom: marginBottomFor(axes),
  }
}

/**
 * Where to anchor a text annotation at x inside a frame [x0, x1] so it stays inside the
 * frame: to the right of x in the left part of the frame, to the left of x near the
 * right edge. Pure, so it can be tested without a DOM.
 */
export function annotationAnchor(x: number, x0: number, x1: number): 'start' | 'end' {
  const span = x1 - x0
  if (!(span > 0) || !Number.isFinite(x)) return 'start'
  return (x - x0) / span > 0.55 ? 'end' : 'start'
}

/** Add an SVG diagonal-hatch pattern (id HATCH_ID) to a Plot figure so marks can fill with url(#otm-hatch). */
export function addHatch(el: Element, p: Palette): Element {
  const svg = el instanceof SVGSVGElement ? el : el.querySelector('svg')
  if (!svg) return el
  const ns = 'http://www.w3.org/2000/svg'
  const defs = document.createElementNS(ns, 'defs')
  const pattern = document.createElementNS(ns, 'pattern')
  pattern.setAttribute('id', HATCH_ID)
  pattern.setAttribute('width', '6')
  pattern.setAttribute('height', '6')
  pattern.setAttribute('patternUnits', 'userSpaceOnUse')
  pattern.setAttribute('patternTransform', 'rotate(45)')
  const line = document.createElementNS(ns, 'line')
  line.setAttribute('x1', '0')
  line.setAttribute('y1', '0')
  line.setAttribute('x2', '0')
  line.setAttribute('y2', '6')
  line.setAttribute('stroke', p.hatch)
  line.setAttribute('stroke-width', '2')
  pattern.appendChild(line)
  defs.appendChild(pattern)
  svg.insertBefore(defs, svg.firstChild)
  return el
}

/** Class of the daily trend line (one path; a day without a value starts a new segment). */
export const TREND_LINE_CLASS = 'otm-trend-line'
/** Class of the marks for days without a value. */
export const NO_VALUE_CLASS = 'otm-no-value'

/** The days of a trend without a value (null, with a reason), in order. */
export function noValueDays(points: readonly TrendPoint[]): TrendPoint[] {
  return points.filter((d) => d.value === null)
}

/** Number of separate segments a line through `values` draws when a null breaks it. */
export function lineSegments(values: readonly (number | null)[]): number {
  let n = 0
  let inRun = false
  for (const v of values) {
    const ok = v !== null && Number.isFinite(v)
    if (ok && !inRun) n++
    inRun = ok
  }
  return n
}

/** One cell of the category distribution strip: a day, a category, and its count in the window. */
export interface DistributionCell {
  date: Date
  day: string
  category: number
  count: number
  /** observations in the whole window */
  total: number
}

/**
 * Cells for the ordinal category distribution strip (the Bristol type): one per day and
 * category, the count of observations of that category in the 28 days before the day.
 * Days whose window is empty are left out. Counts only, never a mean.
 */
export function distributionCells(points: readonly TrendPoint[], first = 1): DistributionCell[] {
  const out: DistributionCell[] = []
  for (const d of points) {
    if (!d.counts) continue
    const total = d.counts.reduce((a, b) => a + b, 0)
    if (total === 0) continue
    d.counts.forEach((count, i) => out.push({ date: d.date, day: d.day, category: first + i, count, total }))
  }
  return out
}

export interface TrendMarkOptions {
  label: string
  unitText: string
  epochs: readonly UpdateEpoch[]
  /** a narrow chart (phone): the annotation uses a shorter text */
  narrow?: boolean
  /**
   * an ordinal metric (the Bristol type): the band is the observed category range, drawn as
   * steps, and the tooltip names it as such
   */
  ordinal?: boolean
}

/**
 * Marks for one daily trend: personal band (median -/+ k scaled MAD), rolling median, the daily
 * line and dots, a pointer tooltip, and "records updated late" annotations.
 */
export function trendMarks(points: readonly TrendPoint[], p: Palette, o: TrendMarkOptions): Plot.Markish[] {
  const u = o.unitText ? ` ${o.unitText}` : ''
  const withValue = points.filter((d) => d.value !== null)
  const withBand = points.filter((d) => d.lo !== null && d.hi !== null)
  const withMedian = points.filter((d) => d.median !== null)
  const first = points[0]?.date
  const last = points[points.length - 1]?.date
  const epochDates = o.epochs
    .map((e) => ({ date: parseDay(e.day), n: e.sessionsAffected }))
    .filter((e): e is { date: Date; n: number } => e.date !== null && first !== undefined && last !== undefined && e.date >= first && e.date <= last)
    .map((e) => ({
      ...e,
      // keep the label inside the frame: to the left of the rule near the right edge
      anchor: first !== undefined && last !== undefined ? annotationAnchor(+e.date, +first, +last) : ('start' as const),
    }))
  const label = (o.narrow ?? false) ? 'late update' : 'records updated late'
  const noValue = noValueDays(points)
  const ys = points.flatMap((d) => [d.value, d.lo, d.median]).filter((y): y is number => y !== null && Number.isFinite(y))
  const floorY = ys.length > 0 ? Math.min(...ys) : 0
  return [
    Plot.areaY(withBand, { x: 'date', y1: 'lo', y2: 'hi', fill: p.urine, fillOpacity: 0.14, ...(o.ordinal ? { curve: 'step' as const } : {}) }),
    Plot.lineY(withMedian, { x: 'date', y: 'median', stroke: p.inkSoft, strokeWidth: 1.5 }),
    // A day without a value (null, never 0) breaks the line: Plot interrupts a line at a
    // null y, so the gap stays visible instead of being bridged.
    Plot.lineY(points, { x: 'date', y: 'value', stroke: p.urine, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round', className: TREND_LINE_CLASS }),
    // ...and a small cross on the bottom edge marks each such day; the tooltip says why.
    Plot.dot(noValue, { x: 'date', frameAnchor: 'bottom', dy: -4, symbol: 'times', r: 3, stroke: p.inkSoft, strokeWidth: 1.5, className: NO_VALUE_CLASS }),
    Plot.dot(withValue, { x: 'date', y: 'value', fill: p.urine, stroke: p.surface, strokeWidth: 2, r: 4 }),
    Plot.ruleX(epochDates, { x: 'date', stroke: p.warn, strokeOpacity: 0.7 }),
    Plot.text(epochDates.filter((e) => e.anchor === 'start'), { x: 'date', text: () => label, frameAnchor: 'top', textAnchor: 'start', dx: 4, dy: 4, fill: p.warn }),
    Plot.text(epochDates.filter((e) => e.anchor === 'end'), { x: 'date', text: () => label, frameAnchor: 'top', textAnchor: 'end', dx: -4, dy: 4, fill: p.warn }),
    // One tooltip over every day: a day without a value says why (for example an incomplete
    // total) at the bottom of the frame instead of showing nothing or a zero.
    Plot.tip(
      points,
      Plot.pointerX({
        x: 'date',
        y: (d: TrendPoint) => d.value ?? floorY,
        title: (d: TrendPoint) =>
          d.value === null
            ? `${d.day}\n${o.label}: no value, the line has a gap here${d.reason ? `\nWhy: ${d.reason}` : ''}`
            : `${d.day}\n${o.label}: ${fmtNumber(d.value, 2)}${u}${d.median !== null ? `\n28-day median: ${fmtNumber(d.median, 2)}${u}` : ''}${
                o.ordinal && d.lo !== null && d.hi !== null ? `\nObserved types, prior 28 days: ${fmtNumber(d.lo, 0)} to ${fmtNumber(d.hi, 0)}` : ''
              }`,
      }),
    ),
  ]
}
