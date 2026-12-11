import { describe, expect, it } from 'vitest'
import type { FlushScript, StoolEvent, UrineEvent } from '../../contracts/script.ts'
import { FIXTURE_SCRIPTS } from '../../script/index.ts'
import { M } from '../../contracts/metric-ids.ts'
import { derive } from '../../derive/index.ts'
import { realCombined, realPeeOnly } from '../../derive/real-shape.ts'
import { UTC_SETTINGS } from '../../derive/testing.ts'
import { compile } from '../../script/compile.ts'
import {
  activeEventIndices,
  describeAsText,
  describeEvents,
  describeReadouts,
  DRAWN_FLOW_ACTIVE_TIME_LABEL,
  DRAWN_FLOW_DEFAULT_LABEL,
  DRAWN_FLOW_UNKNOWN_SOURCE_LABEL,
  DRAWN_WITH_GAP_NOTE,
  DRAWN_FLOW_CAPPED_LABEL,
  emptyReason,
  fmtClock,
  fmtNum,
  isCappedUrine,
  isReplayable,
  modeledText,
  MODELED_STREAM_FLOW_MEASURED_NOTE,
  MODELED_STREAM_MEASURED_AVG_LABEL,
  MODELED_STREAM_NOTE,
  NOT_MEASURED_TEXT,
  posterTime,
  realClockText,
  realPlacementText,
  realTimeAt,
  scrubValueText,
  summarize,
  VOLUME_STREAM_MODELED_TEXT,
  windowsOverlap,
  hudOwnerKinds,
} from './describe.ts'

function script(over: Partial<FlushScript>): FlushScript {
  return {
    version: 1,
    sessionId: 'test',
    seed: 1,
    posture: 'seated',
    dropHeightCm: 15,
    durationS: 20,
    realDurationS: 60,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: 1, realT: 0 },
      { simT: 4, realT: 40 },
      { simT: 15, realT: 51 },
      { simT: 20, realT: 51 },
    ],
    events: [],
    hud: [],
    disclaimer: 'Reconstruction, not a recording.',
    demo: true,
    ...over,
  }
}

const urine: UrineEvent = {
  kind: 'urine',
  t0: 4,
  t1: 14,
  voidIndex: 0,
  volumeMl: 200,
  curve: [
    { t: 4, q: 0 },
    { t: 9, q: 30 },
    { t: 14, q: 0 },
  ],
  envelope: null,
  exitAreaMm2: 21.4,
  colorHex: '#e8d87a',
  colorMeasured: false,
  flowMeasured: true,
}

const stool: StoolEvent = {
  kind: 'stool',
  t0: 5,
  t1: 9,
  evacuationIndex: 0,
  bristol: 4,
  bristolAssumed: true,
  sizeAssumed: false,
  preset: 'log',
  diameterCm: 2.5,
  lengthCm: 12,
  volumeMl: 60,
  pieces: 3,
  pieceDensity: [1.06, 0.98, 1.06],
  extrusionSpeedCmS: 3,
}

describe('clock formatting', () => {
  it('formats minutes and seconds, with optional tenths', () => {
    expect(fmtClock(0)).toBe('0:00')
    expect(fmtClock(65.4)).toBe('1:05')
    expect(fmtClock(65.46, true)).toBe('1:05.4')
    expect(fmtClock(-3)).toBe('0:00')
    expect(fmtClock(Number.NaN, true)).toBe('0:00.0')
  })

  it('trims trailing zeros in numbers', () => {
    expect(fmtNum(12.0, 1)).toBe('12')
    expect(fmtNum(12.25, 1)).toBe('12.3')
    expect(fmtNum(Number.POSITIVE_INFINITY)).toBe('?')
  })
})

describe('realTimeAt', () => {
  const s = script({})
  it('interpolates the timeline and holds at both ends', () => {
    expect(realTimeAt(s, 0.5)).toBe(0)
    expect(realTimeAt(s, 2.5)).toBeCloseTo(20)
    expect(realTimeAt(s, 4)).toBe(40)
    expect(realTimeAt(s, 18)).toBe(51)
    expect(realTimeAt(s, 99)).toBe(51)
    expect(realTimeAt(s, Number.NaN)).toBe(0)
  })

  it('tolerates an empty timeline', () => {
    expect(realTimeAt(script({ timeline: [] }), 3)).toBe(0)
  })
})

describe('replayability and the poster frame', () => {
  it('treats a script with only captions and a flush as empty, and says why', () => {
    const s = script({
      events: [
        { kind: 'caption', t0: 1, t1: 4, text: 'Urination detected, volume not measured' },
        { kind: 'flush', t: 10 },
      ],
    })
    expect(isReplayable(s)).toBe(false)
    expect(emptyReason(s)).toMatch(/volume was not measured/)
    expect(emptyReason(script({}))).toMatch(/no measured urination/)
    expect(posterTime(s)).toBe(0)
  })

  it('poses the poster shortly after the first physical event starts', () => {
    const s = script({ events: [urine, { kind: 'flush', t: 15 }] })
    expect(isReplayable(s)).toBe(true)
    const t = posterTime(s)
    expect(t).toBeGreaterThan(urine.t0)
    expect(t).toBeLessThanOrEqual(urine.t1)
  })

  it('lists the events active at a time, point events for one second', () => {
    const s = script({ events: [urine, stool, { kind: 'paper', t: 15 }] })
    expect(activeEventIndices(s, 6)).toEqual([0, 1])
    expect(activeEventIndices(s, 15.5)).toEqual([2])
    expect(activeEventIndices(s, 17)).toEqual([])
  })
})

