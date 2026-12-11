/**
 * Regression tests for the release-gate findings in the compiler: honesty-F3 (a dataset
 * reason beats a replay assumption; the wrap-up caption is the measured wrap-up) and
 * honesty-F1 (a void without measured flow never shows a number under urine.flow.avg or
 * urine.flow.time), plus the 20 cm piece length.
 */
import { describe, expect, it } from 'vitest'
import type { FlushScript, StoolEvent } from '../contracts/script.ts'
import { M } from '../contracts/metric-ids.ts'
import { compile } from './compile.ts'
import { MAX_STOOL_PIECE_CM } from './constants.ts'
import { BRISTOL_UNKNOWN_LENGTH_REASON, HUD_LOCAL } from './hud.ts'
import { makeContext, makeSession, makeStool, makeVoid } from './testing.ts'

const ctx = makeContext()
const hud = (s: FlushScript, id: string) => s.hud.find((h) => h.id === id)
const captions = (s: FlushScript) => s.events.flatMap((e) => (e.kind === 'caption' ? [e.text] : []))

describe('honesty-F3: a null dataset value with a reason yields the reason', () => {
  const sizeless = makeSession({
    durationS: 300,
    stool: makeStool({ bristol: 5, diameter: null, volume: null, buoyancy: null }),
    metrics: {
      [M.stoolMassBand]: { v: null, reason: 'poo.volume not present' },
      [M.stoolLength]: { v: null, reason: 'poo.volume not present' },
    },
  })

  it('the mass band shows the reason, never the band of the class assumed for drawing', () => {
    const s = compile(sizeless, ctx)
    expect(hud(s, M.stoolMassBand)).toMatchObject({ value: 'poo.volume not present', kind: 'modeled', unit: '' })
    expect(hud(s, M.stoolLength)).toMatchObject({ value: 'poo.volume not present', kind: 'modeled' })
    // the size the replay drew is labelled as an assumption
    expect(hud(s, M.stoolVolumeClass)!.value).toMatch(/not measured \(drawn as medium\)/)
  })

  it('a dataset band is still shown as the band', () => {
    const s = compile(
      makeSession({ durationS: 300, stool: makeStool(), metrics: { [M.stoolMassBand]: { v: 'medium', lo: 80, hi: 180 } } }),
      ctx,
    )
    expect(hud(s, M.stoolMassBand)!.value).toBe('80 to 180')
  })

  it('a long log the dataset gives no length for says its length is the drawn one', () => {
    const s = compile(
      makeSession({
        durationS: 300,
        stool: makeStool({ bristol: null, diameter: 'small', volume: 'large' }),
        metrics: { [M.stoolLength]: { v: null, reason: 'not modeled without a Bristol type (needs type 1 to 5)' } },
      }),
      ctx,
    )
    expect(hud(s, HUD_LOCAL.stoolPieces)!.value).toMatch(new RegExp(`\\(drawn length is over ${MAX_STOOL_PIECE_CM} cm\\)$`))
  })
})

describe('derive-N1: no stool length without a Bristol type, as in the registry', () => {
  it('a session with no dataset length and no Bristol type shows the reason, not a band', () => {
    const s = compile(makeSession({ durationS: 300, stool: makeStool({ bristol: null, diameter: 'medium', volume: 'medium' }) }), ctx)
    expect(hud(s, M.stoolBristol)!.value).toMatch(/^unknown \(drawn as type \d\)$/)
    expect(hud(s, M.stoolLength)).toMatchObject({ value: BRISTOL_UNKNOWN_LENGTH_REASON, kind: 'modeled', unit: '' })
  })

  it('a dataset band still wins over the missing type', () => {
    const s = compile(
      makeSession({
        durationS: 300,
        stool: makeStool({ bristol: null }),
        metrics: { [M.stoolLength]: { v: 15, lo: 10, hi: 20 } },
      }),
      ctx,
    )
    expect(hud(s, M.stoolLength)!.value).toBe('10 to 20')
  })

  it('a long log drawn without a Bristol type says its length is the drawn one', () => {
    const s = compile(makeSession({ durationS: 300, stool: makeStool({ bristol: null, diameter: 'small', volume: 'large' }) }), ctx)
    expect(hud(s, HUD_LOCAL.stoolPieces)!.value).toMatch(new RegExp(`\\(drawn length is over ${MAX_STOOL_PIECE_CM} cm\\)$`))
  })

  it('a known type still models the length from the classes', () => {
    const s = compile(makeSession({ durationS: 300, stool: makeStool({ bristol: 4, diameter: 'medium', volume: 'medium' }) }), ctx)
    expect(hud(s, M.stoolLength)!.value).toMatch(/^\d+(\.\d)? to \d+(\.\d)?$/)
  })
})

