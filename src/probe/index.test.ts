import { NON_AFFILIATION, WELLNESS_NOTE } from '../contracts/legal.ts'
import { describe, expect, it } from 'vitest'
import type { RawIndex } from '../contracts/settings.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { buildProbeReport } from './index.ts'
import { PLANTED, replicatedIndex, replicatedSessions, syntheticIndex, syntheticSessions } from './test-fixtures.ts'

function report(): string {
  return buildProbeReport({ sessions: syntheticSessions(), index: syntheticIndex() })
}

/** Five copies of the synthetic sessions: 25 sessions, enough to name values and print quartiles. */
function bigReport(): string {
  return buildProbeReport({ sessions: replicatedSessions(5), index: null })
}

/** bigReport with the matching replicated index (20 entries), for the summary comparisons. */
function bigIndexReport(): string {
  return buildProbeReport({ sessions: replicatedSessions(5), index: replicatedIndex(5) })
}

/** The text of one numbered section, from its heading to the next one. */
function section(text: string, number: number): string {
  const start = text.indexOf(`\n## ${number}. `)
  expect(start, `section ${number} exists`).toBeGreaterThanOrEqual(0)
  const next = text.indexOf('\n## ', start + 1)
  const end = next === -1 ? text.indexOf('\n---\n', start) : next
  return text.slice(start, end === -1 ? undefined : end)
}

/** The table row whose first cell is the given name in code style. */
function row(text: string, name: string): string[] {
  const line = text.split('\n').find((l) => l.startsWith(`| \`${name}\` |`))
  expect(line, `row for ${name}`).toBeDefined()
  return (line ?? '').split('|').slice(1, -1).map((cell) => cell.trim())
}

describe('buildProbeReport: structure', () => {
  it('has the eight sections in order', () => {
    const text = report()
    const headings = text.split('\n').filter((line) => line.startsWith('## '))
    expect(headings).toEqual([
      '## 1. Day-one answers',
      '## 2. Sessions',
      '## 3. Summary vs detail',
      '## 4. Keys seen in detail bodies',
      '## 5. Series',
      '## 6. Metric timestamps',
      '## 7. bathroomHabits',
      '## 8. Scores',
    ])
    expect(text.startsWith('# OpenToiletemetry field-coverage probe\n')).toBe(true)
    expect(text).toContain('unofficial client for the Throne Personal API')
  })

  it('carries the full non-affiliation line and the wellness note from legal.ts (HON-06)', () => {
    for (const text of [buildProbeReport({ sessions: syntheticSessions(), index: syntheticIndex() }), buildProbeReport({ sessions: [], index: null })]) {
      const head = text.split('\n## ')[0]!
      expect(head).toContain(NON_AFFILIATION)
      expect(head).toContain(WELLNESS_NOTE)
      for (const party of ['Throne Science', 'OpenTelemetry', 'CNCF', 'Linux Foundation']) expect(head).toContain(party)
    }
  })

  it('is deterministic and does not modify its input', () => {
    const sessions = syntheticSessions()
    const index = syntheticIndex()
    const before = JSON.stringify({ sessions, index })
    const first = buildProbeReport({ sessions, index })
    expect(JSON.stringify({ sessions, index })).toBe(before)
    expect(buildProbeReport({ sessions, index })).toBe(first)
  })

  it('contains no em dash and reports a clean privacy filter', () => {
    const text = report()
    expect(text).not.toContain(String.fromCharCode(0x2014))
    expect(text).toContain('0 key or series names and 0 distinct categorical values were withheld')
    expect(text).toContain('removed 0 strings')
  })
})

