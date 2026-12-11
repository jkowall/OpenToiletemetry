// Regression tests for the release-gate findings fixed in the web text lane.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import { DEFAULT_SETTINGS } from '../../src/contracts/settings.ts'
import { derive } from '../../src/derive/index.ts'
import { generateSessions } from '../../src/synth/generate.ts'
import { compile } from '../../src/script/index.ts'
import { compilePlayground } from '#source/ui-core/replay/compile.ts'
import { makeContext, makeSession, makeStool, makeVoid } from '../../src/script/testing.ts'
import { registryIndex } from '#source/ui-core/lib/shape.ts'
import { bristolAxis, bristolTickFormat } from './bristol-axis.ts'
import { COVERAGE_MET, coverageCounts, coverageLabel, missingFieldsNote } from './coverage.ts'
import { replayHud } from './hud.ts'
import { narrativeScript } from './narrative.ts'
import { metricReadout } from './readout.ts'
import { eventDescriptions } from './replay-description.ts'
import { coverageNote, traceDays } from '../views/timeline/trace.ts'
import { activityDays } from '../views/overview/activity.ts'
import { bristolSourceText, latestReadouts, sessionWideNote, sourceGroups, stoolFields, stoolLengthLabel } from '../views/session/records.ts'
import { dailyFitWindowDays, dailyWindowNote, referenceHeading, referenceIntervalText } from '../views/flow/study.ts'
import { dailyPoints, summaryDays } from '../views/trends/series.ts'

const demo = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset
const context = makeContext()

describe('honesty F1: a void without device flow keeps "Average flow: not measured"', () => {
  const session = makeSession({ voids: [makeVoid({ volumeMl: 240, activeS: 20, flowAvailable: false, qAvgMlS: null, qMaxMlS: null })] })
  const script = narrativeScript(compile(session, context), session)

  it('never puts a number under urine.flow.avg or urine.flow.time in the deck or the event list', () => {
    const hud = replayHud(script)
    expect(hud.filter(h => h.id === M.urineFlowAvg)).toMatchObject([{ kind: 'unavailable', value: 'not measured' }])
    for (const h of hud) if (h.id === M.urineFlowAvg || h.id === M.urineFlowTime) expect(h.value).not.toMatch(/\d/)
    const facts = eventDescriptions(script, session).find(e => e.kind === 'urine')!.facts
    expect(facts.find(f => f.label === 'Average flow')).toMatchObject({ value: 'not measured', unavailable: true })
    for (const f of facts) if (f.id === M.urineFlowAvg || f.id === M.urineFlowTime) expect(f.value).not.toMatch(/\d/)
    expect(facts.some(f => f.label === 'Average flow (volume / active time)')).toBe(false)
    expect(hud.some(h => /volume \/ active time/.test(h.label) && h.id === M.urineFlowAvg)).toBe(false)
  })
})

describe('honesty F2: a reconstruction span is never shown as Wrap-up', () => {
  it('labels a span without a recorded wrap-up as a replay interval', () => {
    const s = makeSession({ stool: makeStool({ wrapUpS: null, activeEvacuationS: null, timeToFirstS: null }) })
    const script = narrativeScript(compile(s, context), s)
    const rows = replayHud(script)
    for (const h of rows) {
      if (h.id === 'hud.replay.interval') expect(['Replay interval', 'Interval before next event']).toContain(h.label)
      if (/^Wrap-up/.test(h.label)) expect(h.value).not.toMatch(/\d/)
    }
    const captions = script.events.flatMap(e => e.kind === 'caption' ? [e.text] : [])
    for (const text of captions) expect(text).not.toMatch(/^Wrap-up \d/)
    expect(captions.some(t => t.startsWith('Wrap-up not measured; replay interval '))).toBe(true)
  })

  it('states a measured wrap-up from the compiler caption with its measured kind', () => {
    const s = makeSession({ durationS: 539, stool: makeStool({ timeToFirstS: 232, activeEvacuationS: 233, wrapUpS: 74 }) })
    const script = narrativeScript(compile(s, context), s)
    const wrap = script.events.find(e => e.kind === 'caption' && e.text.startsWith('Wrap-up'))
    expect(wrap?.kind === 'caption' && wrap.text).toBe('Wrap-up 1 min 14 s (time compressed) (measured)')
  })
})

describe('release C3: who supplied the Bristol type', () => {
  it('names the winning field, never the device for a user entry', () => {
    expect(bristolSourceText({ v: 4, src: 'user-input.bss' }, 'device')).toBe('Entered by you in the app')
    expect(bristolSourceText({ v: 4, src: 'bss' }, null)).toBe('Device observation')
    expect(bristolSourceText({ v: 4, src: 'scores.bristolStoolScale' }, 'user')).toBe('Vendor score')
    expect(bristolSourceText({ v: 4 }, 'score')).toBe('Vendor score')
    expect(bristolSourceText({ v: 4 }, 'user')).toBe('Entered by you in the app')
    expect(bristolSourceText({ v: 4 }, null)).toBeNull()
  })
})

