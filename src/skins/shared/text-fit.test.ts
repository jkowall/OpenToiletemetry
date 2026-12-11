import { describe, expect, it } from 'vitest'
import {
  GLUE,
  READOUT_PANEL_MIN_WIDTH,
  fitFontSize,
  glue,
  layoutRow,
  moreInListText,
  planReadouts,
  readoutsCollapsed,
  wrapWords,
  type MeasureFn,
  type ReadoutInput,
  type ReadoutSpec,
} from './text-fit.ts'
import { displayKind, inputsAreMadeUp, originsVisible, PLAYGROUND_SESSION_ID } from './scene-info.ts'

/** Proportional stand-in: 0.55 em per character. */
const measure: MeasureFn = (text, px) => text.length * px * 0.55

const ITEMS: ReadoutInput[] = [
  { label: 'Session duration', value: '336 s' },
  { label: 'Dwell ratio', value: '0.525' },
  { label: 'Average flow', value: 'not measured' },
  { label: 'Exit speed at peak (modeled)', value: glue('0.887 to 1.2 m/s'), priority: 1 },
  { label: 'Urine colour', value: glue('not measured (default shown)'), priority: 1 },
  { label: 'Stool mass band (modeled)', value: glue('80 to 180 g'), priority: 1 },
  { label: 'Extrusion speed (modeled)', value: glue('1 to 3 cm/s'), priority: 1 },
  { label: 'Stool length (modeled)', value: glue('12.6 to 28.3 cm'), priority: 1 },
]

function spec(width: number, height: number, extra: Partial<ReadoutSpec> = {}): ReadoutSpec {
  return {
    width,
    height,
    maxFontPx: 14,
    minFontPx: 9,
    lineHeight: 1.25,
    rowGap: 0.5,
    valueGap: 0.8,
    measureLabel: measure,
    measureValue: measure,
    ...extra,
  }
}

const words = (s: string) => s.split(GLUE).join(' ').split(/\s+/).filter(Boolean)

describe('wrapWords', () => {
  it('never drops or shortens anything, even for words wider than the line', () => {
    for (const w of [10, 25, 40, 60, 120, 400]) {
      const text = 'Stool length (modeled): 12.6 to 28.3 cm supercalifragilisticexpialidocious'
      const lines = wrapWords(text, w, 10, measure)
      expect(lines.join(' ').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''))
      for (const l of lines) expect(l).not.toMatch(/(…|\.\.\.)$/)
    }
  })

  it('keeps glued text on one line when it fits and gives the spaces back', () => {
    const lines = wrapWords(`Stool length (modeled): ${glue('12.6 to 28.3 cm')}`, 120, 10, measure)
    expect(lines).toContain('12.6 to 28.3 cm')
    expect(lines.join('')).not.toContain(GLUE)
  })
})

describe('fitFontSize', () => {
  it('returns the largest size that fits, or the floor', () => {
    expect(fitFontSize('abcdefghij', 1000, 14, 8, measure)).toBe(14)
    const f = fitFontSize('abcdefghij', 50, 14, 6, measure)
    expect(measure('abcdefghij', f)).toBeLessThanOrEqual(50)
    expect(fitFontSize('abcdefghij', 1, 14, 8, measure)).toBe(8)
  })
})

