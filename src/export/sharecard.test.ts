import { describe, expect, it } from 'vitest'
import type { HudItem } from '../contracts/script.ts'
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../contracts/legal.ts'
import { compilePlayground } from '../ui-core/replay/compile.ts'
import {
  ATTRIBUTION,
  CARD_TAG_TEXT,
  cardInputsMadeUp,
  cardTag,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
  fitContain,
  fitText,
  layoutShareCard,
  selectHeadlines,
  REPLAY_INTERVAL_HUD_ID,
  shareCardAltText,
  shareCardDisclaimer,
  tagFor,
  wrapText,
} from './sharecard.ts'
import { fakeScript } from './testing.ts'

/** The replay disclaimer as src/script builds it. */
const DISCLAIMER = `${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`

const item = (id: string, kind: string, value: string, unit = '', label = id): HudItem => ({ id, label, value, unit, kind: kind as HudItem['kind'] })
const inside = (r: { x: number; y: number; w: number; h: number }, W: number, H: number) => r.x >= 0 && r.y >= 0 && r.x + r.w <= W + 1e-6 && r.y + r.h <= H + 1e-6
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe('layoutShareCard', () => {
  it('is 1200x630 with every block on the card and nothing overlapping', () => {
    const l = layoutShareCard()
    expect([l.width, l.height]).toEqual([SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT])
    const blocks = [l.frameArea, l.disclaimer, l.footer, ...l.tiles]
    for (const b of blocks) expect(inside(b, l.width, l.height)).toBe(true)
    for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) expect(overlap(blocks[i]!, blocks[j]!)).toBe(false)
    expect(l.tiles).toHaveLength(4)
  })
  it('scales to other sizes and tile counts', () => {
    const l = layoutShareCard(600, 315, 2)
    expect(l.tiles).toHaveLength(2)
    for (const b of [l.frameArea, l.disclaimer, l.footer, ...l.tiles]) expect(inside(b, 600, 315)).toBe(true)
  })
})

describe('layoutShareCard with a DEMO stamp', () => {
  it('keeps the stamp clear of the disclaimer text, the frame, the tiles and the footer', () => {
    const l = layoutShareCard(SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT, 4, true)
    expect(l.stamp).not.toBeNull()
    const stamp = l.stamp!
    expect(inside(stamp, l.width, l.height)).toBe(true)
    for (const b of [l.disclaimerText, l.frameArea, l.footer, ...l.tiles]) expect(overlap(stamp, b)).toBe(false)
    expect(l.disclaimerText.w).toBeLessThan(l.disclaimer.w)
  })
  it('has no stamp and the full text width for real data', () => {
    const l = layoutShareCard()
    expect(l.stamp).toBeNull()
    expect(l.disclaimerText).toEqual(l.disclaimer)
  })
})

describe('fitText', () => {
  const measureAt = (s: string, px: number) => s.length * px * 0.5
  const text = DISCLAIMER
  it('keeps the largest size that fits and never drops a word', () => {
    const r = fitText(text, 300, 60, measureAt, [16, 14, 12, 10])
    expect(r.lines.length * r.lineHeight).toBeLessThanOrEqual(60)
    expect(r.lines.join(' ')).toBe(text)
    expect(r.px).toBeLessThan(16)
  })
  it('keeps every line at the smallest size when nothing fits', () => {
    const r = fitText(text, 100, 10, measureAt, [16, 10])
    expect(r.px).toBe(10)
    expect(r.lines.join(' ')).toBe(text)
    expect(r.lines.join(' ')).not.toContain('...')
  })
  it('fits the real disclaimer at full size on the 1200x630 demo card', () => {
    // about 0.5 em per character is a generous estimate for a system sans-serif
    const l = layoutShareCard(SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT, 4, true)
    expect(fitText(shareCardDisclaimer(text), l.disclaimerText.w, l.disclaimerText.h, measureAt, [16, 12]).px).toBe(16)
    // the full replay disclaimer would fit too, in case a script carries different wording
    expect(fitText(text, l.disclaimerText.w, l.disclaimerText.h, measureAt, [16, 12]).lines.join(' ')).toBe(text)
  })
})