describe('describeEvents', () => {
  it('labels measured inputs as measured and every reconstruction as modeled', () => {
    const [u, st] = describeEvents(script({ events: [urine, stool] }))
    expect(u!.title).toBe('Urination 1')
    const kinds = Object.fromEntries(u!.facts.map((f) => [f.label, f.kind]))
    expect(kinds['Volume']).toBe('measured')
    expect(kinds['Average flow']).toBe('measured')
    expect(kinds['Peak of the drawn curve']).toBe('modeled')
    expect(kinds['Colour (default, not measured)']).toBe('modeled')
    const vol = u!.facts.find((f) => f.label === 'Volume')
    expect(vol!.value).toBe('200 mL')
    // the curve flows for 10 s, so the average reads 200 / 10
    expect(u!.facts.find((f) => f.label === 'Average flow')!.value).toBe('20 mL/s')

    expect(st!.title).toBe('Stool 1')
    const bss = st!.facts.find((f) => f.label === 'Bristol type')!
    expect(bss.kind).toBe('modeled')
    expect(bss.value).toMatch(/unknown, drawn as type 4/)
    expect(st!.facts.find((f) => f.label === 'In the water')!.value).toBe(
      'buoyancy not reported; 1 of 3 pieces drawn floating (no band available: a drawing choice, not a measurement)',
    )
    expect(st!.facts.filter((f) => f.kind === 'measured')).toEqual([])
  })

  it('marks default flow as modeled and notices a drawn gap', () => {
    const paused: UrineEvent = {
      ...urine,
      flowMeasured: false,
      t1: 20,
      curve: [
        { t: 4, q: 0 },
        { t: 7, q: 30 },
        { t: 9, q: 0 },
        { t: 15, q: 0 },
        { t: 17, q: 30 },
        { t: 20, q: 0 },
      ],
    }
    const [u] = describeEvents(script({ events: [paused] }))
    // the drawing rate of an older script is modeled and never labelled 'Average flow' (honesty-F1)
    expect(u!.facts.find((f) => f.label === DRAWN_FLOW_UNKNOWN_SOURCE_LABEL)!.kind).toBe('modeled')
    // H4: the gap is named as active time beyond the device's usual onset and tail time,
    // not as a pause in the flow
    expect(u!.note).toBe(DRAWN_WITH_GAP_NOTE)
    expect(u!.note).not.toMatch(/pause|intermitt/i)
  })

  it('numbers paper uses and marks the flush as added by the replay', () => {
    const items = describeEvents(script({ events: [{ kind: 'paper', t: 12 }, { kind: 'paper', t: 13 }, { kind: 'flush', t: 15 }] }))
    expect(items.map((i) => i.title)).toEqual(['Toilet paper 1 of 2', 'Toilet paper 2 of 2', 'Flush'])
    expect(items[2]!.facts[0]!.kind).toBe('modeled')
    expect(items[0]!.realT0).toBeCloseTo(48)
  })

  it('describes every compiled fixture script without throwing', () => {
    for (const s of FIXTURE_SCRIPTS) {
      const items = describeEvents(s)
      expect(items).toHaveLength(s.events.length)
      items.forEach((item, i) => expect(item.index).toBe(i))
      const text = describeAsText(s)
      expect(text[0]).toMatch(/^Replay of /)
      expect(text.join('\n')).not.toMatch(/\u2014/)
    }
  })
})

describe('summarize', () => {
  it('counts events and gives both clocks', () => {
    expect(summarize(script({ events: [urine, stool, { kind: 'paper', t: 15 }] }))).toBe(
      '1 urination, 1 stool evacuation, 1 paper use; replay 0:20 for a real session of 1:00.',
    )
    expect(summarize(script({}))).toMatch(/^no physical events/)
  })
})

describe('modeled facts show their band', () => {
  it('formats a modeled value with its band, and says when the drawn value differs', () => {
    expect(modeledText(18.9, 'cm', { v: 18.9, lo: 12.6, hi: 28.3 })).toBe('18.9 cm (12.6 to 28.3)')
    // a capped duration raises the drawn speed above the modeled value and its band
    expect(modeledText(4.1, 'cm/s', { v: 2, lo: 1, hi: 3 })).toBe('drawn at 4.1 cm/s; modeled 2 cm/s (1 to 3)')
    // no modeled value or band to compare with: never a bare number (HON-02, NUM-03)
    expect(modeledText(9.44, 'cm', undefined)).toBe('9.4 cm (no band available: the session gives no band for this value)')
    expect(modeledText(9.44, 'cm', { v: null, reason: 'x' }, 1, 1, 'why not.')).toBe('9.4 cm (no band available: why not)')
    // a band alone (no point value)
    expect(modeledText(2, 'cm/s', { v: null, lo: 1, hi: 3 })).toBe('2 cm/s (1 to 3)')
    // a session total split evenly over evacuations
    expect(modeledText(9.5, 'cm', { v: 19, lo: 12.6, hi: 28.2 }, 1, 2)).toBe('9.5 cm (6.3 to 14.1)')
    expect(modeledText(40, 'cm', { v: 30, lo: 20, hi: 50 })).toBe('drawn at 40 cm; modeled 30 cm (20 to 50)')
  })

  it('the stool event uses the session bands; measured facts stay bare', () => {
    const measuredStool: StoolEvent = { ...stool, bristolAssumed: false, lengthCm: 18.9, extrusionSpeedCmS: 4.1 }
    const session = {
      metrics: {
        'stool.length': { v: 18.9, lo: 12.6, hi: 28.3 },
        'stool.extrusion_speed': { v: 2, lo: 1, hi: 3 },
      },
    }
    const [st] = describeEvents(script({ events: [measuredStool] }), session)
    const by = Object.fromEntries(st!.facts.map((f) => [f.label, f]))
    expect(by['Length']!.value).toBe('18.9 cm (12.6 to 28.3)')
    expect(by['Extrusion speed']!.value).toBe('drawn at 4.1 cm/s; modeled 2 cm/s (1 to 3)')
    expect(by['Bristol type']).toEqual({ label: 'Bristol type', value: '4', kind: 'measured', id: 'stool.bristol' })
    // without the session (playground) the length band comes from the volume and diameter
    // class bands (length = 4 V / (pi d^2)); the speed falls back to the Bristol band
    const [bare] = describeEvents(script({ events: [measuredStool] }))
    expect(bare!.facts.find((f) => f.label === 'Length')!.value).toMatch(/^18\.9 cm \([\d.]+ to [\d.]+\)$/)
    expect(bare!.facts.find((f) => f.label === 'Extrusion speed')!.value).toBe('drawn at 4.1 cm/s; modeled range 1 to 3 cm/s')
  })
})