describe('buildProbeReport: section 1, day-one answers', () => {
  const answers = (): string => section(report(), 1)

  it('(a) lists the series that repeat within a session, with the maximum', () => {
    const text = answers()
    expect(text).toContain('**(a) Does any series repeat within a session?** Yes, 2 series:')
    // Fewer than 5 sessions carry each series: how often one visit repeats a series is that
    // visit's own count of voids or evacuations, so the series are counted, not named.
    expect(text).toContain('- Series carried by fewer than 5 sessions that repeat: 2 (not named; n < 5 sessions: not shown)')
    expect(text).not.toMatch(/max \d+ rows in one session/)
    const big = section(bigReport(), 1)
    expect(big).toContain('- `poo.volume`: max 2 rows in one session; repeated in 100.0% (5/5)')
    expect(big).toContain('- `urine.volume`: max 2 rows in one session; repeated in 33.3% (5/15)')
  })

  it('(b) splits flow presence by session type and by stool', () => {
    // Each session type is on fewer than 5 sessions, so no type is named.
    const text = answers()
    expect(text).toContain('In n < 5: not shown (of 3) of urination sessions')
    expect(text).toContain('| (other value) | no | 2 | n < 5: not shown (of 2) | n < 5: not shown (of 2) | n < 5: not shown (of 2) |')
    expect(text).toContain('| (other value) | yes | 1 | n < 5: not shown (of 1) | n < 5: not shown (of 1) | n < 5: not shown (of 1) |')
    const big = section(bigReport(), 1)
    expect(big).toContain('In 66.7% (10/15) of urination sessions')
    expect(big).toContain('| `app_image` | no | 5 | 100.0% (5/5) | 100.0% (5/5) | 100.0% (5/5) |')
    expect(big).toContain('| `throne_device` | no | 5 | 100.0% (5/5) | 100.0% (5/5) | 100.0% (5/5) |')
    expect(big).toContain('| `throne_device` | yes | 5 | 0.0% (0/5) | 0.0% (0/5) | 0.0% (0/5) |')
  })

  it('(c) withholds quartiles below 8 voids and summarises them from 8 on', () => {
    // Session A: 287.53 / 14.21 / 20.5 = 0.987. Session D: 310.4 / 30.5 / 8 = 1.272.
    const text = answers()
    expect(text).toContain('2 sessions carry all three series; the number of voids, quartiles and shares are n < 5 sessions: not shown.')
    expect(text).not.toMatch(/\d+ voids in/)
    expect(text).not.toContain('Q1')
    const big = section(bigReport(), 1)
    expect(big).toContain('over 10 voids in 10 sessions: Q1 0.99, median 1.13, Q3 1.27.')
    expect(big).toContain('Share above 1.05: 50.0% (5/10).')
  })

  it('(d) gives the format class and magnitude bucket of osmolality and colour', () => {
    const text = answers()
    expect(text).toContain(
      '- `urine.osmolality.max-estimate` (rows: n < 5 sessions: not shown): format decimal; empty (counts and shares n < 5 sessions: not shown). Magnitude: withheld (n < 5 sessions: not shown).',
    )
    expect(section(bigReport(), 1)).toContain(
      '- `urine.osmolality.max-estimate` (10 rows): format decimal 50.0% (5); empty 50.0% (5). Magnitude: withheld (5 numeric values, fewer than 8).',
    )
    expect(buildProbeReport({ sessions: replicatedSessions(8), index: null })).toContain(
      'Magnitude: 1e2 to 1e3: 100.0% (8).',
    )
    expect(text).toContain(
      "- `urine.color.avg` (rows: n < 5 sessions: not shown): format hex colour with '#', 6 digits; hex colour without '#', 6 digits (counts and shares n < 5 sessions: not shown). Magnitude: n/a (no numeric values).",
    )
  })

  it('(e) describes numberOfEvacuations', () => {
    const text = answers()
    // On the 5-session fixture every denominator is below 5: counts only.
    expect(text).toContain('with a numeric `bathroomHabits.numberOfEvacuations`: n < 5: not shown (of 2).')
    expect(text).toContain('share with a value above 1: n < 5: not shown (of 1).')
    expect(text).toContain('Equal to the `bathroom-habits.total-number-evacuations` series, where a session has both: n < 5: not shown (of 1).')
    expect(text).not.toContain('100.0% (1/1)')
    const big = section(bigReport(), 1)
    expect(big).toContain('with a numeric `bathroomHabits.numberOfEvacuations`: 50.0% (5/10).')
    expect(big).toContain('share with a value above 1: 100.0% (5/5).')
    expect(big).toContain('Equal to the `bathroom-habits.total-number-evacuations` series, where a session has both: 100.0% (5/5).')
    expect(big).toContain('Equal to the number of `poo.volume` rows, where a session has both: 100.0% (5/5).')
  })
})

describe('buildProbeReport: section 2, sessions', () => {
  it('counts sessions, skips non-objects and tolerates wrong types', () => {
    const text = section(
      buildProbeReport({ sessions: [...syntheticSessions(), null as unknown as ThroneSession], index: null }),
      2,
    )
    expect(text).toContain('- Sessions analysed: 5')
    expect(text).toContain('- Entries skipped because they were not JSON objects: 1')
    // No type is on 5 sessions, so none is named.
    expect(text).toContain('| (3 other distinct values) | 4 | 80.0% |')
    expect(text).toContain('| (missing or not a string) | 1 | 20.0% |')
    expect(text).not.toContain('throne_device')
    const big = section(bigReport(), 2)
    expect(big).toContain('| `throne_device` | 10 | 40.0% |')
    expect(big).toContain('| `app_image` | 5 | 20.0% |')
    expect(big).toContain('| `manual` | 5 | 20.0% |')
  })

  it('cross-tabulates hasStool and hasUrination, including unusable flags', () => {
    const text = section(report(), 2)
    expect(text).toContain('| hasStool true | 1 | 1 | 0 |')
    expect(text).toContain('| hasStool false | 2 | 0 | 0 |')
    expect(text).toContain('| hasStool missing or not boolean | 0 | 0 | 1 |')
  })

  it('never names a tag, and names an enum-shaped status only from 5 sessions on', () => {
    const text = section(report(), 2)
    expect(text).toContain('| (no tags) | 3 | 60.0% |')
    expect(text).toContain('| 1 tag | 1 | 20.0% |')
    expect(text).toContain('| 2 tags | 1 | 20.0% |')
    expect(text).not.toContain('coffee')
    expect(text).not.toContain('morning')
    expect(text).toContain('| (2 other distinct values) | 4 | 80.0% |')
    const big = section(bigReport(), 2)
    // 'morning' is on 10 sessions but is an ordinary word, which may be user-entered.
    expect(big).not.toContain('morning')
    expect(big).toContain('| `completed` | 15 | 60.0% |')
    expect(big).toContain('| `processing` | 5 | 20.0% |')
  })

  it('never names a tag, however common or enum-shaped', () => {
    const letters = 'abcdefghijklmno'
    const sessions = Array.from({ length: 75 }, (_, i) => ({
      id: `sess_tags_${i}`,
      // Tag COMMON is on every session; each of 15 enum tags is on 5 sessions.
      tags: ['COMMON', `TAG_${letters.charAt(i % 15).toUpperCase()}`],
    })) as unknown as ThroneSession[]
    const text = section(buildProbeReport({ sessions, index: null }), 2)
    expect(text).toContain('Distinct tags: 16 (16 shaped like enum tokens, 0 other). Tags are never named')
    expect(text).not.toMatch(/common|tag_[a-o]/i)
    expect(text).toContain('| 2 tags | 75 | 100.0% |')
    // A tag that names a condition is not named even on every session.
    const pregnant = Array.from({ length: 6 }, (_, i) => ({ id: `sess_preg_${i}`, tags: ['PREGNANT'] })) as unknown as ThroneSession[]
    const all = buildProbeReport({ sessions: pregnant, index: null })
    expect(all).not.toMatch(/pregnant/i)
    expect(all).toContain('| 1 tag | 6 | 100.0% |')
  })

  it('withholds calendar coverage below 8 sessions', () => {
    expect(section(report(), 2)).toContain('- Calendar coverage withheld: 4 sessions with a readable startTime, fewer than 8.')
    expect(section(report(), 2)).not.toContain('Month range')
  })

  it('reports calendar coverage at month granularity', () => {
    const text = section(bigReport(), 2)
    expect(text).toContain('- Month range: 2026-11 to 2026-12')
    // Nov 3, Nov 4, Dec 10, Dec 11: 4 of the 61 days in November and December. No exact
    // span is printed: with the month range it could pin the first and last dates.
    expect(text).not.toContain('Days spanned')
    expect(text).not.toContain('39')
    expect(text).toContain('- Days with at least one session, as a share of all days in those months: under 25%')
    expect(text).toContain('- Runs of 3 or more consecutive empty days: 1')
    expect(text).toContain('- Sessions without a readable startTime: 5 (0 of them zone-less)')
  })
})

