/**
 * Canary tests for the minimum-count rules in kanon.ts. Each account carries planted
 * values that must never reach the report until the counts allow it.
 */
import { describe, expect, it } from 'vitest'
import type { ThroneSession } from '../contracts/throne.ts'
import { buildProbeReport } from './index.ts'
import { CategoryCounter, categoryPolicy, enumLike, otherValuesLabel, schemaKeyLike } from './kanon.ts'
import { createGuard } from './redact.ts'

const TS = '2026-07-01T10:00:00Z'

/**
 * n urination sessions, each with one void and a gut-health score that agrees with its
 * series. Session 0 alone carries the canary tags, keys and series.
 */
function account(n: number): ThroneSession[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `sess_canary_${String(i).padStart(4, '0')}x`,
    type: 'THRONE_DEVICE',
    status: 'COMPLETED',
    hasUrination: true,
    hasStool: false,
    startTime: `2026-07-${String(1 + i).padStart(2, '0')}T10:00:00Z`,
    endTime: `2026-07-${String(1 + i).padStart(2, '0')}T10:01:00Z`,
    tags: i === 0 ? ['hemorrhoids', 'laxative', 'PREGNANT'] : [],
    scores: { gutHealthScore: 70, ...(i === 0 ? { crohnsIndex: 3 } : {}) },
    insights: { title: 'x', ...(i === 0 ? { pregnancyNote: 'y' } : {}) },
    bathroomHabits: { score: 2, ...(i === 0 ? { laxativeDose: 1 } : {}) },
    ...(i === 0 ? { diagnosisCode: 'K50' } : {}),
    metrics: [
      { series: 'urine.volume', value: String(200 + 13.37 * i), timestamp: TS },
      { series: 'urine.flow.avg', value: String(10 + 0.71 * i), timestamp: TS },
      { series: 'active-time.pee', value: String(20_000_000 + 1_000_000 * i), timestamp: TS },
      { series: 'gut-health.score', value: '70', timestamp: TS },
      ...(i === 0
        ? [
            { series: 'custom.series', value: '{"diagnosis":"crohns"}', timestamp: TS },
            { series: 'colitis.flare', value: '1', timestamp: TS },
            { series: 'poo.buoyancy', value: 'diarrhea', timestamp: TS },
          ]
        : []),
    ],
  })) as unknown as ThroneSession[]
}

const CANARIES = [
  'hemorrhoids', 'laxative', 'pregnant', 'PREGNANT', 'diagnosis', 'crohns', 'diarrhea',
  'custom.series', 'colitis', 'pregnancyNote', 'laxativeDose', 'crohnsIndex', 'diagnosisCode', 'K50',
]