describe('HUD items the list has no wording for', () => {
  const hud = [
    { id: 'urine.volume', label: 'Void volume', value: '200', unit: 'mL', kind: 'measured' as const, t0: 4, t1: 14 },
    { id: 'hud.urine.timing', label: 'Urination timing', value: 'placed to fit the session', unit: '', kind: 'modeled' as const, t0: 4, t1: 14 },
    { id: 'session.duration', label: 'Session duration', value: '60', unit: 's', kind: 'measured' as const },
    { id: 'hud.something.new', label: 'Something new', value: '3', unit: 'x', kind: 'derived' as const, t0: 100, t1: 110 },
  ]

  it('attaches windowed ones to the event they overlap, generically, with their kind', () => {
    const [u] = describeEvents(script({ events: [urine], hud }))
    const timing = u!.facts.find((f) => f.label === 'Urination timing')
    expect(timing).toEqual({ label: 'Urination timing', value: 'placed to fit the session', kind: 'modeled', generic: true, id: 'hud.urine.timing' })
    // the volume is already stated by the event itself, so it is not repeated
    expect(u!.facts.map((f) => f.label)).not.toContain('Void volume')
  })

  it('a modeled HUD count with only a note in parentheses still says it has no band (release C7)', () => {
    // a stool readout is listed under the stool it describes
    const rows = [{ id: 'hud.stool.pieces', label: 'Long stool', value: 'drawn in 4 pieces (modeled length is over 20 cm)', unit: '', kind: 'modeled' as const, t0: 5, t1: 9 }]
    const [st] = describeEvents(script({ events: [stool], hud: rows }))
    const f = st!.facts.find((x) => x.label === 'Long stool')!
    expect(f.value).toMatch(/\d\s+to\s+-?\d|no band available/)
    expect(f.kind).toBe('modeled')
  })

  it('a HUD row whose value is only a dataset reason is a missing value: unavailable, so no badge (honesty-F9)', () => {
    const rows = [{ id: 'hud.something.mass', label: 'Stool mass band (modeled)', value: 'poo.volume not present', unit: 'g', kind: 'modeled' as const, t0: 4, t1: 14 }]
    const [u] = describeEvents(script({ events: [urine], hud: rows }))
    const f = u!.facts.find((x) => x.label === 'Stool mass band (modeled)')!
    expect(f).toMatchObject({ value: 'poo.volume not present', unavailable: true })
  })

  it('lists the rest once, as readouts for the whole replay', () => {
    const r = describeReadouts(script({ events: [urine], hud }))
    expect(r.map((f) => `${f.label}: ${f.value} (${f.kind})`)).toEqual([
      'Session duration: 60 s (measured)',
      'Something new: 3 x (derived)',
    ])
    expect(describeAsText(script({ events: [urine], hud }))[1]).toMatch(/^Throughout: Session duration 60 s \(measured\)/)
  })

  it('shows an unknown event kind by name instead of dropping it', () => {
    const odd = { kind: 'sparkle', t0: 1, t1: 2, text: 'new' } as unknown as UrineEvent
    const [item] = describeEvents(script({ events: [odd] }))
    expect(item!.title).toBe('Sparkle')
    expect(item!.note).toBe('new')
  })
})