describe('release C4: timing coverage is not field completeness', () => {
  it('never calls a day complete, and reports a missing volume on a covered day', () => {
    const covered = demo.days.find(d => d.coverageOk && !d.inGap && d.metrics[M.dayUrineVolume]?.v === null)!
    expect(covered).toBeDefined()
    expect(coverageLabel(covered)).toBe(COVERAGE_MET)
    expect(missingFieldsNote(covered)).toMatch(/no volume/)
    const row = traceDays(demo).find(r => r.day === covered.day)!
    expect(row.coverage).not.toMatch(/complete/i)
    expect(coverageNote(row)).toContain(missingFieldsNote(covered)!)
    for (const d of activityDays(demo, undefined)) expect(d.coverage).not.toMatch(/^(?:Complete|Incomplete)$/)
    const counts = coverageCounts(demo.days)
    expect(counts.withVolumes).toBeLessThan(counts.met)
  })
})

describe('release C5: the source dialog follows inputs that are metrics', () => {
  it('shows the raw rows behind urine.flow.intermittency', () => {
    const session = demo.sessions.find(s => s.voids.length === 1 && typeof s.voids[0]!.metrics[M.urineIntermittency]?.v === 'number')!
    const defs = registryIndex(demo.registry)
    const def = defs.get(M.urineIntermittency)!
    const groups = sourceGroups(session, def, session.voids[0]!.metrics[M.urineIntermittency], defs)
    const series = groups.map(g => g.series)
    expect(series).toEqual(expect.arrayContaining(['urine.volume', 'urine.flow.avg', 'active-time.pee']))
    expect(sessionWideNote(session)).toBeNull()
    // the real account has at most one volume row a visit, so the demo has no multi-void
    // visit; the generator's doubleVoidRate option makes one
    const doubles = derive(
      generateSessions({ seed: 20261209, days: 20, endDate: '2026-11-30', timezone: 'America/New_York', doubleVoidRate: 0.2 }),
      { ...DEFAULT_SETTINGS, timezone: 'America/New_York' },
      { generatedAt: '2026-11-30T23:59:59Z', demo: true },
    )
    const many = doubles.sessions.find(s => s.voids.length > 1)!
    expect(many).toBeDefined()
    expect(sessionWideNote(many)).toMatch(/whole session/)
    expect(demo.sessions.filter(s => s.voids.length > 1)).toHaveLength(0)
  })
})

describe('release M3 and honesty F5: the fit says what it is and which voids it covers', () => {
  it('names the window and never calls the value a mean', () => {
    expect(referenceHeading(527)).toBe('Peak flow at 300 mL, all eligible voids (n = 527)')
    expect(dailyFitWindowDays(demo)).toBe(90)
    expect(dailyWindowNote(demo)).toContain('trailing 90 days')
    // N1: the fit covers only eligible voids, never "all recorded voids" (the coverage list
    // on the same panel counts every void).
    expect(dailyWindowNote(demo)).toMatch(/^One fit over all eligible voids, with no time window\./)
    expect(referenceHeading(527) + dailyWindowNote(demo)).not.toMatch(/recorded voids/)
    const text = referenceIntervalText({ v: 24, lo: 23, hi: 25 })
    expect(text).toContain('not the mean')
    expect(text).toContain('square-root scale, squared')
    expect(text).not.toMatch(/interval for the fitted mean/)
  })
})

describe('honesty F6: the latest value and its baseline refer to the same day', () => {
  it('takes the prior median from the latest available day when the last day is withheld', () => {
    const def = demo.registry.find(d => d.id === M.dayUrineVolume)!
    const points = dailyPoints(demo, def)
    const last = points.at(-1)!
    expect(last.value).toBeNull()
    const { latest, reference, withheld } = summaryDays(points)
    expect(reference).toBe(latest)
    expect(reference!.day).not.toBe(last.day)
    expect(withheld?.day).toBe(last.day)
    expect(reference!.median).toBe(demo.baselines[M.dayUrineVolume]!.find(b => b.day === latest!.day)!.median)
  })
})

describe('honesty F10: Bristol axes tick whole types', () => {
  it('formats 1 to 7 without decimals', () => {
    expect([1, 2, 7].map(bristolTickFormat)).toEqual(['1', '2', '7'])
    expect(bristolTickFormat(1.5)).toBe('')
    const axis = bristolAxis([.7, 7.3], 'Bristol type')
    expect(axis.ticks.map(axis.tickFormat).join('|')).toBe('1|2|3|4|5|6|7')
  })
})