describe('shareCardAltText', () => {
  it('lists the headlines with their tags, the disclaimer and the attribution, and no id or date', () => {
    const script = fakeScript({
      demo: true,
      sessionId: 'synthetic-session-2026-01-02',
      hud: [item('vol', 'measured', '250', 'mL', 'Void volume'), item('len', 'modeled', '12 to 18', 'cm', 'Stool length (modeled)')],
    })
    const alt = shareCardAltText(script)
    expect(alt).toContain('Demo data.')
    expect(alt).toContain('Void volume: 250 mL (measured).')
    expect(alt).toContain('Stool length (modeled): 12 to 18 cm (modeled).')
    expect(alt).toContain(script.disclaimer)
    expect(alt).toContain(ATTRIBUTION)
    expect(alt).not.toContain('synthetic-session')
    expect(alt).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})

describe('share card for made-up inputs (the what-if playground)', () => {
  it('never labels a playground value measured, in the alt text or in the tile tag', () => {
    const r = compilePlayground({}, [])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const script = r.script
    expect(cardInputsMadeUp(script)).toBe(true)
    const headlines = selectHeadlines(script.hud)
    expect(headlines.some((h) => h.tag === 'measured')).toBe(true)
    // the tile tag is what the canvas paints (upper-cased) and colours
    for (const h of headlines) expect(cardTag(h.tag, true)).not.toBe('measured')
    const alt = shareCardAltText(script)
    expect(alt).toContain('Made-up inputs, not measured data.')
    expect(alt).toContain('(made-up input)')
    expect(alt).not.toContain('(measured)')
  })
  it('keeps measured for device data and for scripts without the made-up marker', () => {
    expect(cardTag('measured', false)).toBe('measured')
    expect(cardTag('derived', true)).toBe('derived')
    expect(cardTag('modeled', true)).toBe('modeled')
    expect(CARD_TAG_TEXT[cardTag('measured', true)]).toBe('made-up input')
    expect(cardInputsMadeUp({ inputSource: 'device', sessionId: 'playground-what-if' })).toBe(false)
    expect(cardInputsMadeUp({ sessionId: 'playground-what-if' })).toBe(true)
    expect(cardInputsMadeUp({ sessionId: 'SE-1' })).toBe(false)
    const alt = shareCardAltText(fakeScript({ inputSource: 'device', hud: [item('vol', 'measured', '250', 'mL', 'Void volume')] }))
    expect(alt).toContain('Void volume: 250 mL (measured).')
    expect(alt).not.toContain('Made-up')
  })
})

describe('fitContain', () => {
  it('letterboxes a wide frame and centres it', () => {
    const r = fitContain(960, 540, { x: 10, y: 10, w: 400, h: 400 })
    expect(r.w).toBe(400)
    expect(r.h).toBeCloseTo(225, 6)
    expect(r.y).toBeCloseTo(10 + (400 - 225) / 2, 6)
  })
  it('falls back to the box for an empty source', () => {
    expect(fitContain(0, 0, { x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 })
  })
})

describe('selectHeadlines', () => {
  const hud = [
    item('a', 'modeled', '0.9 to 1.3', 'cm'),
    item('b', 'derived', '312', 'mL'),
    item('c', 'measured', 'not measured'),
    item('d', 'measured', '41', 's'),
    item('e', 'measured', ''),
    item('b', 'measured', 'dup'),
    item('f', 'derived', '7'),
    item('g', 'measured', '3'),
  ]
  it('orders measured, derived, modeled and keeps text and units', () => {
    const h = selectHeadlines(hud)
    expect(h.map((x) => x.id)).toEqual(['d', 'g', 'b', 'f'])
    expect(h.map((x) => x.text)).toEqual(['41 s', '3', '312 mL', '7'])
    expect(h.map((x) => x.tag)).toEqual(['measured', 'measured', 'derived', 'derived'])
  })
  it('skips empty values, "not measured" placeholders and duplicate ids, and honours max', () => {
    expect(selectHeadlines(hud, 10).map((x) => x.id)).toEqual(['d', 'g', 'b', 'f', 'a'])
    expect(selectHeadlines(hud, 0)).toEqual([])
  })
  it('skips a placeholder with a note, such as a modeled stream\'s volume (review of 2026-12-11)', () => {
    const h = selectHeadlines([
      item('urine.volume', 'derived', 'not measured (stream modeled)', ''),
      item('urine.flow.max', 'derived', 'not measured (default shape)', ''),
      item('x', 'derived', 'Not available'),
      item('y', 'modeled', 'unavailable (no data)'),
      item('urine.active_time', 'measured', '20', 's'),
    ])
    expect(h.map((x) => x.id)).toEqual(['urine.active_time'])
    // a value that only mentions the words later is not a placeholder
    expect(selectHeadlines([item('cls', 'derived', 'medium, not measured twice')]).map((x) => x.id)).toEqual(['cls'])
  })
  it('puts numbers before words inside a kind, and keeps the modeled band as given', () => {
    const h = selectHeadlines([item('cls', 'measured', 'medium'), item('vol', 'measured', '250', 'mL'), item('len', 'modeled', '12 to 18', 'cm')])
    expect(h.map((x) => x.id)).toEqual(['vol', 'cls', 'len'])
    expect(h[2]).toMatchObject({ text: '12 to 18 cm', tag: 'modeled' })
  })
  it('never picks the replay interval row, which has no band (honesty-F2)', () => {
    const h = selectHeadlines([item(REPLAY_INTERVAL_HUD_ID, 'modeled', '12', 's'), item('len', 'modeled', '12 to 18', 'cm')])
    expect(h.map((x) => x.id)).toEqual(['len'])
  })
  it('shows an unknown kind as modeled', () => {
    expect(tagFor('mystery')).toBe('modeled')
    expect(selectHeadlines([item('x', 'mystery', '1')])[0]!.tag).toBe('modeled')
  })
  it('never fails on an empty hud', () => {
    expect(selectHeadlines([])).toEqual([])
  })
})

describe('wrapText', () => {
  const measure = (s: string) => s.length * 10
  it('wraps greedily', () => {
    expect(wrapText('aaa bbb ccc ddd', 70, measure)).toEqual(['aaa bbb', 'ccc ddd'])
  })
  it('truncates with an ellipsis at maxLines', () => {
    expect(wrapText('aaa bbb ccc ddd eee', 70, measure, 2)).toEqual(['aaa bbb', 'ccc ddd...'])
  })
  it('keeps an over-long word whole and handles empty text', () => {
    expect(wrapText('abcdefghijkl x', 50, measure)).toEqual(['abcdefghijkl', 'x'])
    expect(wrapText('', 50, measure)).toEqual([])
  })
})

describe('attribution', () => {
  it('takes the non-affiliation line from legal.ts, names all four parties, no em dash (HON-06)', () => {
    expect(ATTRIBUTION).toBe(`OpenToiletemetry. ${NON_AFFILIATION_SHORT}`)
    for (const party of ['Throne Science', 'OpenTelemetry', 'CNCF', 'Linux Foundation']) expect(ATTRIBUTION).toContain(party)
    expect(ATTRIBUTION).not.toContain(String.fromCharCode(0x2014))
  })
  it('does not repeat the non-affiliation line in the disclaimer block, and is never blank', () => {
    expect(shareCardDisclaimer(DISCLAIMER)).toBe(RECONSTRUCTION_NOTE)
    expect(shareCardDisclaimer('')).toBe(RECONSTRUCTION_NOTE)
    expect(shareCardDisclaimer('Made-up inputs.')).toBe('Made-up inputs.')
    const alt = shareCardAltText(fakeScript({ disclaimer: DISCLAIMER }))
    expect(alt.split(NON_AFFILIATION_SHORT)).toHaveLength(2)
    expect(alt).toContain(RECONSTRUCTION_NOTE)
  })
  it('fits the attribution on the footer of the 1200x630 card at full size', () => {
    const l = layoutShareCard(SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT, 4, true)
    const measureAt = (s: string, px: number) => s.length * px * 0.5
    const fit = fitText(ATTRIBUTION, l.footer.w, l.footer.h, measureAt, [16, 12], 1.25)
    expect(fit.px).toBe(16)
    expect(fit.lines).toEqual([ATTRIBUTION])
  })
})

describe('selectHeadlines mixes event groups', () => {
  it('shows urine and stool numbers on a combined session instead of four urine values', () => {
    const hud = [
      item('session.duration', 'measured', '103', 's'),
      item('stool.time_to_first', 'measured', '82', 's'),
      item('urine.volume', 'measured', '250', 'mL'),
      item('urine.flow.avg', 'measured', '12.5', 'mL/s'),
      item('urine.flow.max', 'measured', '19.6', 'mL/s'),
      item('stool.bristol', 'measured', '4'),
      item('stool.diameter.class', 'measured', 'medium'),
      item('stool.length', 'modeled', '22', 'cm'),
    ]
    expect(selectHeadlines(hud).map((h) => h.id)).toEqual(['session.duration', 'stool.time_to_first', 'urine.volume', 'stool.bristol'])
  })
  it('keeps the plain order for a urine-only session', () => {
    const hud = [
      item('session.duration', 'measured', '31', 's'),
      item('urine.volume', 'measured', '420', 'mL'),
      item('urine.flow.avg', 'measured', '15.0', 'mL/s'),
      item('urine.flow.max', 'measured', '23.6', 'mL/s'),
    ]
    expect(selectHeadlines(hud).map((h) => h.id)).toEqual(['session.duration', 'urine.volume', 'urine.flow.avg', 'urine.flow.max'])
  })
  it('never lets a modeled value jump ahead of a measured one to add variety', () => {
    const hud = [item('urine.volume', 'measured', '250', 'mL'), item('urine.flow.avg', 'measured', '12', 'mL/s'), item('stool.length', 'modeled', '22', 'cm')]
    expect(selectHeadlines(hud, 2).map((h) => h.id)).toEqual(['urine.volume', 'urine.flow.avg'])
  })
})
