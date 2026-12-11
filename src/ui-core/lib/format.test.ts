import { describe, expect, it } from 'vitest'
import {
  bristolSourceNote,
  defaultDigits,
  KIND_LABEL,
  kindLabel,
  kindWord,
  USER_ENTRY_LABEL,
  effectiveKind,
  fmtDay,
  fmtDuration,
  fmtSessionDuration,
  localClock,
  fmtHour,
  fmtNumber,
  fmtPercent,
  fmtUnit,
  formatMetricValue,
  parseDay,
  plainFormula,
  safeHref,
} from './format.ts'

describe('fmtNumber', () => {
  it('groups thousands and trims trailing zeros', () => {
    expect(fmtNumber(1234567.891, 1)).toBe('1,234,567.9')
    expect(fmtNumber(12, 2)).toBe('12')
    expect(fmtNumber(0.5, 2)).toBe('0.5')
  })
  it('keeps the sign and handles zero', () => {
    expect(fmtNumber(-3.25, 1)).toBe('-3.3')
    expect(fmtNumber(-0.001, 1)).toBe('0')
    expect(fmtNumber(0, 2)).toBe('0')
  })
  it('renders non-finite and missing values as unavailable', () => {
    expect(fmtNumber(null)).toBe('unavailable')
    expect(fmtNumber(undefined)).toBe('unavailable')
    expect(fmtNumber(Number.NaN)).toBe('unavailable')
    expect(fmtNumber(Number.POSITIVE_INFINITY)).toBe('unavailable')
  })
})

describe('fmtPercent', () => {
  it('formats a share', () => {
    expect(fmtPercent(0.956)).toBe('96%')
    expect(fmtPercent(0.956, 1)).toBe('95.6%')
    expect(fmtPercent(null)).toBe('unavailable')
  })
})

describe('fmtDuration', () => {
  it('picks a readable unit', () => {
    expect(fmtDuration(45)).toBe('45 s')
    expect(fmtDuration(60)).toBe('1 min')
    expect(fmtDuration(192)).toBe('3 min 12 s')
    expect(fmtDuration(3900)).toBe('1 h 05 min')
  })
  it('rejects negative and missing input', () => {
    expect(fmtDuration(-1)).toBe('unavailable')
    expect(fmtDuration(null)).toBe('unavailable')
  })
})

describe('fmtHour', () => {
  it('formats fractional hours and wraps', () => {
    expect(fmtHour(7.5)).toBe('07:30')
    expect(fmtHour(0)).toBe('00:00')
    expect(fmtHour(24)).toBe('00:00')
    expect(fmtHour(23.999)).toBe('00:00')
    expect(fmtHour(-1)).toBe('23:00')
  })
})

describe('days', () => {
  it('parses and formats calendar days without time zone drift', () => {
    expect(fmtDay('2026-11-05')).toBe('Thu 5 Nov')
    expect(parseDay('2026-02-31')).toBeNull()
    expect(parseDay('nope')).toBeNull()
    expect(fmtDay('nope')).toBe('nope')
  })
})

describe('fmtUnit', () => {
  it('hides annotation units and prettifies osmolality', () => {
    expect(fmtUnit('1')).toBe('')
    expect(fmtUnit('{count}')).toBe('')
    for (const u of ['{session}', '{void}', '{evacuation}', '{wad}', '{class}', '{type}']) expect(fmtUnit(u)).toBe('')
    expect(fmtUnit('mosm/kg')).toBe('mOsm/kg')
    expect(fmtUnit('mL/s')).toBe('mL/s')
  })
})

describe('defaultDigits for count annotations (honesty-F7)', () => {
  it('shows whole counts without decimals and keeps one digit for a fractional count', () => {
    for (const u of ['{count}', '{session}', '{void}', '{evacuation}', '{wad}']) {
      expect(defaultDigits(u, 3)).toBe(0)
      expect(defaultDigits(u, 0.5)).toBe(1)
    }
    expect(defaultDigits('{type}', 2)).toBe(0)
  })
})

