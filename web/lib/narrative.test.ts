import { expect, it, vi } from 'vitest'
import { M } from '../../src/contracts/metric-ids.ts'
import { SIM_DT, tickForTime } from '../../src/contracts/emission.ts'
import type { Skin } from '../../src/contracts/sim.ts'
import { compile } from '../../src/script/index.ts'
import { makeContext, makeSession, makeStool, makeVoid } from '../../src/script/testing.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { createRecordingContext } from '../../src/skins/clay/recording-context.ts'
import { describeEvents, realTimeAt } from '#source/ui-core/replay/describe.ts'
import { createLabels } from '../stage/labels.ts'
import { intervalNote, replayHud } from './hud.ts'
import { CAPTION_STREAM_MODELED, CAPTION_STREAM_MODELED_FLOW_MEASURED } from '../../src/script/constants.ts'
import { activeCaptions, captionParts, emittingAt, GAP_CAPTION_TEXT, narrativeScript } from './narrative.ts'
import { narrativeSkin, narrativeSolver } from './narrative-playback.ts'
import { eventDescriptions } from './replay-description.ts'

const context = makeContext()
const combined = makeSession({ durationS: 539,
  voids: [makeVoid({ volumeMl: 860, qAvgMlS: 10, activeS: 86 })],
  stool: makeStool({ timeToFirstS: 232, activeEvacuationS: 233, wrapUpS: 74 }) })
const pellets = makeSession({ durationS: 518, stool: makeStool({ bristol: 1, evacuations: 2,
  timeToFirstS: 89, activeEvacuationS: 377, wrapUpS: 52 }) })
const liquid = makeSession({ durationS: 320, stool: makeStool({ bristol: 7,
  timeToFirstS: 91, activeEvacuationS: 187, wrapUpS: 42 }) })