describe('buildProbeReport: section 3, summary vs detail', () => {
  it('compares list summaries with stored versions', () => {
    const small = section(report(), 3)
    expect(small).toContain('- Index entries: 4, of which 4 hold a list summary object')
    expect(small).toContain('- Summaries carrying `updated`: n < 5: not shown (of 4)')
    expect(small).toContain('- Ids with more than one stored version: 1')
    const text = section(bigIndexReport(), 3)
    expect(text).toContain('- Index entries: 20, of which 20 hold a list summary object')
    expect(text).toContain('- Summaries carrying `updated`: 75.0% (15/20)')
    expect(text).toContain('identical (same string) to the stored detail `updated`: 33.3% (5/15)')
    expect(text).toContain('the same instant as the stored detail `updated`: 66.7% (10/15)')
    expect(text).toContain('- Ids with more than one stored version: 5')
    expect(text).toContain('- Ids marked missing from the latest complete list: 5')
  })

  it('counts late updates from the detail bodies', () => {
    expect(section(report(), 3)).toContain('- `updated` more than 1 hour after `created`: n < 5: not shown (of 3)')
    expect(section(bigReport(), 3)).toContain('- `updated` more than 1 hour after `created`: 33.3% (5/15)')
  })

  it('says so when there is no index, and still reports late updates', () => {
    const text = section(buildProbeReport({ sessions: replicatedSessions(5), index: null }), 3)
    expect(text).toContain('No raw index was supplied')
    expect(text).toContain('more than 1 hour after `created`: 33.3% (5/15)')
  })

  it('tolerates a malformed index', () => {
    const index = { schemaVersion: 1, userId: null, syncedAt: null, sessions: { a: null, b: { versions: 'x' }, c: { summary: [] } } }
    const text = section(buildProbeReport({ sessions: syntheticSessions(), index: index as unknown as RawIndex }), 3)
    expect(text).toContain('- Index entries: 3, of which 0 hold a list summary object')
    expect(text).toContain('- Ids with no stored version: 3')
  })
})

describe('buildProbeReport: section 4, keys', () => {
  it('counts top-level keys and flags the undocumented one', () => {
    const text = section(report(), 4)
    // An undocumented key on 1 session is counted, not named.
    expect(text).not.toContain('firmwareVersion')
    expect(text).toContain('Undocumented top-level keys counted but not named: 1 ')
    expect(row(section(bigReport(), 4), 'firmwareVersion')).toEqual(['`firmwareVersion`', '5', '20.0%', '**NOT DOCUMENTED**', 'string 5'])
    expect(row(text, 'id')).toEqual(['`id`', '5', '100.0%', 'yes', 'string 5'])
    expect(row(text, 'hasStool')).toEqual(['`hasStool`', '5', '100.0%', 'yes', 'boolean 4, string 1'])
    expect(text).toContain('Documented top-level keys never seen: `deletedAt`.')
  })

  it('lists insight keys with counts, and metric row keys', () => {
    const text = section(report(), 4)
    expect(text).toContain('Sessions with an insights object: 2 of 5.')
    expect(row(text, 'title')).toEqual(['`title`', '2', 'n < 5: not shown', 'yes'])
    const big = section(bigReport(), 4)
    expect(row(big, 'title')).toEqual(['`title`', '10', '100.0%', 'yes'])
    expect(row(big, 'gut_health')).toEqual(['`gut_health`', '5', '50.0%', 'yes'])
    // Row counts from fewer than 5 sessions with rows are not shown.
    expect(row(text, 'series')).toEqual(['`series`', 'n < 5 sessions: not shown', 'n < 5 sessions: not shown', 'yes'])
    expect(text).toContain('Metric rows: n < 5 sessions: not shown.')
    expect(row(big, 'series')).toEqual(['`series`', '165', '100.0%', 'yes'])
    expect(big).toContain('Metric rows: 165.')
  })
})

