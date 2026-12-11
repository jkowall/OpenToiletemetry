import { describe, expect, it } from 'vitest'
import { SERIES_PARSE } from '../contracts/throne.ts'
import type { SeriesParse } from '../contracts/throne.ts'
import { classifyValue, failsParseRule, jsonShape, timestampFormat } from './classify.ts'

const label = (value: unknown, rule?: SeriesParse): string => classifyValue(value, rule).label

describe('classifyValue', () => {
  it('names each format class', () => {
    expect(label('287')).toBe('integer')
    expect(label('-3')).toBe('integer')
    expect(label('287.53')).toBe('decimal')
    expect(label('1.5e3')).toBe('decimal')
    expect(label('#E8D87A')).toBe("hex colour with '#', 6 digits")
    expect(label('#abc')).toBe("hex colour with '#', 3 digits")
    expect(label('e8d87a')).toBe("hex colour without '#', 6 digits")
    expect(label('medium')).toBe('class token')
    expect(label('TRUE')).toBe('boolean')
    expect(label('{"gain":1.5}')).toBe('JSON object')
    expect(label('["a","b"]')).toBe('JSON array')
    expect(label('bloating after dinner')).toBe('free text')
    expect(label('')).toBe('empty')
    expect(label('   ')).toBe('empty')
    expect(label('2026-11-03T07:15:22Z')).toBe('timestamp')
    expect(label('2026-11-03')).toBe('date')
    expect(label('850 mOsm/kg')).toBe('number with unit, sign or separators')
    expect(label('1,234')).toBe('number with unit, sign or separators')
    expect(label('{not json')).toBe('free text')
  })

  it('reports the JS type of values that are not strings', () => {
    expect(label(12)).toBe('non-string (number)')
    expect(label(null)).toBe('non-string (null)')
    expect(label(undefined)).toBe('non-string (absent)')
    expect(label(['x'])).toBe('non-string (array)')
  })

  it('uses the colour rule only to settle six bare hexadecimal digits', () => {
    expect(label('123456')).toBe('integer')
    expect(label('123456', 'hex')).toBe("hex colour without '#', 6 digits")
    expect(label('decade')).toBe('class token')
    expect(label('decade', 'hex')).toBe("hex colour without '#', 6 digits")
    expect(label('850', 'hex')).toBe('integer')
  })

  it('exposes the number only for numeric classes', () => {
    expect(classifyValue('287.53').numeric).toBe(287.53)
    expect(classifyValue('medium').numeric).toBeNull()
    expect(classifyValue('1e999').numeric).toBeNull()
  })
})

describe('failsParseRule', () => {
  const fails = (series: string, value: unknown): boolean => {
    const rule = SERIES_PARSE[series]
    if (rule === undefined) throw new Error(`no rule for ${series}`)
    return failsParseRule(series, rule, value)
  }

  it('decimal: empty, text and non-finite values fail', () => {
    expect(fails('urine.volume', '287.53')).toBe(false)
    expect(fails('urine.volume', ' 287.53 ')).toBe(false)
    expect(fails('urine.volume', '')).toBe(true)
    expect(fails('urine.volume', '287 mL')).toBe(true)
    expect(fails('urine.volume', '1e999')).toBe(true)
    expect(fails('urine.volume', 287.53)).toBe(true)
  })

  it('count: only safe non-negative integers pass', () => {
    expect(fails('bss', '4')).toBe(false)
    expect(fails('bss', '4.0')).toBe(true)
    expect(fails('bss', '-1')).toBe(true)
    expect(fails('bss', '99999999999999999999')).toBe(true)
  })

  it('micros and seconds: negatives fail', () => {
    expect(fails('active-time.pee', '20500000')).toBe(false)
    expect(fails('active-time.pee', '-1')).toBe(true)
    expect(fails('poo.time-to-first-evacuation', '45.5')).toBe(false)
    expect(fails('poo.time-to-first-evacuation', 'soon')).toBe(true)
  })

  it('class: accepts the documented tokens and obvious variants, any case', () => {
    expect(fails('poo.buoyancy', 'Sinking')).toBe(false)
    expect(fails('poo.buoyancy', 'float')).toBe(false)
    expect(fails('poo.buoyancy', 'medium')).toBe(true)
    expect(fails('poo.volume', ' L ')).toBe(false)
    expect(fails('poo.volume', 'huge')).toBe(true)
    expect(fails('poo.diameter', '3.5')).toBe(true)
  })

  it('hex: #rrggbb, rrggbb and #rgb pass, other lengths fail', () => {
    expect(fails('urine.color.avg', '#E8D87A')).toBe(false)
    expect(fails('urine.color.avg', 'e8d87a')).toBe(false)
    expect(fails('urine.color.avg', '#abc')).toBe(false)
    expect(fails('urine.color.avg', 'abc')).toBe(true)
    expect(fails('urine.color.avg', '#e8d87aff')).toBe(true)
    expect(fails('urine.color.avg', 'yellow')).toBe(true)
  })

  it('text: any string passes', () => {
    expect(fails('user-input.symptoms', '')).toBe(false)
    expect(fails('user-input.symptoms', 'anything at all')).toBe(false)
    expect(fails('user-input.symptoms', 5)).toBe(true)
  })
})

describe('jsonShape', () => {
  const open = { showKeys: true, name: (raw: string) => raw }

  it('describes keys and value types without any value', () => {
    expect(jsonShape({ gain: 1.5, ok: true }, open)).toBe('{gain: number, ok: boolean}')
    expect(jsonShape(['a', 'b'], open)).toBe('[string]')
    expect(jsonShape([1, 'a', null], open)).toBe('[null or number or string]')
    expect(jsonShape({ list: [{ a: 1 }] }, open)).toBe('{list: [{...}]}')
    expect(jsonShape([], open)).toBe('[]')
    expect(jsonShape({}, open)).toBe('{}')
  })

  it('can withhold key names', () => {
    expect(jsonShape({ secretSymptom: true, another: false }, { ...open, showKeys: false })).toBe('{2 keys: boolean}')
  })

  it('passes key names through the supplied sanitiser and caps long objects', () => {
    const shape = jsonShape({ a: 1 }, { showKeys: true, name: () => '(name withheld 1)' })
    expect(shape).toBe('{(name withheld 1): number}')
    const wide = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${String(i).padStart(2, '0')}`, i]))
    expect(jsonShape(wide, open)).toContain('+3 more')
  })
})

describe('timestampFormat', () => {
  it('describes zone style and precision', () => {
    expect(timestampFormat('2026-11-03T07:15:22Z')).toBe("RFC 3339, UTC 'Z', whole seconds")
    expect(timestampFormat('2026-11-03T07:15:22.250Z')).toBe("RFC 3339, UTC 'Z', 3 fractional digits")
    expect(timestampFormat('2026-11-03T07:15:22+01:00')).toBe('RFC 3339, numeric offset, whole seconds')
    expect(timestampFormat('2026-11-03T07:15')).toBe('RFC 3339, no zone, no seconds')
  })

  it('names what it cannot parse without echoing it', () => {
    expect(timestampFormat('2026-11-03')).toBe('date only')
    expect(timestampFormat('1762154122')).toBe('digits only')
    expect(timestampFormat('last tuesday')).toBe('unrecognised text')
    expect(timestampFormat('')).toBe('empty')
    expect(timestampFormat(undefined)).toBe('absent')
    expect(timestampFormat(null)).toBe('non-string (null)')
    expect(timestampFormat(1762154122)).toBe('non-string (number)')
  })
})