describe('formatMetricValue', () => {
  it('formats a number with its unit', () => {
    const f = formatMetricValue({ unit: 'mL' }, { v: 312.4 })
    expect(f).toMatchObject({ text: '312', unit: 'mL', unavailable: false, band: null })
  })
  it('shows a band for modeled values', () => {
    const f = formatMetricValue({ unit: 'cm' }, { v: 12.5, lo: 5, hi: 40 })
    expect(f.band).toBe('5 to 40 cm')
  })
  it('passes class values through', () => {
    expect(formatMetricValue({ unit: '{class}' }, { v: 'floating' }).text).toBe('floating')
  })
  it('keeps the reason for a null value', () => {
    const f = formatMetricValue({ unit: 'mL/s' }, { v: null, reason: 'no flow sensed' })
    expect(f).toMatchObject({ text: 'unavailable', unavailable: true, reason: 'no flow sensed' })
  })
  it('never throws on a missing value or definition', () => {
    expect(formatMetricValue(undefined, undefined).unavailable).toBe(true)
    expect(formatMetricValue(undefined, { v: 3 }).text).toBe('3')
  })
})

describe('effectiveKind', () => {
  it('prefers the per-value override', () => {
    expect(effectiveKind({ kind: 'measured' }, { v: 1, kind: 'derived' })).toBe('derived')
    expect(effectiveKind({ kind: 'modeled' }, { v: 1 })).toBe('modeled')
    expect(effectiveKind(undefined, undefined)).toBe('derived')
  })
  it('never returns a kind outside the contract, and never upgrades an unknown kind to measured', () => {
    expect(effectiveKind({ kind: 'estimated' as never }, { v: 1 })).toBe('modeled')
    expect(effectiveKind({ kind: 'measured' }, { v: 1, kind: 'guess' as never })).toBe('modeled')
  })
})

describe('safeHref', () => {
  it('keeps plain http and https links', () => {
    expect(safeHref('https://doi.org/10.1111/iju.13099')).toBe('https://doi.org/10.1111/iju.13099')
    expect(safeHref(' http://example.org/x ')).toBe('http://example.org/x')
  })
  it('rejects script, data, relative and non-string values', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,hi')).toBeNull()
    expect(safeHref('/local/path')).toBeNull()
    expect(safeHref(undefined)).toBeNull()
    expect(safeHref(42)).toBeNull()
  })
})

describe('plainFormula', () => {
  it('strips dollars and converts roots, subscripts and relations', () => {
    expect(plainFormula('$T_Q = V / Q_{avg}$')).toBe('T_Q = V / Q_avg')
    expect(plainFormula('$(b_1\\sqrt{300} + b_0)^2$')).toBe('(b_1\u221a(300) + b_0)^2')
    expect(plainFormula('$0 < S \\le 1$')).toBe('0 < S \u2264 1')
  })
  it('handles nested braces inside a root', () => {
    expect(plainFormula('\\sqrt{Q_{max}}')).toBe('\u221a(Q_max)')
  })
  it('leaves plain text alone', () => {
    expect(plainFormula('sum of void volumes / 1000')).toBe('sum of void volumes / 1000')
  })
})

describe('fix2: local clock and session duration text', () => {
  it('reads the local time directly from the instant in the zone, across the DST fall-back', () => {
    expect(localClock('2026-11-01T05:59:00Z', 'America/New_York')).toMatchObject({ day: '2026-11-01' })
    expect(fmtHour(localClock('2026-11-01T05:59:00Z', 'America/New_York')!.hour)).toBe('01:59')
    expect(fmtHour(localClock('2026-11-01T06:01:00Z', 'America/New_York')!.hour)).toBe('01:01')
    expect(localClock('garbage', 'UTC')).toBeNull()
    expect(localClock('2026-11-01T06:01:00Z', 'Not/AZone')).toBeNull()
  })
  it('renders a null session duration as not measured, never as 0', () => {
    expect(fmtSessionDuration(null)).toBe('duration not measured')
    expect(fmtSessionDuration(undefined)).toBe('duration not measured')
    expect(fmtSessionDuration(0)).toBe('0 s')
    expect(fmtSessionDuration(125)).toBe('2 min 5 s')
  })
})