describe('buildProbeReport: section 5, series', () => {
  it('reports presence against all sessions and against the relevant sessions', () => {
    const text = section(report(), 5)
    expect(text).toContain('Denominators: 5 sessions, 3 urination sessions (hasUrination true), 2 stool sessions (hasStool true).')
    expect(row(text, 'urine.volume').slice(0, 9)).toEqual([
      '`urine.volume`', 'documented', '3', '60.0%', 'n < 5: not shown (of 3 urination)', ...Array<string>(4).fill('n < 5 sessions: not shown'),
    ])
    expect(row(text, 'hydration')[4]).toBe('n/a')
    const big = section(bigReport(), 5)
    expect(row(big, 'urine.volume').slice(0, 9)).toEqual([
      '`urine.volume`', 'documented', '15', '60.0%', '100.0% of urination', '10', '5', '0', '2',
    ])
    expect(row(big, 'urine.flow.avg').slice(2, 5)).toEqual(['10', '40.0%', '66.7% of urination'])
    expect(row(big, 'user-input.bss').slice(2, 5)).toEqual(['10', '40.0%', '100.0% of stool'])
    expect(row(big, 'poo.volume').slice(4, 9)).toEqual(['50.0% of stool', '0', '5', '0', '2'])
  })

  it('flags unknown series and lists documented series never seen', () => {
    const text = section(report(), 5)
    // An undocumented series on 1 session is counted, not named.
    expect(text).not.toContain('device.calibration')
    expect(text).toContain('Undocumented series counted but not named: 1 (rows: n < 5 sessions: not shown;')
    expect(row(section(bigReport(), 5), 'device.calibration')[1]).toBe('**UNKNOWN**')
    expect(text).toMatch(/Documented series never seen: .*`active-time\.total`/)
    expect(text).toMatch(/Documented series never seen: .*`bathroom-habits\.total-number-tp-wads`/)
  })

  it('reports format classes, magnitude buckets and parse failures', () => {
    const formats = section(report(), 5).split('### Value formats')[1] ?? ''
    expect(row(formats, 'urine.volume')).toEqual([
      '`urine.volume`', 'n < 5 sessions: not shown', 'decimal (counts and shares n < 5 sessions: not shown)', 'withheld (n < 5 sessions: not shown)', 'decimal', 'n < 5 sessions: not shown',
    ])
    expect(row(formats, 'urine.osmolality.max-estimate').slice(2)).toEqual([
      'decimal; empty (counts and shares n < 5 sessions: not shown)', 'withheld (n < 5 sessions: not shown)', 'decimal', 'n < 5 sessions: not shown',
    ])
    const big = section(bigReport(), 5).split('### Value formats')[1] ?? ''
    expect(row(big, 'urine.volume')).toEqual([
      '`urine.volume`', '20', 'decimal 100.0% (20)', '1e1 to 1e2: 25.0% (5); 1e2 to 1e3: 75.0% (15)', 'decimal', '0.0% (0/20)',
    ])
    expect(row(big, 'active-time.pee').slice(2, 5)).toEqual([
      'integer 100.0% (10)', '1e6 to 1e7: 50.0% (5); 1e7 to 1e8: 50.0% (5)', 'micros',
    ])
    expect(row(big, 'urine.osmolality.max-estimate').slice(2)).toEqual([
      'decimal 50.0% (5); empty 50.0% (5)', 'withheld (5 numeric values, fewer than 8)', 'decimal', '50.0% (5/10)',
    ])
    expect(row(big, 'user-input.symptoms').slice(2)).toEqual([
      'free text 100.0% (5)', 'n/a (no numeric values)', 'text', '0.0% (0/5)',
    ])
    expect(row(big, 'device.calibration').slice(2)).toEqual([
      'JSON object 100.0% (5)', 'n/a (no numeric values)', 'none', 'n/a',
    ])
    expect(row(big, 'poo.buoyancy').slice(2)).toEqual([
      'class token 100.0% (5)', 'n/a (no numeric values)', 'class', '0.0% (0/5)',
    ])
  })

  it('shows the key shape of JSON values, naming keys of an undocumented series only from 5 sessions on', () => {
    const text = section(report(), 5)
    // The undocumented series is on 1 session, so neither its name nor its keys appear.
    expect(text).not.toContain('device.calibration')
    expect(text).toContain('- `user-input.stool-features`: `[string]` (counts and shares n < 5 sessions: not shown)')
    const big = section(bigReport(), 5)
    expect(big).toContain('- `device.calibration`: `{gain: number, ok: boolean}` 100.0% (5)')
  })

  it('lists distinct values only for the stool class series, in lowercase, from 5 sessions on', () => {
    const text = section(report(), 5)
    expect(text).toContain('- `poo.buoyancy`: 1 distinct value, none named (none is a documented or enum token seen in at least 5 sessions)')
    expect(text).toContain('- `poo.volume`: 2 distinct values, none named (none is a documented or enum token seen in at least 5 sessions)')
    expect(text).not.toContain('`sinking`')
    const big = section(bigReport(), 5)
    // One nameable value is every visit's value, so it is not named; two or more are named
    // as a vocabulary, without counts or shares.
    expect(big).toContain("- `poo.buoyancy`: 1 distinct value, none named (only one value may be named, and naming it would give every visit's value)")
    expect(big).not.toContain('`sinking`')
    expect(big).toContain('- `poo.volume`: `medium`, `small`; 0 other distinct values not named. Counts and shares per value are not shown.')
    expect(big).not.toMatch(/`(?:medium|small)` \d/)
  })

  it('names only documented or enum-shaped class values, and caps the list at 12', () => {
    const letters = 'abcdefghijklmno'.split('')
    const sessions = Array.from({ length: 75 }, (_, i) => ({
      id: `sess_cap_${i}`,
      hasStool: true,
      metrics: [
        { series: 'poo.volume', value: `SIZE_${letters[i % 15]?.toUpperCase()}`, timestamp: '2026-11-03T07:15:22Z' },
        { series: 'poo.diameter', value: `size${letters[i % 15]}`, timestamp: '2026-11-03T07:15:22Z' },
      ],
    })) as unknown as ThroneSession[]
    const text = section(buildProbeReport({ sessions, index: null }), 5)
    const volume = text.split('\n').find((l) => l.startsWith('- `poo.volume`:'))
    expect(volume?.match(/`size_[a-o]`/g)).toHaveLength(12)
    expect(volume).toContain('and 3 more not shown')
    expect(volume).not.toContain('%')
    // Lowercase words that are not documented tokens are never named, however common.
    const diameter = text.split('\n').find((l) => l.startsWith('- `poo.diameter`:'))
    expect(diameter).toBe('- `poo.diameter`: 15 distinct values, none named (none is a documented or enum token seen in at least 5 sessions)')
  })
})

