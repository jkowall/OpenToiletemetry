import { describe, expect, it } from 'vitest'
import { annotationAnchor, baseOptions, distributionCells, lineSegments, marginBottomFor, MARGIN_RIGHT, MARGIN_TOP, noValueDays, X_LABEL_BELOW } from './plots.ts'
import type { TrendPoint } from './shape.ts'
import { paletteFor } from './theme.ts'

describe('shared chart layout', () => {
  it('leaves room for a centred x title below the ticks, and for two-line time ticks', () => {
    const plain = marginBottomFor()
    const time = marginBottomFor({ timeX: true })
    const titled = marginBottomFor({ xLabel: true })
    expect(time).toBeGreaterThan(plain)
    expect(titled).toBeGreaterThan(time)
    // the title sits below the tick labels (about 20 px) and inside the margin
    expect(X_LABEL_BELOW.labelAnchor).toBe('center')
    expect(X_LABEL_BELOW.labelOffset).toBeGreaterThanOrEqual(30)
    expect(X_LABEL_BELOW.labelOffset).toBeLessThan(titled)
  })

  it('base options carry the margins, so a view does not have to repeat them', () => {
    const o = baseOptions(paletteFor(false), 640, { xLabel: true })
    expect(o).toMatchObject({ width: 640, marginTop: MARGIN_TOP, marginRight: MARGIN_RIGHT, marginBottom: marginBottomFor({ xLabel: true }) })
    expect(MARGIN_TOP).toBeGreaterThanOrEqual(26)
    expect(MARGIN_RIGHT).toBeGreaterThanOrEqual(24)
  })
})

describe('annotationAnchor', () => {
  it('keeps an annotation inside the frame', () => {
    expect(annotationAnchor(10, 0, 100)).toBe('start')
    expect(annotationAnchor(90, 0, 100)).toBe('end')
    expect(annotationAnchor(Number.NaN, 0, 100)).toBe('start')
    expect(annotationAnchor(5, 10, 10)).toBe('start')
  })
})

describe('polish U-04 and U-05: gaps and the category strip', () => {
  const pt = (day: string, value: number | null, counts?: number[] | null): TrendPoint => ({
    day,
    date: new Date(`${day}T00:00:00Z`),
    value,
    reason: value === null ? 'no sessions recorded (observed gap)' : null,
    median: null,
    mad: null,
    lo: null,
    hi: null,
    n: 0,
    ...(counts !== undefined ? { counts } : {}),
  })
  it('lists the days without a value and counts the line segments a null splits', () => {
    const pts = [pt('2026-01-01', 1), pt('2026-01-02', null), pt('2026-01-03', null), pt('2026-01-04', 2), pt('2026-01-05', 3)]
    expect(noValueDays(pts).map((d) => d.day)).toEqual(['2026-01-02', '2026-01-03'])
    expect(lineSegments(pts.map((d) => d.value))).toBe(2)
    expect(lineSegments([null, 1, Number.NaN, 2, null])).toBe(2)
    expect(lineSegments([])).toBe(0)
  })
  it('turns window counts into cells per day and type, skipping empty windows', () => {
    const cells = distributionCells([pt('2026-01-01', 3, [0, 1, 2, 0, 0, 0, 1]), pt('2026-01-02', null, null), pt('2026-01-03', 4, [0, 0, 0, 0, 0, 0, 0])])
    expect(cells).toHaveLength(7)
    expect(cells.map((c) => c.category)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(cells.find((c) => c.category === 3)).toMatchObject({ count: 2, total: 4, day: '2026-01-01' })
  })
})
