/**
 * I5: ordering uses full-precision RFC 3339 instants, never the raw string (gate2-22).
 */
import { describe, expect, it } from 'vitest'
import { compareInstants, compareTimestamps, parseInstant, sameInstant } from './instant.ts'

function sorted(list: string[]): string[] {
  return [...list].sort(compareTimestamps)
}

describe('RFC 3339 instants at full precision (I5, gate2-22)', () => {
  it('gate2-22: sub-millisecond instants sort forwards, whatever the width of the fraction', () => {
    expect(sorted(['2026-01-01T00:00:00.0001Z', '2026-01-01T00:00:00Z'])).toEqual([
      '2026-01-01T00:00:00Z',
      '2026-01-01T00:00:00.0001Z',
    ])
    expect(sorted(['2026-01-02T00:00:00.1234Z', '2026-01-02T00:00:00.123Z'])).toEqual([
      '2026-01-02T00:00:00.123Z',
      '2026-01-02T00:00:00.1234Z',
    ])
    // Date.parse cannot tell any of these apart; the raw string would order them wrongly.
    expect(Date.parse('2026-01-01T00:00:00.0001Z')).toBe(Date.parse('2026-01-01T00:00:00Z'))
    expect(
      sorted([
        '2026-01-01T00:00:00.000000002Z',
        '2026-01-01T00:00:00.1Z',
        '2026-01-01T00:00:00.09Z',
        '2026-01-01T00:00:00.000000001Z',
        '2026-01-01T00:00:00.10000001Z',
      ]),
    ).toEqual([
      '2026-01-01T00:00:00.000000001Z',
      '2026-01-01T00:00:00.000000002Z',
      '2026-01-01T00:00:00.09Z',
      '2026-01-01T00:00:00.1Z',
      '2026-01-01T00:00:00.10000001Z',
    ])
  })

  it('trailing zeros and different spellings of one instant compare as equal', () => {
    for (const [a, b] of [
      ['2026-01-01T00:00:00Z', '2026-01-01T00:00:00.000Z'],
      ['2026-01-01T00:00:00.5Z', '2026-01-01T00:00:00.500000Z'],
      ['2026-01-01T01:00:00.25+01:00', '2026-01-01T00:00:00.250Z'],
      ['2026-01-01T00:00:00z', '2025-12-31T19:00:00-05:00'],
      ['2026-01-01t00:00:00Z', '2026-01-01 00:00:00Z'],
    ] as const) {
      expect(compareTimestamps(a, b), a + ' vs ' + b).toBe(0)
      expect(sameInstant(a, b)).toBe(true)
    }
    expect(sameInstant('2026-01-01T00:00:00Z', '2026-01-01T00:00:00.0001Z')).toBe(false)
    expect(sameInstant('garbage', 'garbage')).toBe(true)
    expect(sameInstant('garbage', 'other garbage')).toBe(false)
    expect(sameInstant('2026-01-01T00:00:00Z', undefined)).toBe(false)
  })

  it('offsets are applied before comparing, and seconds decide before fractions', () => {
    expect(compareTimestamps('2026-01-01T00:00:00.9Z', '2026-01-01T00:00:01.1Z')).toBeLessThan(0)
    expect(compareTimestamps('2026-01-01T02:00:00+02:00', '2026-01-01T00:00:00.5Z')).toBeLessThan(0)
    expect(compareTimestamps('1969-12-31T23:59:59.9Z', '1970-01-01T00:00:00Z')).toBeLessThan(0)
    expect(parseInstant('1970-01-01T00:00:00Z')).toEqual({ seconds: 0, fraction: '' })
    expect(parseInstant('1969-12-31T23:59:59.25Z')).toEqual({ seconds: -1, fraction: '25' })
    // Years below 100 are years, not offsets from 1900.
    expect(parseInstant('0001-01-01T00:00:00Z')!.seconds).toBe(-62135596800)
  })

  it('what does not parse is null, sorts after every valid instant, and never throws', () => {
    for (const bad of ['', 'nope', '2026-02-31T00:00:00Z', '2026-13-01T00:00:00Z', '2026-01-01T25:00:00Z', 42, null, undefined, {}]) {
      expect(parseInstant(bad), JSON.stringify(bad)).toBeNull()
    }
    expect(compareTimestamps('nope', '2026-01-01T00:00:00Z')).toBeGreaterThan(0)
    expect(compareTimestamps('2026-01-01T00:00:00Z', 'nope')).toBeLessThan(0)
    expect(compareTimestamps('nope', 'also nope')).toBe(0)
    // A bare date is not RFC 3339; it is read as midnight UTC on every host.
    expect(parseInstant('2026-01-01')).toEqual({ seconds: Date.UTC(2026, 0, 1) / 1000, fraction: '' })
    expect(parseInstant('2026-02-30')).toBeNull()
  })

  it('release-S9: a date-time without a zone is not an instant, whatever the host time zone', () => {
    const saved = process.env.TZ
    try {
      const seen: unknown[] = []
      for (const tz of ['UTC', 'America/New_York', 'Asia/Kolkata']) {
        process.env.TZ = tz
        seen.push([
          parseInstant('2026-06-01T10:00:00'),
          sameInstant('2026-06-01T10:00:00', '2026-06-01T10:00:00Z'),
          compareTimestamps('2026-06-01T10:00:00', '2026-06-01T09:00:00Z'),
          parseInstant('June 1, 2026 10:00'),
        ])
      }
      // Same answer on every host: not parseable, not the same instant, sorts last.
      for (const s of seen) expect(s).toEqual([null, false, 1, null])
      // An identical string is still the same value.
      expect(sameInstant('2026-06-01T10:00:00', '2026-06-01T10:00:00')).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.TZ
      else process.env.TZ = saved
    }
  })

  it('the order is a total order on random instants (seeded)', () => {
    let seed = 0x5eed
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const items: { text: string; nanos: bigint }[] = []
    for (let i = 0; i < 400; i++) {
      const second = Math.floor(rnd() * 3)
      const digits = Math.floor(rnd() * 10)
      let fraction = ''
      for (let k = 0; k < digits; k++) fraction += String(Math.floor(rnd() * 10))
      const nanos = BigInt(second) * 1_000_000_000n + BigInt((fraction + '000000000').slice(0, 9))
      const text = '2026-06-01T12:00:0' + second + (fraction === '' ? '' : '.' + fraction) + 'Z'
      items.push({ text, nanos })
    }
    const ordered = [...items].sort((a, b) => compareTimestamps(a.text, b.text))
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i - 1]!.nanos <= ordered[i]!.nanos, ordered[i - 1]!.text + ' then ' + ordered[i]!.text).toBe(true)
    }
    for (const a of items.slice(0, 40)) {
      for (const b of items.slice(0, 40)) {
        const expected = a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0
        expect(Math.sign(compareInstants(parseInstant(a.text)!, parseInstant(b.text)!))).toBe(expected)
      }
    }
  })
})