describe('buildProbeReport: section 6, metric timestamps', () => {
  it('places each series relative to the session start and end', () => {
    const small = section(report(), 6)
    expect(row(small, 'urine.volume').slice(1)).toEqual(Array<string>(7).fill('n < 5 sessions: not shown'))
    const text = section(bigReport(), 6)
    // rows, before, = start, inside, = end, after, unplaced
    expect(row(text, 'urine.volume').slice(1)).toEqual(['20', '0.0%', '25.0%', '75.0%', '0.0%', '0.0%', '0.0%'])
    expect(row(text, 'user-input.symptoms').slice(1)).toEqual(['5', '0.0%', '0.0%', '0.0%', '100.0%', '0.0%', '0.0%'])
    expect(row(text, 'poo.time-to-first-evacuation').slice(1)).toEqual(['5', '0.0%', '100.0%', '0.0%', '0.0%', '0.0%', '0.0%'])
  })

  it('counts rows before the start, after the end and unreadable', () => {
    const sessions = Array.from({ length: 5 }, (_, i) => ({
        id: `sess_edges_${i}`,
        startTime: '2026-11-03T07:00:00Z',
        endTime: '2026-11-03T07:05:00Z',
        metrics: [
          { series: 'urine.volume', value: '200', timestamp: '2026-11-03T06:59:59Z' },
          { series: 'urine.volume', value: '200', timestamp: '2026-11-03T07:05:01Z' },
          { series: 'urine.volume', value: '200', timestamp: 'sometime' },
          { series: 'urine.volume', value: '200' },
        ],
      })) as unknown as ThroneSession[]
    const text = section(buildProbeReport({ sessions, index: null }), 6)
    expect(row(text, 'urine.volume').slice(1)).toEqual(['20', '25.0%', '0.0%', '0.0%', '0.0%', '25.0%', '50.0%'])
    expect(text).toContain("unrecognised text 25.0% (5)")
    expect(text).toContain('absent 25.0% (5)')
  })

  it('reports shared timestamps and whether event order is recoverable', () => {
    expect(section(report(), 6)).toContain('every metric row shares one identical timestamp: n < 5: not shown (of 4) of sessions with 2 or more rows')
    const text = section(bigReport(), 6)
    // Sessions C and D each stamp every row identically; A and B do not; E has no rows.
    expect(text).toContain('every metric row shares one identical timestamp: 50.0% (10/20) of sessions with 2 or more rows')
    expect(text).toContain('Sessions with both `urine.volume` and at least one `poo.*` row: 5 (5 with readable timestamps on both)')
    expect(text).toContain('the order of events is recoverable: 100.0% (5/5)')
  })

  it('describes timestamp formats without echoing a timestamp', () => {
    const text = section(report(), 6)
    expect(text).toContain("| `startTime` | RFC 3339, UTC 'Z', whole seconds 60.0% (3); RFC 3339, UTC 'Z', 3 fractional digits 20.0% (1); absent 20.0% (1) |")
  })
})