describe('planReadouts', () => {
  it('never returns a row that drops "(modeled)", a band end or any word', () => {
    for (let width = 40; width <= 420; width += 17) {
      for (const height of [30, 60, 120, 240, 600]) {
        const plan = planReadouts(ITEMS, spec(width, height))
        expect(plan.fontPx).toBeGreaterThanOrEqual(9)
        expect(plan.height).toBeLessThanOrEqual(height + 1e-9)
        for (const row of plan.rows) {
          const item = ITEMS[row.index]!
          const label = row.labelLines.join(' ')
          const value = row.valueLines.join(' ')
          expect(words(label)).toEqual(words(item.label))
          expect(words(value)).toEqual(words(item.value))
          for (const l of [...row.labelLines, ...row.valueLines]) expect(l).not.toMatch(/(…|\.\.\.)\s*$/)
          if (item.label.includes('(modeled)') && width >= 120) expect(row.labelLines.some((l) => l.includes('(modeled)'))).toBe(true)
        }
        // whatever is left out is counted, in words, on screen
        if (plan.hidden > 0 && plan.moreLines.length > 0) {
          expect(plan.moreLines.join(' ')).toBe(moreInListText(plan.hidden))
        }
        expect(plan.rows.length + plan.hidden).toBe(ITEMS.length)
      }
    }
  })

  it('keeps a band on one line when the panel is wide enough', () => {
    const plan = planReadouts(ITEMS, spec(160, 1000))
    const row = plan.rows.find((r) => ITEMS[r.index]!.label === 'Stool length (modeled)')!
    expect(row.valueLines).toEqual(['12.6 to 28.3 cm'])
  })

  it('wraps a long label instead of shortening it', () => {
    const row = layoutRow({ label: 'Exit speed at peak (modeled)', value: '0.887 to 1.2 m/s' }, 0, 10, spec(150, 100))
    expect(row.lines).toBeGreaterThan(1)
    expect(row.labelLines.join(' ')).toBe('Exit speed at peak (modeled)')
  })

  it('shrinks within the floor before leaving rows out', () => {
    const roomy = planReadouts(ITEMS, spec(300, 1000))
    expect(roomy.fontPx).toBe(14)
    expect(roomy.hidden).toBe(0)
    const tight = planReadouts(ITEMS, spec(300, 110))
    expect(tight.fontPx).toBeGreaterThanOrEqual(9)
    const all = planReadouts(ITEMS, spec(300, 8 * 9 * 1.25 + 7 * 4.5))
    expect(all.hidden).toBe(0)
    expect(all.fontPx).toBe(9)
  })

  it('leaves out session-wide rows before rows of the event on screen, with a "+N more" line', () => {
    const plan = planReadouts(ITEMS, spec(300, 70))
    expect(plan.hidden).toBeGreaterThan(0)
    expect(plan.moreLines.join(' ')).toBe(`+${plan.hidden} more in the list below`)
    const kept = plan.rows.map((r) => ITEMS[r.index]!)
    if (kept.length > 0 && plan.hidden >= 3) for (const k of kept) expect(k.priority).toBe(1)
  })
})

describe('panel collapse threshold', () => {
  it('collapses the in-canvas readout panel below 520 CSS px', () => {
    expect(READOUT_PANEL_MIN_WIDTH).toBe(520)
    expect(readoutsCollapsed(320)).toBe(true)
    expect(readoutsCollapsed(519.9)).toBe(true)
    expect(readoutsCollapsed(520)).toBe(false)
    expect(readoutsCollapsed(1920)).toBe(false)
    expect(readoutsCollapsed(Number.NaN)).toBe(true)
  })
})

describe('scene facts', () => {
  const script = {
    sessionId: 'x',
    events: [
      { kind: 'urine', t0: 2, t1: 10 },
      { kind: 'stool', t0: 20, t1: 30 },
    ],
  } as never

  it('shows an origin marker only before its event, never over the stream, the body or the wrap-up', () => {
    expect(originsVisible(script, { t: 0, bodies: [] })).toEqual({ urine: true, stool: true })
    expect(originsVisible(script, { t: 5, bodies: [] })).toEqual({ urine: false, stool: true })
    expect(originsVisible(script, { t: 15, bodies: [{ attached: true } as never] })).toEqual({ urine: false, stool: false })
    expect(originsVisible(script, { t: 25, bodies: [] })).toEqual({ urine: false, stool: false })
    expect(originsVisible(script, { t: 40, bodies: [] })).toEqual({ urine: false, stool: false })
  })

  it('never labels made-up playground inputs as measured, and unknown kinds as modeled', () => {
    expect(inputsAreMadeUp({ sessionId: PLAYGROUND_SESSION_ID })).toBe(true)
    expect(inputsAreMadeUp({ sessionId: 'SE-abc' })).toBe(false)
    expect(displayKind('measured', true)).toBe('input')
    expect(displayKind('measured', false)).toBe('measured')
    expect(displayKind('derived', true)).toBe('derived')
    expect(displayKind('speculative', false)).toBe('modeled')
  })
})