describe('fix2: urine timing and average-flow source', () => {
  const items = (ev: UrineEvent, hud: FlushScript['hud'] = []) => describeEvents(script({ events: [ev], hud }))[0]!
  it('labels the average flow by UrineEvent.avgFlowSource', () => {
    const m = items({ ...urine, avgFlowSource: 'measured' }).facts.find((f) => f.label.startsWith('Average flow'))
    expect(m).toMatchObject({ label: 'Average flow', kind: 'measured' })
    const a = items({ ...urine, flowMeasured: false, avgFlowSource: 'active-time' }).facts.find((f) => f.label.startsWith('Average flow'))
    // volume / active time is not the average flow (volume / flow time): its own label, no urine.flow.avg id
    const all = items({ ...urine, flowMeasured: false, avgFlowSource: 'active-time' }).facts
    expect(a).toMatchObject({ label: 'Average flow', value: 'not measured', unavailable: true })
    const drawn = all.find((f) => f.label === DRAWN_FLOW_ACTIVE_TIME_LABEL)
    expect(drawn).toMatchObject({ kind: 'derived' })
    expect(drawn!.id).toBeUndefined()
    // the assumed default drawing rate never starts with 'Average flow' (honesty-F1)
    const dAll = items({ ...urine, flowMeasured: false, avgFlowSource: 'default' }).facts
    expect(dAll.find((f) => f.label === DRAWN_FLOW_DEFAULT_LABEL)).toMatchObject({ kind: 'modeled' })
    expect(dAll.filter((f) => f.label.startsWith('Average flow'))).toEqual([{ label: 'Average flow', value: 'not measured', kind: 'derived', unavailable: true }])
    // older scripts without the field keep the cautious wording
    const oldAll = items({ ...urine, flowMeasured: false }).facts
    expect(oldAll.find((f) => f.label === DRAWN_FLOW_UNKNOWN_SOURCE_LABEL)?.kind).toBe('modeled')
    for (const f of [...dAll, ...oldAll]) if (f.label.startsWith('Average flow')) expect(f.value).not.toMatch(/\d/)
  })
  it('relabels the drawn rate and duration as a capped model when the compiler drew the flow faster (honesty-F1)', () => {
    const hud = [{ id: 'hud.urine.replay_length', label: 'Replay length', value: 'shortened to 1 min (flow drawn faster than measured)', unit: '', kind: 'modeled' as const, t0: urine.t0, t1: urine.t1 }]
    const facts = items({ ...urine, flowMeasured: false, avgFlowSource: 'active-time' }, hud).facts
    expect(facts.some((f) => f.label === DRAWN_FLOW_ACTIVE_TIME_LABEL)).toBe(false)
    expect(facts.find((f) => f.label === DRAWN_FLOW_CAPPED_LABEL)).toMatchObject({ kind: 'modeled', value: expect.stringMatching(/drawing choice/) })
    expect(facts.find((f) => f.label === 'Stream drawn for (capped model)')).toMatchObject({ kind: 'modeled', value: expect.stringMatching(/drawing choice/) })
    expect(facts.some((f) => f.label === 'Stream drawn for')).toBe(false)
    expect(facts.find((f) => f.label === 'Average flow')).toMatchObject({ value: 'not measured', unavailable: true })
  })
  it('shows timing other than delivered as modeled timing with a short phrase, once', () => {
    expect(items({ ...urine, timing: 'delivered' }).facts.some((f) => f.label.startsWith('Timing'))).toBe(false)
    const hud = [{ id: 'hud.urine.timing', label: 'Void timing', value: 'not measured (modeled placement)', unit: '', kind: 'modeled' as const, t0: 4, t1: 14 }]
    const it1 = items({ ...urine, timing: 'none' }, hud)
    const timing = it1.facts.filter((f) => /timing/i.test(f.label))
    expect(timing).toEqual([{ label: 'Timing (modeled)', value: 'no timestamp, placement modeled', kind: 'modeled' }])
    expect(items({ ...urine, timing: 'as-end' }).facts.at(-1)).toMatchObject({ value: 'timestamp read as the end of the void', kind: 'modeled' })
    expect(items({ ...urine, timing: 'fitted' }).facts.at(-1)).toMatchObject({ value: 'moved to fit the session', kind: 'modeled' })
    // without the field the HUD item is still listed
    expect(items(urine, hud).facts.some((f) => f.label === 'Void timing')).toBe(true)
  })
  it('does not call a reconstructed clock a real session length', () => {
    const hud = [{ id: 'hud.session.clock', label: 'Session clock', value: 'not measured (session length unknown; real time shown covers the events only)', unit: '', kind: 'modeled' as const }]
    const text = summarize(script({ events: [urine], hud }))
    expect(text).not.toMatch(/real session of/)
    expect(text).toMatch(/Session length not measured/)
  })
})