describe('buildProbeReport: section 7, bathroomHabits', () => {
  it('reports null rates and JS types per field', () => {
    const small = section(report(), 7)
    expect(small).toContain('- Sessions with a bathroomHabits object: 20.0% (1/5)')
    expect(small).toContain('| `numberOfEvacuations` | n < 5: not shown (of 1) | n < 5: not shown (of 1) | n < 5: not shown (of 2) | string (integer) 1 |')
    const text = section(bigReport(), 7)
    expect(text).toContain('- Sessions with a bathroomHabits object: 20.0% (5/25)')
    expect(text).toContain('- Stool sessions (hasStool true) with a bathroomHabits object: 50.0% (5/10)')
    expect(text).toContain('| `numberOfEvacuations` | 0.0% (0/5) | 0.0% (0/5) | 50.0% (5/10) | string (integer) 5 |')
    expect(text).toContain('| `wrapUpTimeS` | 0.0% (0/5) | 100.0% (5/5) | 100.0% (10/10) | no values |')
    expect(text).toContain('| `activeEvacuationTimeS` | 100.0% (5/5) | 0.0% (0/5) | 100.0% (10/10) | no values |')
    expect(text).toContain('| `timeToFirstEvacuationS` | 0.0% (0/5) | 0.0% (0/5) | 50.0% (5/10) | number 5 |')
  })

  it('compares each field with its series', () => {
    // One session with both: the agreement share is not shown (it would reveal that session's comparison).
    const small = section(report(), 7)
    expect(small).toContain('| `numberOfEvacuations` | `bathroom-habits.total-number-evacuations` | 1 | n < 5: not shown (of 1) | 0 | 0 |')
    expect(small).not.toContain('(1/1)')
    const text = section(bigReport(), 7)
    expect(text).toContain('| `numberOfEvacuations` | `bathroom-habits.total-number-evacuations` | 5 | 100.0% (5/5) | 0 | 0 |')
    // The fixture's object says 412 and the series says 410.
    expect(text).toContain('| `totalSessionTimeS` | `bathroom-habits.total-session-time-s` | 5 | 0.0% (0/5) | 0 | 0 |')
    expect(text).toContain('| `totalTpWads` | `bathroom-habits.total-number-tp-wads` | 0 | n/a (0/0) | 5 | 0 |')
    expect(text).toContain('| `timeToFirstEvacuationS` | `poo.time-to-first-evacuation` | 5 | 100.0% (5/5) | 0 | 0 |')
  })

  it('names undocumented keys inside the object without their values', () => {
    const sessions = syntheticSessions()
    const habits = sessions[1]?.bathroomHabits as Record<string, unknown>
    habits['strainIndex'] = 0.4242
    const one = section(buildProbeReport({ sessions, index: null }), 7)
    expect(one).not.toContain('strainIndex')
    expect(one).toContain('Undocumented keys inside bathroomHabits: 1 more counted but not named')
    const many = replicatedSessions(5)
    for (const s of many) {
      const h = s.bathroomHabits as Record<string, unknown> | undefined
      if (h) h['strainIndex'] = 0.4242
    }
    const text = section(buildProbeReport({ sessions: many, index: null }), 7)
    expect(text).toContain('Undocumented keys inside bathroomHabits: `strainIndex` (5 sessions).')
    expect(text).not.toContain('4242')
  })
})

describe('buildProbeReport: section 8, scores', () => {
  it('reports the share of sessions without each score, by session type', () => {
    expect(section(report(), 8)).toContain('| score | all sessions | type (other value) | type (missing or not a string) | JS types of the values |')
    const text = section(bigReport(), 8)
    expect(text).toContain(
      '| score | all sessions | type `throne_device` | type (missing or not a string) | type `app_image` | type `manual` | JS types of the values |',
    )
    expect(row(text, 'bristolStoolScale')).toEqual([
      '`bristolStoolScale`', '60.0% (15/25)', '50.0% (5/10)', '100.0% (5/5)', '100.0% (5/5)', '0.0% (0/5)', 'number 10',
    ])
    expect(row(text, 'hydrationScore')[1]).toBe('80.0% (20/25)')
  })

  it('compares the Bristol score with the user entry and the device estimate', () => {
    const small = section(report(), 8)
    expect(small).toContain('| `scores.bristolStoolScale` | series `user-input.bss` | 2 | n < 5: not shown (of 2) | 0 | 0 |')
    expect(small).toContain('The score equals the user entry in n < 5: not shown (of 1) and the device estimate in n < 5: not shown (of 1).')
    const text = section(bigReport(), 8)
    expect(text).toContain('| `scores.bristolStoolScale` | series `user-input.bss` | 10 | 100.0% (10/10) | 0 | 0 |')
    expect(text).toContain('| `scores.bristolStoolScale` | series `bss` | 5 | 0.0% (0/5) | 5 | 0 |')
    expect(text).toContain('The score equals the user entry in 100.0% (5/5) and the device estimate in 0.0% (0/5).')
  })

  it('counts flow rows where the average exceeds the peak', () => {
    expect(section(report(), 8)).toContain(
      'Flow rows where `urine.flow.avg` is greater than `urine.flow.max`, of the matched avg and max pairs in 2 sessions: n < 5 sessions: not shown',
    )
    expect(section(bigReport(), 8)).toContain(
      'Flow rows where `urine.flow.avg` is greater than `urine.flow.max`, of the matched avg and max pairs in 10 sessions: 50.0% (5/10)',
    )
  })

  it('flags undocumented score keys', () => {
    const sessions = syntheticSessions()
    ;(sessions[0]?.scores as Record<string, unknown>)['sleepScore'] = 88
    const one = section(buildProbeReport({ sessions, index: null }), 8)
    expect(one).not.toContain('sleepScore')
    expect(one).toContain('Undocumented score keys counted but not named: 1 ')
    const many = replicatedSessions(5)
    for (const s of many) if (s.scores && 'hydrationScore' in s.scores) (s.scores as Record<string, unknown>)['sleepScore'] = 88
    expect(section(buildProbeReport({ sessions: many, index: null }), 8)).toContain('| `sleepScore` (**NOT DOCUMENTED**) | 80.0% (20/25) |')
  })
})