describe('probe canaries: small accounts', () => {
  for (const n of [1, 2, 3, 4, 5, 7, 8]) {
    it(`never names a single-session tag, key, series or class value with ${n} sessions`, () => {
      const text = buildProbeReport({ sessions: account(n), index: null })
      for (const canary of CANARIES) expect(text, canary).not.toContain(canary)
      // Undocumented names on one session are only counted, in every namespace.
      expect(text).toContain('Undocumented top-level keys counted but not named: 1 ')
      expect(text).toContain('Undocumented insight keys counted but not named: 1 ')
      expect(text).toContain('Undocumented keys inside bathroomHabits: 1 more counted but not named')
      expect(text).toContain('Undocumented score keys counted but not named: 1 ')
      expect(text).toContain('Undocumented series counted but not named: 2 (rows: n < 5 sessions: not shown;')
      expect(text).toMatch(/ 6 undocumented key or series names were counted but not named/)
    })

    it(`shows agreement and other shares only from 5 sessions on (${n} sessions)`, () => {
      const text = buildProbeReport({ sessions: account(n), index: null })
      // No share anywhere has a denominator from 1 to 4: "100.0% (1/1)" can never appear.
      expect(text).not.toMatch(/\(\d+\/[1-4]\)/)
      const agreementRow = text.split('\n').find((l) => l.startsWith('| `scores.gutHealthScore` | series `gut-health.score` |'))
      if (n < 5) {
        expect(agreementRow).toBe(`| \`scores.gutHealthScore\` | series \`gut-health.score\` | ${n} | n < 5: not shown (of ${n}) | 0 | 0 |`)
        expect(text).toContain(`- Sessions with a bathroomHabits object: 100.0% (${n}/${n})`.replace('100.0%', 'n < 5: not shown').replace(`(${n}/${n})`, `(of ${n})`))
      } else {
        expect(agreementRow).toBe(`| \`scores.gutHealthScore\` | series \`gut-health.score\` | ${n} | 100.0% (${n}/${n}) | 0 | 0 |`)
      }
    })

    it(`prints quartiles, ratio shares and ranges only from 8 values on (${n} sessions)`, () => {
      const text = buildProbeReport({ sessions: account(n), index: null })
      if (n < 8) {
        expect(text).not.toMatch(/Q1 \d/)
        expect(text).not.toContain('Share above')
        // Below 5 sessions even the number of voids is a per-visit count; from 5 on it is shown.
        if (n < 5) expect(text).toContain(`${n} sessions carry all three series; the number of voids, quartiles and shares are n < 5 sessions: not shown.`)
        else expect(text).toContain(`${n} voids in ${n} sessions carry all three series. Quartiles and shares are withheld below 8 voids.`)
        expect(text).not.toContain('Month range')
        expect(text).not.toMatch(/1e\d to 1e\d: /)
      } else {
        expect(text).toMatch(/over 8 voids in 8 sessions: Q1 \d\.\d\d, median \d\.\d\d, Q3 \d\.\d\d\./)
        expect(text).toContain('Month range: 2026-07 to 2026-07')
        expect(text).toMatch(/1e2 to 1e3: 100\.0% \(8\)/)
      }
    })

    it(`answers the void start-or-end question with counts only, the breakdown from 5 sessions on (${n} sessions)`, () => {
      const text = buildProbeReport({ sessions: account(n), index: null })
      const line = text.split('\n').find((l) => l.startsWith('**(f)')) ?? ''
      // Every row carries session 0's start time: it fits only as the start in session 0 and
      // lies outside every other session's window.
      if (n < 5) expect(line).toContain(`Voids could be checked in ${n} sessions; the number of voids and the breakdown are n < 5 sessions: not shown (voids that could not be checked: 0, in 0 sessions)`)
      else expect(line).toContain(`Of ${n} voids in ${n} sessions: fit only as start 1, only as end 0, both 0, neither ${n - 1}`)
      expect(line).not.toMatch(/\d{2}:\d{2}|2026|\d+\.\d+/)
    })
  }

  it('names an undocumented, schema-shaped key or series once 5 sessions carry it', () => {
    const sessions = account(5).map((s) => ({
      ...s,
      flowProfile: 'x',
      bathroomHabits: { ...s.bathroomHabits, strainIndex: 1 },
      metrics: [...(s.metrics ?? []), { series: 'urine.flow.curve', value: '1', timestamp: TS }],
    })) as unknown as ThroneSession[]
    const text = buildProbeReport({ sessions, index: null })
    expect(text).toContain('| `flowProfile` | 5 | 100.0% | **NOT DOCUMENTED** |')
    expect(text).toContain('`strainIndex` (5 sessions)')
    expect(text).toContain('| `urine.flow.curve` | **UNKNOWN** | 5 |')
    // Four sessions are not enough.
    const four = buildProbeReport({ sessions: sessions.slice(0, 4), index: null })
    for (const name of ['flowProfile', 'strainIndex', 'urine.flow.curve']) expect(four).not.toContain(name)
  })

  it('scrubs a token-shaped key name with the contract pattern, tail included', () => {
    const token = 'thr_pat_test_ab.cd/ef+gh=='
    const sessions = Array.from({ length: 5 }, (_, i) => ({ id: `sess_tok_${i}xxxx`, [token]: 1, metrics: [{ series: token, value: '1', timestamp: TS }] })) as unknown as ThroneSession[]
    const text = buildProbeReport({ sessions, index: null })
    expect(text).not.toContain('thr_pat_test')
    for (const tail of ['ab.cd', '/ef', '+gh', 'gh==']) expect(text).not.toContain(tail)
  })

  it('names a documented type only from 5 sessions on', () => {
    expect(buildProbeReport({ sessions: account(4), index: null })).not.toContain('throne_device')
    expect(buildProbeReport({ sessions: account(5), index: null })).toContain('| `throne_device` | 5 | 100.0% |')
  })

  it('reproduces the n=2 quartile attack input and prints no quartile (probe-02)', () => {
    const mk = (id: string, v: string, q: string, a: string) => ({
      id, type: 'THRONE_DEVICE', hasUrination: true, startTime: TS,
      metrics: [
        { series: 'urine.volume', value: v, timestamp: TS },
        { series: 'urine.flow.avg', value: q, timestamp: TS },
        { series: 'active-time.pee', value: a, timestamp: TS },
      ],
    })
    const text = buildProbeReport({
      sessions: [mk('sessAAAAAA1', '412.3456', '13.37', '30000000'), mk('sessBBBBBB2', '256.789', '9.871', '27000000')] as never,
      index: null,
    })
    expect(text).not.toMatch(/Q1 [\d.]+, median/)
  })

  it('reproduces the single-session tag input and names no tag (probe-01)', () => {
    const text = buildProbeReport({
      sessions: [{ id: 'sessCANARYid1', type: 'THRONE_DEVICE', tags: ['hemorrhoids', 'laxative'], metrics: [] }] as never,
      index: null,
    })
    expect(text).not.toMatch(/hemorrhoids|laxative/)
    expect(text).toContain('Distinct tags: 2 (0 shaped like enum tokens, 2 other).')
  })

  it('withholds JSON key names of an undocumented series until 5 sessions carry them (probe-03)', () => {
    const rows = (n: number, key: string) =>
      Array.from({ length: n }, (_, i) => ({
        id: `sess_keys_${i}xxxx`,
        metrics: [{ series: 'custom.series', value: `{"${key}":true}`, timestamp: TS }],
      })) as unknown as ThroneSession[]
    // Below 5 sessions the undocumented series itself is not named, so neither are its keys.
    const four = buildProbeReport({ sessions: rows(4, 'gainFactor'), index: null })
    expect(four).not.toContain('gainFactor')
    expect(four).not.toContain('custom.series')
    expect(buildProbeReport({ sessions: rows(5, 'gainFactor'), index: null })).toContain('`{gainFactor: boolean}`')
    // A key that does not look like a schema identifier is never named.
    expect(buildProbeReport({ sessions: rows(9, 'Felt Sick'), index: null })).not.toContain('Felt Sick')
  })
})