describe('polish U-07: a missing flow is never badged measured, and the list agrees with the HUD', () => {
  const items = (ev: UrineEvent, hud: FlushScript['hud'] = []) => describeEvents(script({ events: [ev], hud }))[0]!
  const measuredFacts = (facts: { label: string; value: string; kind: string }[]) => facts.filter((f) => f.kind === 'measured')

  it('says "Average flow: not measured" with no badge (unavailable) when the device gave no flow', () => {
    for (const avgFlowSource of ['active-time', 'default', undefined] as const) {
      const ev: UrineEvent = { ...urine, flowMeasured: false, ...(avgFlowSource ? { avgFlowSource } : {}) }
      const facts = items(ev).facts
      expect(facts.find((f) => f.label === 'Average flow')).toEqual({ label: 'Average flow', value: 'not measured', kind: 'derived', unavailable: true })
      // no flow time either: the dataset's flow time is null, and the drawn duration is modeled with its reason
      expect(facts.find((f) => f.label === 'Flow time')).toMatchObject({ value: 'not measured', unavailable: true })
      expect(facts.find((f) => f.label === 'Stream drawn for')).toMatchObject({ kind: 'modeled', value: expect.stringMatching(/no band available/) })
      expect(facts.some((f) => f.id === M.urineFlowAvg || f.id === M.urineFlowTime)).toBe(false)
      expect(measuredFacts(facts).map((f) => f.label)).not.toContain('Average flow')
    }
  })

  it('an average without a peak (F2) is measured and not called capped; the peak says default shape', () => {
    const ev: UrineEvent = { ...urine, flowMeasured: false, avgFlowSource: 'measured', peakFlowSource: 'modeled', capped: false }
    const facts = items(ev).facts
    const avg = facts.filter((f) => f.label.startsWith('Average flow'))
    expect(avg).toHaveLength(1)
    expect(avg[0]).toMatchObject({ label: 'Average flow', kind: 'measured', id: M.urineFlowAvg })
    expect(facts.some((f) => /capped/i.test(f.label))).toBe(false)
    expect(facts.find((f) => f.label === 'Peak flow')).toMatchObject({ value: 'not measured (default shape)', unavailable: true, id: M.urineFlowMax })
    expect(facts.find((f) => f.label.startsWith('Flow time'))).toMatchObject({ label: 'Flow time (volume / average flow)', kind: 'derived' })
    expect(facts.find((f) => f.label === 'Peak of the drawn curve')!.value).toMatch(/default shape/)
  })

  it('a compiled avg-only void (F2) with its HUD lists "Peak flow" exactly once', () => {
    const ds = derive(
      [realPeeOnly({ id: 'avg-only', startMs: Date.parse('2026-12-01T07:00:00.000Z'), volumeMl: 300, qAvgMlS: 15, avgOnly: true })],
      UTC_SETTINGS,
      { generatedAt: '2026-12-09T12:00:00Z', demo: true },
    )
    const session = ds.sessions[0]!
    const compiled = compile(session, { settings: { ...ds.settings, posture: 'auto' }, registry: ds.registry, demo: true })
    // the HUD row is there and overlaps the void, so without the dedupe it would be attached too
    expect(compiled.hud.filter((h) => h.id === M.urineFlowMax)).toHaveLength(1)
    const list = describeEvents(compiled, session)
    const urineItem = list.find((i) => i.kind === 'urine')!
    const peaks = urineItem.facts.filter((f) => f.label.startsWith('Peak flow'))
    expect(peaks).toHaveLength(1)
    expect(peaks[0]).toMatchObject({ value: 'not measured (default shape)', id: M.urineFlowMax, unavailable: true })
    expect(list.flatMap((i) => i.facts).filter((f) => f.label.startsWith('Peak flow'))).toHaveLength(1)
    expect(describeReadouts(compiled).filter((f) => f.label.startsWith('Peak flow'))).toEqual([])
  })

  it('reads the capped flag when the script carries it', () => {
    const capped = items({ ...urine, flowMeasured: false, avgFlowSource: 'measured', peakFlowSource: 'measured', capped: true }).facts
    expect(capped.some((f) => /capped/i.test(f.label))).toBe(true)
    expect(isCappedUrine({ flowMeasured: false, avgFlowSource: 'measured', peakFlowSource: 'modeled', capped: false })).toBe(false)
    // an older script without the flags: flowMeasured false with a measured average meant capped
    expect(isCappedUrine({ flowMeasured: false, avgFlowSource: 'measured' })).toBe(true)
    expect(isCappedUrine({ flowMeasured: true, avgFlowSource: 'measured' })).toBe(false)
  })

  it('does not trust avgFlowSource "measured" when flowMeasured is false', () => {
    const facts = items({ ...urine, flowMeasured: false, avgFlowSource: 'measured' }).facts
    expect(facts.filter((f) => f.label.startsWith('Average flow')).every((f) => f.kind !== 'measured')).toBe(true)
  })

  it('never badges a non-finite average measured', () => {
    const flat: UrineEvent = { ...urine, curve: [{ t: 4, q: 0 }, { t: 14, q: 0 }] }
    const f = items(flat).facts.filter((x) => x.label.startsWith('Average flow'))
    expect(f.every((x) => x.kind !== 'measured' && x.value !== '? mL/s')).toBe(true)
  })

  it('shows a HUD "Peak flow: not measured" readout as derived even when an older script says measured', () => {
    const hud = [
      { id: M.urineFlowMax, label: 'Peak flow', value: 'not measured', unit: '', kind: 'measured' as const, t0: 4, t1: 14 },
      { id: 'hud.other', label: 'Something', value: 'unavailable', unit: '', kind: 'measured' as const },
    ]
    const ev: UrineEvent = { ...urine, flowMeasured: false, avgFlowSource: 'active-time' }
    const facts = items(ev, hud).facts
    expect(facts.find((f) => f.label === 'Peak flow')).toMatchObject({ value: 'not measured', kind: 'derived', unavailable: true })
    const thru = describeReadouts(script({ events: [ev], hud }))
    expect(thru.find((f) => f.label === 'Something')).toMatchObject({ kind: 'derived', unavailable: true })
    // the same facts in the text alternative: the reason, and no provenance word at all
    const text = describeAsText(script({ events: [ev], hud })).join('\n')
    expect(text).toMatch(/Peak flow not measured[;.]/)
    expect(text).toMatch(/Average flow not measured;/)
    expect(text).not.toMatch(/not measured \((measured|derived|modeled)\)/)
  })

  it('keeps a measured flow measured', () => {
    const f = items({ ...urine, avgFlowSource: 'measured' }).facts.filter((x) => x.label.startsWith('Average flow'))
    expect(f).toEqual([{ label: 'Average flow', value: '20 mL/s', kind: 'measured', id: 'urine.flow.avg' }])
  })
})