describe('buildProbeReport: empty and malformed input', () => {
  it('says there is no data when nothing was supplied', () => {
    const text = buildProbeReport({ sessions: [], index: null })
    expect(text).toContain('## No data')
    expect(text).toContain('no sessions were supplied and no raw index was supplied')
    expect(text).not.toContain('## 1.')
  })

  it('says there is no data for an empty index too', () => {
    const index: RawIndex = { schemaVersion: 1, userId: null, syncedAt: null, sessions: {} }
    expect(buildProbeReport({ sessions: [], index })).toContain('the raw index has no entries')
  })

  it('still reports on an index when there are no session bodies', () => {
    const text = buildProbeReport({ sessions: [], index: syntheticIndex() })
    expect(text).toContain('Sessions analysed: 0. Raw index: 4 entries.')
    expect(section(text, 3)).toContain('- Ids with more than one stored version: 1')
    expect(section(text, 1)).toContain('Not answerable from this data')
  })

  it('never throws on input of the wrong shape', () => {
    const junk: unknown[] = [
      null,
      undefined,
      'sessions',
      { sessions: 'nope', index: 7 },
      { sessions: [1, 'two', [3], null, {}], index: [] },
      {
        sessions: [
          {
            id: {},
            type: ['x'],
            status: 5,
            hasStool: 1,
            hasUrination: null,
            startTime: 1762154122,
            endTime: 'later',
            created: {},
            updated: [],
            tags: [1, null, { a: 1 }, 'ok'],
            scores: { bristolStoolScale: 'four', gutHealthScore: { v: 1 } },
            bathroomHabits: { numberOfEvacuations: {}, totalTpWads: -1, score: 'high' },
            insights: { title: 5, other: null },
            metrics: [
              null,
              7,
              {},
              { series: 5, value: 5, timestamp: 5 },
              { series: 'urine.volume' },
              { series: 'urine.volume', value: null, timestamp: null },
              { series: 'urine.flow.avg', value: 'NaN', timestamp: '2026-11-03T07:15:22Z' },
              { series: 'constructor', value: '{"__proto__":1}', timestamp: 'x' },
              { series: '__proto__', value: '[[[[[[1]]]]]]', timestamp: '' },
            ],
          },
          { metrics: {}, scores: 'x', bathroomHabits: [], insights: 3, tags: {} },
        ],
        index: { sessions: { a: 1, b: { summary: 'x', versions: [null, 2, {}] } } },
      },
    ]
    for (const input of junk) {
      expect(() => buildProbeReport(input as never)).not.toThrow()
    }
  })
})

/** Every string stored anywhere in a JSON-like value (object keys are not included). */
function stringLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) stringLeaves(item, out)
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) stringLeaves(item, out)
  return out
}

