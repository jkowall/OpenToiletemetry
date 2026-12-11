import { describe, expect, it } from 'vitest'
import { mix, parseHex, rgba, shade, toHex } from './color.ts'
import { CLAY_GEOMETRY, CLAY_SCRIPT } from './fixtures.ts'
import { activeCaptions, activeHudItems, clockReadout, formatRealTime, formatSimTime, hudChipText } from './overlay.ts'
import { PROVENANCE, bristolType, provenanceStyle } from './palette.ts'
import { createRecordingContext } from './recording-context.ts'
import { wrapText } from './shapes.ts'
import { FALLBACK_BOUNDS, computeTransform, sanitizeBounds, sx, sy } from './transform.ts'
import { popScale, surfaceOffset, wobble } from './wobble.ts'

describe('computeTransform (letterbox)', () => {
  const b = CLAY_GEOMETRY.bounds

  for (const view of [
    { width: 1280, height: 720 },
    { width: 390, height: 844 },
    { width: 3000, height: 400 },
    { width: 50, height: 50 },
  ]) {
    it(`fits and centres the bounds in ${view.width}x${view.height}`, () => {
      const tf = computeTransform(view, b)
      const left = sx(tf, b.minX)
      const right = sx(tf, b.maxX)
      const top = sy(tf, b.maxY)
      const bottom = sy(tf, b.minY)
      expect(left).toBeGreaterThanOrEqual(-1e-9)
      expect(right).toBeLessThanOrEqual(view.width + 1e-9)
      expect(top).toBeGreaterThanOrEqual(-1e-9)
      expect(bottom).toBeLessThanOrEqual(view.height + 1e-9)
      // centred on both axes
      expect((left + right) / 2).toBeCloseTo(view.width / 2, 6)
      expect((top + bottom) / 2).toBeCloseTo(view.height / 2, 6)
      // uniform scale: aspect ratio preserved, one axis touches the margin
      expect((right - left) / (bottom - top)).toBeCloseTo((b.maxX - b.minX) / (b.maxY - b.minY), 6)
    })
  }

  it('flips y so world up is screen up', () => {
    const tf = computeTransform({ width: 800, height: 600 }, b)
    expect(sy(tf, 10)).toBeLessThan(sy(tf, 0))
  })

  it('replaces broken bounds with a fallback', () => {
    expect(sanitizeBounds({ minX: 5, minY: 0, maxX: 1, maxY: 10 })).toEqual(FALLBACK_BOUNDS)
    expect(sanitizeBounds({ minX: 0, minY: 0, maxX: Number.NaN, maxY: 10 })).toEqual(FALLBACK_BOUNDS)
    const tf = computeTransform({ width: 0, height: Number.NaN }, undefined)
    expect(Number.isFinite(tf.scale) && tf.scale > 0).toBe(true)
  })
})

describe('wobble helpers', () => {
  it('are pure and bounded', () => {
    for (let i = 0; i < 200; i++) {
      const t = i * 0.173
      const w = wobble(t, i * 0.7, -i * 0.3)
      expect(w).toBe(wobble(t, i * 0.7, -i * 0.3))
      expect(Math.abs(w)).toBeLessThanOrEqual(1)
      expect(Math.abs(surfaceOffset(t, i, 0.5))).toBeLessThanOrEqual(0.5 + 1e-9)
      const p = popScale(t)
      expect(p).toBeGreaterThanOrEqual(0.8)
      expect(p).toBeLessThanOrEqual(1.2)
    }
    expect(wobble(Number.NaN, 0, 0)).toBe(0)
    expect(popScale(-1)).toBe(1)
  })
})