describe('visual D8: modeled values agree with their inputs', () => {
  it('describes mixed buoyancy as mixed, not as sinking', () => {
    const result = compilePlayground({ stool: true, bristol: 7, buoyancy: 'mixed' }, demo.registry)
    if (!result.ok) throw new Error('playground compile failed')
    const script = narrativeScript(result.script)
    const stool = eventDescriptions(script, null).find(e => e.kind === 'stool')!
    const water = stool.facts.find(f => f.label === 'In the water')!
    expect(water.value).toMatch(/^some float, some sink/)
    expect(water.value).not.toMatch(/^sinks/)
  })

  it('labels the Bristol 1 length as the pieces combined', () => {
    const session = makeSession({ stool: makeStool({ bristol: 1, evacuations: 2 }) })
    const script = narrativeScript(compile(session, context), session)
    const hud = replayHud(script).find(h => h.id === M.stoolLength)!
    // N2: one parenthetical, and the per-evacuation fact names only its own pieces
    expect(hud.label).toBe('Stool length, all pieces combined (modeled)')
    const lengths = eventDescriptions(script, session).filter(e => e.kind === 'stool').map(e => e.facts.find(f => f.label.startsWith('Length'))!.label)
    expect(lengths).toEqual([
      "Length of this evacuation's pieces combined (1 of 2 evacuations)",
      "Length of this evacuation's pieces combined (1 of 2 evacuations)",
    ])
    const single = makeSession({ stool: makeStool({ bristol: 1, evacuations: 1 }) })
    const one = eventDescriptions(narrativeScript(compile(single, context), single), single).find(e => e.kind === 'stool')!
    expect(one.facts.find(f => f.label.startsWith('Length'))!.label).toBe('Length, all pieces combined')
    expect(stoolLengthLabel({ bristol: 1 })).toBe('Stool length, all pieces combined')
    expect(stoolLengthLabel({ bristol: 4 })).toBe('Stool length')
    const pellets = demo.sessions.find(s => s.stool?.bristol === 1 && s.voids.length === 0)
    if (pellets) expect(latestReadouts(pellets).find(r => r.id === M.stoolLength)?.label).toBe('Stool length, all pieces combined')
  })
})

describe('honesty F7 units: counts name what they count and are never printed in braces', () => {
  it('uses the registry units and hides the annotation', () => {
    expect(stoolFields.find(f => f.id === M.stoolEvacuations)?.unit).toBe('{evacuation}')
    expect(stoolFields.find(f => f.id === M.stoolTpWads)?.unit).toBe('{wad}')
    const def = demo.registry.find(d => d.id === M.lifetimeVoidCount)!
    expect(metricReadout(demo.lifetime[M.lifetimeVoidCount], def).unit).toBe('')
    expect(metricReadout({ v: -1 }, { ...def, id: 'x' }).unavailable).toBe(true)
  })
})

describe('webtext N3: a reason in place of the stool mass band is unavailable, never a modeled badge', () => {
  const session = makeSession({
    durationS: 300,
    stool: makeStool({ bristol: 4, volume: null, diameter: null }),
    metrics: {
      [M.stoolMassBand]: { v: null, reason: 'poo.volume not present' },
      [M.stoolLength]: { v: null, reason: 'poo.volume not present' },
    },
  })
  const script = narrativeScript(compile(session, context), session)

  it('the HUD shows the mass band and the length alike: the reason, unavailable, no unit', () => {
    const hud = replayHud(script)
    for (const id of [M.stoolMassBand, M.stoolLength]) {
      const row = hud.find(h => h.id === id)!
      expect(row, id).toMatchObject({ kind: 'unavailable', value: 'poo.volume not present', unit: '' })
    }
  })

  it('the event list flags the mass band fact unavailable', () => {
    const stool = eventDescriptions(script, session).find(e => e.kind === 'stool')!
    // the mass band is described as the modeled stool volume (or, from older scripts, as a generic mass row)
    const mass = stool.facts.filter(f => f.id === M.stoolMassBand || /mass|^Stool volume \(modeled\)$/i.test(f.label))
    expect(mass.length).toBeGreaterThan(0)
    for (const f of mass) {
      expect(f.value, f.label).not.toMatch(/\d/)
      expect(f.unavailable, f.label).toBe(true)
    }
  })

  it('a stool without a Bristol type shows the registry reason for the length, unavailable', () => {
    const typeless = makeSession({ durationS: 300, stool: makeStool({ bristol: null, diameter: 'medium', volume: 'medium' }) })
    const row = replayHud(narrativeScript(compile(typeless, context), typeless)).find(h => h.id === M.stoolLength)!
    expect(row).toMatchObject({ kind: 'unavailable', unit: '' })
    expect(row.value).toMatch(/^not modeled without a Bristol type/)
  })
})