for (const [name, session] of [['combined', combined], ['pellets', pellets], ['liquid', liquid]] as const) {
  it(name + ' captions use the HUD value and kind and span the recorded stool phase', () => {
    const script = narrativeScript(compile(session, context), session)
    const rows = replayHud(script)
    const events = script.events.filter(e => e.kind === 'caption')
    const mapping = [
      ['Time to first movement', M.stoolTimeToFirst], ['Passing stool', M.stoolActiveEvacuationTime], ['Wrap-up', M.stoolWrapUpTime],
      ...(session.hasUrination ? [['Urination', M.urineActiveTime]] : []),
    ]
    for (const [label, id] of mapping) {
      const h = rows.find(r => r.id === id)!
      const e = events.find(e => e.text.startsWith(label + ' ') && /time compressed/.test(e.text))!
      expect(e, label).toBeDefined()
      const caption = captionParts(e.text)
      const minutes = Number(caption.text.match(/([\d.]+) min/)?.[1] ?? 0)
      const seconds = Number(caption.text.match(/([\d.]+) s\b/)?.[1] ?? 0)
      expect(minutes * 60 + seconds).toBe(Number(h.value))
      expect(caption.kind).toBe(h.kind)
      const t = (e.t0 + e.t1) / 2
      expect(activeCaptions(script, t)).toContainEqual(caption)
      const rec = createRecordingContext(), labels = createLabels()
      labels.prepare(rec.ctx, 960, 540, script, t, true)
      labels.paint(rec.ctx, 960, 540, true)
      expect(rec.texts().join(' ')).toContain(caption.text + ' ' + (h.kind === 'measured' ? 'M' : h.kind === 'derived' ? 'D' : '~') + '  ' + h.kind)
      expect(rec.texts().join(' ')).not.toMatch(/\[[MD~]\] \(/)
      if (label === 'Wrap-up' || label === 'Passing stool') {
        expect(realTimeAt(script, e.t1) - realTimeAt(script, e.t0)).toBeCloseTo(Number(h.value))
      }
    }
    expect(events.some(e => e.text.startsWith('Waiting '))).toBe(false)
  })
}

it('prints the modeled provenance in a frame and its DOM caption when timing is only layout', () => {
  const s = makeSession({ stool: makeStool({ wrapUpS: null, activeEvacuationS: null, timeToFirstS: null }) })
  const script = narrativeScript(compile(s, context))
  const wrap = script.events.find(e => e.kind === 'caption' && e.text.startsWith('Wrap-up'))!
  if (wrap.kind !== 'caption') throw new Error('missing wrap-up caption')
  const t = (wrap.t0 + wrap.t1) / 2
  expect(activeCaptions(script, t)[0]?.kind).toBe('modeled')
  const rec = createRecordingContext(), labels = createLabels()
  labels.prepare(rec.ctx, 960, 540, script, t, false)
  labels.paint(rec.ctx, 960, 540, true)
  expect(rec.texts().join(' ')).toContain(captionParts(wrap.text).text + ' ~  modeled')
  expect(wrap.text).toMatch(/ \(modeled\)$/)
  // Honesty F2: a reconstruction span never borrows the Wrap-up label of the device quantity.
  expect(wrap.text).toMatch(/^Wrap-up not measured; replay interval \d/)
  const row = replayHud(script).find(h => h.id === 'hud.replay.interval' && h.t0 === wrap.t0)
  expect(row).toMatchObject({ label: 'Replay interval', kind: 'modeled' })
  expect(intervalNote(row!)).toContain('reconstruction timeline')
  expect(replayHud(script).filter(h => h.label === 'Wrap-up' || h.label.startsWith('Wrap-up ')).every(h => !/\d/.test(h.value)))
    .toBe(true)
})

it('captions the idle tail of a visit with no stool as an interval, never as a wrap-up', () => {
  // Wrap-up is a stool quantity (stool.wrap_up_time). A pee-only visit has none, so its
  // compressed tail before the flush is a layout span with a neutral label.
  const s = makeSession({ durationS: 300, voids: [makeVoid({ volumeMl: 300, qAvgMlS: 12, activeS: 30 })] })
  const script = narrativeScript(compile(s, context), s)
  const captions = script.events.flatMap(e => e.kind === 'caption' ? [e.text] : [])
  expect(captions.filter(t => t.startsWith('Wrap-up'))).toEqual([])
  const tail = captions.filter(t => t.startsWith('Interval before flush '))
  expect(tail).toEqual([expect.stringMatching(/^Interval before flush \d.* \(time compressed\) \(modeled\)$/)])
  const rows = replayHud(script).filter(h => h.id === 'hud.replay.interval')
  expect(rows.map(h => h.label)).toContain('Interval before flush')
  expect(replayHud(script).some(h => h.label.startsWith('Wrap-up'))).toBe(false)
})

it('describes modeled gaps as timeline placement in both HUD surfaces', () => {
  const script = narrativeScript(compile(pellets, context))
  const row = { id: 'hud.replay.interval', kind: 'modeled' as const, label: 'Interval before next event', value: '8', unit: 's' }
  const note = intervalNote(row)
  expect(note).toContain('Event placement is modeled')
  const rec = createRecordingContext(), labels = createLabels()
  labels.prepare(rec.ctx, 1280, 800, { ...script, hud: [row] }, 0, true)
  labels.paint(rec.ctx, 1280, 800, true)
  expect(rec.texts().join(' ')).toContain(note)
  expect(rec.texts().join(' ')).not.toContain('drawing value')
})

it('compares the stated void duration to playback at half-second precision', () => {
  for (const [stated, compressed] of [[14, false], [14.49, false], [14.5, true]] as const) {
    const session = makeSession({ voids: [makeVoid({ volumeMl: 200, qAvgMlS: 10, activeS: 20 })] })
    const script = compile(session, context)
    // Model a schema v1 script with a rounded observed duration distinct from its drawing span.
    const source = { ...script, hud: script.hud.map(h => h.id === M.urineActiveTime ? { ...h, value: String(stated) } : h) }
    const story = narrativeScript(source)
    const caption = story.events.find(e => e.kind === 'caption' && /^Urination \d/.test(e.text))
    expect(caption?.kind === 'caption' && caption.text.includes('(time compressed)')).toBe(compressed)
    expect(caption).toBeDefined()
  }
})

it('labels a zero-rate lobe gap in live and burned captions and clears it on backward seek', () => {
  const session = makeSession({ durationS: 100, voids: [makeVoid({ volumeMl: 360, qAvgMlS: 12, activeS: 40 })] })
  const script = narrativeScript(compile(session, context))
  const event = script.events.find(e => e.kind === 'urine')!
  const end = event.curve.findIndex((b, i) => i > 0 && b.q === 0 && event.curve[i - 1]!.q === 0)
  const gaps = event.curve.flatMap((p, i) => i && !p.q && !event.curve[i-1]!.q ? [p.t - event.curve[i-1]!.t] : [])
  expect(Math.max(...gaps)).toBeLessThanOrEqual(1.2)
  expect(gaps.reduce((a,b) => a+b, 0)).toBeLessThanOrEqual(.30 * (event.t1 - event.t0))
  expect(end).toBeGreaterThan(0)
  const start = event.curve[end - 1]!.t
  const during = (start + event.curve[end]!.t) / 2
  const before = activeCaptions(script, start - .1)
  const paused = activeCaptions(script, during)
  expect(paused[0]).toMatchObject({ text: GAP_CAPTION_TEXT, kind: 'modeled' })
  // H4: the drawn gap is the modeled excess of active time over flow time, not a symptom;
  // the caption never calls it a pause or intermittency.
  expect(paused[0]!.text).toBe('Gap between active time and flow time')
  expect(paused[0]!.text).not.toMatch(/pause|intermitten/i)
  expect(activeCaptions(script, during + .001)).toBe(paused)
  expect(activeCaptions(script, start - .1)).toBe(before)
  const labels = createLabels()
  for (const [at, isPaused] of [[start - .1, false], [during, true], [start - .1, false]] as const) {
    const rec = createRecordingContext()
    labels.prepare(rec.ctx, 960, 540, script, at, false)
    labels.paint(rec.ctx, 960, 540, true)
    expect(rec.texts().some(t => t.includes(GAP_CAPTION_TEXT))).toBe(isPaused)
  }
})

it('caps the long void at presentation time while conserving the original emission curve, physics and flow readouts', () => {
  const compiled = compile(combined, context)
  const script = narrativeScript(compiled)
  const urine = script.events.find(e => e.kind === 'urine')!
  const stool = script.events.find(e => e.kind === 'stool')!
  expect(urine.t1 - urine.t0).toBeCloseTo(14)
  expect(stool.t0 / script.durationS).toBeLessThan(0.65)
  expect(compiled.events.find(e => e.kind === 'urine')!.t1 - urine.t0).toBeCloseTo(86)
  const facts = eventDescriptions(script, combined).find(e => e.kind === 'urine')!.facts
  expect(facts.find(f => f.label === 'Average flow')).toMatchObject({ kind: 'measured', value: '10 mL/s' })
  const source = script.playback!.source
  const real = source.events.find(e => e.kind === 'urine')!
  expect(real.curve).toEqual(compiled.events.find(e => e.kind === 'urine')!.curve)
  const simulated = createKinematicSolver()
  const solver = narrativeSolver(simulated, script)
  solver.reset(script)
  const steps = 250
  for (let i = 0; i < steps; i++) solver.step()
  const checkpoint = solver.save()
  for (let i = 0; i < steps; i++) solver.step()
  const hash = solver.hash()
  const view = { width: 320, height: 180, dpr: 1 }
  const draw = vi.fn<Skin['draw']>()
  const skin = narrativeSkin({ id: 'test', name: 'Test', draw })
  function frame() {
    skin.draw(createRecordingContext().ctx, view, solver.snapshot(), solver.geometry, script, { hud: true, burnLabels: true })
  }
  frame()
  solver.restore(checkpoint)
  for (let i = 0; i < steps; i++) solver.step()
  frame()
  expect(solver.hash()).toBe(hash)
  const nativeTick = tickForTime(realTimeAt(script.playback!.clock, steps * 2 * SIM_DT), source.durationS)
  expect(nativeTick).toBeGreaterThan(steps * 2)
  for (const args of draw.mock.calls) {
    expect(args[2].tick).toBe(nativeTick)
    expect(args[4]).toBe(source)
  }
})

it('reuses the presented snapshot but keeps checkpoint effects independent of later ticks', () => {
  const story = narrativeScript(compile(combined, context)), solver = narrativeSolver(createKinematicSolver(), story)
  solver.reset(story)
  const view = solver.snapshot()
  for (let i = 0; !solver.snapshot().fx.length && i < Math.ceil(story.durationS / SIM_DT); i++) solver.step()
  expect(solver.snapshot()).toBe(view)
  expect(view.fx.length).toBeGreaterThan(0)
  const saved = solver.save(), expected = structuredClone(view.fx)
  for (let i = 0; i < 480; i++) solver.step()
  solver.restore(saved)
  expect(solver.snapshot().fx).toEqual(expected)
  solver.step()
  solver.restore(saved)
  expect(solver.snapshot().fx).toEqual(expected)
})

it.each([6, 7])('passes both compiler reasons through the Bristol %i HUD, event, playground and export', bristol => {
  const session = makeSession({ stool: makeStool({ bristol }), metrics: {
    [M.stoolLength]: { v: null, reason: 'No length supplied for this release' },
    [M.stoolExtrusionSpeed]: { v: null, reason: 'No speed supplied for this release' },
  } })
  const source = compile(session, context)
  for (const record of [session, null]) {
    const script = narrativeScript(source, record ?? undefined)
    const facts = eventDescriptions(script, record).find(e => e.kind === 'stool')!.facts
    expect(facts.some(f => f.label === 'Pieces' || f.label === 'Diameter')).toBe(false)
    for (const id of [M.stoolLength, M.stoolExtrusionSpeed]) {
      const compiled = source.hud.find(h => h.id === id)!
      const readout = replayHud(script).find(h => h.id === id)!
      expect(compiled.value).toBe(session.metrics[id]!.reason)
      expect(readout).toMatchObject({ kind: 'unavailable', unit: '', value: compiled.value })
      expect(readout.label).not.toMatch(/\(modeled\)/)
      expect(facts.find(f => f.id === id)).toMatchObject({ value: compiled.value, unavailable: true })
      const layer = createLabels(), rec = createRecordingContext()
      const stool = script.events.find(e => e.kind === 'stool')!
      layer.prepare(rec.ctx, 1600, 1200, { ...script, hud: script.hud.filter(h => h.id === id) }, stool.t0 + .01, true)
      layer.paint(rec.ctx, 1600, 1200, true)
      expect(rec.texts().join(' ')).toContain(compiled.value)
      expect(rec.texts()).not.toContain('~  modeled')
    }
  }
})

it('shows the flush caption with its modeled badge and hides the emitter during pauses, wrap-up and flush', () => {
  const script = narrativeScript(compile(liquid, context), liquid)
  const event = script.events.find(e => e.kind === 'stool')!
  const flush = script.events.find(e => e.kind === 'flush')!
  expect(emittingAt(script, (event.t0 + event.t1) / 2)).toBe(true)
  for (const t of [0, (event.t1 + flush.t) / 2, flush.t + .4]) expect(emittingAt(script, t)).toBe(false)
  expect(activeCaptions(script, flush.t + .4)).toContainEqual({ text: 'Flush, modeled timing', kind: 'modeled' })
})

it('respects per-void guards and keeps the fallback tied to its own void', () => {
  const session = makeSession({ durationS: 220, voids: [
    makeVoid({ index: 2, volumeMl: 400, qAvgMlS: 10, activeS: 45,
      metrics: { [M.urineActiveTime]: { v: null, reason: 'ambiguous active time' } } }),
    makeVoid({ index: 8, flowAvailable: false, volumeMl: 700, activeS: 99,
      metrics: { [M.urineActiveTime]: { v: null, reason: 'missing device reading' } } }),
  ] })
  const script = narrativeScript(compile(session, context), session)
  const events = script.events.filter(e => e.kind === 'urine')
  expect(events).toHaveLength(2)
  const captions = events.map(e => activeCaptions(script, (e.t0 + e.t1) / 2).find(c => c.text.startsWith('Urination ')))
  expect(captions[0]).toEqual({ text: 'Urination 40 s (time compressed)', kind: 'derived' })
  expect(captions[1]).toEqual({ text: 'Urination length not measured; replay interval 1 min 39 s (time compressed)', kind: 'modeled' })
  const rows = replayHud(script)
  expect(rows.filter(h => h.id === M.urineActiveTime).map(h => h.value)).toEqual([
    'not measured (ambiguous active time)', 'not measured (missing device reading)',
  ])
  expect(rows.find(h => h.id === 'hud.replay.interval' && h.t0 === events[1]!.t0))
    .toMatchObject({ label: 'Replay interval', kind: 'modeled', value: '99' })
})

it.each([
  { volumeMl: 2400, flowAvailable: true, change: 'flow drawn faster' },
  { volumeMl: 2400, flowAvailable: false, change: 'flow drawn faster' },
  { volumeMl: 200, flowAvailable: true, change: 'pauses shortened' },
])('distinguishes the compiler cap from the final presentation time ($change)', ({ volumeMl, flowAvailable, change }) => {
  const session = makeSession({ durationS: 400, voids: [makeVoid({ volumeMl, flowAvailable, activeS: 240, qAvgMlS: 10 })] })
  const script = narrativeScript(compile(session, context), session)
  const row = replayHud(script).find(h => h.id === 'hud.urine.replay_length')!
  expect(row.label).toBe('Flow model and playback')
  expect(row.value).toContain('2 min in the flow model')
  expect(row.value).toContain(change)
  expect(row.value).toContain('14 s on the replay clock')
  expect(row.t1! - row.t0!).toBeCloseTo(14)
  const facts = eventDescriptions(script, session).find(e => e.kind === 'urine')!.facts
  const capped = /^120 s \(no band available: a drawing choice to keep the replay short, not an estimate\)$/
  if (change === 'flow drawn faster' && flowAvailable) {
    expect(facts.find(f => f.label === 'Flow time in capped model')).toMatchObject({ kind: 'modeled', value: expect.stringMatching(capped) })
    expect(facts.find(f => f.label === 'Average flow in capped model')?.kind).toBe('modeled')
  }
  if (change === 'flow drawn faster' && !flowAvailable) {
    // Honesty F1: without device flow the average flow and flow time stay not measured;
    // the capped drawing values carry their own labels and the no-band reason.
    expect(facts.find(f => f.label === 'Average flow')).toMatchObject({ value: 'not measured', unavailable: true })
    expect(facts.find(f => f.label === 'Flow time')).toMatchObject({ value: 'not measured', unavailable: true })
    expect(facts.find(f => f.label === 'Stream drawn for (capped model)')).toMatchObject({ kind: 'modeled', value: expect.stringMatching(capped) })
    expect(facts.find(f => f.label === 'Drawn flow rate in capped model')).toMatchObject({ kind: 'modeled', value: expect.stringMatching(/^20 mL\/s \(no band available/) })
    expect(facts.some(f => /average flow in capped/i.test(f.label))).toBe(false)
  }
  if (!flowAvailable) for (const f of facts) if (f.id === M.urineFlowAvg || f.id === M.urineFlowTime) expect(f.value).not.toMatch(/\d/)
  // The event list states the same text as the HUD row; since release C7 a modeled
  // number there is never bare, so it also carries the no-band reason (the HUD shows
  // that as its interval note instead).
  expect(facts.find(f => f.id === row.id)?.value).toBe(`${row.value} (no band available: a single value the replay draws)`)
})

it.each([2, 7])('pacing an overlapping Bristol %d release respects the void window and captions actual compression', bristol => {
  const session = makeSession({ durationS: 80, voids: [makeVoid({ volumeMl: 140, qAvgMlS: 10, qMaxMlS: 15, activeS: 14 })],
    stool: makeStool({ timeToFirstS: 3, activeEvacuationS: 62, wrapUpS: 15, volume: 'large', diameter: 'small', bristol, evacuations: 1 }) })
  const script = narrativeScript(compile(session, context), session)
  const voidEvent = script.events.find(e => e.kind === 'urine')!
  const duration = voidEvent.t1 - voidEvent.t0
  expect(duration).toBeLessThanOrEqual(14)
  const caption = activeCaptions(script, (voidEvent.t0 + voidEvent.t1) / 2).find(c => c.text.startsWith('Urination '))
  if (bristol === 2) {
    expect(duration).toBeLessThan(14)
    expect(caption).toEqual({ text: 'Urination 14 s (time compressed)', kind: 'measured' })
  } else {
    expect(duration).toBeCloseTo(14)
    expect(caption).toBeUndefined()
  }
})

it('limits modeled pauses after a simultaneous stool release compresses active flow', () => {
  const session = makeSession({ durationS: 140,
    voids: [makeVoid({ volumeMl: 5, qAvgMlS: 10, activeS: 12 })],
    stool: makeStool({ timeToFirstS: 0, activeEvacuationS: 90, wrapUpS: 20,
      volume: 'large', diameter: 'small', bristol: 2, evacuations: 1 }) })
  const script = narrativeScript(compile(session, context), session)
  const event = script.events.find(e => e.kind === 'urine')!
  let paused = 0
  for (let t = event.t0; t < event.t1; t += SIM_DT) {
    if (activeCaptions(script, t).some(c => c.text === GAP_CAPTION_TEXT)) paused += SIM_DT
  }
  expect(paused / (event.t1 - event.t0)).toBeLessThanOrEqual(.30)
})

it('keeps each evacuation length separate from a multi-evacuation session estimate', () => {
  const session = makeSession({ stool: makeStool({ bristol: 4, evacuations: 2 }),
    metrics: { [M.stoolLength]: { v: 26.4, lo: 10.6, hi: 42.3, kind: 'modeled' } } })
  const source = compile(session, context)
  const script = narrativeScript(source, session)
  const expected = describeEvents(source, session).filter(e => e.kind === 'stool').map(e => e.facts.find(f => f.label.startsWith('Length')))
  const actual = eventDescriptions(script, session).filter(e => e.kind === 'stool').map(e => e.facts.find(f => f.label.startsWith('Length')))
  expect(expected).toHaveLength(2)
  expect(expected[0]?.label).toContain('1 of 2')
  expect(actual).toEqual(expected)
})

it('a detected void without a volume is a modeled stream whose caption row is modeled', () => {
  // Owner decision 2026-12-11: this used to be the caption-only "volume not measured".
  const session = makeSession({ voids: [makeVoid({ volumeMl: null, activeS: null, qAvgMlS: null })] })
  for (const madeUp of [true, false]) {
    const script = narrativeScript({ ...compile(session, context), inputSource: madeUp ? 'made-up' : 'device' }, session)
    const streams = script.events.filter(e => e.kind === 'urine')
    expect(streams).toHaveLength(1)
    expect(streams[0]).toMatchObject({ volumeMeasured: false })
    const cue = script.events.find(e => e.kind === 'caption' && e.text.startsWith('Urination detected'))
    if (cue?.kind !== 'caption') throw Error('Expected a detected void')
    expect(cue.text).toBe(CAPTION_STREAM_MODELED + ' (modeled)')
    const shown = activeCaptions(script, (cue.t0 + cue.t1) / 2)
    expect(shown).toContainEqual({ text: CAPTION_STREAM_MODELED, kind: 'modeled' })
    expect(shown.some(c => c.text.startsWith('Urination detected') && c.kind !== 'modeled')).toBe(false)
  }
})

it('a modeled stream beside a measured flow has its own caption, also a modeled row', () => {
  // a volume derive rejected while the device measured the flow: the caption does not call
  // the flow not measured, and the row is still modeled
  const session = makeSession({ voids: [makeVoid({ volumeMl: null, activeS: null })] })
  for (const madeUp of [true, false]) {
    const script = narrativeScript({ ...compile(session, context), inputSource: madeUp ? 'made-up' : 'device' }, session)
    const cue = script.events.find(e => e.kind === 'caption' && e.text.startsWith('Urination detected'))
    if (cue?.kind !== 'caption') throw Error('Expected a detected void')
    expect(cue.text).toBe(CAPTION_STREAM_MODELED_FLOW_MEASURED + ' (modeled)')
    const shown = activeCaptions(script, (cue.t0 + cue.t1) / 2)
    expect(shown).toContainEqual({ text: CAPTION_STREAM_MODELED_FLOW_MEASURED, kind: 'modeled' })
  }
})

it('tags detection with its source in the caption-only fallback for values no curve can carry', () => {
  const session = makeSession({ voids: [makeVoid({ volumeMl: 1e-320, qAvgMlS: 1e300, qMaxMlS: 1e305, activeS: null })] })
  for (const madeUp of [true, false]) {
    const script = narrativeScript({ ...compile(session, context), inputSource: madeUp ? 'made-up' : 'device' }, session)
    const cue = script.events.find(e => e.kind === 'caption' && e.text.startsWith('Urination detected'))
    if (cue?.kind !== 'caption') throw Error('Expected a detected void')
    expect(activeCaptions(script, (cue.t0 + cue.t1) / 2)).toContainEqual({
      text: 'Urination detected, volume not measured', kind: madeUp ? 'input' : 'measured',
    })
  }
})