describe('kanon helpers', () => {
  it('recognises enum tokens and schema keys conservatively', () => {
    expect(enumLike('THRONE_DEVICE')).toBe(true)
    expect(enumLike('COMPLETED')).toBe(true)
    expect(enumLike('completed')).toBe(false)
    expect(enumLike('Hemorrhoids')).toBe(false)
    expect(enumLike('ID_12345678')).toBe(false)
    expect(schemaKeyLike('gainFactor')).toBe(true)
    expect(schemaKeyLike('gain_factor')).toBe(true)
    expect(schemaKeyLike('Felt Sick')).toBe(false)
    expect(schemaKeyLike('sess_2026_11_04')).toBe(false)
  })

  it('counts a value once per session and needs 5 sessions plus allowlist or enum shape', () => {
    const counter = new CategoryCounter()
    for (let i = 0; i < 5; i += 1) counter.addSession(['MANUAL', 'manual', 'coffee', i === 0 ? 'RARE' : 'x'])
    const policy = categoryPolicy(counter, new Set(['manual']), createGuard([]))
    expect(policy.label('Manual')).toBe('manual')
    expect(policy.label('coffee')).toBe('(other value)')
    expect(policy.label('RARE')).toBe('(other value)')
    expect(policy.label(7)).toBe('(missing or not a string)')
    expect(policy.otherDistinct).toBe(3)
    expect(otherValuesLabel(1)).toBe('(1 other distinct value)')
  })
})

