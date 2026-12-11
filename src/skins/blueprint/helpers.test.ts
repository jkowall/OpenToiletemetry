import { describe, expect, it } from 'vitest'
import { liftForNavy, parseHex, rgba } from './color.ts'
import { GEOMETRY, MID_STREAM, SCRIPT } from './fixtures.ts'
import { formatClock, formatSigned, isTimeCompressed, provenanceTag } from './format.ts'
import { offsetOutward, signedArea, surfaceSpan } from './layers/bowl.ts'
import { modelStream } from './layers/fluid.ts'
import { displayUnit, titleBlockRows } from './layers/panel.ts'
import { gridPitchCm } from './layers/sheet.ts'
import { computeFrame, computeLayout } from './layout.ts'
import { RecordingContext } from './recording-context.ts'
import { wrapText } from './primitives.ts'
import { activeUrineEvent, captionsAt, hudItemsAt } from './scene.ts'
import { fitBounds, sanitizeBounds } from './viewport.ts'

describe('fitBounds', () => {
  const bounds = { minX: -20, minY: -10, maxX: 20, maxY: 30 } // 40 x 40

  it('letterboxes a square world into a wide rect, centred, aspect preserved', () => {
    const vp = fitBounds(bounds, { x: 0, y: 0, w: 200, h: 100 }, 0)
    expect(vp.scale).toBeCloseTo(2.5)
    expect(vp.toX(-20)).toBeCloseTo(50)
    expect(vp.toX(20)).toBeCloseTo(150)
    expect(vp.toY(30)).toBeCloseTo(0)
    expect(vp.toY(-10)).toBeCloseTo(100)
  })

  it('pillarboxes into a tall rect and flips y', () => {
    const vp = fitBounds(bounds, { x: 10, y: 20, w: 100, h: 300 }, 5)
    expect(vp.scale).toBeCloseTo(90 / 40)
    expect(vp.toX(0)).toBeCloseTo(60)
    expect(vp.toY(10)).toBeCloseTo(170)
    expect(vp.toY(30)).toBeLessThan(vp.toY(-10))
  })

  it('round-trips through fromX / fromY', () => {
    const vp = fitBounds(bounds, { x: 3, y: 7, w: 640, h: 360 }, 12)
    for (const [x, y] of [
      [0, 0],
      [-17.5, 22],
      [19, -9],
    ] as const) {
      expect(vp.fromX(vp.toX(x))).toBeCloseTo(x)
      expect(vp.fromY(vp.toY(y))).toBeCloseTo(y)
    }
  })

  it('stays finite and positive for tiny rects and degenerate bounds', () => {
    const vp = fitBounds({ minX: 1, minY: 1, maxX: 1, maxY: Number.NaN }, { x: 0, y: 0, w: 1, h: 1 }, 50)
    expect(vp.scale).toBeGreaterThan(0)
    expect(Number.isFinite(vp.toX(0))).toBe(true)
    expect(Number.isFinite(vp.toY(0))).toBe(true)
  })

  it('sanitizeBounds orders swapped bounds', () => {
    expect(sanitizeBounds({ minX: 5, maxX: -5, minY: 2, maxY: -2 })).toEqual({ minX: -5, maxX: 5, minY: -2, maxY: 2 })
  })
})