describe('modeled values without a band (NUM-04, NUM-03)', () => {
  it('shows the value with "no band available" and the reason, never bare', () => {
    const f = formatMetricValue({ unit: 'm/s', kind: 'modeled' }, { v: 4.2 })
    expect(f.text).toBe('4.2')
    expect(f.band).toBeNull()
    expect(f.bandNote).toMatch(/^no band available: /)
    // the value's own kind wins over the registry
    expect(formatMetricValue({ unit: 'm/s' }, { v: 4.2, kind: 'modeled' }).bandNote).toMatch(/^no band available/)
    // an unknown kind string reads as modeled
    expect(formatMetricValue({ unit: 'm/s' }, { v: 4.2, kind: 'weird' as never }).bandNote).toMatch(/^no band available/)
  })
  it('never shows an inverted or non-finite band, and says why', () => {
    const inverted = formatMetricValue({ unit: 'm/s', kind: 'modeled' }, { v: 4.2, lo: 5, hi: 1 })
    expect(inverted.band).toBeNull()
    expect(inverted.bandNote).toMatch(/not a valid range/)
    const nan = formatMetricValue({ unit: 'm/s', kind: 'modeled' }, { v: 4.2, lo: Number.NaN, hi: 1 })
    expect(nan.band).toBeNull()
  })
  it('leaves measured and derived values alone, and banded modeled values carry the band', () => {
    expect(formatMetricValue({ unit: 'mL', kind: 'measured' }, { v: 300 }).bandNote).toBeNull()
    expect(formatMetricValue({ unit: 'mL', kind: 'derived' }, { v: 300 }).bandNote).toBeNull()
    const ok = formatMetricValue({ unit: 'm/s', kind: 'modeled' }, { v: 4.2, lo: 3, hi: 5 })
    expect(ok.band).toBe('3 to 5 m/s')
    expect(ok.bandNote).toBeNull()
  })
})

describe('measured badge wording (release C3)', () => {
  it('kindWord never yields "measured" for a user-input source', () => {
    expect(kindWord('measured', 'user-input.bss')).toBe('entered by you')
    expect(kindWord('measured', ' user-input.anything ')).toBe('entered by you')
    expect(kindWord('measured', 'bss')).toBe('measured')
    expect(kindWord('measured')).toBe('measured')
    expect(kindWord('derived', 'user-input.bss')).toBe('derived')
    expect(kindWord('mystery', 'user-input.bss')).toBe('modeled')
  })

  it('never says the device measured a value the user entered', () => {
    expect(KIND_LABEL.measured).toBe('Reported by the device or the app')
    expect(KIND_LABEL.measured).not.toMatch(/measured by the device/i)
    expect(kindLabel('measured', 'user-input.bss')).toBe(USER_ENTRY_LABEL)
    expect(USER_ENTRY_LABEL).toBe('Entered by you in the app')
    expect(kindLabel('measured', 'bss')).toBe(KIND_LABEL.measured)
    expect(kindLabel('derived', 'user-input.bss')).toBe(KIND_LABEL.derived)
    expect(kindLabel('mystery')).toBe(KIND_LABEL.modeled)
  })
  it('names the Bristol source from the winning field, not from a matching value', () => {
    // the score won although a user row may share its value: the score is named
    expect(bristolSourceNote('scores.bristolStoolScale', 'user')).toBe(' (vendor score)')
    expect(bristolSourceNote('user-input.bss', 'device')).toBe(' (entered by you in the app)')
    expect(bristolSourceNote('bss', null)).toBe(' (reported by the device)')
    expect(bristolSourceNote(undefined, 'user')).toBe(' (entered by you in the app)')
    expect(bristolSourceNote(undefined, null)).toBe('')
  })
})