/**
 * n sessions with many rows each: every row-based share has a denominator of 5 or more
 * even on a 1-session account, so only the number of contributing SESSIONS can gate it.
 */
function rowHeavy(n: number): ThroneSession[] {
  const at = (i: number, k: number): string => `2026-07-${String(1 + i).padStart(2, '0')}T10:0${k}:00Z`
  return Array.from({ length: n }, (_, i) => ({
    id: `sess_rowheavy_${String(i).padStart(4, '0')}x`,
    type: 'THRONE_DEVICE',
    hasUrination: true,
    hasStool: true,
    startTime: at(i, 0),
    endTime: `2026-07-${String(1 + i).padStart(2, '0')}T10:09:00Z`,
    scores: { gutHealthScore: i === 0 ? 150 : 70 },
    metrics: Array.from({ length: 6 }, (_, k) => [
      { series: 'urine.volume', value: String(100 + 37 * k + i), timestamp: at(i, k + 1), unit: 'mL' },
      { series: 'urine.flow.avg', value: String(9 + k), timestamp: at(i, k + 1), unit: 'mL/s' },
      { series: 'urine.flow.max', value: String(5 + k), timestamp: at(i, k + 1) },
      { series: 'active-time.pee', value: String(20_000_000 + 1_000_000 * k), timestamp: at(i, k + 1) },
      { series: 'poo.volume', value: k % 2 === 0 ? 'small' : 'lots', timestamp: k === 0 ? 'later' : at(i, k + 1) },
      { series: 'user-input.symptoms', value: '{"a":true}', timestamp: at(i, k + 1) },
      { series: 'gut-health.score', value: k === 0 ? '150' : '70', timestamp: at(i, k + 1) },
    ]).flat(),
  })) as unknown as ThroneSession[]
}

describe('probe canaries: row-heavy small accounts (R-01)', () => {
  for (const n of [1, 2, 3, 4]) {
    it(`prints no row-based share, row count or magnitude with ${n} sessions of many rows each`, () => {
      const text = buildProbeReport({ sessions: rowHeavy(n), index: null })
      // No percentage anywhere: every row denominator is 6n or more, but only n sessions contribute.
      expect(text).not.toMatch(/\d\.\d%/)
      expect(text).not.toMatch(/1e-?\d+ to 1e-?\d+: /)
      expect(text).not.toMatch(/Q1 /)
      expect(text).toContain('n < 5 sessions: not shown')
      // Per-series row counts would reveal how many voids or evacuations one visit had.
      expect(text).not.toMatch(/max \d+ rows in one session/)
      expect(text).not.toContain(`(${6 * n} rows)`)
      expect(text).not.toContain(`Metric rows: ${42 * n}.`)
      expect(text).not.toMatch(/`gut-health\.score` \d+ of \d+/)
      expect(text).not.toMatch(/\d+ voids in \d+ sessions/)
      const volumeFormats = text.split('\n').find((l) => l.startsWith('| `urine.volume` | ') && l.includes('decimal'))
      expect(volumeFormats).toBeDefined()
      expect(volumeFormats).not.toMatch(/\(\d+\)/)
    })
  }

  it('prints the same quantities once 5 sessions contribute', () => {
    const text = buildProbeReport({ sessions: rowHeavy(5), index: null })
    expect(text).toMatch(/\d\.\d%/)
    expect(text).toContain('max 6 rows in one session')
    expect(text).toContain('Metric rows: 210.')
    expect(text).toMatch(/Q1 \d/)
    expect(text).toMatch(/`gut-health\.score` 5 of 30/)
  })
})