describe('webtext-N2: the Bristol 1 length label has one parenthetical', () => {
  it('reads "Stool length, all pieces combined (modeled)"', () => {
    const s = compile(makeSession({ durationS: 300, stool: makeStool({ bristol: 1, diameter: 'small', volume: 'medium' }) }), ctx)
    expect(hud(s, M.stoolLength)!.label).toBe('Stool length, all pieces combined (modeled)')
  })
})

describe('honesty-F3: the wrap-up caption is the measured wrap-up', () => {
  // first movement at 112 s, 47 s of active evacuation, 101 s of wrap-up: 260 s in all.
  // The drawn extrusion is far shorter than 47 s, so the drawn remainder is about 148 s.
  const stool = makeStool({ timeToFirstS: 112, activeEvacuationS: 47, wrapUpS: 101, evacuations: 1, tpWads: 0 })

  it('states 1 min 41 s, not the drawn remainder', () => {
    const s = compile(makeSession({ durationS: 260, stool }), ctx)
    const wrap = captions(s).filter((t) => t.startsWith('Wrap-up'))
    expect(wrap).toEqual(['Wrap-up 1 min 41 s (measured; time compressed)'])
    expect(hud(s, M.stoolWrapUpTime)!.value).toBe('101')
  })

  it('the registry value wins over the record, as on the HUD', () => {
    const s = compile(makeSession({ durationS: 260, stool, metrics: { [M.stoolWrapUpTime]: { v: 100 } } }), ctx)
    expect(captions(s).filter((t) => t.startsWith('Wrap-up'))).toEqual(['Wrap-up 1 min 40 s (measured; time compressed)'])
  })

  it('without a measured wrap-up the number is dropped', () => {
    const s = compile(makeSession({ durationS: 260, stool: { ...stool, wrapUpS: null } }), ctx)
    expect(captions(s).filter((t) => t.startsWith('Wrap-up'))).toEqual(['Wrap-up (duration not measured; time compressed)'])
  })

  it('a session without stool captions the remainder as an interval, never as a wrap-up', () => {
    const s = compile(makeSession({ durationS: 300, voids: [makeVoid()] }), ctx)
    expect(captions(s).filter((t) => t.startsWith('Wrap-up'))).toEqual([])
    expect(captions(s).filter((t) => t.startsWith('Interval before flush'))).toEqual([expect.stringMatching(/^Interval before flush \d+ min( \d+ s)? \(time compressed\)$/)])
  })
})

describe('honesty-F1: a void without measured flow has no number under urine.flow.avg or urine.flow.time', () => {
  it('the drawing rate from the active time is never published under a flow metric id', () => {
    const v = makeVoid({ qAvgMlS: null, qMaxMlS: null, flowAvailable: false, activeS: 25, volumeMl: 300 })
    const s = compile(makeSession({ durationS: 180, voids: [v] }), ctx)
    const urine = s.events.find((e) => e.kind === 'urine')!
    expect(urine.kind === 'urine' && urine.avgFlowSource).toBe('active-time')
    for (const id of [M.urineFlowAvg, M.urineFlowMax, M.urineFlowTime, M.urineShapeFactor]) {
      const item = hud(s, id)
      if (item !== undefined) expect(item.value, id).not.toMatch(/\d/)
    }
    expect(hud(s, M.urineFlowAvg)!.value).toBe('not measured')
  })
})

describe('MAX_STOOL_PIECE_CM is 20 cm', () => {
  it('a 26 cm log (small diameter, small volume) is drawn in 2 pieces and the HUD says so', () => {
    const s = compile(
      makeSession({ durationS: 300, stool: makeStool({ bristol: 4, diameter: 'small', volume: 'small' }) }),
      ctx,
    )
    const ev = s.events.find((e): e is StoolEvent => e.kind === 'stool')!
    expect(ev.lengthCm).toBeCloseTo(26.44, 2)
    expect(hud(s, HUD_LOCAL.stoolPieces)!.value).toBe('drawn in 2 pieces (modeled length is over 20 cm)')
  })
})