describe('layout', () => {
  it('puts the information column on the right in landscape and at the bottom in portrait', () => {
    const land = computeLayout(computeFrame(1920, 1080), 0)
    expect(land.orientation).toBe('landscape')
    expect(land.title.x).toBeGreaterThan(land.drawing.x + land.drawing.w)
    const port = computeLayout(computeFrame(1080, 1920), 0)
    expect(port.orientation).toBe('portrait')
    expect(port.title.y).toBeGreaterThan(port.drawing.y + port.drawing.h)
  })

  it('reserves the footer below everything else', () => {
    const l = computeLayout(computeFrame(1280, 720), 40)
    expect(l.footer.h).toBe(40)
    expect(l.title.y + l.title.h).toBeLessThanOrEqual(l.footer.y + 1e-9)
    expect(l.drawing.y + l.drawing.h).toBeLessThanOrEqual(l.footer.y + 1e-9)
  })

  it('never produces negative sizes', () => {
    for (const [w, h] of [
      [1, 1],
      [30, 500],
      [500, 30],
    ]) {
      const l = computeLayout(computeFrame(w!, h!), 10)
      for (const r of [l.drawing, l.hud, l.notes, l.title, l.footer]) {
        expect(r.w).toBeGreaterThanOrEqual(0)
        expect(r.h).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('format', () => {
  it('formats clocks', () => {
    expect(formatClock(0)).toBe('00:00.0')
    expect(formatClock(64.5)).toBe('01:04.5')
    expect(formatClock(59.96)).toBe('01:00.0')
    expect(formatClock(3725)).toBe('1:02:05')
    expect(formatClock(-3)).toBe('00:00.0')
    expect(formatClock(Number.NaN)).toBe('00:00.0')
  })

  it('maps provenance kinds to tags', () => {
    expect(provenanceTag('measured')).toBe('[M]')
    expect(provenanceTag('derived')).toBe('[D]')
    expect(provenanceTag('modeled')).toBe('[~]')
    expect(provenanceTag('other')).toBe('[~]')
  })

  it('formats signed values without a negative zero', () => {
    expect(formatSigned(0.64)).toBe('+0.6')
    expect(formatSigned(-2.06)).toBe('-2.1')
    expect(formatSigned(-0.01)).toBe('+0.0')
  })

  it('detects time compression', () => {
    expect(isTimeCompressed(10, 10.01)).toBe(false)
    expect(isTimeCompressed(10, 64)).toBe(true)
  })
})

describe('colour', () => {
  it('parses hex and falls back on junk', () => {
    const fb = { r: 1, g: 2, b: 3 }
    expect(parseHex('#ff8000', fb)).toEqual({ r: 255, g: 128, b: 0 })
    expect(parseHex('#f80', fb)).toEqual({ r: 255, g: 136, b: 0 })
    expect(parseHex('orange', fb)).toBe(fb)
    expect(parseHex(42, fb)).toBe(fb)
  })

  it('clamps rgba output', () => {
    expect(rgba({ r: 300, g: -5, b: Number.NaN }, 2)).toBe('rgba(255, 0, 0, 1)')
  })

  it('lifts very dark colours for the navy background', () => {
    const lifted = liftForNavy({ r: 20, g: 10, b: 0 })
    expect(lifted.r + lifted.g + lifted.b).toBeGreaterThan(30)
    expect(liftForNavy({ r: 232, g: 216, b: 122 })).toEqual({ r: 232, g: 216, b: 122 })
  })
})

describe('scene queries', () => {
  it('selects HUD items by inclusive window; omitted bounds are open', () => {
    expect(hudItemsAt(SCRIPT, 2).map((h) => h.id)).toEqual(['hud.session.length'])
    expect(hudItemsAt(SCRIPT, 3).map((h) => h.id)).toContain('hud.void1.volume')
    expect(hudItemsAt(SCRIPT, 9.2).map((h) => h.id)).not.toContain('hud.void1.volume')
  })

  it('finds captions and the active urine event', () => {
    expect(captionsAt(SCRIPT, 0).length).toBe(1)
    expect(captionsAt(SCRIPT, 3).length).toBe(0)
    expect(activeUrineEvent(SCRIPT, 10)?.voidIndex).toBe(1)
    expect(activeUrineEvent(SCRIPT, 13)).toBeNull()
  })
})

describe('bowl geometry', () => {
  it('offsets the wall outward for either tracing direction', () => {
    const pts = GEOMETRY.bowlOutline
    const bottom = pts.reduce((lo, p) => (p.y < lo.y ? p : lo))
    for (const traced of [pts, [...pts].reverse()]) {
      const outer = offsetOutward(traced, 2)
      const outerBottom = outer.reduce((lo, p) => (p.y < lo.y ? p : lo))
      expect(outerBottom.y).toBeLessThan(bottom.y)
    }
    expect(Math.sign(signedArea(pts))).toBe(-Math.sign(signedArea([...pts].reverse())))
  })

  it('finds the water surface span from the outline, else the half-width', () => {
    const span = surfaceSpan(GEOMETRY.bowlOutline, 0, 12.5)
    expect(span.left).toBeCloseTo(-12)
    expect(span.right).toBeGreaterThan(12)
    expect(surfaceSpan([], 0, 7)).toEqual({ left: -7, right: 7 })
  })

  it('picks a grid pitch that keeps lines apart', () => {
    expect(gridPitchCm(20)).toBe(1)
    expect(gridPitchCm(2)).toBe(5)
    expect(gridPitchCm(0.01)).toBe(100)
  })
})

describe('stream model', () => {
  it('reaches the water surface with the modeled exit speed', () => {
    const model = modelStream(MID_STREAM, GEOMETRY, activeUrineEvent(SCRIPT, MID_STREAM.t))
    expect(model).not.toBeNull()
    expect(model!.speedCmS).toBeCloseTo(100 * 10 / 12)
    const last = model!.path[model!.path.length - 1]!
    expect(last.y).toBeCloseTo(MID_STREAM.bowl.waterLevel, 5)
    expect(model!.path[0]).toEqual(GEOMETRY.urineOrigin)
  })

  it('is absent when nothing flows', () => {
    expect(modelStream({ ...MID_STREAM, urineRate: 0 }, GEOMETRY, null)).toBeNull()
  })
})

describe('title block rows', () => {
  it('lists content, posture, clocks and timebase, and never the session id', () => {
    const rows = titleBlockRows(SCRIPT, 10.5)
    expect(rows.map((r) => r.label)).toEqual(['CONTENT', 'POSTURE', 'SIM T', 'REAL T', 'TIMEBASE', 'DATA'])
    for (const r of rows) {
      expect(r.value).not.toContain(SCRIPT.sessionId.slice(0, 4))
    }
    expect(rows.find((r) => r.label === 'TIMEBASE')).toEqual({ label: 'TIMEBASE', value: 'TIME COMPRESSED', emphasis: true })
    expect(rows.find((r) => r.label === 'DATA')?.value).toBe('DEMO')
  })

  it('omits dimensionless units', () => {
    expect(displayUnit('1')).toBe('')
    expect(displayUnit('{count}')).toBe('')
    expect(displayUnit('mL/s')).toBe('mL/s')
    expect(displayUnit(undefined)).toBe('')
  })
})

describe('text helpers', () => {
  const ctx = (): CanvasRenderingContext2D => {
    const rc = new RecordingContext()
    rc.font = '10px monospace' // 6 px per character
    return rc.asContext()
  }

  it('wraps words and never truncates', () => {
    expect(wrapText(ctx(), 'aa bb cc dd', 30)).toEqual(['aa bb', 'cc dd'])
    const many = wrapText(ctx(), 'aa bb cc dd ee ff gg', 30)
    expect(many.join(' ')).toBe('aa bb cc dd ee ff gg')
    for (const l of many) expect(l.endsWith('…')).toBe(false)
    // a word wider than the line is broken, not cut
    expect(wrapText(ctx(), 'ABCDEFGHIJ', 36).join('')).toBe('ABCDEFGHIJ')
  })
})