describe('replay caps never relabel measured values (NUM-01, NUM-02)', () => {
  it('shows the measured paper count, and the capped drawn count as modeled', async () => {
    const { compile } = await import('../../script/compile.ts')
    const { makeContext, makeSession, makeStool } = await import('../../script/testing.ts')
    const session = makeSession({ durationS: 3000, stool: makeStool({ tpWads: 145 }) })
    const s = compile(session, makeContext())
    for (const withSession of [true, false]) {
      const items = describeEvents(s, withSession ? session : undefined).filter((i) => i.kind === 'paper')
      expect(items.length).toBe(100)
      const facts = items[0]!.facts
      expect(facts.find((f) => f.label === 'Paper uses')).toEqual({ label: 'Paper uses', value: '145', kind: 'measured', id: 'stool.tp_wads' })
      expect(facts.find((f) => f.label === 'Paper uses drawn')).toEqual({
        label: 'Paper uses drawn',
        value: '100 (no band available: count capped for the replay)',
        kind: 'modeled',
      })
      expect(facts.some((f) => f.kind === 'measured' && f.value === '100')).toBe(false)
    }
  })

  it('keeps a measured average flow measured when the replay caps the flow time', async () => {
    const { compile } = await import('../../script/compile.ts')
    const { makeContext, makeSession, makeVoid } = await import('../../script/testing.ts')
    const session = makeSession({ durationS: 1200, voids: [makeVoid({ volumeMl: 600, qAvgMlS: 1, qMaxMlS: 2, activeS: 600 })] })
    const s = compile(session, makeContext())
    for (const withSession of [true, false]) {
      const it = describeEvents(s, withSession ? session : undefined).find((i) => i.kind === 'urine')!
      const flow = it.facts.filter((f) => /flow/i.test(f.label))
      expect(flow).toContainEqual({ label: 'Average flow', value: '1 mL/s', kind: 'measured', id: 'urine.flow.avg' })
      expect(flow.some((f) => f.value === NOT_MEASURED_TEXT)).toBe(false)
      expect(flow.find((f) => /^Average flow drawn/.test(f.label))).toMatchObject({ value: expect.stringMatching(/^5 mL\/s \(no band available: /), kind: 'modeled' })
      expect(flow.find((f) => /^Average flow drawn/.test(f.label))!.label).toMatch(/capped/)
      expect(flow).toContainEqual({ label: 'Flow time (volume / average flow)', value: '600 s', kind: 'derived' })
      expect(flow.find((f) => /^Flow time drawn/.test(f.label))).toMatchObject({ value: expect.stringMatching(/^120 s \(no band available: /), kind: 'modeled' })
    }
  })
})

describe('every modeled quantity carries a band or says why not (NUM-03, HON-02)', () => {
  /** a modeled fact with a number and a unit must show "lo to hi" or "no band available" */
  const bare = (value: string): boolean =>
    /\d/.test(value) && /(mm²|cm\/s|cm|mL\/s|mL|\bs\b)/.test(value) && !/ to /.test(value) && !/no band available/.test(value) && !/capped/.test(value)

  it('holds over the script fixtures', async () => {
    const { FIXTURE_SCRIPTS, FIXTURE_SESSIONS } = await import('../../script/fixtures.ts')
    let modeled = 0
    FIXTURE_SCRIPTS.forEach((s, i) => {
      for (const it of describeEvents(s, FIXTURE_SESSIONS[i])) {
        for (const f of it.facts) {
          if (f.kind !== 'modeled' || f.generic || /Pieces|Timing|Flow time/.test(f.label)) continue
          modeled += 1
          expect(bare(f.value), `${it.title}: ${f.label} = ${f.value}`).toBe(false)
        }
      }
    })
    expect(modeled).toBeGreaterThan(0)
  })

  it('holds over the demo sessions and the playground', async () => {
    const { readFileSync } = await import('node:fs')
    const { validateDataset } = await import('../lib/data.ts')
    const { compileForDataset, compilePlayground } = await import('./compile.ts')
    const ds = validateDataset(JSON.parse(readFileSync(new URL('../../../fixtures/demo/derived.json', import.meta.url), 'utf8')))
    let n = 0
    const check = (items: ReturnType<typeof describeEvents>): void => {
      for (const it of items) {
        for (const f of it.facts) {
          if (f.kind !== 'modeled' || f.generic || /Pieces|Timing|Flow time/.test(f.label)) continue
          expect(bare(f.value), `${it.title}: ${f.label} = ${f.value}`).toBe(false)
        }
      }
    }
    for (const s of ds.sessions.slice(0, 120)) {
      const o = compileForDataset(s, ds)
      if (!o.ok) continue
      n += 1
      check(describeEvents(o.script, s))
    }
    expect(n).toBeGreaterThan(20)
    const p = compilePlayground({}, ds.registry)
    if (p.ok) check(describeEvents(p.script, { metrics: {} }))
  })
})

describe('the real clock is called real only when the session length was measured (release C2)', () => {
  const unknownClock = [{ id: 'hud.session.clock', label: 'Session clock', value: 'not measured (session length unknown; real time shown covers the events only)', unit: '', kind: 'modeled' as const }]
  it('says "not measured" in the visible clock and the scrubber text, and marks every placement modeled', () => {
    const s = script({ events: [urine], hud: unknownClock, realDurationS: 52 })
    expect(realClockText(s, 20)).toBe('real time not measured')
    expect(scrubValueText(s, 20)).toBe('Replay 0:20 of 0:20, session length not measured')
    expect(scrubValueText(s, 20)).not.toMatch(/real session clock/)
    const items = describeEvents(s)
    expect(items.every((i) => i.realModeled === true)).toBe(true)
    expect(realPlacementText(items[0]!)).toMatch(/^session time \d+:\d\d, modeled$/)
    expect(describeAsText(s).join('\n')).not.toMatch(/\(real \d/)
  })
  it('keeps the real clock for a measured session length', () => {
    const s = script({ events: [{ ...urine, timing: 'delivered' }] })
    expect(realClockText(s, 20)).toMatch(/^real \d+:\d\d$/)
    expect(scrubValueText(s, 20)).toMatch(/, real session clock \d+:\d\d$/)
    expect(describeEvents(s)[0]!.realModeled).toBeUndefined()
  })
})

describe('a combined visit drawn as a modeled stream (owner decision 2026-12-11)', () => {
  const ds = derive(
    [realCombined({ id: 'combined', startMs: Date.parse('2026-12-01T11:00:00.000Z'), activePeeS: 15 })],
    UTC_SETTINGS,
    { generatedAt: '2026-12-09T12:00:00Z', demo: true },
  )
  const session = ds.sessions[0]!
  const compiled = compile(session, { settings: { ...ds.settings, posture: 'auto' }, registry: ds.registry, demo: true })
  const item = describeEvents(compiled, session).find((i) => i.kind === 'urine')!
  const fact = (label: string) => item.facts.filter((f) => f.label === label)

  it('says volume not measured, stream modeled, with no number and no badge', () => {
    expect(isReplayable(compiled)).toBe(true)
    expect(fact('Volume')).toEqual([
      { label: 'Volume', value: VOLUME_STREAM_MODELED_TEXT, kind: 'derived', unavailable: true, id: M.urineVolume },
    ])
    expect(VOLUME_STREAM_MODELED_TEXT).toBe('not measured (stream modeled)')
    expect(item.note).toBe(MODELED_STREAM_NOTE)
  })

  it('never shows a number with a measured label for volume, flow or flow time', () => {
    const ev = compiled.events.find((e): e is UrineEvent => e.kind === 'urine')!
    const modeledVolume = fmtNum(ev.volumeMl, 0)
    for (const f of item.facts) {
      if (f.kind === 'measured') expect(f.label, f.label).not.toMatch(/volume|flow/i)
      expect(f.value, f.label).not.toContain(`${modeledVolume} mL`)
    }
    expect(fact('Average flow')).toEqual([{ label: 'Average flow', value: NOT_MEASURED_TEXT, kind: 'derived', unavailable: true }])
    expect(fact('Flow time')).toEqual([{ label: 'Flow time', value: NOT_MEASURED_TEXT, kind: 'derived', unavailable: true }])
    expect(fact(DRAWN_FLOW_DEFAULT_LABEL)[0]).toMatchObject({ kind: 'modeled' })
    expect(fact('Stream drawn for')[0]).toMatchObject({ kind: 'modeled' })
    expect(fact('Stream drawn for')[0]!.value).toMatch(/modeled stream/)
    // the measured colour and the measured active time keep their badge
    expect(fact('Colour')[0]).toMatchObject({ kind: 'measured' })
    expect(item.facts.find((f) => f.id === M.urineActiveTime)).toMatchObject({ kind: 'measured', value: '15 s' })
    // the text fallback says the same
    const text = describeAsText(compiled, session).join('\n')
    expect(text).toContain('Volume not measured (stream modeled)')
    expect(text).not.toMatch(/Volume \d/)
  })

  it('an older script without the field still reads as a measured volume', () => {
    const ev = compiled.events.find((e): e is UrineEvent => e.kind === 'urine')!
    const { volumeMeasured: _drop, ...older } = ev
    void _drop
    const facts = describeEvents(script({ events: [older, { kind: 'flush', t: 15 }] }))[0]!.facts
    expect(facts.find((f) => f.label === 'Volume')).toMatchObject({ kind: 'measured' })
  })
})

describe('a modeled stream beside a measured flow (a rejected volume, review of 2026-12-11)', () => {
  // a pee-only visit whose urine.volume row is '0': derive keeps the flow measured
  const ds = derive(
    [realPeeOnly({ id: 'rejected', startMs: Date.parse('2026-12-01T07:00:00.000Z') })].map((s) => ({
      ...s,
      metrics: (s.metrics ?? []).map((m) => (m.series === 'urine.volume' ? { ...m, value: '0' } : m)),
    })),
    UTC_SETTINGS,
    { generatedAt: '2026-12-09T12:00:00Z', demo: true },
  )
  const session = ds.sessions[0]!
  const compiled = compile(session, { settings: { ...ds.settings, posture: 'auto' }, registry: ds.registry, demo: true })
  const v = session.voids[0]!

  for (const [name, withSession] of [['with the session', true], ['from the script alone', false]] as const) {
    it(`lists the measured flow as measured and never calls it not measured (${name})`, () => {
      const item = describeEvents(compiled, withSession ? session : undefined).find((i) => i.kind === 'urine')!
      expect(item.note).toBe(MODELED_STREAM_FLOW_MEASURED_NOTE)
      expect(item.facts.find((f) => f.label === 'Volume')).toMatchObject({ value: VOLUME_STREAM_MODELED_TEXT, unavailable: true })
      expect(item.facts.filter((f) => f.id === M.urineFlowAvg)).toEqual([
        { label: MODELED_STREAM_MEASURED_AVG_LABEL, value: `${fmtNum(v.qAvgMlS!, 1)} mL/s`, kind: 'measured', id: M.urineFlowAvg },
      ])
      expect(item.facts.find((f) => f.id === M.urineFlowMax)).toMatchObject({ kind: 'measured' })
      expect(item.facts.filter((f) => /flow/i.test(f.label) && f.value === NOT_MEASURED_TEXT && f.label !== 'Flow time')).toEqual([])
      expect(item.facts.find((f) => f.label === 'Stream drawn for')!.value).not.toMatch(/the flow or/)
      // the drawn default rate stays a modeled drawing value
      expect(item.facts.find((f) => f.label === DRAWN_FLOW_DEFAULT_LABEL)).toMatchObject({ kind: 'modeled' })
    })
  }

  it('a combined visit (no device flow) keeps the not-measured wording', () => {
    const combinedDs = derive(
      [realCombined({ id: 'combined', startMs: Date.parse('2026-12-01T11:00:00.000Z'), activePeeS: 15 })],
      UTC_SETTINGS,
      { generatedAt: '2026-12-09T12:00:00Z', demo: true },
    )
    const s = combinedDs.sessions[0]!
    const c = compile(s, { settings: { ...combinedDs.settings, posture: 'auto' }, registry: combinedDs.registry, demo: true })
    const item = describeEvents(c, s).find((i) => i.kind === 'urine')!
    expect(item.note).toBe(MODELED_STREAM_NOTE)
    expect(item.facts.find((f) => f.label === MODELED_STREAM_MEASURED_AVG_LABEL)).toBeUndefined()
  })
})

describe('an inconsistent device flow beside a missing volume (review of PR #2)', () => {
  // average 20 above peak 10 with both flags set: the compiler rejects the pair
  const ds = derive(
    [realPeeOnly({ id: 'inconsistent', startMs: Date.parse('2026-12-01T07:00:00.000Z') })].map((s) => ({
      ...s,
      metrics: (s.metrics ?? []).map((m) => (m.series === 'urine.volume' ? { ...m, value: '0' } : m)),
    })),
    UTC_SETTINGS,
    { generatedAt: '2026-12-09T12:00:00Z', demo: true },
  )
  const base = ds.sessions[0]!
  const session = {
    ...base,
    voids: base.voids.map((v) => ({ ...v, qAvgMlS: 20, qMaxMlS: 10, flowAvailable: true, avgFlowAvailable: true, metrics: {} })),
  }
  const compiled = compile(session, { settings: { ...ds.settings, posture: 'auto' }, registry: ds.registry, demo: true })

  it('the event list does not bring back a flow the compiler rejected', () => {
    const item = describeEvents(compiled, session).find((i) => i.kind === 'urine')!
    expect(item.note).toBe(MODELED_STREAM_NOTE)
    expect(item.facts.filter((f) => f.label === MODELED_STREAM_MEASURED_AVG_LABEL)).toEqual([])
    expect(item.facts.filter((f) => f.id === M.urineFlowAvg && f.kind === 'measured')).toEqual([])
  })
})

describe('readouts stay with the event they describe on a combined visit (review of PR #2)', () => {
  const ds = derive([realCombined({ id: 'overlap', startMs: Date.parse('2026-12-01T07:00:00.000Z') })], UTC_SETTINGS, {
    generatedAt: '2026-12-09T12:00:00Z',
    demo: true,
  })
  const session = ds.sessions[0]!
  const compiled = compile(session, { settings: { ...ds.settings, posture: 'auto' }, registry: ds.registry, demo: true })

  it('a stool readout whose window overlaps the modeled stream is listed under the stool', () => {
    // the precondition: time to first spans the modeled stream and the first stool
    const ttf = compiled.hud.find((h) => h.id === M.stoolTimeToFirst)!
    const stream = compiled.events.find((e): e is UrineEvent => e.kind === 'urine')!
    expect(ttf.t0!).toBeLessThan(stream.t1)
    const items = describeEvents(compiled, session)
    const urination = items.find((i) => i.kind === 'urine')!
    const firstStool = items.find((i) => i.kind === 'stool')!
    expect(urination.facts.filter((f) => typeof f.id === 'string' && f.id.startsWith('stool.'))).toEqual([])
    expect(firstStool.facts.some((f) => f.id === M.stoolTimeToFirst)).toBe(true)
  })

  it('hudOwnerKinds maps urine and stool readouts to their own events', () => {
    expect(hudOwnerKinds(M.urineFlowAvg)).toEqual(['urine'])
    expect(hudOwnerKinds('hud.urine.flow_curve')).toEqual(['urine'])
    expect(hudOwnerKinds(M.stoolTimeToFirst)).toEqual(['stool', 'paper'])
    expect(hudOwnerKinds('hud.stool.pieces')).toEqual(['stool', 'paper'])
    expect(hudOwnerKinds('hud.session.clock')).toBeNull()
  })
})

describe('consecutive voids whose windows touch (review of PR #2)', () => {
  // a modeled stream (no device flow) that ends exactly where a measured void starts
  const modeled: UrineEvent = {
    ...urine,
    t0: 4,
    t1: 8,
    voidIndex: 0,
    volumeMl: 48,
    curve: [
      { t: 4, q: 0 },
      { t: 6, q: 24 },
      { t: 8, q: 0 },
    ],
    flowMeasured: false,
    avgFlowSource: 'default',
    peakFlowSource: 'modeled',
    volumeMeasured: false,
  }
  const measured: UrineEvent = {
    ...urine,
    t0: 8,
    t1: 14,
    voidIndex: 1,
    curve: [
      { t: 8, q: 0 },
      { t: 11, q: 30 },
      { t: 14, q: 0 },
    ],
    avgFlowSource: 'measured',
    peakFlowSource: 'measured',
  }
  const hud = [{ id: M.urineFlowAvg, label: 'Average flow (void 2)', value: '14', unit: 'mL/s', kind: 'measured' as const, t0: 8, t1: 14 }]

  it("the modeled void does not take the next void's measured flow", () => {
    const items = describeEvents(script({ events: [modeled, measured, { kind: 'flush', t: 15 }], hud }))
    const first = items.find((i) => i.kind === 'urine')!
    expect(first.note).toBe(MODELED_STREAM_NOTE)
    expect(first.facts.filter((f) => f.label === MODELED_STREAM_MEASURED_AVG_LABEL)).toEqual([])
    expect(first.facts.filter((f) => f.id === M.urineFlowAvg && f.kind === 'measured')).toEqual([])
  })

  it('a readout with one bound only is matched by that bound (review of PR #2)', () => {
    const only = (w: { t0?: number; t1?: number }) => [{ id: M.urineFlowAvg, label: 'Average flow', value: '14', unit: 'mL/s', kind: 'measured' as const, ...w }]
    const first = (h: ReturnType<typeof only>) => describeEvents(script({ events: [modeled, measured, { kind: 'flush', t: 15 }], hud: h })).find((i) => i.kind === 'urine')!
    // starts where the modeled void ends, or ends where it starts: not this void's flow
    for (const w of [{ t0: 8 }, { t1: 4 }]) {
      const item = first(only(w))
      expect(item.note).toBe(MODELED_STREAM_NOTE)
      expect(item.facts.filter((f) => f.label === MODELED_STREAM_MEASURED_AVG_LABEL)).toEqual([])
    }
    // a one-sided window that does reach into the void still counts
    expect(first(only({ t0: 5 })).note).toBe(MODELED_STREAM_FLOW_MEASURED_NOTE)
  })

  it('windowsOverlap: touching windows do not overlap; shared time and contained instants do', () => {
    expect(windowsOverlap(8, 14, 4, 8)).toBe(false)
    expect(windowsOverlap(0, 4, 4, 8)).toBe(false)
    expect(windowsOverlap(7.9, 14, 4, 8)).toBe(true)
    expect(windowsOverlap(4, 8, 4, 8)).toBe(true)
    expect(windowsOverlap(5, 5, 4, 8)).toBe(true)
    expect(windowsOverlap(4, 4, 4, 8)).toBe(true)
    expect(windowsOverlap(8, 8, 4, 8)).toBe(false)
    expect(windowsOverlap(4, 8, 6, 6)).toBe(true)
  })
})