describe('buildProbeReport: privacy', () => {
  it('contains none of the planted private strings', () => {
    const text = report()
    for (const [name, secret] of Object.entries(PLANTED)) {
      expect(text, `planted ${name}`).not.toContain(secret)
    }
    expect(text).not.toContain('2026-11-03')
    expect(text).not.toContain('07:15:22')
    expect(text).not.toContain('mucus')
    expect(text).not.toContain('Gut score is close')
  })

  it('contains no raw value, id, timestamp or text taken from the input', () => {
    const sessions = syntheticSessions()
    const index = syntheticIndex()
    const text = buildProbeReport({ sessions, index })

    // What the report is allowed to repeat: names of series, and the categoricals
    // (type, status, tags and the three stool class series), which it prints in lowercase.
    const printable = new Set<string>()
    const listable = ['poo.buoyancy', 'poo.diameter', 'poo.volume']
    for (const session of sessions) {
      for (const value of [session.type, session.status, ...(Array.isArray(session.tags) ? session.tags : [])]) {
        if (typeof value === 'string') printable.add(value)
      }
      for (const metric of Array.isArray(session.metrics) ? session.metrics : []) {
        printable.add(metric.series)
        if (listable.includes(metric.series)) printable.add(metric.value)
      }
    }
    // Leaf strings shorter than 4 characters ("5", "410") cannot be told apart from counts.
    const secrets = [...stringLeaves(sessions), ...stringLeaves(index), ...Object.keys(index.sessions)].filter(
      (leaf) => leaf.length >= 4 && !printable.has(leaf),
    )
    expect(secrets.length).toBeGreaterThan(60)
    for (const secret of new Set(secrets)) {
      expect(text, `input string ${JSON.stringify(secret)}`).not.toContain(secret)
    }
  })

  it('gives the same report for a different person whose data has the same shape', () => {
    // Shift every clock time, swap every id and replace every private value with another
    // of the same format and magnitude. Nothing the report may show has changed, so the
    // report must be identical, byte for byte.
    const replacements: [string, string][] = [
      ['user_5e1d77aa_synthetic', 'user_b84c20f6_otherperson'],
      ['sess_alpha_7f3a9c21', 'sess_one_11111111'],
      ['sess_bravo_02c4e6d8', 'sess_two_22222222'],
      ['sess_charlie_91b7a3f5', 'sess_three_33333333'],
      ['sess_delta_6d0e2b4c', 'sess_four_44444444'],
      ['sess_echo_c8a1f97e', 'sess_five_55555555'],
      ['2026-11-03T', '2026-11-05T'],
      ['2026-11-04T', '2026-11-06T'],
      ['2026-12-10T', '2026-12-12T'],
      ['2026-12-11T', '2026-12-13T'],
      ['"151.07"', '"188.2"'],
      ['"96.42"', '"73.15"'],
      ['"713.9"', '"402.6"'],
      ['#E8D87A', '#C9B458'],
      ['e8d87a', 'c9b458'],
      ['"135250000"', '"298700000"'],
      ['45.5', '61.25'],
      [':412', ':388'],
      ['"410"', '"391"'],
      ['"71"', '"83"'],
      [':71', ':83'],
      ['"77"', '"64"'],
      [':77', ':64'],
      ['bloating after dinner', 'felt fine, slightly rushed'],
      ['mucus-like', 'pale'],
      ['undigested', 'soft'],
      ['Nicely hydrated this morning', 'A quick visit before work'],
      ['Your hydration looks steady compared with last week.', 'Hydration is a little under your usual range.'],
      ['A steady visit', 'An unhurried visit'],
      ['Gut score is close to your usual range today.', 'Gut score moved up from yesterday.'],
      ['9.9.9-synthetic', '4.2.0-other'],
      ['"large"', '"small"'],
    ]
    let json = JSON.stringify({ sessions: syntheticSessions(), index: syntheticIndex() })
    for (const [from, to] of replacements) {
      expect(json, `fixture contains ${from}`).toContain(from)
      json = json.split(from).join(to)
    }
    const other = JSON.parse(json) as { sessions: ThroneSession[]; index: RawIndex }
    expect(other.sessions).not.toEqual(syntheticSessions())
    expect(buildProbeReport(other)).toBe(report())
  })

  it('withholds names and categorical values that carry private data', () => {
    const hostile = [
      {
        id: 'sess_hostile_4b1d9e77',
        userId: 'user_hostile_0a0a0a0a',
        type: 'visit at 06:02:11 by Jordan',
        status: '2026-11-04',
        tags: ['287.53', 'sess_hostile_4b1d9e77', 'evening'],
        hasStool: true,
        hasUrination: true,
        startTime: '2026-11-04T06:02:11Z',
        endTime: '2026-11-04T06:09:03Z',
        // A top-level key and a series named after private values.
        'sess_hostile_4b1d9e77': true,
        '2026-11-04T06:02:11Z': 1,
        insights: { 'felt unwell after dinner': 'A sentence that must never be shown in any report.' },
        metrics: [
          { series: 'sess_hostile_4b1d9e77', value: '1', timestamp: '2026-11-04T06:02:11Z' },
          { series: 'reading 412.75 mL', value: '1', timestamp: '2026-11-04T06:02:11Z' },
          { series: 'poo.volume', value: '412.75', timestamp: '2026-11-04T06:02:11Z' },
          { series: 'poo.volume', value: 'felt unwell after dinner', timestamp: '2026-11-04T06:02:11Z' },
          { series: 'poo.buoyancy', value: 'floating', timestamp: '2026-11-04T06:02:11Z' },
          { series: 'user-input.symptoms', value: '{"cramps-at-0602":true}', timestamp: '2026-11-04T06:02:11Z' },
          { series: 'device.map', value: '{"sess_hostile_4b1d9e77":{"at":"2026-11-04T06:02:11Z"}}', timestamp: '2026-11-04T06:02:11Z' },
        ],
      },
    ] as unknown as ThroneSession[]
    const text = buildProbeReport({ sessions: hostile, index: null })

    for (const secret of [
      'sess_hostile', 'user_hostile', '06:02:11', 'Jordan', '2026-11-04', '287.53', '412.75', 'unwell', 'cramps', 'A sentence that must never',
    ]) {
      expect(text, secret).not.toContain(secret)
    }
    // On a single session no categorical value is named, harmless or not.
    expect(text).not.toContain('`evening`')
    expect(text).toContain('- `poo.buoyancy`: 1 distinct value, none named (none is a documented or enum token seen in at least 5 sessions)')
    expect(text).toContain('- `poo.volume`: 2 distinct values, none named (none is a documented or enum token seen in at least 5 sessions)')
    expect(text).toContain('- `user-input.symptoms`: `{1 key: boolean}` (counts and shares n < 5 sessions: not shown)')
    // Undocumented names on one session are counted, never named (the guard is a second line).
    expect(text).not.toContain('device.map')
    expect(text).toMatch(/ [1-9]\d* undocumented key or series names were counted but not named/)
    // The minimum-count rule did the work; the final scrub found nothing left to remove.
    expect(text).toMatch(/ [1-9]\d* distinct categorical values were not named/)
    expect(text).toContain('removed 0 strings')
  })
})

describe('buildProbeReport: opening lines (R-04)', () => {
  it('states what the report contains and does not contain, and that it was generated locally', () => {
    const lines = report().split('\n')
    expect(lines[0]).toBe('# OpenToiletemetry field-coverage probe')
    const opening = lines.slice(1, 8).join('\n')
    expect(opening).toContain('Generated locally')
    expect(opening).toContain('**Contains:**')
    expect(opening).toContain('**Does not contain:**')
    expect(opening).toMatch(/Does not contain:\*\* [^\n]*measurement value/)
    expect(opening).not.toContain('version')
  })

  it('names the tool version when the caller passes one, and only a plain version string', () => {
    const text = buildProbeReport({ sessions: syntheticSessions(), index: null, toolVersion: '0.1.0' })
    expect(text.split('\n').slice(1, 8).join('\n')).toContain('OpenToiletemetry 0.1.0')
    const hostile = buildProbeReport({ sessions: syntheticSessions(), index: null, toolVersion: 'sess_alpha_7f3a9c21 at 2026-11-03T07:15:22Z' })
    expect(hostile).not.toContain('sess_alpha')
    expect(hostile).toContain('removed 0 strings')
    expect(buildProbeReport({ sessions: [], index: null, toolVersion: '0.1.0' })).toContain('OpenToiletemetry 0.1.0')
  })
})