describe('colour helpers', () => {
  it('parse and format hex, tolerating garbage', () => {
    expect(parseHex('#e9c64a', { r: 0, g: 0, b: 0 })).toEqual({ r: 233, g: 198, b: 74 })
    expect(parseHex('#abc', { r: 0, g: 0, b: 0 })).toEqual({ r: 170, g: 187, b: 204 })
    expect(parseHex('nope', { r: 1, g: 2, b: 3 })).toEqual({ r: 1, g: 2, b: 3 })
    expect(parseHex(undefined, { r: 1, g: 2, b: 3 })).toEqual({ r: 1, g: 2, b: 3 })
    expect(toHex({ r: 300, g: -5, b: Number.NaN })).toBe('#ff0000')
    expect(toHex(mix({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, 0.5))).toBe('#808080')
    expect(toHex(shade({ r: 100, g: 100, b: 100 }, 1))).toBe('#ffffff')
    expect(rgba({ r: 1, g: 2, b: 3 }, 2)).toBe('rgba(1, 2, 3, 1.000)')
  })
})

describe('palette', () => {
  it('normalises Bristol values', () => {
    expect(bristolType(1)).toBe(1)
    expect(bristolType(7)).toBe(7)
    expect(bristolType(0)).toBe(4)
    expect(bristolType(99)).toBe(4)
    expect(bristolType(Number.NaN)).toBe(4)
  })

  it('gives each provenance kind a distinct word and shape, so colour is never the only cue', () => {
    const styles = [PROVENANCE.measured, PROVENANCE.derived, PROVENANCE.modeled]
    expect(new Set(styles.map((s) => s.tag)).size).toBe(3)
    expect(new Set(styles.map((s) => s.shape)).size).toBe(3)
    // made-up playground inputs get their own word and are never called measured
    expect(provenanceStyle('input').tag).toBe('MADE-UP')
    expect(new Set(Object.values(PROVENANCE).map((s) => s.tag)).size).toBe(4)
    expect(provenanceStyle('measured').tag).toBe('MEASURED')
    expect(provenanceStyle('derived').tag).toBe('DERIVED')
    expect(provenanceStyle('modeled').tag).toBe('MODELED')
    expect(provenanceStyle('surprise').tag).toBe('MODELED')
  })
})

describe('overlay selection', () => {
  it('selects captions on [t0, t1)', () => {
    expect(activeCaptions(CLAY_SCRIPT, 0).map((c) => c.text)).toEqual(['Waiting quietly, time compressed'])
    expect(activeCaptions(CLAY_SCRIPT, 2.99)).toHaveLength(1)
    expect(activeCaptions(CLAY_SCRIPT, 3)).toHaveLength(0)
  })

  it('selects HUD items by window, open-ended when t0 or t1 is missing', () => {
    const ids = (t: number) => activeHudItems(CLAY_SCRIPT, t).map((h) => h.id)
    expect(ids(0)).toEqual(['hud.session'])
    expect(ids(3)).toEqual(['hud.session', 'urine.volume_ml', 'hud.peak_flow'])
    expect(ids(13.5)).toEqual(['hud.session'])
    expect(ids(22)).toEqual(['hud.session', 'stool.length_cm'])
    expect(ids(39)).toEqual(['hud.session', 'hud.voids_today'])
  })

  it('formats chip text with optional unit', () => {
    expect(hudChipText({ id: 'a', label: 'Volume', value: '150', unit: 'mL', kind: 'measured' })).toBe('Volume: 150 mL')
    expect(hudChipText({ id: 'a', label: 'Type', value: '4', unit: '', kind: 'measured' })).toBe('Type: 4')
  })

  it('formats clocks', () => {
    expect(formatSimTime(8)).toBe('0:08.0')
    expect(formatSimTime(75.25)).toBe('1:15.3')
    expect(formatRealTime(65)).toBe('1:05')
    expect(formatRealTime(3725)).toBe('1:02:05')
    expect(formatRealTime(Number.NaN)).toBe('0:00')
  })

  it('explains clock divergence', () => {
    expect(clockReadout(CLAY_SCRIPT, 1).note).toBe('time squished (x60 fast-forward)')
    expect(clockReadout(CLAY_SCRIPT, 8).note).toBe('time squished')
    expect(clockReadout(CLAY_SCRIPT, 36).note).toBe('time squished (real clock paused)')
    expect(clockReadout(CLAY_SCRIPT, 0).note).toBeNull()
    expect(clockReadout({ ...CLAY_SCRIPT, timeline: [] }, 0).note).toBeNull()
  })
})

describe('text fitting', () => {
  it('wraps to the width and never truncates (honesty labels keep every word)', () => {
    const { ctx } = createRecordingContext()
    ctx.font = '10px sans-serif' // mock: 5.5 px per character
    const text = 'one two three four five six seven eight nine ten'
    const lines = wrapText(ctx, text, 60)
    expect(lines[0]).toBe('one two')
    expect(lines.join(' ')).toBe(text)
    for (const l of lines) {
      expect(l.endsWith('...')).toBe(false)
      expect(ctx.measureText(l).width).toBeLessThanOrEqual(60)
    }
  })
})
