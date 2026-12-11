import { describe, expect, it } from 'vitest'
import {
  EMPTY,
  MISSING,
  NON_STRING_SERIES,
  SCRUBBED,
  WITHHELD_VALUE,
  collectIds,
  collectInsightTexts,
  createGuard,
  scrubReport,
} from './redact.ts'

describe('name guard', () => {
  it('passes plain key and series names through unchanged', () => {
    const guard = createGuard([])
    for (const name of ['urine.volume', 'bathroom-habits.total-session-time-s', 'gut_health', 'firmwareVersion', 'v2']) {
      expect(guard.name(name)).toBe(name)
    }
    expect(guard.withheldNames()).toBe(0)
  })

  it('withholds names that look like values, dates or ids', () => {
    const guard = createGuard([])
    const withheld = ['287.53', '2026-11-03T07:15:22Z', 'bloating after dinner', 'a|b', 'k1762154122', '', 'x'.repeat(80)]
    const labels = withheld.map((name) => guard.name(name))
    for (const [i, text] of labels.entries()) expect(text).toBe(`(name withheld ${i + 1})`)
    expect(guard.withheldNames()).toBe(withheld.length)
  })

  it('gives the same placeholder to the same name and different ones to different names', () => {
    const guard = createGuard([])
    expect(guard.name('12345678')).toBe(guard.name('12345678'))
    expect(guard.name('12345678')).not.toBe(guard.name('87654321'))
    expect(guard.withheldNames()).toBe(2)
  })

  it('withholds a name that is or contains a known id, in any case', () => {
    const guard = createGuard(['sess_alpha', 'ab'])
    expect(guard.name('sess_alpha')).toBe('(name withheld 1)')
    expect(guard.name('prefix.SESS_ALPHA.suffix')).toBe('(name withheld 2)')
    expect(guard.name('ab')).toBe('(name withheld 3)')
    // A short id is matched exactly only, so ordinary names that contain it survive.
    expect(guard.name('table')).toBe('table')
  })

  it('keeps the internal placeholder for rows without a series name', () => {
    expect(createGuard([]).name(NON_STRING_SERIES)).toBe(NON_STRING_SERIES)
  })
})

describe('category guard', () => {
  it('lowercases and trims plain tokens', () => {
    const guard = createGuard([])
    expect(guard.category('THRONE_DEVICE')).toBe('throne_device')
    expect(guard.category(' Sinking ')).toBe('sinking')
    expect(guard.category('after-lunch')).toBe('after-lunch')
    expect(guard.withheldValues()).toBe(0)
  })

  it('never returns a number, a sentence-length string or an id', () => {
    const guard = createGuard(['sess_alpha'])
    const values = ['287.53', '350', 'felt unwell', 'a-rather-long-hyphenated-free-text-tag', 'sess_alpha', 'v12345', 'né']
    for (const value of values) expect(guard.category(value)).toBe(WITHHELD_VALUE)
    expect(guard.withheldValues()).toBe(values.length)
  })

  it('labels missing and empty values', () => {
    const guard = createGuard([])
    expect(guard.category(undefined)).toBe(MISSING)
    expect(guard.category(42)).toBe(MISSING)
    expect(guard.category('  ')).toBe(EMPTY)
  })
})

describe('collectors', () => {
  it('finds ids in sessions, index keys and index summaries, tolerating junk', () => {
    const ids = collectIds(
      [{ id: 's1', userId: 'u1' }, null, 'junk', { id: 7 }],
      { userId: 'u2', sessions: { s2: { summary: { id: 's3', userId: 'u3' } }, s4: null } },
    )
    expect([...ids].sort()).toEqual(['s1', 's2', 's3', 's4', 'u1', 'u2', 'u3'])
    expect(collectIds([], null)).toEqual([])
    expect(collectIds([], { sessions: 'nope' })).toEqual([])
  })

  it('collects insight sentences but not single words', () => {
    const texts = collectInsightTexts([
      { insights: { title: 'Sessions', hydration: 'You were well hydrated this morning.' } },
      { insights: 'nope' },
      null,
    ])
    expect(texts).toEqual(['You were well hydrated this morning.'])
  })
})

describe('scrubReport', () => {
  it('leaves an ordinary report untouched', () => {
    const report = '- Month range: 2026-11 to 2026-12\n| `urine.volume` | 1e2 to 1e3: 75.0% (3) |'
    expect(scrubReport(report, ['sess_alpha_7f3a9c21'])).toEqual({ text: report, removed: 0 })
  })

  it('removes known sensitive strings and counts them', () => {
    const result = scrubReport('id sess_alpha_7f3a9c21 and again sess_alpha_7f3a9c21', ['sess_alpha_7f3a9c21'])
    expect(result.text).toBe(`id ${SCRUBBED} and again ${SCRUBBED}`)
    expect(result.removed).toBe(2)
  })

  it('removes any full date or time of day, known or not', () => {
    const result = scrubReport('at 2026-11-03T07:15:22.250Z, on 2026-11-04, around 06:02:11', [])
    expect(result.text).toBe(`at ${SCRUBBED}, on ${SCRUBBED}, around ${SCRUBBED}`)
    expect(result.removed).toBe(3)
  })

  it('ignores strings too short to be told apart from report text', () => {
    expect(scrubReport('Sessions: 12', ['12', 'Session']).removed).toBe(0)
  })
})
